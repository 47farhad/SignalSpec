import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getBillingStatus } from "@/lib/billing/plan";
import { BILLING, DEFAULT_PROVIDER_MODELS } from "@/lib/constants";
import { consumeHostedAllowanceTx, refundCreditTx } from "@/lib/db/billing";
import { hashIpAddress } from "@/lib/db/firestore";
import type { BillingPlan, HostedAIKind } from "@/types/signalspec";
import { extractClientIp, type LLMExecutionContext } from "@/lib/llm/structuredClient";

export class HostedAIError extends Error {
  constructor(
    readonly status: 401 | 402 | 429,
    readonly code: "SIGN_IN_REQUIRED" | "CREDITS_EXHAUSTED" | "HOSTED_AI_DAILY_LIMIT",
    readonly plan: BillingPlan,
    message: string,
  ) {
    super(message);
    this.name = "HostedAIError";
  }
}

export interface HostedAIGrant {
  ctx: LLMExecutionContext;
  refund: () => Promise<void>;
}

const CREDITS_EXHAUSTED_MESSAGES: Record<BillingPlan, string> = {
  anon: "You’ve used your free spec. Sign in to get 2 more this month.",
  free: "You’ve used your 3 free specs this month.",
  pro: "You’ve used this month’s specs. Add 50 more or use your own API key.",
};

const DAILY_LIMIT_MESSAGE =
  "Free AI is busy today. Try again tomorrow, or add your own API key — it’s always free.";

const SIGN_IN_REQUIRED_MESSAGE = "Start from the home page to try SignalSpec.";

/** Checks caps, debits a credit for "spec", and returns the hosted Vertex context (plan-specific models). `req` is used only for the anon IP hash. */
export async function consumeHostedAI(p: {
  req?: NextRequest;
  githubUserId?: string;
  anonSessionId?: string;
  kind: HostedAIKind;
  nowMs?: number;
}): Promise<HostedAIGrant> {
  const nowMs = p.nowMs ?? Date.now();
  if (!p.githubUserId && !p.anonSessionId) {
    throw new HostedAIError(401, "SIGN_IN_REQUIRED", "anon", SIGN_IN_REQUIRED_MESSAGE);
  }

  // Trigger lazy free rollover / Pro renewal check before debiting or choosing models.
  if (p.githubUserId) {
    await getBillingStatus({ githubUserId: p.githubUserId }, nowMs);
  }

  const ipHash = !p.githubUserId && p.req ? hashIpAddress(extractClientIp(p.req)) : undefined;
  const result = await consumeHostedAllowanceTx({
    githubUserId: p.githubUserId,
    anonSessionId: p.anonSessionId,
    ipHash,
    kind: p.kind,
    nowMs,
  });

  if (!result.ok) {
    if (result.code === "CREDITS_EXHAUSTED") {
      throw new HostedAIError(
        402,
        "CREDITS_EXHAUSTED",
        result.plan,
        CREDITS_EXHAUSTED_MESSAGES[result.plan],
      );
    }
    throw new HostedAIError(429, "HOSTED_AI_DAILY_LIMIT", result.plan, DAILY_LIMIT_MESSAGE);
  }

  const models =
    result.plan === "pro"
      ? { fast: DEFAULT_PROVIDER_MODELS.vertex.fast, deep: DEFAULT_PROVIDER_MODELS.vertex.deep }
      : BILLING.FREE_HOSTED_MODELS;

  const ctx: LLMExecutionContext = {
    provider: "vertex",
    apiKey: "",
    modelFast: models.fast,
    modelDeep: models.deep,
    usedFallbackKey: false,
  };

  let refunded = false;
  const refund = async (): Promise<void> => {
    if (refunded || result.debit.kind === "none") return;
    refunded = true;
    await refundCreditTx(result.debit, nowMs);
  };

  return { ctx, refund };
}

/** JSON `{ error, code, plan }` with `err.status`. */
export function hostedAIErrorResponse(err: HostedAIError): NextResponse {
  return NextResponse.json(
    { error: err.message, code: err.code, plan: err.plan },
    { status: err.status, headers: { "Cache-Control": "no-store" } },
  );
}
