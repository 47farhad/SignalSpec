import { NextRequest, NextResponse } from "next/server";
import { saveAccountVertexEntitlement } from "@/lib/db/llmCredentials";
import { verifyMockCard } from "@/lib/payments/mockCheckout";
import {
  createVertexEntitlementPayload,
  readGitHubSession,
  writeVertexEntitlementCookie,
} from "@/lib/security/crypto";
import type { VertexEntitlementStatus } from "@/types/signalspec";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Test-mode checkout. Card fields are verified in memory and discarded: they are
 * never persisted, logged, or echoed. Success sets the encrypted entitlement cookie and, for a
 * signed-in GitHub user, stores the entitlement (id + timestamps only) against the account.
 */
export async function POST(req: NextRequest): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400, headers: NO_STORE },
    );
  }

  const { cardNumber, expiry, cvc } = body as Record<string, unknown>;
  const result = verifyMockCard({ cardNumber, expiry, cvc });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: NO_STORE },
    );
  }

  const entitlement = createVertexEntitlementPayload();
  const session = readGitHubSession(req);
  if (session) {
    await saveAccountVertexEntitlement(session.githubUserId, entitlement);
  }
  const status: VertexEntitlementStatus = {
    vertexEntitled: true,
    expiresAt: entitlement.expiresAt,
  };
  const res = NextResponse.json(status, { headers: NO_STORE });
  writeVertexEntitlementCookie(res, entitlement);
  return res;
}
