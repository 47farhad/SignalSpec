import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { PROJECT_LIMITS } from "@/lib/constants";
import {
  deleteProject,
  getProjectForUser,
  renameProject,
} from "@/lib/db/firestore";
import type {
  DeleteProjectResponse,
  ProjectResponse,
} from "@/types/signalspec";
import { mapProjectError, requireGitHubSession } from "../_helpers";

export const dynamic = "force-dynamic";

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH),
});

export async function GET(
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

  try {
    const project = await getProjectForUser(id, auth.session.githubUserId);
    return NextResponse.json<ProjectResponse>({ project });
  } catch (err) {
    return mapProjectError(err, "Failed to load project.", "PROJECT_LOAD_FAILED");
  }
}

export async function PATCH(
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

  const parsed = UpdateProjectSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid project update payload.",
        code: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  try {
    const project = await renameProject(
      id,
      auth.session.githubUserId,
      parsed.data.name,
    );
    return NextResponse.json<ProjectResponse>({ project });
  } catch (err) {
    return mapProjectError(
      err,
      "Failed to update project.",
      "PROJECT_UPDATE_FAILED",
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

  try {
    await deleteProject(id, auth.session.githubUserId);
    return NextResponse.json<DeleteProjectResponse>({ deleted: true, id });
  } catch (err) {
    return mapProjectError(
      err,
      "Failed to delete project.",
      "PROJECT_DELETE_FAILED",
    );
  }
}
