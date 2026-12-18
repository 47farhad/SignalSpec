/**
 * SignalSpec — Curated Sandbox Feedback Fixtures & Webhook Simulator Presets
 *
 * Pure, browser- and server-safe module containing realistic multi-channel
 * customer feedback (Intercom, Slack, Zendesk, Discord). Zero PII, zero secrets,
 * and intentionally zero GitHub Issues so SignalSpec never reads where it writes.
 */

import type {
  FeedbackSourceProvider,
  SignalSegment,
  WebhookIngestRequest,
} from "@/types/signalspec";

export interface SandboxChannelFixture {
  id: string;
  provider: FeedbackSourceProvider;
  channelName: string;
  description: string;
  messages: ReadonlyArray<{
    externalId: string;
    text: string;
    authorId: string | null;
    segment: SignalSegment;
    sourceLabel: string;
  }>;
}

export interface WebhookSimulatorPreset {
  id: string;
  label: string;
  badge: string;
  payload: WebhookIngestRequest;
}

export const SANDBOX_CHANNELS: readonly SandboxChannelFixture[] = [
  {
    id: "intercom-support",
    provider: "intercom",
    channelName: "#support-inbox",
    description: "Live support chats covering onboarding, invites, and role management.",
    messages: [
      {
        externalId: "ic-conv-4012",
        text: "We invited 40 teammates last week and half of them never received the email. There is no way to resend an invite or see who is still pending — our rollout is completely blocked.",
        authorId: "northwind-ops",
        segment: "enterprise",
        sourceLabel: "Intercom · #support-inbox",
      },
      {
        externalId: "ic-conv-4019",
        text: "I cannot figure out how to change a member's role from viewer to editor after they accept the invite. Do I really have to remove and re-invite them?",
        authorId: "pebble-studio",
        segment: "default",
        sourceLabel: "Intercom · #support-inbox",
      },
      {
        externalId: "ic-conv-4027",
        text: "Bulk CSV exports over 5,000 rows spin for two minutes and then crash the browser tab. Finance needs this report every Friday.",
        authorId: "brightlane-hq",
        segment: "default",
        sourceLabel: "Intercom · #support-inbox",
      },
      {
        externalId: "ic-conv-4035",
        text: "When we paste a custom domain with an uppercase letter, verification silently fails without telling us to lowercase it.",
        authorId: "cedar-labs",
        segment: "default",
        sourceLabel: "Intercom · #support-inbox",
      },
      {
        externalId: "ic-conv-4041",
        text: "Our onboarding team needs an audit log showing who invited or removed workspace members before our SOC 2 review next month.",
        authorId: "atlas-freight",
        segment: "enterprise",
        sourceLabel: "Intercom · #support-inbox",
      },
    ],
  },
  {
    id: "slack-feedback",
    provider: "slack",
    channelName: "#customer-feedback",
    description: "Shared Slack Connect escalations, renewal risks, and workflow friction.",
    messages: [
      {
        externalId: "slk-msg-9101",
        text: "If team invites keep failing silently with no retry button we will have to migrate to another tool before our annual renewal next month.",
        authorId: "northwind-ops",
        segment: "enterprise",
        sourceLabel: "Slack · #customer-feedback",
      },
      {
        externalId: "slk-msg-9108",
        text: "Webhook deliveries that get a 500 timeout are permanently marked failed with no manual retry or dead-letter queue. We had to reconcile missing events by hand.",
        authorId: "fernhill-dev",
        segment: "default",
        sourceLabel: "Slack · #customer-feedback",
      },
      {
        externalId: "slk-msg-9115",
        text: "The main dashboard takes 8 to 10 seconds to load once a workspace passes a few hundred items, and filtering by tag makes it even slower.",
        authorId: "kiteworks-eng",
        segment: "default",
        sourceLabel: "Slack · #customer-feedback",
      },
      {
        externalId: "slk-msg-9122",
        text: "Every time we rotate a webhook signing secret, all active integrations break immediately. We need a 24-hour dual-secret grace period.",
        authorId: "atlas-freight",
        segment: "enterprise",
        sourceLabel: "Slack · #customer-feedback",
      },
      {
        externalId: "slk-msg-9130",
        text: "Would love keyboard shortcuts to jump between filtered items without grabbing the mouse during weekly triage.",
        authorId: "harbor-design",
        segment: "default",
        sourceLabel: "Slack · #customer-feedback",
      },
    ],
  },
  {
    id: "zendesk-enterprise",
    provider: "zendesk",
    channelName: "Enterprise Queue",
    description: "High-priority procurement blockers, security reviews, and SLA tickets.",
    messages: [
      {
        externalId: "zd-ticket-8840",
        text: "Security review requires that only workspace admins can invite external users. Right now any regular member can invite anyone, which is a hard procurement blocker.",
        authorId: "atlas-freight",
        segment: "enterprise",
        sourceLabel: "Zendesk · Enterprise Queue",
      },
      {
        externalId: "zd-ticket-8851",
        text: "We need SAML SSO group sync to map directly to workspace roles so departing employees lose access automatically.",
        authorId: "meridian-bank",
        segment: "enterprise",
        sourceLabel: "Zendesk · Enterprise Queue",
      },
      {
        externalId: "zd-ticket-8864",
        text: "Scheduled CSV exports should email a signed download link asynchronously instead of blocking the HTTP request until it times out.",
        authorId: "northwind-ops",
        segment: "enterprise",
        sourceLabel: "Zendesk · Enterprise Queue",
      },
      {
        externalId: "zd-ticket-8872",
        text: "Webhook retry backoff needs exponential jitter and a visible delivery history table with response status codes for our SRE team.",
        authorId: "veridian-cloud",
        segment: "enterprise",
        sourceLabel: "Zendesk · Enterprise Queue",
      },
    ],
  },
] as const;

export const WEBHOOK_SIMULATOR_PRESETS: readonly WebhookSimulatorPreset[] = [
  {
    id: "preset-intercom-escalation",
    label: "Enterprise Intercom escalation",
    badge: "Intercom · Enterprise",
    payload: {
      provider: "intercom",
      channelName: "#vip-support",
      authorId: "meridian-bank",
      segment: "enterprise",
      text: "Our security audit flagged that pending team invitations never expire and cannot be revoked from the settings page. This is blocking our Q4 expansion.",
    },
  },
  {
    id: "preset-slack-churn",
    label: "Slack Connect churn warning",
    badge: "Slack · Enterprise",
    payload: {
      provider: "slack",
      channelName: "#enterprise-escalations",
      authorId: "veridian-cloud",
      segment: "enterprise",
      text: "Two failed webhook bursts dropped billing notifications overnight with zero retry alerts. If we cannot replay failed deliveries we cannot stay on this plan.",
    },
  },
  {
    id: "preset-discord-bug",
    label: "Discord community bug report",
    badge: "Discord · Default",
    payload: {
      provider: "discord",
      channelName: "#bug-reports",
      authorId: "solstice-dev",
      segment: "default",
      text: "Exporting filtered analytics to CSV drops the timezone offset column, so all timestamps look shifted by 5 hours in Excel.",
    },
  },
] as const;
