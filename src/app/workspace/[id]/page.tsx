import { permanentRedirect } from 'next/navigation';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';

interface LegacyWorkspacePageProps {
  params: Promise<{ id: string }>;
}

/** Legacy `/workspace/[id]` links now live under `/projects`. */
export default async function LegacyWorkspacePage({ params }: LegacyWorkspacePageProps) {
  const { id } = await params;
  permanentRedirect(id === DEMO_WORKSPACE_ID ? `/projects/${id}?entry=demo` : `/projects/${encodeURIComponent(id)}`);
}
