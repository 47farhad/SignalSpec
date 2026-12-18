'use client';

import { Fragment, useMemo, type ReactNode } from 'react';
import { Check, ChevronDown, CircleCheck } from 'lucide-react';
import type {
  CompiledSpecOutput,
  DecisionChoice,
  DecisionGatePatch,
  ImpactedFile,
  RiskLevel,
  SignalUnit,
} from '@/types/signalspec';
import { AGENT_READINESS_WEIGHTS } from '@/lib/constants';
import { Badge, MonoText, ProgressBar, cn, type BadgeTone } from '@/components/ui';
import { CitationChip, renderTextWithCitations } from '@/components/evidence/CitationChip';
import { RepoChip, splitRepoPath } from '@/components/projects/RepoChip';
import { FileStatusBadge } from './SolutionOptionsComparison';

export interface InteractiveSpecCompilerProps {
  compiledSpec: CompiledSpecOutput;
  decisionGates: DecisionGatePatch[];
  /** Repo that unqualified paths resolve to. */
  primaryRepoFullName: string;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (signalId: string) => void;
  onSetGateChoice: (gateId: string, choice: DecisionChoice) => void;
}

const RISK_TONES: Record<RiskLevel, BadgeTone> = { low: 'neutral', medium: 'warning', high: 'danger' };
const CHOICES: readonly DecisionChoice[] = ['A', 'B'];

/** Unique, stable React keys for string lists that may repeat. */
function keyed(items: string[]): Array<{ key: string; text: string }> {
  const seen = new Map<string, number>();
  return items.map((text) => {
    const n = seen.get(text) ?? 0;
    seen.set(text, n + 1);
    return { key: n ? `${text}#${n}` : text, text };
  });
}

export function InteractiveSpecCompiler({
  compiledSpec,
  decisionGates,
  primaryRepoFullName,
  signalsById,
  onSelectCitation,
  onSetGateChoice,
}: InteractiveSpecCompilerProps) {
  const { sections, activeGateChoices } = compiledSpec;
  const fileGroups = useMemo(() => {
    const groups = new Map<string, ImpactedFile[]>();
    for (const file of sections.impactedFiles) {
      const repo = splitRepoPath(file.path, primaryRepoFullName, file.repoFullName).repoFullName;
      groups.set(repo, [...(groups.get(repo) ?? []), file]);
    }
    return [...groups];
  }, [sections.impactedFiles, primaryRepoFullName]);

  // Which gate injected each patched line → `Patched via DG-01` tags.
  const patchSource = useMemo(() => {
    const map = new Map<string, string>();
    for (const gate of decisionGates) {
      const choice = activeGateChoices[gate.id];
      if (!choice) continue;
      const patch = gate.options[choice];
      for (const line of [...patch.nonGoalsToAdd, ...patch.acceptanceCriteriaToAdd, patch.contractClause]) map.set(line, gate.id);
    }
    return map;
  }, [decisionGates, activeGateChoices]);

  const cite = (text: string) => renderTextWithCitations(text, signalsById, onSelectCitation);

  return (
    <section aria-label="Interactive spec compiler" className="flex flex-col overflow-clip rounded-paper bg-surface shadow-paper">
      <ReadinessBar compiledSpec={compiledSpec} />

      {/* ---- Decision gates ---- */}
      {decisionGates.length > 0 && (
        <div className="flex flex-col gap-4 px-6 pt-8 lg:px-10">
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline gap-3">
              <h3 className="font-display text-display-sm font-medium text-fg">Decisions</h3>
            </div>
            <p className="text-meta text-fg-subtle">Each choice patches the spec below.</p>
          </div>
          <ul className="flex flex-col gap-3">
            {decisionGates.map((gate) => (
              <DecisionGateRow
                key={gate.id}
                gate={gate}
                choice={activeGateChoices[gate.id] ?? null}
                onChoose={(choice) => onSetGateChoice(gate.id, choice)}
                signalsById={signalsById}
                onSelectCitation={onSelectCitation}
              />
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-10 px-6 py-10 lg:px-10">
        <p className="-mb-4 text-meta text-fg-subtle">Compiled spec · updates live as you decide</p>

        {/* ---- 1. Problem ---- */}
        <div className="flex max-w-[720px] flex-col">
          <SectionHeading index="1" title="Problem Statement" />
          <p className="whitespace-pre-line text-body text-fg">{cite(sections.problemStatement)}</p>
        </div>

        {/* ---- 2. Architecture ---- */}
        <div className="flex flex-col">
          <SectionHeading index="2" title="Solution Architecture" />
          {compiledSpec.selectedOptionTier === null ? (
            <p className="max-w-[720px] rounded-xl bg-surface-sunken px-4 py-3 text-meta text-fg-muted">
              Select Option A, B or C above to compile the architecture section (+{AGENT_READINESS_WEIGHTS.OPTION_SELECTED}% readiness).
            </p>
          ) : (
            <div className="flex flex-col gap-5">
              <p className="max-w-[720px] whitespace-pre-line text-body text-fg">{cite(sections.solutionArchitecture)}</p>
              {sections.impactedFiles.length > 0 && (
                <div className="overflow-x-auto rounded-xl shadow-paper">
                  <table className="w-full min-w-[520px] text-left text-meta">
                    <thead className="bg-surface-raised text-fg-subtle">
                      <tr>
                        <th className="px-3 py-2 font-medium">Path</th>
                        <th className="px-3 py-2 font-medium">Symbols</th>
                        <th className="px-3 py-2 font-medium">Change</th>
                        <th className="px-3 py-2 text-right font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {fileGroups.map(([repo, files]) => (
                        <Fragment key={repo}>
                          {fileGroups.length > 1 && (
                            <tr className="bg-surface-raised">
                              <th colSpan={4} scope="colgroup" className="px-3 py-1.5 text-left text-meta font-medium text-fg-muted">
                                {repo} · {files.length} {files.length === 1 ? 'file' : 'files'}
                              </th>
                            </tr>
                          )}
                          {files.map((file) => (
                            <tr key={file.path} className="align-top">
                              <td className="px-3 py-2.5 font-mono text-fg">
                                <RepoChip repoFullName={repo} className="mr-1.5" />
                                <span className="break-all" title={file.path}>
                                  {splitRepoPath(file.path, repo).path}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 font-mono text-info">{file.symbols?.join(', ') || '—'}</td>
                              <td className="px-3 py-2.5 text-fg-muted">{file.changeSummary}</td>
                              <td className="px-3 py-2.5 text-right">
                                <FileStatusBadge file={file} />
                              </td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ---- 3. Scope ---- */}
        <div className="flex max-w-[720px] flex-col">
          <SectionHeading index="3" title="Explicit Scope & Non-Goals" />
          <div className="grid gap-8 md:grid-cols-2">
            <SpecList label="In scope" items={sections.inScope} patched={[]} patchSource={patchSource} render={cite} marker="+" />
            <SpecList label="Non-goals" items={sections.nonGoals} patched={sections.patchedNonGoals} patchSource={patchSource} render={cite} marker="×" />
          </div>
        </div>

        {/* ---- 4. Edge cases ---- */}
        <div className="flex max-w-[720px] flex-col">
          <SectionHeading index="4" title="Edge Cases & Failure Modes" />
          <ul className="flex flex-col divide-y divide-line">
            {sections.edgeCases.map((edge) => (
              <li key={edge.scenario} className="flex flex-col gap-1.5 py-3 first:pt-0">
                <div className="flex items-start gap-2">
                  <Badge tone={RISK_TONES[edge.riskLevel]} className="capitalize">
                    {edge.riskLevel}
                  </Badge>
                  <span className="min-w-0 flex-1 text-[13px] font-medium text-fg">{edge.scenario}</span>
                </div>
                <p className="text-body text-fg-muted">{edge.expectedHandling}</p>
                {edge.relatedSignalIds && edge.relatedSignalIds.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {edge.relatedSignalIds.map((id) => (
                      <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
                    ))}
                  </div>
                )}
              </li>
            ))}
            {sections.edgeCases.length === 0 && <li className="py-3 text-meta text-fg-subtle">No edge cases documented.</li>}
          </ul>
        </div>

        {/* ---- 5. Acceptance & contract ---- */}
        <div className="flex max-w-[720px] flex-col">
          <SectionHeading index="5" title="Acceptance Criteria & Execution Contract" />
          <div className="flex flex-col gap-5">
            <SpecList
              label="Given / When / Then"
              items={sections.acceptanceCriteria}
              patched={sections.patchedAcceptanceCriteria}
              patchSource={patchSource}
              render={(text) => <GivenWhenThen text={text} render={cite} />}
              marker="✓"
            />
            <SpecList
              label="Execution contract"
              items={sections.executionContract}
              patched={sections.patchedContractClauses}
              patchSource={patchSource}
              render={cite}
              marker="§"
              mono
            />
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function ReadinessBar({ compiledSpec }: { compiledSpec: CompiledSpecOutput }) {
  const r = compiledSpec.readiness;
  const ready = r.total === AGENT_READINESS_WEIGHTS.MAX_SCORE;
  const parts = [
    { label: 'Option', value: r.optionSelectedScore, max: AGENT_READINESS_WEIGHTS.OPTION_SELECTED },
    { label: 'Paths', value: r.pathsVerifiedScore, max: AGENT_READINESS_WEIGHTS.PATHS_VERIFIED },
    { label: 'Gates', value: r.decisionGatesScore, max: AGENT_READINESS_WEIGHTS.DECISION_GATES },
    { label: 'Evidence', value: r.evidenceAndCriteriaScore, max: AGENT_READINESS_WEIGHTS.EVIDENCE_AND_CRITERIA },
  ];

  return (
    <div className="sticky top-11 z-10 flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 rounded-t-paper border-b border-line bg-surface/95 px-6 py-2 backdrop-blur-sm lg:px-10">
      <div className="flex items-center gap-2.5" role="status" aria-live="polite" aria-atomic="true">
        {ready ? (
          <CircleCheck className="size-4 text-success" aria-hidden="true" />
        ) : (
          <span className="size-2 animate-progress-pulse rounded-full bg-info-solid" aria-hidden="true" />
        )}
        <span className={cn('font-mono text-xl font-semibold tabular-nums', ready ? 'text-success' : 'text-fg')}>{r.total}%</span>
        <span className={cn('text-meta font-medium', ready ? 'text-success' : 'text-fg-muted')}>{ready ? 'Agent Ready' : 'Readiness'}</span>
      </div>
      <ProgressBar value={r.total} tone={ready ? 'success' : 'info'} className="min-w-[120px] flex-1" />
      {r.totalGatesCount > 0 && (
        <MonoText tone="subtle" className="text-meta">
          {r.resolvedGatesCount}/{r.totalGatesCount} resolved
        </MonoText>
      )}
      <details className="group/breakdown relative">
        <summary className="focus-ring inline-flex cursor-pointer list-none items-center gap-1 rounded-md px-1.5 py-1 text-meta text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg">
          Breakdown
          <ChevronDown className="size-3 transition-transform group-open/breakdown:rotate-180" aria-hidden="true" />
        </summary>
        <div className="absolute right-0 top-full z-40 mt-2 w-64 rounded-xl bg-surface p-3 shadow-overlay">
          <dl className="flex flex-col gap-1.5 text-meta">
            {parts.map((p) => (
              <div key={p.label} className="flex items-center justify-between gap-3">
                <dt className="text-fg-subtle">{p.label}</dt>
                <dd className={cn('font-mono tabular-nums', p.value === p.max ? 'text-success' : 'text-fg-muted')}>
                  {p.value}/{p.max}%
                </dd>
              </div>
            ))}
          </dl>
          {r.unverifiedPathsCount > 0 && (
            <p className="mt-2 text-meta text-warning">
              {r.unverifiedPathsCount} unverified path{r.unverifiedPathsCount === 1 ? '' : 's'}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}

function SectionHeading({ index, title }: { index: string; title: string }) {
  return (
    <div className="flex items-baseline gap-3 pb-3">
      <span className="font-mono text-meta tabular-nums text-fg-faint" aria-hidden="true">
        {index}
      </span>
      <h3 className="font-display text-display-sm font-medium text-fg">{title}</h3>
    </div>
  );
}

function DecisionGateRow({
  gate,
  choice,
  onChoose,
  signalsById,
  onSelectCitation,
}: {
  gate: DecisionGatePatch;
  choice: DecisionChoice | null;
  onChoose: (choice: DecisionChoice) => void;
  signalsById: Record<string, SignalUnit>;
  onSelectCitation: (id: string) => void;
}) {
  return (
    <li className={cn('rounded-xl p-4 transition-colors', choice ? 'bg-surface-raised' : 'bg-warning-bg')}>
      <div className="flex flex-wrap items-center gap-2">
        {choice ? (
          <Badge tone="success" dot>
            Decided
          </Badge>
        ) : (
          <Badge tone="warning" dot>
            Needs decision
          </Badge>
        )}
        <MonoText tone="subtle" className="text-2xs">
          {gate.id}
        </MonoText>
        {gate.relatedSignalIds && gate.relatedSignalIds.length > 0 && (
          <div className="ml-auto flex flex-wrap gap-1">
            {gate.relatedSignalIds.map((id) => (
              <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
            ))}
          </div>
        )}
      </div>
      <p className="mt-2 text-lead font-medium text-fg">{gate.question}</p>
      {gate.contextNote && <p className="mt-1 text-meta text-fg-subtle">{gate.contextNote}</p>}

      <div
        role="radiogroup"
        aria-label={gate.question}
        className="mt-3 grid gap-2 sm:grid-cols-2"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          const next: DecisionChoice = choice === 'A' ? 'B' : 'A';
          event.preventDefault();
          onChoose(next);
          event.currentTarget.querySelector<HTMLElement>(`[data-gate-choice="${next}"]`)?.focus();
        }}
      >
        {CHOICES.map((c) => {
          const option = gate.options[c];
          const selected = choice === c;
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={selected}
              data-gate-choice={c}
              onClick={() => onChoose(c)}
              className={cn(
                'focus-ring flex flex-col gap-1.5 rounded-lg p-3 text-left transition-[background-color,box-shadow,opacity] duration-150',
                selected
                  ? 'bg-success-bg/60 shadow-[0_0_0_2px_#047857]'
                  : cn('bg-surface shadow-paper hover:shadow-raised', choice && 'opacity-70 hover:opacity-100'),
              )}
            >
              <span className="flex items-center gap-2">
                <span
                  className={cn(
                    'flex size-5 shrink-0 items-center justify-center rounded-md font-mono text-[10px] font-semibold',
                    selected ? 'bg-success-solid text-white' : 'bg-surface-hover text-fg-muted',
                  )}
                >
                  {selected ? <Check className="size-2.5" strokeWidth={3} aria-hidden="true" /> : c}
                </span>
                <span className="text-[13px] font-medium text-fg">{option.label}</span>
                {gate.defaultChoice === c && !choice && <span className="ml-auto text-2xs text-fg-subtle">suggested</span>}
              </span>
              <span className="line-clamp-2 font-mono text-2xs text-fg-subtle">{option.contractClause}</span>
            </button>
          );
        })}
      </div>
    </li>
  );
}

function SpecList({
  label,
  items,
  patched,
  patchSource,
  render,
  marker,
  mono = false,
}: {
  label: string;
  items: string[];
  patched: string[];
  patchSource: Map<string, string>;
  render: (text: string) => ReactNode;
  marker: string;
  mono?: boolean;
}) {
  const patchedSet = new Set(patched);
  return (
    <div className={cn('flex flex-col gap-2', mono && 'rounded-xl bg-surface-sunken p-4')}>
      <h4 className="text-meta font-medium text-fg-subtle">{label}</h4>
      <ul className="flex flex-col gap-0.5">
        {keyed(items).map(({ key, text }) => {
          const isPatched = patchedSet.has(text);
          const gateId = isPatched ? patchSource.get(text) : undefined;
          return (
            <li
              key={isPatched ? `${gateId ?? 'patch'}:${key}` : key}
              className={cn('-mx-2 flex gap-2 px-2 py-1', isPatched && 'patched-line', mono ? 'font-mono text-meta text-fg-muted' : 'text-body text-fg')}
            >
              <span className="w-3 shrink-0 text-center font-mono text-fg-faint" aria-hidden="true">
                {marker}
              </span>
              <span className="min-w-0 flex-1">{render(text)}</span>
              {isPatched && (
                <Badge tone="success" className="self-start font-sans">
                  Patched via {gateId ?? 'DG'}
                </Badge>
              )}
            </li>
          );
        })}
        {items.length === 0 && <li className="py-1 text-meta text-fg-subtle">None.</li>}
      </ul>
    </div>
  );
}

/** Emphasizes the Given / When / Then keywords of an acceptance criterion. */
function GivenWhenThen({ text, render }: { text: string; render: (text: string) => ReactNode }) {
  const parts = text.split(/\b(Given|When|Then|And)\b/);
  if (parts.length === 1) return <>{render(text)}</>;
  return (
    <>
      {parts.map((part, i) =>
        /^(Given|When|Then|And)$/.test(part) ? (
          <span key={i} className="font-mono text-2xs font-semibold text-info">
            {part}
          </span>
        ) : (
          <span key={i}>{render(part)}</span>
        ),
      )}
    </>
  );
}
