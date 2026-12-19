'use client';

import type { ProjectSignalMix } from '@/types/signalspec';
import { Button, Card, cn } from '@/components/ui';
import { SIGNAL_TYPE_META, SIGNAL_TYPE_ORDER, signalMixTotal } from './signalTypes';

export interface SignalMixCardProps {
  mix: ProjectSignalMix;
  status: 'loading' | 'ready' | 'error';
  onRetry: () => void;
}

const RING_RADIUS = 10;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function SignalMixCard({ mix, status, onRetry }: SignalMixCardProps) {
  const total = signalMixTotal(mix);
  const enterprisePct = total > 0 ? Math.round((mix.enterprise / total) * 100) : 0;
  const dashOffset = RING_CIRCUMFERENCE * (1 - enterprisePct / 100);

  return (
    <section aria-labelledby="signal-mix-heading" className="min-w-0 lg:col-span-4">
      <Card className="flex h-full flex-col p-5">
        <div className="mb-4 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2
            id="signal-mix-heading"
            className="font-heading text-[17px] font-semibold tracking-[-0.01em] text-fg"
          >
            What customers say
          </h2>
          <span className="text-meta font-normal text-fg-subtle">all projects</span>
        </div>

        {status === 'loading' ? (
          <div className="flex flex-col gap-3">
            <div className="h-2.5 animate-progress-pulse rounded-full bg-surface-hover" />
            <div className="h-24 animate-progress-pulse rounded-md bg-surface-hover" />
          </div>
        ) : status === 'error' ? (
          <div className="flex items-center justify-between gap-2 text-meta text-fg-muted">
            <span>Couldn’t load stats</span>
            <Button size="sm" variant="ghost" onClick={onRetry}>
              Retry
            </Button>
          </div>
        ) : total === 0 ? (
          <div className="flex flex-1 flex-col gap-3">
            <div className="h-2.5 w-full rounded-full bg-surface-sunken" aria-hidden="true" />
            <p className="text-meta text-fg-muted">No signals yet</p>
          </div>
        ) : (
          <>
            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-sunken"
              role="img"
              aria-label={SIGNAL_TYPE_ORDER.filter((t) => mix[t] > 0)
                .map((t) => `${SIGNAL_TYPE_META[t].label}: ${mix[t]}`)
                .join(', ')}
            >
              {SIGNAL_TYPE_ORDER.map((type) => {
                const count = mix[type];
                if (count <= 0) return null;
                const pct = (count / total) * 100;
                return (
                  <div
                    key={type}
                    className={cn('h-full', SIGNAL_TYPE_META[type].barClass)}
                    style={{ width: `${pct}%` }}
                  />
                );
              })}
            </div>

            <ul className="mt-4 flex flex-col gap-2">
              {SIGNAL_TYPE_ORDER.map((type) => {
                const count = mix[type];
                const pct = Math.round((count / total) * 100);
                const meta = SIGNAL_TYPE_META[type];
                return (
                  <li key={type} className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={cn('size-2 shrink-0 rounded-sm', meta.barClass)}
                    />
                    <span className="text-[13px] text-fg">{meta.label}</span>
                    <span className="ml-auto font-mono text-meta tabular-nums text-fg-muted">
                      {count}
                    </span>
                    <span className="w-10 text-right font-mono text-meta tabular-nums text-fg-subtle">
                      {pct}%
                    </span>
                  </li>
                );
              })}
            </ul>

            <div className="mt-auto pt-4">
              <div className="flex items-center gap-2.5 border-t border-line pt-3">
                <svg
                  width={28}
                  height={28}
                  viewBox="0 0 28 28"
                  className="-rotate-90 shrink-0"
                  aria-hidden="true"
                >
                  <circle
                    cx={14}
                    cy={14}
                    r={RING_RADIUS}
                    fill="none"
                    className="stroke-line"
                    strokeWidth={4}
                  />
                  {enterprisePct > 0 && (
                    <circle
                      cx={14}
                      cy={14}
                      r={RING_RADIUS}
                      fill="none"
                      className="stroke-info-solid"
                      strokeWidth={4}
                      strokeLinecap="round"
                      strokeDasharray={RING_CIRCUMFERENCE}
                      strokeDashoffset={dashOffset}
                    />
                  )}
                </svg>
                <span className="text-meta text-fg-muted">
                  <span className="font-mono tabular-nums text-fg">{enterprisePct}%</span> from
                  enterprise accounts
                </span>
              </div>
            </div>
          </>
        )}
      </Card>
    </section>
  );
}
