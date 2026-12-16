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
  INDEXER_VERSION,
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
  HydratedWorkspacePayload,
  OpportunityCluster,
  OwnerType,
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
  workspace: WorkspaceDoc,
  viewer: WorkspaceViewer,
): Promise<RepoSnapshotDoc | null> {
  if (snapshotPath.includes("..")) {
    throw new TenantIsolationError(
      "Invalid repository snapshot path detected.",
    );
  }

  if (workspace.repoSource === "oauth") {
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
  } else if (workspace.repoSource === "public") {
    const publicPrefix = `${FIRESTORE_COLLECTIONS.PUBLIC_REPO_SNAPSHOTS}/`;
    if (!snapshotPath.startsWith(publicPrefix)) {
      throw new TenantIsolationError(
        "Public workspace cannot read non-public repository snapshots.",
      );
    }
  } else if (workspace.repoSource === "local") {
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
  repoSource: RepoSource;
  repoFullName: string;
  repoSnapshotPath?: string | null;
  activeLens?: StrategyLens;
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

  const doc: WorkspaceDoc = {
    id,
    ownerType: params.ownerType,
    ownerId: params.ownerId,
    repoSource: params.repoSource,
    repoFullName: params.repoFullName,
    repoSnapshotPath: params.repoSnapshotPath ?? null,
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
      "repoSnapshotPath" | "activeLens" | "latestRunId" | "repoFullName"
    >
  >,
): Promise<WorkspaceDoc> {
  const docPath = `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`;
  const existing = await readDoc<WorkspaceDoc>(docPath);
  if (!existing) {
    throw new WorkspaceNotFoundError(workspaceId);
  }

  const updated: WorkspaceDoc = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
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
  const doc = await readDoc<WorkspaceDoc>(
    `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}`,
  );
  if (!doc) {
    throw new WorkspaceNotFoundError(workspaceId);
  }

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

  let repoGraph: RepoGraph | null = null;
  if (workspace.repoSnapshotPath) {
    const snap = await readRepoSnapshotWithTenantCheck(
      workspace.repoSnapshotPath,
      workspace,
      viewer,
    );
    repoGraph = snap?.repoGraph ?? null;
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
    latestRun,
    solutionSetsByClusterId,
    compiledSpecsByClusterId,
  };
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
 */
export function computeClusterFingerprint(params: {
  repoSnapshotPath: string;
  signalIds: string[];
  mappedModules: string[];
  solverVersion?: string;
}): string {
  const canonical = JSON.stringify({
    repoSnapshotPath: params.repoSnapshotPath,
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

  const touchesSchemaOrDb = uniqueModules.some((p) =>
    SCHEMA_DB_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const touchesAuthOrBilling = uniqueModules.some((p) =>
    AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const hasFrontend = uniqueModules.some((p) =>
    FRONTEND_PATH_PATTERNS.some((re) => re.test(p)),
  );
  const hasBackend = uniqueModules.some((p) =>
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
