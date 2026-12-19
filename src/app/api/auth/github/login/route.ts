import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_POST_AUTH_PATH } from "@/lib/constants";
import { writeOAuthStateCookie } from "@/lib/security/crypto";

export const dynamic = "force-dynamic";

function sanitizeReturnTo(raw: string | null): string {
  if (!raw) return DEFAULT_POST_AUTH_PATH;
  const trimmed = raw.trim();
  // Strictly allow relative internal paths only (no open redirects)
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    /[\u0000-\u001F\u007F\\]/.test(trimmed)
  ) {
    return DEFAULT_POST_AUTH_PATH;
  }
  return trimmed;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId) {
    return NextResponse.json(
      {
        error: "GitHub OAuth is not configured on this server (GITHUB_CLIENT_ID missing).",
        code: "GITHUB_OAUTH_UNCONFIGURED",
      },
      { status: 503 },
    );
  }

  const returnTo = sanitizeReturnTo(req.nextUrl.searchParams.get("returnTo"));
  const state = crypto.randomBytes(24).toString("hex");

  const appBaseUrl = (
    process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin
  ).replace(/\/+$/, "");
  const redirectUri = `${appBaseUrl}/api/auth/github/callback`;

  const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("state", state);

  const res = NextResponse.redirect(authorizeUrl.toString(), { status: 302 });
  writeOAuthStateCookie(res, {
    state,
    returnTo,
    issuedAt: Date.now(),
  });

  return res;
}
