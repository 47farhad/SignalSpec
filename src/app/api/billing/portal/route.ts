import { NextRequest, NextResponse } from "next/server";
import {
  createPortalSession,
  StripeLiveKeyRefusedError,
  StripeNotConfiguredError,
} from "@/lib/billing/stripe";
import { getBillingAccount } from "@/lib/db/billing";
import { readGitHubSession } from "@/lib/security/crypto";
import type { PortalSessionResponse } from "@/types/signalspec";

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

  const account = await getBillingAccount(gh.githubUserId);
  if (!account.stripeCustomerId) {
    return NextResponse.json(
      { error: "No billing account found.", code: "NO_BILLING_ACCOUNT" },
      { status: 404, headers: NO_STORE },
    );
  }

  const appBaseUrl = (process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin).replace(
    /\/+$/,
    "",
  );
  const returnUrl = `${appBaseUrl}/settings`;

  try {
    const portal = await createPortalSession(account.stripeCustomerId, returnUrl);
    const res: PortalSessionResponse = { url: portal.url };
    return NextResponse.json(res, { status: 200, headers: NO_STORE });
  } catch (err) {
    if (
      err instanceof StripeNotConfiguredError ||
      err instanceof StripeLiveKeyRefusedError
    ) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      {
        error: "Subscription management isn’t available right now.",
        code: "PORTAL_UNAVAILABLE",
      },
      { status: 503, headers: NO_STORE },
    );
  }
}
