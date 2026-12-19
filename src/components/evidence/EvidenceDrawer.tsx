'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Crosshair, RotateCcw, Search, X } from 'lucide-react';
import type {
  CapabilityRelation,
  OpportunityCluster,
  RepoGraph,
  SignalRunDoc,
  SignalType,
  SignalUnit,
  SignalUserOverrides,
} from '@/types/signalspec';
import { getEffectiveSignal, mergeRepoManifests } from '@/lib/engine';
import { Badge, Button, DrawerShell, Input, MonoText, SegmentedControl, cn } from '@/components/ui';
import { RepoChip, modulePathKey, splitRepoPath } from '@/components/projects/RepoChip';

export interface EvidenceDrawerProps {
  open: boolean;
  onClose: () => void;
  latestRun: SignalRunDoc | null;
  signals: SignalUnit[];
  highlightedSignalId: string | null;
  onSelectSignal?: (signalId: string | null) => void;
  activeCluster?: OpportunityCluster | null;
  /** Indexed repo graphs keyed by `owner/repo`; modules resolve to their own repo (unqualified → primary). */
  repoGraphs?: Record<string, RepoGraph>;
  primaryRepoFullName?: string;
  /** Optional summary stats shown in the drawer header description. */
  stats?: { signals: number; accounts: number };
  onUpdateSignalOverride: (signalId: string, patch: SignalUserOverrides) => void;
}

type Scope = 'cluster' | 'all' | 'quarantined';

const SIGNAL_TYPES: readonly { value: SignalType; label: string }[] = [
  { value: 'churn_risk', label: 'Churn risk' },
  { value: 'blocker', label: 'Blocker' },
  { value: 'workflow_friction', label: 'Workflow friction' },
  { value: 'feature_request', label: 'Feature request' },
];

const RELATIONS: readonly { value: CapabilityRelation; label: string }[] = [
  { value: 'bug_in_existing_flow', label: 'Bug in existing flow' },
  { value: 'missing_capability', label: 'Missing capability' },
  { value: 'user_misunderstanding', label: 'User misunderstanding' },
];

const SELECT_CLASS =
  'focus-ring h-7 rounded-md bg-surface-hover px-2 text-meta text-fg transition-colors hover:bg-line';

type TranscriptPiece = { kind: 'text'; text: string } | { kind: 'span'; id: string; text: string };

/**
 * Slices `buffer` into plain-text and verified-signal pieces. Spans are sorted by start;
 * overlapping spans are clamped to the previous end (or skipped when fully covered), so the
 * concatenation of all pieces always equals `buffer`.
 */
function buildTranscript(buffer: string, signals: SignalUnit[]): TranscriptPiece[] {
  const spans = signals
    .filter((s) => s.verified)
    .map((s) => ({
      id: s.id,
      start: Math.max(0, s.sourceOffset[0]),
      end: Math.min(buffer.length, s.sourceOffset[1]),
    }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const pieces: TranscriptPiece[] = [];
  let cursor = 0;
  for (const span of spans) {
    const start = Math.max(span.start, cursor);
    if (span.end <= start) continue;
    if (start > cursor) pieces.push({ kind: 'text', text: buffer.slice(cursor, start) });
    pieces.push({ kind: 'span', id: span.id, text: buffer.slice(start, span.end) });
    cursor = span.end;
  }
  if (cursor < buffer.length) pieces.push({ kind: 'text', text: buffer.slice(cursor) });
  return pieces;
}

interface SignalCardProps {
  signal: SignalUnit;
  active: boolean;
  manifest: readonly string[];
  primaryRepoFullName: string;
  datalistId: string;
  onLocate: () => void;
  onUpdate: (patch: SignalUserOverrides) => void;
}

function SignalCard({ signal, active, manifest, primaryRepoFullName, datalistId, onLocate, onUpdate }: SignalCardProps) {
  const effective = getEffectiveSignal(signal);
  const [moduleDraft, setModuleDraft] = useState('');
  const overrideKeys = Object.keys(signal.userOverrides ?? {}) as (keyof SignalUserOverrides)[];

  function addModule() {
    const next = moduleDraft.trim();
    setModuleDraft('');
    const key = modulePathKey(next, primaryRepoFullName);
    if (!next || effective.mappedModules.some((m) => modulePathKey(m, primaryRepoFullName) === key)) return;
    onUpdate({ mappedModules: [...effective.mappedModules, next] });
  }

  function resetOverrides() {
    const patch: SignalUserOverrides = {};
    for (const key of overrideKeys) patch[key] = undefined;
    onUpdate(patch);
  }

  return (
    <article
      data-signal-card={signal.id}
      className={cn(
        'rounded-xl bg-surface p-4 transition-shadow',
        active ? 'shadow-[0_0_0_2px_#2563EB]' : 'shadow-paper',
      )}
    >
      <blockquote className={cn('quote', effective.excluded && 'text-fg-subtle line-through')}>“{signal.verbatimQuote}”</blockquote>

      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-subtle">
        <MonoText tone="info">[{signal.id}]</MonoText>
        {signal.verified ? (
          <Badge tone="success" dot>
            Verified
          </Badge>
        ) : (
          <Badge tone="warning" dot>
            Quarantined
          </Badge>
        )}
        {signal.duplicateOfId && (
          <Badge tone="neutral" mono>
            dup of {signal.duplicateOfId}
          </Badge>
        )}
        <span>{signal.sourceLabel}</span>
        <MonoText tone="subtle" truncate className="min-w-0 max-w-[16rem]" title={signal.authorId ?? undefined}>
          {signal.authorId ?? 'Anonymous'}
        </MonoText>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={!signal.verified}
          onClick={onLocate}
          aria-label={`Locate ${signal.id} in transcript`}
        >
          <Crosshair className="size-3.5" aria-hidden="true" />
          Locate
        </Button>
      </div>
      {!signal.verified && signal.quarantineReason && <p className="mt-1.5 text-meta text-warning">{signal.quarantineReason}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <select
          aria-label={`Type for ${signal.id}`}
          className={SELECT_CLASS}
          value={effective.type}
          onChange={(e) => onUpdate({ type: e.target.value as SignalType })}
        >
          {SIGNAL_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>

        <SegmentedControl
          size="sm"
          aria-label={`Segment for ${signal.id}`}
          value={effective.segment}
          onChange={(segment) => segment !== effective.segment && onUpdate({ segment })}
          options={[
            { value: 'enterprise', label: 'Enterprise', badge: '1.5x' },
            { value: 'default', label: 'Default', badge: '1.0x' },
          ]}
        />

        <select
          aria-label={`Capability relation for ${signal.id}`}
          className={SELECT_CLASS}
          value={effective.capabilityRelation}
          onChange={(e) => onUpdate({ capabilityRelation: e.target.value as CapabilityRelation })}
        >
          {RELATIONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          aria-pressed={!!effective.excluded}
          aria-label={`Score inclusion for ${signal.id}`}
          onClick={() => onUpdate({ excluded: !effective.excluded })}
          className={cn(
            'focus-ring h-7 rounded-md px-2 text-meta font-medium transition-colors',
            effective.excluded ? 'bg-warning-bg text-warning' : 'bg-surface-hover text-fg-muted hover:bg-line hover:text-fg',
          )}
        >
          {effective.excluded ? 'Excluded' : 'Included in Score'}
        </button>

        {overrideKeys.length > 0 && (
          <Button size="sm" variant="ghost" onClick={resetOverrides}>
            <RotateCcw className="size-3" aria-hidden="true" />
            Reset Overrides
          </Button>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {effective.mappedModules.map((module) => {
          const { repoFullName, path } = splitRepoPath(module, primaryRepoFullName);
          return (
            <span
              key={module}
              title={module}
              className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-md bg-surface-sunken pl-1.5 font-mono text-2xs text-fg-muted"
            >
              <RepoChip repoFullName={repoFullName} />
              <span className="truncate">{path}</span>
              <button
                type="button"
                aria-label={`Remove ${module} from ${signal.id}`}
                onClick={() => onUpdate({ mappedModules: effective.mappedModules.filter((m) => m !== module) })}
                className="focus-ring rounded px-1 text-fg-subtle hover:text-fg"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          );
        })}
        <Input
          mono
          list={manifest.length > 0 ? datalistId : undefined}
          aria-label={`Add module to ${signal.id}`}
          placeholder="+ module path"
          value={moduleDraft}
          onChange={(e) => setModuleDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            addModule();
          }}
          className="h-7 w-44 px-2"
        />
      </div>
    </article>
  );
}

/** Slide-over: verbatim transcript with exact-span highlighting (Region A) + editable signal cards (Region B). */
export function EvidenceDrawer({
  open,
  onClose,
  latestRun,
  signals,
  highlightedSignalId,
  onSelectSignal,
  activeCluster,
  repoGraphs,
  primaryRepoFullName = '',
  stats,
  onUpdateSignalOverride,
}: EvidenceDrawerProps) {
  const datalistId = useId();
  const manifest = useMemo(
    () =>
      mergeRepoManifests(
        Object.fromEntries(Object.entries(repoGraphs ?? {}).map(([repo, graph]) => [repo, graph.canonicalManifest])),
        { qualifySingleRepo: false },
      ),
    [repoGraphs],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState<Scope>(activeCluster ? 'cluster' : 'all');
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(highlightedSignalId);
  const [syncedHighlight, setSyncedHighlight] = useState<string | null>(highlightedSignalId);

  const signalsById = useMemo(() => new Map(signals.map((s) => [s.id, s])), [signals]);
  const clusterIds = useMemo(() => new Set(activeCluster?.signalIds ?? []), [activeCluster]);
  const unverifiedCount = signals.filter((s) => !s.verified).length;
  const effectiveScope: Scope =
    scope === 'cluster' && !activeCluster ? 'all' : scope === 'quarantined' && unverifiedCount === 0 ? 'all' : scope;

  /** Widens the scope filter when `id` would otherwise be hidden from the cards list. */
  function revealScope(id: string) {
    const signal = signalsById.get(id);
    if (!signal) return;
    if (effectiveScope === 'cluster' && !clusterIds.has(id)) setScope('all');
    if (effectiveScope === 'quarantined' && signal.verified) setScope('all');
  }

  if (highlightedSignalId !== syncedHighlight) {
    setSyncedHighlight(highlightedSignalId);
    setActiveId(highlightedSignalId);
    if (highlightedSignalId) revealScope(highlightedSignalId);
  }

  function select(id: string) {
    setActiveId(id);
    revealScope(id);
    onSelectSignal?.(id);
  }

  useEffect(() => {
    if (!open || !activeId) return;
    const targets = rootRef.current?.querySelectorAll<HTMLElement>('[data-signal-span],[data-signal-card]') ?? [];
    for (const el of targets) {
      if (el.dataset.signalSpan === activeId || el.dataset.signalCard === activeId) {
        el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      }
    }
  }, [open, activeId]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return signals.filter((s) => {
      if (effectiveScope === 'cluster' && !clusterIds.has(s.id)) return false;
      if (effectiveScope === 'quarantined' && s.verified) return false;
      if (!needle) return true;
      return [s.verbatimQuote, s.sourceLabel, s.authorId ?? '', s.id].some((v) => v.toLowerCase().includes(needle));
    });
  }, [signals, effectiveScope, clusterIds, query]);

  const transcript = useMemo(
    () => (latestRun ? buildTranscript(latestRun.scrubbedBuffer, signals) : []),
    [latestRun, signals],
  );

  const scopeOptions = [
    ...(activeCluster ? [{ value: 'cluster' as const, label: `Active Cluster (${clusterIds.size})` }] : []),
    { value: 'all' as const, label: `All Signals (${signals.length})` },
    ...(unverifiedCount > 0 ? [{ value: 'quarantined' as const, label: `Quarantined (${unverifiedCount})` }] : []),
  ];

  return (
    <DrawerShell
      open={open}
      onClose={onClose}
      width="xxl"
      title="Evidence"
      description={
        stats
          ? `${stats.signals} signals · ${stats.accounts} accounts — every highlighted span is an exact match in the scrubbed feedback.`
          : 'Every highlighted span is an exact match in the scrubbed feedback.'
      }
    >
      <div ref={rootRef} className="space-y-4">
        <div className="sticky -top-4 z-10 -mx-6 -mt-4 space-y-2 bg-surface px-6 pb-3 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              size="sm"
              aria-label="Evidence scope"
              value={effectiveScope}
              onChange={setScope}
              options={scopeOptions}
            />
            <div className="relative min-w-40 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-faint" aria-hidden="true" />
              <Input
                aria-label="Search evidence"
                placeholder="Search quotes, sources, authors…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 pl-8"
              />
            </div>
          </div>
          {latestRun && !latestRun.authorDedupVerified && (
            <p
              role="status"
              className="rounded-lg bg-warning-bg px-3 py-2 text-meta text-warning"
            >
              Unverified unique authors — deduped by text similarity
            </p>
          )}
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section aria-label="Verbatim transcript" className="lg:sticky lg:top-14 lg:self-start">
            <h3 className="mb-1.5 text-meta font-medium text-fg-subtle">Transcript</h3>
            <div
              data-testid="transcript"
              className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-xl bg-surface-sunken p-4 font-mono text-meta leading-6 text-fg-muted lg:max-h-[calc(100vh-10rem)]"
            >
              {latestRun ? (
                transcript.map((piece, i) =>
                  piece.kind === 'text' ? (
                    <span key={i}>{piece.text}</span>
                  ) : (
                    <button
                      key={i}
                      type="button"
                      data-signal-span={piece.id}
                      aria-pressed={activeId === piece.id}
                      onClick={() => select(piece.id)}
                      className={cn(
                        'focus-ring cursor-pointer whitespace-pre-wrap text-left font-mono',
                        activeId === piece.id ? 'citation-flash rounded-sm ring-2 ring-info-solid/50' : 'rounded-sm hover:ring-1 hover:ring-info-line',
                      )}
                    >
                      <mark className={cn('rounded-sm px-0.5 text-fg', activeId === piece.id ? 'bg-info/15' : 'bg-info-bg')}>
                        {piece.text}
                      </mark>
                      <sup className="ml-0.5 text-2xs text-info">[{piece.id}]</sup>
                    </button>
                  ),
                )
              ) : (
                <span className="font-sans text-fg-subtle">No feedback run yet — ingest feedback to populate the verbatim transcript.</span>
              )}
            </div>
          </section>

          <section aria-label="Signal cards" className="space-y-3">
            <h3 className="text-meta font-medium text-fg-subtle">
              Quotes <span className="tabular-nums">({visible.length})</span>
            </h3>
            {visible.length === 0 && <p className="text-meta text-fg-subtle">No quotes match this filter.</p>}
            {visible.map((signal) => (
              <SignalCard
                key={signal.id}
                signal={signal}
                active={activeId === signal.id}
                manifest={manifest}
                primaryRepoFullName={primaryRepoFullName}
                datalistId={datalistId}
                onLocate={() => select(signal.id)}
                onUpdate={(patch) => onUpdateSignalOverride(signal.id, patch)}
              />
            ))}
          </section>
        </div>

        {manifest.length > 0 && (
          <datalist id={datalistId}>
            {manifest.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
        )}
      </div>
    </DrawerShell>
  );
}
