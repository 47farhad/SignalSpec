'use client';

import type { ReactNode } from 'react';
import { Check, ChevronDown, Database, Layers, ShieldAlert, Sparkles, TriangleAlert } from 'lucide-react';
import type {
  ClusterScoreResult,
  ImpactedFile,
  OpportunityCluster,
  SignalUnit,
  SolutionArchetype,
  SolutionOption,
  SolutionOptionTier,
  SolutionSetDoc,
} from '@/types/signalspec';
import { Badge, Button, Card, MonoText, cn } from '@/components/ui';
import { CitationChip, renderTextWithCitations } from '@/components/evidence/CitationChip';
import { CAPABILITY_LABELS, EffortBadge } from './OpportunityQueuePane';

export interface SolutionOptionsComparisonProps {
  cluster: OpportunityCluster;
  score: ClusterScoreResult | null;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (signalId: string) => void;
  solutionSet: SolutionSetDoc | null;
  selectedOptionTier: SolutionOptionTier | null;
  onSelectOption: (tier: SolutionOptionTier) => void;
  onGenerate: () => void;
  isGenerating: boolean;
  /** Explains why Stage 4 can't run yet (e.g. repo not indexed). */
  generateDisabledReason?: string | null;
  /** Live Stage 4 `SSEProgressRail` owned by the shell. */
  generationRail?: ReactNode;
}

export const ARCHETYPE_LABELS: Record<SolutionArchetype, string> = {
  tactical_patch: 'Tactical Patch',
  architectural_fix: 'Architectural Fix',
  config_ux_guardrail: 'Guardrail / UX',
};

const CHANGE_TYPE_LABELS: Record<ImpactedFile['changeType'], string> = {
  modify: 'MOD',
  create: 'NEW',
  config: 'CFG',
};

function ChipRow({
  label,
  ids,
  signalsById,
  onSelectCitation,
}: {
  label: string;
  ids: string[];
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (id: string) => void;
}) {
  if (ids.length === 0) return null;
  return (
    <div className="flex items-start gap-2">
      <span className="w-16 shrink-0 pt-px text-2xs text-fg-subtle">{label}</span>
      <div className="flex flex-wrap gap-1">
        {ids.map((id) => (
          <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
        ))}
      </div>
    </div>
  );
}

export function FileStatusBadge({ file }: { file: ImpactedFile }) {
  if (file.isNewFile) return <Badge mono tone="info">[NEW FILE]</Badge>;
  if (file.unverified) return <Badge tone="warning">Unverified</Badge>;
  return <Badge tone="success">Verified</Badge>;
}

export function SolutionOptionsComparison({
  cluster,
  score,
  signalsById,
  onSelectCitation,
  solutionSet,
  selectedOptionTier,
  onSelectOption,
  onGenerate,
  isGenerating,
  generateDisabledReason,
  generationRail,
}: SolutionOptionsComparisonProps) {
  const capability = CAPABILITY_LABELS[cluster.dominantCapabilityRelation];
  const { contradiction } = cluster;

  return (
    <div className="flex flex-col gap-5">
      {/* ---- Cluster header ---- */}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <MonoText tone="subtle">{cluster.id}</MonoText>
          {score && (
            <>
              <MonoText tone="info">#{score.rank}</MonoText>
              <span className="inline-flex h-5 items-center gap-1 rounded border border-line bg-canvas px-1.5 font-mono text-2xs tabular-nums">
                <span className="text-fg-subtle">Priority</span>
                <span className="text-fg">{score.priorityScore.toFixed(2)}</span>
              </span>
              <EffortBadge effort={score.effort} />
              <Badge mono>{score.effectiveAccountCount} accounts</Badge>
            </>
          )}
          <Badge tone={capability.tone}>{capability.label}</Badge>
          {cluster.mergedFromClusterIds && cluster.mergedFromClusterIds.length > 0 && (
            <Badge mono title="Merged by human override">
              + {cluster.mergedFromClusterIds.join(', ')}
            </Badge>
          )}
        </div>
        <h1 className="text-lg font-semibold tracking-tight text-fg">{cluster.title}</h1>
        <p className="max-w-3xl text-[13px] leading-relaxed text-fg-muted">
          {renderTextWithCitations(cluster.summary, signalsById, onSelectCitation)}
        </p>
        <div className="flex flex-wrap gap-1">
          {cluster.signalIds.map((id) => (
            <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
          ))}
        </div>
      </header>

      {/* ---- Contradiction tension ---- */}
      {contradiction && (
        <Card className="overflow-hidden border-amber-400/20">
          <div className="flex items-center gap-2 border-b border-amber-400/15 bg-amber-400/[0.04] px-4 py-2.5">
            <TriangleAlert className="size-3.5 text-amber-300" aria-hidden="true" />
            <span className="text-xs font-medium text-amber-200">Contradiction</span>
            <span className="min-w-0 truncate text-xs text-fg-muted" title={contradiction.summary}>
              {contradiction.summary}
            </span>
          </div>
          <div className="grid sm:grid-cols-[1fr_auto_1fr]">
            {[
              { label: contradiction.sideALabel, ids: contradiction.sideASignalIds, tag: 'A' },
              null,
              { label: contradiction.sideBLabel, ids: contradiction.sideBSignalIds, tag: 'B' },
            ].map((side, i) =>
              side ? (
                <div key={side.tag} className="flex flex-col gap-2 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <MonoText tone="subtle" className="text-2xs">
                      SIDE {side.tag}
                    </MonoText>
                    <span className="text-[13px] font-medium text-fg">{side.label}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {side.ids.map((id) => (
                      <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
                    ))}
                  </div>
                </div>
              ) : (
                <div key={i} className="flex items-center justify-center border-y border-line px-2 py-1 sm:border-x sm:border-y-0">
                  <span className="font-mono text-2xs uppercase text-fg-subtle">vs</span>
                </div>
              ),
            )}
          </div>
        </Card>
      )}

      {/* ---- Stage 4 options ---- */}
      <section aria-label="Solution options" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">Stage 4 · Feasible Solutions</h2>
          {solutionSet && (
            <MonoText tone="subtle" className="text-2xs" title={solutionSet.clusterFingerprint}>
              fp {solutionSet.clusterFingerprint.slice(0, 8)}
            </MonoText>
          )}
        </div>

        {solutionSet ? (
          <div
            role="radiogroup"
            aria-label="Select a solution option"
            className="grid gap-3 xl:grid-cols-3"
            onKeyDown={(event) => {
              const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
              if (!step || !(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'radio') return;
              const tiers = solutionSet.options.map((o) => o.tier);
              const current = tiers.indexOf(selectedOptionTier ?? tiers[0]);
              const next = tiers[(current + step + tiers.length) % tiers.length];
              event.preventDefault();
              onSelectOption(next);
              event.currentTarget.querySelector<HTMLElement>(`[data-option-tier="${next}"]`)?.focus();
            }}
          >
            {solutionSet.options.map((option) => (
              <OptionCard
                key={option.tier}
                option={option}
                selected={option.tier === selectedOptionTier}
                onSelect={() => onSelectOption(option.tier)}
                signalsById={signalsById}
                onSelectCitation={onSelectCitation}
              />
            ))}
          </div>
        ) : (
          <Card className="flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center gap-3">
              <Layers className="size-4 text-fg-subtle" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-fg">No solution options yet</p>
                <p className="mt-0.5 text-xs text-fg-muted">
                  Stage 4 reads the mapped source files and proposes three codebase-grounded options with verified paths and E1 effort.
                </p>
              </div>
              <Button size="sm" variant="primary" onClick={onGenerate} disabled={isGenerating || Boolean(generateDisabledReason)} title={generateDisabledReason ?? undefined}>
                <Sparkles className="size-3.5" aria-hidden="true" />
                {isGenerating ? 'Generating…' : 'Generate Feasible Solutions (Stage 4)'}
              </Button>
            </div>
            {generateDisabledReason && <p className="text-2xs text-fg-subtle">{generateDisabledReason}</p>}
            {generationRail}
          </Card>
        )}
      </section>
    </div>
  );
}

function OptionCard({
  option,
  selected,
  onSelect,
  signalsById,
  onSelectCitation,
}: {
  option: SolutionOption;
  selected: boolean;
  onSelect: () => void;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (id: string) => void;
}) {
  return (
    <article
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer flex-col gap-3 rounded-xl border bg-surface p-4 transition-[border-color,box-shadow,background-color] duration-150',
        selected
          ? 'border-sky-400/50 bg-surface-raised shadow-[0_0_0_1px_rgba(56,189,248,0.35)]'
          : 'border-line hover:border-line-strong',
      )}
    >
      <div className="flex items-center gap-2">
        <Badge tone={selected ? 'info' : 'neutral'}>
          <span className="font-mono">Option {option.tier}</span> · {ARCHETYPE_LABELS[option.archetype]}
        </Badge>
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={`Select Option ${option.tier}: ${option.title}`}
          data-option-tier={option.tier}
          onClick={(event) => {
            event.stopPropagation();
            onSelect();
          }}
          className={cn(
            'focus-ring ml-auto flex size-5 items-center justify-center rounded-full border transition-colors',
            selected ? 'border-sky-400 bg-sky-400 text-canvas' : 'border-line-strong text-transparent hover:border-fg-subtle',
          )}
        >
          <Check className="size-3" strokeWidth={3} aria-hidden="true" />
        </button>
      </div>

      <div>
        <h3 className="text-[13px] font-semibold leading-snug text-fg">{option.title}</h3>
        <p className="mt-0.5 text-xs text-fg-subtle">{option.tagline}</p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge mono tone="success">
          Verified E1 {option.verifiedEffort.score.toFixed(1)}
        </Badge>
        {option.requiresMigration && (
          <Badge tone="warning">
            <Database className="size-3" aria-hidden="true" />
            DB Migration
          </Badge>
        )}
        {option.touchesAuthOrBilling && (
          <Badge tone="warning">
            <ShieldAlert className="size-3" aria-hidden="true" />
            Auth &amp; RBAC
          </Badge>
        )}
      </div>

      <p className="text-xs leading-relaxed text-fg-muted">{option.approachSummary}</p>

      <div>
        <h4 className="mb-1.5 text-2xs font-medium uppercase tracking-wider text-fg-subtle">Impacted files · {option.impactedFiles.length}</h4>
        <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-canvas">
          {option.impactedFiles.map((file) => (
            <li key={file.path} className="flex flex-col gap-1 px-2.5 py-2">
              <div className="flex items-start gap-1.5">
                <span className="mt-px font-mono text-[10px] text-fg-subtle">{CHANGE_TYPE_LABELS[file.changeType]}</span>
                <MonoText
                  className="min-w-0 flex-1 break-all text-2xs leading-4"
                  title={file.normalizedFrom ? `${file.path} · normalized from ${file.normalizedFrom}` : file.path}
                >
                  {file.path}
                </MonoText>
                <FileStatusBadge file={file} />
              </div>
              {file.symbols && file.symbols.length > 0 && (
                <MonoText tone="info" className="break-all pl-6 text-[10px]">
                  {file.symbols.join(' · ')}
                </MonoText>
              )}
              <p className="pl-6 text-2xs leading-relaxed text-fg-subtle">{file.changeSummary}</p>
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-1.5">
        <ChipRow label="Resolves" ids={option.resolvedSignalIds} signalsById={signalsById} onSelectCitation={onSelectCitation} />
        <ChipRow label="Defers" ids={option.deferredSignalIds} signalsById={signalsById} onSelectCitation={onSelectCitation} />
      </div>

      {option.contradictionResolution && (
        <p className="rounded-md border border-amber-400/15 bg-amber-400/[0.04] px-2.5 py-2 text-2xs leading-relaxed text-amber-100/80">
          {option.contradictionResolution}
        </p>
      )}

      <details className="group/trade mt-auto" onClick={(event) => event.stopPropagation()}>
        <summary className="focus-ring flex cursor-pointer list-none items-center gap-1 rounded text-2xs text-fg-subtle transition-colors hover:text-fg">
          <ChevronDown className="size-3 transition-transform group-open/trade:rotate-180" aria-hidden="true" />
          Trade-offs
          <span className="font-mono tabular-nums" title="pros / cons / risks">
            {option.tradeoffs.pros.length}/{option.tradeoffs.cons.length}/{option.tradeoffs.risks.length}
          </span>
        </summary>
        <dl className="mt-2 flex flex-col gap-2 text-2xs leading-relaxed">
          {(
            [
              ['Pros', option.tradeoffs.pros, 'text-fg'],
              ['Cons', option.tradeoffs.cons, 'text-fg-muted'],
              ['Risks', option.tradeoffs.risks, 'text-amber-300'],
            ] as const
          ).map(([label, items, tone]) =>
            items.length > 0 ? (
              <div key={label}>
                <dt className={cn('font-medium', tone)}>{label}</dt>
                {items.map((item) => (
                  <dd key={item} className="text-fg-muted">
                    — {item}
                  </dd>
                ))}
              </div>
            ) : null,
          )}
        </dl>
      </details>
    </article>
  );
}
