'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, ChevronDown, LoaderCircle, Plus } from 'lucide-react';
import type { ProjectListItem, ProjectOverview, ProjectOverviewIssue } from '@/types/signalspec';
import { PROJECT_LIMITS } from '@/lib/constants';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { sidebarGlyph, timeAgo, type SidebarGlyph } from '@/components/projects/BackgroundStatus';
import { RepoChip, RepoStatusDot } from '@/components/projects/RepoChip';
import { ApiError, projectsApi } from '@/components/projects/projectsApi';
import { Badge, Button, Card, Input, MonoText, buttonClasses, cn } from '@/components/ui';
import { repoStatus, useRequiredProjects } from '@/hooks/useProjects';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function greetingPrefix(hour = new Date().getHours()): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function totalChanges(slv: NonNullable<ProjectOverview['sinceLastVisit']>): number {
  return slv.newIssueCount + slv.movedCount + slv.grownCount;
}

function catchUpSentence(slv: NonNullable<ProjectOverview['sinceLastVisit']>): string {
  const parts: string[] = [];
  if (slv.newIssueCount > 0) parts.push(plural(slv.newIssueCount, 'new issue'));
  if (slv.newSignals > 0) parts.push(plural(slv.newSignals, 'new signal'));
  if (parts.length === 0 && slv.grownCount > 0) {
    parts.push(`${plural(slv.grownCount, 'issue')} grew`);
  }
  if (parts.length === 0 && slv.movedCount > 0) {
    parts.push(`${plural(slv.movedCount, 'issue')} moved`);
  }
  return parts.join(' · ') || 'Recent changes';
}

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

export function HomeDashboardSkeleton() {
  return (
    <main role="status" aria-label="Loading projects…" className="flex-1 overflow-y-auto px-5 pb-24 pt-12 lg:px-10">
      <span className="sr-only">Loading projects…</span>
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-10">
        <div className="flex flex-col gap-2">
          <div className="h-7 w-56 animate-progress-pulse rounded-paper bg-surface-hover" />
          <div className="h-4 w-40 animate-progress-pulse rounded-paper bg-surface-hover" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="h-56 animate-progress-pulse rounded-paper bg-surface-hover" />
          <div className="h-56 animate-progress-pulse rounded-paper bg-surface-hover" />
        </div>
      </div>
    </main>
  );
}

export function HomeDashboard() {
  const ctx = useRequiredProjects();
  const router = useRouter();
  const { auth, projects, processing } = ctx;

  const [overviews, setOverviews] = useState<Record<string, ProjectOverview>>({});
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set());
  const [overviewStatus, setOverviewStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);

  const loadOverviews = useCallback(async () => {
    setOverviewStatus('loading');
    try {
      const res = await projectsApi.overview();
      const map: Record<string, ProjectOverview> = {};
      for (const item of res.overviews) map[item.projectId] = item;
      setOverviews(map);
      setFailedIds(new Set(res.failed));
      setOverviewStatus('ready');
    } catch {
      setFailedIds(new Set(projects.items.map((p) => p.id)));
      setOverviewStatus('error');
    }
  }, [projects.items]);

  const projectIdsKey = useMemo(
    () => projects.items.map((p) => p.id).join(','),
    [projects.items],
  );

  useEffect(() => {
    if (projects.status !== 'ready' || !projectIdsKey) return;
    let cancelled = false;
    void projectsApi
      .overview()
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, ProjectOverview> = {};
        for (const item of res.overviews) map[item.projectId] = item;
        setOverviews(map);
        setFailedIds(new Set(res.failed));
        setOverviewStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setFailedIds(new Set(projectIdsKey.split(',')));
        setOverviewStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [projects.status, projectIdsKey]);

  const userName = auth.status === 'ready' ? auth.me.githubUser?.login : undefined;
  const greeting = userName ? `${greetingPrefix()}, ${userName}` : greetingPrefix();

  const totalNewIssues = useMemo(
    () =>
      Object.values(overviews).reduce(
        (sum, ov) => sum + (ov.sinceLastVisit?.newIssueCount ?? 0),
        0,
      ),
    [overviews],
  );

  const catchUpItems = useMemo(() => {
    const items: Array<{ project: ProjectListItem; overview: ProjectOverview; slv: NonNullable<ProjectOverview['sinceLastVisit']> }> = [];
    for (const project of projects.items) {
      const overview = overviews[project.id];
      if (!overview?.sinceLastVisit) continue;
      items.push({ project, overview, slv: overview.sinceLastVisit });
    }
    items.sort(
      (a, b) =>
        totalChanges(b.slv) - totalChanges(a.slv) ||
        b.slv.newSignals - a.slv.newSignals ||
        b.project.updatedAt.localeCompare(a.project.updatedAt),
    );
    return items;
  }, [projects.items, overviews]);

  const orderedProjects = useMemo(() => {
    return [...projects.items].sort((a, b) => {
      const aHas = overviews[a.id]?.sinceLastVisit ? 1 : 0;
      const bHas = overviews[b.id]?.sinceLastVisit ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [projects.items, overviews]);

  function startCreating() {
    setCreating(true);
    setCreateError(null);
  }

  function stopCreating() {
    setCreating(false);
    setNewName('');
    setCreateError(null);
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || createBusy) return;
    setCreateBusy(true);
    setCreateError(null);
    try {
      const { project } = await projectsApi.create(trimmed);
      ctx.upsertProject(project);
      stopCreating();
      router.push(`/projects/${encodeURIComponent(project.id)}`);
      ctx.openSettings(project.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        stopCreating();
        openUpgrade({ variant: 'feature', feature: 'projects', resume: '/projects' });
      } else {
        setCreateError(err instanceof Error ? err.message : 'Couldn’t create the project.');
      }
    } finally {
      setCreateBusy(false);
    }
  }

  return (
    <main className="flex-1 overflow-y-auto px-5 pb-24 pt-12 lg:px-10">
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-10">
        {/* Greeting */}
        <header className="flex flex-col gap-1">
          <h1 className="font-display text-display-sm font-medium text-fg">{greeting}</h1>
          <p className="text-meta text-fg-muted">
            <span className="font-mono tabular-nums">{projects.items.length}</span>{' '}
            {projects.items.length === 1 ? 'project' : 'projects'}
            {totalNewIssues > 0 && (
              <>
                {' · '}
                <span className="font-mono tabular-nums">{totalNewIssues}</span>{' '}
                {totalNewIssues === 1 ? 'new issue' : 'new issues'} since your last visit
              </>
            )}
          </p>
        </header>

        {/* Catch up */}
        <section aria-labelledby="catch-up-heading" className="flex flex-col gap-3">
          <h2 id="catch-up-heading" className="text-meta font-medium text-fg-subtle">
            Catch up
          </h2>

          {overviewStatus === 'loading' ? (
            <div className="h-16 animate-progress-pulse rounded-paper bg-surface-hover" aria-hidden="true" />
          ) : catchUpItems.length === 0 ? (
            <p className="flex items-center gap-2 text-meta text-fg-muted">
              <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
              You’re all caught up.
            </p>
          ) : (
            <Card className="divide-y divide-line p-0">
              {catchUpItems.map(({ project, slv }) => (
                <div key={project.id} className="flex flex-col gap-2 px-5 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                      <span className="text-[13px] font-semibold text-fg">{project.name}</span>
                      <span className="text-meta text-fg-muted">{catchUpSentence(slv)}</span>
                    </div>
                    <Link
                      href={`/projects/${encodeURIComponent(project.id)}`}
                      className="focus-ring inline-flex shrink-0 items-center gap-1 rounded text-meta font-medium text-info hover:underline"
                    >
                      Open
                      <ArrowRight className="size-3" aria-hidden="true" />
                    </Link>
                  </div>

                  {slv.changedIssues.length > 0 && (
                    <ul className="flex flex-col gap-1">
                      {slv.changedIssues.slice(0, 3).map((issue) => (
                        <li key={issue.id}>
                          <Link
                            href={`/projects/${encodeURIComponent(project.id)}/issues/${encodeURIComponent(issue.id)}`}
                            className="focus-ring -mx-2 flex items-center gap-3 rounded-md px-2 py-1 text-[13px] hover:bg-surface-hover"
                          >
                            <MonoText tone="subtle" className="w-12 shrink-0 text-meta tabular-nums">
                              {issue.id}
                            </MonoText>
                            <span className="min-w-0 flex-1 truncate text-fg">{issue.title}</span>
                            <ChangeMarker change={issue.change} />
                            <MonoText tone="muted" className="w-14 shrink-0 text-right text-meta tabular-nums">
                              P {issue.priorityScore.toFixed(2)}
                            </MonoText>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </Card>
          )}
        </section>

        {/* Your projects */}
        <section aria-labelledby="your-projects-heading" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id="your-projects-heading" className="text-meta font-medium text-fg-subtle">
              Your projects
            </h2>
            <Button size="sm" variant="secondary" onClick={startCreating}>
              <Plus className="size-3.5" aria-hidden="true" />
              New project
            </Button>
          </div>

          {creating && (
            <form
              onSubmit={(event) => void handleCreate(event)}
              className="flex flex-col gap-2 rounded-paper bg-surface p-4 shadow-paper sm:flex-row sm:items-center"
            >
              <Input
                autoFocus
                aria-label="New project name"
                placeholder="New project name"
                value={newName}
                maxLength={PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH}
                disabled={createBusy}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => event.key === 'Escape' && stopCreating()}
                className="flex-1"
              />
              <div className="flex items-center gap-2">
                <Button type="submit" size="sm" variant="primary" disabled={!newName.trim() || createBusy}>
                  Create project
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={stopCreating} disabled={createBusy}>
                  Cancel
                </Button>
              </div>
              {createError && (
                <p role="alert" className="text-meta text-danger sm:ml-2">
                  {createError}
                </p>
              )}
            </form>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {orderedProjects.map((project) => {
              const overview = overviews[project.id];
              const failed = failedIds.has(project.id);
              const expanded = expandedId === project.id;
              const detailsId = `project-details-${project.id}`;
              const hasIndexedRepo = project.repos.some((r) => Boolean(r.repoSnapshotPath));
              const glyph = sidebarGlyph(
                { background: overview?.background ?? project.background, lastVisitAt: project.lastVisitAt },
                processing.mode,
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

              return (
                <Card key={project.id} className="flex flex-col gap-4 p-5">
                  {/* Header */}
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-semibold text-fg">{project.name}</span>
                      {glyph && <StatusDot glyph={glyph} />}
                    </div>
                    <span className="text-meta text-fg-subtle">{plural(project.repos.length, 'repo')}</span>
                  </div>

                  {/* Stats */}
                  {failed ? (
                    <div className="flex items-center justify-between gap-2 rounded-md bg-surface-sunken px-3 py-4 text-meta text-fg-muted">
                      <span>Couldn’t load stats</span>
                      <Button size="sm" variant="ghost" onClick={() => void loadOverviews()}>
                        Retry
                      </Button>
                    </div>
                  ) : overview ? (
                    <dl className="grid grid-cols-3 gap-3">
                      <div className="flex flex-col">
                        <dt className="order-2 text-meta text-fg-subtle">issues</dt>
                        <dd className="order-1 font-mono text-[20px] leading-tight tabular-nums text-fg">
                          {overview.issueCount}
                        </dd>
                      </div>
                      <div className="flex flex-col">
                        <dt className="order-2 text-meta text-fg-subtle">signals</dt>
                        <dd className="order-1 font-mono text-[20px] leading-tight tabular-nums text-fg">
                          {overview.signalCount}
                        </dd>
                      </div>
                      <div className="flex flex-col">
                        <dt className="order-2 text-meta text-fg-subtle">accounts</dt>
                        <dd className="order-1 font-mono text-[20px] leading-tight tabular-nums text-fg">
                          {overview.accountCount}
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <div className="h-[46px] animate-progress-pulse rounded-md bg-surface-hover" aria-hidden="true" />
                  )}

                  {/* Top issue / next step + status line */}
                  <div className="flex flex-col gap-0.5 text-meta">
                    {topIssue ? (
                      <p className="truncate text-fg-muted">
                        <span className="text-fg-subtle">Top:</span> {topIssue.title}
                      </p>
                    ) : (
                      <p className="truncate text-fg-muted">{nextStep}</p>
                    )}
                    <p className="text-fg-subtle">{statusLine(overview, project)}</p>
                  </div>

                  {/* Actions */}
                  <div className="mt-auto flex items-center gap-2 pt-1">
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
                      onClick={() => setExpandedId((prev) => (prev === project.id ? null : project.id))}
                    >
                      Details
                      <ChevronDown
                        className={cn('size-3.5 transition-transform', expanded && 'rotate-180')}
                        aria-hidden="true"
                      />
                    </Button>
                  </div>

                  {/* In-place disclosure */}
                  {expanded && (
                    <div id={detailsId} className="flex flex-col gap-3 border-t border-line pt-3 text-meta">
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
                                  <MonoText tone="muted" className="shrink-0 tabular-nums">
                                    P {issue.priorityScore.toFixed(2)}
                                  </MonoText>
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
                  )}
                </Card>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
