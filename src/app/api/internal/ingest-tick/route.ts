import crypto from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { NextRequest, NextResponse } from "next/server";
import { consumeHostedAI, HostedAIError } from "@/lib/billing/hostedAI";
import { isProActive } from "@/lib/billing/plan";
import { INGEST_TICK_LIMITS } from "@/lib/constants";
import { updateWorkspaceBackground } from "@/lib/db/firestore";
import { acquireIngestLease, releaseIngestLease } from "@/lib/db/ingestLeases";
import {
  listWorkspacesWithPendingFeedback,
  processPendingFeedback,
  type IngestBatchSummary,
} from "@/lib/ingest";
import {
  recordBackgroundLLMOutcome,
  resolveBackgroundLLMContext,
} from "@/lib/llm/backgroundContext";
import type { LLMExecutionContext } from "@/lib/llm/structuredClient";
import { redactSecrets } from "@/lib/security/crypto";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

type ProjectTickStatus =
  | "processed"
  | "skipped_no_model"
  | "skipped_unindexed"
  | "skipped_plan"
  | "locked"
  | "daily_cap"
  | "deferred"
  | "error";

interface ProjectTickResult {
  workspaceId: string;
  status: ProjectTickStatus;
  summary?: IngestBatchSummary;
  error?: string;
}

const oidcClient = new OAuth2Client();

function errorResponse(status: number, code: string, error: string): NextResponse {
  return NextResponse.json({ error, code }, { status, headers: NO_STORE });
}

/**
 * Accepts only a Google-signed OIDC ID token whose audience is this endpoint and whose
 * verified email is the dedicated Cloud Scheduler service account. Returns an error response or null.
 */
async function verifySchedulerRequest(req: NextRequest): Promise<NextResponse | null> {
  const audience = process.env.INGEST_TICK_AUDIENCE?.trim();
  const expectedEmail = process.env.INGEST_TICK_SA_EMAIL?.trim();
  if (!audience || !expectedEmail) {
    return errorResponse(503, "INGEST_TICK_UNCONFIGURED", "Background ingestion is not configured.");
  }

  const idToken = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!idToken) {
    return errorResponse(401, "UNAUTHORIZED", "Missing bearer ID token.");
  }

  let email: string | undefined;
  let emailVerified: boolean | undefined;
  try {
    const ticket = await oidcClient.verifyIdToken({ idToken, audience });
    ({ email, email_verified: emailVerified } = ticket.getPayload() ?? {});
  } catch {
    return errorResponse(401, "UNAUTHORIZED", "Invalid ID token.");
  }

  if (!emailVerified || email !== expectedEmail) {
    return errorResponse(403, "FORBIDDEN", "ID token is not from the scheduler service account.");
  }
  return null;
}

async function recordSkipBackoff(
  workspaceId: string,
  skipReason: "no_model" | "repo_not_indexed" | "plan_required",
  backoffMs: number,
): Promise<void> {
  await updateWorkspaceBackground(workspaceId, {
    nextEligibleAt: new Date(Date.now() + backoffMs).toISOString(),
    skipReason,
  }).catch(() => {});
}

async function runProject(
  workspaceId: string,
  ownerGithubUserId: string,
  hasIndexedRepo: boolean | undefined,
  holder: string,
  tickDeadline: number,
): Promise<ProjectTickResult> {
  if (hasIndexedRepo === false) {
    await recordSkipBackoff(
      workspaceId,
      "repo_not_indexed",
      INGEST_TICK_LIMITS.SKIP_BACKOFF_UNINDEXED_MS,
    );
    return { workspaceId, status: "skipped_unindexed" };
  }

  if (!(await isProActive(ownerGithubUserId))) {
    await recordSkipBackoff(
      workspaceId,
      "plan_required",
      INGEST_TICK_LIMITS.SKIP_BACKOFF_NO_MODEL_MS,
    );
    return { workspaceId, status: "skipped_plan" };
  }

  const bgCtx = await resolveBackgroundLLMContext(ownerGithubUserId);
  const lease = await acquireIngestLease(workspaceId, holder);
  if (!lease.acquired) return { workspaceId, status: lease.reason };

  let llm: LLMExecutionContext = bgCtx;
  if (bgCtx.provider === "vertex") {
    try {
      const grant = await consumeHostedAI({
        githubUserId: ownerGithubUserId,
        kind: "analysis",
      });
      llm = grant.ctx;
    } catch (err) {
      await releaseIngestLease(workspaceId, holder);
      if (err instanceof HostedAIError) {
        await recordSkipBackoff(
          workspaceId,
          "no_model",
          INGEST_TICK_LIMITS.SKIP_BACKOFF_NO_MODEL_MS,
        );
        return { workspaceId, status: "skipped_no_model" };
      }
      throw err;
    }
  }

  try {
    const summary = await processPendingFeedback(workspaceId, llm, {
      maxItems: INGEST_TICK_LIMITS.MAX_ITEMS_PER_PROJECT,
      deadlineMs: Math.min(tickDeadline, Date.now() + INGEST_TICK_LIMITS.PER_PROJECT_BUDGET_MS),
    });
    if (summary.skippedReason === "repo_not_indexed") {
      await recordSkipBackoff(
        workspaceId,
        "repo_not_indexed",
        INGEST_TICK_LIMITS.SKIP_BACKOFF_UNINDEXED_MS,
      );
      return { workspaceId, status: "skipped_unindexed", summary };
    }
    if (summary.processedItems > 0) {
      await recordBackgroundLLMOutcome(ownerGithubUserId, llm, null);
    }
    return { workspaceId, status: "processed", summary };
  } catch (err) {
    await recordBackgroundLLMOutcome(ownerGithubUserId, llm, err);
    return {
      workspaceId,
      status: "error",
      error: redactSecrets(err instanceof Error ? err.message : "Ingestion failed."),
    };
  } finally {
    await releaseIngestLease(workspaceId, holder);
  }
}

/** Cloud Scheduler tick: processes a bounded batch of pending feedback per project. */
export async function POST(req: NextRequest): Promise<Response> {
  const denied = await verifySchedulerRequest(req);
  if (denied) return denied;

  const startedAt = Date.now();
  const tickDeadline = startedAt + INGEST_TICK_LIMITS.TICK_BUDGET_MS;
  const holder = `tick_${crypto.randomBytes(8).toString("hex")}`;
  const candidates = (
    await listWorkspacesWithPendingFeedback(INGEST_TICK_LIMITS.MAX_CANDIDATES_PER_TICK)
  ).slice(0, INGEST_TICK_LIMITS.MAX_CANDIDATES_PER_TICK);

  const results: ProjectTickResult[] = [];
  let attempted = 0;
  for (const { workspaceId, ownerGithubUserId, hasIndexedRepo } of candidates) {
    if (attempted >= INGEST_TICK_LIMITS.MAX_PROJECTS_PER_TICK) break;
    if (tickDeadline - Date.now() < INGEST_TICK_LIMITS.MIN_PROJECT_BUDGET_MS) {
      results.push({ workspaceId, status: "deferred" });
      break;
    }
    try {
      const result = await runProject(
        workspaceId,
        ownerGithubUserId,
        hasIndexedRepo,
        holder,
        tickDeadline,
      );
      results.push(result);
      if (result.status === "processed" || result.status === "error") {
        attempted++;
      }
    } catch (err) {
      results.push({
        workspaceId,
        status: "error",
        error: redactSecrets(err instanceof Error ? err.message : "Tick step failed."),
      });
      attempted++;
    }
  }

  const counts: Partial<Record<ProjectTickStatus, number>> = {};
  for (const { status } of results) {
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return NextResponse.json(
    { startedAt, durationMs: Date.now() - startedAt, counts, results },
    { headers: NO_STORE },
  );
}
