import { NextRequest, NextResponse } from "next/server";
import { resolveInteractiveLLMContext } from "@/lib/ingest/helpers";
import {
  consumeHostedAI,
  HostedAIError,
  hostedAIErrorResponse,
} from "@/lib/billing/hostedAI";
import { INDEXER_VERSION, STAGE_0_LIMITS } from "@/lib/constants";
import {
  buildRepoSnapshotKey,
  getRepoSnapshot,
  getWorkspaceWithAccessCheck,
  resolveRepoSnapshotPath,
  saveRepoSnapshot,
  TenantIsolationError,
  updateWorkspaceFields,
  updateWorkspaceRepoSnapshot,
  workspaceExists,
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
} from "@/lib/llm/structuredClient";
import {
  createOAuthGitHubProvider,
  createPublicGitHubProvider,
  ensureFreshGitHubSession,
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
  attachGitHubSessionCookie,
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
  ProjectRepoRef,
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
  const projectId = body.projectId?.trim() || undefined;
  const rawWorkspaceId = body.workspaceId?.trim() || undefined;

  if (projectId && rawWorkspaceId && projectId !== rawWorkspaceId) {
    return NextResponse.json(
      {
        error: "projectId and workspaceId must match when both are provided.",
        code: "CONFLICTING_PROJECT_ID",
      },
      { status: 400 },
    );
  }

  const workspaceId = projectId ?? rawWorkspaceId;
  const isExplicitProjectTarget = Boolean(projectId);

  // Resolve requested repository identifier early (including strict SSRF validation for public URLs)
  let publicCandidateUrl: string | undefined;
  let requestedRepoFullName: string | undefined;
  if (body.repoSource === "public") {
    publicCandidateUrl = body.repoUrl?.trim()
      ? body.repoUrl.trim()
      : body.repoFullName?.trim()
        ? `https://github.com/${body.repoFullName.trim()}`
        : "";
    if (!publicCandidateUrl) {
      return NextResponse.json(
        {
          error: "repoUrl or repoFullName is required for public repositories.",
          code: "MISSING_REPO_URL",
        },
        { status: 400 },
      );
    }
    try {
      requestedRepoFullName = parsePublicGitHubRepoUrl(publicCandidateUrl).fullName;
    } catch (err) {
      if (err instanceof InvalidPublicGitHubUrlError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: 400 },
        );
      }
      throw err;
    }
  } else {
    requestedRepoFullName = body.repoFullName?.trim() || undefined;
  }

  // 1. Validate workspace/project ownership (and attached repo ref for projects)
  let matchedRepoRef: ProjectRepoRef | null = null;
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

      if (isExplicitProjectTarget || ws.repos.length > 1) {
        if (!requestedRepoFullName) {
          return NextResponse.json(
            {
              error:
                "repoFullName (or repoUrl for public repositories) is required when indexing a project repository.",
              code: "MISSING_REPO_FULL_NAME",
            },
            { status: 400 },
          );
        }
        const targetKey = requestedRepoFullName.toLowerCase();
        matchedRepoRef =
          ws.repos.find((r) => r.repoFullName.toLowerCase() === targetKey) ??
          null;
        if (!matchedRepoRef) {
          return NextResponse.json(
            {
              error: `Repository '${requestedRepoFullName}' is not attached to this project.`,
              code: "PROJECT_REPO_NOT_FOUND",
            },
            { status: 404 },
          );
        }
        if (matchedRepoRef.repoSource !== body.repoSource) {
          return NextResponse.json(
            {
              error: `Project repository '${matchedRepoRef.repoFullName}' uses repoSource '${matchedRepoRef.repoSource}', not '${body.repoSource}'.`,
              code: "REPO_SOURCE_MISMATCH",
            },
            { status: 400 },
          );
        }
      } else {
        if (
          requestedRepoFullName &&
          ws.repos.length === 1 &&
          ws.repos[0].repoFullName.toLowerCase() ===
            requestedRepoFullName.toLowerCase()
        ) {
          matchedRepoRef = ws.repos[0];
        }
        const expectedSource = matchedRepoRef?.repoSource ?? ws.repoSource;
        if (expectedSource !== body.repoSource) {
          return NextResponse.json(
            {
              error: `Workspace repoSource ('${expectedSource}') does not match requested repoSource ('${body.repoSource}').`,
              code: "REPO_SOURCE_MISMATCH",
            },
            { status: 400 },
          );
        }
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

  // 2. Validate repository source & construct non-OAuth provider
  let provider: RepoProvider | null = null;
  let oauthRepoFullName: string | null = null;
  let refreshedSession: GitHubSessionPayload | null = null;

  try {
    if (body.repoSource === "public") {
      provider = createPublicGitHubProvider(publicCandidateUrl!);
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
      oauthRepoFullName = parsePublicGitHubRepoUrl(
        `https://github.com/${body.repoFullName.trim()}`,
      ).fullName;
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

  // 3. Pre-flight LLM credentials (BYOK headers -> saved key -> hosted AI)
  let llmCtx: LLMExecutionContext;
  try {
    const resolved = await resolveInteractiveLLMContext(req, ghSession?.githubUserId);
    if (resolved.hosted) {
      const grant = await consumeHostedAI({
        req,
        githubUserId: ghSession?.githubUserId,
        anonSessionId: anonSession?.anonSessionId,
        kind: "analysis",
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

  // 4. Pre-flight proactive OAuth refresh + tree & HEAD SHA fetch (allows Set-Cookie before stream starts)
  let treeMeta: RepoTreeMetadata;
  try {
    if (body.repoSource === "oauth" && ghSession && oauthRepoFullName) {
      const ensured = await ensureFreshGitHubSession(ghSession);
      if (ensured.refreshed) {
        refreshedSession = ensured.session;
      }
      provider = createOAuthGitHubProvider(
        oauthRepoFullName,
        ensured.session,
        (updated) => {
          refreshedSession = updated;
        },
      );
    }
    treeMeta = await provider!.getTreeAndHead(
      body.branch?.trim() || matchedRepoRef?.defaultBranch || undefined,
    );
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
            err instanceof Error ? err.message : "Failed to read repository tree.",
          ),
          code: "REPO_TREE_FETCH_ERROR",
        },
        { status: 502 },
      ),
      refreshedSession,
    );
  }

  const activeProvider = provider!;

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
      return attachGitHubSessionCookie(
        NextResponse.json(
          { error: err.message, code: err.code },
          { status: 403 },
        ),
        refreshedSession,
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

      const emitProjectDeleted = () => {
        emit({
          event: "error",
          data: {
            code: "PROJECT_DELETED",
            message: "This project was deleted while indexing was running.",
            retryable: false,
          },
        });
      };

      const persistWorkspaceSnapshot = async (
        persistedPath: string,
        repoFullName: string,
        defaultBranch?: string,
      ): Promise<boolean> => {
        if (!workspaceId) return true;
        try {
          if (matchedRepoRef) {
            await updateWorkspaceRepoSnapshot(
              workspaceId,
              matchedRepoRef.repoFullName,
              persistedPath,
              defaultBranch,
            );
            return true;
          }
          await updateWorkspaceFields(workspaceId, {
            repoSnapshotPath: persistedPath,
            repoFullName,
          });
          return true;
        } catch (err) {
          if (err instanceof WorkspaceNotFoundError) {
            emitProjectDeleted();
            return false;
          }
          throw err;
        }
      };

      // Cache check (bypassed when forceRefresh is true)
      if (!body.forceRefresh) {
        const cached = await getRepoSnapshot(snapshotScope);
        if (cached) {
          const persisted = await persistWorkspaceSnapshot(
            snapshotPath,
            cached.repoFullName,
            cached.repoGraph.defaultBranch || treeMeta.defaultBranch,
          );
          if (!persisted) return;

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
      const files = await activeProvider.getFilesBatch(batchPaths, {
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

      if (workspaceId && !(await workspaceExists(workspaceId))) {
        emitProjectDeleted();
        return;
      }

      const savedPath = await saveRepoSnapshot({
        ...snapshotScope,
        doc: snapshotDoc,
      });

      const persisted = await persistWorkspaceSnapshot(
        savedPath,
        treeMeta.repoFullName,
        treeMeta.defaultBranch,
      );
      if (!persisted) return;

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
