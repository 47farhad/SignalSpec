'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AccountLLMKeyResponse, LLMCredentialMetadata, SaveAccountLLMKeyRequest } from '@/types/signalspec';
import { useAuthMe } from '@/components/landing/LandingHeader';
import { useBillingStatus } from './useBillingStatus';

/** Fired after the saved account key changes so every mounted hook refetches. */
export const ACCOUNT_CHANGED_EVENT = 'signalspec:account-changed';
const notifyAccountChanged = () => window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT));

export type ProcessingMode = 'saved_key' | 'hosted' | 'none';

/** Background processing is Pro-only: a healthy saved key first, else hosted SignalSpec AI. */
export function deriveProcessingMode(credential: LLMCredentialMetadata | null, isPro: boolean): ProcessingMode {
  if (!isPro) return 'none';
  return credential && !credential.lastError ? 'saved_key' : 'hosted';
}

type KeyState = { status: 'loading' | 'signed_out' | 'ready' | 'error'; credential: LLMCredentialMetadata | null };

export type AccountKeyResult = { ok: true } | { ok: false; error: string };

async function errorFrom(res: Response, fallback: string): Promise<string> {
  const json: unknown = await res.json().catch(() => null);
  const message = typeof json === 'object' && json !== null ? (json as { error?: unknown }).error : null;
  return typeof message === 'string' ? message : fallback;
}

/** Saved account key metadata (the key itself never reaches the browser). A 401 means signed out. */
export function useAccountKey(enabled = true) {
  const auth = useAuthMe(enabled);
  const signedOutByAuth = auth.status === 'ready' && !auth.me.authenticated;
  const shouldFetch = enabled && (auth.status === 'unavailable' || (auth.status === 'ready' && auth.me.authenticated));
  const [state, setState] = useState<KeyState>({ status: 'loading', credential: null });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/account/llm-key', { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) return setState({ status: 'signed_out', credential: null });
      const json = (await res.json()) as AccountLLMKeyResponse;
      setState(res.ok ? { status: 'ready', credential: json.credential ?? null } : { status: 'error', credential: null });
    } catch {
      setState({ status: 'error', credential: null });
    }
  }, []);

  useEffect(() => {
    if (!shouldFetch) {
      setState(!enabled || signedOutByAuth ? { status: 'signed_out', credential: null } : { status: 'loading', credential: null });
      return;
    }
    void refresh();
    window.addEventListener(ACCOUNT_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, refresh);
  }, [shouldFetch, enabled, signedOutByAuth, refresh]);

  const save = useCallback(async (input: SaveAccountLLMKeyRequest): Promise<AccountKeyResult> => {
    try {
      const res = await fetch('/api/account/llm-key', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) return { ok: false, error: await errorFrom(res, 'Couldn’t save the key. Try again.') };
      notifyAccountChanged();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error. Try again.' };
    }
  }, []);

  const remove = useCallback(async (): Promise<AccountKeyResult> => {
    try {
      const res = await fetch('/api/account/llm-key', { method: 'DELETE', credentials: 'same-origin' });
      if (!res.ok) return { ok: false, error: await errorFrom(res, 'Couldn’t delete the key. Try again.') };
      notifyAccountChanged();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error. Try again.' };
    }
  }, []);

  return { ...state, signedIn: state.status === 'ready', refresh, save, remove };
}

/** Saved key + plan → which model background processing uses. */
export function useProcessingMode(enabled = true) {
  const key = useAccountKey(enabled);
  const isPro = useBillingStatus(enabled).status?.plan === 'pro';
  return { ...key, isPro, mode: deriveProcessingMode(key.credential, isPro) };
}

export type UseProcessingModeResult = ReturnType<typeof useProcessingMode>;
