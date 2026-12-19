import { cn } from './cn';

export interface PriorityScoreProps {
  value: number;
  size?: 'sm' | 'lg';
  lensLabel?: string;
  className?: string;
}

/** Readable deterministic priority score label + tabular numeric value. */
export function PriorityScore({ value, size = 'sm', lensLabel, className }: PriorityScoreProps) {
  const formatted = value.toFixed(2);
  const title = lensLabel
    ? `Priority score (${lensLabel} focus): weighted customer demand ÷ estimated effort. Higher means fix sooner.`
    : 'Priority score: weighted customer demand ÷ estimated effort. Higher means fix sooner.';

  if (size === 'lg') {
    return (
      <span className={cn('inline-flex flex-col items-start', className)} title={title}>
        <span className="font-mono text-[22px] leading-tight tabular-nums text-fg">{formatted}</span>
        <span className="text-meta text-fg-subtle">priority</span>
      </span>
    );
  }

  return (
    <span className={cn('inline-flex items-baseline gap-1', className)} title={title}>
      <span className="text-meta text-fg-subtle">priority</span>
      <span className="font-mono tabular-nums text-fg-muted">{formatted}</span>
    </span>
  );
}
