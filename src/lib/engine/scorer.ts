/**
 * Stage 3 Deterministic Prioritization, Two-Stage Effort (E0 / E1)
 * & Human-in-the-Loop Cluster Mutation Engine.
 *
 * Exact formula:
 *   Priority Score = Sum(w_type^(L) * w_segment) / (E ^ alpha_L)
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import {
  AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS,
  BACKEND_PATH_PATTERNS,
  EFFORT_CONSTANTS,
  FRONTEND_PATH_PATTERNS,
  SCHEMA_DB_PATH_PATTERNS,
  SEGMENT_WEIGHTS,
  STRATEGY_LENS_CONFIG,
} from "../constants";
import type {
  CapabilityRelation,
  ClusterMutationAction,
  ClusterScoreResult,
  EffortBreakdown,
  EffortStage,
  ImpactedFile,
  OpportunityCluster,
  SignalType,
  SignalUnit,
  StrategyLens,
} from "../../types/signalspec";
import { parseRepoPath } from "./repoPaths";

// ============================================================================
// 1. Signal Override Overlay
// ============================================================================

/**
 * Returns a view of `signal` with any `userOverrides` applied on top of the
 * LLM-assigned fields without mutating the original object.
 */
export function getEffectiveSignal(signal: SignalUnit): SignalUnit {
  const overrides = signal.userOverrides;
  if (!overrides) return { ...signal };

  return {
    ...signal,
    type: overrides.type ?? signal.type,
    segment: overrides.segment ?? signal.segment,
    capabilityRelation: overrides.capabilityRelation ?? signal.capabilityRelation,
    mappedModules: overrides.mappedModules ?? signal.mappedModules,
    excluded: overrides.excluded ?? signal.excluded,
  };
}

// ============================================================================
// 2. Two-Stage Deterministic Effort / Blast Radius (E0 Provisional & E1 Verified)
// ============================================================================

function normalizePathForEffort(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/$/, "");
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function matchesAnyPattern(path: string, patterns: readonly RegExp[]): boolean {
  const relativePath = parseRepoPath(path).path;
  return patterns.some((rx) => rx.test(relativePath));
}

function computeEffortFromPaths(
  paths: string[],
  stage: EffortStage,
  options?: { forceSchemaOrDb?: boolean; forceAuthOrBilling?: boolean }
): EffortBreakdown {
  const uniqueSet = new Set<string>();
  for (const p of paths) {
    const normalized = normalizePathForEffort(p);
    if (normalized.length > 0) {
      uniqueSet.add(normalized);
    }
  }

  const uniquePaths = Array.from(uniqueSet);
  const uniqueModuleCount = uniquePaths.length;

  let baseScore: number = EFFORT_CONSTANTS.MIN_SCORE;
  if (uniqueModuleCount > 0) {
    const bracket = EFFORT_CONSTANTS.BASE_BRACKETS.find(
      (b) =>
        uniqueModuleCount >= b.minModules && uniqueModuleCount <= b.maxModules
    );
    baseScore = bracket ? bracket.score : 2.5;
  }

  const touchesSchemaOrDb =
    Boolean(options?.forceSchemaOrDb) ||
    uniquePaths.some((p) => matchesAnyPattern(p, SCHEMA_DB_PATH_PATTERNS));

  const touchesAuthOrBilling =
    Boolean(options?.forceAuthOrBilling) ||
    uniquePaths.some((p) =>
      matchesAnyPattern(p, AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS)
    );

  const hasFrontend = uniquePaths.some((p) =>
    matchesAnyPattern(p, FRONTEND_PATH_PATTERNS)
  );
  const hasBackend = uniquePaths.some((p) =>
    matchesAnyPattern(p, BACKEND_PATH_PATTERNS)
  );
  const spansFrontendAndBackend = hasFrontend && hasBackend;

  let rawScore = baseScore;
  if (touchesSchemaOrDb) rawScore += EFFORT_CONSTANTS.MODIFIERS.SCHEMA_OR_DB;
  if (touchesAuthOrBilling) {
    rawScore += EFFORT_CONSTANTS.MODIFIERS.AUTH_OR_BILLING;
  }
  if (spansFrontendAndBackend) {
    rawScore += EFFORT_CONSTANTS.MODIFIERS.FULL_STACK_SPAN;
  }

  const clamped = Math.max(
    EFFORT_CONSTANTS.MIN_SCORE,
    Math.min(EFFORT_CONSTANTS.MAX_SCORE, rawScore)
  );

  return {
    score: roundTo(clamped, 2),
    stage,
    uniqueModuleCount,
    baseScore,
    touchesSchemaOrDb,
    touchesAuthOrBilling,
    spansFrontendAndBackend,
  };
}

/**
 * Computes Stage 3 Provisional Effort (E0) purely from `mappedModules`.
 * Strictly clamped to `[1.0, 5.0]`.
 */
export function computeProvisionalEffort(
  mappedModules: string[]
): EffortBreakdown {
  return computeEffortFromPaths(mappedModules, "provisional");
}

/**
 * Computes Stage 4 Verified Effort (E1) from concrete `impactedFiles` plus
 * migration and auth/billing flags. Excludes `unverified: true` files unless
 * all files are unverified. Strictly clamped to `[1.0, 5.0]`.
 */
export function computeVerifiedEffort(params: {
  impactedFiles: ImpactedFile[];
  requiresMigration: boolean;
  touchesAuthOrBilling: boolean;
}): EffortBreakdown {
  const verifiedOnly = params.impactedFiles.filter((f) => !f.unverified);
  const activeFiles =
    verifiedOnly.length > 0 ? verifiedOnly : params.impactedFiles;

  return computeEffortFromPaths(
    activeFiles.map((f) =>
      f.repoFullName?.trim() ? `${f.repoFullName.trim()}:${f.path}` : f.path,
    ),
    "verified",
    {
      forceSchemaOrDb: params.requiresMigration,
      forceAuthOrBilling: params.touchesAuthOrBilling,
    }
  );
}

// ============================================================================
// 3. Deterministic Cluster Scoring & Ranking
// ============================================================================

function isReadonlySignalMap(
  input:
    | ReadonlyMap<string, SignalUnit>
    | Record<string, SignalUnit>
    | SignalUnit[]
): input is ReadonlyMap<string, SignalUnit> {
  return (
    input instanceof Map ||
    (!Array.isArray(input) &&
      typeof (input as ReadonlyMap<string, SignalUnit>).get === "function" &&
      typeof (input as ReadonlyMap<string, SignalUnit>).has === "function")
  );
}

function toSignalLookupMap(
  signalsInput:
    | ReadonlyMap<string, SignalUnit>
    | Record<string, SignalUnit>
    | SignalUnit[]
): ReadonlyMap<string, SignalUnit> {
  if (isReadonlySignalMap(signalsInput)) {
    return signalsInput;
  }
  const map = new Map<string, SignalUnit>();
  if (Array.isArray(signalsInput)) {
    for (const s of signalsInput) {
      map.set(s.id, s);
    }
  } else {
    for (const [key, value] of Object.entries(signalsInput)) {
      map.set(key, value);
    }
  }
  return map;
}

const SEVERITY_ORDER: readonly SignalType[] = [
  "churn_risk",
  "blocker",
  "workflow_friction",
  "feature_request",
];

/**
 * Deterministically scores a single `OpportunityCluster` under `lens`:
 *   Priority Score = Sum(w_type^(L) * w_segment^(L)) / (E ^ alpha_L)
 *
 * Enforces the Author Dedup Tie-Breaker:
 * - Active signals must be verified, non-excluded, and non-duplicate.
 * - Multiple signals from the same `authorId` in a cluster count ONCE using
 *   their highest `w_type^(L)` and the `enterprise` multiplier if ANY
 *   of that author's signals in the cluster is `enterprise`.
 */
export function scoreCluster(
  cluster: OpportunityCluster,
  signalsInput:
    | ReadonlyMap<string, SignalUnit>
    | Record<string, SignalUnit>
    | SignalUnit[],
  lens: StrategyLens
): Omit<ClusterScoreResult, "rank"> {
  const signalMap = toSignalLookupMap(signalsInput);
  const lensConfig = STRATEGY_LENS_CONFIG[lens];
  const segmentWeights = lensConfig.segmentWeights ?? SEGMENT_WEIGHTS;

  const seenSignalIds = new Set<string>();
  const authorBuckets = new Map<string, SignalUnit[]>();

  for (const signalId of cluster.signalIds) {
    if (seenSignalIds.has(signalId)) continue;
    seenSignalIds.add(signalId);

    const rawSignal = signalMap.get(signalId);
    if (!rawSignal) continue;

    const effective = getEffectiveSignal(rawSignal);
    if (!effective.verified || effective.excluded || effective.duplicateOfId) {
      continue;
    }

    const trimmedAuthor = effective.authorId?.trim().toLowerCase() ?? "";
    const bucketKey =
      trimmedAuthor.length > 0 ? `author:${trimmedAuthor}` : `anon:${effective.id}`;

    const existing = authorBuckets.get(bucketKey);
    if (existing) {
      existing.push(effective);
    } else {
      authorBuckets.set(bucketKey, [effective]);
    }
  }

  let weightedImpactSum = 0;
  let enterpriseAccountCount = 0;
  const accountsBySeverity: Record<SignalType, number> = {
    churn_risk: 0,
    blocker: 0,
    workflow_friction: 0,
    feature_request: 0,
  };

  for (const bucket of authorBuckets.values()) {
    let maxTypeWeight = 0;
    let hasEnterprise = false;
    let mostSevereIdx = SEVERITY_ORDER.length - 1;

    for (const sig of bucket) {
      const weight = lensConfig.typeWeights[sig.type];
      if (weight > maxTypeWeight) {
        maxTypeWeight = weight;
      }
      const sevIdx = SEVERITY_ORDER.indexOf(sig.type);
      if (sevIdx !== -1 && sevIdx < mostSevereIdx) {
        mostSevereIdx = sevIdx;
      }
      if (sig.segment === "enterprise") {
        hasEnterprise = true;
      }
    }

    accountsBySeverity[SEVERITY_ORDER[mostSevereIdx]] += 1;
    if (hasEnterprise) {
      enterpriseAccountCount += 1;
    }

    const segmentMultiplier = hasEnterprise
      ? segmentWeights.enterprise
      : segmentWeights.default;
    weightedImpactSum += maxTypeWeight * segmentMultiplier;
  }

  const effort =
    cluster.verifiedEffort != null
      ? cluster.verifiedEffort
      : computeProvisionalEffort(cluster.mappedModules);

  const denominator =
    lensConfig.effortExponent === 0
      ? 1
      : Math.pow(effort.score, lensConfig.effortExponent);

  const priorityScore =
    denominator > 0 ? weightedImpactSum / denominator : weightedImpactSum;

  return {
    clusterId: cluster.id,
    lens,
    priorityScore: roundTo(priorityScore, 4),
    weightedImpactSum: roundTo(weightedImpactSum, 4),
    effectiveAccountCount: authorBuckets.size,
    accountsBySeverity,
    enterpriseAccountCount,
    effort,
  };
}

/**
 * Scores and ranks all clusters deterministically under `lens`.
 * Sort order: `priorityScore` desc -> `weightedImpactSum` desc -> `effort.score` asc -> `clusterId` asc.
 */
export function rankClusters(
  clusters: OpportunityCluster[],
  signals: SignalUnit[],
  lens: StrategyLens
): ClusterScoreResult[] {
  const signalMap = toSignalLookupMap(signals);
  const scored = clusters.map((cluster) =>
    scoreCluster(cluster, signalMap, lens)
  );

  scored.sort(
    (a, b) =>
      b.priorityScore - a.priorityScore ||
      b.weightedImpactSum - a.weightedImpactSum ||
      a.effort.score - b.effort.score ||
      a.clusterId.localeCompare(b.clusterId)
  );

  return scored.map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
  }));
}

// ============================================================================
// 4. Deterministic Human-in-the-Loop Cluster Mutations (Merge / Split / Modules)
// ============================================================================

const CAPABILITY_TIE_ORDER: readonly CapabilityRelation[] = [
  "bug_in_existing_flow",
  "missing_capability",
  "user_misunderstanding",
];

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "opportunity";
}

function computeDominantCapabilityRelation(
  signalIds: string[],
  signalMap: ReadonlyMap<string, SignalUnit>,
  fallback: CapabilityRelation
): CapabilityRelation {
  const counts: Record<CapabilityRelation, number> = {
    bug_in_existing_flow: 0,
    missing_capability: 0,
    user_misunderstanding: 0,
  };

  let total = 0;
  for (const id of signalIds) {
    const sig = signalMap.get(id);
    if (!sig) continue;
    const effective = getEffectiveSignal(sig);
    counts[effective.capabilityRelation]++;
    total++;
  }

  if (total === 0) return fallback;

  let winner: CapabilityRelation = CAPABILITY_TIE_ORDER[0];
  let bestCount = -1;
  for (const rel of CAPABILITY_TIE_ORDER) {
    if (counts[rel] > bestCount) {
      bestCount = counts[rel];
      winner = rel;
    }
  }
  return winner;
}

function generateNextClusterId(existing: OpportunityCluster[]): string {
  let maxNum = 0;
  const existingIds = new Set<string>();

  for (const c of existing) {
    existingIds.add(c.id);
    const match = /^CL-(\d+)$/i.exec(c.id);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }

  let next = maxNum + 1;
  let candidate = `CL-${String(next).padStart(2, "0")}`;
  while (existingIds.has(candidate)) {
    next++;
    candidate = `CL-${String(next).padStart(2, "0")}`;
  }
  return candidate;
}

function generateUniqueSlug(
  baseTitle: string,
  existing: OpportunityCluster[]
): string {
  const used = new Set(existing.map((c) => c.slug));
  const base = slugifyTitle(baseTitle);
  if (!used.has(base)) return base;

  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix++;
  }
  return `${base}-${suffix}`;
}

/**
 * Deterministically applies `merge`, `split`, and `update_modules` mutations
 * to a list of `OpportunityCluster`s without mutating inputs.
 */
export function applyClusterMutations(
  clusters: OpportunityCluster[],
  signals: SignalUnit[],
  mutations: ClusterMutationAction[]
): OpportunityCluster[] {
  const signalMap = toSignalLookupMap(signals);

  let working: OpportunityCluster[] = clusters.map((c) => ({
    ...c,
    signalIds: [...c.signalIds],
    mappedModules: [...c.mappedModules],
    contradiction: c.contradiction
      ? {
          ...c.contradiction,
          sideASignalIds: [...c.contradiction.sideASignalIds],
          sideBSignalIds: [...c.contradiction.sideBSignalIds],
        }
      : null,
    mergedFromClusterIds: c.mergedFromClusterIds
      ? [...c.mergedFromClusterIds]
      : undefined,
  }));

  for (const mutation of mutations) {
    if (mutation.action === "merge") {
      if (mutation.sourceClusterId === mutation.targetClusterId) continue;
      const source = working.find((c) => c.id === mutation.sourceClusterId);
      const target = working.find((c) => c.id === mutation.targetClusterId);
      if (!source || !target) continue;

      const mergedSignalIds = dedupeStrings([
        ...target.signalIds,
        ...source.signalIds,
      ]);
      const mergedModules = dedupeStrings([
        ...target.mappedModules,
        ...source.mappedModules,
      ]);
      const mergedFrom = dedupeStrings([
        ...(target.mergedFromClusterIds ?? []),
        ...(source.mergedFromClusterIds ?? []),
        source.id,
      ]);

      target.signalIds = mergedSignalIds;
      target.mappedModules = mergedModules;
      target.dominantCapabilityRelation = computeDominantCapabilityRelation(
        mergedSignalIds,
        signalMap,
        target.dominantCapabilityRelation
      );
      target.provisionalEffort = computeProvisionalEffort(mergedModules);
      target.verifiedEffort = null;
      target.mergedFromClusterIds = mergedFrom;

      working = working.filter((c) => c.id !== source.id);
      continue;
    }

    if (mutation.action === "split") {
      const source = working.find((c) => c.id === mutation.sourceClusterId);
      if (!source) continue;

      const requestedSet = new Set(mutation.signalIds);
      const movingIds = source.signalIds.filter((id) => requestedSet.has(id));
      if (movingIds.length === 0) continue;

      const movingSet = new Set(movingIds);
      source.signalIds = source.signalIds.filter((id) => !movingSet.has(id));
      source.dominantCapabilityRelation = computeDominantCapabilityRelation(
        source.signalIds,
        signalMap,
        source.dominantCapabilityRelation
      );
      source.provisionalEffort = computeProvisionalEffort(source.mappedModules);
      source.verifiedEffort = null;

      if (source.contradiction) {
        const nextSideA = source.contradiction.sideASignalIds.filter(
          (id) => !movingSet.has(id)
        );
        const nextSideB = source.contradiction.sideBSignalIds.filter(
          (id) => !movingSet.has(id)
        );
        source.contradiction =
          nextSideA.length > 0 && nextSideB.length > 0
            ? {
                ...source.contradiction,
                sideASignalIds: nextSideA,
                sideBSignalIds: nextSideB,
              }
            : null;
      }

      const movedSignalModules = dedupeStrings(
        movingIds.flatMap((id) => {
          const sig = signalMap.get(id);
          return sig ? getEffectiveSignal(sig).mappedModules : [];
        })
      );

      if (
        mutation.targetClusterId &&
        mutation.targetClusterId !== source.id
      ) {
        const target = working.find((c) => c.id === mutation.targetClusterId);
        if (target) {
          target.signalIds = dedupeStrings([...target.signalIds, ...movingIds]);
          target.mappedModules = dedupeStrings([
            ...target.mappedModules,
            ...movedSignalModules,
          ]);
          target.dominantCapabilityRelation = computeDominantCapabilityRelation(
            target.signalIds,
            signalMap,
            target.dominantCapabilityRelation
          );
          target.provisionalEffort = computeProvisionalEffort(
            target.mappedModules
          );
          target.verifiedEffort = null;
          continue;
        }
      }

      // Spawn a clean new cluster
      const newModules =
        movedSignalModules.length > 0
          ? movedSignalModules
          : [...source.mappedModules];
      const newTitle =
        mutation.newClusterTitle?.trim() || `${source.title} (Split)`;
      const newSummary =
        mutation.newClusterSummary?.trim() ||
        `Split from ${source.title} (${movingIds.length} signal${
          movingIds.length === 1 ? "" : "s"
        }).`;

      const newCluster: OpportunityCluster = {
        id: generateNextClusterId(working),
        slug: generateUniqueSlug(newTitle, working),
        title: newTitle,
        summary: newSummary,
        signalIds: movingIds,
        mappedModules: newModules,
        dominantCapabilityRelation: computeDominantCapabilityRelation(
          movingIds,
          signalMap,
          source.dominantCapabilityRelation
        ),
        contradiction: null,
        provisionalEffort: computeProvisionalEffort(newModules),
        verifiedEffort: null,
      };
      working.push(newCluster);
      continue;
    }

    if (mutation.action === "update_modules") {
      const target = working.find((c) => c.id === mutation.clusterId);
      if (!target) continue;

      const updatedModules = dedupeStrings(
        mutation.mappedModules.map(normalizePathForEffort)
      );
      target.mappedModules = updatedModules;
      target.verifiedEffort = null;
      target.provisionalEffort = computeProvisionalEffort(updatedModules);
    }
  }

  return working;
}
