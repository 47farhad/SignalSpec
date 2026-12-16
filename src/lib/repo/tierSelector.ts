/**
 * SignalSpec — Stage 0 3-Tier Token-Budgeted Repository Selector
 *
 * Pure deterministic path filtering, balanced Tier 1 / Tier 2 anchor selection,
 * and UTF-8-safe line/byte truncation enforcing Stage 0 (25k–35k tokens, 400 paths,
 * max 10 Tier 2 anchors) and Stage 4 (50 KB raw file) ceilings.
 */

import {
  AGENT_CONTEXT_FILENAMES,
  AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS,
  IGNORED_TREE_PATTERNS,
  README_FILENAMES,
  ROOT_MANIFEST_FILENAMES,
  SCHEMA_DB_PATH_PATTERNS,
  STAGE_0_LIMITS,
  TOP_LEVEL_ROUTER_PATH_PATTERNS,
} from "@/lib/constants";
import type { TierSelectionResult } from "@/types/signalspec";

// Heuristic token budgets used for Stage 0 pre-flight estimation (hard cap 35k)
const ESTIMATED_TOKENS_PER_TIER1_FILE = 1_400;
const ESTIMATED_TOKENS_PER_TIER2_FILE = 1_800;

/**
 * Normalizes a raw repository path to canonical POSIX format without leading `./` or `/`.
 */
export function normalizeRepoPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .trim();
}

/**
 * Returns true if the path should be stripped from Stage 0 manifests
 * (build dirs, lockfiles, binary/media assets, tests, or traversal segments).
 */
export function isIgnoredTreePath(normalizedPath: string): boolean {
  if (!normalizedPath || normalizedPath.endsWith("/")) {
    return true;
  }
  const segments = normalizedPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return true;
  }
  return IGNORED_TREE_PATTERNS.some((pattern) => pattern.test(normalizedPath));
}

function getLocationPriorityRank(filePath: string): number {
  if (!filePath.includes("/")) return 0; // Shallow root files first
  if (filePath.startsWith("src/")) return 1;
  if (filePath.startsWith("app/")) return 2;
  if (filePath.startsWith("packages/")) return 3;
  if (filePath.startsWith("lib/")) return 4;
  return 5;
}

function pathDepth(filePath: string): number {
  return filePath.split("/").length;
}

/**
 * Deterministic comparator:
 *  1. Root files first (alphabetical)
 *  2. `src/`, `app/`, `packages/`, `lib/` in that priority order (alphabetical within each)
 *  3. Remaining directories (shallower first, then alphabetical)
 */
function compareManifestPaths(a: string, b: string): number {
  const rankA = getLocationPriorityRank(a);
  const rankB = getLocationPriorityRank(b);
  if (rankA !== rankB) {
    return rankA - rankB;
  }
  if (rankA === 5) {
    const depthDiff = pathDepth(a) - pathDepth(b);
    if (depthDiff !== 0) {
      return depthDiff;
    }
  }
  return a.localeCompare(b, "en");
}

function compareAnchorPaths(a: string, b: string, preferPrimarySchema = false): number {
  if (preferPrimarySchema) {
    const isPrimaryA = /(^|\/)(schema\.prisma|drizzle\/schema\.|models\.py)/i.test(a) ? 0 : 1;
    const isPrimaryB = /(^|\/)(schema\.prisma|drizzle\/schema\.|models\.py)/i.test(b) ? 0 : 1;
    if (isPrimaryA !== isPrimaryB) {
      return isPrimaryA - isPrimaryB;
    }
  }
  const depthDiff = pathDepth(a) - pathDepth(b);
  if (depthDiff !== 0) {
    return depthDiff;
  }
  return compareManifestPaths(a, b);
}

function matchesAny(filePath: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(filePath));
}

function selectTier1Paths(filteredPaths: string[]): string[] {
  const rootFiles = filteredPaths.filter((p) => !p.includes("/"));
  const rootSet = new Set(rootFiles);
  const selected: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (p: string) => {
    if (!seen.has(p)) {
      seen.add(p);
      selected.push(p);
    }
  };

  // 1. Primary README (exact priority order, then case-insensitive fallback)
  for (const readmeName of README_FILENAMES) {
    if (rootSet.has(readmeName)) {
      pushUnique(readmeName);
      break;
    }
  }
  if (selected.length === 0) {
    const fallbackReadme = rootFiles.find((f) => /^readme(\.(md|mdx|txt))?$/i.test(f));
    if (fallbackReadme) {
      pushUnique(fallbackReadme);
    }
  }

  // 2. Root package/dependency manifests
  for (const manifestName of ROOT_MANIFEST_FILENAMES) {
    if (rootSet.has(manifestName)) {
      pushUnique(manifestName);
    }
  }

  // 3. Repository AI agent context files (CLAUDE.md, .cursorrules)
  for (const agentFile of AGENT_CONTEXT_FILENAMES) {
    if (rootSet.has(agentFile)) {
      pushUnique(agentFile);
    }
  }

  return selected;
}

function selectBalancedTier2Anchors(
  filteredPaths: string[],
  tier1Set: Set<string>,
  maxFiles: number,
): string[] {
  const candidates = filteredPaths.filter((p) => !tier1Set.has(p));

  const schemaDbBucket = candidates
    .filter((p) => matchesAny(p, SCHEMA_DB_PATH_PATTERNS))
    .sort((a, b) => compareAnchorPaths(a, b, true));

  const authBillingBucket = candidates
    .filter((p) => matchesAny(p, AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS))
    .sort((a, b) => compareAnchorPaths(a, b, false));

  const routerBucket = candidates
    .filter((p) => matchesAny(p, TOP_LEVEL_ROUTER_PATH_PATTERNS))
    .sort((a, b) => compareAnchorPaths(a, b, false));

  const buckets = [schemaDbBucket, authBillingBucket, routerBucket];
  const cursors = [0, 0, 0];
  const selected: string[] = [];
  const seen = new Set<string>();

  // Round-robin across the 3 architectural buckets so one large bucket
  // (e.g. 80 API routes) never starves schema or auth/billing anchors.
  let madeProgress = true;
  while (selected.length < maxFiles && madeProgress) {
    madeProgress = false;
    for (let b = 0; b < buckets.length && selected.length < maxFiles; b++) {
      const bucket = buckets[b];
      while (cursors[b] < bucket.length) {
        const candidate = bucket[cursors[b]++];
        if (!seen.has(candidate)) {
          seen.add(candidate);
          selected.push(candidate);
          madeProgress = true;
          break;
        }
      }
    }
  }

  return selected;
}

function estimateStage0Tokens(
  canonicalManifest: string[],
  tier1Paths: string[],
  tier2AnchorPaths: string[],
): number {
  const manifestChars = canonicalManifest.reduce(
    (sum, p) => sum + p.length + 2,
    0,
  );
  const manifestTokens = Math.ceil(manifestChars / 4);
  const tier1Tokens = tier1Paths.length * ESTIMATED_TOKENS_PER_TIER1_FILE;
  const tier2Tokens = tier2AnchorPaths.length * ESTIMATED_TOKENS_PER_TIER2_FILE;
  return manifestTokens + tier1Tokens + tier2Tokens;
}

/**
 * Deterministic Stage 0 3-tier selector.
 * Produces `canonicalManifest` (<= 400 paths), `tier1Paths`, balanced `tier2AnchorPaths` (<= 10),
 * and `estimatedTokens` strictly <= `STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING` (35,000).
 */
export function selectRepositoryTiers(
  rawTreePaths: string[],
): TierSelectionResult {
  const uniqueFilteredSet = new Set<string>();

  for (const raw of rawTreePaths) {
    if (typeof raw !== "string") continue;
    const normalized = normalizeRepoPath(raw);
    if (!isIgnoredTreePath(normalized)) {
      uniqueFilteredSet.add(normalized);
    }
  }

  const sortedAll = Array.from(uniqueFilteredSet).sort(compareManifestPaths);

  const tier1Paths = selectTier1Paths(sortedAll);
  const tier1Set = new Set(tier1Paths);

  const tier2AnchorPaths = selectBalancedTier2Anchors(
    sortedAll,
    tier1Set,
    STAGE_0_LIMITS.TIER2_MAX_FILES,
  );

  // Guarantee all selected Tier 1 & Tier 2 anchors appear in canonicalManifest
  // even when a monorepo exceeds 400 filtered paths.
  let canonicalManifest: string[];
  if (sortedAll.length <= STAGE_0_LIMITS.MAX_MANIFEST_PATHS) {
    canonicalManifest = sortedAll;
  } else {
    const pinnedSet = new Set<string>([...tier1Paths, ...tier2AnchorPaths]);
    const manifestSet = new Set<string>(pinnedSet);
    for (const candidate of sortedAll) {
      if (manifestSet.size >= STAGE_0_LIMITS.MAX_MANIFEST_PATHS) {
        break;
      }
      manifestSet.add(candidate);
    }
    canonicalManifest = Array.from(manifestSet).sort(compareManifestPaths);
  }

  // Enforce hard 35,000-token ceiling defensively.
  let estimatedTokens = estimateStage0Tokens(
    canonicalManifest,
    tier1Paths,
    tier2AnchorPaths,
  );
  while (
    estimatedTokens > STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING &&
    tier2AnchorPaths.length > 0
  ) {
    tier2AnchorPaths.pop();
    estimatedTokens = estimateStage0Tokens(
      canonicalManifest,
      tier1Paths,
      tier2AnchorPaths,
    );
  }
  if (estimatedTokens > STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING) {
    estimatedTokens = STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING;
  }

  return {
    canonicalManifest,
    tier1Paths,
    tier2AnchorPaths,
    estimatedTokens,
  };
}

// ============================================================================
// Deterministic Line & Byte Truncation Helpers
// ============================================================================

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r?\n/).length;
}

/**
 * Truncates UTF-8 text to at most `maxLines` lines (Stage 0 250-line cap).
 */
export function truncateToLineCap(
  content: string,
  maxLines: number,
): { text: string; truncated: boolean; lineCount: number } {
  if (content.length === 0 || maxLines <= 0) {
    return {
      text: "",
      truncated: content.length > 0,
      lineCount: 0,
    };
  }

  const lines = content.split(/\r?\n/);
  if (lines.length <= maxLines) {
    return {
      text: content,
      truncated: false,
      lineCount: lines.length,
    };
  }

  const sliced = lines.slice(0, maxLines);
  return {
    text: sliced.join("\n"),
    truncated: true,
    lineCount: sliced.length,
  };
}

/**
 * Slices a UTF-8 Buffer to at most `maxBytes` without splitting a multi-byte UTF-8 sequence.
 */
function sliceUtf8Safe(buf: Buffer, maxBytes: number): Buffer {
  if (buf.length <= maxBytes) {
    return buf;
  }
  if (maxBytes <= 0) {
    return Buffer.alloc(0);
  }

  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (10xxxxxx)
  let continuationCount = 0;
  while (end > 0 && (buf[end] & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
    continuationCount += 1;
    if (continuationCount > 4) break;
  }

  // If the byte at `end` is a multi-byte lead byte whose sequence was cut short,
  // excluding `end` guarantees valid UTF-8.
  return buf.subarray(0, end);
}

/**
 * Truncates UTF-8 text to at most `maxBytes` bytes (Stage 4 50 KB cap),
 * respecting UTF-8 codepoint boundaries.
 */
export function truncateToByteCap(
  content: string,
  maxBytes: number,
): { text: string; truncated: boolean; byteSize: number; lineCount: number } {
  const fullBuf = Buffer.from(content, "utf8");
  if (fullBuf.length <= maxBytes) {
    return {
      text: content,
      truncated: false,
      byteSize: fullBuf.length,
      lineCount: countLines(content),
    };
  }

  const slicedBuf = sliceUtf8Safe(fullBuf, maxBytes);
  const text = slicedBuf.toString("utf8");
  return {
    text,
    truncated: true,
    byteSize: slicedBuf.length,
    lineCount: countLines(text),
  };
}
