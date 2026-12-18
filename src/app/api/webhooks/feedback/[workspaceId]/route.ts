import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  deriveInboxItemId,
  deriveWorkspaceWebhookToken,
  getWorkspaceViewerForWebhook,
  PayloadTooLargeError,
  upsertInboxItems,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import { normalizeWebhookEvent } from "@/lib/sources/adapters";
import {
  readAnonSession,
  readGitHubSession,
  verifyBearerTokenConstantTime,
} from "@/lib/security/crypto";

export const dynamic = "force-dynamic";

const WebhookIngestBodySchema = z.object({
  provider: z.enum(["intercom", "slack", "zendesk", "discord"]),
  externalId: z.string().trim().max(128).optional(),
  channelName: z.string().trim().max(80).optional(),
  text: z.string().trim().min(1),
  authorId: z.string().trim().max(128).nullable().optional(),
  segment: z.enum(["enterprise", "default"]).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<NextResponse> {
  const { workspaceId } = await context.params;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON webhook payload.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = WebhookIngestBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Webhook payload requires valid provider and non-empty text.",
        code: "INVALID_WEBHOOK_PAYLOAD",
      },
      { status: 400 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  const headerToken = req.headers.get("x-signalspec-webhook-token")?.trim() ?? "";
  const expectedToken = deriveWorkspaceWebhookToken(workspaceId);
  const hasValidWebhookToken =
    headerToken.length > 0 &&
    verifyBearerTokenConstantTime(headerToken, expectedToken);

  try {
    const viewer = hasValidWebhookToken
      ? await getWorkspaceViewerForWebhook(workspaceId)
      : {
          githubUserId: ghSession?.githubUserId,
          anonSessionId: anonSession?.anonSessionId,
        };

    const normalized = normalizeWebhookEvent(parsed.data);
    const { inserted, skippedDuplicates, allItems } = await upsertInboxItems(
      workspaceId,
      viewer,
      [normalized],
    );

    const unreadCount = allItems.filter((item) => item.consumedByRunId === null).length;
    const duplicate = skippedDuplicates > 0 && inserted.length === 0;
    const targetId = deriveInboxItemId(normalized.provider, normalized.externalId);
    const item =
      inserted[0] ?? allItems.find((candidate) => candidate.id === targetId) ?? null;

    return NextResponse.json(
      {
        item,
        duplicate,
        unreadCount,
      },
      { status: duplicate ? 200 : 201 },
    );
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
      { error: "Failed to ingest webhook feedback event.", code: "WEBHOOK_INGEST_FAILED" },
      { status: 500 },
    );
  }
}
