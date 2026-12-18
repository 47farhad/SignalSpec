import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DEMO_WORKSPACE_ID, STAGE_1_LIMITS } from "@/lib/constants";
import {
  PayloadTooLargeError,
  storeManualFeedbackItems,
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

const StructuredRowSchema = z.object({
  text: z.string(),
  authorId: z.string().nullable().optional(),
  segment: z.enum(["enterprise", "default"]).optional(),
  sourceLabel: z.string().optional(),
});

const StoreFeedbackBodySchema = z.object({
  rawText: z.string().optional(),
  rows: z.array(StructuredRowSchema).optional(),
  sourceLabel: z.string().trim().max(120).optional(),
});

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

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = StoreFeedbackBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid feedback payload.", code: "VALIDATION_ERROR" },
      { status: 400 },
    );
  }

  const hasRawText =
    typeof parsed.data.rawText === "string" && parsed.data.rawText.trim().length > 0;
  const hasRows =
    Array.isArray(parsed.data.rows) &&
    parsed.data.rows.some((r) => r.text.trim().length > 0);
  if (!hasRawText && !hasRows) {
    return NextResponse.json(
      {
        error: "Provide non-empty rawText or structured feedback rows.",
        code: "EMPTY_FEEDBACK_INPUT",
      },
      { status: 400 },
    );
  }

  try {
    const result = await storeManualFeedbackItems(
      projectId,
      {
        githubUserId: ghSession?.githubUserId,
        anonSessionId: anonSession?.anonSessionId,
      },
      parsed.data,
    );
    return NextResponse.json(result, { status: result.added > 0 ? 201 : 200 });
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          maxBytes: STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES,
        },
        { status: 413 },
      );
    }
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
          err instanceof Error ? err.message : "Failed to store feedback.",
        ),
        code: "FEEDBACK_STORE_FAILED",
      },
      { status: 500 },
    );
  }
}
