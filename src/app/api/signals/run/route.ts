import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  consumeHostedAI,
  HostedAIError,
  hostedAIErrorResponse,
} from "@/lib/billing/hostedAI";
import { INTERACTIVE_RUN_BUDGET_MS, STAGE_1_LIMITS } from "@/lib/constants";
import {
  buildAssembledSignalRun,
  getHydratedWorkspace,
  PayloadTooLargeError as FirestorePayloadTooLargeError,
  storeManualFeedbackItems,
  syncWorkspacePendingSummary,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  deduplicateSignals,
  PayloadTooLargeError as EnginePayloadTooLargeError,
  scrubFeedbackInput,
  utf8ByteLength,
} from "@/lib/engine";
import { processPendingFeedbackInternal } from "@/lib/ingest/core";
import {
  collectIndexedRepoGraphs,
  resolveInteractiveLLMContext,
} from "@/lib/ingest/helpers";
import {
  acquireProcessingLease,
  ProcessingInProgressError,
  releaseProcessingLease,
} from "@/lib/ingest/lease";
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
import type {
  HydratedWorkspacePayload,
  RunSignalsRequest,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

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

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  const viewer = {
    githubUserId: ghSession?.githubUserId,
    anonSessionId: anonSession?.anonSessionId,
  };

  // 1. Pre-flight workspace ownership check + RepoGraph load
  let hydrated: HydratedWorkspacePayload;
  try {
    hydrated = await getHydratedWorkspace(workspaceId, viewer);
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

  if (
    hydrated.workspace.repos.length > 0 &&
    collectIndexedRepoGraphs(hydrated).length === 0
  ) {
    return NextResponse.json(
      {
        error:
          "At least one repository must be indexed (Stage 0) before running customer signal analysis.",
        code: "REPO_NOT_INDEXED",
      },
      { status: 400 },
    );
  }

  // 2. Optional inline submission validation (150 KB cap + non-empty after scrub)
  const hasRawText =
    typeof body.rawText === "string" && body.rawText.trim().length > 0;
  const hasRows = Array.isArray(body.rows) && body.rows.length > 0;
  let redactedSecretsCount = 0;
  let strippedNoiseLinesCount = 0;

  if (hasRawText || hasRows) {
    try {
      const scrubCheck = scrubFeedbackInput({
        rawText: body.rawText,
        rows: body.rows,
        defaultSourceLabel: body.sourceLabel,
      });
      redactedSecretsCount = scrubCheck.redactedSecretsCount;
      strippedNoiseLinesCount = scrubCheck.strippedNoiseLinesCount;
      if (scrubCheck.scrubbedBuffer.trim().length === 0) {
        return NextResponse.json(
          {
            error:
              "No substantive customer feedback remained after stripping greetings, signatures, and low-signal replies.",
            code: "EMPTY_FEEDBACK_AFTER_SCRUB",
          },
          { status: 400 },
        );
      }
    } catch (err) {
      if (err instanceof EnginePayloadTooLargeError) {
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
  }

  // 3. Pre-flight LLM credentials check (session headers -> saved account key -> hosted AI)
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

  // 4. Acquire per-project lease before mutating or opening SSE (409 on contention)
  const holder = `manual_${crypto.randomBytes(8).toString("hex")}`;
  const lease = await acquireProcessingLease(workspaceId, holder, {
    bypassDailyCap: true,
  });
  if (!lease.acquired) {
    const busy = new ProcessingInProgressError();
    return NextResponse.json({ error: busy.message, code: busy.code }, { status: 409 });
  }

  // 5. Optionally store new feedback items first
  let storedResult = { added: 0, duplicates: 0, pendingCount: hydrated.pendingCount };
  if (hasRawText || hasRows) {
    try {
      storedResult = await storeManualFeedbackItems(workspaceId, viewer, {
        rawText: body.rawText,
        rows: body.rows,
        sourceLabel: body.sourceLabel,
      });
    } catch (err) {
      await releaseProcessingLease(workspaceId, holder).catch(() => {});
      if (err instanceof FirestorePayloadTooLargeError) {
        return NextResponse.json(
          {
            error: err.message,
            code: err.code,
            maxBytes: STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES,
          },
          { status: 413 },
        );
      }
      if (err instanceof WorkspaceNotFoundError) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: 404 });
      }
      return NextResponse.json(
        {
          error: redactSecrets(
            err instanceof Error ? err.message : "Failed to store feedback items.",
          ),
          code: "FEEDBACK_STORE_FAILED",
        },
        { status: 500 },
      );
    }
  }

  return createSSEResponse(
    async (emit, signal) => {
      try {
        if (signal.aborted) return;

        const batchSummary = await withSavedKeyOutcome(
          viaAccount ? ghSession?.githubUserId : undefined,
          llmCtx,
          () =>
            processPendingFeedbackInternal(workspaceId, llmCtx, {
              skipLease: true,
              signal,
              deadlineMs: Date.now() + INTERACTIVE_RUN_BUDGET_MS,
              onProgress: (p) => {
                emit({
                  event: "progress",
                  data: {
                    stage: p.step === "clustering" || p.step === "assigning_issues" ? "stage_2" : "stage_1",
                    step: p.step,
                    detail: p.detail,
                    percent: p.percent,
                  },
                });
              },
            }),
        );

        if (signal.aborted) return;
        if (batchSummary.skippedReason === "aborted") {
          emit({
            event: "error",
            data: {
              code: "RUN_TIMEOUT",
              message:
                "Processing took too long and was stopped. Your feedback is still waiting; try again.",
              retryable: true,
            },
          });
          return;
        }

        const assembled = await buildAssembledSignalRun(workspaceId, hydrated.workspace);
        const pendingSummary = await syncWorkspacePendingSummary(workspaceId);
        const runDoc = assembled.run;
        const signalUnits = runDoc?.signalUnits ?? [];
        const clusters = runDoc?.clusters ?? [];
        const dedup = deduplicateSignals(signalUnits);
        const cacheHit = batchSummary.processedItems === 0;
        const feedbackBytesUsed = runDoc?.rawInputTruncated
          ? utf8ByteLength(runDoc.rawInputTruncated)
          : 0;

        emit({
          event: "stage_complete",
          data: {
            stage: "stage_1",
            cacheHit,
            payload: {
              signalUnits,
              authorDedupVerified: runDoc?.authorDedupVerified ?? dedup.authorDedupVerified,
              uniqueAccountCount: dedup.uniqueAccountCount,
              dedupedPairsCount: dedup.dedupedPairsCount,
              redactedSecretsCount,
              strippedNoiseLinesCount,
            },
          },
        });

        emit({
          event: "stage_complete",
          data: {
            stage: "stage_2",
            cacheHit,
            payload: runDoc,
          },
        });

        emit({
          event: "complete",
          data: {
            workspaceId,
            summary: {
              runId: runDoc?.id ?? null,
              cacheHit,
              addedItems: storedResult.added,
              duplicateItems: storedResult.duplicates,
              processedItems: batchSummary.processedItems,
              newSignals: batchSummary.newSignals,
              newIssueIds: batchSummary.newIssueIds,
              updatedIssueIds: batchSummary.updatedIssueIds,
              skippedReason: batchSummary.skippedReason,
              pendingCount: pendingSummary.pendingCount,
              storedCount: pendingSummary.storedCount,
              totalSignals: signalUnits.length,
              verifiedSignals: signalUnits.filter((s) => s.verified).length,
              quarantinedSignals: signalUnits.filter((s) => !s.verified).length,
              clusterCount: clusters.length,
              authorDedupVerified: runDoc?.authorDedupVerified ?? dedup.authorDedupVerified,
              feedbackBytesUsed,
            },
          },
        });
      } catch (err) {
        if (err instanceof WorkspaceNotFoundError) {
          emit({
            event: "error",
            data: {
              code: "PROJECT_DELETED",
              message: "This project was deleted while signal analysis was running.",
              retryable: false,
            },
          });
          return;
        }
        throw err;
      } finally {
        await releaseProcessingLease(workspaceId, holder).catch(() => {});
      }
    },
    undefined,
    { requestSignal: req.signal },
  );
}
