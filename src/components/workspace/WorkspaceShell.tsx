'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Check, GitBranch, Inbox, LoaderCircle, RefreshCw, ScrollText, Upload, X } from 'lucide-react';
import type {
  HydratedWorkspacePayload,
  RecordVisitResponse,
  RunSignalsRequest,
  SignalRunDoc,
  SolutionSetDoc,
  SolveClusterRequest,
  StoreFeedbackResponse,
} from '@/types/signalspec';
import { BACKGROUND_PROCESS_INTERVAL_MIN, DEMO_WORKSPACE_ID } from '@/lib/constants';
import { buildFallbackLLMHeaders, hasInteractiveModel, useProcessingMode } from '@/hooks/useAccountKey';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { useFeedbackInbox } from '@/hooks/useFeedbackInbox';
import { useSSEStream } from '@/hooks/useSSEStream';
import { repoStatus, useProjects } from '@/hooks/useProjects';
import { useWorkspaceState } from '@/hooks/useWorkspaceState';
import { Badge, Button, buttonClasses, cn } from '@/components/ui';
import { RepoGraphDrawer } from '@/components/modals/RepoGraphDrawer';
import { EvidenceDrawer } from '@/components/evidence/EvidenceDrawer';
import { DualHandoffPanel } from '@/components/handoff/DualHandoffPanel';
import { BackgroundStatus, sourceLine } from '@/components/projects/BackgroundStatus';
import { ProjectNotice, SignInNotice } from '@/components/projects/ProjectOnboarding';
import { ProjectSetupCard } from '@/components/projects/ProjectSetupCard';
import { findByRepo, repoKey, splitRepoPath } from '@/components/projects/RepoChip';
import { SSEProgressRail } from './SSEProgressRail';
import { FeedbackIngestionPanel, type FeedbackSubmission } from './FeedbackIngestionPanel';
import { OpportunityQueuePane } from './OpportunityQueuePane';
import { hasSinceLastVisitChanges } from './SinceLastVisitBar';
import { SolutionOptionsComparison } from './SolutionOptionsComparison';
import { InteractiveSpecCompiler } from './InteractiveSpecCompiler';

export interface WorkspaceShellProps {
  projectId: string;
  initialData?: HydratedWorkspacePayload;
}

type Chapter = { id: string; label: string; done: boolean; locked: boolean };

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** Sticky 4-step chapter navigator. Buttons only: no %, gate counts, radios or headings (test contracts). */
function ChapterNav({ chapters, backHref }: { chapters: Chapter[]; backHref: string }) {
  const [current, setCurrent] = useState(chapters[0]?.id);
  const ids = chapters.filter((c) => !c.locked).map((c) => c.id).join('|');

  useEffect(() => {
    const main = document.getElementById('workspace-main');
    const onScroll = () => {
      let next = ids.split('|')[0];
      for (const id of ids.split('|')) {
        const top = document.getElementById(`chapter-${id}`)?.getBoundingClientRect().top;
        if (top !== undefined && top <= 120) next = id;
      }
      setCurrent(next);
    };
    onScroll();
    main?.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      main?.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
    };
  }, [ids]);

  return (
    <nav aria-label="Project steps" className="sticky top-0 z-20 h-11 shrink-0 border-b border-line bg-canvas/90 backdrop-blur-sm">
      <div className="mx-auto flex h-full w-full max-w-[1040px] items-center gap-1 px-5 lg:px-10">
        <Link href={backHref} className="focus-ring mr-2 inline-flex h-8 items-center gap-1 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-hover hover:text-fg xl:hidden">
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Issues
        </Link>
        {chapters.map((chapter, i) => {
          const active = chapter.id === current && !chapter.locked;
          return (
            <button
              key={chapter.id}
              type="button"
              aria-label={chapter.label}
              disabled={chapter.locked}
              onClick={() => document.getElementById(`chapter-${chapter.id}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
              className={cn(
                'focus-ring inline-flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors disabled:cursor-not-allowed',
                chapter.locked ? 'text-fg-faint' : active ? 'font-medium text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-5 items-center justify-center rounded-full font-mono text-2xs tabular-nums',
                  active
                    ? 'bg-fg text-white'
                    : chapter.done
                      ? 'bg-success-bg text-success'
                      : chapter.locked
                        ? 'shadow-[inset_0_0_0_1px_#E8E6E1]'
                        : 'shadow-[inset_0_0_0_1px_#D6D3CC]',
                )}
              >
                {chapter.done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
              </span>
              <span className="hidden min-[480px]:inline">{chapter.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/** Project main area: issues rail + four-chapter issue detail. Mounted once per project by `/projects/[projectId]/layout.tsx`. */
export function WorkspaceShell({ projectId, initialData }: WorkspaceShellProps) {
  const router = useRouter();
  const { issueId } = useParams<{ issueId?: string }>();
  const entryMode = useSearchParams().get('entry');
  const projects = useProjects();
  const auth = projects?.auth;
  const canFetchPrivate = projectId !== DEMO_WORKSPACE_ID && (!auth || (auth.status === 'ready' && auth.me.authenticated));
  const ws = useWorkspaceState(projectId, initialData, issueId ?? null, canFetchPrivate);
  const { workspace, latestRun, selectedCluster, compiledSpec, refreshWorkspace, pollBackground, setSignalRun, upsertSolutionSet } = ws;
  const byok = useBYOKKeys();
  const processing = useProcessingMode(canFetchPrivate);
  const modelInput = {
    hasSessionKey: byok.hasActiveKey,
    hasPasscode: byok.hasPasscode,
    credential: processing.credential,
    vertexEntitled: processing.vertexEntitled,
  };
  // Interactive runs use session key → healthy saved key → Vertex entitlement (account or cookie).
  const canProcess = hasInteractiveModel(modelInput);
  const fallbackHeadersRef = useRef<Record<string, string>>({});
  fallbackHeadersRef.current = buildFallbackLLMHeaders(modelInput);

  const feedbackStream = useSSEStream();
  const solveStream = useSSEStream();
  const { runStream: runFeedbackStream } = feedbackStream;
  const { runStream: runSolveStream } = solveStream;

  const [showDemoReplay, setShowDemoReplay] = useState(entryMode === 'demo' && projectId === DEMO_WORKSPACE_ID);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [runToast, setRunToast] = useState<string | null>(null);
  const [activityKind, setActivityKind] = useState<'process' | 'rebuild'>('process');
  const [dismissedSince, setDismissedSince] = useState<string | null>(null);
  const [solvingClusterId, setSolvingClusterId] = useState<string | null>(null);

  useEffect(() => {
    if (!runToast) return;
    const timer = setTimeout(() => setRunToast(null), 6000);
    return () => clearTimeout(timer);
  }, [runToast]);

  const isDemo = workspace?.ownerType === 'demo';
  const feedbackInbox = useFeedbackInbox(projectId, isDemo || !canFetchPrivate);
  const selectIssue = useCallback(
    (id: string) => router.push(`/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(id)}`),
    [router, projectId],
  );

  // Re-hydrate when the sidebar / settings dialog changes this project's name or repos, or an index run finishes.
  const listed = projects?.projects.items.find((p) => p.id === projectId);
  const listedSignature = listed ? `${listed.name}|${listed.repos.map((r) => `${r.repoFullName}:${r.repoSnapshotPath ?? ''}`).join(',')}` : null;
  const lastSignatureRef = useRef(listedSignature);
  useEffect(() => {
    const previous = lastSignatureRef.current;
    lastSignatureRef.current = listedSignature;
    if (previous !== null && listedSignature !== previous && !isDemo) void refreshWorkspace();
  }, [listedSignature, isDemo, refreshWorkspace]);

  // Moving between issues moves focus to the new issue's title; leaving for the list returns it to that issue's row.
  const focusedIssueRef = useRef(issueId);
  useEffect(() => {
    const previous = focusedIssueRef.current;
    if (previous === issueId) return;
    focusedIssueRef.current = issueId;
    if (issueId) {
      document.getElementById('issue-title')?.focus();
      return;
    }
    const row = [...document.querySelectorAll<HTMLElement>('[data-cluster-id]')].find((el) => el.dataset.clusterId === previous);
    row?.querySelector('button')?.focus();
  }, [issueId, selectedCluster]);

  // `j` / `k` step through issues in the active lens's rank order; `Esc` returns from an issue to the list.
  const stepRef = useRef<(delta: 1 | -1) => void>(() => undefined);
  const backRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    backRef.current = () => {
      if (issueId) router.push(`/projects/${encodeURIComponent(projectId)}`);
    };
    stepRef.current = (delta) => {
      const order = ws.rankedClusters.map((r) => r.clusterId);
      const next = order[Math.min(order.length - 1, Math.max(0, order.indexOf(issueId ?? '') + delta))];
      if (next && next !== issueId) selectIssue(next);
    };
  });
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (event.key === 'j') stepRef.current(1);
      if (event.key === 'k') stepRef.current(-1);
      if (event.key === 'Escape' && !event.defaultPrevented) backRef.current();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ---- Feedback: store, process now, rebuild --------------------------------

  const lastSubmissionRef = useRef<FeedbackSubmission | null>(null);
  /** Any run error refreshes the background status (e.g. retrying after RUN_TIMEOUT); 409 = another run holds the lease. */
  const onRunError = useCallback(
    (error: { code: string; status?: number }) => {
      if (error.status === 409 || error.code === 'PROCESSING_IN_PROGRESS') {
        setRunToast('Already processing. New issues appear when it finishes.');
      }
      void pollBackground();
    },
    [pollBackground],
  );

  const processNow = useCallback(
    (submission: FeedbackSubmission) => {
      lastSubmissionRef.current = submission;
      setActivityKind('process');
      const body: RunSignalsRequest = { workspaceId: projectId, ...submission };
      void runFeedbackStream('/api/signals/run', body, {
        headers: fallbackHeadersRef.current,
        onStageComplete: (stage, payload) => {
          if (stage === 'stage_2') setSignalRun((payload as SignalRunDoc | null) ?? null);
        },
        onComplete: (done) => {
          void refreshWorkspace();
          void feedbackInbox.refreshInbox();
          setIngestOpen(false);
          const summary = done?.summary ?? {};
          const totalSignals = typeof summary.totalSignals === 'number' ? summary.totalSignals : 0;
          const clusterCount = typeof summary.clusterCount === 'number' ? summary.clusterCount : 0;
          setRunToast(
            summary.cacheHit
              ? 'Feedback already up to date.'
              : `Feedback processed · ${totalSignals} ${totalSignals === 1 ? 'signal' : 'signals'} across ${clusterCount} ${clusterCount === 1 ? 'issue' : 'issues'}.`,
          );
        },
        onError: onRunError,
      });
    },
    [projectId, runFeedbackStream, setSignalRun, refreshWorkspace, feedbackInbox, onRunError],
  );

  /** Stores feedback without a model; resolves to an error message or `null`. */
  const addToProject = useCallback(
    async (submission: FeedbackSubmission): Promise<string | null> => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submission),
        });
        const json: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const message = (json as { error?: unknown } | null)?.error;
          return typeof message === 'string' ? message : `Couldn’t add feedback (HTTP ${res.status}).`;
        }
        const { added } = json as StoreFeedbackResponse;
        setRunToast(
          added === 0
            ? 'Those items were already in this project.'
            : `Added ${added} ${added === 1 ? 'item' : 'items'}. ${
                processing.mode === 'none'
                  ? 'They’ll wait until background processing is set up.'
                  : `They’ll be processed within ${BACKGROUND_PROCESS_INTERVAL_MIN} min.`
              }`,
        );
        void pollBackground();
        void feedbackInbox.refreshInbox();
        return null;
      } catch {
        return 'Network error. Try again.';
      }
    },
    [projectId, processing.mode, pollBackground, feedbackInbox],
  );

  const rebuildIssues = useCallback(() => {
    setActivityKind('rebuild');
    let issueCount = 0;
    void runFeedbackStream(`/api/projects/${encodeURIComponent(projectId)}/rebuild`, undefined, {
      headers: fallbackHeadersRef.current,
      onStageComplete: (stage, payload) => {
        if (stage !== 'rebuild') return;
        const run = (payload as SignalRunDoc | null) ?? null;
        issueCount = run?.clusters.length ?? 0;
        setSignalRun(run);
      },
      onComplete: () => {
        void refreshWorkspace();
        setRunToast(`Issues rebuilt. ${issueCount} ${issueCount === 1 ? 'issue' : 'issues'} · your merges and splits were kept.`);
      },
      onError: onRunError,
    });
  }, [projectId, runFeedbackStream, setSignalRun, refreshWorkspace, onRunError]);

  // ---- Background status: visit, dismiss, quiet polling --------------------

  const visitUrl = `/api/projects/${encodeURIComponent(projectId)}/visit`;
  const visitSyncRef = useRef({ listed, projects });
  visitSyncRef.current = { listed, projects };
  const syncListedVisit = useCallback((res: Response) => {
    if (!res.ok) return;
    void res
      .json()
      .then((json: RecordVisitResponse | null) => {
        const { listed: curListed, projects: curProjects } = visitSyncRef.current;
        if (json?.advanced && curListed && curProjects) {
          curProjects.upsertProject({ ...curListed, lastVisitAt: json.lastVisitAt });
        }
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (isDemo || ws.status !== 'ready') return;
    void fetch(visitUrl, { method: 'POST', credentials: 'same-origin' })
      .then(syncListedVisit)
      .catch(() => undefined);
  }, [isDemo, ws.status, visitUrl, syncListedVisit]);

  const sinceLastVisit = ws.sinceLastVisit && ws.sinceLastVisit.since !== dismissedSince ? ws.sinceLastVisit : null;
  const setProjectProcessing = projects?.setProjectProcessing;
  const setProjectUnseen = projects?.setProjectUnseen;
  const isProjectProcessing =
    !isDemo && (feedbackStream.isStreaming || ws.background?.state === 'processing' || ws.background?.state === 'rebuilding');
  useEffect(() => {
    if (!setProjectProcessing) return;
    setProjectProcessing(projectId, isProjectProcessing);
    return () => setProjectProcessing(projectId, false);
  }, [setProjectProcessing, projectId, isProjectProcessing]);

  const hasVisibleSinceLastVisit = hasSinceLastVisitChanges(sinceLastVisit);
  const backgroundLastProcessedAt = ws.background?.lastProcessedAt ?? null;
  useEffect(() => {
    if (isDemo || ws.status !== 'ready' || !setProjectUnseen) return;
    setProjectUnseen(projectId, hasVisibleSinceLastVisit, backgroundLastProcessedAt);
  }, [isDemo, ws.status, setProjectUnseen, projectId, hasVisibleSinceLastVisit, backgroundLastProcessedAt]);
  const dismissSinceLastVisit = useCallback(() => {
    setDismissedSince(ws.sinceLastVisit?.since ?? null);
    // The demo snapshot hides the bar for this session only.
    if (!isDemo) {
      void fetch(visitUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dismiss: true }),
      })
        .then(syncListedVisit)
        .catch(() => undefined);
    }
  }, [ws.sinceLastVisit, isDemo, visitUrl, syncListedVisit]);

  const streaming = feedbackStream.isStreaming;
  useEffect(() => {
    if (isDemo || ws.status !== 'ready') return;
    const timer = setInterval(async () => {
      if (document.visibilityState !== 'visible' || streaming) return;
      const result = await pollBackground();
      if (result?.processed) setRunToast(`Feedback processed: ${result.count} ${result.count === 1 ? 'item' : 'items'}.`);
      else if (result?.paused) setRunToast('Background processing paused for this project.');
    }, 60_000);
    return () => clearInterval(timer);
  }, [isDemo, ws.status, streaming, pollBackground]);

  // ---- Stage 4 · On-demand issue solve -----------------------------------

  const solveCluster = useCallback(
    (clusterId: string) => {
      setSolvingClusterId(clusterId);
      const body: SolveClusterRequest = { workspaceId: projectId, clusterId };
      void runSolveStream(`/api/clusters/${encodeURIComponent(clusterId)}/solve`, body, {
        headers: fallbackHeadersRef.current,
        onStageComplete: (stage, payload) => {
          if (stage === 'stage_4') upsertSolutionSet(clusterId, payload as SolutionSetDoc);
        },
      });
    },
    [projectId, runSolveStream, upsertSolutionSet],
  );

  const openBYOK = byok.openBYOKModal;
  const feedbackRail = (
    <SSEProgressRail
      isStreaming={feedbackStream.isStreaming}
      progress={feedbackStream.progress}
      completedStages={feedbackStream.completedStages}
      error={feedbackStream.error}
      onCancel={feedbackStream.cancelStream}
      onRetry={() => (activityKind === 'rebuild' ? rebuildIssues() : processNow(lastSubmissionRef.current ?? {}))}
      onConfigureKey={openBYOK}
    />
  );

  // ---- Gates, loading, errors --------------------------------------------

  const here = typeof window === 'undefined' ? `/projects/${projectId}` : window.location.pathname;
  if (projectId !== DEMO_WORKSPACE_ID && auth?.status === 'ready' && !auth.me.authenticated) {
    return <SignInNotice title="Sign in to open this project" returnTo={here} oauthConfigured={auth.me.githubOAuthConfigured} />;
  }

  if (ws.status === 'loading' || !workspace) {
    if (ws.status === 'error') {
      if (ws.loadStatus === 401) return <SignInNotice title="Your GitHub session expired." returnTo={here} />;
      const missing = ws.loadStatus === 403 || ws.loadStatus === 404 || ws.loadStatus === 410;
      return (
        <ProjectNotice
          title={missing ? 'Project not found' : 'Project unavailable'}
          actions={
            <>
              {!missing && (
                <Button variant="secondary" onClick={() => void refreshWorkspace()}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Retry
                </Button>
              )}
              <Link href="/projects" className={buttonClasses('secondary', 'md')}>
                Back to projects
              </Link>
            </>
          }
        >
          {missing ? 'It may have been deleted, or it belongs to another account.' : ws.loadError}
        </ProjectNotice>
      );
    }
    const skeleton = 'animate-progress-pulse rounded-lg bg-surface-hover';
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="h-13 shrink-0 border-b border-line" />
        <div className="flex flex-1 flex-col gap-6 p-5 lg:flex-row">
          <div className="flex w-full flex-col gap-2 lg:w-[340px]">
            {[0, 1, 2].map((i) => (
              <div key={i} className={cn(skeleton, 'h-20')} />
            ))}
          </div>
          <div className="flex flex-1 flex-col items-center gap-3">
            <div className={cn(skeleton, 'h-64 w-full max-w-[1040px] rounded-paper')} />
            <div role="status">
              <span className="sr-only">Loading project…</span>
              <span aria-hidden="true" className="text-meta text-fg-subtle">
                Loading project…
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const repos = workspace.repos;
  const primaryRepo = workspace.repoFullName;
  const statuses = repos.map((repo) => ({ repo, status: repoStatus(projectId, repo, projects?.indexRuns ?? {}) }));
  const indexedCount = statuses.filter((s) => s.status === 'indexed').length;
  const indexingCount = statuses.filter((s) => s.status === 'indexing').length;
  const notIndexed = statuses.filter((s) => s.status !== 'indexed').map((s) => s.repo.repoFullName);
  const activeSignalCount = ws.effectiveSignals.filter((s) => s.verified && !s.excluded).length;
  const selectedScore = selectedCluster ? (ws.rankedClusters.find((r) => r.clusterId === selectedCluster.id) ?? null) : null;
  const solving = solvingClusterId !== null && solvingClusterId === selectedCluster?.id;
  const hasSpec = Boolean(ws.selectedSolutionSet && compiledSpec);
  const optionChosen = compiledSpec?.selectedOptionTier != null;
  const chapters: Chapter[] = [
    { id: 'opportunity', label: 'Issue', done: true, locked: false },
    { id: 'approach', label: 'Approach', done: optionChosen, locked: false },
    {
      id: 'decisions',
      label: 'Decisions',
      done: optionChosen && compiledSpec?.readiness.resolvedGatesCount === compiledSpec?.readiness.totalGatesCount,
      locked: !hasSpec,
    },
    { id: 'ship', label: 'Ship', done: false, locked: !hasSpec },
  ];

  // Solving needs every repo the issue touches (and at least one repo overall) to be indexed.
  const unindexedForIssue = selectedCluster
    ? notIndexed.find((repo) => selectedCluster.mappedModules.some((m) => repoKey(splitRepoPath(m, primaryRepo).repoFullName) === repoKey(repo)))
    : undefined;
  const solveBlockedReason =
    indexedCount === 0
      ? repos[0]
        ? `Index ${repos[0].repoFullName} first.`
        : 'Add and index a repository first.'
      : unindexedForIssue
        ? `Index ${unindexedForIssue} first.`
        : null;
  const addFeedbackBlocked = !isDemo && indexedCount === 0;
  const openSettings = () => projects?.openSettings(projectId);
  const graphTarget = projects?.repoGraphTarget?.projectId === projectId ? projects.repoGraphTarget : null;
  const overview = !issueId;
  const repoCountLabel = `${repos.length} ${repos.length === 1 ? 'repo' : 'repos'}`;
  const Name = overview ? 'h1' : 'span';

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {/* ---- Project header ------------------------------------------------ */}
      <header className="relative z-30 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-canvas/90 px-4 py-2 backdrop-blur-sm md:h-13 md:flex-nowrap md:py-0 lg:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <Name className="truncate text-[13px] font-semibold text-fg max-lg:hidden" title={workspace.name}>
            {workspace.name}
          </Name>
          {isDemo ? (
            <Badge tone="info">Demo</Badge>
          ) : (
            <button
              type="button"
              onClick={openSettings}
              title="Project settings"
              className="focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-meta text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <GitBranch className="size-3.5" aria-hidden="true" />
              {repoCountLabel}
            </button>
          )}
          {indexingCount > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 text-meta text-info">
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              {indexingCount} indexing
            </span>
          )}
          {ws.background && (
            <BackgroundStatus
              background={ws.background}
              pendingCount={ws.pendingCount}
              mode={processing.mode}
              credential={processing.credential}
              demo={isDemo}
              activity={feedbackStream.isStreaming ? activityKind : null}
              percent={feedbackStream.progress?.percent ?? null}
              canProcess={canProcess}
              onProcessNow={() => processNow({})}
              onSetUp={(tab) => openBYOK(tab ? { provider: tab } : undefined)}
            >
              {feedbackStream.isStreaming && !ingestOpen && feedbackRail}
            </BackgroundStatus>
          )}
        </div>

        <div className="order-last flex w-full min-w-0 items-center gap-2 md:order-none md:mx-auto md:w-auto">
          {latestRun && (
            <span className="text-meta text-fg-subtle">
              <span className="font-mono tabular-nums text-fg">{activeSignalCount}</span> signals ·{' '}
              <span className="font-mono tabular-nums text-fg">{ws.dedupResult.uniqueAccountCount}</span> accounts
            </span>
          )}
          {latestRun && !ws.dedupResult.authorDedupVerified && (
            <span
              role="img"
              aria-label="Unverified unique authors — deduped by text similarity"
              title="Unverified unique authors — deduped by text similarity"
              className="size-1.5 shrink-0 rounded-full bg-warning-solid"
            />
          )}
          {ws.syncError && (
            <Badge tone="danger" dot title={ws.syncError}>
              Sync failed
            </Badge>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setIngestOpen(true)}
            disabled={addFeedbackBlocked}
            className="min-h-8 min-w-8 sm:min-h-0 sm:min-w-0"
            title={isDemo ? 'Pre-indexed demo — inspect how ingestion works' : addFeedbackBlocked ? 'Index at least one repository first.' : 'Add customer feedback'}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">{isDemo ? 'Pre-Indexed Demo' : 'Add feedback'}</span>
            {!isDemo && ws.pendingCount > 0 && (
              <span className="rounded-full bg-info-bg px-1.5 font-mono text-2xs tabular-nums text-info">
                {ws.pendingCount}
              </span>
            )}
          </Button>
          <Button size="sm" variant="secondary" onClick={ws.openEvidenceDrawer} disabled={!latestRun} className="min-h-8 min-w-8 sm:min-h-0 sm:min-w-0" title="Evidence">
            <ScrollText className="size-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Evidence</span>
            <span className="rounded-full bg-surface-hover px-1.5 font-mono text-2xs tabular-nums text-fg-muted">{ws.effectiveSignals.length}</span>
          </Button>
        </div>
      </header>

      {/* ---- Issues rail + detail ----------------------------------------- */}
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <aside className={cn('w-full shrink-0 overflow-y-auto border-line xl:block xl:w-[340px] xl:border-r', issueId ? 'hidden' : 'block')}>
          <OpportunityQueuePane
            rankedClusters={ws.rankedClusters}
            clusters={ws.clusters}
            activeLens={ws.activeLens}
            onLensChange={ws.setActiveLens}
            selectedClusterId={ws.selectedClusterId}
            onSelectCluster={selectIssue}
            signalsById={ws.signalsById}
            onSelectCitation={ws.openEvidenceForSignal}
            manifest={ws.manifest}
            primaryRepoFullName={primaryRepo}
            onClusterAction={ws.applyClusterAction}
            sinceLastVisit={sinceLastVisit}
            onDismissSinceLastVisit={dismissSinceLastVisit}
            demo={isDemo}
            emptyState={
              <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
                <span className="flex size-10 items-center justify-center rounded-full bg-surface shadow-paper">
                  <Inbox className="size-4 text-fg-subtle" aria-hidden="true" />
                </span>
                {!isDemo && ws.pendingCount > 0 ? (
                  <>
                    <p className="text-[13px] font-medium text-fg">
                      {ws.pendingCount} {ws.pendingCount === 1 ? 'item' : 'items'} waiting to be processed.
                    </p>
                    {processing.mode === 'none' && (
                      <Button variant="primary" onClick={openBYOK}>
                        Set up background processing
                      </Button>
                    )}
                    {canProcess && (
                      <Button variant={processing.mode === 'none' ? 'ghost' : 'secondary'} onClick={() => processNow({})} disabled={feedbackStream.isStreaming}>
                        Process now
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <p className="text-[13px] font-medium text-fg">No issues yet</p>
                    <p className="text-meta text-fg-subtle">Add customer feedback and SignalSpec turns it into prioritized issues.</p>
                    {!isDemo && (
                      <Button variant="secondary" onClick={() => setIngestOpen(true)} disabled={addFeedbackBlocked}>
                        <Upload className="size-3.5" aria-hidden="true" />
                        Add feedback
                      </Button>
                    )}
                  </>
                )}
              </div>
            }
          />
        </aside>

        <main id="workspace-main" className={cn('relative min-h-0 min-w-0 flex-1 flex-col border-t border-line xl:flex xl:overflow-y-auto xl:border-t-0', issueId ? 'flex overflow-y-auto' : 'hidden')}>
          {selectedCluster && <ChapterNav chapters={chapters} backHref={`/projects/${encodeURIComponent(projectId)}`} />}

          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-18 px-5 pb-24 pt-8 lg:px-10">
            {!isDemo && !selectedCluster && (
              <ProjectSetupCard
                projectId={projectId}
                repos={repos}
                hasRun={latestRun !== null}
                background={processing.mode === 'none' ? null : sourceLine(processing.mode, processing.credential)}
                onOpenSettings={openSettings}
                onAddFeedback={() => setIngestOpen(true)}
              />
            )}

            {selectedCluster ? (
              <>
                <SolutionOptionsComparison
                  cluster={selectedCluster}
                  score={selectedScore}
                  primaryRepoFullName={primaryRepo}
                  signalsById={ws.signalsById}
                  onSelectCitation={ws.openEvidenceForSignal}
                  solutionSet={ws.selectedSolutionSet}
                  selectedOptionTier={compiledSpec?.selectedOptionTier ?? null}
                  onSelectOption={(tier) => ws.selectOptionTier(selectedCluster.id, tier)}
                  onGenerate={() => solveCluster(selectedCluster.id)}
                  isGenerating={solving && solveStream.isStreaming}
                  generateDisabledReason={solveBlockedReason}
                  generationRail={
                    solving ? (
                      <SSEProgressRail
                        isStreaming={solveStream.isStreaming}
                        progress={solveStream.progress}
                        completedStages={solveStream.completedStages}
                        error={solveStream.error}
                        onCancel={solveStream.cancelStream}
                        onRetry={() => solveCluster(selectedCluster.id)}
                        onConfigureKey={openBYOK}
                      />
                    ) : null
                  }
                />

                {ws.selectedSolutionSet && compiledSpec && (
                  <section id="chapter-decisions" className="scroll-mt-14">
                    <InteractiveSpecCompiler
                      compiledSpec={compiledSpec}
                      decisionGates={ws.selectedSolutionSet.decisionGates}
                      primaryRepoFullName={primaryRepo}
                      signalsById={ws.signalsById}
                      onSelectCitation={ws.openEvidenceForSignal}
                      onSetGateChoice={(gateId, choice) => ws.setGateChoice(selectedCluster.id, gateId, choice)}
                    />
                  </section>
                )}

                {ws.selectedSolutionSet && compiledSpec && (
                  <section id="chapter-ship" className="flex scroll-mt-14 flex-col gap-4">
                    <h2 className="font-display text-display-sm font-medium text-fg">Ship</h2>
                    <DualHandoffPanel
                      workspaceId={workspace.id}
                      repoFullName={primaryRepo}
                      repoSource={workspace.repoSource}
                      cluster={selectedCluster}
                      compiledSpec={compiledSpec}
                    />
                  </section>
                )}
              </>
            ) : issueId ? (
              <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
                <p className="text-[13px] text-fg-muted">This issue changed after new feedback was added.</p>
                <Link href={`/projects/${encodeURIComponent(projectId)}`} className={buttonClasses('secondary', 'md')}>
                  Back to issues
                </Link>
              </div>
            ) : ws.rankedClusters.length > 0 ? (
              <div className="flex min-h-[40vh] flex-col items-center justify-center gap-2 text-center">
                <p className="text-[13px] text-fg-muted">Select an issue to solve it.</p>
                <p className="text-meta text-fg-subtle">Press 1 / 2 / 3 to re-rank issues by strategy lens.</p>
              </div>
            ) : (
              latestRun && (
                <div className="flex min-h-[40vh] flex-col items-center justify-center">
                  <p className="text-[13px] text-fg-muted">Nothing to solve yet.</p>
                </div>
              )
            )}
          </div>
        </main>
      </div>

      {/* ---- Path A replay toast (never modal: lens shortcuts stay live) ---- */}
      {showDemoReplay && (
        <div className="fixed bottom-5 left-5 z-40 w-[calc(100vw-2.5rem)] animate-toast-in rounded-paper bg-surface p-4 shadow-overlay sm:w-[360px] lg:left-[280px] xl:left-[284px]">
          <p className="mb-3 text-meta font-medium text-fg-subtle">Replaying the pipeline</p>
          <SSEProgressRail demoReplay onDemoReplayComplete={() => setShowDemoReplay(false)} />
        </div>
      )}

      {/* ---- Feedback run summary toast (never modal: lens shortcuts stay live) ---- */}
      {runToast && !showDemoReplay && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-5 z-40 flex w-[calc(100vw-2.5rem)] animate-toast-in items-start justify-between gap-3 rounded-paper bg-surface px-4 py-3 text-meta text-fg shadow-overlay sm:w-[400px] lg:left-[280px] xl:left-[284px]"
        >
          <span className="tabular-nums text-fg-muted">{runToast}</span>
          <button
            type="button"
            onClick={() => setRunToast(null)}
            aria-label="Dismiss notification"
            className="focus-ring -mr-1.5 -mt-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* ---- Overlays ------------------------------------------------------ */}
      <FeedbackIngestionPanel
        open={ingestOpen}
        onClose={() => setIngestOpen(false)}
        workspaceId={projectId}
        inbox={feedbackInbox}
        readOnly={isDemo}
        repoIndexed={indexedCount > 0}
        pendingRepos={notIndexed}
        pendingCount={ws.pendingCount}
        storedCount={ws.storedCount}
        retentionDays={ws.retentionDays}
        hasCredentials={canProcess}
        isStreaming={feedbackStream.isStreaming}
        rebuilding={ws.background?.state === 'rebuilding' || (feedbackStream.isStreaming && activityKind === 'rebuild')}
        statusLine={
          ws.background && (
            <BackgroundStatus
              variant="inline"
              background={ws.background}
              pendingCount={ws.pendingCount}
              mode={processing.mode}
              credential={processing.credential}
              demo={isDemo}
              activity={feedbackStream.isStreaming ? activityKind : null}
              canProcess={canProcess}
              onProcessNow={() => processNow({})}
              onSetUp={(tab) => openBYOK(tab ? { provider: tab } : undefined)}
            />
          )
        }
        progressRail={feedbackRail}
        onAdd={addToProject}
        onProcess={processNow}
        onRebuild={rebuildIssues}
        onConfigureKey={openBYOK}
      />
      {projects && (
        <RepoGraphDrawer open={graphTarget !== null} onClose={projects.closeRepoGraph} repoGraph={graphTarget ? (findByRepo(ws.repoGraphs, graphTarget.repoFullName) ?? null) : null} />
      )}
      <EvidenceDrawer
        open={ws.isEvidenceDrawerOpen}
        onClose={ws.closeEvidenceDrawer}
        latestRun={latestRun}
        signals={ws.effectiveSignals}
        highlightedSignalId={ws.highlightedSignalId}
        onSelectSignal={(signalId) => {
          if (signalId) ws.openEvidenceForSignal(signalId);
        }}
        activeCluster={selectedCluster}
        repoGraphs={ws.repoGraphs}
        primaryRepoFullName={primaryRepo}
        onUpdateSignalOverride={ws.updateSignalOverride}
      />
    </div>
  );
}
