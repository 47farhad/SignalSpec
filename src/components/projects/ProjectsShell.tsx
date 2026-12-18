'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { Menu } from 'lucide-react';
import type { IndexRepoRequest, ProjectDoc, ProjectRepoRef } from '@/types/signalspec';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { useAuthMe } from '@/components/landing/LandingHeader';
import { DrawerShell, cn } from '@/components/ui';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { useSSEStream } from '@/hooks/useSSEStream';
import {
  ProjectsContext,
  repoRunKey,
  type ProjectsContextValue,
  type ProjectsList,
  type RepoIndexRun,
} from '@/hooks/useProjects';
import { projectsApi } from './projectsApi';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';
import { ProjectsSidebar } from './ProjectsSidebar';

interface IndexJob {
  key: string;
  projectId: string;
  repo: ProjectRepoRef;
}

const byRecentlyUpdated = (a: ProjectDoc, b: ProjectDoc) => b.updatedAt.localeCompare(a.updatedAt);

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** App shell for `/projects/**`: owns auth, the project list, the per-repo index queue and the settings dialog. */
export function ProjectsShell({ children }: { children: ReactNode }) {
  const auth = useAuthMe();
  const { projectId: routeProjectId } = useParams<{ projectId?: string }>();
  const { hasActiveKey, hasPasscode } = useBYOKKeys();
  const hasCredentials = hasActiveKey || hasPasscode;
  const indexStream = useSSEStream();
  const { runStream } = indexStream;

  const [projects, setProjects] = useState<ProjectsList>({ status: 'loading', items: [] });
  const [indexRuns, setIndexRuns] = useState<Record<string, RepoIndexRun>>({});
  const [activeIndexKey, setActiveIndexKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [settingsProjectId, setSettingsProjectId] = useState<string | null>(null);
  const [repoGraphTarget, setRepoGraphTarget] = useState<ProjectsContextValue['repoGraphTarget']>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const authenticated = auth.status === 'ready' && auth.me.authenticated;

  const reloadProjects = useCallback(async () => {
    try {
      const { projects: items } = await projectsApi.list();
      setProjects({ status: 'ready', items: [...items].sort(byRecentlyUpdated) });
    } catch (err) {
      setProjects((prev) => ({ status: 'error', items: prev.items, error: err instanceof Error ? err.message : 'Couldn’t load projects.' }));
    }
  }, []);

  useEffect(() => {
    if (auth.status === 'loading') return;
    if (authenticated) void reloadProjects();
    else setProjects({ status: 'ready', items: [] });
  }, [auth.status, authenticated, reloadProjects]);

  const upsertProject = useCallback((project: ProjectDoc) => {
    setProjects((prev) => ({
      status: 'ready',
      items: [project, ...prev.items.filter((p) => p.id !== project.id)].sort(byRecentlyUpdated),
    }));
  }, []);

  const removeProject = useCallback((projectId: string) => {
    setProjects((prev) => ({ status: 'ready', items: prev.items.filter((p) => p.id !== projectId) }));
  }, []);

  // ---- Index queue: repos index one at a time, in the order they were queued ----

  const queueRef = useRef<IndexJob[]>([]);
  /** Keys that are queued or running (dedupes repeated clicks). */
  const pendingRef = useRef(new Set<string>());
  const runningRef = useRef(false);

  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    for (let job = queueRef.current.shift(); job; job = queueRef.current.shift()) {
      setActiveIndexKey(job.key);
      const body: IndexRepoRequest = { projectId: job.projectId, repoSource: job.repo.repoSource, repoFullName: job.repo.repoFullName };
      const fail = (message: string) => {
        setIndexRuns((prev) => ({ ...prev, [job.key]: { status: 'failed', message } }));
        setAnnouncement(`${job.repo.repoFullName} indexing failed`);
      };
      const ok = await runStream('/api/repos/index', body, { onError: (error) => fail(error.message) });
      pendingRef.current.delete(job.key);
      if (!ok) {
        setIndexRuns((prev) => (prev[job.key]?.status === 'indexing' ? { ...prev, [job.key]: { status: 'failed', message: 'Indexing stopped.' } } : prev));
        continue;
      }
      setIndexRuns((prev) => {
        const next = { ...prev };
        delete next[job.key];
        return next;
      });
      setAnnouncement(`${job.repo.repoFullName} indexed`);
      void reloadProjects();
    }
    setActiveIndexKey(null);
    runningRef.current = false;
  }, [runStream, reloadProjects]);

  const indexRepo = useCallback(
    (projectId: string, repo: ProjectRepoRef) => {
      if (!hasCredentials) return false;
      const key = repoRunKey(projectId, repo.repoFullName);
      if (pendingRef.current.has(key)) return true;
      pendingRef.current.add(key);
      queueRef.current.push({ key, projectId, repo });
      setIndexRuns((prev) => ({ ...prev, [key]: { status: 'indexing' } }));
      void pump();
      return true;
    },
    [hasCredentials, pump],
  );

  const value = useMemo<ProjectsContextValue>(
    () => ({
      auth,
      projects,
      reloadProjects,
      upsertProject,
      removeProject,
      indexRuns,
      indexRepo,
      indexStream,
      activeIndexKey,
      hasCredentials,
      repoGraphTarget,
      openRepoGraph: (projectId, repoFullName) => setRepoGraphTarget({ projectId, repoFullName }),
      closeRepoGraph: () => setRepoGraphTarget(null),
      settingsProjectId,
      openSettings: setSettingsProjectId,
      closeSettings: () => setSettingsProjectId(null),
    }),
    [auth, projects, reloadProjects, upsertProject, removeProject, indexRuns, indexRepo, indexStream, activeIndexKey, hasCredentials, repoGraphTarget, settingsProjectId],
  );

  // `[` collapses the sidebar (same guards as the lens shortcuts).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== '[' || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      setCollapsed((v) => !v);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const routeProject = projects.items.find((p) => p.id === routeProjectId);
  const routeProjectName = routeProjectId === DEMO_WORKSPACE_ID ? 'Dub (demo)' : routeProject?.name;
  const settingsProject = projects.items.find((p) => p.id === settingsProjectId) ?? null;

  return (
    <ProjectsContext.Provider value={value}>
      <div className="flex h-screen bg-canvas">
        <aside className={cn('hidden shrink-0 overflow-y-auto border-r border-line bg-canvas lg:block', collapsed ? 'w-[52px]' : 'w-[248px]')}>
          <ProjectsSidebar collapsed={collapsed} onToggleCollapsed={() => setCollapsed((v) => !v)} />
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-13 shrink-0 items-center gap-2 border-b border-line px-3 lg:hidden">
            <button
              type="button"
              aria-label="Open projects"
              onClick={() => setDrawerOpen(true)}
              className="focus-ring inline-flex size-8 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
            >
              <Menu className="size-4" aria-hidden="true" />
            </button>
            <span className="truncate text-[13px] font-medium text-fg">{routeProjectName ?? 'SignalSpec'}</span>
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        </div>
      </div>

      <DrawerShell open={drawerOpen} onClose={() => setDrawerOpen(false)} side="left" width="md" title="Projects">
        <ProjectsSidebar onNavigate={() => setDrawerOpen(false)} />
      </DrawerShell>
      <ProjectSettingsDialog project={settingsProject} onClose={value.closeSettings} />
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </ProjectsContext.Provider>
  );
}
