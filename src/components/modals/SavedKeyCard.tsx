'use client';

import { useState } from 'react';
import type { LLMCredentialMetadata } from '@/types/signalspec';
import { DEFAULT_PROVIDER_MODELS } from '@/lib/constants';
import type { AccountKeyResult } from '@/hooks/useAccountKey';
import { Button, MonoText, cn } from '@/components/ui';
import { timeAgo } from '@/components/projects/BackgroundStatus';

export interface SavedKeyCardProps {
  credential: LLMCredentialMetadata;
  /** Vertex AI keeps background processing on after the saved key is deleted. */
  vertexEntitled: boolean;
  onReplace: () => void;
  onDelete: () => Promise<AccountKeyResult>;
  /** Called after a successful delete (the dialog moves focus to the key field). */
  onDeleted: () => void;
}

/** Saved-key metadata with Replace and an inline Delete confirm. The key itself is never shown. */
export function SavedKeyCard({ credential, vertexEntitled, onReplace, onDelete, onDeleted }: SavedKeyCardProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = Boolean(credential.lastError);
  const label = DEFAULT_PROVIDER_MODELS[credential.provider].label;

  async function remove() {
    setBusy(true);
    setError(null);
    const result = await onDelete();
    setBusy(false);
    if (result.ok) onDeleted();
    else setError(result.error);
  }

  return (
    <section aria-label="Saved to your account" className="flex flex-col gap-2">
      <h3 className="text-meta font-medium text-fg">Saved to your account</h3>
      <div className="flex flex-col gap-2 rounded-xl bg-surface-sunken p-3">
        <div className="flex items-center gap-2 text-[13px] text-fg">
          <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', invalid ? 'bg-danger-solid' : 'bg-success-solid')} />
          {label}
          <MonoText tone="muted" className="text-meta">
            …{credential.keyLast4}
          </MonoText>
        </div>
        <p className="font-mono text-meta tabular-nums text-fg-subtle">
          Saved {credential.updatedAt.slice(0, 10)} · {credential.lastUsedAt ? `last used ${timeAgo(credential.lastUsedAt)}` : 'never used'}
        </p>
        {invalid && (
          <p className="text-meta text-danger" title={credential.lastError}>
            {credential.rejectedAt
              ? `Rejected on ${credential.rejectedAt.slice(0, 10)}. Background processing is paused.`
              : `Rejected: ${credential.lastError}. Background processing is paused.`}
          </p>
        )}
        {error && (
          <p role="alert" className="text-meta text-danger">
            {error}
          </p>
        )}

        {confirming ? (
          <div className="flex flex-col gap-2">
            <p className="text-meta text-fg-muted">
              Delete your saved key? Background processing stops{vertexEntitled ? ', unless Vertex AI takes over' : ''}.
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" autoFocus onClick={() => setConfirming(false)} disabled={busy}>
                Cancel
              </Button>
              <Button size="sm" variant="danger" onClick={() => void remove()} disabled={busy}>
                Delete key
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button size="sm" variant={invalid ? 'primary' : 'secondary'} onClick={onReplace}>
              Replace
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
              Delete
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
