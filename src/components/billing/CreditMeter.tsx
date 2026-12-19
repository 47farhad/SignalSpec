import type { BillingStatus } from '@/types/signalspec';
import { cn } from '@/components/ui/cn';

export interface CreditMeterProps {
  status: BillingStatus | null;
  usingOwnKey?: boolean;
  className?: string;
}

const specs = (n: number) => (n === 1 ? 'spec' : 'specs');
const Num = ({ n }: { n: number }) => <span className="font-mono tabular-nums">{n}</span>;

/** Pill link to `/settings` showing how many hosted specs are left. */
export function CreditMeter({ status, usingOwnKey = false, className }: CreditMeterProps) {
  if (!status?.credits) return null;
  const { remaining, allowance } = status.credits;
  return (
    <a
      href="/settings"
      className={cn(
        'focus-ring inline-flex h-7 items-center gap-1.5 rounded-full border border-line px-2.5 text-meta text-fg-muted hover:text-fg',
        className,
      )}
    >
      {!usingOwnKey && remaining === 0 && (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-warning-solid" />
      )}
      {usingOwnKey ? (
        'Using your key'
      ) : status.plan === 'pro' ? (
        <span><Num n={remaining} /> {specs(remaining)} left</span>
      ) : (
        <span><Num n={remaining} /> of <Num n={allowance} /> free {specs(remaining)} left</span>
      )}
    </a>
  );
}
