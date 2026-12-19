/**
 * Pure deterministic helpers for manual merge/split constraint tracking,
 * rebuild overlap ID matching, and since-last-visit diff computation.
 */

import { INGEST_BATCH_LIMITS } from "@/lib/constants";
import { computeProvisionalEffort, rankClusters } from "@/lib/engine/scorer";
import type {
  ClusterConstraintsDoc,
  IngestChangeLogDoc,
  OpportunityCluster,
  ProjectActivityDay,
  ProjectActivityEvent,
  ProjectSignalMix,
  SignalType,
  SignalUnit,
  SinceLastVisitSummary,
} from "@/types/signalspec";

function canonicalPair(a: string, b: string): [string, string] {
  return a.localeCompare(b, "en") <= 0 ? [a, b] : [b, a];
}

function pairKey(a: string, b: string): string {
  const [x, y] = canonicalPair(a, b);
  return `${x}\0${y}`;
}

export function emptyConstraints(): ClusterConstraintsDoc {
  return { mustLinkGroups: [], cannotLinkPairs: [], updatedAt: new Date().toISOString() };
}

function normalizeGroups(groups: string[][]): string[][] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) {
      const p = parent.get(cur)!;
      parent.set(cur, parent.get(p)!);
      cur = p;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  for (const g of groups) {
    const uniq = Array.from(new Set(g.filter(Boolean)));
    for (const id of uniq) {
      if (!parent.has(id)) parent.set(id, id);
    }
    for (let i = 1; i < uniq.length; i++) {
      union(uniq[0], uniq[i]);
    }
  }

  const buckets = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const r = find(id);
    const arr = buckets.get(r);
    if (arr) arr.push(id);
    else buckets.set(r, [id]);
  }

  return Array.from(buckets.values())
    .filter((b) => b.length > 1)
    .map((b) => b.sort((a, c) => a.localeCompare(c, "en")));
}

function dedupePairs(pairs: Array<[string, string]>): Array<[string, string]> {
  const seen = new Map<string, [string, string]>();
  for (const [a, b] of pairs) {
    if (!a || !b || a === b) continue;
    const p = canonicalPair(a, b);
    seen.set(`${p[0]}\0${p[1]}`, p);
  }
  return Array.from(seen.values());
}

/** Records a manual merge of two clusters: links their signals and removes conflicting cannot-link pairs. */
export function recordMergeConstraint(
  doc: ClusterConstraintsDoc,
  sourceSignalIds: readonly string[],
  targetSignalIds: readonly string[],
  nowIso: string,
): ClusterConstraintsDoc {
  const combined = Array.from(new Set([...sourceSignalIds, ...targetSignalIds].filter(Boolean)));
  if (combined.length < 2) return doc;
  const combinedSet = new Set(combined);
  const nextCannot = doc.cannotLinkPairs.filter(
    ([a, b]) => !(combinedSet.has(a) && combinedSet.has(b)),
  );
  return {
    mustLinkGroups: normalizeGroups([...doc.mustLinkGroups, combined]),
    cannotLinkPairs: nextCannot,
    updatedAt: nowIso,
  };
}

/**
 * Records a manual split of `movedSignalIds` out of a cluster keeping `remainingSignalIds`.
 * Breaks must-link edges between moved and remaining, adds cannot-link pairs between them,
 * and links moved signals with `targetSignalIds` (if moving into an existing cluster).
 */
export function recordSplitConstraint(
  doc: ClusterConstraintsDoc,
  movedSignalIds: readonly string[],
  remainingSignalIds: readonly string[],
  targetSignalIds: readonly string[] | undefined,
  nowIso: string,
): ClusterConstraintsDoc {
  const movedSet = new Set(movedSignalIds.filter(Boolean));
  const remSet = new Set(remainingSignalIds.filter(Boolean));

  const nextGroups: string[][] = [];
  for (const g of doc.mustLinkGroups) {
    const inMoved = g.filter((id) => movedSet.has(id));
    const inRem = g.filter((id) => remSet.has(id));
    const rest = g.filter((id) => !movedSet.has(id) && !remSet.has(id));
    if (inMoved.length > 0 && inRem.length > 0) {
      if (inMoved.length > 1) nextGroups.push(inMoved);
      if (inRem.length + rest.length > 1) nextGroups.push([...inRem, ...rest]);
    } else {
      nextGroups.push(g);
    }
  }

  const movedArr = Array.from(movedSet);
  if (targetSignalIds && targetSignalIds.length > 0) {
    nextGroups.push([...movedArr, ...targetSignalIds]);
  } else if (movedArr.length > 1) {
    nextGroups.push(movedArr);
  }

  const targetSet = new Set(targetSignalIds ?? []);
  const nextCannot: Array<[string, string]> = doc.cannotLinkPairs.filter(
    ([a, b]) =>
      !(movedSet.has(a) && targetSet.has(b)) &&
      !(movedSet.has(b) && targetSet.has(a)),
  );
  for (const m of movedSet) {
    for (const r of remSet) {
      nextCannot.push(canonicalPair(m, r));
    }
  }

  return {
    mustLinkGroups: normalizeGroups(nextGroups),
    cannotLinkPairs: dedupePairs(nextCannot),
    updatedAt: nowIso,
  };
}

/** Drops references to signals that no longer exist (e.g. after retention pruning). */
export function pruneConstraints(
  doc: ClusterConstraintsDoc,
  validSignalIds: ReadonlySet<string>,
  nowIso: string,
): ClusterConstraintsDoc {
  const mustLinkGroups = doc.mustLinkGroups
    .map((g) => g.filter((id) => validSignalIds.has(id)))
    .filter((g) => g.length > 1);
  const cannotLinkPairs = doc.cannotLinkPairs.filter(
    ([a, b]) => validSignalIds.has(a) && validSignalIds.has(b),
  );
  return { mustLinkGroups, cannotLinkPairs, updatedAt: nowIso };
}

/**
 * Enforces `mustLinkGroups` (merging clusters) and `cannotLinkPairs` (splitting
 * conflicting signals apart) on a freshly proposed set of clusters during rebuild.
 */
export function applyClusterConstraints(
  proposed: OpportunityCluster[],
  constraints: ClusterConstraintsDoc,
  signalsById: ReadonlyMap<string, SignalUnit>,
): OpportunityCluster[] {
  let clusters: OpportunityCluster[] = proposed.map((c) => ({
    ...c,
    signalIds: Array.from(new Set(c.signalIds)),
    mappedModules: Array.from(new Set(c.mappedModules)),
  }));

  if (constraints.mustLinkGroups.length === 0 && constraints.cannotLinkPairs.length === 0) {
    return clusters;
  }

  const cannotSet = new Set(constraints.cannotLinkPairs.map(([a, b]) => pairKey(a, b)));
  const conflictsWithCluster = (sigIds: readonly string[], cluster: OpportunityCluster): boolean => {
    for (const s of sigIds) {
      for (const existing of cluster.signalIds) {
        if (cannotSet.has(pairKey(s, existing))) return true;
      }
    }
    return false;
  };

  // 1. Enforce must-link groups by merging clusters that contain linked signals
  for (const group of constraints.mustLinkGroups) {
    const groupSet = new Set(group);
    const matchingIndices: number[] = [];
    for (let i = 0; i < clusters.length; i++) {
      if (clusters[i].signalIds.some((id) => groupSet.has(id))) {
        matchingIndices.push(i);
      }
    }
    if (matchingIndices.length < 2) continue;

    const anchorIdx = matchingIndices[0];
    const anchor = clusters[anchorIdx];
    const toRemove = new Set<number>();

    for (let k = 1; k < matchingIndices.length; k++) {
      const idx = matchingIndices[k];
      const other = clusters[idx];
      if (!conflictsWithCluster(other.signalIds, anchor)) {
        anchor.signalIds = Array.from(new Set([...anchor.signalIds, ...other.signalIds]));
        anchor.mappedModules = Array.from(
          new Set([...anchor.mappedModules, ...other.mappedModules]),
        );
        anchor.provisionalEffort = computeProvisionalEffort(anchor.mappedModules);
        toRemove.add(idx);
      } else {
        // Move only the must-link members without pulling in cannot-link bystanders
        const linked = other.signalIds.filter((id) => groupSet.has(id));
        const safe = linked.filter((id) => !conflictsWithCluster([id], anchor));
        if (safe.length > 0) {
          const safeSet = new Set(safe);
          anchor.signalIds = Array.from(new Set([...anchor.signalIds, ...safe]));
          other.signalIds = other.signalIds.filter((id) => !safeSet.has(id));
          if (other.signalIds.length === 0) toRemove.add(idx);
        }
      }
    }

    if (toRemove.size > 0) {
      clusters = clusters.filter((_, i) => !toRemove.has(i));
    }
  }

  // Build must-link component map so cannot-link splits move linked signals together
  const compBySignal = new Map<string, string[]>();
  for (const group of constraints.mustLinkGroups) {
    for (const id of group) {
      compBySignal.set(id, group);
    }
  }

  // 2. Enforce cannot-link pairs by ejecting the later signal (and its must-link component)
  let splitCounter = 1;
  for (const [a, b] of constraints.cannotLinkPairs) {
    const idx = clusters.findIndex(
      (c) => c.signalIds.includes(a) && c.signalIds.includes(b),
    );
    if (idx === -1) continue;
    const host = clusters[idx];
    const unitToMove = (compBySignal.get(b) ?? [b]).filter(
      (id) => id !== a && host.signalIds.includes(id),
    );
    if (unitToMove.length === 0) continue;
    const moveSet = new Set(unitToMove);
    host.signalIds = host.signalIds.filter((id) => !moveSet.has(id));
    if (host.contradiction) {
      const sideA = host.contradiction.sideASignalIds.filter((id) => !moveSet.has(id));
      const sideB = host.contradiction.sideBSignalIds.filter((id) => !moveSet.has(id));
      host.contradiction =
        sideA.length > 0 && sideB.length > 0
          ? { ...host.contradiction, sideASignalIds: sideA, sideBSignalIds: sideB }
          : null;
    }

    // Try placing in an existing non-conflicting cluster sharing a module, else spawn a new cluster
    const derivedModules = Array.from(
      new Set(unitToMove.flatMap((id) => signalsById.get(id)?.mappedModules ?? [])),
    );
    const modules = derivedModules.length > 0 ? derivedModules : [...host.mappedModules];
    const modSet = new Set(modules);
    const candidate = clusters.find(
      (c, cIdx) =>
        cIdx !== idx &&
        !conflictsWithCluster(unitToMove, c) &&
        c.mappedModules.some((m) => modSet.has(m)),
    );

    if (candidate) {
      candidate.signalIds = Array.from(new Set([...candidate.signalIds, ...unitToMove]));
    } else {
      clusters.push({
        id: `TMP-SPLIT-${splitCounter++}`,
        slug: `${host.slug}-split-${splitCounter}`.slice(0, 62),
        title: `${host.title} (Split)`,
        summary: `Preserved manual split (${unitToMove.join(", ")}).`,
        signalIds: unitToMove,
        mappedModules: modules,
        dominantCapabilityRelation: host.dominantCapabilityRelation,
        contradiction: null,
        provisionalEffort: computeProvisionalEffort(modules),
        verifiedEffort: null,
      });
    }
  }

  return clusters.filter((c) => c.signalIds.length > 0);
}

/**
 * Deterministic 1-to-1 greedy Jaccard overlap matching preserving stable issue IDs
 * across rebuilds.
 *
 * Candidate `(newIndex, oldIssue)` pairs are sorted by:
 *   1. Jaccard overlap `|A ∩ B| / |A ∪ B|` descending
 *   2. Intersection cardinality `|A ∩ B|` descending
 *   3. `oldIssue.id` ascending (lexicographic)
 *   4. `newIndex` ascending
 * Pairs with `jaccard >= threshold` (default `0.4`) are matched greedily 1-to-1.
 */
export function matchClusterIdsByOverlap(
  newClusters: readonly OpportunityCluster[],
  oldIssues: readonly OpportunityCluster[],
  threshold: number = INGEST_BATCH_LIMITS.OVERLAP_MATCH_THRESHOLD,
): Map<number, OpportunityCluster> {
  const newSets = newClusters.map((c) => new Set(c.signalIds));
  const oldSets = oldIssues.map((o) => new Set(o.signalIds));

  interface PairScore {
    newIdx: number;
    oldIdx: number;
    jaccard: number;
    intersection: number;
    oldId: string;
  }

  const pairs: PairScore[] = [];
  for (let ni = 0; ni < newSets.length; ni++) {
    const ns = newSets[ni];
    if (ns.size === 0) continue;
    for (let oi = 0; oi < oldSets.length; oi++) {
      const os = oldSets[oi];
      if (os.size === 0) continue;
      let intersection = 0;
      const [small, large] = ns.size <= os.size ? [ns, os] : [os, ns];
      for (const id of small) {
        if (large.has(id)) intersection++;
      }
      if (intersection === 0) continue;
      const union = ns.size + os.size - intersection;
      const jaccard = intersection / union;
      if (jaccard >= threshold) {
        pairs.push({
          newIdx: ni,
          oldIdx: oi,
          jaccard,
          intersection,
          oldId: oldIssues[oi].id,
        });
      }
    }
  }

  pairs.sort(
    (a, b) =>
      b.jaccard - a.jaccard ||
      b.intersection - a.intersection ||
      a.oldId.localeCompare(b.oldId, "en") ||
      a.newIdx - b.newIdx,
  );

  const usedNew = new Set<number>();
  const usedOld = new Set<number>();
  const matched = new Map<number, OpportunityCluster>();

  for (const p of pairs) {
    if (usedNew.has(p.newIdx) || usedOld.has(p.oldIdx)) continue;
    usedNew.add(p.newIdx);
    usedOld.add(p.oldIdx);
    matched.set(p.newIdx, oldIssues[p.oldIdx]);
  }

  return matched;
}

/** Computes a balanced-lens `clusterId -> 1-based rank` map. */
export function computeRankMap(
  issues: OpportunityCluster[],
  signals: SignalUnit[],
): Record<string, number> {
  if (issues.length === 0) return {};
  const ranked = rankClusters(issues, signals, "balanced");
  const out: Record<string, number> = {};
  for (const entry of ranked) {
    out[entry.clusterId] = entry.rank;
  }
  return out;
}

/** Computes the since-last-visit summary from changelog entries newer than `since`. */
export function computeSinceLastVisit(params: {
  since: string;
  ranksAtLastVisit?: Record<string, number>;
  changelog: readonly IngestChangeLogDoc[];
  currentIssues: OpportunityCluster[];
  currentSignals: SignalUnit[];
}): SinceLastVisitSummary | null {
  const { since, ranksAtLastVisit, changelog, currentIssues, currentSignals } = params;
  const relevant = changelog
    .filter((entry) => entry.at > since)
    .sort((a, b) => a.at.localeCompare(b.at, "en"));

  if (relevant.length === 0) return null;

  const currentIssueIds = new Set(currentIssues.map((i) => i.id));
  let newSignals = 0;
  const newIssueSet = new Set<string>();
  const grownMap = new Map<string, number>();

  for (const entry of relevant) {
    newSignals += entry.newSignals;
    for (const id of entry.newIssueIds) {
      if (currentIssueIds.has(id)) newIssueSet.add(id);
    }
    for (const [id, count] of Object.entries(entry.grownByIssueId)) {
      if (count > 0 && currentIssueIds.has(id)) {
        grownMap.set(id, (grownMap.get(id) ?? 0) + count);
      }
    }
  }

  const newIssueIds = Array.from(newIssueSet).sort((a, b) => a.localeCompare(b, "en"));
  const grownIssues: Array<{ id: string; addedSignals: number }> = [];
  for (const [id, addedSignals] of grownMap.entries()) {
    if (!newIssueSet.has(id) && addedSignals > 0) {
      grownIssues.push({ id, addedSignals });
    }
  }
  grownIssues.sort((a, b) => a.id.localeCompare(b.id, "en"));

  const baselineRanks = ranksAtLastVisit ?? relevant[0].ranksBefore;
  const currentRanks = computeRankMap(currentIssues, currentSignals);
  const movedIssues: Array<{ id: string; fromRank: number; toRank: number }> = [];

  for (const issue of currentIssues) {
    if (newIssueSet.has(issue.id)) continue;
    const fromRank = baselineRanks[issue.id];
    const toRank = currentRanks[issue.id];
    if (typeof fromRank === "number" && typeof toRank === "number" && fromRank !== toRank) {
      movedIssues.push({ id: issue.id, fromRank, toRank });
    }
  }
  movedIssues.sort((a, b) => a.toRank - b.toRank || a.id.localeCompare(b.id, "en"));

  if (
    newSignals === 0 &&
    newIssueIds.length === 0 &&
    movedIssues.length === 0 &&
    grownIssues.length === 0
  ) {
    return null;
  }

  return {
    since,
    newSignals,
    newIssueIds,
    movedIssues,
    grownIssues,
  };
}

const MS_PER_DAY = 86_400_000;

/** Buckets ingest changelog entries into the last `days` UTC dates, oldest first. */
export function buildActivitySeries(
  changelog: readonly IngestChangeLogDoc[],
  now: Date,
  days = 14,
): ProjectActivityDay[] {
  const count = Math.max(0, Math.floor(days));
  const endDayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const series: ProjectActivityDay[] = [];
  const byDate = new Map<string, ProjectActivityDay>();

  for (let i = count - 1; i >= 0; i--) {
    const date = new Date(endDayMs - i * MS_PER_DAY).toISOString().slice(0, 10);
    const bucket: ProjectActivityDay = { date, signals: 0, newIssues: 0 };
    series.push(bucket);
    byDate.set(date, bucket);
  }

  for (const entry of changelog) {
    const bucket = byDate.get(entry.at.slice(0, 10));
    if (!bucket) continue;
    if (entry.kind !== "rebuild") {
      bucket.signals += entry.newSignals;
    }
    bucket.newIssues += entry.newIssueIds.length;
  }

  return series;
}

const SIGNAL_TYPE_PRIORITY: readonly SignalType[] = [
  "churn_risk",
  "blocker",
  "workflow_friction",
  "feature_request",
];

/** Counts active (verified, non-excluded) signals by type and enterprise segment. */
export function buildSignalMix(signals: readonly SignalUnit[]): ProjectSignalMix {
  const mix: ProjectSignalMix = {
    churn_risk: 0,
    blocker: 0,
    workflow_friction: 0,
    feature_request: 0,
    enterprise: 0,
  };
  for (const signal of signals) {
    if (!signal.verified || signal.excluded) continue;
    mix[signal.type] += 1;
    if (signal.segment === "enterprise") {
      mix.enterprise += 1;
    }
  }
  return mix;
}

/**
 * Returns the most common signal type among an issue's active (verified, non-excluded) signals.
 * Ties break in order: churn_risk > blocker > workflow_friction > feature_request.
 */
export function dominantSignalType(
  signalIds: readonly string[],
  signalsById: ReadonlyMap<string, SignalUnit>,
): SignalType | null {
  const counts: Record<SignalType, number> = {
    churn_risk: 0,
    blocker: 0,
    workflow_friction: 0,
    feature_request: 0,
  };
  let total = 0;
  for (const id of signalIds) {
    const signal = signalsById.get(id);
    if (!signal || !signal.verified || signal.excluded) continue;
    counts[signal.type] += 1;
    total += 1;
  }
  if (total === 0) return null;

  let winner: SignalType = SIGNAL_TYPE_PRIORITY[0];
  let bestCount = -1;
  for (const type of SIGNAL_TYPE_PRIORITY) {
    if (counts[type] > bestCount) {
      bestCount = counts[type];
      winner = type;
    }
  }
  return winner;
}

/** Returns up to `limit` most recent changelog entries, newest first. Rebuild entries keep `newSignals: 0`. */
export function buildRecentEvents(
  changelog: readonly IngestChangeLogDoc[],
  limit = 6,
): ProjectActivityEvent[] {
  const cap = Math.max(0, Math.floor(limit));
  if (cap === 0 || changelog.length === 0) return [];
  return [...changelog]
    .sort((a, b) => b.at.localeCompare(a.at, "en"))
    .slice(0, cap)
    .map((entry) => ({
      at: entry.at,
      kind: entry.kind,
      newSignals: entry.kind === "rebuild" ? 0 : entry.newSignals,
      newIssues: entry.newIssueIds.length,
    }));
}
