import { NextRequest, NextResponse } from "next/server";
import { readVertexEntitlement } from "@/lib/security/crypto";
import type { VertexEntitlementStatus } from "@/types/signalspec";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const entitlement = readVertexEntitlement(req);
  const status: VertexEntitlementStatus = entitlement
    ? { vertexEntitled: true, expiresAt: entitlement.expiresAt }
    : { vertexEntitled: false };
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}
