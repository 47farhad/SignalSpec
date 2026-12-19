'use client';

import { HomeDashboard, HomeDashboardSkeleton } from '@/components/dashboard/HomeDashboard';
import { Button } from '@/components/ui';
import { useRequiredProjects } from '@/hooks/useProjects';
import { ProjectNotice, ProjectOnboarding, SignInNotice } from './ProjectOnboarding';

/** `/projects`: home dashboard, onboarding, or sign-in gate. */
export function ProjectsIndex() {
  const { auth, projects, reloadProjects } = useRequiredProjects();

  if (auth.status === 'loading' || projects.status === 'loading') {
    return <HomeDashboardSkeleton />;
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
  if (projects.items.length === 0) {
    return <ProjectOnboarding />;
  }
  return <HomeDashboard />;
}
