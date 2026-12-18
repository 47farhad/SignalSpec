'use client';

import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { SignalType, SignalUnit } from '@/types/signalspec';
import { getEffectiveSignal } from '@/lib/engine';
import { Badge, MonoText, cn } from '@/components/ui';

/** Signal-type dots (non-text marks, 3:1 rule): churn → danger, blocker → warning, friction → faint, request → info. */
const TYPE_DOTS: Record<SignalType, string> = {
  churn_risk: 'bg-danger-solid',
  blocker: 'bg-warning-solid',
  workflow_friction: 'bg-fg-faint',
  feature_request: 'bg-info-solid',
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
        className={cn('inline-flex h-[18px] items-center rounded-md border border-dashed border-line px-1.5 font-mono text-2xs tabular-nums text-fg-subtle', className)}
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
          'focus-ring inline-flex h-[18px] items-center gap-1 rounded-md px-1.5 align-baseline font-mono text-2xs tabular-nums transition-colors',
          effective.verified
            ? 'bg-info-bg/70 text-info ring-1 ring-inset ring-info-line/60 hover:bg-info-bg'
            : 'border border-dashed border-warning-line bg-warning-bg/60 text-warning',
          className,
        )}
      >
        <span aria-hidden="true" className={cn('size-[5px] shrink-0 rounded-full', TYPE_DOTS[effective.type])} />
        {label}
      </button>

      {open && (
        <span id={popoverId} role="tooltip" className="absolute bottom-full left-1/2 z-40 w-80 -translate-x-1/2 pb-2">
          <span className="relative block rounded-xl bg-surface p-4 text-left font-sans shadow-overlay">
            <span
              aria-hidden="true"
              className="absolute -bottom-[3px] left-1/2 size-1.5 -translate-x-1/2 rotate-45 bg-surface shadow-overlay"
            />
            <span className="flex flex-wrap items-center gap-1.5">
              <Badge tone="neutral">
                <span aria-hidden="true" className={cn('size-[5px] rounded-full', TYPE_DOTS[effective.type])} />
                {TYPE_LABELS[effective.type]}
              </Badge>
              {effective.segment === 'enterprise' && <Badge tone="neutral">Enterprise</Badge>}
              <MonoText tone="subtle" className="ml-auto">
                {signal.id}
              </MonoText>
            </span>
            <span className="quote mt-2 block italic">“{signal.verbatimQuote}”</span>
            <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-subtle">
              <span>{signal.sourceLabel}</span>
              {signal.authorId && <MonoText tone="subtle">{signal.authorId}</MonoText>}
              <span className="ml-auto inline-flex items-center gap-1.5">
                {signal.verified ? (
                  <Badge tone="success" dot>
                    Verified
                  </Badge>
                ) : (
                  <Badge tone="warning">Quarantined</Badge>
                )}
              </span>
            </span>
            {!signal.verified && signal.quarantineReason && (
              <span className="mt-1.5 block text-meta text-warning">{signal.quarantineReason}</span>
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
