import { NextResponse } from "next/server";
import { clearGitHubSessionCookie } from "@/lib/security/crypto";

export const dynamic = "force-dynamic";

export async function POST(): Promise<NextResponse<{ ok: true }>> {
  const res = NextResponse.json<{ ok: true }>({ ok: true });
  clearGitHubSessionCookie(res);
  return res;
}
