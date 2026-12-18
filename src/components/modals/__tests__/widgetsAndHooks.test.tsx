// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SignalUnit } from '@/types/signalspec';
import { LLM_HEADERS } from '@/lib/constants';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { parseSSEBuffer, useSSEStream } from '@/hooks/useSSEStream';
import { CitationChip, renderTextWithCitations } from '@/components/evidence/CitationChip';
import { StrategyLensSwitcher } from '@/components/workspace/StrategyLensSwitcher';
import { SSEProgressRail } from '@/components/workspace/SSEProgressRail';

const STORAGE_KEY = 'signalspec_byok_v1';

function makeSignal(overrides: Partial<SignalUnit> = {}): SignalUnit {
  return {
    id: 'S-04',
    verbatimQuote: 'We will cancel if invites stay admin-only.',
    sourceOffset: [0, 10],
    authorId: 'acct-42',
    segment: 'enterprise',
    sourceLabel: 'Intercom',
    type: 'churn_risk',
    sentiment: 'churn_risk',
    capabilityRelation: 'missing_capability',
    mappedModules: [],
    verified: true,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe('useBYOKKeys', () => {
  beforeEach(() => window.sessionStorage.clear());

  it('persists to sessionStorage only, emits byok-changed, and builds LLM headers', () => {
    const changed = vi.fn();
    window.addEventListener('signalspec:byok-changed', changed);
    const { result } = renderHook(() => useBYOKKeys());
    expect(result.current.hasActiveKey).toBe(false);
    expect(result.current.buildLLMHeaders()).toEqual({});

    let saved: ReturnType<typeof result.current.saveSettings> | undefined;
    act(() => {
      saved = result.current.saveSettings({
        provider: 'anthropic',
        apiKey: ' sk-ant-api03-abc ',
        modelDeep: 'claude-opus-x',
        demoPasscode: 'letmein',
      });
    });
    window.removeEventListener('signalspec:byok-changed', changed);

    expect(saved).toEqual({ ok: true });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({ apiKey: 'sk-ant-api03-abc' });
    expect(window.localStorage.length).toBe(0);
    expect(result.current.hasActiveKey).toBe(true);
    expect(result.current.hasPasscode).toBe(true);
    expect(result.current.buildLLMHeaders()).toEqual({
      [LLM_HEADERS.API_KEY]: 'sk-ant-api03-abc',
      [LLM_HEADERS.PROVIDER]: 'anthropic',
      [LLM_HEADERS.MODEL_DEEP]: 'claude-opus-x',
      [LLM_HEADERS.DEMO_PASSCODE]: 'letmein',
    });

    act(() => result.current.clearSettings());
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(result.current.settings).toBeNull();
  });

  it('saves keyless Vertex settings and sends only the provider header', () => {
    const { result } = renderHook(() => useBYOKKeys());
    let saved: ReturnType<typeof result.current.saveSettings> | undefined;
    act(() => {
      saved = result.current.saveSettings({
        provider: 'vertex',
        apiKey: 'AIzaSyShouldBeDropped1234567890123456789',
        modelFast: 'gemini-2.5-flash-lite',
        demoPasscode: 'letmein',
      });
    });

    expect(saved).toEqual({ ok: true });
    expect(JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({
      provider: 'vertex',
      apiKey: '',
    });
    expect(window.sessionStorage.getItem(STORAGE_KEY)).not.toContain('AIza');
    expect(result.current.hasActiveKey).toBe(true);
    expect(result.current.buildLLMHeaders()).toEqual({
      [LLM_HEADERS.PROVIDER]: 'vertex',
      [LLM_HEADERS.MODEL_FAST]: 'gemini-2.5-flash-lite',
    });
  });

  it('rejects claude.ai consumer OAuth tokens', () => {
    const { result } = renderHook(() => useBYOKKeys());
    let saved: ReturnType<typeof result.current.saveSettings> | undefined;
    act(() => {
      saved = result.current.saveSettings({ provider: 'anthropic', apiKey: 'sk-ant-oat01-secret' });
    });
    expect(saved?.ok).toBe(false);
    expect(saved && !saved.ok && saved.error).toMatch(/consumer OAuth tokens/i);
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('CitationChip', () => {
  it('shows the verbatim quote popover on hover and calls onSelect without bubbling', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onParentClick = vi.fn();
    render(
      <div onClick={onParentClick}>
        <CitationChip signalId="S-04" signal={makeSignal()} onSelect={onSelect} />
      </div>,
    );

    const chip = screen.getByRole('button', { name: '[S-04]' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.hover(chip);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent('We will cancel if invites stay admin-only.');
    expect(tooltip).toHaveTextContent('Intercom');
    expect(tooltip).toHaveTextContent('Enterprise');
    expect(tooltip).toHaveTextContent('acct-42');
    expect(tooltip).toHaveTextContent('Verified');

    await user.click(chip);
    expect(onSelect).toHaveBeenCalledWith('S-04');
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it('flags quarantined signals and opens on keyboard focus', async () => {
    const user = userEvent.setup();
    render(<CitationChip signalId="S-09" signal={makeSignal({ id: 'S-09', verified: false })} />);
    await user.tab();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Quarantined');
  });

  it('renderTextWithCitations turns inline tokens into chips', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const signals = { 'S-04': makeSignal(), 'S-07': makeSignal({ id: 'S-07', type: 'blocker' }) };
    render(<p>{renderTextWithCitations('Admins block invites [S-04] and billing [S-07].', signals, onSelect)}</p>);

    expect(screen.getAllByRole('button')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '[S-07]' }));
    expect(onSelect).toHaveBeenCalledWith('S-07');
  });

  it('renderTextWithCitations returns plain text when no tokens exist', () => {
    expect(renderTextWithCitations('No evidence here.', {}, vi.fn())).toBe('No evidence here.');
  });
});

describe('StrategyLensSwitcher', () => {
  it('shows alpha exponents and changes lens by click and 1/2/3 shortcuts', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<StrategyLensSwitcher value="balanced" onChange={onChange} fullWidth />);

    const alpha = screen.getByText('α=0.5');
    expect(alpha).toBeInTheDocument();
    expect(alpha.parentElement).toHaveClass('hidden', 'sm:inline-flex', 'xl:hidden');
    expect(screen.getByText('α=0.0')).toBeInTheDocument();
    expect(screen.getByText('α=1.5')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Balanced/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Balanced/ })).toHaveClass('min-w-0');

    await user.click(screen.getByRole('radio', { name: /Stop Churn/ }));
    expect(onChange).toHaveBeenLastCalledWith('stop_churn');

    await user.keyboard('3');
    expect(onChange).toHaveBeenLastCalledWith('quick_wins');
  });
});

describe('SSEProgressRail', () => {
  it('plays the 2.5s Path A replay and completes once', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    render(<SSEProgressRail demoReplay onDemoReplayComplete={onComplete} />);

    expect(screen.getByText('RepoGraph Snapshot Hit')).toBeInTheDocument();
    expect(screen.getByText('4 Clusters & 2 Contradictions Mapped')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(2400));
    expect(onComplete).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(200));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('can be skipped with the button or Escape', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    const { unmount } = render(<SSEProgressRail demoReplay onDemoReplayComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: /Skip/ }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    unmount();

    const onEscape = vi.fn();
    render(<SSEProgressRail demoReplay onDemoReplayComplete={onEscape} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('offers key configuration on MISSING_LLM_KEY', () => {
    const onConfigureKey = vi.fn();
    render(
      <SSEProgressRail
        error={{ code: 'MISSING_LLM_KEY', message: 'Add a key.', retryable: false }}
        onConfigureKey={onConfigureKey}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Configure BYOK Key/ }));
    expect(onConfigureKey).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

describe('useSSEStream', () => {
  function streamResponse(chunks: string[]): Response {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }

  it('parseSSEBuffer reassembles split frames and ignores heartbeats', () => {
    const first = parseSSEBuffer(': keep-alive\n\nevent: progress\ndata: {"percent"');
    expect(first.frames).toEqual([]);
    const second = parseSSEBuffer(`${first.rest}: 50}\n\n`.replace(': 50}', ':50}'));
    expect(second.frames).toEqual([{ event: 'progress', data: { percent: 50 } }]);
  });

  it('streams frames across chunk boundaries and sends BYOK headers', async () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ provider: 'openai', apiKey: 'sk-test-123' }));
    const fetchMock = vi.fn().mockResolvedValue(
      streamResponse([
        ': keep-alive\n\nevent: progress\ndata: {"stage":"stage_0","step":"tree","detail":"x","per',
        'cent":40}\n\nevent: stage_complete\ndata: {"stage":"stage_0","payload":{"a":1},"cacheHit":true}\n\n',
        'event: complete\ndata: {"workspaceId":"w1","summary":{"signals":24}}\n\n',
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onStageComplete = vi.fn();

    const { result } = renderHook(() => useSSEStream());
    let ok = false;
    await act(async () => {
      ok = await result.current.runStream('/api/repos/index', { repoSource: 'public' }, { onStageComplete });
    });

    expect(ok).toBe(true);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.progress?.percent).toBe(40);
    expect(result.current.completedStages).toEqual([{ stage: 'stage_0', cacheHit: true }]);
    expect(result.current.summary).toEqual({ signals: 24 });
    expect(onStageComplete).toHaveBeenCalledWith('stage_0', { a: 1 }, true);
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers[LLM_HEADERS.API_KEY]).toBe('sk-test-123');
    expect(headers[LLM_HEADERS.PROVIDER]).toBe('openai');
  });

  it('surfaces pre-flight JSON errors and in-stream error events', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'No key', code: 'MISSING_LLM_KEY' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        streamResponse(['event: error\ndata: {"code":"LLM_FAILED","message":"boom","retryable":true}\n\n']),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useSSEStream());
    await act(async () => {
      await result.current.runStream('/api/signals/run', {});
    });
    expect(result.current.error).toMatchObject({ code: 'MISSING_LLM_KEY', status: 401, retryable: false });

    await act(async () => {
      await result.current.runStream('/api/signals/run', {});
    });
    expect(result.current.error).toEqual({ code: 'LLM_FAILED', message: 'boom', retryable: true });
    expect(result.current.isStreaming).toBe(false);
  });
});
