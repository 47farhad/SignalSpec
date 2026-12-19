// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BillingStatus, UpgradeRequestDetail } from '@/types/signalspec';
import { OPEN_BYOK_EVENT } from '@/hooks/useBYOKKeys';
import { BillingSettings } from '../BillingSettings';
import { UpgradeModal } from '../UpgradeModal';
import BillingReturnPage from '@/app/billing/return/page';
import CheckoutPage from '@/app/billing/checkout/page';

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { query: '', replace, router: { replace } };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}));

const RENEWS = Date.UTC(2027, 0, 19);
const STATS = { issues: 4, quotes: 10 };
const RESUME = '/projects/p1?resume=solve';

const billing = (over: Partial<BillingStatus> = {}): BillingStatus => ({
  plan: 'free',
  signedIn: true,
  credits: { allowance: 3, used: 3, topUp: 0, remaining: 0 },
  periodEndsAt: RENEWS,
  stripeConfigured: true,
  hasBillingAccount: false,
  ...over,
});
const anon = billing({ plan: 'anon', signedIn: false, credits: { allowance: 1, used: 1, topUp: 0, remaining: 0 }, periodEndsAt: null });
const pro = billing({ plan: 'pro', credits: { allowance: 100, used: 14, topUp: 50, remaining: 136 }, hasBillingAccount: true });

const fetchMock = vi.fn();
const respond = (status: BillingStatus, extra?: (url: string) => Response | undefined) =>
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    return extra?.(url) ?? (url === '/api/billing/status' ? Response.json(status) : new Response('{}', { status: 404 }));
  });
const assign = vi.fn();

beforeEach(() => {
  nav.query = '';
  nav.replace.mockReset();
  assign.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { pathname: '/billing/checkout', search: '?kind=pro', assign });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openModal(detail: UpgradeRequestDetail, onClose = vi.fn()) {
  render(<UpgradeModal detail={detail} onClose={onClose} />);
  return { onClose };
}

describe('UpgradeModal', () => {
  it('renders nothing without a request', () => {
    render(<UpgradeModal detail={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('anon · credits: quotes the numbers, offers sign-in + Pro, and links with the resume path', async () => {
    respond(anon);
    await openModal({ variant: 'credits', resume: RESUME, stats: STATS });
    const dialog = await screen.findByRole('dialog', { name: 'That was your free spec.' });
    expect(dialog).toHaveTextContent(
      'You have 4 issues from 10 quotes. Sign in free for 2 more specs this month, or go Pro for 100 a month and keep this list current every 15 minutes.',
    );
    const enc = encodeURIComponent(RESUME);
    expect(within(dialog).getByRole('link', { name: 'Sign in and go Pro — $29/mo' })).toHaveAttribute('href', `/billing/checkout?kind=pro&resume=${enc}`);
    expect(within(dialog).getByRole('link', { name: 'Sign in for 2 more free specs' })).toHaveAttribute('href', `/api/auth/github/login?returnTo=${enc}`);
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '100 specs a month',
      'Private repos and unlimited projects',
      'Watches your feedback every 15 min',
      'One-click GitHub issue and Claude Code',
    ]);
    expect(dialog).toHaveTextContent('Stripe test mode · card 4242 4242 4242 4242 · no real charge. Your own API key is always free.');
  });

  it('free · credits: shows the reset date and sends "Use my own API key" to the key modal', async () => {
    respond(billing());
    const { onClose } = await openModal({ variant: 'credits', resume: RESUME, stats: STATS });
    const dialog = await screen.findByRole('dialog', { name: 'You’ve used your 3 free specs this month.' });
    expect(dialog).toHaveTextContent(
      'You still have 4 issues from 10 quotes to work through. Pro gives you 100 specs a month and keeps this list current every 15 minutes. Free specs reset on Jan 19.',
    );
    expect(within(dialog).getByRole('link', { name: 'Upgrade to Pro — $29/mo' })).toHaveAttribute('href', expect.stringContaining('kind=pro'));

    const byok = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener(OPEN_BYOK_EVENT, byok);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use my own API key' }));
    window.removeEventListener(OPEN_BYOK_EVENT, byok);
    expect(onClose).toHaveBeenCalled();
    expect(byok).toHaveBeenCalledTimes(1);
  });

  it('pro · credits: offers a top-up pack and no feature checklist', async () => {
    respond(billing({ plan: 'pro', credits: { allowance: 100, used: 100, topUp: 0, remaining: 0 } }));
    await openModal({ variant: 'credits', resume: RESUME });
    const dialog = await screen.findByRole('dialog', { name: 'You’ve used this month’s 100 specs.' });
    expect(dialog).toHaveTextContent('Add 50 more now, or use your own API key — it’s always free. Your specs reset on Jan 19.');
    expect(within(dialog).getByRole('link', { name: 'Buy 50 specs — $10' })).toHaveAttribute('href', expect.stringContaining('kind=topup'));
    expect(within(dialog).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('drops the sentence that quotes numbers when stats are absent', async () => {
    respond(billing());
    await openModal({ variant: 'credits', resume: RESUME });
    const dialog = await screen.findByRole('dialog', { name: /3 free specs/ });
    expect(dialog).not.toHaveTextContent('You still have');
    expect(dialog).toHaveTextContent('Pro gives you 100 specs a month');
  });

  it.each([
    ['background', 'Keep this list current.', 'You have 4 issues from 10 quotes. Pro re-checks new feedback every 15 minutes and tells you what changed since your last visit.'],
    ['private_repos', 'Private repos are a Pro feature.', 'Connect private GitHub repos so every spec names the real files it touches. Access is read-only and source code is never stored.'],
    ['projects', 'Free includes one project.', 'Pro gives you unlimited projects, each with up to 5 repos.'],
    ['handoff', 'Ship in one click with Pro.', 'Pro opens a ready-to-go GitHub issue or copies the Claude Code command for you. Copying the spec stays free.'],
  ] as const)('feature · %s (free): title, body, Upgrade + Not now', async (feature, title, body) => {
    respond(billing());
    const { onClose } = await openModal({ variant: 'feature', feature, resume: '/', stats: STATS });
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(dialog).toHaveTextContent(body);
    expect(within(dialog).getByRole('link', { name: 'Upgrade to Pro — $29/mo' })).toHaveAttribute('href', '/billing/checkout?kind=pro&resume=%2F');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('feature (anon): the primary reads "Sign in and go Pro"', async () => {
    respond(anon);
    await openModal({ variant: 'feature', feature: 'handoff', resume: '/' });
    expect(await screen.findByRole('link', { name: 'Sign in and go Pro — $29/mo' })).toBeInTheDocument();
  });

  it('disables the primary and explains when Stripe is not configured', async () => {
    respond(billing({ stripeConfigured: false }));
    await openModal({ variant: 'credits', resume: RESUME });
    const dialog = await screen.findByRole('dialog', { name: /3 free specs/ });
    expect(within(dialog).getByRole('button', { name: 'Upgrade to Pro — $29/mo' })).toBeDisabled();
    expect(within(dialog).queryByRole('link', { name: /Upgrade to Pro/ })).toBeNull();
    expect(dialog).toHaveTextContent('Billing isn’t set up on this server.');
  });

  it('sanitises an unsafe resume path before building links', async () => {
    respond(billing());
    await openModal({ variant: 'feature', feature: 'projects', resume: '//evil.example' });
    const link = await screen.findByRole('link', { name: 'Upgrade to Pro — $29/mo' });
    expect(link).toHaveAttribute('href', '/billing/checkout?kind=pro&resume=%2Fprojects');
  });
});

describe('BillingSettings', () => {
  it('free: shows credits with the reset date and the upgrade button', async () => {
    respond(billing({ credits: { allowance: 3, used: 1, topUp: 0, remaining: 2 } }));
    render(<BillingSettings />);
    expect(await screen.findByText('Free')).toBeInTheDocument();
    expect(screen.getByText(/free specs left/)).toHaveTextContent('2 of 3 free specs left · resets Jan 19');
    expect(screen.getByRole('link', { name: 'Upgrade to Pro — $29/mo' })).toHaveAttribute('href', '/billing/checkout?kind=pro&resume=%2Fsettings');
    expect(screen.queryByRole('button', { name: /Manage subscription/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open key settings' })).toBeInTheDocument();
  });

  it('pro: shows renewal, allowance left, extra specs, top-up and portal', async () => {
    respond(pro);
    render(<BillingSettings />);
    expect(await screen.findByText(/^Pro ·/)).toHaveTextContent('Pro · $29/mo');
    expect(screen.getByText(/^Renews/)).toHaveTextContent('Renews Jan 19');
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === '86 of 100 left · +50 extra')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buy 50 specs — $10' })).toHaveAttribute('href', '/billing/checkout?kind=topup&resume=%2Fsettings');

    respond(pro, (url) => (url === '/api/billing/portal' ? Response.json({ url: 'https://billing.stripe.test/p/1' }) : undefined));
    fireEvent.click(screen.getByRole('button', { name: /Manage subscription/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://billing.stripe.test/p/1'));
  });

  it('pro: shows an inline note when the portal is unavailable', async () => {
    respond(pro, (url) => (url === '/api/billing/portal' ? Response.json({ code: 'PORTAL_UNAVAILABLE' }, { status: 503 }) : undefined));
    render(<BillingSettings />);
    fireEvent.click(await screen.findByRole('button', { name: /Manage subscription/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Subscription management isn’t available right now.');
    expect(assign).not.toHaveBeenCalled();
  });

  it('anon: asks to sign in and still offers key settings', async () => {
    respond(anon);
    render(<BillingSettings />);
    expect(await screen.findByText('You’re not signed in.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute('href', '/api/auth/github/login?returnTo=/settings');
    expect(screen.getByRole('button', { name: 'Open key settings' })).toBeInTheDocument();
  });

  it('disables upgrades when Stripe is not configured', async () => {
    respond(billing({ stripeConfigured: false }));
    render(<BillingSettings />);
    expect(await screen.findByRole('button', { name: 'Upgrade to Pro — $29/mo' })).toBeDisabled();
    expect(screen.getByText('Billing isn’t set up on this server.')).toBeInTheDocument();
  });

  it('shows the unlocked banner and opens the key modal', async () => {
    nav.query = 'unlocked=pro';
    respond(pro);
    render(<BillingSettings />);
    expect(await screen.findByText('Welcome to Pro.')).toBeInTheDocument();
    const byok = vi.fn();
    window.addEventListener(OPEN_BYOK_EVENT, byok);
    fireEvent.click(screen.getByRole('button', { name: 'Open key settings' }));
    window.removeEventListener(OPEN_BYOK_EVENT, byok);
    expect(byok).toHaveBeenCalledTimes(1);
  });
});

describe('/billing/return', () => {
  const confirm = (res: () => Response) => fetchMock.mockImplementation(async () => res());

  it('confirms the session, shows the result, then replaces the route with unlocked=pro', async () => {
    nav.query = `session_id=cs_test_abc&resume=${encodeURIComponent('/projects/p1')}`;
    confirm(() => Response.json({ fulfilled: 'pro', status: pro }));
    render(<BillingReturnPage />);
    expect(screen.getByText('Confirming your payment…')).toBeInTheDocument();
    expect(await screen.findByText('You’re on Pro')).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/billing/confirm');
    expect(JSON.parse(String(init.body))).toEqual({ sessionId: 'cs_test_abc' });
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/projects/p1?unlocked=pro'), { timeout: 3000 });
  });

  it('appends with & when the resume path already has a query, and maps top-ups to unlocked=credits', async () => {
    nav.query = `session_id=cs_test_abc&resume=${encodeURIComponent(RESUME)}`;
    confirm(() => Response.json({ fulfilled: 'topup', status: pro }));
    render(<BillingReturnPage />);
    expect(await screen.findByText('50 specs added')).toBeInTheDocument();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`${RESUME}&unlocked=credits`), { timeout: 3000 });
  });

  it('409: says the payment has not gone through and re-checks on demand', async () => {
    nav.query = 'session_id=cs_test_abc';
    confirm(() => Response.json({ code: 'CHECKOUT_INCOMPLETE' }, { status: 409 }));
    render(<BillingReturnPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('other errors show the message and a way back', async () => {
    nav.query = 'session_id=cs_test_abc&resume=%2Fsettings';
    confirm(() => Response.json({ error: 'That checkout belongs to another account.' }, { status: 403 }));
    render(<BillingReturnPage />);
    expect(await screen.findByText('That checkout belongs to another account.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to SignalSpec' })).toHaveAttribute('href', '/settings');
  });
});

describe('/billing/checkout', () => {
  const checkout = (res: () => Response) => fetchMock.mockImplementation(async () => res());

  it('creates the session and sends the browser to Stripe', async () => {
    nav.query = 'kind=topup&resume=%2Fsettings';
    checkout(() => Response.json({ url: 'https://checkout.stripe.test/c/1' }));
    render(<CheckoutPage />);
    expect(screen.getByText('Taking you to secure checkout…')).toBeInTheDocument();
    expect(screen.getByText('4242 4242 4242 4242')).toBeInTheDocument();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.test/c/1'));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/billing/checkout');
    expect(JSON.parse(String(init.body))).toEqual({ kind: 'topup', resume: '/settings' });
  });

  it('401: signs in with GitHub and returns to this page', async () => {
    nav.query = 'kind=pro';
    checkout(() => Response.json({ code: 'GITHUB_AUTH_REQUIRED' }, { status: 401 }));
    render(<CheckoutPage />);
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(`/api/auth/github/login?returnTo=${encodeURIComponent('/billing/checkout?kind=pro')}`),
    );
  });

  it('409 ALREADY_PRO: goes back to where the user was', async () => {
    nav.query = 'kind=pro&resume=%2Fprojects%2Fp1';
    checkout(() => Response.json({ code: 'ALREADY_PRO' }, { status: 409 }));
    render(<CheckoutPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/projects/p1'));
  });

  it('503: says billing is not set up and offers Back', async () => {
    nav.query = 'kind=pro&resume=%2Fprojects';
    checkout(() => Response.json({ code: 'BILLING_NOT_CONFIGURED' }, { status: 503 }));
    render(<CheckoutPage />);
    expect(await screen.findByText('Billing isn’t set up on this server yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/projects');
  });

  it('other failures can be retried', async () => {
    nav.query = 'kind=pro';
    checkout(() => Response.json({ code: 'STRIPE_ERROR' }, { status: 502 }));
    render(<CheckoutPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Checkout couldn’t start. Try again.')).toBeInTheDocument();
  });
});
