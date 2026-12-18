import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DEMO_WORKSPACE_ID } from "@/lib/constants";
import {
  recordProjectVisit,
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

const VisitBodySchema = z
  .object({
    dismiss: z.boolean().optional(),
  })
  .optional();

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const projectId = id?.trim();
  if (!projectId) {
    return NextResponse.json(
      { error: "Project ID is required.", code: "INVALID_PROJECT_ID" },
      { status: 400 },
    );
  }

  if (projectId === DEMO_WORKSPACE_ID) {
    return NextResponse.json(
      { error: "The demo project is read-only.", code: "WORKSPACE_FORBIDDEN" },
      { status: 403 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);
  if (!ghSession && !anonSession) {
    return NextResponse.json(
      { error: "Authentication is required.", code: "AUTH_REQUIRED" },
      { status: 401 },
    );
  }

  let dismiss = false;
  const rawText = await req.text().catch(() => "");
  if (rawText.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 },
      );
    }
    const parsed = VisitBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid visit payload.", code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }
    dismiss = Boolean(parsed.data?.dismiss);
  }

  try {
    const result = await recordProjectVisit(
      projectId,
      {
        githubUserId: ghSession?.githubUserId,
        anonSessionId: anonSession?.anonSessionId,
      },
      { dismiss },
    );
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof WorkspaceNotFoundError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 404 });
    }
    if (err instanceof WorkspaceExpiredError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 410 });
    }
    if (err instanceof WorkspaceForbiddenError || err instanceof TenantIsolationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 403 });
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to record project visit.",
        ),
        code: "VISIT_RECORD_FAILED",
      },
      { status: 500 },
    );
  }
}
