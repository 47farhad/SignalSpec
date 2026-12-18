import { NextRequest, NextResponse } from "next/server";
import { listProjectsForUser, updateWorkspaceBackground } from "@/lib/db/firestore";
import {
  deleteLLMCredential,
  getLLMCredentialMetadata,
  saveLLMCredential,
} from "@/lib/db/llmCredentials";
import { isForbiddenConsumerOAuthToken } from "@/lib/llm/structuredClient";
import { readGitHubSession } from "@/lib/security/crypto";
import type {
  AccountLLMKeyResponse,
  SavedLLMProviderId,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const KEY_SHAPES: Record<SavedLLMProviderId, RegExp> = {
  anthropic: /^sk-ant-[A-Za-z0-9_-]{16,}$/,
  openai: /^sk-[A-Za-z0-9_-]{16,}$/,
  google: /^AIza[A-Za-z0-9_-]{20,}$/,
};
const MAX_KEY_LENGTH = 512;
const MODEL_ID_REGEX = /^[A-Za-z0-9._:/@-]{1,100}$/;

function errorResponse(status: number, code: string, error: string): NextResponse {
  return NextResponse.json({ error, code }, { status, headers: NO_STORE });
}

function unauthenticated(): NextResponse {
  return errorResponse(
    401,
    "GITHUB_AUTH_REQUIRED",
    "Sign in with GitHub to manage a saved model key.",
  );
}

function ok(body: AccountLLMKeyResponse): NextResponse {
  return NextResponse.json(body, { headers: NO_STORE });
}

function optionalModel(value: unknown): string | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  return typeof value === "string" && MODEL_ID_REGEX.test(value.trim())
    ? value.trim()
    : null;
}

/**
 * A freshly saved key makes the owner's projects processable again: un-pause those paused for
 * KEY_INVALID and clear the tick's "no model" backoff so the next tick picks them up.
 */
async function resumeKeyPausedProjects(githubUserId: string): Promise<void> {
  const projects = await listProjectsForUser(githubUserId);
  await Promise.all(
    projects.map((p) => {
      const bg = p.background;
      if (bg?.state === "paused" && bg.lastError?.code === "KEY_INVALID") {
        return updateWorkspaceBackground(p.id, { state: "idle", lastError: null, retryAt: null, nextEligibleAt: null, skipReason: null });
      }
      if (bg?.skipReason === "no_model") {
        return updateWorkspaceBackground(p.id, { nextEligibleAt: null, skipReason: null });
      }
      return undefined;
    }),
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  const session = readGitHubSession(req);
  if (!session) return unauthenticated();
  return ok({ credential: await getLLMCredentialMetadata(session.githubUserId) });
}

/** Saves (opt-in) an encrypted BYOK key for background ingestion. The key is never echoed. */
export async function PUT(req: NextRequest): Promise<Response> {
  const session = readGitHubSession(req);
  if (!session) return unauthenticated();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(400, "INVALID_JSON", "Invalid JSON request body.");
  }

  const { provider, apiKey, models } = body as Record<string, unknown>;
  if (typeof provider !== "string" || !(provider in KEY_SHAPES)) {
    return errorResponse(
      400,
      "INVALID_PROVIDER",
      "provider must be one of: anthropic, google, openai.",
    );
  }
  const savedProvider = provider as SavedLLMProviderId;
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (isForbiddenConsumerOAuthToken(key)) {
    return errorResponse(
      400,
      "FORBIDDEN_CONSUMER_OAUTH_TOKEN",
      "Consumer claude.ai OAuth session tokens are forbidden. Use a Console API key.",
    );
  }
  if (key.length > MAX_KEY_LENGTH || !KEY_SHAPES[savedProvider].test(key)) {
    return errorResponse(
      400,
      "INVALID_API_KEY",
      `The API key does not look like a valid ${savedProvider} key.`,
    );
  }

  const modelSpec =
    models && typeof models === "object" ? (models as Record<string, unknown>) : {};
  const modelFast = optionalModel(modelSpec.fast);
  const modelDeep = optionalModel(modelSpec.deep);
  if (modelFast === null || modelDeep === null) {
    return errorResponse(400, "INVALID_MODEL", "Model ids must be 1–100 safe characters.");
  }

  const credential = await saveLLMCredential(session.githubUserId, {
    provider: savedProvider,
    apiKey: key,
    modelFast,
    modelDeep,
  });
  await resumeKeyPausedProjects(session.githubUserId);
  return ok({ credential });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const session = readGitHubSession(req);
  if (!session) return unauthenticated();
  await deleteLLMCredential(session.githubUserId);
  return ok({ credential: null });
}
