'use client';

import Link from 'next/link';
import type { ProjectActivityEvent, ProjectListItem, ProjectOverview } from '@/types/signalspec';
import { timeAgo } from '@/components/projects/BackgroundStatus';
import { Card, cn } from '@/components/ui';

export interface RecentEventRow extends ProjectActivityEvent {
  projectId: string;
  projectName: string;
}

export function buildRecentEventRows(
  projects: readonly ProjectListItem[],
  overviews: Readonly<Record<string, ProjectOverview>>,
  limit = 6,
): RecentEventRow[] {
  const rows: RecentEventRow[] = [];
  for (const project of projects) {
    const overview = overviews[project.id];
    if (!overview?.recentEvents) continue;
    for (const event of overview.recentEvents) {
      rows.push({
        ...event,
        projectId: project.id,
        projectName: project.name,
      });
    }
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at, 'en')).slice(0, limit);
}

function EventSummary({ event }: { event: RecentEventRow }) {
  if (event.kind === 'rebuild') {
    return <span>Rebuilt issues</span>;
  }
  const hasSignals = event.newSignals > 0;
  const hasIssues = event.newIssues > 0;
  if (!hasSignals && !hasIssues) {
    return <span>Processed batch</span>;
  }
  return (
    <>
      {hasSignals && (
        <>
          <span className="font-mono tabular-nums">{event.newSignals}</span>{' '}
          {event.newSignals === 1 ? 'signal' : 'signals'}
        </>
      )}
      {hasSignals && hasIssues && <span aria-hidden="true"> · </span>}
      {hasIssues && (
        <>
          <span className="font-mono tabular-nums">{event.newIssues}</span>{' '}
          {event.newIssues === 1 ? 'new issue' : 'new issues'}
        </>
      )}
    </>
  );
}

export interface RecentCardProps {
  events: RecentEventRow[];
  status: 'loading' | 'ready' | 'error';
}

export function RecentCard({ events, status }: RecentCardProps) {
  return (
    <section aria-labelledby="recent-heading" className="min-w-0 lg:col-span-4">
      <Card className="flex h-full flex-col p-5">
        <h2
          id="recent-heading"
          className="mb-4 font-heading text-[17px] font-semibold tracking-[-0.01em] text-fg"
        >
          Recent
        </h2>

        {status === 'loading' ? (
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 animate-progress-pulse rounded-md bg-surface-hover" />
            ))}
          </div>
        ) : events.length === 0 ? (
          <p className="text-meta text-fg-muted">Nothing processed yet.</p>
        ) : (
          <ol className="relative min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            {events.map((event, index) => {
              const isLast = index === events.length - 1;
              return (
                <li
                  key={`${event.projectId}-${event.at}-${event.kind}-${index}`}
                  className="relative flex gap-3 pl-4"
                >
                  {!isLast && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-[-12px] left-[3px] top-2.5 w-px bg-line"
                    />
                  )}
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute left-0 top-[5px] size-[7px] rounded-full',
                      event.kind === 'batch' ? 'bg-info-solid' : 'bg-fg-faint',
                    )}
                  />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <Link
                      href={`/projects/${encodeURIComponent(event.projectId)}`}
                      className="focus-ring truncate rounded text-[13px] font-medium text-fg hover:underline"
                    >
                      {event.projectName}
                    </Link>
                    <p className="text-meta text-fg-muted">
                      <EventSummary event={event} />
                    </p>
                    <p className="text-meta text-fg-subtle">{timeAgo(event.at)}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </section>
  );
}
