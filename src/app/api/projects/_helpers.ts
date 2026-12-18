import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  ProjectRepoLimitError,
  ProjectRepoNotFoundError,
  type ProjectRepoSeed,
  ProjectValidationError,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  InvalidPublicGitHubUrlError,
  parsePublicGitHubRepoUrl,
  readGitHubSession,
  redactSecrets,
} from "@/lib/security/crypto";
import type { GitHubSessionPayload, ProjectRepoInput } from "@/types/signalspec";

export const ProjectRepoInputSchema = z.object({
  repoSource: z.enum(["public", "oauth", "local"]),
  repoFullName: z.string().trim().min(1).max(200).optional(),
  repoUrl: z.string().trim().min(1).max(300).optional(),
  defaultBranch: z.string().trim().min(1).max(120).optional(),
});

export function requireGitHubSession(
  req: NextRequest,
):
  | { session: GitHubSessionPayload; response?: undefined }
  | { session?: undefined; response: NextResponse } {
  const session = readGitHubSession(req);
  if (!session) {
    return {
      response: NextResponse.json(
        {
          error: "GitHub authentication is required.",
          code: "GITHUB_AUTH_REQUIRED",
        },
        { status: 401 },
      ),
    };
  }
  return { session };
}

export class LocalRepoDisabledError extends Error {
  readonly status = 403;
  readonly code = "LOCAL_REPO_DISABLED_IN_PROD";

  constructor() {
    super("Local filesystem repositories are disabled in production.");
    this.name = "LocalRepoDisabledError";
  }
}

/**
 * Validates and normalizes a repository input using the strict SSRF-safe
 * `GITHUB_PUBLIC_REPO_REGEX` parser for GitHub repositories.
 */
export function normalizeProjectRepoInput(
  input: ProjectRepoInput,
): ProjectRepoSeed {
  if (input.repoSource === "public") {
    const candidateUrl =
      input.repoUrl?.trim() ||
      (input.repoFullName?.trim()
        ? `https://github.com/${input.repoFullName.trim()}`
        : "");
    if (!candidateUrl) {
      throw new ProjectValidationError(
        "A valid public GitHub repository URL or owner/repo is required.",
      );
    }
    const parsed = parsePublicGitHubRepoUrl(candidateUrl);
    return {
      repoSource: "public",
      repoFullName: parsed.fullName,
      defaultBranch: input.defaultBranch?.trim() || undefined,
    };
  }

  if (input.repoSource === "oauth") {
    const rawName = input.repoFullName?.trim();
    if (!rawName) {
      throw new ProjectValidationError(
        "repoFullName (owner/repo) is required for private repositories.",
      );
    }
    const parsed = parsePublicGitHubRepoUrl(`https://github.com/${rawName}`);
    return {
      repoSource: "oauth",
      repoFullName: parsed.fullName,
      defaultBranch: input.defaultBranch?.trim() || undefined,
    };
  }

  if (process.env.NODE_ENV === "production") {
    throw new LocalRepoDisabledError();
  }

  const rawLocal = input.repoFullName?.trim() || "local/repo";
  const parsed = parsePublicGitHubRepoUrl(`https://github.com/${rawLocal}`);
  return {
    repoSource: "local",
    repoFullName: parsed.fullName,
    defaultBranch: input.defaultBranch?.trim() || undefined,
  };
}

export function mapProjectError(
  err: unknown,
  fallbackMessage: string,
  fallbackCode: string,
): NextResponse {
  if (
    err instanceof WorkspaceNotFoundError ||
    err instanceof ProjectRepoNotFoundError
  ) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 404 },
    );
  }
  if (
    err instanceof WorkspaceForbiddenError ||
    err instanceof TenantIsolationError ||
    err instanceof LocalRepoDisabledError
  ) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 403 },
    );
  }
  if (err instanceof WorkspaceExpiredError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 410 },
    );
  }
  if (
    err instanceof ProjectRepoLimitError ||
    err instanceof ProjectValidationError ||
    err instanceof InvalidPublicGitHubUrlError
  ) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 400 },
    );
  }

  return NextResponse.json(
    {
      error: redactSecrets(
        err instanceof Error ? err.message : fallbackMessage,
      ),
      code: fallbackCode,
    },
    { status: 500 },
  );
}
