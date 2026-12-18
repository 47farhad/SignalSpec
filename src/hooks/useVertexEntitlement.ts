'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AccountVertexEntitlementStatus } from '@/types/signalspec';

/** Fired after the saved account key or Vertex entitlement changes so every mounted hook refetches. */
export const ACCOUNT_CHANGED_EVENT = 'signalspec:account-changed';

export type VertexCheckoutResult = { ok: true } | { ok: false; error: string };

export interface VertexCheckoutInput {
  cardNumber: string;
  expiry: string;
  cvc: string;
}

type EntitlementState = {
  status: 'loading' | 'entitled' | 'unpaid' | 'error';
  expiresAt?: number;
  expiredAt?: number;
  /** The signed-in account holds an entitlement (what background processing can use). */
  accountEntitled: boolean;
  accountExpiresAt?: number;
};

function isStatus(value: unknown): value is AccountVertexEntitlementStatus {
  return typeof value === 'object' && value !== null && typeof (value as { vertexEntitled?: unknown }).vertexEntitled === 'boolean';
}

function toState(json: unknown): EntitlementState {
  if (!isStatus(json)) return { status: 'error', accountEntitled: false };
  const account = { accountEntitled: Boolean(json.accountVertexEntitled), accountExpiresAt: json.accountExpiresAt };
  const expiredAt = typeof json.expiredAt === 'number' ? json.expiredAt : undefined;
  return json.vertexEntitled
    ? { status: 'entitled', expiresAt: json.expiresAt, ...account }
    : { status: 'unpaid', ...(expiredAt !== undefined ? { expiredAt } : {}), ...account };
}

/**
 * Server-verified mock Vertex AI entitlement. Card data is only sent to
 * `/api/billing/mock-checkout`; nothing is written to any browser storage.
 */
export function useVertexEntitlement(enabled = true) {
  const [state, setState] = useState<EntitlementState>({ status: 'loading', accountEntitled: false });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/billing/entitlement', { credentials: 'same-origin' });
      setState(res.ok ? toState(await res.json()) : { status: 'error', accountEntitled: false });
    } catch {
      setState({ status: 'error', accountEntitled: false });
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    window.addEventListener(ACCOUNT_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, refresh);
  }, [enabled, refresh]);

  const checkout = useCallback(async (input: VertexCheckoutInput): Promise<VertexCheckoutResult> => {
    try {
      const res = await fetch('/api/billing/mock-checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const json: unknown = await res.json().catch(() => null);
      if (res.ok && isStatus(json) && json.vertexEntitled) {
        setState(toState(json));
        window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT));
        return { ok: true };
      }
      const message = (json as { error?: unknown } | null)?.error;
      return { ok: false, error: typeof message === 'string' ? message : 'Checkout failed. Try again.' };
    } catch {
      return { ok: false, error: 'Network error. Try again.' };
    }
  }, []);

  return { ...state, refresh, checkout };
}

export type UseVertexEntitlementResult = ReturnType<typeof useVertexEntitlement>;
