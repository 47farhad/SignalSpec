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
  ACCOUNT_COLLECTIONS,
  AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS,
  BACKEND_PATH_PATTERNS,
  EFFORT_CONSTANTS,
  FALLBACK_RATE_LIMITS,
  FEEDBACK_RETENTION_DAYS,
  FIRESTORE_COLLECTIONS,
  FRONTEND_PATH_PATTERNS,
  INBOX_LIMITS,
  INDEXER_VERSION,
  INGEST_BATCH_LIMITS,
  PROJECT_LIMITS,
  SCHEMA_DB_PATH_PATTERNS,
  SESSION_COOKIES,
  SINCE_LAST_VISIT_GRACE_MIN,
  SOLVER_VERSION,
  STAGE_1_LIMITS,
  STRATEGY_LENS_ORDER,
} from "@/lib/constants";
import {
  deduplicateSignals,
  formatStructuredRows,
  scrubFeedbackInput,
  sha256HexSync,
  splitFeedbackItems,
} from "@/lib/engine/deduper";
import { getEffectiveSignal, rankClusters } from "@/lib/engine/scorer";
import {
  buildActivitySeries,
  buildRecentEvents,
  buildSignalMix,
  computeRankMap,
  computeSinceLastVisit,
  dominantSignalType,
  emptyConstraints,
  recordMergeConstraint,
  recordSplitConstraint,
} from "@/lib/ingest/constraints";
import type {
  RateLimitDoc,
} from "@/types/signalspec";
export type { RateLimitDoc };
import type {
  CapabilityRelation,
  ClusterConstraintsDoc,
  CompiledSpecDoc,
  EffortBreakdown,
  FeedbackItemDoc,
  FeedbackItemStatus,
  FeedbackSourceProvider,
  HydratedWorkspacePayload,
  InboxFeedbackItem,
  IngestChangeLogDoc,
  OpportunityCluster,
  OwnerType,
  ProjectDoc,
  ProjectListItem,
  ProjectOverview,
  ProjectOverviewIssue,
  ProjectRepoRef,
  ProjectVisitDoc,
  RecordVisitResponse,
  RepoGraph,
  RepoSnapshotDoc,
  RepoSource,
  SignalRunDoc,
  SignalUnit,
  SinceLastVisitSummary,
  SolutionSetDoc,
  StoreFeedbackRequest,
  StoreFeedbackResponse,
  StrategyLens,
  WorkspaceBackgroundStatus,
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
  txChain: Promise<void>;
}

interface DocTransaction {
  get<T>(docPath: string): Promise<T | null>;
  set<T extends object>(docPath: string, data: T): void;
  delete(docPath: string): void;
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
      txChain: Promise.resolve(),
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

export async function readDoc<T>(docPath: string): Promise<T | null> {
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

/** Batch-reads multiple documents in a single Firestore `getAll` RPC (or memory lookup). */
export async function readDocs<T>(
  docPaths: readonly string[],
): Promise<Array<T | null>> {
  if (docPaths.length === 0) return [];
  if (shouldUseMemoryStore()) {
    const store = getMemoryDb().docs;
    return docPaths.map((p) => {
      const raw = store.get(p);
      return raw ? (structuredClone(raw) as T) : null;
    });
  }

  const db = getFirestoreClient();
  const snaps = await db.getAll(...docPaths.map((p) => db.doc(p)));
  return snaps.map((snap) => (snap.exists ? (snap.data() as T) : null));
}

export async function writeDoc<T extends object>(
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

export async function listSubcollectionDocs<T>(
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

export async function deleteDoc(docPath: string): Promise<void> {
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

/**
 * Executes a read-modify-write callback atomically against either real Firestore
 * (`db.runTransaction`) or the local in-memory store (serialized with staged
 * writes that roll back on throw).
 */
export async function runDocTransaction<T>(
  fn: (tx: DocTransaction) => Promise<T>,
): Promise<T> {
  if (shouldUseMemoryStore()) {
    const store = getMemoryDb();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = store.txChain;
    store.txChain = prev.then(
      () => gate,
      () => gate,
    );
    await prev;
    try {
      const staged = new Map<string, Record<string, unknown> | null>();
      const tx: DocTransaction = {
        async get<D>(docPath: string): Promise<D | null> {
          if (staged.has(docPath)) {
            const pending = staged.get(docPath);
            return pending ? (structuredClone(pending) as D) : null;
          }
          const raw = store.docs.get(docPath);
          return raw ? (structuredClone(raw) as D) : null;
        },
        set<D extends object>(docPath: string, data: D): void {
          staged.set(docPath, structuredClone(data) as Record<string, unknown>);
        },
        delete(docPath: string): void {
          staged.set(docPath, null);
        },
      };
      const result = await fn(tx);
      for (const [docPath, value] of staged.entries()) {
        if (value === null) {
          store.docs.delete(docPath);
        } else {
          store.docs.set(docPath, value);
        }
      }
      return result;
    } finally {
      release();
    }
  }

  const db = getFirestoreClient();
  return db.runTransaction(async (fsTx) => {
    const tx: DocTransaction = {
      async get<D>(docPath: string): Promise<D | null> {
        const snap = await fsTx.get(db.doc(docPath));
        return snap.exists ? (snap.data() as D) : null;
      },
      set<D extends object>(docPath: string, data: D): void {
        fsTx.set(db.doc(docPath), data as FirebaseFirestore.DocumentData);
      },
      delete(docPath: string): void {
        fsTx.delete(db.doc(docPath));
      },
    };
    return fn(tx);
  });
}

/** Returns true when `workspaces/{workspaceId}` currently exists. */
export async function workspaceExists(workspaceId: string): Promise<boolean> {
  const doc = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`,
  );
  return doc !== null;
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
      | "nextSignalSeq"
      | "nextIssueSeq"
      | "hasPendingFeedback"
      | "oldestPendingAt"
      | "background"
      | "migratedToIncrementalAt"
    >
  >,
): Promise<WorkspaceDoc> {
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  return runDocTransaction(async (tx) => {
    const rawExisting = await tx.get<WorkspaceDoc>(docPath);
    if (!rawExisting) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    const existing = normalizeWorkspaceDoc(rawExisting);

    let nextRepos = patch.repos
      ? dedupeProjectRepos(patch.repos)
      : existing.repos;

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

    tx.set(docPath, updated);
    return updated;
  });
}

export interface UpdateRepoSnapshotResult {
  updated: boolean;
  workspace: WorkspaceDoc;
}

/**
 * Transactionally persists `repoSnapshotPath` (and optional `defaultBranch`)
 * onto the matching `ProjectRepoRef` (case-insensitive by `repoFullName`) in
 * `repos`, synchronizing the top-level primary-repo mirror fields ONLY when it
 * is `repos[0]`.
 *
 * No-ops (`{ updated: false }`) if the repository was removed from `repos`
 * concurrently so an in-flight index can never resurrect a removed repo.
 */
export async function updateWorkspaceRepoSnapshot(
  workspaceId: string,
  repoFullName: string,
  repoSnapshotPath: string | null,
  defaultBranch?: string,
): Promise<UpdateRepoSnapshotResult> {
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  return runDocTransaction(async (tx) => {
    const rawExisting = await tx.get<WorkspaceDoc>(docPath);
    if (!rawExisting) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    const existing = normalizeWorkspaceDoc(rawExisting);
    const targetKey = repoFullName.trim().toLowerCase();
    const matchIdx = existing.repos.findIndex(
      (r) => r.repoFullName.toLowerCase() === targetKey,
    );
    if (matchIdx === -1) {
      return { updated: false, workspace: existing };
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

    tx.set(docPath, updated);
    return { updated: true, workspace: updated };
  });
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
  let pendingCount = 0;
  let storedCount = 0;
  let failedItemCount = 0;
  let feedbackBytesUsed = 0;
  let sinceLastVisit: SinceLastVisitSummary | null = null;
  let resolvedWorkspace = workspace;

  if (workspace.ownerType === "demo") {
    latestRun = await readLegacyLatestRun(workspaceId, workspace.latestRunId);
    feedbackBytesUsed = latestRun?.rawInputTruncated
      ? Buffer.byteLength(latestRun.rawInputTruncated, "utf8")
      : 0;
    storedCount = latestRun?.signalUnits.length ?? 0;
  } else {
    resolvedWorkspace = await migrateLegacyRunIfNeeded(workspaceId, workspace);
    const items = await listFeedbackItems(workspaceId);
    for (const item of items) {
      if (item.status === "pending") pendingCount++;
      if (item.status === "quarantined") failedItemCount++;
      if (item.status !== "dropped") {
        storedCount++;
        feedbackBytesUsed += Buffer.byteLength(item.text, "utf8");
      }
    }

    const legacyRun = await readLegacyLatestRun(
      workspaceId,
      resolvedWorkspace.latestRunId,
    );
    const assembled = await buildAssembledSignalRun(
      workspaceId,
      resolvedWorkspace,
      { items, legacyRun },
    );
    latestRun = assembled.run;
    if (items.length === 0 && legacyRun?.rawInputTruncated) {
      feedbackBytesUsed = Buffer.byteLength(legacyRun.rawInputTruncated, "utf8");
    }

    if (viewer.githubUserId) {
      const visit = await getProjectVisit(viewer.githubUserId, workspaceId);
      if (visit) {
        const changelog = await listIngestChangeLog(workspaceId);
        sinceLastVisit = computeSinceLastVisit({
          ...visitSummaryBaseline(visit),
          changelog,
          currentIssues: assembled.issues,
          currentSignals: assembled.signals,
        });
      }
    }
  }

  const background = buildDefaultBackgroundStatus(resolvedWorkspace.background, {
    pendingCount,
    failedItemCount,
  });

  const solutionSetsByClusterId = await listSolutionSetsByCluster(workspaceId);

  const specDocs = await listSubcollectionDocs<CompiledSpecDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}`,
  );
  const compiledSpecsByClusterId: Record<string, CompiledSpecDoc> = {};
  for (const entry of specDocs) {
    compiledSpecsByClusterId[entry.data.clusterId || entry.id] = entry.data;
  }

  return {
    workspace: { ...resolvedWorkspace, background },
    repoGraph,
    repoGraphsByRepo,
    latestRun,
    feedbackBytesUsed,
    solutionSetsByClusterId,
    compiledSpecsByClusterId,
    background,
    pendingCount,
    storedCount,
    retentionDays: FEEDBACK_RETENTION_DAYS,
    sinceLastVisit,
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

function checkOwnedGithubProject(
  raw: WorkspaceDoc | null,
  projectId: string,
  githubUserId: string,
): ProjectDoc {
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

async function assertOwnedGithubProject(
  projectId: string,
  githubUserId: string,
): Promise<ProjectDoc> {
  const raw = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`,
  );
  return checkOwnedGithubProject(raw, projectId, githubUserId);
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
 * Claims all unexpired anonymous workspaces belonging to `anonSessionId` for
 * `githubUserId`. Equality-only filters avoid composite Firestore indexes.
 * The Free project limit is intentionally not enforced on claims.
 */
export async function claimAnonWorkspaces(
  anonSessionId: string,
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<string[]> {
  let candidates: Array<{ id: string; data: WorkspaceDoc }>;

  if (shouldUseMemoryStore()) {
    const all = await listSubcollectionDocs<WorkspaceDoc>(
      FIRESTORE_COLLECTIONS.WORKSPACES,
    );
    candidates = all.filter(
      (entry) =>
        entry.data.ownerType === "anon" && entry.data.ownerId === anonSessionId,
    );
  } else {
    const snap = await getFirestoreClient()
      .collection(FIRESTORE_COLLECTIONS.WORKSPACES)
      .where("ownerType", "==", "anon")
      .where("ownerId", "==", anonSessionId)
      .get();
    candidates = snap.docs.map((d) => ({
      id: d.id,
      data: d.data() as WorkspaceDoc,
    }));
  }

  const nowIso = new Date(nowMs).toISOString();
  const claimedIds: string[] = [];

  for (const entry of candidates) {
    if (entry.data.expiresAt) {
      const expiresMs = Date.parse(entry.data.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
        continue;
      }
    }

    const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${entry.id}`;
    const claimed = await runDocTransaction(async (tx) => {
      const current = await tx.get<WorkspaceDoc>(docPath);
      if (
        !current ||
        current.ownerType !== "anon" ||
        current.ownerId !== anonSessionId
      ) {
        return false;
      }
      if (current.expiresAt) {
        const expiresMs = Date.parse(current.expiresAt);
        if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
          return false;
        }
      }
      tx.set(docPath, {
        ...current,
        ownerType: "github",
        ownerId: githubUserId,
        expiresAt: null,
        updatedAt: nowIso,
      });
      return true;
    });

    if (claimed) {
      claimedIds.push(entry.id);
    }
  }

  return claimedIds;
}

/**
 * Lists all `ownerType === "github"` projects owned by `githubUserId`,
 * using equality-only Firestore filters (no composite index required).
 */
export async function listProjectsForUser(
  githubUserId: string,
): Promise<ProjectListItem[]> {
  let docs: ProjectListItem[];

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

  if (docs.length > 0) {
    const visitPaths = docs.map((p) => projectVisitDocPath(githubUserId, p.id));
    const visits = await readDocs<ProjectVisitDoc>(visitPaths);
    docs = docs.map((project, idx) =>
      visits[idx]?.lastVisitAt
        ? { ...project, lastVisitAt: visits[idx].lastVisitAt }
        : project,
    );
  }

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
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`;
  return runDocTransaction(async (tx) => {
    const existing = checkOwnedGithubProject(
      await tx.get<WorkspaceDoc>(docPath),
      projectId,
      githubUserId,
    );
    const updated: ProjectDoc = {
      ...existing,
      name,
      updatedAt: new Date().toISOString(),
    };
    tx.set(docPath, updated);
    return updated;
  });
}

/**
 * Deletes a project and its `runs`, `solutionSets`, `compiledSpecs`, and `inbox`
 * subcollections. Deletes the parent document atomically first so concurrent
 * in-flight streams abort before writing orphan subcollection docs.
 */
export async function deleteProject(
  projectId: string,
  githubUserId: string,
): Promise<void> {
  const basePath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`;
  await runDocTransaction(async (tx) => {
    checkOwnedGithubProject(
      await tx.get<WorkspaceDoc>(basePath),
      projectId,
      githubUserId,
    );
    tx.delete(basePath);
  });

  await deleteSubcollectionDocs(`${basePath}/${FIRESTORE_COLLECTIONS.RUNS}`);
  await deleteSubcollectionDocs(
    `${basePath}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}`,
  );
  await deleteSubcollectionDocs(
    `${basePath}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}`,
  );
  await deleteSubcollectionDocs(`${basePath}/${FIRESTORE_COLLECTIONS.INBOX}`);
  await deleteSubcollectionDocs(`${basePath}/${FIRESTORE_COLLECTIONS.SIGNALS}`);
  await deleteSubcollectionDocs(`${basePath}/${FIRESTORE_COLLECTIONS.ISSUES}`);
  await deleteSubcollectionDocs(
    `${basePath}/${FIRESTORE_COLLECTIONS.INGEST_CHANGELOG}`,
  );
  await deleteSubcollectionDocs(`${basePath}/${ACCOUNT_COLLECTIONS.INGEST_STATE}`);
  await deleteDoc(projectVisitDocPath(githubUserId, projectId));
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
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`;
  const normalizedName = repo.repoFullName.trim();
  const targetKey = normalizedName.toLowerCase();

  return runDocTransaction(async (tx) => {
    const existing = checkOwnedGithubProject(
      await tx.get<WorkspaceDoc>(docPath),
      projectId,
      githubUserId,
    );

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

    tx.set(docPath, updated);
    return updated;
  });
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
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${projectId}`;
  const targetKey = repoFullName.trim().toLowerCase();

  return runDocTransaction(async (tx) => {
    const existing = checkOwnedGithubProject(
      await tx.get<WorkspaceDoc>(docPath),
      projectId,
      githubUserId,
    );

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

    tx.set(docPath, updated);
    return updated;
  });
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

  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const runPath = `${wsPath}/${FIRESTORE_COLLECTIONS.RUNS}/${runDoc.id}`;

  await runDocTransaction(async (tx) => {
    const ws = await tx.get<WorkspaceDoc>(wsPath);
    if (!ws) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    tx.set(runPath, runDoc);
    tx.set(wsPath, {
      ...ws,
      latestRunId: runDoc.id,
      updatedAt: new Date().toISOString(),
    });
  });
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
  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const setPath = `${wsPath}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}/${doc.clusterFingerprint}`;
  await runDocTransaction(async (tx) => {
    const ws = await tx.get<WorkspaceDoc>(wsPath);
    if (!ws) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    tx.set(setPath, doc);
  });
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
  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const specPath = `${wsPath}/${FIRESTORE_COLLECTIONS.COMPILED_SPECS}/${doc.clusterId}`;
  await runDocTransaction(async (tx) => {
    const ws = await tx.get<WorkspaceDoc>(wsPath);
    if (!ws) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    tx.set(specPath, doc);
  });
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
  let nextActiveLens: StrategyLens | undefined;

  if (patch.activeLens && STRATEGY_LENS_ORDER.includes(patch.activeLens)) {
    nextActiveLens = patch.activeLens;
    workspaceDirty = true;
  }

  // Load signals and issues from incremental subcollections (lazily migrating legacy runs)
  if (patch.signalOverrides || patch.clusterMutations?.length) {
    await migrateLegacyRunIfNeeded(workspaceId, workspace);
    let signals = await listWorkspaceSignals(workspaceId);
    let clusters = await listWorkspaceIssues(workspaceId);
    const modifiedSignals: SignalUnit[] = [];
    const modifiedClusterIds = new Set<string>();
    const deletedClusterIds = new Set<string>();
    let constraints: ClusterConstraintsDoc | null = null;
    let constraintsDirty = false;

    const loadConstraints = async (): Promise<ClusterConstraintsDoc> => {
      if (!constraints) {
        constraints = (await getClusterConstraints(workspaceId)) ?? emptyConstraints();
      }
      return constraints;
    };

    // 1. Apply signal-level human overrides
    if (patch.signalOverrides && signals.length > 0) {
      signals = signals.map((unit) => {
        const override = patch.signalOverrides?.[unit.id];
        if (!override) return unit;

        let nextUnit: SignalUnit;
        if (Object.keys(override).length === 0) {
          nextUnit = { ...unit, userOverrides: undefined };
        } else {
          const mergedOverrides = { ...(unit.userOverrides ?? {}), ...override };
          nextUnit = {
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
        }
        modifiedSignals.push(nextUnit);
        return nextUnit;
      });
    }

    // 2. Apply cluster mutations (merge, split, update_modules)
    if (patch.clusterMutations?.length && clusters.length > 0) {
      const signalMap = new Map(signals.map((s) => [s.id, s]));
      clusters = clusters.map((c) => ({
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

          constraints = recordMergeConstraint(
            await loadConstraints(),
            source.signalIds,
            target.signalIds,
            nowIso,
          );
          constraintsDirty = true;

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
          target.provisionalEffort = computeProvisionalEffortE0(target.mappedModules);
          target.verifiedEffort = null;
          target.updatedAt = nowIso;

          clusters = clusters.filter((c) => c.id !== source.id);
          modifiedClusterIds.add(target.id);
          modifiedClusterIds.delete(source.id);
          deletedClusterIds.add(source.id);
        } else if (mutation.action === "split") {
          const source = clusters.find((c) => c.id === mutation.sourceClusterId);
          if (!source) continue;

          const toMoveSet = new Set(mutation.signalIds);
          const movedSignalIds = source.signalIds.filter((id) => toMoveSet.has(id));
          if (movedSignalIds.length === 0) continue;

          const remainingSignalIds = source.signalIds.filter((id) => !toMoveSet.has(id));
          source.signalIds = remainingSignalIds;
          source.updatedAt = nowIso;

          let targetExistingSignals: string[] | undefined;
          if (mutation.targetClusterId) {
            const target = clusters.find((c) => c.id === mutation.targetClusterId);
            if (target && target.id !== source.id) {
              targetExistingSignals = [...target.signalIds];
              target.signalIds = Array.from(
                new Set([...target.signalIds, ...movedSignalIds]),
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
              target.updatedAt = nowIso;
              modifiedClusterIds.add(target.id);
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
              derivedModules.length > 0 ? derivedModules : [...source.mappedModules];
            const { firstIssueSeq } = await allocateWorkspaceSequences(workspaceId, {
              issueCount: 1,
            });
            let newId = `CL-${String(firstIssueSeq).padStart(2, "0")}`;
            if (clusters.some((c) => c.id === newId)) {
              newId = generateNextClusterId(clusters);
            }
            const newTitle =
              mutation.newClusterTitle?.trim() || `Split from ${source.title}`;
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
              manualTitle: Boolean(mutation.newClusterTitle?.trim()),
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            modifiedClusterIds.add(newId);
            deletedClusterIds.delete(newId);
          }

          constraints = recordSplitConstraint(
            await loadConstraints(),
            movedSignalIds,
            remainingSignalIds,
            targetExistingSignals,
            nowIso,
          );
          constraintsDirty = true;

          if (source.signalIds.length === 0) {
            clusters = clusters.filter((c) => c.id !== source.id);
            modifiedClusterIds.delete(source.id);
            deletedClusterIds.add(source.id);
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
            modifiedClusterIds.add(source.id);
          }
        } else if (mutation.action === "update_modules") {
          const target = clusters.find((c) => c.id === mutation.clusterId);
          if (!target) continue;

          const cleanedModules = Array.from(
            new Set(mutation.mappedModules.map((m) => m.trim()).filter(Boolean)),
          );
          target.mappedModules = cleanedModules;
          target.manualModules = true;
          target.provisionalEffort = computeProvisionalEffortE0(cleanedModules);
          target.verifiedEffort = null;
          target.updatedAt = nowIso;
          modifiedClusterIds.add(target.id);
        }
      }
    }

    for (const sig of modifiedSignals) {
      await saveWorkspaceSignal(workspaceId, sig);
      workspaceDirty = true;
    }
    const clusterById = new Map(clusters.map((c) => [c.id, c]));
    for (const cid of modifiedClusterIds) {
      const cl = clusterById.get(cid);
      if (cl) {
        await saveWorkspaceIssue(workspaceId, cl);
        workspaceDirty = true;
      }
    }
    for (const cid of deletedClusterIds) {
      await deleteWorkspaceIssue(workspaceId, cid);
      workspaceDirty = true;
    }
    if (constraintsDirty && constraints) {
      await saveClusterConstraints(workspaceId, constraints);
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
    await updateWorkspaceFields(
      workspaceId,
      nextActiveLens ? { activeLens: nextActiveLens } : {},
    );
  }

  return getHydratedWorkspace(workspaceId, viewer);
}

// ============================================================================
// Fallback Gemini Key Rate Limiting (3/IP/hr + 25/global/day)
// ============================================================================

export function hashIpAddress(ipAddress: string): string {
  const normalized = (ipAddress || "unknown").trim().toLowerCase();
  return crypto
    .createHash("sha256")
    .update(normalized, "utf8")
    .digest("hex")
    .slice(0, 24);
}

export function evaluateBucket(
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
  const docs = await listSubcollectionDocs<InboxFeedbackItem | FeedbackItemDoc>(
    inboxCollectionPath(workspaceId),
  );
  const items = sortInboxNewestFirst(
    docs
      .filter((d) => d.data.provider !== "manual" && d.data.provider !== "csv")
      .map((d) => d.data as InboxFeedbackItem),
  );
  if (options?.unreadOnly) {
    return items.filter((item) =>
      item.status ? item.status === "pending" : item.consumedByRunId === null,
    );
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
  const existingDocs = await listSubcollectionDocs<InboxFeedbackItem | FeedbackItemDoc>(colPath);
  const existingById = new Map<string, InboxFeedbackItem | FeedbackItemDoc>(
    existingDocs.map((entry) => [entry.id, entry.data]),
  );
  const externalCount = existingDocs.filter(
    (entry) => entry.data.provider !== "manual" && entry.data.provider !== "csv",
  ).length;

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

    if (externalCount + inserted.length >= INBOX_LIMITS.MAX_ITEMS_PER_WORKSPACE) {
      throw new PayloadTooLargeError(
        `Workspace inbox limit of ${INBOX_LIMITS.MAX_ITEMS_PER_WORKSPACE} items reached. Clear or ingest existing items first.`,
      );
    }

    const sanitizedText = redactSecrets(event.text.trim());
    const scrubbed = scrubFeedbackInput({ rawText: sanitizedText });
    const dedupeKey = crypto
      .createHash("sha256")
      .update(`${event.provider}:${event.externalId.trim()}`)
      .digest("hex");

    const item: FeedbackItemDoc & { provider: FeedbackSourceProvider } = {
      id,
      workspaceId,
      provider: event.provider,
      externalId: event.externalId.trim(),
      channelName: event.channelName.trim(),
      text: sanitizedText,
      scrubbedText: scrubbed.scrubbedBuffer,
      offsetMap: scrubbed.offsetMap,
      authorId: event.authorId,
      segment: event.segment,
      sourceLabel: event.sourceLabel.trim(),
      receivedAt: new Date(nowBase + idx).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey,
      consumedByRunId: null,
    };

    await writeDoc(`${colPath}/${id}`, item);
    existingById.set(id, item);
    inserted.push(item);
  }

  if (inserted.length > 0) {
    await syncWorkspacePendingSummary(workspaceId);
  }

  return {
    inserted,
    skippedDuplicates,
    allItems: sortInboxNewestFirst(
      Array.from(existingById.values()).filter(
        (d): d is InboxFeedbackItem => d.provider !== "manual" && d.provider !== "csv",
      ),
    ),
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
  const nowIso = new Date().toISOString();
  let updated = 0;
  for (const rawId of itemIds) {
    const id = rawId.trim();
    if (!id) continue;
    const docPath = `${colPath}/${id}`;
    const existing = await readDoc<InboxFeedbackItem | FeedbackItemDoc>(docPath);
    if (!existing || existing.consumedByRunId === runId) continue;
    await writeDoc(docPath, {
      ...existing,
      consumedByRunId: runId,
      status: "processed" as FeedbackItemStatus,
      processedAt: nowIso,
    });
    updated += 1;
  }
  if (updated > 0) {
    await syncWorkspacePendingSummary(workspaceId);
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
  const existingDocs = await listSubcollectionDocs<InboxFeedbackItem | FeedbackItemDoc>(colPath);
  const externalDocs = existingDocs.filter(
    (entry) => entry.data.provider !== "manual" && entry.data.provider !== "csv",
  );
  for (const entry of externalDocs) {
    await deleteDoc(`${colPath}/${entry.id}`);
  }
  if (externalDocs.length > 0) {
    await syncWorkspacePendingSummary(workspaceId);
  }
  return externalDocs.length;
}

// ============================================================================
// Incremental Feedback Store, Signals, Issues, Migration & Since-Last-Visit
// ============================================================================

function signalsCollectionPath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.SIGNALS}`;
}

function issuesCollectionPath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.ISSUES}`;
}

function changelogCollectionPath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.INGEST_CHANGELOG}`;
}

function constraintsDocPath(workspaceId: string): string {
  return `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${ACCOUNT_COLLECTIONS.INGEST_STATE}/constraints`;
}

function projectVisitDocPath(githubUserId: string, projectId: string): string {
  return `${FIRESTORE_COLLECTIONS.USERS}/${sanitizeDocIdSegment(githubUserId)}/${FIRESTORE_COLLECTIONS.PROJECT_VISITS}/${sanitizeDocIdSegment(projectId)}`;
}

function parseSeqSuffix(id: string, prefix: "S" | "CL"): number {
  const m = (prefix === "S" ? /^S-(\d+)$/i : /^CL-(\d+)$/i).exec(id.trim());
  return m ? Number.parseInt(m[1], 10) : 0;
}

function sortBySeqId<T extends { id: string }>(items: readonly T[], prefix: "S" | "CL"): T[] {
  return [...items].sort((a, b) => {
    const na = parseSeqSuffix(a.id, prefix);
    const nb = parseSeqSuffix(b.id, prefix);
    if (na > 0 && nb > 0 && na !== nb) return na - nb;
    return a.id.localeCompare(b.id, "en");
  });
}

export function buildDefaultBackgroundStatus(
  existing?: WorkspaceBackgroundStatus | null,
  counts?: { pendingCount?: number; failedItemCount?: number },
): WorkspaceBackgroundStatus {
  return {
    state: existing?.state ?? "idle",
    pendingCount: counts?.pendingCount ?? existing?.pendingCount ?? 0,
    lastProcessedAt: existing?.lastProcessedAt ?? null,
    lastProcessedCount: existing?.lastProcessedCount ?? 0,
    failedItemCount: counts?.failedItemCount ?? existing?.failedItemCount ?? 0,
    ...(existing?.startedAt !== undefined ? { startedAt: existing.startedAt } : {}),
    ...(existing?.retryAt !== undefined ? { retryAt: existing.retryAt } : {}),
    ...(existing?.rebuildProgress !== undefined
      ? { rebuildProgress: existing.rebuildProgress }
      : {}),
    ...(existing?.lastError !== undefined ? { lastError: existing.lastError } : {}),
    ...(existing?.processingMode !== undefined
      ? { processingMode: existing.processingMode }
      : {}),
    ...(existing?.nextRunAt !== undefined ? { nextRunAt: existing.nextRunAt } : {}),
    ...(existing?.nextEligibleAt !== undefined
      ? { nextEligibleAt: existing.nextEligibleAt }
      : {}),
    ...(existing?.skipReason !== undefined ? { skipReason: existing.skipReason } : {}),
  };
}

function normalizeFeedbackItem(
  raw: InboxFeedbackItem | FeedbackItemDoc,
): FeedbackItemDoc {
  const status: FeedbackItemStatus =
    raw.status ?? (raw.consumedByRunId ? "processed" : "pending");
  const scrubbedText =
    typeof raw.scrubbedText === "string"
      ? raw.scrubbedText
      : scrubFeedbackInput({ rawText: raw.text }).scrubbedBuffer;
  const dedupeKey =
    "dedupeKey" in raw && typeof raw.dedupeKey === "string" && raw.dedupeKey
      ? raw.dedupeKey
      : crypto
          .createHash("sha256")
          .update(`${raw.provider}:${raw.externalId}`)
          .digest("hex");

  return {
    ...raw,
    scrubbedText,
    status,
    processedAt: raw.processedAt ?? null,
    dedupeKey,
  };
}

/** Lists all stored feedback items (external + manual) for a workspace, oldest first. */
export async function listFeedbackItems(
  workspaceId: string,
): Promise<FeedbackItemDoc[]> {
  const docs = await listSubcollectionDocs<InboxFeedbackItem | FeedbackItemDoc>(
    inboxCollectionPath(workspaceId),
  );
  return docs
    .map((d) => normalizeFeedbackItem(d.data))
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt, "en") || a.id.localeCompare(b.id, "en"));
}

export async function saveFeedbackItem(
  workspaceId: string,
  item: FeedbackItemDoc,
): Promise<void> {
  await writeDoc(`${inboxCollectionPath(workspaceId)}/${item.id}`, item);
}

export async function deleteFeedbackItem(
  workspaceId: string,
  itemId: string,
): Promise<void> {
  await deleteDoc(`${inboxCollectionPath(workspaceId)}/${itemId}`);
}

/**
 * Stores manual paste (`rawText`) or CSV (`rows`) feedback items as `pending`
 * without calling an LLM. Enforces the 150 KB single-submission ceiling and
 * redacts secrets prior to persistence.
 */
export async function storeManualFeedbackItems(
  workspaceId: string,
  viewer: WorkspaceViewer,
  input: StoreFeedbackRequest,
): Promise<StoreFeedbackResponse> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);
  if (workspace.ownerType === "demo") {
    throw new WorkspaceForbiddenError("The demo project is read-only.");
  }

  const defaultLabel = input.sourceLabel?.trim() || (input.rows?.length ? "CSV Upload" : "Manual Paste");
  const isCsv = Array.isArray(input.rows) && input.rows.length > 0;

  let rawBytes = 0;
  interface PendingCandidate {
    text: string;
    authorId: string | null;
    segment: "enterprise" | "default";
    sourceLabel: string;
    provider: "manual" | "csv";
    channelName: string;
  }
  const candidates: PendingCandidate[] = [];

  if (isCsv && input.rows) {
    const formatted = formatStructuredRows(input.rows, defaultLabel);
    rawBytes = Buffer.byteLength(formatted, "utf8");
    if (rawBytes > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES) {
      throw new PayloadTooLargeError(
        `Feedback submission exceeds the 150 KB (${STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES} bytes) limit.`,
      );
    }
    for (const row of input.rows) {
      const trimmed = row.text?.trim() ?? "";
      if (!trimmed) continue;
      candidates.push({
        text: trimmed,
        authorId: row.authorId?.trim() || null,
        segment: row.segment === "enterprise" ? "enterprise" : "default",
        sourceLabel: row.sourceLabel?.trim() || defaultLabel,
        provider: "csv",
        channelName: "CSV Upload",
      });
    }
  } else {
    const rawText = input.rawText ?? "";
    rawBytes = Buffer.byteLength(rawText, "utf8");
    if (rawBytes > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES) {
      throw new PayloadTooLargeError(
        `Feedback paste exceeds the 150 KB (${STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES} bytes) limit.`,
      );
    }
    const blocks = splitFeedbackItems(rawText);
    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      candidates.push({
        text: trimmed,
        authorId: null,
        segment: "default",
        sourceLabel: defaultLabel,
        provider: "manual",
        channelName: "Manual Paste",
      });
    }
  }

  const colPath = inboxCollectionPath(workspaceId);
  const existingDocs = await listSubcollectionDocs<InboxFeedbackItem | FeedbackItemDoc>(colPath);
  const existingIds = new Set(existingDocs.map((d) => d.id));
  const seenInBatch = new Set<string>();

  let added = 0;
  let duplicates = 0;
  const nowBase = Date.now();

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const redactedText = redactSecrets(c.text);
    const dedupeKey = crypto
      .createHash("sha256")
      .update(`${c.provider}:${redactedText}`)
      .digest("hex");
    const id = dedupeKey.slice(0, 24);

    if (existingIds.has(id) || seenInBatch.has(id)) {
      duplicates++;
      continue;
    }

    if (existingIds.size + added >= INGEST_BATCH_LIMITS.MAX_STORED_ITEMS_PER_WORKSPACE) {
      throw new PayloadTooLargeError(
        `Project feedback store limit of ${INGEST_BATCH_LIMITS.MAX_STORED_ITEMS_PER_WORKSPACE} items reached.`,
      );
    }

    const scrubbed = scrubFeedbackInput({ rawText: redactedText });
    const item: FeedbackItemDoc = {
      id,
      workspaceId,
      provider: c.provider,
      externalId: id,
      channelName: c.channelName,
      text: redactedText,
      scrubbedText: scrubbed.scrubbedBuffer,
      offsetMap: scrubbed.offsetMap,
      authorId: c.authorId,
      segment: c.segment,
      sourceLabel: c.sourceLabel,
      receivedAt: new Date(nowBase + i).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey,
      consumedByRunId: null,
    };

    await writeDoc(`${colPath}/${id}`, item);
    seenInBatch.add(id);
    added++;
  }

  const summary = await syncWorkspacePendingSummary(workspaceId);
  return { added, duplicates, pendingCount: summary.pendingCount };
}

/** Recomputes pending/failed counts on the workspace doc from `inbox/`. */
export async function syncWorkspacePendingSummary(
  workspaceId: string,
): Promise<{ pendingCount: number; failedItemCount: number; storedCount: number; oldestPendingAt: string | null }> {
  const items = await listFeedbackItems(workspaceId);
  let pendingCount = 0;
  let failedItemCount = 0;
  let storedCount = 0;
  let oldestPendingAt: string | null = null;

  for (const item of items) {
    if (item.status === "pending") {
      pendingCount++;
      if (!oldestPendingAt || item.receivedAt < oldestPendingAt) {
        oldestPendingAt = item.receivedAt;
      }
    }
    if (item.status === "quarantined") failedItemCount++;
    if (item.status !== "dropped") storedCount++;
  }

  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  await runDocTransaction(async (tx) => {
    const raw = await tx.get<WorkspaceDoc>(wsPath);
    if (!raw) return;
    const bg = buildDefaultBackgroundStatus(raw.background, {
      pendingCount,
      failedItemCount,
    });
    tx.set(wsPath, {
      ...raw,
      hasPendingFeedback: pendingCount > 0,
      oldestPendingAt,
      background: bg,
      updatedAt: new Date().toISOString(),
    });
  });

  return { pendingCount, failedItemCount, storedCount, oldestPendingAt };
}

/** Transactionally patches `workspace.background` (and optional pending flags). */
export async function updateWorkspaceBackground(
  workspaceId: string,
  patch: Partial<WorkspaceBackgroundStatus>,
  extra?: { hasPendingFeedback?: boolean; oldestPendingAt?: string | null },
): Promise<void> {
  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  await runDocTransaction(async (tx) => {
    const raw = await tx.get<WorkspaceDoc>(wsPath);
    if (!raw) return;
    const current = buildDefaultBackgroundStatus(raw.background);
    tx.set(wsPath, {
      ...raw,
      ...(extra ?? {}),
      background: { ...current, ...patch },
      updatedAt: new Date().toISOString(),
    });
  });
}

/**
 * A newly available background model (saved key or Pro plan) makes the owner's projects
 * processable again: un-pause those paused for `pausedCode` and clear the tick's "no model" backoff.
 */
export async function resumeProjectsForNewModel(
  githubUserId: string,
  pausedCode: "KEY_INVALID",
): Promise<void> {
  const projects = await listProjectsForUser(githubUserId);
  await Promise.all(
    projects.map((p) => {
      const bg = p.background;
      if (bg?.state === "paused" && bg.lastError?.code === pausedCode) {
        return updateWorkspaceBackground(p.id, { state: "idle", lastError: null, retryAt: null, nextEligibleAt: null, skipReason: null });
      }
      if (bg?.skipReason === "no_model" || bg?.skipReason === "plan_required") {
        return updateWorkspaceBackground(p.id, { nextEligibleAt: null, skipReason: null });
      }
      return undefined;
    }),
  );
}

/**
 * Atomically allocates contiguous monotonic sequence numbers for signal IDs
 * (`S-XX`) and/or issue IDs (`CL-XX`) on `workspaces/{workspaceId}`.
 */
export async function allocateWorkspaceSequences(
  workspaceId: string,
  counts: { signalCount?: number; issueCount?: number },
): Promise<{ firstSignalSeq: number; firstIssueSeq: number }> {
  const signalCount = Math.max(0, Math.floor(counts.signalCount ?? 0));
  const issueCount = Math.max(0, Math.floor(counts.issueCount ?? 0));
  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;

  return runDocTransaction(async (tx) => {
    const ws = await tx.get<WorkspaceDoc>(wsPath);
    if (!ws) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    const firstSignalSeq = Math.max(1, ws.nextSignalSeq ?? 1);
    const firstIssueSeq = Math.max(1, ws.nextIssueSeq ?? 1);
    tx.set(wsPath, {
      ...ws,
      nextSignalSeq: firstSignalSeq + signalCount,
      nextIssueSeq: firstIssueSeq + issueCount,
      updatedAt: new Date().toISOString(),
    });
    return { firstSignalSeq, firstIssueSeq };
  });
}

export async function listWorkspaceSignals(
  workspaceId: string,
): Promise<SignalUnit[]> {
  const docs = await listSubcollectionDocs<SignalUnit>(signalsCollectionPath(workspaceId));
  return sortBySeqId(docs.map((d) => d.data), "S");
}

export async function saveWorkspaceSignal(
  workspaceId: string,
  signal: SignalUnit,
): Promise<void> {
  await writeDoc(`${signalsCollectionPath(workspaceId)}/${signal.id}`, signal);
}

export async function deleteWorkspaceSignal(
  workspaceId: string,
  signalId: string,
): Promise<void> {
  await deleteDoc(`${signalsCollectionPath(workspaceId)}/${signalId}`);
}

export async function listWorkspaceIssues(
  workspaceId: string,
): Promise<OpportunityCluster[]> {
  const docs = await listSubcollectionDocs<OpportunityCluster>(
    issuesCollectionPath(workspaceId),
  );
  return sortBySeqId(docs.map((d) => d.data), "CL");
}

export async function saveWorkspaceIssue(
  workspaceId: string,
  issue: OpportunityCluster,
): Promise<void> {
  await writeDoc(`${issuesCollectionPath(workspaceId)}/${issue.id}`, issue);
}

export async function deleteWorkspaceIssue(
  workspaceId: string,
  issueId: string,
): Promise<void> {
  await deleteDoc(`${issuesCollectionPath(workspaceId)}/${issueId}`);
}

/** Deletes cached `solutionSets` whose fingerprint is not in `validFingerprints`. */
export async function deleteStaleSolutionSets(
  workspaceId: string,
  validFingerprints: ReadonlySet<string>,
): Promise<number> {
  const colPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}`;
  const docs = await listSubcollectionDocs<SolutionSetDoc>(colPath);
  let deleted = 0;
  for (const entry of docs) {
    const fp = entry.data.clusterFingerprint || entry.id;
    if (!validFingerprints.has(fp)) {
      await deleteDoc(`${colPath}/${entry.id}`);
      deleted++;
    }
  }
  return deleted;
}

/** Deletes cached `solutionSets` belonging to any cluster ID in `clusterIds`. */
export async function deleteSolutionSetsForClusters(
  workspaceId: string,
  clusterIds: ReadonlySet<string>,
): Promise<number> {
  if (clusterIds.size === 0) return 0;
  const colPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.SOLUTION_SETS}`;
  const docs = await listSubcollectionDocs<SolutionSetDoc>(colPath);
  let deleted = 0;
  for (const entry of docs) {
    if (clusterIds.has(entry.data.clusterId)) {
      await deleteDoc(`${colPath}/${entry.id}`);
      deleted++;
    }
  }
  return deleted;
}

export async function getClusterConstraints(
  workspaceId: string,
): Promise<ClusterConstraintsDoc | null> {
  return readDoc<ClusterConstraintsDoc>(constraintsDocPath(workspaceId));
}

export async function saveClusterConstraints(
  workspaceId: string,
  doc: ClusterConstraintsDoc,
): Promise<void> {
  await writeDoc(constraintsDocPath(workspaceId), doc);
}

export async function listIngestChangeLog(
  workspaceId: string,
): Promise<IngestChangeLogDoc[]> {
  const docs = await listSubcollectionDocs<IngestChangeLogDoc>(
    changelogCollectionPath(workspaceId),
  );
  return docs
    .map((d) => d.data)
    .sort((a, b) => a.at.localeCompare(b.at, "en") || a.id.localeCompare(b.id, "en"));
}

export async function appendIngestChangeLog(
  workspaceId: string,
  entry: IngestChangeLogDoc,
): Promise<void> {
  const colPath = changelogCollectionPath(workspaceId);
  await writeDoc(`${colPath}/${entry.id}`, entry);

  const all = await listSubcollectionDocs<IngestChangeLogDoc>(colPath);
  if (all.length > INGEST_BATCH_LIMITS.MAX_CHANGE_LOG_ENTRIES) {
    all.sort((a, b) => a.data.at.localeCompare(b.data.at, "en"));
    const excess = all.length - INGEST_BATCH_LIMITS.MAX_CHANGE_LOG_ENTRIES;
    for (let i = 0; i < excess; i++) {
      await deleteDoc(`${colPath}/${all[i].id}`);
    }
  }
}

export async function getProjectVisit(
  githubUserId: string,
  projectId: string,
): Promise<ProjectVisitDoc | null> {
  return readDoc<ProjectVisitDoc>(projectVisitDocPath(githubUserId, projectId));
}

/** Baseline the since-last-visit summary is computed from: the frozen one if set, else `lastVisitAt`. */
function visitSummaryBaseline(visit: ProjectVisitDoc): {
  since: string;
  ranksAtLastVisit?: Record<string, number>;
} {
  return visit.summarySince
    ? { since: visit.summarySince, ranksAtLastVisit: visit.summaryRanks }
    : { since: visit.lastVisitAt, ranksAtLastVisit: visit.ranksAtLastVisit };
}

/**
 * Records a user opening or dismissing a project's since-last-visit banner.
 * Applies the 30-minute grace window (`SINCE_LAST_VISIT_GRACE_MIN`) unless
 * `dismiss: true` is passed. A fresh open advances `lastVisitAt` but freezes the summary's
 * baseline (`summarySince`) so refreshes and polls keep showing it until dismiss or the next fresh open.
 */
export async function recordProjectVisit(
  workspaceId: string,
  viewer: WorkspaceViewer,
  opts?: { dismiss?: boolean; nowMs?: number },
): Promise<RecordVisitResponse> {
  const workspace = await getWorkspaceWithAccessCheck(workspaceId, viewer);
  if (workspace.ownerType === "demo") {
    throw new WorkspaceForbiddenError("The demo project is read-only.");
  }

  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!viewer.githubUserId) {
    return { lastVisitAt: nowIso, advanced: false, sinceLastVisit: null };
  }

  await migrateLegacyRunIfNeeded(workspaceId, workspace);
  const [issues, signals, changelog] = await Promise.all([
    listWorkspaceIssues(workspaceId),
    listWorkspaceSignals(workspaceId),
    listIngestChangeLog(workspaceId),
  ]);
  const currentRanks = computeRankMap(issues, signals);
  const visitPath = projectVisitDocPath(viewer.githubUserId, workspaceId);
  const graceMs = SINCE_LAST_VISIT_GRACE_MIN * 60_000;

  return runDocTransaction(async (tx) => {
    const existing = await tx.get<ProjectVisitDoc>(visitPath);

    // First visit ever: establish baseline with no banner.
    if (!existing) {
      tx.set<ProjectVisitDoc>(visitPath, {
        projectId: workspaceId,
        lastVisitAt: nowIso,
        lastOpenedAt: nowIso,
        ranksAtLastVisit: currentRanks,
        updatedAt: nowIso,
      });
      return { lastVisitAt: nowIso, advanced: true, sinceLastVisit: null };
    }

    if (opts?.dismiss) {
      tx.set<ProjectVisitDoc>(visitPath, {
        projectId: workspaceId,
        lastVisitAt: nowIso,
        lastOpenedAt: nowIso,
        ranksAtLastVisit: currentRanks,
        updatedAt: nowIso,
      });
      return { lastVisitAt: nowIso, advanced: true, sinceLastVisit: null };
    }

    const lastOpenedMs = Date.parse(existing.lastOpenedAt || existing.lastVisitAt);
    const shouldAdvance = !Number.isFinite(lastOpenedMs) || nowMs - lastOpenedMs > graceMs;

    // A fresh open starts a new summary from `lastVisitAt`; within grace the frozen one is kept.
    const baseline = shouldAdvance
      ? { since: existing.lastVisitAt, ranksAtLastVisit: existing.ranksAtLastVisit }
      : visitSummaryBaseline(existing);
    const summary = computeSinceLastVisit({
      ...baseline,
      changelog,
      currentIssues: issues,
      currentSignals: signals,
    });

    if (shouldAdvance) {
      tx.set<ProjectVisitDoc>(visitPath, {
        projectId: workspaceId,
        lastVisitAt: nowIso,
        lastOpenedAt: nowIso,
        ranksAtLastVisit: currentRanks,
        ...(summary
          ? {
              summarySince: baseline.since,
              ...(baseline.ranksAtLastVisit ? { summaryRanks: baseline.ranksAtLastVisit } : {}),
            }
          : {}),
        updatedAt: nowIso,
      });
      return { lastVisitAt: nowIso, advanced: true, sinceLastVisit: summary };
    }

    tx.set<ProjectVisitDoc>(visitPath, {
      ...existing,
      lastOpenedAt: nowIso,
      updatedAt: nowIso,
    });
    return { lastVisitAt: existing.lastVisitAt, advanced: false, sinceLastVisit: summary };
  });
}

async function readLegacyLatestRun(
  workspaceId: string,
  latestRunId?: string | null,
): Promise<SignalRunDoc | null> {
  if (latestRunId) {
    const direct = await readDoc<SignalRunDoc>(
      `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}/${latestRunId}`,
    );
    if (direct) return direct;
  }
  const runs = await listSubcollectionDocs<SignalRunDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.RUNS}`,
  );
  if (runs.length === 0) return null;
  runs.sort((a, b) => (b.data.createdAt || "").localeCompare(a.data.createdAt || ""));
  return runs[0].data;
}

/**
 * Idempotently migrates a legacy workspace's `latestRun` signals and clusters
 * into `workspaces/{id}/signals` and `workspaces/{id}/issues` once.
 */
export async function migrateLegacyRunIfNeeded(
  workspaceId: string,
  preloaded?: WorkspaceDoc,
): Promise<WorkspaceDoc> {
  const wsPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const rawWs = preloaded ?? (await readDoc<WorkspaceDoc>(wsPath));
  if (!rawWs) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  const ws = normalizeWorkspaceDoc(rawWs);
  if (ws.ownerType === "demo" || ws.migratedToIncrementalAt) {
    return ws;
  }

  const [existingSignals, existingIssues] = await Promise.all([
    listSubcollectionDocs<SignalUnit>(signalsCollectionPath(workspaceId)),
    listSubcollectionDocs<OpportunityCluster>(issuesCollectionPath(workspaceId)),
  ]);

  if (existingSignals.length > 0 || existingIssues.length > 0) {
    const maxSig = existingSignals.reduce(
      (m, e) => Math.max(m, parseSeqSuffix(e.data.id || e.id, "S")),
      0,
    );
    const maxIss = existingIssues.reduce(
      (m, e) => Math.max(m, parseSeqSuffix(e.data.id || e.id, "CL")),
      0,
    );
    return runDocTransaction(async (tx) => {
      const cur = await tx.get<WorkspaceDoc>(wsPath);
      if (!cur) return ws;
      if (cur.migratedToIncrementalAt) return normalizeWorkspaceDoc(cur);
      const updated: WorkspaceDoc = {
        ...normalizeWorkspaceDoc(cur),
        nextSignalSeq: Math.max(cur.nextSignalSeq ?? 1, maxSig + 1),
        nextIssueSeq: Math.max(cur.nextIssueSeq ?? 1, maxIss + 1),
        migratedToIncrementalAt: new Date().toISOString(),
      };
      tx.set(wsPath, updated);
      return updated;
    });
  }

  const legacyRun = await readLegacyLatestRun(workspaceId, ws.latestRunId);
  if (!legacyRun) {
    return ws;
  }

  const nowIso = new Date().toISOString();
  const fitsInTransaction =
    legacyRun.signalUnits.length + legacyRun.clusters.length <= 450;
  const sigCol = signalsCollectionPath(workspaceId);
  const issCol = issuesCollectionPath(workspaceId);

  const claimed = await runDocTransaction(async (tx) => {
    const cur = await tx.get<WorkspaceDoc>(wsPath);
    if (!cur) return null;
    if (cur.migratedToIncrementalAt) return null;

    let maxSig = 0;
    for (const s of legacyRun.signalUnits) {
      maxSig = Math.max(maxSig, parseSeqSuffix(s.id, "S"));
    }
    let maxIss = 0;
    for (const c of legacyRun.clusters) {
      maxIss = Math.max(maxIss, parseSeqSuffix(c.id, "CL"));
    }

    const updated: WorkspaceDoc = {
      ...normalizeWorkspaceDoc(cur),
      nextSignalSeq: Math.max(cur.nextSignalSeq ?? 1, maxSig + 1),
      nextIssueSeq: Math.max(cur.nextIssueSeq ?? 1, maxIss + 1),
      migratedToIncrementalAt: nowIso,
    };
    if (fitsInTransaction) {
      for (const sig of legacyRun.signalUnits) {
        tx.set(`${sigCol}/${sig.id}`, {
          ...sig,
          createdAt: sig.createdAt ?? legacyRun.createdAt,
        });
      }
      for (const cl of legacyRun.clusters) {
        tx.set(`${issCol}/${cl.id}`, {
          ...cl,
          createdAt: cl.createdAt ?? legacyRun.createdAt,
          updatedAt: cl.updatedAt ?? legacyRun.createdAt,
        });
      }
    }
    tx.set(wsPath, updated);
    return updated;
  });

  if (!claimed) {
    const refreshed = await readDoc<WorkspaceDoc>(wsPath);
    return refreshed ? normalizeWorkspaceDoc(refreshed) : ws;
  }

  if (!fitsInTransaction) {
    for (const sig of legacyRun.signalUnits) {
      await saveWorkspaceSignal(workspaceId, {
        ...sig,
        createdAt: sig.createdAt ?? legacyRun.createdAt,
      });
    }
    for (const cl of legacyRun.clusters) {
      await saveWorkspaceIssue(workspaceId, {
        ...cl,
        createdAt: cl.createdAt ?? legacyRun.createdAt,
        updatedAt: cl.updatedAt ?? legacyRun.createdAt,
      });
    }
  }

  return claimed;
}

/**
 * Assembles a backward-compatible `SignalRunDoc` view from the incremental
 * `signals/`, `issues/`, and `inbox/` subcollections.
 */
export async function buildAssembledSignalRun(
  workspaceId: string,
  workspace: WorkspaceDoc,
  opts?: {
    items?: FeedbackItemDoc[];
    legacyRun?: SignalRunDoc | null;
    signals?: SignalUnit[];
    issues?: OpportunityCluster[];
  },
): Promise<{
  run: SignalRunDoc | null;
  signals: SignalUnit[];
  issues: OpportunityCluster[];
}> {
  const [signals, issues, items] = await Promise.all([
    opts?.signals ? Promise.resolve(opts.signals) : listWorkspaceSignals(workspaceId),
    opts?.issues ? Promise.resolve(opts.issues) : listWorkspaceIssues(workspaceId),
    opts?.items ? Promise.resolve(opts.items) : listFeedbackItems(workspaceId),
  ]);

  const legacyRun =
    opts?.legacyRun !== undefined
      ? opts.legacyRun
      : await readLegacyLatestRun(workspaceId, workspace.latestRunId);

  if (signals.length === 0 && issues.length === 0) {
    if (legacyRun && items.length === 0 && !workspace.migratedToIncrementalAt) {
      return { run: legacyRun, signals: [], issues: [] };
    }
    return { run: null, signals, issues };
  }

  const activeItems = items.filter(
    (item) => item.status === "processed" || item.status === "quarantined",
  );
  const rawCombined =
    activeItems.length > 0
      ? activeItems.map((i) => i.text).join("\n\n")
      : (legacyRun?.rawInputTruncated ?? "");
  const scrubbedCombined =
    activeItems.length > 0
      ? activeItems.map((i) => i.scrubbedText).join("\n\n")
      : (legacyRun?.scrubbedBuffer ?? "");

  const truncateUtf8 = (text: string, maxBytes: number): string => {
    if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
    return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  };

  const rawInputTruncated = truncateUtf8(rawCombined, STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES);
  const scrubbedBuffer = truncateUtf8(scrubbedCombined, STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES);
  const offsetMap =
    activeItems.length === 1 && activeItems[0].offsetMap
      ? activeItems[0].offsetMap
      : (activeItems.length === 0 ? (legacyRun?.offsetMap ?? []) : []);

  const authorDedupVerified = signals.some(
    (s) => typeof s.authorId === "string" && s.authorId.trim().length > 0,
  );

  const itemStartById = new Map<string, number>();
  let cursor = 0;
  for (let i = 0; i < activeItems.length; i++) {
    itemStartById.set(activeItems[i].id, cursor);
    cursor += activeItems[i].scrubbedText.length + (i < activeItems.length - 1 ? 2 : 0);
  }
  const assembledSignals = sortBySeqId(signals, "S").map((s) => {
    if (s.verified && s.feedbackItemId && s.sourceOffset[0] >= 0) {
      const base = itemStartById.get(s.feedbackItemId);
      if (base !== undefined) {
        const start = base + s.sourceOffset[0];
        const end = base + s.sourceOffset[1];
        return {
          ...s,
          sourceOffset: (end <= scrubbedBuffer.length ? [start, end] : [-1, -1]) as [
            number,
            number,
          ],
        };
      }
    }
    return s;
  });

  const run: SignalRunDoc = {
    id: workspace.latestRunId || `inc_${workspaceId.slice(-8)}`,
    scrubbedInputHash: sha256HexSync(scrubbedBuffer),
    extractorVersion: legacyRun?.extractorVersion ?? "v1",
    ...(legacyRun?.repoContextFingerprint
      ? { repoContextFingerprint: legacyRun.repoContextFingerprint }
      : {}),
    rawInputTruncated,
    scrubbedBuffer,
    offsetMap,
    authorDedupVerified,
    signalUnits: assembledSignals,
    clusters: sortBySeqId(issues, "CL"),
    createdAt: workspace.background?.lastProcessedAt ?? workspace.updatedAt,
  };

  return { run, signals, issues };
}

/**
 * Loads a workspace and its indexed repo graphs for internal pipeline execution
 * (background or interactive), applying tenant snapshot checks against the workspace owner.
 */
export async function loadWorkspaceContextForPipeline(
  workspaceId: string,
): Promise<{
  workspace: WorkspaceDoc;
  repoGraph: RepoGraph | null;
  repoGraphsByRepo: Record<string, RepoGraph>;
} | null> {
  const rawDoc = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`,
  );
  if (!rawDoc) return null;
  const workspace = normalizeWorkspaceDoc(rawDoc);
  if (workspace.ownerType === "demo") return null;
  if (workspace.expiresAt && Date.parse(workspace.expiresAt) < Date.now()) {
    return null;
  }

  const viewer: WorkspaceViewer =
    workspace.ownerType === "github"
      ? { githubUserId: workspace.ownerId }
      : { anonSessionId: workspace.ownerId };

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
    (workspace.repoFullName ? repoGraphsByRepo[workspace.repoFullName] : undefined) ??
    Object.values(repoGraphsByRepo)[0] ??
    null;

  if (workspace.repoSnapshotPath && !checkedPaths.has(workspace.repoSnapshotPath)) {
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

  return { workspace, repoGraph, repoGraphsByRepo };
}

function workspaceHasIndexedRepo(ws: WorkspaceDoc): boolean {
  return Boolean(ws.repoSnapshotPath || ws.repos.some((r) => Boolean(r.repoSnapshotPath)));
}

/**
 * Queries GitHub-owned workspaces with pending feedback using equality-only filters
 * (no Firestore composite index required), drops those still within tick backoff
 * (auto-recovering `repo_not_indexed` once a snapshot is attached), and sorts
 * oldest-pending-first in memory.
 */
export async function listWorkspacesWithPendingFeedbackFromDb(
  limit: number,
  nowMs: number = Date.now(),
): Promise<Array<{ workspaceId: string; ownerGithubUserId: string; hasIndexedRepo: boolean }>> {
  const cap = Math.max(0, Math.floor(limit));
  if (cap === 0) return [];

  let docs: WorkspaceDoc[];
  if (shouldUseMemoryStore()) {
    const all = await listSubcollectionDocs<WorkspaceDoc>(
      FIRESTORE_COLLECTIONS.WORKSPACES,
    );
    docs = all
      .map((entry) => normalizeWorkspaceDoc(entry.data))
      .filter((ws) => ws.ownerType === "github" && ws.hasPendingFeedback === true);
  } else {
    const snap = await getFirestoreClient()
      .collection(FIRESTORE_COLLECTIONS.WORKSPACES)
      .where("ownerType", "==", "github")
      .where("hasPendingFeedback", "==", true)
      .get();
    docs = snap.docs.map((d) => normalizeWorkspaceDoc(d.data() as WorkspaceDoc));
  }

  docs = docs.filter((ws) => {
    const nextEligibleAt = ws.background?.nextEligibleAt;
    if (!nextEligibleAt) return true;
    const eligibleMs = Date.parse(nextEligibleAt);
    if (!Number.isFinite(eligibleMs) || eligibleMs <= nowMs) return true;
    return ws.background?.skipReason === "repo_not_indexed" && workspaceHasIndexedRepo(ws);
  });

  docs.sort((a, b) => {
    const ta = a.oldestPendingAt || "9999-12-31T23:59:59.999Z";
    const tb = b.oldestPendingAt || "9999-12-31T23:59:59.999Z";
    return ta.localeCompare(tb, "en") || a.id.localeCompare(b.id, "en");
  });

  return docs.slice(0, cap).map((ws) => ({
    workspaceId: ws.id,
    ownerGithubUserId: ws.ownerId,
    hasIndexedRepo: workspaceHasIndexedRepo(ws),
  }));
}

/**
 * Condensed read-only project overview for `GET /api/projects/overview`.
 * Reuses `getHydratedWorkspace` and the pure deterministic engine without
 * recording a visit or returning feedback text, repo graphs, or source.
 */
export async function getProjectOverview(
  projectId: string,
  githubUserId: string,
): Promise<ProjectOverview> {
  const hydrated = await getHydratedWorkspace(projectId, { githubUserId });
  const effectiveSignals = (hydrated.latestRun?.signalUnits ?? []).map(getEffectiveSignal);
  const activeSignalIds = new Set(
    effectiveSignals.filter((s) => s.verified && !s.excluded).map((s) => s.id),
  );
  const dedupResult = deduplicateSignals(effectiveSignals);
  const signalsById = new Map(effectiveSignals.map((s) => [s.id, s]));
  const clusters = hydrated.latestRun?.clusters ?? [];
  const ranked = rankClusters(clusters, dedupResult.signals, "balanced");

  const clustersById = new Map(clusters.map((c) => [c.id, c]));
  const rankedById = new Map(ranked.map((r) => [r.clusterId, r]));

  const toOverviewIssue = (
    clusterId: string,
    change?: ProjectOverviewIssue["change"],
  ): ProjectOverviewIssue | null => {
    const cluster = clustersById.get(clusterId);
    const scored = rankedById.get(clusterId);
    if (!cluster || !scored) return null;
    const issueSignalCount = cluster.signalIds.filter((id) => activeSignalIds.has(id)).length;
    return {
      id: cluster.id,
      title: cluster.title,
      priorityScore: scored.priorityScore,
      rank: scored.rank,
      signalCount: issueSignalCount,
      dominantType: dominantSignalType(cluster.signalIds, signalsById),
      ...(change ? { change } : {}),
    };
  };

  const topIssues = ranked
    .slice(0, 3)
    .map((entry) => toOverviewIssue(entry.clusterId))
    .filter((issue): issue is ProjectOverviewIssue => issue !== null);

  let sinceLastVisit: ProjectOverview["sinceLastVisit"] = null;
  const slv = hydrated.sinceLastVisit;
  if (
    slv &&
    (slv.newSignals > 0 ||
      slv.newIssueIds.length > 0 ||
      slv.movedIssues.length > 0 ||
      slv.grownIssues.length > 0)
  ) {
    const changedIssues: ProjectOverviewIssue[] = [];
    const seenIds = new Set<string>();
    const pushChanged = (id: string, change: NonNullable<ProjectOverviewIssue["change"]>) => {
      if (changedIssues.length >= 3 || seenIds.has(id)) return;
      const issue = toOverviewIssue(id, change);
      if (!issue) return;
      seenIds.add(id);
      changedIssues.push(issue);
    };

    for (const id of slv.newIssueIds) {
      pushChanged(id, { kind: "new" });
    }
    for (const moved of slv.movedIssues) {
      if (moved.toRank < moved.fromRank) {
        pushChanged(moved.id, { kind: "moved", fromRank: moved.fromRank, toRank: moved.toRank });
      }
    }
    for (const grown of slv.grownIssues) {
      pushChanged(grown.id, { kind: "grew", addedSignals: grown.addedSignals });
    }

    sinceLastVisit = {
      since: slv.since,
      newSignals: slv.newSignals,
      newIssueCount: slv.newIssueIds.length,
      movedCount: slv.movedIssues.length,
      grownCount: slv.grownIssues.length,
      changedIssues,
    };
  }

  const isDemo = hydrated.workspace.ownerType === "demo";
  const changelog = isDemo ? [] : await listIngestChangeLog(projectId);
  const activity = buildActivitySeries(changelog, new Date());
  const signalMix = isDemo
    ? { churn_risk: 0, blocker: 0, workflow_friction: 0, feature_request: 0, enterprise: 0 }
    : buildSignalMix(dedupResult.signals);
  const recentEvents = buildRecentEvents(changelog);

  return {
    projectId,
    issueCount: clusters.length,
    signalCount: activeSignalIds.size,
    accountCount: dedupResult.uniqueAccountCount,
    pendingCount: hydrated.pendingCount,
    storedCount: hydrated.storedCount,
    background: hydrated.background,
    topIssues,
    sinceLastVisit,
    activity,
    signalMix,
    recentEvents,
  };
}
