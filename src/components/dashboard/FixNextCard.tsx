'use client';

import Link from 'next/link';
import type { ProjectListItem, ProjectOverview, ProjectOverviewIssue } from '@/types/signalspec';
import { Badge, Button, Card, MonoText, PriorityScore, buttonClasses, cn } from '@/components/ui';
import { SIGNAL_TYPE_META, plural } from './signalTypes';

export interface FixNextRow {
  projectId: string;
  projectName: string;
  issue: ProjectOverviewIssue;
}

export function buildFixNextRows(
  projects: readonly ProjectListItem[],
  overviews: Readonly<Record<string, ProjectOverview>>,
  limit = 6,
): FixNextRow[] {
  const byKey = new Map<string, FixNextRow>();
  for (const project of projects) {
    const overview = overviews[project.id];
    if (!overview) continue;
    const candidates = [
      ...overview.topIssues,
      ...(overview.sinceLastVisit?.changedIssues ?? []),
    ];
    for (const issue of candidates) {
      const key = `${project.id}:${issue.id}`;
      const existing = byKey.get(key);
      if (!existing || (!existing.issue.change && issue.change)) {
        byKey.set(key, { projectId: project.id, projectName: project.name, issue });
      }
    }
  }
  return Array.from(byKey.values())
    .sort(
      (a, b) =>
        b.issue.priorityScore - a.issue.priorityScore ||
        a.issue.rank - b.issue.rank ||
        a.issue.id.localeCompare(b.issue.id, 'en'),
    )
    .slice(0, limit);
}

function ChangeMarker({ change }: { change: ProjectOverviewIssue['change'] }) {
  if (!change) return null;
  if (change.kind === 'new') {
    return (
      <Badge tone="info" className="shrink-0">
        new
      </Badge>
    );
  }
  if (change.kind === 'moved') {
    return (
      <MonoText tone="subtle" className="shrink-0 text-meta tabular-nums">
        ↑ {change.fromRank}→{change.toRank}
      </MonoText>
    );
  }
  return (
    <MonoText tone="subtle" className="shrink-0 text-meta tabular-nums">
      +{change.addedSignals}
    </MonoText>
  );
}

export interface FixNextCardProps {
  rows: FixNextRow[];
  status: 'loading' | 'ready' | 'error';
  emptyActionHref?: string;
  onRetry: () => void;
}

export function FixNextCard({ rows, status, emptyActionHref, onRetry }: FixNextCardProps) {
  const maxScore = rows.length > 0 ? Math.max(...rows.map((r) => r.issue.priorityScore), 0.01) : 1;

  return (
    <section aria-labelledby="fix-next-heading" className="min-w-0 lg:col-span-8">
      <Card className="flex h-full flex-col p-0">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-5 pb-3 pt-5">
          <h2
            id="fix-next-heading"
            className="font-heading text-[17px] font-semibold tracking-[-0.01em] text-fg"
          >
            What to fix next
          </h2>
          <span className="text-meta font-normal text-fg-subtle">across all projects</span>
        </div>

        {status === 'loading' ? (
          <div className="flex flex-col gap-3 px-5 pb-5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-11 animate-progress-pulse rounded-md bg-surface-hover" />
            ))}
          </div>
        ) : status === 'error' ? (
          <div className="flex items-center justify-between gap-2 px-5 pb-5 text-meta text-fg-muted">
            <span>Couldn’t load stats</span>
            <Button size="sm" variant="ghost" onClick={onRetry}>
              Retry
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-5 text-meta text-fg-muted">
            <p>No issues yet. Add feedback to a project and SignalSpec will rank what to fix.</p>
            {emptyActionHref && (
              <Link href={emptyActionHref} className={buttonClasses('secondary', 'sm')}>
                Add feedback
              </Link>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map(({ projectId, projectName, issue }, index) => {
              const typeMeta = issue.dominantType ? SIGNAL_TYPE_META[issue.dominantType] : null;
              const widthPct = Math.max(4, Math.min(100, (issue.priorityScore / maxScore) * 100));

              return (
                <li key={`${projectId}:${issue.id}`}>
                  <Link
                    href={`/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issue.id)}`}
                    className="focus-ring flex flex-col gap-1.5 px-5 py-3 transition-colors hover:bg-surface-hover"
                  >
                    <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="w-5 shrink-0 font-mono text-meta tabular-nums text-fg-faint">
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-fg">
                          {issue.title}
                        </span>
                        <ChangeMarker change={issue.change} />
                      </div>
                      <div className="flex shrink-0 items-center gap-3 pl-8 sm:pl-0">
                        <span className="max-w-[120px] truncate text-meta text-fg-subtle">
                          {projectName}
                        </span>
                        {typeMeta && (
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-meta text-fg-muted">
                            <span
                              aria-hidden="true"
                              className={cn('size-1.5 rounded-full', typeMeta.barClass)}
                            />
                            {typeMeta.label}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 pl-8">
                      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-sunken">
                        <div
                          className={cn(
                            'h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none',
                            index === 0 ? 'bg-info-solid' : 'bg-fg',
                          )}
                          style={{ width: `${widthPct.toFixed(1)}%` }}
                        />
                      </div>
                      <span className="flex shrink-0 items-center gap-1.5 text-meta text-fg-subtle">
                        <PriorityScore value={issue.priorityScore} className="text-meta" />
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{issue.signalCount}</span>
                        <span>{issue.signalCount === 1 ? 'signal' : 'signals'}</span>
                        <span className="sr-only">
                          ({plural(issue.signalCount, 'signal')})
                        </span>
                      </span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </section>
  );
}
