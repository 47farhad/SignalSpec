// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FeedbackIngestionPanel } from '@/components/workspace/FeedbackIngestionPanel';
import { listFeedbackChannels } from '@/lib/sources/adapters';
import type { InboxFeedbackItem } from '@/types/signalspec';
import type { FeedbackIngestionPanelProps } from '@/components/workspace/FeedbackIngestionPanel';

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

const noop = () => undefined;

function panel(overrides: Partial<FeedbackIngestionPanelProps> = {}) {
  return (
    <FeedbackIngestionPanel
      open
      onClose={noop}
      workspaceId="ws-live"
      readOnly={false}
      repoIndexed
      pendingCount={0}
      storedCount={1284}
      retentionDays={90}
      hasCredentials
      isStreaming={false}
      rebuilding={false}
      progressRail={null}
      onAdd={vi.fn(async () => null)}
      onProcess={noop}
      onRebuild={noop}
      onConfigureKey={noop}
      {...overrides}
    />
  );
}

function inboxFetch(items: InboxFeedbackItem[] = [], extra?: (url: string, init?: RequestInit) => Response | undefined) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = extra?.(url, init);
    if (custom) return custom;
    if (url.includes('/api/sources/channels')) return Response.json({ channels: listFeedbackChannels() });
    if (url.includes('/api/workspaces/ws-live/inbox')) return Response.json({ items, unreadCount: items.length, webhookToken: 'tok-abc' });
    return new Response('{}', { status: 404 });
  }) as typeof global.fetch;
}

describe('FeedbackSourcesTab & FeedbackIngestionPanel integration', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    global.fetch = inboxFetch();
  });

  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
  });

  it('shows stored feedback and retention instead of the old corpus gauge, keeping only the per-batch gauge', async () => {
    const user = userEvent.setup();
    render(panel());

    expect(screen.getByText('Stored feedback')).toBeInTheDocument();
    expect(screen.getByText(/1,284/)).toBeInTheDocument();
    expect(screen.getByText(/kept 90 days/)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: 'Project feedback' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Oldest feedback will drop off/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Paste' }));
    expect(screen.getByRole('progressbar', { name: 'Feedback payload size' })).toHaveAttribute('aria-valuenow', '0');
  });

  it('defaults to the Sources tab, syncs channels into "Waiting to be processed", and processes them without sending rows', async () => {
    const user = userEvent.setup();
    const syncedItem = makeInboxItem();
    global.fetch = inboxFetch([], (url, init) =>
      url.includes('/api/sources/sync') && init?.method === 'POST'
        ? Response.json({ syncedCount: 1, skippedDuplicates: 0, items: [syncedItem], rows: [] })
        : undefined,
    );

    const onProcess = vi.fn();
    render(panel({ onProcess }));

    expect(screen.getByText('#support-inbox')).toBeInTheDocument();
    expect(screen.getByText('#customer-feedback')).toBeInTheDocument();
    expect(screen.getByText('Enterprise Queue')).toBeInTheDocument();
    expect(screen.getAllByText('Sandbox').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Waiting to be processed')).toBeInTheDocument();
    expect(screen.getByText('Nothing waiting. New feedback from connected sources and webhooks lands here.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Process now' })).toBeDisabled();
    // Synced and webhook items are already stored, so there is nothing to add from this tab.
    expect(screen.queryByRole('button', { name: 'Add to project' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /sync selected/i }));
    await waitFor(() => expect(screen.getByText(/Synced 1 new signal/i)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Process now' }));
    expect(onProcess).toHaveBeenCalledWith({});
  });

  it('fires a real POST webhook request when clicking a simulator preset and shows 201 Created', async () => {
    const user = userEvent.setup();
    const webhookItem = makeInboxItem({
      id: 'wh-item-1',
      sourceLabel: 'Intercom · #vip-support',
      authorId: 'meridian-bank',
      text: 'Pending invites never expire.',
    });
    global.fetch = inboxFetch([], (url, init) =>
      url.includes('/api/webhooks/feedback/ws-live') && init?.method === 'POST'
        ? Response.json({ item: webhookItem, duplicate: false, unreadCount: 1 }, { status: 201 })
        : undefined,
    );

    render(panel());
    await user.click(screen.getByRole('button', { name: /enterprise intercom escalation/i }));

    await waitFor(() => expect(screen.getByText(/201 Created/i)).toBeInTheDocument());
    expect(screen.getByText(/Pending invites never expire/i)).toBeInTheDocument();
  });

  it('keeps Sources inspectable on the read-only demo and disables Process/Add/Sync/Simulate/Rebuild', async () => {
    const user = userEvent.setup();
    const fetchMock = inboxFetch();
    global.fetch = fetchMock;
    render(panel({ workspaceId: 'demo-dub', readOnly: true }));

    expect(screen.getByText('#support-inbox')).toBeInTheDocument();
    expect(screen.getByText(/POST \/api\/webhooks\/feedback\/demo-dub/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sync selected/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /enterprise intercom escalation/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Process now' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rebuild issues' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rebuild issues' })).toHaveAttribute('title', 'The demo project is read-only.');

    await user.click(screen.getByRole('radio', { name: 'Paste' }));
    expect(screen.getByRole('button', { name: 'Add to project' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add to project' })).toHaveAttribute('title', 'The demo project is read-only.');

    const urls = vi.mocked(fetchMock).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes('/sync') || u.includes('/webhooks'))).toBe(false);
  });

  it('disables Add to project and Process now when the pasted batch exceeds the 150 KB cap', async () => {
    const user = userEvent.setup();
    render(panel());
    await user.click(screen.getByRole('radio', { name: 'Paste' }));
    await user.click(screen.getByRole('textbox', { name: 'Raw feedback' }));
    await user.paste('a'.repeat(151 * 1024));

    expect(screen.getByText(/Over the 150 KB cap/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to project' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Process now' })).toBeDisabled();
  });

  it('"Add to project" stores without a model and clears the composer; a server error keeps it and shows an alert', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn<FeedbackIngestionPanelProps['onAdd']>().mockResolvedValueOnce('Feedback exceeds the 150 KB limit.').mockResolvedValueOnce(null);
    const onProcess = vi.fn();
    // No model at all: the contract-kept "Configure BYOK Key" replaces Process now, but storing still works.
    render(panel({ hasCredentials: false, onAdd, onProcess }));
    expect(screen.getByRole('button', { name: 'Configure BYOK Key' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Process now' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Paste' }));
    const textarea = screen.getByRole('textbox', { name: 'Raw feedback' });
    await user.click(textarea);
    await user.paste('Invites fail silently.');
    await user.click(screen.getByRole('button', { name: 'Add to project' }));

    expect(onAdd).toHaveBeenCalledWith({ rawText: 'Invites fail silently.' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Feedback exceeds the 150 KB limit.');
    expect(textarea).toHaveValue('Invites fail silently.');

    await user.click(screen.getByRole('button', { name: 'Add to project' }));
    await waitFor(() => expect(textarea).toHaveValue(''));
    expect(onProcess).not.toHaveBeenCalled();
  });

  it('"Process now" sends the pasted batch for immediate processing and shows the waiting reason when idle', async () => {
    const user = userEvent.setup();
    const onProcess = vi.fn();
    render(panel({ onProcess }));
    await user.click(screen.getByRole('radio', { name: 'Paste' }));
    expect(screen.getByText('Nothing waiting.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Process now' })).toBeDisabled();

    await user.click(screen.getByRole('textbox', { name: 'Raw feedback' }));
    await user.paste('Exports time out.');
    await user.click(screen.getByRole('button', { name: 'Process now' }));
    expect(onProcess).toHaveBeenCalledWith({ rawText: 'Exports time out.' });
  });

  it('confirms before rebuilding, and explains why Rebuild is disabled', async () => {
    const user = userEvent.setup();
    const onRebuild = vi.fn();
    const { rerender } = render(panel({ onRebuild }));

    await user.click(screen.getByRole('button', { name: 'Rebuild issues' }));
    const dialog = screen.getByRole('dialog', { name: 'Rebuild all issues?' });
    expect(dialog).toHaveTextContent('re-groups all 1,284 stored items');
    expect(dialog).toHaveTextContent('Your manual merges and splits are kept.');

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(onRebuild).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Rebuild all issues?' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rebuild issues' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Rebuild all issues?' })).getByRole('button', { name: 'Rebuild issues' }));
    expect(onRebuild).toHaveBeenCalledTimes(1);

    rerender(panel({ onRebuild, hasCredentials: false }));
    expect(screen.getByRole('button', { name: 'Rebuild issues' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rebuild issues' })).toHaveAttribute('title', 'Needs a saved key, Vertex AI or a session key.');
    rerender(panel({ onRebuild, rebuilding: true }));
    expect(screen.getByRole('button', { name: 'Rebuild issues' })).toHaveAttribute('title', 'Already rebuilding.');
  });
});
