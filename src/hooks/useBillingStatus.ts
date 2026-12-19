'use client';

import { useCallback, useEffect, useState } from 'react';
import type { BillingStatus } from '@/types/signalspec';
import { BILLING_CHANGED_EVENT } from '@/lib/constants';

/** Tell every mounted `useBillingStatus` to refetch (after solve, checkout, analysis…). */
export const notifyBillingChanged = () => window.dispatchEvent(new CustomEvent(BILLING_CHANGED_EVENT));

export interface UseBillingStatusResult {
  status: BillingStatus | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

/** Plan and credit state from `GET /api/billing/status`; works for anonymous visitors too. */
export function useBillingStatus(enabled = true): UseBillingStatusResult {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(enabled);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch('/api/billing/status', { cache: 'no-store', credentials: 'same-origin' });
      setStatus(res.ok ? ((await res.json()) as BillingStatus) : null);
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    window.addEventListener(BILLING_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(BILLING_CHANGED_EVENT, refresh);
  }, [enabled, refresh]);

  return { status, loading, refresh };
}
