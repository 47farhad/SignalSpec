'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AccountLLMKeyResponse, LLMCredentialMetadata, SaveAccountLLMKeyRequest } from '@/types/signalspec';
import { ACCOUNT_CHANGED_EVENT, useVertexEntitlement } from './useVertexEntitlement';

const notifyAccountChanged = () => window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT));

export type ProcessingMode = 'saved_key' | 'vertex' | 'none';

/** Background priority: a healthy saved key, then an account Vertex entitlement, else items wait. */
export function deriveProcessingMode(credential: LLMCredentialMetadata | null, vertexAccountEntitled: boolean): ProcessingMode {
  if (credential && !credential.lastError) return 'saved_key';
  return vertexAccountEntitled ? 'vertex' : 'none';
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
    if (!enabled) return;
    void refresh();
    window.addEventListener(ACCOUNT_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, refresh);
  }, [enabled, refresh]);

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

/** Saved key + account Vertex entitlement → which model background processing uses. */
export function useProcessingMode(enabled = true) {
  const key = useAccountKey(enabled);
  const vertex = useVertexEntitlement(enabled);
  return { ...key, vertex, mode: deriveProcessingMode(key.credential, vertex.accountEntitled) };
}
