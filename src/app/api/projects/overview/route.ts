import { NextRequest, NextResponse } from "next/server";
import { getProjectOverview, listProjectsForUser } from "@/lib/db/firestore";
import type {
  ProjectOverview,
  ProjectsOverviewResponse,
} from "@/types/signalspec";
import { mapProjectError, requireGitHubSession } from "../_helpers";

export const dynamic = "force-dynamic";

const OVERVIEW_CONCURRENCY = 4;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = requireGitHubSession(req);
  if (auth.response) return auth.response;

  try {
    const projects = await listProjectsForUser(auth.session.githubUserId);
    const overviews: ProjectOverview[] = [];
    const failed: string[] = [];

    for (let i = 0; i < projects.length; i += OVERVIEW_CONCURRENCY) {
      const chunk = projects.slice(i, i + OVERVIEW_CONCURRENCY);
      const results = await Promise.allSettled(
        chunk.map((project) =>
          getProjectOverview(project.id, auth.session.githubUserId),
        ),
      );
      for (let j = 0; j < results.length; j++) {
        const result = results[j];
        if (result.status === "fulfilled") {
          overviews.push(result.value);
        } else {
          failed.push(chunk[j].id);
        }
      }
    }

    return NextResponse.json<ProjectsOverviewResponse>({ overviews, failed });
  } catch (err) {
    return mapProjectError(
      err,
      "Failed to load project overviews.",
      "PROJECT_OVERVIEW_FAILED",
    );
  }
}
