/**
 * SignalSpec — Security, AES-256-GCM Cookie Encryption, SSRF Guard & Log Redaction
 *
 * Server-only module implementing:
 *  - AES-256-GCM versioned payload encryption (`v1.<iv>.<tag>.<ciphertext>`)
 *  - AES-256-GCM at-rest encryption for opt-in saved BYOK keys (HKDF-derived key, owner-bound AAD)
 *  - Encrypted HttpOnly cookie helpers for GitHub App OAuth & anonymous Path B sessions
 *  - Constant-time bearer token verification for dev-only Local Agent Bridge
 *  - Strict SSRF-safe public GitHub repository URL parser
 *  - Secret/credential redaction for logs and error traces
 */

import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import {
  GITHUB_PUBLIC_REPO_REGEX,
  SESSION_COOKIES,
  STAGE_1_LIMITS,
} from "@/lib/constants";
import type {
  AnonSessionPayload,
  GitHubSessionPayload,
  VertexEntitlementPayload,
} from "@/types/signalspec";

// ============================================================================
// Constants & Error Types
// ============================================================================

const TOKEN_VERSION = "v1";
const AES_ALGORITHM = "aes-256-gcm";
const IV_BYTE_LENGTH = 12;
const AUTH_TAG_BYTE_LENGTH = 16;
const KEY_BYTE_LENGTH = 32;

const GITHUB_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days
const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60; // 10 minutes
const DEV_FALLBACK_KEY_SEED = "signalspec-dev-only-session-encryption-key-v1";

/** Decrypted payload stored inside the temporary GitHub OAuth CSRF state cookie. */
export interface GitHubOAuthStatePayload {
  state: string;
  returnTo: string;
  issuedAt: number;
}

/** Parsed and SSRF-validated public GitHub repository coordinates. */
export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  fullName: string;
}

export class EncryptionConfigError extends Error {
  readonly code = "SESSION_ENCRYPTION_CONFIG_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "EncryptionConfigError";
  }
}

export class InvalidPublicGitHubUrlError extends Error {
  readonly status = 400;
  readonly code = "INVALID_GITHUB_REPO_URL";

  constructor(message: string) {
    super(message);
    this.name = "InvalidPublicGitHubUrlError";
  }
}

// ============================================================================
// Key Resolution & AES-256-GCM Encryption
// ============================================================================

function decodeKeyMaterial(rawKey: string, envName = "SESSION_ENCRYPTION_KEY"): Buffer {
  const trimmed = rawKey.trim();

  // 64-character hex representation (exact 32 bytes)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  // Standard or URL-safe base64 representation decoding to exact 32 bytes
  if (/^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = Buffer.from(normalized, "base64");
    if (decoded.length === KEY_BYTE_LENGTH) {
      return decoded;
    }
  }

  throw new EncryptionConfigError(
    `${envName} must be a 32-byte key encoded as 64 hex characters or 32-byte base64.`,
  );
}

/**
 * Resolves the 32-byte AES-256-GCM key.
 * - Throws `EncryptionConfigError` in production when missing or malformed.
 * - Derives a deterministic SHA-256 fallback key strictly in non-production
 *   (`development` / `test`) when `SESSION_ENCRYPTION_KEY` is unset.
 */
export function resolveEncryptionKey(keyHexOverride?: string): Buffer {
  const candidate =
    keyHexOverride !== undefined
      ? keyHexOverride
      : process.env.SESSION_ENCRYPTION_KEY;

  if (candidate !== undefined && candidate.trim().length > 0) {
    return decodeKeyMaterial(candidate);
  }

  if (process.env.NODE_ENV === "production") {
    throw new EncryptionConfigError(
      "SESSION_ENCRYPTION_KEY is required in production and must be at least 32 bytes.",
    );
  }

  return crypto.createHash("sha256").update(DEV_FALLBACK_KEY_SEED, "utf8").digest();
}

/** Seals bytes as `v1.<iv>.<tag>.<ciphertext>` with AES-256-GCM, a fresh 12-byte IV and optional AAD. */
function sealBytes(key: Buffer, plaintext: Buffer, aad?: Buffer): string {
  const iv = crypto.randomBytes(IV_BYTE_LENGTH);
  const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTE_LENGTH,
  });
  if (aad) {
    cipher.setAAD(aad);
  }

  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    TOKEN_VERSION,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/** Opens a `sealBytes` token; returns `null` on any malformed, tampered, AAD- or key-mismatched input. */
function openBytes(key: Buffer, sealed: string, aad?: Buffer): Buffer | null {
  if (typeof sealed !== "string" || sealed.length === 0) {
    return null;
  }

  const parts = sealed.split(".");
  if (parts.length !== 4) {
    return null;
  }

  const [version, ivB64, tagB64, cipherB64] = parts;
  if (
    version !== TOKEN_VERSION ||
    !ivB64 ||
    !tagB64 ||
    !cipherB64
  ) {
    return null;
  }

  try {
    const iv = Buffer.from(ivB64, "base64url");
    const authTag = Buffer.from(tagB64, "base64url");
    const ciphertext = Buffer.from(cipherB64, "base64url");

    // Reject non-canonical base64url encodings and invalid lengths.
    if (
      iv.length !== IV_BYTE_LENGTH ||
      authTag.length !== AUTH_TAG_BYTE_LENGTH ||
      ciphertext.length === 0 ||
      iv.toString("base64url") !== ivB64 ||
      authTag.toString("base64url") !== tagB64 ||
      ciphertext.toString("base64url") !== cipherB64
    ) {
      return null;
    }

    const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTE_LENGTH,
    });
    decipher.setAuthTag(authTag);
    if (aad) {
      decipher.setAAD(aad);
    }

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return null;
  }
}

/**
 * Encrypts an arbitrary JSON-serializable payload using AES-256-GCM with a fresh
 * 12-byte random IV and 16-byte authentication tag.
 *
 * Format: `v1.<ivB64Url>.<tagB64Url>.<cipherB64Url>`
 */
export function encryptPayload<T>(
  payload: T,
  keyHexOverride?: string,
): string {
  return sealBytes(
    resolveEncryptionKey(keyHexOverride),
    Buffer.from(JSON.stringify(payload), "utf8"),
  );
}

/**
 * Decrypts and authenticates a versioned AES-256-GCM token.
 * Returns `null` on any malformed token, tampered IV/tag/ciphertext, or key mismatch,
 * without leaking plaintext or sensitive error details.
 */
export function decryptPayload<T>(
  sealed: string,
  keyHexOverride?: string,
): T | null {
  // Let production misconfiguration surface immediately rather than silently failing.
  const key = resolveEncryptionKey(keyHexOverride);
  const plaintext = openBytes(key, sealed);
  if (!plaintext) {
    return null;
  }
  try {
    return JSON.parse(plaintext.toString("utf8")) as T;
  } catch {
    return null;
  }
}

// ============================================================================
// Saved BYOK Keys: AES-256-GCM At Rest (HKDF-derived key, AAD-bound to owner)
// ============================================================================

const BYOK_AT_REST_HKDF_INFO = "signalspec/byok-at-rest/v1";

function hkdfByokAtRestKey(rootKey: Buffer): Buffer {
  return Buffer.from(
    crypto.hkdfSync("sha256", rootKey, Buffer.alloc(0), BYOK_AT_REST_HKDF_INFO, KEY_BYTE_LENGTH),
  );
}

/**
 * At-rest BYOK keys, current first: HKDF of `BYOK_ENCRYPTION_KEY` when set, then the legacy
 * HKDF of `SESSION_ENCRYPTION_KEY` (domain-separated from cookie encryption) for old ciphertexts.
 */
function deriveByokAtRestKeys(keyHexOverride?: string): Buffer[] {
  const legacy = hkdfByokAtRestKey(resolveEncryptionKey(keyHexOverride));
  const dedicated = process.env.BYOK_ENCRYPTION_KEY;
  if (dedicated === undefined || dedicated.trim().length === 0) {
    return [legacy];
  }
  return [hkdfByokAtRestKey(decodeKeyMaterial(dedicated, "BYOK_ENCRYPTION_KEY")), legacy];
}

function byokAad(githubUserId: string, provider: string): Buffer {
  return Buffer.from(JSON.stringify(["llmCredential", githubUserId, provider]), "utf8");
}

/** Encrypts a BYOK API key for Firestore; the ciphertext only opens for the same user + provider. */
export function encryptApiKeyAtRest(
  apiKey: string,
  githubUserId: string,
  provider: string,
  keyHexOverride?: string,
): string {
  return sealBytes(
    deriveByokAtRestKeys(keyHexOverride)[0],
    Buffer.from(apiKey, "utf8"),
    byokAad(githubUserId, provider),
  );
}

/**
 * Decrypts a saved BYOK API key; returns `null` on tamper, wrong user/provider, or key rotation.
 * `stale` is true when only the legacy key opened it, so the caller should re-encrypt and save it.
 */
export function decryptApiKeyAtRest(
  ciphertext: string,
  githubUserId: string,
  provider: string,
  keyHexOverride?: string,
): { apiKey: string; stale: boolean } | null {
  const keys = deriveByokAtRestKeys(keyHexOverride);
  const aad = byokAad(githubUserId, provider);
  for (const [index, key] of keys.entries()) {
    const plaintext = openBytes(key, ciphertext, aad);
    if (plaintext) {
      return { apiKey: plaintext.toString("utf8"), stale: index > 0 };
    }
  }
  return null;
}

// ============================================================================
// Encrypted HttpOnly Cookie Helpers
// ============================================================================

function buildCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: maxAgeSeconds,
  };
}

function isValidGitHubSessionPayload(
  value: unknown,
): value is GitHubSessionPayload {
  if (!value || typeof value !== "object") {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.githubUserId === "string" &&
    obj.githubUserId.length > 0 &&
    typeof obj.githubLogin === "string" &&
    obj.githubLogin.length > 0 &&
    typeof obj.accessToken === "string" &&
    obj.accessToken.length > 0 &&
    typeof obj.issuedAt === "number" &&
    Number.isFinite(obj.issuedAt)
  );
}

function isValidAnonSessionPayload(value: unknown): value is AnonSessionPayload {
  if (!value || typeof value !== "object") {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.anonSessionId === "string" &&
    obj.anonSessionId.length > 0 &&
    typeof obj.issuedAt === "number" &&
    Number.isFinite(obj.issuedAt) &&
    typeof obj.expiresAt === "number" &&
    Number.isFinite(obj.expiresAt)
  );
}

export function readGitHubSession(
  req: NextRequest,
): GitHubSessionPayload | null {
  const cookieVal = req.cookies.get(SESSION_COOKIES.GITHUB_SESSION_COOKIE)?.value;
  if (!cookieVal) {
    return null;
  }
  const decoded = decryptPayload<GitHubSessionPayload>(cookieVal);
  if (!isValidGitHubSessionPayload(decoded)) {
    return null;
  }
  return decoded;
}

export function writeGitHubSessionCookie(
  res: NextResponse,
  session: GitHubSessionPayload,
): void {
  const sealed = encryptPayload(session);
  res.cookies.set(
    SESSION_COOKIES.GITHUB_SESSION_COOKIE,
    sealed,
    buildCookieOptions(GITHUB_SESSION_MAX_AGE_SECONDS),
  );
}

/** Attaches a refreshed GitHub session cookie to `res` when a token rotation occurred. */
export function attachGitHubSessionCookie<T extends NextResponse>(
  res: T,
  session: GitHubSessionPayload | null,
): T {
  if (session) {
    writeGitHubSessionCookie(res, session);
  }
  return res;
}

export function clearGitHubSessionCookie(res: NextResponse): void {
  res.cookies.set(
    SESSION_COOKIES.GITHUB_SESSION_COOKIE,
    "",
    buildCookieOptions(0),
  );
}

export function createAnonSessionPayload(): AnonSessionPayload {
  const now = Date.now();
  return {
    anonSessionId: `anon_${crypto.randomBytes(16).toString("hex")}`,
    localBridgeToken: crypto.randomBytes(32).toString("hex"),
    issuedAt: now,
    expiresAt: now + SESSION_COOKIES.ANON_WORKSPACE_TTL_MS,
  };
}

export function readAnonSession(req: NextRequest): AnonSessionPayload | null {
  const cookieVal = req.cookies.get(SESSION_COOKIES.ANON_SESSION_COOKIE)?.value;
  if (!cookieVal) {
    return null;
  }
  const decoded = decryptPayload<AnonSessionPayload>(cookieVal);
  if (!isValidAnonSessionPayload(decoded)) {
    return null;
  }
  if (Date.now() > decoded.expiresAt) {
    return null;
  }
  return decoded;
}

export function writeAnonSessionCookie(
  res: NextResponse,
  session: AnonSessionPayload,
): void {
  const sealed = encryptPayload(session);
  const remainingSeconds = Math.max(
    0,
    Math.floor((session.expiresAt - Date.now()) / 1000),
  );
  res.cookies.set(
    SESSION_COOKIES.ANON_SESSION_COOKIE,
    sealed,
    buildCookieOptions(remainingSeconds),
  );
}

export function createVertexEntitlementPayload(): VertexEntitlementPayload {
  const now = Date.now();
  return {
    entitlementId: `ent_${crypto.randomBytes(16).toString("hex")}`,
    plan: "vertex_mock",
    issuedAt: now,
    expiresAt: now + SESSION_COOKIES.VERTEX_ENTITLEMENT_TTL_MS,
  };
}

function isValidVertexEntitlementPayload(
  value: unknown,
): value is VertexEntitlementPayload {
  if (!value || typeof value !== "object") {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.entitlementId === "string" &&
    obj.entitlementId.length > 0 &&
    obj.plan === "vertex_mock" &&
    typeof obj.issuedAt === "number" &&
    Number.isFinite(obj.issuedAt) &&
    typeof obj.expiresAt === "number" &&
    Number.isFinite(obj.expiresAt)
  );
}

export function readVertexEntitlement(
  req: NextRequest,
): VertexEntitlementPayload | null {
  const cookieVal = req.cookies.get(
    SESSION_COOKIES.VERTEX_ENTITLEMENT_COOKIE,
  )?.value;
  if (!cookieVal) {
    return null;
  }
  const decoded = decryptPayload<VertexEntitlementPayload>(cookieVal);
  if (!isValidVertexEntitlementPayload(decoded)) {
    return null;
  }
  if (Date.now() > decoded.expiresAt) {
    return null;
  }
  return decoded;
}

export function writeVertexEntitlementCookie(
  res: NextResponse,
  payload: VertexEntitlementPayload,
): void {
  const sealed = encryptPayload(payload);
  const remainingSeconds = Math.max(
    0,
    Math.floor((payload.expiresAt - Date.now()) / 1000),
  );
  res.cookies.set(
    SESSION_COOKIES.VERTEX_ENTITLEMENT_COOKIE,
    sealed,
    buildCookieOptions(remainingSeconds),
  );
}

export function writeOAuthStateCookie(
  res: NextResponse,
  payload: GitHubOAuthStatePayload,
): void {
  const sealed = encryptPayload(payload);
  res.cookies.set(
    SESSION_COOKIES.GITHUB_OAUTH_STATE_COOKIE,
    sealed,
    buildCookieOptions(OAUTH_STATE_MAX_AGE_SECONDS),
  );
}

export function readOAuthStateCookie(
  req: NextRequest,
): GitHubOAuthStatePayload | null {
  const cookieVal = req.cookies.get(
    SESSION_COOKIES.GITHUB_OAUTH_STATE_COOKIE,
  )?.value;
  if (!cookieVal) {
    return null;
  }
  const decoded = decryptPayload<GitHubOAuthStatePayload>(cookieVal);
  if (
    !decoded ||
    typeof decoded.state !== "string" ||
    decoded.state.length === 0 ||
    typeof decoded.returnTo !== "string" ||
    typeof decoded.issuedAt !== "number"
  ) {
    return null;
  }
  if (Date.now() - decoded.issuedAt > OAUTH_STATE_MAX_AGE_SECONDS * 1000) {
    return null;
  }
  return decoded;
}

export function clearOAuthStateCookie(res: NextResponse): void {
  res.cookies.set(
    SESSION_COOKIES.GITHUB_OAUTH_STATE_COOKIE,
    "",
    buildCookieOptions(0),
  );
}

// ============================================================================
// Local Agent Bridge Guard & Constant-Time Bearer Comparison
// ============================================================================

export function isLocalBridgeEnabled(): boolean {
  return (
    process.env.ENABLE_LOCAL_AGENT_BRIDGE === "true" &&
    process.env.NODE_ENV !== "production"
  );
}

/**
 * Constant-time token comparison using `crypto.timingSafeEqual`.
 * Rejects empty tokens and avoids length-mismatch crashes cleanly.
 */
export function verifyBearerTokenConstantTime(
  expected: string,
  actual: string,
): boolean {
  if (
    typeof expected !== "string" ||
    typeof actual !== "string" ||
    expected.length === 0 ||
    actual.length === 0
  ) {
    return false;
  }

  // Always compare fixed-length SHA-256 digests via timingSafeEqual to avoid
  // timing leaks on differing lengths, then confirm exact buffer equality.
  const expectedDigest = crypto
    .createHash("sha256")
    .update(expected, "utf8")
    .digest();
  const actualDigest = crypto
    .createHash("sha256")
    .update(actual, "utf8")
    .digest();
  const digestEqual = crypto.timingSafeEqual(expectedDigest, actualDigest);

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return digestEqual && crypto.timingSafeEqual(expectedBuf, actualBuf);
}

// ============================================================================
// SSRF-Safe Public GitHub URL Parsing & Log Secret Redaction
// ============================================================================

const SAFE_OWNER_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const SAFE_REPO_REGEX = /^[A-Za-z0-9_.-]+$/;

/**
 * Strictly validates a public GitHub repository HTTPS URL against
 * `GITHUB_PUBLIC_REPO_REGEX` (SSRF defense).
 *
 * Rejects non-HTTPS schemes, non-github.com hosts, IP addresses, query strings,
 * fragments, sub-paths, path traversal (`..`, `.`), and invalid characters.
 * Normalizes a trailing `.git` suffix after strict regex validation.
 */
export function parsePublicGitHubRepoUrl(url: string): ParsedGitHubRepo {
  if (typeof url !== "string") {
    throw new InvalidPublicGitHubUrlError(
      "Repository URL must be a valid https://github.com/<owner>/<repo> URL.",
    );
  }

  const trimmed = url.trim();
  if (!trimmed || /[\r\n\t\s]/.test(trimmed)) {
    throw new InvalidPublicGitHubUrlError(
      "Repository URL must not contain whitespace or control characters.",
    );
  }

  const match = GITHUB_PUBLIC_REPO_REGEX.exec(trimmed);
  if (!match) {
    throw new InvalidPublicGitHubUrlError(
      "Invalid GitHub URL. Expected exact format: https://github.com/<owner>/<repo>",
    );
  }

  const owner = match[1];
  const rawRepo = match[2];

  if (
    !owner ||
    !rawRepo ||
    owner === "." ||
    owner === ".." ||
    owner.includes("..") ||
    rawRepo === "." ||
    rawRepo === ".." ||
    rawRepo.includes("..") ||
    !SAFE_OWNER_REGEX.test(owner)
  ) {
    throw new InvalidPublicGitHubUrlError(
      "Repository owner or name contains forbidden path traversal or invalid characters.",
    );
  }

  const repo = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;

  if (
    !repo ||
    repo === "." ||
    repo === ".." ||
    repo.includes("..") ||
    !SAFE_REPO_REGEX.test(repo)
  ) {
    throw new InvalidPublicGitHubUrlError(
      "Repository name is invalid after normalization.",
    );
  }

  return {
    owner,
    repo,
    fullName: `${owner}/${repo}`,
  };
}

/**
 * Additional redaction patterns complementing `STAGE_1_LIMITS.SECRET_REDACTION_PATTERNS`
 * to ensure shorter synthetic tokens and authorization headers are always scrubbed from logs.
 */
const EXTRA_LOG_REDACTION_RULES: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{6,}=*/gi,
    replacement: "Bearer [REDACTED_TOKEN]",
  },
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g,
    replacement: "[REDACTED_GITHUB_TOKEN]",
  },
  {
    pattern: /\bsk(?:[-_](?:ant|proj|live|test))?[-_][A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: "[REDACTED_GOOGLE_KEY]",
  },
];

/**
 * Strips API keys (`sk-...`), GitHub tokens (`ghp_...`, `ghu_...`, `gho_...`,
 * `ghr_...`, `github_pat_...`), Google keys (`AIza...`), `Bearer ...` tokens,
 * and JWTs from any error message or log line.
 */
export function redactSecrets(text: string): string {
  if (typeof text !== "string" || text.length === 0) {
    return "";
  }

  let sanitized = text;
  for (const rule of STAGE_1_LIMITS.SECRET_REDACTION_PATTERNS) {
    const freshRegex = new RegExp(rule.pattern.source, rule.pattern.flags);
    sanitized = sanitized.replace(freshRegex, rule.replacement);
  }

  for (const rule of EXTRA_LOG_REDACTION_RULES) {
    const freshRegex = new RegExp(rule.pattern.source, rule.pattern.flags);
    sanitized = sanitized.replace(freshRegex, rule.replacement);
  }

  return sanitized;
}
