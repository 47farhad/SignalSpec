'use client';

import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from './cn';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Optional count / score rendered as a tabular-nums badge. */
  badge?: number | string;
  /** Optional caption under the label, wired via `aria-describedby` (the accessible name stays the label). */
  description?: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
  size?: 'sm' | 'md' | 'lg';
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
  const baseId = useId();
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
        'inline-flex items-center gap-0.5 rounded-lg bg-surface-hover p-0.5',
        fullWidth && 'flex w-full max-w-full',
        className,
      )}
    >
      {options.map((option, i) => {
        const selected = option.value === value;
        const descriptionId = option.description ? `${baseId}-${i}-desc` : undefined;
        return (
          <button
            key={option.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-describedby={descriptionId}
            disabled={option.disabled}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              'focus-ring inline-flex items-center gap-1.5 rounded-md font-medium transition-[background-color,color,box-shadow] duration-150 disabled:pointer-events-none disabled:opacity-40',
              size === 'sm' && 'h-6 justify-center whitespace-nowrap px-2 text-meta',
              size === 'md' && 'h-7 justify-center whitespace-nowrap px-3 text-[13px]',
              size === 'lg' && 'min-h-14 flex-col items-start justify-center px-4 py-2.5 text-left text-[13px]',
              fullWidth && 'min-w-0 flex-1',
              selected ? 'bg-surface text-fg shadow-paper' : 'text-fg-muted hover:text-fg',
            )}
          >
            {option.label}
            {option.description && (
              // aria-hidden keeps it out of the radio's name; aria-describedby still exposes it as the description.
              <span id={descriptionId} aria-hidden="true" className="text-meta font-normal text-fg-subtle">
                {option.description}
              </span>
            )}
            {option.badge !== undefined && (
              <span
                className={cn(
                  'rounded px-1 font-mono text-2xs tabular-nums',
                  selected ? 'bg-info-bg text-info' : 'bg-surface-sunken text-fg-subtle',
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
