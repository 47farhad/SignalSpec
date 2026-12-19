import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isProActive, proRequiredResponse } from "@/lib/billing/plan";
import { BILLING } from "@/lib/constants";
import { createWorkspace, listProjectsForUser } from "@/lib/db/firestore";
import {
  createAnonSessionPayload,
  InvalidPublicGitHubUrlError,
  parsePublicGitHubRepoUrl,
  readAnonSession,
  readGitHubSession,
  redactSecrets,
  writeAnonSessionCookie,
} from "@/lib/security/crypto";
import type { CreateWorkspaceRequest } from "@/types/signalspec";

export const dynamic = "force-dynamic";

const CreateWorkspaceSchema = z.object({
  repoSource: z.enum(["public", "oauth", "local"]),
  repoFullName: z.string().trim().min(1).max(200).optional(),
  repoUrl: z.string().trim().min(1).max(300).optional(),
  activeLens: z.enum(["balanced", "stop_churn", "quick_wins", "key_accounts"]).optional(),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = CreateWorkspaceSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid workspace creation payload.",
        code: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  const payload = parsed.data as Partial<CreateWorkspaceRequest> & {
    repoSource: CreateWorkspaceRequest["repoSource"];
  };

  const ghSession = readGitHubSession(req);
  let canonicalRepoFullName: string;

  try {
    if (payload.repoSource === "public") {
      const candidateUrl =
        payload.repoUrl ||
        (payload.repoFullName
          ? `https://github.com/${payload.repoFullName}`
          : "");
      if (!candidateUrl) {
        return NextResponse.json(
          {
            error: "A valid public GitHub repository URL or owner/repo is required.",
            code: "MISSING_REPO_URL",
          },
          { status: 400 },
        );
      }
      canonicalRepoFullName = parsePublicGitHubRepoUrl(candidateUrl).fullName;
    } else if (payload.repoSource === "oauth") {
      if (!ghSession) {
        return NextResponse.json(
          {
            error: "GitHub sign-in is required to create a private repository workspace.",
            code: "GITHUB_AUTH_REQUIRED",
          },
          { status: 401 },
        );
      }
      if (!payload.repoFullName) {
        return NextResponse.json(
          {
            error: "repoFullName (owner/repo) is required for private repositories.",
            code: "MISSING_REPO_FULL_NAME",
          },
          { status: 400 },
        );
      }
      canonicalRepoFullName = parsePublicGitHubRepoUrl(
        `https://github.com/${payload.repoFullName}`,
      ).fullName;
      if (!(await isProActive(ghSession.githubUserId))) {
        return proRequiredResponse("private_repos");
      }
    } else {
      // repoSource === "local"
      if (process.env.NODE_ENV === "production") {
        return NextResponse.json(
          {
            error: "Local filesystem repositories are disabled in production.",
            code: "LOCAL_REPO_DISABLED_IN_PROD",
          },
          { status: 403 },
        );
      }
      canonicalRepoFullName = payload.repoFullName || "local/repo";
    }
  } catch (err) {
    if (err instanceof InvalidPublicGitHubUrlError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Invalid repository target.",
        ),
        code: "INVALID_REPO_TARGET",
      },
      { status: 400 },
    );
  }

  try {
    let ownerType: "github" | "anon";
    let ownerId: string;
    let anonSessionToWrite = null;

    if (ghSession) {
      if (
        !(await isProActive(ghSession.githubUserId)) &&
        (await listProjectsForUser(ghSession.githubUserId)).length >= BILLING.FREE_PROJECT_LIMIT
      ) {
        return proRequiredResponse("projects");
      }
      ownerType = "github";
      ownerId = ghSession.githubUserId;
    } else {
      const existingAnon = readAnonSession(req);
      if (existingAnon) {
        ownerType = "anon";
        ownerId = existingAnon.anonSessionId;
      } else {
        const freshAnon = createAnonSessionPayload();
        ownerType = "anon";
        ownerId = freshAnon.anonSessionId;
        anonSessionToWrite = freshAnon;
      }
    }

    const workspace = await createWorkspace({
      ownerType,
      ownerId,
      repoSource: payload.repoSource,
      repoFullName: canonicalRepoFullName,
      activeLens: payload.activeLens ?? "balanced",
    });

    const res = NextResponse.json({ workspace }, { status: 201 });
    if (anonSessionToWrite) {
      writeAnonSessionCookie(res, anonSessionToWrite);
    }
    return res;
  } catch (err) {
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to create workspace.",
        ),
        code: "WORKSPACE_CREATE_FAILED",
      },
      { status: 500 },
    );
  }
}
