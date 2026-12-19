import Link from 'next/link';
import { Check } from 'lucide-react';
import { Badge, Card, buttonClasses, cn } from '@/components/ui';

const FREE_FEATURES = ['3 specs a month on us', '1 project, public repos', 'Copy or download any spec'] as const;
const PRO_FEATURES = [
  'Unlimited projects',
  'Private repos',
  'Watches feedback every 15 min + “Since your last visit”',
  'One-click GitHub issue & Claude Code',
] as const;

const price = 'font-mono tabular-nums';

function Features({ items }: { items: readonly string[] }) {
  return (
    <ul className="mt-5 flex flex-col gap-2.5">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-2 text-[15px] leading-6 text-fg-muted">
          <Check className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />
          {item}
        </li>
      ))}
    </ul>
  );
}

/** Landing pricing cards and the fine print. The section heading lives in the page. */
export function PricingSection() {
  return (
    <div>
      <div className="grid max-w-3xl gap-5 sm:grid-cols-2">
        <Card className="flex flex-col p-6">
          <h3 className="text-[17px] font-semibold tracking-tight text-fg">Free</h3>
          <p className={cn(price, 'mt-2 text-[28px] font-medium text-fg')}>$0</p>
          <Features items={FREE_FEATURES} />
          <div className="mt-auto pt-6">
            <Link href="#try" className={buttonClasses('secondary', 'lg')}>
              Start free
            </Link>
          </div>
        </Card>

        <Card className="flex flex-col p-6 shadow-raised">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[17px] font-semibold tracking-tight text-fg">Pro</h3>
            <Badge tone="info">Most teams</Badge>
          </div>
          <p className="mt-2 flex items-baseline gap-3 text-fg">
            <span className={cn(price, 'text-[28px] font-medium')}>$29/mo</span>
            <span className="text-[15px] text-fg-muted">100 specs a month</span>
          </p>
          <Features items={PRO_FEATURES} />
          <div className="mt-auto pt-6">
            <a href="/billing/checkout?kind=pro&resume=%2Fprojects" className={buttonClasses('primary', 'lg')}>
              Go Pro
            </a>
          </div>
        </Card>
      </div>

      <div className="mt-6 flex max-w-3xl flex-col gap-1.5 text-[14px] leading-6 text-fg-muted">
        <p>
          Need more specs on Pro? Add 50 for <span className={price}>$10</span>, any time.
        </p>
        <p>
          A spec is SignalSpec writing 2–3 code-grounded approaches for one issue. Ranking your feedback is free (fair-use daily limit).
        </p>
        <p>Bring your own Anthropic, OpenAI or Gemini key: unlimited and free on every plan.</p>
        <p className="text-meta text-fg-subtle">
          Payments run in Stripe test mode — use card <span className={price}>4242 4242 4242 4242</span>.
        </p>
      </div>
    </div>
  );
}
