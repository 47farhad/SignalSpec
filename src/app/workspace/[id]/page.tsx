import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';

interface WorkspacePageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ entry?: string; autorun?: string }>;
}

export default async function WorkspacePage({ params, searchParams }: WorkspacePageProps) {
  const { id } = await params;
  const { entry, autorun } = await searchParams;
  // Path A renders fully on the server; Path B / C hydrate from GET /api/workspaces/[id].
  const initialData = id === DEMO_WORKSPACE_ID ? createDemoDubWorkspaceSnapshot() : undefined;

  return <WorkspaceShell key={id} workspaceId={id} initialData={initialData} entryMode={entry} autorunMode={autorun} />;
}
