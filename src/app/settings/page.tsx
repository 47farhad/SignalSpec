import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { SignalSpecMark } from '@/components/landing/LandingHeader';
import { BillingSettings } from '@/components/billing/BillingSettings';

export const metadata: Metadata = { title: 'Settings' };

export default function SettingsPage() {
  return (
    <>
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between px-5">
          <Link href="/" aria-label="SignalSpec" className="focus-ring rounded-md text-fg">
            <SignalSpecMark />
          </Link>
          <Link href="/projects" className="focus-ring inline-flex items-center gap-1.5 rounded-md text-[13px] text-fg-muted transition-colors hover:text-fg">
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Back to SignalSpec
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-5 py-10">
        <h1 className="mb-8 font-display text-display-sm font-medium text-fg">Settings</h1>
        <Suspense>
          <BillingSettings />
        </Suspense>
      </main>
    </>
  );
}
