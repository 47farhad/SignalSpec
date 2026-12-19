// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OPEN_UPGRADE_EVENT } from '@/lib/constants';
import { SAMPLE_FEEDBACK, SAMPLE_REPO_URL } from '@/data/sampleFeedback';
import { AuthErrorNotice } from '../AuthErrorNotice';
import { PricingSection } from '../PricingSection';
import { TryBox } from '../TryBox';

const push = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ value: '' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(search.value),
}));

const FEEDBACK = 'Our admins cannot control who joins the workspace and it is blocking our rollout.';
const fetchMock = vi.fn();

const textarea = () => screen.getByLabelText('Customer feedback');
const repoInput = () => screen.getByLabelText(/GitHub repo/);
const submit = () => screen.getByRole('button', { name: /see what to build|setting up/i });

beforeEach(() => {
  search.value = '';
  push.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TryBox', () => {
  it('keeps the primary button disabled until the feedback is at least 40 characters', () => {
    render(<TryBox />);
    expect(submit()).toBeDisabled();
    fireEvent.change(textarea(), { target: { value: 'x'.repeat(39) } });
    expect(submit()).toBeDisabled();
    fireEvent.change(textarea(), { target: { value: 'x'.repeat(40) } });
    expect(submit()).toBeEnabled();
  });

  it('flags a non-public-repo URL on blur and does not submit', () => {
    render(<TryBox />);
    fireEvent.change(textarea(), { target: { value: FEEDBACK } });
    fireEvent.change(repoInput(), { target: { value: 'https://gitlab.com/a/b' } });
    fireEvent.blur(repoInput());
    expect(screen.getByRole('alert')).toHaveTextContent('Use a public repo like https://github.com/owner/repo');
    fireEvent.click(submit());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses more than 150 KB', () => {
    render(<TryBox />);
    fireEvent.change(textarea(), { target: { value: 'a'.repeat(150 * 1024 + 1) } });
    expect(screen.getByRole('alert')).toHaveTextContent('That’s more than 150 KB. Paste a smaller batch.');
    expect(submit()).toBeDisabled();
  });

  it('prefills the sample feedback and repo, announces it, focuses the button and does not submit', () => {
    render(<TryBox />);
    fireEvent.click(screen.getByRole('button', { name: 'Try with sample feedback' }));
    expect(textarea()).toHaveValue(SAMPLE_FEEDBACK);
    expect(repoInput()).toHaveValue(SAMPLE_REPO_URL);
    expect(screen.getByRole('status')).toHaveTextContent('Sample loaded: 10 messages from Dub customers.');
    expect(submit()).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('links to the demo project', () => {
    render(<TryBox />);
    expect(screen.getByRole('link', { name: 'Explore a demo project' })).toHaveAttribute('href', '/projects/demo-dub?entry=demo');
  });

  it('posts /api/try and opens the new project on 201', async () => {
    fetchMock.mockResolvedValue(Response.json({ projectId: 'p1', repo: null, pendingCount: 3 }, { status: 201 }));
    render(<TryBox />);
    fireEvent.change(textarea(), { target: { value: FEEDBACK } });
    fireEvent.change(repoInput(), { target: { value: 'https://github.com/dubinc/dub' } });
    fireEvent.click(submit());
    expect(submit()).toHaveTextContent('Setting up…');

    await waitFor(() => expect(push).toHaveBeenCalledWith('/projects/p1?entry=try'));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/try');
    expect(JSON.parse(String(init.body))).toEqual({ rawText: FEEDBACK, repoUrl: 'https://github.com/dubinc/dub' });
  });

  it('opens the upgrade modal on 402', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'Free includes one project.', code: 'PRO_REQUIRED', feature: 'projects' }, { status: 402 }));
    const seen = vi.fn();
    window.addEventListener(OPEN_UPGRADE_EVENT, seen);
    render(<TryBox />);
    fireEvent.change(textarea(), { target: { value: FEEDBACK } });
    fireEvent.click(submit());

    await waitFor(() => expect(seen).toHaveBeenCalled());
    window.removeEventListener(OPEN_UPGRADE_EVENT, seen);
    expect((seen.mock.calls[0][0] as CustomEvent).detail).toEqual({ variant: 'feature', feature: 'projects', resume: '/' });
    expect(push).not.toHaveBeenCalled();
    expect(submit()).toBeEnabled();
  });

  it('shows the server error, or a generic one, in an alert', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'No usable feedback found.' }, { status: 400 }));
    render(<TryBox />);
    fireEvent.change(textarea(), { target: { value: FEEDBACK } });
    fireEvent.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('No usable feedback found.');

    fetchMock.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.'));
  });
});

describe('PricingSection', () => {
  it('shows both plans, the top-up price and the test-card line', () => {
    render(<PricingSection />);
    expect(screen.getByText('$29/mo')).toBeInTheDocument();
    expect(screen.getByText('$0')).toBeInTheDocument();
    expect(screen.getByText('Most teams')).toBeInTheDocument();
    expect(screen.getByText('100 specs a month')).toBeInTheDocument();
    expect(screen.getByText('$10')).toBeInTheDocument();
    expect(screen.getByText(/Payments run in Stripe test mode/)).toHaveTextContent('use card 4242 4242 4242 4242.');
    expect(screen.getByText(/Bring your own Anthropic, OpenAI or Gemini key: unlimited and free on every plan\./)).toBeInTheDocument();
  });

  it('routes Start free to the try box and Go Pro to checkout', () => {
    render(<PricingSection />);
    expect(screen.getByRole('link', { name: 'Start free' })).toHaveAttribute('href', '#try');
    expect(screen.getByRole('link', { name: 'Go Pro' })).toHaveAttribute('href', '/billing/checkout?kind=pro&resume=%2Fprojects');
  });
});

describe('AuthErrorNotice', () => {
  it('shows the sign-in banner only when the callback redirects with auth_error', () => {
    const { container, rerender } = render(<AuthErrorNotice />);
    expect(container).toBeEmptyDOMElement();

    search.value = 'auth_error=access_denied';
    rerender(<AuthErrorNotice />);
    expect(screen.getByRole('alert')).toHaveTextContent('GitHub sign-in didn’t complete. Try again.');
  });
});
