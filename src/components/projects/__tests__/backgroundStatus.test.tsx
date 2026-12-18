// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { LLMCredentialMetadata, WorkspaceBackgroundStatus } from '@/types/signalspec';
import type { ProcessingMode } from '@/hooks/useAccountKey';
import { BackgroundStatus, describeBackground, sidebarGlyph } from '@/components/projects/BackgroundStatus';

afterEach(cleanup);

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const bg = (overrides: Partial<WorkspaceBackgroundStatus> = {}): WorkspaceBackgroundStatus => ({
  state: 'idle',
  pendingCount: 0,
  lastProcessedAt: minutesAgo(4),
  lastProcessedCount: 38,
  failedItemCount: 0,
  ...overrides,
});

const credential: LLMCredentialMetadata = {
  provider: 'anthropic',
  keyLast4: 'a1b2',
  createdAt: '2026-12-02T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};

describe('describeBackground (header phrases)', () => {
  const phrase = (background: WorkspaceBackgroundStatus, pending: number, mode: ProcessingMode, options = {}) =>
    describeBackground(background, pending, mode, options).phrase;

  it('covers each state in the design table', () => {
    expect(phrase(bg(), 0, 'saved_key')).toBe('Updated 4 min ago');
    expect(phrase(bg({ pendingCount: 3 }), 3, 'saved_key')).toBe('3 queued');
    expect(phrase(bg({ state: 'processing' }), 38, 'saved_key')).toBe('Processing 38 items');
    expect(phrase(bg({ state: 'rebuilding', rebuildProgress: 40 }), 0, 'saved_key')).toBe('Rebuilding issues 40%');
    expect(phrase(bg({ pendingCount: 12 }), 12, 'none')).toBe('12 waiting');
    expect(phrase(bg(), 0, 'none')).toBe('Background off');
    expect(phrase(bg({ state: 'paused', lastError: { code: 'KEY_INVALID', message: 'x', at: minutesAgo(5) } }), 12, 'none')).toBe('Processing paused');
    expect(phrase(bg({ state: 'retrying', retryAt: '2026-12-18T14:30:00' }), 2, 'vertex')).toMatch(/^Retrying at /);
    // A client-side run takes precedence over the stored state.
    expect(phrase(bg(), 5, 'saved_key', { activity: 'process' })).toBe('Processing 5 items');
  });

  it('tells a rejected key from an expired Vertex entitlement and offers the matching fix', () => {
    const rejected = describeBackground(bg({ state: 'paused', lastError: { code: 'KEY_INVALID', message: 'x', at: minutesAgo(5) } }), 12, 'none', { credential });
    expect(rejected.detail).toContain('Your saved Anthropic key was rejected');
    expect(rejected.detail).toContain('12 items waiting.');
    expect(rejected.fix).toBe('replace_key');
    const expired = describeBackground(bg({ state: 'paused', lastError: { code: 'VERTEX_EXPIRED', message: 'x', at: minutesAgo(5) } }), 12, 'none');
    expect(expired.detail).toContain('Vertex AI access expired');
    expect(expired.fix).toBe('renew_vertex');
  });
});

describe('sidebarGlyph priority', () => {
  const visit = minutesAgo(60);

  it('prefers danger over spinner over waiting pill over unseen dot', () => {
    const paused = bg({ state: 'paused', pendingCount: 12 });
    const processing = bg({ state: 'processing', pendingCount: 12 });
    const waiting = bg({ pendingCount: 12 });
    const unseen = bg({ lastProcessedAt: minutesAgo(1) });
    expect(sidebarGlyph({ background: paused, lastVisitAt: visit }, 'none')?.kind).toBe('danger');
    expect(sidebarGlyph({ background: processing, lastVisitAt: visit }, 'none')?.kind).toBe('spinner');
    expect(sidebarGlyph({ background: waiting, lastVisitAt: visit }, 'none')).toMatchObject({ kind: 'waiting', count: 12, label: '12 items waiting' });
    expect(sidebarGlyph({ background: { ...waiting, lastProcessedAt: minutesAgo(1) }, lastVisitAt: visit }, 'none')?.kind).toBe('waiting');
    expect(sidebarGlyph({ background: unseen, lastVisitAt: visit }, 'saved_key')).toMatchObject({ kind: 'unseen', label: 'new changes' });
  });

  it('shows nothing for healthy projects, queued items with a model, or when the visit is unknown', () => {
    expect(sidebarGlyph({ background: bg({ lastProcessedAt: minutesAgo(90) }), lastVisitAt: visit }, 'saved_key')).toBeNull();
    expect(sidebarGlyph({ background: bg({ pendingCount: 3, lastProcessedAt: minutesAgo(90) }), lastVisitAt: visit }, 'saved_key')).toBeNull();
    expect(sidebarGlyph({ background: bg({ lastProcessedAt: minutesAgo(1), lastProcessedCount: 0 }), lastVisitAt: visit }, 'saved_key')).toBeNull();
    expect(sidebarGlyph({ background: bg({ lastProcessedAt: minutesAgo(1) }) }, 'saved_key')).toBeNull();
    expect(sidebarGlyph({}, 'none')).toBeNull();
  });

  it('honors live local processing and explicit hasUnseen overrides matching the bar', () => {
    expect(sidebarGlyph({}, 'none', { processing: true })).toEqual({ kind: 'spinner', label: 'processing' });
    expect(sidebarGlyph({ background: bg({ state: 'paused' }) }, 'none', { processing: true })?.kind).toBe('danger');
    expect(sidebarGlyph({ background: bg({ lastProcessedAt: minutesAgo(1) }), lastVisitAt: visit }, 'saved_key', { hasUnseen: false })).toBeNull();
    expect(sidebarGlyph({ background: bg({ lastProcessedAt: minutesAgo(90) }), lastVisitAt: visit }, 'saved_key', { hasUnseen: true })).toEqual({
      kind: 'unseen',
      label: 'new changes',
    });
  });
});

describe('BackgroundStatus popover', () => {
  const baseProps = { pendingCount: 0, mode: 'saved_key' as ProcessingMode, credential, canProcess: true, onProcessNow: vi.fn(), onSetUp: vi.fn() };

  it('shows the phrase as the summary label and the healthy details in the popover', () => {
    render(<BackgroundStatus {...baseProps} background={bg()} />);
    const summary = screen.getByText('Updated 4 min ago').closest('summary')!;
    expect(summary).toHaveAttribute('aria-label', 'Background processing: Updated 4 min ago');
    const region = screen.getByRole('region', { name: 'Background processing' });
    expect(within(region).getByText('On · via your saved Anthropic key …a1b2')).toBeInTheDocument();
    expect(within(region).getByText('Checks for new feedback every 15 min.')).toBeInTheDocument();
    expect(within(region).getByText('Next check')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Process now' })).toBeDisabled();
  });

  it('runs the fix action: Set up when off, Replace key when the key was rejected', () => {
    const onSetUp = vi.fn();
    const { rerender } = render(<BackgroundStatus {...baseProps} mode="none" credential={null} canProcess={false} pendingCount={12} background={bg({ pendingCount: 12 })} onSetUp={onSetUp} />);
    expect(screen.getByText('12 waiting')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Process now' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(onSetUp).toHaveBeenCalledTimes(1);

    rerender(
      <BackgroundStatus
        {...baseProps}
        mode="none"
        pendingCount={12}
        background={bg({ state: 'paused', pendingCount: 12, lastError: { code: 'KEY_INVALID', message: 'rejected', at: minutesAgo(5) } })}
        onSetUp={onSetUp}
      />,
    );
    expect(screen.getByText('Processing paused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
    expect(onSetUp).toHaveBeenCalledTimes(2);
  });

  it('Process now is available with a session key even when background processing is off', () => {
    const onProcessNow = vi.fn();
    render(<BackgroundStatus {...baseProps} mode="none" credential={null} canProcess pendingCount={12} background={bg({ pendingCount: 12 })} onProcessNow={onProcessNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Process now' }));
    expect(onProcessNow).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Set up' })).toBeInTheDocument();
  });

  it('disables Process now while a run is active and mentions failed items', () => {
    render(<BackgroundStatus {...baseProps} pendingCount={3} background={bg({ pendingCount: 3, failedItemCount: 3 })} activity="process" />);
    expect(screen.getByRole('button', { name: 'Process now' })).toBeDisabled();
    expect(screen.getByText(/3 items couldn’t be processed and were set aside\. Only waiting items are processed\./)).toBeInTheDocument();
    expect(screen.queryByText(/retried/)).not.toBeInTheDocument();
  });

  it('closes on Escape and returns focus to the summary', () => {
    render(<BackgroundStatus {...baseProps} background={bg()} />);
    const details = screen.getByText('Updated 4 min ago').closest('details')!;
    details.open = true;
    fireEvent.keyDown(within(details).getByRole('button', { name: 'Manage key' }), { key: 'Escape' });
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')).toHaveFocus();
  });

  it('renders the demo snapshot read-only with explanatory copy and no actions', () => {
    render(<BackgroundStatus {...baseProps} mode="none" credential={null} canProcess={false} demo background={bg()} />);
    expect(screen.getByText('Updated 12 min ago')).toBeInTheDocument();
    expect(screen.getByText(/Demo · shows how background processing looks/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('uses never-run copy before the first run and viewport-safe mobile popover positioning', () => {
    const neverRun = bg({ lastProcessedAt: null, lastProcessedCount: 0, pendingCount: 2 });
    render(<BackgroundStatus {...baseProps} pendingCount={2} background={neverRun} />);
    const region = screen.getByRole('region', { name: 'Background processing' });
    expect(within(region).getByText('Next check within 15 min.')).toBeInTheDocument();
    expect(within(region).getByText('Not yet')).toBeInTheDocument();
    expect(within(region).getByText('Within 15 min')).toBeInTheDocument();
    expect(within(region).queryByText('—')).not.toBeInTheDocument();
    expect(within(region).queryByText(/Next check soon/)).not.toBeInTheDocument();
    expect(region).toHaveClass('left-4', 'right-4', 'sm:left-0', 'sm:w-[300px]');
  });

  it('inline variant is a single line without a popover', () => {
    render(<BackgroundStatus {...baseProps} variant="inline" background={bg()} />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(screen.getByText(/processed automatically every 15 min via Anthropic …a1b2/)).toBeInTheDocument();
  });
});
