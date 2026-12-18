/**
 * SignalSpec — Incremental Background Feedback Ingestion Pipeline
 *
 * Exports the exact 3-symbol contract wired into `src/lib/ingest/index.ts`.
 */

import { listWorkspacesWithPendingFeedbackFromDb } from "@/lib/db/firestore";
import type { LLMExecutionContext } from "@/lib/llm/structuredClient";
import { processPendingFeedbackInternal } from "./core";

export interface IngestBatchSummary {
  workspaceId: string;
  processedItems: number;
  newSignals: number;
  newIssueIds: string[];
  updatedIssueIds: string[];
  skippedReason?: string;
}

export interface PendingWorkspaceCandidate {
  workspaceId: string;
  ownerGithubUserId: string;
  hasIndexedRepo?: boolean;
}

export async function listWorkspacesWithPendingFeedback(
  limit: number,
  nowMs?: number,
): Promise<PendingWorkspaceCandidate[]> {
  return listWorkspacesWithPendingFeedbackFromDb(limit, nowMs);
}

export async function processPendingFeedback(
  workspaceId: string,
  llm: LLMExecutionContext,
  opts?: {
    maxItems?: number;
    deadlineMs?: number;
    onProgress?: (e: { step: string; detail: string; percent: number }) => void;
  },
): Promise<IngestBatchSummary> {
  return processPendingFeedbackInternal(workspaceId, llm, opts);
}
