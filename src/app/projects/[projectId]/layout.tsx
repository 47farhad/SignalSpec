import type { ReactNode } from 'react';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';

interface ProjectLayoutProps {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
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
