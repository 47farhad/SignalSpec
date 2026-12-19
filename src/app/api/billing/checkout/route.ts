import { NextRequest, NextResponse } from "next/server";
import { getBillingStatus, proRequiredResponse, sanitizeResumePath } from "@/lib/billing/plan";
import {
  createCheckoutSession,
  StripeLiveKeyRefusedError,
  StripeNotConfiguredError,
  StripeRequestError,
} from "@/lib/billing/stripe";
import { getBillingAccount } from "@/lib/db/billing";
import { readGitHubSession } from "@/lib/security/crypto";
import type { CreateCheckoutResponse } from "@/types/signalspec";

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

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return NextResponse.json(
      { error: "Invalid checkout kind.", code: "INVALID_CHECKOUT_KIND" },
      { status: 400, headers: NO_STORE },
    );
  }

  const body = rawBody as { kind?: unknown; resume?: unknown };
  if (body.kind !== "pro" && body.kind !== "topup") {
    return NextResponse.json(
      { error: "Invalid checkout kind.", code: "INVALID_CHECKOUT_KIND" },
      { status: 400, headers: NO_STORE },
    );
  }

  const kind = body.kind;
  const resume = sanitizeResumePath(body.resume);

  const [status, account] = await Promise.all([
    getBillingStatus({ githubUserId: gh.githubUserId }),
    getBillingAccount(gh.githubUserId),
  ]);

  if (kind === "pro" && status.plan === "pro") {
    return NextResponse.json(
      { error: "You’re already on Pro.", code: "ALREADY_PRO" },
      { status: 409, headers: NO_STORE },
    );
  }

  if (kind === "topup" && status.plan !== "pro") {
    return proRequiredResponse("topup");
  }

  const appBaseUrl = (process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin).replace(
    /\/+$/,
    "",
  );
  const successUrl = `${appBaseUrl}/billing/return?session_id={CHECKOUT_SESSION_ID}&resume=${encodeURIComponent(resume)}`;
  const cancelUrl = `${appBaseUrl}${resume}`;

  try {
    const session = await createCheckoutSession({
      kind,
      githubUserId: gh.githubUserId,
      customerId: account.stripeCustomerId,
      successUrl,
      cancelUrl,
    });
    const res: CreateCheckoutResponse = { url: session.url };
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
