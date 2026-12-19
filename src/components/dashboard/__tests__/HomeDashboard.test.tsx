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
    { id: 'CL-07', title: 'Export to CSV times out', priorityScore: 2.41, rank: 1, signalCount: 12 },
    { id: 'CL-02', title: 'SSO login loop', priorityScore: 2.1, rank: 2, signalCount: 8 },
  ],
  sinceLastVisit: null,
  activity: makeActivity(),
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

  it('shows greeting, catch-up changes, and project cards with one Details disclosure expanded at a time', async () => {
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
              { id: 'CL-07', title: 'Export to CSV times out', priorityScore: 2.41, rank: 1, signalCount: 12, change: { kind: 'new' } },
              { id: 'CL-02', title: 'SSO login loop', priorityScore: 2.1, rank: 1, signalCount: 8, change: { kind: 'moved', fromRank: 3, toRank: 1 } },
            ],
          },
        }),
        makeOverview('p2', {
          issueCount: 6,
          signalCount: 48,
          accountCount: 11,
          pendingCount: 3,
          topIssues: [{ id: 'CL-04', title: 'Invoice PDFs missing VAT', priorityScore: 1.88, rank: 1, signalCount: 6 }],
          sinceLastVisit: null,
        }),
      ],
      failed: [],
    });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: /Good (morning|afternoon|evening), ada/ })).toBeInTheDocument();
    expect(await screen.findByText((_, el) => el?.tagName === 'P' && /4 new issues since your last visit/.test(el.textContent ?? ''))).toBeInTheDocument();

    const catchUp = screen.getByRole('region', { name: 'Catch up' });
    expect(within(catchUp).getByText('acme-web')).toBeInTheDocument();
    expect(within(catchUp).getByText('4 new issues · 12 new signals')).toBeInTheDocument();
    expect(within(catchUp).getByRole('link', { name: /CL-07/ })).toHaveAttribute('href', '/projects/p1/issues/CL-07');
    expect(within(catchUp).getByText('new')).toBeInTheDocument();
    expect(within(catchUp).getByText('↑ 3→1')).toBeInTheDocument();

    // Only one card Details disclosure expanded at a time.
    const detailButtons = await screen.findAllByRole('button', { name: 'Details' });
    expect(detailButtons).toHaveLength(2);
    fireEvent.click(detailButtons[0]);
    expect(detailButtons[0]).toHaveAttribute('aria-expanded', 'true');
    expect(detailButtons[1]).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(detailButtons[1]);
    expect(detailButtons[0]).toHaveAttribute('aria-expanded', 'false');
    expect(detailButtons[1]).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows all caught up when no project has changes and renders per-card retry on failure', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    let retried = false;

    mockApi([p1], () => {
      if (!retried) {
        retried = true;
        return { overviews: [], failed: ['p1'] };
      }
      return { overviews: [makeOverview('p1')], failed: [] };
    });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    expect(await screen.findByText('You’re all caught up.')).toBeInTheDocument();
    expect(await screen.findByText('Couldn’t load stats')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('212')).toBeInTheDocument());
  });

  it('opens the create form from New project button and navigates on submit', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    mockApi([p1], { overviews: [makeOverview('p1')], failed: [] });

    render(
      <ProjectsShell>
        <HomeDashboard />
      </ProjectsShell>,
    );

    const main = await screen.findByRole('main');
    const yourProjects = within(main).getByRole('region', { name: 'Your projects' });
    fireEvent.click(within(yourProjects).getByRole('button', { name: 'New project' }));

    const input = within(yourProjects).getByRole('textbox', { name: 'New project name' });
    fireEvent.change(input, { target: { value: 'Mobile app' } });
    fireEvent.click(within(yourProjects).getByRole('button', { name: 'Create project' }));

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

  it('renders Pulse totals, Activity project filter, priority labels, and card sparkline captions', async () => {
    const p1 = makeProject('p1', 'acme-web', '2026-02-01T00:00:00.000Z');
    const p2 = makeProject('p2', 'billing-svc', '2026-02-10T00:00:00.000Z');

    mockApi([p1, p2], {
      overviews: [
        makeOverview('p1', {
          pendingCount: 2,
          accountCount: 30,
          activity: makeActivity({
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
    expect(await within(pulse).findByText('12')).toBeInTheDocument(); // signals 14d sum
    expect(within(pulse).getByText('waiting to process')).toBeInTheDocument();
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
