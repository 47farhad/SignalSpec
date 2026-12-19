'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Plus } from 'lucide-react';
import type { ProjectActivityDay, ProjectOverview } from '@/types/signalspec';
import { PROJECT_LIMITS } from '@/lib/constants';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { ApiError, projectsApi } from '@/components/projects/projectsApi';
import { Button, Card, Input, cn } from '@/components/ui';
import { useRequiredProjects } from '@/hooks/useProjects';
import { ActivityChart } from './ActivityChart';
import { FixNextCard, buildFixNextRows } from './FixNextCard';
import { ProjectCard } from './ProjectCard';
import { RecentCard, buildRecentEventRows } from './RecentCard';
import { SignalMixCard } from './SignalMixCard';
import { Sparkline } from './Sparkline';
import { plural, signalMixTotal, sumSignalMix } from './signalTypes';

function greetingPrefix(hour = new Date().getHours()): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function weekDelta(series: readonly ProjectActivityDay[], key: 'signals' | 'newIssues'): number {
  const last7 = series.slice(-7).reduce((sum, d) => sum + d[key], 0);
  const prev7 = series.slice(-14, -7).reduce((sum, d) => sum + d[key], 0);
  return last7 - prev7;
}

function DeltaLine({ delta }: { delta: number }) {
  if (delta > 0) {
    return (
      <span className="text-meta tabular-nums text-success">
        ↑ <span className="font-mono">{delta}</span> vs last week
      </span>
    );
  }
  if (delta < 0) {
    return (
      <span className="text-meta tabular-nums text-fg-subtle">
        ↓ <span className="font-mono">{Math.abs(delta)}</span>
      </span>
    );
  }
  return <span className="text-meta tabular-nums text-fg-subtle">same as last week</span>;
}

export function HomeDashboardSkeleton() {
  return (
    <main
      role="status"
      aria-label="Loading projects…"
      className="relative flex-1 overflow-y-auto px-5 pb-24 pt-14 lg:px-10"
    >
      <span className="sr-only">Loading projects…</span>
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-9">
        {/* Hero skeleton */}
        <div className="flex flex-col gap-3">
          <div className="h-11 w-72 animate-progress-pulse rounded-paper bg-surface-hover" />
          <div className="h-5 w-full max-w-[520px] animate-progress-pulse rounded-paper bg-surface-hover" />
        </div>
        {/* Pulse skeleton */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[108px] animate-progress-pulse rounded-paper bg-surface-hover" />
          ))}
        </div>
        {/* 8/4 row 1 */}
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="h-72 animate-progress-pulse rounded-paper bg-surface-hover lg:col-span-8" />
          <div className="h-72 animate-progress-pulse rounded-paper bg-surface-hover lg:col-span-4" />
        </div>
        {/* 8/4 row 2 */}
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="h-64 animate-progress-pulse rounded-paper bg-surface-hover lg:col-span-8" />
          <div className="h-64 animate-progress-pulse rounded-paper bg-surface-hover lg:col-span-4" />
        </div>
        {/* Project cards */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-56 animate-progress-pulse rounded-paper bg-surface-hover" />
          ))}
        </div>
      </div>
    </main>
  );
}

export function HomeDashboard() {
  const ctx = useRequiredProjects();
  const router = useRouter();
  const { auth, projects } = ctx;

  const [overviews, setOverviews] = useState<Record<string, ProjectOverview>>({});
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set());
  const [overviewStatus, setOverviewStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [activityFilter, setActivityFilter] = useState<string>('all');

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

  const changeTotals = useMemo(() => {
    let newSignals = 0;
    let newIssueCount = 0;
    let grownCount = 0;
    let movedCount = 0;
    for (const ov of Object.values(overviews)) {
      if (!ov.sinceLastVisit) continue;
      newSignals += ov.sinceLastVisit.newSignals;
      newIssueCount += ov.sinceLastVisit.newIssueCount;
      grownCount += ov.sinceLastVisit.grownCount;
      movedCount += ov.sinceLastVisit.movedCount;
    }
    return { newSignals, newIssueCount, grownCount, movedCount };
  }, [overviews]);

  const orderedProjects = useMemo(() => {
    return [...projects.items].sort((a, b) => {
      const aHas = overviews[a.id]?.sinceLastVisit ? 1 : 0;
      const bHas = overviews[b.id]?.sinceLastVisit ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [projects.items, overviews]);

  const aggregateActivity = useMemo<ProjectActivityDay[]>(() => {
    const byDate = new Map<string, ProjectActivityDay>();
    for (const ov of Object.values(overviews)) {
      for (const day of ov.activity ?? []) {
        const existing = byDate.get(day.date);
        if (existing) {
          existing.signals += day.signals;
          existing.newIssues += day.newIssues;
        } else {
          byDate.set(day.date, { date: day.date, signals: day.signals, newIssues: day.newIssues });
        }
      }
    }
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [overviews]);

  const aggregateMix = useMemo(
    () => sumSignalMix(Object.values(overviews).map((ov) => ov.signalMix)),
    [overviews],
  );
  const mixTotal = signalMixTotal(aggregateMix);
  const enterprisePct = mixTotal > 0 ? Math.round((aggregateMix.enterprise / mixTotal) * 100) : 0;

  const pulseTotals = useMemo(() => {
    const all = Object.values(overviews);
    return {
      signals: aggregateActivity.reduce((sum, d) => sum + d.signals, 0),
      newIssues: aggregateActivity.reduce((sum, d) => sum + d.newIssues, 0),
      signalsDelta: weekDelta(aggregateActivity, 'signals'),
      newIssuesDelta: weekDelta(aggregateActivity, 'newIssues'),
      weekSignals: aggregateActivity.slice(-7).reduce((sum, d) => sum + d.signals, 0),
      waiting: all.reduce((sum, ov) => sum + ov.pendingCount, 0),
      accounts: all.reduce((sum, ov) => sum + ov.accountCount, 0),
    };
  }, [overviews, aggregateActivity]);

  const fixNextRows = useMemo(
    () => buildFixNextRows(projects.items, overviews, 6),
    [projects.items, overviews],
  );
  const topIssueRow = fixNextRows[0];

  const recentEvents = useMemo(
    () => buildRecentEventRows(projects.items, overviews, 6),
    [projects.items, overviews],
  );

  const activeActivityDays = useMemo(() => {
    if (activityFilter !== 'all') {
      const selected = overviews[activityFilter];
      if (selected?.activity) return selected.activity;
    }
    return aggregateActivity;
  }, [activityFilter, overviews, aggregateActivity]);

  const mostRecentProject = useMemo(() => {
    if (projects.items.length === 0) return undefined;
    return [...projects.items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }, [projects.items]);

  const mostRecentHref = mostRecentProject
    ? `/projects/${encodeURIComponent(mostRecentProject.id)}`
    : undefined;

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

  const hasChanges =
    changeTotals.newSignals > 0 ||
    changeTotals.newIssueCount > 0 ||
    changeTotals.grownCount > 0 ||
    changeTotals.movedCount > 0;

  return (
    <main className="relative flex-1 overflow-y-auto px-5 pb-24 lg:px-10">
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-9">
        {/* Hero */}
        <header className="flex flex-col gap-4 pb-2 pt-14 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-2.5">
            <h1 className="font-heading text-[40px] font-semibold leading-[1.05] tracking-[-0.03em] text-fg sm:text-[44px]">
              {greeting}
            </h1>
            <p className="max-w-[60ch] text-lead text-fg-muted">
              {hasChanges ? (
                <>
                  {changeTotals.newSignals > 0 && changeTotals.newIssueCount > 0 ? (
                    <>
                      <span className="font-medium tabular-nums text-fg">
                        {plural(changeTotals.newSignals, 'new signal')}
                      </span>{' '}
                      created{' '}
                      <span className="font-medium tabular-nums text-fg">
                        {plural(changeTotals.newIssueCount, 'new issue')}
                      </span>{' '}
                      since your last visit.
                    </>
                  ) : changeTotals.newSignals > 0 ? (
                    <>
                      <span className="font-medium tabular-nums text-fg">
                        {plural(changeTotals.newSignals, 'new signal')}
                      </span>{' '}
                      processed since your last visit.
                    </>
                  ) : changeTotals.newIssueCount > 0 ? (
                    <>
                      <span className="font-medium tabular-nums text-fg">
                        {plural(changeTotals.newIssueCount, 'new issue')}
                      </span>{' '}
                      created since your last visit.
                    </>
                  ) : changeTotals.grownCount > 0 ? (
                    <>
                      <span className="font-medium tabular-nums text-fg">
                        {plural(changeTotals.grownCount, 'issue')}
                      </span>{' '}
                      grew since your last visit.
                    </>
                  ) : (
                    <>
                      <span className="font-medium tabular-nums text-fg">
                        {plural(changeTotals.movedCount, 'issue')}
                      </span>{' '}
                      moved up since your last visit.
                    </>
                  )}
                </>
              ) : pulseTotals.weekSignals > 0 ? (
                <>
                  <span className="font-medium tabular-nums text-fg">
                    {plural(pulseTotals.weekSignals, 'signal')}
                  </span>{' '}
                  processed this week.
                </>
              ) : (
                'Quiet week, nothing new to process.'
              )}
              {topIssueRow && (
                <>
                  {' '}
                  Highest priority right now:{' '}
                  <Link
                    href={`/projects/${encodeURIComponent(topIssueRow.projectId)}/issues/${encodeURIComponent(topIssueRow.issue.id)}`}
                    className="focus-ring rounded text-fg hover:underline"
                  >
                    {topIssueRow.issue.title}
                  </Link>{' '}
                  in <span className="text-fg">{topIssueRow.projectName}</span>.
                </>
              )}
            </p>
          </div>

          <div className="shrink-0 sm:pt-2">
            <Button size="sm" variant="secondary" onClick={startCreating}>
              <Plus className="size-3.5" aria-hidden="true" />
              New project
            </Button>
          </div>
        </header>

        {creating && (
          <form
            onSubmit={(event) => void handleCreate(event)}
            className="-mt-4 flex flex-col gap-2 rounded-paper bg-surface p-4 shadow-paper sm:flex-row sm:items-center"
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

        {/* Pulse */}
        <section aria-labelledby="pulse-heading">
          <h2 id="pulse-heading" className="sr-only">
            Pulse
          </h2>
          {overviewStatus === 'loading' ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-[108px] animate-progress-pulse rounded-paper bg-surface-hover" />
              ))}
            </div>
          ) : overviewStatus === 'error' ? (
            <Card className="flex items-center justify-between gap-2 px-5 py-4 text-meta text-fg-muted">
              <span>Couldn’t load stats</span>
              <Button size="sm" variant="ghost" onClick={() => void loadOverviews()}>
                Retry
              </Button>
            </Card>
          ) : (
            <Card className="overflow-hidden p-0">
              <div className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4 sm:gap-0 sm:divide-x sm:divide-line sm:bg-transparent">
                <div className="flex flex-col justify-between gap-2 bg-surface px-5 py-5 xl:flex-row xl:items-end xl:gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="font-heading text-[32px] font-semibold leading-tight tabular-nums tracking-[-0.02em] text-fg">
                      {pulseTotals.signals}
                    </span>
                    <span className="text-meta text-fg-subtle">signals 14d</span>
                    <DeltaLine delta={pulseTotals.signalsDelta} />
                  </div>
                  <Sparkline
                    values={aggregateActivity.map((d) => d.signals)}
                    width={72}
                    height={24}
                    label="Signals over the last 14 days"
                  />
                </div>

                <div className="flex flex-col justify-between gap-2 bg-surface px-5 py-5 xl:flex-row xl:items-end xl:gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="font-heading text-[32px] font-semibold leading-tight tabular-nums tracking-[-0.02em] text-fg">
                      {pulseTotals.newIssues}
                    </span>
                    <span className="text-meta text-fg-subtle">new issues</span>
                    <DeltaLine delta={pulseTotals.newIssuesDelta} />
                  </div>
                  <Sparkline
                    values={aggregateActivity.map((d) => d.newIssues)}
                    width={72}
                    height={24}
                    label="New issues over the last 14 days"
                  />
                </div>

                <div className="flex flex-col gap-1 bg-surface px-5 py-5">
                  <span
                    className={cn(
                      'font-heading text-[32px] font-semibold leading-tight tabular-nums tracking-[-0.02em]',
                      pulseTotals.waiting > 0 ? 'text-warning' : 'text-fg',
                    )}
                  >
                    {pulseTotals.waiting}
                  </span>
                  <span className="text-meta text-fg-subtle">waiting to process</span>
                  {pulseTotals.waiting === 0 ? (
                    <span className="inline-flex items-center gap-1 text-meta text-success">
                      all clear
                      <Check className="size-3.5" aria-hidden="true" />
                    </span>
                  ) : (
                    <span className="text-meta tabular-nums text-warning">
                      {plural(pulseTotals.waiting, 'item')} in queue
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-1 bg-surface px-5 py-5">
                  <span className="font-heading text-[32px] font-semibold leading-tight tabular-nums tracking-[-0.02em] text-fg">
                    {pulseTotals.accounts}
                  </span>
                  <span className="text-meta text-fg-subtle">accounts heard from</span>
                  {mixTotal > 0 && (
                    <span className="text-meta tabular-nums text-fg-subtle">
                      <span className="font-mono">{enterprisePct}%</span> enterprise
                    </span>
                  )}
                </div>
              </div>
            </Card>
          )}
        </section>

        {/* What to fix next + What customers say */}
        <div className="grid gap-5 lg:grid-cols-12">
          <FixNextCard
            rows={fixNextRows}
            status={overviewStatus}
            emptyActionHref={mostRecentHref}
            onRetry={() => void loadOverviews()}
          />
          <SignalMixCard
            mix={aggregateMix}
            status={overviewStatus}
            onRetry={() => void loadOverviews()}
          />
        </div>

        {/* Activity + Recent */}
        <div className="grid gap-5 lg:grid-cols-12 lg:items-stretch">
          <section aria-labelledby="activity-heading" className="min-w-0 lg:col-span-8">
            <Card className="flex h-full flex-col p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2
                  id="activity-heading"
                  className="font-heading text-[17px] font-semibold tracking-[-0.01em] text-fg"
                >
                  Activity{' '}
                  <span className="text-meta font-normal text-fg-subtle">· last 14 days</span>
                </h2>
                {projects.items.length >= 2 && (
                  <select
                    aria-label="Activity for"
                    value={activityFilter}
                    onChange={(event) => setActivityFilter(event.target.value)}
                    className="focus-ring h-8 rounded-md border border-line-strong bg-surface px-2.5 text-meta text-fg shadow-paper"
                  >
                    <option value="all">All projects</option>
                    {projects.items.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {overviewStatus === 'loading' ? (
                <div
                  className="h-[200px] animate-progress-pulse rounded-md bg-surface-hover"
                  aria-hidden="true"
                />
              ) : (
                <ActivityChart
                  days={activeActivityDays}
                  height={180}
                  emptyActionHref={mostRecentHref}
                />
              )}
            </Card>
          </section>

          <RecentCard events={recentEvents} status={overviewStatus} />
        </div>

        {/* Your projects */}
        <section aria-labelledby="your-projects-heading" className="flex flex-col gap-4">
          <h2
            id="your-projects-heading"
            className="font-heading text-[17px] font-semibold tracking-[-0.01em] text-fg"
          >
            Your projects{' '}
            <span className="font-mono text-meta font-normal tabular-nums text-fg-subtle">
              {projects.items.length}
            </span>
          </h2>

          <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {orderedProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                overview={overviews[project.id]}
                failed={failedIds.has(project.id)}
                expanded={expandedId === project.id}
                onToggleExpand={() =>
                  setExpandedId((prev) => (prev === project.id ? null : project.id))
                }
                onRetry={() => void loadOverviews()}
                ctx={ctx}
              />
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
