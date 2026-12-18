/**
 * SignalSpec — Background Ingestion Lease & Daily Run Cap
 *
 * One transactional doc per workspace (`workspaces/{id}/ingestState/lease`) makes overlapping
 * scheduler ticks safe: a project is processed only by the tick holding an unexpired lease,
 * and at most `MAX_RUNS_PER_PROJECT_PER_DAY` leases are granted per UTC day.
 */

import {
  ACCOUNT_COLLECTIONS,
  FIRESTORE_COLLECTIONS,
  INGEST_TICK_LIMITS,
} from "@/lib/constants";
import { runDocTransaction } from "@/lib/db/firestore";
import type { IngestLeaseDoc } from "@/types/signalspec";

export type IngestLeaseResult =
  | { acquired: true }
  | { acquired: false; reason: "locked" | "daily_cap" };

function leasePath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${ACCOUNT_COLLECTIONS.INGEST_STATE}/lease`;
}

export async function acquireIngestLease(
  workspaceId: string,
  holder: string,
  nowMs: number = Date.now(),
): Promise<IngestLeaseResult> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return runDocTransaction(async (tx) => {
    const lease = await tx.get<IngestLeaseDoc>(leasePath(workspaceId));
    if (lease && lease.expiresAt > nowMs && lease.holder !== holder) {
      return { acquired: false, reason: "locked" } as const;
    }
    const runsToday = lease?.day === day ? lease.runsToday : 0;
    if (runsToday >= INGEST_TICK_LIMITS.MAX_RUNS_PER_PROJECT_PER_DAY) {
      return { acquired: false, reason: "daily_cap" } as const;
    }
    tx.set<IngestLeaseDoc>(leasePath(workspaceId), {
      holder,
      expiresAt: nowMs + INGEST_TICK_LIMITS.LEASE_TTL_MS,
      day,
      runsToday: runsToday + 1,
    });
    return { acquired: true } as const;
  });
}

/** Frees the lease if `holder` still owns it (keeps the daily run count). */
export async function releaseIngestLease(
  workspaceId: string,
  holder: string,
): Promise<void> {
  await runDocTransaction(async (tx) => {
    const lease = await tx.get<IngestLeaseDoc>(leasePath(workspaceId));
    if (lease?.holder === holder) {
      tx.set<IngestLeaseDoc>(leasePath(workspaceId), { ...lease, expiresAt: 0 });
    }
  });
}
