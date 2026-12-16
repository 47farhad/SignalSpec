'use client';

import { useState, type KeyboardEvent } from 'react';
import { CircleCheck, FlaskConical } from 'lucide-react';
import { Badge, Button, Input } from '@/components/ui';
import type { UseVertexEntitlementResult } from '@/hooks/useVertexEntitlement';

/** Test-mode checkout for the paid Vertex AI option. Card fields live only in this component's state. */
export function MockCheckoutPanel({ entitlement }: { entitlement: UseVertexEntitlementResult }) {
  const [cardNumber, setCardNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (entitlement.status === 'entitled') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="success">
          <CircleCheck className="size-3" aria-hidden="true" />
          Vertex AI unlocked
        </Badge>
        {entitlement.expiresAt && (
          <span className="font-mono text-2xs tabular-nums text-fg-subtle">
            expires {new Date(entitlement.expiresAt).toISOString().slice(0, 10)}
          </span>
        )}
      </div>
    );
  }

  async function pay() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await entitlement.checkout({ cardNumber, expiry, cvc });
    setCardNumber('');
    setExpiry('');
    setCvc('');
    setBusy(false);
    if (!result.ok) setError(result.error);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void pay();
  }

  const ready = cardNumber.trim() && expiry.trim() && cvc.trim();

  return (
    <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
      <div role="note" className="flex gap-2.5 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] p-3">
        <FlaskConical className="mt-0.5 size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
        <p className="text-xs leading-relaxed text-fg-muted">
          <span className="font-mono font-medium text-amber-300">TEST MODE</span> · simulated payment — no real charge,
          no card data stored. Vertex AI is a paid option; unlock it to use it.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="vertex-card-number" className="text-xs font-medium text-fg-muted">
          Card number
        </label>
        <Input
          id="vertex-card-number"
          mono
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          placeholder="0000 0000 0000 0000"
          value={cardNumber}
          onChange={(event) => setCardNumber(event.target.value)}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <label htmlFor="vertex-card-expiry" className="text-xs font-medium text-fg-muted">
            Expiry
          </label>
          <Input
            id="vertex-card-expiry"
            mono
            autoComplete="off"
            spellCheck={false}
            placeholder="MM/YY"
            value={expiry}
            onChange={(event) => setExpiry(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="vertex-card-cvc" className="text-xs font-medium text-fg-muted">
            CVC
          </label>
          <Input
            id="vertex-card-cvc"
            mono
            type="password"
            maxLength={3}
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder="•••"
            value={cvc}
            onChange={(event) => setCvc(event.target.value)}
          />
        </div>
      </div>

      <p role={error ? 'alert' : undefined} className="min-h-4 text-xs text-rose-300">
        {error}
      </p>

      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-2xs text-fg-subtle">Test mode · simulated payment — no real charge</span>
        <Button size="sm" variant="primary" onClick={() => void pay()} disabled={busy || !ready}>
          Pay (test mode)
        </Button>
      </div>
    </div>
  );
}
