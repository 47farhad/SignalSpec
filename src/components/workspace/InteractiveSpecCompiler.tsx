'use client';

import { useMemo, type ReactNode } from 'react';
import { Check, CircleCheck } from 'lucide-react';
import type {
  CompiledSpecOutput,
  DecisionChoice,
  DecisionGatePatch,
  RiskLevel,
  SignalUnit,
} from '@/types/signalspec';
import { AGENT_READINESS_WEIGHTS } from '@/lib/constants';
import { Badge, MonoText, ProgressBar, cn, type BadgeTone } from '@/components/ui';
import { CitationChip, renderTextWithCitations } from '@/components/evidence/CitationChip';
import { FileStatusBadge } from './SolutionOptionsComparison';

export interface InteractiveSpecCompilerProps {
  compiledSpec: CompiledSpecOutput;
  decisionGates: DecisionGatePatch[];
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
  signalsById,
  onSelectCitation,
  onSetGateChoice,
}: InteractiveSpecCompilerProps) {
  const { readiness, sections, activeGateChoices } = compiledSpec;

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
    <section aria-label="Interactive spec compiler" className="flex flex-col rounded-xl border border-line bg-surface">
      <ReadinessBar compiledSpec={compiledSpec} />

      <div className="flex flex-col gap-8 px-5 py-5">
        {/* ---- Decision gates ---- */}
        {decisionGates.length > 0 && (
          <div className="flex flex-col gap-3">
            <SectionHeading index="DG" title="Decision Gates" meta={`${readiness.resolvedGatesCount}/${readiness.totalGatesCount} resolved`} />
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

        {/* ---- 1. Problem ---- */}
        <div className="flex flex-col gap-2.5">
          <SectionHeading index="01" title="Problem Statement & Verbatim Customer Evidence" />
          <p className="whitespace-pre-line text-[13px] leading-relaxed text-fg-muted">{cite(sections.problemStatement)}</p>
        </div>

        {/* ---- 2. Architecture ---- */}
        <div className="flex flex-col gap-2.5">
          <SectionHeading index="02" title="Selected Solution Architecture & Verified Impacted Files" />
          {compiledSpec.selectedOptionTier === null ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-3 text-xs text-fg-subtle">
              Select Option A, B or C above to compile the architecture section (+{AGENT_READINESS_WEIGHTS.OPTION_SELECTED}% readiness).
            </p>
          ) : (
            <>
              <p className="whitespace-pre-line text-[13px] leading-relaxed text-fg-muted">{cite(sections.solutionArchitecture)}</p>
              {sections.impactedFiles.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-line">
                  <table className="w-full min-w-[520px] text-left text-2xs">
                    <thead className="bg-canvas text-fg-subtle">
                      <tr>
                        <th className="px-3 py-1.5 font-medium">Path</th>
                        <th className="px-3 py-1.5 font-medium">Symbols</th>
                        <th className="px-3 py-1.5 font-medium">Change</th>
                        <th className="px-3 py-1.5 text-right font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {sections.impactedFiles.map((file) => (
                        <tr key={file.path} className="align-top">
                          <td className="px-3 py-2 font-mono text-fg">
                            <span className="break-all" title={file.path}>
                              {file.path}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-sky-300">{file.symbols?.join(', ') || '—'}</td>
                          <td className="px-3 py-2 text-fg-muted">{file.changeSummary}</td>
                          <td className="px-3 py-2 text-right">
                            <FileStatusBadge file={file} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>

        {/* ---- 3. Scope ---- */}
        <div className="flex flex-col gap-2.5">
          <SectionHeading index="03" title="Explicit Scope & Non-Goals" />
          <div className="grid gap-4 md:grid-cols-2">
            <SpecList label="In scope" items={sections.inScope} patched={[]} patchSource={patchSource} render={cite} marker="+" />
            <SpecList label="Non-goals" items={sections.nonGoals} patched={sections.patchedNonGoals} patchSource={patchSource} render={cite} marker="×" />
          </div>
        </div>

        {/* ---- 4. Edge cases ---- */}
        <div className="flex flex-col gap-2.5">
          <SectionHeading index="04" title="Edge Cases & Failure Modes" />
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
            {sections.edgeCases.map((edge) => (
              <li key={edge.scenario} className="flex flex-col gap-1.5 px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <Badge tone={RISK_TONES[edge.riskLevel]} className="uppercase">
                    {edge.riskLevel}
                  </Badge>
                  <span className="min-w-0 flex-1 text-xs font-medium text-fg">{edge.scenario}</span>
                </div>
                <p className="text-xs leading-relaxed text-fg-muted">{edge.expectedHandling}</p>
                {edge.relatedSignalIds && edge.relatedSignalIds.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {edge.relatedSignalIds.map((id) => (
                      <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
                    ))}
                  </div>
                )}
              </li>
            ))}
            {sections.edgeCases.length === 0 && <li className="px-3 py-2.5 text-xs text-fg-subtle">No edge cases documented.</li>}
          </ul>
        </div>

        {/* ---- 5. Acceptance & contract ---- */}
        <div className="flex flex-col gap-2.5">
          <SectionHeading index="05" title="Acceptance Criteria & Execution Contract" />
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
    {
      label: 'Gates',
      value: r.decisionGatesScore,
      max: AGENT_READINESS_WEIGHTS.DECISION_GATES,
      extra: `(${r.resolvedGatesCount}/${r.totalGatesCount})`,
    },
    { label: 'Evidence', value: r.evidenceAndCriteriaScore, max: AGENT_READINESS_WEIGHTS.EVIDENCE_AND_CRITERIA },
  ];

  return (
    <div className="sticky top-0 z-20 rounded-t-xl border-b border-line bg-surface/95 px-5 py-3 backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex items-center gap-2.5" role="status" aria-live="polite" aria-atomic="true">
          {ready ? (
            <CircleCheck className="size-4 text-emerald-400" aria-hidden="true" />
          ) : (
            <span className="size-2 rounded-full bg-sky-400 animate-progress-pulse" aria-hidden="true" />
          )}
          <span className={cn('font-mono text-xl font-semibold tabular-nums', ready ? 'text-emerald-300' : 'text-fg')}>{r.total}%</span>
          <span className={cn('text-xs', ready ? 'text-emerald-300' : 'text-fg-muted')}>{ready ? 'Agent Ready' : 'Readiness'}</span>
        </div>
        <ProgressBar value={r.total} tone={ready ? 'success' : 'info'} className="min-w-[120px] flex-1" />
        <MonoText tone="subtle" truncate className="min-w-0 max-w-full text-2xs" title={`.claude/specs/${compiledSpec.slug}.md`}>
          {compiledSpec.slug}.md
        </MonoText>
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-2xs tabular-nums">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center gap-1">
            <dt className="text-fg-subtle">{p.label}</dt>
            <dd className={p.value === p.max ? 'text-emerald-300' : 'text-fg-muted'}>
              {p.value}/{p.max}%{p.extra && <span className="ml-1 text-fg-subtle">{p.extra}</span>}
            </dd>
          </div>
        ))}
        {r.unverifiedPathsCount > 0 && (
          <div className="text-amber-300">{r.unverifiedPathsCount} unverified path{r.unverifiedPathsCount === 1 ? '' : 's'}</div>
        )}
      </dl>
    </div>
  );
}

function SectionHeading({ index, title, meta }: { index: string; title: string; meta?: string }) {
  return (
    <div className="flex items-baseline gap-2.5 border-b border-line pb-2">
      <MonoText tone="subtle" className="text-2xs">
        {index}
      </MonoText>
      <h3 className="text-[13px] font-semibold text-fg">{title}</h3>
      {meta && (
        <MonoText tone="subtle" className="ml-auto text-2xs">
          {meta}
        </MonoText>
      )}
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
    <li className={cn('rounded-lg border p-3.5 transition-colors', choice ? 'border-line bg-canvas' : 'border-amber-400/20 bg-amber-400/[0.03]')}>
      <div className="flex flex-wrap items-start gap-2">
        <MonoText tone={choice ? 'success' : 'warning'} className="mt-px text-2xs">
          {gate.id}
        </MonoText>
        <p className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-fg">{gate.question}</p>
        {gate.relatedSignalIds && gate.relatedSignalIds.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {gate.relatedSignalIds.map((id) => (
              <CitationChip key={id} signalId={id} signal={signalsById[id]} onSelect={onSelectCitation} />
            ))}
          </div>
        )}
      </div>
      {gate.contextNote && <p className="mt-1 pl-[42px] text-xs leading-relaxed text-fg-subtle">{gate.contextNote}</p>}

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
                'focus-ring flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-[border-color,background-color,box-shadow] duration-150',
                selected
                  ? 'border-emerald-400/40 bg-emerald-400/[0.06] shadow-[0_0_0_1px_rgba(52,211,153,0.25)]'
                  : 'border-line bg-surface hover:border-line-strong hover:bg-surface-hover',
              )}
            >
              <span className="flex items-center gap-2">
                <span
                  className={cn(
                    'flex size-4 items-center justify-center rounded font-mono text-[10px] font-semibold',
                    selected ? 'bg-emerald-400 text-canvas' : 'bg-white/[0.06] text-fg-muted',
                  )}
                >
                  {selected ? <Check className="size-2.5" strokeWidth={3} aria-hidden="true" /> : c}
                </span>
                <span className={cn('text-xs font-medium', selected ? 'text-fg' : 'text-fg-muted')}>{option.label}</span>
                {gate.defaultChoice === c && !choice && <span className="ml-auto text-2xs text-fg-subtle">suggested</span>}
              </span>
              <span className="line-clamp-2 font-mono text-2xs leading-relaxed text-fg-subtle">{option.contractClause}</span>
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
    <div className="flex flex-col gap-1.5">
      <h4 className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">{label}</h4>
      <ul className="flex flex-col gap-0.5">
        {keyed(items).map(({ key, text }) => {
          const isPatched = patchedSet.has(text);
          const gateId = isPatched ? patchSource.get(text) : undefined;
          return (
            <li
              key={isPatched ? `${gateId ?? 'patch'}:${key}` : key}
              className={cn('flex gap-2 px-2 py-1 text-xs leading-relaxed', isPatched && 'patched-line', mono ? 'font-mono text-2xs text-fg-muted' : 'text-fg-muted')}
            >
              <span className="w-3 shrink-0 text-center font-mono text-fg-subtle" aria-hidden="true">
                {marker}
              </span>
              <span className="min-w-0 flex-1">{render(text)}</span>
              {isPatched && (
                <span className="shrink-0 self-start whitespace-nowrap rounded border border-emerald-400/20 px-1 font-mono text-[10px] text-emerald-300">
                  Patched via {gateId ?? 'DG'}
                </span>
              )}
            </li>
          );
        })}
        {items.length === 0 && <li className="px-2 py-1 text-xs text-fg-subtle">None.</li>}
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
          <span key={i} className="font-mono text-2xs font-semibold text-sky-300">
            {part}
          </span>
        ) : (
          <span key={i}>{render(part)}</span>
        ),
      )}
    </>
  );
}
