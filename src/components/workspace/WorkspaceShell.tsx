'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Database,
  GitCommitHorizontal,
  Inbox,
  KeyRound,
  LoaderCircle,
  RefreshCw,
  ScrollText,
  TriangleAlert,
  Upload,
  Users,
} from 'lucide-react';
import type {
  HydratedWorkspacePayload,
  IndexRepoRequest,
  RepoGraph,
  RunSignalsRequest,
  SignalRunDoc,
  SolutionSetDoc,
  SolveClusterRequest,
  WorkspaceDoc,
} from '@/types/signalspec';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { useSSEStream } from '@/hooks/useSSEStream';
import { useWorkspaceState } from '@/hooks/useWorkspaceState';
import { Badge, Button, Card, MonoText, buttonClasses, cn } from '@/components/ui';
import { RepoGraphDrawer } from '@/components/modals/RepoGraphDrawer';
import { EvidenceDrawer } from '@/components/evidence/EvidenceDrawer';
import { DualHandoffPanel } from '@/components/handoff/DualHandoffPanel';
import { SSEProgressRail } from './SSEProgressRail';
import { FeedbackIngestionPanel, type FeedbackSubmission } from './FeedbackIngestionPanel';
import { OpportunityQueuePane } from './OpportunityQueuePane';
import { SolutionOptionsComparison } from './SolutionOptionsComparison';
import { InteractiveSpecCompiler } from './InteractiveSpecCompiler';

export interface WorkspaceShellProps {
  workspaceId: string;
  initialData?: HydratedWorkspacePayload;
  /** `demo` plays the 2.5s Path A pipeline replay on `demo-dub`. */
  entryMode?: string;
  /** `index` auto-starts Stage 0 once when a BYOK key or passcode is present. */
  autorunMode?: string;
}

function sourceBadge(workspace: WorkspaceDoc): { label: string; tone: 'info' | 'neutral' } {
  if (workspace.ownerType === 'demo') return { label: 'DEMO', tone: 'info' };
  if (workspace.repoSource === 'oauth') return { label: 'PRIVATE OAUTH', tone: 'neutral' };
  if (workspace.repoSource === 'local') return { label: 'LOCAL', tone: 'neutral' };
  return { label: workspace.ownerType === 'anon' ? 'PUBLIC 24H' : 'PUBLIC', tone: 'neutral' };
}

function formatTokens(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

function SignalSpecMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 text-fg" aria-hidden="true">
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <path d="M4.5 10.5h2l1.5-5 1.5 5h2" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function WorkspaceShell({ workspaceId, initialData, entryMode, autorunMode }: WorkspaceShellProps) {
  const ws = useWorkspaceState(workspaceId, initialData);
  const { workspace, repoGraph, latestRun, selectedCluster, compiledSpec, refreshWorkspace, setRepoGraph, setSignalRun, upsertSolutionSet } = ws;
  const byok = useBYOKKeys();
  const hasCredentials = byok.hasActiveKey || byok.hasPasscode;

  const indexStream = useSSEStream();
  const feedbackStream = useSSEStream();
  const solveStream = useSSEStream();
  const { runStream: runIndexStream } = indexStream;
  const { runStream: runFeedbackStream } = feedbackStream;
  const { runStream: runSolveStream } = solveStream;

  const [showDemoReplay, setShowDemoReplay] = useState(entryMode === 'demo' && workspaceId === DEMO_WORKSPACE_ID);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [repoGraphOpen, setRepoGraphOpen] = useState(false);
  const [solvingClusterId, setSolvingClusterId] = useState<string | null>(null);

  const isDemo = workspace?.ownerType === 'demo';

  // ---- Stage 0 · Repo index ----------------------------------------------

  const startIndex = useCallback(() => {
    if (!workspace) return;
    const body: IndexRepoRequest = {
      workspaceId,
      repoSource: workspace.repoSource,
      repoFullName: workspace.repoFullName,
    };
    void runIndexStream('/api/repos/index', body, {
      onStageComplete: (stage, payload) => {
        if (stage === 'stage_0') setRepoGraph(payload as RepoGraph);
      },
      onComplete: () => void refreshWorkspace(),
    });
  }, [workspace, workspaceId, runIndexStream, setRepoGraph, refreshWorkspace]);

  const autorunRef = useRef(false);
  useEffect(() => {
    if (autorunRef.current || autorunMode !== 'index' || ws.status !== 'ready') return;
    if (!workspace || isDemo || repoGraph || !hasCredentials) return;
    autorunRef.current = true;
    startIndex();
  }, [autorunMode, ws.status, workspace, isDemo, repoGraph, hasCredentials, startIndex]);

  // ---- Stages 1–2 · Feedback run -----------------------------------------

  const lastSubmissionRef = useRef<FeedbackSubmission | null>(null);
  const runFeedback = useCallback(
    (submission: FeedbackSubmission) => {
      lastSubmissionRef.current = submission;
      const body: RunSignalsRequest = { workspaceId, ...submission };
      let receivedRun = false;
      void runFeedbackStream('/api/signals/run', body, {
        onStageComplete: (stage, payload) => {
          if (stage !== 'stage_2') return;
          receivedRun = true;
          setSignalRun(payload as SignalRunDoc);
        },
        onComplete: () => {
          if (!receivedRun) void refreshWorkspace();
          setIngestOpen(false);
        },
      });
    },
    [workspaceId, runFeedbackStream, setSignalRun, refreshWorkspace],
  );

  // ---- Stage 4 · On-demand cluster solve ---------------------------------

  const solveCluster = useCallback(
    (clusterId: string) => {
      setSolvingClusterId(clusterId);
      const body: SolveClusterRequest = { workspaceId, clusterId };
      void runSolveStream(`/api/clusters/${encodeURIComponent(clusterId)}/solve`, body, {
        onStageComplete: (stage, payload) => {
          if (stage === 'stage_4') upsertSolutionSet(clusterId, payload as SolutionSetDoc);
        },
      });
    },
    [workspaceId, runSolveStream, upsertSolutionSet],
  );

  const openBYOK = byok.openBYOKModal;

  // ---- Loading / error ---------------------------------------------------

  if (ws.status === 'loading' || !workspace) {
    if (ws.status === 'error') {
      return (
        <div className="flex min-h-screen items-center justify-center px-6">
          <Card className="w-full max-w-md p-6">
            <div className="flex items-center gap-2">
              <TriangleAlert className="size-4 text-amber-300" aria-hidden="true" />
              <h1 className="text-sm font-semibold text-fg">Workspace unavailable</h1>
              <MonoText tone="subtle" truncate className="ml-auto min-w-0 text-2xs" title={workspaceId}>
                {workspaceId}
              </MonoText>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">{ws.loadError}</p>
            <p className="mt-1 text-xs leading-relaxed text-fg-subtle">
              Anonymous public workspaces expire after 24 hours. Re-index the repo from the home page, or explore the
              pre-indexed demo.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void refreshWorkspace()}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Retry
              </Button>
              {workspaceId !== DEMO_WORKSPACE_ID && (
                <Link href={`/workspace/${DEMO_WORKSPACE_ID}?entry=demo`} className={buttonClasses('secondary', 'sm')}>
                  Open dubinc/dub demo
                </Link>
              )}
              <Link href="/" className={buttonClasses('ghost', 'sm')}>
                Back to home
              </Link>
            </div>
          </Card>
        </div>
      );
    }
    return (
      <div className="flex min-h-screen items-center justify-center gap-2 text-xs text-fg-subtle" role="status">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        Hydrating workspace…
      </div>
    );
  }

  const source = sourceBadge(workspace);
  const activeSignalCount = ws.effectiveSignals.filter((s) => s.verified && !s.excluded).length;
  const selectedScore = selectedCluster ? (ws.rankedClusters.find((r) => r.clusterId === selectedCluster.id) ?? null) : null;
  const solving = solvingClusterId !== null && solvingClusterId === selectedCluster?.id;
  const indexActive = indexStream.isStreaming || indexStream.error !== null;

  return (
    <div className="flex min-h-screen flex-col lg:h-screen lg:min-h-0">
      {/* ---- Command header ------------------------------------------------ */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-canvas px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Link href="/" aria-label="Back to home" className="focus-ring -ml-1 rounded-md p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg">
            <ArrowLeft className="size-3.5" aria-hidden="true" />
          </Link>
          <SignalSpecMark />
          <span className="text-line-strong" aria-hidden="true">/</span>
          <MonoText className="truncate text-[13px]" title={workspace.repoFullName}>
            {workspace.repoFullName}
          </MonoText>
          <Badge mono tone={source.tone}>
            {source.label}
          </Badge>
          <button
            type="button"
            onClick={() => setRepoGraphOpen(true)}
            className="focus-ring inline-flex h-6 items-center gap-1.5 rounded-md border border-line px-1.5 text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
            title="Open RepoGraph"
          >
            <GitCommitHorizontal className="size-3.5" aria-hidden="true" />
            {repoGraph ? (
              <>
                <MonoText tone="muted">{repoGraph.commitSha.slice(0, 7)}</MonoText>
                <span className="font-mono text-2xs tabular-nums text-fg-subtle">{formatTokens(repoGraph.tokenCount)} tok</span>
              </>
            ) : (
              <span className="text-2xs">Not indexed</span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          {latestRun && (
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line px-2 text-2xs text-fg-muted">
              <Users className="size-3" aria-hidden="true" />
              <span className="font-mono tabular-nums text-fg">{activeSignalCount}</span> signals
              <span className="text-fg-subtle">·</span>
              <span className="font-mono tabular-nums text-fg">{ws.dedupResult.uniqueAccountCount}</span> accounts
            </span>
          )}
          {latestRun && !ws.dedupResult.authorDedupVerified && (
            <Badge tone="warning" title="No author metadata — near-duplicates collapsed by token-Jaccard similarity.">
              Unverified unique authors — deduped by text similarity
            </Badge>
          )}
          {ws.syncError && (
            <Badge tone="danger" title={ws.syncError}>
              Sync failed
            </Badge>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setIngestOpen(true)}
            title={isDemo ? 'Pre-indexed demo — inspect how ingestion works' : 'Run Stages 1–2 on raw feedback'}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            {isDemo ? 'Pre-Indexed Demo' : 'Ingest Feedback'}
          </Button>
          <Button size="sm" variant="secondary" onClick={ws.openEvidenceDrawer} disabled={!latestRun}>
            <ScrollText className="size-3.5" aria-hidden="true" />
            Evidence Transcript
            <span className="rounded bg-white/[0.06] px-1 font-mono text-2xs tabular-nums text-fg-muted">{ws.effectiveSignals.length}</span>
          </Button>
          <button
            type="button"
            onClick={openBYOK}
            className="focus-ring inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2 text-xs text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
          >
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', hasCredentials ? 'bg-emerald-400' : 'bg-amber-400')}
            />
            <KeyRound className="size-3.5" aria-hidden="true" />
            {byok.hasActiveKey ? (
              <span className="font-mono text-2xs">{byok.settings?.provider}</span>
            ) : byok.hasPasscode ? (
              'Passcode'
            ) : (
              'Add BYOK Key'
            )}
          </button>
        </div>
      </header>

      {/* ---- Pipeline bands ------------------------------------------------ */}
      {showDemoReplay && (
        <div className="shrink-0 border-b border-line px-4 py-3">
          <SSEProgressRail demoReplay onDemoReplayComplete={() => setShowDemoReplay(false)} className="mx-auto max-w-2xl" />
        </div>
      )}

      {!repoGraph && !isDemo && (
        <div className="shrink-0 border-b border-line px-4 py-3">
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            {!indexActive && (
              <Card className="flex flex-wrap items-center gap-3 p-4">
                <Database className="size-4 text-fg-subtle" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-fg">Stage 0 · Index repository</p>
                  <p className="mt-0.5 text-xs text-fg-muted">
                    Build the zero-clone RepoGraph for <MonoText tone="muted">{workspace.repoFullName}</MonoText> — the ground truth for E0, path
                    verification and solution options.
                  </p>
                </div>
                {hasCredentials ? (
                  <Button size="sm" variant="primary" onClick={startIndex}>
                    Index Repository
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" onClick={openBYOK}>
                    Configure BYOK Key
                  </Button>
                )}
              </Card>
            )}
            <SSEProgressRail
              isStreaming={indexStream.isStreaming}
              progress={indexStream.progress}
              completedStages={indexStream.completedStages}
              error={indexStream.error}
              onCancel={indexStream.cancelStream}
              onRetry={startIndex}
              onConfigureKey={openBYOK}
            />
          </div>
        </div>
      )}

      {/* ---- Split workspace ---------------------------------------------- */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="w-full shrink-0 border-line lg:w-[400px] lg:overflow-y-auto lg:border-r xl:w-[440px]">
          <OpportunityQueuePane
            rankedClusters={ws.rankedClusters}
            clusters={ws.clusters}
            activeLens={ws.activeLens}
            onLensChange={ws.setActiveLens}
            selectedClusterId={ws.selectedClusterId}
            onSelectCluster={ws.selectCluster}
            signalsById={ws.signalsById}
            onSelectCitation={ws.openEvidenceForSignal}
            repoGraph={repoGraph}
            onClusterAction={ws.applyClusterAction}
            emptyState={
              <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
                <Inbox className="size-5 text-fg-subtle" aria-hidden="true" />
                <p className="text-[13px] text-fg-muted">No opportunities yet.</p>
                <p className="text-xs text-fg-subtle">Ingest raw customer feedback to extract verified signals and clusters.</p>
                {!isDemo && (
                  <Button size="sm" variant="secondary" onClick={() => setIngestOpen(true)} disabled={!repoGraph}>
                    <Upload className="size-3.5" aria-hidden="true" />
                    Ingest Feedback
                  </Button>
                )}
              </div>
            }
          />
        </aside>

        <main className="min-w-0 flex-1 border-t border-line lg:overflow-y-auto lg:border-t-0">
          {selectedCluster ? (
            <div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 py-5 lg:px-6">
              <SolutionOptionsComparison
                cluster={selectedCluster}
                score={selectedScore}
                signalsById={ws.signalsById}
                onSelectCitation={ws.openEvidenceForSignal}
                solutionSet={ws.selectedSolutionSet}
                selectedOptionTier={compiledSpec?.selectedOptionTier ?? null}
                onSelectOption={(tier) => ws.selectOptionTier(selectedCluster.id, tier)}
                onGenerate={() => solveCluster(selectedCluster.id)}
                isGenerating={solving && solveStream.isStreaming}
                generateDisabledReason={!repoGraph ? 'Index the repository first.' : null}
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
                <InteractiveSpecCompiler
                  compiledSpec={compiledSpec}
                  decisionGates={ws.selectedSolutionSet.decisionGates}
                  signalsById={ws.signalsById}
                  onSelectCitation={ws.openEvidenceForSignal}
                  onSetGateChoice={(gateId, choice) => ws.setGateChoice(selectedCluster.id, gateId, choice)}
                />
              )}

              {ws.selectedSolutionSet && compiledSpec && (
                <DualHandoffPanel
                  workspaceId={workspace.id}
                  repoFullName={workspace.repoFullName}
                  repoSource={workspace.repoSource}
                  cluster={selectedCluster}
                  compiledSpec={compiledSpec}
                />
              )}
            </div>
          ) : (
            <div className="flex h-full min-h-[40vh] flex-col items-center justify-center gap-2 px-6 text-center">
              <p className="text-[13px] text-fg-muted">
                {ws.rankedClusters.length > 0 ? 'Select an opportunity to compare solutions and compile its spec.' : 'Nothing to solve yet.'}
              </p>
              <p className="text-xs text-fg-subtle">
                {ws.rankedClusters.length > 0
                  ? 'Press 1 / 2 / 3 to re-rank the queue by strategy lens.'
                  : !repoGraph
                    ? 'Index the repository, then ingest feedback to build the opportunity queue.'
                    : 'Ingest customer feedback to build the opportunity queue.'}
              </p>
            </div>
          )}
        </main>
      </div>

      {/* ---- Overlays ------------------------------------------------------ */}
      <FeedbackIngestionPanel
        open={ingestOpen}
        onClose={() => setIngestOpen(false)}
        readOnly={isDemo}
        repoIndexed={repoGraph !== null}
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
      <RepoGraphDrawer open={repoGraphOpen} onClose={() => setRepoGraphOpen(false)} repoGraph={repoGraph} />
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
        repoGraph={repoGraph}
        onUpdateSignalOverride={ws.updateSignalOverride}
      />
    </div>
  );
}
