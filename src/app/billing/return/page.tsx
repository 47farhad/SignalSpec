'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { CheckoutKind, ConfirmCheckoutResponse } from '@/types/signalspec';
import { RedirectCard } from '@/components/billing/RedirectCard';
import { safeResume } from '@/components/billing/resume';
import { notifyBillingChanged } from '@/hooks/useBillingStatus';
import { Button, buttonClasses } from '@/components/ui';

type Phase = { name: 'confirming' } | { name: 'done'; kind: CheckoutKind } | { name: 'pending' } | { name: 'error'; message: string };

const DONE_MS = 1200;
const DONE_TITLE: Record<CheckoutKind, string> = { pro: 'You’re on Pro', topup: '50 specs added' };

/** `/billing/return?session_id&resume`: confirms the Stripe session, then returns to where the user was. */
function ConfirmReturn() {
  const router = useRouter();
  const params = useSearchParams();
  const sessionId = params.get('session_id');
  const resume = safeResume(params.get('resume'));
  const [phase, setPhase] = useState<Phase>(sessionId ? { name: 'confirming' } : { name: 'error', message: 'This payment link is missing its session.' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        const res = await fetch('/api/billing/confirm', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        });
        const body = (await res.json().catch(() => null)) as (Partial<ConfirmCheckoutResponse> & { error?: string }) | null;
        if (!live) return;
        if (res.ok && body?.fulfilled) {
          const kind = body.fulfilled;
          setPhase({ name: 'done', kind });
          notifyBillingChanged();
          const sep = resume.includes('?') ? '&' : '?';
          timer = setTimeout(() => router.replace(`${resume}${sep}unlocked=${kind === 'pro' ? 'pro' : 'credits'}`), DONE_MS);
        } else if (res.status === 409) {
          setPhase({ name: 'pending' });
        } else {
          setPhase({ name: 'error', message: body?.error || 'We couldn’t confirm your payment.' });
        }
      } catch {
        if (live) setPhase({ name: 'error', message: 'We couldn’t confirm your payment.' });
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sessionId, resume, attempt, router]);

  if (phase.name === 'done') return <RedirectCard title={DONE_TITLE[phase.kind]} />;
  if (phase.name === 'pending') {
    return (
      <RedirectCard title="Your payment hasn’t gone through yet.">
        <Button
          variant="primary"
          onClick={() => {
            setPhase({ name: 'confirming' });
            setAttempt((n) => n + 1);
          }}
        >
          Check again
        </Button>
      </RedirectCard>
    );
  }
  if (phase.name === 'error') {
    return (
      <RedirectCard title={phase.message}>
        <Link href={resume} className={buttonClasses('secondary', 'md')}>
          Back to SignalSpec
        </Link>
      </RedirectCard>
    );
  }
  return <RedirectCard title="Confirming your payment…" spinner />;
}

export default function BillingReturnPage() {
  return (
    <Suspense>
      <ConfirmReturn />
    </Suspense>
  );
}
