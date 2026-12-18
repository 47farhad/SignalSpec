'use client';

import { useEffect, useState } from 'react';
import { OPEN_BYOK_EVENT } from '@/components/landing/LandingHeader';
import { BYOKSettingsModal } from './BYOKSettingsModal';

/**
 * Mount once in the root layout. Claims the cancelable `signalspec:open-byok` window
 * event (via `preventDefault`) so the landing header's inline fallback stays dormant.
 */
export function GlobalModalsHost() {
  const [byokOpen, setByokOpen] = useState(false);

  useEffect(() => {
    const onByok = (event: Event) => {
      event.preventDefault();
      setByokOpen(true);
    };
    window.addEventListener(OPEN_BYOK_EVENT, onByok);
    return () => window.removeEventListener(OPEN_BYOK_EVENT, onByok);
  }, []);

  return <BYOKSettingsModal open={byokOpen} onClose={() => setByokOpen(false)} />;
}
