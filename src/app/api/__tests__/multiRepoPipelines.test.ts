import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as authMeGet } from "@/app/api/auth/me/route";
import { POST as solveClusterPost } from "@/app/api/clusters/[id]/solve/route";
import { POST as indexRepoPost } from "@/app/api/repos/index/route";
import { POST as runSignalsPost } from "@/app/api/signals/run/route";
import { LLM_HEADERS, SESSION_COOKIES, STAGE_4_LIMITS } from "@/lib/constants";
import {
  buildRepoSnapshotKey,
  createProject,
  deleteProject,
  getHydratedWorkspace,
  getProjectForUser,
  listMemoryDbPathsForTests,
  removeRepoFromProject,
  resetMemoryDbForTests,
  saveRepoSnapshot,
  updateWorkspaceRepoSnapshot,
} from "@/lib/db/firestore";
import { computeProvisionalEffort, computeVerifiedEffort } from "@/lib/engine";
import {
  estimateTokens,
  summarizeProjectRepoGraphsForSignals,
} from "@/lib/llm/prompts";
import { setMockStructuredGeneratorForTests } from "@/lib/llm/structuredClient";
import { decryptPayload, encryptPayload } from "@/lib/security/crypto";
import type {
  AuthMeResponse,
  GitHubSessionPayload,
  RepoGraph,
  RepoSnapshotDoc,
  SignalRunDoc,
  SolutionSetDoc,
  SSEEvent,
} from "@/types/signalspec";

const VALID_BYOK_HEADERS = {
  [LLM_HEADERS.API_KEY]: "sk-ant-api03-testkey1234567890abcdef",
  [LLM_HEADERS.PROVIDER]: "anthropic",
};

function makeGhCookie(
  githubUserId: string,
  githubLogin: string,
  overrides: Partial<GitHubSessionPayload> = {},
): string {
  const payload: GitHubSessionPayload = {
    githubUserId,
    githubLogin,
    accessToken: `ghu_token_${githubUserId}_1234567890`,
    refreshToken: `ghr_refresh_${githubUserId}_1234567890`,
    issuedAt: Date.now(),
    ...overrides,
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

function makePost(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function readSSEEvents(res: Response): Promise<SSEEvent[]> {
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const raw = await res.text();
  const events: SSEEvent[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed || trimmed.startsWith(":")) continue;
    let eventName = "";
    let dataLine = "";
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
    }
    if (eventName && dataLine) {
      events.push({ event: eventName, data: JSON.parse(dataLine) } as SSEEvent);
    }
  }
  return events;
}

function makeRepoGraph(
  repoFullName: string,
  manifest: string[],
  modules: RepoGraph["moduleMap"],
  commitSha = "sha1111111",
): RepoGraph {
  return {
    repoFullName,
    defaultBranch: "main",
    commitSha,
    indexerVersion: "v1",
    tokenCount: 1200,
    canonicalManifest: manifest,
    selectedTier1Paths: ["README.md"],
    selectedTier2Paths: manifest.slice(0, 2),
    moduleMap: modules,
    dataModelSummary: `${repoFullName} data model`,
    architecturalGuardrails: [`Keep ${repoFullName} boundaries strict.`],
    productCapabilityMap: {
      productSummary: `${repoFullName} service`,
      currentCapabilities: [
        {
          area: `${repoFullName} core`,
          summary: `Handles ${repoFullName} flows.`,
          relatedPaths: manifest.slice(0, 1),
        },
      ],
      explicitNonCapabilities: [],
    },
  };
}

function makeSnapshotDoc(graph: RepoGraph): RepoSnapshotDoc {
  return {
    repoFullName: graph.repoFullName,
    commitSha: graph.commitSha,
    indexerVersion: "v1",
    canonicalManifest: graph.canonicalManifest,
    repoGraph: graph,
    tokenCount: graph.tokenCount,
    createdAt: new Date().toISOString(),
  };
}

describe("Multi-repo pipelines & auth/me contract", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.GITHUB_PUBLIC_PAT = "ghp_publicpat1234567890abcdef";
    process.env.GITHUB_CLIENT_ID = "gh-client-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";
    resetMemoryDbForTests();
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it("GET /api/auth/me exposes githubOAuthConfigured accurately for auth & anon visitors", async () => {
    const aliceCookie = makeGhCookie("101", "alice");

    // Both set -> true
    const anonTrue = (await (
      await authMeGet(new NextRequest("http://localhost:3000/api/auth/me"))
    ).json()) as AuthMeResponse;
    expect(anonTrue.authenticated).toBe(false);
    expect(anonTrue.githubOAuthConfigured).toBe(true);

    const authTrue = (await (
      await authMeGet(
        new NextRequest("http://localhost:3000/api/auth/me", {
          headers: { cookie: aliceCookie },
        }),
      )
    ).json()) as AuthMeResponse;
    expect(authTrue.authenticated).toBe(true);
    expect(authTrue.githubOAuthConfigured).toBe(true);

    // Missing secret -> false
    delete process.env.GITHUB_CLIENT_SECRET;
    const missingSecret = (await (
      await authMeGet(new NextRequest("http://localhost:3000/api/auth/me"))
    ).json()) as AuthMeResponse;
    expect(missingSecret.githubOAuthConfigured).toBe(false);

    // Missing client id -> false
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";
    delete process.env.GITHUB_CLIENT_ID;
    const missingId = (await (
      await authMeGet(
        new NextRequest("http://localhost:3000/api/auth/me", {
          headers: { cookie: aliceCookie },
        }),
      )
    ).json()) as AuthMeResponse;
    expect(missingId.githubOAuthConfigured).toBe(false);
  });

  it("POST /api/repos/index with projectId enforces ownership/membership and persists into the right ProjectRepoRef", async () => {
    const aliceCookie = makeGhCookie("101", "alice");
    const bobCookie = makeGhCookie("202", "bob");

    const project = await createProject({
      githubUserId: "101",
      name: "Billing Suite",
      repos: [
        { repoFullName: "acme/private-api", repoSource: "oauth" },
        { repoFullName: "acme/public-web", repoSource: "public" },
      ],
    });

    // Foreign user -> 403
    const forbidden = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          repoSource: "public",
          repoFullName: "acme/public-web",
        },
        { ...VALID_BYOK_HEADERS, cookie: bobCookie },
      ),
    );
    expect(forbidden.status).toBe(403);

    // Unattached repo -> 404 PROJECT_REPO_NOT_FOUND
    const notAttached = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          repoSource: "public",
          repoFullName: "acme/other-repo",
        },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(notAttached.status).toBe(404);
    expect(((await notAttached.json()) as { code: string }).code).toBe(
      "PROJECT_REPO_NOT_FOUND",
    );

    // repoSource mismatch against attached ref -> 400
    const mismatch = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          repoSource: "oauth",
          repoFullName: "acme/public-web",
        },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as { code: string }).code).toBe(
      "REPO_SOURCE_MISMATCH",
    );

    // Conflicting projectId and workspaceId -> 400
    const conflict = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          workspaceId: "ws_other",
          repoSource: "public",
          repoFullName: "acme/public-web",
        },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(conflict.status).toBe(400);

    // Mock GitHub for both repos
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.github.com/repos/acme/public-web") {
        return Response.json({ full_name: "acme/public-web", default_branch: "main" });
      }
      if (url === "https://api.github.com/repos/acme/private-api") {
        return Response.json({ full_name: "acme/private-api", default_branch: "main" });
      }
      if (url.includes("/acme/public-web/branches/main")) {
        return Response.json({ commit: { sha: "websha123" } });
      }
      if (url.includes("/acme/private-api/branches/main")) {
        return Response.json({ commit: { sha: "apisha456" } });
      }
      if (url.includes("/git/trees/websha123")) {
        return Response.json({
          sha: "websha123",
          truncated: false,
          tree: [{ path: "README.md", type: "blob", sha: "1" }],
        });
      }
      if (url.includes("/git/trees/apisha456")) {
        return Response.json({
          sha: "apisha456",
          truncated: false,
          tree: [{ path: "README.md", type: "blob", sha: "2" }],
        });
      }
      if (url === "https://api.github.com/graphql") {
        return Response.json({
          data: {
            repository: {
              f0: { isBinary: false, byteSize: 10, text: "# Readme\n" },
            },
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    let llmCalls = 0;
    setMockStructuredGeneratorForTests(async <T>() => {
      llmCalls++;
      return {
        moduleMap: [
          {
            id: "core",
            name: "Core",
            layer: "shared",
            paths: ["README.md"],
            responsibility: "Core module.",
          },
        ],
        dataModelSummary: "None",
        architecturalGuardrails: [],
        productCapabilityMap: {
          productSummary: "Service",
          currentCapabilities: [],
          explicitNonCapabilities: [],
        },
      } as T;
    });

    // 1. Index secondary public repo (repos[1]) via repoUrl
    const webRes = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          repoSource: "public",
          repoUrl: "https://github.com/acme/public-web",
        },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(webRes.status).toBe(200);
    await readSSEEvents(webRes);

    const afterWeb = await getProjectForUser(project.id, "101");
    expect(afterWeb.repos[1].repoSnapshotPath).toMatch(/^publicRepoSnapshots\//);
    // Primary repo (repos[0]) and top-level mirror MUST remain untouched!
    expect(afterWeb.repos[0].repoSnapshotPath).toBeNull();
    expect(afterWeb.repoFullName).toBe("acme/private-api");
    expect(afterWeb.repoSnapshotPath).toBeNull();

    // 2. Index primary private repo (repos[0])
    const apiRes = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          repoSource: "oauth",
          repoFullName: "acme/private-api",
        },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(apiRes.status).toBe(200);
    await readSSEEvents(apiRes);

    const afterApi = await getProjectForUser(project.id, "101");
    expect(afterApi.repos[0].repoSnapshotPath).toMatch(
      /^users\/101\/repoSnapshots\/acme__private-api__/,
    );
    // Top-level mirror now points to repos[0] snapshot, and repos[1] is preserved
    expect(afterApi.repoSnapshotPath).toBe(afterApi.repos[0].repoSnapshotPath);
    expect(afterApi.repos[1].repoSnapshotPath).toBe(
      afterWeb.repos[1].repoSnapshotPath,
    );
    expect(llmCalls).toBe(2);

    // 3. Re-indexing secondary repo hits cache without calling LLM
    const webCached = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        {
          projectId: project.id,
          repoSource: "public",
          repoFullName: "acme/public-web",
        },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    const cachedEvents = await readSSEEvents(webCached);
    const stageComplete = cachedEvents.find((e) => e.event === "stage_complete");
    expect(
      stageComplete?.event === "stage_complete" && stageComplete.data.cacheHit,
    ).toBe(true);
    expect(llmCalls).toBe(2);

    // Private snapshot never leaked to publicRepoSnapshots
    const paths = listMemoryDbPathsForTests();
    expect(
      paths.some((p) => p.startsWith("publicRepoSnapshots/acme__private-api")),
    ).toBe(false);
  });

  it("POST /api/signals/run builds project-level repo context across all indexed repos (even when primary is unindexed) and qualifies mappedModules", async () => {
    const aliceCookie = makeGhCookie("101", "alice");
    const project = await createProject({
      githubUserId: "101",
      name: "Billing Suite",
      repos: [
        { repoFullName: "acme/web", repoSource: "public" },
        { repoFullName: "acme/api", repoSource: "oauth" },
      ],
    });

    const apiGraph = makeRepoGraph(
      "acme/api",
      ["README.md", "src/routes/billing.ts", "prisma/schema.prisma"],
      [
        {
          id: "billing-api",
          name: "Billing API",
          layer: "auth_billing",
          paths: ["src/routes/billing.ts", "prisma/schema.prisma"],
          responsibility: "Processes invoices and subscriptions.",
        },
      ],
    );
    const apiSnapPath = await saveRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "101",
      snapshotKey: buildRepoSnapshotKey("acme/api", apiGraph.commitSha),
      doc: makeSnapshotDoc(apiGraph),
    });
    // Only repos[1] is indexed; repos[0] is still null
    await updateWorkspaceRepoSnapshot(project.id, "acme/api", apiSnapPath);

    const feedback = "Invoice export keeps timing out for our enterprise billing team.";
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: feedback,
              authorId: "cfo@enterprise.com",
              segment: "enterprise",
              sourceLabel: "Intercom",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              // Unqualified path uniquely present in acme/api
              mappedModules: ["src/routes/billing.ts"],
            },
          ],
        } as T;
      }
      if (args.stage === "stage_2_cluster") {
        return {
          clusters: [
            {
              id: "CL-01",
              slug: "invoice-export-timeout",
              title: "Invoice export timeouts",
              summary: "Enterprise billing export times out [S-01].",
              signalIds: ["S-01"],
              mappedModules: ["ACME/API:src/routes/billing.ts", "prisma/schema.prisma"],
              dominantCapabilityRelation: "bug_in_existing_flow",
              contradiction: null,
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected stage ${args.stage}`);
    });

    const partialRes = await runSignalsPost(
      makePost(
        "http://localhost:3000/api/signals/run",
        { workspaceId: project.id, rawText: feedback },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(partialRes.status).toBe(200);
    const partialEvents = await readSSEEvents(partialRes);
    const partialStage2 = partialEvents.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    const partialRun = partialStage2.data.payload as SignalRunDoc;
    expect(partialRun.signalUnits[0].mappedModules).toEqual([
      "acme/api:src/routes/billing.ts",
    ]);
    expect(partialRun.clusters[0].mappedModules).toEqual([
      "acme/api:src/routes/billing.ts",
      "acme/api:prisma/schema.prisma",
    ]);

    // Now index repos[0] (acme/web) and confirm both repos appear with attribution in prompts
    const webGraph = makeRepoGraph(
      "acme/web",
      ["README.md", "components/ExportButton.tsx", "src/app/billing/page.tsx"],
      [
        {
          id: "billing-ui",
          name: "Billing UI",
          layer: "frontend",
          paths: ["components/ExportButton.tsx"],
          responsibility: "Renders billing export button.",
        },
      ],
    );
    const webSnapPath = await saveRepoSnapshot({
      repoSource: "public",
      snapshotKey: buildRepoSnapshotKey("acme/web", webGraph.commitSha),
      doc: makeSnapshotDoc(webGraph),
    });
    await updateWorkspaceRepoSnapshot(project.id, "acme/web", webSnapPath);

    const feedback2 = "The export button in the billing UI freezes when exporting invoices.";
    let sawBothInStage1 = false;
    let sawBothInStage2 = false;
    setMockStructuredGeneratorForTests(
      async <T>(args: { stage?: string; prompt: string; system: string }) => {
        if (args.stage === "stage_1_extract") {
          expect(args.system).toContain("owner/repo:path/to/file");
          sawBothInStage1 =
            args.prompt.includes("[repo: acme/web]") &&
            args.prompt.includes("[repo: acme/api]");
          return {
            signals: [
              {
                id: "S-01",
                verbatimQuote: feedback2,
                authorId: "pm@enterprise.com",
                segment: "enterprise",
                sourceLabel: "Intercom",
                type: "blocker",
                sentiment: "blocked",
                capabilityRelation: "bug_in_existing_flow",
                mappedModules: [
                  "acme/web:components/ExportButton.tsx",
                  "acme/api:src/routes/billing.ts",
                ],
              },
            ],
          } as T;
        }
        if (args.stage === "stage_2_assign") {
          sawBothInStage2 =
            args.prompt.includes("acme/web:components/ExportButton.tsx") &&
            args.prompt.includes("acme/api:src/routes/billing.ts");
          return {
            assignments: [{ signalId: "S-02", issueId: "CL-01" }],
            newIssues: [],
            updatedIssues: [
              {
                issueId: "CL-01",
                additionalMappedModules: ["acme/web:components/ExportButton.tsx"],
              },
            ],
          } as T;
        }
        throw new Error(`Unexpected stage ${args.stage}`);
      },
    );

    const bothRes = await runSignalsPost(
      makePost(
        "http://localhost:3000/api/signals/run",
        { workspaceId: project.id, rawText: feedback2 },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
    );
    expect(bothRes.status).toBe(200);
    const bothEvents = await readSSEEvents(bothRes);
    expect(sawBothInStage1).toBe(true);
    expect(sawBothInStage2).toBe(true);

    const bothStage2 = bothEvents.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    const bothRun = bothStage2.data.payload as SignalRunDoc;
    expect(bothRun.clusters[0].mappedModules).toContain(
      "acme/web:components/ExportButton.tsx",
    );
    expect(bothRun.clusters[0].mappedModules).toContain(
      "acme/api:src/routes/billing.ts",
    );
    // Root-level `components/...` in `acme/web:` is still detected as frontend -> full-stack span!
    expect(bothRun.clusters[0].provisionalEffort?.spansFrontendAndBackend).toBe(
      true,
    );
  });

  it("summarizeProjectRepoGraphsForSignals splits token budget fairly so a huge repo never starves a small repo", () => {
    const hugeModules = Array.from({ length: 120 }, (_, i) => ({
      id: `mod-${i}`,
      name: `Module ${i}`,
      layer: "backend" as const,
      paths: [`src/services/module-${i}/handler.ts`],
      responsibility: "A very long responsibility description ".repeat(8),
    }));
    const huge = makeRepoGraph("acme/huge", ["src/a.ts"], hugeModules);
    const tiny = makeRepoGraph(
      "acme/tiny",
      ["src/tiny.ts"],
      [
        {
          id: "tiny-core",
          name: "Tiny Core",
          layer: "shared",
          paths: ["src/tiny.ts"],
          responsibility: "Tiny shared helper.",
        },
      ],
    );

    const summary = summarizeProjectRepoGraphsForSignals([huge, tiny], {
      maxTokens: 600,
    });
    expect(estimateTokens(summary)).toBeLessThanOrEqual(620);
    expect(summary).toContain("### Repository: acme/huge");
    expect(summary).toContain("### Repository: acme/tiny");
    expect(summary).toContain("tiny-core");
    expect(summary).toContain("Tiny shared helper.");
    expect(summary).toContain("truncated to fit per-repo token budget");
  });

  it("POST /api/clusters/[id]/solve fetches per repo, verifies per repo manifest, repairs same-repo only, and invalidates cache on secondary re-index", async () => {
    const aliceCookie = makeGhCookie("101", "alice");
    const project = await createProject({
      githubUserId: "101",
      name: "Billing Suite",
      repos: [
        { repoFullName: "acme/web", repoSource: "public" },
        { repoFullName: "acme/api", repoSource: "oauth" },
      ],
    });

    const webGraph = makeRepoGraph(
      "acme/web",
      ["README.md", "src/components/ExportButton.tsx", "src/lib/client.ts"],
      [
        {
          id: "web-billing",
          name: "Web Billing",
          layer: "frontend",
          paths: ["src/components/ExportButton.tsx"],
          responsibility: "Export UI.",
        },
      ],
      "websha1",
    );
    const apiGraph = makeRepoGraph(
      "acme/api",
      [
        "README.md",
        "src/routes/billing.ts",
        "src/routes/webhooks.ts",
        "prisma/schema.prisma",
      ],
      [
        {
          id: "api-billing",
          name: "API Billing",
          layer: "auth_billing",
          paths: ["src/routes/billing.ts"],
          responsibility: "Billing API.",
        },
      ],
      "apisha1",
    );

    const webSnap = await saveRepoSnapshot({
      repoSource: "public",
      snapshotKey: buildRepoSnapshotKey("acme/web", "websha1"),
      doc: makeSnapshotDoc(webGraph),
    });
    const apiSnap = await saveRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "101",
      snapshotKey: buildRepoSnapshotKey("acme/api", "apisha1"),
      doc: makeSnapshotDoc(apiGraph),
    });
    await updateWorkspaceRepoSnapshot(project.id, "acme/web", webSnap);
    await updateWorkspaceRepoSnapshot(project.id, "acme/api", apiSnap);

    // Seed a signal run with a cross-repo cluster
    const feedback = "Invoice export fails when triggered from the billing page.";
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: feedback,
              authorId: "u1@co.com",
              segment: "enterprise",
              sourceLabel: "Intercom",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: [
                "acme/web:src/components/ExportButton.tsx",
                "acme/api:src/routes/billing.ts",
              ],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "invoice-export-fails",
            title: "Invoice export fails",
            summary: "Cross-repo export failure [S-01].",
            signalIds: ["S-01"],
            mappedModules: [
              "acme/web:src/components/ExportButton.tsx",
              "acme/api:src/routes/billing.ts",
            ],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });
    await readSSEEvents(
      await runSignalsPost(
        makePost(
          "http://localhost:3000/api/signals/run",
          { workspaceId: project.id, rawText: feedback },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
      ),
    );

    // Track per-repo GraphQL batch calls & total files fetched
    const gqlReposCalled: string[] = [];
    let totalExpressionsRequested = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.github.com/repos/acme/web") {
        return Response.json({ full_name: "acme/web", default_branch: "main" });
      }
      if (url === "https://api.github.com/repos/acme/api") {
        return Response.json({ full_name: "acme/api", default_branch: "main" });
      }
      if (url.includes("/acme/web/branches/main")) {
        return Response.json({ commit: { sha: "websha1" } });
      }
      if (url.includes("/acme/api/branches/main")) {
        return Response.json({ commit: { sha: "apisha1" } });
      }
      if (url.includes("/git/trees/websha1")) {
        return Response.json({
          sha: "websha1",
          truncated: false,
          tree: webGraph.canonicalManifest.map((p, i) => ({
            path: p,
            type: "blob",
            sha: `w${i}`,
          })),
        });
      }
      if (url.includes("/git/trees/apisha1")) {
        return Response.json({
          sha: "apisha1",
          truncated: false,
          tree: apiGraph.canonicalManifest.map((p, i) => ({
            path: p,
            type: "blob",
            sha: `a${i}`,
          })),
        });
      }
      if (url === "https://api.github.com/graphql") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          variables: Record<string, string>;
        };
        const fullRepo = `${parsed.variables.owner}/${parsed.variables.name}`;
        gqlReposCalled.push(fullRepo);
        const exprKeys = Object.keys(parsed.variables).filter((k) =>
          k.startsWith("expr"),
        );
        totalExpressionsRequested += exprKeys.length;
        const repoNode: Record<string, unknown> = {};
        exprKeys.forEach((k, idx) => {
          repoNode[`f${idx}`] = {
            isBinary: false,
            byteSize: 32,
            text: `// ${fullRepo}:${parsed.variables[k]}\n`,
          };
        });
        return Response.json({ data: { repository: repoNode } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const solveStages: string[] = [];
    setMockStructuredGeneratorForTests(
      async <T>(args: { stage?: string; prompt: string }) => {
        solveStages.push(args.stage ?? "unknown");
        if (args.stage === "stage_4_solve") {
          expect(args.prompt).toContain(
            "=== SOURCE FILE: acme/web:src/components/ExportButton.tsx",
          );
          expect(args.prompt).toContain(
            "=== SOURCE FILE: acme/api:src/routes/billing.ts",
          );
          return {
            options: [
              {
                tier: "A",
                archetype: "tactical_patch",
                title: "Stream CSV export",
                tagline: "Fast ship",
                approachSummary: "Stream export from API and update button.",
                architectureNotes: ["Keep schema untouched."],
                impactedFiles: [
                  {
                    // Absent repoFullName -> defaults to primary acme/web
                    path: "src/components/ExportButton.tsx",
                    isNewFile: false,
                    changeType: "modify",
                    changeSummary: "Handle streamed response",
                  },
                  {
                    repoFullName: "acme/api",
                    path: "src/routes/billing.ts",
                    isNewFile: false,
                    changeType: "modify",
                    changeSummary: "Stream CSV rows",
                  },
                  {
                    // Valid in acme/api, NOT in acme/web -> must fail verification!
                    repoFullName: "acme/web",
                    path: "src/routes/billing.ts",
                    isNewFile: false,
                    changeType: "modify",
                    changeSummary: "Wrong repo attribution",
                  },
                  {
                    // Typo in acme/api -> repaired to acme/api:src/routes/webhooks.ts
                    repoFullName: "acme/api",
                    path: "src/routes/webhookz.ts",
                    isNewFile: false,
                    changeType: "modify",
                    changeSummary: "Emit completion webhook",
                  },
                  {
                    repoFullName: "acme/api",
                    path: "src/routes/export-stream.ts",
                    isNewFile: true,
                    changeType: "create",
                    changeSummary: "New streaming helper",
                  },
                ],
                requiresMigration: false,
                touchesAuthOrBilling: false,
                resolvedSignalIds: ["S-01"],
                deferredSignalIds: [],
                tradeoffs: { pros: ["Fast"], cons: ["None"], risks: ["Low"] },
              },
              {
                tier: "B",
                archetype: "architectural_fix",
                title: "Async export job",
                tagline: "Full fix",
                approachSummary: "Queue export job in API.",
                architectureNotes: ["Add job table."],
                impactedFiles: [
                  {
                    repoFullName: "acme/api",
                    path: "prisma/schema.prisma",
                    isNewFile: false,
                    changeType: "modify",
                    changeSummary: "Add ExportJob model",
                  },
                ],
                requiresMigration: true,
                touchesAuthOrBilling: false,
                resolvedSignalIds: ["S-01"],
                deferredSignalIds: [],
                tradeoffs: { pros: ["Scalable"], cons: ["Migration"], risks: ["Med"] },
              },
            ],
            decisionGates: [],
            baseSpecDraft: {
              problemStatement: "Invoice export fails [S-01].",
              inScopeByTier: { A: ["Stream export"] },
              baseNonGoals: ["No email delivery."],
              edgeCases: [
                {
                  scenario: "Client disconnects mid-stream",
                  expectedHandling: "Abort DB cursor.",
                  riskLevel: "medium",
                },
              ],
              baseAcceptanceCriteria: [
                "Given an export request, When triggered, Then CSV streams without timeout.",
              ],
              baseExecutionContract: ["Keep changes minimal."],
            },
          } as T;
        }
        if (args.stage === "stage_4_path_repair") {
          return {
            repairs: [
              {
                // Cross-repo repair attempt -> MUST be rejected!
                originalPath: "acme/web:src/routes/billing.ts",
                repairedPath: "acme/api:src/routes/billing.ts",
              },
              {
                // Same-repo repair -> accepted!
                originalPath: "acme/api:src/routes/webhookz.ts",
                repairedPath: "acme/api:src/routes/webhooks.ts",
              },
            ],
          } as T;
        }
        throw new Error(`Unexpected stage ${args.stage}`);
      },
    );

    const solveRes = await solveClusterPost(
      makePost(
        "http://localhost:3000/api/clusters/CL-01/solve",
        { workspaceId: project.id },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    expect(solveRes.status).toBe(200);
    const solveEvents = await readSSEEvents(solveRes);

    // One batched GraphQL call per repo, within total MAX_MAPPED_FILES cap
    expect(gqlReposCalled.sort()).toEqual(["acme/api", "acme/web"]);
    expect(totalExpressionsRequested).toBeLessThanOrEqual(
      STAGE_4_LIMITS.MAX_MAPPED_FILES,
    );
    expect(solveStages).toEqual(["stage_4_solve", "stage_4_path_repair"]);

    const stage4Evt = solveEvents.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_4",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    const solution = stage4Evt.data.payload as SolutionSetDoc;
    const filesA = solution.options[0].impactedFiles;

    expect(filesA[0]).toMatchObject({
      repoFullName: "acme/web",
      path: "src/components/ExportButton.tsx",
      unverified: false,
    });
    expect(filesA[1]).toMatchObject({
      repoFullName: "acme/api",
      path: "src/routes/billing.ts",
      unverified: false,
    });
    // Cross-repo wrong attribution remains unverified even after repair attempted acme/api
    expect(filesA[2]).toMatchObject({
      repoFullName: "acme/web",
      path: "src/routes/billing.ts",
      unverified: true,
    });
    // Same-repo repair succeeded
    expect(filesA[3]).toMatchObject({
      repoFullName: "acme/api",
      path: "src/routes/webhooks.ts",
      unverified: false,
    });
    // [NEW FILE] passes
    expect(filesA[4]).toMatchObject({
      repoFullName: "acme/api",
      path: "src/routes/export-stream.ts",
      isNewFile: true,
      unverified: false,
    });

    // Hydrated workspace contains both graphs and the saved solution set
    const hydrated = await getHydratedWorkspace(project.id, { githubUserId: "101" });
    expect(Object.keys(hydrated.repoGraphsByRepo).sort()).toEqual([
      "acme/api",
      "acme/web",
    ]);

    // Second solve hits cache
    const cachedRes = await solveClusterPost(
      makePost(
        "http://localhost:3000/api/clusters/CL-01/solve",
        { workspaceId: project.id },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    const cachedEvents = await readSSEEvents(cachedRes);
    const cachedEvt = cachedEvents.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_4",
    );
    expect(cachedEvt?.event === "stage_complete" && cachedEvt.data.cacheHit).toBe(
      true,
    );

    // Re-indexing secondary repo (acme/api) invalidates cluster fingerprint
    const apiSnap2 = await saveRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "101",
      snapshotKey: buildRepoSnapshotKey("acme/api", "apisha2"),
      doc: makeSnapshotDoc({ ...apiGraph, commitSha: "apisha2" }),
    });
    await updateWorkspaceRepoSnapshot(project.id, "acme/api", apiSnap2);

    const missRes = await solveClusterPost(
      makePost(
        "http://localhost:3000/api/clusters/CL-01/solve",
        { workspaceId: project.id },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    const missEvents = await readSSEEvents(missRes);
    const missEvt = missEvents.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_4",
    );
    expect(missEvt?.event === "stage_complete" && missEvt.data.cacheHit).toBe(
      false,
    );

    // Unindexing a referenced repo rejects solve with 400 REPO_NOT_INDEXED
    await updateWorkspaceRepoSnapshot(project.id, "acme/api", null);
    const unindexedRes = await solveClusterPost(
      makePost(
        "http://localhost:3000/api/clusters/CL-01/solve",
        { workspaceId: project.id, forceRefresh: true },
        { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    expect(unindexedRes.status).toBe(400);
    expect(((await unindexedRes.json()) as { code: string }).code).toBe(
      "REPO_NOT_INDEXED",
    );
  });

  it("scorer treats identical relative paths in different repos as distinct modules and matches root-level qualified path patterns", () => {
    const e0 = computeProvisionalEffort([
      "acme/web:src/index.ts",
      "acme/api:src/index.ts",
      "acme/api:middleware.ts",
      "acme/web:components/Button.tsx",
    ]);
    expect(e0.uniqueModuleCount).toBe(4);
    expect(e0.touchesAuthOrBilling).toBe(true);
    expect(e0.spansFrontendAndBackend).toBe(true);

    const e1 = computeVerifiedEffort({
      impactedFiles: [
        {
          repoFullName: "acme/web",
          path: "src/index.ts",
          isNewFile: false,
          changeType: "modify",
          changeSummary: "Web change",
        },
        {
          repoFullName: "acme/api",
          path: "src/index.ts",
          isNewFile: false,
          changeType: "modify",
          changeSummary: "API change",
        },
      ],
      requiresMigration: false,
      touchesAuthOrBilling: false,
    });
    expect(e1.uniqueModuleCount).toBe(2);
  });

  it("ignores hallucinated repo qualifiers and never blocks solve on removed repos; single-repo solve strips the leftover qualifier", async () => {
    const aliceCookie = makeGhCookie("101", "alice");
    const project = await createProject({
      githubUserId: "101",
      name: "Removal Suite",
      repos: [
        { repoFullName: "acme/web", repoSource: "public" },
        { repoFullName: "acme/api", repoSource: "public" },
        { repoFullName: "acme/old", repoSource: "public" },
      ],
    });
    const webComponents = ["A", "B", "C", "D", "E", "F"].map((n) => `src/components/${n}.tsx`);
    const graphs = {
      "acme/web": makeRepoGraph("acme/web", ["README.md", ...webComponents], [], "websha1"),
      "acme/api": makeRepoGraph("acme/api", ["README.md", "src/routes/billing.ts"], [], "apisha1"),
    };
    for (const [name, graph] of Object.entries(graphs)) {
      const snap = await saveRepoSnapshot({
        repoSource: "public",
        snapshotKey: buildRepoSnapshotKey(name, graph.commitSha),
        doc: makeSnapshotDoc(graph),
      });
      await updateWorkspaceRepoSnapshot(project.id, name, snap);
    }

    const feedback = "Invoice export fails from the billing page.";
    const modules = [
      "acme/web:src/components",
      "acme/old:src/legacy.ts",
      "ghost/repo:src/routes/billing.ts",
    ];
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: feedback,
              authorId: "u1@co.com",
              segment: "enterprise",
              sourceLabel: "Intercom",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: modules,
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "invoice-export-fails",
            title: "Invoice export fails",
            summary: "Export failure [S-01].",
            signalIds: ["S-01"],
            mappedModules: modules,
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });
    const runEvents = await readSSEEvents(
      await runSignalsPost(
        makePost(
          "http://localhost:3000/api/signals/run",
          { workspaceId: project.id, rawText: feedback },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
      ),
    );
    const stage2 = runEvents.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    // `ghost/repo` is not in the project: resolved by path to acme/api instead of kept.
    expect((stage2.data.payload as SignalRunDoc).clusters[0].mappedModules).toEqual([
      "acme/web:src/components",
      "acme/old:src/legacy.ts",
      "acme/api:src/routes/billing.ts",
    ]);

    const requestedExprs: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const repo = Object.keys(graphs).find((name) => url.includes(`/repos/${name}`));
      if (repo && url.endsWith(`/repos/${repo}`)) {
        return Response.json({ full_name: repo, default_branch: "main" });
      }
      if (repo && url.includes("/branches/main")) {
        return Response.json({ commit: { sha: graphs[repo as keyof typeof graphs].commitSha } });
      }
      if (repo && url.includes("/git/trees/")) {
        const graph = graphs[repo as keyof typeof graphs];
        return Response.json({
          sha: graph.commitSha,
          truncated: false,
          tree: graph.canonicalManifest.map((p, i) => ({ path: p, type: "blob", sha: `s${i}` })),
        });
      }
      if (url === "https://api.github.com/graphql") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { variables: Record<string, string> };
        const exprKeys = Object.keys(parsed.variables).filter((k) => k.startsWith("expr"));
        const repoNode: Record<string, unknown> = {};
        exprKeys.forEach((k, idx) => {
          requestedExprs.push(parsed.variables[k]);
          repoNode[`f${idx}`] = { isBinary: false, byteSize: 8, text: "// file\n" };
        });
        return Response.json({ data: { repository: repoNode } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage !== "stage_4_solve") throw new Error(`Unexpected stage ${args.stage}`);
      const option = (tier: "A" | "B") => ({
        tier,
        archetype: tier === "A" ? "tactical_patch" : "architectural_fix",
        title: `Option ${tier}`,
        tagline: "t",
        approachSummary: "s",
        architectureNotes: [],
        impactedFiles: [
          { path: "src/components/A.tsx", isNewFile: false, changeType: "modify", changeSummary: "c" },
        ],
        requiresMigration: false,
        touchesAuthOrBilling: false,
        resolvedSignalIds: ["S-01"],
        deferredSignalIds: [],
        tradeoffs: { pros: ["p"], cons: ["c"], risks: ["r"] },
      });
      return {
        options: [option("A"), option("B")],
        decisionGates: [],
        baseSpecDraft: {
          problemStatement: "Export fails [S-01].",
          inScopeByTier: { A: ["Fix"] },
          baseNonGoals: [],
          edgeCases: [],
          baseAcceptanceCriteria: ["Given x, When y, Then z."],
          baseExecutionContract: [],
        },
      } as T;
    });
    const solve = () =>
      solveClusterPost(
        makePost(
          "http://localhost:3000/api/clusters/CL-01/solve",
          { workspaceId: project.id, forceRefresh: true },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
        { params: Promise.resolve({ id: "CL-01" }) },
      );

    // Removed repo referenced by the cluster no longer blocks solving.
    await removeRepoFromProject(project.id, "101", "acme/old");
    const multiRes = await solve();
    expect(multiRes.status).toBe(200);
    await readSSEEvents(multiRes);
    expect(requestedExprs.some((e) => e.includes("legacy.ts"))).toBe(false);

    // Down to one repo: the qualifier is stripped so the directory module expands to all its files (not a fuzzy guess).
    await removeRepoFromProject(project.id, "101", "acme/api");
    requestedExprs.length = 0;
    const singleRes = await solve();
    expect(singleRes.status).toBe(200);
    await readSSEEvents(singleRes);
    expect(requestedExprs.sort()).toEqual(webComponents.map((p) => `websha1:${p}`));
  });

  it("proactively refreshes near-expiry OAuth tokens before SSE streams and preserves rotated cookies on index/solve errors", async () => {
    const expiringCookie = makeGhCookie("101", "alice", {
      tokenExpiresAt: Date.now() + 30_000, // within 5m proactive window
    });

    // 1. index: proactive refresh -> subsequent 403 -> rotated cookie preserved on error response
    let refreshCount = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://github.com/login/oauth/access_token") {
        refreshCount++;
        return Response.json({
          access_token: `ghu_proactive_${refreshCount}`,
          refresh_token: `ghr_proactive_${refreshCount}`,
          expires_in: 28800,
        });
      }
      if (url === "https://api.github.com/repos/acme/private-api") {
        return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const idxErr = await indexRepoPost(
      makePost(
        "http://localhost:3000/api/repos/index",
        { repoSource: "oauth", repoFullName: "acme/private-api" },
        { ...VALID_BYOK_HEADERS, cookie: expiringCookie },
      ),
    );
    expect(idxErr.status).toBe(403);
    expect(refreshCount).toBe(1);
    const idxErrCookie = /signalspec_gh_session=([^;]+)/.exec(
      idxErr.headers.get("set-cookie") ?? "",
    )?.[1];
    expect(decryptPayload<GitHubSessionPayload>(idxErrCookie!)?.refreshToken).toBe(
      "ghr_proactive_1",
    );

    // 2. solve: multi-repo where repo 1 triggers 401 refresh and repo 2 fails with 403 -> rotated cookie preserved
    const project = await createProject({
      githubUserId: "101",
      name: "Refresh Solve",
      repos: [
        { repoFullName: "acme/api", repoSource: "oauth" },
        { repoFullName: "acme/web", repoSource: "public" },
      ],
    });
    const apiGraph = makeRepoGraph("acme/api", ["src/a.ts"], [], "sha_a");
    const webGraph = makeRepoGraph("acme/web", ["src/w.ts"], [], "sha_w");
    await updateWorkspaceRepoSnapshot(
      project.id,
      "acme/api",
      await saveRepoSnapshot({
        repoSource: "oauth",
        githubUserId: "101",
        snapshotKey: buildRepoSnapshotKey("acme/api", "sha_a"),
        doc: makeSnapshotDoc(apiGraph),
      }),
    );
    await updateWorkspaceRepoSnapshot(
      project.id,
      "acme/web",
      await saveRepoSnapshot({
        repoSource: "public",
        snapshotKey: buildRepoSnapshotKey("acme/web", "sha_w"),
        doc: makeSnapshotDoc(webGraph),
      }),
    );

    const feedback = "Export fails across api and web.";
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: feedback,
              authorId: "u@co.com",
              segment: "default",
              sourceLabel: "Intercom",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["acme/api:src/a.ts", "acme/web:src/w.ts"],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "export-fails",
            title: "Export fails",
            summary: "Fails [S-01].",
            signalIds: ["S-01"],
            mappedModules: ["acme/api:src/a.ts", "acme/web:src/w.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });
    await readSSEEvents(
      await runSignalsPost(
        makePost(
          "http://localhost:3000/api/signals/run",
          { workspaceId: project.id, rawText: feedback },
          { ...VALID_BYOK_HEADERS, cookie: makeGhCookie("101", "alice") },
        ),
      ),
    );

    let apiRepoCalls = 0;
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://github.com/login/oauth/access_token") {
        return Response.json({
          access_token: "ghu_solve_rot_99",
          refresh_token: "ghr_solve_rot_99",
          expires_in: 28800,
        });
      }
      if (url === "https://api.github.com/repos/acme/api") {
        apiRepoCalls++;
        if (apiRepoCalls === 1) {
          return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
        }
        return Response.json({ full_name: "acme/api", default_branch: "main" });
      }
      if (url.includes("/acme/api/branches/main")) {
        return Response.json({ commit: { sha: "sha_a" } });
      }
      if (url.includes("/git/trees/sha_a")) {
        return Response.json({ sha: "sha_a", truncated: false, tree: [{ path: "src/a.ts", type: "blob", sha: "1" }] });
      }
      if (url === "https://api.github.com/graphql") {
        return Response.json({ data: { repository: { f0: { isBinary: false, byteSize: 4, text: "//a" } } } });
      }
      if (url === "https://api.github.com/repos/acme/web") {
        return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const solveErr = await solveClusterPost(
      makePost(
        "http://localhost:3000/api/clusters/CL-01/solve",
        { workspaceId: project.id },
        { ...VALID_BYOK_HEADERS, cookie: makeGhCookie("101", "alice") },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    expect(solveErr.status).toBe(403);
    const solveErrCookie = /signalspec_gh_session=([^;]+)/.exec(
      solveErr.headers.get("set-cookie") ?? "",
    )?.[1];
    expect(decryptPayload<GitHubSessionPayload>(solveErrCookie!)?.refreshToken).toBe(
      "ghr_solve_rot_99",
    );
  });

  it("POST /api/signals/run qualifies unmatched unqualified paths with the first indexed repo when primary is unindexed", async () => {
    const aliceCookie = makeGhCookie("101", "alice");
    const project = await createProject({
      githubUserId: "101",
      name: "Unindexed Primary",
      repos: [
        { repoFullName: "acme/web", repoSource: "public" },
        { repoFullName: "acme/api", repoSource: "public" },
      ],
    });
    const apiGraph = makeRepoGraph("acme/api", ["src/routes/billing.ts"], [], "sha_api");
    await updateWorkspaceRepoSnapshot(
      project.id,
      "acme/api",
      await saveRepoSnapshot({
        repoSource: "public",
        snapshotKey: buildRepoSnapshotKey("acme/api", "sha_api"),
        doc: makeSnapshotDoc(apiGraph),
      }),
    );

    const feedback = "Webhooks drop silently under load.";
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: feedback,
              authorId: "a@b.com",
              segment: "default",
              sourceLabel: "Slack",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/unknown/webhook.ts"],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "webhook-drops",
            title: "Webhook drops",
            summary: "Drops [S-01].",
            signalIds: ["S-01"],
            mappedModules: ["src/unknown/webhook.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });

    const events = await readSSEEvents(
      await runSignalsPost(
        makePost(
          "http://localhost:3000/api/signals/run",
          { workspaceId: project.id, rawText: feedback },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
      ),
    );
    const stage2 = events.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    const run = stage2.data.payload as SignalRunDoc;
    expect(run.signalUnits[0].mappedModules).toEqual(["acme/api:src/unknown/webhook.ts"]);
    expect(run.clusters[0].mappedModules).toEqual(["acme/api:src/unknown/webhook.ts"]);
  });

  it("emits PROJECT_DELETED SSE error and writes nothing when project is deleted mid-stream in index, signals, and solve", async () => {
    const aliceCookie = makeGhCookie("101", "alice");

    // 1. index deleted mid-stream
    const idxProj = await createProject({
      githubUserId: "101",
      name: "Delete Index",
      repos: [{ repoFullName: "acme/del-idx", repoSource: "public" }],
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.github.com/repos/acme/del-idx") {
        return Response.json({ full_name: "acme/del-idx", default_branch: "main" });
      }
      if (url.includes("/branches/main")) {
        return Response.json({ commit: { sha: "delsha1" } });
      }
      if (url.includes("/git/trees/delsha1")) {
        return Response.json({
          sha: "delsha1",
          truncated: false,
          tree: [{ path: "README.md", type: "blob", sha: "1" }],
        });
      }
      if (url === "https://api.github.com/graphql") {
        return Response.json({
          data: { repository: { f0: { isBinary: false, byteSize: 5, text: "# Hi\n" } } },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    setMockStructuredGeneratorForTests(async <T>() => {
      await deleteProject(idxProj.id, "101");
      return {
        moduleMap: [
          {
            id: "core",
            name: "Core",
            layer: "shared",
            paths: ["README.md"],
            responsibility: "Core module.",
          },
        ],
        dataModelSummary: "None",
        architecturalGuardrails: [],
        productCapabilityMap: {
          productSummary: "Service",
          currentCapabilities: [],
          explicitNonCapabilities: [],
        },
      } as T;
    });
    const idxEvents = await readSSEEvents(
      await indexRepoPost(
        makePost(
          "http://localhost:3000/api/repos/index",
          { projectId: idxProj.id, repoSource: "public", repoFullName: "acme/del-idx" },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
      ),
    );
    expect(idxEvents.some((e) => e.event === "error" && e.data.code === "PROJECT_DELETED" && e.data.retryable === false)).toBe(true);
    expect(idxEvents.some((e) => e.event === "complete")).toBe(false);
    expect(listMemoryDbPathsForTests().some((p) => p.includes("acme__del-idx") || p.includes(idxProj.id))).toBe(false);

    // 2. signals deleted mid-stream
    const sigProj = await createProject({
      githubUserId: "101",
      name: "Delete Signals",
      repos: [{ repoFullName: "acme/del-sig", repoSource: "public" }],
    });
    const sigGraph = makeRepoGraph("acme/del-sig", ["src/a.ts"], [], "sigsha1");
    await updateWorkspaceRepoSnapshot(
      sigProj.id,
      "acme/del-sig",
      await saveRepoSnapshot({
        repoSource: "public",
        snapshotKey: buildRepoSnapshotKey("acme/del-sig", "sigsha1"),
        doc: makeSnapshotDoc(sigGraph),
      }),
    );
    const fb = "Search crashes on empty query.";
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: fb,
              authorId: "u@co.com",
              segment: "default",
              sourceLabel: "Intercom",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/a.ts"],
            },
          ],
        } as T;
      }
      await deleteProject(sigProj.id, "101");
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "search-crash",
            title: "Search crash",
            summary: "Crash [S-01].",
            signalIds: ["S-01"],
            mappedModules: ["src/a.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });
    const sigEvents = await readSSEEvents(
      await runSignalsPost(
        makePost(
          "http://localhost:3000/api/signals/run",
          { workspaceId: sigProj.id, rawText: fb },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
      ),
    );
    expect(sigEvents.some((e) => e.event === "error" && e.data.code === "PROJECT_DELETED" && e.data.retryable === false)).toBe(true);
    expect(sigEvents.some((e) => e.event === "complete")).toBe(false);
    expect(listMemoryDbPathsForTests().filter((p) => p.includes(sigProj.id))).toEqual([]);

    // 3. solve deleted mid-stream
    const solveProj = await createProject({
      githubUserId: "101",
      name: "Delete Solve",
      repos: [{ repoFullName: "acme/del-idx", repoSource: "public" }],
    });
    await updateWorkspaceRepoSnapshot(
      solveProj.id,
      "acme/del-idx",
      await saveRepoSnapshot({
        repoSource: "public",
        snapshotKey: buildRepoSnapshotKey("acme/del-idx", "delsha1"),
        doc: makeSnapshotDoc(makeRepoGraph("acme/del-idx", ["README.md"], [], "delsha1")),
      }),
    );
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              verbatimQuote: fb,
              authorId: "u@co.com",
              segment: "default",
              sourceLabel: "Intercom",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["README.md"],
            },
          ],
        } as T;
      }
      if (args.stage === "stage_2_cluster") {
        return {
          clusters: [
            {
              id: "CL-01",
              slug: "search-crash",
              title: "Search crash",
              summary: "Crash [S-01].",
              signalIds: ["S-01"],
              mappedModules: ["README.md"],
              dominantCapabilityRelation: "bug_in_existing_flow",
              contradiction: null,
            },
          ],
        } as T;
      }
      await deleteProject(solveProj.id, "101");
      return {
        options: [
          {
            tier: "A",
            archetype: "tactical_patch",
            title: "Guard empty query",
            tagline: "Fast",
            approachSummary: "Return early.",
            architectureNotes: ["Keep changes scoped."],
            impactedFiles: [
              { path: "README.md", isNewFile: false, changeType: "modify", changeSummary: "doc" },
            ],
            requiresMigration: false,
            touchesAuthOrBilling: false,
            resolvedSignalIds: ["S-01"],
            deferredSignalIds: [],
            tradeoffs: { pros: ["p"], cons: ["c"], risks: ["r"] },
          },
          {
            tier: "B",
            archetype: "architectural_fix",
            title: "Validate schema",
            tagline: "Clean",
            approachSummary: "Add Zod check.",
            architectureNotes: ["Keep changes scoped."],
            impactedFiles: [
              { path: "README.md", isNewFile: false, changeType: "modify", changeSummary: "doc" },
            ],
            requiresMigration: false,
            touchesAuthOrBilling: false,
            resolvedSignalIds: ["S-01"],
            deferredSignalIds: [],
            tradeoffs: { pros: ["p"], cons: ["c"], risks: ["r"] },
          },
        ],
        decisionGates: [],
        baseSpecDraft: {
          problemStatement: "Crash [S-01].",
          inScopeByTier: { A: ["Guard"] },
          baseNonGoals: [],
          edgeCases: [
            { scenario: "Empty query", expectedHandling: "Return empty list.", riskLevel: "low" },
          ],
          baseAcceptanceCriteria: ["Given empty, When searched, Then ok."],
          baseExecutionContract: ["Keep changes minimal."],
        },
      } as T;
    });
    await readSSEEvents(
      await runSignalsPost(
        makePost(
          "http://localhost:3000/api/signals/run",
          { workspaceId: solveProj.id, rawText: fb },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
      ),
    );
    const solveEvents = await readSSEEvents(
      await solveClusterPost(
        makePost(
          "http://localhost:3000/api/clusters/CL-01/solve",
          { workspaceId: solveProj.id },
          { ...VALID_BYOK_HEADERS, cookie: aliceCookie },
        ),
        { params: Promise.resolve({ id: "CL-01" }) },
      ),
    );
    expect(solveEvents.filter((e) => e.event === "error" || e.event === "complete")).toEqual([
      expect.objectContaining({
        event: "error",
        data: expect.objectContaining({ code: "PROJECT_DELETED", retryable: false }),
      }),
    ]);
    expect(solveEvents.some((e) => e.event === "complete")).toBe(false);
    expect(listMemoryDbPathsForTests().filter((p) => p.includes(solveProj.id))).toEqual([]);
  });
});
