import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  clearGitHubSessionCookie,
  createAnonSessionPayload,
  decryptPayload,
  EncryptionConfigError,
  encryptPayload,
  InvalidPublicGitHubUrlError,
  isLocalBridgeEnabled,
  parsePublicGitHubRepoUrl,
  readAnonSession,
  readGitHubSession,
  redactSecrets,
  resolveEncryptionKey,
  verifyBearerTokenConstantTime,
  writeAnonSessionCookie,
  writeGitHubSessionCookie,
} from "@/lib/security/crypto";
import { SESSION_COOKIES } from "@/lib/constants";
import type { GitHubSessionPayload } from "@/types/signalspec";

describe("security/crypto — AES-256-GCM encryption & key handling", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.SESSION_ENCRYPTION_KEY;
    delete process.env.ENABLE_LOCAL_AGENT_BRIDGE;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("round-trips a JSON payload using a 64-hex-char key and generates fresh random IVs", () => {
    const keyHex = crypto.randomBytes(32).toString("hex");
    const payload = {
      githubUserId: "12345",
      githubLogin: "founder",
      accessToken: "ghu_superSecretOpaqueTokenValue1234567890",
      issuedAt: 1_700_000_000_000,
    };

    const tokenA = encryptPayload(payload, keyHex);
    const tokenB = encryptPayload(payload, keyHex);

    expect(tokenA).not.toBe(tokenB);
    expect(tokenA.startsWith("v1.")).toBe(true);
    expect(tokenA.split(".")).toHaveLength(4);
    expect(tokenA).not.toContain("ghu_superSecret");

    expect(decryptPayload<typeof payload>(tokenA, keyHex)).toEqual(payload);
    expect(decryptPayload<typeof payload>(tokenB, keyHex)).toEqual(payload);
  });

  it("supports 32-byte base64 keys as well as 64-char hex keys", () => {
    const keyB64 = crypto.randomBytes(32).toString("base64");
    const token = encryptPayload({ hello: "world" }, keyB64);
    expect(decryptPayload<{ hello: string }>(token, keyB64)).toEqual({
      hello: "world",
    });
  });

  it("rejects tampered ciphertext, IV, auth tag, wrong version, and wrong key", () => {
    const keyHex = crypto.randomBytes(32).toString("hex");
    const otherKeyHex = crypto.randomBytes(32).toString("hex");
    const sealed = encryptPayload({ secret: "top-secret-data" }, keyHex);
    const [version, iv, tag, cipher] = sealed.split(".");

    const flipFirstChar = (s: string) =>
      (s[0] === "A" ? "B" : "A") + s.slice(1);

    // Tampered ciphertext
    expect(
      decryptPayload([version, iv, tag, flipFirstChar(cipher)].join("."), keyHex),
    ).toBeNull();

    // Tampered IV
    expect(
      decryptPayload([version, flipFirstChar(iv), tag, cipher].join("."), keyHex),
    ).toBeNull();

    // Tampered auth tag
    expect(
      decryptPayload([version, iv, flipFirstChar(tag), cipher].join("."), keyHex),
    ).toBeNull();

    // Unknown version
    expect(
      decryptPayload(["v2", iv, tag, cipher].join("."), keyHex),
    ).toBeNull();

    // Wrong key
    expect(decryptPayload(sealed, otherKeyHex)).toBeNull();

    // Malformed strings
    expect(decryptPayload("", keyHex)).toBeNull();
    expect(decryptPayload("not-a-valid-token", keyHex)).toBeNull();
  });

  it("throws fatal EncryptionConfigError in production if SESSION_ENCRYPTION_KEY is missing or <32 bytes", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.SESSION_ENCRYPTION_KEY;

    expect(() => resolveEncryptionKey()).toThrow(EncryptionConfigError);
    expect(() => encryptPayload({ a: 1 })).toThrow(EncryptionConfigError);

    process.env.SESSION_ENCRYPTION_KEY = "deadbeef"; // too short
    expect(() => resolveEncryptionKey()).toThrow(EncryptionConfigError);
  });

  it("derives a deterministic dev/test fallback key when SESSION_ENCRYPTION_KEY is unset", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    delete process.env.SESSION_ENCRYPTION_KEY;

    const sealed = encryptPayload({ mode: "local-dev" });
    expect(decryptPayload<{ mode: string }>(sealed)).toEqual({
      mode: "local-dev",
    });
  });
});

describe("security/crypto — cookie helpers & local bridge guard", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("writes, reads, and clears encrypted GitHub session cookies", () => {
    const session: GitHubSessionPayload = {
      githubUserId: "987654",
      githubLogin: "octocat",
      avatarUrl: "https://avatars.githubusercontent.com/u/987654",
      accessToken: "ghu_opaqueAccessToken9876543210",
      refreshToken: "ghr_opaqueRefreshToken9876543210",
      localBridgeToken: "bridge_tok_123",
      issuedAt: Date.now(),
    };

    const res = NextResponse.json({ ok: true });
    writeGitHubSessionCookie(res, session);

    const setCookie = res.cookies.get(SESSION_COOKIES.GITHUB_SESSION_COOKIE);
    expect(setCookie).toBeDefined();
    expect(setCookie?.httpOnly).toBe(true);
    expect(setCookie?.sameSite).toBe("lax");
    expect(setCookie?.path).toBe("/");
    expect(setCookie?.value).not.toContain("ghu_opaqueAccessToken");

    const req = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        cookie: `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${setCookie!.value}`,
      },
    });
    expect(readGitHubSession(req)).toEqual(session);

    const logoutRes = NextResponse.json({ ok: true });
    clearGitHubSessionCookie(logoutRes);
    expect(
      logoutRes.cookies.get(SESSION_COOKIES.GITHUB_SESSION_COOKIE)?.maxAge,
    ).toBe(0);
  });

  it("creates, writes, reads, and expires anonymous Path B session cookies", () => {
    const anon = createAnonSessionPayload();
    expect(anon.anonSessionId.startsWith("anon_")).toBe(true);
    expect(anon.localBridgeToken).toHaveLength(64);
    expect(anon.expiresAt - anon.issuedAt).toBe(
      SESSION_COOKIES.ANON_WORKSPACE_TTL_MS,
    );

    const res = NextResponse.json({ ok: true });
    writeAnonSessionCookie(res, anon);
    const cookie = res.cookies.get(SESSION_COOKIES.ANON_SESSION_COOKIE);
    expect(cookie?.httpOnly).toBe(true);

    const req = new NextRequest("http://localhost:3000/api/workspaces", {
      headers: {
        cookie: `${SESSION_COOKIES.ANON_SESSION_COOKIE}=${cookie!.value}`,
      },
    });
    expect(readAnonSession(req)).toEqual(anon);

    // Expired anonymous session should return null
    const expiredAnon = { ...anon, expiresAt: Date.now() - 1000 };
    const expiredSealed = encryptPayload(expiredAnon);
    const expiredReq = new NextRequest("http://localhost:3000/api/workspaces", {
      headers: {
        cookie: `${SESSION_COOKIES.ANON_SESSION_COOKIE}=${expiredSealed}`,
      },
    });
    expect(readAnonSession(expiredReq)).toBeNull();
  });

  it("enforces local bridge disabled in production and constant-time bearer comparison", () => {
    process.env.ENABLE_LOCAL_AGENT_BRIDGE = "true";
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    expect(isLocalBridgeEnabled()).toBe(true);

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(isLocalBridgeEnabled()).toBe(false);

    expect(verifyBearerTokenConstantTime("secret-token-123", "secret-token-123")).toBe(true);
    expect(verifyBearerTokenConstantTime("secret-token-123", "secret-token-124")).toBe(false);
    expect(verifyBearerTokenConstantTime("secret-token-123", "short")).toBe(false);
    expect(verifyBearerTokenConstantTime("", "")).toBe(false);
  });
});

describe("security/crypto — SSRF GitHub URL validation & secret redaction", () => {
  it("accepts valid public GitHub repository URLs and normalizes trailing slash / .git", () => {
    expect(parsePublicGitHubRepoUrl("https://github.com/dubinc/dub")).toEqual({
      owner: "dubinc",
      repo: "dub",
      fullName: "dubinc/dub",
    });

    expect(parsePublicGitHubRepoUrl("https://github.com/dubinc/dub/")).toEqual({
      owner: "dubinc",
      repo: "dub",
      fullName: "dubinc/dub",
    });

    expect(
      parsePublicGitHubRepoUrl("https://github.com/vercel/next.js.git"),
    ).toEqual({
      owner: "vercel",
      repo: "next.js",
      fullName: "vercel/next.js",
    });
  });

  it("rejects internal IPs, non-HTTPS, non-GitHub hosts, traversal, and malformed URLs", () => {
    const maliciousUrls = [
      "http://github.com/dubinc/dub",
      "https://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:8080/admin",
      "https://localhost:3000/dubinc/dub",
      "https://evil.com/dubinc/dub",
      "https://github.com.evil.com/dubinc/dub",
      "https://github.com/dubinc/dub/tree/main",
      "https://github.com/dubinc/dub?tab=readme",
      "https://github.com/dubinc/dub#section",
      "https://github.com/dubinc/..",
      "https://github.com/../etc",
      "https://github.com/./repo",
      "https://github.com/owner/repo..evil",
      "https://github.com/owner/.git",
      "file:///etc/passwd",
      "git@github.com:dubinc/dub.git",
      "",
    ];

    for (const badUrl of maliciousUrls) {
      expect(() => parsePublicGitHubRepoUrl(badUrl)).toThrow(
        InvalidPublicGitHubUrlError,
      );
    }
  });

  it("redacts API keys, GitHub tokens, Google keys, Bearer headers, and JWTs", () => {
    const sampleJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const sample = [
      "Anthropic key: sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
      "OpenAI key: sk-proj-1234567890abcdefghijklmnop",
      "GitHub PAT: ghp_1234567890abcdefghij1234567890abcd",
      "GitHub OAuth: ghu_abcdef1234567890abcdef1234567890",
      "GitHub Refresh: ghr_abcdef1234567890abcdef1234567890",
      "GitHub Fine: github_pat_11ABCDEFG_0123456789abcdefABCDEF",
      "Google key: AIzaSyDummyKeyValueForTestingRedaction12345",
      "Header: Authorization: Bearer super_secret_token_9876543210",
      `JWT: ${sampleJwt}`,
    ].join("\n");

    const redacted = redactSecrets(sample);

    expect(redacted).not.toContain("sk-ant-api03");
    expect(redacted).not.toContain("sk-proj-");
    expect(redacted).not.toContain("ghp_");
    expect(redacted).not.toContain("ghu_");
    expect(redacted).not.toContain("ghr_");
    expect(redacted).not.toContain("github_pat_");
    expect(redacted).not.toContain("AIzaSy");
    expect(redacted).not.toContain("super_secret_token");
    expect(redacted).not.toContain("eyJhbGci");

    expect(redacted).toContain("[REDACTED_API_KEY]");
    expect(redacted).toContain("[REDACTED_GITHUB_TOKEN]");
    expect(redacted).toContain("[REDACTED_GOOGLE_KEY]");
    expect(redacted).toContain("Bearer [REDACTED_TOKEN]");
    expect(redacted).toContain("[REDACTED_JWT]");
  });
});
