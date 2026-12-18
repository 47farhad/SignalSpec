'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { CompletedStage, SSEProgress, SSEStreamError } from '@/hooks/useSSEStream';
import { Badge, Button, Kbd, ProgressBar, cn } from '@/components/ui';

const STAGE_LABELS: Record<number, string> = {
  0: 'RepoGraph Index',
  1: 'Signal Extraction',
  2: 'Clusters & Contradictions',
  3: 'Deterministic Ranking',
  4: 'Solution Options',
  5: 'Spec Compile',
};

/** Path A onboarding replay: 4 steps across 2.5s. */
export const DEMO_REPLAY_DURATION_MS = 2500;
const DEMO_TICK_MS = 50;
const DEMO_STEPS = [
  'RepoGraph Snapshot Hit',
  '24/24 Verbatim Quotes Verified',
  '4 Clusters & 2 Contradictions Mapped',
  'Deterministic Lens Ranking Ready',
] as const;

export interface SSEProgressRailProps {
  isStreaming?: boolean;
  progress?: SSEProgress | null;
  completedStages?: CompletedStage[];
  error?: SSEStreamError | null;
  onCancel?: () => void;
  onRetry?: () => void;
  /** Shown when `error.code` is `"MISSING_LLM_KEY"` or `"VERTEX_PAYMENT_REQUIRED"`. */
  onConfigureKey?: () => void;
  /** Plays the skippable 2.5s Path A replay instead of live progress. */
  demoReplay?: boolean;
  onDemoReplayComplete?: () => void;
  className?: string;
}

function stageNumber(stage: string): number | null {
  const match = /\d/.exec(stage);
  return match ? Number(match[0]) : null;
}

function stageLabel(stage: string): string {
  const n = stageNumber(stage);
  return n !== null && STAGE_LABELS[n] ? STAGE_LABELS[n] : stage;
}

function stageTag(stage: string): string {
  const n = stageNumber(stage);
  return n !== null ? `S${n}` : '··';
}

type StepState = 'done' | 'active' | 'pending';

function StepIcon({ state }: { state: StepState }) {
  if (state === 'done')
    return (
      <span className="flex size-4 items-center justify-center rounded-full bg-success-solid" aria-hidden="true">
        <Check className="size-2.5 text-white" strokeWidth={3} />
      </span>
    );
  if (state === 'active') return <LoaderCircle className="size-4 animate-spin text-info" aria-hidden="true" />;
  return <span className="size-4 rounded-full bg-surface shadow-[inset_0_0_0_1.5px_#A8A29E]" aria-hidden="true" />;
}

/** One timeline row: 16px status node + 1px connector down to the next row. */
function TimelineRow({ state, title, children }: { state: StepState; title?: string; children: ReactNode }) {
  return (
    <li className="group/step relative flex gap-3 pb-3 last:pb-0" title={title}>
      <span aria-hidden="true" className="absolute bottom-0 left-2 top-5 w-px bg-line group-last/step:hidden" />
      <span className="relative mt-0.5 flex size-4 shrink-0 items-center justify-center">
        <StepIcon state={state} />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

export function SSEProgressRail(props: SSEProgressRailProps) {
  if (props.demoReplay) {
    return <DemoReplay onComplete={props.onDemoReplayComplete} className={props.className} />;
  }
  return <LiveRail {...props} />;
}

function LiveRail({
  isStreaming = false,
  progress = null,
  completedStages = [],
  error = null,
  onCancel,
  onRetry,
  onConfigureKey,
  className,
}: SSEProgressRailProps) {
  if (!isStreaming && !error && completedStages.length === 0) return null;

  const activeStage = isStreaming && progress && !completedStages.some((s) => s.stage === progress.stage) ? progress.stage : null;
  const rows = [...completedStages.map((s) => ({ ...s, state: 'done' as const })), ...(activeStage ? [{ stage: activeStage, cacheHit: false, state: 'active' as const }] : [])];

  return (
    <section aria-label="Pipeline progress" className={cn('py-1', className)}>
      <ol className="flex flex-col">
        {rows.map((row) => (
          <TimelineRow key={row.stage} state={row.state} title={stageTag(row.stage)}>
            <div className="flex items-center gap-2">
              <span className={cn('text-[13px]', row.state === 'active' ? 'text-fg' : 'text-fg-muted')}>{stageLabel(row.stage)}</span>
              {row.cacheHit && <Badge tone="info">Cache hit</Badge>}
            </div>
            {row.state === 'active' && progress && (
              <div className="mt-2 flex flex-col gap-1.5">
                <ProgressBar value={progress.percent} tone="info" active showValue />
                <p className="truncate text-meta text-fg-subtle">
                  <span className="text-fg-muted">{progress.step}</span>
                  {progress.detail && <> — {progress.detail}</>}
                </p>
              </div>
            )}
          </TimelineRow>
        ))}
      </ol>

      {error && (
        <div role="alert" className="mt-3 flex gap-2.5 rounded-xl bg-danger-bg p-3">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <span className="font-mono text-meta tabular-nums text-danger">{error.code}</span>
            <p className="mt-1 text-meta text-fg-muted">{error.message}</p>
            <div className="mt-2.5 flex gap-2">
              {(error.code === 'MISSING_LLM_KEY' || error.code === 'VERTEX_PAYMENT_REQUIRED') && onConfigureKey && (
                <Button size="sm" variant="primary" onClick={onConfigureKey}>
                  {error.code === 'VERTEX_PAYMENT_REQUIRED' ? 'Unlock Vertex AI' : 'Configure BYOK Key'}
                </Button>
              )}
              {error.retryable && onRetry && (
                <Button size="sm" variant="secondary" onClick={onRetry}>
                  Retry
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {isStreaming && onCancel && (
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}

function DemoReplay({ onComplete, className }: { onComplete?: () => void; className?: string }) {
  const [elapsed, setElapsed] = useState(0);
  const doneRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const finishRef = useRef(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onCompleteRef.current?.();
  });

  useEffect(() => {
    let t = 0;
    const interval = setInterval(() => {
      t += DEMO_TICK_MS;
      setElapsed(t);
      if (t >= DEMO_REPLAY_DURATION_MS) {
        clearInterval(interval);
        finishRef.current();
      }
    }, DEMO_TICK_MS);

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      clearInterval(interval);
      finishRef.current();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearInterval(interval);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const stepMs = DEMO_REPLAY_DURATION_MS / DEMO_STEPS.length;
  const activeIndex = Math.min(DEMO_STEPS.length, Math.floor(elapsed / stepMs));
  const percent = Math.min(100, (elapsed / DEMO_REPLAY_DURATION_MS) * 100);

  return (
    <section aria-label="Pipeline replay" className={className}>
      <ol className="flex flex-col">
        {DEMO_STEPS.map((label, i) => {
          const state: StepState = i < activeIndex ? 'done' : i === activeIndex ? 'active' : 'pending';
          return (
            <TimelineRow key={label} state={state} title={`S${i}`}>
              <span className={cn('text-[13px]', state === 'pending' ? 'text-fg-subtle' : state === 'active' ? 'text-fg' : 'text-fg-muted')}>
                {label}
              </span>
            </TimelineRow>
          );
        })}
      </ol>
      <div className="mt-3 flex items-center gap-3">
        <ProgressBar value={percent} tone="info" className="flex-1" />
        <Button size="sm" variant="ghost" onClick={() => finishRef.current()}>
          Skip
          <Kbd aria-hidden="true">Esc</Kbd>
        </Button>
      </div>
    </section>
  );
}
