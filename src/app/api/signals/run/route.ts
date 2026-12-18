import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { EXTRACTOR_VERSION } from "@/lib/constants";
import {
  getHydratedWorkspace,
  saveSignalRun,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  computeProvisionalEffort,
  deduplicateSignals,
  parseRepoPath,
  PayloadTooLargeError,
  qualifyRepoPath,
  quarantineUnverifiedSignals,
  scrubFeedbackInput,
  type UnverifiedSignalCandidate,
  verifySignalUnits,
} from "@/lib/engine";
import {
  buildStage1ExtractionPrompt,
  buildStage1QuoteRepairPrompt,
  buildStage2ClusteringPrompt,
  Stage1QuoteRepairOutputSchema,
  Stage1SignalsOutputSchema,
  Stage2ClustersOutputSchema,
} from "@/lib/llm/prompts";
import { createSSEResponse } from "@/lib/llm/sse";
import {
  DemoRateLimitExceededError,
  ForbiddenConsumerOAuthTokenError,
  generateStructuredObject,
  type LLMExecutionContext,
  MissingLLMKeyError,
  resolveLLMExecutionContext,
  VertexPaymentRequiredError,
} from "@/lib/llm/structuredClient";
import { normalizeRepoPath } from "@/lib/repo/tierSelector";
import {
  readAnonSession,
  readGitHubSession,
  redactSecrets,
} from "@/lib/security/crypto";
import type {
  ClusterContradiction,
  HydratedWorkspacePayload,
  OpportunityCluster,
  RepoGraph,
  RunSignalsRequest,
  ScrubResult,
  SignalRunDoc,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

function sanitizeSlug(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 62);
  if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(cleaned)) {
    return cleaned;
  }
  return `cluster-${fallbackIndex + 1}`;
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function collectIndexedRepoGraphs(hydrated: HydratedWorkspacePayload): RepoGraph[] {
  const graphs: RepoGraph[] = [];
  const seen = new Set<string>();

  for (const ref of hydrated.workspace.repos) {
    const graph = hydrated.repoGraphsByRepo[ref.repoFullName];
    if (graph && !seen.has(ref.repoFullName.toLowerCase())) {
      graphs.push(graph);
      seen.add(ref.repoFullName.toLowerCase());
    }
  }
  for (const [repoName, graph] of Object.entries(hydrated.repoGraphsByRepo)) {
    if (!seen.has(repoName.toLowerCase())) {
      graphs.push(graph);
      seen.add(repoName.toLowerCase());
    }
  }
  if (graphs.length === 0 && hydrated.repoGraph) {
    graphs.push(hydrated.repoGraph);
  }
  return graphs;
}

function createMappedModuleNormalizer(params: {
  isMultiRepo: boolean;
  primaryRepoFullName: string;
  indexedRepoGraphs: RepoGraph[];
  projectRepoNames: string[];
}): (raw: string) => string {
  const { isMultiRepo, primaryRepoFullName, indexedRepoGraphs, projectRepoNames } =
    params;

  if (!isMultiRepo) {
    return (raw: string) => normalizeRepoPath(raw);
  }

  const canonicalRepoByLower = new Map<string, string>();
  for (const name of projectRepoNames) {
    if (name.trim()) canonicalRepoByLower.set(name.trim().toLowerCase(), name.trim());
  }
  for (const g of indexedRepoGraphs) {
    if (g.repoFullName.trim()) {
      canonicalRepoByLower.set(g.repoFullName.toLowerCase(), g.repoFullName);
    }
  }

  const reposByManifestPathLower = new Map<string, string[]>();
  const reposByModuleIdLower = new Map<string, string[]>();
  const addOwner = (map: Map<string, string[]>, key: string, repo: string) => {
    const arr = map.get(key);
    if (arr) {
      if (!arr.includes(repo)) arr.push(repo);
    } else {
      map.set(key, [repo]);
    }
  };

  for (const g of indexedRepoGraphs) {
    for (const p of g.canonicalManifest) {
      const norm = normalizeRepoPath(p);
      if (norm) addOwner(reposByManifestPathLower, norm.toLowerCase(), g.repoFullName);
    }
    for (const mod of g.moduleMap) {
      if (mod.id.trim()) {
        addOwner(reposByModuleIdLower, mod.id.trim().toLowerCase(), g.repoFullName);
      }
    }
  }

  const fallbackRepo =
    primaryRepoFullName.trim() || indexedRepoGraphs[0]?.repoFullName || "";

  return (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";

    const parsed = parseRepoPath(trimmed);
    const relPath = parsed.path;
    if (!relPath) return "";

    // A qualifier naming a repo outside the project (LLM hallucination) is ignored and resolved like an unqualified path.
    let targetRepo: string | null =
      parsed.qualified && parsed.repoFullName
        ? (canonicalRepoByLower.get(parsed.repoFullName.toLowerCase()) ?? null)
        : null;
    if (!targetRepo) {
      const byPath = reposByManifestPathLower.get(relPath.toLowerCase());
      if (byPath && byPath.length === 1) {
        targetRepo = byPath[0];
      } else {
        const byMod = reposByModuleIdLower.get(relPath.toLowerCase());
        if (byMod && byMod.length === 1) {
          targetRepo = byMod[0];
        } else {
          targetRepo = fallbackRepo || null;
        }
      }
    }

    if (!targetRepo) return relPath;
    try {
      return qualifyRepoPath(targetRepo, relPath);
    } catch {
      return relPath;
    }
  };
}

export async function POST(req: NextRequest): Promise<Response> {
  let body: RunSignalsRequest;
  try {
    body = (await req.json()) as RunSignalsRequest;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const workspaceId = body?.workspaceId?.trim();
  if (!workspaceId) {
    return NextResponse.json(
      { error: "workspaceId is required.", code: "MISSING_WORKSPACE_ID" },
      { status: 400 },
    );
  }

  const hasRawText =
    typeof body.rawText === "string" && body.rawText.trim().length > 0;
  const hasRows = Array.isArray(body.rows) && body.rows.length > 0;
  if (!hasRawText && !hasRows) {
    return NextResponse.json(
      {
        error: "Provide non-empty rawText or structured feedback rows.",
        code: "EMPTY_FEEDBACK_INPUT",
      },
      { status: 400 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);

  // 1. Pre-flight workspace ownership check + RepoGraph snapshot load
  let hydrated: HydratedWorkspacePayload;
  try {
    hydrated = await getHydratedWorkspace(workspaceId, {
      githubUserId: ghSession?.githubUserId,
      anonSessionId: anonSession?.anonSessionId,
    });
  } catch (err) {
    if (err instanceof WorkspaceNotFoundError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 404 },
      );
    }
    if (err instanceof WorkspaceExpiredError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 410 },
      );
    }
    if (err instanceof WorkspaceForbiddenError || err instanceof TenantIsolationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 403 },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to load workspace.",
        ),
        code: "WORKSPACE_LOAD_FAILED",
      },
      { status: 500 },
    );
  }

  if (hydrated.workspace.ownerType === "demo") {
    return NextResponse.json(
      {
        error:
          "The shared demo workspace is read-only. Create a new workspace to run live feedback ingestion.",
        code: "WORKSPACE_FORBIDDEN",
      },
      { status: 403 },
    );
  }

  const indexedRepoGraphs = collectIndexedRepoGraphs(hydrated);
  if (indexedRepoGraphs.length === 0) {
    return NextResponse.json(
      {
        error:
          "At least one repository must be indexed (Stage 0) before running customer signal analysis.",
        code: "REPO_NOT_INDEXED",
      },
      { status: 400 },
    );
  }

  const primaryRepoFullName =
    hydrated.workspace.repoFullName || indexedRepoGraphs[0].repoFullName;
  const repoGraph = hydrated.repoGraph ?? indexedRepoGraphs[0];
  const isMultiRepo =
    hydrated.workspace.repos.length > 1 || indexedRepoGraphs.length > 1;
  const normalizeMappedModule = createMappedModuleNormalizer({
    isMultiRepo,
    primaryRepoFullName,
    indexedRepoGraphs,
    projectRepoNames: hydrated.workspace.repos.map((r) => r.repoFullName),
  });

  // 2. Pre-flight deterministic scrubbing & 150 KB ceiling check BEFORE opening SSE stream
  let scrubResult: ScrubResult;
  try {
    scrubResult = scrubFeedbackInput({
      rawText: body.rawText,
      rows: body.rows,
      defaultSourceLabel: body.sourceLabel,
    });
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        {
          error:
            "Feedback paste exceeds the 150 KB limit. Please trim or split the feedback batch before running.",
          code: err.code,
          byteLength: err.byteLength,
          maxBytes: err.maxBytes,
        },
        { status: 413 },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to scrub feedback input.",
        ),
        code: "FEEDBACK_SCRUB_ERROR",
      },
      { status: 400 },
    );
  }

  if (scrubResult.scrubbedBuffer.trim().length === 0) {
    return NextResponse.json(
      {
        error:
          "No substantive customer feedback remained after stripping greetings, signatures, and low-signal replies.",
        code: "EMPTY_FEEDBACK_AFTER_SCRUB",
      },
      { status: 400 },
    );
  }

  // 3. Pre-flight LLM credentials check
  let llmCtx: LLMExecutionContext;
  try {
    llmCtx = await resolveLLMExecutionContext(req);
  } catch (err) {
    if (err instanceof ForbiddenConsumerOAuthTokenError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 },
      );
    }
    if (err instanceof MissingLLMKeyError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 },
      );
    }
    if (err instanceof VertexPaymentRequiredError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 402 },
      );
    }
    if (err instanceof DemoRateLimitExceededError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 429 },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to resolve LLM credentials.",
        ),
        code: "LLM_AUTH_RESOLUTION_ERROR",
      },
      { status: 500 },
    );
  }

  return createSSEResponse(
    async (emit, signal) => {
      if (signal.aborted) return;

      // Step 1: Emit pre-LLM scrubbing & secret redaction summary
      emit({
        event: "progress",
        data: {
          stage: "stage_1",
          step: "scrubbed",
          detail: `Scrubbed ${scrubResult.strippedNoiseLinesCount} noise line(s) and redacted ${scrubResult.redactedSecretsCount} secret(s).`,
          percent: 15,
        },
      });

      // Step 2: Fast LLM Stage 1 verbatim signal extraction (temperature 0.0)
      emit({
        event: "progress",
        data: {
          stage: "stage_1",
          step: "extracting_signals",
          detail: "Extracting verbatim customer signals against RepoGraph capabilities...",
          percent: 30,
        },
      });

      const extractPrompt = buildStage1ExtractionPrompt({
        scrubbedBuffer: scrubResult.scrubbedBuffer,
        repoGraph,
        repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
        qualifyPaths: isMultiRepo,
      });

      const extracted = await generateStructuredObject({
        ctx: llmCtx,
        tier: "fast",
        schema: Stage1SignalsOutputSchema,
        system: extractPrompt.system,
        prompt: extractPrompt.prompt,
        temperature: 0.0,
        stage: "stage_1_extract",
      });

      if (signal.aborted) return;

      const usedIds = new Set<string>();
      let candidates: UnverifiedSignalCandidate[] = extracted.signals.map(
        (item, idx) => {
          let id = item.id.trim();
          if (!id || usedIds.has(id)) {
            id = `S-${String(idx + 1).padStart(2, "0")}`;
          }
          usedIds.add(id);

          return {
            id,
            verbatimQuote: item.verbatimQuote,
            authorId: item.authorId?.trim() || null,
            segment: item.segment,
            sourceLabel: item.sourceLabel.trim() || body.sourceLabel || "Feedback",
            type: item.type,
            sentiment: item.sentiment,
            capabilityRelation: item.capabilityRelation,
            mappedModules: dedupeStrings(
              item.mappedModules.map(normalizeMappedModule),
            ),
          };
        },
      );

      // Step 3: Exact-span deterministic verification + 1-shot micro-repair loop
      let verification = verifySignalUnits(
        candidates,
        scrubResult.scrubbedBuffer,
        scrubResult.offsetMap,
      );

      if (verification.failedSignalIds.length > 0 && !signal.aborted) {
        const failedIdSet = new Set(verification.failedSignalIds);
        emit({
          event: "progress",
          data: {
            stage: "stage_1",
            step: "repairing_quotes",
            detail: `Running 1-shot micro-repair on ${verification.failedSignalIds.length} unverified quote(s)...`,
            percent: 45,
          },
        });

        const failedSignals = candidates
          .filter((c) => failedIdSet.has(c.id))
          .map((c) => ({ id: c.id, attemptedQuote: c.verbatimQuote }));

        const repairPrompt = buildStage1QuoteRepairPrompt({
          failedSignals,
          scrubbedBuffer: scrubResult.scrubbedBuffer,
        });

        const repairOutput = await generateStructuredObject({
          ctx: llmCtx,
          tier: "fast",
          schema: Stage1QuoteRepairOutputSchema,
          system: repairPrompt.system,
          prompt: repairPrompt.prompt,
          temperature: 0.0,
          stage: "stage_1_repair",
        });

        const repairById = new Map<string, string>();
        for (const r of repairOutput.repairs) {
          if (failedIdSet.has(r.id) && r.verbatimQuote.trim().length > 0) {
            repairById.set(r.id, r.verbatimQuote);
          }
        }

        candidates = candidates.map((c) => {
          const repaired = repairById.get(c.id);
          return repaired ? { ...c, verbatimQuote: repaired } : c;
        });

        verification = verifySignalUnits(
          candidates,
          scrubResult.scrubbedBuffer,
          scrubResult.offsetMap,
        );
      }

      if (signal.aborted) return;

      // Quarantine any signals that still failed verification after 1-shot repair
      const postQuarantine = quarantineUnverifiedSignals(
        verification.verifiedSignals,
      );

      // Step 4: Deterministic author & token-Jaccard deduplication
      const dedupResult = deduplicateSignals(postQuarantine);

      emit({
        event: "stage_complete",
        data: {
          stage: "stage_1",
          cacheHit: false,
          payload: {
            signalUnits: dedupResult.signals,
            authorDedupVerified: dedupResult.authorDedupVerified,
            uniqueAccountCount: dedupResult.uniqueAccountCount,
            dedupedPairsCount: dedupResult.dedupedPairsCount,
            redactedSecretsCount: scrubResult.redactedSecretsCount,
            strippedNoiseLinesCount: scrubResult.strippedNoiseLinesCount,
          },
        },
      });

      if (signal.aborted) return;

      // Step 5: Stage 2 Deep LLM clustering, module mapping & contradiction detection
      const activeSignals = dedupResult.signals.filter(
        (s) => s.verified && !s.duplicateOfId && !s.excluded,
      );
      const activeSignalIdSet = new Set(activeSignals.map((s) => s.id));
      const knownSignalIdSet = new Set(dedupResult.signals.map((s) => s.id));

      let clusters: OpportunityCluster[] = [];

      if (activeSignals.length > 0) {
        emit({
          event: "progress",
          data: {
            stage: "stage_2",
            step: "clustering",
            detail: `Clustering ${activeSignals.length} verified signal(s) and detecting contradictions...`,
            percent: 75,
          },
        });

        const clusterPrompt = buildStage2ClusteringPrompt({
          signals: activeSignals,
          repoGraph,
          repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
          qualifyPaths: isMultiRepo,
        });

        const clustered = await generateStructuredObject({
          ctx: llmCtx,
          tier: "deep",
          schema: Stage2ClustersOutputSchema,
          system: clusterPrompt.system,
          prompt: clusterPrompt.prompt,
          temperature: 0,
          stage: "stage_2_cluster",
        });

        if (signal.aborted) return;

        const usedSlugs = new Set<string>();
        const usedClusterIds = new Set<string>();

        clusters = clustered.clusters
          .map((raw, idx): OpportunityCluster | null => {
            const validSignalIds = dedupeStrings(raw.signalIds).filter((sid) =>
              knownSignalIdSet.has(sid),
            );
            const activeMemberIds = validSignalIds.filter((sid) =>
              activeSignalIdSet.has(sid),
            );
            if (activeMemberIds.length === 0) {
              return null;
            }

            let clusterId = raw.id.trim();
            if (!clusterId || usedClusterIds.has(clusterId)) {
              clusterId = `CL-${String(idx + 1).padStart(2, "0")}`;
            }
            usedClusterIds.add(clusterId);

            let slug = sanitizeSlug(raw.slug || raw.title, idx);
            if (usedSlugs.has(slug)) {
              let suffix = 2;
              while (usedSlugs.has(`${slug.slice(0, 58)}-${suffix}`)) {
                suffix++;
              }
              slug = `${slug.slice(0, 58)}-${suffix}`;
            }
            usedSlugs.add(slug);

            const mappedModules = dedupeStrings(
              raw.mappedModules.map(normalizeMappedModule),
            );

            let contradiction: ClusterContradiction | null = null;
            if (raw.contradiction) {
              const sideA = dedupeStrings(
                raw.contradiction.sideASignalIds,
              ).filter((sid) => knownSignalIdSet.has(sid));
              const sideB = dedupeStrings(
                raw.contradiction.sideBSignalIds,
              ).filter((sid) => knownSignalIdSet.has(sid));

              if (sideA.length > 0 && sideB.length > 0) {
                contradiction = {
                  summary: raw.contradiction.summary.trim(),
                  sideALabel: raw.contradiction.sideALabel.trim(),
                  sideASignalIds: sideA,
                  sideBLabel: raw.contradiction.sideBLabel.trim(),
                  sideBSignalIds: sideB,
                };
              }
            }

            return {
              id: clusterId,
              slug,
              title: raw.title.trim(),
              summary: raw.summary.trim(),
              signalIds: validSignalIds,
              mappedModules,
              dominantCapabilityRelation: raw.dominantCapabilityRelation,
              contradiction,
              provisionalEffort: computeProvisionalEffort(mappedModules),
              verifiedEffort: null,
            };
          })
          .filter((c): c is OpportunityCluster => c !== null);
      }

      const runDoc: SignalRunDoc = {
        id: `run_${crypto.randomBytes(8).toString("hex")}`,
        scrubbedInputHash: scrubResult.scrubbedInputHash,
        extractorVersion: EXTRACTOR_VERSION,
        rawInputTruncated: scrubResult.rawInputTruncated,
        scrubbedBuffer: scrubResult.scrubbedBuffer,
        offsetMap: scrubResult.offsetMap,
        authorDedupVerified: dedupResult.authorDedupVerified,
        signalUnits: dedupResult.signals,
        clusters,
        createdAt: new Date().toISOString(),
      };

      await saveSignalRun(workspaceId, runDoc);

      emit({
        event: "stage_complete",
        data: {
          stage: "stage_2",
          cacheHit: false,
          payload: runDoc,
        },
      });

      emit({
        event: "complete",
        data: {
          workspaceId,
          summary: {
            runId: runDoc.id,
            totalSignals: runDoc.signalUnits.length,
            verifiedSignals: runDoc.signalUnits.filter((s) => s.verified).length,
            quarantinedSignals: runDoc.signalUnits.filter((s) => !s.verified)
              .length,
            clusterCount: runDoc.clusters.length,
            authorDedupVerified: runDoc.authorDedupVerified,
          },
        },
      });
    },
    undefined,
    { requestSignal: req.signal },
  );
}
