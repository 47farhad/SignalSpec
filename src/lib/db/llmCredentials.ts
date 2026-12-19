/**
 * SignalSpec — Account-Level Model Credentials (opt-in saved BYOK key + Vertex entitlement)
 *
 * `users/{githubUserId}/llmCredentials/default` holds the key ONLY as AES-256-GCM ciphertext
 * (see `encryptApiKeyAtRest`). Plaintext never leaves this module except to the background
 * model resolver; metadata returned to callers never includes ciphertext or plaintext.
 */

import { createHash } from "node:crypto";
import {
  ACCOUNT_COLLECTIONS,
  FIRESTORE_COLLECTIONS,
} from "@/lib/constants";
import {
  deleteDoc,
  readDoc,
  resumeProjectsForNewModel,
  runDocTransaction,
  TenantIsolationError,
  writeDoc,
} from "@/lib/db/firestore";
import {
  decryptApiKeyAtRest,
  encryptApiKeyAtRest,
  redactSecrets,
} from "@/lib/security/crypto";
import type {
  LLMCredentialDoc,
  LLMCredentialMetadata,
  SavedLLMProviderId,
  VertexEntitlementPayload,
} from "@/types/signalspec";

const MAX_ERROR_LENGTH = 300;

function userDocPath(githubUserId: string, collection: string, docId: string): string {
  if (!/^\d+$/.test(githubUserId)) {
    throw new TenantIsolationError("A numeric githubUserId is required for account documents.");
  }
  return `${FIRESTORE_COLLECTIONS.USERS}/${githubUserId}/${collection}/${docId}`;
}

const credentialPath = (githubUserId: string) =>
  userDocPath(githubUserId, ACCOUNT_COLLECTIONS.LLM_CREDENTIALS, "default");

const vertexEntitlementPath = (githubUserId: string) =>
  userDocPath(githubUserId, ACCOUNT_COLLECTIONS.ENTITLEMENTS, "vertex");

function toMetadata(doc: LLMCredentialDoc): LLMCredentialMetadata {
  const metadata: LLMCredentialMetadata & { ciphertext?: string } = { ...doc };
  delete metadata.ciphertext;
  return metadata;
}

export interface SaveLLMCredentialParams {
  provider: SavedLLMProviderId;
  apiKey: string;
  modelFast?: string;
  modelDeep?: string;
}

export interface DecryptedLLMCredential {
  provider: SavedLLMProviderId;
  apiKey: string;
  modelFast?: string;
  modelDeep?: string;
  /** Fingerprint of the stored key at load time; pass to `recordLLMCredentialUse`. */
  version: string;
}

export async function getLLMCredentialMetadata(
  githubUserId: string,
): Promise<LLMCredentialMetadata | null> {
  const doc = await readDoc<LLMCredentialDoc>(credentialPath(githubUserId));
  return doc ? toMetadata(doc) : null;
}

/** Encrypts and saves (or replaces) the user's background key. Callers must validate the key first. */
export async function saveLLMCredential(
  githubUserId: string,
  params: SaveLLMCredentialParams,
): Promise<LLMCredentialMetadata> {
  const path = credentialPath(githubUserId);
  const existing = await readDoc<LLMCredentialDoc>(path);
  const now = new Date().toISOString();
  const doc: LLMCredentialDoc = {
    provider: params.provider,
    ciphertext: encryptApiKeyAtRest(params.apiKey, githubUserId, params.provider),
    keyLast4: params.apiKey.slice(-4),
    ...(params.modelFast ? { modelFast: params.modelFast } : {}),
    ...(params.modelDeep ? { modelDeep: params.modelDeep } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await writeDoc(path, doc);
  return toMetadata(doc);
}

export async function deleteLLMCredential(githubUserId: string): Promise<void> {
  await deleteDoc(credentialPath(githubUserId));
}

/**
 * Loads and decrypts the saved key for background use. Returns `null` when none is saved;
 * records `lastError` and returns `null` when the ciphertext no longer opens (e.g. key rotation).
 * Ciphertext that only opens with the legacy `SESSION_ENCRYPTION_KEY`-derived key is re-encrypted.
 */
export async function loadDecryptedLLMCredential(
  githubUserId: string,
): Promise<DecryptedLLMCredential | null> {
  const doc = await readDoc<LLMCredentialDoc>(credentialPath(githubUserId));
  if (!doc || doc.lastError) return null;

  let version = credentialVersion(doc);
  const opened = decryptApiKeyAtRest(doc.ciphertext, githubUserId, doc.provider);
  if (!opened) {
    await recordLLMCredentialUse(
      githubUserId,
      "Saved key could not be decrypted. Delete it and save it again.",
      version,
    );
    return null;
  }
  if (opened.stale) {
    version = await reencryptLLMCredential(githubUserId, doc, opened.apiKey).catch(() => version);
  }
  return {
    provider: doc.provider,
    apiKey: opened.apiKey,
    modelFast: doc.modelFast,
    modelDeep: doc.modelDeep,
    version,
  };
}

/**
 * Lazily migrates a legacy ciphertext to the current at-rest key. Skipped when the stored key
 * was replaced meanwhile; returns the version of whatever ciphertext is stored afterwards.
 */
async function reencryptLLMCredential(
  githubUserId: string,
  doc: LLMCredentialDoc,
  apiKey: string,
): Promise<string> {
  const path = credentialPath(githubUserId);
  const expectedVersion = credentialVersion(doc);
  const ciphertext = encryptApiKeyAtRest(apiKey, githubUserId, doc.provider);
  return runDocTransaction(async (tx) => {
    const current = await tx.get<LLMCredentialDoc>(path);
    if (!current || credentialVersion(current) !== expectedVersion) return expectedVersion;
    const next: LLMCredentialDoc = { ...current, ciphertext };
    tx.set(path, next);
    return credentialVersion(next);
  });
}

/** Opaque fingerprint of the stored ciphertext; changes whenever the key is replaced. */
function credentialVersion(doc: LLMCredentialDoc): string {
  return createHash("sha256").update(doc.ciphertext).digest("hex").slice(0, 16);
}

/**
 * Records a use of the saved key: `null` error marks success (`lastUsedAt`, clears `lastError`).
 * Runs in a transaction and is skipped when the stored key is no longer the one that was used
 * (`expectedVersion`), so a concurrent key replacement is never overwritten or mis-stamped.
 */
export async function recordLLMCredentialUse(
  githubUserId: string,
  error: string | null,
  expectedVersion?: string,
): Promise<void> {
  const path = credentialPath(githubUserId);
  await runDocTransaction(async (tx) => {
    const doc = await tx.get<LLMCredentialDoc>(path);
    if (!doc) return;
    if (expectedVersion && credentialVersion(doc) !== expectedVersion) return;

    const next: LLMCredentialDoc = { ...doc };
    const nowIso = new Date().toISOString();
    if (error) {
      next.lastError = redactSecrets(error).slice(0, MAX_ERROR_LENGTH);
      next.rejectedAt = nowIso;
    } else {
      delete next.lastError;
      delete next.rejectedAt;
      next.lastUsedAt = nowIso;
    }
    tx.set(path, next);
  });
}

/** Persists the mock-checkout Vertex entitlement against the account (no card data). */
export async function saveAccountVertexEntitlement(
  githubUserId: string,
  entitlement: VertexEntitlementPayload,
): Promise<void> {
  const { entitlementId, plan, issuedAt, expiresAt } = entitlement;
  await writeDoc(vertexEntitlementPath(githubUserId), {
    entitlementId,
    plan,
    issuedAt,
    expiresAt,
  });
  await resumeProjectsForNewModel(githubUserId, "VERTEX_EXPIRED");
}

/** Returns active account Vertex entitlement and, if expired, its expiration timestamp. */
export async function getAccountVertexEntitlementState(
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<{ active: VertexEntitlementPayload | null; expiredAt?: number }> {
  const doc = await readDoc<VertexEntitlementPayload>(
    vertexEntitlementPath(githubUserId),
  );
  if (!doc || doc.plan !== "vertex_mock") {
    return { active: null };
  }
  if (doc.expiresAt > nowMs) {
    return { active: doc };
  }
  return { active: null, expiredAt: doc.expiresAt };
}

/** Returns the account's Vertex entitlement when present and unexpired. */
export async function getAccountVertexEntitlement(
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<VertexEntitlementPayload | null> {
  const { active } = await getAccountVertexEntitlementState(githubUserId, nowMs);
  return active;
}
