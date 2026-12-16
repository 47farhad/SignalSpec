'use client';

import { useMemo, useState, type ChangeEvent, type ReactNode } from 'react';
import { FileSpreadsheet, Play, Sparkles, TriangleAlert } from 'lucide-react';
import type { StructuredFeedbackRow } from '@/types/signalspec';
import { STAGE_1_LIMITS } from '@/lib/constants';
import { parseFeedbackCsv } from '@/lib/engine';
import { Badge, Button, DrawerShell, MonoText, SegmentedControl, cn } from '@/components/ui';

/** Body fields sent to `POST /api/signals/run` (the shell adds `workspaceId`). */
export type FeedbackSubmission = { rawText: string } | { rows: StructuredFeedbackRow[] };

export interface FeedbackIngestionPanelProps {
  open: boolean;
  onClose: () => void;
  /** Demo workspaces are pre-indexed: the composer is inspectable but cannot run. */
  readOnly: boolean;
  repoIndexed: boolean;
  hasCredentials: boolean;
  isStreaming: boolean;
  /** Live Stages 1–2 `SSEProgressRail`, owned by the shell's stream. */
  progressRail: ReactNode;
  onSubmit: (submission: FeedbackSubmission) => void;
  onConfigureKey: () => void;
}

type Tab = 'paste' | 'csv';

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

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function formatKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function ByteGauge({ bytes }: { bytes: number }) {
  const over = bytes > MAX_BYTES;
  const pct = (bytes / MAX_BYTES) * 100;
  return (
    <div className="flex items-center gap-3">
      <div
        role="progressbar"
        aria-label="Feedback payload size"
        aria-valuemin={0}
        aria-valuemax={MAX_BYTES}
        aria-valuenow={bytes}
        className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.06]"
      >
        <div
          className={cn('h-full rounded-full transition-[width,background-color] duration-300 ease-snappy', over ? 'bg-rose-400' : pct > 80 ? 'bg-amber-400' : 'bg-sky-400')}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      <MonoText tone={over ? 'default' : 'subtle'} className={cn('text-2xs', over && 'text-rose-300')}>
        {bytes.toLocaleString('en-US')} / {MAX_BYTES.toLocaleString('en-US')} bytes
      </MonoText>
    </div>
  );
}

export function FeedbackIngestionPanel({
  open,
  onClose,
  readOnly,
  repoIndexed,
  hasCredentials,
  isStreaming,
  progressRail,
  onSubmit,
  onConfigureKey,
}: FeedbackIngestionPanelProps) {
  const [tab, setTab] = useState<Tab>('paste');
  const [rawText, setRawText] = useState('');
  const [csv, setCsv] = useState<{ fileName: string; text: string; rows: StructuredFeedbackRow[] } | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  const bytes = useMemo(() => byteLength(tab === 'paste' ? rawText : (csv?.text ?? '')), [tab, rawText, csv]);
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

  const hasInput = tab === 'paste' ? rawText.trim().length > 0 : csvStats.total > 0;
  const blockedReason = readOnly
    ? 'The demo workspace is pre-indexed and read-only.'
    : !repoIndexed
      ? 'Index the repository (Stage 0) before running feedback.'
      : !hasCredentials
        ? 'Add a BYOK key or reviewer passcode to run extraction.'
        : null;
  const canRun = !blockedReason && hasInput && !overLimit && !isStreaming;

  function submit() {
    if (!canRun) return;
    if (tab === 'paste') onSubmit({ rawText });
    else if (csv) onSubmit({ rows: csv.rows });
  }

  return (
    <DrawerShell
      open={open}
      onClose={onClose}
      width="lg"
      title="Ingest Feedback"
      meta={<Badge mono>Stages 1–2</Badge>}
      description="Raw multi-channel feedback is noise-stripped and secret-redacted before extraction; every signal is verified verbatim against the scrubbed buffer."
      footer={
        <>
          {blockedReason && <span className="mr-auto text-2xs text-fg-subtle">{blockedReason}</span>}
          {!readOnly && !hasCredentials ? (
            <Button size="sm" variant="primary" onClick={onConfigureKey}>
              Configure BYOK Key
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={submit} disabled={!canRun}>
              <Play className="size-3.5" aria-hidden="true" />
              {isStreaming ? 'Running…' : 'Run Extraction & Clustering'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {readOnly && (
          <div className="rounded-lg border border-sky-400/20 bg-sky-400/[0.06] px-3 py-2.5 text-xs leading-relaxed text-sky-200">
            Pre-Indexed Demo — this workspace ships with verified signals already clustered. Explore the composer to see how ingestion works, then
            run it on your own repo from the landing page.
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <SegmentedControl
            aria-label="Feedback input mode"
            size="sm"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'paste', label: 'Paste Raw Feedback' },
              { value: 'csv', label: 'Upload CSV', badge: csv ? csvStats.total : undefined },
            ]}
          />
          {tab === 'paste' && (
            <Button size="sm" variant="ghost" onClick={() => setRawText(SAMPLE_TICKETS)}>
              <Sparkles className="size-3.5" aria-hidden="true" />
              Load Sample Raw Tickets
            </Button>
          )}
        </div>

        {tab === 'paste' ? (
          <textarea
            aria-label="Raw feedback"
            value={rawText}
            onChange={(event) => setRawText(event.target.value)}
            placeholder="Paste support tickets, call notes, Slack threads, GitHub issues…"
            spellCheck={false}
            className="h-80 w-full resize-y rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-relaxed text-fg placeholder:text-fg-subtle transition-colors hover:border-line-strong focus:border-sky-400/50 focus:outline-none"
          />
        ) : (
          <div className="flex flex-col gap-3">
            <label className="focus-within:ring-2 focus-within:ring-sky-400/60 flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong bg-canvas px-4 py-8 text-center transition-colors hover:bg-surface-hover">
              <FileSpreadsheet className="size-5 text-fg-subtle" aria-hidden="true" />
              <span className="text-[13px] text-fg">{csv ? csv.fileName : 'Choose a CSV file'}</span>
              <span className="text-2xs text-fg-subtle">Columns: text · author / account · segment · source (parsed locally)</span>
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => void onFileChange(event)} />
            </label>

            {csvError && (
              <p role="alert" className="flex items-center gap-1.5 text-xs text-amber-300">
                <TriangleAlert className="size-3.5" aria-hidden="true" />
                {csvError}
              </p>
            )}

            {csv && csvStats.total > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap gap-1.5">
                  <Badge mono>{csvStats.total} rows</Badge>
                  <Badge mono tone={csvStats.withAuthor > 0 ? 'success' : 'warning'}>
                    {csvStats.withAuthor > 0 ? `${csvStats.withAuthor} with authorId` : 'No authorId — text dedup'}
                  </Badge>
                  <Badge mono tone={csvStats.enterprise > 0 ? 'info' : 'neutral'}>
                    {csvStats.enterprise} enterprise
                  </Badge>
                </div>
                <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
                  {csv.rows.slice(0, 5).map((row, i) => (
                    <li key={i} className="flex flex-col gap-1 px-3 py-2">
                      <span className="line-clamp-2 text-xs text-fg-muted">{row.text}</span>
                      <span className="flex gap-2 text-2xs text-fg-subtle">
                        {row.authorId && <MonoText tone="subtle">{row.authorId}</MonoText>}
                        {row.segment === 'enterprise' && <span className="text-sky-300">Enterprise</span>}
                        {row.sourceLabel && <span>{row.sourceLabel}</span>}
                      </span>
                    </li>
                  ))}
                  {csvStats.total > 5 && (
                    <li className="px-3 py-1.5 text-2xs text-fg-subtle">+{csvStats.total - 5} more rows</li>
                  )}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <ByteGauge bytes={bytes} />
          {overLimit && (
            <p className="text-2xs text-rose-300">Over the 150 KB cap ({formatKB(bytes)}). Trim the input before running.</p>
          )}
        </div>

        {progressRail}
      </div>
    </DrawerShell>
  );
}
