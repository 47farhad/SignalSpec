import { NextRequest, NextResponse } from "next/server";
import { INDEXER_VERSION, STAGE_0_LIMITS } from "@/lib/constants";
import {
  buildRepoSnapshotKey,
  getRepoSnapshot,
  getWorkspaceWithAccessCheck,
  resolveRepoSnapshotPath,
  saveRepoSnapshot,
  TenantIsolationError,
  updateWorkspaceFields,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  buildStage0RepoGraphPrompt,
  enforceTokenBudget,
  Stage0RepoGraphOutputSchema,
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
import {
  createOAuthGitHubProvider,
  createPublicGitHubProvider,
  GitHubApiError,
  GitHubReauthRequiredError,
  type RepoProvider,
  type RepoTreeMetadata,
} from "@/lib/repo/github";
import {
  createLocalRepoProvider,
  LocalRepoProviderError,
} from "@/lib/repo/local";
import {
  normalizeRepoPath,
  selectRepositoryTiers,
} from "@/lib/repo/tierSelector";
import {
  clearGitHubSessionCookie,
  InvalidPublicGitHubUrlError,
  parsePublicGitHubRepoUrl,
  readAnonSession,
  readGitHubSession,
  redactSecrets,
  writeGitHubSessionCookie,
} from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  IndexRepoRequest,
  RepoGraph,
  RepoSnapshotDoc,
  RepoSource,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

function isValidRepoSource(value: unknown): value is RepoSource {
  return value === "public" || value === "oauth" || value === "local";
}

function buildCookieHeaders(session: GitHubSessionPayload | null): Headers | undefined {
  if (!session) return undefined;
  const carrier = new NextResponse(null);
  writeGitHubSessionCookie(carrier, session);
  return carrier.headers;
}

function filterPathsToManifest(
  paths: string[],
  manifestSet: Set<string>,
): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of paths) {
    const norm = normalizeRepoPath(raw);
    if (norm && manifestSet.has(norm) && !seen.has(norm)) {
      seen.add(norm);
      kept.push(norm);
    }
  }
  return kept;
}

export async function POST(req: NextRequest): Promise<Response> {
  let body: IndexRepoRequest;
  try {
    body = (await req.json()) as IndexRepoRequest;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  if (!body || !isValidRepoSource(body.repoSource)) {
    return NextResponse.json(
      {
        error: "repoSource must be one of 'public', 'oauth', or 'local'.",
        code: "INVALID_REPO_SOURCE",
      },
      { status: 400 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  const workspaceId = body.workspaceId?.trim() || undefined;

  // 1. Validate workspace ownership if workspaceId was provided
  if (workspaceId) {
    try {
      const ws = await getWorkspaceWithAccessCheck(workspaceId, {
        githubUserId: ghSession?.githubUserId,
        anonSessionId: anonSession?.anonSessionId,
      });
      if (ws.ownerType === "demo") {
        return NextResponse.json(
          {
            error: "The shared demo workspace is read-only.",
            code: "WORKSPACE_FORBIDDEN",
          },
          { status: 403 },
        );
      }
      if (ws.repoSource !== body.repoSource) {
        return NextResponse.json(
          {
            error: `Workspace repoSource ('${ws.repoSource}') does not match requested repoSource ('${body.repoSource}').`,
            code: "REPO_SOURCE_MISMATCH",
          },
          { status: 400 },
        );
      }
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
      if (err instanceof WorkspaceForbiddenError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: 403 },
        );
      }
      return NextResponse.json(
        {
          error: redactSecrets(
            err instanceof Error ? err.message : "Failed to verify workspace.",
          ),
          code: "WORKSPACE_ACCESS_ERROR",
        },
        { status: 500 },
      );
    }
  }

  // 2. Validate repository source & construct provider
  let provider: RepoProvider;
  let refreshedSession: GitHubSessionPayload | null = null;

  try {
    if (body.repoSource === "public") {
      const candidateUrl = body.repoUrl?.trim()
        ? body.repoUrl.trim()
        : body.repoFullName?.trim()
          ? `https://github.com/${body.repoFullName.trim()}`
          : "";
      if (!candidateUrl) {
        return NextResponse.json(
          {
            error: "repoUrl or repoFullName is required for public repositories.",
            code: "MISSING_REPO_URL",
          },
          { status: 400 },
        );
      }
      // Strict SSRF validation before provider instantiation
      parsePublicGitHubRepoUrl(candidateUrl);
      provider = createPublicGitHubProvider(candidateUrl);
    } else if (body.repoSource === "oauth") {
      if (!ghSession) {
        return NextResponse.json(
          {
            error: "GitHub authentication is required to index private repositories.",
            code: "GITHUB_AUTH_REQUIRED",
          },
          { status: 401 },
        );
      }
      if (!body.repoFullName?.trim()) {
        return NextResponse.json(
          {
            error: "repoFullName is required for OAuth private repositories.",
            code: "MISSING_REPO_FULL_NAME",
          },
          { status: 400 },
        );
      }
      provider = createOAuthGitHubProvider(
        body.repoFullName.trim(),
        ghSession,
        (updated) => {
          refreshedSession = updated;
        },
      );
    } else {
      provider = createLocalRepoProvider();
    }
  } catch (err) {
    if (err instanceof InvalidPublicGitHubUrlError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 },
      );
    }
    if (err instanceof LocalRepoProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to initialize repository provider.",
        ),
        code: "REPO_PROVIDER_ERROR",
      },
      { status: 400 },
    );
  }

  // 3. Pre-flight LLM credentials (BYOK headers or passcode fallback)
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

  // 4. Pre-flight tree & HEAD SHA fetch (allows OAuth 401 refresh Set-Cookie header before stream starts)
  let treeMeta: RepoTreeMetadata;
  try {
    treeMeta = await provider.getTreeAndHead(body.branch?.trim() || undefined);
  } catch (err) {
    if (err instanceof GitHubReauthRequiredError) {
      const res = NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 },
      );
      clearGitHubSessionCookie(res);
      return res;
    }
    if (err instanceof GitHubApiError) {
      return NextResponse.json(
        { error: redactSecrets(err.message), code: err.code },
        { status: err.status >= 400 && err.status < 600 ? err.status : 502 },
      );
    }
    if (err instanceof LocalRepoProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to read repository tree.",
        ),
        code: "REPO_TREE_FETCH_ERROR",
      },
      { status: 502 },
    );
  }

  const snapshotKey = buildRepoSnapshotKey(
    treeMeta.repoFullName,
    treeMeta.commitSha,
    INDEXER_VERSION,
  );
  const snapshotScope = {
    repoSource: body.repoSource,
    githubUserId:
      body.repoSource === "oauth" ? ghSession?.githubUserId : undefined,
    snapshotKey,
  };

  let snapshotPath: string;
  try {
    snapshotPath = resolveRepoSnapshotPath(snapshotScope);
  } catch (err) {
    if (err instanceof TenantIsolationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 403 },
      );
    }
    throw err;
  }

  const extraHeaders = buildCookieHeaders(refreshedSession);

  return createSSEResponse(
    async (emit, signal) => {
      if (signal.aborted) return;

      emit({
        event: "progress",
        data: {
          stage: "stage_0",
          step: "tree_loaded",
          detail: `Loaded ${treeMeta.treePaths.length} repository paths at ${treeMeta.commitSha.slice(0, 7)}.`,
          percent: 20,
        },
      });

      // Cache check (bypassed when forceRefresh is true)
      if (!body.forceRefresh) {
        const cached = await getRepoSnapshot(snapshotScope);
        if (cached) {
          if (workspaceId) {
            await updateWorkspaceFields(workspaceId, {
              repoSnapshotPath: snapshotPath,
              repoFullName: cached.repoFullName,
            });
          }

          emit({
            event: "stage_complete",
            data: {
              stage: "stage_0",
              cacheHit: true,
              payload: cached.repoGraph,
            },
          });

          emit({
            event: "complete",
            data: {
              workspaceId: workspaceId ?? "",
              summary: {
                repoFullName: cached.repoFullName,
                commitSha: cached.commitSha,
                repoSnapshotPath: snapshotPath,
                cacheHit: true,
                tokenCount: cached.tokenCount,
              },
            },
          });
          return;
        }
      }

      if (signal.aborted) return;

      // Deterministic 3-tier selection
      emit({
        event: "progress",
        data: {
          stage: "stage_0",
          step: "tier_selection",
          detail: "Selecting Tier 1 manifests and Tier 2 architecture anchors...",
          percent: 35,
        },
      });

      const tiers = selectRepositoryTiers(treeMeta.treePaths);
      const batchPaths = [...tiers.tier1Paths, ...tiers.tier2AnchorPaths];

      emit({
        event: "progress",
        data: {
          stage: "stage_0",
          step: "fetching_anchors",
          detail: `Fetching ${batchPaths.length} architecture anchor file(s) in a single batch...`,
          percent: 50,
        },
      });

      // Single batched file fetch (zero clone, 250-line cap)
      const files = await provider.getFilesBatch(batchPaths, {
        maxLines: STAGE_0_LIMITS.TIER2_FILE_MAX_LINES,
      });

      if (signal.aborted) return;

      const builtPrompt = buildStage0RepoGraphPrompt({
        repoFullName: treeMeta.repoFullName,
        defaultBranch: treeMeta.defaultBranch,
        commitSha: treeMeta.commitSha,
        canonicalManifest: tiers.canonicalManifest,
        tier1Paths: tiers.tier1Paths,
        tier2AnchorPaths: tiers.tier2AnchorPaths,
        files,
      });

      // Hard 35,000-token pre-flight budget enforcement
      const tokenCount = enforceTokenBudget(
        `${builtPrompt.system}\n${builtPrompt.prompt}`,
        STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING,
        "stage_0",
      );

      emit({
        event: "progress",
        data: {
          stage: "stage_0",
          step: "synthesizing_graph",
          detail: `Synthesizing RepoGraph (${tokenCount.toLocaleString()} est. tokens)...`,
          percent: 75,
        },
      });

      const synthesized = await generateStructuredObject({
        ctx: llmCtx,
        tier: "deep",
        schema: Stage0RepoGraphOutputSchema,
        system: builtPrompt.system,
        prompt: builtPrompt.prompt,
        temperature: 0,
        stage: "stage_0",
      });

      if (signal.aborted) return;

      const manifestSet = new Set(tiers.canonicalManifest);

      const sanitizedModuleMap = synthesized.moduleMap.map((mod) => {
        const filtered = filterPathsToManifest(mod.paths, manifestSet);
        return {
          ...mod,
          paths: filtered.length > 0 ? filtered : mod.paths.map(normalizeRepoPath),
        };
      });

      const sanitizedCapabilities =
        synthesized.productCapabilityMap.currentCapabilities.map((cap) => {
          const filtered = filterPathsToManifest(cap.relatedPaths, manifestSet);
          return {
            ...cap,
            relatedPaths:
              filtered.length > 0
                ? filtered
                : cap.relatedPaths.map(normalizeRepoPath),
          };
        });

      const repoGraph: RepoGraph = {
        repoFullName: treeMeta.repoFullName,
        defaultBranch: treeMeta.defaultBranch,
        commitSha: treeMeta.commitSha,
        indexerVersion: INDEXER_VERSION,
        tokenCount,
        canonicalManifest: tiers.canonicalManifest,
        selectedTier1Paths: tiers.tier1Paths,
        selectedTier2Paths: tiers.tier2AnchorPaths,
        moduleMap: sanitizedModuleMap,
        dataModelSummary: synthesized.dataModelSummary,
        architecturalGuardrails: synthesized.architecturalGuardrails,
        productCapabilityMap: {
          productSummary: synthesized.productCapabilityMap.productSummary,
          currentCapabilities: sanitizedCapabilities,
          explicitNonCapabilities:
            synthesized.productCapabilityMap.explicitNonCapabilities,
        },
      };

      // Strictly persist ONLY metadata + RepoGraph (NEVER raw source code files!)
      const snapshotDoc: RepoSnapshotDoc = {
        repoFullName: treeMeta.repoFullName,
        commitSha: treeMeta.commitSha,
        indexerVersion: INDEXER_VERSION,
        canonicalManifest: tiers.canonicalManifest,
        repoGraph,
        tokenCount,
        createdAt: new Date().toISOString(),
      };

      const savedPath = await saveRepoSnapshot({
        ...snapshotScope,
        doc: snapshotDoc,
      });

      if (workspaceId) {
        await updateWorkspaceFields(workspaceId, {
          repoSnapshotPath: savedPath,
          repoFullName: treeMeta.repoFullName,
        });
      }

      emit({
        event: "stage_complete",
        data: {
          stage: "stage_0",
          cacheHit: false,
          payload: repoGraph,
        },
      });

      emit({
        event: "complete",
        data: {
          workspaceId: workspaceId ?? "",
          summary: {
            repoFullName: treeMeta.repoFullName,
            commitSha: treeMeta.commitSha,
            repoSnapshotPath: savedPath,
            cacheHit: false,
            tokenCount,
            moduleCount: repoGraph.moduleMap.length,
          },
        },
      });
    },
    extraHeaders,
    { requestSignal: req.signal },
  );
}
