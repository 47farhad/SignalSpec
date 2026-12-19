import { NextResponse } from "next/server";
import { BILLING } from "@/lib/constants";
import {
  downgradeProToFree,
  extendProBillingPeriod,
  getAnonUsage,
  getBillingAccount,
} from "@/lib/db/billing";
import { getSubscriptionStatus, isStripeConfigured } from "@/lib/billing/stripe";
import type { BillingStatus, PaymentRequiredBody, PlanFeature } from "@/types/signalspec";

const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due"]);

export async function getBillingStatus(
  v: { githubUserId?: string; anonSessionId?: string },
  nowMs: number = Date.now(),
): Promise<BillingStatus> {
  const stripeConfigured = isStripeConfigured();

  if (v.githubUserId) {
    let account = await getBillingAccount(v.githubUserId, nowMs);

    if (
      account.plan === "pro" &&
      nowMs >= account.periodEndsAt &&
      account.stripeSubscriptionId &&
      stripeConfigured
    ) {
      try {
        const subStatus = await getSubscriptionStatus(account.stripeSubscriptionId);
        if (ACTIVE_SUBSCRIPTION_STATUSES.has(subStatus)) {
          account = await extendProBillingPeriod(v.githubUserId, nowMs);
        } else {
          account = await downgradeProToFree(v.githubUserId, nowMs);
        }
      } catch {
        // Leave the account unchanged and retry on the next read.
      }
    }

    const allowance =
      account.plan === "pro" ? BILLING.PRO_MONTHLY_SPECS : BILLING.FREE_MONTHLY_SPECS;
    const used = Math.min(allowance, Math.max(0, account.periodCreditsUsed));
    const topUp = Math.max(0, account.topUpCredits);
    const remaining = Math.max(0, allowance - used) + topUp;

    return {
      plan: account.plan,
      signedIn: true,
      credits: { allowance, used, topUp, remaining },
      periodEndsAt: account.periodEndsAt,
      stripeConfigured,
      hasBillingAccount: Boolean(account.stripeCustomerId),
    };
  }

  if (v.anonSessionId) {
    const usage = await getAnonUsage(v.anonSessionId);
    const allowance = BILLING.ANON_FREE_SPECS;
    const used = Math.min(allowance, Math.max(0, usage?.specsUsed ?? 0));
    const remaining = Math.max(0, allowance - used);

    return {
      plan: "anon",
      signedIn: false,
      credits: { allowance, used, topUp: 0, remaining },
      periodEndsAt: null,
      stripeConfigured,
      hasBillingAccount: false,
    };
  }

  return {
    plan: "anon",
    signedIn: false,
    credits: {
      allowance: BILLING.ANON_FREE_SPECS,
      used: 0,
      topUp: 0,
      remaining: BILLING.ANON_FREE_SPECS,
    },
    periodEndsAt: null,
    stripeConfigured,
    hasBillingAccount: false,
  };
}

export async function isProActive(
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const status = await getBillingStatus({ githubUserId }, nowMs);
  return status.plan === "pro";
}

const PRO_REQUIRED_MESSAGES: Record<PlanFeature, string> = {
  private_repos: "Private repositories are a Pro feature.",
  projects: "Free includes one project. Upgrade to Pro for unlimited projects.",
  background: "Watching feedback is a Pro feature.",
  handoff: "One-click handoff is a Pro feature.",
  topup: "Spec packs are available on Pro.",
};

/** 402 PaymentRequiredBody `{ code: "PRO_REQUIRED", feature }`. */
export function proRequiredResponse(feature: PlanFeature): NextResponse {
  const body: PaymentRequiredBody = { error: PRO_REQUIRED_MESSAGES[feature], code: "PRO_REQUIRED", feature };
  return NextResponse.json(body, { status: 402, headers: { "Cache-Control": "no-store" } });
}

/** Only same-origin relative paths survive; anything else becomes `/projects`. */
export function sanitizeResumePath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) return "/projects";
  return /[\u0000-\u001F\u007F\\]/.test(raw) ? "/projects" : raw;
}
