'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowUpRight, Lock, Search } from 'lucide-react';
import type { ProjectDoc, ProjectRepoRef, RepoSuggestion, RepoSuggestionsResponse } from '@/types/signalspec';
import { GITHUB_PUBLIC_REPO_REGEX, PROJECT_LIMITS } from '@/lib/constants';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { Badge, Button, Input, ModalShell, MonoText, buttonClasses, cn } from '@/components/ui';
import { useBillingStatus } from '@/hooks/useBillingStatus';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { repoStatus, useRequiredProjects } from '@/hooks/useProjects';
import { RepoStatusDot } from './RepoChip';
import { ApiError, MANAGE_GITHUB_ACCESS_URL, projectsApi } from './projectsApi';

const MAX_REPOS = PROJECT_LIMITS.MAX_REPOS_PER_PROJECT;
const UNDO_VISIBLE_MS = 8000;
const SEARCH_DEBOUNCE_MS = 250;
const SUGGESTED_COUNT = 5;
const LIMIT_TITLE = `A project can hold up to ${MAX_REPOS} repositories`;
const GENERIC_REASONS = new Set(['Accessible repository', 'Recently updated']);
const NAME_STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'our', 'app', 'web']);

/** Fallback name-based reason when the backend returned a generic reason (e.g. compact casing mismatch). */
function nameMatchReason(projectName: string, repoFullName: string): string | null {
  const shortName = repoFullName.includes('/') ? repoFullName.slice(repoFullName.indexOf('/') + 1) : repoFullName;
  const compactProject = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const compactRepo = shortName.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (compactProject.length >= 2 && compactRepo.includes(compactProject)) {
    return `Name matches “${projectName.trim()}”`;
  }
  const repoLower = shortName.toLowerCase();
  const matched = [
    ...new Set(
      projectName
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3 && !NAME_STOP_WORDS.has(token) && repoLower.includes(token)),
    ),
  ].slice(0, 2);
  return matched.length > 0 ? `Name matches ${matched.map((token) => `“${token}”`).join(', ')}` : null;
}

type Candidates = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: RepoSuggestionsResponse };

function updatedAgo(iso: string | null): string {
  const days = iso ? Math.floor((Date.now() - Date.parse(iso)) / 86_400_000) : NaN;
  if (Number.isNaN(days)) return '';
  return days < 1 ? 'today' : days < 60 ? `${days}d ago` : `${Math.floor(days / 30)}mo ago`;
}

export interface ProjectSettingsDialogProps {
  project: ProjectDoc | null;
  onClose: () => void;
}

export function ProjectSettingsDialog({ project, onClose }: ProjectSettingsDialogProps) {
  return project ? <SettingsBody key={project.id} project={project} onClose={onClose} /> : null;
}

function SettingsBody({ project, onClose }: { project: ProjectDoc; onClose: () => void }) {
  const ctx = useRequiredProjects();
  const router = useRouter();
  const pathname = usePathname();
  const byok = useBYOKKeys();
  const billing = useBillingStatus();
  const [name, setName] = useState(project.name);
  const [query, setQuery] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [removed, setRemoved] = useState<ProjectRepoRef | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [candidates, setCandidates] = useState<Candidates>({ status: 'loading' });
  const [loadedQuery, setLoadedQuery] = useState('');
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const mountedRef = useRef(true);

  const atLimit = project.repos.length >= MAX_REPOS;
  const inProject = new Set(project.repos.map((r) => r.repoFullName.toLowerCase()));
  const trimmedQuery = query.trim();
  /** Private repos need Pro; the server enforces the same gate with a 402. */
  const privateLocked = billing.status !== null && billing.status.plan !== 'pro';
  const upgradeForPrivateRepos = () =>
    openUpgrade({ variant: 'feature', feature: 'private_repos', resume: `/projects/${project.id}?resume=private-repo` });

  const fail = useCallback((err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.needsSignIn) setSessionExpired(true);
    return err instanceof Error ? err.message : fallback;
  }, []);

  const loadCandidates = useCallback(
    async (q = '') => {
      const seq = ++requestSeqRef.current;
      setCandidates({ status: 'loading' });
      try {
        const data = await projectsApi.suggestions(project.id, PROJECT_LIMITS.MAX_REPO_SUGGESTIONS, q || undefined);
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        setLoadedQuery(q);
        setCandidates({ status: 'ready', data });
      } catch (err) {
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        setCandidates({ status: 'error', message: fail(err, 'Unknown error.') });
      }
    },
    [project.id, fail],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(undoTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!hasLoadedRef.current) {
      hasLoadedRef.current = true;
      void loadCandidates(trimmedQuery);
      return;
    }
    const timer = setTimeout(() => {
      void loadCandidates(trimmedQuery);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmedQuery, loadCandidates]);

  async function saveName() {
    const next = name.trim();
    if (!next || next === project.name) return setName(project.name);
    try {
      ctx.upsertProject((await projectsApi.rename(project.id, next)).project);
      setError(null);
    } catch (err) {
      setName(project.name);
      setError(fail(err, 'Couldn’t rename the project.'));
    }
  }

  async function addRepo(input: Parameters<typeof projectsApi.addRepo>[1], label: string) {
    if (pending) return false;
    setPending(label);
    setError(null);
    try {
      const { project: next } = await projectsApi.addRepo(project.id, input);
      ctx.upsertProject(next);
      const added = next.repos.find((r) => !inProject.has(r.repoFullName.toLowerCase()));
      if (added) ctx.indexRepo(project.id, added);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) upgradeForPrivateRepos();
      else setError(fail(err, 'Couldn’t add the repository.'));
      return false;
    } finally {
      setPending(null);
    }
  }

  async function removeRepo(repo: ProjectRepoRef) {
    const before = project;
    ctx.upsertProject({ ...project, repos: project.repos.filter((r) => r.repoFullName !== repo.repoFullName) });
    setError(null);
    try {
      ctx.upsertProject((await projectsApi.removeRepo(project.id, repo.repoFullName)).project);
      setRemoved(repo);
      clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setRemoved(null), UNDO_VISIBLE_MS);
    } catch (err) {
      ctx.upsertProject(before);
      setError(fail(err, 'Couldn’t remove the repository.'));
    }
  }

  async function addByUrl(event: FormEvent) {
    event.preventDefault();
    const value = url.trim();
    const match = GITHUB_PUBLIC_REPO_REGEX.exec(value);
    if (!match) return setError('Use https://github.com/owner/repo');
    if (inProject.has(`${match[1]}/${match[2]}`.toLowerCase())) return setError('Already in this project');
    if (await addRepo({ repoSource: 'public', repoUrl: value }, value)) setUrl('');
  }

  async function deleteProject() {
    try {
      await projectsApi.remove(project.id);
      ctx.removeProject(project.id);
      setConfirmDelete(false);
      onClose();
      router.push('/projects');
    } catch (err) {
      setConfirmDelete(false);
      setError(fail(err, 'Couldn’t delete the project.'));
    }
  }

  const q = trimmedQuery.toLowerCase();
  const searchPending = trimmedQuery !== loadedQuery;
  const matches = (s: RepoSuggestion) =>
    !q ||
    s.repo.fullName.toLowerCase().includes(q) ||
    (s.repo.description ?? '').toLowerCase().includes(q);
  const available = candidates.status === 'ready' ? candidates.data.suggestions.filter((s) => !inProject.has(s.repo.fullName.toLowerCase())) : [];
  const suggested = available.slice(0, SUGGESTED_COUNT).filter(matches);
  const others = available.slice(SUGGESTED_COUNT).filter(matches);
  const loginHref = `/api/auth/github/login?returnTo=${encodeURIComponent(pathname || '/projects')}`;

  const candidateRow = (s: RepoSuggestion, showReason: boolean) => (
    <li key={s.repo.fullName} className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <MonoText truncate className="text-[13px]" title={s.repo.fullName}>
            {s.repo.fullName}
          </MonoText>
          {s.repo.private && <Lock className="size-3 shrink-0 text-fg-subtle" aria-label="Private" />}
          {s.repo.private && privateLocked && <Badge tone="info">Pro</Badge>}
          {s.repo.fork && <Badge tone="neutral">Fork</Badge>}
          {s.repo.archived && <Badge tone="neutral">Archived</Badge>}
        </div>
        <p className="truncate text-meta text-fg-subtle">
          {showReason
            ? (s.reason && !GENERIC_REASONS.has(s.reason) ? s.reason : (nameMatchReason(project.name, s.repo.fullName) ?? s.reason)) ||
              [s.repo.language, s.repo.updatedAt && `updated ${updatedAgo(s.repo.updatedAt)}`].filter(Boolean).join(' · ')
            : [s.repo.language, s.repo.updatedAt && `updated ${updatedAgo(s.repo.updatedAt)}`].filter(Boolean).join(' · ')}
        </p>
      </div>
      <Button
        size="sm"
        variant="secondary"
        aria-label={`Add ${s.repo.fullName}`}
        disabled={atLimit || pending !== null}
        title={atLimit ? LIMIT_TITLE : undefined}
        onClick={() =>
          s.repo.private && privateLocked
            ? upgradeForPrivateRepos()
            : void addRepo({ repoSource: 'oauth', repoFullName: s.repo.fullName }, s.repo.fullName)
        }
      >
        {pending === s.repo.fullName ? 'Adding…' : 'Add'}
      </Button>
    </li>
  );

  return (
    <>
      <ModalShell
        open
        onClose={onClose}
        size="lg"
        title="Project settings"
        footer={
          <>
            <Button variant="danger" size="sm" className="mr-auto" onClick={() => setConfirmDelete(true)}>
              Delete project
            </Button>
            <span className="text-meta text-fg-subtle">Changes save as you go</span>
            <Button variant="primary" size="sm" onClick={onClose}>
              Done
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <label className="flex flex-col gap-1.5">
            <span className="text-meta font-medium text-fg-subtle">Project name</span>
            <Input
              value={name}
              maxLength={PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void saveName()}
              onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
            />
          </label>

          <section className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between">
              <h3 className="text-meta font-medium text-fg-subtle">Repositories</h3>
              <span className="text-meta tabular-nums text-fg-subtle">
                {project.repos.length} of {MAX_REPOS}
              </span>
            </div>
            <ul aria-label="Repositories in this project" className="divide-y divide-line">
              {project.repos.map((repo) => {
                const status = repoStatus(project.id, repo, ctx.indexRuns);
                const key = `${project.id}::${repo.repoFullName}`;
                const run = ctx.indexRuns[key];
                return (
                  <li key={repo.repoFullName} className="flex items-center gap-3 py-2">
                    <RepoStatusDot status={status} />
                    <MonoText truncate className="min-w-0 text-[13px]" title={repo.repoFullName}>
                      {repo.repoFullName}
                    </MonoText>
                    <span className={cn('ml-auto shrink-0 text-meta', status === 'failed' ? 'text-danger' : 'text-fg-subtle')}>
                      {status === 'indexed' && 'Indexed'}
                      {status === 'indexing' && `Indexing${ctx.activeIndexKey === key && ctx.indexStream.progress ? ` ${Math.round(ctx.indexStream.progress.percent)}%` : ''}`}
                      {status === 'failed' && `Indexing failed${run?.message ? ` — ${run.message}` : ''}`}
                      {status === 'not_indexed' && (ctx.hasCredentials ? 'Not indexed' : 'Not indexed · ')}
                      {status === 'not_indexed' && !ctx.hasCredentials && (
                        <button type="button" onClick={byok.openBYOKModal} className="focus-ring rounded text-info underline">
                          Add an API key
                        </button>
                      )}
                    </span>
                    {(status === 'failed' || (status === 'not_indexed' && ctx.hasCredentials)) && (
                      <Button size="sm" variant="ghost" onClick={() => ctx.indexRepo(project.id, repo)}>
                        {status === 'failed' ? 'Retry' : 'Index'}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" aria-label={`Remove ${repo.repoFullName}`} onClick={() => void removeRepo(repo)}>
                      Remove
                    </Button>
                  </li>
                );
              })}
              {project.repos.length === 0 && <li className="py-2 text-meta text-fg-subtle">No repositories yet. Add one below.</li>}
            </ul>
            {removed && (
              <p role="status" className="flex items-center gap-2 text-meta text-fg-muted">
                Removed {removed.repoFullName}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setRemoved(null);
                    void addRepo({ repoSource: removed.repoSource, repoFullName: removed.repoFullName }, removed.repoFullName);
                  }}
                >
                  Undo
                </Button>
              </p>
            )}
          </section>

          <section className="flex flex-col gap-2">
            {sessionExpired ? (
              <div className="flex items-center gap-3 rounded-lg bg-surface-sunken px-3 py-2">
                <p className="flex-1 text-meta text-fg-muted">Your GitHub session expired.</p>
                <a href={loginHref} className={buttonClasses('primary', 'sm')}>
                  Sign in with GitHub
                </a>
              </div>
            ) : candidates.status === 'error' ? (
              <div className="flex items-center gap-3 rounded-lg bg-surface-sunken px-3 py-2">
                <p className="flex-1 text-meta text-fg-muted">Couldn’t load your repositories. {candidates.message}</p>
                <Button size="sm" variant="secondary" onClick={() => void loadCandidates(trimmedQuery)}>
                  Retry
                </Button>
              </div>
            ) : candidates.status === 'ready' && candidates.data.totalCandidates === 0 && inProject.size === 0 && !loadedQuery && !trimmedQuery ? (
              <div className="flex flex-col items-start gap-2 rounded-lg bg-surface-sunken px-3 py-3">
                <p className="text-meta text-fg-muted">SignalSpec can’t see any of your repositories yet.</p>
                <div className="flex gap-2">
                  <a href={MANAGE_GITHUB_ACCESS_URL} target="_blank" rel="noreferrer" className={buttonClasses('primary', 'sm')}>
                    Choose repositories on GitHub
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </a>
                  <Button size="sm" variant="secondary" onClick={() => void loadCandidates(trimmedQuery)}>
                    Refresh list
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
                  <Input
                    data-autofocus
                    aria-label="Search your repositories"
                    placeholder="Search your repositories…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="pl-8"
                  />
                </div>
                {candidates.status === 'loading' && <p role="status" className="text-meta text-fg-subtle">Loading your repositories…</p>}
                {suggested.length > 0 && (
                  <div>
                    <h3 className="text-meta font-medium text-fg-subtle">Suggested for “{project.name}”</h3>
                    <ul aria-label="Suggested repositories" className="divide-y divide-line">
                      {suggested.map((s) => candidateRow(s, true))}
                    </ul>
                  </div>
                )}
                {candidates.status === 'ready' && others.length > 0 && (
                  <div>
                    <h3 className="text-meta font-medium text-fg-subtle">All repositories · {candidates.data.totalCandidates}</h3>
                    <ul aria-label="Your repositories" className="max-h-56 divide-y divide-line overflow-y-auto">
                      {others.map((s) => candidateRow(s, false))}
                    </ul>
                  </div>
                )}
                {candidates.status === 'ready' && others.length === 0 && suggested.length === 0 && (
                  <p className="py-2 text-meta text-fg-subtle">
                    {searchPending
                      ? 'Searching your repositories…'
                      : q
                        ? `No repositories match “${trimmedQuery}”.`
                        : 'No more repositories to add.'}
                  </p>
                )}
                <p className="text-meta text-fg-subtle">
                  Can’t find a repo?{' '}
                  <a href={MANAGE_GITHUB_ACCESS_URL} target="_blank" rel="noreferrer" className="text-info underline">
                    Manage GitHub access ↗
                  </a>
                </p>
              </>
            )}
          </section>

          <form onSubmit={(event) => void addByUrl(event)} className="flex flex-col gap-1.5">
            <label htmlFor="public-repo-url" className="text-meta font-medium text-fg-subtle">
              Add a public repo by URL
            </label>
            <div className="flex gap-2">
              <Input
                id="public-repo-url"
                mono
                placeholder="https://github.com/owner/repo"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
              <Button type="submit" variant="secondary" disabled={!url.trim() || atLimit || pending !== null} title={atLimit ? LIMIT_TITLE : undefined}>
                Add
              </Button>
            </div>
          </form>

          {error && (
            <p role="alert" className="text-meta text-danger">
              {error}
            </p>
          )}
        </div>
      </ModalShell>

      <ModalShell
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        size="sm"
        title={`Delete “${project.name}”?`}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <button
              type="button"
              onClick={() => void deleteProject()}
              className="focus-ring inline-flex h-7 items-center rounded-md bg-danger-solid px-2.5 text-meta font-medium text-white hover:bg-danger-solid/90"
            >
              Delete project
            </button>
          </>
        }
      >
        <p className="text-body text-fg-muted">Its feedback, issues and specs are deleted. Your GitHub repositories are not touched.</p>
      </ModalShell>
    </>
  );
}
