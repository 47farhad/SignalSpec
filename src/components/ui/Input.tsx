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
        'h-9 w-full min-w-0 rounded-md bg-surface px-3 text-[13px] text-fg placeholder:text-fg-subtle',
        'transition-shadow duration-150 focus:outline-none disabled:opacity-50',
        invalid
          ? 'shadow-[inset_0_0_0_1px_#E11D48] focus:shadow-[inset_0_0_0_1px_#E11D48,0_0_0_3px_rgba(225,29,72,0.15)]'
          : 'shadow-[inset_0_0_0_1px_#D6D3CC] hover:shadow-[inset_0_0_0_1px_#A8A29E] focus:shadow-[inset_0_0_0_1px_#2563EB,0_0_0_3px_rgba(37,99,235,0.15)]',
        mono && 'font-mono text-meta',
        className,
      )}
      {...props}
    />
  );
}
