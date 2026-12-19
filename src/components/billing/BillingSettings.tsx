'use client';

import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowUpRight, Github } from 'lucide-react';
import type { BillingStatus } from '@/types/signalspec';
import { useBillingStatus } from '@/hooks/useBillingStatus';
import { OPEN_BYOK_EVENT } from '@/hooks/useBYOKKeys';
import { Button, Card, ProgressBar, buttonClasses } from '@/components/ui';

const NOT_CONFIGURED = 'Billing isn’t set up on this server.';
const PORTAL_UNAVAILABLE = 'Subscription management isn’t available right now.';
const UNLOCKED_BANNER = { pro: 'Welcome to Pro.', credits: '50 specs added.' } as const;

const Num = ({ children }: { children: ReactNode }) => <span className="font-mono tabular-nums">{children}</span>;
const formatDate = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-3">
    <h2 className="text-body font-semibold text-fg">{title}</h2>
    {children}
  </section>
);

function PlanCard({ status }: { status: BillingStatus }) {
  const [portalError, setPortalError] = useState(false);
  const [busy, setBusy] = useState(false);
  const { plan, credits, periodEndsAt, stripeConfigured } = status;
  const left = Math.max(0, credits.allowance - credits.used);

  async function openPortal() {
    setBusy(true);
    setPortalError(false);
    try {
      const res = await fetch('/api/billing/portal', { method: 'POST', credentials: 'same-origin' });
      const body = (await res.json().catch(() => null)) as { url?: string } | null;
      if (res.ok && body?.url) {
        window.location.assign(body.url);
        return;
      }
    } catch {
      // Falls through to the inline note.
    }
    setBusy(false);
    setPortalError(true);
  }

  if (plan === 'anon') {
    return (
      <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
        <p className="text-body text-fg">You’re not signed in.</p>
        <a href="/api/auth/github/login?returnTo=/settings" className={buttonClasses('primary', 'md')}>
          <Github className="size-4" aria-hidden="true" />
          Sign in with GitHub
        </a>
      </Card>
    );
  }

  const isPro = plan === 'pro';
  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lead font-semibold text-fg">
          {isPro ? (
            <>
              Pro · <Num>$29/mo</Num>
            </>
          ) : (
            'Free'
          )}
        </h3>
        {isPro && periodEndsAt && (
          <p className="text-meta text-fg-subtle">
            Renews <Num>{formatDate(periodEndsAt)}</Num>
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-meta text-fg-muted">{isPro ? 'Specs this month' : 'Free specs'}</p>
        <ProgressBar value={credits.allowance ? (left / credits.allowance) * 100 : 0} tone={left === 0 ? 'warning' : 'neutral'} label={isPro ? 'Specs left this month' : 'Free specs left'} />
        <p className="text-meta text-fg-muted">
          <Num>{left}</Num> of <Num>{credits.allowance}</Num> {isPro ? '' : 'free specs '}left
          {!isPro && periodEndsAt && (
            <>
              {' '}
              · resets <Num>{formatDate(periodEndsAt)}</Num>
            </>
          )}
          {credits.topUp > 0 && (
            <>
              {' '}
              · +<Num>{credits.topUp}</Num> extra
            </>
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {stripeConfigured ? (
          <a
            href={isPro ? '/billing/checkout?kind=topup&resume=%2Fsettings' : '/billing/checkout?kind=pro&resume=%2Fsettings'}
            className={buttonClasses(isPro ? 'secondary' : 'primary', 'md')}
          >
            {isPro ? 'Buy 50 specs — $10' : 'Upgrade to Pro — $29/mo'}
          </a>
        ) : (
          <Button variant="primary" disabled>
            {isPro ? 'Buy 50 specs — $10' : 'Upgrade to Pro — $29/mo'}
          </Button>
        )}
        {status.hasBillingAccount && (
          <Button variant="secondary" disabled={busy} onClick={() => void openPortal()}>
            Manage subscription
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
      {!stripeConfigured && <p className="text-meta text-warning">{NOT_CONFIGURED}</p>}
      {portalError && (
        <p role="alert" className="text-meta text-danger">
          {PORTAL_UNAVAILABLE}
        </p>
      )}
    </Card>
  );
}

/** `/settings` body: plan, credits and the entry point to bring-your-own-key. */
export function BillingSettings() {
  const { status, loading } = useBillingStatus();
  const unlocked = useSearchParams().get('unlocked');
  const banner = unlocked === 'pro' || unlocked === 'credits' ? UNLOCKED_BANNER[unlocked] : null;

  return (
    <div className="flex flex-col gap-8">
      {banner && (
        <p role="status" className="rounded-md border border-success-line bg-success-bg px-3 py-2 text-[13px] text-success">
          {banner}
        </p>
      )}

      <Section title="Plan">
        {status ? (
          <PlanCard status={status} />
        ) : (
          <Card className="p-5">
            <p role={loading ? 'status' : 'alert'} className="text-body text-fg-muted">
              {loading ? 'Loading your plan…' : 'Couldn’t load your plan. Refresh to try again.'}
            </p>
          </Card>
        )}
      </Section>

      <Section title="Your own AI key">
        <Card className="flex flex-col items-start gap-4 p-5">
          <p className="max-w-prose text-body text-fg-muted">
            Use your Anthropic, OpenAI or Gemini key instead of specs. It’s always free and never uses credits.
          </p>
          <Button variant="secondary" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_BYOK_EVENT, { cancelable: true }))}>
            Open key settings
          </Button>
        </Card>
      </Section>
    </div>
  );
}
