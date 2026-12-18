import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { getProjectForUser } from '@/lib/db/firestore';
import { readGitHubSession } from '@/lib/security/crypto';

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

export async function generateMetadata({
  params,
}: {
  params: Promise<{ projectId: string; issueId: string }>;
}): Promise<Metadata> {
  const { projectId, issueId } = await params;
  const projectName = await resolveProjectName(projectId);
  return { title: projectName ? `Issue ${issueId} · ${projectName}` : `Issue ${issueId}` };
}

// The project shell lives in layout.tsx; the selected issue is read from the URL.
export default function ProjectPage() {
  return null;
}
