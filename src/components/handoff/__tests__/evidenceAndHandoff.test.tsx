// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AuthMeResponse,
  CompiledSpecOutput,
  LocalBridgeLaunchResponse,
  ImpactedFile,
  OpportunityCluster,
  RepoGraph,
  SignalRunDoc,
  SignalUnit,
} from '@/types/signalspec';
import { EvidenceDrawer, type EvidenceDrawerProps } from '@/components/evidence';
import { DualHandoffPanel } from '@/components/handoff';
import { OPEN_UPGRADE_EVENT } from '@/lib/constants';

const QUOTE_1 = 'We will cancel if invites stay admin-only.';
const QUOTE_2 = 'The invite button throws an error every time.';
const BUFFER = `Intro line.\n${QUOTE_1}\nMiddle text.\n${QUOTE_2}\nEnd.`;

function span(quote: string): [number, number] {
  const start = BUFFER.indexOf(quote);
  return [start, start + quote.length];
}

function makeSignal(overrides: Partial<SignalUnit> = {}): SignalUnit {
  return {
    id: 'S-01',
    verbatimQuote: QUOTE_1,
    sourceOffset: span(QUOTE_1),
    authorId: 'acct-42',
    segment: 'enterprise',
    sourceLabel: 'Intercom',
    type: 'churn_risk',
    sentiment: 'churn_risk',
    capabilityRelation: 'missing_capability',
    mappedModules: ['src/invites.ts'],
    verified: true,
    ...overrides,
  };
}

const SIGNALS: SignalUnit[] = [
  makeSignal(),
  makeSignal({
    id: 'S-02',
    verbatimQuote: QUOTE_2,
    sourceOffset: span(QUOTE_2),
    authorId: null,
    segment: 'default',
    sourceLabel: 'GitHub Issue #412',
    type: 'blocker',
  }),
  makeSignal({
    id: 'S-03',
    verbatimQuote: 'Hallucinated quote',
    sourceOffset: [0, 0],
    verified: false,
    quarantineReason: 'Quote not found in buffer',
  }),
];

function makeRun(overrides: Partial<SignalRunDoc> = {}): SignalRunDoc {
  return {
    id: 'run-1',
    scrubbedInputHash: 'hash',
    extractorVersion: 'v1',
    rawInputTruncated: BUFFER,
    scrubbedBuffer: BUFFER,
    offsetMap: [],
    authorDedupVerified: true,
    signalUnits: SIGNALS,
    clusters: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const CLUSTER: OpportunityCluster = {
  id: 'CL-01',
  slug: 'invite-permissions',
  title: 'Invite permissions',
  summary: 'Admins block invites.',
  signalIds: ['S-01'],
  mappedModules: [],
  dominantCapabilityRelation: 'missing_capability',
  contradiction: null,
};

function drawerProps(overrides: Partial<EvidenceDrawerProps> = {}): EvidenceDrawerProps {
  return {
    open: true,
    onClose: vi.fn(),
    latestRun: makeRun(),
    signals: SIGNALS,
    highlightedSignalId: null,
    onUpdateSignalOverride: vi.fn(),
    ...overrides,
  };
}

function makeSpec(overrides: Partial<CompiledSpecOutput> = {}): CompiledSpecOutput {
  return {
    clusterId: 'CL-01',
    slug: 'invite-permissions',
    title: 'Invite permissions',
    selectedOptionTier: 'A',
    activeGateChoices: {},
    readiness: {
      total: 60,
      optionSelectedScore: 25,
      pathsVerifiedScore: 20,
      decisionGatesScore: 15,
      evidenceAndCriteriaScore: 0,
      resolvedGatesCount: 1,
      totalGatesCount: 3,
      unverifiedPathsCount: 0,
    },
    sections: {
      problemStatement: '',
      solutionArchitecture: '',
      impactedFiles: [],
      inScope: [],
      nonGoals: [],
      patchedNonGoals: [],
      edgeCases: [],
      acceptanceCriteria: [],
      patchedAcceptanceCriteria: [],
      executionContract: [],
      patchedContractClauses: [],
    },
    agentSpecMarkdown: '# Spec body',
    engineerHandoffMarkdown: '# Engineering Handoff Packet',
    cliCommand: 'claude "Implement the verified specification at .claude/specs/invite-permissions.md"',
    githubIssueUrl: 'https://github.com/acme/app/issues/new?title=Invite',
    ...overrides,
  };
}

function renderPanel(spec: CompiledSpecOutput = makeSpec()) {
  return render(
    <DualHandoffPanel
      workspaceId="ws-1"
      repoFullName="acme/app"
      repoSource="public"
      cluster={CLUSTER}
      compiledSpec={spec}
    />,
  );
}

function stubFetch(me: Omit<AuthMeResponse, 'githubOAuthConfigured'>, launch?: LocalBridgeLaunchResponse) {
  const fn = vi.fn(async (url: string) => {
    const body = url === '/api/auth/me' ? me : launch;
    return { ok: true, status: 200, json: async () => body } as Response;
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe('EvidenceDrawer', () => {
  it('highlights the exact verbatim quote for highlightedSignalId and follows prop changes', () => {
    const props = drawerProps({ highlightedSignalId: 'S-01' });
    const { rerender } = render(<EvidenceDrawer {...props} />);

    const first = document.querySelector('[data-signal-span="S-01"]');
    expect(first?.querySelector('mark')?.textContent).toBe(QUOTE_1);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('[data-signal-span="S-02"]')).toHaveAttribute('aria-pressed', 'false');

    rerender(<EvidenceDrawer {...props} highlightedSignalId="S-02" />);
    expect(document.querySelector('[data-signal-span="S-02"]')).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('[data-signal-span="S-01"]')).toHaveAttribute('aria-pressed', 'false');
  });

  it('never drops transcript characters when offsets overlap or are out of range', () => {
    const overlapping = [
      makeSignal({ sourceOffset: [BUFFER.indexOf(QUOTE_1), BUFFER.indexOf(QUOTE_1) + 20] }),
      makeSignal({ id: 'S-02', sourceOffset: [BUFFER.indexOf(QUOTE_1) + 10, BUFFER.length + 500] }),
      makeSignal({ id: 'S-04', sourceOffset: [-5, 3] }),
    ];
    render(<EvidenceDrawer {...drawerProps({ signals: overlapping })} />);

    const transcript = screen.getByTestId('transcript').cloneNode(true) as HTMLElement;
    transcript.querySelectorAll('sup').forEach((el) => el.remove());
    expect(transcript.textContent).toBe(BUFFER);
  });

  it('selects on span click and scrolls the matching card into view', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const onSelectSignal = vi.fn();
    render(<EvidenceDrawer {...drawerProps({ onSelectSignal })} />);

    fireEvent.click(document.querySelector('[data-signal-span="S-02"]') as HTMLElement);

    expect(onSelectSignal).toHaveBeenCalledWith('S-02');
    const card = document.querySelector('[data-signal-card="S-02"]');
    expect(scrollIntoView.mock.contexts).toContain(card);
  });

  it('locates a card in the transcript via the Locate button', () => {
    const onSelectSignal = vi.fn();
    render(<EvidenceDrawer {...drawerProps({ onSelectSignal })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Locate S-01 in transcript' }));

    expect(onSelectSignal).toHaveBeenCalledWith('S-01');
    expect(document.querySelector('[data-signal-span="S-01"]')).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the unverified-author banner only when authorDedupVerified is false', () => {
    const text = 'Unverified unique authors — deduped by text similarity';
    const { rerender } = render(<EvidenceDrawer {...drawerProps()} />);
    expect(screen.queryByText(text)).not.toBeInTheDocument();

    rerender(<EvidenceDrawer {...drawerProps({ latestRun: makeRun({ authorDedupVerified: false }) })} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('scopes cards by cluster / all / quarantined and filters by search', () => {
    render(<EvidenceDrawer {...drawerProps({ activeCluster: CLUSTER })} />);

    expect(screen.getByRole('radio', { name: /Active Cluster \(1\)/ })).toBeChecked();
    expect(document.querySelector('[data-signal-card="S-01"]')).toBeInTheDocument();
    expect(document.querySelector('[data-signal-card="S-02"]')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /All Signals \(3\)/ }));
    expect(document.querySelector('[data-signal-card="S-02"]')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Quarantined \(1\)/ }));
    expect(document.querySelectorAll('[data-signal-card]')).toHaveLength(1);
    expect(screen.getByText('Quote not found in buffer')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /All Signals/ }));
    fireEvent.change(screen.getByLabelText('Search evidence'), { target: { value: 'github issue' } });
    expect(document.querySelectorAll('[data-signal-card]')).toHaveLength(1);
    expect(document.querySelector('[data-signal-card="S-02"]')).toBeInTheDocument();
  });

  it('resolves modules to their own repo across all graphs, with a repo chip each', () => {
    const graph = (repoFullName: string, canonicalManifest: string[]) => ({ repoFullName, canonicalManifest }) as RepoGraph;
    const onUpdateSignalOverride = vi.fn();
    const signals = [makeSignal({ userOverrides: { mappedModules: ['Acme/API:src/jobs/invite.ts', 'src/invites.ts'] } }), SIGNALS[1]];
    render(
      <EvidenceDrawer
        {...drawerProps({ signals, onUpdateSignalOverride })}
        primaryRepoFullName="acme/app"
        repoGraphs={{ 'acme/app': graph('acme/app', ['src/invites.ts']), 'acme/api': graph('acme/api', ['src/jobs/invite.ts']) }}
      />,
    );
    const card = within(document.querySelector('[data-signal-card="S-01"]') as HTMLElement);

    expect(card.getByTitle('Acme/API:src/jobs/invite.ts')).toHaveTextContent('APIsrc/jobs/invite.ts');
    expect(card.getByTitle('src/invites.ts')).toHaveTextContent('appsrc/invites.ts');
    expect(document.querySelector('datalist')?.querySelectorAll('option')).toHaveLength(2);
    expect(document.querySelector('datalist option[value="acme/api:src/jobs/invite.ts"]')).toBeInTheDocument();

    // Re-adding an existing module under a different repo casing is a no-op.
    const input = card.getByLabelText('Add module to S-01');
    fireEvent.change(input, { target: { value: 'acme/api:src/jobs/invite.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onUpdateSignalOverride).not.toHaveBeenCalled();
  });

  it('emits inline overrides for type, segment, excluded and modules, and resets', () => {
    const onUpdateSignalOverride = vi.fn();
    const signals = [makeSignal({ userOverrides: { type: 'churn_risk' } }), SIGNALS[1]];
    render(<EvidenceDrawer {...drawerProps({ signals, onUpdateSignalOverride })} />);
    const card = within(document.querySelector('[data-signal-card="S-01"]') as HTMLElement);

    fireEvent.change(card.getByLabelText('Type for S-01'), { target: { value: 'blocker' } });
    expect(onUpdateSignalOverride).toHaveBeenLastCalledWith('S-01', { type: 'blocker' });

    fireEvent.click(card.getByRole('radio', { name: /Default/ }));
    expect(onUpdateSignalOverride).toHaveBeenLastCalledWith('S-01', { segment: 'default' });

    fireEvent.click(card.getByRole('button', { name: 'Score inclusion for S-01' }));
    expect(onUpdateSignalOverride).toHaveBeenLastCalledWith('S-01', { excluded: true });

    fireEvent.click(card.getByRole('button', { name: 'Remove src/invites.ts from S-01' }));
    expect(onUpdateSignalOverride).toHaveBeenLastCalledWith('S-01', { mappedModules: [] });

    const input = card.getByLabelText('Add module to S-01');
    fireEvent.change(input, { target: { value: 'src/auth.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onUpdateSignalOverride).toHaveBeenLastCalledWith('S-01', {
      mappedModules: ['src/invites.ts', 'src/auth.ts'],
    });

    fireEvent.click(card.getByRole('button', { name: /Reset Overrides/ }));
    expect(onUpdateSignalOverride).toHaveBeenLastCalledWith('S-01', { type: undefined });

    const other = within(document.querySelector('[data-signal-card="S-02"]') as HTMLElement);
    expect(other.queryByRole('button', { name: /Reset Overrides/ })).not.toBeInTheDocument();
  });
});

describe('DualHandoffPanel', () => {
  it('renders the spec path, readiness reminder and CLI command copy, with no placeholder connectors', async () => {
    stubFetch({ authenticated: false, localBridgeEnabled: false });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel();

    expect(screen.getAllByText(/\.claude\/specs\/invite-permissions\.md/).length).toBeGreaterThan(0);
    expect(screen.getByText('2 Decision Gates unresolved')).toBeInTheDocument();
    expect(screen.getByTestId('cli-command')).toHaveTextContent('Implement the verified specification');

    fireEvent.click(screen.getByRole('button', { name: 'Copy CLI Command' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(makeSpec().cliCommand);

    expect(screen.queryByText('Coming Soon')).not.toBeInTheDocument();
    expect(screen.queryByText('Cursor Cloud Agents')).not.toBeInTheDocument();
    expect(screen.queryByText('Linear Agent Assignment')).not.toBeInTheDocument();
  });

  it('locked: Copy Claude Code command and the GitHub issue open the upgrade modal; copying the spec stays free', () => {
    stubFetch({ authenticated: false, localBridgeEnabled: false });
    const onUpgrade = vi.fn();
    window.addEventListener(OPEN_UPGRADE_EVENT, onUpgrade);
    try {
      render(
        <DualHandoffPanel workspaceId="ws-1" repoFullName="acme/app" repoSource="public" cluster={CLUSTER} compiledSpec={makeSpec()} locked />,
      );
      expect(screen.queryByRole('button', { name: 'Copy CLI Command' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Copy Claude Code command/ }));
      expect(onUpgrade).toHaveBeenCalledTimes(1);
      expect((onUpgrade.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ variant: 'feature', feature: 'handoff' });

      fireEvent.click(screen.getByRole('radio', { name: /Hand Off to Engineer/ }));
      expect(screen.queryByRole('link', { name: /Open Pre-Filled GitHub Issue/ })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Open Pre-Filled GitHub Issue/ }));
      expect(onUpgrade).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Copy Engineer Packet' })).toBeInTheDocument();
    } finally {
      window.removeEventListener(OPEN_UPGRADE_EVENT, onUpgrade);
    }
  });

  it('shows 100% Agent Ready and toggles the spec preview', () => {
    stubFetch({ authenticated: false, localBridgeEnabled: false });
    renderPanel(makeSpec({ readiness: { ...makeSpec().readiness, total: 100, resolvedGatesCount: 3 } }));

    expect(screen.getByText('100% Agent Ready')).toBeInTheDocument();
    expect(screen.queryByTestId('spec-preview')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Preview \.claude\/specs\/invite-permissions\.md/ }));
    expect(screen.getByTestId('spec-preview')).toHaveTextContent('# Spec body');
  });

  it('downloads the spec markdown under its slug filename', () => {
    stubFetch({ authenticated: false, localBridgeEnabled: false });
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: /Download \.claude\/specs\/invite-permissions\.md/ }));

    expect(click.mock.contexts[0]).toHaveProperty('download', 'invite-permissions.md');
  });

  it('explains the opt-in bridge guardrails when localBridgeEnabled is false', async () => {
    const fetchMock = stubFetch({ authenticated: false, localBridgeEnabled: false });
    renderPanel();

    expect(await screen.findByText(/ENABLE_LOCAL_AGENT_BRIDGE=true/)).toHaveTextContent('TARGET_REPO_DIR');
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', expect.anything());
    expect(screen.queryByRole('button', { name: 'Launch via Local Agent Bridge' })).not.toBeInTheDocument();
  });

  it('POSTs to the Local Agent Bridge with the Bearer token when enabled', async () => {
    const launch: LocalBridgeLaunchResponse = {
      launched: false,
      specFilePath: '.claude/specs/invite-permissions.md',
      cliCommand: 'claude "..."',
      message: 'Spec written (dry run).',
    };
    const fetchMock = stubFetch({ authenticated: false, localBridgeEnabled: true, localBridgeToken: 'tok-123' }, launch);
    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: 'Write Spec Only (Dry Run)' }));

    expect(await screen.findByText('Spec written (dry run).')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/local-bridge/launch');
    expect(call).toBeDefined();
    const init = (call as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok-123' });
    expect(JSON.parse(init.body as string)).toEqual({
      workspaceId: 'ws-1',
      clusterId: 'CL-01',
      slug: 'invite-permissions',
      specMarkdown: '# Spec body',
      dryRun: true,
    });
    expect(screen.getAllByText('.claude/specs/invite-permissions.md').length).toBeGreaterThan(0);
  });

  it('surfaces bridge launch pid and errors', async () => {
    const fetchMock = stubFetch(
      { authenticated: false, localBridgeEnabled: true, localBridgeToken: 'tok-123' },
      { launched: true, pid: 4242, specFilePath: '.claude/specs/x.md', cliCommand: '', message: 'Launched.' },
    );
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Launch via Local Agent Bridge' }));
    expect(await screen.findByText(/pid 4242/)).toBeInTheDocument();

    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 401, json: async () => ({ error: 'Nope' }) }) as Response);
    fireEvent.click(screen.getByRole('button', { name: 'Launch via Local Agent Bridge' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Nope'));
  });

  it('shows the Engineer Handoff Packet with copy and a pre-filled GitHub Issue link', async () => {
    stubFetch({ authenticated: false, localBridgeEnabled: false });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel();

    fireEvent.click(screen.getByRole('radio', { name: '2. Hand Off to Engineer' }));

    expect(screen.getByTestId('handoff-preview')).toHaveTextContent('# Engineering Handoff Packet');
    expect(screen.getByRole('button', { name: /Download invite-permissions-handoff\.md/ })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Open Pre-Filled GitHub Issue/ });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/app/issues/new?title=Invite');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    fireEvent.click(screen.getByRole('button', { name: 'Copy Engineer Packet' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('# Engineering Handoff Packet'));
  });

  describe('across several repositories', () => {
    const file = (path: string, repoFullName?: string): ImpactedFile => ({ path, repoFullName, isNewFile: false, changeType: 'modify', changeSummary: 'Change' });
    const multiSpec = () =>
      makeSpec({ sections: { ...makeSpec().sections, impactedFiles: [file('src/invites.ts'), file('src/jobs/invite.ts', 'acme/api'), file('src/mail.ts', 'acme/api')] } });

    it('renders one CLI well per repo with a repo-scoped command and copy label', async () => {
      stubFetch({ authenticated: false, localBridgeEnabled: true, localBridgeToken: 'tok' });
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      renderPanel(multiSpec());

      const wells = screen.getAllByTestId('cli-command');
      expect(wells.map((w) => w.dataset.repo)).toEqual(['acme/app', 'acme/api']);
      expect(wells[1]).toHaveTextContent('.claude/specs/invite-permissions.md. Only change files in acme/api.');
      expect(screen.getByText('acme/api · 2 files')).toBeInTheDocument();
      expect(screen.getByText(/Save the spec in each repository/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Copy CLI Command for acme/api' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Only change files in acme/api.')));
    });

    it('groups repos case-insensitively, keeping the first spelling', () => {
      stubFetch({ authenticated: false, localBridgeEnabled: false });
      renderPanel(
        makeSpec({ sections: { ...makeSpec().sections, impactedFiles: [file('src/jobs/invite.ts', 'acme/api'), file('src/mail.ts', 'Acme/API'), file('src/invites.ts', 'ACME/APP')] } }),
      );
      expect(screen.getAllByTestId('cli-command').map((w) => w.dataset.repo)).toEqual(['acme/api', 'ACME/APP']);
      expect(screen.getByText('acme/api · 2 files')).toBeInTheDocument();
    });

    it('treats a differently cased primary repo as a single-repo issue', () => {
      stubFetch({ authenticated: false, localBridgeEnabled: false });
      renderPanel(makeSpec({ sections: { ...makeSpec().sections, impactedFiles: [file('src/invites.ts', 'ACME/APP')] } }));
      expect(screen.getByTestId('cli-command').dataset.repo).toBeUndefined();
      fireEvent.click(screen.getByRole('radio', { name: '2. Hand Off to Engineer' }));
      expect(screen.getByRole('link', { name: 'Open Pre-Filled GitHub Issue' })).toHaveAttribute('href', 'https://github.com/acme/app/issues/new?title=Invite');
    });

    it('limits the local bridge to single-repo issues', async () => {
      stubFetch({ authenticated: false, localBridgeEnabled: true, localBridgeToken: 'tok' });
      renderPanel(multiSpec());
      expect(screen.getByText(/runs one repository at a time/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Launch via Local Agent Bridge' })).not.toBeInTheDocument();
    });

    it('offers one pre-filled GitHub issue link per repo', () => {
      stubFetch({ authenticated: false, localBridgeEnabled: false });
      renderPanel(multiSpec());
      fireEvent.click(screen.getByRole('radio', { name: '2. Hand Off to Engineer' }));

      const api = screen.getByRole('link', { name: 'Open Pre-Filled GitHub Issue in acme/api' });
      expect(api).toHaveTextContent('Open GitHub issue in api');
      expect(api.getAttribute('href')).toMatch(/^https:\/\/github\.com\/acme\/api\/issues\/new\?/);
      expect(screen.getByRole('link', { name: 'Open Pre-Filled GitHub Issue in acme/app' })).toBeInTheDocument();
    });

    it('targets the non-primary repo when a single-repo issue touches only a secondary repo', () => {
      stubFetch({ authenticated: false, localBridgeEnabled: false });
      const secondaryOnly = makeSpec({
        sections: { ...makeSpec().sections, impactedFiles: [file('src/jobs/invite.ts', 'acme/api')] },
      });
      renderPanel(secondaryOnly);
      fireEvent.click(screen.getByRole('radio', { name: '2. Hand Off to Engineer' }));

      const link = screen.getByRole('link', { name: 'Open Pre-Filled GitHub Issue' });
      expect(link.getAttribute('href')).toMatch(/^https:\/\/github\.com\/acme\/api\/issues\/new\?/);
    });
  });
});
