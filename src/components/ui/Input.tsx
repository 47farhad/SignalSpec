import type { ComponentPropsWithRef } from 'react';
import { cn } from './cn';

export interface InputProps extends ComponentPropsWithRef<'input'> {
  invalid?: boolean;
  mono?: boolean;
}

export function Input({ invalid = false, mono = false, className, ...props }: InputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        'h-9 w-full min-w-0 rounded-md border bg-canvas px-3 text-[13px] text-fg placeholder:text-fg-subtle',
        'transition-colors duration-150 focus:outline-none disabled:opacity-50',
        invalid
          ? 'border-rose-400/40 focus:border-rose-400/60'
          : 'border-line hover:border-line-strong focus:border-sky-400/50',
        mono && 'font-mono text-xs',
        className,
      )}
      {...props}
    />
  );
}
