'use client';

import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { LLMCredentialMetadata, WorkspaceBackgroundStatus } from '@/types/signalspec';
import { BACKGROUND_PROCESS_INTERVAL_MIN, DEFAULT_PROVIDER_MODELS } from '@/lib/constants';
import type { ProcessingMode } from '@/hooks/useAccountKey';
import { Button, cn } from '@/components/ui';

type Tone = 'success' | 'info' | 'warning' | 'danger' | 'muted';
type Fix = 'setup' | 'replace_key' | 'renew_vertex' | 'process' | null;

export interface BackgroundView {
  phrase: string;
  tone: Tone;
  /** Leading dot (tone color) unless the state shows a spinner or has no indicator. */
  dot: boolean;
  spinner: boolean;
  /** Popover line explaining the state. */
  detail: string;
  fix: Fix;
}

const TEXT_TONE: Record<Tone, string> = {
  success: 'text-fg-subtle',
  info: 'text-info',
  warning: 'text-warning',
  danger: 'text-danger',
  muted: 'text-fg-subtle',
};
const DOT_TONE: Record<Tone, string> = {
  success: 'bg-success-solid',
  info: 'bg-info-solid',
  warning: 'bg-warning-solid',
  danger: 'bg-danger-solid',
  muted: 'bg-fg-faint',
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Local `HH:MM` for today, `MMM D` otherwise. */
export function formatClock(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function timeAgo(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Anthropic …a1b2" for a saved key. */
export const savedKeyLabel = (credential: LLMCredentialMetadata) =>
  `${DEFAULT_PROVIDER_MODELS[credential.provider].label} …${credential.keyLast4}`;

export function sourceLine(mode: ProcessingMode, credential: LLMCredentialMetadata | null): string {
  if (mode === 'vertex') return 'On · via Vertex AI';
  return credential ? `On · via your saved ${DEFAULT_PROVIDER_MODELS[credential.provider].label} key …${credential.keyLast4}` : 'On · via your saved key';
}

function resolveNextRunIso(background: WorkspaceBackgroundStatus): string | null {
  if (background.nextRunAt) return background.nextRunAt;
  if (!background.lastProcessedAt) return null;
  const next = new Date(background.lastProcessedAt).getTime() + BACKGROUND_PROCESS_INTERVAL_MIN * 60_000;
  return new Date(Math.max(next, Date.now())).toISOString();
}

export interface DescribeOptions {
  /** A "Process now" / rebuild stream is running in this tab. */
  activity?: 'process' | 'rebuild' | null;
  percent?: number | null;
  credential?: LLMCredentialMetadata | null;
}

/** One phrase per project (§3.2); the sidebar glyph and popover both derive from this. */
export function describeBackground(
  background: WorkspaceBackgroundStatus,
  pendingCount: number,
  mode: ProcessingMode,
  { activity = null, percent = null, credential = null }: DescribeOptions = {},
): BackgroundView {
  const { state, lastError, lastProcessedAt } = background;
  const waiting = plural(pendingCount, 'item');

  if (state === 'paused') {
    const expired = lastError?.code === 'VERTEX_EXPIRED';
    const when = lastError?.at ? formatClock(lastError.at) : null;
    return {
      phrase: 'Processing paused',
      tone: 'danger',
      dot: true,
      spinner: false,
      detail: expired
        ? `Vertex AI access expired${when ? ` on ${when}` : ''}. ${waiting} waiting.`
        : `Your saved ${credential ? `${DEFAULT_PROVIDER_MODELS[credential.provider].label} ` : ''}key was rejected${when ? ` on ${when}` : ''}. ${waiting} waiting.`,
      fix: expired ? 'renew_vertex' : 'replace_key',
    };
  }
  if (activity === 'rebuild' || state === 'rebuilding') {
    const pct = percent ?? background.rebuildProgress ?? null;
    return {
      phrase: pct === null ? 'Rebuilding issues' : `Rebuilding issues ${Math.round(pct)}%`,
      tone: 'info',
      dot: false,
      spinner: true,
      detail: 'Your current issues stay visible until it finishes.',
      fix: null,
    };
  }
  if (activity === 'process' || state === 'processing') {
    return {
      phrase: pendingCount > 0 ? `Processing ${waiting}` : 'Processing',
      tone: 'info',
      dot: false,
      spinner: true,
      detail: background.startedAt ? `Started ${formatClock(background.startedAt)}.` : 'Processing feedback now.',
      fix: null,
    };
  }
  if (state === 'retrying') {
    return {
      phrase: background.retryAt ? `Retrying at ${formatClock(background.retryAt)}` : 'Retrying soon',
      tone: 'warning',
      dot: true,
      spinner: false,
      detail: lastError?.message ?? 'The provider returned an error. We’ll retry automatically.',
      fix: 'process',
    };
  }
  if (mode === 'none') {
    return {
      phrase: pendingCount > 0 ? `${pendingCount} waiting` : 'Background off',
      tone: pendingCount > 0 ? 'warning' : 'muted',
      dot: pendingCount > 0,
      spinner: false,
      detail: 'Background processing is off. Save a key or unlock Vertex AI to process new feedback automatically.',
      fix: 'setup',
    };
  }
  if (pendingCount > 0) {
    const nextIso = resolveNextRunIso(background);
    return {
      phrase: `${pendingCount} queued`,
      tone: 'success',
      dot: true,
      spinner: false,
      detail: nextIso ? `Next check ~${formatClock(nextIso)}.` : `Next check within ${BACKGROUND_PROCESS_INTERVAL_MIN} min.`,
      fix: 'process',
    };
  }
  return {
    phrase: lastProcessedAt ? `Updated ${timeAgo(lastProcessedAt)}` : 'Nothing processed yet',
    tone: 'success',
    dot: Boolean(lastProcessedAt),
    spinner: false,
    detail: sourceLine(mode, credential),
    fix: null,
  };
}

export type SidebarGlyph = { kind: 'danger' | 'spinner' | 'waiting' | 'unseen'; label: string; count?: number };

export interface SidebarGlyphOptions {
  /** True when a local interactive run (or observed background run) is in flight for this project. */
  processing?: boolean;
  /** Exact unseen state from the opened project's `SinceLastVisitBar`; when omitted, falls back to timestamps. */
  hasUnseen?: boolean;
}

/** One glyph max per sidebar row: danger → spinner → waiting pill → unseen dot. */
export function sidebarGlyph(
  project: { background?: WorkspaceBackgroundStatus; lastVisitAt?: string },
  mode: ProcessingMode,
  options: SidebarGlyphOptions = {},
): SidebarGlyph | null {
  const background = project.background;
  if (background?.state === 'paused') return { kind: 'danger', label: 'processing paused' };
  if (options.processing || background?.state === 'processing' || background?.state === 'rebuilding') {
    return { kind: 'spinner', label: 'processing' };
  }
  if (background && mode === 'none' && background.pendingCount > 0) {
    return { kind: 'waiting', label: `${plural(background.pendingCount, 'item')} waiting`, count: background.pendingCount };
  }
  const unseen =
    options.hasUnseen !== undefined
      ? options.hasUnseen
      : Boolean(
          background?.lastProcessedAt &&
            project.lastVisitAt &&
            background.lastProcessedCount > 0 &&
            background.lastProcessedAt > project.lastVisitAt,
        );
  if (unseen) return { kind: 'unseen', label: 'new changes' };
  return null;
}

function Indicator({ view }: { view: BackgroundView }) {
  if (view.spinner) return <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden="true" />;
  if (view.dot) return <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT_TONE[view.tone])} />;
  return null;
}

export interface BackgroundStatusProps {
  background: WorkspaceBackgroundStatus;
  pendingCount: number;
  mode: ProcessingMode;
  credential?: LLMCredentialMetadata | null;
  /** Demo project: a fixed read-only snapshot. */
  demo?: boolean;
  activity?: 'process' | 'rebuild' | null;
  percent?: number | null;
  /** A model is available for an interactive run (saved key, Vertex or a session key). */
  canProcess: boolean;
  onProcessNow: () => void;
  /** Opens the key dialog (setup, replace and renew all go there; renew passes `'vertex'`). */
  onSetUp: (initialProvider?: 'vertex') => void;
  /** `inline` is the one-line variant inside the feedback panel. */
  variant?: 'header' | 'inline';
  /** Live progress rail shown inside the popover while a run is active. */
  children?: ReactNode;
}

const DEMO_PHRASE = 'Updated 12 min ago';
const DEMO_DETAIL = 'Demo · shows how background processing looks. Your projects process feedback every 15 min.';

export function BackgroundStatus({
  background,
  pendingCount,
  mode,
  credential = null,
  demo = false,
  activity = null,
  percent = null,
  canProcess,
  onProcessNow,
  onSetUp,
  variant = 'header',
  children,
}: BackgroundStatusProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const base = describeBackground(background, pendingCount, mode, { activity, percent, credential });
  const view: BackgroundView = demo
    ? { phrase: DEMO_PHRASE, tone: 'success', dot: true, spinner: false, detail: DEMO_DETAIL, fix: null }
    : base;
  const busy = activity !== null || background.state === 'processing' || background.state === 'rebuilding';

  if (variant === 'inline') {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-muted">
        <span className={cn('inline-flex items-center gap-1.5 font-medium', view.tone === 'success' ? 'text-fg' : TEXT_TONE[view.tone])}>
          <Indicator view={view} />
          {view.phrase}
        </span>
        <span className="text-fg-subtle">
          {demo
            ? DEMO_DETAIL
            : view.fix === 'setup' || view.fix === 'replace_key' || view.fix === 'renew_vertex'
              ? view.detail
              : `· processed automatically every ${BACKGROUND_PROCESS_INTERVAL_MIN} min via ${mode === 'vertex' ? 'Vertex AI' : credential ? savedKeyLabel(credential) : 'your saved key'}`}
        </span>
      </p>
    );
  }

  function onKeyDown(event: KeyboardEvent<HTMLDetailsElement>) {
    const el = detailsRef.current;
    if (event.key !== 'Escape' || !el?.open) return;
    event.stopPropagation();
    el.open = false;
    el.querySelector('summary')?.focus();
  }

  const nextIso = resolveNextRunIso(background);
  const lastLine = background.lastProcessedAt
    ? `${formatClock(background.lastProcessedAt)} · ${plural(background.lastProcessedCount, 'item')}`
    : 'Not yet';
  const nextLine = nextIso ? `~${formatClock(nextIso)}` : `Within ${BACKGROUND_PROCESS_INTERVAL_MIN} min`;
  const healthy = !demo && mode !== 'none' && base.fix !== 'replace_key' && base.fix !== 'renew_vertex';
  const needsFix = base.fix === 'setup' || base.fix === 'replace_key' || base.fix === 'renew_vertex';
  const fixLabel = base.fix === 'replace_key' ? 'Replace key' : base.fix === 'renew_vertex' ? 'Renew Vertex AI' : 'Set up';

  return (
    <details ref={detailsRef} className="sm:relative" onKeyDown={onKeyDown}>
      <summary
        aria-label={`Background processing: ${view.phrase}`}
        className={cn(
          'focus-ring inline-flex h-7 cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 text-meta tabular-nums transition-colors hover:bg-surface-hover',
          TEXT_TONE[view.tone],
        )}
      >
        <Indicator view={view} />
        {view.phrase}
      </summary>
      <div
        role="region"
        aria-label="Background processing"
        className="absolute left-4 right-4 top-full z-40 mt-1 flex max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-paper bg-surface p-3 shadow-overlay sm:left-0 sm:right-auto sm:w-[300px]"
      >
        <p className="text-[13px] font-medium text-fg">Background processing</p>
        <p className={cn('text-meta', view.tone === 'danger' ? 'text-danger' : 'text-fg-muted')}>{view.detail}</p>

        {healthy && (
          <>
            <p className="text-meta text-fg-subtle">Checks for new feedback every {BACKGROUND_PROCESS_INTERVAL_MIN} min.</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-meta">
              <dt className="text-fg-subtle">Last processed</dt>
              <dd className="text-right font-mono tabular-nums text-fg">{lastLine}</dd>
              <dt className="text-fg-subtle">Next check</dt>
              <dd className="text-right font-mono tabular-nums text-fg">{nextLine}</dd>
              <dt className="text-fg-subtle">Waiting</dt>
              <dd className="text-right font-mono tabular-nums text-fg">{plural(pendingCount, 'item')}</dd>
            </dl>
          </>
        )}
        {background.failedItemCount > 0 && (
          <p className="text-meta text-warning">
            {plural(background.failedItemCount, 'item')} couldn’t be processed and {background.failedItemCount === 1 ? 'was' : 'were'} set aside. Only waiting items are processed.
          </p>
        )}

        {children}

        {!demo && (
          <div className="flex items-center justify-between gap-2">
            {needsFix ? (
              <Button size="sm" variant="primary" onClick={() => onSetUp(base.fix === 'renew_vertex' ? 'vertex' : undefined)}>
                {fixLabel}
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => onSetUp()}>
                Manage key
              </Button>
            )}
            {canProcess && (
              <Button size="sm" variant="secondary" onClick={onProcessNow} disabled={busy || pendingCount === 0} title={busy ? 'Already processing.' : pendingCount === 0 ? 'Nothing waiting.' : undefined}>
                Process now
              </Button>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
