import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PROVIDER_MODELS } from "@/lib/constants";
import { acquireIngestLease, releaseIngestLease } from "@/lib/db/ingestLeases";
import {
  getLLMCredentialMetadata,
  loadDecryptedLLMCredential,
  recordLLMCredentialUse,
  saveAccountVertexEntitlement,
  saveLLMCredential,
} from "@/lib/db/llmCredentials";
import {
  listMemoryDbPathsForTests,
  resetMemoryDbForTests,
  TenantIsolationError,
} from "@/lib/db/firestore";
import { resolveInteractiveLLMContext } from "@/lib/ingest/helpers";
import {
  recordBackgroundLLMOutcome,
  resolveBackgroundLLMContext,
  withSavedKeyOutcome,
} from "@/lib/llm/backgroundContext";
import {
  generateStructuredObject,
  LLMExecutionError,
  VertexPaymentRequiredError,
} from "@/lib/llm/structuredClient";
import { z } from "zod";
import {
  createVertexEntitlementPayload,
  decryptApiKeyAtRest,
  EncryptionConfigError,
  encryptApiKeyAtRest,
} from "@/lib/security/crypto";

const USER = "424242";
const KEY = "sk-ant-api03-savedbackgroundkey1234567890";

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.K_SERVICE;
  delete process.env.BYOK_ENCRYPTION_KEY;
  process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  resetMemoryDbForTests();
});

afterEach(() => {
  process.env = { ...originalEnv };
});

function rawMemoryDump(): string {
  return JSON.stringify(Array.from(globalThis.__signalspecMemoryDb?.docs.entries() ?? []));
}

describe("BYOK at-rest encryption", () => {
  it("round-trips and binds the ciphertext to the user and provider (AAD)", () => {
    const sealed = encryptApiKeyAtRest(KEY, USER, "anthropic");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain(KEY);
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toEqual({ apiKey: KEY, stale: false });

    expect(decryptApiKeyAtRest(sealed, "999", "anthropic")).toBeNull();
    expect(decryptApiKeyAtRest(sealed, USER, "openai")).toBeNull();

    const parts = sealed.split(".");
    const flipped = Buffer.from(parts[3], "base64url");
    flipped[0] ^= 0x01;
    parts[3] = flipped.toString("base64url");
    expect(decryptApiKeyAtRest(parts.join("."), USER, "anthropic")).toBeNull();
  });

  it("uses a key distinct from SESSION_ENCRYPTION_KEY and fails after rotation", () => {
    const sealed = encryptApiKeyAtRest(KEY, USER, "anthropic");
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toBeNull();
  });
});

describe("dedicated BYOK_ENCRYPTION_KEY", () => {
  const PATH = `users/${USER}/llmCredentials/default`;
  const storedCiphertext = () =>
    (globalThis.__signalspecMemoryDb!.docs.get(PATH) as { ciphertext: string }).ciphertext;

  it("keeps the SESSION_ENCRYPTION_KEY-derived key when unset", () => {
    delete process.env.BYOK_ENCRYPTION_KEY;
    const sealed = encryptApiKeyAtRest(KEY, USER, "anthropic");
    process.env.BYOK_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    // The unset-mode ciphertext is exactly the legacy format the fallback opens.
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toEqual({ apiKey: KEY, stale: true });
  });

  it("encrypts with the dedicated key when set, independent of SESSION_ENCRYPTION_KEY rotation", () => {
    process.env.BYOK_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
    const sealed = encryptApiKeyAtRest(KEY, USER, "anthropic");
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toEqual({ apiKey: KEY, stale: false });

    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toEqual({ apiKey: KEY, stale: false });

    delete process.env.BYOK_ENCRYPTION_KEY;
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toBeNull();
  });

  it("fails with a wrong dedicated key and rejects malformed key material", () => {
    process.env.BYOK_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    const sealed = encryptApiKeyAtRest(KEY, USER, "anthropic");
    process.env.BYOK_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    expect(decryptApiKeyAtRest(sealed, USER, "anthropic")).toBeNull();

    process.env.BYOK_ENCRYPTION_KEY = "deadbeef";
    expect(() => encryptApiKeyAtRest(KEY, USER, "anthropic")).toThrow(EncryptionConfigError);
    expect(() => decryptApiKeyAtRest(sealed, USER, "anthropic")).toThrow(/BYOK_ENCRYPTION_KEY/);
  });

  it("decrypts a legacy saved key and lazily migrates it to the dedicated key", async () => {
    delete process.env.BYOK_ENCRYPTION_KEY;
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const legacy = storedCiphertext();

    process.env.BYOK_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    const loaded = (await loadDecryptedLLMCredential(USER))!;
    expect(loaded.apiKey).toBe(KEY);

    const migrated = storedCiphertext();
    expect(migrated).not.toBe(legacy);
    expect(rawMemoryDump()).not.toContain(KEY);
    expect(decryptApiKeyAtRest(migrated, USER, "anthropic")).toEqual({ apiKey: KEY, stale: false });

    // The returned version matches the migrated ciphertext, so outcomes still record.
    await recordLLMCredentialUse(USER, null, loaded.version);
    expect(typeof (await getLLMCredentialMetadata(USER))?.lastUsedAt).toBe("string");

    // Rotating SESSION_ENCRYPTION_KEY no longer breaks the migrated key.
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    expect((await loadDecryptedLLMCredential(USER))?.apiKey).toBe(KEY);
    expect(storedCiphertext()).toBe(migrated);
  });
});

describe("saved credential persistence", () => {
  it("stores only ciphertext under users/{id}/llmCredentials and returns metadata without secrets", async () => {
    const metadata = await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    expect(metadata).toMatchObject({ provider: "anthropic", keyLast4: KEY.slice(-4) });
    expect(JSON.stringify(metadata)).not.toContain(KEY);
    expect(metadata).not.toHaveProperty("ciphertext");

    expect(listMemoryDbPathsForTests()).toContain(`users/${USER}/llmCredentials/default`);
    expect(rawMemoryDump()).not.toContain(KEY);
    expect(await getLLMCredentialMetadata(USER)).toEqual(metadata);
    expect((await loadDecryptedLLMCredential(USER))?.apiKey).toBe(KEY);
  });

  it("rejects non-numeric user ids (tenant path isolation)", async () => {
    await expect(
      saveLLMCredential("../workspaces/x", { provider: "openai", apiKey: KEY }),
    ).rejects.toThrow(TenantIsolationError);
  });
});

describe("resolveBackgroundLLMContext", () => {
  it("returns null without a saved key or account entitlement", async () => {
    expect(await resolveBackgroundLLMContext(USER)).toBeNull();
  });

  it("uses Vertex when only a valid account entitlement exists, and ignores expired ones", async () => {
    const expired = { ...createVertexEntitlementPayload(), expiresAt: Date.now() - 1 };
    await saveAccountVertexEntitlement(USER, expired);
    expect(await resolveBackgroundLLMContext(USER)).toBeNull();

    await saveAccountVertexEntitlement(USER, createVertexEntitlementPayload());
    expect(await resolveBackgroundLLMContext(USER)).toMatchObject({
      provider: "vertex",
      apiKey: "",
      modelFast: DEFAULT_PROVIDER_MODELS.vertex.fast,
    });
  });

  it("prefers the saved key over Vertex and applies saved model overrides", async () => {
    await saveAccountVertexEntitlement(USER, createVertexEntitlementPayload());
    await saveLLMCredential(USER, { provider: "openai", apiKey: KEY, modelFast: "gpt-x-mini" });
    expect(await resolveBackgroundLLMContext(USER)).toEqual({
      provider: "openai",
      apiKey: KEY,
      modelFast: "gpt-x-mini",
      modelDeep: DEFAULT_PROVIDER_MODELS.openai.deep,
      usedFallbackKey: false,
    });
  });

  it("records lastError when the saved key no longer decrypts and falls back to Vertex", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    await saveAccountVertexEntitlement(USER, createVertexEntitlementPayload());
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");

    expect((await resolveBackgroundLLMContext(USER))?.provider).toBe("vertex");
    expect((await getLLMCredentialMetadata(USER))?.lastError).toMatch(/could not be decrypted/);
  });

  it("marks lastError on provider auth failure and lastUsedAt on success", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const ctx = (await resolveBackgroundLLMContext(USER))!;

    await recordBackgroundLLMOutcome(
      USER,
      ctx,
      new LLMExecutionError("401 invalid api key", { status: 401, code: "LLM_AUTH_ERROR" }),
    );
    const failed = await getLLMCredentialMetadata(USER);
    expect(failed?.lastError).toMatch(/rejected the saved key \(401\)/);
    expect(typeof failed?.rejectedAt).toBe("string");
    expect(JSON.stringify(failed)).not.toContain(KEY);

    // A rejected key is skipped by resolveBackgroundLLMContext (matching deriveProcessingMode)
    expect(await resolveBackgroundLLMContext(USER)).toBeNull();
    await saveAccountVertexEntitlement(USER, createVertexEntitlementPayload());
    expect((await resolveBackgroundLLMContext(USER))?.provider).toBe("vertex");

    await recordBackgroundLLMOutcome(USER, ctx, null);
    const ok = await getLLMCredentialMetadata(USER);
    expect(ok?.lastError).toBeUndefined();
    expect(ok?.rejectedAt).toBeUndefined();
    expect(typeof ok?.lastUsedAt).toBe("string");
  });

  it("does not mark a saved key invalid on transient 429/5xx errors whose text mentions unauthorized", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const ctx = (await resolveBackgroundLLMContext(USER))!;

    for (const status of [429, 502]) {
      let caught: unknown;
      try {
        await generateStructuredObject({
          ctx,
          tier: "fast",
          schema: z.object({ ok: z.boolean() }),
          system: "s",
          prompt: "p",
          maxRetries: 0,
          runner: async () => {
            throw Object.assign(new Error("upstream unauthorized proxy error"), { statusCode: status });
          },
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(LLMExecutionError);
      expect((caught as LLMExecutionError).code).not.toBe("LLM_AUTH_ERROR");
      await recordBackgroundLLMOutcome(USER, ctx, caught);
    }

    const stillHealthy = await getLLMCredentialMetadata(USER);
    expect(stillHealthy?.lastError).toBeUndefined();
    expect(await resolveBackgroundLLMContext(USER)).not.toBeNull();
  });
});

describe("key replacement race", () => {
  const NEW_KEY = "sk-ant-api03-replacementkey0987654321";
  const authError = () =>
    new LLMExecutionError("401 invalid api key", { status: 401, code: "LLM_AUTH_ERROR" });

  it("ignores outcomes recorded for a key that was replaced after it was resolved", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const staleCtx = (await resolveBackgroundLLMContext(USER))!;
    const before = JSON.stringify(Array.from(globalThis.__signalspecMemoryDb!.docs.entries()));

    await saveLLMCredential(USER, { provider: "anthropic", apiKey: NEW_KEY });
    const replaced = JSON.stringify(Array.from(globalThis.__signalspecMemoryDb!.docs.entries()));
    expect(replaced).not.toBe(before);

    await recordBackgroundLLMOutcome(USER, staleCtx, authError());
    await recordBackgroundLLMOutcome(USER, staleCtx, null);

    // New key untouched: no error stamp, no lastUsedAt, ciphertext/doc byte-identical.
    expect(JSON.stringify(Array.from(globalThis.__signalspecMemoryDb!.docs.entries()))).toBe(replaced);
    expect((await loadDecryptedLLMCredential(USER))?.apiKey).toBe(NEW_KEY);

    // A context resolved from the new key still records normally.
    const freshCtx = (await resolveBackgroundLLMContext(USER))!;
    await recordBackgroundLLMOutcome(USER, freshCtx, authError());
    expect((await getLLMCredentialMetadata(USER))?.lastError).toMatch(/rejected the saved key/);
  });

  it("does not record outcomes for contexts that did not come from the saved key", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const sessionCtx = { provider: "anthropic" as const, apiKey: KEY, modelFast: "f", modelDeep: "d", usedFallbackKey: false };
    await recordBackgroundLLMOutcome(USER, sessionCtx, authError());
    expect((await getLLMCredentialMetadata(USER))?.lastError).toBeUndefined();
  });
});

describe("interactive account fallback", () => {
  const request = (headers: Record<string, string> = {}) =>
    new NextRequest("http://127.0.0.1:3000/api/signals/run", { method: "POST", headers });

  it("accepts the account Vertex entitlement when X-LLM-Provider is vertex without the cookie", async () => {
    const vertexReq = request({ "x-llm-provider": "vertex", "x-llm-model-fast": "gemini-custom" });
    await expect(resolveInteractiveLLMContext(vertexReq, USER)).rejects.toBeInstanceOf(
      VertexPaymentRequiredError,
    );
    await expect(resolveInteractiveLLMContext(vertexReq, undefined)).rejects.toBeInstanceOf(
      VertexPaymentRequiredError,
    );

    await saveAccountVertexEntitlement(USER, createVertexEntitlementPayload());
    const resolved = await resolveInteractiveLLMContext(vertexReq, USER);
    expect(resolved.viaAccount).toBe(true);
    expect(resolved.ctx).toMatchObject({ provider: "vertex", modelFast: "gemini-custom" });
  });

  it("reports viaAccount only for the saved-key fallback, never for session keys", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const fallback = await resolveInteractiveLLMContext(request(), USER);
    expect(fallback).toMatchObject({ viaAccount: true, ctx: { provider: "anthropic", apiKey: KEY } });

    const session = await resolveInteractiveLLMContext(
      request({ "x-llm-api-key": "sk-ant-api03-sessionkey1234567890", "x-llm-provider": "anthropic" }),
      USER,
    );
    expect(session.viaAccount).toBe(false);
  });

  it("records the saved key's outcome for fallback runs only", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    const { ctx } = await resolveInteractiveLLMContext(request(), USER);

    await withSavedKeyOutcome(undefined, ctx, async () => "ok");
    expect((await getLLMCredentialMetadata(USER))?.lastUsedAt).toBeUndefined();

    await withSavedKeyOutcome(USER, ctx, async () => "ok");
    expect(typeof (await getLLMCredentialMetadata(USER))?.lastUsedAt).toBe("string");

    await expect(
      withSavedKeyOutcome(USER, ctx, async () => {
        throw new LLMExecutionError("401", { status: 401, code: "LLM_AUTH_ERROR" });
      }),
    ).rejects.toBeInstanceOf(LLMExecutionError);
    expect((await getLLMCredentialMetadata(USER))?.lastError).toMatch(/rejected the saved key \(401\)/);
  });
});

describe("ingest lease", () => {
  it("blocks overlapping holders until release or expiry", async () => {
    const now = Date.now();
    expect(await acquireIngestLease("ws1", "tick_a", now)).toEqual({ acquired: true });
    expect(await acquireIngestLease("ws1", "tick_b", now)).toEqual({
      acquired: false,
      reason: "locked",
    });
    await releaseIngestLease("ws1", "tick_b");
    expect((await acquireIngestLease("ws1", "tick_b", now)).acquired).toBe(false);

    await releaseIngestLease("ws1", "tick_a");
    expect((await acquireIngestLease("ws1", "tick_b", now)).acquired).toBe(true);
    expect((await acquireIngestLease("ws1", "tick_c", now + 10 * 60_000)).acquired).toBe(true);
  });
});
