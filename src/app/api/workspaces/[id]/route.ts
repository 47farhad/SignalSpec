import { NextRequest, NextResponse } from "next/server";
import { createDemoDubWorkspaceSnapshot } from "@/data/demoDubWorkspace";
import { DEMO_WORKSPACE_ID } from "@/lib/constants";
import {
  getHydratedWorkspace,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  readAnonSession,
  readGitHubSession,
  redactSecrets,
} from "@/lib/security/crypto";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!id || id.trim().length === 0) {
    return NextResponse.json(
      { error: "Workspace ID is required.", code: "INVALID_WORKSPACE_ID" },
      { status: 400 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);

  try {
    const hydrated = await getHydratedWorkspace(id, {
      githubUserId: ghSession?.githubUserId,
      anonSessionId: anonSession?.anonSessionId,
    });
    return NextResponse.json(hydrated);
  } catch (err) {
    if (err instanceof WorkspaceNotFoundError) {
      if (id === DEMO_WORKSPACE_ID) {
        return NextResponse.json(createDemoDubWorkspaceSnapshot());
      }
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 404 },
      );
    }
    if (err instanceof WorkspaceExpiredError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 410 },
      );
    }
    if (err instanceof WorkspaceForbiddenError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 403 },
      );
    }
    if (err instanceof TenantIsolationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 403 },
      );
    }

    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to load workspace.",
        ),
        code: "WORKSPACE_LOAD_FAILED",
      },
      { status: 500 },
    );
  }
}
