'use client';

import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from './cn';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Optional count / score rendered as a tabular-nums badge. */
  badge?: number | string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
  size?: 'sm' | 'md';
  /** Stretch segments to fill the container width. */
  fullWidth?: boolean;
  className?: string;
}

/**
 * Radio-group pill control (Strategy Lens switcher, binary Decision Gates).
 * Roving tabindex: Tab enters the group, arrows / Home / End move and select.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  size = 'md',
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const pos = enabled.indexOf(options.findIndex((o) => o.value === value));
    let next: number | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = enabled[(pos + 1) % enabled.length];
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = enabled[(pos - 1 + enabled.length) % enabled.length];
    if (event.key === 'Home') next = enabled[0];
    if (event.key === 'End') next = enabled[enabled.length - 1];
    if (next === undefined) return;
    event.preventDefault();
    onChange(options[next].value);
    refs.current[next]?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-line bg-canvas p-0.5',
        fullWidth && 'flex w-full',
        className,
      )}
    >
      {options.map((option, i) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.disabled}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              'focus-ring inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40',
              size === 'sm' ? 'h-6 px-2 text-xs' : 'h-7 px-3 text-[13px]',
              fullWidth && 'flex-1',
              selected
                ? 'bg-surface-hover text-fg shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]'
                : 'text-fg-subtle hover:text-fg-muted',
            )}
          >
            {option.label}
            {option.badge !== undefined && (
              <span
                className={cn(
                  'rounded px-1 font-mono text-2xs tabular-nums',
                  selected ? 'bg-sky-400/15 text-sky-300' : 'bg-white/[0.04] text-fg-subtle',
                )}
              >
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
