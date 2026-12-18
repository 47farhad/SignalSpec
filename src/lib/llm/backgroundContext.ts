/**
 * SignalSpec — Background (no user present) LLM context resolution.
 *
 * Priority: the account's opt-in saved BYOK key → server-side Vertex AI when the account
 * holds a valid mock-checkout entitlement → `null` (the project stays pending).
 */

import { DEFAULT_PROVIDER_MODELS } from "@/lib/constants";
import {
  getAccountVertexEntitlement,
  loadDecryptedLLMCredential,
  recordLLMCredentialUse,
} from "@/lib/db/llmCredentials";
import {
  LLMExecutionError,
  type LLMExecutionContext,
} from "@/lib/llm/structuredClient";

/** Saved-key fingerprint per resolved context, so outcomes never touch a replaced key. */
const savedKeyVersions = new WeakMap<LLMExecutionContext, string>();

/** Vertex context for an account holding a valid mock entitlement, or `null`. */
export async function resolveAccountVertexContext(
  githubUserId: string,
  models?: { fast?: string; deep?: string },
): Promise<LLMExecutionContext | null> {
  if (!(await getAccountVertexEntitlement(githubUserId))) return null;
  const defaults = DEFAULT_PROVIDER_MODELS.vertex;
  return {
    provider: "vertex",
    apiKey: "",
    modelFast: models?.fast || defaults.fast,
    modelDeep: models?.deep || defaults.deep,
    usedFallbackKey: false,
  };
}

export async function resolveBackgroundLLMContext(
  githubUserId: string,
): Promise<LLMExecutionContext | null> {
  const saved = await loadDecryptedLLMCredential(githubUserId);
  if (saved) {
    const defaults = DEFAULT_PROVIDER_MODELS[saved.provider];
    const ctx: LLMExecutionContext = {
      provider: saved.provider,
      apiKey: saved.apiKey,
      modelFast: saved.modelFast || defaults.fast,
      modelDeep: saved.modelDeep || defaults.deep,
      usedFallbackKey: false,
    };
    savedKeyVersions.set(ctx, saved.version);
    return ctx;
  }

  return resolveAccountVertexContext(githubUserId);
}

/**
 * Surfaces the outcome of a run on the saved key (`lastUsedAt` / `lastError`).
 * Only provider auth failures mark the key as broken; transient errors are not recorded.
 * No-op for contexts that did not come from the saved key (e.g. Vertex, session keys).
 */
export async function recordBackgroundLLMOutcome(
  githubUserId: string,
  ctx: LLMExecutionContext,
  error: unknown | null,
): Promise<void> {
  if (ctx.provider === "vertex") return;
  const version = savedKeyVersions.get(ctx);
  if (!version) return;
  if (!error) {
    await recordLLMCredentialUse(githubUserId, null, version);
    return;
  }
  if (error instanceof LLMExecutionError && error.code === "LLM_AUTH_ERROR") {
    await recordLLMCredentialUse(
      githubUserId,
      `The ${ctx.provider} provider rejected the saved key (${error.status}). Update or delete it.`,
      version,
    );
  }
}

/**
 * Runs an interactive pipeline and records its outcome on the saved key when `accountUserId` is set
 * (i.e. the run fell back to the account's saved key). Recording failures never mask the run result.
 */
export async function withSavedKeyOutcome<T>(
  accountUserId: string | undefined,
  ctx: LLMExecutionContext,
  run: () => Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (err) {
    if (accountUserId) await recordBackgroundLLMOutcome(accountUserId, ctx, err).catch(() => {});
    throw err;
  }
  if (accountUserId) await recordBackgroundLLMOutcome(accountUserId, ctx, null).catch(() => {});
  return result;
}
