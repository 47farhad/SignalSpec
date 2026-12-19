'use client';

import { useMemo, useState } from 'react';
import type { ClusterScoreResult, OpportunityCluster } from '@/types/signalspec';
import { cn } from '@/components/ui';
import { describeCluster } from './rankReason';

export interface ImpactMapProps {
  rankedClusters: ClusterScoreResult[];
  clustersById: ReadonlyMap<string, OpportunityCluster>;
  selectedClusterId: string | null;
  onSelectCluster: (clusterId: string) => void;
  className?: string;
}

const SIZE = 320;
const PAD = { top: 22, right: 18, bottom: 32, left: 26 };
const PLOT_W = SIZE - PAD.left - PAD.right;
const PLOT_H = SIZE - PAD.top - PAD.bottom;
const X_MIN = 1;
const X_MAX = 5;
const MIN_SEPARATION = 10;

interface PlottedDot {
  clusterId: string;
  title: string;
  reason: string;
  rank: number;
  x: number;
  y: number;
  r: number;
  verified: boolean;
  selected: boolean;
  topThree: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeDots(
  rankedClusters: ClusterScoreResult[],
  clustersById: ReadonlyMap<string, OpportunityCluster>,
  selectedClusterId: string | null,
): PlottedDot[] {
  const maxPain = Math.max(1, ...rankedClusters.map((s) => s.weightedImpactSum)) * 1.1;
  const maxAccounts = Math.max(1, ...rankedClusters.map((s) => s.effectiveAccountCount));

  const dots: PlottedDot[] = [];
  for (const score of rankedClusters) {
    const cluster = clustersById.get(score.clusterId);
    if (!cluster) continue;
    const xRatio = clamp((score.effort.score - X_MIN) / (X_MAX - X_MIN), 0, 1);
    const yRatio = clamp(score.weightedImpactSum / maxPain, 0, 1);
    const r = 6 + (Math.sqrt(Math.max(0, score.effectiveAccountCount)) / Math.sqrt(maxAccounts)) * 6;
    dots.push({
      clusterId: score.clusterId,
      title: cluster.title,
      reason: describeCluster(score),
      rank: score.rank,
      x: clamp(PAD.left + xRatio * PLOT_W, PAD.left + r, PAD.left + PLOT_W - r),
      y: clamp(PAD.top + (1 - yRatio) * PLOT_H, PAD.top + r, PAD.top + PLOT_H - r),
      r,
      verified: score.effort.stage === 'verified',
      selected: score.clusterId === selectedClusterId,
      topThree: score.rank <= 3,
    });
  }

  // Deterministic overlap nudge in rank order so stacked dots remain clickable.
  for (let i = 0; i < dots.length; i += 1) {
    const curr = dots[i]!;
    for (let pass = 0; pass < 3; pass += 1) {
      for (let j = 0; j < i; j += 1) {
        const prev = dots[j]!;
        const dx = curr.x - prev.x;
        const dy = curr.y - prev.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= MIN_SEPARATION) continue;
        const push = MIN_SEPARATION - dist + 0.5;
        const angle = dist === 0 ? ((i - 1) * Math.PI) / 3 : Math.atan2(dy, dx);
        curr.x = clamp(curr.x + Math.cos(angle) * push, PAD.left + curr.r, PAD.left + PLOT_W - curr.r);
        curr.y = clamp(curr.y + Math.sin(angle) * push, PAD.top + curr.r, PAD.top + PLOT_H - curr.r);
      }
    }
  }

  return dots;
}

export function ImpactMap({
  rankedClusters,
  clustersById,
  selectedClusterId,
  onSelectCluster,
  className,
}: ImpactMapProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const dots = useMemo(
    () => computeDots(rankedClusters, clustersById, selectedClusterId),
    [rankedClusters, clustersById, selectedClusterId],
  );
  const activeDot = hoveredId ? dots.find((d) => d.clusterId === hoveredId) ?? null : null;

  const midX = PAD.left + ((2.5 - X_MIN) / (X_MAX - X_MIN)) * PLOT_W;
  const midY = PAD.top + PLOT_H / 2;

  return (
    // Capped width keeps the viewBox near 1:1 so labels and dots stay at their design size on wide layouts.
    <div className={cn('mx-auto flex w-full max-w-[440px] flex-col gap-2', className)}>
      <div className="relative w-full">
        <svg
          role="group"
          aria-label="Impact vs effort map"
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="block aspect-square min-h-[280px] w-full overflow-visible rounded-xl bg-surface shadow-paper"
        >
          {/* Quadrant hairlines */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={PLOT_W}
            height={PLOT_H}
            fill="none"
            className="stroke-line"
            strokeWidth={1}
          />
          <line x1={midX} y1={PAD.top} x2={midX} y2={PAD.top + PLOT_H} className="stroke-line" strokeWidth={1} />
          <line x1={PAD.left} y1={midY} x2={PAD.left + PLOT_W} y2={midY} className="stroke-line" strokeWidth={1} />

          {/* Corner labels */}
          <text x={PAD.left + 6} y={PAD.top + 13} className="fill-fg-faint text-[11px]">
            Quick wins
          </text>
          <text x={PAD.left + PLOT_W - 6} y={PAD.top + 13} textAnchor="end" className="fill-fg-faint text-[11px]">
            Big bets
          </text>
          <text x={PAD.left + 6} y={PAD.top + PLOT_H - 6} className="fill-fg-faint text-[11px]">
            Fill-ins
          </text>
          <text
            x={PAD.left + PLOT_W - 6}
            y={PAD.top + PLOT_H - 6}
            textAnchor="end"
            className="fill-fg-faint text-[11px]"
          >
            Not worth it yet
          </text>

          {/* Axis captions */}
          <text
            x={PAD.left + PLOT_W / 2}
            y={SIZE - 10}
            textAnchor="middle"
            className="fill-fg-subtle text-[11px]"
          >
            Smaller fix → Larger fix
          </text>
          <text
            x={12}
            y={PAD.top + PLOT_H / 2}
            textAnchor="middle"
            transform={`rotate(-90 12 ${PAD.top + PLOT_H / 2})`}
            className="fill-fg-subtle text-[11px]"
          >
            More customer pain ↑
          </text>

          {/* Dots in rank order */}
          {dots.map((dot) => {
            const labelOnLeft = dot.x > PAD.left + PLOT_W - 34;
            const toneClass = dot.selected
              ? 'text-info'
              : dot.topThree
                ? 'text-fg'
                : 'text-fg-muted';
            return (
              <g
                key={dot.clusterId}
                role="button"
                tabIndex={0}
                data-cluster-id={dot.clusterId}
                data-verified={dot.verified ? 'true' : 'false'}
                aria-label={`#${dot.rank} ${dot.title}: ${dot.reason}`}
                style={{
                  transform: `translate(${dot.x}px, ${dot.y}px)`,
                  transition: 'transform 360ms cubic-bezier(0.2, 0.8, 0.2, 1)',
                }}
                className={cn(
                  'cursor-pointer outline-none motion-reduce:transition-none focus-visible:[&>circle.dot-ring]:stroke-info-solid focus-visible:[&>circle.dot-ring]:stroke-[3px]',
                  toneClass,
                )}
                onClick={() => onSelectCluster(dot.clusterId)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectCluster(dot.clusterId);
                  }
                }}
                onMouseEnter={() => setHoveredId(dot.clusterId)}
                onMouseLeave={() => setHoveredId((prev) => (prev === dot.clusterId ? null : prev))}
                onFocus={() => setHoveredId(dot.clusterId)}
                onBlur={() => setHoveredId((prev) => (prev === dot.clusterId ? null : prev))}
              >
                {dot.selected && (
                  <circle r={dot.r + 5} fill="currentColor" fillOpacity={0.14} aria-hidden="true" />
                )}
                <circle
                  className="dot-ring"
                  r={dot.r}
                  fill={dot.verified ? 'currentColor' : '#FFFFFF'}
                  stroke="currentColor"
                  strokeWidth={2}
                />
                <text
                  x={labelOnLeft ? -(dot.r + 4) : dot.r + 4}
                  y={3.5}
                  textAnchor={labelOnLeft ? 'end' : 'start'}
                  aria-hidden="true"
                  className={cn(
                    'font-mono text-[11px] tabular-nums',
                    dot.selected ? 'fill-info' : dot.topThree ? 'fill-fg' : 'fill-fg-muted',
                  )}
                >
                  {dot.rank}
                </text>
              </g>
            );
          })}
        </svg>

        {activeDot && (
          <div
            role="tooltip"
            className="pointer-events-none mt-2 rounded-lg bg-surface-raised px-3 py-2 shadow-raised"
          >
            <p className="text-[13px] font-medium leading-snug text-fg">
              <span className="mr-1.5 font-mono text-meta tabular-nums text-fg-subtle">#{activeDot.rank}</span>
              {activeDot.title}
            </p>
            <p className="mt-0.5 text-meta tabular-nums text-fg-subtle">{activeDot.reason}</p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-4 px-1 text-meta text-fg-subtle">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-fg-muted" aria-hidden="true" />
          checked against code
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full border-2 border-fg-muted bg-surface" aria-hidden="true" />
          estimated
        </span>
      </div>
    </div>
  );
}
