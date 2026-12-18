'use client';

import { useState } from 'react';
import {
  Check,
  Inbox,
  RefreshCw,
  Send,
  Trash2,
  TriangleAlert,
  Webhook,
} from 'lucide-react';
import type { FeedbackSourceProvider } from '@/types/signalspec';
import type { UseFeedbackInboxResult } from '@/hooks/useFeedbackInbox';
import { WEBHOOK_SIMULATOR_PRESETS } from '@/lib/sources/sandboxFixtures';
import { Badge, Button, MonoText, cn } from '@/components/ui';

export interface FeedbackSourcesTabProps {
  workspaceId: string;
  readOnly: boolean;
  inbox: UseFeedbackInboxResult;
}

const PROVIDER_LABELS: Readonly<Record<FeedbackSourceProvider, string>> = {
  intercom: 'Intercom',
  slack: 'Slack',
  zendesk: 'Zendesk',
  discord: 'Discord',
};

export function FeedbackSourcesTab({
  workspaceId,
  readOnly,
  inbox,
}: FeedbackSourcesTabProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    inbox.channels.map((c) => c.id),
  );
  const [customOpen, setCustomOpen] = useState(false);
  const [customProvider, setCustomProvider] =
    useState<FeedbackSourceProvider>('intercom');
  const [customSegment, setCustomSegment] = useState<'enterprise' | 'default'>(
    'enterprise',
  );
  const [customAuthor, setCustomAuthor] = useState('acme-ops');
  const [customText, setCustomText] = useState('');

  function toggleChannel(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleCustomWebhook() {
    const trimmed = customText.trim();
    if (!trimmed || readOnly) return;
    await inbox.simulateWebhook({
      provider: customProvider,
      authorId: customAuthor.trim() || null,
      segment: customSegment,
      text: trimmed,
    });
    setCustomText('');
  }

  const endpointPath = `POST /api/webhooks/feedback/${workspaceId || '<workspaceId>'}`;

  return (
    <div className="flex flex-col gap-5">
      {/* ---- 1. Connected Sources (Sandbox) ---- */}
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-medium text-fg">Connected sources</h3>
            <Badge tone="info">Sandbox</Badge>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={readOnly || selectedIds.length === 0 || inbox.isSyncing}
            onClick={() => void inbox.syncChannels(selectedIds)}
          >
            <RefreshCw
              className={cn('size-3.5', inbox.isSyncing && 'animate-spin')}
              aria-hidden="true"
            />
            {inbox.isSyncing ? 'Syncing…' : 'Sync selected'}
          </Button>
        </div>

        <p className="text-meta text-fg-subtle">
          Simulated SaaS adapters normalize customer threads into your workspace inbox before Stage 1 verification.
        </p>

        <div className="flex flex-col gap-2">
          {inbox.channels.map((ch) => {
            const checked = selectedIds.includes(ch.id);
            return (
              <button
                key={ch.id}
                type="button"
                role="checkbox"
                aria-checked={checked}
                disabled={readOnly}
                onClick={() => toggleChannel(ch.id)}
                className={cn(
                  'focus-ring flex w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-70',
                  checked
                    ? 'border-info-solid/40 bg-info-bg/40'
                    : 'border-line bg-surface-sunken hover:bg-surface-hover',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
                    checked
                      ? 'border-info-solid bg-info-solid text-white'
                      : 'border-line-strong bg-surface',
                  )}
                >
                  {checked && <Check className="size-3" strokeWidth={3} />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-fg">
                      {PROVIDER_LABELS[ch.provider]}
                    </span>
                    <MonoText tone="subtle" className="text-meta">
                      {ch.channelName}
                    </MonoText>
                    <span className="ml-auto font-mono text-2xs tabular-nums text-fg-subtle">
                      {ch.itemCount} items · {ch.enterpriseCount} enterprise
                    </span>
                  </div>
                  <p className="mt-0.5 text-meta text-fg-muted">{ch.description}</p>
                </div>
              </button>
            );
          })}
        </div>

        {inbox.lastSyncNote && (
          <p className="text-meta text-success" role="status">
            {inbox.lastSyncNote}
          </p>
        )}
      </section>

      {/* ---- 2. Live Webhook Simulator ---- */}
      <section className="flex flex-col gap-2.5 border-t border-line pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Webhook className="size-3.5 text-fg-subtle" aria-hidden="true" />
            <h3 className="text-[13px] font-medium text-fg">Webhook simulator</h3>
          </div>
          {inbox.lastWebhookStatus && (
            <Badge tone={inbox.lastWebhookStatus.duplicate ? 'neutral' : 'success'}>
              {inbox.lastWebhookStatus.status === 201
                ? '201 Created'
                : `${inbox.lastWebhookStatus.status} Duplicate`}{' '}
              · {inbox.lastWebhookStatus.sourceLabel}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-sunken px-3 py-2">
          <MonoText tone="muted" className="truncate text-2xs" title={endpointPath}>
            {endpointPath}
          </MonoText>
          {inbox.webhookToken && (
            <MonoText tone="subtle" className="text-2xs">
              token: {inbox.webhookToken.slice(0, 8)}…
            </MonoText>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {WEBHOOK_SIMULATOR_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              size="sm"
              variant="secondary"
              disabled={readOnly || inbox.isSimulating}
              onClick={() => void inbox.simulateWebhook(preset.payload)}
            >
              <Send className="size-3" aria-hidden="true" />
              {preset.label}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            disabled={readOnly}
            onClick={() => setCustomOpen((prev) => !prev)}
          >
            {customOpen ? 'Hide custom' : 'Custom event'}
          </Button>
        </div>

        {customOpen && (
          <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface-sunken p-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Webhook provider"
                value={customProvider}
                onChange={(e) =>
                  setCustomProvider(e.target.value as FeedbackSourceProvider)
                }
                className="h-8 rounded-md border border-line bg-surface px-2 text-meta text-fg"
              >
                <option value="intercom">Intercom</option>
                <option value="slack">Slack</option>
                <option value="zendesk">Zendesk</option>
                <option value="discord">Discord</option>
              </select>
              <select
                aria-label="Customer segment"
                value={customSegment}
                onChange={(e) =>
                  setCustomSegment(e.target.value as 'enterprise' | 'default')
                }
                className="h-8 rounded-md border border-line bg-surface px-2 text-meta text-fg"
              >
                <option value="enterprise">Enterprise</option>
                <option value="default">Default</option>
              </select>
              <input
                type="text"
                aria-label="Account or author ID"
                value={customAuthor}
                onChange={(e) => setCustomAuthor(e.target.value)}
                placeholder="account-id"
                className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 font-mono text-meta text-fg placeholder:text-fg-subtle"
              />
            </div>
            <textarea
              aria-label="Custom webhook message"
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="Write a simulated customer ticket to POST to the webhook endpoint…"
              rows={3}
              className="w-full resize-y rounded-lg border border-line bg-surface p-2.5 text-body text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="secondary"
                disabled={readOnly || !customText.trim() || inbox.isSimulating}
                onClick={() => void handleCustomWebhook()}
              >
                <Send className="size-3" aria-hidden="true" />
                Send webhook POST
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* ---- 3. Workspace Inbox Preview ---- */}
      <section className="flex flex-col gap-2 border-t border-line pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Inbox className="size-3.5 text-fg-subtle" aria-hidden="true" />
            <h3 className="text-[13px] font-medium text-fg">Workspace inbox</h3>
            <span className="rounded-full bg-surface-hover px-2 py-0.5 font-mono text-2xs tabular-nums text-fg-muted">
              {inbox.unreadCount} unread
            </span>
          </div>
          {inbox.items.length > 0 && !readOnly && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void inbox.clearInbox()}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              Clear
            </Button>
          )}
        </div>

        {inbox.error && (
          <p role="alert" className="flex items-center gap-1.5 text-meta text-danger">
            <TriangleAlert className="size-3.5" aria-hidden="true" />
            {inbox.error}
          </p>
        )}

        {inbox.unreadItems.length === 0 ? (
          <p className="rounded-xl bg-surface-sunken px-3.5 py-4 text-meta text-fg-subtle">
            {readOnly
              ? 'Demo workspace inbox is read-only. Create a workspace from a repo to sync sources or fire live webhooks.'
              : 'Inbox is empty. Sync a sandbox channel above or fire a simulated webhook event.'}
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface-sunken px-3.5">
            {inbox.unreadItems.slice(0, 5).map((item) => (
              <li key={item.id} className="flex flex-col gap-1 py-2.5">
                <span className="line-clamp-2 text-body text-fg-muted">
                  {item.text}
                </span>
                <span className="flex flex-wrap items-center gap-2 text-meta text-fg-subtle">
                  <span>{item.sourceLabel}</span>
                  {item.authorId && (
                    <MonoText tone="subtle">{item.authorId}</MonoText>
                  )}
                  {item.segment === 'enterprise' && (
                    <span className="text-info">Enterprise</span>
                  )}
                </span>
              </li>
            ))}
            {inbox.unreadItems.length > 5 && (
              <li className="py-2 text-meta tabular-nums text-fg-subtle">
                +{inbox.unreadItems.length - 5} more unread signals ready to ingest
              </li>
            )}
          </ul>
        )}
      </section>
    </div>
  );
}
