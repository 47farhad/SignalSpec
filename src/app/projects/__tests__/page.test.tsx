import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubSessionPayload } from '@/types/signalspec';
import { SESSION_COOKIES } from '@/lib/constants';
import { createProject, resetMemoryDbForTests } from '@/lib/db/firestore';
import { encryptPayload } from '@/lib/security/crypto';
import { ProjectsIndex } from '@/components/projects/ProjectsIndex';
import ProjectsPage from '../page';
import { metadata as projectsLayoutMetadata } from '../layout';
import { generateMetadata as projectLayoutMetadata } from '../[projectId]/layout';
import { generateMetadata as issuePageMetadata } from '../[projectId]/issues/[issueId]/page';

const cookieHeader = vi.hoisted(() => ({ value: '' }));

vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => cookieHeader.value }) }));
vi.mock('@/components/projects/ProjectsIndex', () => ({ ProjectsIndex: () => null }));

function signIn(githubUserId: string) {
  const session: GitHubSessionPayload = {
    githubUserId,
    githubLogin: `user-${githubUserId}`,
    accessToken: `ghu_token_${githubUserId}_1234567890`,
    issuedAt: Date.now(),
  };
  cookieHeader.value = `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(session)}`;
}

describe('/projects server page', () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    resetMemoryDbForTests();
    cookieHeader.value = '';
  });
  afterEach(() => resetMemoryDbForTests());

  it('renders ProjectsIndex without redirecting for a signed-in user with projects', async () => {
    await createProject({ githubUserId: '7', name: 'Older' });
    await createProject({ githubUserId: '7', name: 'Newer' });
    signIn('7');
    expect(ProjectsPage().type).toBe(ProjectsIndex);
  });

  it('renders the client onboarding for a signed-in user without projects', () => {
    signIn('8');
    expect(ProjectsPage().type).toBe(ProjectsIndex);
  });

  it('renders the client gate when signed out', () => {
    expect(ProjectsPage().type).toBe(ProjectsIndex);
  });

  it('sets per-route metadata for projects, demo, owned project, and issue pages', async () => {
    expect(projectsLayoutMetadata.title).toBe('Projects');
    expect(await projectLayoutMetadata({ params: Promise.resolve({ projectId: 'demo-dub' }) })).toEqual({ title: 'Dub (demo)' });
    expect(await issuePageMetadata({ params: Promise.resolve({ projectId: 'demo-dub', issueId: 'CL-01' }) })).toEqual({
      title: 'Issue CL-01 · Dub (demo)',
    });

    const created = await createProject({ githubUserId: '7', name: 'Billing revamp' });
    expect(await projectLayoutMetadata({ params: Promise.resolve({ projectId: created.id }) })).toEqual({ title: 'Project' });
    expect(await issuePageMetadata({ params: Promise.resolve({ projectId: created.id, issueId: 'CL-02' }) })).toEqual({
      title: 'Issue CL-02',
    });

    signIn('7');
    expect(await projectLayoutMetadata({ params: Promise.resolve({ projectId: created.id }) })).toEqual({ title: 'Billing revamp' });
    expect(await issuePageMetadata({ params: Promise.resolve({ projectId: created.id, issueId: 'CL-02' }) })).toEqual({
      title: 'Issue CL-02 · Billing revamp',
    });
  });
});
