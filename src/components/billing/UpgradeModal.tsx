'use client';

import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { BillingPlan, UpgradeRequestDetail } from '@/types/signalspec';
import { useBillingStatus } from '@/hooks/useBillingStatus';
import { OPEN_BYOK_EVENT } from '@/hooks/useBYOKKeys';
import { Button, ModalShell, buttonClasses } from '@/components/ui';
import { safeResume } from './resume';

const CHECKLIST = [
  '100 specs a month',
  'Private repos and unlimited projects',
  'Watches your feedback every 15 min',
  'One-click GitHub issue and Claude Code',
] as const;

const PRO_LABEL = 'Upgrade to Pro — $29/mo';
const ANON_PRO_LABEL = 'Sign in and go Pro — $29/mo';

const Num = ({ children }: { children: ReactNode }) => <span className="font-mono tabular-nums">{children}</span>;
const plural = (n: number, word: string) => `${word}${n === 1 ? '' : 's'}`;
const formatDate = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

interface Copy {
  title: string;
  body: ReactNode;
  primary?: { label: string; href: string };
  secondary: 'login' | 'own-key' | 'dismiss';
  checklist: boolean;
}

function buildCopy(detail: UpgradeRequestDetail, plan: BillingPlan, periodEndsAt: number | null): Copy {
  const resume = safeResume(detail.resume);
  const checkout = (kind: 'pro' | 'topup') => `/billing/checkout?kind=${kind}&resume=${encodeURIComponent(resume)}`;
  const { stats } = detail;
  const reset = periodEndsAt ? (
    <>
      {' '}
      Free specs reset on <Num>{formatDate(periodEndsAt)}</Num>.
    </>
  ) : null;
  const proPrimary = plan === 'pro' ? undefined : { label: plan === 'anon' ? ANON_PRO_LABEL : PRO_LABEL, href: checkout('pro') };

  if (detail.variant === 'credits') {
    if (plan === 'anon') {
      return {
        title: 'That was your free spec.',
        body: (
          <>
            {stats && (
              <>
                You have <Num>{stats.issues}</Num> {plural(stats.issues, 'issue')} from <Num>{stats.quotes}</Num> {plural(stats.quotes, 'quote')}.{' '}
              </>
            )}
            Sign in free for 2 more specs this month, or go Pro for 100 a month and keep this list current every 15 minutes.
          </>
        ),
        primary: { label: ANON_PRO_LABEL, href: checkout('pro') },
        secondary: 'login',
        checklist: true,
      };
    }
    if (plan === 'free') {
      return {
        title: 'You’ve used your 3 free specs this month.',
        body: (
          <>
            {stats && (
              <>
                You still have <Num>{stats.issues}</Num> {plural(stats.issues, 'issue')} from <Num>{stats.quotes}</Num> {plural(stats.quotes, 'quote')} to work
                through.{' '}
              </>
            )}
            Pro gives you 100 specs a month and keeps this list current every 15 minutes.{reset}
          </>
        ),
        primary: { label: PRO_LABEL, href: checkout('pro') },
        secondary: 'own-key',
        checklist: true,
      };
    }
    return {
      title: 'You’ve used this month’s 100 specs.',
      body: (
        <>
          Add 50 more now, or use your own API key — it’s always free.
          {periodEndsAt && (
            <>
              {' '}
              Your specs reset on <Num>{formatDate(periodEndsAt)}</Num>.
            </>
          )}
        </>
      ),
      primary: { label: 'Buy 50 specs — $10', href: checkout('topup') },
      secondary: 'own-key',
      checklist: false,
    };
  }

  const youHave = stats && (
    <>
      You have <Num>{stats.issues}</Num> {plural(stats.issues, 'issue')} from <Num>{stats.quotes}</Num> {plural(stats.quotes, 'quote')}.{' '}
    </>
  );
  switch (detail.feature) {
    case 'background':
      return {
        title: 'Keep this list current.',
        body: (
          <>
            {youHave}Pro re-checks new feedback every 15 minutes and tells you what changed since your last visit.
          </>
        ),
        primary: proPrimary,
        secondary: 'dismiss',
        checklist: true,
      };
    case 'private_repos':
      return {
        title: 'Private repos are a Pro feature.',
        body: 'Connect private GitHub repos so every spec names the real files it touches. Access is read-only and source code is never stored.',
        primary: proPrimary,
        secondary: 'dismiss',
        checklist: true,
      };
    case 'projects':
      return {
        title: 'Free includes one project.',
        body: 'Pro gives you unlimited projects, each with up to 5 repos.',
        primary: proPrimary,
        secondary: 'dismiss',
        checklist: true,
      };
    case 'handoff':
      return {
        title: 'Ship in one click with Pro.',
        body: 'Pro opens a ready-to-go GitHub issue or copies the Claude Code command for you. Copying the spec stays free.',
        primary: proPrimary,
        secondary: 'dismiss',
        checklist: true,
      };
    default:
      return {
        title: 'Spec packs are available on Pro.',
        body: 'Pro gives you 100 specs a month, plus 50-spec packs for $10 whenever you need more.',
        primary: proPrimary,
        secondary: 'dismiss',
        checklist: true,
      };
  }
}

export interface UpgradeModalProps {
  /** The pending request; `null` keeps the modal closed (and the billing fetch idle). */
  detail: UpgradeRequestDetail | null;
  onClose: () => void;
}

export function UpgradeModal({ detail, onClose }: UpgradeModalProps) {
  if (!detail) return null;
  return <UpgradeDialog detail={detail} onClose={onClose} />;
}

function UpgradeDialog({ detail, onClose }: { detail: UpgradeRequestDetail; onClose: () => void }) {
  const { status, loading } = useBillingStatus();

  if (!status && loading) {
    return (
      <ModalShell open onClose={onClose} title="One moment…">
        <p role="status" className="text-body text-fg-muted">
          Checking your plan…
        </p>
      </ModalShell>
    );
  }

  const copy = buildCopy(detail, status?.plan ?? 'anon', status?.periodEndsAt ?? null);
  const configured = status?.stripeConfigured ?? true;
  const resume = safeResume(detail.resume);

  function useOwnKey() {
    onClose();
    window.dispatchEvent(new CustomEvent(OPEN_BYOK_EVENT, { cancelable: true }));
  }

  const secondary =
    copy.secondary === 'login' ? (
      <a href={`/api/auth/github/login?returnTo=${encodeURIComponent(resume)}`} className={buttonClasses('secondary', 'md')}>
        Sign in for 2 more free specs
      </a>
    ) : copy.secondary === 'own-key' ? (
      <Button variant="secondary" onClick={useOwnKey}>
        Use my own API key
      </Button>
    ) : (
      <Button variant="ghost" onClick={onClose}>
        Not now
      </Button>
    );

  return (
    <ModalShell
      open
      onClose={onClose}
      size="md"
      title={copy.title}
      footer={
        <>
          {secondary}
          {copy.primary &&
            (configured ? (
              <a href={copy.primary.href} data-autofocus className={buttonClasses('primary', 'md')}>
                {copy.primary.label}
              </a>
            ) : (
              <Button variant="primary" disabled>
                {copy.primary.label}
              </Button>
            ))}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-body text-fg-muted">{copy.body}</p>
        {copy.checklist && (
          <ul className="flex flex-col gap-2">
            {CHECKLIST.map((item) => (
              <li key={item} className="flex items-center gap-2 text-body text-fg">
                <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        )}
        {copy.primary && !configured && (
          <p role="status" className="text-meta text-warning">
            Billing isn’t set up on this server.
          </p>
        )}
        <p className="text-meta text-fg-subtle">
          Stripe test mode · card <span className="font-mono tabular-nums">4242 4242 4242 4242</span> · no real charge. Your own API key is always free.
        </p>
      </div>
    </ModalShell>
  );
}
