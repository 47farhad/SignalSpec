'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import type { ProjectActivityDay } from '@/types/signalspec';
import { buttonClasses, cn } from '@/components/ui';

export interface ActivityChartProps {
  days: ProjectActivityDay[];
  height?: number;
  emptyActionHref?: string;
}

const DEFAULT_CHART_HEIGHT = 140;
const SLOT_WIDTH = 100;
const BAR_GAP_RATIO = 0.3;
const BAR_WIDTH = SLOT_WIDTH * (1 - BAR_GAP_RATIO);
const BAR_OFFSET = (SLOT_WIDTH * BAR_GAP_RATIO) / 2;
const ZERO_STUB_PX = 2;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function formatDayLabel(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function dayAriaLabel(day: ProjectActivityDay): string {
  return `${formatDayLabel(day.date)}: ${plural(day.signals, 'signal')}, ${plural(day.newIssues, 'new issue')}`;
}

/** Hand-rolled 14-day SVG bar chart with keyboard navigation and accessible table fallback. */
export function ActivityChart({ days, height = DEFAULT_CHART_HEIGHT, emptyActionHref }: ActivityChartProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const barRefs = useRef<Array<SVGRectElement | null>>([]);

  const hasActivity = days.some((d) => d.signals > 0 || d.newIssues > 0);
  if (!hasActivity) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <p className="text-meta text-fg-muted">No new feedback processed in the last 14 days.</p>
        {emptyActionHref && (
          <Link href={emptyActionHref} className={buttonClasses('secondary', 'sm')}>
            Add feedback
          </Link>
        )}
      </div>
    );
  }

  const count = days.length;
  const maxSignals = Math.max(4, ...days.map((d) => d.signals));
  const vbWidth = count * SLOT_WIDTH;
  const firstLabel = formatDayLabel(days[0].date);
  const lastLabel = formatDayLabel(days[count - 1].date);

  function handleKeyDown(index: number, event: KeyboardEvent<SVGRectElement>) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = Math.min(count - 1, index + 1);
      barRefs.current[next]?.focus();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = Math.max(0, index - 1);
      barRefs.current[prev]?.focus();
    }
  }

  const activeDay = activeIndex !== null ? days[activeIndex] : null;
  const activeLeftPct = activeIndex !== null ? ((activeIndex + 0.5) / count) * 100 : 50;

  return (
    <div className="flex flex-col gap-3">
      <div className="relative pt-7">
        {/* Tooltip */}
        {activeDay && (
          <div
            role="tooltip"
            className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md bg-surface px-2 py-1 text-meta text-fg-muted shadow-raised"
            style={{
              left: `${Math.min(84, Math.max(16, activeLeftPct))}%`,
              transform: 'translateX(-50%)',
            }}
          >
            <span>{formatDayLabel(activeDay.date)}</span>
            {' · '}
            <span className="font-mono tabular-nums text-fg">{activeDay.signals}</span>{' '}
            {activeDay.signals === 1 ? 'signal' : 'signals'}
            {' · '}
            <span className="font-mono tabular-nums text-fg">{activeDay.newIssues}</span>{' '}
            {activeDay.newIssues === 1 ? 'new issue' : 'new issues'}
          </div>
        )}

        <div className="relative" style={{ height: `${height}px` }}>
          {/* Max gridline label */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 -translate-y-1/2 bg-surface pr-1.5 font-mono text-2xs tabular-nums text-fg-faint"
          >
            {maxSignals}
          </span>

          {/* SVG bars + single faint max gridline */}
          <svg
            viewBox={`0 0 ${vbWidth} ${height}`}
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
          >
            <line
              x1={0}
              y1={0.5}
              x2={vbWidth}
              y2={0.5}
              className="stroke-line"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            {days.map((day, index) => {
              const isActive = activeIndex === index;
              const isZero = day.signals === 0;
              const barHeight = isZero
                ? ZERO_STUB_PX
                : Math.max(4, (day.signals / maxSignals) * height);
              const x = index * SLOT_WIDTH + BAR_OFFSET;
              const y = height - barHeight;

              return (
                <rect
                  key={day.date}
                  ref={(el) => {
                    barRefs.current[index] = el;
                  }}
                  x={x}
                  y={y}
                  width={BAR_WIDTH}
                  height={barHeight}
                  rx={isZero ? 0 : 2}
                  tabIndex={0}
                  role="img"
                  aria-label={dayAriaLabel(day)}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseLeave={() => setActiveIndex((prev) => (prev === index ? null : prev))}
                  onFocus={() => setActiveIndex(index)}
                  onBlur={() => setActiveIndex((prev) => (prev === index ? null : prev))}
                  onKeyDown={(event) => handleKeyDown(index, event)}
                  className={cn(
                    'cursor-pointer outline-none transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info-solid',
                    isZero
                      ? isActive
                        ? 'fill-info-solid'
                        : 'fill-line-strong'
                      : isActive
                        ? 'fill-info-solid'
                        : 'fill-info-solid/70',
                  )}
                />
              );
            })}
          </svg>

          {/* HTML-positioned new-issue dots so circles stay round at any width */}
          {days.map((day, index) => {
            if (day.newIssues <= 0) return null;
            const barHeight =
              day.signals === 0
                ? ZERO_STUB_PX
                : Math.max(4, (day.signals / maxSignals) * height);
            const leftPct = ((index + 0.5) / count) * 100;
            const bottomPx = Math.min(height + 2, barHeight + 6);
            return (
              <span
                key={`dot-${day.date}`}
                aria-hidden="true"
                className="pointer-events-none absolute flex -translate-x-1/2 items-center gap-0.5"
                style={{ left: `${leftPct}%`, bottom: `${bottomPx}px` }}
              >
                <span className="size-1.5 rounded-full bg-warning-solid" />
                {day.newIssues > 1 && (
                  <span className="font-mono text-2xs leading-none tabular-nums text-warning">
                    {day.newIssues}
                  </span>
                )}
              </span>
            );
          })}
        </div>

        {/* First / last X labels */}
        <div className="mt-1.5 flex items-center justify-between text-2xs text-fg-subtle">
          <span>{firstLabel}</span>
          <span>{lastLabel}</span>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 text-meta text-fg-subtle">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-[2px] bg-info-solid/70" />
          signals
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-warning-solid" />
          new issue
        </span>
      </div>

      {/* Screen-reader data table */}
      <table className="sr-only">
        <caption>Daily activity for the last {count} days</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Signals</th>
            <th scope="col">New issues</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day.date}>
              <td>{day.date}</td>
              <td>{day.signals}</td>
              <td>{day.newIssues}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
