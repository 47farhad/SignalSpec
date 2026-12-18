import type { ComponentPropsWithoutRef } from 'react';
import { cn } from './cn';

export interface CardProps extends ComponentPropsWithoutRef<'div'> {
  /** Raises the paper shadow on hover for clickable / focusable cards. */
  interactive?: boolean;
}

export function Card({ interactive = false, className, ...props }: CardProps) {
  return (
    <div
      className={cn(
        'rounded-paper bg-surface shadow-paper',
        interactive && 'transition-shadow duration-150 hover:shadow-raised',
        className,
      )}
      {...props}
    />
  );
}
