'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Github, KeyRound } from 'lucide-react';
import type { AuthMeResponse } from '@/types/signalspec';
import { DEFAULT_PROVIDER_MODELS } from '@/lib/constants';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { BYOKSettingsModal } from '@/components/modals/BYOKSettingsModal';
import { Badge, Button, cn } from '@/components/ui';

// ---------------------------------------------------------------------------
// Client contracts shared with Stage 2 (BYOK modal) and Stage 3 (workspace)
// ---------------------------------------------------------------------------

/** sessionStorage key holding a JSON-encoded `BYOKClientSettings`. */
export const BYOK_STORAGE_KEY = 'signalspec_byok_v1';

/**
 * Cancelable request to open the BYOK settings UI. `GlobalModalsHost` claims it
 * by calling `event.preventDefault()`; if nobody claims it the header mounts the
 * same `BYOKSettingsModal` locally so the CTA never dead-ends.
 */
export const OPEN_BYOK_EVENT = 'signalspec:open-byok';

/** Fired (same tab) by anything that writes or clears `BYOK_STORAGE_KEY`. */
export const BYOK_CHANGED_EVENT = 'signalspec:byok-changed';

/** Dispatches a cancelable window event; returns true if a listener claimed it. */
export function requestOverlay(eventName: string): boolean {
  return !window.dispatchEvent(new CustomEvent(eventName, { cancelable: true }));
}

// ---------------------------------------------------------------------------
// GET /api/auth/me — fetched once per page load, shared by header + Path C
// ---------------------------------------------------------------------------

export type AuthState =
  | { status: 'loading' }
  | { status: 'ready'; me: AuthMeResponse }
  | { status: 'unavailable' };

let authMePromise: Promise<AuthMeResponse | null> | null = null;

function loadAuthMe(): Promise<AuthMeResponse | null> {
  authMePromise ??= fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
    .then(async (res) => {
      if (!res.ok) return null;
      const json: unknown = await res.json();
      const ok = typeof json === 'object' && json !== null && 'authenticated' in json;
      return ok ? (json as AuthMeResponse) : null;
    })
    .catch(() => null);
  return authMePromise;
}

export function useAuthMe(): AuthState {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    void loadAuthMe().then((me) => {
      if (live) setState(me ? { status: 'ready', me } : { status: 'unavailable' });
    });
    return () => {
      live = false;
    };
  }, []);
  return state;
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export function SignalSpecMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className={cn('size-5', className)}>
      <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="4.25" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" />
      <path d="M5 6.5h10M5 10h6.5M5 13.5h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

const NAV = [
  { href: '#pipeline', label: 'Pipeline' },
  { href: '#paths', label: 'Get started' },
  { href: '#compare', label: 'Compare' },
] as const;

export function LandingHeader() {
  const auth = useAuthMe();
  const { settings, hasActiveKey, hasPasscode, openBYOKModal } = useBYOKKeys();
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const configured = hasActiveKey || hasPasscode;

  function openBYOK() {
    if (!openBYOKModal()) setFallbackOpen(true);
  }

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/95">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-5">
        <Link href="/" className="focus-ring flex items-center gap-2.5 rounded-md">
          <SignalSpecMark className="text-fg" />
          <span className="text-[13px] font-semibold tracking-tight text-fg">SignalSpec</span>
          <Badge mono>v0.1</Badge>
        </Link>

        <nav aria-label="Sections" className="hidden items-center gap-1 md:flex">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="focus-ring rounded-md px-2.5 py-1 text-[13px] text-fg-subtle transition-colors hover:text-fg"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <GitHubStatusPill auth={auth} />
          <Button size="sm" variant={configured ? 'secondary' : 'primary'} onClick={openBYOK} aria-haspopup="dialog">
            {configured ? (
              <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            ) : (
              <KeyRound className="size-3.5" aria-hidden="true" />
            )}
            {hasActiveKey && settings ? (
              <span>
                Key Active <span className="text-fg-subtle">({DEFAULT_PROVIDER_MODELS[settings.provider].label})</span>
              </span>
            ) : hasPasscode ? (
              'Demo Passcode Active'
            ) : (
              'Configure BYOK Key'
            )}
          </Button>
        </div>
      </div>

      <BYOKSettingsModal open={fallbackOpen} onClose={() => setFallbackOpen(false)} />
    </header>
  );
}

function GitHubStatusPill({ auth }: { auth: AuthState }) {
  const base =
    'focus-ring hidden h-7 items-center gap-2 rounded-full border border-line px-2.5 text-xs transition-colors sm:inline-flex';

  if (auth.status === 'ready' && auth.me.authenticated && auth.me.githubUser) {
    return (
      <span className={cn(base, 'text-fg')} title="GitHub App connected">
        <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
        <Github className="size-3.5 text-fg-muted" aria-hidden="true" />
        <span className="font-mono">@{auth.me.githubUser.login}</span>
      </span>
    );
  }

  if (auth.status === 'ready') {
    return (
      <a href="/api/auth/github/login?returnTo=/" className={cn(base, 'text-fg-muted hover:border-line-strong hover:text-fg')}>
        <span className="size-1.5 rounded-full bg-fg-subtle" aria-hidden="true" />
        <Github className="size-3.5" aria-hidden="true" />
        Connect GitHub
      </a>
    );
  }

  return (
    <span
      className={cn(base, 'text-fg-subtle')}
      title={auth.status === 'loading' ? 'Checking GitHub session' : 'Auth service unavailable'}
    >
      <span
        className={cn('size-1.5 rounded-full bg-fg-subtle', auth.status === 'loading' && 'animate-progress-pulse')}
        aria-hidden="true"
      />
      <Github className="size-3.5" aria-hidden="true" />
      {auth.status === 'loading' ? 'GitHub' : 'Auth offline'}
    </span>
  );
}
