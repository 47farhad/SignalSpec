'use client';

import { useMemo, useState, type ChangeEvent, type ReactNode } from 'react';
import { FileSpreadsheet, Play, Plus, Sparkles, TriangleAlert } from 'lucide-react';
import type { StructuredFeedbackRow } from '@/types/signalspec';
import { STAGE_1_LIMITS } from '@/lib/constants';
import { formatStructuredRows, parseFeedbackCsv, utf8ByteLength } from '@/lib/engine';
import { useFeedbackInbox, type UseFeedbackInboxResult } from '@/hooks/useFeedbackInbox';
import { Button, DrawerShell, ModalShell, MonoText, SegmentedControl, cn } from '@/components/ui';
import { FeedbackSourcesTab } from './FeedbackSourcesTab';

/** New feedback sent with "Add to project" / "Process now"; empty means "process what is already waiting". */
export interface FeedbackSubmission {
  rawText?: string;
  rows?: StructuredFeedbackRow[];
}

export interface FeedbackIngestionPanelProps {
  open: boolean;
  onClose: () => void;
  /** Target project/workspace ID (enables sandbox sync & webhook simulator). */
  workspaceId?: string;
  /** Optional shared inbox hook state from `WorkspaceShell`. */
  inbox?: UseFeedbackInboxResult;
  /** The demo project is pre-indexed: the composer is inspectable but cannot run. */
  readOnly: boolean;
  /** At least one repository of the project is indexed. */
  repoIndexed: boolean;
  /** Repositories still being indexed; their modules won't be mapped until feedback is re-run. */
  pendingRepos?: string[];
  /** Items waiting to be processed / stored for the project (`HydratedWorkspacePayload`). */
  pendingCount: number;
  storedCount: number;
  retentionDays: number;
  /** A model is available for an interactive run (session key, saved key or Vertex AI). */
  hasCredentials: boolean;
  isStreaming: boolean;
  /** A rebuild is already running. */
  rebuilding: boolean;
  /** Inline `BackgroundStatus` line. */
  statusLine?: ReactNode;
  /** Live Stages 1–2 `SSEProgressRail`, owned by the shell's stream. */
  progressRail: ReactNode;
  /** Stores feedback without a model; resolves to an error message, or `null` on success. */
  onAdd: (submission: FeedbackSubmission) => Promise<string | null>;
  onProcess: (submission: FeedbackSubmission) => void;
  onRebuild: () => void;
  onConfigureKey: () => void;
}

type Tab = 'sources' | 'paste' | 'csv';

const MAX_BYTES = STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES;

const SAMPLE_TICKETS = `[Intercom · Enterprise · acct: northwind-ops]
We invited 40 teammates last week and half of them never got the email. There is no way to resend or see who is still pending — our rollout is completely blocked.

[Zendesk #8812 · acct: brightlane]
Exporting more than ~5k rows to CSV just spins forever and then the tab crashes. We need this for our monthly board report.

[GitHub Issue #412 · acct: fernhill-dev]
Webhook deliveries that return 500 are marked failed with no retry button. We had to reconcile missing events from database exports by hand.

[Slack Connect · Enterprise · acct: northwind-ops]
If invites keep failing silently we will have to move the team to another tool before our renewal next month.

[Intercom · acct: pebble-studio]
I can't figure out how to change a member's role after they join. Is that even possible or do I have to remove and re-invite them?

[Sales call notes · Enterprise · acct: atlas-freight]
Security review requires that only admins can invite people. Right now any member can invite anyone, which is a hard blocker for procurement.

[Discord #support · acct: kiteworks]
The dashboard takes 8–10 seconds to load once we have more than a few hundred links. Filtering by tag makes it even slower.

[Zendesk #8840 · Enterprise · acct: atlas-freight]
Webhook secret rotation logs us out of every integration at once. We need a grace period where both the old and new secret work.`;

const MAX_KB = Math.round(MAX_BYTES / 1024);

function formatKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function ByteGauge({ bytes }: { bytes: number }) {
  const over = bytes > MAX_BYTES;
  const pct = (bytes / MAX_BYTES) * 100;
  return (
    <div className="flex items-center gap-3" title={`${bytes.toLocaleString('en-US')} / ${MAX_BYTES.toLocaleString('en-US')} bytes`}>
      <div
        role="progressbar"
        aria-label="Feedback payload size"
        aria-valuemin={0}
        aria-valuemax={MAX_BYTES}
        aria-valuenow={bytes}
        className="h-1 flex-1 overflow-hidden rounded-full bg-surface-hover"
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width,background-color] duration-300 ease-snappy',
            over ? 'bg-danger-solid' : pct > 80 ? 'bg-warning-solid' : 'bg-info-solid',
          )}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      <span className={cn('text-meta tabular-nums', over ? 'text-danger' : 'text-fg-subtle')}>
        This batch: {formatKB(bytes)} of {MAX_KB} KB
      </span>
    </div>
  );
}

export function FeedbackIngestionPanel({
  open,
  onClose,
  workspaceId = '',
  inbox: externalInbox,
  readOnly,
  repoIndexed,
  pendingRepos = [],
  pendingCount,
  storedCount,
  retentionDays,
  hasCredentials,
  isStreaming,
  rebuilding,
  statusLine,
  progressRail,
  onAdd,
  onProcess,
  onRebuild,
  onConfigureKey,
}: FeedbackIngestionPanelProps) {
  const internalInbox = useFeedbackInbox(
    externalInbox ? '' : workspaceId,
    externalInbox ? true : readOnly,
  );
  const inbox = externalInbox ?? internalInbox;

  const [tab, setTab] = useState<Tab>('sources');
  const [rawText, setRawText] = useState('');
  const [csv, setCsv] = useState<{ fileName: string; text: string; rows: StructuredFeedbackRow[] } | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const csvSerializedBytes = useMemo(
    () => (csv && csv.rows.length > 0 ? utf8ByteLength(formatStructuredRows(csv.rows, 'CSV Upload')) : 0),
    [csv],
  );

  const bytes = tab === 'paste' ? utf8ByteLength(rawText) : tab === 'csv' ? csvSerializedBytes : 0;
  const overLimit = bytes > MAX_BYTES;

  const csvStats = useMemo(() => {
    const rows = csv?.rows ?? [];
    return {
      total: rows.length,
      withAuthor: rows.filter((r) => Boolean(r.authorId)).length,
      enterprise: rows.filter((r) => r.segment === 'enterprise').length,
    };
  }, [csv]);

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const rows = parseFeedbackCsv(text);
      setCsv({ fileName: file.name, text, rows });
      setCsvError(rows.length === 0 ? 'No feedback rows detected. Include a text / feedback / message column.' : null);
    } catch {
      setCsv(null);
      setCsvError('Couldn’t read that file.');
    }
  }

  // The panel's inbox is the same pending store the server counts, so the larger of the two is never stale.
  const waiting = Math.max(pendingCount, inbox.unreadCount);
  const submission: FeedbackSubmission | null =
    tab === 'paste' ? (rawText.trim() ? { rawText } : null) : tab === 'csv' && csv && csv.rows.length > 0 ? { rows: csv.rows } : null;
  const demoReason = 'The demo project is read-only.';
  const blockedReason = readOnly
    ? 'The demo project is pre-indexed and read-only.'
    : !repoIndexed
      ? 'Index at least one repository first.'
      : null;
  const noModelReason = 'Needs a saved key, Vertex AI or a session key.';
  const canProcess = !blockedReason && (submission !== null || waiting > 0) && !overLimit && !isStreaming;
  const canAdd = !readOnly && submission !== null && !overLimit && !adding;
  const rebuildReason = readOnly ? demoReason : rebuilding ? 'Already rebuilding.' : !hasCredentials ? noModelReason : null;

  function clearComposer() {
    setRawText('');
    setCsv(null);
    setCsvError(null);
  }

  async function add() {
    if (!canAdd || !submission) return;
    setAdding(true);
    setAddError(null);
    const error = await onAdd(submission);
    setAdding(false);
    if (error) setAddError(error);
    else clearComposer();
  }

  function process() {
    if (!canProcess) return;
    onProcess(submission ?? {});
    clearComposer();
  }

  return (
    <>
    <DrawerShell
      open={open}
      onClose={onClose}
      width="lg"
      title="Add feedback"
      description="Feedback is stored in this project and turned into issues automatically."
      footer={
        <>
          {(blockedReason || (!submission && waiting === 0 && !readOnly)) && (
            <span className="mr-auto text-meta text-fg-subtle">{blockedReason ?? 'Nothing waiting.'}</span>
          )}
          {!readOnly && !hasCredentials ? (
            <Button size="sm" variant="secondary" onClick={onConfigureKey}>
              Configure BYOK Key
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={process} disabled={!canProcess} title={readOnly ? demoReason : undefined}>
              <Play className="size-3.5" aria-hidden="true" />
              {isStreaming ? 'Processing…' : 'Process now'}
            </Button>
          )}
          {tab !== 'sources' && (
            <Button size="sm" variant="primary" onClick={() => void add()} disabled={!canAdd} title={readOnly ? demoReason : undefined}>
              <Plus className="size-3.5" aria-hidden="true" />
              {adding ? 'Adding…' : 'Add to project'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {readOnly && (
          <div className="rounded-xl bg-info-bg p-3 text-meta text-fg-muted">
            <span className="font-medium text-info">Pre-Indexed Demo</span> — this project ships with verified quotes already clustered.
            Explore the composer to see how ingestion works, then create a project with your own repositories.
          </div>
        )}

        {!readOnly && repoIndexed && pendingRepos.length > 0 && (
          <p className="rounded-xl bg-surface-sunken p-3 text-meta text-fg-muted">
            {pendingRepos.join(', ')} {pendingRepos.length === 1 ? 'is' : 'are'} not indexed yet — {pendingRepos.length === 1 ? 'its' : 'their'} modules won’t be mapped
            until the next run.
          </p>
        )}

        {statusLine && <div className="rounded-xl bg-surface-sunken p-3">{statusLine}</div>}

        <div className="flex items-center justify-between gap-3">
          <SegmentedControl
            aria-label="Feedback input mode"
            size="sm"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'sources', label: 'Sources', badge: waiting > 0 ? waiting : undefined },
              { value: 'paste', label: 'Paste' },
              { value: 'csv', label: 'Upload CSV', badge: csv ? csvStats.total : undefined },
            ]}
          />
          {tab === 'paste' && (
            <Button size="sm" variant="ghost" onClick={() => setRawText(SAMPLE_TICKETS)}>
              <Sparkles className="size-3.5" aria-hidden="true" />
              Load sample tickets
            </Button>
          )}
        </div>

        {tab === 'sources' ? (
          <FeedbackSourcesTab
            workspaceId={workspaceId}
            readOnly={readOnly}
            inbox={inbox}
          />
        ) : tab === 'paste' ? (
          <textarea
            aria-label="Raw feedback"
            value={rawText}
            onChange={(event) => setRawText(event.target.value)}
            placeholder="Paste support tickets, call notes, Slack threads, GitHub issues…"
            spellCheck={false}
            className="h-[22rem] w-full resize-y rounded-xl bg-surface-sunken p-4 font-sans text-body leading-6 text-fg transition-shadow placeholder:text-fg-subtle focus:shadow-[inset_0_0_0_1px_#2563EB,0_0_0_3px_rgba(37,99,235,0.15)] focus:outline-none"
          />
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-line-strong bg-surface-sunken px-4 py-10 text-center transition-colors focus-within:ring-2 focus-within:ring-info-solid/45 hover:bg-surface-hover">
              <FileSpreadsheet className="size-5 text-fg-subtle" aria-hidden="true" />
              <span className="text-[13px] text-fg">{csv ? csv.fileName : 'Choose a CSV file'}</span>
              <span className="text-meta text-fg-subtle">Columns: text · author / account · segment · source (parsed locally)</span>
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => void onFileChange(event)} />
            </label>

            {csvError && (
              <p role="alert" className="flex items-center gap-1.5 text-meta text-warning">
                <TriangleAlert className="size-3.5" aria-hidden="true" />
                {csvError}
              </p>
            )}

            {csv && csvStats.total > 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-meta tabular-nums text-fg-subtle">
                  {csvStats.total} rows ·{' '}
                  <span className={csvStats.withAuthor > 0 ? undefined : 'text-warning'}>
                    {csvStats.withAuthor > 0 ? `${csvStats.withAuthor} with author ids` : 'no author ids (text dedup)'}
                  </span>{' '}
                  · {csvStats.enterprise} enterprise
                </p>
                <ul className="divide-y divide-line">
                  {csv.rows.slice(0, 5).map((row, i) => (
                    <li key={i} className="flex flex-col gap-1 py-2">
                      <span className="line-clamp-2 text-body text-fg-muted">{row.text}</span>
                      <span className="flex gap-2 text-meta text-fg-subtle">
                        {row.authorId && <MonoText tone="subtle">{row.authorId}</MonoText>}
                        {row.segment === 'enterprise' && <span className="text-info">Enterprise</span>}
                        {row.sourceLabel && <span>{row.sourceLabel}</span>}
                      </span>
                    </li>
                  ))}
                  {csvStats.total > 5 && (
                    <li className="py-1.5 text-meta text-fg-subtle">+{csvStats.total - 5} more rows</li>
                  )}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab !== 'sources' && (
          <div className="flex flex-col gap-1.5">
            <ByteGauge bytes={bytes} />
            {overLimit && (
              <p className="text-meta text-danger">Over the {MAX_KB} KB cap ({formatKB(bytes)}). Trim the input before adding.</p>
            )}
            {addError && (
              <p role="alert" className="text-meta text-danger">
                {addError}
              </p>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
          <p className="text-[13px] text-fg" title={`Items older than ${retentionDays} days are deleted automatically.`}>
            <span className="font-medium">Stored feedback</span>{' '}
            <span className="text-fg-muted">
              <MonoText className="tabular-nums">{storedCount.toLocaleString('en-US')}</MonoText> items · kept {retentionDays} days
            </span>
          </p>
          <Button size="sm" variant="ghost" onClick={() => setConfirmRebuild(true)} disabled={rebuildReason !== null} title={rebuildReason ?? undefined}>
            Rebuild issues
          </Button>
        </div>

        {progressRail}
      </div>
    </DrawerShell>
    <ModalShell
      open={confirmRebuild}
      onClose={() => setConfirmRebuild(false)}
      size="sm"
      title="Rebuild all issues?"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={() => setConfirmRebuild(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setConfirmRebuild(false);
              onRebuild();
            }}
          >
            Rebuild issues
          </Button>
        </>
      }
    >
      <p className="text-body text-fg-muted">
        SignalSpec re-groups all {storedCount.toLocaleString('en-US')} stored items from scratch and recomputes scores. Your manual merges and splits are kept.
        Issue numbers may change. Your current issues stay visible until it finishes.
      </p>
    </ModalShell>
    </>
  );
}
