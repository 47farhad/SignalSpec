// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AuthMeResponse } from '@/types/signalspec';
import { HeroActions } from '../HeroActions';

const state = vi.hoisted(() => ({ me: null as unknown, query: '' }));

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(state.query) }));
vi.mock('../LandingHeader', () => ({
  useAuthMe: () => (state.me ? { status: 'ready', me: state.me } : { status: 'loading' }),
}));

const ME: AuthMeResponse = { authenticated: false, localBridgeEnabled: false, githubOAuthConfigured: true };

function mount(me: Partial<AuthMeResponse> | null, query = '') {
  state.me = me && { ...ME, ...me };
  state.query = query;
  render(<HeroActions />);
}

afterEach(() => {
  cleanup();
  state.me = null;
  state.query = '';
});

describe('HeroActions', () => {
  it('offers GitHub sign-in that returns to /projects, next to the demo project', () => {
    mount({});
    expect(screen.getByRole('link', { name: /sign in with github/i })).toHaveAttribute('href', '/api/auth/github/login?returnTo=/projects');
    expect(screen.getByRole('link', { name: /explore the demo project/i })).toHaveAttribute('href', '/projects/demo-dub?entry=demo');
  });

  it('links signed-in users to their projects', () => {
    mount({ authenticated: true, githubUser: { id: '1', login: 'octo' } });
    expect(screen.getByRole('link', { name: /open your projects/i })).toHaveAttribute('href', '/projects');
    expect(screen.queryByRole('link', { name: /sign in with github/i })).toBeNull();
  });

  it('disables sign-in when OAuth is not configured and keeps the demo usable', () => {
    mount({ githubOAuthConfigured: false });
    expect(screen.queryByRole('link', { name: /sign in with github/i })).toBeNull();
    expect(screen.getByText(/sign in with github/i).closest('[aria-disabled="true"]')).not.toBeNull();
    expect(screen.getByText(/isn’t configured on this server/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /explore the demo project/i })).toBeInTheDocument();
  });

  it('shows an alert when GitHub sign-in failed', () => {
    mount({}, 'authError=access_denied');
    expect(screen.getByRole('alert')).toHaveTextContent(/sign-in didn’t complete/i);
  });
});
