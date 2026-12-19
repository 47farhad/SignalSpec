import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  consumeHostedAI,
  HostedAIError,
  hostedAIErrorResponse,
} from "@/lib/billing/hostedAI";
import { DEMO_WORKSPACE_ID } from "@/lib/constants";
import {
  buildAssembledSignalRun,
  getHydratedWorkspace,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  collectIndexedRepoGraphs,
  resolveInteractiveLLMContext,
} from "@/lib/ingest/helpers";
import {
  acquireProcessingLease,
  ProcessingInProgressError,
  releaseProcessingLease,
} from "@/lib/ingest/lease";
import { rebuildProjectIssues } from "@/lib/ingest/rebuild";
import { withSavedKeyOutcome } from "@/lib/llm/backgroundContext";
import { createSSEResponse } from "@/lib/llm/sse";
import {
  DemoRateLimitExceededError,
  ForbiddenConsumerOAuthTokenError,
  type LLMExecutionContext,
} from "@/lib/llm/structuredClient";
import {
  readAnonSession,
  readGitHubSession,
  redactSecrets,
} from "@/lib/security/crypto";
import type { HydratedWorkspacePayload } from "@/types/signalspec";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const projectId = id?.trim();
  if (!projectId) {
    return NextResponse.json(
      { error: "Project ID is required.", code: "INVALID_PROJECT_ID" },
      { status: 400 },
    );
  }

  if (projectId === DEMO_WORKSPACE_ID) {
    return NextResponse.json(
      { error: "The demo project is read-only.", code: "WORKSPACE_FORBIDDEN" },
      { status: 403 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  if (!ghSession && !anonSession) {
    return NextResponse.json(
      { error: "Authentication is required.", code: "AUTH_REQUIRED" },
      { status: 401 },
    );
  }

  let hydrated: HydratedWorkspacePayload;
  try {
    hydrated = await getHydratedWorkspace(projectId, {
      githubUserId: ghSession?.githubUserId,
      anonSessionId: anonSession?.anonSessionId,
    });
  } catch (err) {
    if (err instanceof WorkspaceNotFoundError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 404 });
    }
    if (err instanceof WorkspaceExpiredError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 410 });
    }
    if (err instanceof WorkspaceForbiddenError || err instanceof TenantIsolationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 403 });
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to load project.",
        ),
        code: "WORKSPACE_LOAD_FAILED",
      },
      { status: 500 },
    );
  }

  if (hydrated.workspace.ownerType === "demo") {
    return NextResponse.json(
      { error: "The demo project is read-only.", code: "WORKSPACE_FORBIDDEN" },
      { status: 403 },
    );
  }

  if (collectIndexedRepoGraphs(hydrated).length === 0) {
    return NextResponse.json(
      {
        error:
          "At least one repository must be indexed (Stage 0) before rebuilding issues.",
        code: "REPO_NOT_INDEXED",
      },
      { status: 400 },
    );
  }

  let llmCtx: LLMExecutionContext;
  let viaAccount = false;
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
      viaAccount = resolved.viaAccount;
    }
  } catch (err) {
    if (err instanceof HostedAIError) {
      return hostedAIErrorResponse(err);
    }
    if (err instanceof ForbiddenConsumerOAuthTokenError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    if (err instanceof DemoRateLimitExceededError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 429 });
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

  const holder = `rebuild_${crypto.randomBytes(8).toString("hex")}`;
  const lease = await acquireProcessingLease(projectId, holder, { bypassDailyCap: true });
  if (!lease.acquired) {
    const busy = new ProcessingInProgressError();
    return NextResponse.json({ error: busy.message, code: busy.code }, { status: 409 });
  }

  return createSSEResponse(
    async (emit, signal) => {
      try {
        if (signal.aborted) return;
        const result = await withSavedKeyOutcome(
          viaAccount ? ghSession?.githubUserId : undefined,
          llmCtx,
          () =>
            rebuildProjectIssues(projectId, llmCtx, {
              signal,
              onProgress: (p) => {
                emit({
                  event: "progress",
                  data: { stage: "rebuild", step: p.step, detail: p.detail, percent: p.percent },
                });
              },
            }),
        );

        if (signal.aborted) return;

        const assembled = await buildAssembledSignalRun(projectId, hydrated.workspace);
        emit({
          event: "stage_complete",
          data: {
            stage: "rebuild",
            cacheHit: false,
            payload: assembled.run,
          },
        });
        emit({
          event: "complete",
          data: {
            workspaceId: projectId,
            summary: { ...result },
          },
        });
      } finally {
        await releaseProcessingLease(projectId, holder).catch(() => {});
      }
    },
    undefined,
    { requestSignal: req.signal },
  );
}
