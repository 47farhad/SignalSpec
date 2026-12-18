'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AccountLLMKeyResponse, LLMCredentialMetadata, SaveAccountLLMKeyRequest } from '@/types/signalspec';
import { LLM_HEADERS } from '@/lib/constants';
import { useAuthMe } from '@/components/landing/LandingHeader';
import { ACCOUNT_CHANGED_EVENT, useVertexEntitlement } from './useVertexEntitlement';

const notifyAccountChanged = () => window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT));

export type ProcessingMode = 'saved_key' | 'vertex' | 'none';

/** Background priority: a healthy saved key, then an account Vertex entitlement, else items wait. */
export function deriveProcessingMode(credential: LLMCredentialMetadata | null, vertexAccountEntitled: boolean): ProcessingMode {
  if (credential && !credential.lastError) return 'saved_key';
  return vertexAccountEntitled ? 'vertex' : 'none';
}

export interface InteractiveModelInput {
  hasSessionKey: boolean;
  hasPasscode: boolean;
  credential: LLMCredentialMetadata | null;
  /** True when the user holds either a cookie or account Vertex entitlement. */
  vertexEntitled: boolean;
}

/** True when any Vertex entitlement (cookie or account-backed) is active. */
export function isVertexEntitled(vertex: { status: string; accountEntitled: boolean }): boolean {
  return vertex.status === 'entitled' || vertex.accountEntitled;
}

/** Interactive model check: session key/passcode → healthy saved key → Vertex entitlement (account or cookie). */
export function hasInteractiveModel(input: InteractiveModelInput): boolean {
  if (input.hasSessionKey || input.hasPasscode) return true;
  if (input.credential && !input.credential.lastError) return true;
  return input.vertexEntitled;
}

/**
 * Fallback `X-LLM-*` headers when no session key/passcode is set.
 * Sends `X-LLM-Provider: vertex` only when Vertex is the chosen fallback (no healthy saved key),
 * preserving session → saved key → Vertex priority while letting cookie-gated routes succeed.
 */
export function buildFallbackLLMHeaders(input: InteractiveModelInput): Record<string, string> {
  if (input.hasSessionKey || input.hasPasscode) return {};
  if (input.credential && !input.credential.lastError) return {};
  return input.vertexEntitled ? { [LLM_HEADERS.PROVIDER]: 'vertex' } : {};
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

/** Saved key + account Vertex entitlement → which model background processing uses. */
export function useProcessingMode(enabled = true, options?: { vertex?: boolean }) {
  const key = useAccountKey(enabled);
  const vertex = useVertexEntitlement(options?.vertex ?? enabled);
  return {
    ...key,
    vertex,
    vertexEntitled: isVertexEntitled(vertex),
    mode: deriveProcessingMode(key.credential, vertex.accountEntitled),
  };
}

export type UseProcessingModeResult = ReturnType<typeof useProcessingMode>;
