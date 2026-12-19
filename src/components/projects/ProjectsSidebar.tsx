'use client';

import { useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { ArrowUpRight, ChevronRight, Github, Home, LoaderCircle, PanelLeftClose, PanelLeftOpen, Plus, Settings } from 'lucide-react';
import type { ProjectListItem, ProjectRepoRef } from '@/types/signalspec';
import { BILLING, DEMO_WORKSPACE_ID } from '@/lib/constants';
import { SignalSpecMark } from '@/components/landing/LandingHeader';
import { CreditMeter } from '@/components/billing/CreditMeter';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { Button, MonoText, buttonClasses, cn } from '@/components/ui';
import { useBillingStatus } from '@/hooks/useBillingStatus';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { repoStatus, useRequiredProjects, type RepoIndexStatus } from '@/hooks/useProjects';
import { sidebarGlyph, type SidebarGlyph } from './BackgroundStatus';
import { RepoStatusDot } from './RepoChip';
import { ApiError, MANAGE_GITHUB_ACCESS_URL, projectsApi } from './projectsApi';

export interface ProjectsSidebarProps {
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** Called after any navigation so the mobile drawer can close. */
  onNavigate?: () => void;
  /** Rendered inside the mobile drawer whose header already displays the brand mark. */
  inDrawer?: boolean;
}

const DEMO_REPO: ProjectRepoRef = {
  repoFullName: 'dubinc/dub',
  repoSource: 'public',
  repoSnapshotPath: null,
  addedAt: '',
};

function projectInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return '?';
}

type ListedProject = Pick<ProjectListItem, 'id' | 'name' | 'repos' | 'background' | 'lastVisitAt'>;

/** One status glyph per project row; always has `sr-only` text and a `title`. */
function StatusGlyphView({ glyph }: { glyph: SidebarGlyph }) {
  const mark =
    glyph.kind === 'spinner' ? (
      <LoaderCircle className="size-3 animate-spin text-info" aria-hidden="true" />
    ) : glyph.kind === 'waiting' ? (
      <span aria-hidden="true" className="rounded-full bg-warning-bg px-1.5 font-mono text-2xs tabular-nums text-warning">
        {glyph.count}
      </span>
    ) : (
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', glyph.kind === 'danger' ? 'bg-danger-solid' : 'bg-info-solid')} />
    );
  return (
    <span title={glyph.label} className="inline-flex shrink-0 items-center px-0.5">
      {mark}
      <span className="sr-only">{glyph.label}</span>
    </span>
  );
}

export function ProjectsSidebar({ collapsed = false, onToggleCollapsed, onNavigate, inDrawer = false }: ProjectsSidebarProps) {
  const ctx = useRequiredProjects();
  const router = useRouter();
  const pathname = usePathname();
  const { projectId: activeId } = useParams<{ projectId?: string }>();
  const byok = useBYOKKeys();
  const billing = useBillingStatus();
  const processing = ctx.processing;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const plusRef = useRef<HTMLButtonElement>(null);

  const isHome = pathname === '/projects';
  const { projects, auth } = ctx;
  const signedIn = auth.status === 'ready' && auth.me.authenticated;
  const githubUser = auth.status === 'ready' ? auth.me.githubUser : undefined;
  const loginHref = `/api/auth/github/login?returnTo=${encodeURIComponent(pathname || '/projects')}`;

  const usingOwnKey = byok.hasActiveKey || byok.hasPasscode || Boolean(processing.credential && !processing.credential.lastError);
  /** Free plan already holds its one project; the server enforces the same limit with a 402. */
  const projectsLocked = billing.status !== null && billing.status.plan !== 'pro' && projects.items.length >= BILLING.FREE_PROJECT_LIMIT;
  const upgradeForProjects = () => openUpgrade({ variant: 'feature', feature: 'projects', resume: pathname || '/projects' });

  function startCreating() {
    if (projectsLocked) return upgradeForProjects();
    setCreating(true);
  }

  function stopCreating() {
    setCreating(false);
    setNewName('');
    setCreateError(null);
    plusRef.current?.focus();
  }

  async function createProject(event: FormEvent) {
    event.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    setBusy(true);
    setCreateError(null);
    try {
      const { project } = await projectsApi.create(name);
      ctx.upsertProject(project);
      stopCreating();
      router.push(`/projects/${encodeURIComponent(project.id)}`);
      onNavigate?.();
      ctx.openSettings(project.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        stopCreating();
        upgradeForProjects();
      } else {
        setCreateError(err instanceof Error ? err.message : 'Couldn’t create the project.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await fetch('/api/auth/github/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    window.location.assign('/');
  }

  function openRepoGraph(projectId: string, repoFullName: string) {
    if (projectId !== activeId) router.push(`/projects/${encodeURIComponent(projectId)}`);
    ctx.openRepoGraph(projectId, repoFullName);
    onNavigate?.();
  }

  function getProjectGlyph(project: ListedProject, demo = false): SidebarGlyph | null {
    if (demo) return null;
    const unseenOverride = ctx.unseenByProject[project.id];
    const listProcessedAt = project.background?.lastProcessedAt ?? null;
    const overrideFresh =
      Boolean(unseenOverride) && !(listProcessedAt && (!unseenOverride.lastProcessedAt || listProcessedAt > unseenOverride.lastProcessedAt));
    return sidebarGlyph(project, processing.mode, {
      processing: Boolean(ctx.processingProjects[project.id]),
      hasUnseen: overrideFresh ? unseenOverride.hasUnseen : undefined,
    });
  }

  function renderProject(project: ListedProject, demo = false) {
    const active = project.id === activeId;
    const glyph = getProjectGlyph(project, demo);
    const open = expanded[project.id] ?? active;
    const listId = `project-repos-${project.id}`;
    return (
      <li key={project.id}>
        <div className={cn('group flex items-center gap-0.5 rounded-md pr-1', active && 'bg-surface shadow-paper')}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            aria-label={`Show repositories in ${project.name}`}
            onClick={() => setExpanded((prev) => ({ ...prev, [project.id]: !open }))}
            className="focus-ring inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:text-fg"
          >
            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden="true" />
          </button>
          <Link
            href={`/projects/${encodeURIComponent(project.id)}${demo ? '?entry=demo' : ''}`}
            data-project-link={demo ? undefined : project.id}
            aria-current={active ? 'page' : undefined}
            onClick={onNavigate}
            className={cn('focus-ring min-w-0 flex-1 truncate rounded py-1.5 text-[13px]', active ? 'font-medium text-fg' : 'text-fg-muted hover:text-fg')}
          >
            {project.name}
          </Link>
          {glyph && <StatusGlyphView glyph={glyph} />}
          {!demo && (
            <button
              type="button"
              aria-label={`Project settings for ${project.name}`}
              onClick={() => ctx.openSettings(project.id)}
              className={cn(
                'focus-ring inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-opacity hover:bg-surface-hover hover:text-fg',
                active ? 'opacity-100' : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100',
              )}
            >
              <Settings className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        {open && (
          <ul id={listId} className="mb-1 ml-5 flex flex-col">
            {project.repos.map((repo) => {
              const status: RepoIndexStatus = demo ? 'indexed' : repoStatus(project.id, repo, ctx.indexRuns);
              return (
                <li key={repo.repoFullName} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={status !== 'indexed'}
                    title={status === 'indexed' ? repo.repoFullName : 'Not indexed yet'}
                    onClick={() => openRepoGraph(project.id, repo.repoFullName)}
                    className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <RepoStatusDot status={status} />
                    <MonoText truncate tone="muted" className="min-w-0 text-meta">
                      {repo.repoFullName.split('/')[1]}
                    </MonoText>
                    {status === 'not_indexed' && !ctx.hasCredentials && <span className="ml-auto shrink-0 text-meta text-fg-subtle">Not indexed</span>}
                  </button>
                  {(status === 'failed' || (status === 'not_indexed' && ctx.hasCredentials)) && (
                    <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={() => ctx.indexRepo(project.id, repo)}>
                      {status === 'failed' ? 'Failed · Retry' : 'Index'}
                    </Button>
                  )}
                </li>
              );
            })}
            {!demo && (
              <li>
                <button
                  type="button"
                  onClick={() => ctx.openSettings(project.id)}
                  className="focus-ring flex items-center gap-1.5 rounded-md px-1.5 py-1 text-meta text-fg-subtle hover:bg-surface-hover hover:text-fg"
                >
                  <Plus className="size-3" aria-hidden="true" />
                  Add repositories
                </button>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  }

  const toggle = onToggleCollapsed && (
    <button
      type="button"
      onClick={onToggleCollapsed}
      aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      title={`${collapsed ? 'Expand' : 'Collapse'} sidebar ([)`}
      className="focus-ring inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-hover hover:text-fg"
    >
      {collapsed ? <PanelLeftOpen className="size-4" aria-hidden="true" /> : <PanelLeftClose className="size-4" aria-hidden="true" />}
    </button>
  );

  if (collapsed) {
    const expandOnEmptyClick = (event: React.MouseEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) onToggleCollapsed?.();
    };
    const iconBtnClass =
      'focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-subtle hover:bg-surface-hover hover:text-fg';
    const demoActive = activeId === DEMO_WORKSPACE_ID;
    const railAvatar = (active: boolean) =>
      cn(
        'focus-ring relative flex size-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold tracking-tight transition-shadow',
        active ? 'bg-fg text-canvas' : 'bg-surface text-fg-muted shadow-paper hover:text-fg hover:shadow-raised',
      );

    return (
      <nav aria-label="Projects" onClick={expandOnEmptyClick} className="flex h-full w-full flex-col items-center gap-1 py-3">
        {onToggleCollapsed && (
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label="Expand sidebar"
            title="Expand sidebar ([)"
            className={iconBtnClass}
          >
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          </button>
        )}
        <div aria-hidden="true" className="my-2 w-6 shrink-0 border-t border-line" />
        <Link
          href="/projects"
          title="Home"
          aria-label="Home"
          aria-current={isHome ? 'page' : undefined}
          className={cn(iconBtnClass, isHome && 'bg-surface text-fg shadow-paper')}
        >
          <Home className="size-4" aria-hidden="true" />
        </Link>
        <div aria-hidden="true" className="my-2 w-6 shrink-0 border-t border-line" />

        <div className="flex min-h-0 w-full flex-1 flex-col items-center">
          <div onClick={expandOnEmptyClick} className="flex max-h-full w-full flex-col items-center gap-1 overflow-y-auto pt-1 pb-0.5">
            {signedIn &&
              projects.items.map((project) => {
                const active = project.id === activeId;
                const glyph = getProjectGlyph(project);
                const label = glyph ? `${project.name} · ${glyph.label}` : project.name;
                return (
                  <Link
                    key={project.id}
                    href={`/projects/${encodeURIComponent(project.id)}`}
                    data-project-link={project.id}
                    title={label}
                    aria-label={label}
                    aria-current={active ? 'page' : undefined}
                    className={railAvatar(active)}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute -left-3 h-4 w-[3px] rounded-r bg-info-solid"
                      />
                    )}
                    {projectInitials(project.name)}
                    {glyph && (
                      <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex items-center justify-center">
                        {glyph.kind === 'spinner' ? (
                          <LoaderCircle
                            aria-hidden="true"
                            className="size-[10px] animate-spin rounded-full bg-canvas text-info ring-2 ring-canvas"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-[7px] rounded-full ring-2 ring-canvas',
                              glyph.kind === 'danger'
                                ? 'bg-danger-solid'
                                : glyph.kind === 'waiting'
                                  ? 'bg-warning-solid'
                                  : 'bg-info-solid',
                            )}
                          />
                        )}
                        <span className="sr-only">{glyph.label}</span>
                      </span>
                    )}
                  </Link>
                );
              })}
            {signedIn && (
              <button
                type="button"
                aria-label="New project"
                title="New project"
                onClick={() => {
                  if (!projectsLocked) onToggleCollapsed?.();
                  startCreating();
                }}
                className="focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-dashed border-line-strong text-fg-subtle hover:border-fg-subtle hover:text-fg"
              >
                <Plus className="size-4" aria-hidden="true" />
              </button>
            )}
            <div aria-hidden="true" className="my-2 w-6 shrink-0 border-t border-line" />
            <Link
              href={`/projects/${encodeURIComponent(DEMO_WORKSPACE_ID)}?entry=demo`}
              title="Dub (demo)"
              aria-label="Dub (demo)"
              aria-current={demoActive ? 'page' : undefined}
              className={railAvatar(demoActive)}
            >
              {demoActive && (
                <span aria-hidden="true" className="absolute -left-3 h-4 w-[3px] rounded-r bg-info-solid" />
              )}
              D
            </Link>
          </div>
          <div onClick={expandOnEmptyClick} aria-hidden="true" className="min-h-2 w-full flex-1 cursor-pointer" />
        </div>

        <div className="flex shrink-0 flex-col items-center gap-1 pt-2">
          <Link href="/settings" aria-label="Settings" title="Settings" className={iconBtnClass}>
            <Settings className="size-4" aria-hidden="true" />
          </Link>
          {signedIn && githubUser ? (
            <button
              type="button"
              onClick={onToggleCollapsed}
              title={`@${githubUser.login}`}
              aria-label={`Account menu for @${githubUser.login}`}
              className="focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-surface-hover"
            >
              {githubUser.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={githubUser.avatarUrl} alt="" className="size-6 rounded-full" />
              ) : (
                <span className="flex size-6 items-center justify-center rounded-full bg-surface-hover text-[11px] font-semibold text-fg-muted">
                  {githubUser.login.slice(0, 1).toUpperCase()}
                </span>
              )}
            </button>
          ) : (
            auth.status === 'ready' && (
              <a href={loginHref} aria-label="Sign in with GitHub" title="Sign in with GitHub" className={iconBtnClass}>
                <Github className="size-4" aria-hidden="true" />
              </a>
            )
          )}
        </div>
      </nav>
    );
  }

  return (
    <nav aria-label="Projects" className="flex min-h-full flex-col">
      {!inDrawer && (
        <div className="flex items-center gap-2 px-3 pb-2 pt-3">
          <Link href="/" className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-md">
            <SignalSpecMark className="size-5 shrink-0 text-fg" />
            <span className="truncate text-[13px] font-semibold tracking-tight text-fg">SignalSpec</span>
          </Link>
          {toggle}
        </div>
      )}

      <div className="flex flex-1 flex-col gap-4 px-2 pb-3">
        <Link
          href="/projects"
          aria-current={isHome ? 'page' : undefined}
          onClick={onNavigate}
          className={cn(
            'focus-ring flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px]',
            isHome ? 'bg-surface font-medium text-fg shadow-paper' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
          )}
        >
          <Home className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Home</span>
        </Link>
        {signedIn && (
          <section aria-label="Your projects">
            <div className="flex items-center justify-between px-1.5 pb-1">
              <h2 tabIndex={-1} data-projects-heading="" className="focus-ring rounded text-meta font-medium text-fg-subtle">
                Projects
              </h2>
              <button
                ref={plusRef}
                type="button"
                aria-label="New project"
                onClick={startCreating}
                className="focus-ring inline-flex size-6 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-hover hover:text-fg"
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            {creating && (
              <form onSubmit={(event) => void createProject(event)} className="mb-1 px-1">
                <input
                  autoFocus
                  aria-label="New project name"
                  placeholder="New project name"
                  value={newName}
                  maxLength={100}
                  disabled={busy}
                  onChange={(event) => setNewName(event.target.value)}
                  onKeyDown={(event) => event.key === 'Escape' && stopCreating()}
                  onBlur={() => !newName.trim() && !busy && stopCreating()}
                  className="focus-ring h-8 w-full rounded-md bg-surface px-2 text-[13px] text-fg shadow-[inset_0_0_0_1px_#D6D3CC] placeholder:text-fg-subtle"
                />
                {createError && (
                  <p role="alert" className="mt-1 text-meta text-danger">
                    {createError}
                  </p>
                )}
              </form>
            )}
            {projects.status === 'loading' && (
              <div role="status" aria-label="Loading projects" className="flex flex-col gap-1.5 px-1.5 pt-1">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-6 animate-progress-pulse rounded-md bg-surface-hover" />
                ))}
              </div>
            )}
            {projects.status === 'error' && (
              <div className="flex items-center gap-2 px-1.5 py-1 text-meta text-fg-muted">
                Couldn’t load projects
                <Button size="sm" variant="ghost" onClick={() => void ctx.reloadProjects()}>
                  Retry
                </Button>
              </div>
            )}
            {projects.status === 'ready' && projects.items.length === 0 && !creating && (
              <p className="px-1.5 py-1 text-meta text-fg-subtle">No projects yet.</p>
            )}
            <ul className="flex flex-col gap-0.5">{projects.items.map((project) => renderProject(project))}</ul>
          </section>
        )}

        <section aria-label="Demo project">
          <h2 className="px-1.5 pb-1 text-meta font-medium text-fg-subtle">Demo</h2>
          <ul className="flex flex-col gap-0.5">{renderProject({ id: DEMO_WORKSPACE_ID, name: 'Dub (demo)', repos: [DEMO_REPO] }, true)}</ul>
        </section>
      </div>

      <div className="sticky bottom-0 flex flex-col gap-1 border-t border-line bg-canvas px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          <CreditMeter status={billing.status} usingOwnKey={usingOwnKey} />
          <Link
            href="/settings"
            onClick={onNavigate}
            className="focus-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-meta text-fg-muted hover:bg-surface-hover hover:text-fg"
          >
            <Settings className="size-3.5" aria-hidden="true" />
            Settings
          </Link>
        </div>
        {signedIn && githubUser ? (
          <details className="relative">
            <summary className="focus-ring flex h-7 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-meta text-fg-muted hover:bg-surface-hover hover:text-fg">
              {githubUser.avatarUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={githubUser.avatarUrl} alt="" className="size-5 rounded-full" />
              )}
              <span className="font-mono">@{githubUser.login}</span>
            </summary>
            <div className="absolute bottom-full left-0 mb-1 flex w-full min-w-[180px] flex-col rounded-lg bg-surface p-1 shadow-overlay">
              <a href={MANAGE_GITHUB_ACCESS_URL} target="_blank" rel="noreferrer" className="focus-ring flex items-center gap-1.5 rounded-md px-2 py-1.5 text-meta text-fg-muted hover:bg-surface-hover hover:text-fg">
                Manage GitHub access
                <ArrowUpRight className="size-3" aria-hidden="true" />
              </a>
              <button type="button" onClick={() => void signOut()} className="focus-ring rounded-md px-2 py-1.5 text-left text-meta text-fg-muted hover:bg-surface-hover hover:text-fg">
                Sign out
              </button>
            </div>
          </details>
        ) : (
          auth.status === 'ready' && (
            <>
              <p className="px-1 text-meta text-fg-subtle">Projects you start without signing in are kept for 24 hours.</p>
              <a href={loginHref} className={buttonClasses('secondary', 'sm')}>
                <Github className="size-3.5" aria-hidden="true" />
                Sign in with GitHub
              </a>
            </>
          )
        )}
      </div>
    </nav>
  );
}
