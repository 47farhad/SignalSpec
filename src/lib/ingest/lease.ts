/**
 * Per-project processing lease shared by background ticks and manual runs.
 *
 * Operates transactionally on `workspaces/{workspaceId}/ingestState/lease`
 * (the same `IngestLeaseDoc` used by `src/lib/db/ingestLeases.ts`).
 */

import {
  ACCOUNT_COLLECTIONS,
  FIRESTORE_COLLECTIONS,
  INGEST_TICK_LIMITS,
} from "@/lib/constants";
import { runDocTransaction } from "@/lib/db/firestore";
import type { IngestLeaseDoc } from "@/types/signalspec";

export class ProcessingInProgressError extends Error {
  readonly status = 409 as const;
  readonly code = "PROCESSING_IN_PROGRESS" as const;

  constructor(
    message = "Feedback processing or rebuild is already running for this project.",
  ) {
    super(message);
    this.name = "ProcessingInProgressError";
  }
}

export type ProcessingLeaseResult =
  | { acquired: true }
  | { acquired: false; reason: "locked" | "daily_cap" };

function leaseDocPath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${ACCOUNT_COLLECTIONS.INGEST_STATE}/lease`;
}

/**
 * Acquires the per-project processing lease in a Firestore transaction.
 * Manual callers pass `bypassDailyCap: true` so interactive runs are not blocked
 * by the scheduled tick's daily cap while still preventing concurrent runs.
 */
export async function acquireProcessingLease(
  workspaceId: string,
  holder: string,
  opts?: { bypassDailyCap?: boolean; ttlMs?: number; nowMs?: number },
): Promise<ProcessingLeaseResult> {
  const nowMs = opts?.nowMs ?? Date.now();
  const ttlMs = opts?.ttlMs ?? INGEST_TICK_LIMITS.LEASE_TTL_MS;
  const day = new Date(nowMs).toISOString().slice(0, 10);

  return runDocTransaction(async (tx) => {
    const lease = await tx.get<IngestLeaseDoc>(leaseDocPath(workspaceId));
    if (lease && lease.expiresAt > nowMs && lease.holder !== holder) {
      return { acquired: false, reason: "locked" } as const;
    }

    const runsToday = lease?.day === day ? lease.runsToday : 0;
    if (!opts?.bypassDailyCap && runsToday >= INGEST_TICK_LIMITS.MAX_RUNS_PER_PROJECT_PER_DAY) {
      return { acquired: false, reason: "daily_cap" } as const;
    }

    tx.set<IngestLeaseDoc>(leaseDocPath(workspaceId), {
      holder,
      expiresAt: nowMs + ttlMs,
      day,
      runsToday: opts?.bypassDailyCap ? runsToday : runsToday + 1,
    });
    return { acquired: true } as const;
  });
}

/** Releases the lease only if `holder` still owns it (preserving `runsToday`). */
export async function releaseProcessingLease(
  workspaceId: string,
  holder: string,
): Promise<void> {
  await runDocTransaction(async (tx) => {
    const lease = await tx.get<IngestLeaseDoc>(leaseDocPath(workspaceId));
    if (lease?.holder === holder) {
      tx.set<IngestLeaseDoc>(leaseDocPath(workspaceId), { ...lease, expiresAt: 0 });
    }
  });
}
