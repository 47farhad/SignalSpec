'use client';

import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { SignalType, SignalUnit } from '@/types/signalspec';
import { getEffectiveSignal } from '@/lib/engine';
import { Badge, MonoText, cn } from '@/components/ui';

const TYPE_STYLES: Record<SignalType, string> = {
  churn_risk: 'border-rose-400/25 bg-rose-400/10 text-rose-300 hover:bg-rose-400/20',
  blocker: 'border-amber-400/25 bg-amber-400/10 text-amber-300 hover:bg-amber-400/20',
  workflow_friction: 'border-line bg-surface-raised text-fg-muted hover:border-line-strong hover:text-fg',
  feature_request: 'border-sky-400/25 bg-sky-400/10 text-sky-300 hover:bg-sky-400/20',
};

const TYPE_LABELS: Record<SignalType, string> = {
  churn_risk: 'Churn risk',
  blocker: 'Blocker',
  workflow_friction: 'Workflow friction',
  feature_request: 'Feature request',
};

export interface CitationChipProps {
  /** Citation ID such as `S-04`. */
  signalId: string;
  /** Resolved signal; when absent the chip renders as an unresolved, inert reference. */
  signal?: SignalUnit;
  onSelect?: (signalId: string) => void;
  className?: string;
}

/** Monospace `[S-04]` chip with a hover / focus popover showing the verbatim customer quote. */
export function CitationChip({ signalId, signal, onSelect, className }: CitationChipProps) {
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const label = `[${signalId}]`;

  if (!signal) {
    return (
      <span
        className={cn('inline-flex items-center rounded border border-dashed border-line px-1 font-mono text-2xs tabular-nums text-fg-subtle', className)}
        title="Signal not found in this run"
      >
        {label}
      </span>
    );
  }

  const effective = getEffectiveSignal(signal);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <span
      className="relative inline-flex align-baseline"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-describedby={open ? popoverId : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          event.stopPropagation();
          onSelect?.(signalId);
        }}
        className={cn(
          'focus-ring inline-flex items-center rounded border px-1 font-mono text-2xs tabular-nums transition-colors',
          TYPE_STYLES[effective.type],
          !effective.verified && 'border-dashed',
          className,
        )}
      >
        {label}
      </button>

      {open && (
        <span id={popoverId} role="tooltip" className="absolute bottom-full left-1/2 z-40 w-72 -translate-x-1/2 pb-1.5">
          <span className="block rounded-lg border border-line-strong bg-surface p-3 text-left shadow-overlay">
            <span className="flex flex-wrap items-center gap-1.5">
              <Badge tone="neutral">{TYPE_LABELS[effective.type]}</Badge>
              {effective.segment === 'enterprise' && <Badge tone="neutral">Enterprise</Badge>}
              <MonoText tone="subtle" className="ml-auto">
                {signal.id}
              </MonoText>
            </span>
            <span className="mt-2 block text-[13px] leading-relaxed text-fg">“{signal.verbatimQuote}”</span>
            <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-fg-subtle">
              <span>{signal.sourceLabel}</span>
              {signal.authorId && <MonoText tone="subtle">{signal.authorId}</MonoText>}
              <span className="ml-auto inline-flex items-center gap-1.5">
                {signal.verified ? (
                  <>
                    <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span className="text-emerald-300">Verified</span>
                  </>
                ) : (
                  <Badge tone="warning">Quarantined</Badge>
                )}
              </span>
            </span>
            {!signal.verified && signal.quarantineReason && (
              <span className="mt-1.5 block text-2xs leading-relaxed text-amber-300">{signal.quarantineReason}</span>
            )}
          </span>
        </span>
      )}
    </span>
  );
}

const CITATION_PATTERN = /\[(S-\d{2,})\]/g;

/** Replaces inline `[S-01]` tokens in prose with live `CitationChip`s. */
export function renderTextWithCitations(
  text: string,
  signalsById: Record<string, SignalUnit>,
  onSelectCitation: (signalId: string) => void,
): ReactNode {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(CITATION_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(text.slice(cursor, index));
    const id = match[1];
    nodes.push(<CitationChip key={`${id}-${index}`} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />);
    cursor = index + match[0].length;
  }
  if (nodes.length === 0) return text;
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}
