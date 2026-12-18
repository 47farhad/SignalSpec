/**
 * Stage 4 Deterministic File-Path Verification Gate & Repair Candidates Engine.
 *
 * Validates every non-new `ImpactedFile.path` against Stage 0's `canonicalManifest`
 * using exact normalization, case-insensitive full-path lookup, unique basename
 * matching, and Levenshtein + directory-prefix candidate ranking for 1-shot repair.
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import { STAGE_4_LIMITS } from "../constants";
import type {
  ImpactedFile,
  PathVerificationResult,
} from "../../types/signalspec";

/**
 * Normalizes a repository-relative path:
 * - trims whitespace & accidental wrapping backticks/quotes
 * - strips accidental `[NEW FILE]` prefixes
 * - converts `\` to `/`
 * - collapses repeated `/`
 * - strips leading `./` or `/` and trailing `/`
 */
export function normalizeRepoPath(rawPath: string): string {
  let cleaned = rawPath.trim();

  // Strip accidental surrounding backticks or quotes
  if (
    (cleaned.startsWith("`") && cleaned.endsWith("`")) ||
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  // Strip accidental embedded "[NEW FILE]" marker
  cleaned = cleaned.replace(/^\[NEW\s+FILE\]\s*[-:]?\s*/i, "");

  // Normalize slashes
  cleaned = cleaned.replace(/\\/g, "/").replace(/\/+/g, "/");

  // Strip repeated leading "./" or "/"
  while (cleaned.startsWith("./") || cleaned.startsWith("/")) {
    cleaned = cleaned.startsWith("./") ? cleaned.slice(2) : cleaned.slice(1);
  }

  // Strip trailing slash
  if (cleaned.length > 1 && cleaned.endsWith("/")) {
    cleaned = cleaned.slice(0, -1);
  }

  return cleaned;
}

/**
 * Computes exact Levenshtein edit distance between two strings in O(|a|*|b|) time
 * and O(min(|a|, |b|)) memory.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  // Ensure `short` is the shorter string to minimize row memory
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const m = short.length;
  const n = long.length;

  let prev = new Uint32Array(m + 1);
  let curr = new Uint32Array(m + 1);

  for (let j = 0; j <= m; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    const longChar = long.charCodeAt(i - 1);

    for (let j = 1; j <= m; j++) {
      const cost = longChar === short.charCodeAt(j - 1) ? 0 : 1;
      const deletion = prev[j] + 1;
      const insertion = curr[j - 1] + 1;
      const substitution = prev[j - 1] + cost;
      curr[j] = Math.min(deletion, insertion, substitution);
    }

    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[m];
}

function getBasename(posixPath: string): string {
  const idx = posixPath.lastIndexOf("/");
  return idx === -1 ? posixPath : posixPath.slice(idx + 1);
}

function getDirSegments(posixPath: string): string[] {
  const idx = posixPath.lastIndexOf("/");
  if (idx <= 0) return [];
  return posixPath.slice(0, idx).split("/").filter(Boolean);
}

function sharedPrefixCount(a: string[], b: string[]): number {
  const minLen = Math.min(a.length, b.length);
  let shared = 0;
  for (let i = 0; i < minLen; i++) {
    if (a[i] === b[i]) {
      shared++;
    } else {
      break;
    }
  }
  return shared;
}

/**
 * Ranks canonical manifest paths closest to `targetPath` using shared directory
 * prefix, basename similarity, segment overlap, and normalized Levenshtein distance.
 */
export function findClosestManifestPaths(
  targetPath: string,
  canonicalManifest: string[],
  limit: number = STAGE_4_LIMITS.REPAIR_CANDIDATE_COUNT
): string[] {
  if (limit <= 0 || canonicalManifest.length === 0) return [];

  const normTarget = normalizeRepoPath(targetPath).toLowerCase();
  const targetBase = getBasename(normTarget);
  const targetDirs = getDirSegments(normTarget);
  const targetSegSet = new Set(normTarget.split("/").filter(Boolean));

  const seen = new Set<string>();
  const scored: Array<{
    canonical: string;
    score: number;
    fullDist: number;
  }> = [];

  for (const rawCand of canonicalManifest) {
    if (seen.has(rawCand)) continue;
    seen.add(rawCand);

    const normCand = normalizeRepoPath(rawCand).toLowerCase();
    const candBase = getBasename(normCand);
    const candDirs = getDirSegments(normCand);

    const fullDist = levenshteinDistance(normTarget, normCand);
    const maxFullLen = Math.max(normTarget.length, normCand.length, 1);
    const fullSimilarity = 1 - fullDist / maxFullLen;

    const baseDist = levenshteinDistance(targetBase, candBase);
    const maxBaseLen = Math.max(targetBase.length, candBase.length, 1);
    const baseSimilarity = 1 - baseDist / maxBaseLen;

    const maxDirs = Math.max(targetDirs.length, candDirs.length, 1);
    const dirPrefixRatio =
      targetDirs.length === 0 && candDirs.length === 0
        ? 1
        : sharedPrefixCount(targetDirs, candDirs) / maxDirs;

    // Segment set Jaccard bonus (catches moved directories like src/app/... vs app/...)
    const candSegs = normCand.split("/").filter(Boolean);
    let segIntersection = 0;
    for (const seg of new Set(candSegs)) {
      if (targetSegSet.has(seg)) segIntersection++;
    }
    const segUnion =
      targetSegSet.size + new Set(candSegs).size - segIntersection;
    const segOverlap = segUnion > 0 ? segIntersection / segUnion : 0;

    const exactBaseBonus = targetBase.length > 0 && targetBase === candBase ? 0.25 : 0;

    const score =
      baseSimilarity * 0.4 +
      fullSimilarity * 0.3 +
      dirPrefixRatio * 0.2 +
      segOverlap * 0.1 +
      exactBaseBonus;

    scored.push({
      canonical: rawCand,
      score,
      fullDist,
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.fullDist - b.fullDist ||
      a.canonical.localeCompare(b.canonical)
  );

  return scored.slice(0, limit).map((item) => item.canonical);
}

interface ManifestIndex {
  exactNormalizedMap: Map<string, string>;
  lowerFullMap: Map<string, string[]>;
  exactBasenameMap: Map<string, string[]>;
  lowerBasenameMap: Map<string, string[]>;
}

function buildManifestIndex(canonicalManifest: string[]): ManifestIndex {
  const exactNormalizedMap = new Map<string, string>();
  const lowerFullMap = new Map<string, string[]>();
  const exactBasenameMap = new Map<string, string[]>();
  const lowerBasenameMap = new Map<string, string[]>();

  for (const entry of canonicalManifest) {
    const norm = normalizeRepoPath(entry);
    if (!norm) continue;

    if (!exactNormalizedMap.has(norm)) {
      exactNormalizedMap.set(norm, entry);
    }

    const lower = norm.toLowerCase();
    const lowerArr = lowerFullMap.get(lower);
    if (lowerArr) {
      if (!lowerArr.includes(entry)) lowerArr.push(entry);
    } else {
      lowerFullMap.set(lower, [entry]);
    }

    const base = getBasename(norm);
    const baseArr = exactBasenameMap.get(base);
    if (baseArr) {
      if (!baseArr.includes(entry)) baseArr.push(entry);
    } else {
      exactBasenameMap.set(base, [entry]);
    }

    const lowerBase = base.toLowerCase();
    const lowerBaseArr = lowerBasenameMap.get(lowerBase);
    if (lowerBaseArr) {
      if (!lowerBaseArr.includes(entry)) lowerBaseArr.push(entry);
    } else {
      lowerBasenameMap.set(lowerBase, [entry]);
    }
  }

  return {
    exactNormalizedMap,
    lowerFullMap,
    exactBasenameMap,
    lowerBasenameMap,
  };
}

/**
 * Deterministically verifies Stage 4 `impactedFiles` against `canonicalManifest`:
 * - `isNewFile: true` files are normalized and marked verified (`unverified: false`).
 * - Existing files match via:
 *   (a) exact normalized path match
 *   (b) unique case-insensitive full-path match
 *   (c) unique basename match (ONLY when exactly 1 manifest entry shares that filename)
 * - Unmatched existing files are marked `unverified: true` and listed in
 *   `invalidPathsNeedingRepair` with top closest manifest candidates.
 */
export function verifyImpactedPaths(
  files: ImpactedFile[],
  canonicalManifest: string[]
): PathVerificationResult {
  const index = buildManifestIndex(canonicalManifest);
  const invalidPathsNeedingRepair: PathVerificationResult["invalidPathsNeedingRepair"] =
    [];

  const verifiedFiles: ImpactedFile[] = files.map((file) => {
    const originalRaw = file.path;
    const norm = normalizeRepoPath(originalRaw);

    if (file.isNewFile) {
      const updated: ImpactedFile = {
        ...file,
        path: norm,
        unverified: false,
      };
      if (norm !== originalRaw) {
        updated.normalizedFrom = file.normalizedFrom ?? originalRaw;
      }
      return updated;
    }

    // (a) Exact normalized path match
    const exactMatch = index.exactNormalizedMap.get(norm);
    if (exactMatch !== undefined) {
      const updated: ImpactedFile = {
        ...file,
        path: exactMatch,
        unverified: false,
      };
      if (exactMatch !== originalRaw) {
        updated.normalizedFrom = file.normalizedFrom ?? originalRaw;
      }
      return updated;
    }

    // (b) Unique case-insensitive full-path match
    const lowerMatches = index.lowerFullMap.get(norm.toLowerCase());
    if (lowerMatches && lowerMatches.length === 1) {
      return {
        ...file,
        path: lowerMatches[0],
        unverified: false,
        normalizedFrom: file.normalizedFrom ?? originalRaw,
      };
    }

    // (c) Unique basename match (ONLY when exactly 1 manifest entry has this filename)
    const base = getBasename(norm);
    const exactBaseMatches = index.exactBasenameMap.get(base);
    if (exactBaseMatches && exactBaseMatches.length === 1) {
      return {
        ...file,
        path: exactBaseMatches[0],
        unverified: false,
        normalizedFrom: file.normalizedFrom ?? originalRaw,
      };
    }

    const lowerBaseMatches = index.lowerBasenameMap.get(base.toLowerCase());
    if (lowerBaseMatches && lowerBaseMatches.length === 1) {
      return {
        ...file,
        path: lowerBaseMatches[0],
        unverified: false,
        normalizedFrom: file.normalizedFrom ?? originalRaw,
      };
    }

    // Unmatched: flag unverified and attach top repair candidates
    invalidPathsNeedingRepair.push({
      originalPath: originalRaw,
      candidates: findClosestManifestPaths(norm, canonicalManifest),
    });

    const unverifiedFile: ImpactedFile = {
      ...file,
      path: norm,
      unverified: true,
    };
    if (norm !== originalRaw) {
      unverifiedFile.normalizedFrom = file.normalizedFrom ?? originalRaw;
    }
    return unverifiedFile;
  });

  return {
    verifiedFiles,
    invalidPathsNeedingRepair,
    allVerified: invalidPathsNeedingRepair.length === 0,
  };
}

/**
 * Applies a 1-shot LLM path repair map to unverified `ImpactedFile`s and
 * strictly re-validates every proposed repair against `canonicalManifest`.
 * Any still-invalid path remains `unverified: true`.
 */
export function applyPathRepairs(
  files: ImpactedFile[],
  canonicalManifest: string[],
  repairMap: Record<string, string>
): ImpactedFile[] {
  const index = buildManifestIndex(canonicalManifest);

  return files.map((file) => {
    if (file.isNewFile || !file.unverified) {
      return { ...file };
    }

    const lookupKeys = [
      file.normalizedFrom,
      file.path,
      normalizeRepoPath(file.path),
    ].filter((k): k is string => Boolean(k));

    let proposed: string | undefined;
    for (const key of lookupKeys) {
      if (Object.prototype.hasOwnProperty.call(repairMap, key)) {
        proposed = repairMap[key];
        break;
      }
    }

    if (!proposed) {
      return { ...file, unverified: true };
    }

    const normProposed = normalizeRepoPath(proposed);
    const canonicalMatch = index.exactNormalizedMap.get(normProposed);

    if (canonicalMatch !== undefined) {
      return {
        ...file,
        path: canonicalMatch,
        unverified: false,
        normalizedFrom: file.normalizedFrom ?? file.path,
      };
    }

    return {
      ...file,
      unverified: true,
    };
  });
}

// ============================================================================
// Multi-Repo Verification & Repair (Each File Verified Against Its Own Repo)
// ============================================================================

const MULTI_REPO_OWNER_REGEX =
  /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const MULTI_REPO_NAME_REGEX = /^[A-Za-z0-9_.-]+$/;

function isValidRepoIdentifier(candidate: string): boolean {
  const parts = candidate.split("/");
  if (parts.length !== 2) return false;
  const [owner, repo] = parts;
  if (!owner || !repo) return false;
  if (
    owner === "." ||
    owner === ".." ||
    owner.includes("..") ||
    repo === "." ||
    repo === ".." ||
    repo.includes("..")
  ) {
    return false;
  }
  return MULTI_REPO_OWNER_REGEX.test(owner) && MULTI_REPO_NAME_REGEX.test(repo);
}

function splitQualifiedPath(rawPath: string): {
  repoPrefix: string | null;
  relativePath: string;
} {
  let cleaned = rawPath.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith("`") && cleaned.endsWith("`")) ||
      (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/^\[NEW\s+FILE\]\s*[-:]?\s*/i, "");

  const colonIdx = cleaned.indexOf(":");
  if (colonIdx > 0) {
    const prefix = cleaned.slice(0, colonIdx).trim();
    const rest = cleaned.slice(colonIdx + 1).trim();
    if (isValidRepoIdentifier(prefix) && rest.length > 0) {
      return { repoPrefix: prefix, relativePath: rest };
    }
  }
  return { repoPrefix: null, relativePath: rawPath };
}

export interface MultiRepoPathVerificationOptions {
  /** Per-repository canonical manifests keyed by `"owner/repo"`. */
  manifestsByRepo: Readonly<Record<string, readonly string[]>>;
  /** Fallback repository when `ImpactedFile.repoFullName` is absent and path is unqualified. */
  primaryRepoFullName: string;
  /** When true, always annotate `repoFullName` on verified files and qualify repair keys. */
  isMultiRepo?: boolean;
}

interface RepoManifestEntry {
  repoFullName: string;
  manifest: string[];
  index: ManifestIndex;
}

function buildRepoManifestLookup(
  manifestsByRepo: Readonly<Record<string, readonly string[]>>,
): Map<string, RepoManifestEntry> {
  const map = new Map<string, RepoManifestEntry>();
  for (const [repoFullName, rawManifest] of Object.entries(manifestsByRepo)) {
    const cleanRepo = repoFullName.trim();
    if (!cleanRepo) continue;
    const manifest = Array.from(rawManifest);
    map.set(cleanRepo.toLowerCase(), {
      repoFullName: cleanRepo,
      manifest,
      index: buildManifestIndex(manifest),
    });
  }
  return map;
}

function resolveFileTargetRepo(
  file: ImpactedFile,
  primaryRepoFullName: string,
): {
  targetRepoRaw: string;
  relativeRaw: string;
  hadExplicitRepo: boolean;
} {
  const explicitRepo = file.repoFullName?.trim() || null;
  const split = splitQualifiedPath(file.path);

  if (explicitRepo) {
    // Strip a matching `owner/repo:` prefix if the LLM included both `repoFullName` and a qualified path.
    const matchesExplicit =
      split.repoPrefix !== null &&
      split.repoPrefix.toLowerCase() === explicitRepo.toLowerCase();
    return {
      targetRepoRaw: explicitRepo,
      relativeRaw: matchesExplicit ? split.relativePath : file.path,
      hadExplicitRepo: true,
    };
  }

  if (split.repoPrefix) {
    return {
      targetRepoRaw: split.repoPrefix,
      relativeRaw: split.relativePath,
      hadExplicitRepo: true,
    };
  }

  return {
    targetRepoRaw: primaryRepoFullName.trim(),
    relativeRaw: file.path,
    hadExplicitRepo: false,
  };
}

/**
 * Deterministically verifies Stage 4 `impactedFiles` across multiple repositories.
 * Each file is validated strictly against ITS OWN repository's `canonicalManifest`
 * (absent `repoFullName` defaults to `primaryRepoFullName`). The `[NEW FILE]` rule
 * is unchanged (`isNewFile: true` is normalized and marked verified).
 */
export function verifyImpactedPathsAcrossRepos(
  files: ImpactedFile[],
  options: MultiRepoPathVerificationOptions,
): PathVerificationResult {
  const lookup = buildRepoManifestLookup(options.manifestsByRepo);
  const multiRepo = options.isMultiRepo ?? lookup.size > 1;
  const invalidPathsNeedingRepair: PathVerificationResult["invalidPathsNeedingRepair"] =
    [];

  const verifiedFiles: ImpactedFile[] = files.map((file) => {
    const { targetRepoRaw, relativeRaw, hadExplicitRepo } =
      resolveFileTargetRepo(file, options.primaryRepoFullName);
    const entry = targetRepoRaw
      ? lookup.get(targetRepoRaw.toLowerCase())
      : undefined;
    const resolvedRepo = entry?.repoFullName ?? targetRepoRaw;
    const attachRepo =
      Boolean(resolvedRepo) && (multiRepo || hadExplicitRepo);

    if (file.isNewFile) {
      const norm = normalizeRepoPath(relativeRaw);
      const updated: ImpactedFile = {
        ...file,
        ...(attachRepo ? { repoFullName: resolvedRepo } : {}),
        path: norm,
        unverified: false,
      };
      if (norm !== relativeRaw) {
        updated.normalizedFrom = file.normalizedFrom ?? relativeRaw;
      }
      return updated;
    }

    if (!entry) {
      const norm = normalizeRepoPath(relativeRaw);
      const originalKey =
        multiRepo && resolvedRepo ? `${resolvedRepo}:${relativeRaw}` : relativeRaw;
      invalidPathsNeedingRepair.push({
        originalPath: originalKey,
        candidates: [],
        ...(resolvedRepo ? { repoFullName: resolvedRepo } : {}),
      });
      const unverifiedFile: ImpactedFile = {
        ...file,
        ...(attachRepo ? { repoFullName: resolvedRepo } : {}),
        path: norm,
        unverified: true,
      };
      if (norm !== relativeRaw) {
        unverifiedFile.normalizedFrom = file.normalizedFrom ?? relativeRaw;
      }
      return unverifiedFile;
    }

    const singleResult = verifyImpactedPaths(
      [{ ...file, path: relativeRaw }],
      entry.manifest,
    );
    const checked = singleResult.verifiedFiles[0];
    const annotated: ImpactedFile = {
      ...checked,
      ...(attachRepo ? { repoFullName: entry.repoFullName } : {}),
    };

    if (singleResult.invalidPathsNeedingRepair.length > 0) {
      const inv = singleResult.invalidPathsNeedingRepair[0];
      invalidPathsNeedingRepair.push({
        originalPath: multiRepo
          ? `${entry.repoFullName}:${inv.originalPath}`
          : inv.originalPath,
        candidates: multiRepo
          ? inv.candidates.map((c) => `${entry.repoFullName}:${c}`)
          : inv.candidates,
        repoFullName: entry.repoFullName,
      });
    }

    return annotated;
  });

  return {
    verifiedFiles,
    invalidPathsNeedingRepair,
    allVerified: invalidPathsNeedingRepair.length === 0,
  };
}

/**
 * Applies a 1-shot LLM path repair map across multiple repositories.
 * Each proposed repair is strictly validated against that file's OWN repository
 * manifest; cross-repo substitutions and hallucinated paths stay `unverified: true`.
 */
export function applyPathRepairsAcrossRepos(
  files: ImpactedFile[],
  options: MultiRepoPathVerificationOptions,
  repairMap: Record<string, string>,
): ImpactedFile[] {
  const lookup = buildRepoManifestLookup(options.manifestsByRepo);

  return files.map((file) => {
    if (file.isNewFile || !file.unverified) {
      return { ...file };
    }

    const { targetRepoRaw, relativeRaw } = resolveFileTargetRepo(
      file,
      options.primaryRepoFullName,
    );
    const entry = targetRepoRaw
      ? lookup.get(targetRepoRaw.toLowerCase())
      : undefined;
    if (!entry) {
      return { ...file, unverified: true };
    }

    const normRel = normalizeRepoPath(relativeRaw);
    const lookupKeys = [
      file.normalizedFrom ? `${entry.repoFullName}:${file.normalizedFrom}` : null,
      `${entry.repoFullName}:${relativeRaw}`,
      `${entry.repoFullName}:${normRel}`,
      file.normalizedFrom,
      relativeRaw,
      normRel,
    ].filter((k): k is string => Boolean(k));

    let proposed: string | undefined;
    for (const key of lookupKeys) {
      if (Object.prototype.hasOwnProperty.call(repairMap, key)) {
        proposed = repairMap[key];
        break;
      }
    }

    if (!proposed) {
      return { ...file, unverified: true };
    }

    const splitProposed = splitQualifiedPath(proposed);
    // Reject repairs that attempt to point to a different repository
    if (
      splitProposed.repoPrefix &&
      splitProposed.repoPrefix.toLowerCase() !==
        entry.repoFullName.toLowerCase()
    ) {
      return { ...file, unverified: true };
    }

    const normProposed = normalizeRepoPath(splitProposed.relativePath);
    const canonicalMatch = entry.index.exactNormalizedMap.get(normProposed);
    if (canonicalMatch !== undefined) {
      return {
        ...file,
        repoFullName: entry.repoFullName,
        path: canonicalMatch,
        unverified: false,
        normalizedFrom: file.normalizedFrom ?? relativeRaw,
      };
    }

    return { ...file, unverified: true };
  });
}
