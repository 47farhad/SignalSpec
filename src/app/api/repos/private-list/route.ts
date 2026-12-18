import { NextRequest, NextResponse } from "next/server";
import {
  GitHubApiError,
  GitHubReauthRequiredError,
  listAccessiblePrivateRepos,
} from "@/lib/repo/github";
import {
  attachGitHubSessionCookie,
  clearGitHubSessionCookie,
  readGitHubSession,
  redactSecrets,
} from "@/lib/security/crypto";
import type { GitHubSessionPayload } from "@/types/signalspec";

export const dynamic = "force-dynamic";

function getManageInstallUrl(): string {
  const slug = process.env.NEXT_PUBLIC_GITHUB_APP_SLUG?.trim();
  if (slug) {
    return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
  }
  return "https://github.com/settings/installations";
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const ghSession = readGitHubSession(req);
  if (!ghSession) {
    return NextResponse.json(
      {
        error: "GitHub authentication is required to list private repositories.",
        code: "GITHUB_AUTH_REQUIRED",
      },
      { status: 401 },
    );
  }

  let refreshedSession: GitHubSessionPayload | null = null;

  try {
    const repos = await listAccessiblePrivateRepos(ghSession, (updated) => {
      refreshedSession = updated;
    });

    return attachGitHubSessionCookie(
      NextResponse.json({
        repos,
        manageInstallUrl: getManageInstallUrl(),
      }),
      refreshedSession,
    );
  } catch (err) {
    if (err instanceof GitHubReauthRequiredError) {
      const res = NextResponse.json(
        {
          error: err.message,
          code: err.code,
        },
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
              : "Failed to load accessible GitHub repositories.",
          ),
          code: "GITHUB_PRIVATE_LIST_FAILED",
        },
        { status: 500 },
      ),
      refreshedSession,
    );
  }
}
