'use client';

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { StrategyLens } from '@/types/signalspec';
import { STRATEGY_LENS_CONFIG, STRATEGY_LENS_ORDER } from '@/lib/constants';
import { Kbd, cn } from '@/components/ui';

export interface StrategyLensSwitcherProps {
  value: StrategyLens;
  onChange: (lens: StrategyLens) => void;
  /** Bind `1`–`4` to the focuses (ignored while typing or a dialog is open). */
  enableShortcuts?: boolean;
  /** Kept for API compatibility with previous segmented control. */
  fullWidth?: boolean;
  className?: string;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function StrategyLensSwitcher({
  value,
  onChange,
  enableShortcuts = true,
  className,
}: StrategyLensSwitcherProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enableShortcuts) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const lens = STRATEGY_LENS_ORDER[Number(event.key) - 1];
      if (lens) {
        onChangeRef.current(lens);
        setOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableShortcuts]);

  useEffect(() => {
    if (!open) return;
    const activeIndex = Math.max(0, STRATEGY_LENS_ORDER.indexOf(value));
    itemRefs.current[activeIndex]?.focus();

    function onPointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, value]);

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const count = STRATEGY_LENS_ORDER.length;
    const currentIndex = itemRefs.current.findIndex((el) => el === document.activeElement);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + count) % count;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + count) % count;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = count - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    itemRefs.current[nextIndex]?.focus();
  }

  const active = STRATEGY_LENS_CONFIG[value];

  return (
    <div ref={containerRef} className={cn('relative inline-flex items-center gap-1.5', className)}>
      <span className="text-meta text-fg-subtle">Ranked for</span>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Ranking focus: ${active.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="focus-ring inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-fg transition-colors hover:bg-surface-hover"
      >
        <span>{active.label}</span>
        <ChevronDown
          className={cn('size-3.5 text-fg-subtle transition-transform duration-150', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Ranking focus"
          onKeyDown={onMenuKeyDown}
          className="absolute left-0 top-full z-40 mt-1.5 flex w-[min(300px,calc(100vw-2.5rem))] flex-col gap-0.5 rounded-paper bg-surface p-1.5 shadow-overlay"
        >
          {STRATEGY_LENS_ORDER.map((id, i) => {
            const config = STRATEGY_LENS_CONFIG[id];
            const selected = id === value;
            return (
              <button
                key={id}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  onChange(id);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className={cn(
                  'focus-ring flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                  selected ? 'bg-surface-hover' : 'hover:bg-surface-raised',
                )}
              >
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-info" aria-hidden="true">
                  {selected && <Check className="size-3.5" strokeWidth={2.5} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium leading-snug text-fg">{config.label}</span>
                  <span className="mt-0.5 block text-meta text-fg-subtle">{config.description}</span>
                </span>
                {enableShortcuts && (
                  <Kbd aria-hidden="true" className="mt-0.5 shrink-0">
                    {i + 1}
                  </Kbd>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
