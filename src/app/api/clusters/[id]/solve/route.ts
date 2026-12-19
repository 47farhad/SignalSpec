import { NextRequest, NextResponse } from "next/server";
import { resolveInteractiveLLMContext } from "@/lib/ingest/helpers";
import {
  consumeHostedAI,
  HostedAIError,
  hostedAIErrorResponse,
  type HostedAIGrant,
} from "@/lib/billing/hostedAI";
import { SOLVER_VERSION, STAGE_4_LIMITS } from "@/lib/constants";
import {
  computeClusterFingerprint,
  getHydratedWorkspace,
  getSolutionSet,
  saveSolutionSet,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  applyPathRepairs,
  applyPathRepairsAcrossRepos,
  computeVerifiedEffort,
  findClosestManifestPaths,
  parseRepoPath,
  verifyImpactedPaths,
  verifyImpactedPathsAcrossRepos,
} from "@/lib/engine";
import {
  buildStage4PathRepairPrompt,
  buildStage4SolvePrompt,
  Stage4PathRepairOutputSchema,
  Stage4SolutionSetOutputSchema,
} from "@/lib/llm/prompts";
import { createSSEResponse } from "@/lib/llm/sse";
import {
  DemoRateLimitExceededError,
  ForbiddenConsumerOAuthTokenError,
  generateStructuredObject,
  type LLMExecutionContext,
} from "@/lib/llm/structuredClient";
import {
  createOAuthGitHubProvider,
  createPublicGitHubProvider,
  ensureFreshGitHubSession,
  GitHubApiError,
  GitHubReauthRequiredError,
  type RepoProvider,
} from "@/lib/repo/github";
import {
  createLocalRepoProvider,
  LocalRepoProviderError,
} from "@/lib/repo/local";
import { normalizeRepoPath } from "@/lib/repo/tierSelector";
import {
  attachGitHubSessionCookie,
  clearGitHubSessionCookie,
  InvalidPublicGitHubUrlError,
  readAnonSession,
  readGitHubSession,
  redactSecrets,
  writeGitHubSessionCookie,
} from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  HydratedWorkspacePayload,
  ImpactedFile,
  ProjectRepoRef,
  RepoFileContent,
  RepoGraph,
  RepoSource,
  SolutionOption,
  SolutionSetDoc,
  SolveClusterRequest,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

function buildCookieHeaders(
  session: GitHubSessionPayload | null,
): Headers | undefined {
  if (!session) return undefined;
  const carrier = new NextResponse(null);
  writeGitHubSessionCookie(carrier, session);
  return carrier.headers;
}

/**
 * Selects 4–8 targeted file paths from `canonicalManifest` matching `mappedModules`
 * (supporting exact file paths, RepoModule IDs, directory prefixes, and closest-path expansion).
 */
function selectStage4TargetFiles(
  mappedModules: string[],
  repoGraph: RepoGraph,
): string[] {
  const canonicalManifest = repoGraph.canonicalManifest;
  if (canonicalManifest.length === 0) return [];

  const manifestByNorm = new Map<string, string>();
  for (const entry of canonicalManifest) {
    const norm = normalizeRepoPath(entry);
    if (norm && !manifestByNorm.has(norm)) {
      manifestByNorm.set(norm, entry);
    }
  }

  const moduleById = new Map<string, string[]>();
  for (const mod of repoGraph.moduleMap) {
    moduleById.set(mod.id.toLowerCase(), mod.paths);
  }

  const selected: string[] = [];
  const seen = new Set<string>();

  const pushCanonical = (candidate: string) => {
    if (selected.length >= STAGE_4_LIMITS.MAX_MAPPED_FILES) return;
    const norm = normalizeRepoPath(candidate);
    const canonical = manifestByNorm.get(norm);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      selected.push(canonical);
    }
  };

  for (const rawModule of mappedModules) {
    if (selected.length >= STAGE_4_LIMITS.MAX_MAPPED_FILES) break;
    const trimmed = rawModule.trim();
    if (!trimmed) continue;

    // 1. Exact canonical file path match
    const norm = normalizeRepoPath(trimmed);
    if (manifestByNorm.has(norm)) {
      pushCanonical(norm);
      continue;
    }

    // 2. Module ID lookup from Stage 0 moduleMap
    const modPaths = moduleById.get(trimmed.toLowerCase());
    if (modPaths) {
      for (const p of modPaths) {
        pushCanonical(p);
      }
      continue;
    }

    // 3. Directory prefix expansion against canonicalManifest
    const dirPrefix = `${norm.replace(/\/+$/, "")}/`;
    const prefixMatches = canonicalManifest.filter((p) =>
      normalizeRepoPath(p).startsWith(dirPrefix),
    );
    if (prefixMatches.length > 0) {
      for (const match of prefixMatches) {
        pushCanonical(match);
      }
      continue;
    }

    // 4. Closest manifest path fallback for fuzzy module references
    const closest = findClosestManifestPaths(norm, canonicalManifest, 2);
    for (const c of closest) {
      pushCanonical(c);
    }
  }

  // Ensure at least MIN_MAPPED_FILES (up to manifest size) when context is sparse
  if (
    selected.length < STAGE_4_LIMITS.MIN_MAPPED_FILES &&
    mappedModules.length > 0
  ) {
    for (const rawModule of mappedModules) {
      if (selected.length >= STAGE_4_LIMITS.MIN_MAPPED_FILES) break;
      const closest = findClosestManifestPaths(
        rawModule,
        canonicalManifest,
        STAGE_4_LIMITS.MIN_MAPPED_FILES,
      );
      for (const c of closest) {
        if (selected.length >= STAGE_4_LIMITS.MIN_MAPPED_FILES) break;
        pushCanonical(c);
      }
    }
  }

  // Final fallback to Tier 2 anchor paths if mappedModules yielded zero matches
  if (selected.length === 0) {
    for (const anchor of repoGraph.selectedTier2Paths) {
      pushCanonical(anchor);
    }
  }

  return selected.slice(0, STAGE_4_LIMITS.MAX_MAPPED_FILES);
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

/**
 * Selects up to `STAGE_4_LIMITS.MAX_MAPPED_FILES` candidate files distributed
 * fairly across the indexed repositories referenced by `mappedModules`.
 * Returns any unindexed attached repo explicitly referenced by `mappedModules`.
 */
function selectStage4TargetFilesAcrossRepos(params: {
  mappedModules: string[];
  indexedRepoGraphs: RepoGraph[];
  attachedRepos: ProjectRepoRef[];
  primaryRepoFullName: string;
}): {
  targetsByRepo: Array<{ repoFullName: string; paths: string[] }>;
  unindexedReferencedRepos: string[];
} {
  const { mappedModules, indexedRepoGraphs, attachedRepos, primaryRepoFullName } =
    params;
  const graphByLower = new Map<string, RepoGraph>();
  for (const g of indexedRepoGraphs) {
    graphByLower.set(g.repoFullName.toLowerCase(), g);
  }
  const attachedByLower = new Map<string, ProjectRepoRef>();
  for (const r of attachedRepos) {
    attachedByLower.set(r.repoFullName.toLowerCase(), r);
  }

  const modulesByRepo = new Map<string, string[]>();
  const repoOrder: string[] = [];
  const unindexedSet = new Set<string>();
  const addModule = (repoName: string, relPath: string) => {
    const key = repoName.toLowerCase();
    let list = modulesByRepo.get(key);
    if (!list) {
      list = [];
      modulesByRepo.set(key, list);
      repoOrder.push(repoName);
    }
    list.push(relPath);
  };

  for (const raw of mappedModules) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parsed = parseRepoPath(trimmed);

    if (parsed.qualified && parsed.repoFullName) {
      const lower = parsed.repoFullName.toLowerCase();
      const graph = graphByLower.get(lower);
      if (graph) {
        addModule(graph.repoFullName, parsed.path);
      } else {
        // Repos no longer attached to the project (removed) are skipped, not blocking.
        const attached = attachedByLower.get(lower);
        if (attached) unindexedSet.add(attached.repoFullName);
      }
      continue;
    }

    // Unqualified path: resolve uniquely across indexed repos, else default to primary
    const norm = normalizeRepoPath(trimmed).toLowerCase();
    const matchingRepos = indexedRepoGraphs.filter(
      (g) =>
        g.canonicalManifest.some((p) => normalizeRepoPath(p).toLowerCase() === norm) ||
        g.moduleMap.some((m) => m.id.toLowerCase() === norm),
    );
    if (matchingRepos.length === 1) {
      addModule(matchingRepos[0].repoFullName, parsed.path);
    } else if (primaryRepoFullName) {
      const primaryGraph = graphByLower.get(primaryRepoFullName.toLowerCase());
      if (primaryGraph) {
        addModule(primaryGraph.repoFullName, parsed.path);
      } else {
        const attached = attachedByLower.get(primaryRepoFullName.toLowerCase());
        unindexedSet.add(attached?.repoFullName ?? primaryRepoFullName);
      }
    }
  }

  if (unindexedSet.size > 0) {
    return {
      targetsByRepo: [],
      unindexedReferencedRepos: Array.from(unindexedSet),
    };
  }

  if (repoOrder.length === 0 && indexedRepoGraphs.length > 0) {
    repoOrder.push(indexedRepoGraphs[0].repoFullName);
    modulesByRepo.set(indexedRepoGraphs[0].repoFullName.toLowerCase(), []);
  }

  // Select candidate lists per repo, then interleave fairly up to MAX_MAPPED_FILES
  const candidatesPerRepo = repoOrder.map((repoFullName) => {
    const graph = graphByLower.get(repoFullName.toLowerCase())!;
    const mods = modulesByRepo.get(repoFullName.toLowerCase()) ?? [];
    return {
      repoFullName,
      candidates: selectStage4TargetFiles(mods, graph),
    };
  });

  const pickedByRepo = new Map<string, string[]>();
  let totalPicked = 0;
  let round = 0;
  while (totalPicked < STAGE_4_LIMITS.MAX_MAPPED_FILES) {
    let addedInRound = false;
    for (const entry of candidatesPerRepo) {
      if (totalPicked >= STAGE_4_LIMITS.MAX_MAPPED_FILES) break;
      const cand = entry.candidates[round];
      if (!cand) continue;
      let list = pickedByRepo.get(entry.repoFullName);
      if (!list) {
        list = [];
        pickedByRepo.set(entry.repoFullName, list);
      }
      list.push(cand);
      totalPicked++;
      addedInRound = true;
    }
    if (!addedInRound) break;
    round++;
  }

  return {
    targetsByRepo: repoOrder
      .map((repoFullName) => ({
        repoFullName,
        paths: pickedByRepo.get(repoFullName) ?? [],
      }))
      .filter((entry) => entry.paths.length > 0),
    unindexedReferencedRepos: [],
  };
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id: rawClusterId } = await context.params;
  const clusterId = rawClusterId?.trim();
  if (!clusterId) {
    return NextResponse.json(
      { error: "Cluster ID route parameter is required.", code: "INVALID_CLUSTER_ID" },
      { status: 400 },
    );
  }

  let body: SolveClusterRequest;
  try {
    body = (await req.json()) as SolveClusterRequest;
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

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);

  // 1. Pre-flight workspace access check + latest run + RepoGraph snapshot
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

  const latestRun = hydrated.latestRun;
  if (!latestRun) {
    return NextResponse.json(
      {
        error: "No signal analysis run exists for this workspace yet.",
        code: "SIGNAL_RUN_NOT_FOUND",
      },
      { status: 404 },
    );
  }

  const cluster = latestRun.clusters.find((c) => c.id === clusterId);
  if (!cluster) {
    return NextResponse.json(
      {
        error: `Cluster '${clusterId}' was not found in the latest run.`,
        code: "CLUSTER_NOT_FOUND",
      },
      { status: 404 },
    );
  }

  const indexedRepoGraphs = collectIndexedRepoGraphs(hydrated);
  const allIndexedSnapshotPaths = hydrated.workspace.repos
    .map((r) => r.repoSnapshotPath)
    .filter((p): p is string => Boolean(p));
  if (
    hydrated.workspace.repoSnapshotPath &&
    !allIndexedSnapshotPaths.includes(hydrated.workspace.repoSnapshotPath)
  ) {
    allIndexedSnapshotPaths.push(hydrated.workspace.repoSnapshotPath);
  }

  if (indexedRepoGraphs.length === 0 || allIndexedSnapshotPaths.length === 0) {
    return NextResponse.json(
      {
        error: "Workspace is missing an indexed RepoSnapshot.",
        code: "REPO_NOT_INDEXED",
      },
      { status: 400 },
    );
  }

  const primaryRepoFullName =
    hydrated.workspace.repoFullName || indexedRepoGraphs[0].repoFullName;
  const repoGraph = hydrated.repoGraph ?? indexedRepoGraphs[0];
  const repoSnapshotPath =
    hydrated.workspace.repoSnapshotPath || allIndexedSnapshotPaths[0];
  const isMultiRepo =
    hydrated.workspace.repos.length > 1 || indexedRepoGraphs.length > 1;

  // 2. Deterministic cluster fingerprint + cache check
  const clusterFingerprint = computeClusterFingerprint({
    repoSnapshotPath,
    ...(isMultiRepo ? { repoSnapshotPaths: allIndexedSnapshotPaths } : {}),
    signalIds: cluster.signalIds,
    mappedModules: cluster.mappedModules,
    solverVersion: SOLVER_VERSION,
  });

  if (!body.forceRefresh) {
    const cachedSolutionSet = await getSolutionSet(
      workspaceId,
      clusterFingerprint,
    );
    if (cachedSolutionSet) {
      return createSSEResponse(
        async (emit) => {
          emit({
            event: "stage_complete",
            data: {
              stage: "stage_4",
              cacheHit: true,
              payload: cachedSolutionSet,
            },
          });

          emit({
            event: "complete",
            data: {
              workspaceId,
              summary: {
                clusterId,
                clusterFingerprint,
                cacheHit: true,
                optionCount: cachedSolutionSet.options.length,
                decisionGateCount: cachedSolutionSet.decisionGates.length,
              },
            },
          });
        },
        undefined,
        { requestSignal: req.signal },
      );
    }
  }

  // Cache miss requires a writable workspace (demo workspaces are read-only)
  if (hydrated.workspace.ownerType === "demo") {
    return NextResponse.json(
      {
        error:
          "The shared demo workspace is read-only and cannot generate uncached solutions.",
        code: "WORKSPACE_FORBIDDEN",
      },
      { status: 403 },
    );
  }

  // 3. Pre-flight LLM credentials check (after cache check; hosted AI debits 1 spec credit)
  let llmCtx: LLMExecutionContext;
  let grant: HostedAIGrant | undefined;
  try {
    const resolved = await resolveInteractiveLLMContext(req, ghSession?.githubUserId);
    if (resolved.hosted) {
      grant = await consumeHostedAI({
        req,
        githubUserId: ghSession?.githubUserId,
        anonSessionId: anonSession?.anonSessionId,
        kind: "spec",
      });
      llmCtx = grant.ctx;
    } else {
      llmCtx = resolved.ctx;
    }
  } catch (err) {
    if (err instanceof HostedAIError) {
      return hostedAIErrorResponse(err);
    }
    if (err instanceof ForbiddenConsumerOAuthTokenError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 },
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

  const refundCredit = async () => {
    if (!grant) return;
    const toRefund = grant;
    grant = undefined;
    await toRefund.refund().catch(() => {});
  };

  // 4. Select candidate files per repo & fetch targeted 4–8 raw files into request memory ONLY
  let targetsByRepo: Array<{ repoFullName: string; paths: string[] }>;
  if (isMultiRepo) {
    const selection = selectStage4TargetFilesAcrossRepos({
      mappedModules: cluster.mappedModules,
      indexedRepoGraphs,
      attachedRepos: hydrated.workspace.repos,
      primaryRepoFullName,
    });
    if (selection.unindexedReferencedRepos.length > 0) {
      await refundCredit();
      return NextResponse.json(
        {
          error: `Index ${selection.unindexedReferencedRepos.join(", ")} first before solving this issue.`,
          code: "REPO_NOT_INDEXED",
        },
        { status: 400 },
      );
    }
    targetsByRepo = selection.targetsByRepo;
  } else {
    // Clusters from a former multi-repo run keep qualified paths: strip the remaining repo's prefix, drop other repos.
    const singleModules = cluster.mappedModules.flatMap((m) => {
      const parsed = parseRepoPath(m);
      if (!parsed.qualified) return [m];
      return parsed.repoFullName?.toLowerCase() ===
        repoGraph.repoFullName.toLowerCase()
        ? [parsed.path]
        : [];
    });
    const singlePaths = selectStage4TargetFiles(singleModules, repoGraph);
    targetsByRepo = [
      { repoFullName: hydrated.workspace.repoFullName, paths: singlePaths },
    ];
  }

  const repoRefByLower = new Map<string, ProjectRepoRef>();
  for (const ref of hydrated.workspace.repos) {
    repoRefByLower.set(ref.repoFullName.toLowerCase(), ref);
  }

  // Validate sources & auth upfront, then instantiate & fetch sequentially per repo
  // (one batched GraphQL call per repo) so a 401 OAuth refresh on repo 1 is picked up
  // by repo 2 and its Set-Cookie header is attached before the SSE stream starts.
  const targetsWithSource: Array<{
    repoFullName: string;
    source: RepoSource;
    paths: string[];
  }> = targetsByRepo.map((target) => {
    const ref = repoRefByLower.get(target.repoFullName.toLowerCase());
    return {
      repoFullName: target.repoFullName,
      source: ref?.repoSource ?? hydrated.workspace.repoSource,
      paths: target.paths,
    };
  });

  if (targetsWithSource.some((t) => t.source === "oauth") && !ghSession) {
    await refundCredit();
    return NextResponse.json(
      {
        error:
          "GitHub authentication is required to read private repository files for Stage 4.",
        code: "GITHUB_AUTH_REQUIRED",
      },
      { status: 401 },
    );
  }

  let currentSession: GitHubSessionPayload | null = ghSession;
  let refreshedSession: GitHubSessionPayload | null = null;
  const rawFiles: RepoFileContent[] = [];
  const rawFilesByRepo: Array<{ repoFullName: string; file: RepoFileContent }> = [];

  try {
    if (targetsWithSource.some((t) => t.source === "oauth") && currentSession) {
      const ensured = await ensureFreshGitHubSession(currentSession);
      if (ensured.refreshed) {
        currentSession = ensured.session;
        refreshedSession = ensured.session;
      }
    }

    for (const item of targetsWithSource) {
      let provider: RepoProvider;
      if (item.source === "public") {
        provider = createPublicGitHubProvider(item.repoFullName);
      } else if (item.source === "oauth") {
        provider = createOAuthGitHubProvider(
          item.repoFullName,
          currentSession!,
          (updated) => {
            currentSession = updated;
            refreshedSession = updated;
          },
        );
      } else {
        provider = createLocalRepoProvider();
      }

      if (item.paths.length === 0) continue;
      const fetched = await provider.getFilesBatch(item.paths, {
        maxBytes: STAGE_4_LIMITS.MAX_RAW_FILE_BYTES,
      });
      for (const file of fetched) {
        rawFiles.push(file);
        rawFilesByRepo.push({ repoFullName: item.repoFullName, file });
      }
    }
  } catch (err) {
    await refundCredit();
    if (err instanceof InvalidPublicGitHubUrlError) {
      return attachGitHubSessionCookie(
        NextResponse.json(
          { error: err.message, code: err.code },
          { status: 400 },
        ),
        refreshedSession,
      );
    }
    if (err instanceof GitHubReauthRequiredError) {
      const res = NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 },
      );
      clearGitHubSessionCookie(res);
      return res;
    }
    if (err instanceof GitHubApiError) {
      return attachGitHubSessionCookie(
        NextResponse.json(
          { error: redactSecrets(err.message), code: err.code },
          { status: err.status >= 400 && err.status < 600 ? err.status : 502 },
        ),
        refreshedSession,
      );
    }
    if (err instanceof LocalRepoProviderError) {
      return attachGitHubSessionCookie(
        NextResponse.json(
          { error: err.message, code: err.code },
          { status: err.status },
        ),
        refreshedSession,
      );
    }
    return attachGitHubSessionCookie(
      NextResponse.json(
        {
          error: redactSecrets(
            err instanceof Error ? err.message : "Failed to fetch repository source files.",
          ),
          code: "REPO_FILES_FETCH_ERROR",
        },
        { status: 502 },
      ),
      refreshedSession,
    );
  }

  const extraHeaders = buildCookieHeaders(refreshedSession);
  const clusterSignalIdSet = new Set(cluster.signalIds);
  const clusterSignals = latestRun.signalUnits.filter((s) =>
    clusterSignalIdSet.has(s.id),
  );

  return createSSEResponse(
    async (emit, signal) => {
      let delivered = false;
      try {
        if (signal.aborted) return;

        emit({
          event: "progress",
          data: {
            stage: "stage_4",
            step: "loaded_raw_files",
            detail: `Loaded ${rawFiles.length} targeted source file(s) in request memory (never persisted).`,
            percent: 25,
          },
        });

        const solvePrompt = buildStage4SolvePrompt({
          cluster,
          clusterSignals,
          repoGraph,
          repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
          qualifyPaths: isMultiRepo,
          rawFiles,
          rawFilesByRepo: isMultiRepo ? rawFilesByRepo : undefined,
        });

        emit({
          event: "progress",
          data: {
            stage: "stage_4",
            step: "generating_solutions",
            detail: "Synthesizing feasible Solution Options, Decision Gates, and Base Spec...",
            percent: 50,
          },
        });

        const draft = await generateStructuredObject({
          ctx: llmCtx,
          tier: "deep",
          schema: Stage4SolutionSetOutputSchema,
          system: solvePrompt.system,
          prompt: solvePrompt.prompt,
          temperature: 0,
          stage: "stage_4_solve",
        });

        if (signal.aborted) return;

        // Deterministic File-Path Verification Gate against Stage 0 canonicalManifest(s)
        const manifestsByRepo: Record<string, string[]> = {};
        for (const g of indexedRepoGraphs) {
          manifestsByRepo[g.repoFullName] = g.canonicalManifest;
        }
        const multiRepoVerifyOptions = {
          manifestsByRepo,
          primaryRepoFullName,
          isMultiRepo,
        };
        const canonicalManifest = repoGraph.canonicalManifest;
        const optionVerifications = draft.options.map((opt) =>
          isMultiRepo
            ? verifyImpactedPathsAcrossRepos(
                opt.impactedFiles,
                multiRepoVerifyOptions,
              )
            : verifyImpactedPaths(opt.impactedFiles, canonicalManifest),
        );

        // Deduplicate invalid paths needing repair across all options (skip 0-candidate unknown repos)
        const invalidByOriginal = new Map<
          string,
          { originalPath: string; candidates: string[] }
        >();
        for (const res of optionVerifications) {
          for (const item of res.invalidPathsNeedingRepair) {
            if (item.candidates.length === 0) continue;
            if (!invalidByOriginal.has(item.originalPath)) {
              invalidByOriginal.set(item.originalPath, {
                originalPath: item.originalPath,
                candidates: item.candidates,
              });
            }
          }
        }

        let verifiedFilesByOption: ImpactedFile[][] = optionVerifications.map(
          (res) => res.verifiedFiles,
        );

        if (invalidByOriginal.size > 0 && !signal.aborted) {
          const invalidList = Array.from(invalidByOriginal.values());
          emit({
            event: "progress",
            data: {
              stage: "stage_4",
              step: "repairing_paths",
              detail: `Running 1-shot path repair for ${invalidList.length} unverified file path(s)...`,
              percent: 75,
            },
          });

          const repairPrompt = buildStage4PathRepairPrompt(invalidList);
          const repairOutput = await generateStructuredObject({
            ctx: llmCtx,
            tier: "fast",
            schema: Stage4PathRepairOutputSchema,
            system: repairPrompt.system,
            prompt: repairPrompt.prompt,
            temperature: 0.0,
            stage: "stage_4_path_repair",
          });

          const repairMap: Record<string, string> = {};
          for (const entry of repairOutput.repairs) {
            if (entry.repairedPath && entry.repairedPath.trim().length > 0) {
              repairMap[entry.originalPath] = entry.repairedPath.trim();
            }
          }

          verifiedFilesByOption = verifiedFilesByOption.map((files) =>
            isMultiRepo
              ? applyPathRepairsAcrossRepos(
                  files,
                  multiRepoVerifyOptions,
                  repairMap,
                )
              : applyPathRepairs(files, canonicalManifest, repairMap),
          );
        }

        if (signal.aborted) return;

        // Deterministic Verified Effort (E1) computed from verified impactedFiles
        const finalOptions: SolutionOption[] = draft.options.map((opt, idx) => {
          const impactedFiles = verifiedFilesByOption[idx];
          const verifiedEffort = computeVerifiedEffort({
            impactedFiles,
            requiresMigration: opt.requiresMigration,
            touchesAuthOrBilling: opt.touchesAuthOrBilling,
          });

          return {
            tier: opt.tier,
            archetype: opt.archetype,
            title: opt.title,
            tagline: opt.tagline,
            approachSummary: opt.approachSummary,
            architectureNotes: opt.architectureNotes,
            impactedFiles,
            requiresMigration: opt.requiresMigration,
            touchesAuthOrBilling: opt.touchesAuthOrBilling,
            resolvedSignalIds: opt.resolvedSignalIds,
            deferredSignalIds: opt.deferredSignalIds,
            contradictionResolution: opt.contradictionResolution,
            tradeoffs: opt.tradeoffs,
            verifiedEffort,
          };
        });

        // Persist ONLY structured solution metadata & spec scaffold (NEVER raw source files!)
        const solutionSetDoc: SolutionSetDoc = {
          clusterId,
          clusterFingerprint,
          repoSnapshotPath,
          options: finalOptions,
          decisionGates: draft.decisionGates,
          baseSpecDraft: draft.baseSpecDraft,
          createdAt: new Date().toISOString(),
        };

        try {
          await saveSolutionSet(workspaceId, solutionSetDoc);
        } catch (err) {
          if (err instanceof WorkspaceNotFoundError) {
            emit({
              event: "error",
              data: {
                code: "PROJECT_DELETED",
                message: "This project was deleted while generating solutions.",
                retryable: false,
              },
            });
            return;
          }
          throw err;
        }
        // Persisted specs are served free from cache, so the credit is spent from here on.
        delivered = true;

        if (signal.aborted) return;
        emit({
          event: "stage_complete",
          data: {
            stage: "stage_4",
            cacheHit: false,
            payload: solutionSetDoc,
          },
        });

        emit({
          event: "complete",
          data: {
            workspaceId,
            summary: {
              clusterId,
              clusterFingerprint,
              cacheHit: false,
              optionCount: finalOptions.length,
              decisionGateCount: solutionSetDoc.decisionGates.length,
            },
          },
        });
      } finally {
        if (!delivered) {
          await refundCredit();
        }
      }
    },
    extraHeaders,
    { requestSignal: req.signal },
  );
}
