import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isProActive, proRequiredResponse } from "@/lib/billing/plan";
import {
  addRepoToProject,
  getProjectForUser,
  removeRepoFromProject,
} from "@/lib/db/firestore";
import {
  GitHubApiError,
  GitHubReauthRequiredError,
  resolveGitHubRepoMetadata,
} from "@/lib/repo/github";
import {
  attachGitHubSessionCookie,
  clearGitHubSessionCookie,
  redactSecrets,
} from "@/lib/security/crypto";
import type { GitHubSessionPayload, ProjectResponse } from "@/types/signalspec";
import {
  mapProjectError,
  normalizeProjectRepoInput,
  ProjectRepoInputSchema,
  requireGitHubSession,
} from "../../_helpers";

export const dynamic = "force-dynamic";

const RemoveRepoSchema = z.object({
  repoFullName: z.string().trim().min(1).max(200),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = requireGitHubSession(req);
  if (auth.response) return auth.response;

  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json(
      { error: "Project ID is required.", code: "INVALID_PROJECT_ID" },
      { status: 400 },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = ProjectRepoInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid repository payload.",
        code: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  let refreshedSession: GitHubSessionPayload | null = null;

  try {
    const normalized = normalizeProjectRepoInput(parsed.data);
    // Verify project ownership before checking plan gate or calling GitHub.
    await getProjectForUser(id, auth.session.githubUserId);

    if (
      normalized.repoSource === "oauth" &&
      !(await isProActive(auth.session.githubUserId))
    ) {
      return proRequiredResponse("private_repos");
    }

    if (normalized.repoSource === "public" || normalized.repoSource === "oauth") {
      try {
        const resolved = await resolveGitHubRepoMetadata({
          repoFullName: normalized.repoFullName,
          repoSource: normalized.repoSource,
          session: auth.session,
          onSessionRefreshed: (updated) => {
            refreshedSession = updated;
          },
        });
        normalized.repoFullName = resolved.fullName;
        normalized.defaultBranch = resolved.defaultBranch;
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
              { error: redactSecrets(err.message), code: err.code },
              { status: err.status === 404 ? 404 : 502 },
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
                  : "Failed to verify repository with GitHub.",
              ),
              code: "GITHUB_LOOKUP_FAILED",
            },
            { status: 502 },
          ),
          refreshedSession,
        );
      }
    }

    const project = await addRepoToProject(
      id,
      auth.session.githubUserId,
      normalized,
    );
    return attachGitHubSessionCookie(
      NextResponse.json<ProjectResponse>({ project }),
      refreshedSession,
    );
  } catch (err) {
    return attachGitHubSessionCookie(
      mapProjectError(
        err,
        "Failed to add repository to project.",
        "PROJECT_ADD_REPO_FAILED",
      ),
      refreshedSession,
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = requireGitHubSession(req);
  if (auth.response) return auth.response;

  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json(
      { error: "Project ID is required.", code: "INVALID_PROJECT_ID" },
      { status: 400 },
    );
  }

  let candidateName: string | null =
    req.nextUrl.searchParams.get("repoFullName");

  if (!candidateName) {
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 },
      );
    }

    const parsed = RemoveRepoSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "repoFullName (owner/repo) is required.",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      );
    }
    candidateName = parsed.data.repoFullName;
  } else {
    const parsed = RemoveRepoSchema.safeParse({ repoFullName: candidateName });
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "repoFullName (owner/repo) is required.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 },
      );
    }
    candidateName = parsed.data.repoFullName;
  }

  try {
    const project = await removeRepoFromProject(
      id,
      auth.session.githubUserId,
      candidateName,
    );
    return NextResponse.json<ProjectResponse>({ project });
  } catch (err) {
    return mapProjectError(
      err,
      "Failed to remove repository from project.",
      "PROJECT_REMOVE_REPO_FAILED",
    );
  }
}
