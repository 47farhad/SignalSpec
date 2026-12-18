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
  neutral: 'bg-surface-hover text-fg-muted',
  warning: 'bg-warning-bg text-warning',
  danger: 'bg-danger-bg text-danger',
  success: 'bg-success-bg text-success',
  info: 'bg-info-bg text-info',
};

const DOTS: Record<BadgeTone, string> = {
  neutral: 'bg-fg-faint',
  warning: 'bg-warning-solid',
  danger: 'bg-danger-solid',
  success: 'bg-success-solid',
  info: 'bg-info-solid',
};

export interface BadgeProps extends ComponentPropsWithoutRef<'span'> {
  tone?: BadgeTone;
  mono?: boolean;
  /** Leading 6px status dot in the tone's solid color. */
  dot?: boolean;
}

export function Badge({ tone = 'neutral', mono = false, dot = false, className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-2xs font-medium tabular-nums',
        mono && 'font-mono',
        TONES[tone],
        className,
      )}
      {...props}
    >
      {dot && <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOTS[tone])} />}
      {children}
    </span>
  );
}
