import { describe, expect, it } from "vitest";
import {
  inboxItemsToStructuredRows,
  listFeedbackChannels,
  normalizeWebhookEvent,
  syncSandboxChannels,
} from "@/lib/sources/adapters";
import { WEBHOOK_SIMULATOR_PRESETS } from "@/lib/sources/sandboxFixtures";

describe("FeedbackSourceAdapter layer", () => {
  it("lists Intercom, Slack, and Zendesk sandbox channels with accurate counts and no GitHub source", () => {
    const channels = listFeedbackChannels();
    expect(channels.map((c) => c.id)).toEqual([
      "intercom-support",
      "slack-feedback",
      "zendesk-enterprise",
    ]);
    for (const ch of channels) {
      expect(ch.mode).toBe("sandbox");
      expect(ch.itemCount).toBeGreaterThanOrEqual(4);
      expect(ch.provider).not.toBe("github");
    }
  });

  it("fetches normalized events for selected channel IDs and ignores unknown IDs", async () => {
    const events = await syncSandboxChannels(["intercom-support", "unknown-channel"]);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((e) => e.provider === "intercom" && e.externalId.length > 0)).toBe(true);
  });

  it("normalizes an incoming webhook payload into a deterministic sourceLabel and externalId", () => {
    const normalized = normalizeWebhookEvent({
      provider: "slack",
      channelName: "#enterprise-escalations",
      text: "SSO callback fails after rotating SAML cert.",
      authorId: "northwind-ops",
      segment: "enterprise",
    });
    expect(normalized.provider).toBe("slack");
    expect(normalized.sourceLabel).toBe("Slack · #enterprise-escalations");
    expect(normalized.externalId).toMatch(/^wh-/);
    expect(normalized.segment).toBe("enterprise");
  });

  it("converts inbox items to StructuredFeedbackRow[] preserving authorId, segment, and sourceLabel", () => {
    const rows = inboxItemsToStructuredRows([
      {
        text: "Webhook retries are missing.",
        authorId: "acct-1",
        segment: "enterprise",
        sourceLabel: "Zendesk #9012",
      },
    ]);
    expect(rows).toEqual([
      {
        text: "Webhook retries are missing.",
        authorId: "acct-1",
        segment: "enterprise",
        sourceLabel: "Zendesk #9012",
      },
    ]);
  });

  it("exposes at least 3 ready-to-fire webhook simulator presets", () => {
    expect(WEBHOOK_SIMULATOR_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const preset of WEBHOOK_SIMULATOR_PRESETS) {
      expect(preset.payload.text.trim().length).toBeGreaterThan(15);
    }
  });
});
