'use client';

import { useEffect, useState } from 'react';
import type { LLMProviderId } from '@/types/signalspec';
import { OPEN_BYOK_EVENT } from '@/components/landing/LandingHeader';
import { BYOKSettingsModal } from './BYOKSettingsModal';

/**
 * Mount once in the root layout. Claims the cancelable `signalspec:open-byok` window
 * event (via `preventDefault`) so the landing header's inline fallback stays dormant.
 */
export function GlobalModalsHost() {
  const [byokOpen, setByokOpen] = useState(false);
  const [initialProvider, setInitialProvider] = useState<LLMProviderId | undefined>(undefined);

  useEffect(() => {
    const onByok = (event: Event) => {
      event.preventDefault();
      const detail = (event as CustomEvent<{ provider?: LLMProviderId } | undefined>).detail;
      setInitialProvider(detail?.provider);
      setByokOpen(true);
    };
    window.addEventListener(OPEN_BYOK_EVENT, onByok);
    return () => window.removeEventListener(OPEN_BYOK_EVENT, onByok);
  }, []);

  return (
    <BYOKSettingsModal
      open={byokOpen}
      initialProvider={initialProvider}
      onClose={() => {
        setByokOpen(false);
        setInitialProvider(undefined);
      }}
    />
  );
}
