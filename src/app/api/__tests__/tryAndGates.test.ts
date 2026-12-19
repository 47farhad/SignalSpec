import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockIsProActive, mockConsumeHostedAI, mockGetFilesBatch } = vi.hoisted(() => ({
  mockIsProActive: vi.fn(async () => false),
  mockConsumeHostedAI: vi.fn(),
  mockGetFilesBatch: vi.fn(async () => [
    { path: "src/billing/export.ts", content: "export const a = 1;", byteSize: 19, truncated: false, lineCount: 1 },
  ]),
}));

vi.mock("@/lib/repo/github", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/repo/github")>();
  return {
    ...actual,
    createPublicGitHubProvider: () => ({
      getTreeAndHead: vi.fn(),
      getFilesBatch: mockGetFilesBatch,
    }),
  };
});

vi.mock("@/lib/billing/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/plan")>();
  return { ...actual, isProActive: mockIsProActive };
});

vi.mock("@/lib/billing/hostedAI", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/hostedAI")>();
  return { ...actual, consumeHostedAI: mockConsumeHostedAI };
});

import { POST as solvePost } from "@/app/api/clusters/[id]/solve/route";
import { POST as signalsRunPost } from "@/app/api/signals/run/route";
import { POST as tryPost } from "@/app/api/try/route";
import { POST as workspacesPost } from "@/app/api/workspaces/route";
import { HostedAIError } from "@/lib/billing/hostedAI";
import {
  DEFAULT_PROVIDER_MODELS,
  INDEXER_VERSION,
  LLM_HEADERS,
  SESSION_COOKIES,
  STAGE_1_LIMITS,
} from "@/lib/constants";
import {
  buildRepoSnapshotKey,
  createWorkspace,
  getHydratedWorkspace,
  getWorkspaceWithAccessCheck,
  listFeedbackItems,
  resetMemoryDbForTests,
  resolveRepoSnapshotPath,
  saveRepoSnapshot,
  saveSignalRun,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import { setMockStructuredGeneratorForTests } from "@/lib/llm/structuredClient";
import { encryptPayload } from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  RepoGraph,
  SignalRunDoc,
  TryResponse,
} from "@/types/signalspec";

const SAMPLE_FEEDBACK =
  "Enterprise customer Acme cannot export CSV invoices from the billing settings page and says they will churn if it is not fixed this week.";

function makeGhCookie(githubUserId = "401", githubLogin = "alice"): string {
  const payload: GitHubSessionPayload = {
    githubUserId,
    githubLogin,
    accessToken: `ghu_token_${githubUserId}_1234567890`,
    issuedAt: Date.now(),
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

function makeReq(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`http://127.0.0.1:3000${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function extractCookiePair(res: Response, name: string): string | null {
  const cookies = res.headers.getSetCookie?.() ?? [];
  for (const c of cookies) {
    const first = c.split(";")[0]?.trim();
    if (first?.startsWith(`${name}=`)) return first;
  }
  const single = res.headers.get("set-cookie") ?? "";
  const match = new RegExp(`(${name}=[^;]+)`).exec(single);
  return match ? match[1] : null;
}

async function seedIndexedWorkspaceForSolve(ownerId = "401") {
  const repoFullName = "acme/web";
  const commitSha = "abc1234567890";
  const snapshotKey = buildRepoSnapshotKey(repoFullName, commitSha, INDEXER_VERSION);
  const repoGraph: RepoGraph = {
    repoFullName,
    defaultBranch: "main",
    commitSha,
    indexerVersion: INDEXER_VERSION,
    tokenCount: 500,
    canonicalManifest: ["src/billing/export.ts", "package.json"],
    selectedTier1Paths: ["package.json"],
    selectedTier2Paths: ["src/billing/export.ts"],
    moduleMap: [
      {
        id: "billing-export",
        name: "Billing Export",
        layer: "auth_billing",
        paths: ["src/billing/export.ts"],
        responsibility: "Exports invoices.",
      },
    ],
    dataModelSummary: "Invoices table.",
    architecturalGuardrails: ["Verify permissions."],
    productCapabilityMap: {
      productSummary: "Billing app.",
      currentCapabilities: [],
      explicitNonCapabilities: [],
    },
  };
  const snapshotPath = await saveRepoSnapshot({
    repoSource: "public",
    snapshotKey,
    doc: {
      repoFullName,
      commitSha,
      indexerVersion: INDEXER_VERSION,
      canonicalManifest: repoGraph.canonicalManifest,
      repoGraph,
      tokenCount: 500,
      createdAt: new Date().toISOString(),
    },
  });
  const ws = await createWorkspace({
    ownerType: "github",
    ownerId,
    repoSource: "public",
    repoFullName,
    repoSnapshotPath: snapshotPath,
  });
  const run: SignalRunDoc = {
    id: "run_1",
    scrubbedInputHash: "hash_1",
    extractorVersion: "v1",
    repoContextFingerprint: snapshotPath,
    rawInputTruncated: SAMPLE_FEEDBACK,
    scrubbedBuffer: SAMPLE_FEEDBACK,
    offsetMap: [{ scrubbedStart: 0, scrubbedEnd: SAMPLE_FEEDBACK.length, rawStart: 0, rawEnd: SAMPLE_FEEDBACK.length }],
    authorDedupVerified: true,
    signalUnits: [
      {
        id: "S-01",
        verbatimQuote: "cannot export CSV invoices",
        authorId: "ops@acme.io",
        segment: "enterprise",
        sourceLabel: "Pasted feedback",
        type: "churn_risk",
        sentiment: "churn_risk",
        capabilityRelation: "missing_capability",
        mappedModules: ["src/billing/export.ts"],
        sourceOffset: [0, 26],
        verified: true,
        duplicateOfId: null,
      },
    ],
    clusters: [
      {
        id: "CL-01",
        slug: "csv-export",
        title: "CSV invoice export",
        summary: "Customers cannot export CSV invoices.",
        signalIds: ["S-01"],
        mappedModules: ["src/billing/export.ts"],
        dominantCapabilityRelation: "missing_capability",
        contradiction: null,
        provisionalEffort: {
          score: 2,
          stage: "provisional",
          uniqueModuleCount: 1,
          baseScore: 1,
          touchesSchemaOrDb: false,
          touchesAuthOrBilling: true,
          spansFrontendAndBackend: false,
        },
        verifiedEffort: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    createdAt: new Date().toISOString(),
  };
  await saveSignalRun(ws.id, run);
  return { ws, snapshotPath: resolveRepoSnapshotPath({ repoSource: "public", snapshotKey }) };
}

describe("WS-B: /api/try, repo-less pipeline, solve metering & Pro gates", () => {
  const originalEnv = { ...process.env };
  let mockRefund: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    resetMemoryDbForTests();
    setMockStructuredGeneratorForTests(null);
    mockIsProActive.mockReset().mockResolvedValue(false);
    mockRefund = vi.fn(async () => {});
    mockConsumeHostedAI.mockReset().mockResolvedValue({
      ctx: {
        provider: "vertex",
        apiKey: "",
        modelFast: DEFAULT_PROVIDER_MODELS.vertex.fast,
        modelDeep: DEFAULT_PROVIDER_MODELS.vertex.deep,
        usedFallbackKey: false,
      },
      refund: mockRefund,
    });
  });

  afterEach(() => {
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it("anon POST /api/try sets the anon cookie and creates a repo-less workspace", async () => {
    const res = await tryPost(
      makeReq("/api/try", { rawText: SAMPLE_FEEDBACK }),
    );
    expect(res.status).toBe(201);
    const anonCookie = extractCookiePair(res, SESSION_COOKIES.ANON_SESSION_COOKIE);
    expect(anonCookie).toBeTruthy();

    const body = (await res.json()) as TryResponse;
    expect(body.repo).toBeNull();
    expect(body.pendingCount).toBeGreaterThan(0);

    const hydrated = await getHydratedWorkspace(body.projectId, {
      anonSessionId: (await (async () => {
        const { readAnonSession } = await import("@/lib/security/crypto");
        return readAnonSession(makeReq("/api/try", {}, { cookie: anonCookie! }))!.anonSessionId;
      })()),
    });
    expect(hydrated.workspace.ownerType).toBe("anon");
    expect(hydrated.workspace.name).toBe("My feedback");
    expect(hydrated.workspace.repos).toEqual([]);
    const items = await listFeedbackItems(body.projectId);
    expect(items[0]?.sourceLabel).toBe("Pasted feedback");
  });

  it("validates /api/try inputs cleanly", async () => {
    expect((await tryPost(makeReq("/api/try", {}))).status).toBe(400);
    expect(
      (await tryPost(makeReq("/api/try", { rawText: SAMPLE_FEEDBACK, fromProjectId: "ws_1", repoUrl: "https://github.com/dubinc/dub" }))).status,
    ).toBe(400);
    expect(
      (await tryPost(makeReq("/api/try", { fromProjectId: "ws_1" }))).status,
    ).toBe(400);
    expect(
      (await tryPost(makeReq("/api/try", { rawText: SAMPLE_FEEDBACK, repoUrl: "http://169.254.169.254/meta" }))).status,
    ).toBe(400);
    expect(
      (await tryPost(makeReq("/api/try", { rawText: "Thanks!" }))).status,
    ).toBe(400);
    expect(
      (await tryPost(makeReq("/api/try", { rawText: "a".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 10) }))).status,
    ).toBe(413);
  });

  it("signed-in Free second /api/try returns 402 PRO_REQUIRED (projects)", async () => {
    const cookie = makeGhCookie("401", "alice");
    const first = await tryPost(
      makeReq("/api/try", { rawText: SAMPLE_FEEDBACK }, { cookie }),
    );
    expect(first.status).toBe(201);

    const second = await tryPost(
      makeReq("/api/try", { rawText: SAMPLE_FEEDBACK }, { cookie }),
    );
    expect(second.status).toBe(402);
    expect(await second.json()).toMatchObject({
      code: "PRO_REQUIRED",
      feature: "projects",
    });
  });

  it("fromProjectId copies feedback items into a new project with the repo and deletes the old GitHub project", async () => {
    const cookie = makeGhCookie("401", "alice");
    const initial = await tryPost(
      makeReq("/api/try", { rawText: SAMPLE_FEEDBACK }, { cookie }),
    );
    expect(initial.status).toBe(201);
    const firstBody = (await initial.json()) as TryResponse;

    const upgraded = await tryPost(
      makeReq(
        "/api/try",
        { fromProjectId: firstBody.projectId, repoUrl: "https://github.com/dubinc/dub" },
        { cookie },
      ),
    );
    expect(upgraded.status).toBe(201);
    const nextBody = (await upgraded.json()) as TryResponse;
    expect(nextBody.projectId).not.toBe(firstBody.projectId);
    expect(nextBody.repo?.repoFullName).toBe("dubinc/dub");
    expect(nextBody.pendingCount).toBe(firstBody.pendingCount);

    await expect(
      getWorkspaceWithAccessCheck(firstBody.projectId, { githubUserId: "401" }),
    ).rejects.toThrow(WorkspaceNotFoundError);

    const newWs = await getWorkspaceWithAccessCheck(nextBody.projectId, {
      githubUserId: "401",
    });
    expect(newWs.name).toBe("dub");
    const copied = await listFeedbackItems(nextBody.projectId);
    expect(copied).toHaveLength(firstBody.pendingCount);

    // Connecting a repo to a project that already has one -> 400 PROJECT_HAS_REPO
    const dup = await tryPost(
      makeReq(
        "/api/try",
        { fromProjectId: nextBody.projectId, repoUrl: "https://github.com/acme/other" },
        { cookie },
      ),
    );
    expect(dup.status).toBe(400);
    expect((await dup.json()).code).toBe("PROJECT_HAS_REPO");
  });

  it("repo-less signals/run runs without REPO_NOT_INDEXED and produces issues with mappedModules: []", async () => {
    const tryRes = await tryPost(
      makeReq("/api/try", { rawText: SAMPLE_FEEDBACK }),
    );
    const anonCookie = extractCookiePair(tryRes, SESSION_COOKIES.ANON_SESSION_COOKIE)!;
    const { projectId } = (await tryRes.json()) as TryResponse;

    setMockStructuredGeneratorForTests(async <T>(params: { stage?: string }) => {
      if (params.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: "cannot export CSV invoices from the billing settings page",
              authorId: "acme",
              segment: "enterprise",
              sourceLabel: "Pasted feedback",
              type: "churn_risk",
              sentiment: "churn_risk",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/hallucinated.ts"],
            },
          ],
        } as T;
      }
      if (params.stage === "stage_2_cluster") {
        return {
          clusters: [
            {
              id: "CL-01",
              slug: "csv-invoice-export",
              title: "CSV invoice export",
              summary: "Customers want CSV invoice export.",
              signalIds: ["S-01"],
              mappedModules: ["src/hallucinated.ts", "app/billing/page.tsx"],
              dominantCapabilityRelation: "missing_capability",
              contradiction: null,
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected stage: ${params.stage}`);
    });

    const runRes = await signalsRunPost(
      makeReq("/api/signals/run", { workspaceId: projectId }, { cookie: anonCookie }),
    );
    expect(runRes.status).toBe(200);
    const sseText = await runRes.text();
    expect(sseText).toContain("event: complete");
    expect(mockConsumeHostedAI).toHaveBeenCalledTimes(1);
    expect(mockConsumeHostedAI).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "analysis" }),
    );

    const { readAnonSession } = await import("@/lib/security/crypto");
    const anonId = readAnonSession(makeReq("/api/try", {}, { cookie: anonCookie }))!.anonSessionId;
    const hydrated = await getHydratedWorkspace(projectId, { anonSessionId: anonId });
    expect(hydrated.latestRun?.clusters).toHaveLength(1);
    expect(hydrated.latestRun?.clusters[0]?.mappedModules).toEqual([]);
    expect(hydrated.latestRun?.signalUnits[0]?.mappedModules).toEqual([]);
  });

  it("solve with no key debits 1 spec credit and refunds when generation throws", async () => {
    const cookie = makeGhCookie("401", "alice");
    const { ws } = await seedIndexedWorkspaceForSolve("401");

    setMockStructuredGeneratorForTests(async () => {
      throw new Error("Simulated LLM failure");
    });

    const res = await solvePost(
      makeReq("/api/clusters/CL-01/solve", { workspaceId: ws.id }, { cookie }),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain("event: error");
    expect(mockConsumeHostedAI).toHaveBeenCalledTimes(1);
    expect(mockConsumeHostedAI).toHaveBeenCalledWith(
      expect.objectContaining({ githubUserId: "401", kind: "spec" }),
    );
    expect(mockRefund).toHaveBeenCalledTimes(1);
  });

  it("BYOK-header solve with exhausted credits is not 402 and never calls consumeHostedAI", async () => {
    const cookie = makeGhCookie("401", "alice");
    const { ws } = await seedIndexedWorkspaceForSolve("401");

    mockConsumeHostedAI.mockRejectedValue(
      new HostedAIError(402, "CREDITS_EXHAUSTED", "free", "Out of credits."),
    );

    setMockStructuredGeneratorForTests(async <T>() => {
      return {
        options: [
          {
            tier: "A",
            archetype: "tactical_patch",
            title: "Export CSV",
            tagline: "Add CSV download",
            approachSummary: "Export invoices as CSV.",
            architectureNotes: ["Reuse existing serializer."],
            impactedFiles: [
              {
                path: "src/billing/export.ts",
                isNewFile: false,
                changeType: "modify",
                changeSummary: "Add CSV helper.",
              },
            ],
            requiresMigration: false,
            touchesAuthOrBilling: true,
            resolvedSignalIds: ["S-01"],
            deferredSignalIds: [],
            tradeoffs: { pros: ["Small diff"], cons: ["Sync only"], risks: ["Large exports"] },
          },
          {
            tier: "B",
            archetype: "architectural_fix",
            title: "Async CSV Export",
            tagline: "Queue CSV generation",
            approachSummary: "Generate CSV in background.",
            architectureNotes: ["Stream rows to storage."],
            impactedFiles: [
              {
                path: "src/billing/export.ts",
                isNewFile: false,
                changeType: "modify",
                changeSummary: "Dispatch export job.",
              },
            ],
            requiresMigration: false,
            touchesAuthOrBilling: true,
            resolvedSignalIds: ["S-01"],
            deferredSignalIds: [],
            tradeoffs: { pros: ["Scales well"], cons: ["More moving parts"], risks: ["Job retries"] },
          },
        ],
        decisionGates: [],
        baseSpecDraft: {
          problemStatement: "Add CSV export.",
          inScopeByTier: { A: ["CSV download"], B: ["Async CSV download"] },
          baseNonGoals: ["PDF export."],
          edgeCases: [
            {
              scenario: "Empty invoice list",
              expectedHandling: "Return headers only.",
              riskLevel: "low",
            },
          ],
          baseAcceptanceCriteria: ["Button downloads CSV."],
          baseExecutionContract: ["Run vitest on export helper."],
        },
      } as T;
    });

    const res = await solvePost(
      makeReq(
        "/api/clusters/CL-01/solve",
        { workspaceId: ws.id },
        {
          cookie,
          [LLM_HEADERS.PROVIDER]: "anthropic",
          [LLM_HEADERS.API_KEY]: "sk-ant-api03-byokkey1234567890123456",
        },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain("event: complete");
    expect(mockConsumeHostedAI).not.toHaveBeenCalled();
  });

  it("POST /api/workspaces gates oauth private repos behind Pro (402 PRO_REQUIRED)", async () => {
    const cookie = makeGhCookie("401", "alice");
    const res = await workspacesPost(
      makeReq(
        "/api/workspaces",
        { repoSource: "oauth", repoFullName: "acme/private" },
        { cookie },
      ),
    );
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      code: "PRO_REQUIRED",
      feature: "private_repos",
    });
  });
});
