import { NextRequest, NextResponse } from "next/server";
import { getBillingStatus } from "@/lib/billing/plan";
import {
  isValidCheckoutSessionId,
  retrieveCheckoutSession,
  StripeLiveKeyRefusedError,
  StripeNotConfiguredError,
  StripeRequestError,
} from "@/lib/billing/stripe";
import { fulfillCheckout } from "@/lib/db/billing";
import { resumeProjectsForNewModel } from "@/lib/db/firestore";
import { readGitHubSession } from "@/lib/security/crypto";
import type { CheckoutKind, ConfirmCheckoutResponse } from "@/types/signalspec";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gh = readGitHubSession(req);
  if (!gh) {
    return NextResponse.json(
      { error: "Sign in with GitHub to continue.", code: "GITHUB_AUTH_REQUIRED" },
      { status: 401, headers: NO_STORE },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    rawBody = null;
  }

  const sessionId =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as { sessionId?: unknown }).sessionId
      : undefined;

  if (!isValidCheckoutSessionId(sessionId)) {
    return NextResponse.json(
      { error: "Invalid checkout session ID.", code: "INVALID_SESSION_ID" },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const session = await retrieveCheckoutSession(sessionId);

    if (session.livemode === true) {
      return NextResponse.json(
        { error: "Live-mode Stripe sessions are refused.", code: "STRIPE_LIVE_MODE_REFUSED" },
        { status: 400, headers: NO_STORE },
      );
    }

    if (session.client_reference_id !== gh.githubUserId) {
      return NextResponse.json(
        { error: "This checkout session belongs to another account.", code: "CHECKOUT_FORBIDDEN" },
        { status: 403, headers: NO_STORE },
      );
    }

    if (session.status !== "complete" || session.payment_status !== "paid") {
      return NextResponse.json(
        { error: "Your payment hasn’t gone through yet.", code: "CHECKOUT_INCOMPLETE" },
        { status: 409, headers: NO_STORE },
      );
    }

    const kind: CheckoutKind =
      session.metadata?.kind === "topup"
        ? "topup"
        : session.metadata?.kind === "pro"
          ? "pro"
          : session.mode === "subscription"
            ? "pro"
            : "topup";

    const result = await fulfillCheckout({
      githubUserId: gh.githubUserId,
      sessionId,
      kind,
      stripeCustomerId: session.customer,
      stripeSubscriptionId: session.subscription,
    });

    if (!result.alreadyFulfilled && result.fulfilledKind === "pro") {
      await resumeProjectsForNewModel(gh.githubUserId, "KEY_INVALID").catch(() => {});
    }

    const status = await getBillingStatus({ githubUserId: gh.githubUserId });
    const res: ConfirmCheckoutResponse = {
      fulfilled: result.fulfilledKind,
      status,
    };
    return NextResponse.json(res, { status: 200, headers: NO_STORE });
  } catch (err) {
    if (
      err instanceof StripeNotConfiguredError ||
      err instanceof StripeLiveKeyRefusedError ||
      err instanceof StripeRequestError
    ) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      { error: "Stripe request failed.", code: "STRIPE_ERROR" },
      { status: 502, headers: NO_STORE },
    );
  }
}
