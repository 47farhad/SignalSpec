'use client';

import { useState, type KeyboardEvent } from 'react';
import { FlaskConical } from 'lucide-react';
import type { SavedLLMProviderId } from '@/types/signalspec';
import { DEFAULT_PROVIDER_MODELS } from '@/lib/constants';
import { Badge, Button, Input } from '@/components/ui';
import type { UseVertexEntitlementResult } from '@/hooks/useVertexEntitlement';

export interface MockCheckoutPanelProps {
  entitlement: UseVertexEntitlementResult;
  /** Signed in: the entitlement is saved to the account and can power background processing. */
  signedIn?: boolean;
  /** Provider of the saved account key, if any (it is used before Vertex AI). */
  savedKeyProvider?: SavedLLMProviderId | null;
}

/** Test-mode checkout for the paid Vertex AI option. Card fields live only in this component's state. */
export function MockCheckoutPanel({ entitlement, signedIn = false, savedKeyProvider = null }: MockCheckoutPanelProps) {
  const [cardNumber, setCardNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (entitlement.status === 'entitled') {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="success" dot>
            Vertex AI unlocked
          </Badge>
          {entitlement.expiresAt && (
            <span className="font-mono text-meta tabular-nums text-fg-subtle">
              expires {new Date(entitlement.expiresAt).toISOString().slice(0, 10)}
            </span>
          )}
          {entitlement.accountEntitled && <span className="text-meta text-fg-subtle">· saved to your account</span>}
        </div>
        {signedIn ? (
          <p className="text-meta text-fg-subtle">
            {savedKeyProvider
              ? `Your saved ${DEFAULT_PROVIDER_MODELS[savedKeyProvider].label} key is used first.`
              : 'Used for background processing when you have no saved key.'}
          </p>
        ) : (
          <p className="text-meta text-fg-subtle">Sign in to use Vertex AI for background processing.</p>
        )}
      </div>
    );
  }

  async function pay() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await entitlement.checkout({ cardNumber, expiry, cvc });
    if (result.ok) {
      setCardNumber('');
      setExpiry('');
      setCvc('');
    } else {
      setError(result.error);
    }
    setBusy(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void pay();
  }

  const ready = cardNumber.trim() && expiry.trim() && cvc.trim();

  return (
    <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
      <div role="note" className="flex gap-2.5 rounded-xl bg-warning-bg p-3">
        <FlaskConical className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <p className="text-meta text-fg-muted">
          <span className="font-mono font-medium text-warning">TEST MODE</span> · simulated payment — no real charge,
          no card data stored. Vertex AI is a paid option; unlock it to use it.
        </p>
      </div>

      {entitlement.expiredAt && (
        <p className="rounded-xl bg-warning-bg px-3 py-2 text-meta text-warning">
          Vertex AI access expired on{' '}
          <span className="font-mono tabular-nums">{new Date(entitlement.expiredAt).toISOString().slice(0, 10)}</span>.
        </p>
      )}

      <div className="flex flex-col gap-2">
        <label htmlFor="vertex-card-number" className="text-meta font-medium text-fg">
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
          <label htmlFor="vertex-card-expiry" className="text-meta font-medium text-fg">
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
          <label htmlFor="vertex-card-cvc" className="text-meta font-medium text-fg">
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

      <p role={error ? 'alert' : undefined} className="min-h-4 text-meta text-danger">
        {error}
      </p>
      {!signedIn && <p className="text-meta text-fg-subtle">Sign in to use Vertex AI for background processing.</p>}

      <div className="flex items-center justify-between gap-3">
        <span className="text-meta text-fg-subtle">Test mode · simulated payment — no real charge</span>
        <Button size="sm" variant="primary" onClick={() => void pay()} disabled={busy || !ready}>
          Pay (test mode)
        </Button>
      </div>
    </div>
  );
}
