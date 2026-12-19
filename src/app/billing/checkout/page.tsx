'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { CreateCheckoutResponse } from '@/types/signalspec';
import { RedirectCard, TestModeNote } from '@/components/billing/RedirectCard';
import { safeResume } from '@/components/billing/resume';
import { Button, buttonClasses } from '@/components/ui';

type Phase = 'working' | 'unconfigured' | 'failed';

/** `/billing/checkout?kind&resume`: creates a Stripe Checkout session and sends the browser there. */
function CheckoutRedirect() {
  const router = useRouter();
  const params = useSearchParams();
  const kind = params.get('kind') === 'topup' ? 'topup' : 'pro';
  const resume = safeResume(params.get('resume'));
  const [phase, setPhase] = useState<Phase>('working');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch('/api/billing/checkout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind, resume }),
        });
        if (!live) return;
        if (res.ok) {
          const { url } = (await res.json()) as CreateCheckoutResponse;
          window.location.assign(url);
        } else if (res.status === 401) {
          const here = window.location.pathname + window.location.search;
          window.location.assign(`/api/auth/github/login?returnTo=${encodeURIComponent(here)}`);
        } else if (res.status === 409) {
          router.replace(resume);
        } else {
          setPhase(res.status === 503 ? 'unconfigured' : 'failed');
        }
      } catch {
        if (live) setPhase('failed');
      }
    })();
    return () => {
      live = false;
    };
  }, [kind, resume, attempt, router]);

  if (phase === 'unconfigured') {
    return (
      <RedirectCard title="Billing isn’t set up on this server yet.">
        <Link href={resume} className={buttonClasses('secondary', 'md')}>
          Back
        </Link>
      </RedirectCard>
    );
  }
  if (phase === 'failed') {
    return (
      <RedirectCard title="Checkout couldn’t start. Try again.">
        <Button
          variant="primary"
          onClick={() => {
            setPhase('working');
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </RedirectCard>
    );
  }
  return (
    <RedirectCard title="Taking you to secure checkout…" spinner>
      <TestModeNote />
    </RedirectCard>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense>
      <CheckoutRedirect />
    </Suspense>
  );
}
