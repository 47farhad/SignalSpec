import type {
  DeleteProjectResponse,
  ListProjectsResponse,
  ProjectRepoInput,
  ProjectResponse,
  ProjectsOverviewResponse,
  RepoSuggestionsResponse,
} from '@/types/signalspec';

/** GitHub App installation page where users grant SignalSpec access to more repositories. */
export const MANAGE_GITHUB_ACCESS_URL = `https://github.com/apps/${process.env.NEXT_PUBLIC_GITHUB_APP_SLUG || 'signalspec'}/installations/new`;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }

  /** The GitHub session is missing or expired. */
  get needsSignIn(): boolean {
    return this.status === 401;
  }
}

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Couldn’t reach the SignalSpec API.', 0);
  }
  const json = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  if (!res.ok) {
    const message = typeof json?.error === 'string' ? json.error : `Request failed (HTTP ${res.status}).`;
    throw new ApiError(message, res.status, typeof json?.code === 'string' ? json.code : undefined);
  }
  return json as T;
}

const projectUrl = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

export const projectsApi = {
  list: () => request<ListProjectsResponse>('/api/projects'),
  overview: () => request<ProjectsOverviewResponse>('/api/projects/overview'),
  create: (name: string) => request<ProjectResponse>('/api/projects', 'POST', { name }),
  rename: (id: string, name: string) => request<ProjectResponse>(projectUrl(id), 'PATCH', { name }),
  remove: (id: string) => request<DeleteProjectResponse>(projectUrl(id), 'DELETE'),
  addRepo: (id: string, repo: ProjectRepoInput) => request<ProjectResponse>(`${projectUrl(id)}/repos`, 'POST', repo),
  removeRepo: (id: string, repoFullName: string) => request<ProjectResponse>(`${projectUrl(id)}/repos`, 'DELETE', { repoFullName }),
  suggestions: (projectId: string, limit: number, q?: string) => {
    const params = new URLSearchParams({ projectId, limit: String(limit) });
    const trimmed = q?.trim();
    if (trimmed) params.set('q', trimmed);
    return request<RepoSuggestionsResponse>(`/api/repos/suggestions?${params.toString()}`);
  },
};
