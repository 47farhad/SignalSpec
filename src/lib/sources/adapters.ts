/**
 * SignalSpec — Pluggable Feedback Source Adapter Layer
 *
 * All external customer-feedback connectors (sandbox or future live SaaS OAuth)
 * implement `FeedbackSourceAdapter` and normalize messages into the same
 * `NormalizedSourceEvent` / `StructuredFeedbackRow` contract consumed by
 * `POST /api/signals/run`.
 */

import type {
  FeedbackSourceChannel,
  FeedbackSourceProvider,
  InboxFeedbackItem,
  SignalSegment,
  StructuredFeedbackRow,
  WebhookIngestRequest,
} from "@/types/signalspec";
import { SANDBOX_CHANNELS, type SandboxChannelFixture } from "./sandboxFixtures";

export interface NormalizedSourceEvent {
  provider: FeedbackSourceProvider;
  externalId: string;
  channelName: string;
  text: string;
  authorId: string | null;
  segment: SignalSegment;
  sourceLabel: string;
}

export interface FeedbackSourceAdapter {
  readonly provider: FeedbackSourceProvider;
  readonly mode: "sandbox" | "live";
  listChannels(): FeedbackSourceChannel[];
  fetchChannelEvents(channelId: string): Promise<NormalizedSourceEvent[]>;
  normalizeWebhookPayload(payload: WebhookIngestRequest): NormalizedSourceEvent;
}

const PROVIDER_DISPLAY_NAME: Readonly<Record<FeedbackSourceProvider, string>> = {
  intercom: "Intercom",
  slack: "Slack",
  zendesk: "Zendesk",
  discord: "Discord",
};

const DEFAULT_CHANNEL_NAME: Readonly<Record<FeedbackSourceProvider, string>> = {
  intercom: "#support-inbox",
  slack: "#customer-feedback",
  zendesk: "Enterprise Queue",
  discord: "#bug-reports",
};

function createFallbackExternalId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `wh-${ts}-${rand}`;
}

function toChannelDescriptor(fixture: SandboxChannelFixture): FeedbackSourceChannel {
  return {
    id: fixture.id,
    provider: fixture.provider,
    channelName: fixture.channelName,
    description: fixture.description,
    mode: "sandbox",
    itemCount: fixture.messages.length,
    enterpriseCount: fixture.messages.filter((m) => m.segment === "enterprise").length,
  };
}

function createSandboxAdapter(provider: FeedbackSourceProvider): FeedbackSourceAdapter {
  const providerFixtures = SANDBOX_CHANNELS.filter((c) => c.provider === provider);

  return {
    provider,
    mode: "sandbox",
    listChannels(): FeedbackSourceChannel[] {
      return providerFixtures.map(toChannelDescriptor);
    },
    async fetchChannelEvents(channelId: string): Promise<NormalizedSourceEvent[]> {
      const match = providerFixtures.find((c) => c.id === channelId);
      if (!match) return [];
      return match.messages.map((m) => ({
        provider: match.provider,
        externalId: m.externalId,
        channelName: match.channelName,
        text: m.text,
        authorId: m.authorId,
        segment: m.segment,
        sourceLabel: m.sourceLabel,
      }));
    },
    normalizeWebhookPayload(payload: WebhookIngestRequest): NormalizedSourceEvent {
      const channelName = payload.channelName?.trim() || DEFAULT_CHANNEL_NAME[provider];
      const externalId = payload.externalId?.trim() || createFallbackExternalId();
      const authorId = payload.authorId?.trim() ? payload.authorId.trim() : null;
      const segment: SignalSegment = payload.segment === "enterprise" ? "enterprise" : "default";
      const sourceLabel = `${PROVIDER_DISPLAY_NAME[provider]} · ${channelName}`;

      return {
        provider,
        externalId,
        channelName,
        text: payload.text.trim(),
        authorId,
        segment,
        sourceLabel,
      };
    },
  };
}

const ADAPTER_REGISTRY: Readonly<Record<FeedbackSourceProvider, FeedbackSourceAdapter>> = {
  intercom: createSandboxAdapter("intercom"),
  slack: createSandboxAdapter("slack"),
  zendesk: createSandboxAdapter("zendesk"),
  discord: createSandboxAdapter("discord"),
};

/** Returns all available sandbox feedback channels in canonical display order. */
export function listFeedbackChannels(): FeedbackSourceChannel[] {
  return SANDBOX_CHANNELS.map(toChannelDescriptor);
}

/** Fetches normalized events for the requested sandbox channel IDs (unknown IDs ignored). */
export async function syncSandboxChannels(
  sourceIds: readonly string[],
): Promise<NormalizedSourceEvent[]> {
  const uniqueIds = Array.from(new Set(sourceIds.map((id) => id.trim()).filter(Boolean)));
  const results: NormalizedSourceEvent[] = [];

  for (const id of uniqueIds) {
    const fixture = SANDBOX_CHANNELS.find((c) => c.id === id);
    if (!fixture) continue;
    const adapter = ADAPTER_REGISTRY[fixture.provider];
    const events = await adapter.fetchChannelEvents(id);
    results.push(...events);
  }

  return results;
}

/** Normalizes an incoming webhook payload using the matching provider adapter. */
export function normalizeWebhookEvent(payload: WebhookIngestRequest): NormalizedSourceEvent {
  const adapter = ADAPTER_REGISTRY[payload.provider];
  return adapter.normalizeWebhookPayload(payload);
}

/** Converts inbox items into `StructuredFeedbackRow[]` ready for `POST /api/signals/run`. */
export function inboxItemsToStructuredRows(
  items: ReadonlyArray<Pick<InboxFeedbackItem, "text" | "authorId" | "segment" | "sourceLabel">>,
): StructuredFeedbackRow[] {
  return items.map((item) => ({
    text: item.text,
    authorId: item.authorId,
    segment: item.segment,
    sourceLabel: item.sourceLabel,
  }));
}
