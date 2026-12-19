// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HydratedWorkspacePayload, ProjectRepoRef, UpgradeRequestDetail } from '@/types/signalspec';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { deduplicateSignals, rankClusters } from '@/lib/engine';
import { OPEN_UPGRADE_EVENT } from '@/lib/constants';
import { AhaSummary, type AhaSummaryProps } from '@/components/onboarding/AhaSummary';
import { ConnectRepoDialog } from '@/components/onboarding/ConnectRepoDialog';
import { FirstRunProgress } from '@/components/onboarding/FirstRunProgress';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';
import { ProjectsContext, type ProjectsContextValue } from '@/hooks/useProjects';

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), search: '', issueId: undefined as string | undefined }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useParams: () => ({ issueId: nav.issueId }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

const sse = (...frames: Array<[string, unknown]>) =>
  new Response(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
const done = () => sse(['complete', { workspaceId: 'p1', summary: { totalSignals: 3, clusterCount: 2 } }]);

const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
const upgrades: UpgradeRequestDetail[] = [];
const onUpgrade = (e: Event) => upgrades.push((e as CustomEvent<UpgradeRequestDetail>).detail);

beforeEach(() => {
  calls.length = 0;
  upgrades.length = 0;
  nav.push.mockClear();
  nav.replace.mockClear();
  nav.search = '';
  nav.issueId = undefined;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return Response.json({ localBridgeEnabled: false });
  });
  vi.stubGlobal('fetch', fetchMock);
  window.sessionStorage.clear();
  window.addEventListener(OPEN_UPGRADE_EVENT, onUpgrade);
});

afterEach(() => {
  cleanup();
  window.removeEventListener(OPEN_UPGRADE_EVENT, onUpgrade);
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// FirstRunProgress
// ---------------------------------------------------------------------------

const repo = (): ProjectRepoRef => ({ repoSource: 'public', repoFullName: 'acme/app', repoSnapshotPath: null, addedAt: '2026-12-18T00:00:00.000Z' });

describe('FirstRunProgress', () => {
  it('indexes the repo, then analyses the feedback, then calls onDone once', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body)) });
      return done();
    });
    const onDone = vi.fn();
    render(<FirstRunProgress projectId="p1" repos={[repo()]} onDone={onDone} />);

    expect(screen.getByRole('heading', { name: 'Reading your feedback' })).toBeInTheDocument();
    expect(screen.getByText('Reading acme/app')).toBeInTheDocument();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    expect(calls.map((c) => c.url)).toEqual(['/api/repos/index', '/api/signals/run']);
    expect(calls[0].body).toEqual({ projectId: 'p1', repoSource: 'public', repoFullName: 'acme/app' });
    expect(calls[1].body).toEqual({ workspaceId: 'p1' });
  });

  it('skips indexing for a repo that already has a snapshot, and for a project without a repo', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body)) });
      return done();
    });
    const onDone = vi.fn();
    render(<FirstRunProgress projectId="p1" repos={[]} onDone={onDone} />);

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(calls.map((c) => c.url)).toEqual(['/api/signals/run']);
    expect(screen.queryByText(/^Reading acme/)).not.toBeInTheDocument();
    expect(screen.getByText('Pulling out what customers said')).toBeInTheDocument();
    expect(screen.getByText('Grouping and ranking issues')).toBeInTheDocument();
  });

  it('shows See plans on a credits error and opens the upgrade modal, resuming the first run', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ error: 'No specs left.', code: 'CREDITS_EXHAUSTED' }, { status: 402 }),
    );
    const onDone = vi.fn();
    render(<FirstRunProgress projectId="p1" repos={[]} onDone={onDone} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No specs left.');
    fireEvent.click(within(alert).getByRole('button', { name: 'See plans' }));
    expect(upgrades).toEqual([{ variant: 'credits', resume: '/projects/p1?entry=try' }]);
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// AhaSummary
// ---------------------------------------------------------------------------

function ahaProps(overrides: Partial<AhaSummaryProps> = {}): AhaSummaryProps {
  const run = createDemoDubWorkspaceSnapshot().latestRun!;
  const signals = run.signalUnits.map((s) => ({ ...s, verified: true }));
  return {
    projectId: 'p1',
    rankedClusters: rankClusters(run.clusters, deduplicateSignals(signals).signals, 'balanced'),
    clusters: run.clusters,
    signalsById: Object.fromEntries(signals.map((s) => [s.id, s])),
    quoteCount: signals.length,
    primaryRepoFullName: 'dubinc/dub',
    hasRepo: true,
    isPro: false,
    billing: null,
    usingOwnKey: false,
    onSelectCitation: vi.fn(),
    onConnectRepo: vi.fn(),
    ...overrides,
  };
}

describe('AhaSummary', () => {
  it('shows the top 3 issues with a verbatim quote, a mono score and the files each touches', () => {
    render(<AhaSummary {...ahaProps()} />);
    const items = document.querySelectorAll<HTMLElement>('li[data-aha-issue]');
    expect(items).toHaveLength(3);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^4 issues from \d+ quotes$/);

    const first = within(items[0]);
    expect(first.getByText('#1')).toBeInTheDocument();
    expect(first.getByText(/^\d+\.\d{2}$/)).toHaveClass('font-mono');
    expect(items[0].querySelector('blockquote.quote')?.textContent).toMatch(/^“.+”$/);
    expect(first.getByText('Touches')).toBeInTheDocument();
    expect(screen.getByText(/^See all issues/)).toBeInTheDocument();
  });

  it('Ship this opens the issue with resume=solve when a repo is attached', () => {
    const props = ahaProps();
    render(<AhaSummary {...props} />);
    const top = props.rankedClusters[0].clusterId;
    fireEvent.click(within(document.querySelector<HTMLElement>(`li[data-aha-issue="${top}"]`)!).getByRole('button', { name: /Ship this/ }));
    expect(nav.push).toHaveBeenCalledWith(`/projects/p1/issues/${top}?resume=solve`);
  });

  it('without a repo it invites connecting one, and Ship this asks to connect instead of navigating', () => {
    const onConnectRepo = vi.fn();
    const props = ahaProps({ hasRepo: false, onConnectRepo });
    const clusters = props.clusters.map((c) => ({ ...c, mappedModules: [] }));
    render(<AhaSummary {...props} clusters={clusters} />);

    expect(screen.getAllByText('Connect a repo to see the files this touches.')).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('button', { name: /Ship this/ })[0]);
    expect(onConnectRepo).toHaveBeenCalledTimes(1);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('offers Watch my feedback to non-Pro users and opens the background upgrade; hides it once watching', () => {
    const { rerender } = render(<AhaSummary {...ahaProps()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Watch my feedback' }));
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]).toMatchObject({ variant: 'feature', feature: 'background', resume: '/projects/p1?resume=watch' });

    rerender(<AhaSummary {...ahaProps({ isPro: true })} />);
    expect(screen.queryByText('Keep this list current')).not.toBeInTheDocument();

    rerender(<AhaSummary {...ahaProps({ isPro: true, hasRepo: false })} />);
    expect(screen.getByText('Connect a repo to start watching.')).toBeInTheDocument();
  });

  it('keeps the demo free of the meter and the Pro upsell', () => {
    render(<AhaSummary {...ahaProps({ demo: true })} />);
    expect(screen.queryByText('Keep this list current')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// ConnectRepoDialog
// ---------------------------------------------------------------------------

describe('ConnectRepoDialog', () => {
  const open = () => render(<ConnectRepoDialog open onClose={vi.fn()} projectId="p1" />);

  it('rejects a non-GitHub URL without calling the server', async () => {
    const user = userEvent.setup();
    open();
    await user.type(screen.getByLabelText('Public GitHub repo'), 'https://example.com/x');
    await user.click(screen.getByRole('button', { name: 'Re-run with this repo' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Use a public repo like https://github.com/owner/repo');
    expect(calls).toHaveLength(0);
  });

  it('posts fromProjectId + repoUrl and opens the new project on 201', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({ projectId: 'p2', repo: null, pendingCount: 0 }, { status: 201 });
    });
    const user = userEvent.setup();
    open();
    await user.type(screen.getByLabelText('Public GitHub repo'), 'https://github.com/acme/app');
    await user.click(screen.getByRole('button', { name: 'Re-run with this repo' }));

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects/p2?entry=try'));
    expect(calls).toEqual([{ method: 'POST', url: '/api/try', body: { fromProjectId: 'p1', repoUrl: 'https://github.com/acme/app' } }]);
  });

  it('closes and opens the upgrade modal on a 402', async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: 'Pro only', code: 'PRO_REQUIRED', feature: 'projects' }, { status: 402 }));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<ConnectRepoDialog open onClose={onClose} projectId="p1" />);
    await user.type(screen.getByLabelText('Public GitHub repo'), 'https://github.com/acme/app');
    await user.click(screen.getByRole('button', { name: 'Re-run with this repo' }));

    await waitFor(() => expect(upgrades).toHaveLength(1));
    expect(upgrades[0]).toMatchObject({ variant: 'feature', feature: 'projects', resume: '/projects/p1' });
    expect(onClose).toHaveBeenCalled();
  });

  it('routes the private-repo footnote to the private_repos upgrade and resumes into settings', async () => {
    const onClose = vi.fn();
    render(<ConnectRepoDialog open onClose={onClose} projectId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Private repo? That’s on Pro.' }));
    expect(onClose).toHaveBeenCalled();
    expect(upgrades).toEqual([{ variant: 'feature', feature: 'private_repos', resume: '/projects/p1?resume=private-repo' }]);
  });
});

// ---------------------------------------------------------------------------
// WorkspaceShell: gating, anonymous header, first run
// ---------------------------------------------------------------------------

function liveProject(overrides: Partial<HydratedWorkspacePayload> = {}): HydratedWorkspacePayload {
  const snapshot = createDemoDubWorkspaceSnapshot();
  snapshot.workspace = { ...snapshot.workspace, id: 'p1', ownerType: 'anon', name: 'My feedback' };
  return { ...snapshot, solutionSetsByClusterId: {}, ...overrides };
}

const projectsContext = {
  auth: { status: 'ready', me: { authenticated: false, localBridgeEnabled: false, githubOAuthConfigured: true } },
  projects: { status: 'ready', items: [] },
  indexRuns: {},
  hasCredentials: false,
  repoGraphTarget: null,
  closeRepoGraph: vi.fn(),
  openSettings: vi.fn(),
  setProjectProcessing: vi.fn(),
  setProjectUnseen: vi.fn(),
} as unknown as ProjectsContextValue;

function renderShell(projectId: string, initialData: HydratedWorkspacePayload) {
  return render(
    <ProjectsContext.Provider value={projectsContext}>
      <WorkspaceShell projectId={projectId} initialData={initialData} />
    </ProjectsContext.Provider>,
  );
}

function stubShellFetch(billing: { plan: string; remaining: number }) {
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url === '/api/billing/status') {
      return Response.json({
        plan: billing.plan,
        signedIn: billing.plan !== 'anon',
        credits: { allowance: 3, used: 3 - billing.remaining, topUp: 0, remaining: billing.remaining },
        periodEndsAt: null,
        stripeConfigured: true,
        hasBillingAccount: false,
      });
    }
    if (url === '/api/workspaces/p1') return Response.json(liveProject());
    if (url === '/api/auth/me') return Response.json({ authenticated: false, localBridgeEnabled: false, githubOAuthConfigured: true });
    return Response.json({ localBridgeEnabled: false });
  });
}

describe('WorkspaceShell onboarding', () => {
  it('an anonymous project with no credits opens the upgrade modal on resume=solve, without calling solve', async () => {
    stubShellFetch({ plan: 'anon', remaining: 0 });
    nav.issueId = 'CL-03';
    nav.search = 'resume=solve';
    renderShell('p1', liveProject());

    await waitFor(() => expect(upgrades).toHaveLength(1));
    expect(upgrades[0]).toMatchObject({ variant: 'credits', resume: '/projects/p1/issues/CL-03?resume=solve' });
    expect(calls.some((c) => c.url.includes('/solve'))).toBe(false);
    expect(nav.replace).toHaveBeenCalledWith('/projects/p1/issues/CL-03?step=approach');
  });

  it('shows Save this project and the credit meter for an anonymous project inside More menu, but not for the demo', async () => {
    stubShellFetch({ plan: 'anon', remaining: 2 });
    renderShell('p1', liveProject());

    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    const save = await screen.findByRole('menuitem', { name: 'Save this project' });
    expect(save.getAttribute('href')).toMatch(/^\/api\/auth\/github\/login\?returnTo=/);
    expect((await screen.findAllByText(/free specs left/)).length).toBeGreaterThan(0);
    cleanup();

    stubShellFetch({ plan: 'anon', remaining: 2 });
    renderShell('demo-dub', createDemoDubWorkspaceSnapshot());
    await screen.findByRole('heading', { level: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Save this project' })).not.toBeInTheDocument();
    expect(screen.queryByText(/free specs left/)).not.toBeInTheDocument();
  });

  it('streams the first run when entry=try and nothing has been analysed yet, hiding the issue list', async () => {
    stubShellFetch({ plan: 'anon', remaining: 3 });
    nav.search = 'entry=try';
    renderShell('p1', liveProject({ latestRun: null }));

    expect(await screen.findByRole('heading', { name: 'Reading your feedback' })).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/signals/run')).toBe(true));
    expect(screen.queryByRole('region', { name: 'Prioritized issues' })).not.toBeInTheDocument();
  });
});
