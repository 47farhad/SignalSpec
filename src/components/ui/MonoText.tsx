import type { ComponentPropsWithoutRef } from 'react';
import { cn } from './cn';

export type MonoTone = 'default' | 'muted' | 'subtle' | 'success' | 'warning' | 'info';

const TONES: Record<MonoTone, string> = {
  default: 'text-fg',
  muted: 'text-fg-muted',
  subtle: 'text-fg-subtle',
  success: 'text-emerald-400',
  warning: 'text-amber-400',
  info: 'text-sky-400',
};

export interface MonoTextProps extends ComponentPropsWithoutRef<'span'> {
  tone?: MonoTone;
  truncate?: boolean;
}

/** File paths, SHAs, scores, CLI commands — monospace with tabular figures. */
export function MonoText({ tone = 'default', truncate = false, className, ...props }: MonoTextProps) {
  return (
    <span
      className={cn('font-mono text-xs tabular-nums', TONES[tone], truncate && 'truncate', className)}
      {...props}
    />
  );
}
