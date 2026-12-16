import type { ComponentPropsWithoutRef } from 'react';
import { cn } from './cn';

export interface CardProps extends ComponentPropsWithoutRef<'div'> {
  /** Raises the border on hover for clickable / focusable cards. */
  interactive?: boolean;
}

export function Card({ interactive = false, className, ...props }: CardProps) {
  return (
    <div
      className={cn(
        'rounded-xl border border-line bg-surface',
        interactive && 'transition-colors duration-150 hover:border-line-strong',
        className,
      )}
      {...props}
    />
  );
}
