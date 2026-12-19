import { NextRequest, NextResponse } from "next/server";
import { getBillingStatus } from "@/lib/billing/plan";
import { readAnonSession, readGitHubSession } from "@/lib/security/crypto";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const gh = readGitHubSession(req);
    const anon = readAnonSession(req);
    const status = await getBillingStatus({
      githubUserId: gh?.githubUserId,
      anonSessionId: anon?.anonSessionId,
    });
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "Unable to load billing status.", code: "BILLING_STATUS_FAILED" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
