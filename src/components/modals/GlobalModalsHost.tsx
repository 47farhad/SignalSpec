'use client';

import { useEffect, useState } from 'react';
import type { LLMProviderId, UpgradeRequestDetail } from '@/types/signalspec';
import { OPEN_UPGRADE_EVENT } from '@/lib/constants';
import { OPEN_BYOK_EVENT } from '@/components/landing/LandingHeader';
import { UpgradeModal } from '@/components/billing/UpgradeModal';
import { BYOKSettingsModal } from './BYOKSettingsModal';

/**
 * Mount once in the root layout. Claims the cancelable `signalspec:open-byok` window
 * event (via `preventDefault`) so the landing header's inline fallback stays dormant,
 * and renders the `UpgradeModal` for `signalspec:open-upgrade`.
 */
export function GlobalModalsHost() {
  const [byokOpen, setByokOpen] = useState(false);
  const [initialProvider, setInitialProvider] = useState<LLMProviderId | undefined>(undefined);
  const [upgrade, setUpgrade] = useState<UpgradeRequestDetail | null>(null);

  useEffect(() => {
    const onByok = (event: Event) => {
      event.preventDefault();
      const detail = (event as CustomEvent<{ provider?: LLMProviderId } | undefined>).detail;
      setInitialProvider(detail?.provider);
      setByokOpen(true);
    };
    const onUpgrade = (event: Event) => setUpgrade((event as CustomEvent<UpgradeRequestDetail>).detail);
    window.addEventListener(OPEN_BYOK_EVENT, onByok);
    window.addEventListener(OPEN_UPGRADE_EVENT, onUpgrade);
    return () => {
      window.removeEventListener(OPEN_BYOK_EVENT, onByok);
      window.removeEventListener(OPEN_UPGRADE_EVENT, onUpgrade);
    };
  }, []);

  return (
    <>
      <BYOKSettingsModal
        open={byokOpen}
        initialProvider={initialProvider}
        onClose={() => {
          setByokOpen(false);
          setInitialProvider(undefined);
        }}
      />
      <UpgradeModal detail={upgrade} onClose={() => setUpgrade(null)} />
    </>
  );
}
