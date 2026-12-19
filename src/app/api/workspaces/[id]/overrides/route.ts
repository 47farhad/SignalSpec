import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  applyWorkspaceOverrides,
  PayloadTooLargeError,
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
import type { WorkspaceOverridesPatchRequest } from "@/types/signalspec";

export const dynamic = "force-dynamic";

const SignalUserOverridesSchema = z.object({
  type: z
    .enum(["churn_risk", "blocker", "workflow_friction", "feature_request"])
    .optional(),
  segment: z.enum(["enterprise", "default"]).optional(),
  capabilityRelation: z
    .enum([
      "bug_in_existing_flow",
      "missing_capability",
      "user_misunderstanding",
    ])
    .optional(),
  mappedModules: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  excluded: z.boolean().optional(),
});

const ClusterMutationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("merge"),
    sourceClusterId: z.string().min(1),
    targetClusterId: z.string().min(1),
  }),
  z.object({
    action: z.literal("split"),
    sourceClusterId: z.string().min(1),
    signalIds: z.array(z.string().min(1)).min(1),
    targetClusterId: z.string().min(1).optional(),
    newClusterTitle: z.string().trim().min(1).max(160).optional(),
    newClusterSummary: z.string().trim().min(1).max(500).optional(),
  }),
  z.object({
    action: z.literal("update_modules"),
    clusterId: z.string().min(1),
    mappedModules: z.array(z.string().trim().min(1).max(300)).max(50),
  }),
]);

const SpecSelectionPatchSchema = z.object({
  selectedOptionTier: z.enum(["A", "B", "C"]).nullable().optional(),
  activeGateChoices: z.record(z.string(), z.enum(["A", "B"])).optional(),
});

const WorkspaceOverridesPatchSchema = z.object({
  activeLens: z.enum(["balanced", "stop_churn", "quick_wins", "key_accounts"]).optional(),
  signalOverrides: z.record(z.string(), SignalUserOverridesSchema).optional(),
  clusterMutations: z.array(ClusterMutationSchema).max(50).optional(),
  specSelections: z.record(z.string(), SpecSelectionPatchSchema).optional(),
});

export async function PATCH(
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

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const parsed = WorkspaceOverridesPatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid workspace overrides payload.",
        code: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  const ghSession = readGitHubSession(req);
  const anonSession = readAnonSession(req);

  try {
    const updated = await applyWorkspaceOverrides(
      id,
      {
        githubUserId: ghSession?.githubUserId,
        anonSessionId: anonSession?.anonSessionId,
      },
      parsed.data as WorkspaceOverridesPatchRequest,
    );
    return NextResponse.json(updated);
  } catch (err) {
    if (err instanceof WorkspaceNotFoundError) {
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
    if (
      err instanceof WorkspaceForbiddenError ||
      err instanceof TenantIsolationError
    ) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 403 },
      );
    }
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 413 },
      );
    }

    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error
            ? err.message
            : "Failed to persist workspace overrides.",
        ),
        code: "WORKSPACE_OVERRIDES_FAILED",
      },
      { status: 500 },
    );
  }
}
