/**
 * SignalSpec — Stateless BYOK Multi-Provider Structured LLM Client
 *
 * Uses Vercel AI SDK (`generateObject`) across Anthropic, Google Gemini, OpenAI,
 * and Vertex AI (ADC auth, gated by the server-verified mock paid entitlement cookie).
 * Enforces:
 *  - Strict stateless per-request BYOK header transport (never persisted)
 *  - Forbidden `claude.ai` consumer OAuth session token guard (`sk-ant-oat...`, `CLAUDE_CODE_OAUTH_TOKEN`)
 *  - Optional passcode-gated fallback Gemini key protected by Firestore rate limits
 *  - Aggressive secret redaction on every thrown error & stack trace
 *  - Single retry on transient schema/rate errors
 *  - Deterministic test seam (`setMockStructuredGeneratorForTests`)
 */

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import { createOpenAI } from "@ai-sdk/openai";
import { generateObject, type LanguageModelV1 } from "ai";
import type { NextRequest } from "next/server";
import type { z } from "zod";
import {
  DEFAULT_PROVIDER_MODELS,
  LLM_CALL_TIMEOUT_MS,
  LLM_HEADERS,
  VERTEX_DEFAULT_LOCATION,
} from "@/lib/constants";
import { consumeFallbackRateLimit } from "@/lib/db/firestore";
import {
  readVertexEntitlement,
  redactSecrets,
  verifyBearerTokenConstantTime,
} from "@/lib/security/crypto";
import type { LLMProviderId } from "@/types/signalspec";

// ============================================================================
// 1. Types & Typed Error Classes
// ============================================================================

export type LLMModelTier = "fast" | "deep";

export interface LLMExecutionContext {
  provider: LLMProviderId;
  apiKey: string;
  modelFast: string;
  modelDeep: string;
  usedFallbackKey: boolean;
}

export class ForbiddenConsumerOAuthTokenError extends Error {
  readonly status = 400 as const;
  readonly code = "FORBIDDEN_CONSUMER_OAUTH_TOKEN" as const;

  constructor(
    message = "Consumer claude.ai OAuth session tokens (e.g. sk-ant-oat... / CLAUDE_CODE_OAUTH_TOKEN) are strictly forbidden. Provide a standard Anthropic, Google Gemini, or OpenAI Console API key in BYOK Settings.",
  ) {
    super(message);
    this.name = "ForbiddenConsumerOAuthTokenError";
  }
}

export class MissingLLMKeyError extends Error {
  readonly status = 401 as const;
  readonly code = "MISSING_LLM_KEY" as const;

  constructor(
    message = "No LLM API key provided. Configure a BYOK API key in Settings or supply a valid demo passcode.",
  ) {
    super(message);
    this.name = "MissingLLMKeyError";
  }
}

export class VertexPaymentRequiredError extends Error {
  readonly status = 402 as const;
  readonly code = "VERTEX_PAYMENT_REQUIRED" as const;

  constructor(
    message = "Vertex AI is a paid feature. Complete the test-mode checkout in LLM Settings to unlock it.",
  ) {
    super(message);
    this.name = "VertexPaymentRequiredError";
  }
}

export class DemoRateLimitExceededError extends Error {
  readonly status = 429 as const;
  readonly code = "DEMO_RATE_LIMIT_EXCEEDED" as const;

  constructor(
    message = "Demo fallback rate limit exceeded. Configure your own API key in BYOK Settings to continue.",
  ) {
    super(message);
    this.name = "DemoRateLimitExceededError";
  }
}

export class LLMExecutionError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(
    message: string,
    options?: { status?: number; code?: string; retryable?: boolean },
  ) {
    super(redactSecrets(message));
    this.name = "LLMExecutionError";
    this.status = options?.status ?? 502;
    this.code = options?.code ?? "LLM_EXECUTION_FAILED";
    this.retryable = options?.retryable ?? true;
    // Sanitize stack trace to guarantee no secrets survive in diagnostics
    if (this.stack) {
      this.stack = redactSecrets(this.stack);
    }
  }
}

// ============================================================================
// 2. Forbidden Consumer OAuth Token Guard & Header Resolution
// ============================================================================

const FORBIDDEN_CONSUMER_OAUTH_PATTERNS: readonly RegExp[] = [
  /^sk-ant-oat/i,
  /^sk-ant-ort/i,
  /^sk-ant-sid/i,
  /sessionKey=sk-ant-sid/i,
  /CLAUDE_CODE_OAUTH_TOKEN/i,
];

/**
 * Detects forbidden `claude.ai` consumer OAuth / session tokens that must NEVER
 * be accepted, proxied, or stored by SignalSpec.
 */
export function isForbiddenConsumerOAuthToken(rawKey: string): boolean {
  if (!rawKey) return false;
  const trimmed = rawKey.trim().replace(/^Bearer\s+/i, "").trim();
  if (!trimmed) return false;
  return FORBIDDEN_CONSUMER_OAUTH_PATTERNS.some((rx) => rx.test(trimmed));
}

function isValidProviderId(value: string): value is LLMProviderId {
  return value === "anthropic" || value === "google" || value === "openai";
}

function inferProviderFromKey(apiKey: string): LLMProviderId {
  if (/^sk-ant-/i.test(apiKey)) return "anthropic";
  if (/^AIza/i.test(apiKey)) return "google";
  if (/^sk-/i.test(apiKey)) return "openai";
  return "anthropic";
}

function extractClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const firstHop = xff.split(",")[0]?.trim();
    if (firstHop) return firstHop;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}

/**
 * Resolves the stateless per-request LLM provider, API key, and model tiers.
 *
 * Order of precedence:
 *  1. Reject forbidden `claude.ai` consumer OAuth session tokens with HTTP 400.
 *  2. `X-LLM-Provider: vertex` requires a valid encrypted entitlement cookie
 *     (else `VertexPaymentRequiredError`, HTTP 402); any API key is ignored.
 *  3. Use caller's BYOK `X-LLM-Api-Key` + `X-LLM-Provider` + optional tier overrides.
 *  4. If `X-LLM-Api-Key` is absent, verify optional `X-Demo-Passcode` against
 *     `DEMO_PASSCODE` in constant time and enforce Firestore fallback rate limits.
 *  5. Otherwise throw `MissingLLMKeyError` (HTTP 401).
 */
export async function resolveLLMExecutionContext(
  req: NextRequest,
): Promise<LLMExecutionContext> {
  const rawApiKey = req.headers.get(LLM_HEADERS.API_KEY)?.trim() ?? "";
  const rawProvider = (
    req.headers.get(LLM_HEADERS.PROVIDER)?.trim() ?? ""
  ).toLowerCase();
  const rawModelFast = req.headers.get(LLM_HEADERS.MODEL_FAST)?.trim() ?? "";
  const rawModelDeep = req.headers.get(LLM_HEADERS.MODEL_DEEP)?.trim() ?? "";
  const rawDemoPasscode =
    req.headers.get(LLM_HEADERS.DEMO_PASSCODE)?.trim() ?? "";

  if (isForbiddenConsumerOAuthToken(rawApiKey)) {
    throw new ForbiddenConsumerOAuthTokenError();
  }

  if (rawProvider === "vertex") {
    if (!readVertexEntitlement(req)) {
      throw new VertexPaymentRequiredError();
    }
    const vertexDefaults = DEFAULT_PROVIDER_MODELS.vertex;
    return {
      provider: "vertex",
      apiKey: "",
      modelFast: rawModelFast || vertexDefaults.fast,
      modelDeep: rawModelDeep || vertexDefaults.deep,
      usedFallbackKey: false,
    };
  }

  if (rawApiKey.length > 0) {
    const provider: LLMProviderId = isValidProviderId(rawProvider)
      ? rawProvider
      : inferProviderFromKey(rawApiKey);
    const defaults = DEFAULT_PROVIDER_MODELS[provider];

    return {
      provider,
      apiKey: rawApiKey,
      modelFast: rawModelFast || defaults.fast,
      modelDeep: rawModelDeep || defaults.deep,
      usedFallbackKey: false,
    };
  }

  const expectedPasscode = process.env.DEMO_PASSCODE?.trim() ?? "";
  const fallbackGeminiKey = process.env.DEMO_FALLBACK_GEMINI_KEY?.trim() ?? "";

  if (
    rawDemoPasscode.length > 0 &&
    expectedPasscode.length > 0 &&
    fallbackGeminiKey.length > 0 &&
    verifyBearerTokenConstantTime(expectedPasscode, rawDemoPasscode)
  ) {
    const clientIp = extractClientIp(req);
    const rateLimit = await consumeFallbackRateLimit(clientIp);
    if (!rateLimit.allowed) {
      throw new DemoRateLimitExceededError(rateLimit.reason);
    }

    const googleDefaults = DEFAULT_PROVIDER_MODELS.google;
    return {
      provider: "google",
      apiKey: fallbackGeminiKey,
      modelFast: googleDefaults.fast,
      modelDeep: googleDefaults.deep,
      usedFallbackKey: true,
    };
  }

  throw new MissingLLMKeyError();
}

// ============================================================================
// 3. Provider Model Factory, Redaction & Structured Object Execution
// ============================================================================

function createLanguageModel(
  ctx: LLMExecutionContext,
  tier: LLMModelTier,
): LanguageModelV1 {
  const modelId = tier === "fast" ? ctx.modelFast : ctx.modelDeep;

  switch (ctx.provider) {
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey: ctx.apiKey });
      return anthropic(modelId);
    }
    case "google": {
      const google = createGoogleGenerativeAI({ apiKey: ctx.apiKey });
      return google(modelId);
    }
    case "openai": {
      const openai = createOpenAI({ apiKey: ctx.apiKey });
      return openai(modelId);
    }
    case "vertex": {
      const project =
        process.env.GOOGLE_VERTEX_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
      const location =
        process.env.GOOGLE_VERTEX_LOCATION || VERTEX_DEFAULT_LOCATION;
      const vertex = createVertex({
        project,
        location,
        ...(location === "global" && project
          ? {
              baseURL: `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google`,
            }
          : {}),
      });
      return vertex(modelId);
    }
  }
}

/**
 * Gemini 3.x loops or degrades below its default temperature of 1.0 (Google guidance); a
 * temperature-0 call ran to ~63k output tokens in 263 s. Never lower it for those models.
 */
function resolveTemperature(
  ctx: LLMExecutionContext,
  tier: LLMModelTier,
  requested: number,
): number {
  const modelId = tier === "fast" ? ctx.modelFast : ctx.modelDeep;
  const isGemini3 =
    (ctx.provider === "vertex" || ctx.provider === "google") && /^gemini-3/i.test(modelId);
  return isGemini3 ? 1 : requested;
}

/**
 * Scrubs both regex-recognized secret patterns AND the literal active BYOK /
 * fallback keys (even synthetic non-standard strings) from error text.
 */
function scrubErrorMessage(rawMessage: string, ctx: LLMExecutionContext): string {
  let sanitized = rawMessage || "LLM structured generation failed.";

  const literalsToScrub = [
    ctx.apiKey,
    process.env.DEMO_FALLBACK_GEMINI_KEY?.trim() ?? "",
  ].filter((secret) => secret.length >= 6);

  for (const secret of literalsToScrub) {
    if (sanitized.includes(secret)) {
      sanitized = sanitized.split(secret).join("[REDACTED_API_KEY]");
    }
  }

  return redactSecrets(sanitized);
}

function classifyProviderError(err: unknown): {
  status: number;
  code: string;
  retryable: boolean;
} {
  const anyErr = err as {
    statusCode?: number;
    status?: number;
    name?: string;
    message?: string;
  };
  const status = anyErr?.statusCode ?? anyErr?.status;
  const msg = (anyErr?.message ?? "").toLowerCase();
  const name = (anyErr?.name ?? "").toLowerCase();

  if (name === "aborterror" || name === "timeouterror" || msg.includes("aborted")) {
    return { status: 504, code: "LLM_ABORTED", retryable: false };
  }
  if (
    status === 401 ||
    status === 403 ||
    ((status === undefined || status === 400) &&
      (msg.includes("invalid api key") || msg.includes("unauthorized")))
  ) {
    return { status: 401, code: "LLM_AUTH_ERROR", retryable: false };
  }
  if (status === 429 || msg.includes("rate limit") || msg.includes("too many requests") || msg.includes("quota")) {
    return { status: 429, code: "LLM_RATE_LIMITED", retryable: true };
  }
  if (
    name.includes("noobjectgenerated") ||
    name.includes("typevalidation") ||
    name.includes("zoderror") ||
    msg.includes("schema") ||
    msg.includes("json")
  ) {
    return { status: 502, code: "LLM_SCHEMA_VALIDATION_ERROR", retryable: true };
  }
  if (typeof status === "number" && status >= 500) {
    return { status: 502, code: "LLM_PROVIDER_UNAVAILABLE", retryable: true };
  }
  if (msg.includes("timeout") || msg.includes("econnreset") || msg.includes("fetch failed")) {
    return { status: 504, code: "LLM_TIMEOUT", retryable: true };
  }

  return { status: 502, code: "LLM_EXECUTION_FAILED", retryable: true };
}

export interface GenerateStructuredObjectParams<T> {
  ctx: LLMExecutionContext;
  tier: LLMModelTier;
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  temperature?: number;
  maxRetries?: number;
  stage?: string;
  abortSignal?: AbortSignal;
  /** Per-attempt provider timeout (defaults to `LLM_CALL_TIMEOUT_MS`). */
  timeoutMs?: number;
  runner?: StructuredGeneratorFn;
}

export type StructuredGeneratorFn = <T>(
  params: Omit<GenerateStructuredObjectParams<T>, "runner" | "timeoutMs">,
) => Promise<T>;

let mockStructuredGeneratorForTests: StructuredGeneratorFn | null = null;

/**
 * Test seam allowing Vitest suites to inject a deterministic structured
 * generator without making external LLM HTTP calls.
 */
export function setMockStructuredGeneratorForTests(
  fn: StructuredGeneratorFn | null,
): void {
  mockStructuredGeneratorForTests = fn;
}

/**
 * Invokes the configured BYOK LLM provider via Vercel AI SDK `generateObject`
 * with deterministic defaults (`temperature: 0`), single retry on transient
 * schema/rate errors, and guaranteed secret redaction on every failure path.
 */
export async function generateStructuredObject<T>(
  params: GenerateStructuredObjectParams<T>,
): Promise<T> {
  const temperature = resolveTemperature(params.ctx, params.tier, params.temperature ?? 0);
  const timeoutMs = params.timeoutMs ?? LLM_CALL_TIMEOUT_MS;
  const maxRetries = Math.max(0, params.maxRetries ?? 1);
  const activeRunner = params.runner ?? mockStructuredGeneratorForTests;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (params.abortSignal?.aborted) {
      throw new LLMExecutionError("LLM request aborted.", {
        status: 504,
        code: "LLM_ABORTED",
        retryable: false,
      });
    }
    let timeoutSignal: AbortSignal | undefined;
    try {
      if (activeRunner) {
        const result = await activeRunner<T>({
          ctx: params.ctx,
          tier: params.tier,
          schema: params.schema,
          system: params.system,
          prompt: params.prompt,
          temperature,
          maxRetries,
          stage: params.stage,
          abortSignal: params.abortSignal,
        });
        return params.schema.parse(result);
      }

      const model = createLanguageModel(params.ctx, params.tier);
      timeoutSignal = AbortSignal.timeout(timeoutMs);
      const { object, finishReason } = await generateObject({
        model,
        schema: params.schema,
        system: params.system,
        prompt: params.prompt,
        temperature,
        // Handle retries explicitly so we redact and classify uniformly.
        maxRetries: 0,
        abortSignal: params.abortSignal
          ? AbortSignal.any([params.abortSignal, timeoutSignal])
          : timeoutSignal,
      });

      // A max-token cutoff can still parse (e.g. `{"signals":[]}` + runaway whitespace): never trust it.
      if (finishReason === "length") {
        throw new LLMExecutionError(
          "LLM output hit the token limit before completing; result discarded.",
          { status: 502, code: "LLM_OUTPUT_TRUNCATED", retryable: false },
        );
      }

      return object;
    } catch (err) {
      lastError = err;
      if (err instanceof LLMExecutionError && err.code === "LLM_OUTPUT_TRUNCATED") {
        throw err;
      }
      if (params.abortSignal?.aborted) {
        const rawMsg =
          err instanceof Error ? err.message : String(err ?? "LLM request aborted.");
        throw new LLMExecutionError(scrubErrorMessage(rawMsg, params.ctx), {
          status: 504,
          code: "LLM_ABORTED",
          retryable: false,
        });
      }
      if (timeoutSignal?.aborted) {
        throw new LLMExecutionError(
          `LLM request timed out after ${Math.round(timeoutMs / 1000)} s.`,
          { status: 504, code: "LLM_TIMEOUT", retryable: false },
        );
      }
      const classification = classifyProviderError(err);

      if (!classification.retryable || attempt >= maxRetries) {
        const rawMsg =
          err instanceof Error ? err.message : String(err ?? "Unknown LLM error");
        const safeMsg = scrubErrorMessage(rawMsg, params.ctx);
        throw new LLMExecutionError(safeMsg, classification);
      }
    }
  }

  const fallbackMsg = scrubErrorMessage(
    lastError instanceof Error ? lastError.message : "LLM execution failed.",
    params.ctx,
  );
  throw new LLMExecutionError(fallbackMsg, classifyProviderError(lastError));
}
