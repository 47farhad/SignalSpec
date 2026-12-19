import { beforeEach, describe, expect, it } from "vitest";
import { BILLING } from "@/lib/constants";
import {
  addOneMonth,
  claimAnonSession,
  consumeHostedAllowanceTx,
  fulfillCheckout,
  getAnonUsage,
  getBillingAccount,
  nextUtcMonthStart,
  saveBillingAccount,
} from "@/lib/db/billing";
import {
  createWorkspace,
  listProjectsForUser,
  resetMemoryDbForTests,
} from "@/lib/db/firestore";

const USER = "555111";

beforeEach(() => {
  delete process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.K_SERVICE;
  resetMemoryDbForTests();
});

describe("billing db helpers", () => {
  it("rolls over Free accounts lazily and persists the reset", async () => {
    const jan = Date.UTC(2026, 0, 15);
    const feb = Date.UTC(2026, 1, 2);
    await saveBillingAccount(USER, {
      plan: "free",
      periodCreditsUsed: 3,
      periodEndsAt: nextUtcMonthStart(jan),
      topUpCredits: 5,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      updatedAt: new Date(jan).toISOString(),
    });

    const rolled = await getBillingAccount(USER, feb);
    expect(rolled.periodCreditsUsed).toBe(0);
    expect(rolled.topUpCredits).toBe(5);
    expect(rolled.periodEndsAt).toBe(nextUtcMonthStart(feb));
  });

  it("clamps month-end days in addOneMonth", () => {
    const jan31 = Date.UTC(2026, 0, 31, 12, 0, 0);
    const feb = new Date(addOneMonth(jan31));
    expect(feb.getUTCFullYear()).toBe(2026);
    expect(feb.getUTCMonth()).toBe(1);
    expect(feb.getUTCDate()).toBe(28);
  });

  it("fulfils pro and topup idempotently", async () => {
    const now = Date.UTC(2026, 5, 10);
    const first = await fulfillCheckout({
      githubUserId: USER,
      sessionId: "cs_test_pro1",
      kind: "pro",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      nowMs: now,
    });
    expect(first.alreadyFulfilled).toBe(false);
    expect(first.account.plan).toBe("pro");
    expect(first.account.periodEndsAt).toBe(addOneMonth(now));

    const dup = await fulfillCheckout({
      githubUserId: USER,
      sessionId: "cs_test_pro1",
      kind: "pro",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      nowMs: now + 10_000,
    });
    expect(dup.alreadyFulfilled).toBe(true);
    expect(dup.account.periodEndsAt).toBe(first.account.periodEndsAt);

    const topup1 = await fulfillCheckout({
      githubUserId: USER,
      sessionId: "cs_test_top1",
      kind: "topup",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      nowMs: now,
    });
    expect(topup1.account.topUpCredits).toBe(BILLING.TOPUP_CREDITS);

    const topupDup = await fulfillCheckout({
      githubUserId: USER,
      sessionId: "cs_test_top1",
      kind: "topup",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      nowMs: now,
    });
    expect(topupDup.alreadyFulfilled).toBe(true);
    expect(topupDup.account.topUpCredits).toBe(BILLING.TOPUP_CREDITS);
  });

  it("claims unexpired anon workspaces and merges anon usage exactly once", async () => {
    const anonId = "anon_claim_1";
    const liveWs = await createWorkspace({
      ownerType: "anon",
      ownerId: anonId,
      repoSource: "public",
      repoFullName: "acme/live",
    });
    const secondWs = await createWorkspace({
      ownerType: "anon",
      ownerId: anonId,
      repoSource: "public",
      repoFullName: "acme/second",
    });
    const debit = await consumeHostedAllowanceTx({
      anonSessionId: anonId,
      kind: "spec",
    });
    expect(debit.ok).toBe(true);

    const claimed = await claimAnonSession(anonId, USER);
    expect(claimed.sort()).toEqual([liveWs.id, secondWs.id].sort());

    const projects = await listProjectsForUser(USER);
    expect(projects.map((p) => p.id).sort()).toEqual([liveWs.id, secondWs.id].sort());
    expect(projects.every((p) => p.expiresAt === null)).toBe(true);

    expect((await getBillingAccount(USER)).periodCreditsUsed).toBe(1);
    expect((await getAnonUsage(anonId))?.claimedBy).toBe(USER);

    // Calling claim again does not double-count usage.
    await claimAnonSession(anonId, USER);
    expect((await getBillingAccount(USER)).periodCreditsUsed).toBe(1);
  });
});
