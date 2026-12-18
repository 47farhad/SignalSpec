'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Check, GitBranch, Inbox, LoaderCircle, RefreshCw, ScrollText, Upload } from 'lucide-react';
import type { HydratedWorkspacePayload, RunSignalsRequest, SignalRunDoc, SolutionSetDoc, SolveClusterRequest } from '@/types/signalspec';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { useFeedbackInbox } from '@/hooks/useFeedbackInbox';
import { useSSEStream } from '@/hooks/useSSEStream';
import { repoStatus, useProjects } from '@/hooks/useProjects';
import { useWorkspaceState } from '@/hooks/useWorkspaceState';
import { Badge, Button, buttonClasses, cn } from '@/components/ui';
import { RepoGraphDrawer } from '@/components/modals/RepoGraphDrawer';
import { EvidenceDrawer } from '@/components/evidence/EvidenceDrawer';
import { DualHandoffPanel } from '@/components/handoff/DualHandoffPanel';
import { ProjectNotice, SignInNotice } from '@/components/projects/ProjectOnboarding';
import { ProjectSetupCard } from '@/components/projects/ProjectSetupCard';
import { splitRepoPath } from '@/components/projects/RepoChip';
import { SSEProgressRail } from './SSEProgressRail';
import { FeedbackIngestionPanel, type FeedbackSubmission } from './FeedbackIngestionPanel';
import { OpportunityQueuePane } from './OpportunityQueuePane';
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
  const ws = useWorkspaceState(projectId, initialData, issueId ?? null);
  const { workspace, latestRun, selectedCluster, compiledSpec, refreshWorkspace, setSignalRun, upsertSolutionSet } = ws;
  const byok = useBYOKKeys();
  const hasCredentials = byok.hasActiveKey || byok.hasPasscode;

  const feedbackStream = useSSEStream();
  const solveStream = useSSEStream();
  const { runStream: runFeedbackStream } = feedbackStream;
  const { runStream: runSolveStream } = solveStream;

  const [showDemoReplay, setShowDemoReplay] = useState(entryMode === 'demo' && projectId === DEMO_WORKSPACE_ID);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [solvingClusterId, setSolvingClusterId] = useState<string | null>(null);

  const isDemo = workspace?.ownerType === 'demo';
  const feedbackInbox = useFeedbackInbox(projectId, isDemo);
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

  // Moving between issues moves focus to the new issue's title.
  const focusedIssueRef = useRef(issueId);
  useEffect(() => {
    if (focusedIssueRef.current === issueId) return;
    focusedIssueRef.current = issueId;
    document.getElementById('issue-title')?.focus();
  }, [issueId, selectedCluster]);

  // `j` / `k` step through issues in the active lens's rank order.
  const stepRef = useRef<(delta: 1 | -1) => void>(() => undefined);
  useEffect(() => {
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
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ---- Stages 1–2 · Feedback run -----------------------------------------

  const lastSubmissionRef = useRef<FeedbackSubmission | null>(null);
  const runFeedback = useCallback(
    (submission: FeedbackSubmission) => {
      lastSubmissionRef.current = submission;
      const inboxItemIds = 'inboxItemIds' in submission ? submission.inboxItemIds : undefined;
      const body: RunSignalsRequest =
        'rawText' in submission
          ? { workspaceId: projectId, rawText: submission.rawText }
          : { workspaceId: projectId, rows: submission.rows };
      let receivedRun = false;
      void runFeedbackStream('/api/signals/run', body, {
        onStageComplete: (stage, payload) => {
          if (stage !== 'stage_2') return;
          receivedRun = true;
          const runDoc = payload as SignalRunDoc;
          setSignalRun(runDoc);
          if (inboxItemIds && inboxItemIds.length > 0) {
            void feedbackInbox.markConsumed(inboxItemIds, runDoc.id);
          }
        },
        onComplete: () => {
          if (!receivedRun) void refreshWorkspace();
          setIngestOpen(false);
        },
      });
    },
    [projectId, runFeedbackStream, setSignalRun, refreshWorkspace, feedbackInbox],
  );

  // ---- Stage 4 · On-demand issue solve -----------------------------------

  const solveCluster = useCallback(
    (clusterId: string) => {
      setSolvingClusterId(clusterId);
      const body: SolveClusterRequest = { workspaceId: projectId, clusterId };
      void runSolveStream(`/api/clusters/${encodeURIComponent(clusterId)}/solve`, body, {
        onStageComplete: (stage, payload) => {
          if (stage === 'stage_4') upsertSolutionSet(clusterId, payload as SolutionSetDoc);
        },
      });
    },
    [projectId, runSolveStream, upsertSolutionSet],
  );

  const openBYOK = byok.openBYOKModal;

  // ---- Gates, loading, errors --------------------------------------------

  const here = typeof window === 'undefined' ? `/projects/${projectId}` : window.location.pathname;
  const auth = projects?.auth;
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
    ? notIndexed.find((repo) => selectedCluster.mappedModules.some((m) => splitRepoPath(m, primaryRepo).repoFullName === repo))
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
            title={isDemo ? 'Pre-indexed demo — inspect how ingestion works' : addFeedbackBlocked ? 'Index at least one repository first.' : 'Add customer feedback'}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">{isDemo ? 'Pre-Indexed Demo' : 'Add feedback'}</span>
            {!isDemo && feedbackInbox.unreadCount > 0 && (
              <span className="rounded-full bg-info-bg px-1.5 font-mono text-2xs tabular-nums text-info">
                {feedbackInbox.unreadCount}
              </span>
            )}
          </Button>
          <Button size="sm" variant="secondary" onClick={ws.openEvidenceDrawer} disabled={!latestRun} title="Evidence">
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
            emptyState={
              <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
                <span className="flex size-10 items-center justify-center rounded-full bg-surface shadow-paper">
                  <Inbox className="size-4 text-fg-subtle" aria-hidden="true" />
                </span>
                <p className="text-[13px] font-medium text-fg">No issues yet</p>
                <p className="text-meta text-fg-subtle">Add customer feedback and SignalSpec turns it into prioritized issues.</p>
                {!isDemo && (
                  <Button variant="secondary" onClick={() => setIngestOpen(true)} disabled={addFeedbackBlocked}>
                    <Upload className="size-3.5" aria-hidden="true" />
                    Add feedback
                  </Button>
                )}
              </div>
            }
          />
        </aside>

        <main id="workspace-main" className={cn('relative min-h-0 min-w-0 flex-1 flex-col border-t border-line xl:flex xl:overflow-y-auto xl:border-t-0', issueId ? 'flex overflow-y-auto' : 'hidden')}>
          {selectedCluster && <ChapterNav chapters={chapters} backHref={`/projects/${encodeURIComponent(projectId)}`} />}

          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-18 px-5 pb-24 pt-8 lg:px-10">
            {!isDemo && !selectedCluster && (
              <ProjectSetupCard projectId={projectId} repos={repos} hasRun={latestRun !== null} onOpenSettings={openSettings} onAddFeedback={() => setIngestOpen(true)} />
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

      {/* ---- Overlays ------------------------------------------------------ */}
      <FeedbackIngestionPanel
        open={ingestOpen}
        onClose={() => setIngestOpen(false)}
        workspaceId={projectId}
        inbox={feedbackInbox}
        readOnly={isDemo}
        repoIndexed={indexedCount > 0}
        pendingRepos={notIndexed}
        hasCredentials={hasCredentials}
        isStreaming={feedbackStream.isStreaming}
        progressRail={
          <SSEProgressRail
            isStreaming={feedbackStream.isStreaming}
            progress={feedbackStream.progress}
            completedStages={feedbackStream.completedStages}
            error={feedbackStream.error}
            onCancel={feedbackStream.cancelStream}
            onRetry={() => lastSubmissionRef.current && runFeedback(lastSubmissionRef.current)}
            onConfigureKey={openBYOK}
          />
        }
        onSubmit={runFeedback}
        onConfigureKey={openBYOK}
      />
      {projects && (
        <RepoGraphDrawer open={graphTarget !== null} onClose={projects.closeRepoGraph} repoGraph={graphTarget ? (ws.repoGraphs[graphTarget.repoFullName] ?? null) : null} />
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
        repoGraph={ws.repoGraph}
        onUpdateSignalOverride={ws.updateSignalOverride}
      />
    </div>
  );
}
