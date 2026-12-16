'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Crosshair, RotateCcw, X } from 'lucide-react';
import type {
  CapabilityRelation,
  OpportunityCluster,
  RepoGraph,
  SignalRunDoc,
  SignalType,
  SignalUnit,
  SignalUserOverrides,
} from '@/types/signalspec';
import { getEffectiveSignal } from '@/lib/engine';
import { Badge, Button, DrawerShell, Input, MonoText, SegmentedControl, cn } from '@/components/ui';

export interface EvidenceDrawerProps {
  open: boolean;
  onClose: () => void;
  latestRun: SignalRunDoc | null;
  signals: SignalUnit[];
  highlightedSignalId: string | null;
  onSelectSignal?: (signalId: string | null) => void;
  activeCluster?: OpportunityCluster | null;
  repoGraph?: RepoGraph | null;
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
  'focus-ring h-6 rounded-md border border-line bg-canvas px-1.5 text-xs text-fg hover:border-line-strong';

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
  datalistId: string;
  onLocate: () => void;
  onUpdate: (patch: SignalUserOverrides) => void;
}

function SignalCard({ signal, active, manifest, datalistId, onLocate, onUpdate }: SignalCardProps) {
  const effective = getEffectiveSignal(signal);
  const [moduleDraft, setModuleDraft] = useState('');
  const overrideKeys = Object.keys(signal.userOverrides ?? {}) as (keyof SignalUserOverrides)[];

  function addModule() {
    const next = moduleDraft.trim();
    setModuleDraft('');
    if (!next || effective.mappedModules.includes(next)) return;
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
        'rounded-lg border bg-surface-raised p-3 transition-colors',
        active ? 'border-sky-400/60 ring-1 ring-sky-400/50' : 'border-line',
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <MonoText tone="info">[{signal.id}]</MonoText>
        {signal.verified ? (
          <Badge tone="success">Verified</Badge>
        ) : (
          <Badge tone="warning">Quarantined</Badge>
        )}
        {signal.duplicateOfId && (
          <Badge tone="neutral" mono>
            dup of {signal.duplicateOfId}
          </Badge>
        )}
        <span className="text-2xs text-fg-subtle">{signal.sourceLabel}</span>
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
          Locate in Transcript
        </Button>
      </div>

      <blockquote
        className={cn(
          'mt-2 text-[13px] leading-relaxed text-fg',
          effective.excluded && 'text-fg-subtle line-through opacity-60',
        )}
      >
        “{signal.verbatimQuote}”
      </blockquote>
      {!signal.verified && signal.quarantineReason && (
        <p className="mt-1.5 text-2xs leading-relaxed text-amber-300">{signal.quarantineReason}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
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
            'focus-ring h-6 rounded-md border px-2 text-xs font-medium transition-colors',
            effective.excluded
              ? 'border-amber-400/25 bg-amber-400/10 text-amber-300'
              : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg',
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
        {effective.mappedModules.map((path) => (
          <span
            key={path}
            title={path}
            className="inline-flex h-5 min-w-0 max-w-full items-center gap-1 rounded border border-line bg-canvas pl-1.5 font-mono text-2xs text-fg-muted"
          >
            <span className="truncate">{path}</span>
            <button
              type="button"
              aria-label={`Remove ${path} from ${signal.id}`}
              onClick={() => onUpdate({ mappedModules: effective.mappedModules.filter((m) => m !== path) })}
              className="focus-ring rounded px-1 text-fg-subtle hover:text-fg"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}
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
          className="h-6 w-44 px-2"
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
  repoGraph,
  onUpdateSignalOverride,
}: EvidenceDrawerProps) {
  const datalistId = useId();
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
      width="xl"
      title="Evidence"
      description="Verbatim customer evidence — every highlighted span is an exact match in the scrubbed buffer."
    >
      <div ref={rootRef} className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              size="sm"
              aria-label="Evidence scope"
              value={effectiveScope}
              onChange={setScope}
              options={scopeOptions}
            />
            <Input
              aria-label="Search evidence"
              placeholder="Search quotes, sources, authors…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 min-w-40 flex-1"
            />
          </div>
          {latestRun && !latestRun.authorDedupVerified && (
            <p
              role="status"
              className="rounded-md border border-amber-400/20 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-300"
            >
              Unverified unique authors — deduped by text similarity
            </p>
          )}
        </div>

        <section aria-label="Verbatim transcript">
          <h3 className="mb-1.5 text-2xs font-medium uppercase tracking-wider text-fg-subtle">Transcript</h3>
          <div
            data-testid="transcript"
            className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-relaxed text-fg-muted"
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
                      activeId === piece.id ? 'citation-flash rounded-sm ring-2 ring-sky-400/70' : 'rounded-sm hover:ring-1 hover:ring-sky-400/40',
                    )}
                  >
                    <mark className={cn('rounded-sm text-fg', activeId === piece.id ? 'bg-sky-400/20' : 'bg-sky-400/[0.08]')}>
                      {piece.text}
                    </mark>
                    <sup className="ml-0.5 text-2xs text-sky-300">[{piece.id}]</sup>
                  </button>
                ),
              )
            ) : (
              <span className="font-sans text-fg-subtle">No feedback run yet — ingest feedback to populate the verbatim transcript.</span>
            )}
          </div>
        </section>

        <section aria-label="Signal cards" className="space-y-2">
          <h3 className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">
            Signals <span className="tabular-nums">({visible.length})</span>
          </h3>
          {visible.length === 0 && <p className="text-xs text-fg-subtle">No signals match this filter.</p>}
          {visible.map((signal) => (
            <SignalCard
              key={signal.id}
              signal={signal}
              active={activeId === signal.id}
              manifest={repoGraph?.canonicalManifest ?? []}
              datalistId={datalistId}
              onLocate={() => select(signal.id)}
              onUpdate={(patch) => onUpdateSignalOverride(signal.id, patch)}
            />
          ))}
        </section>

        {repoGraph && (
          <datalist id={datalistId}>
            {repoGraph.canonicalManifest.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
        )}
      </div>
    </DrawerShell>
  );
}
