// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FeedbackIngestionPanel } from '@/components/workspace/FeedbackIngestionPanel';
import { listFeedbackChannels } from '@/lib/sources/adapters';
import type { InboxFeedbackItem } from '@/types/signalspec';

function makeInboxItem(overrides: Partial<InboxFeedbackItem> = {}): InboxFeedbackItem {
  return {
    id: 'item-1',
    workspaceId: 'ws-live',
    provider: 'intercom',
    externalId: 'ic-1',
    channelName: '#support-inbox',
    text: 'Invites fail silently and block our onboarding.',
    authorId: 'northwind-ops',
    segment: 'enterprise',
    sourceLabel: 'Intercom · #support-inbox',
    receivedAt: '2026-12-18T10:00:00.000Z',
    consumedByRunId: null,
    ...overrides,
  };
}

describe('FeedbackSourcesTab & FeedbackIngestionPanel integration', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
  });

  it('defaults to the Sources tab with 3 Sandbox channels and syncs selected channels into inbox', async () => {
    const user = userEvent.setup();
    const syncedItem = makeInboxItem();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/sources/channels')) {
        return new Response(JSON.stringify({ channels: listFeedbackChannels() }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/workspaces/ws-live/inbox') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ items: [], unreadCount: 0, webhookToken: 'tok-abc' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/sources/sync') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            syncedCount: 1,
            skippedDuplicates: 0,
            items: [syncedItem],
            rows: [
              {
                text: syncedItem.text,
                authorId: syncedItem.authorId,
                segment: syncedItem.segment,
                sourceLabel: syncedItem.sourceLabel,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    global.fetch = fetchMock as typeof global.fetch;

    const onSubmit = vi.fn();
    render(
      <FeedbackIngestionPanel
        open
        onClose={vi.fn()}
        workspaceId="ws-live"
        readOnly={false}
        repoIndexed
        hasCredentials
        isStreaming={false}
        progressRail={null}
        onSubmit={onSubmit}
        onConfigureKey={vi.fn()}
      />,
    );

    expect(screen.getByText('#support-inbox')).toBeInTheDocument();
    expect(screen.getByText('#customer-feedback')).toBeInTheDocument();
    expect(screen.getByText('Enterprise Queue')).toBeInTheDocument();
    expect(screen.getAllByText('Sandbox').length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole('button', { name: /sync selected/i }));

    await waitFor(() => {
      expect(screen.getByText(/Synced 1 new signal/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /run extraction/i }));
    expect(onSubmit).toHaveBeenCalledWith({
      rows: [
        {
          text: syncedItem.text,
          authorId: syncedItem.authorId,
          segment: syncedItem.segment,
          sourceLabel: syncedItem.sourceLabel,
        },
      ],
      inboxItemIds: [syncedItem.id],
    });
  });

  it('fires a real POST webhook request when clicking a simulator preset and shows 201 Created', async () => {
    const user = userEvent.setup();
    const webhookItem = makeInboxItem({
      id: 'wh-item-1',
      provider: 'intercom',
      sourceLabel: 'Intercom · #vip-support',
      authorId: 'meridian-bank',
      text: 'Pending invites never expire.',
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/sources/channels')) {
        return new Response(JSON.stringify({ channels: listFeedbackChannels() }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/workspaces/ws-live/inbox')) {
        return new Response(
          JSON.stringify({ items: [], unreadCount: 0, webhookToken: 'tok-abc' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/webhooks/feedback/ws-live') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ item: webhookItem, duplicate: false, unreadCount: 1 }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    global.fetch = fetchMock as typeof global.fetch;

    render(
      <FeedbackIngestionPanel
        open
        onClose={vi.fn()}
        workspaceId="ws-live"
        readOnly={false}
        repoIndexed
        hasCredentials
        isStreaming={false}
        progressRail={null}
        onSubmit={vi.fn()}
        onConfigureKey={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /enterprise intercom escalation/i }));

    await waitFor(() => {
      expect(screen.getByText(/201 Created/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Pending invites never expire/i)).toBeInTheDocument();
  });

  it('keeps Sources inspectable on read-only demo without issuing mutation fetches and disables Run/Sync/Simulate', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/sources/channels')) {
        return new Response(JSON.stringify({ channels: listFeedbackChannels() }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    global.fetch = fetchMock as typeof global.fetch;

    render(
      <FeedbackIngestionPanel
        open
        onClose={vi.fn()}
        workspaceId="demo-dub"
        readOnly
        repoIndexed
        hasCredentials
        isStreaming={false}
        progressRail={null}
        onSubmit={vi.fn()}
        onConfigureKey={vi.fn()}
      />,
    );

    expect(screen.getByText('#support-inbox')).toBeInTheDocument();
    expect(screen.getByText(/POST \/api\/webhooks\/feedback\/demo-dub/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sync selected/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /enterprise intercom escalation/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /run extraction/i })).toBeDisabled();

    // Verify no inbox/sync/webhook write calls were made
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes('/inbox') || u.includes('/sync') || u.includes('/webhooks'))).toBe(false);
  });

  it('disables Run extraction when unread inbox payload exceeds the 150 KB cap', async () => {
    const bigItems: InboxFeedbackItem[] = Array.from({ length: 22 }, (_, i) =>
      makeInboxItem({
        id: `big-${i}`,
        externalId: `ext-${i}`,
        text: 'a'.repeat(7_500),
      }),
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/sources/channels')) {
        return new Response(JSON.stringify({ channels: listFeedbackChannels() }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/workspaces/ws-live/inbox')) {
        return new Response(
          JSON.stringify({ items: bigItems, unreadCount: bigItems.length, webhookToken: 'tok-abc' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    global.fetch = fetchMock as typeof global.fetch;

    render(
      <FeedbackIngestionPanel
        open
        onClose={vi.fn()}
        workspaceId="ws-live"
        readOnly={false}
        repoIndexed
        hasCredentials
        isStreaming={false}
        progressRail={null}
        onSubmit={vi.fn()}
        onConfigureKey={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Over the 150 KB cap/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /run extraction/i })).toBeDisabled();
  });
});
