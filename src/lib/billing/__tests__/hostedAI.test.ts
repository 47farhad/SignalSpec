import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeHostedAI, HostedAIError } from "@/lib/billing/hostedAI";
import { getBillingStatus, isProActive } from "@/lib/billing/plan";
import { BILLING, DEFAULT_PROVIDER_MODELS } from "@/lib/constants";
import { getBillingAccount, saveBillingAccount } from "@/lib/db/billing";
import { resetMemoryDbForTests } from "@/lib/db/firestore";

const USER = "100200";
const originalEnv = { ...process.env };

function reqFromIp(ip: string): NextRequest {
  return new NextRequest("http://127.0.0.1:3000/api/signals/run", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
  });
}

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.K_SERVICE;
  process.env.STRIPE_SECRET_KEY = "sk_test_12345";
  resetMemoryDbForTests();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...originalEnv };
});

describe("consumeHostedAI", () => {
  it("requires a GitHub or anon session", async () => {
    await expect(consumeHostedAI({ kind: "analysis" })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(HostedAIError);
      expect(err).toMatchObject({ status: 401, code: "SIGN_IN_REQUIRED", plan: "anon" });
      return true;
    });
  });

  it("enforces anon 1-spec allowance and refunds on failure", async () => {
    const grant = await consumeHostedAI({
      req: reqFromIp("203.0.113.1"),
      anonSessionId: "anon_one",
      kind: "spec",
    });
    expect(grant.ctx.provider).toBe("vertex");
    expect(grant.ctx.modelDeep).toBe(BILLING.FREE_HOSTED_MODELS.deep);

    await expect(
      consumeHostedAI({ req: reqFromIp("203.0.113.1"), anonSessionId: "anon_one", kind: "spec" }),
    ).rejects.toMatchObject({ status: 402, code: "CREDITS_EXHAUSTED", plan: "anon" });

    await grant.refund();
    await grant.refund(); // idempotent
    expect((await getBillingStatus({ anonSessionId: "anon_one" })).credits.remaining).toBe(1);
  });

  it("debits period allowance before top-up and refunds back to the exact source", async () => {
    const now = Date.UTC(2026, 5, 10);
    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: BILLING.PRO_MONTHLY_SPECS - 1,
      periodEndsAt: Date.UTC(2026, 6, 10),
      topUpCredits: 50,
      stripeCustomerId: "cus_test_1",
      stripeSubscriptionId: "sub_test_1",
      updatedAt: new Date(now).toISOString(),
    });

    const periodGrant = await consumeHostedAI({ githubUserId: USER, kind: "spec", nowMs: now });
    expect(periodGrant.ctx.modelDeep).toBe(DEFAULT_PROVIDER_MODELS.vertex.deep);
    let acct = await getBillingAccount(USER, now);
    expect(acct.periodCreditsUsed).toBe(BILLING.PRO_MONTHLY_SPECS);
    expect(acct.topUpCredits).toBe(50);

    const topUpGrant = await consumeHostedAI({ githubUserId: USER, kind: "spec", nowMs: now });
    acct = await getBillingAccount(USER, now);
    expect(acct.topUpCredits).toBe(49);

    await topUpGrant.refund();
    acct = await getBillingAccount(USER, now);
    expect(acct.topUpCredits).toBe(50);
    expect(acct.periodCreditsUsed).toBe(BILLING.PRO_MONTHLY_SPECS);

    await periodGrant.refund();
    acct = await getBillingAccount(USER, now);
    expect(acct.periodCreditsUsed).toBe(BILLING.PRO_MONTHLY_SPECS - 1);
    expect(acct.topUpCredits).toBe(50);
  });

  it("blocks a second anon session from the same IP once IP cap is hit", async () => {
    const now = Date.UTC(2026, 5, 10);
    for (let i = 0; i < BILLING.ANON_IP_ACTIONS_PER_DAY; i++) {
      await consumeHostedAI({
        req: reqFromIp("198.51.100.42"),
        anonSessionId: `anon_s_${i}`,
        kind: "analysis",
        nowMs: now,
      });
    }
    await expect(
      consumeHostedAI({
        req: reqFromIp("198.51.100.42"),
        anonSessionId: "anon_fresh_cookie",
        kind: "spec",
        nowMs: now,
      }),
    ).rejects.toMatchObject({ status: 429, code: "HOSTED_AI_DAILY_LIMIT" });
  });

  it("enforces separate global daily caps for free and pro", async () => {
    const now = Date.UTC(2026, 5, 10);
    for (let i = 0; i < BILLING.GLOBAL_FREE_ACTIONS_PER_DAY; i++) {
      await consumeHostedAI({
        githubUserId: String(1000 + i),
        kind: "analysis",
        nowMs: now,
      });
    }
    await expect(
      consumeHostedAI({ githubUserId: "99999", kind: "analysis", nowMs: now }),
    ).rejects.toMatchObject({ status: 429, code: "HOSTED_AI_DAILY_LIMIT", plan: "free" });

    // Pro uses the separate global_pro bucket and succeeds.
    await saveBillingAccount("77777", {
      plan: "pro",
      periodCreditsUsed: 0,
      periodEndsAt: Date.UTC(2026, 6, 10),
      topUpCredits: 0,
      stripeCustomerId: "cus_p",
      stripeSubscriptionId: "sub_p",
      updatedAt: new Date(now).toISOString(),
    });
    const proGrant = await consumeHostedAI({
      githubUserId: "77777",
      kind: "analysis",
      nowMs: now,
    });
    expect(proGrant.ctx.modelDeep).toBe(DEFAULT_PROVIDER_MODELS.vertex.deep);
  });
});

describe("lazy Pro renewal", () => {
  it("extends active subscriptions and resets usage", async () => {
    const pastEnd = Date.UTC(2026, 4, 10);
    const now = Date.UTC(2026, 5, 15);
    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: 80,
      periodEndsAt: pastEnd,
      topUpCredits: 25,
      stripeCustomerId: "cus_r",
      stripeSubscriptionId: "sub_r",
      updatedAt: new Date(pastEnd).toISOString(),
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "active" }), { status: 200 }),
    );

    const status = await getBillingStatus({ githubUserId: USER }, now);
    expect(status.plan).toBe("pro");
    expect(status.credits).toEqual({ allowance: 100, used: 0, topUp: 25, remaining: 125 });
    expect(status.periodEndsAt).toBeGreaterThan(now);
  });

  it("downgrades canceled subscriptions to Free while keeping topUpCredits", async () => {
    const pastEnd = Date.UTC(2026, 4, 10);
    const now = Date.UTC(2026, 5, 15);
    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: 80,
      periodEndsAt: pastEnd,
      topUpCredits: 25,
      stripeCustomerId: "cus_c",
      stripeSubscriptionId: "sub_c",
      updatedAt: new Date(pastEnd).toISOString(),
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "canceled" }), { status: 200 }),
    );

    expect(await isProActive(USER, now)).toBe(false);
    const acct = await getBillingAccount(USER, now);
    expect(acct.plan).toBe("free");
    expect(acct.topUpCredits).toBe(25);
    expect(acct.stripeSubscriptionId).toBeNull();
    expect(acct.stripeCustomerId).toBe("cus_c");
  });

  it("keeps Pro unchanged when Stripe check fails", async () => {
    const pastEnd = Date.UTC(2026, 4, 10);
    const now = Date.UTC(2026, 5, 15);
    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: 80,
      periodEndsAt: pastEnd,
      topUpCredits: 10,
      stripeCustomerId: "cus_f",
      stripeSubscriptionId: "sub_f",
      updatedAt: new Date(pastEnd).toISOString(),
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("down", { status: 500 }),
    );

    const status = await getBillingStatus({ githubUserId: USER }, now);
    expect(status.plan).toBe("pro");
    expect(status.credits.used).toBe(80);
  });
});
