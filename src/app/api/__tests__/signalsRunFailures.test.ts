import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as runSignalsPost } from "@/app/api/signals/run/route";
import { LLM_HEADERS, SESSION_COOKIES } from "@/lib/constants";
import {
  buildRepoSnapshotKey,
  createProject,
  getHydratedWorkspace,
  listFeedbackItems,
  listWorkspaceSignals,
  resetMemoryDbForTests,
  saveFeedbackItem,
  saveRepoSnapshot,
  updateWorkspaceRepoSnapshot,
} from "@/lib/db/firestore";
import { LLMExecutionError, setMockStructuredGeneratorForTests } from "@/lib/llm/structuredClient";
import { encryptPayload } from "@/lib/security/crypto";
import type { RepoGraph } from "@/types/signalspec";

// Only the deadline test shrinks the interactive run budget; a tiny global budget made the
// other tests race the deadline on slow machines.
const budget = vi.hoisted(() => ({ ms: 240_000 }));
vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return Object.defineProperty({ ...actual }, "INTERACTIVE_RUN_BUDGET_MS", { get: () => budget.ms, enumerable: true });
});

const REPO_GRAPH: RepoGraph = {
  repoFullName: "acme/app",
  defaultBranch: "main",
  commitSha: "abc1234",
  indexerVersion: "v1",
  tokenCount: 1000,
  canonicalManifest: ["src/api/invites.ts"],
  selectedTier1Paths: ["src/api/invites.ts"],
  selectedTier2Paths: [],
  moduleMap: [{ id: "invites", name: "Invites", layer: "backend", paths: ["src/api/invites.ts"], responsibility: "Team invites" }],
  dataModelSummary: "Users, invites",
  architecturalGuardrails: [],
  productCapabilityMap: { productSummary: "Acme SaaS", currentCapabilities: [], explicitNonCapabilities: [] },
};

async function setupProjectWithPending(count: number): Promise<string> {
  const project = await createProject({
    githubUserId: "101",
    name: "Failures",
    repos: [{ repoFullName: "acme/app", repoSource: "public" }],
  });
  const snapPath = await saveRepoSnapshot({
    repoSource: "public",
    snapshotKey: buildRepoSnapshotKey("acme/app", "abc1234"),
    doc: {
      repoFullName: "acme/app",
      commitSha: "abc1234",
      indexerVersion: "v1",
      canonicalManifest: REPO_GRAPH.canonicalManifest,
      repoGraph: REPO_GRAPH,
      tokenCount: 1000,
      createdAt: new Date().toISOString(),
    },
  });
  await updateWorkspaceRepoSnapshot(project.id, "acme/app", snapPath);
  for (let i = 0; i < count; i++) {
    const text = `The invite link expired before teammate ${i} could open it.`;
    await saveFeedbackItem(project.id, {
      id: `fi_${i}`,
      workspaceId: project.id,
      provider: "manual",
      externalId: `fi_${i}`,
      channelName: "Manual Paste",
      text,
      scrubbedText: text,
      authorId: null,
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date().toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: `k_${i}`,
      consumedByRunId: null,
    });
  }
  return project.id;
}

async function runSignals(projectId: string): Promise<string> {
  const cookie = `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload({
    githubUserId: "101",
    githubLogin: "alice",
    accessToken: "ghu_101_1234567890",
    issuedAt: Date.now(),
  })}`;
  const res = await runSignalsPost(
    new NextRequest("http://localhost/api/signals/run", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [LLM_HEADERS.API_KEY]: "sk-ant-api03-testkey1234567890abcdef",
        [LLM_HEADERS.PROVIDER]: "anthropic",
        cookie,
      },
      body: JSON.stringify({ workspaceId: projectId }),
    }),
  );
  expect(res.status).toBe(200);
  return res.text();
}

describe("POST /api/signals/run never marks items processed on failed extraction", () => {
  beforeEach(() => {
    budget.ms = 240_000;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    resetMemoryDbForTests();
  });
  afterEach(() => setMockStructuredGeneratorForTests(null));

  it("leaves items pending, records lastError, and ends the stream with an error when Stage 1 output is truncated", async () => {
    const projectId = await setupProjectWithPending(4);
    setMockStructuredGeneratorForTests(async () => {
      throw new LLMExecutionError("LLM output hit the token limit before completing; result discarded.", {
        code: "LLM_OUTPUT_TRUNCATED",
        retryable: false,
      });
    });

    const body = await runSignals(projectId);
    expect(body).toContain("event: error");
    expect(body).toContain("LLM_OUTPUT_TRUNCATED");
    expect(body).not.toContain("event: complete");

    expect((await listFeedbackItems(projectId)).map((i) => i.status)).toEqual(Array(4).fill("pending"));
    expect(await listWorkspaceSignals(projectId)).toHaveLength(0);
    const { background } = (await getHydratedWorkspace(projectId, { githubUserId: "101" })).workspace;
    expect(background?.state).toBe("retrying");
    expect(background?.lastError?.message).toContain("token limit");
    expect(background?.lastProcessedCount ?? 0).toBe(0);
  });

  it("stops at the interactive run deadline, leaves items pending, and ends the stream with RUN_TIMEOUT", async () => {
    budget.ms = 40;
    const projectId = await setupProjectWithPending(2);
    setMockStructuredGeneratorForTests(
      <T>(args: { abortSignal?: AbortSignal }) =>
        new Promise<T>((_resolve, reject) => {
          args.abortSignal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );

    const body = await runSignals(projectId);
    expect(body).toContain("event: error");
    expect(body).toContain("RUN_TIMEOUT");
    expect(body).not.toContain("event: complete");
    expect((await listFeedbackItems(projectId)).map((i) => i.status)).toEqual(["pending", "pending"]);
    expect(await listWorkspaceSignals(projectId)).toHaveLength(0);
  });
});
