import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { addRepoToProject, removeRepoFromProject } from "@/lib/db/firestore";
import type { ProjectResponse } from "@/types/signalspec";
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

  try {
    const normalized = normalizeProjectRepoInput(parsed.data);
    const project = await addRepoToProject(
      id,
      auth.session.githubUserId,
      normalized,
    );
    return NextResponse.json<ProjectResponse>({ project });
  } catch (err) {
    return mapProjectError(
      err,
      "Failed to add repository to project.",
      "PROJECT_ADD_REPO_FAILED",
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
