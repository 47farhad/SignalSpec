// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HydratedWorkspacePayload, LLMCredentialMetadata } from '@/types/signalspec';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';
import { ProjectsContext, type ProjectsContextValue } from '@/hooks/useProjects';

const route = vi.hoisted(() => ({ issueId: 'CL-03' as string | undefined }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ issueId: route.issueId }),
  useSearchParams: () => new URLSearchParams(),
}));

const PROJECT = 'proj-1';
const credential: LLMCredentialMetadata = {
  provider: 'anthropic',
  keyLast4: 'a1b2',
  createdAt: '2026-12-02T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};

interface Harness {
  credential: LLMCredentialMetadata | null;
  vertexEntitled?: boolean;
  workspace: HydratedWorkspacePayload;
  runResponse: () => Response;
  rebuildResponse: () => Response;
}
let h: Harness;
const calls: Array<{ method: string; url: string; body?: Record<string, unknown>; headers?: Record<string, string> }> = [];
const posts = (suffix: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix));

const sse = (...frames: Array<[string, unknown]>) =>
  new Response(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });

/** A live (non-demo) project payload built from the Path A snapshot. */
function liveProject(overrides: Partial<HydratedWorkspacePayload> = {}): HydratedWorkspacePayload {
  const snapshot = createDemoDubWorkspaceSnapshot();
  snapshot.workspace = { ...snapshot.workspace, id: PROJECT, ownerType: 'github', name: 'Billing revamp' };
  snapshot.pendingCount = 12;
  snapshot.storedCount = 1284;
  snapshot.background = { state: 'idle', pendingCount: 12, lastProcessedAt: '2026-12-18T09:00:00.000Z', lastProcessedCount: 38, failedItemCount: 0 };
  return { ...snapshot, ...overrides };
}

beforeEach(() => {
  route.issueId = 'CL-03';
  window.sessionStorage.clear();
  calls.length = 0;
  h = {
    credential: null,
    workspace: liveProject(),
    runResponse: () => sse(['complete', { workspaceId: PROJECT, summary: { totalSignals: 7, clusterCount: 3 } }]),
    rebuildResponse: () => sse(['complete', { workspaceId: PROJECT, summary: {} }]),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({
        method,
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers) ? init.headers : undefined,
      });
      if (url === '/api/account/llm-key') return Response.json({ credential: h.credential });
      if (url === '/api/billing/entitlement') {
        return Response.json(
          h.vertexEntitled ? { vertexEntitled: true, accountVertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17) } : { vertexEntitled: false },
        );
      }
      if (url === `/api/workspaces/${PROJECT}`) return Response.json(h.workspace);
      if (url === `/api/projects/${PROJECT}/feedback`) return Response.json({ added: 1, duplicates: 0, pendingCount: 13 }, { status: 201 });
      if (url === '/api/signals/run') return h.runResponse();
      if (url === `/api/projects/${PROJECT}/rebuild`) return h.rebuildResponse();
      if (url.endsWith('/visit')) return Response.json({ lastVisitAt: '2026-12-18T10:00:00.000Z', advanced: false, sinceLastVisit: null });
      return Response.json({ localBridgeEnabled: false });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

async function mountShell(projectId = PROJECT, initialData: HydratedWorkspacePayload = h.workspace) {
  const view = render(<WorkspaceShell projectId={projectId} initialData={initialData} />);
  await waitFor(() => expect(screen.queryByText(/Checking Local Agent Bridge/)).not.toBeInTheDocument());
  return view;
}

const queueItem = (id: string) => {
  const item = screen.getByRole('region', { name: 'Prioritized issues' }).querySelector<HTMLElement>(`li[data-cluster-id="${id}"]`);
  if (!item) throw new Error(`missing ${id}`);
  return item;
};

async function openFeedbackPanel(user: ReturnType<typeof userEvent.setup>, opener = /^Add feedback/) {
  await user.click(screen.getByRole('button', { name: opener }));
  return screen.getByRole('dialog', { name: 'Add feedback' });
}

async function pasteInto(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement, text: string) {
  await user.click(within(panel).getByRole('radio', { name: 'Paste' }));
  await user.click(within(panel).getByRole('textbox', { name: 'Raw feedback' }));
  await user.paste(text);
}

describe('since your last visit', () => {
  it('summarises the demo sample in one bar with row markers, and opening an issue clears its own marker', async () => {
    await mountShell('demo-dub', createDemoDubWorkspaceSnapshot());
    const bar = screen.getByRole('region', { name: 'Since your last visit' });
    expect(bar).toHaveTextContent('Since Mon 09:00');
    expect(bar).toHaveTextContent('9 new signals');
    expect(bar).toHaveTextContent('1 new issue');
    expect(bar).toHaveTextContent('#2 moved up');
    expect(bar).toHaveTextContent('+1 more');
    expect(within(bar).getByRole('button', { name: 'Dismiss changes since your last visit' })).toHaveClass('size-6');

    expect(within(queueItem('CL-04')).getByText('New')).toBeInTheDocument();
    expect(within(queueItem('CL-01')).getByText(/\+4 signals/)).toBeInTheDocument();
    expect(within(queueItem('CL-02')).getByLabelText('Moved up 1 since your last visit')).toBeInTheDocument();

    fireEvent.click(within(queueItem('CL-04')).getByRole('heading', { level: 3 }));
    expect(within(queueItem('CL-04')).queryByText('New')).not.toBeInTheDocument();
    expect(within(queueItem('CL-01')).getByText(/\+4 signals/)).toBeInTheDocument();
  });

  it('dismissing on the demo hides the bar and markers without any server write', async () => {
    await mountShell('demo-dub', createDemoDubWorkspaceSnapshot());
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss changes since your last visit' }));
    expect(screen.queryByRole('region', { name: 'Since your last visit' })).not.toBeInTheDocument();
    expect(within(queueItem('CL-04')).queryByText('New')).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/visit'))).toBe(false);
  });

  it('records the visit on open and a dismiss advances the baseline immediately', async () => {
    h.workspace = liveProject({
      sinceLastVisit: { since: '2026-12-15T14:02:00.000Z', newSignals: 14, newIssueIds: ['CL-04'], movedIssues: [], grownIssues: [] },
    });
    await mountShell();
    await waitFor(() => expect(posts(`/api/projects/${PROJECT}/visit`)).toHaveLength(1));
    expect(posts(`/api/projects/${PROJECT}/visit`)[0].body).toBeUndefined();

    expect(screen.getByRole('region', { name: 'Since your last visit' })).toHaveTextContent('14 new signals · 1 new issue');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss changes since your last visit' }));
    expect(screen.queryByRole('region', { name: 'Since your last visit' })).not.toBeInTheDocument();
    expect(posts(`/api/projects/${PROJECT}/visit`).at(-1)?.body).toEqual({ dismiss: true });
  });

  it('hides the bar when nothing changed', async () => {
    h.workspace = liveProject({ sinceLastVisit: { since: '2026-12-15T14:02:00.000Z', newSignals: 0, newIssueIds: [], movedIssues: [], grownIssues: [] } });
    await mountShell();
    expect(screen.queryByRole('region', { name: 'Since your last visit' })).not.toBeInTheDocument();
  });

  it('formats since-last-visit as weekday + time within 7 days and MMM d when older', async () => {
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    h.workspace = liveProject({ sinceLastVisit: { since: recent, newSignals: 2, newIssueIds: [], movedIssues: [], grownIssues: [] } });
    await mountShell();
    expect(screen.getByRole('region', { name: 'Since your last visit' })).toHaveTextContent(/^Since [A-Z][a-z]{2} \d{2}:\d{2} ·/);
    cleanup();

    h.workspace = liveProject({ sinceLastVisit: { since: '2025-05-12T14:30:00.000Z', newSignals: 2, newIssueIds: [], movedIssues: [], grownIssues: [] } });
    await mountShell();
    expect(screen.getByRole('region', { name: 'Since your last visit' })).toHaveTextContent(/^Since May 12 ·/);
  });
});

describe('header status and feedback panel', () => {
  it('shows queued items with no model as "12 waiting" and counts them on Add feedback', async () => {
    await mountShell();
    expect(screen.getByLabelText(/Background processing: 12 waiting/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Add feedback/ })).toHaveTextContent('12');
  });

  it('"Add to project" stores without a model and says items will wait', async () => {
    const user = userEvent.setup();
    await mountShell();
    const panel = await openFeedbackPanel(user);
    await pasteInto(user, panel, 'Invites fail silently.');
    await user.click(within(panel).getByRole('button', { name: 'Add to project' }));

    await waitFor(() => expect(posts(`/api/projects/${PROJECT}/feedback`)).toHaveLength(1));
    expect(posts(`/api/projects/${PROJECT}/feedback`)[0].body).toEqual({ rawText: 'Invites fail silently.' });
    expect(await screen.findByText('Added 1 item. They’ll wait until background processing is set up.')).toBeInTheDocument();
    expect(posts('/api/signals/run')).toHaveLength(0);
  });

  it('with a saved key, "Add to project" promises processing within 15 min', async () => {
    h.credential = credential;
    const user = userEvent.setup();
    await mountShell();
    await screen.findByLabelText(/Background processing: 12 queued/);
    const panel = await openFeedbackPanel(user);
    await pasteInto(user, panel, 'Invites fail silently.');
    await user.click(within(panel).getByRole('button', { name: 'Add to project' }));
    expect(await screen.findByText('Added 1 item. They’ll be processed within 15 min.')).toBeInTheDocument();
  });

  it('"Process now" runs the interactive stream with the new text and refreshes the project', async () => {
    h.credential = credential;
    const user = userEvent.setup();
    await mountShell();
    await screen.findByLabelText(/Background processing: 12 queued/);
    const panel = await openFeedbackPanel(user);
    await pasteInto(user, panel, 'Exports time out.');
    await user.click(within(panel).getByRole('button', { name: 'Process now' }));

    await waitFor(() => expect(posts('/api/signals/run')).toHaveLength(1));
    expect(posts('/api/signals/run')[0].body).toEqual({ workspaceId: PROJECT, rawText: 'Exports time out.' });
    expect(await screen.findByText('Feedback processed · 7 signals across 3 issues.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'GET' && c.url === `/api/workspaces/${PROJECT}`)).toBe(true);
    expect(posts(`/api/projects/${PROJECT}/feedback`)).toHaveLength(0);
  });

  it('a 409 from another run in progress becomes a calm notice and a status refresh, not a failure', async () => {
    h.credential = credential;
    h.runResponse = () => Response.json({ error: 'This project is already being processed.', code: 'PROCESSING_IN_PROGRESS' }, { status: 409 });
    const user = userEvent.setup();
    await mountShell();
    await screen.findByLabelText(/Background processing: 12 queued/);
    const panel = await openFeedbackPanel(user);
    await user.click(within(panel).getByRole('button', { name: 'Process now' }));

    expect(await screen.findByText('Already processing. New issues appear when it finishes.')).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.method === 'GET' && c.url === `/api/workspaces/${PROJECT}`)).toBe(true));
  });

  it('rebuilds only after confirmation and reports the result', async () => {
    h.credential = credential;
    const run = h.workspace.latestRun!;
    h.rebuildResponse = () => sse(['stage_complete', { stage: 'rebuild', cacheHit: false, payload: run }], ['complete', { workspaceId: PROJECT, summary: {} }]);
    const user = userEvent.setup();
    await mountShell();
    await screen.findByLabelText(/Background processing: 12 queued/);
    const panel = await openFeedbackPanel(user);

    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Rebuild issues' })).toBeEnabled());
    await user.click(within(panel).getByRole('button', { name: 'Rebuild issues' }));
    const confirm = screen.getByRole('dialog', { name: 'Rebuild all issues?' });
    expect(confirm).toHaveTextContent('1,284 stored items');
    expect(posts(`/api/projects/${PROJECT}/rebuild`)).toHaveLength(0);

    await user.click(within(confirm).getByRole('button', { name: 'Rebuild issues' }));
    await waitFor(() => expect(posts(`/api/projects/${PROJECT}/rebuild`)).toHaveLength(1));
    const issues = run.clusters.length;
    expect(await screen.findByText(`Issues rebuilt. ${issues} issues · your merges and splits were kept.`)).toBeInTheDocument();
  });

  it('keeps the demo read-only: fixed status, disabled Add / Process / Rebuild', async () => {
    const user = userEvent.setup();
    await mountShell('demo-dub', createDemoDubWorkspaceSnapshot());
    expect(screen.getByLabelText('Background processing: Updated 12 min ago')).toBeInTheDocument();
    const panel = await openFeedbackPanel(user, /Pre-Indexed Demo/);
    expect(within(panel).getByRole('button', { name: 'Process now' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Rebuild issues' })).toHaveAttribute('title', 'The demo project is read-only.');
    await user.click(within(panel).getByRole('radio', { name: 'Paste' }));
    expect(within(panel).getByRole('button', { name: 'Add to project' })).toBeDisabled();
  });

  it('with Vertex entitlement alone, Process now runs and sends X-LLM-Provider: vertex', async () => {
    h.vertexEntitled = true;
    const user = userEvent.setup();
    await mountShell();
    await screen.findByLabelText(/Background processing: 12 queued/);
    const panel = await openFeedbackPanel(user);
    await user.click(within(panel).getByRole('button', { name: 'Process now' }));

    await waitFor(() => expect(posts('/api/signals/run')).toHaveLength(1));
    expect(posts('/api/signals/run')[0].headers?.['X-LLM-Provider']).toBe('vertex');
  });

  it('syncs local processing state and unseen-bar visibility to ProjectsContext', async () => {
    const setProjectProcessing = vi.fn();
    const setProjectUnseen = vi.fn();
    let resolveRun!: (res: Response) => void;
    h.credential = credential;
    h.workspace = liveProject({
      sinceLastVisit: { since: '2026-12-15T14:02:00.000Z', newSignals: 2, newIssueIds: [], movedIssues: [], grownIssues: [] },
    });
    h.runResponse = (() => new Promise<Response>((resolve) => (resolveRun = resolve))) as unknown as () => Response;
    const projects = {
      auth: { status: 'ready', me: { authenticated: true, localBridgeEnabled: false, githubOAuthConfigured: true } },
      projects: { status: 'ready', items: [] },
      indexRuns: {},
      hasCredentials: true,
      repoGraphTarget: null,
      closeRepoGraph: vi.fn(),
      openSettings: vi.fn(),
      setProjectProcessing,
      setProjectUnseen,
    } as unknown as ProjectsContextValue;

    const user = userEvent.setup();
    render(
      <ProjectsContext.Provider value={projects}>
        <WorkspaceShell projectId={PROJECT} initialData={h.workspace} />
      </ProjectsContext.Provider>,
    );
    await waitFor(() => expect(setProjectUnseen).toHaveBeenLastCalledWith(PROJECT, true, '2026-12-18T09:00:00.000Z'));

    await user.click(screen.getByRole('button', { name: 'Dismiss changes since your last visit' }));
    await waitFor(() => expect(setProjectUnseen).toHaveBeenLastCalledWith(PROJECT, false, '2026-12-18T09:00:00.000Z'));

    const panel = await openFeedbackPanel(user);
    await user.click(within(panel).getByRole('button', { name: 'Process now' }));
    await waitFor(() => expect(setProjectProcessing).toHaveBeenLastCalledWith(PROJECT, true));

    resolveRun(sse(['complete', { workspaceId: PROJECT, summary: { totalSignals: 1, clusterCount: 1 } }]));
    await waitFor(() => expect(setProjectProcessing).toHaveBeenLastCalledWith(PROJECT, false));
  });

  it('clicking "Renew Vertex AI" requests the key dialog on the Vertex tab', async () => {
    h.workspace = liveProject({
      background: {
        state: 'paused',
        pendingCount: 12,
        lastProcessedAt: '2026-12-18T09:00:00.000Z',
        lastProcessedCount: 38,
        failedItemCount: 0,
        lastError: { code: 'VERTEX_EXPIRED', message: 'expired', at: '2026-12-18T10:00:00.000Z' },
      },
    });
    const events: unknown[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('signalspec:open-byok', listener);
    try {
      await mountShell();
      fireEvent.click(screen.getByRole('button', { name: 'Renew Vertex AI' }));
      expect(events).toEqual([{ provider: 'vertex' }]);
    } finally {
      window.removeEventListener('signalspec:open-byok', listener);
    }
  });
});
