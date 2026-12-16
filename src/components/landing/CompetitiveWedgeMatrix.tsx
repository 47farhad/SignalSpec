import { Check, Minus } from 'lucide-react';
import { cn } from '@/components/ui';

type Support = 'full' | 'partial' | 'none';
interface Cell {
  support: Support;
  note: string;
}

const COLUMNS = [
  { id: 'feedback', name: 'Enterprise Feedback Repos', examples: 'Dovetail · Productboard' },
  { id: 'prd', name: 'Generic AI PRD Writers', examples: 'ChatPRD · Notion AI' },
  { id: 'agents', name: 'Coding Agents Alone', examples: 'Claude Code · Cursor' },
  { id: 'bots', name: 'Naive Ticket-to-PR Bots', examples: 'Issue → PR automation' },
  { id: 'signalspec', name: 'SignalSpec', examples: 'Decision & feasibility layer' },
] as const;

type ColumnId = (typeof COLUMNS)[number]['id'];

const ROWS: readonly { capability: string; cells: Record<ColumnId, Cell> }[] = [
  {
    capability: 'Codebase awareness',
    cells: {
      feedback: { support: 'none', note: 'Blind to the repo' },
      prd: { support: 'none', note: 'Repo-blind prose' },
      agents: { support: 'full', note: 'Reads the working tree' },
      bots: { support: 'partial', note: 'File-level, per ticket' },
      signalspec: { support: 'full', note: 'RepoGraph Tier 1–2, zero clone' },
    },
  },
  {
    capability: 'Verbatim evidence verification',
    cells: {
      feedback: { support: 'partial', note: 'Manual highlight tagging' },
      prd: { support: 'none', note: 'Starts from opinion' },
      agents: { support: 'none', note: 'No evidence engine' },
      bots: { support: 'partial', note: 'One ticket, unverified' },
      signalspec: { support: 'full', note: 'Offset-verified [S-xx] quotes' },
    },
  },
  {
    capability: 'Deterministic math vs. opinion',
    cells: {
      feedback: { support: 'partial', note: 'Manual RICE scoring' },
      prd: { support: 'none', note: 'LLM narrative' },
      agents: { support: 'none', note: 'Prompt-dependent' },
      bots: { support: 'none', note: 'FIFO queue' },
      signalspec: { support: 'full', note: 'Σ(w_type · w_seg) / E^α' },
    },
  },
  {
    capability: 'Architectural trade-offs (A/B/C)',
    cells: {
      feedback: { support: 'none', note: 'Out of scope' },
      prd: { support: 'partial', note: 'Generic, ungrounded' },
      agents: { support: 'partial', note: 'Implicit, in-session' },
      bots: { support: 'none', note: 'Straight to a PR' },
      signalspec: { support: 'full', note: 'Patch · fix · guardrail, on real files' },
    },
  },
  {
    capability: 'Dual agent + engineer handoff',
    cells: {
      feedback: { support: 'none', note: 'Research reports' },
      prd: { support: 'partial', note: 'Doc export only' },
      agents: { support: 'partial', note: 'Agent only' },
      bots: { support: 'partial', note: 'PR only' },
      signalspec: { support: 'full', note: '.claude/specs + Engineer Packet' },
    },
  },
];

const SUPPORT_LABEL: Record<Support, string> = { full: 'Yes', partial: 'Partial', none: 'No' };

function SupportMark({ support, highlight }: { support: Support; highlight: boolean }) {
  if (support === 'full') {
    return <Check className={cn('size-3.5 shrink-0', highlight ? 'text-fg' : 'text-fg-muted')} aria-hidden="true" />;
  }
  if (support === 'partial') {
    return (
      <span aria-hidden="true" className="relative size-3.5 shrink-0 rounded-full border border-fg-subtle">
        <span className="absolute inset-y-0 left-0 w-1/2 rounded-l-full bg-fg-subtle" />
      </span>
    );
  }
  return <Minus className="size-3.5 shrink-0 text-fg-subtle/60" aria-hidden="true" />;
}

export function CompetitiveWedgeMatrix() {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full min-w-[920px] border-collapse text-left">
        <caption className="sr-only">SignalSpec compared with adjacent tool categories</caption>
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className="w-[200px] px-4 py-3 align-bottom text-xs font-medium text-fg-subtle">
              Capability
            </th>
            {COLUMNS.map((col) => {
              const highlight = col.id === 'signalspec';
              return (
                <th
                  key={col.id}
                  scope="col"
                  className={cn('px-4 py-3 align-bottom', highlight && 'border-x border-line-strong bg-surface-raised')}
                >
                  <span className={cn('block text-xs font-semibold', highlight ? 'text-fg' : 'text-fg-muted')}>
                    {col.name}
                  </span>
                  <span className="mt-0.5 block font-mono text-2xs font-normal text-fg-subtle">{col.examples}</span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {ROWS.map((row) => (
            <tr key={row.capability}>
              <th scope="row" className="px-4 py-3 text-[13px] font-medium text-fg">
                {row.capability}
              </th>
              {COLUMNS.map((col) => {
                const cell = row.cells[col.id];
                const highlight = col.id === 'signalspec';
                return (
                  <td
                    key={col.id}
                    className={cn('px-4 py-3 align-top', highlight && 'border-x border-line-strong bg-surface-raised')}
                  >
                    <span className="flex items-start gap-2">
                      <span className="mt-0.5">
                        <SupportMark support={cell.support} highlight={highlight} />
                      </span>
                      <span className="sr-only">{SUPPORT_LABEL[cell.support]}: </span>
                      <span
                        className={cn(
                          'text-xs leading-relaxed',
                          highlight ? 'font-mono text-fg' : cell.support === 'none' ? 'text-fg-subtle' : 'text-fg-muted',
                        )}
                      >
                        {cell.note}
                      </span>
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
