'use client';

import { useEffect, useState } from 'react';
import { OPEN_BYOK_EVENT } from '@/components/landing/LandingHeader';
import { OPEN_PRIVATE_REPOS_EVENT } from '@/components/landing/ThreePathOnboarding';
import { BYOKSettingsModal } from './BYOKSettingsModal';
import { PrivateRepoPickerModal } from './PrivateRepoPickerModal';

/**
 * Mount once in the root layout. Claims the cancelable `signalspec:open-*` window
 * events (via `preventDefault`) so Landing's inline fallbacks stay dormant.
 */
export function GlobalModalsHost() {
  const [byokOpen, setByokOpen] = useState(false);
  const [reposOpen, setReposOpen] = useState(false);

  useEffect(() => {
    const claim = (open: () => void) => (event: Event) => {
      event.preventDefault();
      open();
    };
    const onByok = claim(() => setByokOpen(true));
    const onRepos = claim(() => setReposOpen(true));
    window.addEventListener(OPEN_BYOK_EVENT, onByok);
    window.addEventListener(OPEN_PRIVATE_REPOS_EVENT, onRepos);
    return () => {
      window.removeEventListener(OPEN_BYOK_EVENT, onByok);
      window.removeEventListener(OPEN_PRIVATE_REPOS_EVENT, onRepos);
    };
  }, []);

  return (
    <>
      <BYOKSettingsModal open={byokOpen} onClose={() => setByokOpen(false)} />
      <PrivateRepoPickerModal open={reposOpen} onClose={() => setReposOpen(false)} />
    </>
  );
}
