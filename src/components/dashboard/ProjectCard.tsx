'use client';

import Link from 'next/link';
import { ChevronDown, LoaderCircle } from 'lucide-react';
import type { ProjectListItem, ProjectOverview } from '@/types/signalspec';
import { sidebarGlyph, timeAgo, type SidebarGlyph } from '@/components/projects/BackgroundStatus';
import { RepoChip, RepoStatusDot } from '@/components/projects/RepoChip';
import { Button, Card, MonoText, PriorityScore, buttonClasses, cn } from '@/components/ui';
import { repoStatus, type ProjectsContextValue } from '@/hooks/useProjects';
import { Sparkline } from './Sparkline';
import {
  SIGNAL_TYPE_META,
  SIGNAL_TYPE_ORDER,
  formatSignalMixTitle,
  plural,
  signalMixTotal,
} from './signalTypes';

function statusLine(overview: ProjectOverview | undefined, project: ProjectListItem): string {
  const bg = overview?.background ?? project.background;
  const pending = overview?.pendingCount ?? bg?.pendingCount ?? 0;
  if (bg?.state === 'paused') return 'Paused';
  if (bg?.state === 'processing' || bg?.state === 'rebuilding') return 'Processing…';
  if (pending > 0) return `${pending} waiting`;
  if (bg?.lastProcessedAt) return `Processed ${timeAgo(bg.lastProcessedAt)}`;
  return 'Nothing processed yet';
}

function StatusDot({ glyph }: { glyph: SidebarGlyph }) {
  if (glyph.kind === 'spinner') {
    return (
      <span title={glyph.label} className="inline-flex shrink-0 items-center">
        <LoaderCircle className="size-3 animate-spin text-info" aria-hidden="true" />
        <span className="sr-only">{glyph.label}</span>
      </span>
    );
  }
  const color =
    glyph.kind === 'danger'
      ? 'bg-danger-solid'
      : glyph.kind === 'waiting'
        ? 'bg-warning-solid'
        : 'bg-info-solid';
  return (
    <span title={glyph.label} className="inline-flex shrink-0 items-center">
      <span aria-hidden="true" className={cn('size-2 rounded-full', color)} />
      <span className="sr-only">{glyph.label}</span>
    </span>
  );
}

export interface ProjectCardProps {
  project: ProjectListItem;
  overview: ProjectOverview | undefined;
  failed: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onRetry: () => void;
  ctx: ProjectsContextValue;
}

export function ProjectCard({
  project,
  overview,
  failed,
  expanded,
  onToggleExpand,
  onRetry,
  ctx,
}: ProjectCardProps) {
  const detailsId = `project-details-${project.id}`;
  const hasIndexedRepo = project.repos.some((r) => Boolean(r.repoSnapshotPath));
  const glyph = sidebarGlyph(
    { background: overview?.background ?? project.background, lastVisitAt: project.lastVisitAt },
    ctx.processing.mode,
    {
      processing: Boolean(ctx.processingProjects[project.id]),
      hasUnseen: overview ? Boolean(overview.sinceLastVisit) : undefined,
    },
  );
  const topIssue = overview?.topIssues[0];
  const nextStep = !hasIndexedRepo
    ? 'Index a repo to start'
    : overview && overview.pendingCount > 0
      ? `${plural(overview.pendingCount, 'item')} waiting`
      : 'Add feedback to find issues';

  const mix = overview?.signalMix;
  const mixTotal = mix ? signalMixTotal(mix) : 0;
  const activity = overview?.activity ?? [];
  const weekSum = activity.slice(-7).reduce((sum, d) => sum + d.signals, 0);

  return (
    <Card className="flex flex-col gap-4 p-5">
      {/* Header */}
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-heading text-[16px] font-semibold text-fg">
            {project.name}
          </span>
          {glyph && <StatusDot glyph={glyph} />}
        </div>
        <span className="truncate text-meta text-fg-subtle">
          {plural(project.repos.length, 'repo')} · {statusLine(overview, project)}
        </span>
      </div>

      {/* Stats */}
      {failed ? (
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface-sunken px-3 py-4 text-meta text-fg-muted">
          <span>Couldn’t load stats</span>
          <Button size="sm" variant="ghost" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : overview ? (
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-3 gap-3">
            <div className="flex flex-col">
              <dt className="order-2 text-meta text-fg-subtle">issues</dt>
              <dd className="order-1 font-heading text-[22px] font-semibold leading-tight tabular-nums text-fg">
                {overview.issueCount}
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="order-2 text-meta text-fg-subtle">signals</dt>
              <dd className="order-1 font-heading text-[22px] font-semibold leading-tight tabular-nums text-fg">
                {overview.signalCount}
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="order-2 text-meta text-fg-subtle">accounts</dt>
              <dd className="order-1 font-heading text-[22px] font-semibold leading-tight tabular-nums text-fg">
                {overview.accountCount}
              </dd>
            </div>
          </dl>

          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <Sparkline
                values={activity.map((d) => d.signals)}
                height={24}
                label={`${project.name} signals over the last 14 days`}
              />
            </div>
            <span className="shrink-0 text-right text-meta text-fg-subtle">
              {weekSum > 0 ? (
                <>
                  <span className="font-mono tabular-nums">+{weekSum}</span> this week
                </>
              ) : (
                'quiet this week'
              )}
            </span>
          </div>

          {mix && mixTotal > 0 && (
            <div
              className="flex h-1 w-full overflow-hidden rounded-full bg-surface-sunken"
              title={formatSignalMixTitle(mix)}
              role="img"
              aria-label={`Type mix: ${formatSignalMixTitle(mix)}`}
            >
              {SIGNAL_TYPE_ORDER.map((type) => {
                const count = mix[type];
                if (count <= 0) return null;
                return (
                  <div
                    key={type}
                    className={cn('h-full', SIGNAL_TYPE_META[type].barClass)}
                    style={{ width: `${(count / mixTotal) * 100}%` }}
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="h-[46px] animate-progress-pulse rounded-md bg-surface-hover" aria-hidden="true" />
      )}

      {/* Top issue / next step */}
      <div className="text-meta">
        {topIssue ? (
          <p className="truncate text-fg-muted">
            <span className="text-fg-subtle">Top:</span> {topIssue.title}
          </p>
        ) : (
          <p className="truncate text-fg-muted">{nextStep}</p>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 pt-1">
        <Link
          href={`/projects/${encodeURIComponent(project.id)}`}
          className={buttonClasses('primary', 'sm')}
        >
          Open
        </Link>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={onToggleExpand}
        >
          Details
          <ChevronDown
            className={cn(
              'size-3.5 transition-transform duration-200 motion-reduce:transition-none',
              expanded && 'rotate-180',
            )}
            aria-hidden="true"
          />
        </Button>
      </div>

      {/* Animated in-place disclosure */}
      <div
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-200 ease-snappy motion-reduce:transition-none',
          expanded ? 'grid-rows-[1fr] opacity-100' : '-mt-4 grid-rows-[0fr] opacity-0',
        )}
      >
        <div
          id={detailsId}
          inert={!expanded}
          aria-hidden={!expanded}
          className="min-h-0 overflow-hidden"
        >
          <div className="flex flex-col gap-3 border-t border-line pt-3 text-meta">
            {project.repos.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-fg-subtle">Repositories</span>
                <ul className="flex flex-wrap gap-2">
                  {project.repos.map((repo) => (
                    <li key={repo.repoFullName} className="inline-flex items-center gap-1.5">
                      <RepoStatusDot status={repoStatus(project.id, repo, ctx.indexRuns)} />
                      <RepoChip repoFullName={repo.repoFullName} />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {overview && overview.topIssues.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-fg-subtle">Top issues</span>
                <ul className="flex flex-col gap-1">
                  {overview.topIssues.map((issue) => (
                    <li key={issue.id}>
                      <Link
                        href={`/projects/${encodeURIComponent(project.id)}/issues/${encodeURIComponent(issue.id)}`}
                        className="focus-ring -mx-1.5 flex items-center gap-2 rounded px-1.5 py-0.5 hover:bg-surface-hover"
                      >
                        <MonoText tone="subtle" className="w-11 shrink-0 tabular-nums">
                          {issue.id}
                        </MonoText>
                        <span className="min-w-0 flex-1 truncate text-fg">{issue.title}</span>
                        <PriorityScore value={issue.priorityScore} className="shrink-0 text-meta" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="font-mono tabular-nums text-fg-subtle">
                {overview
                  ? `${overview.pendingCount} pending · ${overview.storedCount} stored`
                  : 'Stats unavailable'}
              </span>
              <Button size="sm" variant="ghost" onClick={() => ctx.openSettings(project.id)}>
                Settings
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}
