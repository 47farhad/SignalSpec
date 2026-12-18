'use client';

import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { SignalType, SignalUnit, StrategyLens } from '@/types/signalspec';
import { SEGMENT_WEIGHTS, STAGE_0_LIMITS, STRATEGY_LENS_CONFIG, STRATEGY_LENS_ORDER } from '@/lib/constants';
import { computeProvisionalEffort, getEffectiveSignal, scoreCluster } from '@/lib/engine';
import { DEMO_DUB_WORKSPACE } from '@/data/demoDubWorkspace';
import { Badge, Kbd, MonoText, ProgressBar, SegmentedControl, cn, type BadgeTone } from '@/components/ui';

type StepId = 'repo' | 'signal' | 'priority' | 'verify' | 'handoff';

const STEPS: readonly { id: StepId; title: string; detail: string }[] = [
  { id: 'repo', title: 'RepoGraph', detail: 'Tier 1–2 · 0 git clone' },
  { id: 'signal', title: 'Verbatim Signal', detail: '[S-04]' },
  { id: 'priority', title: 'Priority', detail: 'Σ(w_type · w_seg) / E^α' },
  { id: 'verify', title: 'Verified Paths', detail: '& Decision Gates' },
  { id: 'handoff', title: 'Handoff', detail: '.claude/specs/<slug>.md' },
];

// ---------------------------------------------------------------------------
// One truthful story: every value below is read from the Path A dataset that
// `/workspace/demo` hydrates, so Landing and the workspace never disagree.
// ---------------------------------------------------------------------------

const CLUSTER_ID = 'CL-01';
const QUOTE_ID = 'S-04';

function loadStory() {
  const { workspace, repoGraph, latestRun, solutionSetsByClusterId, compiledSpecsByClusterId } = DEMO_DUB_WORKSPACE;
  const cluster = latestRun?.clusters.find((c) => c.id === CLUSTER_ID);
  const solutionSet = solutionSetsByClusterId[CLUSTER_ID];
  const compiled = compiledSpecsByClusterId[CLUSTER_ID];
  const quote = latestRun?.signalUnits.find((s) => s.id === QUOTE_ID);
  if (!repoGraph || !latestRun || !cluster || !solutionSet || !compiled || !quote) {
    throw new Error(`Landing preview requires demo cluster ${CLUSTER_ID} and signal ${QUOTE_ID}.`);
  }
  const option = solutionSet.options.find((o) => o.tier === compiled.selectedOptionTier) ?? solutionSet.options[0];
  return {
    repoFullName: workspace.repoFullName,
    repoGraph,
    signals: latestRun.signalUnits,
    cluster,
    solutionSet,
    compiled,
    option,
    quote,
  };
}

const STORY = loadStory();
const SPEC_PATH = `.claude/specs/${STORY.cluster.slug}.md`;

/** Interactive, fully deterministic walk-through of one cluster from the dubinc/dub demo. */
export function PipelineArchitecturePreview() {
  const [active, setActive] = useState<StepId>('priority');

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <ol className="grid grid-cols-1 divide-y divide-line border-b border-line sm:grid-cols-5 sm:divide-x sm:divide-y-0">
        {STEPS.map((step, i) => {
          const selected = step.id === active;
          return (
            <li key={step.id} className="relative min-w-0">
              <button
                type="button"
                aria-pressed={selected}
                aria-controls="pipeline-panel"
                onClick={() => setActive(step.id)}
                className={cn(
                  'focus-ring flex h-full w-full flex-col items-start gap-1 px-4 py-3 text-left transition-colors duration-150 focus-visible:ring-offset-0',
                  selected ? 'bg-surface-raised' : 'hover:bg-surface-raised/60',
                )}
              >
                <span className="flex items-center gap-2">
                  <MonoText tone={selected ? 'info' : 'subtle'} className="text-2xs">
                    {String(i + 1).padStart(2, '0')}
                  </MonoText>
                  <span className={cn('text-[13px] font-medium', selected ? 'text-fg' : 'text-fg-muted')}>
                    {step.title}
                  </span>
                </span>
                <MonoText tone="subtle" truncate className="max-w-full text-2xs">
                  {step.detail}
                </MonoText>
              </button>
              {selected && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-info-solid" />}
              {i < STEPS.length - 1 && (
                <ChevronRight
                  aria-hidden="true"
                  className="absolute -right-2 top-1/2 z-10 hidden size-4 -translate-y-1/2 rounded-full bg-surface text-fg-subtle sm:block"
                />
              )}
            </li>
          );
        })}
      </ol>

      <div id="pipeline-panel" aria-live="polite" className="min-h-[264px] p-5">
        {active === 'repo' && <RepoPanel />}
        {active === 'signal' && <SignalPanel />}
        {active === 'priority' && <PriorityPanel />}
        {active === 'verify' && <VerifyPanel />}
        {active === 'handoff' && <HandoffPanel />}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5">
        <MonoText tone="subtle" truncate className="min-w-0 text-2xs" title={STORY.cluster.title}>
          {STORY.repoFullName} · {STORY.cluster.id} “{STORY.cluster.title}”
        </MonoText>
        <MonoText tone="subtle" className="hidden shrink-0 text-2xs sm:inline">
          deterministic · client-side
        </MonoText>
      </div>
    </div>
  );
}

function PanelGrid({ lead, children }: { lead: ReactNode; children: ReactNode }) {
  return (
    <div className="grid animate-fade-in gap-5 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
      <div className="text-[13px] leading-relaxed text-fg-muted">{lead}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex min-w-0 items-center gap-3 px-3 py-2', className)}>{children}</div>;
}

function PathText({ path, className }: { path: string; className?: string }) {
  return (
    <MonoText truncate title={path} className={cn('min-w-0 flex-1', className)}>
      {path}
    </MonoText>
  );
}

// --- 01 RepoGraph ----------------------------------------------------------

const CLUSTER_MODULES = new Set(STORY.cluster.mappedModules);
const TIER2_ANCHORS = STORY.repoGraph.selectedTier2Paths.filter((p) => CLUSTER_MODULES.has(p));
const REPO_ROWS: readonly { tier: 'T1' | 'T2'; path: string }[] = [
  ...STORY.repoGraph.selectedTier1Paths.map((path) => ({ tier: 'T1' as const, path })),
  ...TIER2_ANCHORS.map((path) => ({ tier: 'T2' as const, path })),
];
const HIDDEN_TIER2 = STORY.repoGraph.selectedTier2Paths.length - TIER2_ANCHORS.length;

function RepoPanel() {
  const tokens = STORY.repoGraph.tokenCount;
  const ceiling = STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING;
  return (
    <PanelGrid
      lead={
        <>
          The repository tree is fetched through the GitHub API and reduced to a canonical manifest of{' '}
          <MonoText>{STORY.repoGraph.canonicalManifest.length}</MonoText> paths. Only Tier 1–2 anchors are read — never
          a clone, never the whole repo.
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="divide-y divide-line rounded-lg border border-line bg-surface-sunken">
          {REPO_ROWS.map((row) => (
            <Row key={row.path}>
              <MonoText tone="subtle" className="w-5 shrink-0 text-2xs">
                {row.tier}
              </MonoText>
              <PathText path={row.path} />
            </Row>
          ))}
          {HIDDEN_TIER2 > 0 && (
            <Row>
              <MonoText tone="subtle" className="w-5 shrink-0 text-2xs">
                T2
              </MonoText>
              <MonoText tone="subtle" className="text-2xs">
                +{HIDDEN_TIER2} more anchors outside {STORY.cluster.id}
              </MonoText>
            </Row>
          )}
        </div>
        <ProgressBar
          value={(tokens / ceiling) * 100}
          label={`Token budget · ${tokens.toLocaleString('en-US')} / ${ceiling.toLocaleString('en-US')}`}
          showValue
        />
      </div>
    </PanelGrid>
  );
}

// --- 02 Verbatim Signal ----------------------------------------------------

const TYPE_TONE: Record<SignalType, BadgeTone> = {
  churn_risk: 'danger',
  blocker: 'warning',
  workflow_friction: 'neutral',
  feature_request: 'neutral',
};

const citeList = (ids: readonly string[]) => ids.map((id) => `[${id}]`).join(' ');

function SignalPanel() {
  const { quote, cluster } = STORY;
  const [start, end] = quote.sourceOffset;
  return (
    <PanelGrid
      lead={
        <>
          Every signal is a verbatim quote with a character offset into the scrubbed source. If the quote can’t be
          found byte-for-byte, it is flagged — not paraphrased.
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <figure className="rounded-lg border border-line bg-surface-sunken p-4">
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <Badge tone="info" mono>
              [{quote.id}]
            </Badge>
            <Badge tone={TYPE_TONE[quote.type]} mono>
              {quote.type}
            </Badge>
            <Badge mono>{quote.segment}</Badge>
            <MonoText tone="subtle" className="ml-auto text-2xs">
              offset {start.toLocaleString('en-US')}–{end.toLocaleString('en-US')}
            </MonoText>
          </div>
          <blockquote className="text-[13px] leading-relaxed text-fg">“{quote.verbatimQuote}”</blockquote>
          <figcaption className="mt-2 font-mono text-2xs text-fg-subtle">— {quote.sourceLabel}</figcaption>
        </figure>
        {cluster.contradiction && (
          <div className="flex items-start gap-3 rounded-lg border border-warning-line bg-warning-bg px-3 py-2.5 text-xs leading-relaxed">
            <Badge tone="warning" mono>
              contradiction
            </Badge>
            <span className="min-w-0 text-fg-muted">
              <MonoText tone="info">{citeList(cluster.contradiction.sideBSignalIds)}</MonoText>{' '}
              {cluster.contradiction.sideBLabel} · <MonoText tone="info">{citeList(cluster.contradiction.sideASignalIds)}</MonoText>{' '}
              {cluster.contradiction.sideALabel}
            </span>
          </div>
        )}
      </div>
    </PanelGrid>
  );
}

// --- 03 Priority -----------------------------------------------------------

/** Display rows mirroring `scoreCluster`'s author dedup: one row per account. */
function accountRows(lens: StrategyLens) {
  const weights = STRATEGY_LENS_CONFIG[lens].typeWeights;
  const buckets = new Map<string, SignalUnit[]>();
  for (const id of STORY.cluster.signalIds) {
    const raw = STORY.signals.find((s) => s.id === id);
    if (!raw) continue;
    const signal = getEffectiveSignal(raw);
    if (!signal.verified || signal.excluded || signal.duplicateOfId) continue;
    const key = signal.authorId?.trim().toLowerCase() || `anon:${signal.id}`;
    buckets.set(key, [...(buckets.get(key) ?? []), signal]);
  }
  return [...buckets.values()].map((bucket) => {
    const top = bucket.reduce((a, b) => (weights[b.type] > weights[a.type] ? b : a));
    const enterprise = bucket.some((s) => s.segment === 'enterprise');
    const wType = weights[top.type];
    const wSeg = enterprise ? SEGMENT_WEIGHTS.enterprise : SEGMENT_WEIGHTS.default;
    return { ids: bucket.map((s) => s.id), type: top.type, enterprise, wType, wSeg, product: wType * wSeg };
  });
}

function PriorityPanel() {
  const [lens, setLens] = useState<StrategyLens>('balanced');
  const config = STRATEGY_LENS_CONFIG[lens];
  const rows = accountRows(lens);
  const result = scoreCluster(STORY.cluster, STORY.signals, lens);
  const divisor = Math.pow(result.effort.score, config.effortExponent);

  return (
    <PanelGrid
      lead={
        <div className="flex flex-col gap-3">
          <p>
            Priority is arithmetic, not an LLM opinion. Switch the lens — the same evidence re-scores instantly in your
            browser.
          </p>
          <SegmentedControl
            aria-label="Strategy lens"
            size="sm"
            value={lens}
            onChange={setLens}
            options={STRATEGY_LENS_ORDER.map((id) => ({ value: id, label: STRATEGY_LENS_CONFIG[id].label }))}
          />
          <p className="text-xs text-fg-subtle">{config.description}</p>
        </div>
      }
    >
      <div className="overflow-hidden rounded-lg border border-line bg-surface-sunken">
        <div className="divide-y divide-line">
          {rows.map((r) => (
            <Row key={r.ids.join()}>
              <span className="flex shrink-0 gap-1">
                {r.ids.map((id) => (
                  <Badge key={id} tone="info" mono>
                    [{id}]
                  </Badge>
                ))}
              </span>
              <Badge tone={TYPE_TONE[r.type]} mono className="hidden sm:inline-flex">
                {r.type}
              </Badge>
              <MonoText tone="subtle" className="hidden text-2xs md:inline">
                {r.enterprise ? 'enterprise' : 'default'}
              </MonoText>
              <MonoText tone="muted" className="ml-auto shrink-0">
                {r.wType.toFixed(2)} × {r.wSeg.toFixed(1)} ={' '}
                <span className="inline-block w-10 text-right text-fg">{r.product.toFixed(2)}</span>
              </MonoText>
            </Row>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-strong bg-surface px-3 py-3">
          <MonoText tone="muted">
            Σ {result.weightedImpactSum.toFixed(2)} / {result.effort.score.toFixed(1)}
            <sup className="text-2xs">{config.effortExponent}</sup>
            <span className="text-fg-subtle">
              {' '}
              · {result.effectiveAccountCount} accounts · Est. E0 {result.effort.score.toFixed(1)} (E^α ={' '}
              {divisor.toFixed(3)})
            </span>
          </MonoText>
          <span className="flex items-baseline gap-2">
            <span className="text-xs text-fg-subtle">Priority</span>
            <MonoText className="text-lg font-semibold">{result.priorityScore.toFixed(2)}</MonoText>
          </span>
        </div>
      </div>
    </PanelGrid>
  );
}

// --- 04 Verified Paths & Decision Gates ------------------------------------

const VISIBLE_FILES = 5;
const PROVISIONAL_EFFORT = STORY.cluster.provisionalEffort ?? computeProvisionalEffort(STORY.cluster.mappedModules);

function VerifyPanel() {
  const { option, solutionSet, compiled } = STORY;
  const files = option.impactedFiles.slice(0, VISIBLE_FILES);
  const hiddenFiles = option.impactedFiles.length - files.length;
  const ready = compiled.readinessScore >= 100;

  return (
    <PanelGrid
      lead={
        <>
          Every proposed file is checked against the canonical manifest; hallucinated paths are repaired to their
          nearest real match or dropped. Open questions become binary Decision Gates.
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="divide-y divide-line rounded-lg border border-line bg-surface-sunken">
          <Row className="justify-between">
            <span className="min-w-0 truncate text-xs text-fg" title={option.title}>
              Option {option.tier} · {option.title}
            </span>
            <span className="flex shrink-0 gap-1">
              <Badge mono>Est. E0 {PROVISIONAL_EFFORT.score.toFixed(1)}</Badge>
              <Badge tone="success" mono>
                Verified E1 {option.verifiedEffort.score.toFixed(1)}
              </Badge>
            </span>
          </Row>
          {files.map((f) => (
            <Row key={f.path}>
              <MonoText tone="subtle" className="w-12 shrink-0 text-2xs">
                {f.changeType}
              </MonoText>
              <PathText path={f.path} />
              <Badge tone={f.unverified ? 'warning' : f.isNewFile ? 'neutral' : 'success'} mono>
                {f.unverified ? 'unverified' : f.isNewFile ? 'new file' : 'verified'}
              </Badge>
            </Row>
          ))}
          {hiddenFiles > 0 && (
            <Row>
              <MonoText tone="subtle" className="text-2xs">
                +{hiddenFiles} more impacted files
              </MonoText>
            </Row>
          )}
        </div>
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface-sunken p-3">
          {solutionSet.decisionGates.map((gate) => {
            const choice = compiled.activeGateChoices[gate.id];
            return (
              <div key={gate.id} className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-xs leading-relaxed text-fg">
                  <MonoText tone="subtle" className="text-2xs">
                    {gate.id}
                  </MonoText>{' '}
                  {gate.question}
                </span>
                <Badge tone={choice ? 'success' : 'warning'} mono>
                  {choice ? `resolved · ${choice}` : 'open'}
                </Badge>
              </div>
            );
          })}
          <ProgressBar
            value={compiled.readinessScore}
            tone={ready ? 'success' : 'warning'}
            label={ready ? 'Agent Ready' : 'Agent Ready · resolve open gates to reach 100%'}
            showValue
          />
        </div>
      </div>
    </PanelGrid>
  );
}

// --- 05 Handoff ------------------------------------------------------------

function HandoffPanel() {
  const { option, solutionSet } = STORY;
  const draft = solutionSet.baseSpecDraft;
  return (
    <PanelGrid
      lead={
        <>
          One compiled spec, two consumers: a repo-local file your coding agent executes, or an engineer packet with
          evidence, non-goals and acceptance criteria.
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface-sunken p-3">
          <span className="text-xs font-medium text-fg">Coding agent</span>
          <MonoText tone="muted" truncate title={SPEC_PATH}>
            {SPEC_PATH}
          </MonoText>
          <pre className="overflow-x-auto rounded-md border border-line bg-surface px-3 py-2 text-2xs leading-5 text-fg">
            <span className="select-none text-fg-subtle">$ </span>claude &quot;Implement {SPEC_PATH}&quot;
          </pre>
          <span className="flex items-center gap-1.5 text-2xs text-fg-subtle">
            <Kbd>⌘</Kbd>
            <Kbd>C</Kbd> copy command
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface-sunken p-3">
          <span className="text-xs font-medium text-fg">Engineer packet</span>
          <ul className="flex flex-col gap-1.5 font-mono text-2xs tabular-nums text-fg-muted">
            <li>## Problem · evidence {citeList(option.resolvedSignalIds.slice(0, 3))} …</li>
            <li className="truncate" title={option.title}>
              ## Option {option.tier} · {option.title}
            </li>
            <li>## Non-goals ({draft.baseNonGoals.length})</li>
            <li>## Acceptance criteria ({draft.baseAcceptanceCriteria.length})</li>
            <li>## Impacted files ({option.impactedFiles.length}, verified)</li>
          </ul>
        </div>
      </div>
    </PanelGrid>
  );
}
