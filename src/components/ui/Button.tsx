import type { ComponentPropsWithRef } from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-fg text-white shadow-[0_1px_0_rgba(255,255,255,0.12)_inset] hover:bg-fg/90 active:bg-fg disabled:bg-fg/30',
  secondary: 'bg-surface text-fg shadow-paper hover:bg-surface-raised hover:shadow-raised',
  ghost: 'text-fg-muted hover:bg-surface-hover hover:text-fg',
  danger: 'text-danger hover:bg-danger-bg',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-7 gap-1.5 rounded-md px-2.5 text-meta',
  md: 'h-8 gap-2 rounded-md px-3 text-[13px]',
  lg: 'h-10 gap-2 rounded-lg px-4 text-body',
};

/** Shared class builder so `next/link` CTAs can look identical to buttons. */
export function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md'): string {
  return cn(
    'focus-ring inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium transition-[background-color,color,box-shadow] duration-150 disabled:pointer-events-none disabled:opacity-50',
    VARIANTS[variant],
    SIZES[size],
  );
}

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonClasses(variant, size), className)} {...props} />;
}
