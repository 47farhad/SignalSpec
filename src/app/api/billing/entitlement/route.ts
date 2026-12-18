import { NextRequest, NextResponse } from "next/server";
import { getAccountVertexEntitlementState } from "@/lib/db/llmCredentials";
import {
  readGitHubSession,
  readVertexEntitlement,
  writeVertexEntitlementCookie,
} from "@/lib/security/crypto";
import type { AccountVertexEntitlementStatus } from "@/types/signalspec";

export const dynamic = "force-dynamic";

/**
 * Reports the Vertex entitlement from the cookie or, for a signed-in user, the account.
 * An account entitlement restores the interactive cookie on a new browser.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const cookieEntitlement = readVertexEntitlement(req);
  const session = readGitHubSession(req);
  const accountState = session
    ? await getAccountVertexEntitlementState(session.githubUserId)
    : null;
  const account = accountState?.active ?? null;
  const active = cookieEntitlement ?? account;

  const status: AccountVertexEntitlementStatus = {
    ...(active
      ? { vertexEntitled: true, expiresAt: active.expiresAt }
      : {
          vertexEntitled: false,
          ...(accountState?.expiredAt !== undefined
            ? { expiredAt: accountState.expiredAt }
            : {}),
        }),
    ...(session
      ? {
          accountVertexEntitled: Boolean(account),
          ...(account ? { accountExpiresAt: account.expiresAt } : {}),
        }
      : {}),
  };
  const res = NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  if (!cookieEntitlement && account) {
    writeVertexEntitlementCookie(res, account);
  }
  return res;
}
