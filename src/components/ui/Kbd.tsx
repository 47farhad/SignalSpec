import type { ComponentPropsWithoutRef } from 'react';
import { cn } from './cn';

export function Kbd({ className, ...props }: ComponentPropsWithoutRef<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-surface-raised px-1 font-mono text-2xs text-fg-muted',
        className,
      )}
      {...props}
    />
  );
}
