import { NextResponse } from "next/server";
import { listFeedbackChannels } from "@/lib/sources/adapters";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ channels: listFeedbackChannels() });
}
