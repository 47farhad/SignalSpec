import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  clearInboxItems,
  deriveWorkspaceWebhookToken,
  getWorkspaceWithAccessCheck,
  listInboxItems,
  markInboxItemsConsumed,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import { readAnonSession, readGitHubSession } from "@/lib/security/crypto";
import type { WorkspaceInboxResponse } from "@/types/signalspec";

export const dynamic = "force-dynamic";

const MarkConsumedBodySchema = z.object({
  itemIds: z.array(z.string().trim().min(1)).min(1).max(200),
  runId: z.string().trim().min(1),
});

function readViewer(req: NextRequest) {
  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  return {
    githubUserId: ghSession?.githubUserId,
    anonSessionId: anonSession?.anonSessionId,
  };
}

function mapPersistenceError(err: unknown): NextResponse {
  if (err instanceof WorkspaceNotFoundError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: 404 });
  }
  if (err instanceof WorkspaceExpiredError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: 410 });
  }
  if (err instanceof WorkspaceForbiddenError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: 403 });
  }
  return NextResponse.json(
    { error: "Workspace inbox request failed.", code: "INBOX_ERROR" },
    { status: 500 },
  );
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const viewer = readViewer(req);

  try {
    const workspace = await getWorkspaceWithAccessCheck(id, viewer);
    if (workspace.ownerType === "demo") {
      const demoBody: WorkspaceInboxResponse = {
        items: [],
        unreadCount: 0,
        webhookToken: null,
      };
      return NextResponse.json(demoBody);
    }

    const items = await listInboxItems(id, viewer);
    const unreadCount = items.filter((item) => item.consumedByRunId === null).length;
    const body: WorkspaceInboxResponse = {
      items,
      unreadCount,
      webhookToken: deriveWorkspaceWebhookToken(id),
    };
    return NextResponse.json(body);
  } catch (err) {
    return mapPersistenceError(err);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = MarkConsumedBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide itemIds and runId.", code: "INVALID_PATCH_BODY" },
      { status: 400 },
    );
  }

  try {
    const updated = await markInboxItemsConsumed(
      id,
      readViewer(req),
      parsed.data.itemIds,
      parsed.data.runId,
    );
    return NextResponse.json({ updated });
  } catch (err) {
    return mapPersistenceError(err);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  try {
    const cleared = await clearInboxItems(id, readViewer(req));
    return NextResponse.json({ cleared });
  } catch (err) {
    return mapPersistenceError(err);
  }
}
