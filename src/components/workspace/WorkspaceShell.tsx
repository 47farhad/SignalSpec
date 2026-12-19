'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Inbox,
  LoaderCircle,
  MoreHorizontal,
  RefreshCw,
  ScrollText,
  Settings,
  Upload,
  X,
} from 'lucide-react';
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
import { useProcessingMode } from '@/hooks/useAccountKey';
import { useBillingStatus, notifyBillingChanged } from '@/hooks/useBillingStatus';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { useFeedbackInbox } from '@/hooks/useFeedbackInbox';
import { useSSEStream } from '@/hooks/useSSEStream';
import { repoStatus, useProjects } from '@/hooks/useProjects';
import { useWorkspaceState } from '@/hooks/useWorkspaceState';
import { Badge, Button, Card, buttonClasses, cn } from '@/components/ui';
import { CreditMeter } from '@/components/billing/CreditMeter';
import { openUpgrade, paymentRequiredDetail } from '@/components/billing/openUpgrade';
import { RepoGraphDrawer } from '@/components/modals/RepoGraphDrawer';
import { EvidenceDrawer } from '@/components/evidence/EvidenceDrawer';
import { DualHandoffPanel } from '@/components/handoff/DualHandoffPanel';
import { AhaSummary } from '@/components/onboarding/AhaSummary';
import { ConnectRepoDialog } from '@/components/onboarding/ConnectRepoDialog';
import { DemoTour } from '@/components/onboarding/DemoTour';
import { FirstRunProgress } from '@/components/onboarding/FirstRunProgress';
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

type IssueStep = 'issue' | 'approach' | 'decisions' | 'ship';
type Chapter = { id: IssueStep; label: string; done: boolean; locked: boolean };

function parseIssueStep(value: string | null): IssueStep {
  if (value === 'approach' || value === 'decisions' || value === 'ship') return value;
  return 'issue';
}

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** Slim top bar on an issue: back link, Issue X of N, prev/next buttons, and 4 step tab buttons. */
function ChapterNav({
  chapters,
  current,
  onSelectStep,
  backHref,
  issueIndex,
  issueTotal,
  onPrevIssue,
  onNextIssue,
}: {
  chapters: Chapter[];
  current: IssueStep;
  onSelectStep: (step: IssueStep) => void;
  backHref: string;
  issueIndex: number;
  issueTotal: number;
  onPrevIssue: () => void;
  onNextIssue: () => void;
}) {
  return (
    <div className="sticky top-0 z-20 shrink-0 border-b border-line bg-canvas/90 backdrop-blur-sm">
      <div className="mx-auto flex h-11 w-full max-w-[1040px] items-center justify-between gap-2 px-5 lg:px-10">
        <div className="flex min-w-0 items-center gap-2">
          <Link href={backHref} className="focus-ring inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-hover hover:text-fg">
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            All issues
          </Link>
          {issueTotal > 0 && issueIndex >= 0 && (
            <div className="flex shrink-0 items-center gap-1 text-meta text-fg-subtle">
              <span className="font-mono tabular-nums">
                Issue {issueIndex + 1} of {issueTotal}
              </span>
              <button
                type="button"
                aria-label="Previous issue"
                disabled={issueIndex <= 0}
                onClick={onPrevIssue}
                className="focus-ring inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Next issue"
                disabled={issueIndex >= issueTotal - 1}
                onClick={onNextIssue}
                className="focus-ring inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <nav aria-label="Project steps" className="flex items-center gap-1">
          {chapters.map((chapter, i) => {
            const active = chapter.id === current && !chapter.locked;
            return (
              <button
                key={chapter.id}
                type="button"
                aria-label={chapter.label}
                aria-current={active ? 'step' : undefined}
                disabled={chapter.locked}
                onClick={() => onSelectStep(chapter.id)}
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
                <span className="hidden min-[540px]:inline">{chapter.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

/** Project main area: issues rail + four-chapter issue detail. Mounted once per project by `/projects/[projectId]/layout.tsx`. */
export function WorkspaceShell({ projectId, initialData }: WorkspaceShellProps) {
  const router = useRouter();
  const { issueId } = useParams<{ issueId?: string }>();
  const searchParams = useSearchParams();
  const entryMode = searchParams.get('entry');
  const resumeParam = searchParams.get('resume');
  const unlockedParam = searchParams.get('unlocked');
  const projects = useProjects();
  const auth = projects?.auth;
  const signedOut = auth?.status === 'ready' && !auth.me.authenticated;
  // Everything but the demo loads from the API: anonymous projects authorise by their cookie.
  const canFetchPrivate = projectId !== DEMO_WORKSPACE_ID;
  const ws = useWorkspaceState(projectId, initialData, issueId ?? null, canFetchPrivate);
  const { workspace, latestRun, selectedCluster, compiledSpec, refreshWorkspace, pollBackground, setSignalRun, upsertSolutionSet } = ws;
  const byok = useBYOKKeys();
  const processing = useProcessingMode(canFetchPrivate);
  const billing = useBillingStatus(canFetchPrivate);
  const isPro = billing.status?.plan === 'pro';
  const usingOwnKey = byok.hasActiveKey || byok.hasPasscode || Boolean(processing.credential && !processing.credential.lastError);

  const feedbackStream = useSSEStream();
  const solveStream = useSSEStream();
  const { runStream: runFeedbackStream } = feedbackStream;
  const { runStream: runSolveStream } = solveStream;

  const [showTour, setShowTour] = useState(entryMode === 'demo' && projectId === DEMO_WORKSPACE_ID);
  const [firstRunDone, setFirstRunDone] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const [runToast, setRunToast] = useState<string | null>(null);
  const [activityKind, setActivityKind] = useState<'process' | 'rebuild'>('process');
  const [dismissedSince, setDismissedSince] = useState<string | null>(null);
  const [solvingClusterId, setSolvingClusterId] = useState<string | null>(null);

  useEffect(() => {
    if (!runToast) return;
    const timer = setTimeout(() => setRunToast(null), 6000);
    return () => clearTimeout(timer);
  }, [runToast]);

  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) setMoreOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setMoreOpen(false);
      moreTriggerRef.current?.focus();
    }
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreOpen]);

  const isDemo = workspace?.ownerType === 'demo';
  const feedbackInbox = useFeedbackInbox(projectId, isDemo || !canFetchPrivate);
  const issueHref = useCallback(
    (id: string, step: IssueStep = 'issue') => {
      const params = new URLSearchParams();
      if (entryMode) params.set('entry', entryMode);
      if (step !== 'issue') params.set('step', step);
      const qs = params.toString();
      return `/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`;
    },
    [projectId, entryMode],
  );
  const selectIssue = useCallback((id: string) => router.push(issueHref(id)), [router, issueHref]);
  const selectStep = useCallback(
    (step: IssueStep) => {
      if (issueId) router.push(issueHref(issueId, step));
    },
    [router, issueId, issueHref],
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
        onStageComplete: (stage, payload) => {
          if (stage === 'stage_2') setSignalRun((payload as SignalRunDoc | null) ?? null);
        },
        onComplete: (done) => {
          notifyBillingChanged();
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
      onStageComplete: (stage, payload) => {
        if (stage !== 'rebuild') return;
        const run = (payload as SignalRunDoc | null) ?? null;
        issueCount = run?.clusters.length ?? 0;
        setSignalRun(run);
      },
      onComplete: () => {
        notifyBillingChanged();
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

  const quoteCount = ws.effectiveSignals.filter((s) => s.verified && !s.excluded).length;
  const issueCount = ws.rankedClusters.length;

  /** Out of credits → the upgrade modal (no request); otherwise streams the solve and opens the modal on a 402. */
  const requestSolve = useCallback(
    (clusterId: string) => {
      const resume = `/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(clusterId)}?resume=solve`;
      const stats = issueCount > 0 ? { issues: issueCount, quotes: quoteCount } : undefined;
      if (!usingOwnKey && billing.status?.credits.remaining === 0) {
        openUpgrade({ variant: 'credits', resume, stats });
        return;
      }
      setSolvingClusterId(clusterId);
      const body: SolveClusterRequest = { workspaceId: projectId, clusterId };
      void runSolveStream(`/api/clusters/${encodeURIComponent(clusterId)}/solve`, body, {
        onStageComplete: (stage, payload) => {
          if (stage === 'stage_4') upsertSolutionSet(clusterId, payload as SolutionSetDoc);
        },
        onComplete: notifyBillingChanged,
        onError: (error) => {
          const detail = error.status === 402 ? paymentRequiredDetail({ code: error.code }, resume, stats) : null;
          if (detail) openUpgrade(detail);
          notifyBillingChanged();
        },
      });
    },
    [projectId, usingOwnKey, billing.status, runSolveStream, upsertSolutionSet, issueCount, quoteCount],
  );

  const watchFeedback = () =>
    openUpgrade({
      variant: 'feature',
      feature: 'background',
      resume: `/projects/${encodeURIComponent(projectId)}?resume=watch`,
      stats: issueCount > 0 ? { issues: issueCount, quotes: quoteCount } : undefined,
    });

  // `?resume=` / `?unlocked=` (set by the upgrade flow): pick up where the user left off, once per mount.
  const resumedRef = useRef('');
  useEffect(() => {
    if (!resumeParam && !unlockedParam) return;
    const resumeKey = `${resumeParam ?? ''}|${unlockedParam ?? ''}|${issueId ?? ''}`;
    if (resumedRef.current === resumeKey || ws.status !== 'ready' || billing.loading) return;
    resumedRef.current = resumeKey;
    if (unlockedParam === 'pro') setRunToast('You’re on Pro. 100 specs a month, private repos and feedback watching are on.');
    if (unlockedParam === 'credits') setRunToast('50 specs added.');
    if (resumeParam === 'watch' && isPro) setRunToast(`Watching your feedback. New items are processed every ${BACKGROUND_PROCESS_INTERVAL_MIN} min.`);
    if (resumeParam === 'private-repo') projects?.openSettings(projectId);
    if (resumeParam === 'solve' && selectedCluster && !ws.selectedSolutionSet) requestSolve(selectedCluster.id);
    const params = new URLSearchParams();
    if (entryMode) params.set('entry', entryMode);
    if (resumeParam === 'solve' && issueId) params.set('step', 'approach');
    const qs = params.toString();
    const path = `/projects/${encodeURIComponent(projectId)}${issueId ? `/issues/${encodeURIComponent(issueId)}` : ''}`;
    router.replace(qs ? `${path}?${qs}` : path);
  }, [ws.status, ws.selectedSolutionSet, billing.loading, resumeParam, unlockedParam, isPro, projects, projectId, selectedCluster, requestSolve, router, issueId, entryMode]);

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

  if (ws.status === 'loading' || !workspace) {
    if (ws.status === 'error') {
      if (ws.loadStatus === 401 || (ws.loadStatus === 403 && signedOut)) {
        return (
          <SignInNotice
            title={signedOut ? 'Sign in to open this project' : 'Your GitHub session expired.'}
            returnTo={here}
            oauthConfigured={auth?.status === 'ready' ? auth.me.githubOAuthConfigured : undefined}
          />
        );
      }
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
  const selectedScore = selectedCluster ? (ws.rankedClusters.find((r) => r.clusterId === selectedCluster.id) ?? null) : null;
  const solving = solvingClusterId !== null && solvingClusterId === selectedCluster?.id;
  const hasSpec = Boolean(ws.selectedSolutionSet && compiledSpec);
  const optionChosen = compiledSpec?.selectedOptionTier != null;
  const allGatesResolved =
    optionChosen && compiledSpec?.readiness.resolvedGatesCount === compiledSpec?.readiness.totalGatesCount;
  const chapters: Chapter[] = [
    { id: 'issue', label: 'Issue', done: true, locked: false },
    { id: 'approach', label: 'Approach', done: optionChosen, locked: false },
    { id: 'decisions', label: 'Decisions', done: allGatesResolved, locked: !hasSpec },
    { id: 'ship', label: 'Ship', done: false, locked: !hasSpec },
  ];
  const requestedStep = resumeParam === 'solve' ? 'approach' : parseIssueStep(searchParams.get('step'));
  const activeStep: IssueStep = (requestedStep === 'decisions' || requestedStep === 'ship') && !hasSpec ? 'approach' : requestedStep;
  const issueIndex = selectedCluster ? ws.rankedClusters.findIndex((r) => r.clusterId === selectedCluster.id) : -1;
  const stepIssueByDelta = (delta: 1 | -1) => {
    const target = ws.rankedClusters[issueIndex + delta];
    if (target) selectIssue(target.clusterId);
  };

  // Solving needs every repo the issue touches (and at least one repo overall) to be indexed.
  const unindexedForIssue = selectedCluster
    ? notIndexed.find((repo) => selectedCluster.mappedModules.some((m) => repoKey(splitRepoPath(m, primaryRepo).repoFullName) === repoKey(repo)))
    : undefined;
  const solveBlockedReason =
    indexedCount === 0
      ? repos[0]
        ? `Index ${repos[0].repoFullName} first.`
        : 'Connect a repo first.'
      : unindexedForIssue
        ? `Index ${unindexedForIssue} first.`
        : null;
  const addFeedbackBlocked = !isDemo && repos.length > 0 && indexedCount === 0;
  const firstRun = entryMode === 'try' && !isDemo && latestRun === null && !firstRunDone;
  const isAnon = workspace.ownerType === 'anon';
  const openSettings = () => projects?.openSettings(projectId);
  const graphTarget = projects?.repoGraphTarget?.projectId === projectId ? projects.repoGraphTarget : null;
  const overview = !issueId;
  const repoCountLabel = `${repos.length} ${repos.length === 1 ? 'repo' : 'repos'}`;
  const Name = overview ? 'h1' : 'span';
  const stepFooter = (() => {
    if (!selectedCluster) return null;
    const prevMap: Record<IssueStep, IssueStep | null> = {
      issue: null,
      approach: 'issue',
      decisions: 'approach',
      ship: 'decisions',
    };
    const prev = prevMap[activeStep];
    let next: { step: IssueStep; label: string; disabled: boolean; primary: boolean; reason?: string } | null = null;
    if (activeStep === 'issue') {
      next = { step: 'approach', label: 'Continue to Approach', disabled: false, primary: true };
    } else if (activeStep === 'approach') {
      next = {
        step: 'decisions',
        label: 'Continue to Decisions',
        disabled: !hasSpec || !optionChosen,
        primary: hasSpec && optionChosen,
        reason: !hasSpec ? 'Solve this issue first.' : !optionChosen ? 'Select an option above to continue.' : undefined,
      };
    } else if (activeStep === 'decisions') {
      const remaining = (compiledSpec?.readiness.totalGatesCount ?? 0) - (compiledSpec?.readiness.resolvedGatesCount ?? 0);
      next = {
        step: 'ship',
        label: 'Continue to Ship',
        disabled: !hasSpec,
        primary: allGatesResolved,
        reason:
          !allGatesResolved && remaining > 0
            ? `${remaining} ${remaining === 1 ? 'decision' : 'decisions'} remaining before shipping.`
            : undefined,
      };
    }
    return (
      <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <div>
          {prev && (
            <Button variant="ghost" onClick={() => selectStep(prev)}>
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {next?.reason && <p className="text-meta text-fg-subtle">{next.reason}</p>}
          {next && (
            <Button
              variant={next.primary ? 'primary' : 'secondary'}
              disabled={next.disabled}
              onClick={() => selectStep(next.step)}
            >
              {next.label}
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    );
  })();
  const queuePane = (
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
      initialLimit={5}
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
                <Button variant="primary" onClick={watchFeedback}>
                  Watch my feedback
                </Button>
              )}
              <Button variant={processing.mode === 'none' ? 'ghost' : 'secondary'} onClick={() => processNow({})} disabled={feedbackStream.isStreaming}>
                Process now
              </Button>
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
  );
  const ahaProps = {
    projectId,
    rankedClusters: ws.rankedClusters,
    clusters: ws.clusters,
    signalsById: ws.signalsById,
    quoteCount,
    primaryRepoFullName: primaryRepo,
    hasRepo: repos.length > 0,
    isPro,
    billing: billing.status,
    usingOwnKey,
    onSelectCitation: ws.openEvidenceForSignal,
    onConnectRepo: () => setConnectOpen(true),
    demo: isDemo,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {/* ---- Project header ------------------------------------------------ */}
      <header className="relative z-30 flex h-13 shrink-0 items-center gap-3 border-b border-line bg-canvas/90 px-4 backdrop-blur-sm lg:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/projects"
            className="focus-ring inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[13px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Home</span>
          </Link>
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-line max-sm:hidden" />
          <Name className="truncate text-[13px] font-semibold text-fg" title={workspace.name}>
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
        </div>

        <div className="mx-auto flex min-w-0 items-center gap-2">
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
              canProcess
              onProcessNow={() => processNow({})}
              onSetUp={() => openBYOK()}
              onWatch={watchFeedback}
            >
              {feedbackStream.isStreaming && !ingestOpen && feedbackRail}
            </BackgroundStatus>
          )}
          {ws.syncError && (
            <Badge tone="danger" dot title={ws.syncError}>
              Sync failed
            </Badge>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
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
          <div ref={moreRef} className="relative">
            <Button
              ref={moreTriggerRef}
              size="sm"
              variant="ghost"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
              className="size-8 p-0"
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </Button>
            {moreOpen && (
              <div
                role="menu"
                aria-label="Project menu"
                className="absolute right-0 top-full z-40 mt-1.5 flex w-60 flex-col gap-0.5 rounded-paper bg-surface p-1.5 shadow-overlay"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={!latestRun}
                  onClick={() => {
                    setMoreOpen(false);
                    ws.openEvidenceDrawer();
                  }}
                  className="focus-ring flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ScrollText className="size-3.5 text-fg-subtle" aria-hidden="true" />
                  <span>Evidence</span>
                  <span className="ml-auto font-mono text-2xs tabular-nums text-fg-subtle">({ws.effectiveSignals.length})</span>
                </button>
                {!isDemo && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      openSettings();
                    }}
                    className="focus-ring flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-fg transition-colors hover:bg-surface-hover"
                  >
                    <Settings className="size-3.5 text-fg-subtle" aria-hidden="true" />
                    <span>Project settings</span>
                  </button>
                )}
                {!isDemo && (
                  <div className="my-1 border-t border-line px-2.5 pt-2 pb-1">
                    <CreditMeter status={billing.status} usingOwnKey={usingOwnKey} />
                  </div>
                )}
                {isAnon && (
                  <a
                    role="menuitem"
                    href={`/api/auth/github/login?returnTo=${encodeURIComponent(here)}`}
                    title="Projects you start without signing in are kept for 24 hours."
                    onClick={() => setMoreOpen(false)}
                    className="focus-ring flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[13px] font-medium text-info transition-colors hover:bg-info-bg"
                  >
                    Save this project
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* ---- Main: single-column overview OR step-by-step issue view ------ */}
      <main id="workspace-main" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {selectedCluster && (
          <ChapterNav
            chapters={chapters}
            current={activeStep}
            onSelectStep={selectStep}
            backHref={`/projects/${encodeURIComponent(projectId)}`}
            issueIndex={issueIndex}
            issueTotal={ws.rankedClusters.length}
            onPrevIssue={() => stepIssueByDelta(-1)}
            onNextIssue={() => stepIssueByDelta(1)}
          />
        )}

        <div
          className={cn(
            'mx-auto flex w-full flex-col px-5 pb-24 pt-8 lg:px-10',
            selectedCluster ? 'max-w-[920px]' : 'max-w-[760px] gap-8',
          )}
        >
          {firstRun && (
            <FirstRunProgress
              projectId={projectId}
              repos={repos}
              onDone={() => {
                setFirstRunDone(true);
                void refreshWorkspace();
              }}
            />
          )}

          {!isDemo && !selectedCluster && !firstRun && (
            <ProjectSetupCard
              projectId={projectId}
              repos={repos}
              hasRun={latestRun !== null}
              background={processing.mode === 'none' ? null : sourceLine(processing.mode, processing.credential)}
              onOpenSettings={openSettings}
              onAddFeedback={() => setIngestOpen(true)}
            />
          )}

          {firstRun ? null : selectedCluster ? (
            <>
              {!isDemo && repos.length === 0 && (
                <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 p-5">
                  <p className="text-[13px] font-medium text-fg">Connect a repo to write this spec.</p>
                  <Button variant="primary" onClick={() => setConnectOpen(true)}>
                    Connect a repo
                  </Button>
                </Card>
              )}

              {(activeStep === 'issue' || activeStep === 'approach') && (
                <SolutionOptionsComparison
                  view={activeStep}
                  cluster={selectedCluster}
                  score={selectedScore}
                  primaryRepoFullName={primaryRepo}
                  signalsById={ws.signalsById}
                  onSelectCitation={ws.openEvidenceForSignal}
                  solutionSet={ws.selectedSolutionSet}
                  selectedOptionTier={compiledSpec?.selectedOptionTier ?? null}
                  onSelectOption={(tier) => ws.selectOptionTier(selectedCluster.id, tier)}
                  onGenerate={() => requestSolve(selectedCluster.id)}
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
                        onRetry={() => requestSolve(selectedCluster.id)}
                        onConfigureKey={openBYOK}
                        onUpgrade={() =>
                          openUpgrade({
                            variant: 'credits',
                            resume: `/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(selectedCluster.id)}?resume=solve`,
                            stats: issueCount > 0 ? { issues: issueCount, quotes: quoteCount } : undefined,
                          })
                        }
                      />
                    ) : null
                  }
                />
              )}

              {activeStep === 'decisions' && ws.selectedSolutionSet && compiledSpec && (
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

              {activeStep === 'ship' && ws.selectedSolutionSet && compiledSpec && (
                <section id="chapter-ship" className="flex scroll-mt-14 flex-col gap-4">
                  <h2 className="font-display text-display-sm font-medium text-fg">Ship</h2>
                  <DualHandoffPanel
                    workspaceId={workspace.id}
                    repoFullName={primaryRepo}
                    repoSource={workspace.repoSource}
                    cluster={selectedCluster}
                    compiledSpec={compiledSpec}
                    locked={!isPro}
                  />
                </section>
              )}

              {stepFooter}
            </>
          ) : issueId ? (
            <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
              <p className="text-[13px] text-fg-muted">This issue changed after new feedback was added.</p>
              <Link href={`/projects/${encodeURIComponent(projectId)}`} className={buttonClasses('secondary', 'md')}>
                Back to issues
              </Link>
            </div>
          ) : (
            <>
              {ws.rankedClusters.length > 0 && <AhaSummary {...ahaProps} variant="start-here" />}
              {queuePane}
            </>
          )}
        </div>
      </main>

      {/* ---- Demo coach marks (never modal: lens shortcuts stay live) ---- */}
      {showTour && isDemo && ws.rankedClusters[0] && (
        <DemoTour
          topClusterId={ws.rankedClusters[0].clusterId}
          issueCount={issueCount}
          quoteCount={quoteCount}
          onSelectRecommended={() => ws.selectOptionTier(ws.rankedClusters[0].clusterId, 'A')}
          onClose={() => setShowTour(false)}
        />
      )}

      {/* ---- Feedback run summary toast (never modal: lens shortcuts stay live) ---- */}
      {runToast && (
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
        repoIndexed={repos.length === 0 || indexedCount > 0}
        pendingRepos={notIndexed}
        pendingCount={ws.pendingCount}
        storedCount={ws.storedCount}
        retentionDays={ws.retentionDays}
        hasCredentials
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
              canProcess
              onProcessNow={() => processNow({})}
              onSetUp={() => openBYOK()}
              onWatch={watchFeedback}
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
        stats={{ signals: quoteCount, accounts: ws.dedupResult.uniqueAccountCount }}
        onUpdateSignalOverride={ws.updateSignalOverride}
      />
      <ConnectRepoDialog open={connectOpen} onClose={() => setConnectOpen(false)} projectId={projectId} />
    </div>
  );
}
