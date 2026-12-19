import { NextRequest, NextResponse } from "next/server";
import { isProActive, proRequiredResponse } from "@/lib/billing/plan";
import { BILLING, STAGE_1_LIMITS } from "@/lib/constants";
import {
  createProject,
  createWorkspace,
  deleteProject,
  getWorkspaceWithAccessCheck,
  listFeedbackItems,
  listProjectsForUser,
  PayloadTooLargeError as FirestorePayloadTooLargeError,
  storeManualFeedbackItems,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import {
  PayloadTooLargeError as EnginePayloadTooLargeError,
  scrubFeedbackInput,
} from "@/lib/engine";
import {
  createAnonSessionPayload,
  InvalidPublicGitHubUrlError,
  parsePublicGitHubRepoUrl,
  readAnonSession,
  readGitHubSession,
  redactSecrets,
  writeAnonSessionCookie,
} from "@/lib/security/crypto";
import type {
  AnonSessionPayload,
  ProjectRepoRef,
  TryRequest,
  TryResponse,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

const PASTED_SOURCE_LABEL = "Pasted feedback";

function invalidTry(message: string): NextResponse {
  return NextResponse.json(
    { error: message, code: "INVALID_TRY_REQUEST" },
    { status: 400 },
  );
}

function mapWorkspaceError(err: unknown): NextResponse {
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
      error: redactSecrets(err instanceof Error ? err.message : "Failed to load project."),
      code: "WORKSPACE_LOAD_FAILED",
    },
    { status: 500 },
  );
}

function resolveOwner(req: NextRequest): {
  ownerType: "github" | "anon";
  ownerId: string;
  anonSessionToWrite: AnonSessionPayload | null;
} {
  const ghSession = readGitHubSession(req);
  if (ghSession) {
    return {
      ownerType: "github",
      ownerId: ghSession.githubUserId,
      anonSessionToWrite: null,
    };
  }
  const existingAnon = readAnonSession(req);
  if (existingAnon) {
    return {
      ownerType: "anon",
      ownerId: existingAnon.anonSessionId,
      anonSessionToWrite: null,
    };
  }
  const freshAnon = createAnonSessionPayload();
  return {
    ownerType: "anon",
    ownerId: freshAnon.anonSessionId,
    anonSessionToWrite: freshAnon,
  };
}

async function createTargetProject(params: {
  ownerType: "github" | "anon";
  ownerId: string;
  name: string;
  repoFullName: string | null;
}) {
  const repos: ProjectRepoRef[] = params.repoFullName
    ? [
        {
          repoFullName: params.repoFullName,
          repoSource: "public",
          repoSnapshotPath: null,
          addedAt: new Date().toISOString(),
        },
      ]
    : [];

  if (params.ownerType === "github") {
    return createProject({
      githubUserId: params.ownerId,
      name: params.name,
      repos: params.repoFullName
        ? [{ repoFullName: params.repoFullName, repoSource: "public" }]
        : [],
      activeLens: "balanced",
    });
  }

  return createWorkspace({
    ownerType: "anon",
    ownerId: params.ownerId,
    name: params.name,
    repos,
    repoSource: "public",
    repoFullName: params.repoFullName ?? "",
    repoSnapshotPath: null,
    activeLens: "balanced",
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: TryRequest;
  try {
    body = (await req.json()) as TryRequest;
  } catch {
    return invalidTry("Invalid JSON request body.");
  }

  const rawText = typeof body?.rawText === "string" ? body.rawText : "";
  const hasRawText = rawText.trim().length > 0;
  const fromProjectId =
    typeof body?.fromProjectId === "string" ? body.fromProjectId.trim() : "";
  const hasFromProject = fromProjectId.length > 0;
  const rawRepoUrl =
    typeof body?.repoUrl === "string" ? body.repoUrl.trim() : "";

  if (hasRawText === hasFromProject) {
    return invalidTry("Provide exactly one of rawText or fromProjectId.");
  }
  if (hasFromProject && !rawRepoUrl) {
    return invalidTry("repoUrl is required when connecting a repository.");
  }

  let canonicalRepoFullName: string | null = null;
  let repoName: string | null = null;
  if (rawRepoUrl) {
    try {
      const parsed = parsePublicGitHubRepoUrl(rawRepoUrl);
      canonicalRepoFullName = parsed.fullName;
      repoName = parsed.repo;
    } catch (err) {
      if (err instanceof InvalidPublicGitHubUrlError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: 400 },
        );
      }
      return invalidTry("Invalid public GitHub repository URL.");
    }
  }

  const ghSession = readGitHubSession(req);
  const existingAnon = readAnonSession(req);
  const callerViewer = {
    githubUserId: ghSession?.githubUserId,
    anonSessionId: existingAnon?.anonSessionId,
  };

  if (hasFromProject) {
    let oldWorkspace;
    try {
      oldWorkspace = await getWorkspaceWithAccessCheck(fromProjectId, callerViewer);
    } catch (err) {
      return mapWorkspaceError(err);
    }

    if (oldWorkspace.repos.length > 0) {
      return NextResponse.json(
        {
          error: "This project already has a repository connected.",
          code: "PROJECT_HAS_REPO",
        },
        { status: 400 },
      );
    }

    if (ghSession && !(await isProActive(ghSession.githubUserId))) {
      const existing = await listProjectsForUser(ghSession.githubUserId);
      if (
        existing.filter((p) => p.id !== fromProjectId).length >=
        BILLING.FREE_PROJECT_LIMIT
      ) {
        return proRequiredResponse("projects");
      }
    }

    const oldItems = await listFeedbackItems(fromProjectId);
    const rows = oldItems
      .filter((item) => item.text.trim().length > 0)
      .map((item) => ({
        text: item.text,
        authorId: item.authorId,
        segment: item.segment,
        sourceLabel: item.sourceLabel || PASTED_SOURCE_LABEL,
      }));

    const owner = resolveOwner(req);
    const newViewer =
      owner.ownerType === "github"
        ? { githubUserId: owner.ownerId }
        : { anonSessionId: owner.ownerId };

    try {
      const newWorkspace = await createTargetProject({
        ownerType: owner.ownerType,
        ownerId: owner.ownerId,
        name: repoName || "My feedback",
        repoFullName: canonicalRepoFullName,
      });

      let pendingCount = 0;
      if (rows.length > 0) {
        const stored = await storeManualFeedbackItems(newWorkspace.id, newViewer, {
          rows,
          sourceLabel: PASTED_SOURCE_LABEL,
        });
        pendingCount = stored.pendingCount;
      }

      if (oldWorkspace.ownerType === "github" && ghSession) {
        await deleteProject(fromProjectId, ghSession.githubUserId);
      }

      const payload: TryResponse = {
        projectId: newWorkspace.id,
        repo: newWorkspace.repos[0] ?? null,
        pendingCount,
      };
      const res = NextResponse.json(payload, { status: 201 });
      if (owner.anonSessionToWrite) {
        writeAnonSessionCookie(res, owner.anonSessionToWrite);
      }
      return res;
    } catch (err) {
      return NextResponse.json(
        {
          error: redactSecrets(
            err instanceof Error ? err.message : "Failed to connect repository.",
          ),
          code: "TRY_CREATE_FAILED",
        },
        { status: 500 },
      );
    }
  }

  // Raw feedback mode
  if (ghSession && !(await isProActive(ghSession.githubUserId))) {
    const existing = await listProjectsForUser(ghSession.githubUserId);
    if (existing.length >= BILLING.FREE_PROJECT_LIMIT) {
      return proRequiredResponse("projects");
    }
  }

  try {
    const scrubCheck = scrubFeedbackInput({
      rawText,
      defaultSourceLabel: PASTED_SOURCE_LABEL,
    });
    if (scrubCheck.scrubbedBuffer.trim().length === 0) {
      return NextResponse.json(
        {
          error:
            "No substantive customer feedback remained after stripping greetings, signatures, and low-signal replies.",
          code: "EMPTY_FEEDBACK_AFTER_SCRUB",
        },
        { status: 400 },
      );
    }
  } catch (err) {
    if (err instanceof EnginePayloadTooLargeError) {
      return NextResponse.json(
        {
          error: "That’s more than 150 KB. Paste a smaller batch.",
          code: err.code,
          byteLength: err.byteLength,
          maxBytes: err.maxBytes,
        },
        { status: 413 },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to scrub feedback input.",
        ),
        code: "FEEDBACK_SCRUB_ERROR",
      },
      { status: 400 },
    );
  }

  const owner = resolveOwner(req);
  const viewer =
    owner.ownerType === "github"
      ? { githubUserId: owner.ownerId }
      : { anonSessionId: owner.ownerId };

  try {
    const workspace = await createTargetProject({
      ownerType: owner.ownerType,
      ownerId: owner.ownerId,
      name: repoName || "My feedback",
      repoFullName: canonicalRepoFullName,
    });

    const stored = await storeManualFeedbackItems(workspace.id, viewer, {
      rawText,
      sourceLabel: PASTED_SOURCE_LABEL,
    });

    const payload: TryResponse = {
      projectId: workspace.id,
      repo: workspace.repos[0] ?? null,
      pendingCount: stored.pendingCount,
    };
    const res = NextResponse.json(payload, { status: 201 });
    if (owner.anonSessionToWrite) {
      writeAnonSessionCookie(res, owner.anonSessionToWrite);
    }
    return res;
  } catch (err) {
    if (err instanceof FirestorePayloadTooLargeError) {
      return NextResponse.json(
        {
          error: "That’s more than 150 KB. Paste a smaller batch.",
          code: err.code,
          maxBytes: STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES,
        },
        { status: 413 },
      );
    }
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to create project.",
        ),
        code: "TRY_CREATE_FAILED",
      },
      { status: 500 },
    );
  }
}
