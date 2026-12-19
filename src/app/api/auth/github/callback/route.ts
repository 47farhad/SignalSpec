import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_POST_AUTH_PATH, SESSION_COOKIES } from "@/lib/constants";
import { claimAnonSession } from "@/lib/db/billing";
import {
  clearOAuthStateCookie,
  readAnonSession,
  readGitHubSession,
  readOAuthStateCookie,
  redactSecrets,
  verifyBearerTokenConstantTime,
  writeGitHubSessionCookie,
} from "@/lib/security/crypto";
import type { GitHubSessionPayload } from "@/types/signalspec";

export const dynamic = "force-dynamic";

interface GitHubTokenExchangeResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GitHubUserResponse {
  id?: number;
  login?: string;
  avatar_url?: string;
}

function sanitizeReturnTo(raw: string): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || /[\u0000-\u001F\u007F\\]/.test(raw)) {
    return DEFAULT_POST_AUTH_PATH;
  }
  return raw;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const appBaseUrl = (
    process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin
  ).replace(/\/+$/, "");

  const oauthError = req.nextUrl.searchParams.get("error");
  if (oauthError) {
    const redirectUrl = new URL("/", appBaseUrl);
    redirectUrl.searchParams.set("auth_error", oauthError);
    const res = NextResponse.redirect(redirectUrl.toString(), { status: 302 });
    clearOAuthStateCookie(res);
    return res;
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const installationId = req.nextUrl.searchParams.get("installation_id");
  const setupAction = req.nextUrl.searchParams.get("setup_action");
  const storedState = readOAuthStateCookie(req);

  // GitHub redirects here without `state` after installing/updating the App
  // directly on github.com. Never exchange `code` without a verified `state`
  // (login-CSRF defense); return signed-in users to the app or start login.
  if (!state && (installationId || setupAction)) {
    const existingSession = readGitHubSession(req);
    const destination = existingSession
      ? new URL(DEFAULT_POST_AUTH_PATH, appBaseUrl)
      : new URL("/api/auth/github/login", appBaseUrl);
    const res = NextResponse.redirect(destination.toString(), { status: 302 });
    clearOAuthStateCookie(res);
    return res;
  }

  if (
    !code ||
    !state ||
    !storedState ||
    !verifyBearerTokenConstantTime(storedState.state, state)
  ) {
    const res = NextResponse.json(
      {
        error: "Invalid or expired GitHub OAuth state. Please restart sign-in.",
        code: "INVALID_OAUTH_STATE",
      },
      { status: 400 },
    );
    clearOAuthStateCookie(res);
    return res;
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    const res = NextResponse.json(
      {
        error: "GitHub OAuth credentials are not configured on this server.",
        code: "GITHUB_OAUTH_UNCONFIGURED",
      },
      { status: 503 },
    );
    clearOAuthStateCookie(res);
    return res;
  }

  try {
    const redirectUri = `${appBaseUrl}/api/auth/github/callback`;
    const tokenRes = await fetch(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "SignalSpec/1.0",
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      },
    );

    if (!tokenRes.ok) {
      throw new Error(`GitHub token exchange failed (${tokenRes.status}).`);
    }

    const tokenData = (await tokenRes.json()) as GitHubTokenExchangeResponse;
    if (!tokenData.access_token || tokenData.error) {
      throw new Error(
        tokenData.error_description ||
          tokenData.error ||
          "GitHub did not return an access token.",
      );
    }

    const userRes = await fetch("https://api.github.com/user", {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${tokenData.access_token}`,
        "User-Agent": "SignalSpec/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });

    if (!userRes.ok) {
      throw new Error(`Failed to fetch GitHub user profile (${userRes.status}).`);
    }

    const userData = (await userRes.json()) as GitHubUserResponse;
    if (!userData.id || !userData.login) {
      throw new Error("GitHub user profile response was incomplete.");
    }

    const sessionPayload: GitHubSessionPayload = {
      githubUserId: String(userData.id),
      githubLogin: userData.login,
      avatarUrl:
        typeof userData.avatar_url === "string"
          ? userData.avatar_url
          : undefined,
      accessToken: tokenData.access_token,
      refreshToken:
        typeof tokenData.refresh_token === "string"
          ? tokenData.refresh_token
          : undefined,
      tokenExpiresAt:
        typeof tokenData.expires_in === "number"
          ? Date.now() + tokenData.expires_in * 1000
          : undefined,
      localBridgeToken: crypto.randomBytes(32).toString("hex"),
      issuedAt: Date.now(),
    };

    const anon = readAnonSession(req);
    if (anon) {
      await claimAnonSession(anon.anonSessionId, sessionPayload.githubUserId).catch(
        () => {},
      );
    }

    const safeReturnTo = sanitizeReturnTo(storedState.returnTo);
    const destination = new URL(safeReturnTo, appBaseUrl);

    const res = NextResponse.redirect(destination.toString(), { status: 302 });
    writeGitHubSessionCookie(res, sessionPayload);
    clearOAuthStateCookie(res);
    if (anon) res.cookies.delete(SESSION_COOKIES.ANON_SESSION_COOKIE);
    return res;
  } catch (err) {
    const safeMessage = redactSecrets(
      err instanceof Error ? err.message : "GitHub OAuth callback failed.",
    );
    const res = NextResponse.json(
      {
        error: safeMessage,
        code: "GITHUB_OAUTH_CALLBACK_FAILED",
      },
      { status: 502 },
    );
    clearOAuthStateCookie(res);
    return res;
  }
}
