/**
 * SignalSpec — Billing Ledger, Anonymous Usage & Hosted-AI Rate Limit Store
 *
 * Manages:
 *  - `users/{githubUserId}/billing/account`
 *  - `users/{githubUserId}/checkoutSessions/{stripeSessionId}`
 *  - `anonUsage/{anonSessionId}`
 *  - `rateLimits/hosted_*`
 */

import {
  ACCOUNT_COLLECTIONS,
  BILLING,
  BILLING_ACCOUNT_DOC_ID,
  FIRESTORE_COLLECTIONS,
} from "@/lib/constants";
import {
  claimAnonWorkspaces,
  evaluateBucket,
  type RateLimitDoc,
  readDoc,
  runDocTransaction,
  TenantIsolationError,
  writeDoc,
} from "@/lib/db/firestore";
import type {
  AnonUsageDoc,
  BillingAccountDoc,
  BillingPlan,
  CheckoutFulfillmentDoc,
  CheckoutKind,
  HostedAIKind,
} from "@/types/signalspec";

const SAFE_ID_REGEX = /^[A-Za-z0-9_-]+$/;

function assertSafeSegment(value: string, label: string): string {
  if (!value || !SAFE_ID_REGEX.test(value)) {
    throw new TenantIsolationError(`Invalid ${label} for billing document path.`);
  }
  return value;
}

function billingAccountPath(githubUserId: string): string {
  const uid = assertSafeSegment(githubUserId, "githubUserId");
  return `${FIRESTORE_COLLECTIONS.USERS}/${uid}/${ACCOUNT_COLLECTIONS.BILLING}/${BILLING_ACCOUNT_DOC_ID}`;
}

function checkoutSessionPath(githubUserId: string, sessionId: string): string {
  const uid = assertSafeSegment(githubUserId, "githubUserId");
  const sid = assertSafeSegment(sessionId, "sessionId");
  return `${FIRESTORE_COLLECTIONS.USERS}/${uid}/${ACCOUNT_COLLECTIONS.CHECKOUT_SESSIONS}/${sid}`;
}

function anonUsagePath(anonSessionId: string): string {
  const aid = assertSafeSegment(anonSessionId, "anonSessionId");
  return `${FIRESTORE_COLLECTIONS.ANON_USAGE}/${aid}`;
}

function hostedRateLimitPath(bucketId: string): string {
  return `${FIRESTORE_COLLECTIONS.RATE_LIMITS}/${bucketId}`;
}

export function nextUtcMonthStart(nowMs: number = Date.now()): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/** Advances a Unix ms timestamp by one calendar month (UTC), clamping month-end days. */
export function addOneMonth(nowMs: number): number {
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const targetYear = year + Math.floor(month / 12);
  const targetMonth = month % 12;
  const lastDayOfTarget = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const day = Math.min(d.getUTCDate(), lastDayOfTarget);
  return Date.UTC(
    targetYear,
    targetMonth,
    day,
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

function defaultBillingAccount(nowMs: number): BillingAccountDoc {
  return {
    plan: "free",
    periodCreditsUsed: 0,
    periodEndsAt: nextUtcMonthStart(nowMs),
    topUpCredits: 0,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function applyFreeRollover(
  doc: BillingAccountDoc,
  nowMs: number,
): { doc: BillingAccountDoc; changed: boolean } {
  if (doc.plan === "free" && nowMs >= doc.periodEndsAt) {
    return {
      doc: {
        ...doc,
        periodCreditsUsed: 0,
        periodEndsAt: nextUtcMonthStart(nowMs),
        updatedAt: new Date(nowMs).toISOString(),
      },
      changed: true,
    };
  }
  return { doc, changed: false };
}

/**
 * Loads `users/{githubUserId}/billing/account`. If a Free account's month has
 * rolled over, resets usage and persists it transactionally.
 */
export async function getBillingAccount(
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<BillingAccountDoc> {
  const path = billingAccountPath(githubUserId);
  const raw = await readDoc<BillingAccountDoc>(path);
  if (!raw) {
    return defaultBillingAccount(nowMs);
  }
  if (raw.plan !== "free" || nowMs < raw.periodEndsAt) {
    return raw;
  }
  return runDocTransaction(async (tx) => {
    const current = await tx.get<BillingAccountDoc>(path);
    if (!current) {
      return defaultBillingAccount(nowMs);
    }
    const rolled = applyFreeRollover(current, nowMs);
    if (rolled.changed) {
      tx.set(path, rolled.doc);
    }
    return rolled.doc;
  });
}

export async function saveBillingAccount(
  githubUserId: string,
  doc: BillingAccountDoc,
): Promise<void> {
  await writeDoc(billingAccountPath(githubUserId), doc);
}

/** Extends a lapsed Pro period by whole months until it is in the future and resets usage. */
export async function extendProBillingPeriod(
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<BillingAccountDoc> {
  const path = billingAccountPath(githubUserId);
  return runDocTransaction(async (tx) => {
    const current = (await tx.get<BillingAccountDoc>(path)) ?? defaultBillingAccount(nowMs);
    let nextEnd = current.periodEndsAt;
    while (nextEnd <= nowMs) {
      nextEnd = addOneMonth(nextEnd);
    }
    const updated: BillingAccountDoc = {
      ...current,
      plan: "pro",
      periodCreditsUsed: 0,
      periodEndsAt: nextEnd,
      updatedAt: new Date(nowMs).toISOString(),
    };
    tx.set(path, updated);
    return updated;
  });
}

/** Downgrades a lapsed Pro account to Free while preserving `topUpCredits` and `stripeCustomerId`. */
export async function downgradeProToFree(
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<BillingAccountDoc> {
  const path = billingAccountPath(githubUserId);
  return runDocTransaction(async (tx) => {
    const current = (await tx.get<BillingAccountDoc>(path)) ?? defaultBillingAccount(nowMs);
    const updated: BillingAccountDoc = {
      ...current,
      plan: "free",
      periodCreditsUsed: 0,
      periodEndsAt: nextUtcMonthStart(nowMs),
      stripeSubscriptionId: null,
      updatedAt: new Date(nowMs).toISOString(),
    };
    tx.set(path, updated);
    return updated;
  });
}

export async function getAnonUsage(
  anonSessionId: string,
): Promise<AnonUsageDoc | null> {
  return readDoc<AnonUsageDoc>(anonUsagePath(anonSessionId));
}

export interface FulfillCheckoutParams {
  githubUserId: string;
  sessionId: string;
  kind: CheckoutKind;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  nowMs?: number;
}

export interface FulfillCheckoutResult {
  alreadyFulfilled: boolean;
  fulfilledKind: CheckoutKind;
  account: BillingAccountDoc;
}

/** Idempotently fulfils a paid Stripe Checkout session in a single transaction. */
export async function fulfillCheckout(
  params: FulfillCheckoutParams,
): Promise<FulfillCheckoutResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const markerPath = checkoutSessionPath(params.githubUserId, params.sessionId);
  const accountPath = billingAccountPath(params.githubUserId);

  return runDocTransaction(async (tx) => {
    const existingMarker = await tx.get<CheckoutFulfillmentDoc>(markerPath);
    const existingAccount =
      (await tx.get<BillingAccountDoc>(accountPath)) ??
      defaultBillingAccount(nowMs);

    if (existingMarker) {
      return {
        alreadyFulfilled: true,
        fulfilledKind: existingMarker.kind,
        account: existingAccount,
      };
    }

    const base = applyFreeRollover(existingAccount, nowMs).doc;
    const nextAccount: BillingAccountDoc =
      params.kind === "pro"
        ? {
            ...base,
            plan: "pro",
            periodCreditsUsed: 0,
            periodEndsAt: addOneMonth(nowMs),
            stripeCustomerId: params.stripeCustomerId ?? base.stripeCustomerId,
            stripeSubscriptionId:
              params.stripeSubscriptionId ?? base.stripeSubscriptionId,
            updatedAt: nowIso,
          }
        : {
            ...base,
            topUpCredits: base.topUpCredits + BILLING.TOPUP_CREDITS,
            stripeCustomerId: base.stripeCustomerId ?? params.stripeCustomerId,
            updatedAt: nowIso,
          };

    tx.set(markerPath, {
      kind: params.kind,
      fulfilledAt: nowIso,
    } satisfies CheckoutFulfillmentDoc);
    tx.set(accountPath, nextAccount);

    return {
      alreadyFulfilled: false,
      fulfilledKind: params.kind,
      account: nextAccount,
    };
  });
}

/**
 * Claims all unexpired anonymous workspaces and merges anonymous spec usage
 * into the signed-in account once (`claimedBy` guards idempotency).
 */
export async function claimAnonSession(
  anonSessionId: string,
  githubUserId: string,
  nowMs: number = Date.now(),
): Promise<string[]> {
  const claimedWorkspaceIds = await claimAnonWorkspaces(
    anonSessionId,
    githubUserId,
    nowMs,
  );

  const usagePath = anonUsagePath(anonSessionId);
  const accountPath = billingAccountPath(githubUserId);

  await runDocTransaction(async (tx) => {
    const usage = await tx.get<AnonUsageDoc>(usagePath);
    if (!usage || usage.claimedBy !== null) {
      return;
    }

    const rawAccount =
      (await tx.get<BillingAccountDoc>(accountPath)) ??
      defaultBillingAccount(nowMs);
    const baseAccount = applyFreeRollover(rawAccount, nowMs).doc;
    const allowance =
      baseAccount.plan === "pro"
        ? BILLING.PRO_MONTHLY_SPECS
        : BILLING.FREE_MONTHLY_SPECS;
    const specsToCarry = Math.max(0, usage.specsUsed);
    const nextUsed = Math.min(allowance, baseAccount.periodCreditsUsed + specsToCarry);

    tx.set(accountPath, {
      ...baseAccount,
      periodCreditsUsed: nextUsed,
      updatedAt: new Date(nowMs).toISOString(),
    });
    tx.set(usagePath, {
      ...usage,
      claimedBy: githubUserId,
    });
  });

  return claimedWorkspaceIds;
}

export type CreditDebitSource =
  | { kind: "none" }
  | { kind: "anon"; anonSessionId: string }
  | { kind: "period"; githubUserId: string; periodEndsAt: number }
  | { kind: "topup"; githubUserId: string };

export type ConsumeHostedResult =
  | { ok: true; plan: BillingPlan; debit: CreditDebitSource }
  | {
      ok: false;
      code: "CREDITS_EXHAUSTED" | "HOSTED_AI_DAILY_LIMIT";
      plan: BillingPlan;
    };

/**
 * Atomically checks fair-use caps and (for `kind === "spec"`) debits a credit.
 * Nothing is mutated when any check fails.
 */
export async function consumeHostedAllowanceTx(params: {
  githubUserId?: string;
  anonSessionId?: string;
  ipHash?: string;
  kind: HostedAIKind;
  nowMs?: number;
}): Promise<ConsumeHostedResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const isSignedIn = Boolean(params.githubUserId);
  const actorKey = isSignedIn
    ? `gh_${assertSafeSegment(params.githubUserId!, "githubUserId")}`
    : `anon_${assertSafeSegment(params.anonSessionId!, "anonSessionId")}`;

  const ipPath =
    !isSignedIn && params.ipHash
      ? hostedRateLimitPath(`hosted_ip_${params.ipHash}`)
      : null;

  return runDocTransaction(async (tx) => {
    // 1. Read credit ledger (determines authoritative plan for signed-in users).
    let plan: BillingPlan = "anon";
    let account: BillingAccountDoc | null = null;
    let anonUsage: AnonUsageDoc | null = null;
    const accountPath = isSignedIn
      ? billingAccountPath(params.githubUserId!)
      : null;
    const usagePath = !isSignedIn ? anonUsagePath(params.anonSessionId!) : null;

    if (accountPath) {
      const rawAccount =
        (await tx.get<BillingAccountDoc>(accountPath)) ??
        defaultBillingAccount(nowMs);
      account = applyFreeRollover(rawAccount, nowMs).doc;
      plan = account.plan;
    } else if (usagePath) {
      anonUsage = await tx.get<AnonUsageDoc>(usagePath);
    }

    // 2. Read relevant rate-limit buckets.
    const actorPath =
      params.kind === "analysis"
        ? hostedRateLimitPath(`hosted_analysis_${actorKey}`)
        : null;
    const globalPath = hostedRateLimitPath(
      plan === "pro" ? "hosted_global_pro" : "hosted_global_free",
    );

    const actorDoc = actorPath ? await tx.get<RateLimitDoc>(actorPath) : null;
    const ipDoc = ipPath ? await tx.get<RateLimitDoc>(ipPath) : null;
    const globalDoc = await tx.get<RateLimitDoc>(globalPath);

    // 3. Check credits first for "spec" so exhausted credits never burn rate caps.
    let debit: CreditDebitSource = { kind: "none" };
    let nextAccount: BillingAccountDoc | null = null;
    let nextAnonUsage: AnonUsageDoc | null = null;

    if (params.kind === "spec") {
      if (isSignedIn && account) {
        const allowance =
          account.plan === "pro"
            ? BILLING.PRO_MONTHLY_SPECS
            : BILLING.FREE_MONTHLY_SPECS;
        if (account.periodCreditsUsed < allowance) {
          nextAccount = {
            ...account,
            periodCreditsUsed: account.periodCreditsUsed + 1,
            updatedAt: nowIso,
          };
          debit = {
            kind: "period",
            githubUserId: params.githubUserId!,
            periodEndsAt: account.periodEndsAt,
          };
        } else if (account.topUpCredits > 0) {
          nextAccount = {
            ...account,
            topUpCredits: account.topUpCredits - 1,
            updatedAt: nowIso,
          };
          debit = {
            kind: "topup",
            githubUserId: params.githubUserId!,
          };
        } else {
          return { ok: false, code: "CREDITS_EXHAUSTED", plan };
        }
      } else {
        const currentUsed = Math.max(0, anonUsage?.specsUsed ?? 0);
        if (currentUsed >= BILLING.ANON_FREE_SPECS) {
          return { ok: false, code: "CREDITS_EXHAUSTED", plan: "anon" };
        }
        nextAnonUsage = {
          specsUsed: currentUsed + 1,
          claimedBy: anonUsage?.claimedBy ?? null,
          createdAt: anonUsage?.createdAt ?? nowIso,
        };
        debit = { kind: "anon", anonSessionId: params.anonSessionId! };
      }
    }

    // 4. Evaluate all rate-limit buckets before writing any of them.
    const actorEval = actorPath
      ? evaluateBucket(
          actorDoc,
          nowMs,
          BILLING.WINDOW_MS,
          BILLING.ANALYSES_PER_DAY[plan],
        )
      : null;
    const ipEval = ipPath
      ? evaluateBucket(
          ipDoc,
          nowMs,
          BILLING.WINDOW_MS,
          BILLING.ANON_IP_ACTIONS_PER_DAY,
        )
      : null;
    const globalLimit =
      plan === "pro"
        ? BILLING.GLOBAL_PRO_ACTIONS_PER_DAY
        : BILLING.GLOBAL_FREE_ACTIONS_PER_DAY;
    const globalEval = evaluateBucket(
      globalDoc,
      nowMs,
      BILLING.WINDOW_MS,
      globalLimit,
    );

    if (
      (actorEval && !actorEval.allowed) ||
      (ipEval && !ipEval.allowed) ||
      !globalEval.allowed
    ) {
      return { ok: false, code: "HOSTED_AI_DAILY_LIMIT", plan };
    }

    // 5. Commit all writes atomically.
    if (actorPath && actorEval) {
      tx.set(actorPath, actorEval.nextDoc);
    }
    if (ipPath && ipEval) {
      tx.set(ipPath, ipEval.nextDoc);
    }
    tx.set(globalPath, globalEval.nextDoc);

    if (accountPath && nextAccount) {
      tx.set(accountPath, nextAccount);
    }
    if (usagePath && nextAnonUsage) {
      tx.set(usagePath, nextAnonUsage);
    }

    return { ok: true, plan, debit };
  });
}

/**
 * Refunds a previously debited spec credit back to the exact source ledger.
 * Daily fair-use caps are never refunded.
 */
export async function refundCreditTx(
  debit: CreditDebitSource,
  nowMs: number = Date.now(),
): Promise<void> {
  if (debit.kind === "none") return;
  const nowIso = new Date(nowMs).toISOString();

  await runDocTransaction(async (tx) => {
    if (debit.kind === "anon") {
      const path = anonUsagePath(debit.anonSessionId);
      const usage = await tx.get<AnonUsageDoc>(path);
      if (!usage || usage.specsUsed <= 0) return;
      tx.set(path, {
        ...usage,
        specsUsed: Math.max(0, usage.specsUsed - 1),
      });
      return;
    }

    const path = billingAccountPath(debit.githubUserId);
    const account = await tx.get<BillingAccountDoc>(path);
    if (!account) return;

    if (debit.kind === "topup") {
      tx.set(path, {
        ...account,
        topUpCredits: account.topUpCredits + 1,
        updatedAt: nowIso,
      });
      return;
    }

    // Period credit refund: only refund when still in the same billing period.
    if (account.periodEndsAt !== debit.periodEndsAt) return;
    if (account.periodCreditsUsed <= 0) return;
    tx.set(path, {
      ...account,
      periodCreditsUsed: Math.max(0, account.periodCreditsUsed - 1),
      updatedAt: nowIso,
    });
  });
}
