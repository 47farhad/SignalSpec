import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubSessionPayload } from '@/types/signalspec';
import { SESSION_COOKIES } from '@/lib/constants';
import { createProject, resetMemoryDbForTests } from '@/lib/db/firestore';
import { encryptPayload } from '@/lib/security/crypto';
import { ProjectsIndex } from '@/components/projects/ProjectsIndex';
import ProjectsPage from '../page';

const cookieHeader = vi.hoisted(() => ({ value: '' }));

vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => cookieHeader.value }) }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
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

describe('/projects server redirect', () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    resetMemoryDbForTests();
    cookieHeader.value = '';
  });
  afterEach(() => resetMemoryDbForTests());

  it('redirects a signed-in user to their most recently updated project', async () => {
    await createProject({ githubUserId: '7', name: 'Older' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const latest = await createProject({ githubUserId: '7', name: 'Newer' });
    signIn('7');
    await expect(ProjectsPage()).rejects.toThrow(`NEXT_REDIRECT:/projects/${latest.id}`);
  });

  it('renders the client onboarding for a signed-in user without projects', async () => {
    signIn('8');
    expect((await ProjectsPage()).type).toBe(ProjectsIndex);
  });

  it('renders the client gate when signed out', async () => {
    expect((await ProjectsPage()).type).toBe(ProjectsIndex);
  });
});
