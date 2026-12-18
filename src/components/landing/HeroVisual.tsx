import type { CSSProperties, ReactNode } from 'react';
import { Check, Terminal } from 'lucide-react';
import { cn } from '@/components/ui';
import { CountUp, Spotlight } from './Motion';

/** Staggers the page-load sequence: every piece of the hero arrives in order. */
const delay = (ms: number): CSSProperties => ({ animationDelay: `${ms}ms` });

function Mark({ at, children }: { at: number; children: ReactNode }) {
  return (
    <mark
      style={delay(at)}
      className="animate-mark rounded-[3px] bg-transparent bg-[linear-gradient(rgba(37,99,235,0.16),rgba(37,99,235,0.16))] bg-left bg-no-repeat px-0.5 text-inherit"
    >
      {children}
    </mark>
  );
}

const SLIPS = [
  { from: 'Support chat', tilt: '[rotate:-1.5deg]', body: (at: number) => <>Every Monday I export clicks to a spreadsheet <Mark at={at}>just to see which countries</Mark> they came from.</> },
  { from: 'Sales call', tilt: '[rotate:1deg] lg:ml-6', body: (at: number) => <>They’ll upgrade if they can <Mark at={at}>break analytics down by region</Mark>.</> },
  { from: 'Email', tilt: '[rotate:-0.5deg] lg:ml-2', body: (at: number) => <><Mark at={at}>Country filter please!!</Mark> Our EU team keeps asking.</> },
] as const;

const FILES = ['ui/analytics/filters.tsx', 'lib/analytics/query.ts', 'ui/analytics/country-select.tsx'] as const;

/** Product vignette for the hero: scattered feedback becomes one ranked issue, then a spec ready to ship. */
export function HeroVisual() {
  return (
    <Spotlight className="overflow-hidden rounded-[20px] border border-line bg-surface-sunken bg-[radial-gradient(rgba(28,25,23,0.07)_1px,transparent_1px)] [background-size:18px_18px]">
      <div aria-hidden="true" className="relative grid items-center gap-6 p-5 sm:p-8 lg:grid-cols-[1fr_auto_1fr_auto_1.1fr] lg:gap-5 lg:p-10">
        {/* Feedback, as it actually arrives */}
        <div className="flex flex-col gap-3">
          {SLIPS.map((slip, i) => (
            <div key={slip.from} style={delay(500 + i * 160)} className="animate-rise">
              <figure
                style={delay(i * -1800)}
                className={cn('max-w-sm animate-float rounded-md bg-surface p-3.5 shadow-raised', slip.tilt)}
              >
                <figcaption className="mb-1.5 text-meta text-fg-subtle">{slip.from}</figcaption>
                <blockquote className="quote text-[14px] leading-[1.45]">{slip.body(1200 + i * 220)}</blockquote>
              </figure>
            </div>
          ))}
        </div>

        <Flow at={1800} />

        {/* One issue, counted and ranked */}
        <div style={delay(1900)} className="animate-rise rounded-paper bg-surface p-5 shadow-overlay">
          <p className="text-meta text-fg-subtle">Top issue this week</p>
          <h3 className="mt-1 text-lead font-semibold tracking-tight text-fg">Filter analytics by country</h3>
          <div className="mt-5 flex items-end justify-between gap-4">
            <div>
              <p className="font-mono text-[40px] font-medium leading-none tabular-nums text-fg">
                <CountUp to={86} delay={2000} />
              </p>
              <p className="mt-1.5 text-meta text-fg-subtle">priority score</p>
            </div>
            <div className="text-right text-meta leading-5">
              <p className="text-fg">
                <span className="font-mono tabular-nums">14</span> customers asked
              </p>
              <p className="text-danger">
                <span className="font-mono tabular-nums">3</span> at risk of leaving
              </p>
            </div>
          </div>
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-surface-hover">
            <div style={delay(2000)} className="h-full w-[86%] origin-left animate-grow rounded-full bg-info-solid" />
          </div>
        </div>

        <Flow at={2500} />

        {/* A spec that knows the codebase */}
        <div style={delay(2600)} className="animate-rise rounded-paper bg-surface p-5 shadow-raised">
          <div className="flex items-center justify-between gap-3">
            <p className="text-meta text-fg-subtle">Spec</p>
            <p className="rounded-full bg-success-bg px-2 py-0.5 text-meta text-success">
              Ready to build{' '}
              <span className="font-mono tabular-nums">
                <CountUp to={92} delay={2900} />%
              </span>
            </p>
          </div>
          <p className="mt-2 text-[13px] leading-5 text-fg">Add a country filter to link analytics, reusing the existing date-range filter.</p>
          <ul className="mt-3 flex flex-col gap-1.5">
            {FILES.map((file, i) => (
              <li key={file} style={delay(2900 + i * 140)} className="animate-rise flex items-center gap-2 font-mono text-[11.5px] text-fg-muted">
                <Check className="size-3.5 shrink-0 text-success" />
                <span className="truncate">{file}</span>
              </li>
            ))}
          </ul>
          <div style={delay(3400)} className="animate-rise mt-4 flex h-9 items-center justify-center gap-2 rounded-lg bg-fg text-[13px] font-medium text-white">
            <Terminal className="size-3.5" />
            Send to Claude Code
          </div>
        </div>
      </div>
    </Spotlight>
  );
}

/** Dashed connector whose dashes keep travelling forward: signal flowing into the next stage. */
function Flow({ at }: { at: number }) {
  return (
    <div style={delay(at)} className="flex animate-rise justify-center text-info-solid/60">
      <svg viewBox="0 0 56 12" fill="none" className="w-14 rotate-90 lg:rotate-0">
        <path d="M2 6h46" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="2 5" className="animate-flow" />
        <path d="M46 2l5 4-5 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
