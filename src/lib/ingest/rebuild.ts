/**
 * Full issue rebuild (Stage 2 re-cluster over all existing active signals,
 * without re-running Stage 1 extraction).
 *
 * - Runs 90-day retention pruning first.
 * - Enforces manual merge (`mustLinkGroups`) and split (`cannotLinkPairs`) constraints.
 * - Preserves stable issue IDs via deterministic 1-to-1 greedy Jaccard overlap matching
 *   (`matchClusterIdsByOverlap`, threshold `INGEST_BATCH_LIMITS.OVERLAP_MATCH_THRESHOLD`).
 * - Preserves `manualModules` and `manualTitle` on matched issues.
 * - Invalidates cached `solutionSets` whose `clusterFingerprint` changed.
 */

import crypto from "node:crypto";
import { SOLVER_VERSION } from "@/lib/constants";
import {
  allocateWorkspaceSequences,
  appendIngestChangeLog,
  computeClusterFingerprint,
  deleteStaleSolutionSets,
  deleteWorkspaceIssue,
  getClusterConstraints,
  listWorkspaceIssues,
  listWorkspaceSignals,
  loadWorkspaceContextForPipeline,
  migrateLegacyRunIfNeeded,
  saveWorkspaceIssue,
  syncWorkspacePendingSummary,
  updateWorkspaceBackground,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import { computeProvisionalEffort } from "@/lib/engine";
import {
  buildStage2ClusteringPrompt,
  Stage2ClustersOutputSchema,
} from "@/lib/llm/prompts";
import {
  generateStructuredObject,
  type LLMExecutionContext,
} from "@/lib/llm/structuredClient";
import type { ClusterContradiction, OpportunityCluster } from "@/types/signalspec";
import {
  applyClusterConstraints,
  computeRankMap,
  emptyConstraints,
  matchClusterIdsByOverlap,
} from "./constraints";
import { type IngestProgressEvent, pruneExpiredFeedback } from "./core";
import {
  allocateUniqueSlug,
  classifyBackgroundError,
  collectIndexedRepoGraphs,
  createMappedModuleNormalizer,
  createRunAbortSignal,
  dedupeStrings,
  deriveDominantCapability,
  formatSequenceId,
  sortByNumericId,
} from "./helpers";

export interface RebuildIssuesResult {
  workspaceId: string;
  issueCount: number;
  preservedIssueIds: string[];
  newIssueIds: string[];
  deletedIssueIds: string[];
  invalidatedSolutionSets: number;
  signalCount: number;
}

export async function rebuildProjectIssues(
  workspaceId: string,
  llm: LLMExecutionContext,
  opts?: {
    onProgress?: (e: IngestProgressEvent) => void;
    nowMs?: number;
    signal?: AbortSignal;
    deadlineMs?: number;
  },
): Promise<RebuildIssuesResult> {
  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const emitProgress = opts?.onProgress ?? (() => {});
  const { signal: runSignal, cleanup: cleanupSignal } = createRunAbortSignal(
    opts?.signal,
    opts?.deadlineMs,
  );
  const isStopped = (): boolean =>
    Boolean(
      runSignal?.aborted || (opts?.deadlineMs !== undefined && Date.now() >= opts.deadlineMs),
    );
  let oldIssueCount = 0;
  let activeSignalCount = 0;

  const abortRebuild = async (): Promise<RebuildIssuesResult> => {
    await updateWorkspaceBackground(workspaceId, {
      state: "idle",
      rebuildProgress: null,
      startedAt: null,
    }).catch(() => {});
    return {
      workspaceId,
      issueCount: oldIssueCount,
      preservedIssueIds: [],
      newIssueIds: [],
      deletedIssueIds: [],
      invalidatedSolutionSets: 0,
      signalCount: activeSignalCount,
    };
  };

  const report = async (step: string, detail: string, percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    emitProgress({ step, detail, percent: clamped });
    await updateWorkspaceBackground(workspaceId, {
      state: "rebuilding",
      rebuildProgress: clamped,
    }).catch(() => {});
  };

  try {
    const ctx = await loadWorkspaceContextForPipeline(workspaceId);
    if (!ctx) {
      throw new WorkspaceNotFoundError(workspaceId);
    }

    await updateWorkspaceBackground(workspaceId, {
      state: "rebuilding",
      rebuildProgress: 0,
      startedAt: nowIso,
      retryAt: null,
      lastError: null,
    }).catch(() => {});

    const indexedRepoGraphs = collectIndexedRepoGraphs(ctx);
    const workspace = await migrateLegacyRunIfNeeded(workspaceId, ctx.workspace);

    await report("pruning", "Checking retention window...", 10);
    await pruneExpiredFeedback(workspaceId, nowMs);

    const [allSignals, oldIssues, rawConstraints] = await Promise.all([
      listWorkspaceSignals(workspaceId),
      listWorkspaceIssues(workspaceId),
      getClusterConstraints(workspaceId),
    ]);
    const constraints = rawConstraints ?? emptyConstraints();
    const activeSignals = allSignals.filter(
      (s) => s.verified && !s.duplicateOfId && !s.excluded,
    );
    oldIssueCount = oldIssues.length;
    activeSignalCount = activeSignals.length;
    const signalMap = new Map(allSignals.map((s) => [s.id, s]));
    const ranksBefore = computeRankMap(oldIssues, allSignals);

    let finalIssues: OpportunityCluster[] = [];
    const preservedIssueIds: string[] = [];
    const newIssueIds: string[] = [];
    const deletedIssueIds: string[] = [];

    if (activeSignals.length > 0) {
      const primaryRepoFullName =
        workspace.repoFullName || indexedRepoGraphs[0].repoFullName;
      const repoGraph = ctx.repoGraph ?? indexedRepoGraphs[0];
      const isMultiRepo = workspace.repos.length > 1 || indexedRepoGraphs.length > 1;
      const normalizeMappedModule = createMappedModuleNormalizer({
        isMultiRepo,
        primaryRepoFullName,
        indexedRepoGraphs,
        projectRepoNames: workspace.repos.map((r) => r.repoFullName),
      });

      if (isStopped()) {
        return abortRebuild();
      }

      await report(
        "clustering",
        `Re-clustering ${activeSignals.length} verified signal(s)...`,
        40,
      );

      const prompt = buildStage2ClusteringPrompt({
        signals: activeSignals,
        repoGraph,
        repoGraphs: isMultiRepo ? indexedRepoGraphs : undefined,
        qualifyPaths: isMultiRepo,
      });

      const clustered = await generateStructuredObject({
        ctx: llm,
        tier: "deep",
        schema: Stage2ClustersOutputSchema,
        system: prompt.system,
        prompt: prompt.prompt,
        temperature: 0,
        stage: "stage_2_cluster",
        abortSignal: runSignal,
      });

      const knownIds = new Set(allSignals.map((s) => s.id));
      const activeIds = new Set(activeSignals.map((s) => s.id));
      const usedSlugs = new Set<string>();

      const proposed: OpportunityCluster[] = clustered.clusters
        .map((raw, idx): OpportunityCluster | null => {
          const signalIds = dedupeStrings(raw.signalIds).filter((id) => knownIds.has(id));
          if (!signalIds.some((id) => activeIds.has(id))) return null;
          const mappedModules = dedupeStrings(raw.mappedModules.map(normalizeMappedModule));
          let contradiction: ClusterContradiction | null = null;
          if (raw.contradiction) {
            const sideA = dedupeStrings(raw.contradiction.sideASignalIds).filter((id) =>
              knownIds.has(id),
            );
            const sideB = dedupeStrings(raw.contradiction.sideBSignalIds).filter((id) =>
              knownIds.has(id),
            );
            if (sideA.length > 0 && sideB.length > 0) {
              contradiction = {
                summary: raw.contradiction.summary.trim(),
                sideALabel: raw.contradiction.sideALabel.trim(),
                sideASignalIds: sideA,
                sideBLabel: raw.contradiction.sideBLabel.trim(),
                sideBSignalIds: sideB,
              };
            }
          }
          return {
            id: `TMP-${idx + 1}`,
            slug: allocateUniqueSlug(raw.slug || raw.title, idx, usedSlugs),
            title: raw.title.trim(),
            summary: raw.summary.trim(),
            signalIds,
            mappedModules,
            dominantCapabilityRelation: raw.dominantCapabilityRelation,
            contradiction,
            provisionalEffort: computeProvisionalEffort(mappedModules),
            verifiedEffort: null,
          };
        })
        .filter((c): c is OpportunityCluster => c !== null);

      const covered = new Set(proposed.flatMap((c) => c.signalIds));
      const unassigned = activeSignals.filter((s) => !covered.has(s.id));
      if (unassigned.length > 0) {
        const signalIds = unassigned.map((s) => s.id);
        const mappedModules = dedupeStrings(unassigned.flatMap((s) => s.mappedModules));
        proposed.push({
          id: `TMP-${proposed.length + 1}`,
          slug: allocateUniqueSlug("additional-customer-feedback", proposed.length, usedSlugs),
          title: "Additional customer feedback",
          summary: `Unassigned verified signals (${signalIds.join(", ")}).`,
          signalIds,
          mappedModules,
          dominantCapabilityRelation: deriveDominantCapability(
            signalIds,
            signalMap,
            "missing_capability",
          ),
          contradiction: null,
          provisionalEffort: computeProvisionalEffort(mappedModules),
          verifiedEffort: null,
        });
      }

      if (isStopped()) {
        return abortRebuild();
      }

      await report("constraints", "Applying manual merges/splits and matching issue IDs...", 70);
      const constrained = applyClusterConstraints(proposed, constraints, signalMap);

      const matched = matchClusterIdsByOverlap(constrained, oldIssues);
      const unmatchedCount = constrained.length - matched.size;
      const { firstIssueSeq } =
        unmatchedCount > 0
          ? await allocateWorkspaceSequences(workspaceId, { issueCount: unmatchedCount })
          : { firstIssueSeq: 0 };
      let nextSeq = firstIssueSeq;

      const finalSlugs = new Set<string>();
      const survivingOldIds = new Set<string>();

      finalIssues = constrained.map((cluster, idx) => {
        const prev = matched.get(idx);
        const mappedModules = prev?.manualModules
          ? [...prev.mappedModules]
          : dedupeStrings(cluster.mappedModules);
        const title = prev?.manualTitle ? prev.title : cluster.title;
        const sameMembership =
          prev !== undefined &&
          prev.signalIds.length === cluster.signalIds.length &&
          prev.signalIds.every((id) => cluster.signalIds.includes(id)) &&
          prev.mappedModules.length === mappedModules.length &&
          prev.mappedModules.every((m) => mappedModules.includes(m));

        let id: string;
        if (prev) {
          id = prev.id;
          survivingOldIds.add(prev.id);
          preservedIssueIds.push(id);
        } else {
          id = formatSequenceId("CL", nextSeq++);
          newIssueIds.push(id);
        }

        const slug = prev?.slug && !finalSlugs.has(prev.slug)
          ? prev.slug
          : allocateUniqueSlug(title, idx, finalSlugs);
        finalSlugs.add(slug);

        return {
          ...cluster,
          id,
          slug,
          title,
          mappedModules,
          dominantCapabilityRelation: deriveDominantCapability(
            cluster.signalIds,
            signalMap,
            cluster.dominantCapabilityRelation,
          ),
          provisionalEffort: computeProvisionalEffort(mappedModules),
          verifiedEffort: sameMembership ? (prev?.verifiedEffort ?? null) : null,
          ...(prev?.manualModules ? { manualModules: true } : {}),
          ...(prev?.manualTitle ? { manualTitle: true } : {}),
          ...(prev?.mergedFromClusterIds
            ? { mergedFromClusterIds: [...prev.mergedFromClusterIds] }
            : {}),
          createdAt: prev?.createdAt ?? nowIso,
          updatedAt: nowIso,
        };
      });

      for (const old of oldIssues) {
        if (!survivingOldIds.has(old.id)) {
          deletedIssueIds.push(old.id);
        }
      }
    } else {
      for (const old of oldIssues) {
        deletedIssueIds.push(old.id);
      }
    }

    await report("persisting", "Saving rebuilt issues and invalidating stale solutions...", 88);
    for (const issue of finalIssues) {
      await saveWorkspaceIssue(workspaceId, issue);
    }
    for (const oldId of deletedIssueIds) {
      await deleteWorkspaceIssue(workspaceId, oldId);
    }

    // Invalidate solutionSets whose fingerprint changed
    const allIndexedSnapshotPaths = workspace.repos
      .map((r) => r.repoSnapshotPath)
      .filter((p): p is string => Boolean(p));
    if (
      workspace.repoSnapshotPath &&
      !allIndexedSnapshotPaths.includes(workspace.repoSnapshotPath)
    ) {
      allIndexedSnapshotPaths.push(workspace.repoSnapshotPath);
    }
    const repoSnapshotPath =
      workspace.repoSnapshotPath || allIndexedSnapshotPaths[0] || "";
    const isMultiRepo = workspace.repos.length > 1 || indexedRepoGraphs.length > 1;

    const validFingerprints = new Set<string>();
    if (repoSnapshotPath) {
      for (const issue of finalIssues) {
        validFingerprints.add(
          computeClusterFingerprint({
            repoSnapshotPath,
            ...(isMultiRepo ? { repoSnapshotPaths: allIndexedSnapshotPaths } : {}),
            signalIds: issue.signalIds,
            mappedModules: issue.mappedModules,
            solverVersion: SOLVER_VERSION,
          }),
        );
      }
    }
    const invalidatedSolutionSets = await deleteStaleSolutionSets(
      workspaceId,
      validFingerprints,
    );

    const sortedFinal = sortByNumericId(finalIssues, "CL");
    const ranksAfter = computeRankMap(sortedFinal, allSignals);
    await appendIngestChangeLog(workspaceId, {
      id: `chg_${nowMs}_${crypto.randomBytes(4).toString("hex")}`,
      at: nowIso,
      kind: "rebuild",
      newSignals: 0,
      newIssueIds: [...newIssueIds],
      grownByIssueId: {},
      ranksBefore,
      ranksAfter,
    });

    const pendingSummary = await syncWorkspacePendingSummary(workspaceId);
    await updateWorkspaceBackground(workspaceId, {
      state: "idle",
      rebuildProgress: null,
      startedAt: null,
      pendingCount: pendingSummary.pendingCount,
      failedItemCount: pendingSummary.failedItemCount,
      lastError: null,
    });

    emitProgress({
      step: "complete",
      detail: `Rebuilt ${sortedFinal.length} issue(s).`,
      percent: 100,
    });

    return {
      workspaceId,
      issueCount: sortedFinal.length,
      preservedIssueIds,
      newIssueIds,
      deletedIssueIds,
      invalidatedSolutionSets,
      signalCount: activeSignals.length,
    };
  } catch (err) {
    if (isStopped()) {
      return abortRebuild();
    }
    const classified = classifyBackgroundError(err, Date.now());
    await updateWorkspaceBackground(workspaceId, {
      state: classified.state,
      rebuildProgress: null,
      startedAt: null,
      retryAt: classified.retryAt,
      lastError: classified.lastError,
    }).catch(() => {});
    throw err;
  } finally {
    cleanupSignal();
  }
}
