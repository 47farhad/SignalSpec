'use client';

import { useCallback, useEffect, useState } from 'react';
import type { VertexEntitlementStatus } from '@/types/signalspec';

export type VertexCheckoutResult = { ok: true } | { ok: false; error: string };

export interface VertexCheckoutInput {
  cardNumber: string;
  expiry: string;
  cvc: string;
}

type EntitlementState = { status: 'loading' | 'entitled' | 'unpaid' | 'error'; expiresAt?: number };

function isStatus(value: unknown): value is VertexEntitlementStatus {
  return typeof value === 'object' && value !== null && typeof (value as { vertexEntitled?: unknown }).vertexEntitled === 'boolean';
}

function toState(json: unknown): EntitlementState {
  if (!isStatus(json)) return { status: 'error' };
  return json.vertexEntitled ? { status: 'entitled', expiresAt: json.expiresAt } : { status: 'unpaid' };
}

/**
 * Server-verified mock Vertex AI entitlement. Card data is only sent to
 * `/api/billing/mock-checkout`; nothing is written to any browser storage.
 */
export function useVertexEntitlement() {
  const [state, setState] = useState<EntitlementState>({ status: 'loading' });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/billing/entitlement', { credentials: 'same-origin' });
      setState(res.ok ? toState(await res.json()) : { status: 'error' });
    } catch {
      setState({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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
