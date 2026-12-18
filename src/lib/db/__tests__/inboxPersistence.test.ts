import { beforeEach, describe, expect, it } from "vitest";
import {
  clearInboxItems,
  createWorkspace,
  listInboxItems,
  markInboxItemsConsumed,
  PayloadTooLargeError,
  resetMemoryDbForTests,
  upsertInboxItems,
  WorkspaceForbiddenError,
} from "@/lib/db/firestore";

describe("Workspace inbox persistence", () => {
  beforeEach(() => {
    resetMemoryDbForTests();
  });

  it("upserts items idempotently by provider:externalId and redacts secrets", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-1",
    });

    const first = await upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
      {
        provider: "intercom",
        externalId: "conv-100",
        channelName: "#support-inbox",
        text: "Our key sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa broke webhooks.",
        authorId: "northwind",
        segment: "enterprise",
        sourceLabel: "Intercom · #support-inbox",
      },
    ]);
    expect(first.inserted).toHaveLength(1);
    expect(first.skippedDuplicates).toBe(0);
    expect(first.inserted[0].text).not.toContain("sk-ant-api03-");

    const replay = await upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
      {
        provider: "intercom",
        externalId: "conv-100",
        channelName: "#support-inbox",
        text: "Duplicate replay",
        authorId: "northwind",
        segment: "enterprise",
        sourceLabel: "Intercom · #support-inbox",
      },
    ]);
    expect(replay.inserted).toHaveLength(0);
    expect(replay.skippedDuplicates).toBe(1);
    expect(replay.allItems).toHaveLength(1);
  });

  it("blocks cross-tenant access and demo workspace mutations with WorkspaceForbiddenError", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-owner",
    });

    await expect(
      upsertInboxItems(ws.id, { anonSessionId: "anon-other" }, []),
    ).rejects.toThrow(WorkspaceForbiddenError);

    const demo = await createWorkspace({
      id: "demo-dub",
      repoSource: "public",
      repoFullName: "dubinc/dub",
      ownerType: "demo",
      ownerId: "demo",
    });
    await expect(upsertInboxItems(demo.id, {}, [])).rejects.toThrow(
      WorkspaceForbiddenError,
    );
  });

  it("rejects individual items exceeding INBOX_LIMITS.MAX_ITEM_TEXT_BYTES with PayloadTooLargeError", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-1",
    });
    await expect(
      upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
        {
          provider: "slack",
          externalId: "msg-big",
          channelName: "#feedback",
          text: "x".repeat(9_000),
          authorId: null,
          segment: "default",
          sourceLabel: "Slack · #feedback",
        },
      ]),
    ).rejects.toThrow(PayloadTooLargeError);
  });

  it("marks items consumed and clears inbox cleanly", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerId: "anon-1",
    });
    const { inserted } = await upsertInboxItems(
      ws.id,
      { anonSessionId: "anon-1" },
      [
        {
          provider: "zendesk",
          externalId: "zd-1",
          channelName: "Enterprise Queue",
          text: "Need SAML grace period.",
          authorId: "atlas",
          segment: "enterprise",
          sourceLabel: "Zendesk · Enterprise Queue",
        },
      ],
    );

    const updated = await markInboxItemsConsumed(
      ws.id,
      { anonSessionId: "anon-1" },
      [inserted[0].id],
      "run-42",
    );
    expect(updated).toBe(1);
    expect(
      await listInboxItems(ws.id, { anonSessionId: "anon-1" }, { unreadOnly: true }),
    ).toHaveLength(0);

    const cleared = await clearInboxItems(ws.id, { anonSessionId: "anon-1" });
    expect(cleared).toBe(1);
    expect(await listInboxItems(ws.id, { anonSessionId: "anon-1" })).toHaveLength(0);
  });
});
