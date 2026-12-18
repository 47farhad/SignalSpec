import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextRequest } from 'next/server';
import { ProjectsIndex } from '@/components/projects/ProjectsIndex';
import { listProjectsForUser } from '@/lib/db/firestore';
import { readGitHubSession } from '@/lib/security/crypto';

/** Most recently updated project of the signed-in user, or `null` (signed out, none, or the read failed). */
async function latestProjectId(): Promise<string | null> {
  try {
    const req = new NextRequest('http://localhost', { headers: { cookie: (await cookies()).toString() } });
    const session = readGitHubSession(req);
    return session ? ((await listProjectsForUser(session.githubUserId))[0]?.id ?? null) : null;
  } catch {
    return null;
  }
}

/** `/projects`: redirect to the latest project; otherwise the client onboarding / sign-in gate (it also redirects if this read failed). */
export default async function ProjectsPage() {
  const projectId = await latestProjectId();
  if (projectId) redirect(`/projects/${encodeURIComponent(projectId)}`);
  return <ProjectsIndex />;
}
