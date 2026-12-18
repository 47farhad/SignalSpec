'use client';

import { useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from './cn';
import { useDialogBehavior } from './ModalShell';

export interface DrawerShellProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Small mono metadata rendered beside the title (e.g. `[S-04]`, a file path). */
  meta?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'md' | 'lg' | 'xl' | 'xxl';
  side?: 'right' | 'left';
  className?: string;
}

const WIDTHS = { md: 'max-w-md', lg: 'max-w-xl', xl: 'max-w-3xl', xxl: 'max-w-5xl' } as const;

/** Slide-over (Evidence Drawer, RepoGraph Drawer, quick BYOK; `side="left"` for the mobile projects sidebar). */
export function DrawerShell({
  open,
  onClose,
  title,
  description,
  meta,
  children,
  footer,
  width = 'lg',
  side = 'right',
  className,
}: DrawerShellProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useDialogBehavior(open, onClose, panelRef);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <div aria-hidden="true" className="absolute inset-0 animate-fade-in bg-scrim/30" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'absolute inset-y-0 flex w-full animate-drawer-in flex-col bg-surface shadow-overlay focus:outline-none sm:inset-y-2 sm:w-[calc(100%-1rem)] sm:rounded-paper',
          side === 'left' ? 'left-0 sm:left-2' : 'right-0 sm:right-2',
          WIDTHS[width],
          className,
        )}
      >
        <header className="flex items-start justify-between gap-4 px-6 pb-3 pt-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 id={titleId} className="truncate text-lead font-semibold text-fg">
                {title}
              </h2>
              {meta}
            </div>
            {description && (
              <p id={descriptionId} className="mt-1 max-w-prose text-meta text-fg-subtle">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="focus-ring -mr-2 -mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
        {footer && (
          <footer className="flex items-center justify-end gap-2 border-t border-line bg-surface-raised px-6 py-3 sm:rounded-b-paper">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}
