import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockVerifyIdToken, mockListPending, mockProcessPending, mockIsProActive, mockConsumeHostedAI } = vi.hoisted(() => ({
  mockVerifyIdToken: vi.fn(),
  mockListPending: vi.fn(),
  mockProcessPending: vi.fn(),
  mockIsProActive: vi.fn<(uid: string) => Promise<boolean>>(async () => true),
  mockConsumeHostedAI: vi.fn(),
}));

vi.mock("@/lib/billing/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/plan")>();
  return { ...actual, isProActive: mockIsProActive };
});

vi.mock("@/lib/billing/hostedAI", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/hostedAI")>();
  return { ...actual, consumeHostedAI: mockConsumeHostedAI };
});

vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    verifyIdToken = mockVerifyIdToken;
  },
}));

vi.mock("@/lib/ingest", () => ({
  listWorkspacesWithPendingFeedback: mockListPending,
  processPendingFeedback: mockProcessPending,
}));

import { DELETE, GET, PUT } from "@/app/api/account/llm-key/route";
import { POST as tickPost } from "@/app/api/internal/ingest-tick/route";
import { HostedAIError } from "@/lib/billing/hostedAI";
import { DEFAULT_PROVIDER_MODELS, INGEST_TICK_LIMITS, SESSION_COOKIES } from "@/lib/constants";
import { acquireIngestLease, releaseIngestLease } from "@/lib/db/ingestLeases";
import {
  createProject,
  getProjectForUser,
  listMemoryDbPathsForTests,
  resetMemoryDbForTests,
  updateWorkspaceBackground,
} from "@/lib/db/firestore";
import { saveLLMCredential } from "@/lib/db/llmCredentials";
import { encryptPayload } from "@/lib/security/crypto";
import type { GitHubSessionPayload } from "@/types/signalspec";

const USER = "777001";
const KEY = "sk-ant-api03-accountroutekey1234567890";
const AUDIENCE = "https://signalspec.example/api/internal/ingest-tick";
const SA_EMAIL = "signalspec-scheduler@signalspec-prod.iam.gserviceaccount.com";

const originalEnv = { ...process.env };

function sessionCookie(githubUserId = USER): string {
  const payload: GitHubSessionPayload = {
    githubUserId,
    githubLogin: `user${githubUserId}`,
    accessToken: `ghu_token_${githubUserId}_1234567890`,
    issuedAt: Date.now(),
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

function req(
  url: string,
  init: { method?: string; cookie?: string; body?: unknown; auth?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.cookie = init.cookie;
  if (init.auth) headers.authorization = init.auth;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(`http://127.0.0.1:3000${url}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const tick = (auth = "Bearer good") =>
  tickPost(req("/api/internal/ingest-tick", { method: "POST", auth }));

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.K_SERVICE;
  process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  process.env.INGEST_TICK_AUDIENCE = AUDIENCE;
  process.env.INGEST_TICK_SA_EMAIL = SA_EMAIL;
  resetMemoryDbForTests();
  mockVerifyIdToken.mockReset().mockImplementation(
    async ({ idToken, audience }: { idToken: string; audience: string }) => {
      if (audience !== AUDIENCE || idToken === "invalid") throw new Error("bad token");
      const email = idToken === "wrong-email" ? "someone@example.com" : SA_EMAIL;
      return { getPayload: () => ({ email, email_verified: true }) };
    },
  );
  mockListPending.mockReset().mockResolvedValue([]);
  mockProcessPending.mockReset().mockImplementation(async (workspaceId: string) => ({
    workspaceId,
    processedItems: 1,
    newSignals: 1,
    newIssueIds: [],
    updatedIssueIds: [],
  }));
  mockIsProActive.mockReset().mockResolvedValue(true);
  mockConsumeHostedAI.mockReset().mockResolvedValue({
    ctx: {
      provider: "vertex",
      apiKey: "",
      modelFast: DEFAULT_PROVIDER_MODELS.vertex.fast,
      modelDeep: DEFAULT_PROVIDER_MODELS.vertex.deep,
      usedFallbackKey: false,
    },
    refund: vi.fn(async () => {}),
  });
});

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("/api/account/llm-key", () => {
  it("returns 401 for every method when signed out", async () => {
    for (const handler of [GET, PUT, DELETE]) {
      const res = await handler(
        req("/api/account/llm-key", { method: "PUT", body: { provider: "anthropic", apiKey: KEY } }),
      );
      expect(res.status).toBe(401);
    }
  });

  it("saves, reads, and deletes without ever returning the key or ciphertext", async () => {
    const cookie = sessionCookie();
    const put = await PUT(
      req("/api/account/llm-key", {
        method: "PUT",
        cookie,
        body: { provider: "anthropic", apiKey: KEY, models: { deep: "claude-x" } },
      }),
    );
    expect(put.status).toBe(200);
    const putText = await put.text();
    expect(putText).not.toContain(KEY);
    expect(putText).not.toContain("ciphertext");
    expect(JSON.parse(putText).credential).toMatchObject({
      provider: "anthropic",
      keyLast4: KEY.slice(-4),
      modelDeep: "claude-x",
    });

    const get = await GET(req("/api/account/llm-key", { cookie }));
    const getText = await get.text();
    expect(getText).not.toContain(KEY);
    expect(getText).not.toContain("ciphertext");
    expect(JSON.parse(getText).credential.provider).toBe("anthropic");

    // Another account sees nothing.
    const other = await GET(req("/api/account/llm-key", { cookie: sessionCookie("888") }));
    expect((await other.json()).credential).toBeNull();

    const del = await DELETE(req("/api/account/llm-key", { method: "DELETE", cookie }));
    expect((await del.json()).credential).toBeNull();
    expect((await (await GET(req("/api/account/llm-key", { cookie }))).json()).credential).toBeNull();
  });

  it("un-pauses only KEY_INVALID projects of the owner when a new key is saved", async () => {
    const cookie = sessionCookie();
    const at = new Date().toISOString();
    const keyPaused = await createProject({ githubUserId: USER, name: "Key paused" });
    const rateLimitedPaused = await createProject({ githubUserId: USER, name: "Rate-limited paused" });
    const foreign = await createProject({ githubUserId: "888", name: "Foreign" });
    const noModel = await createProject({ githubUserId: USER, name: "No model backoff" });
    await updateWorkspaceBackground(noModel.id, {
      nextEligibleAt: new Date(Date.now() + 3_600_000).toISOString(),
      skipReason: "no_model",
    });
    await updateWorkspaceBackground(keyPaused.id, {
      state: "paused",
      lastError: { code: "KEY_INVALID", message: "rejected", at },
    });
    await updateWorkspaceBackground(rateLimitedPaused.id, {
      state: "paused",
      lastError: { code: "RATE_LIMITED", message: "rate limited", at },
    });
    await updateWorkspaceBackground(foreign.id, {
      state: "paused",
      lastError: { code: "KEY_INVALID", message: "rejected", at },
    });

    const put = await PUT(
      req("/api/account/llm-key", { method: "PUT", cookie, body: { provider: "anthropic", apiKey: KEY } }),
    );
    expect(put.status).toBe(200);

    expect((await getProjectForUser(keyPaused.id, USER)).background).toMatchObject({
      state: "idle",
      lastError: null,
    });
    expect((await getProjectForUser(rateLimitedPaused.id, USER)).background?.state).toBe("paused");
    expect((await getProjectForUser(foreign.id, "888")).background?.state).toBe("paused");
    expect((await getProjectForUser(noModel.id, USER)).background).toMatchObject({
      nextEligibleAt: null,
      skipReason: null,
    });
  });

  it("rejects consumer OAuth tokens, malformed keys, bad providers, and bad models without echoing input", async () => {
    const cookie = sessionCookie();
    const cases: Array<[unknown, string]> = [
      [{ provider: "anthropic", apiKey: "sk-ant-oat01-consumer-oauth-token-123456" }, "FORBIDDEN_CONSUMER_OAUTH_TOKEN"],
      [{ provider: "anthropic", apiKey: "not-a-key-but-long-enough-123" }, "INVALID_API_KEY"],
      [{ provider: "google", apiKey: KEY }, "INVALID_API_KEY"],
      [{ provider: "vertex", apiKey: KEY }, "INVALID_PROVIDER"],
      [{ provider: "openai", apiKey: "sk-proj-abcdefghijklmnop1234", models: { fast: "bad model" } }, "INVALID_MODEL"],
    ];
    for (const [body, code] of cases) {
      const res = await PUT(req("/api/account/llm-key", { method: "PUT", cookie, body }));
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text).code).toBe(code);
      expect(text).not.toContain((body as { apiKey: string }).apiKey);
    }
    expect((await (await GET(req("/api/account/llm-key", { cookie }))).json()).credential).toBeNull();
  });
});

describe("POST /api/internal/ingest-tick", () => {
  it("rejects missing, invalid, wrong-audience, and wrong-email tokens", async () => {
    expect((await tickPost(req("/api/internal/ingest-tick", { method: "POST" }))).status).toBe(401);
    expect((await tick("Bearer invalid")).status).toBe(401);
    expect((await tick("Basic good")).status).toBe(401);
    expect((await tick("Bearer wrong-email")).status).toBe(403);

    process.env.INGEST_TICK_AUDIENCE = "https://evil.example/api/internal/ingest-tick";
    expect((await tick()).status).toBe(401);
    expect(mockListPending).not.toHaveBeenCalled();
  });

  it("returns 503 when the scheduler identity is not configured", async () => {
    delete process.env.INGEST_TICK_SA_EMAIL;
    expect((await tick()).status).toBe(503);
  });

  it("skips non-Pro projects with plan_required backoff and processes Pro projects with saved key or hosted AI", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    mockIsProActive.mockImplementation(async (uid: string) => uid !== "555");
    const freeProj = await createProject({
      githubUserId: "555",
      name: "Free",
      repos: [{ repoFullName: "acme/free", repoSource: "public" }],
    });
    mockListPending.mockResolvedValue([
      { workspaceId: "ws_saved", ownerGithubUserId: USER },
      { workspaceId: "ws_hosted", ownerGithubUserId: "888" },
      { workspaceId: freeProj.id, ownerGithubUserId: "555" },
    ]);

    const res = await tick();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const body = JSON.parse(text);
    expect(body.counts).toEqual({ processed: 2, skipped_plan: 1 });
    expect(mockListPending).toHaveBeenCalledWith(INGEST_TICK_LIMITS.MAX_CANDIDATES_PER_TICK);
    expect(mockProcessPending).toHaveBeenCalledTimes(2);
    expect(mockConsumeHostedAI).toHaveBeenCalledTimes(1);
    expect(mockConsumeHostedAI).toHaveBeenCalledWith({
      githubUserId: "888",
      kind: "analysis",
    });

    const [savedWs, savedLlm, savedOpts] = mockProcessPending.mock.calls[0];
    expect(savedWs).toBe("ws_saved");
    expect(savedLlm).toMatchObject({ provider: "anthropic", apiKey: KEY });
    expect(savedOpts.maxItems).toBe(INGEST_TICK_LIMITS.MAX_ITEMS_PER_PROJECT);
    expect(savedOpts.deadlineMs).toBeLessThanOrEqual(Date.now() + INGEST_TICK_LIMITS.PER_PROJECT_BUDGET_MS);

    const [hostedWs, hostedLlm] = mockProcessPending.mock.calls[1];
    expect(hostedWs).toBe("ws_hosted");
    expect(hostedLlm).toMatchObject({
      provider: "vertex",
      apiKey: "",
      modelFast: DEFAULT_PROVIDER_MODELS.vertex.fast,
      modelDeep: DEFAULT_PROVIDER_MODELS.vertex.deep,
    });

    const freeAfter = await getProjectForUser(freeProj.id, "555");
    expect(freeAfter.background?.skipReason).toBe("plan_required");
    expect(Date.parse(freeAfter.background?.nextEligibleAt ?? "")).toBeGreaterThan(Date.now());
  });

  it("caps projects per tick and enforces the per-project daily run cap", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    mockListPending.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({ workspaceId: `ws_${i}`, ownerGithubUserId: USER })),
    );
    for (let i = 0; i < INGEST_TICK_LIMITS.MAX_RUNS_PER_PROJECT_PER_DAY; i++) {
      await acquireIngestLease("ws_0", `old_${i}`);
      await releaseIngestLease("ws_0", `old_${i}`);
    }

    const body = await (await tick()).json();
    expect(body.results).toHaveLength(INGEST_TICK_LIMITS.MAX_PROJECTS_PER_TICK + 1);
    expect(body.results[0]).toEqual({ workspaceId: "ws_0", status: "daily_cap" });
    expect(body.counts).toEqual({
      daily_cap: 1,
      processed: INGEST_TICK_LIMITS.MAX_PROJECTS_PER_TICK,
    });
    expect(mockProcessPending).toHaveBeenCalledTimes(INGEST_TICK_LIMITS.MAX_PROJECTS_PER_TICK);
  });

  it("does not starve behind 20 capped/unindexed projects, skips leasing unindexed ones, and records backoff", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    mockConsumeHostedAI.mockRejectedValue(
      new HostedAIError(429, "HOSTED_AI_DAILY_LIMIT", "pro", "Daily cap hit."),
    );
    const noModelProj = await createProject({
      githubUserId: "555",
      name: "No Model",
      repos: [{ repoFullName: "acme/nm", repoSource: "public" }],
    });
    const unindexedProj = await createProject({
      githubUserId: USER,
      name: "Unindexed",
      repos: [{ repoFullName: "acme/unidx", repoSource: "public" }],
    });
    const runnableProj = await createProject({
      githubUserId: USER,
      name: "Runnable",
      repos: [{ repoFullName: "acme/run", repoSource: "public" }],
    });

    mockListPending.mockResolvedValue([
      { workspaceId: noModelProj.id, ownerGithubUserId: "555", hasIndexedRepo: true },
      ...Array.from({ length: 19 }, (_, i) => ({
        workspaceId: `ws_nm_${i}`,
        ownerGithubUserId: "555",
        hasIndexedRepo: true,
      })),
      { workspaceId: unindexedProj.id, ownerGithubUserId: USER, hasIndexedRepo: false },
      { workspaceId: runnableProj.id, ownerGithubUserId: USER, hasIndexedRepo: true },
    ]);

    const body = await (await tick()).json();
    expect(body.counts).toEqual({
      skipped_no_model: 20,
      skipped_unindexed: 1,
      processed: 1,
    });
    expect(mockProcessPending).toHaveBeenCalledTimes(1);
    expect(mockProcessPending.mock.calls[0][0]).toBe(runnableProj.id);

    // Unindexed projects never acquire a lease / consume runsToday.
    expect(
      listMemoryDbPathsForTests().some(
        (p) => p.includes("ingestState/lease") && p.includes(unindexedProj.id),
      ),
    ).toBe(false);

    // Backoff metadata is stamped on skipped workspace docs.
    const nmAfter = await getProjectForUser(noModelProj.id, "555");
    expect(nmAfter.background?.skipReason).toBe("no_model");
    expect(Date.parse(nmAfter.background?.nextEligibleAt ?? "")).toBeGreaterThan(Date.now());

    const unidxAfter = await getProjectForUser(unindexedProj.id, USER);
    expect(unidxAfter.background?.skipReason).toBe("repo_not_indexed");
    expect(Date.parse(unidxAfter.background?.nextEligibleAt ?? "")).toBeGreaterThan(Date.now());
  });

  it("never processes a project twice under overlapping ticks", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    mockListPending.mockResolvedValue([{ workspaceId: "ws_shared", ownerGithubUserId: USER }]);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mockProcessPending.mockImplementationOnce(async (workspaceId: string) => {
      await gate;
      return { workspaceId, processedItems: 1, newSignals: 0, newIssueIds: [], updatedIssueIds: [] };
    });

    const first = tick();
    await vi.waitFor(() => expect(mockProcessPending).toHaveBeenCalledTimes(1));
    const second = await (await tick()).json();
    release();
    const firstBody = await (await first).json();

    expect(second.counts).toEqual({ locked: 1 });
    expect(firstBody.counts).toEqual({ processed: 1 });
    expect(mockProcessPending).toHaveBeenCalledTimes(1);

    // Lease is released afterwards, so the next tick can run.
    expect((await (await tick()).json()).counts).toEqual({ processed: 1 });
  });

  it("reports pipeline errors redacted and marks a rejected saved key", async () => {
    await saveLLMCredential(USER, { provider: "anthropic", apiKey: KEY });
    mockListPending.mockResolvedValue([{ workspaceId: "ws_err", ownerGithubUserId: USER }]);
    const { LLMExecutionError } = await import("@/lib/llm/structuredClient");
    mockProcessPending.mockRejectedValueOnce(
      new LLMExecutionError(`invalid api key ${KEY}`, { status: 401, code: "LLM_AUTH_ERROR" }),
    );

    const text = await (await tick()).text();
    expect(JSON.parse(text).counts).toEqual({ error: 1 });
    expect(text).not.toContain(KEY);

    const meta = await (await GET(req("/api/account/llm-key", { cookie: sessionCookie() }))).json();
    expect(meta.credential.lastError).toMatch(/rejected the saved key/);
    expect(typeof meta.credential.rejectedAt).toBe("string");
  });
});
