/**
 * SignalSpec — Dev-Only Local Filesystem Repository Provider
 *
 * Strictly forbidden in production (`NODE_ENV === "production"`).
 * Walks `TARGET_REPO_DIR` using Node `fs.promises` (NEVER invokes `git` or
 * `child_process`), enforces strict `path.resolve` + `fs.realpath` containment
 * against path traversal (`../`), ignores `IGNORED_TREE_PATTERNS` & `.git`,
 * and skips binary files containing null bytes.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { RepoProvider, RepoTreeMetadata } from "@/lib/repo/github";
import {
  isIgnoredTreePath,
  normalizeRepoPath,
  truncateToByteCap,
  truncateToLineCap,
} from "@/lib/repo/tierSelector";
import type { RepoFileContent } from "@/types/signalspec";

export class LocalRepoProviderError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 403, code = "LOCAL_REPO_ERROR") {
    super(message);
    this.name = "LocalRepoProviderError";
    this.status = status;
    this.code = code;
  }
}

function isInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Creates a dev-only local filesystem `RepoProvider` locked to `TARGET_REPO_DIR`.
 */
export function createLocalRepoProvider(
  targetDirOverride?: string,
): RepoProvider {
  if (process.env.NODE_ENV === "production") {
    throw new LocalRepoProviderError(
      "Local repository provider is disabled in production.",
      403,
      "LOCAL_REPO_DISABLED_IN_PROD",
    );
  }

  const configuredDir = targetDirOverride ?? process.env.TARGET_REPO_DIR;
  if (!configuredDir || configuredDir.trim().length === 0) {
    throw new LocalRepoProviderError(
      "TARGET_REPO_DIR must be configured to use the local repository provider.",
      400,
      "TARGET_REPO_DIR_UNSET",
    );
  }

  const resolvedRoot = path.resolve(configuredDir);
  const repoDisplayName = `local/${path.basename(resolvedRoot) || "repo"}`;

  async function assertValidRoot(): Promise<string> {
    let realRoot: string;
    try {
      realRoot = await fs.realpath(resolvedRoot);
      const stat = await fs.stat(realRoot);
      if (!stat.isDirectory()) {
        throw new LocalRepoProviderError(
          "TARGET_REPO_DIR must point to a directory.",
          400,
          "TARGET_REPO_DIR_INVALID",
        );
      }
    } catch (err) {
      if (err instanceof LocalRepoProviderError) throw err;
      throw new LocalRepoProviderError(
        "TARGET_REPO_DIR does not exist or is not accessible.",
        400,
        "TARGET_REPO_DIR_NOT_FOUND",
      );
    }
    return realRoot;
  }

  async function walkDirectory(
    realRoot: string,
    currentDir: string,
    collectedPaths: string[],
    hashAccumulator: string[],
  ): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, "en"));

    for (const entry of entries) {
      if (entry.name === ".git" || entry.isSymbolicLink()) {
        continue;
      }

      const fullEntryPath = path.join(currentDir, entry.name);
      if (!isInsideRoot(realRoot, fullEntryPath)) {
        continue;
      }

      const relPosix = normalizeRepoPath(path.relative(realRoot, fullEntryPath));
      if (!relPosix) continue;

      if (entry.isDirectory()) {
        // Quick skip ignored directories (e.g. node_modules, .next, dist, __tests__)
        if (isIgnoredTreePath(`${relPosix}/placeholder.ts`)) {
          continue;
        }
        await walkDirectory(realRoot, fullEntryPath, collectedPaths, hashAccumulator);
      } else if (entry.isFile()) {
        if (isIgnoredTreePath(relPosix)) {
          continue;
        }
        collectedPaths.push(relPosix);
        try {
          const stat = await fs.stat(fullEntryPath);
          hashAccumulator.push(`${relPosix}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
        } catch {
          hashAccumulator.push(relPosix);
        }
      }
    }
  }

  async function getTreeAndHead(): Promise<RepoTreeMetadata> {
    const realRoot = await assertValidRoot();
    const treePaths: string[] = [];
    const hashParts: string[] = [];

    await walkDirectory(realRoot, realRoot, treePaths, hashParts);

    const pseudoSha = `local-${crypto
      .createHash("sha256")
      .update(hashParts.join("\n"), "utf8")
      .digest("hex")
      .slice(0, 12)}`;

    return {
      repoFullName: repoDisplayName,
      defaultBranch: "local",
      commitSha: pseudoSha,
      treePaths,
      treeTruncated: false,
    };
  }

  async function getFilesBatch(
    paths: string[],
    options: { maxLines?: number; maxBytes?: number },
  ): Promise<RepoFileContent[]> {
    const realRoot = await assertValidRoot();
    const results: RepoFileContent[] = [];
    const uniquePaths = Array.from(new Set(paths));

    for (const rawPath of uniquePaths) {
      if (
        typeof rawPath !== "string" ||
        rawPath.includes("\0") ||
        path.isAbsolute(rawPath)
      ) {
        throw new LocalRepoProviderError(
          "Path traversal or absolute path is forbidden.",
          400,
          "PATH_TRAVERSAL_BLOCKED",
        );
      }

      const normalized = normalizeRepoPath(rawPath);
      if (
        !normalized ||
        normalized.split("/").some((seg) => seg === ".." || seg === ".")
      ) {
        throw new LocalRepoProviderError(
          "Path traversal is forbidden.",
          400,
          "PATH_TRAVERSAL_BLOCKED",
        );
      }

      const candidatePath = path.resolve(realRoot, normalized);
      if (!isInsideRoot(realRoot, candidatePath)) {
        throw new LocalRepoProviderError(
          "Resolved path escapes TARGET_REPO_DIR.",
          403,
          "PATH_TRAVERSAL_BLOCKED",
        );
      }

      let realFilePath: string;
      try {
        realFilePath = await fs.realpath(candidatePath);
      } catch {
        continue;
      }

      if (!isInsideRoot(realRoot, realFilePath)) {
        throw new LocalRepoProviderError(
          "Symlink target escapes TARGET_REPO_DIR.",
          403,
          "PATH_TRAVERSAL_BLOCKED",
        );
      }

      let rawBuf: Buffer;
      try {
        const stat = await fs.stat(realFilePath);
        if (!stat.isFile()) continue;
        rawBuf = await fs.readFile(realFilePath);
      } catch {
        continue;
      }

      // Skip binary files containing null bytes
      if (rawBuf.includes(0)) {
        continue;
      }

      let text = rawBuf.toString("utf8");
      let truncated = false;
      let lineCount = text.length === 0 ? 0 : text.split(/\r?\n/).length;

      if (typeof options.maxLines === "number") {
        const lineCapped = truncateToLineCap(text, options.maxLines);
        text = lineCapped.text;
        truncated = truncated || lineCapped.truncated;
        lineCount = lineCapped.lineCount;
      }

      let byteSize = Buffer.byteLength(text, "utf8");
      if (typeof options.maxBytes === "number") {
        const byteCapped = truncateToByteCap(text, options.maxBytes);
        text = byteCapped.text;
        truncated = truncated || byteCapped.truncated;
        byteSize = byteCapped.byteSize;
        lineCount = byteCapped.lineCount;
      }

      results.push({
        path: normalized,
        content: text,
        byteSize,
        truncated,
        lineCount,
      });
    }

    return results;
  }

  return {
    source: "local",
    getTreeAndHead,
    getFilesBatch,
  };
}
