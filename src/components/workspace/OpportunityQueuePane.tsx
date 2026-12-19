'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, GitMerge, Plus, Scissors, SlidersHorizontal, TriangleAlert, X } from 'lucide-react';
import type {
  CapabilityRelation,
  ClusterMutationAction,
  ClusterScoreResult,
  OpportunityCluster,
  SignalType,
  SignalUnit,
  SinceLastVisitSummary,
  StrategyLens,
} from '@/types/signalspec';
import { EFFORT_CONSTANTS, SEGMENT_WEIGHTS, STRATEGY_LENS_CONFIG } from '@/lib/constants';
import { Badge, Button, Input, MonoText, SegmentedControl, cn, type BadgeTone } from '@/components/ui';
import { CitationChip } from '@/components/evidence/CitationChip';
import { RepoChip, modulePathKey, repoKey, splitRepoPath } from '@/components/projects/RepoChip';
import { ImpactMap } from './ImpactMap';
import { SinceLastVisitBar } from './SinceLastVisitBar';
import { StrategyLensSwitcher } from './StrategyLensSwitcher';
import { fixSizeLabel, rankMoveReason } from './rankReason';

export interface OpportunityQueuePaneProps {
  rankedClusters: ClusterScoreResult[];
  clusters: OpportunityCluster[];
  activeLens: StrategyLens;
  onLensChange: (lens: StrategyLens) => void;
  selectedClusterId: string | null;
  onSelectCluster: (clusterId: string) => void;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (signalId: string) => void;
  /** Canonical manifest paths (qualified `owner/repo:path` once a project has several repos). */
  manifest: string[];
  primaryRepoFullName: string;
  onClusterAction: (action: ClusterMutationAction) => void;
  /** Changes processed since the user's last visit; `null` once dismissed. */
  sinceLastVisit?: SinceLastVisitSummary | null;
  onDismissSinceLastVisit?: () => void;
  demo?: boolean;
  /** Cap visible rows until "Show all N issues" is clicked. */
  initialLimit?: number;
  emptyState?: ReactNode;
}

/** Row markers for the issues that changed since the last visit (rank change is measured on the Balanced lens). */
interface VisitMarkers {
  isNew: boolean;
  addedSignals: number;
  movedBy: number;
}

export const CAPABILITY_LABELS: Record<CapabilityRelation, { label: string; tone: BadgeTone }> = {
  bug_in_existing_flow: { label: 'Bug in flow', tone: 'danger' },
  missing_capability: { label: 'Missing capability', tone: 'neutral' },
  user_misunderstanding: { label: 'User misunderstanding', tone: 'neutral' },
};

const MAX_CARD_CHIPS = 5;
const DELTA_VISIBLE_MS = 2800;

type RankState = {
  key: string;
  lens: StrategyLens;
  ranks: Record<string, number>;
  deltas: Record<string, number>;
  reasons: Record<string, string>;
};

type QueueView = 'list' | 'map';

const SEVERITY_ORDER: readonly SignalType[] = [
  'churn_risk',
  'blocker',
  'workflow_friction',
  'feature_request',
];

function formatSeverityCount(type: SignalType, count: number): string {
  switch (type) {
    case 'churn_risk':
      return `${count} critical`;
    case 'blocker':
      return `${count} blocked`;
    case 'workflow_friction':
      return `${count} with friction`;
    case 'feature_request':
      return `${count} ${count === 1 ? 'request' : 'requests'}`;
  }
}

function formatWeight(weight: number): string {
  return Number.isInteger(weight) ? weight.toFixed(1) : String(weight);
}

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
  manifest,
  primaryRepoFullName,
  onClusterAction,
  sinceLastVisit = null,
  onDismissSinceLastVisit,
  demo = false,
  initialLimit,
  emptyState,
}: OpportunityQueuePaneProps) {
  const clustersById = useMemo(() => new Map(clusters.map((c) => [c.id, c])), [clusters]);
  const [overrideClusterId, setOverrideClusterId] = useState<string | null>(null);
  const [rankPopoverClusterId, setRankPopoverClusterId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [view, setView] = useState<QueueView>('list');

  // Opening an issue clears its own marker for this visit; a new summary starts fresh.
  const [cleared, setCleared] = useState<{ summary: SinceLastVisitSummary | null; ids: string[] }>({ summary: sinceLastVisit, ids: [] });
  if (cleared.summary !== sinceLastVisit) setCleared({ summary: sinceLastVisit, ids: [] });
  const markersFor = (id: string): VisitMarkers | null => {
    if (!sinceLastVisit || cleared.ids.includes(id)) return null;
    const moved = activeLens === 'balanced' ? sinceLastVisit.movedIssues.find((m) => m.id === id) : undefined;
    return {
      isNew: sinceLastVisit.newIssueIds.includes(id),
      addedSignals: sinceLastVisit.grownIssues.find((g) => g.id === id)?.addedSignals ?? 0,
      movedBy: moved ? moved.fromRank - moved.toRank : 0,
    };
  };
  const selectIssue = (id: string) => {
    setCleared((prev) => ({ ...prev, ids: [...prev.ids, id] }));
    onSelectCluster(id);
  };

  // Rank-movement deltas and focus-change move reasons, recomputed whenever the ranking changes.
  const rankKey = `${activeLens}|${rankedClusters.map((r) => `${r.clusterId}:${r.rank}`).join('|')}`;
  const [rankState, setRankState] = useState<RankState>(() => ({
    key: rankKey,
    lens: activeLens,
    ranks: rankMap(rankedClusters),
    deltas: {},
    reasons: {},
  }));
  if (rankState.key !== rankKey) {
    const ranks = rankMap(rankedClusters);
    const deltas: Record<string, number> = {};
    const reasons: Record<string, string> = {};
    const focusChanged = rankState.lens !== activeLens;
    for (const score of rankedClusters) {
      const prev = rankState.ranks[score.clusterId];
      if (prev === undefined || prev === score.rank) continue;
      const delta = prev - score.rank;
      deltas[score.clusterId] = delta;
      if (focusChanged) {
        const reason = rankMoveReason(rankState.lens, activeLens, score, delta);
        if (reason) reasons[score.clusterId] = reason;
      }
    }
    setRankState({ key: rankKey, lens: activeLens, ranks, deltas, reasons });
  }
  useEffect(() => {
    if (Object.keys(rankState.deltas).length === 0) return;
    const timer = setTimeout(() => setRankState((s) => ({ ...s, deltas: {}, reasons: {} })), DELTA_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [rankState.deltas]);

  const listRef = useRef<HTMLOListElement>(null);
  useReorderAnimation(listRef, rankedClusters.map((r) => r.clusterId).join('|'));
  const hasHiddenRows = initialLimit !== undefined && !showAll && rankedClusters.length > initialLimit;
  const visibleClusters = hasHiddenRows ? rankedClusters.slice(0, initialLimit) : rankedClusters;
  const canShowMap = rankedClusters.length >= 2;
  const activeView: QueueView = canShowMap ? view : 'list';

  return (
    <section aria-label="Prioritized issues" className="flex flex-col gap-3">
      {sinceLastVisit && onDismissSinceLastVisit && (
        <SinceLastVisitBar summary={sinceLastVisit} onSelectIssue={selectIssue} onDismiss={onDismissSinceLastVisit} demo={demo} />
      )}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[13px] font-semibold text-fg">Issues</h2>
            <span className="text-meta tabular-nums text-fg-subtle">
              {rankedClusters.length} {rankedClusters.length === 1 ? 'issue' : 'issues'}
            </span>
          </div>
          <SegmentedControl
            aria-label="Issue view"
            size="sm"
            value={activeView}
            onChange={setView}
            options={[
              { value: 'list', label: 'List' },
              { value: 'map', label: 'Map', disabled: !canShowMap },
            ]}
          />
        </div>
        <StrategyLensSwitcher value={activeLens} onChange={onLensChange} />
        <p aria-live="polite" className="text-meta text-fg-subtle">
          {STRATEGY_LENS_CONFIG[activeLens].description}
        </p>
      </div>

      {rankedClusters.length === 0 ? (
        emptyState
      ) : activeView === 'map' ? (
        <ImpactMap
          rankedClusters={rankedClusters}
          clustersById={clustersById}
          selectedClusterId={selectedClusterId}
          onSelectCluster={selectIssue}
        />
      ) : (
        <>
          <ol ref={listRef} className="flex flex-col gap-0.5 pb-2">
            {visibleClusters.map((score) => {
              const cluster = clustersById.get(score.clusterId);
              if (!cluster) return null;
              return (
                <li key={cluster.id} data-cluster-id={cluster.id} className="relative">
                  <ClusterCard
                    cluster={cluster}
                    score={score}
                    delta={rankState.deltas[cluster.id] ?? 0}
                    moveReason={rankState.reasons[cluster.id] ?? null}
                    markers={markersFor(cluster.id)}
                    selected={cluster.id === selectedClusterId}
                    onSelect={() => selectIssue(cluster.id)}
                    signalsById={signalsById}
                    onSelectCitation={onSelectCitation}
                    rankPopoverOpen={rankPopoverClusterId === cluster.id}
                    onToggleRankPopover={() => setRankPopoverClusterId((id) => (id === cluster.id ? null : cluster.id))}
                    onCloseRankPopover={() => setRankPopoverClusterId((id) => (id === cluster.id ? null : id))}
                    overrideOpen={overrideClusterId === cluster.id}
                    onToggleOverride={() => setOverrideClusterId((id) => (id === cluster.id ? null : cluster.id))}
                    manifest={manifest}
                    primaryRepoFullName={primaryRepoFullName}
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
          {hasHiddenRows && (
            <div className="pt-1">
              <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
                Show all {rankedClusters.length} issues
              </Button>
            </div>
          )}
        </>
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
  moveReason: string | null;
  markers: VisitMarkers | null;
  selected: boolean;
  onSelect: () => void;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (signalId: string) => void;
  rankPopoverOpen: boolean;
  onToggleRankPopover: () => void;
  onCloseRankPopover: () => void;
  overrideOpen: boolean;
  onToggleOverride: () => void;
  manifest: string[];
  primaryRepoFullName: string;
  otherClusters: OpportunityCluster[];
  onClusterAction: (action: ClusterMutationAction) => void;
}

export function EffortBadge({ effort }: { effort: ClusterScoreResult['effort'] }) {
  return effort.stage === 'verified' ? (
    <span className="tabular-nums text-success" title="Verified from impacted files">
      Verified E1 {effort.score.toFixed(1)}
    </span>
  ) : (
    <span className="tabular-nums" title="Estimated from mapped modules">
      Est. E0 {effort.score.toFixed(1)}
    </span>
  );
}

function RankDelta({
  delta,
  sinceVisit = false,
  reason = null,
}: {
  delta: number;
  sinceVisit?: boolean;
  reason?: string | null;
}) {
  if (delta === 0) return null;
  const suffix = sinceVisit ? ' since your last visit' : '';
  const up = delta > 0;
  const ariaLabel = `${up ? `Moved up ${delta}` : `Moved down ${-delta}`}${suffix}${reason ? `: ${reason}` : ''}`;
  return (
    <span className="inline-flex shrink-0 flex-wrap items-center justify-end gap-1">
      <span
        className={cn(
          'inline-flex animate-fade-in items-center gap-0.5 rounded px-1 font-mono text-2xs tabular-nums',
          up ? 'bg-info-bg text-info' : 'bg-surface-hover text-fg-subtle',
        )}
        aria-label={ariaLabel}
      >
        {up ? <ArrowUp className="size-2.5" aria-hidden="true" /> : <ArrowDown className="size-2.5" aria-hidden="true" />}
        {Math.abs(delta)}
      </span>
      {reason && <span className="animate-fade-in text-2xs text-fg-subtle">{reason}</span>}
    </span>
  );
}

function RankBreakdownPopover({
  score,
  onClose,
  triggerRef,
}: {
  score: ClusterScoreResult;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        onClose();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      triggerRef.current?.focus();
    }
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose, triggerRef]);

  const lensConfig = STRATEGY_LENS_CONFIG[score.lens];
  const segmentWeights = lensConfig.segmentWeights ?? SEGMENT_WEIGHTS;
  const severityLines = SEVERITY_ORDER.map((type) => {
    const count = score.accountsBySeverity[type] ?? 0;
    if (count === 0) return null;
    return `${formatSeverityCount(type, count)} × ${formatWeight(lensConfig.typeWeights[type])}`;
  }).filter((line): line is string => line !== null);

  const modifiers: string[] = [];
  if (score.effort.touchesSchemaOrDb) {
    modifiers.push(`touches database (+${EFFORT_CONSTANTS.MODIFIERS.SCHEMA_OR_DB.toFixed(1)})`);
  }
  if (score.effort.touchesAuthOrBilling) {
    modifiers.push(`touches auth/billing (+${EFFORT_CONSTANTS.MODIFIERS.AUTH_OR_BILLING.toFixed(1)})`);
  }
  if (score.effort.spansFrontendAndBackend) {
    modifiers.push(`frontend + backend (+${EFFORT_CONSTANTS.MODIFIERS.FULL_STACK_SPAN.toFixed(1)})`);
  }

  const fileCountLabel =
    score.effort.uniqueModuleCount === 0
      ? 'no files mapped'
      : `${score.effort.uniqueModuleCount} ${score.effort.uniqueModuleCount === 1 ? 'file' : 'files'}`;

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`Why #${score.rank} for ${lensConfig.label}`}
      className="absolute left-3 top-9 z-40 w-[min(308px,calc(100%-1.5rem))] rounded-paper bg-surface p-3.5 text-meta shadow-overlay"
    >
      <p className="text-[13px] font-medium text-fg">
        Why <span className="font-mono tabular-nums">#{score.rank}</span> for {lensConfig.label}
      </p>

      <dl className="mt-2.5 flex flex-col gap-2">
        <div className="grid grid-cols-[84px_1fr] gap-x-2">
          <dt className="text-fg-subtle">Customer pain</dt>
          <dd className="min-w-0 text-fg">
            <div className="font-mono tabular-nums">
              {score.effectiveAccountCount} {score.effectiveAccountCount === 1 ? 'customer' : 'customers'} →{' '}
              {score.weightedImpactSum.toFixed(2)}
            </div>
            {severityLines.length > 0 && (
              <div className="mt-0.5 font-mono text-2xs tabular-nums text-fg-subtle">{severityLines.join(' · ')}</div>
            )}
            {score.enterpriseAccountCount > 0 && (
              <div className="mt-0.5 font-mono text-2xs tabular-nums text-fg-subtle">
                {score.enterpriseAccountCount} enterprise × {formatWeight(segmentWeights.enterprise)}
              </div>
            )}
          </dd>
        </div>

        <div className="grid grid-cols-[84px_1fr] gap-x-2">
          <dt className="text-fg-subtle">Fix size</dt>
          <dd className="min-w-0 text-fg">
            <div>
              <span className="font-mono tabular-nums">{score.effort.score.toFixed(1)}</span>{' '}
              <span className={score.effort.stage === 'verified' ? 'text-success' : 'text-fg-muted'}>
                {fixSizeLabel(score.effort)}
              </span>
            </div>
            <div className="mt-0.5 text-2xs text-fg-subtle">
              <span className="font-mono tabular-nums">{fileCountLabel}</span>
              {modifiers.length > 0 && ` · ${modifiers.join(' · ')}`}
            </div>
          </dd>
        </div>

        <div className="grid grid-cols-[84px_1fr] gap-x-2 border-t border-line pt-2">
          <dt className="text-fg-subtle">Score</dt>
          <dd className="min-w-0 text-fg">
            {lensConfig.effortExponent === 0 ? (
              <>
                <div className="font-mono tabular-nums">
                  {score.weightedImpactSum.toFixed(2)} = {score.priorityScore.toFixed(2)}
                </div>
                <div className="mt-0.5 text-2xs text-fg-subtle">Effort not counted for {lensConfig.label}</div>
              </>
            ) : (
              <div className="font-mono tabular-nums">
                {score.weightedImpactSum.toFixed(2)} ÷ {score.effort.score.toFixed(1)}^{lensConfig.effortExponent} ={' '}
                {score.priorityScore.toFixed(2)}
              </div>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function ClusterCard({
  cluster,
  score,
  delta,
  moveReason,
  markers,
  selected,
  onSelect,
  signalsById,
  onSelectCitation,
  rankPopoverOpen,
  onToggleRankPopover,
  onCloseRankPopover,
  overrideOpen,
  onToggleOverride,
  manifest,
  primaryRepoFullName,
  otherClusters,
  onClusterAction,
}: ClusterCardProps) {
  const rankButtonRef = useRef<HTMLButtonElement>(null);
  const repos = [...new Map(cluster.mappedModules.map((m) => splitRepoPath(m, primaryRepoFullName).repoFullName).filter(Boolean).map((r) => [repoKey(r), r])).values()];
  const chips = cluster.signalIds.slice(0, MAX_CARD_CHIPS);
  const severityParts: string[] = [];
  for (const type of SEVERITY_ORDER) {
    const count = score.accountsBySeverity[type] ?? 0;
    if (count > 0 && severityParts.length < 2) {
      severityParts.push(formatSeverityCount(type, count));
    }
  }
  const sizeText = fixSizeLabel(score.effort);

  return (
    <article
      className={cn(
        'group relative rounded-xl transition-[background-color,box-shadow] duration-150',
        selected
          ? 'bg-surface shadow-[inset_2px_0_0_#2563EB,0_0_0_1px_rgba(28,25,23,0.06),0_6px_16px_-4px_rgba(28,25,23,0.08)]'
          : 'hover:bg-surface/60',
      )}
    >
      <div className="flex items-start gap-1 px-3 pb-1.5 pt-3">
        <button
          ref={rankButtonRef}
          type="button"
          onClick={onToggleRankPopover}
          title="How is this ranked?"
          aria-label={`How is #${score.rank} ranked?`}
          aria-haspopup="dialog"
          aria-expanded={rankPopoverOpen}
          className={cn(
            'focus-ring mt-px w-7 shrink-0 rounded px-1 py-0.5 text-left font-mono text-meta tabular-nums transition-colors hover:bg-surface-hover hover:text-fg',
            selected ? 'text-info' : 'text-fg-subtle',
          )}
        >
          #{score.rank}
        </button>

        <button type="button" onClick={onSelect} aria-current={selected || undefined} className="focus-ring min-w-0 flex-1 rounded-md text-left">
          <div className="flex items-start gap-2">
            <h3 className="line-clamp-2 min-w-0 flex-1 text-[13px] font-medium leading-snug text-fg">{cluster.title}</h3>
            {markers?.isNew && (
              <Badge tone="info">
                New<span className="sr-only"> since your last visit</span>
              </Badge>
            )}
            {delta !== 0 ? (
              <RankDelta delta={delta} reason={moveReason} />
            ) : (
              <RankDelta delta={markers?.movedBy ?? 0} sinceVisit />
            )}
          </div>
          <p className="mt-1 text-meta text-fg-subtle">
            <span className="tabular-nums">
              {score.effectiveAccountCount} {score.effectiveAccountCount === 1 ? 'customer' : 'customers'}
            </span>
            {severityParts.map((part) => (
              <span key={part} className="tabular-nums">
                {' · '}
                {part}
              </span>
            ))}
            {score.enterpriseAccountCount > 0 && (
              <span className="tabular-nums">
                {' · '}
                {score.enterpriseAccountCount} enterprise
              </span>
            )}
            {' · '}
            {score.effort.stage === 'verified' ? (
              <span
                className="inline-flex items-center gap-0.5 text-success"
                title="Checked against the files this fix touches"
              >
                <Check className="size-3 shrink-0" aria-hidden="true" />
                {sizeText}
              </span>
            ) : (
              <span>{sizeText}</span>
            )}
            {markers && markers.addedSignals > 0 && (
              <>
                {' · '}
                <span className="tabular-nums text-info">
                  +{markers.addedSignals} signals<span className="sr-only"> since your last visit</span>
                </span>
              </>
            )}
            {repos.length > 0 && (
              <>
                {' · '}
                <span title={repos.join(', ')}>
                  <RepoChip repoFullName={repos[0]} />
                  {repos.length > 1 && <span className="ml-1 font-mono text-2xs">+{repos.length - 1}</span>}
                </span>
              </>
            )}
            {cluster.contradiction && (
              <span
                className="ml-2 inline-flex items-center gap-1 text-warning"
                title={`${cluster.contradiction.sideALabel} vs ${cluster.contradiction.sideBLabel}`}
              >
                <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
                Tension
              </span>
            )}
          </p>
        </button>
      </div>

      {rankPopoverOpen && (
        <RankBreakdownPopover score={score} onClose={onCloseRankPopover} triggerRef={rankButtonRef} />
      )}

      <div className="flex items-center gap-1 px-3 pb-2.5 pl-[46px]">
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
          manifest={manifest}
          primaryRepoFullName={primaryRepoFullName}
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
  manifest: string[];
  primaryRepoFullName: string;
  otherClusters: OpportunityCluster[];
  onClusterAction: (action: ClusterMutationAction) => void;
}

const selectClasses =
  'focus-ring h-8 w-full min-w-0 rounded-md bg-surface px-2 text-[13px] text-fg shadow-[inset_0_0_0_1px_#D6D3CC] transition-shadow hover:shadow-[inset_0_0_0_1px_#A8A29E]';

function OverridePanel(props: OverridePanelProps) {
  const [tab, setTab] = useState<OverrideTab>('modules');
  return (
    <div className="mx-3 mb-3 mt-1 animate-fade-in rounded-lg bg-surface-sunken p-3">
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

function ModulesEditor({ cluster, score, manifest, primaryRepoFullName, onClusterAction }: OverridePanelProps) {
  const [query, setQuery] = useState('');
  const manifestKeys = useMemo(() => new Set(manifest.map((p) => modulePathKey(p, primaryRepoFullName))), [manifest, primaryRepoFullName]);
  const modules = cluster.mappedModules;

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const used = new Set(modules.map((m) => modulePathKey(m, primaryRepoFullName)));
    return manifest.filter((p) => p.toLowerCase().includes(q) && !used.has(modulePathKey(p, primaryRepoFullName))).slice(0, 6);
  }, [query, manifest, modules, primaryRepoFullName]);

  const commit = (mappedModules: string[]) => onClusterAction({ action: 'update_modules', clusterId: cluster.id, mappedModules });
  const add = (path: string) => {
    const value = path.trim();
    if (!value || modules.includes(value)) return;
    commit([...modules, value]);
    setQuery('');
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between text-meta text-fg-subtle">
        <span>Mapped modules drive effort live</span>
        <span className="font-mono text-fg-muted">
          <EffortBadge effort={score.effort} />
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {modules.map((path) => {
          const parsed = splitRepoPath(path, primaryRepoFullName);
          const inManifest = manifestKeys.has(modulePathKey(path, primaryRepoFullName));
          return (
            <li key={path} className="group/row flex items-center gap-2 rounded-md bg-surface px-2 py-1">
              <RepoChip repoFullName={parsed.repoFullName} />
              <MonoText tone="muted" className="min-w-0 flex-1 break-all text-meta" title={path}>
                {parsed.path}
              </MonoText>
              {manifest.length > 0 && !inManifest && <Badge tone="warning">Not in manifest</Badge>}
              <button
                type="button"
                onClick={() => commit(modules.filter((m) => m !== path))}
                aria-label={`Remove ${path}`}
                className="focus-ring rounded p-0.5 text-fg-subtle transition-colors hover:text-danger"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </li>
          );
        })}
        {modules.length === 0 && <li className="text-meta text-fg-subtle">No modules mapped.</li>}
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
        <ul className="flex flex-col overflow-hidden rounded-md bg-surface shadow-raised">
          {suggestions.map((path) => (
            <li key={path}>
              <button
                type="button"
                onClick={() => add(path)}
                className="focus-ring block w-full break-all px-2 py-1 text-left font-mono text-meta text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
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
      <p className="text-meta text-fg-subtle">
        Absorb <MonoText tone="muted" className="text-meta">{cluster.id}</MonoText> and its {cluster.signalIds.length} signals into another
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
            <label className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-surface">
              <input type="checkbox" checked={picked.includes(id)} onChange={() => toggle(id)} className="mt-0.5 accent-info-solid" />
              <MonoText tone="info" className="text-2xs">
                {id}
              </MonoText>
              <span className="line-clamp-2 min-w-0 flex-1 text-meta text-fg-muted">{signalsById[id]?.verbatimQuote ?? '—'}</span>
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
        <Input aria-label="New cluster title" placeholder="New cluster title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-8" />
      )}
      <Button size="sm" variant="secondary" disabled={!valid} onClick={submit}>
        <Scissors className="size-3.5" aria-hidden="true" />
        Split {picked.length || ''} signal{picked.length === 1 ? '' : 's'} out
      </Button>
      {picked.length > 0 && !valid && <p className="text-meta text-warning">Leave at least one signal in {cluster.id}.</p>}
    </div>
  );
}
