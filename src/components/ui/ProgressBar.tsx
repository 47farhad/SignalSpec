import { cn } from './cn';

export type ProgressTone = 'neutral' | 'info' | 'success' | 'warning';

const FILLS: Record<ProgressTone, string> = {
  neutral: 'bg-fg',
  info: 'bg-info-solid',
  success: 'bg-success-solid',
  warning: 'bg-warning-solid',
};

export interface ProgressBarProps {
  /** 0–100. Omit for an indeterminate bar. */
  value?: number;
  tone?: ProgressTone;
  /** Pulses the fill while a stream is still running. */
  active?: boolean;
  label?: string;
  showValue?: boolean;
  className?: string;
}

export function ProgressBar({
  value,
  tone = 'neutral',
  active = false,
  label,
  showValue = false,
  className,
}: ProgressBarProps) {
  const indeterminate = value === undefined;
  const pct = indeterminate ? 0 : Math.min(100, Math.max(0, value));

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {(label || showValue) && (
        <div className="flex items-center justify-between gap-3 text-meta">
          {label && <span className="text-fg-muted">{label}</span>}
          {showValue && !indeterminate && (
            <span className="font-mono tabular-nums text-fg">{Math.round(pct)}%</span>
          )}
        </div>
      )}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={indeterminate ? undefined : Math.round(pct)}
        className="relative h-1.5 w-full overflow-hidden rounded-full bg-surface-hover"
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-500 ease-snappy',
            FILLS[tone],
            active && !indeterminate && 'animate-progress-pulse',
            indeterminate && 'w-2/5 animate-progress-indeterminate',
          )}
          style={indeterminate ? undefined : { width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
