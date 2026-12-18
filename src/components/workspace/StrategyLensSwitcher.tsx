'use client';

import { useEffect, useRef } from 'react';
import type { StrategyLens } from '@/types/signalspec';
import { STRATEGY_LENS_CONFIG, STRATEGY_LENS_ORDER } from '@/lib/constants';
import { Kbd, SegmentedControl, cn } from '@/components/ui';

export interface StrategyLensSwitcherProps {
  value: StrategyLens;
  onChange: (lens: StrategyLens) => void;
  /** Bind `1` / `2` / `3` to the three lenses (ignored while typing or a dialog is open). */
  enableShortcuts?: boolean;
  /** Stretch the three segments to the container width. */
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
  fullWidth = false,
  className,
}: StrategyLensSwitcherProps) {
  // α and shortcut hints stay mounted (tests read them) and reveal on hover/focus when the rail is wide;
  // hidden from inline layout at narrow viewports (<sm) and inside the 340px desktop rail (xl+) to avoid overflow.
  const hint =
    'hidden items-center gap-1 opacity-0 transition-opacity group-hover/lens:opacity-100 group-focus-within/lens:opacity-100 sm:inline-flex xl:hidden';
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
      if (lens) onChangeRef.current(lens);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableShortcuts]);

  return (
    <SegmentedControl
      aria-label="Strategy lens"
      size="sm"
      fullWidth={fullWidth}
      className={cn('group/lens', className)}
      value={value}
      onChange={onChange}
      options={STRATEGY_LENS_ORDER.map((id, i) => {
        const config = STRATEGY_LENS_CONFIG[id];
        return {
          value: id,
          label: (
            <>
              <span title={config.description}>{config.label}</span>
              <span className={hint}>
                <span className="font-mono text-2xs tabular-nums text-fg-subtle" title={config.description}>
                  α={config.effortExponent.toFixed(1)}
                </span>
                {enableShortcuts && <Kbd aria-hidden="true">{i + 1}</Kbd>}
              </span>
            </>
          ),
        };
      })}
    />
  );
}
