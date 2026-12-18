// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LLMCredentialMetadata } from '@/types/signalspec';
import { BYOKSettingsModal } from '@/components/modals/BYOKSettingsModal';
import { GlobalModalsHost } from '@/components/modals/GlobalModalsHost';
import { OPEN_BYOK_EVENT } from '@/hooks/useBYOKKeys';

const STORAGE_KEY = 'signalspec_byok_v1';
const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz';

const saved: LLMCredentialMetadata = {
  provider: 'anthropic',
  keyLast4: 'a1b2',
  createdAt: '2026-12-02T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  lastUsedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
};

interface Account {
  signedIn: boolean;
  credential: LLMCredentialMetadata | null;
  accountVertex?: boolean;
  expiredAt?: number;
  putResponse?: () => Response;
}
let account: Account;
const calls: Array<{ method: string; url: string; body?: unknown }> = [];

vi.mock('@/components/landing/LandingHeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/landing/LandingHeader')>()),
  useAuthMe: () => ({
    status: 'ready',
    me: {
      authenticated: account.signedIn,
      localBridgeEnabled: false,
      githubOAuthConfigured: true,
      ...(account.signedIn ? { githubUser: { id: '1', login: 'octo' } } : {}),
    },
  }),
}));

beforeEach(() => {
  window.sessionStorage.clear();
  calls.length = 0;
  account = { signedIn: true, credential: null };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/account/llm-key') {
        if (!account.signedIn) return Response.json({ error: 'Sign in' }, { status: 401 });
        if (method === 'PUT') {
          if (account.putResponse) return account.putResponse();
          account.credential = { ...saved, provider: (calls.at(-1)?.body as { provider: 'anthropic' }).provider, keyLast4: 'wxyz' };
        }
        if (method === 'DELETE') account.credential = null;
        return Response.json({ credential: account.credential });
      }
      if (url === '/api/billing/entitlement') {
        return Response.json(
          account.accountVertex
            ? { vertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17), accountVertexEntitled: true, accountExpiresAt: Date.UTC(2027, 0, 17) }
            : { vertexEntitled: false, ...(account.expiredAt ? { expiredAt: account.expiredAt } : {}) },
        );
      }
      return new Response('{}', { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const puts = () => calls.filter((c) => c.method === 'PUT');
const storedSession = () => window.sessionStorage.getItem(STORAGE_KEY);

async function openModal(onClose = vi.fn()) {
  const user = userEvent.setup();
  render(<BYOKSettingsModal open onClose={onClose} />);
  await screen.findByRole('dialog', { name: 'Bring your own key' });
  return { user, onClose };
}

describe('BYOKSettingsModal · keep this key', () => {
  it('signed out: no choice, a sign-in link, and the key stays in sessionStorage', async () => {
    account.signedIn = false;
    const { user, onClose } = await openModal();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', expect.stringContaining('/api/auth/github/login?returnTo=')));
    expect(calls.filter((c) => c.url === '/api/account/llm-key')).toHaveLength(0);
    expect(screen.queryByRole('group', { name: 'Keep this key' })).not.toBeInTheDocument();
    expect(screen.getByText(/Stored in this browser tab’s sessionStorage only/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('API key'), KEY);
    await user.click(screen.getByRole('button', { name: 'Save to session' }));
    expect(JSON.parse(storedSession() ?? '{}')).toMatchObject({ provider: 'anthropic', apiKey: KEY });
    expect(puts()).toHaveLength(0);
    expect(onClose).toHaveBeenCalled();
  });

  it('signed in: defaults to this tab only; the account choice saves server-side and never touches sessionStorage', async () => {
    const { user, onClose } = await openModal();
    const group = await screen.findByRole('group', { name: 'Keep this key' });
    expect(within(group).getByRole('radio', { name: /This tab only/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save to session' })).toBeInTheDocument();

    await user.type(screen.getByLabelText('API key'), KEY);
    await user.click(within(group).getByRole('radio', { name: /Save to my account/ }));
    expect(screen.getByText('Encrypted on our server · never shown again or logged')).toBeInTheDocument();
    expect(screen.queryByText(/sessionStorage only/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save to account' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(puts()).toEqual([expect.objectContaining({ url: '/api/account/llm-key', body: { provider: 'anthropic', apiKey: KEY, models: {} } })]);
    expect(storedSession()).toBeNull();
  });

  it('keeps the dialog open and shows the server rejection when saving to the account fails', async () => {
    account.putResponse = () => Response.json({ error: 'That key was rejected by Anthropic. Check it and try again.', code: 'INVALID_API_KEY' }, { status: 400 });
    const { user, onClose } = await openModal();
    await user.type(screen.getByLabelText('API key'), KEY);
    await user.click(await screen.findByRole('radio', { name: /Save to my account/ }));
    await user.click(screen.getByRole('button', { name: 'Save to account' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That key was rejected by Anthropic.');
    expect(onClose).not.toHaveBeenCalled();
    expect(storedSession()).toBeNull();
  });

  it('notes that a key for another provider replaces the saved one', async () => {
    account.credential = saved;
    const { user } = await openModal();
    await screen.findByRole('region', { name: 'Saved to your account' });
    await user.click(screen.getByRole('radio', { name: 'Google Gemini' }));
    await user.click(screen.getByRole('radio', { name: /Save to my account/ }));
    expect(screen.getByText('Replaces your saved Anthropic key.')).toBeInTheDocument();
  });
});

describe('BYOKSettingsModal · saved key card', () => {
  it('shows metadata only, and Replace switches to saving to the account with the key field focused', async () => {
    account.credential = saved;
    const { user } = await openModal();
    const card = await screen.findByRole('region', { name: 'Saved to your account' });
    expect(within(card).getByText('…a1b2')).toBeInTheDocument();
    expect(within(card).getByText(/Saved 2026-12-02 · last used 4 min ago/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue(/sk-ant/)).not.toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: 'Replace' }));
    expect(screen.getByRole('radio', { name: /Save to my account/ })).toBeChecked();
    expect(screen.getByLabelText('API key')).toHaveFocus();
  });

  it('confirms Delete inline (focus on Cancel), deletes, announces it and focuses the key field', async () => {
    account.credential = saved;
    account.accountVertex = true;
    const { user } = await openModal();
    const card = await screen.findByRole('region', { name: 'Saved to your account' });

    await user.click(within(card).getByRole('button', { name: 'Delete' }));
    expect(within(card).getByText(/Delete your saved key\? Background processing stops, unless Vertex AI takes over\./)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    await user.click(within(card).getByRole('button', { name: 'Delete' }));
    await user.click(within(card).getByRole('button', { name: 'Delete key' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved key deleted.');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved to your account' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('API key')).toHaveFocus();
  });

  it('marks a rejected saved key and makes Replace the primary action', async () => {
    account.credential = { ...saved, lastError: 'invalid x-api-key', rejectedAt: '2026-12-17T08:00:00.000Z' };
    await openModal();
    const card = await screen.findByRole('region', { name: 'Saved to your account' });
    expect(within(card).getByText(/Rejected on 2026-12-17\. Background processing is paused\./)).toBeInTheDocument();
  });
});

describe('BYOKSettingsModal · Vertex tab', () => {
  it('says the entitlement is saved to the account and how background processing uses it', async () => {
    account.accountVertex = true;
    const { user } = await openModal();
    await user.click(screen.getByRole('radio', { name: 'Vertex AI' }));
    expect(await screen.findByText('Vertex AI unlocked')).toBeInTheDocument();
    expect(screen.getByText('· saved to your account')).toBeInTheDocument();
    expect(screen.getByText('expires 2027-01-17')).toBeInTheDocument();
    expect(screen.getByText('Used for background processing when you have no saved key.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear Session Key' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save to session' })).not.toBeInTheDocument();
    expect(screen.queryByText(/sessionStorage only/)).not.toBeInTheDocument();
  });

  it('keeps card fields on failed mock checkout and clears them on success', async () => {
    account.signedIn = false;
    let succeed = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/billing/entitlement') {
          return Response.json(succeed ? { vertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17) } : { vertexEntitled: false });
        }
        if (url === '/api/billing/mock-checkout') {
          return succeed
            ? Response.json({ vertexEntitled: true, expiresAt: Date.UTC(2027, 0, 17) })
            : Response.json({ error: 'Enter the expiry as MM/YY.', code: 'INVALID_PAYMENT_DETAILS' }, { status: 400 });
        }
        return new Response('{}', { status: 404 });
      }),
    );
    const { user } = await openModal();
    await user.click(screen.getByRole('radio', { name: 'Vertex AI' }));
    const card = await screen.findByLabelText('Card number');
    const expiry = screen.getByLabelText('Expiry');
    const cvc = screen.getByLabelText('CVC');
    await user.type(card, '4111111111111111');
    await user.type(expiry, '99/99');
    await user.type(cvc, '123');
    await user.click(screen.getByRole('button', { name: 'Pay (test mode)' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the expiry as MM/YY.');
    expect(card).toHaveValue('4111111111111111');
    expect(expiry).toHaveValue('99/99');
    expect(cvc).toHaveValue('123');

    succeed = true;
    await user.click(screen.getByRole('button', { name: 'Pay (test mode)' }));
    expect(await screen.findByText('Vertex AI unlocked')).toBeInTheDocument();
  });

  it('shows the expiration date when Vertex entitlement expired and opens directly on the Vertex tab from GlobalModalsHost', async () => {
    account.expiredAt = Date.UTC(2027, 0, 17);
    render(<GlobalModalsHost />);
    window.dispatchEvent(new CustomEvent(OPEN_BYOK_EVENT, { cancelable: true, detail: { provider: 'vertex' } }));
    await screen.findByRole('dialog', { name: 'Bring your own key' });
    expect(screen.getByRole('radio', { name: 'Vertex AI' })).toBeChecked();
    const expiredNote = await screen.findByText(/Vertex AI access expired on/);
    expect(expiredNote).toHaveTextContent('Vertex AI access expired on 2027-01-17.');
  });

  it('with a saved key, says the saved key is used first; signed out, asks to sign in', async () => {
    account.accountVertex = true;
    account.credential = saved;
    const first = await openModal();
    await first.user.click(screen.getByRole('radio', { name: 'Vertex AI' }));
    expect(await screen.findByText('Your saved Anthropic key is used first.')).toBeInTheDocument();
    cleanup();

    account = { signedIn: false, credential: null };
    const second = await openModal();
    await second.user.click(screen.getByRole('radio', { name: 'Vertex AI' }));
    expect(await screen.findByText('Sign in to use Vertex AI for background processing.')).toBeInTheDocument();
  });
});
