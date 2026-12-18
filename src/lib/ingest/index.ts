/**
 * SignalSpec — Incremental Background Feedback Ingestion (pipeline contract)
 *
 * Called by `POST /api/internal/ingest-tick`, which already holds the project's
 * `ingestState/lease`, so processing here skips re-acquiring it.
 */

import type { LLMExecutionContext } from "@/lib/llm/structuredClient";
import { processPendingFeedbackInternal } from "./core";

export { listWorkspacesWithPendingFeedback } from "./pipeline";
export type { IngestBatchSummary } from "./pipeline";

export interface ProcessPendingFeedbackOptions {
  maxItems?: number;
  /** Absolute Unix epoch ms by which the batch must return (remaining items stay pending). */
  deadlineMs?: number;
}

/** Processes one bounded batch of a workspace's pending feedback; caller must hold the lease. */
export function processPendingFeedback(
  workspaceId: string,
  llm: LLMExecutionContext,
  opts?: ProcessPendingFeedbackOptions,
) {
  return processPendingFeedbackInternal(workspaceId, llm, { ...opts, skipLease: true });
}
