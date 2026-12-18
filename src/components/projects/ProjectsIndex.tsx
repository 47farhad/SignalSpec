'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui';
import { useRequiredProjects } from '@/hooks/useProjects';
import { ProjectNotice, ProjectOnboarding, SignInNotice } from './ProjectOnboarding';

/** `/projects`: jump to the most recently updated project, or onboard / gate. */
export function ProjectsIndex() {
  const { auth, projects, reloadProjects } = useRequiredProjects();
  const router = useRouter();
  const latestId = projects.status === 'ready' ? projects.items[0]?.id : undefined;

  useEffect(() => {
    if (latestId) router.replace(`/projects/${encodeURIComponent(latestId)}`);
  }, [latestId, router]);

  if (auth.status === 'loading' || projects.status === 'loading' || latestId) {
    return (
      <main role="status" className="flex flex-1 items-center justify-center text-meta text-fg-subtle">
        Loading projects…
      </main>
    );
  }
  if (auth.status !== 'ready' || !auth.me.authenticated) {
    return <SignInNotice title="Sign in to open your projects" returnTo="/projects" oauthConfigured={auth.status === 'ready' && auth.me.githubOAuthConfigured} />;
  }
  if (projects.status === 'error') {
    return (
      <ProjectNotice
        title="Couldn’t load projects"
        actions={
          <Button variant="secondary" onClick={() => void reloadProjects()}>
            Retry
          </Button>
        }
      >
        {projects.error}
      </ProjectNotice>
    );
  }
  return <ProjectOnboarding />;
}
