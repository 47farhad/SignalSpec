import { NextResponse } from "next/server";
import type { HealthzResponse } from "@/types/signalspec";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse<HealthzResponse>> {
  return NextResponse.json<HealthzResponse>({
    status: "ok",
    timestamp: new Date().toISOString(),
  });
}
