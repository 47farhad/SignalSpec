import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isProActive, proRequiredResponse } from "@/lib/billing/plan";
import { BILLING, PROJECT_LIMITS } from "@/lib/constants";
import { createProject, listProjectsForUser } from "@/lib/db/firestore";
import type {
  ListProjectsResponse,
  ProjectResponse,
} from "@/types/signalspec";
import {
  mapProjectError,
  normalizeProjectRepoInput,
  ProjectRepoInputSchema,
  requireGitHubSession,
} from "./_helpers";

export const dynamic = "force-dynamic";

const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(PROJECT_LIMITS.MAX_PROJECT_NAME_LENGTH),
  repos: z
    .array(ProjectRepoInputSchema)
    .max(PROJECT_LIMITS.MAX_REPOS_PER_PROJECT * 2)
    .optional(),
  activeLens: z.enum(["balanced", "stop_churn", "quick_wins", "key_accounts"]).optional(),
});

export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = requireGitHubSession(req);
  if (auth.response) return auth.response;

  try {
    const projects = await listProjectsForUser(auth.session.githubUserId);
    return NextResponse.json<ListProjectsResponse>({ projects });
  } catch (err) {
    return mapProjectError(err, "Failed to list projects.", "PROJECT_LIST_FAILED");
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = requireGitHubSession(req);
  if (auth.response) return auth.response;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = CreateProjectSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid project creation payload.",
        code: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  try {
    const repos = (parsed.data.repos ?? []).map(normalizeProjectRepoInput);
    const uid = auth.session.githubUserId;
    if (!(await isProActive(uid))) {
      const existing = await listProjectsForUser(uid);
      if (existing.length >= BILLING.FREE_PROJECT_LIMIT) {
        return proRequiredResponse("projects");
      }
      if (repos.some((r) => r.repoSource === "oauth")) {
        return proRequiredResponse("private_repos");
      }
    }
    const project = await createProject({
      githubUserId: uid,
      name: parsed.data.name,
      repos,
      activeLens: parsed.data.activeLens,
    });
    return NextResponse.json<ProjectResponse>({ project }, { status: 201 });
  } catch (err) {
    return mapProjectError(
      err,
      "Failed to create project.",
      "PROJECT_CREATE_FAILED",
    );
  }
}
