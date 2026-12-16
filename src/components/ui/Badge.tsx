import type { ComponentPropsWithoutRef } from 'react';
import { cn } from './cn';

/**
 * Semantic tones — color carries meaning only:
 * - `warning` / `danger`: churn_risk, blocker, unverified, contradictions
 * - `success`: Verified paths, resolved Decision Gates, 100% Agent Ready
 * - `info`: active selection and `[S-04]` citations
 */
export type BadgeTone = 'neutral' | 'warning' | 'danger' | 'success' | 'info';

const TONES: Record<BadgeTone, string> = {
  neutral: 'border-line bg-surface-raised text-fg-muted',
  warning: 'border-amber-400/20 bg-amber-400/10 text-amber-300',
  danger: 'border-rose-400/20 bg-rose-400/10 text-rose-300',
  success: 'border-emerald-400/20 bg-emerald-400/10 text-emerald-300',
  info: 'border-sky-400/25 bg-sky-400/10 text-sky-300',
};

export interface BadgeProps extends ComponentPropsWithoutRef<'span'> {
  tone?: BadgeTone;
  mono?: boolean;
}

export function Badge({ tone = 'neutral', mono = false, className, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 text-2xs font-medium tabular-nums',
        mono && 'font-mono',
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
