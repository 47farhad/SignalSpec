'use client';

import { useState } from 'react';
import { SegmentedControl, cn } from '@/components/ui';

type Lens = 'growth' | 'retention' | 'quick';

const LENSES = [
  { value: 'growth', label: 'Growth' },
  { value: 'retention', label: 'Retention' },
  { value: 'quick', label: 'Quick wins' },
] as const;

const ISSUES: { title: string; asks: number; score: Record<Lens, number> }[] = [
  { title: 'Filter analytics by country', asks: 14, score: { growth: 72, retention: 86, quick: 64 } },
  { title: 'Bulk edit UTM tags', asks: 9, score: { growth: 81, retention: 58, quick: 77 } },
  { title: 'Custom domains on the free plan', asks: 22, score: { growth: 88, retention: 41, quick: 35 } },
  { title: 'Sharper QR code exports', asks: 6, score: { growth: 34, retention: 62, quick: 91 } },
];

const ROW = 56;

/** Interactive vignette: switching the business goal re-ranks the same issues. */
export function LensDemo() {
  const [lens, setLens] = useState<Lens>('retention');
  const ranked = [...ISSUES].sort((a, b) => b.score[lens] - a.score[lens]);

  return (
    <div className="rounded-paper bg-surface p-4 shadow-raised sm:p-5">
      <SegmentedControl options={LENSES} value={lens} onChange={setLens} aria-label="What matters most right now" />
      <ol className="relative mt-4" style={{ height: ROW * ISSUES.length }}>
        {ranked.map((issue, rank) => {
          const score = issue.score[lens];
          return (
            <li
              key={issue.title}
              style={{ transform: `translateY(${rank * ROW}px)`, height: ROW }}
              className={cn(
                'absolute inset-x-0 top-0 flex items-center gap-3 border-line transition-transform duration-500 ease-snappy',
                rank > 0 && 'border-t',
              )}
            >
              <span className="w-4 font-mono text-meta tabular-nums text-fg-subtle">{rank + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-fg">{issue.title}</p>
                <p className="text-meta text-fg-subtle">{issue.asks} customers asked</p>
              </div>
              <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-surface-hover sm:block">
                <div className="h-full rounded-full bg-info-solid transition-[width] duration-500 ease-snappy" style={{ width: `${score}%` }} />
              </div>
              <span className="w-7 text-right font-mono text-[13px] tabular-nums text-fg">{score}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
