// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { BillingPlan, BillingStatus } from '@/types/signalspec';
import { CreditMeter } from '../CreditMeter';

afterEach(cleanup);

const status = (plan: BillingPlan, remaining: number, allowance: number): BillingStatus => ({
  plan,
  signedIn: plan !== 'anon',
  credits: { allowance, used: allowance - remaining, topUp: 0, remaining },
  periodEndsAt: null,
  stripeConfigured: true,
  hasBillingAccount: false,
});

describe('CreditMeter', () => {
  it('renders nothing without status', () => {
    expect(render(<CreditMeter status={null} />).container.firstChild).toBeNull();
  });
  it('own key', () => {
    expect(render(<CreditMeter status={status('free', 3, 3)} usingOwnKey />).container.textContent).toBe('Using your key');
  });
  it('anon/free copy with singular', () => {
    expect(render(<CreditMeter status={status('anon', 1, 1)} />).container.textContent).toBe('1 of 1 free spec left');
    cleanup();
    expect(render(<CreditMeter status={status('free', 2, 3)} />).container.textContent).toBe('2 of 3 free specs left');
  });
  it('pro copy', () => {
    expect(render(<CreditMeter status={status('pro', 86, 100)} />).container.textContent).toBe('86 specs left');
  });
  it('warning dot at zero', () => {
    const { container } = render(<CreditMeter status={status('free', 0, 3)} />);
    expect(container.querySelector('.bg-warning-solid')).not.toBeNull();
  });
});
