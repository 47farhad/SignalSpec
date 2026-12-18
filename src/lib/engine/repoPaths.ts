/**
 * Multi-Repo Canonical Path Helpers.
 *
 * Defines the canonical qualified path format `owner/repo:path/to/file` used across
 * multi-repo projects. An unqualified path (`path/to/file`) resolves to the project's
 * primary repository for backward compatibility with single-repo workspaces and the
 * `dubinc/dub` demo.
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import type { ParsedRepoPath, QualifiedRepoPath } from "../../types/signalspec";
import { normalizeRepoPath } from "./pathVerifier";

const OWNER_SEGMENT_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;

function isValidRepoFullName(candidate: string): boolean {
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
  return OWNER_SEGMENT_REGEX.test(owner) && REPO_SEGMENT_REGEX.test(repo);
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("`") && trimmed.endsWith("`")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Formats a repository-relative path into canonical `owner/repo:path/to/file` form.
 * Throws if `repoFullName` is not a valid `owner/repo` identifier or `filePath` is empty.
 */
export function qualifyRepoPath(
  repoFullName: string,
  filePath: string,
): QualifiedRepoPath {
  const cleanRepo = repoFullName.trim();
  if (!isValidRepoFullName(cleanRepo)) {
    throw new Error(
      `Invalid repository identifier '${repoFullName}'. Expected 'owner/repo'.`,
    );
  }

  const parsed = parseRepoPath(filePath);
  const normalizedPath = parsed.qualified ? parsed.path : normalizeRepoPath(filePath);
  if (!normalizedPath) {
    throw new Error("File path must be non-empty when qualifying a repo path.");
  }

  return `${cleanRepo}:${normalizedPath}`;
}

/**
 * Parses a potentially qualified path (`owner/repo:path/to/file`) or an unqualified
 * primary-repo path (`path/to/file`).
 *
 * When unqualified, `repoFullName` resolves to `primaryRepoFullName` if supplied, else `null`.
 */
export function parseRepoPath(
  rawPath: string,
  primaryRepoFullName?: string,
): ParsedRepoPath {
  const cleaned = stripOuterQuotes(rawPath);
  const colonIdx = cleaned.indexOf(":");

  if (colonIdx > 0) {
    const prefix = cleaned.slice(0, colonIdx).trim();
    const rest = cleaned.slice(colonIdx + 1);
    if (isValidRepoFullName(prefix)) {
      const normalizedRest = normalizeRepoPath(rest);
      if (normalizedRest) {
        return {
          repoFullName: prefix,
          path: normalizedRest,
          qualified: true,
        };
      }
    }
  }

  const fallbackRepo = primaryRepoFullName?.trim() || null;
  return {
    repoFullName: fallbackRepo,
    path: normalizeRepoPath(cleaned),
    qualified: false,
  };
}

/** Returns true when `rawPath` carries an explicit valid `owner/repo:` prefix. */
export function isQualifiedRepoPath(rawPath: string): boolean {
  return parseRepoPath(rawPath).qualified;
}

export interface MergeRepoManifestsOptions {
  /**
   * When `false` and exactly one repository is provided, returns unqualified
   * normalized paths (backward-compatible with single-repo callers).
   * Defaults to `true` (always returns `owner/repo:path/to/file`).
   */
  qualifySingleRepo?: boolean;
}

/**
 * Deterministically merges per-repository manifests (`{ [owner/repo]: paths }`)
 * into a single deduplicated, sorted project manifest.
 */
export function mergeRepoManifests(
  manifestsByRepo: Readonly<Record<string, readonly string[]>>,
  options: MergeRepoManifestsOptions = {},
): QualifiedRepoPath[] {
  const qualifySingleRepo = options.qualifySingleRepo ?? true;
  const repoNames = Object.keys(manifestsByRepo).sort((a, b) =>
    a.localeCompare(b, "en"),
  );
  const shouldQualify = qualifySingleRepo || repoNames.length > 1;

  const seen = new Set<string>();
  const merged: string[] = [];

  for (const repoFullName of repoNames) {
    const cleanRepo = repoFullName.trim();
    if (!isValidRepoFullName(cleanRepo)) {
      throw new Error(
        `Invalid repository identifier '${repoFullName}' in manifest map.`,
      );
    }

    const paths = manifestsByRepo[repoFullName] ?? [];
    for (const rawPath of paths) {
      const parsed = parseRepoPath(rawPath);
      const normalized = parsed.qualified
        ? parsed.path
        : normalizeRepoPath(rawPath);
      if (!normalized) continue;

      const entry = shouldQualify
        ? `${parsed.qualified && parsed.repoFullName ? parsed.repoFullName : cleanRepo}:${normalized}`
        : normalized;

      if (!seen.has(entry)) {
        seen.add(entry);
        merged.push(entry);
      }
    }
  }

  merged.sort((a, b) => a.localeCompare(b, "en"));
  return merged;
}
