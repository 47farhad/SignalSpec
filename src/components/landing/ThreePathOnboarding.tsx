'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, ArrowUpRight, Check, Github, Lock, LoaderCircle, Search } from 'lucide-react';
import type { CreateWorkspaceRequest, PrivateRepoSummary } from '@/types/signalspec';
import { DEMO_WORKSPACE_ID, GITHUB_PUBLIC_REPO_REGEX } from '@/lib/constants';
import { Badge, Button, Card, Input, Kbd, MonoText, buttonClasses, cn } from '@/components/ui';
import { requestOverlay, useAuthMe } from './LandingHeader';

/**
 * Cancelable request to open Stage 2's Private Repo Picker modal. If no mounted
 * listener claims it via `event.preventDefault()`, Path C renders an inline list.
 */
export const OPEN_PRIVATE_REPOS_EVENT = 'signalspec:open-private-repos';

const GITHUB_APP_SLUG = process.env.NEXT_PUBLIC_GITHUB_APP_SLUG || 'signalspec';
const MANAGE_REPOS_URL = `https://github.com/apps/${GITHUB_APP_SLUG}/installations/new`;
const LOGIN_URL = '/api/auth/github/login?returnTo=/';

// ---------------------------------------------------------------------------
// POST /api/workspaces
// ---------------------------------------------------------------------------

type CreateResult = { ok: true; id: string } | { ok: false; message: string };

function readWorkspaceId(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const record = json as { id?: unknown; workspace?: { id?: unknown } };
  const id = record.workspace?.id ?? record.id;
  return typeof id === 'string' && id ? id : null;
}

function readErrorMessage(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const record = json as { message?: unknown; error?: unknown };
  if (typeof record.error === 'string') return record.error;
  if (typeof record.error === 'object' && record.error !== null) {
    const nested = (record.error as { message?: unknown }).message;
    if (typeof nested === 'string') return nested;
  }
  return typeof record.message === 'string' ? record.message : null;
}

async function createWorkspace(body: CreateWorkspaceRequest): Promise<CreateResult> {
  let res: Response;
  try {
    res = await fetch('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, message: 'Couldn’t reach the SignalSpec API. Check your connection and that the server is running.' };
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const hint = res.status >= 500 ? ' The server may be missing Firestore or GitHub configuration.' : '';
    return { ok: false, message: (readErrorMessage(json) ?? `Workspace creation failed (HTTP ${res.status}).`) + hint };
  }
  const id = readWorkspaceId(json);
  return id ? { ok: true, id } : { ok: false, message: 'Unexpected response from /api/workspaces.' };
}

function workspaceUrl(id: string): string {
  return `/workspace/${encodeURIComponent(id)}?autorun=index`;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export function ThreePathOnboarding() {
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <PathDemo />
      <PathPublic />
      <PathPrivate />
    </div>
  );
}

function PathCard({
  path,
  title,
  meta,
  description,
  children,
}: {
  path: 'A' | 'B' | 'C';
  title: ReactNode;
  meta: ReactNode;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card interactive className="flex flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
        <MonoText tone="subtle" className="text-2xs uppercase tracking-wider">
          Path {path}
        </MonoText>
        <div className="flex items-center gap-1.5">{meta}</div>
      </div>
      <div className="flex flex-1 flex-col gap-4 p-5">
        <div className="flex flex-col gap-1.5">
          <h3 className="text-[15px] font-semibold tracking-tight text-fg">{title}</h3>
          <p className="text-[13px] leading-relaxed text-fg-muted">{description}</p>
        </div>
        {children}
      </div>
    </Card>
  );
}

function FactList({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul className="flex flex-col gap-2 text-[13px] text-fg-muted">
      {items.map((item, i) => (
        <li key={i} className="flex gap-2.5">
          <Check className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function InlineError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-md border border-rose-400/20 bg-rose-400/[0.06] px-3 py-2 text-xs leading-relaxed text-rose-300">
      {children}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Path A — instant dubinc/dub demo
// ---------------------------------------------------------------------------

function PathDemo() {
  return (
    <PathCard
      path="A"
      title={<span className="font-mono text-sm">dubinc/dub</span>}
      meta={
        <>
          <Badge mono>0 keys</Badge>
          <Badge mono>&lt;1s</Badge>
        </>
      }
      description="A pre-indexed workspace on a real open-source codebase. Explore the full pipeline before connecting anything."
    >
      <FactList
        items={[
          <>
            <span className="font-mono tabular-nums text-fg">24</span> verbatim customer signals, offset-verified
          </>,
          <>Enterprise vs. self-serve contradictions, surfaced not averaged</>,
          <>Live Strategy Lenses re-rank clusters client-side</>,
          <>Verified file paths, Decision Gates and a compiled spec</>,
        ]}
      />
      <Link href={`/workspace/${DEMO_WORKSPACE_ID}?entry=demo`} className={cn(buttonClasses('primary', 'lg'), 'mt-auto w-full')}>
        Open instant workspace
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
    </PathCard>
  );
}

// ---------------------------------------------------------------------------
// Path B — public GitHub repository
// ---------------------------------------------------------------------------

function PathPublic() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = url.trim();
  const match = GITHUB_PUBLIC_REPO_REGEX.exec(value);
  const invalid = value.length > 0 && !match;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!match || pending) return;
    setPending(true);
    setError(null);
    const result = await createWorkspace({
      repoSource: 'public',
      repoFullName: `${match[1]}/${match[2]}`,
      repoUrl: value,
    });
    if (result.ok) {
      router.push(workspaceUrl(result.id));
      return;
    }
    setError(result.message);
    setPending(false);
  }

  return (
    <PathCard
      path="B"
      title="Public GitHub repository"
      meta={<Badge mono>24h workspace</Badge>}
      description="Index any public repo through the GitHub API. Ephemeral, no account required — reload-safe for 24 hours."
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-2" noValidate>
        <label htmlFor="public-repo-url" className="text-xs font-medium text-fg-muted">
          Repository URL
        </label>
        <div className="relative">
          <Input
            id="public-repo-url"
            mono
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/owner/repo"
            value={url}
            invalid={invalid}
            aria-describedby="public-repo-hint"
            onChange={(event) => {
              setUrl(event.target.value);
              setError(null);
            }}
            className="pr-10"
          />
          <Kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" aria-hidden="true">
            ↵
          </Kbd>
        </div>
        <p id="public-repo-hint" aria-live="polite" className="min-h-4 text-xs">
          {match ? (
            <span className="inline-flex items-center gap-1.5 text-fg-muted">
              <Check className="size-3" aria-hidden="true" />
              <MonoText>
                {match[1]}/{match[2]}
              </MonoText>
            </span>
          ) : invalid ? (
            <span className="text-rose-300">
              Must match <MonoText tone="muted">https://github.com/owner/repo</MonoText>
            </span>
          ) : (
            <span className="text-fg-subtle">Indexing runs on your BYOK key.</span>
          )}
        </p>
        {error && <InlineError>{error}</InlineError>}
        <Button type="submit" variant="secondary" size="lg" disabled={!match || pending} className="mt-2 w-full">
          {pending ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Github className="size-4" aria-hidden="true" />}
          {pending ? 'Creating workspace…' : 'Index public repo'}
        </Button>
      </form>
      <ul className="mt-auto flex flex-col gap-1.5 border-t border-line pt-4 font-mono text-2xs text-fg-subtle">
        <li>GET /git/trees/{'{sha}'}?recursive=1</li>
        <li>1× batched GraphQL · Tier 1–2 anchors · 0 git clone</li>
      </ul>
    </PathCard>
  );
}

// ---------------------------------------------------------------------------
// Path C — private repository via GitHub App user-to-server OAuth
// ---------------------------------------------------------------------------

const TRUST_CALLOUTS = [
  ['Contents', 'Read-only'],
  ['git clone', 'Zero'],
  ['Private code at rest', 'Zero'],
  ['Access', 'User-to-Server intersection'],
] as const;

function PathPrivate() {
  const auth = useAuthMe();
  const [pickerOpen, setPickerOpen] = useState(false);
  const login = auth.status === 'ready' && auth.me.authenticated ? auth.me.githubUser?.login : undefined;

  function openPicker() {
    if (!requestOverlay(OPEN_PRIVATE_REPOS_EVENT)) setPickerOpen(true);
  }

  return (
    <PathCard
      path="C"
      title="Private GitHub repository"
      meta={
        login ? (
          <Badge mono>
            <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />@{login}
          </Badge>
        ) : (
          <Badge mono>
            <Lock className="size-3" aria-hidden="true" />
            GitHub App
          </Badge>
        )
      }
      description="Connect through a GitHub App with short-lived user tokens. Files are read in request memory only."
    >
      <dl className="grid grid-cols-1 divide-y divide-line rounded-lg border border-line bg-canvas">
        {TRUST_CALLOUTS.map(([term, detail]) => (
          <div key={term} className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-xs text-fg-muted">{term}</dt>
            <dd className="font-mono text-2xs text-fg">{detail}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-auto flex flex-col gap-2">
        {auth.status === 'loading' && <div className="h-10 animate-progress-pulse rounded-lg border border-line bg-surface-raised" />}

        {auth.status === 'unavailable' && (
          <p className="text-xs leading-relaxed text-fg-subtle">
            GitHub auth isn’t reachable. Check the GitHub App environment variables on the server.
          </p>
        )}

        {auth.status !== 'loading' && !login && (
          <a href={LOGIN_URL} className={cn(buttonClasses('secondary', 'lg'), 'w-full')}>
            <Github className="size-4" aria-hidden="true" />
            Connect GitHub App
          </a>
        )}

        {login && !pickerOpen && (
          <Button variant="secondary" size="lg" className="w-full" onClick={openPicker} aria-haspopup="dialog">
            <Lock className="size-4" aria-hidden="true" />
            Choose private repository
          </Button>
        )}

        {login && pickerOpen && <PrivateRepoList />}

        <a
          href={MANAGE_REPOS_URL}
          target="_blank"
          rel="noreferrer"
          className="focus-ring inline-flex items-center justify-center gap-1 self-center rounded text-xs text-fg-subtle transition-colors hover:text-fg"
        >
          Manage / Add Private Repos
          <ArrowUpRight className="size-3" aria-hidden="true" />
        </a>
      </div>
    </PathCard>
  );
}

function readRepoList(json: unknown): PrivateRepoSummary[] | null {
  const list = Array.isArray(json)
    ? json
    : typeof json === 'object' && json !== null && Array.isArray((json as { repos?: unknown }).repos)
      ? (json as { repos: unknown[] }).repos
      : null;
  if (!list) return null;
  return list.filter(
    (r): r is PrivateRepoSummary => typeof r === 'object' && r !== null && typeof (r as { fullName?: unknown }).fullName === 'string',
  );
}

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; repos: PrivateRepoSummary[] };

function PrivateRepoList() {
  const router = useRouter();
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [query, setQuery] = useState('');
  const [pendingRepo, setPendingRepo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch('/api/repos/private-list', { cache: 'no-store', credentials: 'same-origin' })
      .then(async (res) => {
        const json: unknown = await res.json().catch(() => null);
        const repos = res.ok ? readRepoList(json) : null;
        if (!live) return;
        setState(
          repos
            ? { status: 'ready', repos }
            : { status: 'error', message: readErrorMessage(json) ?? `Couldn’t load repositories (HTTP ${res.status}).` },
        );
      })
      .catch(() => {
        if (live) setState({ status: 'error', message: 'Couldn’t reach /api/repos/private-list.' });
      });
    return () => {
      live = false;
    };
  }, []);

  async function select(repoFullName: string) {
    if (pendingRepo) return;
    setPendingRepo(repoFullName);
    setError(null);
    const result = await createWorkspace({ repoSource: 'oauth', repoFullName });
    if (result.ok) {
      router.push(workspaceUrl(result.id));
      return;
    }
    setError(result.message);
    setPendingRepo(null);
  }

  if (state.status === 'loading') {
    return (
      <div className="flex h-24 items-center justify-center gap-2 rounded-lg border border-line bg-canvas text-xs text-fg-subtle">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        Loading repositories…
      </div>
    );
  }

  if (state.status === 'error') return <InlineError>{state.message}</InlineError>;

  const q = query.trim().toLowerCase();
  const repos = q ? state.repos.filter((r) => r.fullName.toLowerCase().includes(q)) : state.repos;

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-hidden rounded-lg border border-line bg-canvas">
        <div className="relative border-b border-line">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
          <input
            aria-label="Filter repositories"
            placeholder="Filter repositories"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-9 w-full bg-transparent pl-8 pr-3 font-mono text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
          />
        </div>
        <ul className="max-h-52 overflow-y-auto" aria-label="Accessible private repositories">
          {repos.length === 0 && (
            <li className="px-3 py-4 text-center text-xs text-fg-subtle">
              {state.repos.length === 0 ? 'No repositories granted to the GitHub App yet.' : 'No matches.'}
            </li>
          )}
          {repos.map((repo) => (
            <li key={repo.fullName}>
              <button
                type="button"
                disabled={pendingRepo !== null}
                onClick={() => void select(repo.fullName)}
                className="focus-ring flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-60"
              >
                <MonoText truncate className="flex-1">
                  {repo.fullName}
                </MonoText>
                {pendingRepo === repo.fullName ? (
                  <LoaderCircle className="size-3.5 animate-spin text-fg-subtle" aria-hidden="true" />
                ) : (
                  repo.private && <Lock className="size-3 text-fg-subtle" aria-label="Private" />
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}
