'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, Github } from 'lucide-react';
import { buttonClasses, cn } from '@/components/ui';
import { useAuthMe } from './LandingHeader';

const caption = 'text-meta text-fg-subtle';

/** Landing hero CTAs: sign in (or open projects) next to the read-only demo project. */
export function HeroActions() {
  const auth = useAuthMe();
  const authError = useSearchParams().get('authError');
  const signedIn = auth.status === 'ready' && auth.me.authenticated;
  const oauthOff = auth.status === 'ready' && !auth.me.githubOAuthConfigured;

  return (
    <div className="flex flex-col gap-4">
      {authError && (
        <p role="alert" title={authError} className="self-start rounded-md border border-danger-line bg-danger-bg px-3 py-2 text-[13px] text-danger">
          GitHub sign-in didn’t complete. Try again.
        </p>
      )}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
        <div className="flex flex-col gap-1.5">
          {signedIn ? (
            <Link href="/projects" className={buttonClasses('primary', 'lg')}>
              Open your projects
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          ) : oauthOff ? (
            <span aria-disabled="true" className={cn(buttonClasses('primary', 'lg'), 'pointer-events-none opacity-50')}>
              <Github className="size-4" aria-hidden="true" />
              Sign in with GitHub
            </span>
          ) : (
            <a href="/api/auth/github/login?returnTo=/projects" className={buttonClasses('primary', 'lg')}>
              <Github className="size-4" aria-hidden="true" />
              Sign in with GitHub
            </a>
          )}
          <p className={caption}>{oauthOff ? 'GitHub sign-in isn’t configured on this server.' : 'Read-only access to the repos you choose · keys stay in this tab'}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Link href="/projects/demo-dub?entry=demo" className={buttonClasses(oauthOff ? 'primary' : 'secondary', 'lg')}>
            Explore the demo project
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
          <p className={caption}>No sign-in needed · dubinc/dub, pre-indexed</p>
        </div>
      </div>
    </div>
  );
}
