import { NextRequest, NextResponse } from "next/server";
import { PROJECT_LIMITS } from "@/lib/constants";
import {
  getProjectForUser,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import { type ExistingRepoSeed, suggestRepos } from "@/lib/engine";
import {
  GitHubApiError,
  GitHubReauthRequiredError,
  listAllAccessibleRepos,
} from "@/lib/repo/github";
import {
  attachGitHubSessionCookie,
  clearGitHubSessionCookie,
  readGitHubSession,
  redactSecrets,
} from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  ProjectDoc,
  RepoSuggestionsResponse,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

function parseLimit(raw: string | null): number {
  if (!raw) return PROJECT_LIMITS.DEFAULT_REPO_SUGGESTIONS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return PROJECT_LIMITS.DEFAULT_REPO_SUGGESTIONS;
  }
  return Math.min(parsed, PROJECT_LIMITS.MAX_REPO_SUGGESTIONS);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const ghSession = readGitHubSession(req);
  if (!ghSession) {
    return NextResponse.json(
      {
        error: "GitHub authentication is required to fetch repository suggestions.",
        code: "GITHUB_AUTH_REQUIRED",
      },
      { status: 401 },
    );
  }

  const projectId = req.nextUrl.searchParams.get("projectId")?.trim() || "";
  const explicitName = req.nextUrl.searchParams.get("name")?.trim() || "";
  const query = req.nextUrl.searchParams.get("q")?.trim() || undefined;
  const limit = parseLimit(req.nextUrl.searchParams.get("limit"));

  let project: ProjectDoc | null = null;
  if (projectId) {
    try {
      project = await getProjectForUser(projectId, ghSession.githubUserId);
    } catch (err) {
      if (err instanceof WorkspaceNotFoundError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: 404 },
        );
      }
      if (err instanceof WorkspaceForbiddenError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: 403 },
        );
      }
      return NextResponse.json(
        {
          error: redactSecrets(
            err instanceof Error ? err.message : "Failed to load project.",
          ),
          code: "PROJECT_LOAD_FAILED",
        },
        { status: 500 },
      );
    }
  }

  let refreshedSession: GitHubSessionPayload | null = null;

  try {
    const allRepos = await listAllAccessibleRepos(ghSession, {
      onSessionRefreshed: (updated) => {
        refreshedSession = updated;
      },
    });

    const repoByLowerName = new Map(
      allRepos.map((repo) => [repo.fullName.toLowerCase(), repo]),
    );

    const existingRepos: ExistingRepoSeed[] = (project?.repos ?? []).map(
      (ref) => {
        const match = repoByLowerName.get(ref.repoFullName.toLowerCase());
        if (match) return match;
        return {
          fullName: ref.repoFullName,
          owner: ref.repoFullName.split("/")[0] || "",
          language: null,
          topics: [],
        };
      },
    );

    const projectName = explicitName || project?.name || "";
    const result = suggestRepos({
      candidates: allRepos,
      projectName,
      existingRepos,
      query,
      limit,
    });

    return attachGitHubSessionCookie(
      NextResponse.json<RepoSuggestionsResponse>(result),
      refreshedSession,
    );
  } catch (err) {
    if (err instanceof GitHubReauthRequiredError) {
      const res = NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 },
      );
      clearGitHubSessionCookie(res);
      return res;
    }

    if (err instanceof GitHubApiError) {
      return attachGitHubSessionCookie(
        NextResponse.json(
          {
            error: redactSecrets(err.message),
            code: err.code,
          },
          { status: err.status >= 400 && err.status < 600 ? err.status : 502 },
        ),
        refreshedSession,
      );
    }

    return attachGitHubSessionCookie(
      NextResponse.json(
        {
          error: redactSecrets(
            err instanceof Error
              ? err.message
              : "Failed to load repository suggestions.",
          ),
          code: "REPO_SUGGESTIONS_FAILED",
        },
        { status: 500 },
      ),
      refreshedSession,
    );
  }
}
