import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_COOKIES } from "@/lib/constants";
import {
  createWorkspace,
  deriveWorkspaceWebhookToken,
  resetMemoryDbForTests,
} from "@/lib/db/firestore";
import {
  createAnonSessionPayload,
  encryptPayload,
} from "@/lib/security/crypto";
import { GET as channelsGet } from "@/app/api/sources/channels/route";
import { POST as syncPost } from "@/app/api/sources/sync/route";
import {
  DELETE as inboxDelete,
  GET as inboxGet,
  PATCH as inboxPatch,
} from "@/app/api/workspaces/[id]/inbox/route";
import { POST as webhookPost } from "@/app/api/webhooks/feedback/[workspaceId]/route";

function cookieHeaderForAnon(anonSessionId: string): string {
  const payload = { ...createAnonSessionPayload(), anonSessionId };
  return `${SESSION_COOKIES.ANON_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

describe("Sources sync, workspace inbox, and webhook API routes", () => {
  beforeEach(() => {
    resetMemoryDbForTests();
  });

  it("GET /api/sources/channels returns the 3 sandbox channels", async () => {
    const res = await channelsGet();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { channels: Array<{ id: string; mode: string }> };
    expect(body.channels.map((c) => c.id)).toEqual([
      "intercom-support",
      "slack-feedback",
      "zendesk-enterprise",
    ]);
    expect(body.channels.every((c) => c.mode === "sandbox")).toBe(true);
  });

  it("POST /api/sources/sync syncs idempotently for workspace owner and rejects non-owner", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-owner",
    });

    const ownerCookie = cookieHeaderForAnon("anon-owner");
    const firstReq = new NextRequest("http://127.0.0.1:3000/api/sources/sync", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ workspaceId: ws.id, sourceIds: ["intercom-support"] }),
    });
    const firstRes = await syncPost(firstReq);
    expect(firstRes.status).toBe(200);
    const firstBody = (await firstRes.json()) as {
      syncedCount: number;
      skippedDuplicates: number;
      rows: unknown[];
    };
    expect(firstBody.syncedCount).toBeGreaterThanOrEqual(4);
    expect(firstBody.skippedDuplicates).toBe(0);
    expect(firstBody.rows.length).toBe(firstBody.syncedCount);

    // Second sync of same channel is idempotent
    const secondReq = new NextRequest("http://127.0.0.1:3000/api/sources/sync", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ workspaceId: ws.id, sourceIds: ["intercom-support"] }),
    });
    const secondRes = await syncPost(secondReq);
    expect(secondRes.status).toBe(200);
    const secondBody = (await secondRes.json()) as {
      syncedCount: number;
      skippedDuplicates: number;
    };
    expect(secondBody.syncedCount).toBe(0);
    expect(secondBody.skippedDuplicates).toBe(firstBody.syncedCount);

    // Different anon session is forbidden
    const otherReq = new NextRequest("http://127.0.0.1:3000/api/sources/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookieHeaderForAnon("anon-intruder"),
      },
      body: JSON.stringify({ workspaceId: ws.id, sourceIds: ["intercom-support"] }),
    });
    const otherRes = await syncPost(otherReq);
    expect(otherRes.status).toBe(403);
  });

  it("POST /api/webhooks/feedback/[workspaceId] authenticates via HMAC token, redacts secrets, deduplicates replays, and blocks unauthorized callers", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-owner",
    });
    const token = deriveWorkspaceWebhookToken(ws.id);

    // Unauthenticated caller -> 403
    const unauthRes = await webhookPost(
      new NextRequest(`http://127.0.0.1:3000/api/webhooks/feedback/${ws.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "slack", text: "Blocked without auth" }),
      }),
      { params: Promise.resolve({ workspaceId: ws.id }) },
    );
    expect(unauthRes.status).toBe(403);

    // Valid HMAC token -> 201 Created, secret redacted
    const payload = {
      provider: "intercom",
      externalId: "wh-ext-777",
      channelName: "#vip-support",
      authorId: "meridian-bank",
      segment: "enterprise",
      text: "Token sk-ant-api03-secretsecretsecretsecret broke SSO sync.",
    };
    const firstRes = await webhookPost(
      new NextRequest(`http://127.0.0.1:3000/api/webhooks/feedback/${ws.id}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signalspec-webhook-token": token,
        },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ workspaceId: ws.id }) },
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      item: { text: string; sourceLabel: string };
      duplicate: boolean;
      unreadCount: number;
    };
    expect(firstBody.duplicate).toBe(false);
    expect(firstBody.unreadCount).toBe(1);
    expect(firstBody.item.text).not.toContain("sk-ant-api03-");
    expect(firstBody.item.sourceLabel).toBe("Intercom · #vip-support");

    // Replay same externalId -> 200 duplicate
    const replayRes = await webhookPost(
      new NextRequest(`http://127.0.0.1:3000/api/webhooks/feedback/${ws.id}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signalspec-webhook-token": token,
        },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ workspaceId: ws.id }) },
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { duplicate: boolean; unreadCount: number };
    expect(replayBody.duplicate).toBe(true);
    expect(replayBody.unreadCount).toBe(1);

    // Oversized text -> 413
    const hugeRes = await webhookPost(
      new NextRequest(`http://127.0.0.1:3000/api/webhooks/feedback/${ws.id}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signalspec-webhook-token": token,
        },
        body: JSON.stringify({ provider: "slack", text: "a".repeat(9_000) }),
      }),
      { params: Promise.resolve({ workspaceId: ws.id }) },
    );
    expect(hugeRes.status).toBe(413);
  });

  it("blocks webhook writes on demo-dub and supports GET/PATCH/DELETE /api/workspaces/[id]/inbox", async () => {
    const demo = await createWorkspace({
      id: "demo-dub",
      repoSource: "public",
      repoFullName: "dubinc/dub",
      ownerType: "demo",
      ownerId: "demo",
    });

    const demoWebhookRes = await webhookPost(
      new NextRequest(`http://127.0.0.1:3000/api/webhooks/feedback/${demo.id}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signalspec-webhook-token": deriveWorkspaceWebhookToken(demo.id),
        },
        body: JSON.stringify({ provider: "slack", text: "Should be blocked on demo." }),
      }),
      { params: Promise.resolve({ workspaceId: demo.id }) },
    );
    expect(demoWebhookRes.status).toBe(403);

    const demoGetRes = await inboxGet(
      new NextRequest(`http://127.0.0.1:3000/api/workspaces/${demo.id}/inbox`),
      { params: Promise.resolve({ id: demo.id }) },
    );
    expect(demoGetRes.status).toBe(200);
    const demoInbox = (await demoGetRes.json()) as { unreadCount: number; webhookToken: string | null };
    expect(demoInbox.unreadCount).toBe(0);
    expect(demoInbox.webhookToken).toBeNull();

    // Owner inbox GET -> PATCH (mark consumed) -> DELETE
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-owner",
    });
    const ownerCookie = cookieHeaderForAnon("anon-owner");

    await webhookPost(
      new NextRequest(`http://127.0.0.1:3000/api/webhooks/feedback/${ws.id}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ provider: "discord", text: "CSV drops timezone offset." }),
      }),
      { params: Promise.resolve({ workspaceId: ws.id }) },
    );

    const getRes = await inboxGet(
      new NextRequest(`http://127.0.0.1:3000/api/workspaces/${ws.id}/inbox`, {
        headers: { cookie: ownerCookie },
      }),
      { params: Promise.resolve({ id: ws.id }) },
    );
    expect(getRes.status).toBe(200);
    const inboxBody = (await getRes.json()) as {
      items: Array<{ id: string }>;
      unreadCount: number;
      webhookToken: string | null;
    };
    expect(inboxBody.unreadCount).toBe(1);
    expect(inboxBody.webhookToken).toBeTruthy();

    const patchRes = await inboxPatch(
      new NextRequest(`http://127.0.0.1:3000/api/workspaces/${ws.id}/inbox`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ itemIds: [inboxBody.items[0].id], runId: "run-99" }),
      }),
      { params: Promise.resolve({ id: ws.id }) },
    );
    expect(patchRes.status).toBe(200);

    const delRes = await inboxDelete(
      new NextRequest(`http://127.0.0.1:3000/api/workspaces/${ws.id}/inbox`, {
        method: "DELETE",
        headers: { cookie: ownerCookie },
      }),
      { params: Promise.resolve({ id: ws.id }) },
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { cleared: number };
    expect(delBody.cleared).toBe(1);
  });
});
