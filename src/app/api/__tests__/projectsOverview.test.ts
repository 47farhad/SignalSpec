import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type {
  GitHubSessionPayload,
  ProjectsOverviewResponse,
  SignalRunDoc,
} from '@/types/signalspec';
import { SESSION_COOKIES } from '@/lib/constants';
import * as firestore from '@/lib/db/firestore';
import { encryptPayload } from '@/lib/security/crypto';
import { GET as getProjectsOverview } from '@/app/api/projects/overview/route';

function makeAuthReq(githubUserId?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (githubUserId) {
    const session: GitHubSessionPayload = {
      githubUserId,
      githubLogin: `user-${githubUserId}`,
      accessToken: `ghu_test_${githubUserId}_1234567890`,
      issuedAt: Date.now(),
    };
    headers.cookie = `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(session)}`;
  }
  return new NextRequest('http://localhost/api/projects/overview', { headers });
}

function makeRun(): SignalRunDoc {
  return {
    id: 'run-1',
    scrubbedInputHash: 'hash-1',
    extractorVersion: 'v1',
    rawInputTruncated: 'SECRET_FEEDBACK_TEXT_MUST_NOT_LEAK',
    scrubbedBuffer: 'SECRET_FEEDBACK_TEXT_MUST_NOT_LEAK',
    offsetMap: [],
    signalUnits: [
      {
        id: 'S-01',
        sourceLabel: 'Ticket #1',
        verbatimQuote: 'SECRET_QUOTE_EXPORT_TIMEOUT',
        sourceOffset: [0, 27],
        verified: true,
        type: 'churn_risk',
        segment: 'enterprise',
        sentiment: 'churn_risk',
        capabilityRelation: 'bug_in_existing_flow',
        mappedModules: ['src/export.ts'],
        authorId: 'acct-1',
      },
      {
        id: 'S-02',
        sourceLabel: 'Ticket #2',
        verbatimQuote: 'SECRET_QUOTE_SSO_LOOP',
        sourceOffset: [30, 51],
        verified: true,
        type: 'blocker',
        segment: 'default',
        sentiment: 'blocked',
        capabilityRelation: 'bug_in_existing_flow',
        mappedModules: ['src/auth.ts'],
        authorId: 'acct-2',
      },
      {
        id: 'S-03',
        sourceLabel: 'Ticket #3',
        verbatimQuote: 'EXCLUDED_SIGNAL_QUOTE',
        sourceOffset: [60, 81],
        verified: true,
        type: 'feature_request',
        segment: 'default',
        sentiment: 'neutral',
        capabilityRelation: 'missing_capability',
        mappedModules: ['src/ui.ts'],
        authorId: 'acct-3',
        userOverrides: { excluded: true },
      },
    ],
    clusters: [
      {
        id: 'CL-01',
        slug: 'export-to-csv-times-out',
        title: 'Export to CSV times out',
        summary: 'Exports fail on large datasets.',
        signalIds: ['S-01'],
        dominantCapabilityRelation: 'bug_in_existing_flow',
        mappedModules: ['src/export.ts'],
        contradiction: null,
      },
      {
        id: 'CL-02',
        slug: 'sso-login-loop',
        title: 'SSO login loop',
        summary: 'Users get bounced back to login.',
        signalIds: ['S-02'],
        dominantCapabilityRelation: 'bug_in_existing_flow',
        mappedModules: ['src/auth.ts'],
        contradiction: null,
      },
    ],
    authorDedupVerified: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('GET /api/projects/overview', () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    firestore.resetMemoryDbForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    firestore.resetMemoryDbForTests();
  });

  it('returns 401 when unauthenticated', async () => {
    const res = await getProjectsOverview(makeAuthReq());
    expect(res.status).toBe(401);
  });

  it('returns condensed overviews without feedback text, repo graphs, or visit writes', async () => {
    const project = await firestore.createProject({
      githubUserId: '42',
      name: 'acme-web',
      repos: [{ repoFullName: 'acme/web', repoSource: 'public' }],
    });
    const run = makeRun();
    for (const signal of run.signalUnits) {
      await firestore.saveWorkspaceSignal(project.id, signal);
    }
    for (const cluster of run.clusters) {
      await firestore.saveWorkspaceIssue(project.id, cluster);
    }
    await firestore.saveSignalRun(project.id, run);

    const visitSpy = vi.spyOn(firestore, 'recordProjectVisit');

    const res = await getProjectsOverview(makeAuthReq('42'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as ProjectsOverviewResponse;

    expect(body.failed).toEqual([]);
    expect(body.overviews).toHaveLength(1);

    const ov = body.overviews[0];
    expect(ov.projectId).toBe(project.id);
    expect(ov.issueCount).toBe(2);
    expect(ov.signalCount).toBe(2); // S-03 is excluded
    expect(ov.accountCount).toBe(2);
    expect(ov.topIssues).toHaveLength(2);
    expect(ov.topIssues[0].rank).toBe(1);
    expect(ov.topIssues[0].priorityScore).toBeGreaterThan(0);
    expect(ov.topIssues[0].dominantType).toBe('churn_risk');
    expect(ov.topIssues[1].dominantType).toBe('blocker');
    expect(ov.signalMix).toEqual({
      churn_risk: 1,
      blocker: 1,
      workflow_friction: 0,
      feature_request: 0,
      enterprise: 1,
    });
    expect(ov.recentEvents).toEqual([]);
    expect(ov.sinceLastVisit).toBeNull();
    expect(ov.activity).toHaveLength(14);
    expect(ov.activity.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date))).toBe(true);

    // Read-only: must never advance the visit watermark.
    expect(visitSpy).not.toHaveBeenCalled();

    // No feedback text, repo graphs, or source leaked.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('SECRET_FEEDBACK_TEXT_MUST_NOT_LEAK');
    expect(serialized).not.toContain('SECRET_QUOTE_EXPORT_TIMEOUT');
    expect(serialized).not.toContain('SECRET_QUOTE_SSO_LOOP');
    expect(serialized).not.toContain('repoGraph');
    expect(serialized).not.toContain('rawInputTruncated');
  });

  it('collects failed project ids without failing the whole response', async () => {
    const okProject = await firestore.createProject({ githubUserId: '42', name: 'Good' });
    const badProject = await firestore.createProject({ githubUserId: '42', name: 'Bad' });

    const orig = firestore.getProjectOverview;
    vi.spyOn(firestore, 'getProjectOverview').mockImplementation(async (projectId, uid) => {
      if (projectId === badProject.id) throw new Error('Simulated Firestore error');
      return orig(projectId, uid);
    });

    const res = await getProjectsOverview(makeAuthReq('42'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as ProjectsOverviewResponse;

    expect(body.overviews.map((o) => o.projectId)).toEqual([okProject.id]);
    expect(body.failed).toEqual([badProject.id]);
  });
});
