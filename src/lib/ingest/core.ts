/**
 * Core incremental ingestion pipeline (Stages 1–2) & 90-day retention pruning.
 *
 * Called by `src/lib/ingest/pipeline.ts` (acquiring the lease itself) and by
 * `POST /api/signals/run` (which pre-acquires the lease to return HTTP 409 JSON
 * before opening an SSE stream).
 */

import crypto from "node:crypto";
import { FEEDBACK_RETENTION_DAYS, INDEXER_VERSION, INGEST_TICK_LIMITS } from "@/lib/constants";
import {
  allocateWorkspaceSequences,
  appendIngestChangeLog,
  deleteFeedbackItem,
  deleteSolutionSetsForClusters,
  deleteWorkspaceIssue,
  deleteWorkspaceSignal,
  getClusterConstraints,
  listFeedbackItems,
  listWorkspaceIssues,
  listWorkspaceSignals,
  loadWorkspaceContextForPipeline,
  migrateLegacyRunIfNeeded,
  saveClusterConstraints,
  saveFeedbackItem,
  saveWorkspaceIssue,
  saveWorkspaceSignal,
  syncWorkspacePendingSummary,
  updateWorkspaceBackground,
} from "@/lib/db/firestore";
import {
  computeProvisionalEffort,
  deduplicateSignals,
  quarantineUnverifiedSignals,
  type UnverifiedSignalCandidate,
  verifySignalUnits,
} from "@/lib/engine";
import {
  buildStage1BatchExtractionPrompt,
  buildStage1QuoteRepairPrompt,
  buildStage2ClusteringPrompt,
  buildStage2IncrementalAssignPrompt,
  Stage1QuoteRepairOutputSchema,
  Stage1SignalsOutputSchema,
  Stage2ClustersOutputSchema,
  Stage2IncrementalAssignOutputSchema,
  Stage2IncrementalAssignOutputSchemaRepoless,
  Stage2ClustersOutputSchemaRepoless,
} from "@/lib/llm/prompts";
import {
  generateStructuredObject,
  type LLMExecutionContext,
} from "@/lib/llm/structuredClient";
import type {
  ClusterContradiction,
  FeedbackItemDoc,
  OpportunityCluster,
  RepoGraph,
  SignalUnit,
} from "@/types/signalspec";
import { computeRankMap, pruneConstraints } from "./constraints";
import {
  allocateUniqueSlug,
  batchPendingItems,
  classifyBackgroundError,
  collectIndexedRepoGraphs,
  createMappedModuleNormalizer,
  createRunAbortSignal,
  dedupeStrings,
  deriveDominantCapability,
  formatSequenceId,
  sortByNumericId,
} from "./helpers";
import { acquireProcessingLease, releaseProcessingLease } from "./lease";

const EMPTY_REPO_GRAPH: RepoGraph = {
  repoFullName: "",
  defaultBranch: "",
  commitSha: "",
  indexerVersion: INDEXER_VERSION,
  tokenCount: 0,
  canonicalManifest: [],
  selectedTier1Paths: [],
  selectedTier2Paths: [],
  moduleMap: [],
  dataModelSummary: "No repository connected.",
  architecturalGuardrails: [],
  productCapabilityMap: {
    productSummary: "",
    currentCapabilities: [],
    explicitNonCapabilities: [],
  },
};

export interface IngestProgressEvent {
  step: string;
  detail: string;
  percent: number;
}

export interface IngestBatchResult {
  workspaceId: string;
  processedItems: number;
  newSignals: number;
  newIssueIds: string[];
  updatedIssueIds: string[];
  skippedReason?: string;
}

export interface ProcessPendingInternalOptions {
  maxItems?: number;
  deadlineMs?: number;
  onProgress?: (e: IngestProgressEvent) => void;
  /** True when the caller already holds `workspaces/{id}/ingestState/lease`. */
  skipLease?: boolean;
  /** Optional clock override for deterministic tests. */
  nowMs?: number;
  /** Optional abort signal from an SSE request. */
  signal?: AbortSignal;
}

/**
 * Prunes stored feedback items older than `FEEDBACK_RETENTION_DAYS` (90 days),
 * deletes their extracted signals, removes those signals from issues (deleting
 * issues that become empty), and trims stale manual constraint references.
 */
export async function pruneExpiredFeedback(
  workspaceId: string,
  nowMs: number = Date.now(),
): Promise<{ prunedItems: number; prunedSignals: number; deletedIssueIds: string[] }> {
  const cutoffMs = nowMs - FEEDBACK_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const items = await listFeedbackItems(workspaceId);
  const expired = items.filter((item) => {
    const ts = Date.parse(item.receivedAt);
    return Number.isFinite(ts) && ts < cutoffMs;
  });

  if (expired.length === 0) {
    return { prunedItems: 0, prunedSignals: 0, deletedIssueIds: [] };
  }

  const expiredIds = new Set(expired.map((i) => i.id));
  for (const item of expired) {
    await deleteFeedbackItem(workspaceId, item.id);
  }

  const signals = await listWorkspaceSignals(workspaceId);
  const expiredSignalIds = new Set<string>();
  const keptSignals: SignalUnit[] = [];
  for (const sig of signals) {
    if (sig.feedbackItemId && expiredIds.has(sig.feedbackItemId)) {
      expiredSignalIds.add(sig.id);
    } else {
      keptSignals.push(sig);
    }
  }

  for (const sid of expiredSignalIds) {
    await deleteWorkspaceSignal(workspaceId, sid);
  }

  const deletedIssueIds: string[] = [];
  if (expiredSignalIds.size > 0) {
    const affectedIssueIds = new Set<string>();
    const signalMap = new Map(keptSignals.map((s) => [s.id, s]));
    const issues = await listWorkspaceIssues(workspaceId);
    const nowIso = new Date(nowMs).toISOString();

    for (const issue of issues) {
      if (!issue.signalIds.some((id) => expiredSignalIds.has(id))) continue;
      affectedIssueIds.add(issue.id);
      const nextSignalIds = issue.signalIds.filter((id) => !expiredSignalIds.has(id));
      if (nextSignalIds.length === 0) {
        await deleteWorkspaceIssue(workspaceId, issue.id);
        deletedIssueIds.push(issue.id);
        continue;
      }

      let nextContradiction = issue.contradiction;
      if (nextContradiction) {
        const sideA = nextContradiction.sideASignalIds.filter(
          (id) => !expiredSignalIds.has(id),
        );
        const sideB = nextContradiction.sideBSignalIds.filter(
          (id) => !expiredSignalIds.has(id),
        );
        nextContradiction =
          sideA.length > 0 && sideB.length > 0
            ? { ...nextContradiction, sideASignalIds: sideA, sideBSignalIds: sideB }
            : null;
      }

      await saveWorkspaceIssue(workspaceId, {
        ...issue,
        signalIds: nextSignalIds,
        dominantCapabilityRelation: deriveDominantCapability(
          nextSignalIds,
          signalMap,
          issue.dominantCapabilityRelation,
        ),
        contradiction: nextContradiction,
        provisionalEffort: computeProvisionalEffort(issue.mappedModules),
        verifiedEffort: null,
        updatedAt: nowIso,
      });
    }

    if (affectedIssueIds.size > 0) {
      await deleteSolutionSetsForClusters(workspaceId, affectedIssueIds);
    }

    const constraints = await getClusterConstraints(workspaceId);
    if (constraints) {
      const validSet = new Set(keptSignals.map((s) => s.id));
      await saveClusterConstraints(workspaceId, pruneConstraints(constraints, validSet, nowIso));
    }
  }

  return {
    prunedItems: expired.length,
    prunedSignals: expiredSignalIds.size,
    deletedIssueIds,
  };
}

function resolveCandidateItem(
  candidate: UnverifiedSignalCandidate & { feedbackItemId?: string },
  batch: readonly FeedbackItemDoc[],
  batchById: ReadonlyMap<string, FeedbackItemDoc>,
): FeedbackItemDoc {
  if (candidate.feedbackItemId) {
    const direct = batchById.get(candidate.feedbackItemId.trim());
    if (direct) return direct;
  }
  if (batch.length === 1) {
    return batch[0];
  }
  for (const item of batch) {
    const probe = verifySignalUnits([candidate], item.scrubbedText);
    if (probe.failedSignalIds.length === 0) {
      return item;
    }
  }
  return batch[0];
}

function sanitizeContradiction(
  raw: {
    summary: string;
    sideALabel: string;
    sideASignalIds: string[];
    sideBLabel: string;
    sideBSignalIds: string[];
  } | null | undefined,
  allowedSignalIds: ReadonlySet<string>,
): ClusterContradiction | null {
  if (!raw) return null;
  const sideA = dedupeStrings(raw.sideASignalIds).filter((id) => allowedSignalIds.has(id));
  const sideB = dedupeStrings(raw.sideBSignalIds).filter((id) => allowedSignalIds.has(id));
  if (sideA.length === 0 || sideB.length === 0) return null;
  return {
    summary: raw.summary.trim(),
    sideALabel: raw.sideALabel.trim(),
    sideASignalIds: sideA,
    sideBLabel: raw.sideBLabel.trim(),
    sideBSignalIds: sideB,
  };
}

export async function processPendingFeedbackInternal(
  workspaceId: string,
  llm: LLMExecutionContext,
  opts?: ProcessPendingInternalOptions,
): Promise<IngestBatchResult> {
  const empty = (skippedReason?: string): IngestBatchResult => ({
    workspaceId,
    processedItems: 0,
    newSignals: 0,
    newIssueIds: [],
    updatedIssueIds: [],
    ...(skippedReason ? { skippedReason } : {}),
  });

  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const progress = opts?.onProgress ?? (() => {});
  const holder = `pipeline_${crypto.randomBytes(8).toString("hex")}`;

  if (!opts?.skipLease) {
    const lease = await acquireProcessingLease(workspaceId, holder, {
      bypassDailyCap: true,
      nowMs,
    });
    if (!lease.acquired) {
      return empty(lease.reason);
    }
  }

  const { signal: runSignal, cleanup: cleanupSignal } = createRunAbortSignal(
    opts?.signal,
    opts?.deadlineMs,
  );
  const isStopped = (): boolean =>
    Boolean(
      runSignal?.aborted || (opts?.deadlineMs !== undefined && Date.now() >= opts.deadlineMs),
    );

  let markedProcessing = false;
  let droppedCount = 0;
  const abortRun = async (): Promise<IngestBatchResult> => {
    const pendingSummary = await syncWorkspacePendingSummary(workspaceId);
    await updateWorkspaceBackground(
      workspaceId,
      {
        state: "idle",
        pendingCount: pendingSummary.pendingCount,
        failedItemCount: pendingSummary.failedItemCount,
        startedAt: null,
      },
      {
        hasPendingFeedback: pendingSummary.pendingCount > 0,
        oldestPendingAt: pendingSummary.oldestPendingAt,
      },
    );
    return {
      workspaceId,
      processedItems: droppedCount,
      newSignals: 0,
      newIssueIds: [],
      updatedIssueIds: [],
      skippedReason: "aborted",
    };
  };

  try {
    if (isStopped()) {
      return empty("aborted");
    }

    const ctx = await loadWorkspaceContextForPipeline(workspaceId);
    if (!ctx) {
      return empty("workspace_unavailable");
    }

    const indexedRepoGraphs = collectIndexedRepoGraphs(ctx);
    const isRepoLess =
      indexedRepoGraphs.length === 0 && ctx.workspace.repos.length === 0;
    if (indexedRepoGraphs.length === 0 && !isRepoLess) {
      return empty("repo_not_indexed");
    }

    const workspace = await migrateLegacyRunIfNeeded(workspaceId, ctx.workspace);

    // 1. Retention pruning (90 days) runs before loading remaining pending items
    const pruneResult = await pruneExpiredFeedback(workspaceId, nowMs);

    const allItems = await listFeedbackItems(workspaceId);
    const maxItems = Math.max(
      1,
      Math.floor(opts?.maxItems ?? INGEST_TICK_LIMITS.MAX_ITEMS_PER_PROJECT),
    );
    const pendingItems = allItems
      .filter((item) => item.status === "pending")
      .slice(0, maxItems);

    if (pendingItems.length === 0) {
      if (pruneResult.prunedItems > 0) {
        await syncWorkspacePendingSummary(workspaceId);
      }
      return empty("no_pending_items");
    }

    await updateWorkspaceBackground(workspaceId, {
      state: "processing",
      startedAt: nowIso,
      retryAt: null,
      lastError: null,
      nextEligibleAt: null,
      skipReason: null,
    });
    markedProcessing = true;

    const batchRunId = `batch_${crypto.randomBytes(6).toString("hex")}`;
    const primaryRepoFullName =
      workspace.repoFullName || indexedRepoGraphs[0]?.repoFullName || "";
    const repoGraph = isRepoLess
      ? EMPTY_REPO_GRAPH
      : (ctx.repoGraph ?? indexedRepoGraphs[0]);
    const isMultiRepo =
      !isRepoLess &&
      (workspace.repos.length > 1 || indexedRepoGraphs.length > 1);
    const normalizeMappedModule = isRepoLess
      ? () => ""
      : createMappedModuleNormalizer({
          isMultiRepo,
          primaryRepoFullName,
          indexedRepoGraphs,
          projectRepoNames: workspace.repos.map((r) => r.repoFullName),
        });

    // Drop pure-noise pending items (empty after scrubbing) without calling LLM
    const substantivePending: FeedbackItemDoc[] = [];
    for (const item of pendingItems) {
      if (isStopped()) {
        return abortRun();
      }
      if (item.scrubbedText.trim().length === 0) {
        await saveFeedbackItem(workspaceId, {
          ...item,
          status: "dropped",
          processedAt: nowIso,
          consumedByRunId: batchRunId,
        });
        droppedCount++;
      } else {
        substantivePending.push(item);
      }
    }

    progress({
      step: "extracting",
      detail: `Processing ${substantivePending.length} pending feedback item(s)...`,
      percent: 15,
    });

    const existingSignalsBefore = await listWorkspaceSignals(workspaceId);
    const existingIssuesBefore = await listWorkspaceIssues(workspaceId);
    const ranksBefore = computeRankMap(existingIssuesBefore, existingSignalsBefore);

    const batches = batchPendingItems(substantivePending);
    const extractedUnassigned: SignalUnit[] = [];
    const processedItemUpdates: FeedbackItemDoc[] = [];
    let processedItemsCount = droppedCount;

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      if (isStopped()) break;

      const batch = batches[bIdx];
      const batchById = new Map(batch.map((i) => [i.id, i]));
      const pct = Math.min(55, 20 + Math.round(((bIdx + 1) / Math.max(1, batches.length)) * 35));
      progress({
        step: "extracting_signals",
        detail: `Extracting signals from batch ${bIdx + 1}/${batches.length} (${batch.length} item(s))...`,
        percent: pct,
      });

      const extractPrompt = buildStage1BatchExtractionPrompt({
        items: batch.map((item) => ({
          id: item.id,
          sourceLabel: item.sourceLabel,
          authorId: item.authorId,
          segment: item.segment,
          scrubbedText: item.scrubbedText,
        })),
        repoGraph,
        repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
        qualifyPaths: isMultiRepo,
      });

      const extracted = await generateStructuredObject({
        ctx: llm,
        tier: "fast",
        schema: Stage1SignalsOutputSchema,
        system: extractPrompt.system,
        prompt: extractPrompt.prompt,
        temperature: 0.0,
        stage: "stage_1_extract",
        abortSignal: runSignal,
      });

      if (isStopped()) break;

      const usedTempIds = new Set<string>();
      const candidatesByItem = new Map<string, UnverifiedSignalCandidate[]>();
      for (const item of batch) {
        candidatesByItem.set(item.id, []);
      }

      extracted.signals.forEach((raw, idx) => {
        let tempId = raw.id.trim();
        if (!tempId || usedTempIds.has(tempId)) {
          tempId = `S-${String(idx + 1).padStart(2, "0")}`;
        }
        usedTempIds.add(tempId);

        const baseCandidate: UnverifiedSignalCandidate & { feedbackItemId?: string } = {
          id: tempId,
          feedbackItemId: raw.feedbackItemId,
          verbatimQuote: raw.verbatimQuote,
          authorId: raw.authorId?.trim() || null,
          segment: raw.segment,
          sourceLabel: raw.sourceLabel.trim() || "Feedback",
          type: raw.type,
          sentiment: raw.sentiment,
          capabilityRelation: raw.capabilityRelation,
          mappedModules: dedupeStrings(raw.mappedModules.map(normalizeMappedModule)),
        };

        const ownerItem = resolveCandidateItem(baseCandidate, batch, batchById);
        const resolvedCandidate: UnverifiedSignalCandidate = {
          ...baseCandidate,
          feedbackItemId: ownerItem.id,
          authorId: baseCandidate.authorId ?? ownerItem.authorId,
          sourceLabel: raw.sourceLabel.trim() || ownerItem.sourceLabel || "Feedback",
          segment: raw.segment ?? ownerItem.segment,
        };
        candidatesByItem.get(ownerItem.id)!.push(resolvedCandidate);
      });

      // Per-item verification + 1-shot micro-repair + quarantine
      for (const item of batch) {
        if (isStopped()) break;
        let itemCandidates = candidatesByItem.get(item.id) ?? [];
        if (itemCandidates.length === 0) {
          processedItemUpdates.push({
            ...item,
            status: "processed",
            processedAt: nowIso,
            consumedByRunId: batchRunId,
          });
          continue;
        }

        let verification = verifySignalUnits(
          itemCandidates,
          item.scrubbedText,
          item.offsetMap,
        );

        if (verification.failedSignalIds.length > 0 && !isStopped()) {
          const failedIdSet = new Set(verification.failedSignalIds);
          progress({
            step: "repairing_quotes",
            detail: `Repairing ${verification.failedSignalIds.length} unverified quote(s)...`,
            percent: Math.min(62, pct + 5),
          });

          const repairPrompt = buildStage1QuoteRepairPrompt({
            failedSignals: itemCandidates
              .filter((c) => failedIdSet.has(c.id))
              .map((c) => ({ id: c.id, attemptedQuote: c.verbatimQuote })),
            scrubbedBuffer: item.scrubbedText,
          });

          const repairOut = await generateStructuredObject({
            ctx: llm,
            tier: "fast",
            schema: Stage1QuoteRepairOutputSchema,
            system: repairPrompt.system,
            prompt: repairPrompt.prompt,
            temperature: 0.0,
            stage: "stage_1_repair",
            abortSignal: runSignal,
          });

          if (isStopped()) break;

          const repairById = new Map<string, string>();
          for (const r of repairOut.repairs) {
            if (failedIdSet.has(r.id) && r.verbatimQuote.trim().length > 0) {
              repairById.set(r.id, r.verbatimQuote);
            }
          }

          itemCandidates = itemCandidates.map((c) => {
            const repaired = repairById.get(c.id);
            return repaired ? { ...c, verbatimQuote: repaired } : c;
          });

          verification = verifySignalUnits(
            itemCandidates,
            item.scrubbedText,
            item.offsetMap,
          );
        }

        const postQuarantine = quarantineUnverifiedSignals(verification.verifiedSignals);
        const verifiedCount = postQuarantine.filter((s) => s.verified).length;
        const itemStatus =
          verifiedCount === 0 && postQuarantine.length > 0 ? "quarantined" : "processed";

        processedItemUpdates.push({
          ...item,
          status: itemStatus,
          processedAt: nowIso,
          consumedByRunId: batchRunId,
          ...(itemStatus === "quarantined"
            ? { failureReason: "Extracted quotes failed verbatim verification." }
            : {}),
        });

        extractedUnassigned.push(...postQuarantine);
      }

      processedItemsCount += batch.length;
    }

    if (isStopped()) {
      return abortRun();
    }

    // Allocate stable, monotonic signal IDs in a transaction
    let newSignals: SignalUnit[] = [];
    if (extractedUnassigned.length > 0) {
      const { firstSignalSeq } = await allocateWorkspaceSequences(workspaceId, {
        signalCount: extractedUnassigned.length,
      });
      const assigned = extractedUnassigned.map((sig, idx) => ({
        ...sig,
        id: formatSequenceId("S", firstSignalSeq + idx),
        createdAt: nowIso,
      }));

      // Author/account + Jaccard dedupe against existing signals (existing stay canonical)
      const dedupedAll = deduplicateSignals([...existingSignalsBefore, ...assigned]);
      newSignals = dedupedAll.signals.slice(existingSignalsBefore.length);
    }

    // Stage 2: incremental assignment to existing issues OR initial clustering
    const newActiveSignals = newSignals.filter(
      (s) => s.verified && !s.duplicateOfId && !s.excluded,
    );
    const allSignalsAfter = sortByNumericId(
      [...existingSignalsBefore, ...newSignals],
      "S",
    );
    const allSignalMap = new Map(allSignalsAfter.map((s) => [s.id, s]));

    const newIssueIds: string[] = [];
    const updatedIssueIds: string[] = [];
    const grownByIssueId: Record<string, number> = {};
    const issuesToSave: OpportunityCluster[] = [];
    let allIssuesAfter = [...existingIssuesBefore];

    if (newActiveSignals.length > 0 && !isStopped()) {
      const usedSlugs = new Set(existingIssuesBefore.map((i) => i.slug));

      if (existingIssuesBefore.length === 0) {
        progress({
          step: "clustering",
          detail: `Clustering ${newActiveSignals.length} verified signal(s)...`,
          percent: 78,
        });

        const clusterPrompt = buildStage2ClusteringPrompt({
          signals: newActiveSignals,
          repoGraph,
          repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
          qualifyPaths: isMultiRepo,
        });

        const clustered = await generateStructuredObject({
          ctx: llm,
          tier: "deep",
          schema: isRepoLess ? Stage2ClustersOutputSchemaRepoless : Stage2ClustersOutputSchema,
          system: clusterPrompt.system,
          prompt: clusterPrompt.prompt,
          temperature: 0,
          stage: "stage_2_cluster",
          abortSignal: runSignal,
        });

        const knownIds = new Set(allSignalsAfter.map((s) => s.id));
        const activeIds = new Set(newActiveSignals.map((s) => s.id));
        const validDrafts = clustered.clusters
          .map((raw) => {
            const signalIds = dedupeStrings(raw.signalIds).filter((id) => knownIds.has(id));
            if (!signalIds.some((id) => activeIds.has(id))) return null;
            return { raw, signalIds };
          })
          .filter((d): d is NonNullable<typeof d> => d !== null);

        const covered = new Set(validDrafts.flatMap((d) => d.signalIds));
        const unassigned = newActiveSignals.filter((s) => !covered.has(s.id));

        const totalNew = validDrafts.length + (unassigned.length > 0 ? 1 : 0);
        if (totalNew > 0) {
          const { firstIssueSeq } = await allocateWorkspaceSequences(workspaceId, {
            issueCount: totalNew,
          });
          let seqCursor = firstIssueSeq;

          validDrafts.forEach(({ raw, signalIds }, idx) => {
            const id = formatSequenceId("CL", seqCursor++);
            const mappedModules = dedupeStrings(raw.mappedModules.map(normalizeMappedModule));
            const memberSet = new Set(signalIds);
            const issue: OpportunityCluster = {
              id,
              slug: allocateUniqueSlug(raw.slug || raw.title, idx, usedSlugs),
              title: raw.title.trim(),
              summary: raw.summary.trim(),
              signalIds,
              mappedModules,
              dominantCapabilityRelation: raw.dominantCapabilityRelation,
              contradiction: sanitizeContradiction(raw.contradiction, memberSet),
              provisionalEffort: computeProvisionalEffort(mappedModules),
              verifiedEffort: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            issuesToSave.push(issue);
            newIssueIds.push(id);
          });

          if (unassigned.length > 0) {
            const id = formatSequenceId("CL", seqCursor++);
            const signalIds = unassigned.map((s) => s.id);
            const mappedModules = dedupeStrings(unassigned.flatMap((s) => s.mappedModules));
            const fallbackIssue: OpportunityCluster = {
              id,
              slug: allocateUniqueSlug("additional-customer-feedback", validDrafts.length, usedSlugs),
              title: "Additional customer feedback",
              summary: `Unassigned verified signals (${signalIds.join(", ")}).`,
              signalIds,
              mappedModules,
              dominantCapabilityRelation: deriveDominantCapability(
                signalIds,
                allSignalMap,
                "missing_capability",
              ),
              contradiction: null,
              provisionalEffort: computeProvisionalEffort(mappedModules),
              verifiedEffort: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            issuesToSave.push(fallbackIssue);
            newIssueIds.push(id);
          }
        }
        allIssuesAfter = [...issuesToSave];
      } else {
        progress({
          step: "assigning_issues",
          detail: `Assigning ${newActiveSignals.length} new signal(s) across ${existingIssuesBefore.length} issue(s)...`,
          percent: 78,
        });

        const assignPrompt = buildStage2IncrementalAssignPrompt({
          existingIssues: existingIssuesBefore.map((i) => ({
            id: i.id,
            title: i.title,
            summary: i.summary,
            mappedModules: i.mappedModules,
            dominantCapabilityRelation: i.dominantCapabilityRelation,
            signalIds: i.signalIds,
            contradiction: i.contradiction,
          })),
          newSignals: newActiveSignals,
          repoGraph,
          repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
          qualifyPaths: isMultiRepo,
        });

        const assignedOut = await generateStructuredObject({
          ctx: llm,
          tier: "deep",
          schema: isRepoLess ? Stage2IncrementalAssignOutputSchemaRepoless : Stage2IncrementalAssignOutputSchema,
          system: assignPrompt.system,
          prompt: assignPrompt.prompt,
          temperature: 0,
          stage: "stage_2_assign",
          abortSignal: runSignal,
        });

        const issueById = new Map<string, OpportunityCluster>(
          existingIssuesBefore.map((i) => [i.id, { ...i, signalIds: [...i.signalIds], mappedModules: [...i.mappedModules] }]),
        );
        const newActiveIdSet = new Set(newActiveSignals.map((s) => s.id));
        const placedSignals = new Set<string>();
        const touchedIds = new Set<string>();

        for (const pair of assignedOut.assignments) {
          const sid = pair.signalId.trim();
          const iid = pair.issueId.trim();
          if (!newActiveIdSet.has(sid) || placedSignals.has(sid)) continue;
          const target = issueById.get(iid);
          if (!target) continue;
          if (!target.signalIds.includes(sid)) {
            target.signalIds.push(sid);
            grownByIssueId[iid] = (grownByIssueId[iid] ?? 0) + 1;
          }
          placedSignals.add(sid);
          touchedIds.add(iid);
        }

        const updatesByIssueId = new Map(
          (assignedOut.updatedIssues ?? []).map((u) => [u.issueId.trim(), u]),
        );

        for (const iid of touchedIds) {
          const issue = issueById.get(iid)!;
          const update = updatesByIssueId.get(iid);
          if (update?.summary?.trim()) {
            issue.summary = update.summary.trim();
          }
          if (!issue.manualModules && update?.additionalMappedModules?.length) {
            issue.mappedModules = dedupeStrings([
              ...issue.mappedModules,
              ...update.additionalMappedModules.map(normalizeMappedModule),
            ]);
          }
          issue.dominantCapabilityRelation = deriveDominantCapability(
            issue.signalIds,
            allSignalMap,
            issue.dominantCapabilityRelation,
          );
          if (update && update.contradiction !== undefined) {
            issue.contradiction = sanitizeContradiction(
              update.contradiction,
              new Set(issue.signalIds),
            );
          }
          issue.provisionalEffort = computeProvisionalEffort(issue.mappedModules);
          issue.verifiedEffort = null;
          issue.updatedAt = nowIso;
          issuesToSave.push(issue);
          updatedIssueIds.push(iid);
        }

        // Propose new issues for remaining signals
        const validNewDrafts = assignedOut.newIssues
          .map((raw) => {
            const sids = dedupeStrings(raw.signalIds).filter(
              (id) => newActiveIdSet.has(id) && !placedSignals.has(id),
            );
            if (sids.length === 0) return null;
            for (const id of sids) placedSignals.add(id);
            return { raw, sids };
          })
          .filter((d): d is NonNullable<typeof d> => d !== null);

        const stillUnplaced = newActiveSignals.filter((s) => !placedSignals.has(s.id));
        const countToAlloc = validNewDrafts.length + (stillUnplaced.length > 0 ? 1 : 0);

        if (countToAlloc > 0) {
          const { firstIssueSeq } = await allocateWorkspaceSequences(workspaceId, {
            issueCount: countToAlloc,
          });
          let seqCursor = firstIssueSeq;

          validNewDrafts.forEach(({ raw, sids }, idx) => {
            const id = formatSequenceId("CL", seqCursor++);
            const mappedModules = dedupeStrings(raw.mappedModules.map(normalizeMappedModule));
            const created: OpportunityCluster = {
              id,
              slug: allocateUniqueSlug(raw.slug || raw.title, existingIssuesBefore.length + idx, usedSlugs),
              title: raw.title.trim(),
              summary: raw.summary.trim(),
              signalIds: sids,
              mappedModules,
              dominantCapabilityRelation: raw.dominantCapabilityRelation,
              contradiction: sanitizeContradiction(raw.contradiction, new Set(sids)),
              provisionalEffort: computeProvisionalEffort(mappedModules),
              verifiedEffort: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            issueById.set(id, created);
            issuesToSave.push(created);
            newIssueIds.push(id);
          });

          if (stillUnplaced.length > 0) {
            const id = formatSequenceId("CL", seqCursor++);
            const sids = stillUnplaced.map((s) => s.id);
            const mappedModules = dedupeStrings(stillUnplaced.flatMap((s) => s.mappedModules));
            const fallback: OpportunityCluster = {
              id,
              slug: allocateUniqueSlug("additional-customer-feedback", issueById.size, usedSlugs),
              title: "Additional customer feedback",
              summary: `Unassigned verified signals (${sids.join(", ")}).`,
              signalIds: sids,
              mappedModules,
              dominantCapabilityRelation: deriveDominantCapability(
                sids,
                allSignalMap,
                "missing_capability",
              ),
              contradiction: null,
              provisionalEffort: computeProvisionalEffort(mappedModules),
              verifiedEffort: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            issueById.set(id, fallback);
            issuesToSave.push(fallback);
            newIssueIds.push(id);
          }
        }

        allIssuesAfter = sortByNumericId(Array.from(issueById.values()), "CL");
      }
    }

    if (isStopped()) {
      return abortRun();
    }

    // Persist new signals, touched/new issues, and updated feedback item statuses
    for (const sig of newSignals) {
      await saveWorkspaceSignal(workspaceId, sig);
    }
    for (const iss of issuesToSave) {
      await saveWorkspaceIssue(workspaceId, iss);
    }
    if (updatedIssueIds.length > 0) {
      await deleteSolutionSetsForClusters(workspaceId, new Set(updatedIssueIds));
    }
    for (const item of processedItemUpdates) {
      await saveFeedbackItem(workspaceId, item);
    }

    const ranksAfter = computeRankMap(allIssuesAfter, allSignalsAfter);
    if (newSignals.length > 0 || newIssueIds.length > 0 || updatedIssueIds.length > 0) {
      await appendIngestChangeLog(workspaceId, {
        id: `chg_${nowMs}_${crypto.randomBytes(4).toString("hex")}`,
        at: nowIso,
        kind: "batch",
        newSignals: newSignals.length,
        newIssueIds: [...newIssueIds],
        grownByIssueId,
        ranksBefore,
        ranksAfter,
      });
    }

    const pendingSummary = await syncWorkspacePendingSummary(workspaceId);
    await updateWorkspaceBackground(
      workspaceId,
      {
        state: "idle",
        pendingCount: pendingSummary.pendingCount,
        failedItemCount: pendingSummary.failedItemCount,
        lastProcessedAt: nowIso,
        lastProcessedCount: processedItemsCount,
        startedAt: null,
        retryAt: null,
        lastError: null,
        nextEligibleAt: null,
        skipReason: null,
      },
      {
        hasPendingFeedback: pendingSummary.pendingCount > 0,
        oldestPendingAt: pendingSummary.oldestPendingAt,
      },
    );

    progress({
      step: "complete",
      detail: `Processed ${processedItemsCount} item(s) into ${newSignals.length} signal(s).`,
      percent: 100,
    });

    return {
      workspaceId,
      processedItems: processedItemsCount,
      newSignals: newSignals.length,
      newIssueIds,
      updatedIssueIds,
    };
  } catch (err) {
    if (isStopped()) {
      return markedProcessing ? await abortRun() : empty("aborted");
    }
    if (markedProcessing) {
      const classified = classifyBackgroundError(err, Date.now());
      await updateWorkspaceBackground(workspaceId, {
        state: classified.state,
        startedAt: null,
        retryAt: classified.retryAt,
        lastError: classified.lastError,
      }).catch(() => {});
    }
    throw err;
  } finally {
    cleanupSignal();
    if (!opts?.skipLease) {
      await releaseProcessingLease(workspaceId, holder).catch(() => {});
    }
  }
}
