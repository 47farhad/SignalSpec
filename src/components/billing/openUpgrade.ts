import type { PaymentRequiredBody, UpgradeRequestDetail } from '@/types/signalspec';
import { OPEN_UPGRADE_EVENT } from '@/lib/constants';

/** Ask `GlobalModalsHost` to open the UpgradeModal. */
export function openUpgrade(detail: UpgradeRequestDetail): void {
  window.dispatchEvent(new CustomEvent<UpgradeRequestDetail>(OPEN_UPGRADE_EVENT, { detail }));
}

/** Maps a 402 `PaymentRequiredBody` to modal detail; null for any other body. */
export function paymentRequiredDetail(
  body: unknown,
  resume: string,
  stats?: UpgradeRequestDetail['stats'],
): UpgradeRequestDetail | null {
  const { code, feature } = (typeof body === 'object' && body !== null ? body : {}) as Partial<PaymentRequiredBody>;
  if (code === 'CREDITS_EXHAUSTED') return { variant: 'credits', resume, ...(stats ? { stats } : {}) };
  if (code === 'PRO_REQUIRED') return { variant: 'feature', ...(feature ? { feature } : {}), resume, ...(stats ? { stats } : {}) };
  return null;
}
