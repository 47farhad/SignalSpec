import type { ComponentPropsWithoutRef } from 'react';
import { cn } from './cn';

export function Kbd({ className, ...props }: ComponentPropsWithoutRef<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] bg-surface px-1 font-mono text-2xs text-fg-muted shadow-[inset_0_-1px_0_#D6D3CC,0_0_0_1px_#E8E6E1]',
        className,
      )}
      {...props}
    />
  );
}
