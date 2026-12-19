'use client';

import { useState, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronRight, Database, Layers, ShieldAlert, Sparkles, TriangleAlert } from 'lucide-react';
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
import { STRATEGY_LENS_CONFIG } from '@/lib/constants';
import { Badge, Button, Card, MonoText, cn } from '@/components/ui';
import { CitationChip, renderTextWithCitations } from '@/components/evidence/CitationChip';
import { RepoChip, groupFilesByRepo, splitRepoPath } from '@/components/projects/RepoChip';
import { CAPABILITY_LABELS } from './OpportunityQueuePane';

export interface SolutionOptionsComparisonProps {
  cluster: OpportunityCluster;
  score: ClusterScoreResult | null;
  /** Repo that unqualified paths resolve to. */
  primaryRepoFullName: string;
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
  /** Renders only the Issue step, only the Approach step, or both (default). */
  view?: 'issue' | 'approach' | 'both';
}

export const ARCHETYPE_LABELS: Record<SolutionArchetype, string> = {
  tactical_patch: 'Tactical Patch',
  architectural_fix: 'Architectural Fix',
  config_ux_guardrail: 'Guardrail / UX',
};

const MAX_TOUCHES = 3;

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
      <span className="w-16 shrink-0 pt-px text-meta text-fg-subtle">{label}</span>
      <div className="flex flex-wrap gap-1">
        {ids.map((id) => (
          <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
        ))}
      </div>
    </div>
  );
}

export function FileStatusBadge({ file }: { file: ImpactedFile }) {
  if (file.isNewFile)
    return (
      <Badge mono dot tone="info">
        [NEW FILE]
      </Badge>
    );
  if (file.unverified)
    return (
      <Badge dot tone="warning">
        Unverified
      </Badge>
    );
  return (
    <Badge dot tone="success">
      Verified
    </Badge>
  );
}

export function SolutionOptionsComparison({
  cluster,
  score,
  primaryRepoFullName,
  signalsById,
  onSelectCitation,
  solutionSet,
  selectedOptionTier,
  onSelectOption,
  onGenerate,
  isGenerating,
  generateDisabledReason,
  generationRail,
  view = 'both',
}: SolutionOptionsComparisonProps) {
  const [showDetails, setShowDetails] = useState(false);
  const capability = CAPABILITY_LABELS[cluster.dominantCapabilityRelation];
  const { contradiction } = cluster;
  const lens = score ? STRATEGY_LENS_CONFIG[score.lens] : null;
  const merged = cluster.mergedFromClusterIds ?? [];
  const touches = cluster.mappedModules.map((module) => splitRepoPath(module, primaryRepoFullName));
  const quotes = cluster.signalIds
    .map((id) => signalsById[id])
    .filter((s): s is SignalUnit => Boolean(s?.verified && !s.excluded))
    .slice(0, 2);
  const showIssue = view === 'issue' || view === 'both';
  const showApproach = view === 'approach' || view === 'both';

  return (
    <div className="flex flex-col gap-18">
      {/* ---- Chapter 1 · Issue ---- */}
      {showIssue && (
      <section id="chapter-opportunity" className="scroll-mt-14">
        <Card className="p-8 lg:p-10">
          <div>
            <p className="text-meta text-fg-subtle">
              {score && lens ? `Issue #${score.rank} · ${lens.label}` : 'Issue'}
            </p>
            <h1 id="issue-title" tabIndex={-1} className="mt-2 font-display text-[24px] font-medium leading-[30px] text-fg focus:outline-none sm:text-display">
              {cluster.title}
            </h1>
            <p className="mt-2 text-[13px] text-fg-muted">
              {score && <span className="tabular-nums">{score.effectiveAccountCount} accounts · </span>}
              <span className="inline-flex items-center gap-1">
                {cluster.dominantCapabilityRelation === 'bug_in_existing_flow' && (
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-danger-solid" />
                )}
                {capability.label}
              </span>
              {score && (
                <span className={cn('tabular-nums', score.effort.stage === 'verified' && 'text-success')}>
                  {' · '}
                  {score.effort.stage === 'verified' ? 'Verified' : 'Est.'} effort {score.effort.score.toFixed(1)}
                </span>
              )}
              {merged.length > 0 && (
                <span title="Merged by human override">
                  {' · Merged '}
                  <span className="font-mono">+ {merged.join(', ')}</span>
                </span>
              )}
            </p>

            {touches.length > 0 && (
              <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-subtle">
                <span className="font-medium">Touches</span>
                {touches.slice(0, MAX_TOUCHES).map((module) => (
                  <span key={`${module.repoFullName}:${module.path}`} className="inline-flex min-w-0 items-center gap-1">
                    <RepoChip repoFullName={module.repoFullName} />
                    <MonoText tone="muted" className="break-all text-2xs">
                      {module.path}
                    </MonoText>
                  </span>
                ))}
                {touches.length > MAX_TOUCHES && <span className="font-mono text-2xs">+{touches.length - MAX_TOUCHES}</span>}
              </p>
            )}

            <p className="mt-5 max-w-[720px] text-body text-fg">
              {renderTextWithCitations(cluster.summary, signalsById, onSelectCitation)}
            </p>

            {quotes.length > 0 && (
              <div className="mt-5 flex flex-col gap-3">
                {quotes.map((q) => (
                  <figure key={q.id} className="border-l-2 border-line pl-4">
                    <blockquote className="quote">“{q.verbatimQuote}”</blockquote>
                    <figcaption className="mt-1 flex flex-wrap items-center gap-x-1.5 text-meta text-fg-subtle">
                      <span>— {q.authorId ?? q.sourceLabel}</span>
                      <span aria-hidden="true">·</span>
                      <CitationChip signalId={q.id} signal={q} onSelect={onSelectCitation} />
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-meta font-medium text-fg-subtle">Evidence</span>
              {cluster.signalIds.map((id) => (
                <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
              ))}
              {cluster.signalIds.length > 0 && (
                <Button size="sm" variant="ghost" className="ml-1" onClick={() => onSelectCitation(cluster.signalIds[0])}>
                  View in transcript
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Button>
              )}
            </div>

            {score && lens && (
              <details className="group/why mt-6">
                <summary className="focus-ring inline-flex cursor-pointer list-none items-center gap-1 rounded text-meta font-medium text-fg-muted transition-colors hover:text-fg">
                  <ChevronRight className="size-3.5 transition-transform group-open/why:rotate-90" aria-hidden="true" />
                  Details
                </summary>
                <div className="mt-3 max-w-[480px] pl-5">
                  <p className="mb-2 text-meta font-medium text-fg-muted">Why this ranks #{score.rank}</p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-meta">
                    <dt className="text-fg-subtle">Priority</dt>
                    <dd className="font-mono tabular-nums text-fg">{score.priorityScore.toFixed(2)}</dd>
                    <dt className="text-fg-subtle">Weighted impact</dt>
                    <dd className="font-mono tabular-nums text-fg">{score.weightedImpactSum.toFixed(2)}</dd>
                    <dt className="text-fg-subtle">Effort</dt>
                    <dd className="font-mono tabular-nums text-fg">
                      {score.effort.stage === 'verified' ? 'E1' : 'E0'} {score.effort.score.toFixed(1)}{' '}
                      <span className="font-sans text-fg-subtle">
                        {score.effort.stage === 'verified' ? 'verified from impacted files' : 'estimated from mapped modules'}
                      </span>
                    </dd>
                    <dt className="text-fg-subtle">Accounts</dt>
                    <dd className="font-mono tabular-nums text-fg">{score.effectiveAccountCount}</dd>
                    <dt className="text-fg-subtle">Lens</dt>
                    <dd className="text-fg">
                      {lens.label} <span className="font-mono tabular-nums text-fg-subtle">(α {lens.effortExponent.toFixed(1)})</span>
                    </dd>
                  </dl>
                  <p className="mt-3 rounded-md bg-surface-sunken px-3 py-2 font-mono text-meta text-fg-muted">
                    Priority = Σ(w<sub>type</sub> · w<sub>seg</sub>) / E<sup>α</sup>
                  </p>
                  <p className="mt-2 text-meta text-fg-subtle">
                    Cluster <span className="font-mono">{cluster.id}</span>
                    {solutionSet?.clusterFingerprint && (
                      <>
                        {' · Fingerprint '}
                        <span className="font-mono">{solutionSet.clusterFingerprint}</span>
                      </>
                    )}
                  </p>
                </div>
              </details>
            )}

            {/* ---- Contradiction tension ---- */}
            {contradiction && (
              <div className="mt-6 rounded-xl bg-warning-bg p-4">
                <div className="flex items-start gap-2">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg">Tension in the evidence</p>
                    <p className="mt-0.5 text-meta text-fg-muted">{contradiction.summary}</p>
                  </div>
                </div>
                <div className="mt-3 grid gap-4 sm:grid-cols-[1fr_auto_1fr]">
                  {[
                    { label: contradiction.sideALabel, ids: contradiction.sideASignalIds, tag: 'A' },
                    null,
                    { label: contradiction.sideBLabel, ids: contradiction.sideBSignalIds, tag: 'B' },
                  ].map((side, i) =>
                    side ? (
                      <div key={side.tag} className="flex flex-col gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-meta text-fg-subtle">{side.tag}</span>
                          <span className="text-[13px] font-medium text-fg">{side.label}</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {side.ids.map((id) => (
                            <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div key={i} className="flex items-center justify-center">
                        <span className="font-display italic text-fg-subtle">vs</span>
                      </div>
                    ),
                  )}
                </div>
              </div>
            )}
          </div>
        </Card>
      </section>
      )}

      {/* ---- Chapter 2 · Approach ---- */}
      {showApproach && (
      <section id="chapter-approach" aria-label="Solution options" className="flex scroll-mt-14 flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-display-sm font-medium text-fg" title={solutionSet?.clusterFingerprint}>
            Choose an approach
          </h2>
          {solutionSet && (
            <Button size="sm" variant="ghost" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>
              {showDetails ? 'Hide details' : 'Show details'}
              <ChevronDown className={cn('size-3.5 transition-transform', showDetails && 'rotate-180')} aria-hidden="true" />
            </Button>
          )}
        </div>

        {solutionSet ? (
          <div
            role="radiogroup"
            aria-label="Select a solution option"
            className="grid gap-4 lg:grid-cols-3"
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
                showDetails={showDetails}
                primaryRepoFullName={primaryRepoFullName}
                signalsById={signalsById}
                onSelectCitation={onSelectCitation}
              />
            ))}
          </div>
        ) : (
          <Card className="flex flex-col items-center gap-3 px-6 py-10 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-surface-hover">
              <Layers className="size-4 text-fg-subtle" aria-hidden="true" />
            </span>
            <p className="text-lead font-medium text-fg">Explore three ways to solve this</p>
            <p className="max-w-md text-body text-fg-muted">
              SignalSpec reads the mapped source files and proposes codebase-grounded options with verified paths and effort.
            </p>
            <Button
              variant="primary"
              className="mt-1"
              onClick={onGenerate}
              disabled={isGenerating || Boolean(generateDisabledReason)}
              title={generateDisabledReason ?? undefined}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              {isGenerating ? 'Solving…' : 'Solve this issue'}
            </Button>
            {generateDisabledReason && <p className="text-meta text-fg-subtle">{generateDisabledReason}</p>}
            {generationRail && <div className="w-full max-w-xl text-left">{generationRail}</div>}
          </Card>
        )}
      </section>
      )}
    </div>
  );
}

function OptionCard({
  option,
  selected,
  onSelect,
  showDetails,
  primaryRepoFullName,
  signalsById,
  onSelectCitation,
}: {
  option: SolutionOption;
  selected: boolean;
  onSelect: () => void;
  showDetails: boolean;
  primaryRepoFullName: string;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (id: string) => void;
}) {
  const resolved = option.resolvedSignalIds.length;
  const total = resolved + option.deferredSignalIds.length;
  const fileGroups = groupFilesByRepo(option.impactedFiles, primaryRepoFullName);

  return (
    <article
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer flex-col rounded-paper bg-surface p-5 transition-shadow duration-150',
        selected ? 'shadow-[0_0_0_2px_#2563EB,0_6px_16px_-4px_rgba(28,25,23,0.10)]' : 'shadow-paper hover:shadow-raised',
      )}
    >
      <div className="flex items-center gap-2">
        <span className={cn('text-meta font-medium', selected ? 'text-info' : 'text-fg-subtle')}>
          Option {option.tier} · {ARCHETYPE_LABELS[option.archetype]}
        </span>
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
            'focus-ring ml-auto flex size-5 items-center justify-center rounded-full transition-colors',
            selected ? 'bg-info-solid text-white' : 'text-transparent shadow-[inset_0_0_0_1.5px_#D6D3CC] hover:shadow-[inset_0_0_0_1.5px_#A8A29E]',
          )}
        >
          <Check className="size-3" strokeWidth={3} aria-hidden="true" />
        </button>
      </div>

      <h3 className="mt-2 text-lead font-semibold text-fg">{option.title}</h3>
      <p className="mt-0.5 text-meta text-fg-subtle">{option.tagline}</p>

      <p className="mt-3 text-meta text-fg-muted">
        Effort <span className="font-mono tabular-nums text-fg">{option.verifiedEffort.score.toFixed(1)}</span>
        {' · '}
        <span className="tabular-nums">
          {option.impactedFiles.length} files{fileGroups.length > 1 ? ` in ${fileGroups.length} repos` : ''}
        </span>
        {' · '}
        <span className="tabular-nums">
          resolves {resolved}/{total}
        </span>
      </p>
      {(option.requiresMigration || option.touchesAuthOrBilling) && (
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-warning">
          {option.requiresMigration && (
            <span className="inline-flex items-center gap-1">
              <Database className="size-3" aria-hidden="true" />
              DB migration
            </span>
          )}
          {option.touchesAuthOrBilling && (
            <span className="inline-flex items-center gap-1">
              <ShieldAlert className="size-3" aria-hidden="true" />
              Touches auth / billing
            </span>
          )}
        </p>
      )}

      <p className={cn('mt-3 text-body text-fg-muted', !showDetails && 'line-clamp-4')}>{option.approachSummary}</p>

      {showDetails && (
        <div className="mt-4 flex flex-col gap-4 border-t border-line pt-4" onClick={(event) => event.stopPropagation()}>
          <div>
            <p className="mb-1.5 text-meta font-medium text-fg-subtle">Impacted files</p>
            <div className="flex flex-col gap-3">
              {fileGroups.map(([repo, files]) => (
                <div key={repo}>
                  {fileGroups.length > 1 && (
                    <p className="mb-1 text-meta font-medium text-fg-subtle">
                      {repo} ({files.length})
                    </p>
                  )}
                  <ul className="flex flex-col gap-2.5">
                    {files.map((file) => (
                      <li key={file.path} className="flex flex-col gap-0.5">
                        <div className="flex items-start gap-1.5">
                          <span className="mt-px font-mono text-[10px] text-fg-subtle">{CHANGE_TYPE_LABELS[file.changeType]}</span>
                          <RepoChip repoFullName={repo} />
                          <MonoText
                            className="min-w-0 flex-1 break-all text-meta"
                            title={file.normalizedFrom ? `${file.path} · normalized from ${file.normalizedFrom}` : file.path}
                          >
                            {splitRepoPath(file.path, repo).path}
                          </MonoText>
                          <FileStatusBadge file={file} />
                        </div>
                        {file.symbols && file.symbols.length > 0 && (
                          <MonoText tone="info" className="break-all pl-6 text-2xs">
                            {file.symbols.join(' · ')}
                          </MonoText>
                        )}
                        <p className="pl-6 text-meta text-fg-subtle">{file.changeSummary}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <ChipRow label="Resolves" ids={option.resolvedSignalIds} signalsById={signalsById} onSelectCitation={onSelectCitation} />
            <ChipRow label="Defers" ids={option.deferredSignalIds} signalsById={signalsById} onSelectCitation={onSelectCitation} />
          </div>

          {option.contradictionResolution && (
            <p className="rounded-lg bg-warning-bg p-3 text-meta text-fg-muted">{option.contradictionResolution}</p>
          )}

          <dl className="flex flex-col gap-2 text-meta">
            {(
              [
                ['Pros', option.tradeoffs.pros, 'text-fg'],
                ['Cons', option.tradeoffs.cons, 'text-fg-muted'],
                ['Risks', option.tradeoffs.risks, 'text-warning'],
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
        </div>
      )}
    </article>
  );
}
