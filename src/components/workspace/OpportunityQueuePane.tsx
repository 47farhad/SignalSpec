'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, GitMerge, Plus, Scissors, SlidersHorizontal, TriangleAlert, X } from 'lucide-react';
import type {
  CapabilityRelation,
  ClusterMutationAction,
  ClusterScoreResult,
  OpportunityCluster,
  RepoGraph,
  SignalUnit,
  StrategyLens,
} from '@/types/signalspec';
import { Badge, Button, Input, MonoText, SegmentedControl, cn, type BadgeTone } from '@/components/ui';
import { CitationChip } from '@/components/evidence/CitationChip';
import { StrategyLensSwitcher } from './StrategyLensSwitcher';

export interface OpportunityQueuePaneProps {
  rankedClusters: ClusterScoreResult[];
  clusters: OpportunityCluster[];
  activeLens: StrategyLens;
  onLensChange: (lens: StrategyLens) => void;
  selectedClusterId: string | null;
  onSelectCluster: (clusterId: string) => void;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (signalId: string) => void;
  repoGraph: RepoGraph | null;
  onClusterAction: (action: ClusterMutationAction) => void;
  emptyState?: ReactNode;
}

export const CAPABILITY_LABELS: Record<CapabilityRelation, { label: string; tone: BadgeTone }> = {
  bug_in_existing_flow: { label: 'Bug in Flow', tone: 'danger' },
  missing_capability: { label: 'Missing Capability', tone: 'neutral' },
  user_misunderstanding: { label: 'User Misunderstanding', tone: 'neutral' },
};

const MAX_CARD_CHIPS = 5;
const DELTA_VISIBLE_MS = 2800;

type RankState = { key: string; ranks: Record<string, number>; deltas: Record<string, number> };

function rankMap(ranked: ClusterScoreResult[]): Record<string, number> {
  return Object.fromEntries(ranked.map((r) => [r.clusterId, r.rank]));
}

/** FLIP: cards glide from their previous offset whenever the rank order changes. */
function useReorderAnimation(listRef: RefObject<HTMLOListElement | null>, orderKey: string) {
  const positionsRef = useRef(new Map<string, number>());
  const lastKeyRef = useRef(orderKey);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const reordered = lastKeyRef.current !== orderKey;
    lastKeyRef.current = orderKey;
    const next = new Map<string, number>();
    for (const el of list.querySelectorAll<HTMLElement>('[data-cluster-id]')) {
      const id = el.dataset.clusterId;
      if (!id) continue;
      next.set(id, el.offsetTop);
      const prev = positionsRef.current.get(id);
      if (!reordered || prev === undefined || prev === el.offsetTop) continue;
      el.style.transition = 'none';
      el.style.transform = `translateY(${prev - el.offsetTop}px)`;
      void el.getBoundingClientRect();
      el.style.transition = 'transform 360ms cubic-bezier(0.2, 0.8, 0.2, 1)';
      el.style.transform = '';
    }
    positionsRef.current = next;
  });
}

export function OpportunityQueuePane({
  rankedClusters,
  clusters,
  activeLens,
  onLensChange,
  selectedClusterId,
  onSelectCluster,
  signalsById,
  onSelectCitation,
  repoGraph,
  onClusterAction,
  emptyState,
}: OpportunityQueuePaneProps) {
  const clustersById = useMemo(() => new Map(clusters.map((c) => [c.id, c])), [clusters]);
  const [overrideClusterId, setOverrideClusterId] = useState<string | null>(null);

  // Rank-movement deltas, recomputed whenever the ranking changes (lens switch or override).
  const rankKey = rankedClusters.map((r) => `${r.clusterId}:${r.rank}`).join('|');
  const [rankState, setRankState] = useState<RankState>(() => ({ key: rankKey, ranks: rankMap(rankedClusters), deltas: {} }));
  if (rankState.key !== rankKey) {
    const ranks = rankMap(rankedClusters);
    const deltas: Record<string, number> = {};
    for (const [id, rank] of Object.entries(ranks)) {
      const prev = rankState.ranks[id];
      if (prev !== undefined && prev !== rank) deltas[id] = prev - rank;
    }
    setRankState({ key: rankKey, ranks, deltas });
  }
  useEffect(() => {
    if (Object.keys(rankState.deltas).length === 0) return;
    const timer = setTimeout(() => setRankState((s) => ({ ...s, deltas: {} })), DELTA_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [rankState.deltas]);

  const listRef = useRef<HTMLOListElement>(null);
  useReorderAnimation(listRef, rankedClusters.map((r) => r.clusterId).join('|'));

  return (
    <section aria-label="Prioritized opportunity queue" className="flex flex-col">
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-line bg-canvas/95 px-4 py-3 backdrop-blur">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">Opportunity Queue</h2>
          <MonoText tone="subtle" className="text-2xs">
            {rankedClusters.length} clusters
          </MonoText>
        </div>
        <StrategyLensSwitcher value={activeLens} onChange={onLensChange} />
        <p className="font-mono text-2xs text-fg-subtle">
          Priority = Σ(w<sub>type</sub> · w<sub>seg</sub>) / E<sup>α</sup>
        </p>
      </div>

      {rankedClusters.length === 0 ? (
        emptyState
      ) : (
        <ol ref={listRef} className="flex flex-col gap-2 p-3">
          {rankedClusters.map((score) => {
            const cluster = clustersById.get(score.clusterId);
            if (!cluster) return null;
            return (
              <li key={cluster.id} data-cluster-id={cluster.id} className="relative">
                <ClusterCard
                  cluster={cluster}
                  score={score}
                  delta={rankState.deltas[cluster.id] ?? 0}
                  selected={cluster.id === selectedClusterId}
                  onSelect={() => onSelectCluster(cluster.id)}
                  signalsById={signalsById}
                  onSelectCitation={onSelectCitation}
                  overrideOpen={overrideClusterId === cluster.id}
                  onToggleOverride={() => setOverrideClusterId((id) => (id === cluster.id ? null : cluster.id))}
                  repoGraph={repoGraph}
                  otherClusters={clusters.filter((c) => c.id !== cluster.id)}
                  onClusterAction={(action) => {
                    onClusterAction(action);
                    if (action.action === 'merge') {
                      setOverrideClusterId(null);
                      onSelectCluster(action.targetClusterId);
                    }
                  }}
                />
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Cluster card
// ---------------------------------------------------------------------------

interface ClusterCardProps {
  cluster: OpportunityCluster;
  score: ClusterScoreResult;
  delta: number;
  selected: boolean;
  onSelect: () => void;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (signalId: string) => void;
  overrideOpen: boolean;
  onToggleOverride: () => void;
  repoGraph: RepoGraph | null;
  otherClusters: OpportunityCluster[];
  onClusterAction: (action: ClusterMutationAction) => void;
}

export function EffortBadge({ effort }: { effort: ClusterScoreResult['effort'] }) {
  return effort.stage === 'verified' ? (
    <Badge mono tone="success" title="Verified from Stage 4 impacted files">
      Verified E1 {effort.score.toFixed(1)}
    </Badge>
  ) : (
    <Badge mono title="Provisional from mapped modules">
      Est. E0 {effort.score.toFixed(1)}
    </Badge>
  );
}

function RankDelta({ delta }: { delta: number }) {
  if (delta === 0) return null;
  const up = delta > 0;
  return (
    <span
      className={cn(
        'inline-flex animate-fade-in items-center gap-0.5 rounded px-1 font-mono text-2xs tabular-nums',
        up ? 'bg-sky-400/10 text-sky-300' : 'bg-white/[0.04] text-fg-subtle',
      )}
      aria-label={up ? `Moved up ${delta}` : `Moved down ${-delta}`}
    >
      {up ? <ArrowUp className="size-2.5" aria-hidden="true" /> : <ArrowDown className="size-2.5" aria-hidden="true" />}
      {Math.abs(delta)}
    </span>
  );
}

function ClusterCard({
  cluster,
  score,
  delta,
  selected,
  onSelect,
  signalsById,
  onSelectCitation,
  overrideOpen,
  onToggleOverride,
  repoGraph,
  otherClusters,
  onClusterAction,
}: ClusterCardProps) {
  const capability = CAPABILITY_LABELS[cluster.dominantCapabilityRelation];
  const chips = cluster.signalIds.slice(0, MAX_CARD_CHIPS);

  return (
    <article
      className={cn(
        'group rounded-xl border bg-surface transition-colors duration-150',
        selected ? 'border-sky-400/40 bg-surface-raised shadow-[inset_2px_0_0_rgba(56,189,248,0.8)]' : 'border-line hover:border-line-strong',
      )}
    >
      <button type="button" onClick={onSelect} aria-current={selected || undefined} className="focus-ring block w-full rounded-xl px-3.5 pb-2 pt-3 text-left">
        <div className="flex items-start gap-2.5">
          <span className={cn('mt-px font-mono text-xs tabular-nums', selected ? 'text-sky-300' : 'text-fg-subtle')}>#{score.rank}</span>
          <h3 className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-fg">{cluster.title}</h3>
          <RankDelta delta={delta} />
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-6">
          <span className="inline-flex h-5 items-center gap-1 rounded border border-line bg-canvas px-1.5 font-mono text-2xs tabular-nums">
            <span className="text-fg-subtle">P</span>
            <span className="text-fg">{score.priorityScore.toFixed(2)}</span>
          </span>
          <EffortBadge effort={score.effort} />
          <Badge mono title="Deduplicated accounts">
            {score.effectiveAccountCount} accts
          </Badge>
          <Badge tone={capability.tone}>{capability.label}</Badge>
        </div>
        {cluster.contradiction && (
          <div className="mt-2 pl-6">
            <Badge tone="warning" className="max-w-full">
              <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Contradiction: {cluster.contradiction.sideALabel} vs {cluster.contradiction.sideBLabel}
              </span>
            </Badge>
          </div>
        )}
      </button>

      <div className="flex items-center gap-1 px-3.5 pb-2.5 pl-[38px]">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          {chips.map((id) => (
            <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
          ))}
          {cluster.signalIds.length > chips.length && (
            <span className="font-mono text-2xs text-fg-subtle">+{cluster.signalIds.length - chips.length}</span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleOverride}
          aria-expanded={overrideOpen}
          className={cn(
            'focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-2xs text-fg-subtle transition-all hover:bg-surface-hover hover:text-fg',
            selected || overrideOpen ? 'opacity-100' : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100',
          )}
        >
          <SlidersHorizontal className="size-3" aria-hidden="true" />
          Edit / Override
          <ChevronDown className={cn('size-3 transition-transform', overrideOpen && 'rotate-180')} aria-hidden="true" />
        </button>
      </div>

      {overrideOpen && (
        <OverridePanel
          cluster={cluster}
          score={score}
          signalsById={signalsById}
          repoGraph={repoGraph}
          otherClusters={otherClusters}
          onClusterAction={onClusterAction}
        />
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Inline human overrides
// ---------------------------------------------------------------------------

type OverrideTab = 'modules' | 'merge' | 'split';

interface OverridePanelProps {
  cluster: OpportunityCluster;
  score: ClusterScoreResult;
  signalsById: Record<string, SignalUnit>;
  repoGraph: RepoGraph | null;
  otherClusters: OpportunityCluster[];
  onClusterAction: (action: ClusterMutationAction) => void;
}

const selectClasses =
  'focus-ring h-8 w-full min-w-0 rounded-md border border-line bg-canvas px-2 text-xs text-fg transition-colors hover:border-line-strong';

function OverridePanel(props: OverridePanelProps) {
  const [tab, setTab] = useState<OverrideTab>('modules');
  return (
    <div className="animate-fade-in border-t border-line px-3.5 py-3">
      <SegmentedControl
        aria-label="Override type"
        size="sm"
        fullWidth
        value={tab}
        onChange={setTab}
        options={[
          { value: 'modules', label: 'Modules', badge: props.cluster.mappedModules.length },
          { value: 'merge', label: 'Merge', disabled: props.otherClusters.length === 0 },
          { value: 'split', label: 'Split', disabled: props.cluster.signalIds.length < 2 },
        ]}
      />
      <div className="mt-3">
        {tab === 'modules' && <ModulesEditor {...props} />}
        {tab === 'merge' && <MergeEditor {...props} />}
        {tab === 'split' && <SplitEditor {...props} />}
      </div>
    </div>
  );
}

function ModulesEditor({ cluster, score, repoGraph, onClusterAction }: OverridePanelProps) {
  const [query, setQuery] = useState('');
  const manifest = useMemo(() => repoGraph?.canonicalManifest ?? [], [repoGraph]);
  const manifestSet = useMemo(() => new Set(manifest), [manifest]);
  const modules = cluster.mappedModules;

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return manifest.filter((p) => p.toLowerCase().includes(q) && !modules.includes(p)).slice(0, 6);
  }, [query, manifest, modules]);

  const commit = (mappedModules: string[]) => onClusterAction({ action: 'update_modules', clusterId: cluster.id, mappedModules });
  const add = (path: string) => {
    const value = path.trim();
    if (!value || modules.includes(value)) return;
    commit([...modules, value]);
    setQuery('');
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between text-2xs text-fg-subtle">
        <span>Mapped modules drive E0 live</span>
        <EffortBadge effort={score.effort} />
      </div>
      <ul className="flex flex-col gap-1">
        {modules.map((path) => (
          <li key={path} className="group/row flex items-center gap-2 rounded-md bg-canvas px-2 py-1">
            <MonoText tone="muted" className="min-w-0 flex-1 break-all text-2xs" title={path}>
              {path}
            </MonoText>
            {repoGraph && !manifestSet.has(path) && <Badge tone="warning">Not in manifest</Badge>}
            <button
              type="button"
              onClick={() => commit(modules.filter((m) => m !== path))}
              aria-label={`Remove ${path}`}
              className="focus-ring rounded p-0.5 text-fg-subtle transition-colors hover:text-rose-300"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </li>
        ))}
        {modules.length === 0 && <li className="text-2xs text-fg-subtle">No modules mapped.</li>}
      </ul>
      <form
        className="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          add(suggestions[0] ?? query);
        }}
      >
        <Input mono aria-label="Add module path" placeholder="Search manifest or type a path" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8" />
        <Button type="submit" size="sm" variant="secondary" disabled={!query.trim()} className="h-8">
          <Plus className="size-3.5" aria-hidden="true" />
          Add
        </Button>
      </form>
      {suggestions.length > 0 && (
        <ul className="flex flex-col overflow-hidden rounded-md border border-line">
          {suggestions.map((path) => (
            <li key={path}>
              <button
                type="button"
                onClick={() => add(path)}
                className="focus-ring block w-full break-all px-2 py-1 text-left font-mono text-2xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                {path}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MergeEditor({ cluster, otherClusters, onClusterAction }: OverridePanelProps) {
  const [targetId, setTargetId] = useState(otherClusters[0]?.id ?? '');
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-2xs leading-relaxed text-fg-subtle">
        Absorb <MonoText tone="muted" className="text-2xs">{cluster.id}</MonoText> and its {cluster.signalIds.length} signals into another
        cluster. Modules are unioned and the score recomputes instantly.
      </p>
      <select aria-label="Merge target cluster" value={targetId} onChange={(e) => setTargetId(e.target.value)} className={selectClasses}>
        {otherClusters.map((c) => (
          <option key={c.id} value={c.id}>
            {c.id} · {c.title}
          </option>
        ))}
      </select>
      <Button
        size="sm"
        variant="secondary"
        disabled={!targetId}
        onClick={() => onClusterAction({ action: 'merge', sourceClusterId: cluster.id, targetClusterId: targetId })}
      >
        <GitMerge className="size-3.5" aria-hidden="true" />
        Merge into {targetId}
      </Button>
    </div>
  );
}

function SplitEditor({ cluster, signalsById, otherClusters, onClusterAction }: OverridePanelProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const [destination, setDestination] = useState<string>('new');
  const [title, setTitle] = useState('');

  const toggle = (id: string) => setPicked((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  const valid = picked.length > 0 && picked.length < cluster.signalIds.length;

  function submit() {
    if (!valid) return;
    onClusterAction(
      destination === 'new'
        ? { action: 'split', sourceClusterId: cluster.id, signalIds: picked, newClusterTitle: title.trim() || `${cluster.title} (split)` }
        : { action: 'split', sourceClusterId: cluster.id, signalIds: picked, targetClusterId: destination },
    );
    setPicked([]);
    setTitle('');
  }

  return (
    <div className="flex flex-col gap-2.5">
      <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
        {cluster.signalIds.map((id) => (
          <li key={id}>
            <label className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-surface-hover">
              <input type="checkbox" checked={picked.includes(id)} onChange={() => toggle(id)} className="mt-0.5 accent-sky-400" />
              <MonoText tone="info" className="text-2xs">
                {id}
              </MonoText>
              <span className="line-clamp-2 min-w-0 flex-1 text-2xs leading-relaxed text-fg-muted">{signalsById[id]?.verbatimQuote ?? '—'}</span>
            </label>
          </li>
        ))}
      </ul>
      <select aria-label="Split destination" value={destination} onChange={(e) => setDestination(e.target.value)} className={selectClasses}>
        <option value="new">New cluster</option>
        {otherClusters.map((c) => (
          <option key={c.id} value={c.id}>
            Move to {c.id} · {c.title}
          </option>
        ))}
      </select>
      {destination === 'new' && (
        <Input aria-label="New cluster title" placeholder="New cluster title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-8 text-xs" />
      )}
      <Button size="sm" variant="secondary" disabled={!valid} onClick={submit}>
        <Scissors className="size-3.5" aria-hidden="true" />
        Split {picked.length || ''} signal{picked.length === 1 ? '' : 's'} out
      </Button>
      {picked.length > 0 && !valid && <p className="text-2xs text-amber-300">Leave at least one signal in {cluster.id}.</p>}
    </div>
  );
}
