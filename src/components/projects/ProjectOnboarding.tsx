'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Github } from 'lucide-react';
import { PROJECT_LIMITS } from '@/lib/constants';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { Button, Card, Input, buttonClasses } from '@/components/ui';
import { useRequiredProjects } from '@/hooks/useProjects';
import { ApiError, projectsApi } from './projectsApi';

/** Centered paper card for gates and dead ends (sign-in, not found, session expired). */
export function ProjectNotice({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <main className="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <Card className="w-full max-w-[560px] p-8">
        <h1 className="font-display text-display-sm font-medium text-fg">{title}</h1>
        {children && <div className="mt-2 text-body text-fg-muted">{children}</div>}
        {actions && <div className="mt-5 flex flex-wrap gap-2">{actions}</div>}
      </Card>
    </main>
  );
}

/** Signed-out (or expired-session) gate; returns to `returnTo` after GitHub sign-in. */
export function SignInNotice({ title, returnTo, oauthConfigured = true }: { title: string; returnTo: string; oauthConfigured?: boolean }) {
  return (
    <ProjectNotice
      title={title}
      actions={
        <>
          {oauthConfigured && (
            <a href={`/api/auth/github/login?returnTo=${encodeURIComponent(returnTo)}`} className={buttonClasses('primary', 'md')}>
              <Github className="size-3.5" aria-hidden="true" />
              Sign in with GitHub
            </a>
          )}
          <Link href="/projects/demo-dub?entry=demo" className={buttonClasses(oauthConfigured ? 'secondary' : 'primary', 'md')}>
            Explore the demo project
          </Link>
        </>
      }
    >
      {!oauthConfigured && 'GitHub sign-in isn’t configured on this server. You can still explore the demo project.'}
    </ProjectNotice>
  );
}

/** First sign-in with zero projects: name it, then add repositories in Project settings. */
export function ProjectOnboarding() {
  const ctx = useRequiredProjects();
  const router = useRouter();
  const pathname = usePathname();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { project } = await projectsApi.create(trimmed);
      ctx.upsertProject(project);
      router.push(`/projects/${encodeURIComponent(project.id)}`);
      ctx.openSettings(project.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) openUpgrade({ variant: 'feature', feature: 'projects', resume: pathname || '/projects' });
      else setError(err instanceof Error ? err.message : 'Couldn’t create the project.');
      setBusy(false);
    }
  }

  return (
    <ProjectNotice title="Create your first project">
      <p>
        A project groups the repositories one product is built from. Customer feedback and issues live at the project level.
      </p>
      <form onSubmit={(event) => void create(event)} className="mt-5 flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="first-project-name" className="text-meta font-medium text-fg-subtle">
            ① Name it
          </label>
          <div className="flex gap-2">
            <Input
              id="first-project-name"
              autoFocus
              placeholder="e.g. Billing revamp"
              value={name}
              maxLength={PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
            />
            <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
              Create project
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-meta text-danger">
              {error}
            </p>
          )}
        </div>
        <p className="text-meta text-fg-faint">② Add repositories (locked until ①)</p>
        <p className="text-meta text-fg-faint">③ Add feedback (locked until ②)</p>
      </form>
    </ProjectNotice>
  );
}
