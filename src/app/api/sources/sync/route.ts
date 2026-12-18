import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  PayloadTooLargeError,
  upsertInboxItems,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  inboxItemsToStructuredRows,
  syncSandboxChannels,
} from "@/lib/sources/adapters";
import { readAnonSession, readGitHubSession } from "@/lib/security/crypto";
import type { SourceSyncResponse } from "@/types/signalspec";

export const dynamic = "force-dynamic";

const SourceSyncBodySchema = z.object({
  workspaceId: z.string().trim().min(1),
  sourceIds: z.array(z.string().trim().min(1)).min(1).max(20),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = SourceSyncBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Provide workspaceId and at least one sourceId to sync.",
        code: "INVALID_SYNC_REQUEST",
      },
      { status: 400 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  const viewer = {
    githubUserId: ghSession?.githubUserId,
    anonSessionId: anonSession?.anonSessionId,
  };

  try {
    const events = await syncSandboxChannels(parsed.data.sourceIds);
    const { inserted, skippedDuplicates, allItems } = await upsertInboxItems(
      parsed.data.workspaceId,
      viewer,
      events,
    );
    const unreadItems = allItems.filter((item) => item.consumedByRunId === null);
    const response: SourceSyncResponse = {
      syncedCount: inserted.length,
      skippedDuplicates,
      items: allItems,
      rows: inboxItemsToStructuredRows(unreadItems),
    };
    return NextResponse.json(response);
  } catch (err) {
    if (err instanceof WorkspaceNotFoundError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 404 });
    }
    if (err instanceof WorkspaceExpiredError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 410 });
    }
    if (err instanceof WorkspaceForbiddenError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 403 });
    }
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 413 });
    }
    return NextResponse.json(
      { error: "Failed to sync sandbox feedback sources.", code: "SYNC_FAILED" },
      { status: 500 },
    );
  }
}
