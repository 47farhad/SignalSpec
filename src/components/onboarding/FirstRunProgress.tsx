'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { IndexRepoRequest, ProjectRepoRef, RunSignalsRequest } from '@/types/signalspec';
import { Button, Card, ProgressBar, cn } from '@/components/ui';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { notifyBillingChanged } from '@/hooks/useBillingStatus';
import { useSSEStream } from '@/hooks/useSSEStream';

type Phase = 'index' | 'run';
type RowState = 'done' | 'active' | 'pending' | 'failed';

/** Index takes 0–35 % of the bar and the run the rest; without a repo the run takes all of it. */
const INDEX_SHARE = 35;

export interface FirstRunProgressProps {
  projectId: string;
  /** Repos attached to the project; the ones without a snapshot are indexed first. */
  repos: ProjectRepoRef[];
  /** Called once the analysis has finished (the parent re-hydrates the project). */
  onDone: () => void;
}

function Row({ state, children, detail }: { state: RowState; children: ReactNode; detail?: string }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
        {state === 'done' ? (
          <span className="flex size-4 items-center justify-center rounded-full bg-success-solid">
            <Check className="size-2.5 text-white" strokeWidth={3} />
          </span>
        ) : state === 'active' ? (
          <LoaderCircle className="size-4 animate-spin text-info" />
        ) : state === 'failed' ? (
          <TriangleAlert className="size-4 text-danger" />
        ) : (
          <span className="size-4 rounded-full bg-surface shadow-[inset_0_0_0_1.5px_#A8A29E]" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn('text-[13px]', state === 'pending' ? 'text-fg-subtle' : state === 'active' ? 'text-fg' : 'text-fg-muted')}>{children}</p>
        {state === 'active' && detail && <p className="mt-0.5 truncate text-meta text-fg-subtle">{detail}</p>}
      </div>
    </li>
  );
}

/** The first minute: streams the repo index (if any) and then the feedback analysis, with visible progress. */
export function FirstRunProgress({ projectId, repos, onDone }: FirstRunProgressProps) {
  const indexStream = useSSEStream();
  const runStream = useSSEStream();
  const { openBYOKModal } = useBYOKKeys();
  const [toIndex] = useState(() => repos.filter((repo) => !repo.repoSnapshotPath));
  const [phase, setPhase] = useState<Phase>(toIndex.length > 0 ? 'index' : 'run');
  const [repoIndex, setRepoIndex] = useState(0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const { runStream: streamIndex } = indexStream;
  const { runStream: streamRun } = runStream;

  const start = useCallback(
    async (from: Phase) => {
      if (from === 'index') {
        setPhase('index');
        for (const [i, repo] of toIndex.entries()) {
          setRepoIndex(i);
          const body: IndexRepoRequest = { projectId, repoSource: repo.repoSource, repoFullName: repo.repoFullName };
          if (!(await streamIndex('/api/repos/index', body))) return;
        }
      }
      setPhase('run');
      const body: RunSignalsRequest = { workspaceId: projectId };
      await streamRun('/api/signals/run', body, {
        onComplete: () => {
          notifyBillingChanged();
          onDoneRef.current();
        },
      });
    },
    [projectId, toIndex, streamIndex, streamRun],
  );

  useEffect(() => {
    void start(toIndex.length > 0 ? 'index' : 'run');
  }, [start, toIndex.length]);

  const indexing = phase === 'index';
  const progress = indexing ? indexStream.progress : runStream.progress;
  const error = indexing ? indexStream.error : runStream.error;
  const complete = runStream.summary !== null;
  const raw = progress?.percent ?? 0;
  const percent = complete
    ? 100
    : indexing
      ? ((repoIndex + raw / 100) / toIndex.length) * INDEX_SHARE
      : toIndex.length > 0
        ? INDEX_SHARE + ((100 - INDEX_SHARE) * raw) / 100
        : raw;

  const grouping = !indexing && (runStream.completedStages.some((s) => s.stage === 'stage_1') || runStream.progress?.stage === 'stage_2');
  const state = (row: 'index' | 'extract' | 'group'): RowState => {
    const current = indexing ? 'index' : grouping ? 'group' : 'extract';
    if (error && row === current) return 'failed';
    if (complete) return 'done';
    const order = ['index', 'extract', 'group'];
    return order.indexOf(row) < order.indexOf(current) ? 'done' : row === current ? 'active' : 'pending';
  };
  const detail = progress?.detail || progress?.step;

  const retry = () => void start(indexing ? 'index' : 'run');
  const upgrade = () =>
    openUpgrade({
      variant: error?.code === 'CREDITS_EXHAUSTED' ? 'credits' : 'feature',
      ...(error?.code === 'PRO_REQUIRED' ? { feature: 'projects' as const } : {}),
      resume: `/projects/${encodeURIComponent(projectId)}?entry=try`,
    });

  return (
    <Card className="mx-auto flex w-full max-w-[640px] flex-col gap-5 p-8" aria-busy={!error}>
      <div>
        <h2 className="font-display text-[26px] font-medium leading-8 text-fg">Reading your feedback</h2>
        <p className="mt-1 text-meta text-fg-subtle">Usually under a minute. Keep this tab open.</p>
      </div>

      <ProgressBar value={percent} tone="info" active={!error && !complete} showValue label="Progress" />

      <ol className="flex flex-col gap-3" aria-label="Analysis steps">
        {toIndex.length > 0 && (
          <Row state={state('index')} detail={detail}>
            Reading {toIndex[Math.min(repoIndex, toIndex.length - 1)].repoFullName}
          </Row>
        )}
        <Row state={state('extract')} detail={detail}>
          Pulling out what customers said
        </Row>
        <Row state={state('group')} detail={detail}>
          Grouping and ranking issues
        </Row>
      </ol>

      {error && (
        <div role="alert" className="flex flex-col gap-2.5 rounded-xl bg-danger-bg p-3">
          <p className="text-meta text-fg-muted">{error.message}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={retry}>
              Try again
            </Button>
            {error.code === 'HOSTED_AI_DAILY_LIMIT' && (
              <Button size="sm" variant="primary" onClick={openBYOKModal}>
                Use your own API key
              </Button>
            )}
            {(error.code === 'CREDITS_EXHAUSTED' || error.code === 'PRO_REQUIRED') && (
              <Button size="sm" variant="primary" onClick={upgrade}>
                See plans
              </Button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
