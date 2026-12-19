import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { Card } from '@/components/ui';

/** Centered status card shared by the `/billing/*` redirect pages. */
export function RedirectCard({ title, spinner = false, children }: { title: string; spinner?: boolean; children?: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-5">
      <Card className="flex w-full max-w-sm flex-col items-center gap-4 p-8 text-center">
        {spinner && <Loader2 className="size-5 animate-spin text-fg-subtle" aria-hidden="true" />}
        <h1 className="text-lead font-semibold text-fg">{title}</h1>
        {children}
      </Card>
    </main>
  );
}

export const TestModeNote = () => (
  <p className="text-meta text-fg-subtle">
    Stripe test mode · card <span className="font-mono tabular-nums">4242 4242 4242 4242</span>
  </p>
);
