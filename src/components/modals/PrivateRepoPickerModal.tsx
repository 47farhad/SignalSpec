'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, Github, Lock, LoaderCircle, Search } from 'lucide-react';
import type { AuthMeResponse, CreateWorkspaceRequest, PrivateRepoSummary } from '@/types/signalspec';
import { Badge, Button, ModalShell, MonoText, buttonClasses, cn } from '@/components/ui';

const GITHUB_APP_SLUG = process.env.NEXT_PUBLIC_GITHUB_APP_SLUG || 'signalspec';
const MANAGE_REPOS_URL = `https://github.com/apps/${GITHUB_APP_SLUG}/installations/new`;

export interface PrivateRepoPickerModalProps {
  open: boolean;
  onClose: () => void;
  /** Overrides the default navigation to `/workspace/{id}?autorun=index`. */
  onWorkspaceCreated?: (workspaceId: string) => void;
}

type PickerState =
  | { status: 'loading' }
  | { status: 'disconnected' }
  | { status: 'error'; message: string }
  | { status: 'ready'; login: string; repos: PrivateRepoSummary[] };

function errorMessage(json: unknown, fallback: string): string {
  if (typeof json === 'object' && json !== null) {
    const { error, message } = json as { error?: unknown; message?: unknown };
    if (typeof error === 'string') return error;
    if (typeof message === 'string') return message;
  }
  return fallback;
}

function readRepos(json: unknown): PrivateRepoSummary[] {
  const list = Array.isArray(json) ? json : (json as { repos?: unknown } | null)?.repos;
  if (!Array.isArray(list)) return [];
  return list.filter((r): r is PrivateRepoSummary => typeof r?.fullName === 'string');
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function formatUpdated(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '—' : DATE_FORMAT.format(time);
}

async function loadPickerState(): Promise<PickerState> {
  try {
    const meRes = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' });
    const me = (await meRes.json().catch(() => null)) as AuthMeResponse | null;
    if (!meRes.ok || !me) return { status: 'error', message: `Couldn’t check GitHub session (HTTP ${meRes.status}).` };
    if (!me.authenticated || !me.githubUser) return { status: 'disconnected' };

    const res = await fetch('/api/repos/private-list', { cache: 'no-store', credentials: 'same-origin' });
    const json: unknown = await res.json().catch(() => null);
    if (res.status === 401) return { status: 'disconnected' };
    if (!res.ok) return { status: 'error', message: errorMessage(json, `Couldn’t load repositories (HTTP ${res.status}).`) };
    return { status: 'ready', login: me.githubUser.login, repos: readRepos(json) };
  } catch {
    return { status: 'error', message: 'Couldn’t reach the SignalSpec API.' };
  }
}

export function PrivateRepoPickerModal({ open, onClose, onWorkspaceCreated }: PrivateRepoPickerModalProps) {
  if (!open) return null;
  return <PrivateRepoPicker onClose={onClose} onWorkspaceCreated={onWorkspaceCreated} />;
}

function PrivateRepoPicker({ onClose, onWorkspaceCreated }: Omit<PrivateRepoPickerModalProps, 'open'>) {
  const router = useRouter();
  const [state, setState] = useState<PickerState>({ status: 'loading' });
  const [query, setQuery] = useState('');
  const [pendingRepo, setPendingRepo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let live = true;
    void loadPickerState().then((next) => live && setState(next));
    return () => {
      live = false;
    };
  }, []);

  async function signOut() {
    setSigningOut(true);
    await fetch('/api/auth/github/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setSigningOut(false);
    setState({ status: 'disconnected' });
  }

  async function select(repoFullName: string) {
    if (pendingRepo) return;
    setPendingRepo(repoFullName);
    setError(null);
    const body: CreateWorkspaceRequest = { repoSource: 'oauth', repoFullName };
    try {
      const res = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      const json: unknown = await res.json().catch(() => null);
      const id = (json as { workspace?: { id?: unknown }; id?: unknown } | null)?.workspace?.id ?? (json as { id?: unknown } | null)?.id;
      if (!res.ok || typeof id !== 'string' || !id) {
        setError(errorMessage(json, `Workspace creation failed (HTTP ${res.status}).`));
        setPendingRepo(null);
        return;
      }
      onClose();
      if (onWorkspaceCreated) onWorkspaceCreated(id);
      else router.push(`/workspace/${encodeURIComponent(id)}?autorun=index`);
    } catch {
      setError('Couldn’t reach the SignalSpec API.');
      setPendingRepo(null);
    }
  }

  const q = query.trim().toLowerCase();
  const repos = state.status === 'ready' ? (q ? state.repos.filter((r) => r.fullName.toLowerCase().includes(q)) : state.repos) : [];
  const loginHref = `/api/auth/github/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;

  return (
    <ModalShell
      open
      onClose={onClose}
      size="md"
      title="Private repositories"
      description="Read-only access through your GitHub App installation. Files are read in request memory only."
      footer={
        <a href={MANAGE_REPOS_URL} target="_blank" rel="noreferrer" className={cn(buttonClasses('secondary', 'sm'), 'mr-auto')}>
          Manage / Add Private Repos
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3 py-2">
          <span className="flex items-center gap-2 text-xs text-fg-muted">
            <span
              className={cn('size-1.5 rounded-full', state.status === 'ready' ? 'bg-emerald-400' : 'bg-fg-subtle')}
              aria-hidden="true"
            />
            <Github className="size-3.5" aria-hidden="true" />
            {state.status === 'ready' ? (
              <MonoText>@{state.login}</MonoText>
            ) : (
              <span>{state.status === 'loading' ? 'Checking GitHub session…' : 'GitHub not connected'}</span>
            )}
          </span>
          {state.status === 'ready' && (
            <Button variant="ghost" size="sm" onClick={() => void signOut()} disabled={signingOut}>
              Sign Out
            </Button>
          )}
          {state.status === 'disconnected' && (
            <a href={loginHref} className={buttonClasses('primary', 'sm')}>
              Connect GitHub
            </a>
          )}
        </div>

        {state.status === 'loading' && (
          <div className="flex h-28 items-center justify-center gap-2 text-xs text-fg-subtle">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            Loading repositories…
          </div>
        )}

        {state.status === 'error' && (
          <p role="alert" className="rounded-md border border-rose-400/20 bg-rose-400/[0.06] px-3 py-2 text-xs text-rose-300">
            {state.message}
          </p>
        )}

        {state.status === 'ready' && (
          <div className="overflow-hidden rounded-lg border border-line bg-canvas">
            <div className="relative border-b border-line transition-colors focus-within:border-sky-400/50">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
              <input
                data-autofocus
                aria-label="Filter repositories"
                placeholder="Filter repositories"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-9 w-full bg-transparent pl-8 pr-3 font-mono text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
              />
            </div>
            <ul className="max-h-72 divide-y divide-line overflow-y-auto" aria-label="Accessible private repositories">
              {repos.length === 0 && (
                <li className="px-3 py-6 text-center text-xs text-fg-subtle">
                  {state.repos.length === 0 ? 'No repositories granted to the GitHub App yet.' : `No repositories match “${query.trim()}”.`}
                </li>
              )}
              {repos.map((repo) => (
                <li key={repo.fullName}>
                  <button
                    type="button"
                    disabled={pendingRepo !== null}
                    onClick={() => void select(repo.fullName)}
                    className="focus-ring flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-60"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <MonoText truncate title={repo.fullName}>
                        {repo.fullName}
                      </MonoText>
                      <span className="flex items-center gap-2 font-mono text-2xs tabular-nums text-fg-subtle">
                        <span>{repo.defaultBranch}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatUpdated(repo.updatedAt)}</span>
                      </span>
                    </span>
                    {pendingRepo === repo.fullName ? (
                      <LoaderCircle className="size-3.5 animate-spin text-fg-subtle" aria-hidden="true" />
                    ) : (
                      <Badge mono>{repo.private ? 'Private' : 'Public'}</Badge>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {state.status === 'disconnected' && (
          <p className="flex items-center gap-2 text-xs leading-relaxed text-fg-subtle">
            <Lock className="size-3.5 shrink-0" aria-hidden="true" />
            Connect the GitHub App to list repositories you have granted SignalSpec read-only access to.
          </p>
        )}

        {error && (
          <p role="alert" className="rounded-md border border-rose-400/20 bg-rose-400/[0.06] px-3 py-2 text-xs text-rose-300">
            {error}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
