// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ClusterMutationAction, SignalUnit, SignalUserOverrides, StrategyLens } from '@/types/signalspec';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { applyClusterMutations, computeProvisionalEffort, deduplicateSignals, getEffectiveSignal, rankClusters } from '@/lib/engine';
import { ProjectsContext, type ProjectsContextValue } from '@/hooks/useProjects';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';

// ---------------------------------------------------------------------------
// In-memory router: the selected issue lives in the URL (`/projects/demo-dub/issues/CL-03`)
// ---------------------------------------------------------------------------

const route = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let state: { issueId?: string; search: string } = { search: '' };
  return {
    push: undefined as unknown as ReturnType<typeof vi.fn>,
    get: () => state,
    set(next: { issueId?: string; search?: string }) {
      state = { search: '', ...next };
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  route.push = vi.fn((url: string) =>
    route.set({
      issueId: /\/issues\/([^/?]+)/.exec(url)?.[1],
      search: url.includes('?') ? url.split('?')[1] : '',
    }),
  );
  return {
    useRouter: () => ({ push: route.push, replace: route.push }),
    useParams: () => useSyncExternalStore(route.subscribe, route.get),
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(route.subscribe, route.get).search),
  };
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  route.set({ issueId: 'CL-03' });
  route.push.mockClear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => Response.json({ localBridgeEnabled: false }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Mounts the full shell on the Path A snapshot (CL-03 open, like the top-ranked issue) and lets the handoff panel's `/api/auth/me` probe settle. */
async function mountShell(entryMode?: string, issueId: string | null = 'CL-03') {
  route.set({ issueId: issueId ?? undefined, search: entryMode ? `entry=${entryMode}` : '' });
  const view = render(<WorkspaceShell projectId="demo-dub" initialData={createDemoDubWorkspaceSnapshot()} />);
  await waitFor(() => expect(screen.queryByText(/Checking Local Agent Bridge/)).not.toBeInTheDocument());
  return view;
}

const press = (key: string) => fireEvent.keyDown(window, { key });
const queue = () => screen.getByRole('region', { name: 'Prioritized issues' });
const queueItem = (clusterId: string) => {
  const item = queue().querySelector<HTMLElement>(`li[data-cluster-id="${clusterId}"]`);
  if (!item) throw new Error(`Cluster ${clusterId} is not in the queue`);
  return item;
};
const queueOrder = () => Array.from(queue().querySelectorAll<HTMLElement>('li[data-cluster-id]')).map((li) => li.dataset.clusterId);
const rankOf = (clusterId: string) => within(queueItem(clusterId)).getByRole('button', { name: /^How is #\d+ ranked\?$/ }).textContent;
const priorityOf = (clusterId: string) => {
  const rankBtn = within(queueItem(clusterId)).getByRole('button', { name: /^How is #\d+ ranked\?$/ });
  fireEvent.click(rankBtn);
  const dialog = within(queueItem(clusterId)).getByRole('dialog', { name: /^Why #\d+ for / });
  const scoreText = dialog.textContent ?? '';
  const match = /=\s*(\d+\.\d{2})/.exec(scoreText);
  if (!match) throw new Error(`Could not find score in popover: ${scoreText}`);
  fireEvent.keyDown(window, { key: 'Escape' });
  return match[1]!;
};
const overrideEffortOf = (clusterId: string) => within(queueItem(clusterId)).getByText(/^Est\. E0 /).textContent;
const selectCluster = (clusterId: string) => fireEvent.click(within(queueItem(clusterId)).getByRole('heading', { level: 3 }));
const goToStep = (label: 'Issue' | 'Approach' | 'Decisions' | 'Ship') =>
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Project steps' })).getByRole('button', { name: label }));
const backToIssues = () => act(() => route.set({}));
const focusTrigger = () => screen.getByRole('button', { name: /^Ranking focus:/ });
const selectFocus = (name: RegExp) => {
  fireEvent.click(focusTrigger());
  const menu = screen.getByRole('menu', { name: 'Ranking focus' });
  fireEvent.click(within(menu).getByRole('menuitemradio', { name }));
};

/** Expected per-cluster score straight from the deterministic engine (same inputs the workspace store feeds it). */
function engineScore(
  clusterId: string,
  opts: { lens?: StrategyLens; mutations?: ClusterMutationAction[]; signalOverrides?: Record<string, SignalUserOverrides> } = {},
) {
  const run = createDemoDubWorkspaceSnapshot().latestRun!;
  const signals = run.signalUnits.map((s: SignalUnit) =>
    getEffectiveSignal(opts.signalOverrides?.[s.id] ? { ...s, userOverrides: opts.signalOverrides[s.id] } : s),
  );
  const clusters = opts.mutations ? applyClusterMutations(run.clusters, signals, opts.mutations) : run.clusters;
  const ranked = rankClusters(clusters, deduplicateSignals(signals).signals, opts.lens ?? 'balanced');
  return ranked.find((r) => r.clusterId === clusterId)!;
}

// ---------------------------------------------------------------------------
// 1 · Zero-latency strategy lens re-ranking
// ---------------------------------------------------------------------------

describe('ranking focus re-ranking', () => {
  it('starts on Best value with CL-03 ranked #1 and hides raw scores and formulas from rows', async () => {
    await mountShell(undefined, null);
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Best value');
    expect(queueOrder()[0]).toBe('CL-03');
    expect(rankOf('CL-03')).toBe('#1');
    expect(screen.getByText('4 issues')).toBeInTheDocument();
    expect(queue().textContent).not.toMatch(/α=|Stop Churn|churn/i);
    expect(within(queue()).queryByText('priority')).not.toBeInTheDocument();
  });

  it('re-ranks instantly via Focus menu and 1 / 2 / 3 / 4 shortcuts with zero extra network calls', async () => {
    await mountShell(undefined, null);
    const callsAfterMount = fetchMock.mock.calls.length;
    const selectedTitle = screen.getByRole('heading', { level: 1 }).textContent;

    selectFocus(/Biggest pain/);
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Biggest pain');
    expect(queueOrder()[0]).toBe('CL-01');
    expect(rankOf('CL-01')).toBe('#1');
    expect(within(queueItem('CL-01')).getByText(/critical\/blocked count more|effort no longer counts/)).toBeInTheDocument();

    press('1');
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Best value');
    expect(queueOrder()[0]).toBe('CL-03');

    press('2');
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Biggest pain');
    expect(queueOrder()[0]).toBe('CL-01');
    expect(rankOf('CL-01')).toBe('#1');

    press('3');
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Quick fixes');
    expect(queueOrder()[0]).toBe('CL-02');
    expect(rankOf('CL-02')).toBe('#1');

    press('4');
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Key accounts');
    const keyAccountsExpected = rankClusters(
      createDemoDubWorkspaceSnapshot().latestRun!.clusters,
      deduplicateSignals(createDemoDubWorkspaceSnapshot().latestRun!.signalUnits).signals,
      'key_accounts',
    ).map((r) => r.clusterId);
    expect(queueOrder()).toEqual(keyAccountsExpected);

    // Focus switches never touch the network or change the project heading.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(selectedTitle);
    expect(fetchMock.mock.calls).toHaveLength(callsAfterMount);
    expect(fetchMock.mock.calls.every(([url]) => String(url) === '/api/auth/me')).toBe(true);
  });

  it('supports Focus menu keyboard navigation and returns focus on Escape', async () => {
    await mountShell(undefined, null);
    fireEvent.click(focusTrigger());
    const menu = screen.getByRole('menu', { name: 'Ranking focus' });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Ranking focus' })).not.toBeInTheDocument();
    expect(focusTrigger()).toHaveFocus();
  });

  it('toggles between List and Map views and selects an issue from the map', async () => {
    await mountShell(undefined, null);
    const viewGroup = screen.getByRole('radiogroup', { name: 'Issue view' });
    fireEvent.click(within(viewGroup).getByRole('radio', { name: 'Map' }));
    const map = screen.getByRole('group', { name: 'Impact vs effort map' });
    fireEvent.click(within(map).getByRole('button', { name: /^#1 / }));
    expect(route.push).toHaveBeenCalledWith('/projects/demo-dub/issues/CL-03');
  });

  it('ignores focus shortcuts while typing in a field', async () => {
    await mountShell(undefined, null);
    fireEvent.click(within(queueItem('CL-02')).getByRole('button', { name: /Edit \/ Override/ }));
    fireEvent.keyDown(screen.getByLabelText('Add module path'), { key: '3' });
    expect(focusTrigger()).toHaveAttribute('aria-label', 'Ranking focus: Best value');
  });
});

// ---------------------------------------------------------------------------
// 2 · Human-in-the-loop cluster overrides
// ---------------------------------------------------------------------------

describe('cluster overrides', () => {
  const OVERRIDE = /Edit \/ Override/;
  const SCHEMA_PATH = 'packages/prisma/schema/link.prisma';
  const openOverride = (clusterId: string) => {
    fireEvent.click(within(queueItem(clusterId)).getByRole('button', { name: OVERRIDE }));
    return queueItem(clusterId);
  };

  it('recomputes provisional E0 and priority live when a schema module is added, then restores on removal', async () => {
    await mountShell(undefined, null);
    const baseline = engineScore('CL-02');
    const before = { priority: priorityOf('CL-02') };
    expect(before.priority).toBe(baseline.priorityScore.toFixed(2));

    const card = openOverride('CL-02');
    expect(overrideEffortOf('CL-02')).toBe(`Est. E0 ${baseline.effort.score.toFixed(1)}`);
    fireEvent.change(within(card).getByLabelText('Add module path'), { target: { value: SCHEMA_PATH } });
    fireEvent.click(within(card).getByRole('button', { name: 'Add' }));

    const mutation: ClusterMutationAction = {
      action: 'update_modules',
      clusterId: 'CL-02',
      mappedModules: [...createDemoDubWorkspaceSnapshot().latestRun!.clusters[1].mappedModules, SCHEMA_PATH],
    };
    const expected = engineScore('CL-02', { mutations: [mutation] });
    expect(expected.effort.score).toBeGreaterThan(baseline.effort.score);
    expect(within(card).getByLabelText(`Remove ${SCHEMA_PATH}`)).toBeInTheDocument();
    expect(overrideEffortOf('CL-02')).toBe(`Est. E0 ${expected.effort.score.toFixed(1)}`);
    expect(priorityOf('CL-02')).toBe(expected.priorityScore.toFixed(2));
    expect(priorityOf('CL-02')).not.toBe(before.priority);

    fireEvent.click(within(card).getByLabelText(`Remove ${SCHEMA_PATH}`));
    expect(overrideEffortOf('CL-02')).toBe(`Est. E0 ${baseline.effort.score.toFixed(1)}`);
    expect(priorityOf('CL-02')).toBe(before.priority);
  });

  it('lowers E0 when a module is removed and shows an empty-state when all are gone', async () => {
    await mountShell(undefined, null);
    const original = createDemoDubWorkspaceSnapshot().latestRun!.clusters[1].mappedModules;
    const card = openOverride('CL-02');
    fireEvent.click(within(card).getByLabelText(`Remove ${original[0]}`));
    expect(overrideEffortOf('CL-02')).toBe(`Est. E0 ${computeProvisionalEffort(original.slice(1)).score.toFixed(1)}`);
    fireEvent.click(within(card).getByLabelText(`Remove ${original[1]}`));
    expect(within(card).getByText('No modules mapped.')).toBeInTheDocument();
    expect(overrideEffortOf('CL-02')).toBe(`Est. E0 ${computeProvisionalEffort([]).score.toFixed(1)}`);
  });

  it('merges two clusters: queue shrinks 4 → 3 and signals are combined into the target', async () => {
    await mountShell(undefined, null);
    expect(queueOrder()).toHaveLength(4);

    const card = openOverride('CL-04');
    fireEvent.click(within(card).getByRole('radio', { name: 'Merge' }));
    fireEvent.change(within(card).getByLabelText('Merge target cluster'), { target: { value: 'CL-03' } });
    fireEvent.click(within(card).getByRole('button', { name: /Merge into CL-03/ }));

    // Merging selects the target issue; check the target detail header first, then verify the queue.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(createDemoDubWorkspaceSnapshot().latestRun!.clusters[2].title);
    expect(screen.getByText('+ CL-04')).toBeInTheDocument();

    backToIssues();
    expect(queueOrder()).toHaveLength(3);
    expect(queueOrder()).not.toContain('CL-04');
    expect(screen.getByText('3 issues')).toBeInTheDocument();

    // CL-03 absorbs CL-04's 5 signals (6 + 5 = 11): 5 chips on the card + "+6" overflow.
    const target = queueItem('CL-03');
    expect(within(target).getByText('+6')).toBeInTheDocument();

    const mutation: ClusterMutationAction = { action: 'merge', sourceClusterId: 'CL-04', targetClusterId: 'CL-03' };
    const expected = engineScore('CL-03', { mutations: [mutation] });
    expect(priorityOf('CL-03')).toBe(expected.priorityScore.toFixed(2));
  });

  it('splits selected signals out into a brand-new cluster', async () => {
    await mountShell(undefined, null);
    const card = openOverride('CL-02');
    fireEvent.click(within(card).getByRole('radio', { name: 'Split' }));

    const splitButton = within(card).getByRole('button', { name: /^Split\s+signals? out$/ });
    expect(splitButton).toBeDisabled();

    fireEvent.click(within(card).getByRole('checkbox', { name: /S-12/ }));
    fireEvent.click(within(card).getByRole('checkbox', { name: /S-13/ }));
    fireEvent.change(within(card).getByLabelText('New cluster title'), { target: { value: 'CSV import error reporting' } });
    fireEvent.click(within(card).getByRole('button', { name: /Split 2 signals out/ }));

    expect(queueOrder()).toHaveLength(5);
    expect(screen.getByText('5 issues')).toBeInTheDocument();
    const created = within(queue()).getByRole('heading', { level: 3, name: 'CSV import error reporting' }).closest('li')!;
    expect(within(created).getByRole('button', { name: '[S-12]' })).toBeInTheDocument();
    expect(within(created).getByRole('button', { name: '[S-13]' })).toBeInTheDocument();
    expect(within(queueItem('CL-02')).queryByRole('button', { name: '[S-12]' })).not.toBeInTheDocument();
  });

  it('refuses to split every signal out of a cluster', async () => {
    await mountShell(undefined, null);
    const card = openOverride('CL-04');
    fireEvent.click(within(card).getByRole('radio', { name: 'Split' }));
    for (const checkbox of within(card).getAllByRole('checkbox')) fireEvent.click(checkbox);
    expect(within(card).getByText('Leave at least one signal in CL-04.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Split 5 signals out/ })).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// 3 · Bidirectional [S-XX] citation sync + inline signal override
// ---------------------------------------------------------------------------

describe('evidence drawer citation sync', () => {
  const S04 = createDemoDubWorkspaceSnapshot().latestRun!.signalUnits.find((s) => s.id === 'S-04')!;
  const drawer = () => screen.getByRole('dialog', { name: 'Evidence' });

  async function openS04FromQueue() {
    await mountShell(undefined, null);
    fireEvent.click(within(queueItem('CL-01')).getByRole('button', { name: '[S-04]' }));
    return drawer();
  }

  it('opens the drawer on the exact verbatim span and active signal card from a queue citation', async () => {
    const dialog = await openS04FromQueue();

    const span = dialog.querySelector<HTMLElement>('[data-signal-span="S-04"]')!;
    expect(span).toHaveAttribute('aria-pressed', 'true');
    expect(span.querySelector('mark')!.textContent).toBe(S04.verbatimQuote);
    expect(within(dialog).getByTestId('transcript').textContent).toContain(S04.verbatimQuote);
    expect(dialog.querySelectorAll('[data-signal-span][aria-pressed="true"]')).toHaveLength(1);

    const card = dialog.querySelector<HTMLElement>('[data-signal-card="S-04"]')!;
    expect(within(card).getByText(`“${S04.verbatimQuote}”`)).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /All Signals \(24\)/ })).toBeChecked();
  });

  it('syncs from other citation surfaces: Problem Statement, contradiction card, and transcript clicks', async () => {
    await mountShell(undefined, 'CL-01');

    // Contradiction card Side A [S-05] (on Issue step)
    const contradiction = screen.getByText('Self-Serve Reusable 7-Day Invite Links').closest('div')!.parentElement!;
    fireEvent.click(within(contradiction).getByRole('button', { name: '[S-05]' }));
    let dialog = drawer();
    expect(dialog.querySelector('[data-signal-span="S-05"]')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Problem Statement inline [S-06] (on Decisions step)
    goToStep('Decisions');
    const problem = screen.getByRole('heading', { name: /Problem Statement/ }).closest('div')!.parentElement!;
    fireEvent.click(within(problem).getAllByRole('button', { name: '[S-06]' })[0]);
    dialog = drawer();
    expect(dialog.querySelector('[data-signal-span="S-06"]')).toHaveAttribute('aria-pressed', 'true');
    expect(dialog.querySelector('[data-signal-card="S-06"]')).toBeInTheDocument();

    // Clicking another transcript highlight re-targets the active signal (drawer → workspace state).
    fireEvent.click(dialog.querySelector<HTMLElement>('[data-signal-span="S-01"]')!);
    expect(dialog.querySelector('[data-signal-span="S-01"]')).toHaveAttribute('aria-pressed', 'true');
    expect(dialog.querySelector('[data-signal-span="S-06"]')).toHaveAttribute('aria-pressed', 'false');
  });

  it('recomputes the workspace score when the segment is changed inline, then restores on reset', async () => {
    const dialog = await openS04FromQueue();
    const baseline = priorityOf('CL-01');
    expect(baseline).toBe(engineScore('CL-01').priorityScore.toFixed(2));

    const card = dialog.querySelector<HTMLElement>('[data-signal-card="S-04"]')!;
    fireEvent.click(within(within(card).getByRole('radiogroup', { name: 'Segment for S-04' })).getByRole('radio', { name: /Default/ }));
    const expected = engineScore('CL-01', { signalOverrides: { 'S-04': { segment: 'default' } } }).priorityScore.toFixed(2);
    expect(expected).not.toBe(baseline);
    expect(priorityOf('CL-01')).toBe(expected);

    fireEvent.click(within(card).getByRole('button', { name: /Reset Overrides/ }));
    expect(priorityOf('CL-01')).toBe(baseline);
  });

  it('excludes a signal from scoring and updates the drawer count and priority deterministically', async () => {
    const dialog = await openS04FromQueue();
    const baseline = priorityOf('CL-01');
    expect(within(dialog).getByText(/24 signals/)).toBeInTheDocument();

    const card = dialog.querySelector<HTMLElement>('[data-signal-card="S-04"]')!;
    const toggle = within(card).getByRole('button', { name: 'Score inclusion for S-04' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveTextContent('Excluded');
    expect(within(dialog).getByText(/23 signals/)).toBeInTheDocument();
    const expected = engineScore('CL-01', { signalOverrides: { 'S-04': { excluded: true } } }).priorityScore.toFixed(2);
    expect(expected).not.toBe(baseline);
    expect(priorityOf('CL-01')).toBe(expected);

    fireEvent.click(toggle);
    expect(within(dialog).getByText(/24 signals/)).toBeInTheDocument();
    expect(priorityOf('CL-01')).toBe(baseline);
  });

  it('changes a signal type inline and re-weights the cluster', async () => {
    const dialog = await openS04FromQueue();
    const baseline = priorityOf('CL-01');
    fireEvent.change(within(dialog).getByLabelText('Type for S-04'), { target: { value: 'feature_request' } });
    const expected = engineScore('CL-01', { signalOverrides: { 'S-04': { type: 'feature_request' } } }).priorityScore.toFixed(2);
    expect(expected).not.toBe(baseline);
    expect(priorityOf('CL-01')).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// 4 · Stage 4 option selection & Stage 5 decision-gate live spec patching
// ---------------------------------------------------------------------------

describe('option selection and decision gates', () => {
  const DG02_QUESTION = 'Should reusable 7-day shareable invite links be enabled for non-enterprise workspaces?';
  const DG02_NON_GOAL = 'Do not allow non-owner members or Enterprise workspaces to generate reusable invite URLs.';
  const DG02_CRITERION_FRAGMENT = 'a 7-day multi-use token is created and copyable';
  const heading = (name: RegExp) => screen.getByRole('heading', { name });
  const readinessTotal = () => screen.getByText(/^\d+%$/, { selector: 'span.font-mono' });
  const isBetween = (el: Element, from: Element, to: Element) =>
    Boolean(from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(el.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING);
  const patchedLines = () => Array.from(document.querySelectorAll<HTMLElement>('li.patched-line'));

  it('resolving DG-02 on CL-01 takes readiness 80% → 100% Agent Ready and patches Sections 3 and 5', async () => {
    await mountShell(undefined, 'CL-01');

    // Seeded state: Option B on Approach step.
    goToStep('Approach');
    expect(screen.getByRole('radio', { name: /Select Option B/ })).toBeChecked();

    // DG-01 resolved, DG-02 pending on Decisions step.
    goToStep('Decisions');
    expect(readinessTotal()).toHaveTextContent('80%');
    expect(screen.queryByText('Agent Ready')).not.toBeInTheDocument();
    expect(screen.getByText('1/2 resolved')).toBeInTheDocument();
    expect(screen.queryByText(DG02_NON_GOAL)).not.toBeInTheDocument();
    expect(patchedLines().every((li) => li.textContent?.includes('Patched via DG-01'))).toBe(true);

    const gate = screen.getByRole('radiogroup', { name: DG02_QUESTION });
    const [optionA, optionB] = within(gate).getAllByRole('radio');
    expect(optionA).not.toBeChecked();
    expect(optionB).not.toBeChecked();
    fireEvent.click(optionB);

    // Sticky readiness gauge flips immediately.
    expect(optionB).toBeChecked();
    expect(readinessTotal()).toHaveTextContent('100%');
    expect(screen.getByText('Agent Ready')).toBeInTheDocument();
    expect(screen.getByText('2/2 resolved')).toBeInTheDocument();

    // Section 3 (Non-Goals) gets the injected line, highlighted.
    const nonGoal = screen.getByText(DG02_NON_GOAL).closest('li')!;
    expect(nonGoal).toHaveClass('patched-line');
    expect(nonGoal).toHaveTextContent('Patched via DG-02');
    expect(isBetween(nonGoal, heading(/Explicit Scope & Non-Goals/), heading(/Edge Cases & Failure Modes/))).toBe(true);

    // Section 5 (Acceptance Criteria) gets the injected criterion, highlighted.
    const criterion = patchedLines().find((li) => li.textContent?.includes(DG02_CRITERION_FRAGMENT))!;
    expect(criterion).toBeDefined();
    expect(criterion).toHaveTextContent('Patched via DG-02');
    expect(heading(/Acceptance Criteria & Execution Contract/).compareDocumentPosition(criterion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // The DG-01 patches are still there alongside the new DG-02 ones.
    expect(patchedLines().some((li) => li.textContent?.includes('Patched via DG-01'))).toBe(true);
  });

  it('reflects the cluster slug and final readiness in the Dual Handoff panel (CLI + Engineer packet)', async () => {
    await mountShell(undefined, 'CL-01');
    const slug = 'workspace-invite-rbac-policy';
    const specPath = `.claude/specs/${slug}.md`;

    goToStep('Ship');
    expect(screen.getAllByText(specPath).length).toBeGreaterThan(0);
    expect(screen.getByText('1 Decision Gate unresolved')).toBeInTheDocument();
    expect(screen.getByTestId('cli-command')).toHaveTextContent(slug);

    goToStep('Decisions');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: DG02_QUESTION })).getAllByRole('radio')[1]);

    goToStep('Ship');
    expect(screen.getByText('100% Agent Ready')).toBeInTheDocument();
    expect(screen.queryByText(/Decision Gates? unresolved/)).not.toBeInTheDocument();
    expect(screen.getByTestId('cli-command')).toHaveTextContent(slug);

    fireEvent.click(screen.getByRole('radio', { name: /Hand Off to Engineer/ }));
    const packet = screen.getByTestId('handoff-preview');
    expect(packet).toHaveTextContent('**Cluster:** `CL-01`');
    expect(packet).toHaveTextContent('**Readiness:** 100%');
    expect(packet).toHaveTextContent(DG02_NON_GOAL);
    expect(screen.getByRole('button', { name: `Download ${slug}-handoff.md` })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Launch Coding Agent/ }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Preview .*${slug}\\.md`) }));
    expect(screen.getByTestId('spec-preview')).toHaveTextContent(DG02_NON_GOAL);
  });

  it('lets a decision gate be flipped, swapping the patched lines between options', async () => {
    await mountShell(undefined, 'CL-01');
    goToStep('Decisions');
    const gate = () => screen.getByRole('radiogroup', { name: DG02_QUESTION });
    fireEvent.click(within(gate()).getAllByRole('radio')[1]);
    expect(screen.getByText(DG02_NON_GOAL)).toBeInTheDocument();

    fireEvent.click(within(gate()).getAllByRole('radio')[0]);
    expect(screen.queryByText(DG02_NON_GOAL)).not.toBeInTheDocument();
    expect(screen.getByText('Do not generate multi-use or reusable workspace invite URLs for any plan tier.').closest('li')).toHaveClass('patched-line');
    expect(readinessTotal()).toHaveTextContent('100%');
  });

  it('builds readiness from option selection on an unselected cluster, then to 100% by resolving its gates', async () => {
    await mountShell(undefined, 'CL-02');

    // No saved selection: architecture section is gated behind picking Option A / B / C.
    goToStep('Decisions');
    expect(screen.getByText(/Select Option A, B or C above to compile the architecture section/)).toBeInTheDocument();
    const before = Number(readinessTotal().textContent!.replace('%', ''));
    expect(before).toBeLessThan(50);

    goToStep('Approach');
    fireEvent.click(screen.getByRole('radio', { name: /Select Option A/ }));
    expect(screen.getByRole('radio', { name: /Select Option A/ })).toBeChecked();

    goToStep('Decisions');
    const afterOption = Number(readinessTotal().textContent!.replace('%', ''));
    expect(screen.queryByText(/Select Option A, B or C above/)).not.toBeInTheDocument();
    expect(afterOption).toBeGreaterThan(before);

    const gates = screen.getAllByRole('radiogroup').filter((g) => /\?$/.test(g.getAttribute('aria-label') ?? ''));
    expect(gates).toHaveLength(2);
    fireEvent.click(within(gates[0]).getAllByRole('radio')[0]);
    const afterFirstGate = Number(readinessTotal().textContent!.replace('%', ''));
    expect(afterFirstGate).toBeGreaterThan(afterOption);
    expect(screen.queryByText('Agent Ready')).not.toBeInTheDocument();

    fireEvent.click(within(gates[1]).getAllByRole('radio')[0]);
    expect(readinessTotal()).toHaveTextContent('100%');
    expect(screen.getByText('Agent Ready')).toBeInTheDocument();

    goToStep('Ship');
    expect(screen.getByTestId('cli-command')).toHaveTextContent('bulk-csv-utm-import-truncation');
  });
});

// ---------------------------------------------------------------------------
// 5 · Path A demo tour
// ---------------------------------------------------------------------------

describe('Path A demo tour', () => {
  const tour = () => screen.queryByRole('region', { name: 'Demo tour' });

  it('does not play unless entryMode="demo"', async () => {
    await mountShell();
    expect(tour()).not.toBeInTheDocument();
  });

  it('walks Issue → Approach → Ship, opening the top issue on Next and ending on the try-it link', async () => {
    await mountShell('demo', null);
    expect(within(tour()!).getByText('1 of 3')).toBeInTheDocument();
    expect(within(tour()!).getByText('The loudest problem, ranked')).toBeInTheDocument();

    fireEvent.click(within(tour()!).getByRole('button', { name: 'Next' }));
    expect(route.push).toHaveBeenCalledWith('/projects/demo-dub/issues/CL-03?entry=demo&step=approach');
    expect(within(tour()!).getByText('Pick an approach')).toBeInTheDocument();

    fireEvent.click(within(tour()!).getByRole('button', { name: 'Next' }));
    expect(route.push).toHaveBeenCalledWith('/projects/demo-dub/issues/CL-03?entry=demo&step=ship');
    expect(within(tour()!).getByText('Ship it')).toBeInTheDocument();
    expect(within(tour()!).getByRole('link', { name: 'Try it with my feedback' })).toHaveAttribute('href', '/#try');

    fireEvent.click(within(tour()!).getByRole('button', { name: 'Done' }));
    expect(tour()).not.toBeInTheDocument();
  });

  it('dismisses on Escape without leaving the open issue, keeping the workspace interactive', async () => {
    await mountShell('demo');
    press('Escape');
    expect(tour()).not.toBeInTheDocument();
    expect(route.push).not.toHaveBeenCalledWith('/projects/demo-dub');
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });

  it('dismisses on the Skip tour button', async () => {
    await mountShell('demo');
    fireEvent.click(within(tour()!).getByRole('button', { name: 'Skip tour' }));
    expect(tour()).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// 6 · Project routing, repo context and per-repo gating
// ---------------------------------------------------------------------------

describe('project routing', () => {
  it('selects an issue by pushing its URL and keeps the demo name as the h1 only on the overview', async () => {
    await mountShell(undefined, null);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('dubinc/dub');
    expect(screen.getByRole('region', { name: 'Start here' })).toBeInTheDocument();

    selectCluster('CL-01');
    expect(route.push).toHaveBeenCalledWith('/projects/demo-dub/issues/CL-01');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(createDemoDubWorkspaceSnapshot().latestRun!.clusters[0].title);
    expect(screen.getByText(/^Issue #\d+ · Best value$/)).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Project steps' })).getByRole('button', { name: 'Issue' })).toBeInTheDocument();
  });

  it('explains an issue id that no longer exists and links back to the list', async () => {
    await mountShell(undefined, 'CL-99');
    expect(screen.getByText('This issue changed after new feedback was added.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to issues' })).toHaveAttribute('href', '/projects/demo-dub');
  });

  it('steps through issues in rank order with j / k, but not while typing', async () => {
    await mountShell(undefined, null);
    const order = queueOrder();
    selectCluster(order[0]!);
    expect(screen.getByText(`Issue 1 of ${order.length}`)).toBeInTheDocument();

    press('j');
    expect(route.push).toHaveBeenLastCalledWith(`/projects/demo-dub/issues/${order[1]}`);
    press('k');
    expect(route.push).toHaveBeenLastCalledWith(`/projects/demo-dub/issues/${order[0]}`);

    backToIssues();
    fireEvent.click(within(queueItem(order[0]!)).getByRole('button', { name: /Edit \/ Override/ }));
    const calls = route.push.mock.calls.length;
    fireEvent.keyDown(screen.getByLabelText('Add module path'), { key: 'j' });
    expect(route.push.mock.calls).toHaveLength(calls);
  });

  it('returns from an issue to the list with Esc, but not while typing', async () => {
    await mountShell(undefined, null);
    fireEvent.click(within(queueItem('CL-03')).getByRole('button', { name: /Edit \/ Override/ }));
    fireEvent.keyDown(screen.getByLabelText('Add module path'), { key: 'Escape' });
    expect(route.push).not.toHaveBeenCalledWith('/projects/demo-dub');

    selectCluster('CL-03');
    press('Escape');
    expect(route.push).toHaveBeenLastCalledWith('/projects/demo-dub');
  });

  it('shows repo context on the card and in the issue\'s Touches line', async () => {
    await mountShell(undefined, null);
    expect(within(queueItem('CL-03')).getAllByTitle('dubinc/dub').length).toBeGreaterThan(0);
    selectCluster('CL-03');
    const touches = screen.getByText('Touches').parentElement!;
    expect(within(touches).getAllByText('dub').length).toBeGreaterThan(0);
  });

  it('returns focus to the issue row when leaving the detail for the list', async () => {
    await mountShell();
    act(() => route.set({}));
    await waitFor(() => expect(queueItem('CL-03').querySelector('button')).toHaveFocus());
  });

  it.each(['acme/api:src/jobs/invoice.ts', 'ACME/Api:src/jobs/invoice.ts'])('blocks Solve until every repo the issue touches is indexed (%s)', async (module) => {
    route.set({ issueId: 'CL-03', search: 'step=approach' });
    const snapshot = createDemoDubWorkspaceSnapshot();
    snapshot.workspace.ownerType = 'github';
    delete snapshot.solutionSetsByClusterId['CL-03'];
    snapshot.workspace.repos.push({ repoFullName: 'acme/api', repoSource: 'oauth', repoSnapshotPath: null, addedAt: '2026-01-01T00:00:00.000Z' });
    snapshot.latestRun!.clusters.find((c) => c.id === 'CL-03')!.mappedModules.push(module);
    const projects = {
      auth: { status: 'ready', me: { authenticated: true, localBridgeEnabled: false, githubOAuthConfigured: true } },
      projects: { status: 'ready', items: [] },
      indexRuns: {},
      hasCredentials: true,
      repoGraphTarget: null,
      closeRepoGraph: vi.fn(),
      openSettings: vi.fn(),
    } as unknown as ProjectsContextValue;

    render(
      <ProjectsContext.Provider value={projects}>
        <WorkspaceShell projectId="demo-dub" initialData={snapshot} />
      </ProjectsContext.Provider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Solve this issue' })).toBeDisabled());
    expect(screen.getByText('Index acme/api first.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^2 repos$/ }));
    expect(projects.openSettings).toHaveBeenCalledWith('demo-dub');
  });
});
