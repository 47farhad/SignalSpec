'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  FeedbackSourceChannel,
  InboxFeedbackItem,
  SourceSyncResponse,
  WebhookIngestRequest,
  WorkspaceInboxResponse,
} from '@/types/signalspec';
import { listFeedbackChannels } from '@/lib/sources/adapters';

export interface LastWebhookStatus {
  status: number;
  duplicate: boolean;
  sourceLabel: string;
}

export interface UseFeedbackInboxResult {
  channels: FeedbackSourceChannel[];
  items: InboxFeedbackItem[];
  unreadItems: InboxFeedbackItem[];
  unreadCount: number;
  webhookToken: string | null;
  isLoading: boolean;
  isSyncing: boolean;
  isSimulating: boolean;
  lastSyncNote: string | null;
  lastWebhookStatus: LastWebhookStatus | null;
  error: string | null;
  refreshInbox: () => Promise<void>;
  syncChannels: (sourceIds: string[]) => Promise<void>;
  simulateWebhook: (payload: WebhookIngestRequest) => Promise<void>;
  markConsumed: (itemIds: string[], runId: string) => Promise<void>;
  clearInbox: () => Promise<void>;
}

export function useFeedbackInbox(
  workspaceId: string,
  readOnly: boolean,
): UseFeedbackInboxResult {
  const [channels, setChannels] = useState<FeedbackSourceChannel[]>(() =>
    listFeedbackChannels(),
  );
  const [items, setItems] = useState<InboxFeedbackItem[]>([]);
  const [webhookToken, setWebhookToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSimulating, setIsSimulating] = useState(false);
  const [lastSyncNote, setLastSyncNote] = useState<string | null>(null);
  const [lastWebhookStatus, setLastWebhookStatus] =
    useState<LastWebhookStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const unreadItems = useMemo(
    () => items.filter((item) => item.consumedByRunId === null),
    [items],
  );

  const refreshInbox = useCallback(async () => {
    if (!workspaceId || readOnly) {
      setItems([]);
      setWebhookToken(null);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/inbox`,
        { method: 'GET', cache: 'no-store' },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Failed to load inbox (${res.status}).`);
      }
      const data = (await res.json()) as WorkspaceInboxResponse;
      setItems(Array.isArray(data.items) ? data.items : []);
      setWebhookToken(data.webhookToken ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace inbox.');
    } finally {
      setIsLoading(false);
    }
  }, [workspaceId, readOnly]);

  useEffect(() => {
    if (readOnly || !workspaceId) return;
    let active = true;
    void (async () => {
      try {
        const res = await fetch('/api/sources/channels', {
          method: 'GET',
          cache: 'no-store',
        });
        if (!res.ok || !active) return;
        const data = (await res.json()) as { channels?: FeedbackSourceChannel[] };
        if (active && Array.isArray(data.channels) && data.channels.length > 0) {
          setChannels(data.channels);
        }
      } catch {
        // Fallback to built-in sandbox channel metadata
      }
    })();
    return () => {
      active = false;
    };
  }, [readOnly, workspaceId]);

  useEffect(() => {
    void refreshInbox();
  }, [refreshInbox]);

  const syncChannels = useCallback(
    async (sourceIds: string[]) => {
      if (readOnly || !workspaceId || sourceIds.length === 0) return;
      setIsSyncing(true);
      setError(null);
      try {
        const res = await fetch('/api/sources/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspaceId, sourceIds }),
        });
        const data = (await res.json().catch(() => null)) as
          | (SourceSyncResponse & { error?: string })
          | null;
        if (!res.ok || !data) {
          throw new Error(data?.error ?? `Source sync failed (${res.status}).`);
        }
        setItems(Array.isArray(data.items) ? data.items : []);
        setLastSyncNote(
          data.syncedCount > 0
            ? `Synced ${data.syncedCount} new signal${data.syncedCount === 1 ? '' : 's'}${
                data.skippedDuplicates > 0
                  ? ` (${data.skippedDuplicates} already in inbox)`
                  : ''
              }.`
            : `Already up to date (${data.skippedDuplicates} duplicate${
                data.skippedDuplicates === 1 ? '' : 's'
              } skipped).`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Source sync failed.');
      } finally {
        setIsSyncing(false);
      }
    },
    [workspaceId, readOnly],
  );

  const simulateWebhook = useCallback(
    async (payload: WebhookIngestRequest) => {
      if (readOnly || !workspaceId) return;
      setIsSimulating(true);
      setError(null);
      try {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
        };
        if (webhookToken) {
          headers['x-signalspec-webhook-token'] = webhookToken;
        }
        const res = await fetch(
          `/api/webhooks/feedback/${encodeURIComponent(workspaceId)}`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
          },
        );
        const data = (await res.json().catch(() => null)) as {
          item?: InboxFeedbackItem | null;
          duplicate?: boolean;
          error?: string;
        } | null;
        if (!res.ok || !data) {
          throw new Error(data?.error ?? `Webhook delivery failed (${res.status}).`);
        }
        const delivered = data.item ?? null;
        setLastWebhookStatus({
          status: res.status,
          duplicate: Boolean(data.duplicate),
          sourceLabel: delivered?.sourceLabel ?? payload.provider,
        });
        if (delivered) {
          setItems((prev) => {
            const exists = prev.some((i) => i.id === delivered.id);
            return exists ? prev : [delivered, ...prev];
          });
        } else {
          await refreshInbox();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Webhook simulation failed.');
      } finally {
        setIsSimulating(false);
      }
    },
    [workspaceId, readOnly, webhookToken, refreshInbox],
  );

  const markConsumed = useCallback(
    async (itemIds: string[], runId: string) => {
      if (readOnly || !workspaceId || itemIds.length === 0) return;
      try {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/inbox`,
          {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ itemIds, runId }),
          },
        );
        if (!res.ok) return;
        const idSet = new Set(itemIds);
        setItems((prev) =>
          prev.map((item) =>
            idSet.has(item.id) ? { ...item, consumedByRunId: runId } : item,
          ),
        );
      } catch {
        // Non-fatal: next refresh reconciles inbox state
      }
    },
    [workspaceId, readOnly],
  );

  const clearInbox = useCallback(async () => {
    if (readOnly || !workspaceId) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/inbox`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? `Failed to clear inbox (${res.status}).`);
      }
      setItems([]);
      setLastSyncNote(null);
      setLastWebhookStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear inbox.');
    }
  }, [workspaceId, readOnly]);

  return {
    channels,
    items,
    unreadItems,
    unreadCount: unreadItems.length,
    webhookToken,
    isLoading,
    isSyncing,
    isSimulating,
    lastSyncNote,
    lastWebhookStatus,
    error,
    refreshInbox,
    syncChannels,
    simulateWebhook,
    markConsumed,
    clearInbox,
  };
}
