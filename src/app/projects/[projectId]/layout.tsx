import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import type { ReactNode } from 'react';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { getProjectForUser } from '@/lib/db/firestore';
import { readGitHubSession } from '@/lib/security/crypto';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';

interface ProjectLayoutProps {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}

async function resolveProjectName(projectId: string): Promise<string | null> {
  if (projectId === DEMO_WORKSPACE_ID) return 'Dub (demo)';
  try {
    const req = new NextRequest('http://localhost', { headers: { cookie: (await cookies()).toString() } });
    const session = readGitHubSession(req);
    if (!session) return null;
    return (await getProjectForUser(projectId, session.githubUserId)).name;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Pick<ProjectLayoutProps, 'params'>): Promise<Metadata> {
  const { projectId } = await params;
  return { title: (await resolveProjectName(projectId)) ?? 'Project' };
}

/** Mounted once per project and kept across `/issues/[issueId]` navigation, so streams and optimistic state survive it. */
export default async function ProjectLayout({ children, params }: ProjectLayoutProps) {
  const { projectId } = await params;
  // The demo project renders fully on the server; real projects hydrate from GET /api/workspaces/[id].
  const initialData = projectId === DEMO_WORKSPACE_ID ? createDemoDubWorkspaceSnapshot() : undefined;
  return (
    <>
      <WorkspaceShell key={projectId} projectId={projectId} initialData={initialData} />
      {children}
    </>
  );
}
