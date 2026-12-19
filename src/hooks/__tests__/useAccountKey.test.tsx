// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { BillingStatus, LLMCredentialMetadata } from '@/types/signalspec';
import { deriveProcessingMode, useProcessingMode } from '@/hooks/useAccountKey';

vi.mock('@/components/landing/LandingHeader', () => ({
  useAuthMe: () => ({ status: 'ready', me: { authenticated: true } }),
}));

const credential: LLMCredentialMetadata = {
  provider: 'anthropic',
  keyLast4: 'a1b2',
  createdAt: '2026-12-02T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};

const status = (plan: BillingStatus['plan']): BillingStatus => ({
  plan,
  signedIn: true,
  credits: { allowance: 3, used: 0, topUp: 0, remaining: 3 },
  periodEndsAt: null,
  stripeConfigured: true,
  hasBillingAccount: false,
});

describe('deriveProcessingMode', () => {
  it('is none for anyone who is not Pro, even with a saved key', () => {
    expect(deriveProcessingMode(null, false)).toBe('none');
    expect(deriveProcessingMode(credential, false)).toBe('none');
  });

  it('uses a healthy saved key first, otherwise hosted, for Pro', () => {
    expect(deriveProcessingMode(credential, true)).toBe('saved_key');
    expect(deriveProcessingMode({ ...credential, lastError: 'invalid x-api-key' }, true)).toBe('hosted');
    expect(deriveProcessingMode(null, true)).toBe('hosted');
  });
});

describe('useProcessingMode', () => {
  const fetchMock = vi.fn();
  const respond = (plan: BillingStatus['plan'], saved: LLMCredentialMetadata | null) =>
    fetchMock.mockImplementation(async (input: string) =>
      input === '/api/billing/status' ? Response.json(status(plan)) : Response.json({ credential: saved }),
    );

  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    cleanup();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('derives isPro from the billing plan and mode from plan + saved key', async () => {
    respond('pro', null);
    const { result } = renderHook(() => useProcessingMode());
    await waitFor(() => expect(result.current.isPro).toBe(true));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.mode).toBe('hosted');
  });

  it('stays at none on the free plan', async () => {
    respond('free', credential);
    const { result } = renderHook(() => useProcessingMode());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.isPro).toBe(false);
    expect(result.current.mode).toBe('none');
  });

  it('does not fetch billing when disabled', () => {
    renderHook(() => useProcessingMode(false));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
