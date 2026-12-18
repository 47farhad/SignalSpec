/**
 * SignalSpec — 1 MiB-Safe Firestore Persistence Layer (+ Local Dev/Test Fallback)
 *
 * Uses `@google-cloud/firestore` `(default)` database when `GOOGLE_CLOUD_PROJECT`
 * or Cloud Run `K_SERVICE` is present. Falls back seamlessly to an in-memory
 * document store singleton (`globalThis.__signalspecMemoryDb`) during local
 * development and Vitest execution when GCP credentials are absent, preserving
 * identical collection paths, strict private tenant isolation, lazy 24h expiry,
 * 150 KB payload caps, and fallback rate-limit buckets.
 */

import crypto from "node:crypto";
import { Firestore } from "@google-cloud/firestore";
import {
  AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS,
  BACKEND_PATH_PATTERNS,
  EFFORT_CONSTANTS,
  FALLBACK_RATE_LIMITS,
  FIRESTORE_COLLECTIONS,
  FRONTEND_PATH_PATTERNS,
  INBOX_LIMITS,
  INDEXER_VERSION,
  PROJECT_LIMITS,
  SCHEMA_DB_PATH_PATTERNS,
  SESSION_COOKIES,
  SOLVER_VERSION,
  STAGE_1_LIMITS,
  STRATEGY_LENS_ORDER,
} from "@/lib/constants";
import type {
  CapabilityRelation,
  CompiledSpecDoc,
  EffortBreakdown,
  FeedbackSourceProvider,
  HydratedWorkspacePayload,
  InboxFeedbackItem,
  OpportunityCluster,
  OwnerType,
  ProjectDoc,
  ProjectRepoRef,
  RateLimitDoc,
  RepoGraph,
  RepoSnapshotDoc,
  RepoSource,
  SignalRunDoc,
  SignalUnit,
  SolutionSetDoc,
  StrategyLens,
  WorkspaceDoc,
  WorkspaceOverridesPatchRequest,
} from "@/types/signalspec";
import type { NormalizedSourceEvent } from "@/lib/sources/adapters";
import { redactSecrets } from "@/lib/security/crypto";

// ============================================================================
// Typed Persistence Errors
// ============================================================================

export class WorkspaceNotFoundError extends Error {
  readonly status = 404;
  readonly code = "WORKSPACE_NOT_FOUND";

  constructor(workspaceId: string) {
    super(`Workspace '${workspaceId}' not found.`);
    this.name = "WorkspaceNotFoundError";
  }
}

export class WorkspaceExpiredError extends Error {
  readonly status = 410;
  readonly code = "WORKSPACE_EXPIRED";

  constructor(workspaceId: string) {
    super(
      `Anonymous workspace '${workspaceId}' has expired after 24 hours. Start a new analysis or sign in with GitHub for persistent workspaces.`,
    );
    this.name = "WorkspaceExpiredError";
  }
}

export class WorkspaceForbiddenError extends Error {
  readonly status = 403;
  readonly code = "WORKSPACE_FORBIDDEN";

  constructor(message = "You do not have permission to access this workspace.") {
    super(message);
    this.name = "WorkspaceForbiddenError";
  }
}

export class PayloadTooLargeError extends Error {
  readonly status = 413;
  readonly code = "PAYLOAD_TOO_LARGE";

  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

export class TenantIsolationError extends Error {
  readonly status = 400;
  readonly code = "TENANT_ISOLATION_VIOLATION";

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export class ProjectRepoLimitError extends Error {
  readonly status = 400;
  readonly code = "PROJECT_REPO_LIMIT_EXCEEDED";

  constructor(maxRepos: number = PROJECT_LIMITS.MAX_REPOS_PER_PROJECT) {
    super(`A project can contain at most ${maxRepos} repositories.`);
    this.name = "ProjectRepoLimitError";
  }
}

export class ProjectRepoNotFoundError extends Error {
  readonly status = 404;
  readonly code = "PROJECT_REPO_NOT_FOUND";

  constructor(repoFullName: string) {
    super(`Repository '${repoFullName}' is not attached to this project.`);
    this.name = "ProjectRepoNotFoundError";
  }
}

export class ProjectValidationError extends Error {
  readonly status = 400;
  readonly code = "PROJECT_VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "ProjectValidationError";
  }
}

// ============================================================================
// Dual Backend Store: Real Firestore `(default)` OR Local In-Memory Singleton
// ============================================================================

interface MemoryDbStore {
  docs: Map<string, Record<string, unknown>>;
}

declare global {
  var __signalspecMemoryDb: MemoryDbStore | undefined;
  var __signalspecFirestoreClient: Firestore | undefined;
}

function shouldUseMemoryStore(): boolean {
  return (
    !process.env.GOOGLE_CLOUD_PROJECT &&
    !process.env.K_SERVICE &&
    process.env.NODE_ENV !== "production"
  );
}

function getMemoryDb(): MemoryDbStore {
  if (!globalThis.__signalspecMemoryDb) {
    globalThis.__signalspecMemoryDb = {
      docs: new Map<string, Record<string, unknown>>(),
    };
  }
  return globalThis.__signalspecMemoryDb;
}

function getFirestoreClient(): Firestore {
  if (!globalThis.__signalspecFirestoreClient) {
    globalThis.__signalspecFirestoreClient = new Firestore({
      projectId: process.env.GOOGLE_CLOUD_PROJECT || undefined,
      ignoreUndefinedProperties: true,
    });
  }
  return globalThis.__signalspecFirestoreClient;
}

/** Clears the local in-memory store (used in Vitest suites). */
export function resetMemoryDbForTests(): void {
  if (globalThis.__signalspecMemoryDb) {
    globalThis.__signalspecMemoryDb.docs.clear();
  }
}

/** Inspects raw document paths stored in the local in-memory store (test/debug helper). */
export function listMemoryDbPathsForTests(): string[] {
  return Array.from(getMemoryDb().docs.keys());
}

async function readDoc<T>(docPath: string): Promise<T | null> {
  if (shouldUseMemoryStore()) {
    const raw = getMemoryDb().docs.get(docPath);
    return raw ? (structuredClone(raw) as T) : null;
  }

  const snap = await getFirestoreClient().doc(docPath).get();
  if (!snap.exists) {
    return null;
  }
  return snap.data() as T;
}

async function writeDoc<T extends object>(
  docPath: string,
  data: T,
): Promise<void> {
  if (shouldUseMemoryStore()) {
    getMemoryDb().docs.set(
      docPath,
      structuredClone(data) as Record<string, unknown>,
    );
    return;
  }

  await getFirestoreClient()
    .doc(docPath)
    .set(data as FirebaseFirestore.DocumentData);
}

async function listSubcollectionDocs<T>(
  collectionPath: string,
): Promise<Array<{ id: string; data: T }>> {
  if (shouldUseMemoryStore()) {
    const prefix = `${collectionPath}/`;
    const results: Array<{ id: string; data: T }> = [];
    for (const [key, value] of getMemoryDb().docs.entries()) {
      if (!key.startsWith(prefix)) continue;
      const remainder = key.slice(prefix.length);
      // Direct child documents only (no nested subcollections)
      if (!remainder.includes("/")) {
        results.push({ id: remainder, data: structuredClone(value) as T });
      }
    }
    return results;
  }

  const snap = await getFirestoreClient().collection(collectionPath).get();
  return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
}

async function deleteDoc(docPath: string): Promise<void> {
  if (shouldUseMemoryStore()) {
    getMemoryDb().docs.delete(docPath);
    return;
  }

  await getFirestoreClient().doc(docPath).delete();
}

async function deleteSubcollectionDocs(collectionPath: string): Promise<void> {
  const docs = await listSubcollectionDocs<unknown>(collectionPath);
  for (const entry of docs) {
    await deleteDoc(`${collectionPath}/${entry.id}`);
  }
}

// ============================================================================
// Repository Snapshot Caching & Strict Private Tenant Isolation
// ============================================================================

function sanitizeDocIdSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\//g, "__")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "unknown";
}

/**
 * Builds a deterministic Firestore-safe document ID: `owner__repo__sha__v1`.
 */
export function buildRepoSnapshotKey(
  repoFullName: string,
  commitSha: string,
  indexerVersion: string = INDEXER_VERSION,
): string {
  const parts = repoFullName.split("/").filter(Boolean);
  const owner = sanitizeDocIdSegment(parts[0] ?? "repo");
  const repo = sanitizeDocIdSegment(parts.slice(1).join("_") || "default");
  const sha = sanitizeDocIdSegment(commitSha);
  const ver = sanitizeDocIdSegment(indexerVersion);
  return `${owner}__${repo}__${sha}__${ver}`;
}

export interface RepoSnapshotScope {
  repoSource: RepoSource;
  githubUserId?: string;
  snapshotKey: string;
}

/**
 * Resolves the tenant-isolated Firestore document path for a Stage 0 snapshot:
 *  - `public` -> `publicRepoSnapshots/{snapshotKey}`
 *  - `oauth`  -> `users/{githubUserId}/repoSnapshots/{snapshotKey}` (strictly requires `githubUserId`)
 *  - `local`  -> `users/local-dev/repoSnapshots/{snapshotKey}` (never in `publicRepoSnapshots`)
 */
export function resolveRepoSnapshotPath(scope: RepoSnapshotScope): string {
  const safeKey = sanitizeDocIdSegment(scope.snapshotKey);

  if (scope.repoSource === "public") {
    return `${FIRESTORE_COLLECTIONS.PUBLIC_REPO_SNAPSHOTS}/${safeKey}`;
  }

  if (scope.repoSource === "oauth") {
    if (!scope.githubUserId || scope.githubUserId.trim().length === 0) {
      throw new TenantIsolationError(
        "Private OAuth repository snapshots strictly require an authenticated githubUserId.",
      );
    }
    const safeUid = sanitizeDocIdSegment(scope.githubUserId);
    return `${FIRESTORE_COLLECTIONS.USERS}/${safeUid}/${FIRESTORE_COLLECTIONS.REPO_SNAPSHOTS}/${safeKey}`;
  }

  // `local` repo snapshots are isolated under `users/local-dev/repoSnapshots`
  return `${FIRESTORE_COLLECTIONS.USERS}/local-dev/${FIRESTORE_COLLECTIONS.REPO_SNAPSHOTS}/${safeKey}`;
}

export async function getRepoSnapshot(
  scope: RepoSnapshotScope,
): Promise<RepoSnapshotDoc | null> {
  const docPath = resolveRepoSnapshotPath(scope);
  return readDoc<RepoSnapshotDoc>(docPath);
}

export async function saveRepoSnapshot(
  params: RepoSnapshotScope & { doc: RepoSnapshotDoc },
): Promise<string> {
  const docPath = resolveRepoSnapshotPath(params);
  await writeDoc(docPath, params.doc);
  return docPath;
}

async function readRepoSnapshotWithTenantCheck(
  snapshotPath: string,
  repoSource: RepoSource,
  viewer: WorkspaceViewer,
): Promise<RepoSnapshotDoc | null> {
  if (snapshotPath.includes("..")) {
    throw new TenantIsolationError(
      "Invalid repository snapshot path detected.",
    );
  }

  if (repoSource === "oauth") {
    if (!viewer.githubUserId) {
      throw new WorkspaceForbiddenError(
        "Private repository snapshot requires authenticated GitHub ownership.",
      );
    }
    const expectedPrefix = `${FIRESTORE_COLLECTIONS.USERS}/${sanitizeDocIdSegment(viewer.githubUserId)}/${FIRESTORE_COLLECTIONS.REPO_SNAPSHOTS}/`;
    if (!snapshotPath.startsWith(expectedPrefix)) {
      throw new TenantIsolationError(
        "Cross-tenant private repository snapshot access blocked.",
      );
    }
  } else if (repoSource === "public") {
    const publicPrefix = `${FIRESTORE_COLLECTIONS.PUBLIC_REPO_SNAPSHOTS}/`;
    if (!snapshotPath.startsWith(publicPrefix)) {
      throw new TenantIsolationError(
        "Public workspace cannot read non-public repository snapshots.",
      );
    }
  } else if (repoSource === "local") {
    const localPrefix = `${FIRESTORE_COLLECTIONS.USERS}/local-dev/${FIRESTORE_COLLECTIONS.REPO_SNAPSHOTS}/`;
    if (!snapshotPath.startsWith(localPrefix)) {
      throw new TenantIsolationError(
        "Local workspace cannot read repository snapshots outside local-dev scope.",
      );
    }
  }

  return readDoc<RepoSnapshotDoc>(snapshotPath);
}

// ============================================================================
// Workspace CRUD, Access Control & Lazy 24h Expiry
// ============================================================================

export interface WorkspaceViewer {
  githubUserId?: string;
  anonSessionId?: string;
}

export interface CreateWorkspaceParams {
  id?: string;
  ownerType: OwnerType;
  ownerId: string;
  name?: string;
  repos?: ProjectRepoRef[];
  repoSource: RepoSource;
  repoFullName: string;
  repoSnapshotPath?: string | null;
  activeLens?: StrategyLens;
}

function dedupeProjectRepos(repos: readonly ProjectRepoRef[]): ProjectRepoRef[] {
  const seen = new Set<string>();
  const result: ProjectRepoRef[] = [];
  for (const repo of repos) {
    const key = repo.repoFullName.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({
      ...repo,
      repoFullName: repo.repoFullName.trim(),
      repoSnapshotPath: repo.repoSnapshotPath ?? null,
    });
  }
  return result;
}

function syncPrimaryRepoFields(doc: WorkspaceDoc): WorkspaceDoc {
  const primary = doc.repos[0];
  if (primary) {
    return {
      ...doc,
      repoSource: primary.repoSource,
      repoFullName: primary.repoFullName,
      repoSnapshotPath: primary.repoSnapshotPath,
    };
  }
  return {
    ...doc,
    repoFullName: "",
    repoSnapshotPath: null,
  };
}

/**
 * Normalizes legacy single-repo workspace documents that predate `name` / `repos`.
 */
function normalizeWorkspaceDoc(raw: WorkspaceDoc): WorkspaceDoc {
  const hasReposArray = Array.isArray(raw.repos);
  const repos: ProjectRepoRef[] = hasReposArray
    ? dedupeProjectRepos(raw.repos)
    : raw.repoFullName?.trim()
      ? [
          {
            repoFullName: raw.repoFullName.trim(),
            repoSource: raw.repoSource,
            repoSnapshotPath: raw.repoSnapshotPath ?? null,
            addedAt: raw.createdAt,
          },
        ]
      : [];

  const primary = repos[0];
  const name =
    typeof raw.name === "string" && raw.name.trim().length > 0
      ? raw.name.trim()
      : primary?.repoFullName || raw.repoFullName || "Untitled Project";

  return {
    ...raw,
    name,
    repos,
    repoSource: primary?.repoSource ?? raw.repoSource,
    repoFullName:
      raw.repoFullName !== undefined && raw.repoFullName !== ""
        ? raw.repoFullName
        : (primary?.repoFullName ?? ""),
    repoSnapshotPath:
      raw.repoSnapshotPath !== undefined
        ? raw.repoSnapshotPath
        : (primary?.repoSnapshotPath ?? null),
  };
}

export async function createWorkspace(
  params: CreateWorkspaceParams,
): Promise<WorkspaceDoc> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const id = params.id ?? `ws_${crypto.randomBytes(12).toString("hex")}`;

  const expiresAt =
    params.ownerType === "anon"
      ? new Date(nowMs + SESSION_COOKIES.ANON_WORKSPACE_TTL_MS).toISOString()
      : null;

  const trimmedRepoFullName = params.repoFullName.trim();
  const repos: ProjectRepoRef[] = params.repos
    ? dedupeProjectRepos(params.repos)
    : trimmedRepoFullName
      ? [
          {
            repoFullName: trimmedRepoFullName,
            repoSource: params.repoSource,
            repoSnapshotPath: params.repoSnapshotPath ?? null,
            addedAt: nowIso,
          },
        ]
      : [];

  const primary = repos[0];
  const name =
    params.name?.trim() ||
    primary?.repoFullName ||
    trimmedRepoFullName ||
    "Untitled Project";

  const doc: WorkspaceDoc = {
    id,
    ownerType: params.ownerType,
    ownerId: params.ownerId,
    name,
    repos,
    repoSource: primary?.repoSource ?? params.repoSource,
    repoFullName: primary?.repoFullName ?? trimmedRepoFullName,
    repoSnapshotPath:
      primary !== undefined
        ? primary.repoSnapshotPath
        : (params.repoSnapshotPath ?? null),
    activeLens: params.activeLens ?? "balanced",
    latestRunId: null,
    expiresAt,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await writeDoc(`${FIRESTORE_COLLECTIONS.WORKSPACES}/${id}`, doc);
  return doc;
}

export async function updateWorkspaceFields(
  workspaceId: string,
  patch: Partial<
    Pick<
      WorkspaceDoc,
      | "name"
      | "repos"
      | "repoSource"
      | "repoSnapshotPath"
      | "activeLens"
      | "latestRunId"
      | "repoFullName"
    >
  >,
): Promise<WorkspaceDoc> {
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const rawExisting = await readDoc<WorkspaceDoc>(docPath);
  if (!rawExisting) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  const existing = normalizeWorkspaceDoc(rawExisting);

  let nextRepos = patch.repos ? dedupeProjectRepos(patch.repos) : existing.repos;

  // Keep primary/matching repo entry aligned when legacy single-repo callers update snapshot fields.
  if (
    !patch.repos &&
    nextRepos.length > 0 &&
    (patch.repoSnapshotPath !== undefined || patch.repoFullName !== undefined)
  ) {
    const targetName = (patch.repoFullName ?? existing.repoFullName)
      .trim()
      .toLowerCase();
    const matchIdx = nextRepos.findIndex(
      (r) => r.repoFullName.toLowerCase() === targetName,
    );
    const idxToUpdate = matchIdx >= 0 ? matchIdx : 0;
    nextRepos = nextRepos.map((repo, idx) =>
      idx === idxToUpdate
        ? {
            ...repo,
            repoFullName: patch.repoFullName?.trim() || repo.repoFullName,
            repoSnapshotPath:
              patch.repoSnapshotPath !== undefined
                ? patch.repoSnapshotPath
                : repo.repoSnapshotPath,
          }
        : repo,
    );
  }

  let updated: WorkspaceDoc = {
    ...existing,
    ...patch,
    repos: nextRepos,
    updatedAt: new Date().toISOString(),
  };

  if (patch.repos) {
    updated = syncPrimaryRepoFields(updated);
  }

  await writeDoc(docPath, updated);
  return updated;
}

/**
 * Persists `repoSnapshotPath` (and optional `defaultBranch`) onto the single
 * matching `ProjectRepoRef` (case-insensitive by `repoFullName`) in `repos`,
 * synchronizing the top-level primary-repo mirror fields ONLY when it is `repos[0]`.
 *
 * Re-reads the latest document before writing so concurrent repo indexing does
 * not clobber another repository's snapshot path or the primary mirror.
 */
export async function updateWorkspaceRepoSnapshot(
  workspaceId: string,
  repoFullName: string,
  repoSnapshotPath: string | null,
  defaultBranch?: string,
): Promise<WorkspaceDoc> {
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const rawExisting = await readDoc<WorkspaceDoc>(docPath);
  if (!rawExisting) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  const existing = normalizeWorkspaceDoc(rawExisting);
  const targetKey = repoFullName.trim().toLowerCase();
  const matchIdx = existing.repos.findIndex(
    (r) => r.repoFullName.toLowerCase() === targetKey,
  );
  if (matchIdx === -1) {
    throw new ProjectRepoNotFoundError(repoFullName);
  }

  const nextRepos = existing.repos.map((repo, idx) =>
    idx === matchIdx
      ? {
          ...repo,
          repoSnapshotPath,
          ...(defaultBranch?.trim()
            ? { defaultBranch: defaultBranch.trim() }
            : {}),
        }
      : repo,
  );

  const updated = syncPrimaryRepoFields({
    ...existing,
    repos: nextRepos,
    updatedAt: new Date().toISOString(),
  });

  await writeDoc(docPath, updated);
  return updated;
}

/**
 * Loads a workspace and enforces:
 *  1. Read-only access allowed for `ownerType === "demo"`
 *  2. Lazy 24h expiry check (`WorkspaceExpiredError` 410)
 *  3. Strict owner matching (`githubUserId` or `anonSessionId`, else `WorkspaceForbiddenError` 403)
 */
export async function getWorkspaceWithAccessCheck(
  workspaceId: string,
  viewer: WorkspaceViewer,
): Promise<WorkspaceDoc> {
  const rawDoc = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`,
  );
  if (!rawDoc) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  const doc = normalizeWorkspaceDoc(rawDoc);

  // Lazy TTL check (Firestore free tier leaves native TTL policies OFF)
  if (doc.expiresAt && Date.parse(doc.expiresAt) < Date.now()) {
    throw new WorkspaceExpiredError(workspaceId);
  }

  if (doc.ownerType === "demo") {
    return doc;
  }

  if (doc.ownerType === "github") {
    if (!viewer.githubUserId || viewer.githubUserId !== doc.ownerId) {
      throw new WorkspaceForbiddenError(
        "This workspace belongs to another GitHub account.",
      );
    }
    return doc;
  }

  if (doc.ownerType === "anon") {
    if (!viewer.anonSessionId || viewer.anonSessionId !== doc.ownerId) {
      throw new WorkspaceForbiddenError(
        "This anonymous workspace belongs to a different browser session.",
      );
    }
    return doc;
  }

  throw new WorkspaceForbiddenError();
}

export async function getHydratedWorkspace(
  workspaceId: string,
  viewer: WorkspaceViewer,
): Promise<HydratedWorkspacePayload> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);

  const repoGraphsByRepo: Record<string, RepoGraph> = {};
  const checkedPaths = new Set<string>();

  for (const repo of workspace.repos) {
    if (!repo.repoSnapshotPath) continue;
    checkedPaths.add(repo.repoSnapshotPath);
    const snap = await readRepoSnapshotWithTenantCheck(
      repo.repoSnapshotPath,
      repo.repoSource,
      viewer,
    );
    if (snap?.repoGraph) {
      repoGraphsByRepo[repo.repoFullName] = snap.repoGraph;
    }
  }

  let repoGraph: RepoGraph | null =
    (workspace.repoFullName
      ? repoGraphsByRepo[workspace.repoFullName]
      : undefined) ??
    Object.values(repoGraphsByRepo)[0] ??
    null;

  if (
    workspace.repoSnapshotPath &&
    !checkedPaths.has(workspace.repoSnapshotPath)
  ) {
    const snap = await readRepoSnapshotWithTenantCheck(
      workspace.repoSnapshotPath,
      workspace.repoSource,
      viewer,
    );
    if (snap?.repoGraph) {
      repoGraph = snap.repoGraph;
      if (workspace.repoFullName) {
        repoGraphsByRepo[workspace.repoFullName] = snap.repoGraph;
      }
    }
  }

  let latestRun: SignalRunDoc | null = null;
  if (workspace.latestRunId) {
    latestRun = await readDoc<SignalRunDoc>(
      `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}/${workspace.latestRunId}`,
    );
  }
  if (!latestRun) {
    const runs = await listSubcollectionDocs<SignalRunDoc>(
      `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}`,
    );
    if (runs.length > 0) {
      runs.sort((a, b) =>
        (b.data.createdAt || "").localeCompare(a.data.createdAt || ""),
      );
      latestRun = runs[0].data;
    }
  }

  const solutionSetsByClusterId = await listSolutionSetsByCluster(workspaceId);

  const specDocs = await listSubcollectionDocs<CompiledSpecDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}`,
  );
  const compiledSpecsByClusterId: Record<string, CompiledSpecDoc> = {};
  for (const entry of specDocs) {
    compiledSpecsByClusterId[entry.data.clusterId || entry.id] = entry.data;
  }

  return {
    workspace,
    repoGraph,
    repoGraphsByRepo,
    latestRun,
    solutionSetsByClusterId,
    compiledSpecsByClusterId,
  };
}

// ============================================================================
// Multi-Repo Project CRUD (Strictly GitHub-Owned `WorkspaceDoc`s)
// ============================================================================

export interface ProjectRepoSeed {
  repoFullName: string;
  repoSource: RepoSource;
  defaultBranch?: string;
}

export interface CreateProjectParams {
  githubUserId: string;
  name: string;
  repos?: ProjectRepoSeed[];
  activeLens?: StrategyLens;
}

function validateProjectName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) {
    throw new ProjectValidationError("Project name must not be empty.");
  }
  if (trimmed.length > PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH) {
    throw new ProjectValidationError(
      `Project name must be at most ${PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH} characters.`,
    );
  }
  return trimmed;
}

async function assertOwnedGithubProject(
  projectId: string,
  githubUserId: string,
): Promise<ProjectDoc> {
  const raw = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`,
  );
  if (!raw) {
    throw new WorkspaceNotFoundError(projectId);
  }
  const doc = normalizeWorkspaceDoc(raw);
  if (doc.ownerType !== "github" || doc.ownerId !== githubUserId) {
    throw new WorkspaceForbiddenError(
      "You do not have permission to access this project.",
    );
  }
  return doc;
}

/** Creates a persistent multi-repo project owned by `githubUserId`. */
export async function createProject(
  params: CreateProjectParams,
): Promise<ProjectDoc> {
  const name = validateProjectName(params.name);
  const nowIso = new Date().toISOString();

  const repoRefs = dedupeProjectRepos(
    (params.repos ?? []).map((repo) => ({
      repoFullName: repo.repoFullName.trim(),
      repoSource: repo.repoSource,
      repoSnapshotPath: null,
      ...(repo.defaultBranch?.trim()
        ? { defaultBranch: repo.defaultBranch.trim() }
        : {}),
      addedAt: nowIso,
    })),
  );

  if (repoRefs.length > PROJECT_LIMITS.MAX_REPOS_PER_PROJECT) {
    throw new ProjectRepoLimitError(PROJECT_LIMITS.MAX_REPOS_PER_PROJECT);
  }

  return createWorkspace({
    id: `prj_${crypto.randomBytes(12).toString("hex")}`,
    ownerType: "github",
    ownerId: params.githubUserId,
    name,
    repos: repoRefs,
    repoSource: repoRefs[0]?.repoSource ?? "oauth",
    repoFullName: repoRefs[0]?.repoFullName ?? "",
    repoSnapshotPath: null,
    activeLens: params.activeLens ?? "balanced",
  });
}

/**
 * Lists all `ownerType === "github"` projects owned by `githubUserId`,
 * using equality-only Firestore filters (no composite index required).
 */
export async function listProjectsForUser(
  githubUserId: string,
): Promise<ProjectDoc[]> {
  let docs: ProjectDoc[];

  if (shouldUseMemoryStore()) {
    const all = await listSubcollectionDocs<WorkspaceDoc>(
      FIRESTORE_COLLECTIONS.WORKSPACES,
    );
    docs = all
      .filter(
        (entry) =>
          entry.data.ownerType === "github" &&
          entry.data.ownerId === githubUserId,
      )
      .map((entry) => normalizeWorkspaceDoc(entry.data));
  } else {
    const snap = await getFirestoreClient()
      .collection(FIRESTORE_COLLECTIONS.WORKSPACES)
      .where("ownerType", "==", "github")
      .where("ownerId", "==", githubUserId)
      .get();
    docs = snap.docs.map((d) => normalizeWorkspaceDoc(d.data() as WorkspaceDoc));
  }

  docs.sort((a, b) => {
    const byUpdated = (b.updatedAt || "").localeCompare(a.updatedAt || "", "en");
    if (byUpdated !== 0) return byUpdated;
    const byCreated = (b.createdAt || "").localeCompare(a.createdAt || "", "en");
    if (byCreated !== 0) return byCreated;
    return a.id.localeCompare(b.id, "en");
  });

  return docs;
}

/** Returns a single project owned by `githubUserId`, else 404/403. */
export async function getProjectForUser(
  projectId: string,
  githubUserId: string,
): Promise<ProjectDoc> {
  return assertOwnedGithubProject(projectId, githubUserId);
}

/** Renames a project owned by `githubUserId`. Demo and foreign docs are rejected. */
export async function renameProject(
  projectId: string,
  githubUserId: string,
  newName: string,
): Promise<ProjectDoc> {
  const name = validateProjectName(newName);
  const existing = await assertOwnedGithubProject(projectId, githubUserId);

  const updated: ProjectDoc = {
    ...existing,
    name,
    updatedAt: new Date().toISOString(),
  };
  await writeDoc(`${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`, updated);
  return updated;
}

/** Deletes a project and its `runs`, `solutionSets`, and `compiledSpecs` subcollections. */
export async function deleteProject(
  projectId: string,
  githubUserId: string,
): Promise<void> {
  await assertOwnedGithubProject(projectId, githubUserId);

  const basePath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`;
  await deleteSubcollectionDocs(`${basePath}/${FIRESTORE_COLLECTIONS.RUNS}`);
  await deleteSubcollectionDocs(
    `${basePath}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}`,
  );
  await deleteSubcollectionDocs(
    `${basePath}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}`,
  );
  await deleteSubcollectionDocs(`${basePath}/${FIRESTORE_COLLECTIONS.INBOX}`);
  await deleteDoc(basePath);
}

/**
 * Attaches a repository to a project owned by `githubUserId`.
 * Deduplicates case-insensitively (idempotent) and enforces `PROJECT_LIMITS.MAX_REPOS_PER_PROJECT`.
 */
export async function addRepoToProject(
  projectId: string,
  githubUserId: string,
  repo: ProjectRepoSeed,
): Promise<ProjectDoc> {
  const existing = await assertOwnedGithubProject(projectId, githubUserId);
  const normalizedName = repo.repoFullName.trim();
  const targetKey = normalizedName.toLowerCase();

  if (existing.repos.some((r) => r.repoFullName.toLowerCase() === targetKey)) {
    return existing;
  }

  if (existing.repos.length >= PROJECT_LIMITS.MAX_REPOS_PER_PROJECT) {
    throw new ProjectRepoLimitError(PROJECT_LIMITS.MAX_REPOS_PER_PROJECT);
  }

  const nowIso = new Date().toISOString();
  const nextRef: ProjectRepoRef = {
    repoFullName: normalizedName,
    repoSource: repo.repoSource,
    repoSnapshotPath: null,
    ...(repo.defaultBranch?.trim()
      ? { defaultBranch: repo.defaultBranch.trim() }
      : {}),
    addedAt: nowIso,
  };

  const updated = syncPrimaryRepoFields({
    ...existing,
    repos: [...existing.repos, nextRef],
    updatedAt: nowIso,
  });

  await writeDoc(`${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`, updated);
  return updated;
}

/**
 * Removes a repository (matched case-insensitively by `repoFullName`) from a project
 * owned by `githubUserId`, updating the primary-repo mirror fields if needed.
 */
export async function removeRepoFromProject(
  projectId: string,
  githubUserId: string,
  repoFullName: string,
): Promise<ProjectDoc> {
  const existing = await assertOwnedGithubProject(projectId, githubUserId);
  const targetKey = repoFullName.trim().toLowerCase();

  const nextRepos = existing.repos.filter(
    (r) => r.repoFullName.toLowerCase() !== targetKey,
  );
  if (nextRepos.length === existing.repos.length) {
    throw new ProjectRepoNotFoundError(repoFullName);
  }

  const updated = syncPrimaryRepoFields({
    ...existing,
    repos: nextRepos,
    updatedAt: new Date().toISOString(),
  });

  await writeDoc(`${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`, updated);
  return updated;
}

// ============================================================================
// Signal Runs (1 MiB Safe — 150 KB Cap on Raw & Scrubbed Buffers)
// ============================================================================

export async function saveSignalRun(
  workspaceId: string,
  runDoc: SignalRunDoc,
): Promise<void> {
  const rawBytes = Buffer.byteLength(runDoc.rawInputTruncated ?? "", "utf8");
  const scrubbedBytes = Buffer.byteLength(runDoc.scrubbedBuffer ?? "", "utf8");

  if (rawBytes > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES) {
    throw new PayloadTooLargeError(
      `rawInputTruncated (${rawBytes} bytes) exceeds the 150 KB (${STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES} bytes) Firestore safety ceiling.`,
    );
  }
  if (scrubbedBytes > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES) {
    throw new PayloadTooLargeError(
      `scrubbedBuffer (${scrubbedBytes} bytes) exceeds the 150 KB (${STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES} bytes) Firestore safety ceiling.`,
    );
  }

  await writeDoc(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}/${runDoc.id}`,
    runDoc,
  );

  // Link workspace.latestRunId if the workspace document exists
  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const ws = await readDoc<WorkspaceDoc>(wsPath);
  if (ws) {
    await writeDoc(wsPath, {
      ...ws,
      latestRunId: runDoc.id,
      updatedAt: new Date().toISOString(),
    });
  }
}

// ============================================================================
// Stage 4 Solution Sets & Stage 5 Compiled Specs
// ============================================================================

/**
 * Deterministic SHA-256 cache key for Stage 4 solution generation:
 * `sha256(repoSnapshotPath + sorted(signalIds) + sorted(mappedModules) + solverVersion)`.
 *
 * For multi-repo projects, pass `repoSnapshotPaths` (all indexed snapshot paths)
 * so re-indexing any repository invalidates the cached solution set while keeping
 * single-repo fingerprints byte-identical to prior versions.
 */
export function computeClusterFingerprint(params: {
  repoSnapshotPath: string;
  repoSnapshotPaths?: string[];
  signalIds: string[];
  mappedModules: string[];
  solverVersion?: string;
}): string {
  const sortedSnapshotPaths =
    params.repoSnapshotPaths && params.repoSnapshotPaths.length > 0
      ? Array.from(new Set(params.repoSnapshotPaths.filter(Boolean))).sort(
          (a, b) => a.localeCompare(b, "en"),
        )
      : undefined;
  const includeMulti =
    sortedSnapshotPaths !== undefined && sortedSnapshotPaths.length > 1;

  const canonical = JSON.stringify({
    repoSnapshotPath: params.repoSnapshotPath,
    ...(includeMulti ? { repoSnapshotPaths: sortedSnapshotPaths } : {}),
    signalIds: Array.from(new Set(params.signalIds)).sort((a, b) =>
      a.localeCompare(b, "en"),
    ),
    mappedModules: Array.from(new Set(params.mappedModules)).sort((a, b) =>
      a.localeCompare(b, "en"),
    ),
    solverVersion: params.solverVersion ?? SOLVER_VERSION,
  });

  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export async function getSolutionSet(
  workspaceId: string,
  clusterFingerprint: string,
): Promise<SolutionSetDoc | null> {
  return readDoc<SolutionSetDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}/${clusterFingerprint}`,
  );
}

export async function saveSolutionSet(
  workspaceId: string,
  doc: SolutionSetDoc,
): Promise<void> {
  await writeDoc(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}/${doc.clusterFingerprint}`,
    doc,
  );
}

export async function listSolutionSetsByCluster(
  workspaceId: string,
): Promise<Record<string, SolutionSetDoc>> {
  const docs = await listSubcollectionDocs<SolutionSetDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}`,
  );

  // Keep the most recent SolutionSet per clusterId when multiple fingerprints exist
  docs.sort((a, b) =>
    (b.data.createdAt || "").localeCompare(a.data.createdAt || ""),
  );

  const byCluster: Record<string, SolutionSetDoc> = {};
  for (const entry of docs) {
    if (!byCluster[entry.data.clusterId]) {
      byCluster[entry.data.clusterId] = entry.data;
    }
  }
  return byCluster;
}

export async function getCompiledSpec(
  workspaceId: string,
  clusterId: string,
): Promise<CompiledSpecDoc | null> {
  return readDoc<CompiledSpecDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}/${clusterId}`,
  );
}

export async function saveCompiledSpec(
  workspaceId: string,
  doc: CompiledSpecDoc,
): Promise<void> {
  await writeDoc(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}/${doc.clusterId}`,
    doc,
  );
}

// ============================================================================
// Workspace Overrides (Signal Overrides, Cluster Merge/Split/Modules, Specs)
// ============================================================================

/**
 * Self-contained deterministic Stage 3 Provisional Effort (E0) calculator using
 * frozen `EFFORT_CONSTANTS` & path regexes (avoids importing Track A `src/lib/engine`).
 */
function computeProvisionalEffortE0(mappedModules: string[]): EffortBreakdown {
  const uniqueModules = Array.from(
    new Set(mappedModules.map((m) => m.trim()).filter(Boolean)),
  );
  const count = uniqueModules.length;

  let baseScore: number = EFFORT_CONSTANTS.MIN_SCORE;
  if (count > 0) {
    for (const bracket of EFFORT_CONSTANTS.BASE_BRACKETS) {
      if (count >= bracket.minModules && count <= bracket.maxModules) {
        baseScore = bracket.score;
        break;
      }
    }
  }

  const stripRepoPrefix = (p: string): string => {
    const colonIdx = p.indexOf(":");
    if (colonIdx > 0 && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(p.slice(0, colonIdx))) {
      return p.slice(colonIdx + 1);
    }
    return p;
  };
  const relativeModules = uniqueModules.map(stripRepoPrefix);

  const touchesSchemaOrDb = relativeModules.some((p) =>
    SCHEMA_DB_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const touchesAuthOrBilling = relativeModules.some((p) =>
    AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const hasFrontend = relativeModules.some((p) =>
    FRONTEND_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const hasBackend = relativeModules.some((p) =>
    BACKEND_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const spansFrontendAndBackend = hasFrontend && hasBackend;

  const rawScore =
    baseScore +
    (touchesSchemaOrDb ? EFFORT_CONSTANTS.MODIFIERS.SCHEMA_OR_DB : 0) +
    (touchesAuthOrBilling ? EFFORT_CONSTANTS.MODIFIERS.AUTH_OR_BILLING : 0) +
    (spansFrontendAndBackend ? EFFORT_CONSTANTS.MODIFIERS.FULL_STACK_SPAN : 0);

  const score = Math.min(
    EFFORT_CONSTANTS.MAX_SCORE,
    Math.max(EFFORT_CONSTANTS.MIN_SCORE, Number(rawScore.toFixed(2))),
  );

  return {
    score,
    stage: "provisional",
    uniqueModuleCount: count,
    baseScore,
    touchesSchemaOrDb,
    touchesAuthOrBilling,
    spansFrontendAndBackend,
  };
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "opportunity-cluster";
}

function deriveDominantCapabilityRelation(
  signalIds: string[],
  signalMap: Map<string, SignalUnit>,
  fallback: CapabilityRelation,
): CapabilityRelation {
  const counts: Record<CapabilityRelation, number> = {
    bug_in_existing_flow: 0,
    missing_capability: 0,
    user_misunderstanding: 0,
  };

  for (const sid of signalIds) {
    const unit = signalMap.get(sid);
    if (!unit) continue;
    const rel = unit.userOverrides?.capabilityRelation ?? unit.capabilityRelation;
    counts[rel] = (counts[rel] ?? 0) + 1;
  }

  let best: CapabilityRelation = fallback;
  let maxCount = 0;
  for (const rel of [
    "bug_in_existing_flow",
    "missing_capability",
    "user_misunderstanding",
  ] as const) {
    if (counts[rel] > maxCount) {
      maxCount = counts[rel];
      best = rel;
    }
  }
  return best;
}

function generateNextClusterId(existingClusters: OpportunityCluster[]): string {
  let maxNum = 0;
  for (const cl of existingClusters) {
    const match = /^CL-(\d+)$/i.exec(cl.id);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `CL-${String(maxNum + 1).padStart(2, "0")}`;
}

export async function applyWorkspaceOverrides(
  workspaceId: string,
  viewer: WorkspaceViewer,
  patch: WorkspaceOverridesPatchRequest,
): Promise<HydratedWorkspacePayload> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);

  if (workspace.ownerType === "demo") {
    throw new WorkspaceForbiddenError(
      "The shared demo workspace is read-only on the server. Overrides remain local to your browser session.",
    );
  }

  const nowIso = new Date().toISOString();
  let workspaceDirty = false;
  const updatedWorkspace: WorkspaceDoc = { ...workspace };

  if (patch.activeLens && STRATEGY_LENS_ORDER.includes(patch.activeLens)) {
    updatedWorkspace.activeLens = patch.activeLens;
    workspaceDirty = true;
  }

  // Load latestRun if signal overrides or cluster mutations were requested
  let latestRun: SignalRunDoc | null = null;
  let runDirty = false;

  if (patch.signalOverrides || patch.clusterMutations?.length) {
    if (workspace.latestRunId) {
      latestRun = await readDoc<SignalRunDoc>(
        `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}/${workspace.latestRunId}`,
      );
    }
    if (!latestRun) {
      const runs = await listSubcollectionDocs<SignalRunDoc>(
        `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}`,
      );
      if (runs.length > 0) {
        runs.sort((a, b) =>
          (b.data.createdAt || "").localeCompare(a.data.createdAt || ""),
        );
        latestRun = runs[0].data;
      }
    }
  }

  if (latestRun) {
    // 1. Apply signal-level human overrides
    if (patch.signalOverrides) {
      const updatedUnits = latestRun.signalUnits.map((unit) => {
        const override = patch.signalOverrides?.[unit.id];
        if (!override) return unit;

        runDirty = true;
        if (Object.keys(override).length === 0) {
          return {
            ...unit,
            userOverrides: undefined,
          };
        }
        const mergedOverrides = {
          ...(unit.userOverrides ?? {}),
          ...override,
        };

        return {
          ...unit,
          type: override.type ?? unit.type,
          segment: override.segment ?? unit.segment,
          capabilityRelation:
            override.capabilityRelation ?? unit.capabilityRelation,
          mappedModules: override.mappedModules
            ? Array.from(
                new Set(override.mappedModules.map((m) => m.trim()).filter(Boolean)),
              )
            : unit.mappedModules,
          excluded:
            typeof override.excluded === "boolean"
              ? override.excluded
              : unit.excluded,
          userOverrides: mergedOverrides,
        };
      });

      latestRun = {
        ...latestRun,
        signalUnits: updatedUnits,
      };
    }

    // 2. Apply cluster mutations (merge, split, update_modules)
    if (patch.clusterMutations?.length) {
      const signalMap = new Map(latestRun.signalUnits.map((s) => [s.id, s]));
      let clusters: OpportunityCluster[] = latestRun.clusters.map((c) => ({
        ...c,
        signalIds: [...c.signalIds],
        mappedModules: [...c.mappedModules],
        mergedFromClusterIds: c.mergedFromClusterIds
          ? [...c.mergedFromClusterIds]
          : undefined,
      }));

      for (const mutation of patch.clusterMutations) {
        if (mutation.action === "merge") {
          if (mutation.sourceClusterId === mutation.targetClusterId) continue;
          const source = clusters.find((c) => c.id === mutation.sourceClusterId);
          const target = clusters.find((c) => c.id === mutation.targetClusterId);
          if (!source || !target) continue;

          target.signalIds = Array.from(
            new Set([...target.signalIds, ...source.signalIds]),
          );
          target.mappedModules = Array.from(
            new Set([...target.mappedModules, ...source.mappedModules]),
          );
          target.mergedFromClusterIds = Array.from(
            new Set([
              ...(target.mergedFromClusterIds ?? []),
              source.id,
              ...(source.mergedFromClusterIds ?? []),
            ]),
          );
          target.dominantCapabilityRelation = deriveDominantCapabilityRelation(
            target.signalIds,
            signalMap,
            target.dominantCapabilityRelation,
          );
          target.provisionalEffort = computeProvisionalEffortE0(
            target.mappedModules,
          );
          target.verifiedEffort = null;

          clusters = clusters.filter((c) => c.id !== source.id);
          runDirty = true;
        } else if (mutation.action === "split") {
          const source = clusters.find((c) => c.id === mutation.sourceClusterId);
          if (!source) continue;

          const toMoveSet = new Set(mutation.signalIds);
          const movedSignalIds = source.signalIds.filter((id) =>
            toMoveSet.has(id),
          );
          if (movedSignalIds.length === 0) continue;

          source.signalIds = source.signalIds.filter((id) => !toMoveSet.has(id));

          if (mutation.targetClusterId) {
            const target = clusters.find(
              (c) => c.id === mutation.targetClusterId,
            );
            if (target && target.id !== source.id) {
              target.signalIds = Array.from(
                new Set([...target.signalIds, ...movedSignalIds]),
              );
              target.dominantCapabilityRelation =
                deriveDominantCapabilityRelation(
                  target.signalIds,
                  signalMap,
                  target.dominantCapabilityRelation,
                );
              target.provisionalEffort = computeProvisionalEffortE0(
                target.mappedModules,
              );
              target.verifiedEffort = null;
            }
          } else {
            const derivedModules = Array.from(
              new Set(
                movedSignalIds.flatMap(
                  (sid) => signalMap.get(sid)?.mappedModules ?? [],
                ),
              ),
            );
            const newModules =
              derivedModules.length > 0
                ? derivedModules
                : [...source.mappedModules];
            const newId = generateNextClusterId(clusters);
            const newTitle =
              mutation.newClusterTitle?.trim() ||
              `Split from ${source.title}`;
            const newSummary =
              mutation.newClusterSummary?.trim() ||
              `Signals split out from ${source.id} (${movedSignalIds.join(", ")}).`;

            clusters.push({
              id: newId,
              slug: slugifyTitle(newTitle),
              title: newTitle,
              summary: newSummary,
              signalIds: movedSignalIds,
              mappedModules: newModules,
              dominantCapabilityRelation: deriveDominantCapabilityRelation(
                movedSignalIds,
                signalMap,
                source.dominantCapabilityRelation,
              ),
              contradiction: null,
              provisionalEffort: computeProvisionalEffortE0(newModules),
              verifiedEffort: null,
            });
          }

          if (source.signalIds.length === 0) {
            clusters = clusters.filter((c) => c.id !== source.id);
          } else {
            source.dominantCapabilityRelation = deriveDominantCapabilityRelation(
              source.signalIds,
              signalMap,
              source.dominantCapabilityRelation,
            );
            source.provisionalEffort = computeProvisionalEffortE0(
              source.mappedModules,
            );
            source.verifiedEffort = null;
          }

          runDirty = true;
        } else if (mutation.action === "update_modules") {
          const target = clusters.find((c) => c.id === mutation.clusterId);
          if (!target) continue;

          const cleanedModules = Array.from(
            new Set(
              mutation.mappedModules.map((m) => m.trim()).filter(Boolean),
            ),
          );
          target.mappedModules = cleanedModules;
          target.provisionalEffort = computeProvisionalEffortE0(cleanedModules);
          target.verifiedEffort = null;
          runDirty = true;
        }
      }

      if (runDirty) {
        latestRun = {
          ...latestRun,
          clusters,
        };
      }
    }

    if (runDirty) {
      await saveSignalRun(workspaceId, latestRun);
      workspaceDirty = true;
    }
  }

  // 3. Persist Stage 5 spec selections (selectedOptionTier, activeGateChoices)
  if (patch.specSelections) {
    for (const [clusterId, selectionPatch] of Object.entries(
      patch.specSelections,
    )) {
      if (!clusterId) continue;
      const existing = await getCompiledSpec(workspaceId, clusterId);

      const nextDoc: CompiledSpecDoc = {
        clusterId,
        selectedOptionTier:
          selectionPatch.selectedOptionTier !== undefined
            ? selectionPatch.selectedOptionTier
            : (existing?.selectedOptionTier ?? null),
        activeGateChoices:
          selectionPatch.activeGateChoices !== undefined
            ? {
                ...(existing?.activeGateChoices ?? {}),
                ...selectionPatch.activeGateChoices,
              }
            : (existing?.activeGateChoices ?? {}),
        readinessScore: existing?.readinessScore ?? 0,
        markdownSnapshot: existing?.markdownSnapshot ?? "",
        updatedAt: nowIso,
      };

      await saveCompiledSpec(workspaceId, nextDoc);
      workspaceDirty = true;
    }
  }

  if (workspaceDirty) {
    updatedWorkspace.updatedAt = nowIso;
    await writeDoc(
      `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`,
      updatedWorkspace,
    );
  }

  return getHydratedWorkspace(workspaceId, viewer);
}

// ============================================================================
// Fallback Gemini Key Rate Limiting (3/IP/hr + 25/global/day)
// ============================================================================

function hashIpAddress(ipAddress: string): string {
  const normalized = (ipAddress || "unknown").trim().toLowerCase();
  return crypto
    .createHash("sha256")
    .update(normalized, "utf8")
    .digest("hex")
    .slice(0, 24);
}

function evaluateBucket(
  doc: RateLimitDoc | null,
  nowMs: number,
  windowMs: number,
  maxAllowed: number,
): { allowed: boolean; nextDoc: RateLimitDoc } {
  const nowIso = new Date(nowMs).toISOString();

  if (!doc) {
    return {
      allowed: true,
      nextDoc: { count: 1, windowStart: nowIso },
    };
  }

  const windowStartMs = Date.parse(doc.windowStart);
  if (!Number.isFinite(windowStartMs) || nowMs - windowStartMs >= windowMs) {
    return {
      allowed: true,
      nextDoc: { count: 1, windowStart: nowIso },
    };
  }

  if (doc.count >= maxAllowed) {
    return {
      allowed: false,
      nextDoc: doc,
    };
  }

  return {
    allowed: true,
    nextDoc: {
      count: doc.count + 1,
      windowStart: doc.windowStart,
    },
  };
}

/**
 * Enforces `FALLBACK_RATE_LIMITS` (max 3/IP/hour AND max 25/global/day).
 * Checks both windows atomically before incrementing so a rejected request
 * never burns quota in the other bucket.
 */
export async function consumeFallbackRateLimit(
  ipAddress: string,
  nowMs: number = Date.now(),
): Promise<{ allowed: boolean; reason?: string }> {
  const ipBucketPath = `${FIRESTORE_COLLECTIONS.RATE_LIMITS}/ip_${hashIpAddress(ipAddress)}`;
  const globalBucketPath = `${FIRESTORE_COLLECTIONS.RATE_LIMITS}/global_daily`;

  if (shouldUseMemoryStore()) {
    const ipDoc = await readDoc<RateLimitDoc>(ipBucketPath);
    const globalDoc = await readDoc<RateLimitDoc>(globalBucketPath);

    const ipEval = evaluateBucket(
      ipDoc,
      nowMs,
      FALLBACK_RATE_LIMITS.IP_WINDOW_MS,
      FALLBACK_RATE_LIMITS.MAX_RUNS_PER_IP_PER_HOUR,
    );
    if (!ipEval.allowed) {
      return {
        allowed: false,
        reason: `Per-IP fallback limit reached (max ${FALLBACK_RATE_LIMITS.MAX_RUNS_PER_IP_PER_HOUR} runs per hour). Provide your own API key in BYOK Settings to continue.`,
      };
    }

    const globalEval = evaluateBucket(
      globalDoc,
      nowMs,
      FALLBACK_RATE_LIMITS.GLOBAL_WINDOW_MS,
      FALLBACK_RATE_LIMITS.MAX_GLOBAL_RUNS_PER_DAY,
    );
    if (!globalEval.allowed) {
      return {
        allowed: false,
        reason: `Daily global demo fallback cap reached (max ${FALLBACK_RATE_LIMITS.MAX_GLOBAL_RUNS_PER_DAY} runs per day). Provide your own API key in BYOK Settings to continue.`,
      };
    }

    await writeDoc(ipBucketPath, ipEval.nextDoc);
    await writeDoc(globalBucketPath, globalEval.nextDoc);
    return { allowed: true };
  }

  // Real Firestore atomic transaction
  const db = getFirestoreClient();
  const ipRef = db.doc(ipBucketPath);
  const globalRef = db.doc(globalBucketPath);

  return db.runTransaction(async (tx) => {
    const [ipSnap, globalSnap] = await Promise.all([
      tx.get(ipRef),
      tx.get(globalRef),
    ]);

    const ipDoc = ipSnap.exists ? (ipSnap.data() as RateLimitDoc) : null;
    const globalDoc = globalSnap.exists
      ? (globalSnap.data() as RateLimitDoc)
      : null;

    const ipEval = evaluateBucket(
      ipDoc,
      nowMs,
      FALLBACK_RATE_LIMITS.IP_WINDOW_MS,
      FALLBACK_RATE_LIMITS.MAX_RUNS_PER_IP_PER_HOUR,
    );
    if (!ipEval.allowed) {
      return {
        allowed: false,
        reason: `Per-IP fallback limit reached (max ${FALLBACK_RATE_LIMITS.MAX_RUNS_PER_IP_PER_HOUR} runs per hour). Provide your own API key in BYOK Settings to continue.`,
      };
    }

    const globalEval = evaluateBucket(
      globalDoc,
      nowMs,
      FALLBACK_RATE_LIMITS.GLOBAL_WINDOW_MS,
      FALLBACK_RATE_LIMITS.MAX_GLOBAL_RUNS_PER_DAY,
    );
    if (!globalEval.allowed) {
      return {
        allowed: false,
        reason: `Daily global demo fallback cap reached (max ${FALLBACK_RATE_LIMITS.MAX_GLOBAL_RUNS_PER_DAY} runs per day). Provide your own API key in BYOK Settings to continue.`,
      };
    }

    tx.set(ipRef, ipEval.nextDoc);
    tx.set(globalRef, globalEval.nextDoc);
    return { allowed: true };
  });
}

// ============================================================================
// Workspace Feedback Inbox (Sandbox Sources & Webhook Ingestion)
// ============================================================================

/** Deterministic 24-hex doc ID for idempotent inbox deduplication by provider + externalId. */
export function deriveInboxItemId(
  provider: FeedbackSourceProvider,
  externalId: string,
): string {
  return crypto
    .createHash("sha256")
    .update(`${provider}:${externalId.trim()}`)
    .digest("hex")
    .slice(0, 24);
}

/** Deterministic per-workspace HMAC webhook token (never stored in plaintext). */
export function deriveWorkspaceWebhookToken(workspaceId: string): string {
  const secret =
    process.env.SESSION_ENCRYPTION_KEY?.trim() ||
    "signalspec-local-dev-webhook-hmac-key";
  return crypto
    .createHmac("sha256", secret)
    .update(`signalspec:webhook:${workspaceId}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Resolves the owning viewer identity for a workspace after an incoming webhook
 * has already proven possession of `deriveWorkspaceWebhookToken(workspaceId)`.
 * Enforces existence, lazy 24h expiry, and non-demo write protection.
 */
export async function getWorkspaceViewerForWebhook(
  workspaceId: string,
): Promise<WorkspaceViewer> {
  const rawDoc = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`,
  );
  if (!rawDoc) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  const doc = normalizeWorkspaceDoc(rawDoc);
  if (doc.expiresAt && Date.parse(doc.expiresAt) < Date.now()) {
    throw new WorkspaceExpiredError(workspaceId);
  }
  if (doc.ownerType === "demo") {
    throw new WorkspaceForbiddenError("Demo workspace inbox is read-only.");
  }
  if (doc.ownerType === "github") {
    return { githubUserId: doc.ownerId };
  }
  return { anonSessionId: doc.ownerId };
}

function inboxCollectionPath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.INBOX}`;
}

function sortInboxNewestFirst(items: InboxFeedbackItem[]): InboxFeedbackItem[] {
  return [...items].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

export async function listInboxItems(
  workspaceId: string,
  viewer: WorkspaceViewer,
  options?: { unreadOnly?: boolean },
): Promise<InboxFeedbackItem[]> {
  await getWorkspaceWithAccessCheck(workspaceId, viewer);
  const docs = await listSubcollectionDocs<InboxFeedbackItem>(
    inboxCollectionPath(workspaceId),
  );
  const items = sortInboxNewestFirst(docs.map((d) => d.data));
  if (options?.unreadOnly) {
    return items.filter((item) => item.consumedByRunId === null);
  }
  return items;
}

export async function upsertInboxItems(
  workspaceId: string,
  viewer: WorkspaceViewer,
  events: readonly NormalizedSourceEvent[],
): Promise<{
  inserted: InboxFeedbackItem[];
  skippedDuplicates: number;
  allItems: InboxFeedbackItem[];
}> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);
  if (workspace.ownerType === "demo") {
    throw new WorkspaceForbiddenError("Demo workspace inbox is read-only.");
  }

  for (const event of events) {
    const bytes = Buffer.byteLength(event.text, "utf8");
    if (bytes > INBOX_LIMITS.MAX_ITEM_TEXT_BYTES) {
      throw new PayloadTooLargeError(
        `Inbox feedback item exceeds the ${INBOX_LIMITS.MAX_ITEM_TEXT_BYTES} byte limit.`,
      );
    }
  }

  const colPath = inboxCollectionPath(workspaceId);
  const existingDocs = await listSubcollectionDocs<InboxFeedbackItem>(colPath);
  const existingById = new Map<string, InboxFeedbackItem>(
    existingDocs.map((entry) => [entry.id, entry.data]),
  );

  const inserted: InboxFeedbackItem[] = [];
  let skippedDuplicates = 0;
  const nowBase = Date.now();

  for (let idx = 0; idx < events.length; idx++) {
    const event = events[idx];
    const id = deriveInboxItemId(event.provider, event.externalId);
    if (existingById.has(id)) {
      skippedDuplicates += 1;
      continue;
    }

    if (existingById.size + inserted.length >= INBOX_LIMITS.MAX_ITEMS_PER_WORKSPACE) {
      throw new PayloadTooLargeError(
        `Workspace inbox limit of ${INBOX_LIMITS.MAX_ITEMS_PER_WORKSPACE} items reached. Clear or ingest existing items first.`,
      );
    }

    const sanitizedText = redactSecrets(event.text.trim());
    const item: InboxFeedbackItem = {
      id,
      workspaceId,
      provider: event.provider,
      externalId: event.externalId.trim(),
      channelName: event.channelName.trim(),
      text: sanitizedText,
      authorId: event.authorId,
      segment: event.segment,
      sourceLabel: event.sourceLabel.trim(),
      receivedAt: new Date(nowBase + idx).toISOString(),
      consumedByRunId: null,
    };

    await writeDoc(`${colPath}/${id}`, item);
    existingById.set(id, item);
    inserted.push(item);
  }

  return {
    inserted,
    skippedDuplicates,
    allItems: sortInboxNewestFirst(Array.from(existingById.values())),
  };
}

export async function markInboxItemsConsumed(
  workspaceId: string,
  viewer: WorkspaceViewer,
  itemIds: readonly string[],
  runId: string,
): Promise<number> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);
  if (workspace.ownerType === "demo") {
    throw new WorkspaceForbiddenError("Demo workspace inbox is read-only.");
  }

  const colPath = inboxCollectionPath(workspaceId);
  let updated = 0;
  for (const rawId of itemIds) {
    const id = rawId.trim();
    if (!id) continue;
    const docPath = `${colPath}/${id}`;
    const existing = await readDoc<InboxFeedbackItem>(docPath);
    if (!existing || existing.consumedByRunId === runId) continue;
    await writeDoc(docPath, { ...existing, consumedByRunId: runId });
    updated += 1;
  }
  return updated;
}

export async function clearInboxItems(
  workspaceId: string,
  viewer: WorkspaceViewer,
): Promise<number> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);
  if (workspace.ownerType === "demo") {
    throw new WorkspaceForbiddenError("Demo workspace inbox is read-only.");
  }

  const colPath = inboxCollectionPath(workspaceId);
  const existingDocs = await listSubcollectionDocs<InboxFeedbackItem>(colPath);
  for (const entry of existingDocs) {
    await deleteDoc(`${colPath}/${entry.id}`);
  }
  return existingDocs.length;
}
