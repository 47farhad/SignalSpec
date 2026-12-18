// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AuthMeResponse, ProjectDoc, ProjectRepoRef, RepoSuggestion } from '@/types/signalspec';
import { ProjectsShell } from '@/components/projects/ProjectsShell';
import { ProjectsIndex } from '@/components/projects/ProjectsIndex';
import { ProjectSetupCard } from '@/components/projects/ProjectSetupCard';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  params: {} as { projectId?: string },
  auth: { status: 'loading' } as { status: string; me?: unknown },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useParams: () => nav.params,
  usePathname: () => '/projects/p1',
}));

vi.mock('@/components/landing/LandingHeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/landing/LandingHeader')>()),
  useAuthMe: () => nav.auth,
}));

const ME: AuthMeResponse = {
  authenticated: true,
  githubUser: { id: '1', login: 'octo' },
  localBridgeEnabled: false,
  githubOAuthConfigured: true,
};
const signedIn = () => (nav.auth = { status: 'ready', me: ME });
const signedOut = () => (nav.auth = { status: 'ready', me: { ...ME, authenticated: false, githubUser: undefined } });

const repo = (repoFullName: string, indexed = true): ProjectRepoRef => ({
  repoFullName,
  repoSource: 'oauth',
  repoSnapshotPath: indexed ? `users/1/snapshots/${repoFullName}` : null,
  addedAt: '2026-01-01T00:00:00.000Z',
});

const project = (id: string, name: string, repos: ProjectRepoRef[], updatedAt = '2026-01-02T00:00:00.000Z'): ProjectDoc => ({
  id,
  name,
  repos,
  ownerType: 'github',
  ownerId: '1',
  repoSource: 'oauth',
  repoFullName: repos[0]?.repoFullName ?? '',
  repoSnapshotPath: repos[0]?.repoSnapshotPath ?? null,
  activeLens: 'balanced',
  latestRunId: null,
  expiresAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt,
});

const suggestion = (fullName: string, reason: string, flags: { fork?: boolean; archived?: boolean } = {}): RepoSuggestion => ({
  repo: {
    id: 1,
    fullName,
    owner: fullName.split('/')[0],
    defaultBranch: 'main',
    private: true,
    description: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    language: 'TypeScript',
    topics: [],
    pushedAt: null,
    fork: flags.fork ?? false,
    archived: flags.archived ?? false,
  },
  score: 5,
  reason,
});

type Handler = (body: Record<string, unknown> | undefined) => unknown;
const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

/** Routes fetches by `METHOD /path`; a non-Response return value is sent as JSON. */
function api(handlers: Record<string, Handler>) {
  fetchMock.mockImplementation(async (input, init) => {
    const key = `${init?.method ?? 'GET'} ${String(input).split('?')[0]}`;
    const handler = handlers[key];
    if (!handler) return Response.json({ error: `unmocked ${key}` }, { status: 500 });
    const out = handler(init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined);
    return out instanceof Response ? out : Response.json(out);
  });
}
const sent = (key: string) =>
  fetchMock.mock.calls.filter(([url, init]) => `${init?.method ?? 'GET'} ${String(url).split('?')[0]}` === key).map(([, init]) => init);

const sseComplete = () => new Response('event: complete\ndata: {"summary":{}}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });

function mount(children: React.ReactNode = <p>page</p>) {
  return render(<ProjectsShell>{children}</ProjectsShell>);
}
const sidebar = () => screen.getByRole('navigation', { name: 'Projects' });
const dialog = () => screen.getByRole('dialog', { name: 'Project settings' });

beforeEach(() => {
  nav.params = { projectId: 'p1' };
  nav.push.mockReset();
  nav.replace.mockReset();
  window.sessionStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  signedIn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

describe('projects sidebar', () => {
  const billing = project('p1', 'Billing revamp', [repo('acme/dub'), repo('acme/api', false)]);
  const mobile = project('p2', 'Mobile app', [repo('acme/app')], '2026-01-01T00:00:00.000Z');

  it('lists projects, expands the active one and labels repo status for screen readers', async () => {
    api({ 'GET /api/projects': () => ({ projects: [mobile, billing] }) });
    mount();

    const link = await screen.findByRole('link', { name: 'Billing revamp' });
    expect(link).toHaveAttribute('aria-current', 'page');
    const repos = document.getElementById('project-repos-p1')!;
    expect(within(repos).getByText('dub')).toBeInTheDocument();
    expect(within(repos).getByText('Indexed')).toHaveClass('sr-only');
    expect(within(repos).getAllByText('Not indexed').some((el) => !el.classList.contains('sr-only'))).toBe(true);
    expect(within(repos).getByRole('button', { name: /\bdub\b/ })).toBeEnabled();
    expect(within(repos).getByRole('button', { name: /\bapi\b/ })).toBeDisabled();

    // Other projects stay collapsed until their disclosure is toggled.
    expect(screen.queryByText('app')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show repositories in Mobile app' }));
    expect(screen.getByText('app')).toBeInTheDocument();

    // Demo is always there, read-only.
    const demo = screen.getByRole('region', { name: 'Demo project' });
    expect(within(demo).getByRole('link', { name: 'Dub (demo)' })).toHaveAttribute('href', '/projects/demo-dub?entry=demo');
    expect(within(demo).queryByRole('button', { name: /Project settings/ })).not.toBeInTheDocument();
  });

  it('creates a project inline, navigates to it and opens Project settings', async () => {
    const created = project('p9', 'Docs site', []);
    api({
      'GET /api/projects': () => ({ projects: [] }),
      'POST /api/projects': () => Response.json({ project: created }, { status: 201 }),
      'GET /api/repos/suggestions': () => ({ suggestions: [], totalCandidates: 3 }),
    });
    mount();

    fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
    const input = screen.getByRole('textbox', { name: 'New project name' });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'Docs site' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects/p9'));
    expect(sent('POST /api/projects')[0]?.body).toBe(JSON.stringify({ name: 'Docs site' }));
    expect(await screen.findByRole('dialog', { name: 'Project settings' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search your repositories' })).toHaveFocus();
  });

  it('cancels inline create with Escape and returns focus to the + button', async () => {
    api({ 'GET /api/projects': () => ({ projects: [billing] }) });
    mount();
    const plus = await screen.findByRole('button', { name: 'New project' });
    fireEvent.click(plus);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New project name' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'New project name' })).not.toBeInTheDocument();
    expect(plus).toHaveFocus();
  });

  it('shows only the demo and a sign-in button when signed out without calling auth-gated endpoints', async () => {
    signedOut();
    api({ 'GET /api/billing/entitlement': () => ({ vertexEntitled: false }) });
    mount();
    expect(within(sidebar()).queryByRole('region', { name: 'Your projects' })).not.toBeInTheDocument();
    expect(within(sidebar()).getByRole('region', { name: 'Demo project' })).toBeInTheDocument();
    const signIn = within(sidebar()).getByRole('link', { name: 'Sign in with GitHub' });
    expect(signIn).toHaveAttribute('href', '/api/auth/github/login?returnTo=%2Fprojects%2Fp1');
    await waitFor(() => expect(within(sidebar()).getByRole('button', { name: /Add key/ })).toBeInTheDocument());
    expect(sent('GET /api/projects')).toHaveLength(0);
    expect(sent('GET /api/account/llm-key')).toHaveLength(0);
  });

  it('shows Vertex AI on the sidebar key button when cookie entitlement is active while signed out', async () => {
    signedOut();
    api({ 'GET /api/billing/entitlement': () => ({ vertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17) }) });
    mount();
    expect(await within(sidebar()).findByRole('button', { name: /Vertex AI/ })).toBeInTheDocument();
    expect(sent('GET /api/projects')).toHaveLength(0);
    expect(sent('GET /api/account/llm-key')).toHaveLength(0);
  });

  it('offers a retry when the project list fails', async () => {
    let fail = true;
    api({ 'GET /api/projects': () => (fail ? Response.json({ error: 'boom' }, { status: 500 }) : { projects: [billing] }) });
    mount();
    expect(await screen.findByText('Couldn’t load projects')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'Billing revamp' })).toBeInTheDocument();
  });

  it('enables indexing and setup actions with Vertex entitlement alone and sends X-LLM-Provider: vertex', async () => {
    const unindexed = project('p1', 'Billing revamp', [repo('acme/api', false)]);
    api({
      'GET /api/projects': () => ({ projects: [unindexed] }),
      'GET /api/account/llm-key': () => ({ credential: null }),
      'GET /api/billing/entitlement': () => ({ vertexEntitled: true, accountVertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17) }),
      'POST /api/repos/index': () => sseComplete(),
    });
    mount(
      <ProjectSetupCard
        projectId="p1"
        repos={unindexed.repos}
        hasRun={false}
        background="On · via Vertex AI"
        onOpenSettings={vi.fn()}
        onAddFeedback={vi.fn()}
      />,
    );

    const indexBtn = await within(sidebar()).findByRole('button', { name: 'Index' });
    expect(screen.queryByRole('button', { name: 'Configure BYOK Key' })).not.toBeInTheDocument();
    fireEvent.click(indexBtn);

    await waitFor(() => expect(sent('POST /api/repos/index')).toHaveLength(1));
    expect((sent('POST /api/repos/index')[0]?.headers as Record<string, string>)['X-LLM-Provider']).toBe('vertex');
  });

  it('prefers saved healthy key over Vertex by omitting X-LLM-Provider: vertex', async () => {
    const unindexed = project('p1', 'Billing revamp', [repo('acme/api', false)]);
    api({
      'GET /api/projects': () => ({ projects: [unindexed] }),
      'GET /api/account/llm-key': () => ({
        credential: { provider: 'anthropic', keyLast4: 'a1b2', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      }),
      'GET /api/billing/entitlement': () => ({ vertexEntitled: true, accountVertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17) }),
      'POST /api/repos/index': () => sseComplete(),
    });
    mount();

    fireEvent.click(await within(sidebar()).findByRole('button', { name: 'Index' }));
    await waitFor(() => expect(sent('POST /api/repos/index')).toHaveLength(1));
    expect((sent('POST /api/repos/index')[0]?.headers as Record<string, string>)['X-LLM-Provider']).toBeUndefined();
  });

  it('does not repeat SignalSpec or Projects headings inside the mobile drawer', async () => {
    api({ 'GET /api/projects': () => ({ projects: [billing] }) });
    mount();
    await screen.findByRole('link', { name: 'Billing revamp' });

    fireEvent.click(screen.getByRole('button', { name: 'Open projects' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getAllByText('SignalSpec')).toHaveLength(1);
    expect(within(drawer).getAllByRole('heading', { name: 'Projects' })).toHaveLength(1);
  });

  it('collapses to an icon rail with [ and expands again', async () => {
    api({ 'GET /api/projects': () => ({ projects: [billing] }) });
    mount();
    await screen.findByRole('link', { name: 'Billing revamp' });
    fireEvent.keyDown(window, { key: '[' });
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Billing revamp' })).toHaveTextContent('BI');
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
  });
});

describe('sidebar background status', () => {
  const now = Date.now();
  const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const withBackground = (base: ProjectDoc, background: Partial<NonNullable<ProjectDoc['background']>>, lastVisitAt?: string) =>
    ({
      ...base,
      background: { state: 'idle', pendingCount: 0, lastProcessedAt: iso(90), lastProcessedCount: 5, failedItemCount: 0, ...background },
      ...(lastVisitAt ? { lastVisitAt } : {}),
    }) as ProjectDoc;

  const credential = { provider: 'anthropic', keyLast4: 'a1b2', createdAt: iso(1000), updatedAt: iso(1000) };
  const mountWith = (projects: ProjectDoc[], account: Handler = () => new Response('{}', { status: 401 })) => {
    api({
      'GET /api/projects': () => ({ projects }),
      'GET /api/account/llm-key': account,
      'GET /api/billing/entitlement': () => ({ vertexEntitled: false }),
    });
    mount();
  };
  const rowOf = (name: string) => screen.getByRole('link', { name }).parentElement as HTMLElement;

  it('shows one glyph per project with screen-reader text: paused, processing, waiting pill, unseen dot', async () => {
    mountWith([
      withBackground(project('p1', 'Paused one', []), { state: 'paused', pendingCount: 12 }),
      withBackground(project('p2', 'Busy one', []), { state: 'processing', pendingCount: 3 }),
      withBackground(project('p3', 'Waiting one', []), { pendingCount: 12 }),
      withBackground(project('p4', 'Changed one', []), { lastProcessedAt: iso(2) }, iso(60)),
      withBackground(project('p5', 'Quiet one', []), {}, iso(60)),
    ]);
    await screen.findByRole('link', { name: 'Paused one' });

    expect(within(rowOf('Paused one')).getByText('processing paused')).toHaveClass('sr-only');
    expect(within(rowOf('Busy one')).getByText('processing')).toHaveClass('sr-only');
    const waiting = within(rowOf('Waiting one'));
    expect(waiting.getByText('12 items waiting')).toHaveClass('sr-only');
    expect(waiting.getByText('12')).toBeInTheDocument();
    expect(within(rowOf('Changed one')).getByText('new changes')).toHaveClass('sr-only');
    expect(within(rowOf('Quiet one')).queryByTitle(/./)).toBeNull();
    // A project in several states still shows a single glyph (danger wins over the waiting pill).
    expect(within(rowOf('Paused one')).queryByText('12 items waiting')).not.toBeInTheDocument();
  });

  it('hides the waiting pill once a saved key can process the queue', async () => {
    mountWith([withBackground(project('p3', 'Waiting one', []), { pendingCount: 12 })], () => ({ credential }));
    await screen.findByRole('link', { name: 'Waiting one' });
    await waitFor(() => expect(within(sidebar()).getByRole('button', { name: /Anthropic · saved/ })).toBeInTheDocument());
    expect(within(rowOf('Waiting one')).queryByText('12 items waiting')).not.toBeInTheDocument();
  });

  it('labels the footer key button by what is configured, including a rejected saved key', async () => {
    mountWith([project('p1', 'Billing revamp', [])], () => ({ credential: { ...credential, lastError: 'invalid x-api-key' } }));
    expect(await within(await screen.findByRole('navigation', { name: 'Projects' })).findByRole('button', { name: /Key rejected/ })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Project settings dialog
// ---------------------------------------------------------------------------

describe('project settings', () => {
  const billing = project('p1', 'Billing revamp', [repo('acme/dub')]);
  const suggestions = {
    suggestions: [suggestion('acme/billing-worker', 'Name matches “billing”'), suggestion('acme/website', 'Same owner as acme/dub')],
    totalCandidates: 2,
  };

  async function openSettings(extra: Record<string, Handler> = {}) {
    api({
      'GET /api/projects': () => ({ projects: [billing] }),
      'GET /api/repos/suggestions': () => suggestions,
      ...extra,
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Project settings for Billing revamp' }));
    await within(await screen.findByRole('dialog', { name: 'Project settings' })).findByRole('list', { name: 'Suggested repositories' });
    return within(dialog());
  }

  it('renames on blur and shows suggestions with their reasons', async () => {
    const renamed = { ...billing, name: 'Billing v2' };
    const d = await openSettings({ 'PATCH /api/projects/p1': () => ({ project: renamed }) });

    const suggested = d.getByRole('list', { name: 'Suggested repositories' });
    expect(within(suggested).getByText('Name matches “billing”')).toBeInTheDocument();
    expect(d.getByText('Suggested for “Billing revamp”')).toBeInTheDocument();
    expect(d.getByText('1 of 5')).toBeInTheDocument();

    const name = d.getByLabelText('Project name');
    fireEvent.change(name, { target: { value: 'Billing v2' } });
    fireEvent.blur(name);
    await waitFor(() => expect(sent('PATCH /api/projects/p1')).toHaveLength(1));
    expect(sent('PATCH /api/projects/p1')[0]?.body).toBe(JSON.stringify({ name: 'Billing v2' }));
    expect(await screen.findByRole('link', { name: 'Billing v2' })).toBeInTheDocument();
  });

  it('marks forks and archived repositories with neutral pills', async () => {
    const d = await openSettings({
      'GET /api/repos/suggestions': () => ({
        suggestions: [suggestion('acme/plain', 'r'), suggestion('acme/forked', 'r', { fork: true }), suggestion('acme/old', 'r', { archived: true })],
        totalCandidates: 3,
      }),
    });
    const row = (name: string) => d.getByRole('button', { name: `Add ${name}` }).closest('li')!;
    expect(within(row('acme/forked')).getByText('Fork')).toBeInTheDocument();
    expect(within(row('acme/old')).getByText('Archived')).toBeInTheDocument();
    expect(within(row('acme/plain')).queryByText(/^(Fork|Archived)$/)).not.toBeInTheDocument();
  });

  it('adds a suggested repo and explains the missing API key instead of indexing', async () => {
    const withWorker = project('p1', 'Billing revamp', [repo('acme/dub'), repo('acme/billing-worker', false)]);
    const d = await openSettings({ 'POST /api/projects/p1/repos': () => ({ project: withWorker }) });

    fireEvent.click(d.getByRole('button', { name: 'Add acme/billing-worker' }));

    await waitFor(() => expect(d.getByRole('list', { name: 'Repositories in this project' })).toHaveTextContent('acme/billing-worker'));
    expect(sent('POST /api/projects/p1/repos')[0]?.body).toBe(JSON.stringify({ repoSource: 'oauth', repoFullName: 'acme/billing-worker' }));
    expect(d.getByRole('button', { name: 'Add an API key' })).toBeInTheDocument();
    expect(sent('POST /api/repos/index')).toHaveLength(0);
    expect(d.queryByRole('button', { name: 'Add acme/billing-worker' })).not.toBeInTheDocument();
  });

  it('indexes a newly added repo when a BYOK key is present and marks it indexed afterwards', async () => {
    window.sessionStorage.setItem('signalspec_byok_v1', JSON.stringify({ provider: 'anthropic', apiKey: 'sk-ant-api-test' }));
    const added = project('p1', 'Billing revamp', [repo('acme/dub'), repo('acme/billing-worker', false)]);
    const indexed = project('p1', 'Billing revamp', [repo('acme/dub'), repo('acme/billing-worker')]);
    let listed = billing;
    const d = await openSettings({
      'GET /api/projects': () => ({ projects: [listed] }),
      'POST /api/projects/p1/repos': () => ({ project: added }),
      'POST /api/repos/index': () => {
        listed = indexed;
        return sseComplete();
      },
    });

    fireEvent.click(d.getByRole('button', { name: 'Add acme/billing-worker' }));

    await waitFor(() => expect(sent('POST /api/repos/index')).toHaveLength(1));
    expect(sent('POST /api/repos/index')[0]?.body).toBe(
      JSON.stringify({ projectId: 'p1', repoSource: 'oauth', repoFullName: 'acme/billing-worker' }),
    );
    const row = () => within(d.getByRole('list', { name: 'Repositories in this project' })).getByText('acme/billing-worker').closest('li')!;
    await waitFor(() => expect(within(row()).getByText('Indexed', { selector: 'span.text-meta' })).toBeInTheDocument());
  });

  it('disables Add at the repository limit', async () => {
    const full = project('p1', 'Billing revamp', ['a', 'b', 'c', 'd', 'e'].map((n) => repo(`acme/${n}`)));
    const d = await openSettings({ 'GET /api/projects': () => ({ projects: [full] }) });
    const add = d.getByRole('button', { name: 'Add acme/billing-worker' });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', 'A project can hold up to 5 repositories');
  });

  it('removes a repo optimistically and lets you undo it', async () => {
    const two = project('p1', 'Billing revamp', [repo('acme/dub'), repo('acme/api')]);
    const d = await openSettings({
      'GET /api/projects': () => ({ projects: [two] }),
      'DELETE /api/projects/p1/repos': () => ({ project: billing }),
      'POST /api/projects/p1/repos': () => ({ project: two }),
    });

    fireEvent.click(d.getByRole('button', { name: 'Remove acme/api' }));
    expect(await d.findByRole('status')).toHaveTextContent('Removed acme/api');
    expect(sent('DELETE /api/projects/p1/repos')[0]?.body).toBe(JSON.stringify({ repoFullName: 'acme/api' }));

    fireEvent.click(d.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(sent('POST /api/projects/p1/repos')).toHaveLength(1));
    expect(sent('POST /api/projects/p1/repos')[0]?.body).toBe(JSON.stringify({ repoSource: 'oauth', repoFullName: 'acme/api' }));
  });

  it('validates public repo URLs before adding them', async () => {
    const withPublic = project('p1', 'Billing revamp', [repo('acme/dub'), repo('vercel/next.js', false)]);
    const d = await openSettings({ 'POST /api/projects/p1/repos': () => ({ project: withPublic }) });
    const field = d.getByLabelText('Add a public repo by URL');
    const submit = (value: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.submit(field.closest('form')!);
    };

    submit('not a url');
    expect(d.getByRole('alert')).toHaveTextContent('Use https://github.com/owner/repo');
    submit('https://github.com/acme/dub');
    expect(d.getByRole('alert')).toHaveTextContent('Already in this project');
    expect(sent('POST /api/projects/p1/repos')).toHaveLength(0);

    submit('https://github.com/vercel/next.js');
    await waitFor(() => expect(sent('POST /api/projects/p1/repos')).toHaveLength(1));
    expect(sent('POST /api/projects/p1/repos')[0]?.body).toBe(JSON.stringify({ repoSource: 'public', repoUrl: 'https://github.com/vercel/next.js' }));
  });

  it('deletes the project after confirmation and returns to /projects', async () => {
    const d = await openSettings({ 'DELETE /api/projects/p1': () => ({ deleted: true, id: 'p1' }) });
    fireEvent.click(d.getByRole('button', { name: 'Delete project' }));

    const confirm = within(screen.getByRole('dialog', { name: 'Delete “Billing revamp”?' }));
    expect(confirm.getByText(/Your GitHub repositories are not touched/)).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Delete project' }));

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects'));
    expect(sent('DELETE /api/projects/p1')).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Projects' })).toHaveFocus());
  });

  it('moves focus to the next project link after deleting a project when others remain', async () => {
    const mobile = project('p2', 'Mobile app', [], '2026-01-01T00:00:00.000Z');
    const d = await openSettings({
      'GET /api/projects': () => ({ projects: [billing, mobile] }),
      'DELETE /api/projects/p1': () => ({ deleted: true, id: 'p1' }),
    });
    fireEvent.click(d.getByRole('button', { name: 'Delete project' }));
    const confirm = within(screen.getByRole('dialog', { name: 'Delete “Billing revamp”?' }));
    fireEvent.click(confirm.getByRole('button', { name: 'Delete project' }));

    await waitFor(() => expect(screen.getByRole('link', { name: 'Mobile app' })).toHaveFocus());
  });

  it('prefers name-based reasons over generic ones on empty projects and hides the All repositories heading when empty', async () => {
    const empty = project('p1', 'SignalSpec', []);
    api({
      'GET /api/projects': () => ({ projects: [empty] }),
      'GET /api/repos/suggestions': () => ({
        suggestions: [
          suggestion('me/signalspec', 'Accessible repository'),
          suggestion('me/other-repo', 'Recently updated'),
        ],
        totalCandidates: 2,
      }),
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Project settings for SignalSpec' }));
    const d = within(await screen.findByRole('dialog', { name: 'Project settings' }));
    const suggested = await d.findByRole('list', { name: 'Suggested repositories' });
    expect(within(suggested).getByText('Name matches “SignalSpec”')).toBeInTheDocument();
    expect(within(suggested).getByText('Recently updated')).toBeInTheDocument();
    expect(d.queryByText(/All repositories/)).not.toBeInTheDocument();
  });

  it('guides the user when the GitHub App sees no repositories', async () => {
    const empty = project('p1', 'Billing revamp', []);
    api({
      'GET /api/projects': () => ({ projects: [empty] }),
      'GET /api/repos/suggestions': () => ({ suggestions: [], totalCandidates: 0 }),
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Project settings for Billing revamp' }));
    const d = within(await screen.findByRole('dialog', { name: 'Project settings' }));
    expect(await d.findByText('SignalSpec can’t see any of your repositories yet.')).toBeInTheDocument();
    expect(d.getByRole('link', { name: /Choose repositories on GitHub/ })).toHaveAttribute('href', expect.stringContaining('github.com/apps/'));
    expect(d.getByRole('button', { name: 'Refresh list' })).toBeInTheDocument();
    expect(d.getByLabelText('Add a public repo by URL')).toBeInTheDocument();
  });

  it('asks for a fresh sign-in when the GitHub session expired', async () => {
    api({
      'GET /api/projects': () => ({ projects: [billing] }),
      'GET /api/repos/suggestions': () => Response.json({ error: 'expired', code: 'GITHUB_REAUTH_REQUIRED' }, { status: 401 }),
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Project settings for Billing revamp' }));
    const d = within(await screen.findByRole('dialog', { name: 'Project settings' }));
    expect(await d.findByText('Your GitHub session expired.')).toBeInTheDocument();
    expect(d.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute('href', expect.stringContaining('returnTo='));
  });

  it('shows a retryable error when repositories fail to load', async () => {
    api({
      'GET /api/projects': () => ({ projects: [billing] }),
      'GET /api/repos/suggestions': () => Response.json({ error: 'GitHub is down' }, { status: 502 }),
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Project settings for Billing revamp' }));
    const d = within(await screen.findByRole('dialog', { name: 'Project settings' }));
    expect(await d.findByText(/Couldn’t load your repositories\. GitHub is down/)).toBeInTheDocument();
    expect(d.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('debounces repo search with q to find repos beyond the initial 30 and handles 0-match searches on empty projects', async () => {
    const empty = project('p1', 'Billing revamp', []);
    const seenUrls: string[] = [];
    const beyondTop30: RepoSuggestion = {
      ...suggestion('other/deep-ledger', 'Accessible repository'),
      repo: {
        ...suggestion('other/deep-ledger', '').repo,
        description: 'Handles tax reconciliation',
      },
    };

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const path = `${init?.method ?? 'GET'} ${url.split('?')[0]}`;
      if (path === 'GET /api/projects') return Response.json({ projects: [empty] });
      if (path === 'GET /api/repos/suggestions') {
        seenUrls.push(url);
        const q = new URL(url, 'http://localhost').searchParams.get('q') ?? '';
        if (q === 'reconciliation') return Response.json({ suggestions: [beyondTop30], totalCandidates: 1 });
        if (q === 'nonexistent') return Response.json({ suggestions: [], totalCandidates: 0 });
        return Response.json({ suggestions: [suggestion('acme/billing-worker', 'Name matches “billing”')], totalCandidates: 45 });
      }
      return Response.json({ error: `unmocked ${path}` }, { status: 500 });
    });

    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Project settings for Billing revamp' }));
    const d = within(await screen.findByRole('dialog', { name: 'Project settings' }));
    await d.findByRole('list', { name: 'Suggested repositories' });
    expect(seenUrls).toHaveLength(1);
    expect(seenUrls[0]).toBe('/api/repos/suggestions?projectId=p1&limit=30');

    vi.useFakeTimers();
    const search = d.getByRole('textbox', { name: 'Search your repositories' });
    fireEvent.change(search, { target: { value: 'reconciliation' } });
    // Debounced: no immediate API call on keystroke
    expect(seenUrls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(250);
    vi.useRealTimers();

    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[1]).toBe('/api/repos/suggestions?projectId=p1&limit=30&q=reconciliation');
    expect(await d.findByText('other/deep-ledger')).toBeInTheDocument();

    // 0-match query on an empty project keeps the search input visible (doesn't fall back to "can't see any repos")
    vi.useFakeTimers();
    fireEvent.change(search, { target: { value: 'nonexistent' } });
    await vi.advanceTimersByTimeAsync(250);
    vi.useRealTimers();

    expect(await d.findByText('No repositories match “nonexistent”.')).toBeInTheDocument();
    expect(d.queryByText(/All repositories/)).not.toBeInTheDocument();
    expect(d.getByRole('textbox', { name: 'Search your repositories' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// /projects index
// ---------------------------------------------------------------------------

describe('projects index', () => {
  it('redirects to the most recently updated project', async () => {
    api({
      'GET /api/projects': () => ({
        projects: [project('old', 'Old', [], '2026-01-01T00:00:00.000Z'), project('new', 'New', [], '2026-02-01T00:00:00.000Z')],
      }),
    });
    mount(<ProjectsIndex />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/projects/new'));
  });

  it('onboards a first project: create, open it, and open Project settings', async () => {
    const created = project('p1', 'Billing revamp', []);
    api({
      'GET /api/projects': () => ({ projects: [] }),
      'POST /api/projects': () => Response.json({ project: created }, { status: 201 }),
      'GET /api/repos/suggestions': () => ({ suggestions: [], totalCandidates: 1 }),
    });
    mount(<ProjectsIndex />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Create your first project' })).toBeInTheDocument();
    const create = screen.getByRole('button', { name: 'Create project' });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText('① Name it'), { target: { value: 'Billing revamp' } });
    fireEvent.click(create);

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects/p1'));
    expect(await screen.findByRole('dialog', { name: 'Project settings' })).toBeInTheDocument();
  });

  it('gates signed-out visitors with a sign-in card and the demo link', async () => {
    signedOut();
    api({});
    mount(<ProjectsIndex />);
    expect(await screen.findByRole('heading', { name: 'Sign in to open your projects' })).toBeInTheDocument();
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute('href', '/api/auth/github/login?returnTo=%2Fprojects');
    expect(main.getByRole('link', { name: 'Explore the demo project' })).toHaveAttribute('href', '/projects/demo-dub?entry=demo');
  });

  it('explains when GitHub sign-in is not configured', async () => {
    nav.auth = { status: 'ready', me: { ...ME, authenticated: false, githubOAuthConfigured: false } };
    api({});
    mount(<ProjectsIndex />);
    expect(await screen.findByText(/GitHub sign-in isn’t configured on this server/)).toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByRole('link', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
  });
});
