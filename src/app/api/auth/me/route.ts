import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  createAnonSessionPayload,
  isLocalBridgeEnabled,
  readAnonSession,
  readGitHubSession,
  writeAnonSessionCookie,
  writeGitHubSessionCookie,
} from "@/lib/security/crypto";
import type { AuthMeResponse } from "@/types/signalspec";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
): Promise<NextResponse<AuthMeResponse>> {
  const bridgeEnabled = isLocalBridgeEnabled();
  const githubOAuthConfigured = Boolean(
    process.env.GITHUB_CLIENT_ID?.trim() &&
      process.env.GITHUB_CLIENT_SECRET?.trim(),
  );
  const ghSession = readGitHubSession(req);
  const existingAnonSession = readAnonSession(req);

  if (ghSession) {
    let needsCookieRefresh = false;
    let bridgeToken = ghSession.localBridgeToken;
    if (bridgeEnabled && !bridgeToken) {
      bridgeToken = crypto.randomBytes(32).toString("hex");
      needsCookieRefresh = true;
    }

    const body: AuthMeResponse = {
      authenticated: true,
      githubUser: {
        id: ghSession.githubUserId,
        login: ghSession.githubLogin,
        avatarUrl: ghSession.avatarUrl,
      },
      ...(existingAnonSession
        ? { anonSessionId: existingAnonSession.anonSessionId }
        : {}),
      localBridgeEnabled: bridgeEnabled,
      ...(bridgeEnabled && bridgeToken ? { localBridgeToken: bridgeToken } : {}),
      githubOAuthConfigured,
    };

    const res = NextResponse.json<AuthMeResponse>(body);
    if (needsCookieRefresh) {
      writeGitHubSessionCookie(res, {
        ...ghSession,
        localBridgeToken: bridgeToken,
      });
    }
    return res;
  }

  // Ensure unauthenticated visitors hold a signed anonymous session cookie so
  // Path B workspaces and dev-only Local Agent Bridge tokens remain session-bound.
  let anonSession = existingAnonSession;
  let writeAnonCookie = false;

  if (!anonSession) {
    anonSession = createAnonSessionPayload();
    writeAnonCookie = true;
  } else if (bridgeEnabled && !anonSession.localBridgeToken) {
    anonSession = {
      ...anonSession,
      localBridgeToken: crypto.randomBytes(32).toString("hex"),
    };
    writeAnonCookie = true;
  }

  const body: AuthMeResponse = {
    authenticated: false,
    anonSessionId: anonSession.anonSessionId,
    localBridgeEnabled: bridgeEnabled,
    ...(bridgeEnabled && anonSession.localBridgeToken
      ? { localBridgeToken: anonSession.localBridgeToken }
      : {}),
    githubOAuthConfigured,
  };

  const res = NextResponse.json<AuthMeResponse>(body);
  if (writeAnonCookie) {
    writeAnonSessionCookie(res, anonSession);
  }
  return res;
}
