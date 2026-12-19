// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AuthMeResponse,
  ProjectActivityDay,
  ProjectDoc,
  ProjectOverview,
  ProjectsOverviewResponse,
} from '@/types/signalspec';
import { ProjectsShell } from '@/components/projects/ProjectsShell';
import { HomeDashboard } from '@/components/dashboard/HomeDashboard';
import { buildFixNextRows } from '@/components/dashboard/FixNextCard';

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  params: {} as { projectId?: string },
  pathname: '/projects',
  auth: { status: 'ready' } as { status: string; me?: AuthMeResponse },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useParams: () => nav.params,
  usePathname: () => nav.pathname,
}));

vi.mock('@/components/landing/LandingHeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/landing/LandingHeader')>()),
  useAuthMe: () => nav.auth,
}));

const ME: AuthMeResponse = {
  authenticated: true,
  githubUser: { id: '1', login: 'ada' },
  localBridgeEnabled: false,
  githubOAuthConfigured: true,
};

const makeProject = (id: string, name: string, updatedAt: string, indexed = true): ProjectDoc => ({
  id,
  name,
  repos: [
    {
      repoFullName: `acme/${id}`,
      repoSource: 'public',
      repoSnapshotPath: indexed ? `public/snapshots/${id}` : null,
      addedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  ownerType: 'github',
  ownerId: '1',
  repoSource: 'public',
  repoFullName: `acme/${id}`,
  repoSnapshotPath: indexed ? `public/snapshots/${id}` : null,
  activeLens: 'balanced',
  latestRunId: null,
  expiresAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt,
});

const makeActivity = (
  overrides: Record<number, Partial<ProjectActivityDay>> = {},
): ProjectActivityDay[] => {
  const start = Date.UTC(2026, 11, 6);
  return Array.from({ length: 14 }, (_, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    signals: 0,
    newIssues: 0,
    ...overrides[i],
  }));
};

const makeOverview = (
  projectId: string,
  overrides: Partial<ProjectOverview> = {},
): ProjectOverview => ({
  projectId,
  issueCount: 14,
  signalCount: 212,
  accountCount: 37,
  pendingCount: 0,
  storedCount: 212,
  background: {
    state: 'idle',
    pendingCount: 0,
    lastProcessedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    lastProcessedCount: 4,
    failedItemCount: 0,
  },
  topIssues: [
    {
      id: 'CL-07',
      title: 'Export to CSV times out',
      priorityScore: 2.41,
      rank: 1,
      signalCount: 12,
      dominantType: 'churn_risk',
    },
    {
      id: 'CL-02',
      title: 'SSO login loop',
      priorityScore: 2.1,
      rank: 2,
      signalCount: 8,
      dominantType: 'blocker',
    },
  ],
  sinceLastVisit: null,
  activity: makeActivity(),
  signalMix: {
    churn_risk: 2,
    blocker: 2,
    workflow_friction: 1,
    feature_request: 1,
    enterprise: 2,
  },
  recentEvents: [],
  ...overrides,
});

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

function mockApi(projects: ProjectDoc[], overviewRes: ProjectsOverviewResponse | (() => ProjectsOverviewResponse)) {
  fetchMock.mockImplementation(async (input, init) => {
    const key = `${init?.method ?? 'GET'} ${String(input).split('?')[0]}`;
    if (key === 'GET /api/projects') return Response.json({ projects });
    if (key === 'GET /api/projects/overview') {
      return Response.json(typeof overviewRes === 'function' ? overviewRes() : overviewRes);
    }
    if (key === 'POST /api/projects') {
      const body = JSON.parse(String(init?.body)) as { name: string };
      return Response.json({ project: makeProject('new-proj', body.name, '2026-03-01T00:00:00.000Z', false) }, { status: 201 });
    }
    return Response.json({ error: `unmocked ${key}` }, { status: 500 });
  });
}

describe('buildFixNextRows', () => {
  it('dedupes by projectId+id, keeps change markers, sorts by priorityScore desc, and caps at 6', () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    const p2 = makeProject('p2', 'billing-svc', '2026-02-02T00:00:00.000Z');
    const overviews: Record<string, ProjectOverview> = {
      p1: makeOverview('p1', {
        topIssues: [
          { id: 'CL-01', title: 'A', priorityScore: 1.0, rank: 3, signalCount: 1, dominantType: null },
          { id: 'CL-02', title: 'B', priorityScore: 4.5, rank: 1, signalCount: 4, dominantType: 'churn_risk' },
          { id: 'CL-03', title: 'C', priorityScore: 2.0, rank: 2, signalCount: 2, dominantType: 'blocker' },
          { id: 'CL-04', title: 'D', priorityScore: 3.1, rank: 2, signalCount: 3, dominantType: 'workflow_friction' },
        ],
        sinceLastVisit: {
          since: '2026-01-31T00:00:00.000Z',
          newSignals: 5,
          newIssueCount: 1,
          movedCount: 0,
          grownCount: 0,
          changedIssues: [
            {
              id: 'CL-02',
              title: 'B',
              priorityScore: 4.5,
              rank: 1,
              signalCount: 4,
              dominantType: 'churn_risk',
              change: { kind: 'new' },
            },
          ],
        },
      }),
      p2: makeOverview('p2', {
        topIssues: [
          { id: 'CL-01', title: 'E', priorityScore: 5.0, rank: 1, signalCount: 6, dominantType: 'blocker' },
          { id: 'CL-02', title: 'F', priorityScore: 3.9, rank: 2, signalCount: 2, dominantType: 'feature_request' },
          { id: 'CL-03', title: 'G', priorityScore: 2.5, rank: 3, signalCount: 1, dominantType: null },
        ],
      }),
    };

    const rows = buildFixNextRows([p1, p2], overviews, 6);
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => `${r.projectId}:${r.issue.id}`)).toEqual([
      'p2:CL-01',
      'p1:CL-02',
      'p2:CL-02',
      'p1:CL-04',
      'p2:CL-03',
      'p1:CL-03',
    ]);
    // Deduped entry preserves the change marker from sinceLastVisit
    expect(rows[1].issue.change).toEqual({ kind: 'new' });
  });
});

describe('HomeDashboard', () => {
  beforeEach(() => {
    nav.push.mockReset();
    nav.replace.mockReset();
    nav.pathname = '/projects';
    nav.params = {};
    nav.auth = { status: 'ready', me: ME };
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows hero briefing, Fix Next leaderboard, Signal Mix, Recent feed, and independent Details disclosures', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    const p2 = makeProject('p2', 'billing-svc', '2026-02-10T00:00:00.000Z');

    mockApi([p1, p2], {
      overviews: [
        makeOverview('p1', {
          sinceLastVisit: {
            since: '2026-01-31T00:00:00.000Z',
            newSignals: 12,
            newIssueCount: 4,
            movedCount: 1,
            grownCount: 0,
            changedIssues: [
              {
                id: 'CL-07',
                title: 'Export to CSV times out',
                priorityScore: 2.41,
                rank: 1,
                signalCount: 12,
                dominantType: 'churn_risk',
                change: { kind: 'new' },
              },
              {
                id: 'CL-02',
                title: 'SSO login loop',
                priorityScore: 2.1,
                rank: 1,
                signalCount: 8,
                dominantType: 'blocker',
                change: { kind: 'moved', fromRank: 3, toRank: 1 },
              },
            ],
          },
          recentEvents: [
            { at: new Date(Date.now() - 60_000).toISOString(), kind: 'batch', newSignals: 3, newIssues: 1 },
          ],
        }),
        makeOverview('p2', {
          issueCount: 6,
          signalCount: 48,
          accountCount: 11,
          pendingCount: 3,
          topIssues: [
            {
              id: 'CL-04',
              title: 'Invoice PDFs missing VAT',
              priorityScore: 4.12,
              rank: 1,
              signalCount: 6,
              dominantType: 'workflow_friction',
            },
          ],
          sinceLastVisit: null,
          signalMix: {
            churn_risk: 0,
            blocker: 1,
            workflow_friction: 1,
            feature_request: 0,
            enterprise: 1,
          },
          recentEvents: [
            { at: new Date(Date.now() - 5 * 60_000).toISOString(), kind: 'rebuild', newSignals: 0, newIssues: 2 },
          ],
        }),
      ],
      failed: [],
    });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: /Good (morning|afternoon|evening), ada/ }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        (_, el) =>
          el?.tagName === 'P' &&
          /12 new signals created 4 new issues since your last visit/.test(el.textContent ?? ''),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Invoice PDFs missing VAT' }),
    ).toHaveAttribute('href', '/projects/p2/issues/CL-04');

    // What to fix next leaderboard
    const fixNext = screen.getByRole('region', { name: /What to fix next/ });
    const fixLinks = within(fixNext).getAllByRole('link');
    expect(fixLinks[0]).toHaveAttribute('href', '/projects/p2/issues/CL-04');
    expect(fixLinks[1]).toHaveAttribute('href', '/projects/p1/issues/CL-07');
    expect(within(fixNext).getByText('new')).toBeInTheDocument();
    expect(within(fixNext).getByText('↑ 3→1')).toBeInTheDocument();

    // What customers say mix card
    const mix = screen.getByRole('region', { name: /What customers say/ });
    expect(within(mix).getByText('Churn risk')).toBeInTheDocument();
    expect(within(mix).getByText('Blocker')).toBeInTheDocument();
    expect(within(mix).getByText(/from enterprise accounts/)).toBeInTheDocument();

    // Recent feed
    const recent = screen.getByRole('region', { name: 'Recent' });
    expect(within(recent).getByText('Rebuilt issues')).toBeInTheDocument();
    expect(
      within(recent).getByText(
        (_, el) => el?.tagName === 'P' && /3 signals · 1 new issue/.test(el.textContent ?? ''),
      ),
    ).toBeInTheDocument();

    // Only one card Details disclosure expanded at a time; neighbour stays closed and inert.
    const detailButtons = await screen.findAllByRole('button', { name: 'Details' });
    expect(detailButtons).toHaveLength(2);
    const panel0 = document.getElementById(detailButtons[0].getAttribute('aria-controls')!);
    const panel1 = document.getElementById(detailButtons[1].getAttribute('aria-controls')!);
    expect(panel0).toHaveAttribute('aria-hidden', 'true');
    expect(panel1).toHaveAttribute('aria-hidden', 'true');

    fireEvent.click(detailButtons[0]);
    expect(detailButtons[0]).toHaveAttribute('aria-expanded', 'true');
    expect(detailButtons[1]).toHaveAttribute('aria-expanded', 'false');
    expect(panel0).toHaveAttribute('aria-hidden', 'false');
    expect(panel0).not.toHaveAttribute('inert');
    expect(panel1).toHaveAttribute('aria-hidden', 'true');
    expect(panel1).toHaveAttribute('inert');

    fireEvent.click(detailButtons[1]);
    expect(detailButtons[0]).toHaveAttribute('aria-expanded', 'false');
    expect(detailButtons[1]).toHaveAttribute('aria-expanded', 'true');
    expect(panel0).toHaveAttribute('aria-hidden', 'true');
    expect(panel0).toHaveAttribute('inert');
    expect(panel1).toHaveAttribute('aria-hidden', 'false');
    expect(panel1).not.toHaveAttribute('inert');
  });

  it('shows empty states when no issues/signals/events exist and renders per-card retry on failure', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    let retried = false;

    mockApi([p1], () => {
      if (!retried) {
        retried = true;
        return { overviews: [], failed: ['p1'] };
      }
      return {
        overviews: [
          makeOverview('p1', {
            topIssues: [],
            signalMix: { churn_risk: 0, blocker: 0, workflow_friction: 0, feature_request: 0, enterprise: 0 },
            recentEvents: [],
          }),
        ],
        failed: [],
      };
    });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    expect(await screen.findByText(/Quiet week, nothing new to process\./)).toBeInTheDocument();
    expect(await screen.findByText('Couldn’t load stats')).toBeInTheDocument();
    expect(screen.getByText('No signals yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing processed yet.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('212')).toBeInTheDocument());
  });

  it('opens the create form from the hero New project button and navigates on submit', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    mockApi([p1], { overviews: [makeOverview('p1')], failed: [] });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    const main = await screen.findByRole('main');
    const hero = within(main).getByRole('banner');
    fireEvent.click(within(hero).getByRole('button', { name: 'New project' }));

    const input = within(main).getByRole('textbox', { name: 'New project name' });
    fireEvent.change(input, { target: { value: 'Mobile app' } });
    fireEvent.click(within(main).getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects/new-proj'));
  });

  it('marks the Home row active in the sidebar when on /projects', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    mockApi([p1], { overviews: [makeOverview('p1')], failed: [] });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    const homeLink = await screen.findByRole('link', { name: 'Home' });
    expect(homeLink).toHaveAttribute('href', '/projects');
    expect(homeLink).toHaveAttribute('aria-current', 'page');
  });

  it('renders Pulse totals with week-over-week deltas, Activity project filter, and card sparkline captions', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    const p2 = makeProject('p2', 'billing-svc', '2026-02-10T00:00:00.000Z');

    mockApi([p1, p2], {
      overviews: [
        makeOverview('p1', {
          pendingCount: 2,
          accountCount: 30,
          activity: makeActivity({
            2: { signals: 3, newIssues: 0 },
            10: { signals: 8, newIssues: 1 },
            13: { signals: 4, newIssues: 1 },
          }),
        }),
        makeOverview('p2', {
          pendingCount: 0,
          accountCount: 11,
          activity: makeActivity(),
        }),
      ],
      failed: [],
    });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    const pulse = await screen.findByRole('region', { name: 'Pulse' });
    expect(await within(pulse).findByText('15')).toBeInTheDocument(); // 3 + 8 + 4 signals 14d
    expect(within(pulse).getByText('signals 14d')).toBeInTheDocument();
    expect(within(pulse).getAllByText(/vs last week/)).toHaveLength(2);
    expect(within(pulse).getByText(/2 items in queue/)).toBeInTheDocument();
    expect(within(pulse).getByText('accounts heard from')).toBeInTheDocument();
    expect(within(pulse).getByText('41')).toBeInTheDocument();

    const activity = screen.getByRole('region', { name: /Activity/ });
    const filter = within(activity).getByRole('combobox', { name: 'Activity for' });
    fireEvent.change(filter, { target: { value: 'p2' } });
    expect(within(activity).getByText('No new feedback processed in the last 14 days.')).toBeInTheDocument();

    // Project card sparkline captions
    expect(screen.getByText('this week')).toBeInTheDocument();
    expect(screen.getByText('quiet this week')).toBeInTheDocument();
  });
});
