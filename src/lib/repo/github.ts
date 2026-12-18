/**
 * SignalSpec — Zero-Clone GitHub Repository Provider (REST + Batched GraphQL)
 *
 * Strictly zero-clone: NEVER invokes `git clone` or `child_process`.
 * Supports:
 *  - Public mode (`GITHUB_PUBLIC_PAT` or unauthenticated fallback)
 *  - Private OAuth mode (GitHub App User-to-Server access token + automatic 401 refresh)
 *  - Recursive tree discovery with targeted subtree fallback on `truncated: true`
 *  - Single batched `POST https://api.github.com/graphql` file fetch with binary skipping
 *    and line/byte truncation (with REST `/contents` fallback when unauthenticated)
 *  - Accessible private repository listing for the Private Repo Picker modal
 */

import { PROJECT_LIMITS } from "@/lib/constants";
import {
  normalizeRepoPath,
  truncateToByteCap,
  truncateToLineCap,
} from "@/lib/repo/tierSelector";
import {
  parsePublicGitHubRepoUrl,
  redactSecrets,
} from "@/lib/security/crypto";
import type {
  AccessibleRepo,
  GitHubSessionPayload,
  PrivateRepoSummary,
  RepoFileContent,
  RepoSource,
} from "@/types/signalspec";

// ============================================================================
// Shared Provider Contracts & Typed Errors
// ============================================================================

export interface RepoTreeMetadata {
  repoFullName: string;
  defaultBranch: string;
  commitSha: string;
  treePaths: string[];
  treeTruncated: boolean;
}

export interface RepoProvider {
  readonly source: RepoSource;
  getTreeAndHead(branchOverride?: string): Promise<RepoTreeMetadata>;
  getFilesBatch(
    paths: string[],
    options: { maxLines?: number; maxBytes?: number },
  ): Promise<RepoFileContent[]>;
}

export class GitHubReauthRequiredError extends Error {
  readonly status = 401;
  readonly code = "GITHUB_REAUTH_REQUIRED";

  constructor(
    message = "GitHub session expired or revoked. Please reconnect GitHub.",
  ) {
    super(message);
    this.name = "GitHubReauthRequiredError";
  }
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "GITHUB_API_ERROR") {
    super(redactSecrets(message));
    this.name = "GitHubApiError";
    this.status = status;
    this.code = code;
  }
}

// ============================================================================
// GitHub HTTP & OAuth Token Refresh Primitives
// ============================================================================

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";

const PRIORITY_SUBTREE_DIRS = new Set([
  "src",
  "app",
  "lib",
  "packages",
  "prisma",
  "drizzle",
  "server",
  "api",
]);

function buildGitHubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "SignalSpec/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

interface RefreshTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function refreshGitHubOAuthToken(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
}> {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new GitHubReauthRequiredError(
      "GitHub OAuth client credentials are not configured for token refresh.",
    );
  }

  const res = await fetch(GITHUB_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "SignalSpec/1.0",
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  if (!res.ok) {
    throw new GitHubReauthRequiredError();
  }

  const data = (await res.json()) as RefreshTokenResponse;
  if (!data.access_token || data.error) {
    throw new GitHubReauthRequiredError();
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    tokenExpiresAt:
      typeof data.expires_in === "number"
        ? Date.now() + data.expires_in * 1000
        : undefined,
  };
}

const PROACTIVE_REFRESH_WINDOW_MS = 5 * 60 * 1000;

/**
 * Proactively refreshes an OAuth session when its access token is expired or
 * within `skewMs` of expiry so SSE routes can attach the rotated cookie before
 * opening the stream. No-ops when `tokenExpiresAt` or `refreshToken` is absent.
 */
export async function ensureFreshGitHubSession(
  session: GitHubSessionPayload,
  skewMs: number = PROACTIVE_REFRESH_WINDOW_MS,
): Promise<{ session: GitHubSessionPayload; refreshed: boolean }> {
  if (
    !session.refreshToken ||
    typeof session.tokenExpiresAt !== "number" ||
    !Number.isFinite(session.tokenExpiresAt) ||
    session.tokenExpiresAt > Date.now() + skewMs
  ) {
    return { session, refreshed: false };
  }

  const refreshed = await refreshGitHubOAuthToken(session.refreshToken);
  return {
    session: {
      ...session,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? session.refreshToken,
      tokenExpiresAt: refreshed.tokenExpiresAt ?? session.tokenExpiresAt,
    },
    refreshed: true,
  };
}

interface GitHubAuthContext {
  mode: "public" | "oauth";
  publicToken?: string;
  session?: GitHubSessionPayload;
  onSessionRefreshed?: (
    updated: GitHubSessionPayload,
  ) => Promise<void> | void;
}

async function githubFetch(
  url: string,
  init: RequestInit,
  auth: GitHubAuthContext,
): Promise<Response> {
  const getToken = () =>
    auth.mode === "oauth" ? auth.session?.accessToken : auth.publicToken;

  const makeRequest = (token?: string) =>
    fetch(url, {
      ...init,
      headers: {
        ...buildGitHubHeaders(token),
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  let response = await makeRequest(getToken());

  // Automatic single-retry 401 refresh for GitHub App User-to-Server OAuth sessions.
  if (response.status === 401 && auth.mode === "oauth" && auth.session) {
    if (!auth.session.refreshToken) {
      throw new GitHubReauthRequiredError();
    }

    const refreshed = await refreshGitHubOAuthToken(auth.session.refreshToken);
    const updatedSession: GitHubSessionPayload = {
      ...auth.session,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? auth.session.refreshToken,
      tokenExpiresAt: refreshed.tokenExpiresAt ?? auth.session.tokenExpiresAt,
    };
    auth.session = updatedSession;
    await auth.onSessionRefreshed?.(updatedSession);

    response = await makeRequest(updatedSession.accessToken);
    if (response.status === 401) {
      throw new GitHubReauthRequiredError();
    }
  }

  return response;
}

async function parseJsonOrThrow<T>(
  res: Response,
  contextLabel: string,
): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { message?: string };
      if (body?.message) {
        detail = body.message;
      }
    } catch {
      // ignore non-JSON body
    }

    if (res.status === 404) {
      throw new GitHubApiError(
        `${contextLabel}: repository or resource not found.`,
        404,
        "GITHUB_NOT_FOUND",
      );
    }
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
      throw new GitHubApiError(
        `${contextLabel}: GitHub API rate limit exceeded.`,
        429,
        "GITHUB_RATE_LIMITED",
      );
    }
    throw new GitHubApiError(
      `${contextLabel} failed (${res.status}): ${detail}`,
      res.status,
    );
  }

  return (await res.json()) as T;
}

// ============================================================================
// Tree Discovery & Batched GraphQL / REST File Fetching
// ============================================================================

interface GitHubRepoInfo {
  full_name: string;
  default_branch: string;
}

interface GitHubBranchInfo {
  commit: { sha: string };
}

interface GitHubTreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

interface GitHubTreeResponse {
  sha: string;
  truncated: boolean;
  tree: GitHubTreeEntry[];
}

interface GraphQLBlobNode {
  isBinary?: boolean;
  byteSize?: number;
  text?: string | null;
}

interface GraphQLBatchResponse {
  data?: {
    repository?: Record<string, GraphQLBlobNode | null>;
  };
  errors?: Array<{ message: string }>;
}

interface GitHubContentFileResponse {
  type?: string;
  encoding?: string;
  content?: string;
  size?: number;
}

function applyFileTruncation(
  path: string,
  rawText: string,
  options: { maxLines?: number; maxBytes?: number },
): RepoFileContent {
  let text = rawText;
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

  return {
    path,
    content: text,
    byteSize,
    truncated,
    lineCount,
  };
}

function createGitHubProviderCore(
  owner: string,
  repo: string,
  auth: GitHubAuthContext,
): RepoProvider {
  const source: RepoSource = auth.mode === "oauth" ? "oauth" : "public";
  let cachedMetadata: RepoTreeMetadata | null = null;

  async function fetchSubtreeFallback(
    commitSha: string,
    existingPaths: Set<string>,
  ): Promise<void> {
    const rootRes = await githubFetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(commitSha)}`,
      { method: "GET" },
      auth,
    );
    const rootTree = await parseJsonOrThrow<GitHubTreeResponse>(
      rootRes,
      "GitHub root tree fallback",
    );

    const priorityDirEntries: GitHubTreeEntry[] = [];
    for (const entry of rootTree.tree ?? []) {
      if (entry.type === "blob" && entry.path) {
        existingPaths.add(entry.path);
      } else if (
        entry.type === "tree" &&
        entry.path &&
        PRIORITY_SUBTREE_DIRS.has(entry.path.toLowerCase())
      ) {
        priorityDirEntries.push(entry);
      }
    }

    // Fetch priority subtrees in parallel (bounded to PRIORITY_SUBTREE_DIRS)
    await Promise.all(
      priorityDirEntries.map(async (dirEntry) => {
        try {
          const subRes = await githubFetch(
            `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(dirEntry.sha)}?recursive=1`,
            { method: "GET" },
            auth,
          );
          if (!subRes.ok) return;
          const subTree = (await subRes.json()) as GitHubTreeResponse;
          for (const child of subTree.tree ?? []) {
            if (child.type === "blob" && child.path) {
              existingPaths.add(`${dirEntry.path}/${child.path}`);
            }
          }
        } catch {
          // Non-fatal: continue collecting remaining priority subtrees
        }
      }),
    );
  }

  async function getTreeAndHead(
    branchOverride?: string,
  ): Promise<RepoTreeMetadata> {
    const repoRes = await githubFetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { method: "GET" },
      auth,
    );
    const repoInfo = await parseJsonOrThrow<GitHubRepoInfo>(
      repoRes,
      "GitHub repository metadata",
    );

    const targetBranch = branchOverride || repoInfo.default_branch;
    const branchRes = await githubFetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(targetBranch)}`,
      { method: "GET" },
      auth,
    );
    const branchInfo = await parseJsonOrThrow<GitHubBranchInfo>(
      branchRes,
      "GitHub branch head",
    );

    const commitSha = branchInfo.commit.sha;
    const treeRes = await githubFetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
      { method: "GET" },
      auth,
    );
    const treeData = await parseJsonOrThrow<GitHubTreeResponse>(
      treeRes,
      "GitHub recursive tree",
    );

    const pathSet = new Set<string>();
    for (const entry of treeData.tree ?? []) {
      if (entry.type === "blob" && typeof entry.path === "string") {
        pathSet.add(entry.path);
      }
    }

    const treeTruncated = Boolean(treeData.truncated);
    if (treeTruncated) {
      await fetchSubtreeFallback(commitSha, pathSet);
    }

    cachedMetadata = {
      repoFullName: repoInfo.full_name || `${owner}/${repo}`,
      defaultBranch: targetBranch,
      commitSha,
      treePaths: Array.from(pathSet),
      treeTruncated,
    };

    return cachedMetadata;
  }

  async function fetchFilesViaRestFallback(
    normalizedPaths: string[],
    commitSha: string,
    options: { maxLines?: number; maxBytes?: number },
  ): Promise<RepoFileContent[]> {
    const results: RepoFileContent[] = [];
    const concurrency = 6;

    for (let i = 0; i < normalizedPaths.length; i += concurrency) {
      const slice = normalizedPaths.slice(i, i + concurrency);
      const batch = await Promise.all(
        slice.map(async (filePath): Promise<RepoFileContent | null> => {
          const encodedPath = filePath
            .split("/")
            .map((seg) => encodeURIComponent(seg))
            .join("/");
          const res = await githubFetch(
            `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(commitSha)}`,
            { method: "GET" },
            auth,
          );
          if (!res.ok) {
            return null;
          }
          const data = (await res.json()) as GitHubContentFileResponse;
          if (data.type !== "file" || typeof data.content !== "string") {
            return null;
          }
          const rawBuf = Buffer.from(
            data.content.replace(/\n/g, ""),
            "base64",
          );
          // Skip binary files containing null bytes
          if (rawBuf.includes(0)) {
            return null;
          }
          return applyFileTruncation(
            filePath,
            rawBuf.toString("utf8"),
            options,
          );
        }),
      );

      for (const item of batch) {
        if (item) results.push(item);
      }
    }

    return results;
  }

  async function getFilesBatch(
    paths: string[],
    options: { maxLines?: number; maxBytes?: number },
  ): Promise<RepoFileContent[]> {
    const normalizedPaths = Array.from(
      new Set(paths.map(normalizeRepoPath).filter(Boolean)),
    );
    if (normalizedPaths.length === 0) {
      return [];
    }

    const meta = cachedMetadata ?? (await getTreeAndHead());
    const activeToken =
      auth.mode === "oauth" ? auth.session?.accessToken : auth.publicToken;

    // GitHub's GraphQL endpoint requires an auth token. For unauthenticated local
    // public repo fetches, gracefully fall back to REST /contents.
    if (!activeToken) {
      return fetchFilesViaRestFallback(
        normalizedPaths,
        meta.commitSha,
        options,
      );
    }

    const variableDecls = [
      "$owner: String!",
      "$name: String!",
      ...normalizedPaths.map((_, idx) => `$expr${idx}: String!`),
    ];
    const fieldAliases = normalizedPaths.map(
      (_, idx) =>
        `f${idx}: object(expression: $expr${idx}) { ... on Blob { isBinary byteSize text } }`,
    );

    const query = `query BatchRepoBlobs(${variableDecls.join(", ")}) {
      repository(owner: $owner, name: $name) {
        ${fieldAliases.join("\n        ")}
      }
    }`;

    const variables: Record<string, string> = {
      owner,
      name: repo,
    };
    normalizedPaths.forEach((p, idx) => {
      variables[`expr${idx}`] = `${meta.commitSha}:${p}`;
    });

    const gqlRes = await githubFetch(
      GITHUB_GRAPHQL_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      },
      auth,
    );

    if (
      auth.mode === "public" &&
      (gqlRes.status === 401 || gqlRes.status === 403)
    ) {
      return fetchFilesViaRestFallback(
        normalizedPaths,
        meta.commitSha,
        options,
      );
    }

    const gqlPayload = await parseJsonOrThrow<GraphQLBatchResponse>(
      gqlRes,
      "GitHub GraphQL batch fetch",
    );

    const repoNode = gqlPayload.data?.repository;
    if (!repoNode) {
      if (gqlPayload.errors?.length) {
        throw new GitHubApiError(
          `GitHub GraphQL error: ${gqlPayload.errors[0].message}`,
          502,
          "GITHUB_GRAPHQL_ERROR",
        );
      }
      return [];
    }

    const results: RepoFileContent[] = [];
    normalizedPaths.forEach((filePath, idx) => {
      const blob = repoNode[`f${idx}`];
      if (!blob || blob.isBinary === true || typeof blob.text !== "string") {
        return;
      }
      results.push(applyFileTruncation(filePath, blob.text, options));
    });

    return results;
  }

  return {
    source,
    getTreeAndHead,
    getFilesBatch,
  };
}

// ============================================================================
// Public Factory Functions & Private Repo Listing
// ============================================================================

/**
 * Creates a zero-clone GitHub provider for public repositories (Path B).
 * Strictly validates input against `parsePublicGitHubRepoUrl` (SSRF defense).
 */
export function createPublicGitHubProvider(
  repoUrlOrFullName: string,
): RepoProvider {
  const candidateUrl = /^https?:\/\//i.test(repoUrlOrFullName.trim())
    ? repoUrlOrFullName
    : `https://github.com/${repoUrlOrFullName.trim()}`;

  const { owner, repo } = parsePublicGitHubRepoUrl(candidateUrl);

  return createGitHubProviderCore(owner, repo, {
    mode: "public",
    publicToken: process.env.GITHUB_PUBLIC_PAT || undefined,
  });
}

/**
 * Creates a zero-clone GitHub provider for private repositories using the user's
 * GitHub App User-to-Server OAuth access token with automatic 401 token refresh.
 */
export function createOAuthGitHubProvider(
  repoFullName: string,
  session: GitHubSessionPayload,
  onSessionRefreshed?: (
    updated: GitHubSessionPayload,
  ) => Promise<void> | void,
): RepoProvider {
  const { owner, repo } = parsePublicGitHubRepoUrl(
    `https://github.com/${repoFullName.trim()}`,
  );

  return createGitHubProviderCore(owner, repo, {
    mode: "oauth",
    session: { ...session },
    onSessionRefreshed,
  });
}

export interface ResolvedGitHubRepoMetadata {
  fullName: string;
  defaultBranch: string;
}

/**
 * Resolves a repository's canonical `full_name` and `default_branch` from GitHub.
 * Uses `GITHUB_PUBLIC_PAT` (or unauthenticated fallback) for public repos, and the
 * user's OAuth session (with automatic 401 refresh) for private/oauth repos.
 */
export async function resolveGitHubRepoMetadata(params: {
  repoFullName: string;
  repoSource: "public" | "oauth";
  session?: GitHubSessionPayload;
  onSessionRefreshed?: (
    updated: GitHubSessionPayload,
  ) => Promise<void> | void;
}): Promise<ResolvedGitHubRepoMetadata> {
  const { owner, repo, fullName } = parsePublicGitHubRepoUrl(
    `https://github.com/${params.repoFullName.trim()}`,
  );
  const auth: GitHubAuthContext =
    params.repoSource === "oauth"
      ? {
          mode: "oauth",
          session: params.session ? { ...params.session } : undefined,
          onSessionRefreshed: params.onSessionRefreshed,
        }
      : {
          mode: "public",
          publicToken: process.env.GITHUB_PUBLIC_PAT || undefined,
        };

  const res = await githubFetch(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { method: "GET" },
    auth,
  );
  const info = await parseJsonOrThrow<GitHubRepoInfo>(
    res,
    "GitHub repository lookup",
  );

  return {
    fullName: info.full_name?.trim() || fullName,
    defaultBranch: info.default_branch?.trim() || "main",
  };
}

interface GitHubUserRepoItem {
  id: number;
  full_name: string;
  owner?: { login?: string };
  default_branch: string;
  private: boolean;
  fork?: boolean;
  archived?: boolean;
  description: string | null;
  language?: string | null;
  topics?: string[];
  updated_at?: string;
  pushed_at?: string | null;
}

const GITHUB_REPOS_PER_PAGE = 100;

function parseNextLinkUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = /<([^>]+)>\s*;\s*rel="next"/i.exec(part.trim());
    if (match?.[1] && match[1].startsWith(`${GITHUB_API_BASE}/`)) {
      return match[1];
    }
  }
  return null;
}

function mapGitHubUserRepo(item: GitHubUserRepoItem): AccessibleRepo {
  const ownerFromFullName = item.full_name.split("/")[0] || "";
  const updatedAt = item.updated_at || item.pushed_at || new Date().toISOString();
  return {
    id: item.id,
    fullName: item.full_name,
    owner: item.owner?.login || ownerFromFullName,
    defaultBranch: item.default_branch || "main",
    private: Boolean(item.private),
    description: item.description ?? null,
    language: typeof item.language === "string" ? item.language : null,
    topics: Array.isArray(item.topics)
      ? item.topics.filter((t): t is string => typeof t === "string")
      : [],
    pushedAt: typeof item.pushed_at === "string" ? item.pushed_at : null,
    fork: Boolean(item.fork),
    archived: Boolean(item.archived),
    updatedAt,
  };
}

/**
 * Lists repositories accessible to the authenticated GitHub user via their
 * User-to-Server OAuth access token (enforcing user-repo intersection).
 */
export async function listAccessiblePrivateRepos(
  session: GitHubSessionPayload,
  onSessionRefreshed?: (
    updated: GitHubSessionPayload,
  ) => Promise<void> | void,
): Promise<PrivateRepoSummary[]> {
  const auth: GitHubAuthContext = {
    mode: "oauth",
    session: { ...session },
    onSessionRefreshed,
  };

  const res = await githubFetch(
    `${GITHUB_API_BASE}/user/repos?sort=updated&per_page=${GITHUB_REPOS_PER_PAGE}&affiliation=owner,collaborator,organization_member`,
    { method: "GET" },
    auth,
  );

  const items = await parseJsonOrThrow<GitHubUserRepoItem[]>(
    res,
    "GitHub accessible repositories list",
  );

  return items.map((item) => ({
    id: item.id,
    fullName: item.full_name,
    defaultBranch: item.default_branch || "main",
    private: Boolean(item.private),
    description: item.description ?? null,
    updatedAt: item.updated_at || item.pushed_at || new Date().toISOString(),
  }));
}

export interface ListAllAccessibleReposOptions {
  onSessionRefreshed?: (
    updated: GitHubSessionPayload,
  ) => Promise<void> | void;
  maxPages?: number;
}

/**
 * Paginates `GET /user/repos` via GitHub's `Link: rel="next"` header to return all
 * repositories visible to the user's OAuth token (up to `maxPages * 100`), with
 * automatic 401 token refresh across pages.
 */
export async function listAllAccessibleRepos(
  session: GitHubSessionPayload,
  options: ListAllAccessibleReposOptions = {},
): Promise<AccessibleRepo[]> {
  const maxPages = Math.max(
    1,
    Math.min(
      options.maxPages ?? PROJECT_LIMITS.MAX_GITHUB_REPO_PAGES,
      PROJECT_LIMITS.MAX_GITHUB_REPO_PAGES,
    ),
  );
  const auth: GitHubAuthContext = {
    mode: "oauth",
    session: { ...session },
    onSessionRefreshed: options.onSessionRefreshed,
  };

  const seenIds = new Set<number>();
  const repos: AccessibleRepo[] = [];
  let nextUrl: string | null =
    `${GITHUB_API_BASE}/user/repos?sort=pushed&per_page=${GITHUB_REPOS_PER_PAGE}&affiliation=owner,collaborator,organization_member`;

  for (let page = 0; page < maxPages && nextUrl; page++) {
    const res = await githubFetch(nextUrl, { method: "GET" }, auth);
    const items = await parseJsonOrThrow<GitHubUserRepoItem[]>(
      res,
      "GitHub accessible repositories list",
    );

    for (const item of items) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      repos.push(mapGitHubUserRepo(item));
    }

    if (items.length === 0) {
      break;
    }
    nextUrl = parseNextLinkUrl(res.headers.get("link"));
  }

  return repos;
}
