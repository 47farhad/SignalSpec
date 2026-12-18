'use client';

import { X } from 'lucide-react';
import type { SinceLastVisitSummary } from '@/types/signalspec';

const MAX_PARTS = 3;

interface Part {
  key: string;
  count: number;
  text: string;
  /** Issue to select when the part is clicked; plain text when absent. */
  issueId?: string;
}

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

const DEMO_SINCE_LABEL = 'Mon 09:00';

function formatSince(iso: string): string {
  const d = new Date(iso);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const days = (Date.now() - d.getTime()) / 86_400_000;
  if (days >= 0 && days < 7) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function buildParts(summary: SinceLastVisitSummary): Part[] {
  const movedUp = summary.movedIssues.filter((m) => m.toRank < m.fromRank);
  return [
    { key: 'signals', count: summary.newSignals, text: `${summary.newSignals} new ${plural(summary.newSignals, 'signal')}` },
    {
      key: 'new',
      count: summary.newIssueIds.length,
      text: `${summary.newIssueIds.length} new ${plural(summary.newIssueIds.length, 'issue')}`,
      issueId: summary.newIssueIds[0],
    },
    {
      key: 'moved',
      count: movedUp.length,
      text: movedUp.length === 1 ? `#${movedUp[0].toRank} moved up` : `${movedUp.length} issues moved up`,
      issueId: movedUp[0]?.id,
    },
    {
      key: 'grown',
      count: summary.grownIssues.length,
      text: `${summary.grownIssues.length} ${plural(summary.grownIssues.length, 'issue')} grew`,
      issueId: summary.grownIssues[0]?.id,
    },
  ].filter((part) => part.count > 0);
}

/** Digits in a part's text render mono (`font-mono tabular-nums`). */
function Digits({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d+)/).map((chunk, i) =>
        /^\d+$/.test(chunk) ? (
          <span key={i} className="font-mono tabular-nums">
            {chunk}
          </span>
        ) : (
          chunk
        ),
      )}
    </>
  );
}

export interface SinceLastVisitBarProps {
  summary: SinceLastVisitSummary;
  onSelectIssue: (issueId: string) => void;
  onDismiss: () => void;
  /** Demo project: uses a fixed sample timestamp matching `BackgroundStatus`. */
  demo?: boolean;
}

/** True when `SinceLastVisitBar` would render at least one non-zero change part. */
export function hasSinceLastVisitChanges(summary: SinceLastVisitSummary | null | undefined): boolean {
  return Boolean(summary && buildParts(summary).length > 0);
}

/** One dismissible line summarising what changed since the user's last visit. Hidden when everything is zero. */
export function SinceLastVisitBar({ summary, onSelectIssue, onDismiss, demo = false }: SinceLastVisitBarProps) {
  const parts = buildParts(summary);
  if (parts.length === 0) return null;
  const shown = parts.slice(0, MAX_PARTS);
  const hidden = parts.slice(MAX_PARTS);

  return (
    <section aria-label="Since your last visit" className="flex items-start gap-2 rounded-xl bg-info-bg px-3 py-2 text-meta text-fg-muted">
      <p className="min-w-0 flex-1">
        Since {demo ? DEMO_SINCE_LABEL : formatSince(summary.since)}
        {shown.map((part) => (
          <span key={part.key}>
            {' · '}
            {part.issueId ? (
              <button
                type="button"
                onClick={() => onSelectIssue(part.issueId as string)}
                className="focus-ring rounded text-fg underline-offset-2 hover:underline"
                aria-label={part.key === 'new' ? `Show new issue ${part.issueId}` : part.text}
              >
                <Digits text={part.text} />
              </button>
            ) : (
              <Digits text={part.text} />
            )}
          </span>
        ))}
        {hidden.length > 0 && (
          <span title={hidden.map((part) => part.text).join(' · ')}>
            {' · '}+<span className="font-mono tabular-nums">{hidden.length}</span> more
          </span>
        )}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss changes since your last visit"
        className="focus-ring -mr-1.5 -mt-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </section>
  );
}
