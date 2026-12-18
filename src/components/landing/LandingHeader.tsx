'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Github } from 'lucide-react';
import type { AuthMeResponse } from '@/types/signalspec';
import { buttonClasses, cn } from '@/components/ui';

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

// ---------------------------------------------------------------------------
// GET /api/auth/me — fetched once per page load, shared by the landing header, hero and app shell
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

export function useAuthMe(enabled = true): AuthState {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadAuthMe().then((me) => {
      if (live) setState(me ? { status: 'ready', me } : { status: 'unavailable' });
    });
    return () => {
      live = false;
    };
  }, [enabled]);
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
  { href: '#how', label: 'How it works' },
  { href: '#why', label: 'Why SignalSpec' },
  { href: '#privacy', label: 'Privacy' },
] as const;

export function LandingHeader() {
  const auth = useAuthMe();

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/85 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-8 px-5">
        <Link href="/" className="focus-ring flex items-center gap-2.5 rounded-md">
          <SignalSpecMark className="text-fg" />
          <span className="text-[14px] font-semibold tracking-tight text-fg">SignalSpec</span>
        </Link>

        <nav aria-label="Sections" className="hidden items-center gap-1 md:flex">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="focus-ring rounded-md px-2.5 py-1 text-[13px] text-fg-muted transition-colors hover:text-fg"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <GitHubStatusPill auth={auth} />
          <Link href="/projects/demo-dub?entry=demo" className={buttonClasses('primary', 'sm')}>
            Try the demo
          </Link>
        </div>
      </div>
    </header>
  );
}

function GitHubStatusPill({ auth }: { auth: AuthState }) {
  const base =
    'focus-ring hidden h-7 items-center gap-2 rounded-full border border-line px-2.5 text-xs transition-colors sm:inline-flex';

  if (auth.status === 'ready' && auth.me.authenticated && auth.me.githubUser) {
    return (
      <Link href="/projects" className={cn(base, 'text-fg hover:border-line-strong')}>
        {auth.me.githubUser.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={auth.me.githubUser.avatarUrl} alt="" className="size-4 rounded-full" />
        ) : (
          <Github className="size-3.5 text-fg-muted" aria-hidden="true" />
        )}
        Open projects
      </Link>
    );
  }

  if (auth.status === 'ready' && auth.me.githubOAuthConfigured) {
    return (
      <a href="/api/auth/github/login?returnTo=/projects" className={cn(base, 'text-fg-muted hover:border-line-strong hover:text-fg')}>
        <Github className="size-3.5" aria-hidden="true" />
        Sign in with GitHub
      </a>
    );
  }

  if (auth.status === 'ready') return null;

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
