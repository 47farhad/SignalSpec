'use client';

import { createContext, useContext } from 'react';
import type { AuthMeResponse, ProjectListItem, ProjectRepoRef } from '@/types/signalspec';
import type { UseProcessingModeResult } from './useAccountKey';
import type { UseSSEStreamResult } from './useSSEStream';

/** Per-repo index state. `indexed` / `not_indexed` derive from `repoSnapshotPath`; the rest from the client SSE queue. */
export type RepoIndexStatus = 'not_indexed' | 'indexing' | 'indexed' | 'failed';

export interface RepoIndexRun {
  status: 'indexing' | 'failed';
  message?: string;
}

export type ProjectsAuth = { status: 'loading' } | { status: 'ready'; me: AuthMeResponse } | { status: 'unavailable' };

export type ProjectsList = { status: 'loading' | 'error'; items: ProjectListItem[]; error?: string } | { status: 'ready'; items: ProjectListItem[] };

export interface UnseenProjectState {
  hasUnseen: boolean;
  lastProcessedAt: string | null;
}

export interface ProjectsContextValue {
  auth: ProjectsAuth;
  projects: ProjectsList;
  reloadProjects: () => Promise<void>;
  /** Insert or replace a project locally (create / rename / add or remove repo) without a refetch. */
  upsertProject: (project: ProjectListItem) => void;
  removeProject: (projectId: string) => void;
  /** Live index runs keyed by `repoRunKey(projectId, repoFullName)`. */
  indexRuns: Record<string, RepoIndexRun>;
  /** Queues one repo for indexing; returns false when no BYOK key / passcode is present. */
  indexRepo: (projectId: string, repo: ProjectRepoRef) => boolean;
  /** Status card shown in the project detail area. */
  indexStream: UseSSEStreamResult;
  activeIndexKey: string | null;
  hasCredentials: boolean;
  /** Shared account-key + plan/processing-mode state for sidebar and shell consumers. */
  processing: UseProcessingModeResult;
  /** Projects with a local interactive run or observed processing/rebuilding state. */
  processingProjects: Record<string, boolean>;
  setProjectProcessing: (projectId: string, active: boolean) => void;
  /** Exact unseen-change state reported by an opened project's `SinceLastVisitBar`. */
  unseenByProject: Record<string, UnseenProjectState>;
  setProjectUnseen: (projectId: string, hasUnseen: boolean, lastProcessedAt: string | null) => void;
  /** RepoGraph drawer request raised by sidebar repo rows; rendered by the open project (it owns the graphs). */
  repoGraphTarget: { projectId: string; repoFullName: string } | null;
  openRepoGraph: (projectId: string, repoFullName: string) => void;
  closeRepoGraph: () => void;
  settingsProjectId: string | null;
  openSettings: (projectId: string) => void;
  closeSettings: () => void;
}

export const repoRunKey = (projectId: string, repoFullName: string) => `${projectId}::${repoFullName}`;

export function repoStatus(
  projectId: string,
  repo: ProjectRepoRef,
  indexRuns: Record<string, RepoIndexRun>,
): RepoIndexStatus {
  return indexRuns[repoRunKey(projectId, repo.repoFullName)]?.status ?? (repo.repoSnapshotPath ? 'indexed' : 'not_indexed');
}

/** `null` outside `ProjectsShell` (e.g. a lone `WorkspaceShell` in tests): consumers degrade to read-only behaviour. */
export const ProjectsContext = createContext<ProjectsContextValue | null>(null);

export function useProjects(): ProjectsContextValue | null {
  return useContext(ProjectsContext);
}

/** For components that only render inside `ProjectsShell`. */
export function useRequiredProjects(): ProjectsContextValue {
  const ctx = useContext(ProjectsContext);
  if (!ctx) throw new Error('useRequiredProjects must be used inside ProjectsShell.');
  return ctx;
}
