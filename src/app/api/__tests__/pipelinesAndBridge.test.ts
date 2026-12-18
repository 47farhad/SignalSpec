import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LLM_HEADERS,
  SESSION_COOKIES,
  STAGE_1_LIMITS,
} from "@/lib/constants";
import {
  applyWorkspaceOverrides,
  createWorkspace,
  getHydratedWorkspace,
  listMemoryDbPathsForTests,
  resetMemoryDbForTests,
} from "@/lib/db/firestore";
import { setMockStructuredGeneratorForTests } from "@/lib/llm/structuredClient";
import {
  createAnonSessionPayload,
  encryptPayload,
} from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  SignalRunDoc,
  SolutionSetDoc,
  SSEEvent,
} from "@/types/signalspec";

// Mock node:child_process for Local Agent Bridge Guardrail 4 verification
const { mockSpawn } = vi.hoisted(() => ({
  mockSpawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    default: {
      ...actual,
      spawn: mockSpawn,
    },
    spawn: mockSpawn,
  };
});

import { POST as solveClusterPost } from "@/app/api/clusters/[id]/solve/route";
import { POST as localBridgeLaunchPost } from "@/app/api/local-bridge/launch/route";
import { POST as indexRepoPost } from "@/app/api/repos/index/route";
import { POST as runSignalsPost } from "@/app/api/signals/run/route";
import { POST as syncSourcesPost } from "@/app/api/sources/sync/route";

// ============================================================================
// Helpers
// ============================================================================

async function readSSEEvents(res: Response): Promise<SSEEvent[]> {
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const raw = await res.text();
  const blocks = raw
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  const events: SSEEvent[] = [];
  for (const block of blocks) {
    if (block.startsWith(":")) continue; // keep-alive comment
    const lines = block.split(/\r?\n/);
    let eventName = "";
    let dataLine = "";
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLine += line.slice("data:".length).trim();
      }
    }
    if (eventName && dataLine) {
      events.push({
        event: eventName,
        data: JSON.parse(dataLine),
      } as SSEEvent);
    }
  }
  return events;
}

function makeCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function createJsonRequest(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function createTempLocalRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signalspec-repo-"));
  await fs.mkdir(path.join(dir, "src", "app", "api", "invites"), {
    recursive: true,
  });
  await fs.mkdir(path.join(dir, "src", "app", "api", "workspaces"), {
    recursive: true,
  });
  await fs.mkdir(path.join(dir, "src", "lib", "auth"), { recursive: true });
  await fs.mkdir(path.join(dir, "src", "components"), { recursive: true });
  await fs.mkdir(path.join(dir, "prisma"), { recursive: true });

  await fs.writeFile(
    path.join(dir, "README.md"),
    "# DemoApp\nTeam workspace invites and RBAC.\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "demo-app", version: "1.0.0" }, null, 2),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "prisma", "schema.prisma"),
    "model Workspace { id String @id }\nmodel Invite { id String @id }\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "src", "lib", "auth", "rbac.ts"),
    "export function requireWorkspaceAdmin(role: string) { return role === 'admin'; }\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "src", "app", "api", "invites", "route.ts"),
    "export async function POST() { return Response.json({ ok: true }); }\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "src", "app", "api", "workspaces", "route.ts"),
    "export async function GET() { return Response.json({ workspaces: [] }); }\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "src", "components", "InviteModal.tsx"),
    "export function InviteModal() { return null; }\n",
    "utf8",
  );

  return dir;
}

const VALID_BYOK_HEADERS = {
  [LLM_HEADERS.API_KEY]: "sk-ant-api03-testkey1234567890abcdef",
  [LLM_HEADERS.PROVIDER]: "anthropic",
};

// ============================================================================
// Suite 1: Stage 0, Stage 1-2, Stage 4 Streaming Pipelines
// ============================================================================

describe("SSE Pipeline Routes — Stage 0, Stage 1-2, Stage 4", () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetMemoryDbForTests();
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("POST /api/repos/index enforces pre-flight SSRF & auth guards, indexes local repo, caches snapshot, and never persists raw code", async () => {
    // 1. SSRF rejection on non-github URL
    const ssrfRes = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { repoSource: "public", repoUrl: "http://169.254.169.254/latest/meta-data" },
        VALID_BYOK_HEADERS,
      ),
    );
    expect(ssrfRes.status).toBe(400);

    // 2. Forbidden consumer OAuth token rejected with 400
    const tempRepo = await createTempLocalRepo();
    tempDirs.push(tempRepo);
    process.env.TARGET_REPO_DIR = tempRepo;

    const oauthTokenRes = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { repoSource: "local" },
        { [LLM_HEADERS.API_KEY]: "sk-ant-oat01-forbiddenconsumertoken12345" },
      ),
    );
    expect(oauthTokenRes.status).toBe(400);
    const oauthErrBody = (await oauthTokenRes.json()) as { code: string };
    expect(oauthErrBody.code).toBe("FORBIDDEN_CONSUMER_OAUTH_TOKEN");

    // 3. Index local repo -> cache miss -> persists RepoSnapshotDoc without raw code
    const anon = createAnonSessionPayload();
    const anonCookie = makeCookieHeader({
      [SESSION_COOKIES.ANON_SESSION_COOKIE]: encryptPayload(anon),
    });
    const ws = await createWorkspace({
      ownerType: "anon",
      ownerId: anon.anonSessionId,
      repoSource: "local",
      repoFullName: `local/${path.basename(tempRepo)}`,
    });

    let stage0Calls = 0;
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string; prompt: string; system: string }) => {
      stage0Calls++;
      expect(args.stage).toBe("stage_0");
      expect(args.system).toContain("SECURITY BOUNDARY:");
      expect(args.prompt).toMatch(/<untrusted_repo_snapshot_[0-9a-f]{24}>/);
      return {
        moduleMap: [
          {
            id: "workspace-invites",
            name: "Workspace Invites",
            layer: "backend",
            paths: ["src/app/api/invites/route.ts", "src/components/InviteModal.tsx"],
            responsibility: "Handles member invitations.",
          },
          {
            id: "auth-rbac",
            name: "Auth & RBAC",
            layer: "auth_billing",
            paths: ["src/lib/auth/rbac.ts", "prisma/schema.prisma"],
            responsibility: "Enforces workspace permissions.",
          },
        ],
        dataModelSummary: "Workspace and Invite Prisma models.",
        architecturalGuardrails: ["Enforce RBAC checks before invite creation."],
        productCapabilityMap: {
          productSummary: "Team workspace invite manager.",
          currentCapabilities: [
            {
              area: "Invites",
              summary: "Creates basic workspace invites.",
              relatedPaths: ["src/app/api/invites/route.ts"],
            },
          ],
          explicitNonCapabilities: ["No reusable 7-day invite links."],
        },
      } as T;
    });

    const firstRes = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { workspaceId: ws.id, repoSource: "local" },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
    );
    expect(firstRes.status).toBe(200);
    const firstEvents = await readSSEEvents(firstRes);

    const stage0Complete = firstEvents.find((e) => e.event === "stage_complete");
    expect(stage0Complete).toBeDefined();
    expect(stage0Complete?.event === "stage_complete" && stage0Complete.data.cacheHit).toBe(false);
    expect(stage0Calls).toBe(1);

    // Verify raw file contents are NEVER persisted in Firestore snapshot doc
    const hydrated = await getHydratedWorkspace(ws.id, {
      anonSessionId: anon.anonSessionId,
    });
    expect(hydrated.repoGraph).not.toBeNull();
    expect(JSON.stringify(hydrated.repoGraph)).not.toContain(
      "export function requireWorkspaceAdmin",
    );

    // 4. Second index call hits cache without invoking LLM again
    const secondRes = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { workspaceId: ws.id, repoSource: "local" },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
    );
    const secondEvents = await readSSEEvents(secondRes);
    const cachedComplete = secondEvents.find((e) => e.event === "stage_complete");
    expect(cachedComplete?.event === "stage_complete" && cachedComplete.data.cacheHit).toBe(true);
    expect(stage0Calls).toBe(1);
  });

  it("POST /api/repos/index isolates OAuth private snapshots under users/{githubUserId}/repoSnapshots and refreshes 401 cookies", async () => {
    process.env.GITHUB_CLIENT_ID = "gh-client-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";

    const ghSession: GitHubSessionPayload = {
      githubUserId: "gh-user-777",
      githubLogin: "octocat",
      accessToken: "ghu_expiredtoken1234567890",
      refreshToken: "ghr_validrefreshtoken1234567890",
      localBridgeToken: "bridge-token-777",
      issuedAt: Date.now(),
    };
    const ghCookie = makeCookieHeader({
      [SESSION_COOKIES.GITHUB_SESSION_COOKIE]: encryptPayload(ghSession),
    });

    let repoGetCount = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.github.com/repos/private-org/secret-app") {
        repoGetCount++;
        if (repoGetCount === 1) {
          return new Response(JSON.stringify({ message: "Bad credentials" }), {
            status: 401,
          });
        }
        return new Response(
          JSON.stringify({ full_name: "private-org/secret-app", default_branch: "main" }),
          { status: 200 },
        );
      }
      if (url === "https://github.com/login/oauth/access_token") {
        return new Response(
          JSON.stringify({
            access_token: "ghu_refreshedtoken9999999999",
            refresh_token: "ghr_newrefresh9999999999",
            expires_in: 28800,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/branches/main")) {
        return new Response(
          JSON.stringify({ commit: { sha: "fedcba9876543210" } }),
          { status: 200 },
        );
      }
      if (url.includes("/git/trees/fedcba9876543210")) {
        return new Response(
          JSON.stringify({
            sha: "fedcba9876543210",
            truncated: false,
            tree: [
              { path: "README.md", type: "blob", sha: "1" },
              { path: "src/lib/auth/rbac.ts", type: "blob", sha: "2" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/graphql") {
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                f0: { isBinary: false, byteSize: 20, text: "# Private App" },
                f1: { isBinary: false, byteSize: 40, text: "export const SECRET_LOGIC = true;" },
              },
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    setMockStructuredGeneratorForTests(async <T>() => {
      return {
        moduleMap: [
          {
            id: "auth-rbac",
            name: "Auth RBAC",
            layer: "auth_billing",
            paths: ["src/lib/auth/rbac.ts"],
            responsibility: "Private RBAC checks.",
          },
        ],
        dataModelSummary: "Private data model.",
        architecturalGuardrails: ["Strict tenant checks."],
        productCapabilityMap: {
          productSummary: "Private SaaS.",
          currentCapabilities: [
            {
              area: "Auth",
              summary: "RBAC checks",
              relatedPaths: ["src/lib/auth/rbac.ts"],
            },
          ],
          explicitNonCapabilities: [],
        },
      } as T;
    });

    const res = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { repoSource: "oauth", repoFullName: "private-org/secret-app" },
        { ...VALID_BYOK_HEADERS, cookie: ghCookie },
      ),
    );

    expect(res.status).toBe(200);
    // Refreshed session cookie MUST be attached to SSE response headers
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=`,
    );

    const events = await readSSEEvents(res);
    const completeEvt = events.find((e) => e.event === "complete");
    expect(completeEvt).toBeDefined();

    // Private snapshot MUST live under users/gh-user-777/repoSnapshots/... and NEVER publicRepoSnapshots
    const storedPaths = listMemoryDbPathsForTests();
    expect(
      storedPaths.some((p) =>
        p.startsWith("users/gh-user-777/repoSnapshots/private-org__secret-app__"),
      ),
    ).toBe(true);
    expect(storedPaths.some((p) => p.startsWith("publicRepoSnapshots/"))).toBe(
      false,
    );
    expect(fetchMock).toHaveBeenCalled();
  });

  it("POST /api/signals/run returns HTTP 413 for >150 KB paste and runs Stage 1 repair/quarantine + Stage 2 clustering with E0", async () => {
    const tempRepo = await createTempLocalRepo();
    tempDirs.push(tempRepo);
    process.env.TARGET_REPO_DIR = tempRepo;

    const anon = createAnonSessionPayload();
    const anonCookie = makeCookieHeader({
      [SESSION_COOKIES.ANON_SESSION_COOKIE]: encryptPayload(anon),
    });
    const ws = await createWorkspace({
      ownerType: "anon",
      ownerId: anon.anonSessionId,
      repoSource: "local",
      repoFullName: `local/${path.basename(tempRepo)}`,
    });

    // Index Stage 0 first
    setMockStructuredGeneratorForTests(async <T>() => {
      return {
        moduleMap: [
          {
            id: "workspace-invites",
            name: "Workspace Invites",
            layer: "backend",
            paths: ["src/app/api/invites/route.ts", "src/components/InviteModal.tsx"],
            responsibility: "Handles invites.",
          },
          {
            id: "auth-rbac",
            name: "Auth & RBAC",
            layer: "auth_billing",
            paths: ["src/lib/auth/rbac.ts", "prisma/schema.prisma"],
            responsibility: "Permissions.",
          },
        ],
        dataModelSummary: "Workspace and Invite tables.",
        architecturalGuardrails: ["Enforce RBAC."],
        productCapabilityMap: {
          productSummary: "Invite tool.",
          currentCapabilities: [],
          explicitNonCapabilities: [],
        },
      } as T;
    });
    const idxRes = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { workspaceId: ws.id, repoSource: "local" },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
    );
    await readSSEEvents(idxRes);

    // 1. >150 KB payload MUST fail with clean HTTP 413 JSON BEFORE SSE stream opens
    const oversizedText = "A".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 1024);
    const res413 = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: oversizedText },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
    );
    expect(res413.status).toBe(413);
    const body413 = (await res413.json()) as { code: string; error: string };
    expect(body413.code).toBe("PAYLOAD_TOO_LARGE");
    expect(body413.error).toContain("150 KB");

    // 2. Demo workspace mutation returns 403
    await createWorkspace({
      id: "demo-test-ro",
      ownerType: "demo",
      ownerId: "demo",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });
    const demoRes = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: "demo-test-ro", rawText: "Some feedback" },
        VALID_BYOK_HEADERS,
      ),
    );
    expect(demoRes.status).toBe(403);

    // 3. Full Stage 1 (with 1-shot micro-repair + quarantine) & Stage 2 pipeline
    const rawFeedback = [
      "Hi team,",
      "We need reusable 7-day magic invite links so new teammates join instantly without waiting.",
      "Our enterprise security team requires admin approval before any external invite can be accepted.",
      "Please revoke my leaked key sk-live-secret1234567890abcdef right away.",
      "Thanks,",
      "Alex",
    ].join("\n");

    const seenStages: string[] = [];
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string; prompt: string }) => {
      seenStages.push(args.stage ?? "unknown");

      if (args.stage === "stage_1_extract") {
        // Confirm secret was redacted BEFORE LLM ever saw it
        expect(args.prompt).not.toContain("sk-live-secret1234567890abcdef");
        expect(args.prompt).toContain("[REDACTED_API_KEY]");

        return {
          signals: [
            {
              id: "S-01",
              // Exact verbatim substring -> passes immediately
              verbatimQuote:
                "We need reusable 7-day magic invite links so new teammates join instantly without waiting.",
              authorId: "selfserve@startup.io",
              segment: "default",
              sourceLabel: "Intercom",
              type: "workflow_friction",
              sentiment: "frustrated",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/app/api/invites/route.ts"],
            },
            {
              id: "S-02",
              // Slightly paraphrased -> triggers 1-shot micro-repair!
              verbatimQuote:
                "Enterprise security needs admin approval for all external invites.",
              authorId: "ciso@enterprise.com",
              segment: "enterprise",
              sourceLabel: "Zendesk",
              type: "churn_risk",
              sentiment: "churn_risk",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/lib/auth/rbac.ts"],
            },
            {
              id: "S-03",
              // Completely hallucinated -> remains unverified after repair -> quarantined!
              verbatimQuote: "This quote was totally hallucinated by the model.",
              authorId: "ghost@example.com",
              segment: "default",
              sourceLabel: "Slack",
              type: "feature_request",
              sentiment: "neutral",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/components/InviteModal.tsx"],
            },
          ],
        } as T;
      }

      if (args.stage === "stage_1_repair") {
        // Must ONLY ask to repair failed IDs (S-02, S-03), NOT already-verified S-01
        expect(args.prompt).toContain("S-02");
        expect(args.prompt).toContain("S-03");
        expect(args.prompt).not.toContain("- S-01:");

        return {
          repairs: [
            {
              id: "S-02",
              verbatimQuote:
                "Our enterprise security team requires admin approval before any external invite can be accepted.",
            },
            {
              id: "S-03",
              verbatimQuote: "Still not present anywhere in the feedback buffer.",
            },
          ],
        } as T;
      }

      if (args.stage === "stage_2_cluster") {
        // Quarantined S-03 must NOT be sent to Stage 2 clustering
        expect(args.prompt).toContain("S-01");
        expect(args.prompt).toContain("S-02");
        expect(args.prompt).not.toContain("S-03");

        return {
          clusters: [
            {
              id: "CL-01",
              slug: "workspace-invite-governance",
              title: "Workspace Invite Friction vs. Enterprise Approval",
              summary:
                "Self-serve users want instant reusable links while enterprise teams require admin gating.",
              signalIds: ["S-01", "S-02"],
              mappedModules: [
                "src/app/api/invites/route.ts",
                "src/lib/auth/rbac.ts",
                "src/components/InviteModal.tsx",
                "prisma/schema.prisma",
              ],
              dominantCapabilityRelation: "missing_capability",
              contradiction: {
                summary: "Instant frictionless joins conflict with admin-gated RBAC.",
                sideALabel: "Instant Reusable Links",
                sideASignalIds: ["S-01"],
                sideBLabel: "Admin-Gated Approval",
                sideBSignalIds: ["S-02"],
              },
            },
          ],
        } as T;
      }

      throw new Error(`Unexpected LLM stage: ${args.stage}`);
    });

    const runRes = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: rawFeedback },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
    );
    expect(runRes.status).toBe(200);
    const events = await readSSEEvents(runRes);

    expect(seenStages).toEqual([
      "stage_1_extract",
      "stage_1_repair",
      "stage_2_cluster",
    ]);

    const stage2Evt = events.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
    );
    expect(stage2Evt).toBeDefined();
    const runDoc = (
      stage2Evt as Extract<SSEEvent, { event: "stage_complete" }>
    ).data.payload as SignalRunDoc;

    // Verify S-01 and repaired S-02 have exact deterministic offsets; S-03 is quarantined
    const s01 = runDoc.signalUnits.find((s) => s.id === "S-01")!;
    const s02 = runDoc.signalUnits.find((s) => s.id === "S-02")!;
    const s03 = runDoc.signalUnits.find((s) => s.id === "S-03")!;

    expect(s01.verified).toBe(true);
    expect(runDoc.scrubbedBuffer.slice(s01.sourceOffset[0], s01.sourceOffset[1])).toBe(
      s01.verbatimQuote,
    );
    expect(s02.verified).toBe(true);
    expect(runDoc.scrubbedBuffer.slice(s02.sourceOffset[0], s02.sourceOffset[1])).toBe(
      s02.verbatimQuote,
    );
    expect(s03.verified).toBe(false);
    expect(s03.quarantineReason).toBeTruthy();

    // Verify Stage 2 cluster has contradiction and deterministic E0 provisionalEffort
    expect(runDoc.clusters).toHaveLength(1);
    const cl01 = runDoc.clusters[0];
    expect(cl01.contradiction?.sideASignalIds).toEqual(["S-01"]);
    expect(cl01.contradiction?.sideBSignalIds).toEqual(["S-02"]);
    // 4 modules (base 1.5) + schema (+1.5) + auth (+1.0) + full-stack (+0.5) = 4.5
    expect(cl01.provisionalEffort?.stage).toBe("provisional");
    expect(cl01.provisionalEffort?.score).toBe(4.5);

    // 4. Now execute Stage 4 Solve on CL-01 (path verification + 1-shot path repair + E1 + caching)
    const solveStages: string[] = [];
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string; prompt: string }) => {
      solveStages.push(args.stage ?? "unknown");

      if (args.stage === "stage_4_solve") {
        // Raw source code MUST be fenced with randomized XML tag
        expect(args.prompt).toMatch(/<untrusted_repo_source_files_[0-9a-f]{24}>/);
        expect(args.prompt).toContain("requireWorkspaceAdmin");

        return {
          options: [
            {
              tier: "A",
              archetype: "tactical_patch",
              title: "Reusable 7-Day Invite Links (No Migration)",
              tagline: "Low Blast Radius / Fast Ship",
              approachSummary:
                "Add signed reusable token option directly in the invites route.",
              architectureNotes: ["Reuse existing Invite route handler."],
              impactedFiles: [
                {
                  // Hallucinated typo path -> repaired in 1-shot repair!
                  path: "src/app/api/invitez/route.ts",
                  isNewFile: false,
                  changeType: "modify",
                  changeSummary: "Support reusable 7-day tokens.",
                  symbols: ["POST"],
                },
              ],
              requiresMigration: false,
              touchesAuthOrBilling: false,
              resolvedSignalIds: ["S-01"],
              deferredSignalIds: ["S-02"],
              tradeoffs: {
                pros: ["Ships in 1 day with zero DB migration."],
                cons: ["Defers enterprise admin approval workflow."],
                risks: ["Shared link revocation requires token rotation."],
              },
            },
            {
              tier: "B",
              archetype: "architectural_fix",
              title: "Workspace Invite Policy Enum + Admin RBAC Gate",
              tagline: "Complete Resolution for Both Segments",
              approachSummary:
                "Add invitePolicy enum to Prisma schema and enforce admin check in rbac.ts.",
              architectureNotes: ["Use requireWorkspaceAdmin in POST /api/invites."],
              impactedFiles: [
                {
                  path: "prisma/schema.prisma",
                  isNewFile: false,
                  changeType: "modify",
                  changeSummary: "Add InvitePolicy enum.",
                },
                {
                  path: "src/lib/auth/rbac.ts",
                  isNewFile: false,
                  changeType: "modify",
                  changeSummary: "Export canCreateDirectInvite helper.",
                  symbols: ["requireWorkspaceAdmin"],
                },
                {
                  path: "src/components/InviteModal.tsx",
                  isNewFile: false,
                  changeType: "modify",
                  changeSummary: "Add policy toggle UI.",
                  symbols: ["InviteModal"],
                },
                {
                  // Still-invalid path even after repair -> flagged unverified: true
                  path: "src/nonexistent/phantom.ts",
                  isNewFile: false,
                  changeType: "modify",
                  changeSummary: "Phantom file.",
                },
              ],
              requiresMigration: true,
              touchesAuthOrBilling: true,
              resolvedSignalIds: ["S-01", "S-02"],
              deferredSignalIds: [],
              contradictionResolution:
                "Resolves instant vs. admin-gated conflict via workspace-level policy.",
              tradeoffs: {
                pros: ["Unblocks enterprise expansion without hurting self-serve."],
                cons: ["Requires schema migration and full-stack rollout."],
                risks: ["Migration lock on large Workspace tables."],
              },
            },
          ],
          decisionGates: [
            {
              id: "DG-01",
              question: "Should workspace invites require admin approval by default?",
              relatedSignalIds: ["S-01", "S-02"],
              options: {
                A: {
                  label: "Instant links (Self-Serve default)",
                  nonGoalsToAdd: ["Do not block default workspaces with approval queue."],
                  acceptanceCriteriaToAdd: [
                    "Given a default workspace, When a member creates an invite, Then the link activates immediately.",
                  ],
                  contractClause: "Default invitePolicy to INSTANT.",
                },
                B: {
                  label: "Admin-gated (Enterprise RBAC)",
                  nonGoalsToAdd: ["Do not allow non-admin instant invites."],
                  acceptanceCriteriaToAdd: [
                    "Given an enterprise workspace, When a non-admin creates an invite, Then status is PENDING_APPROVAL.",
                  ],
                  contractClause: "Enforce requireWorkspaceAdmin before activating invite.",
                },
              },
            },
          ],
          baseSpecDraft: {
            problemStatement:
              "Self-serve users face invite friction [S-01] while enterprise teams demand admin approval [S-02].",
            inScopeByTier: {
              A: ["Add reusable 7-day link support in invites API."],
              B: ["Add invitePolicy schema field, RBAC check, and UI toggle."],
            },
            baseNonGoals: ["Do not implement SCIM directory sync."],
            edgeCases: [
              {
                scenario: "Expired invite token opened",
                expectedHandling: "Return 410 Gone with re-request CTA.",
                riskLevel: "medium",
              },
            ],
            baseAcceptanceCriteria: [
              "Given an expired invite link, When opened, Then HTTP 410 is returned.",
            ],
            baseExecutionContract: ["Keep all RBAC checks server-side."],
          },
        } as T;
      }

      if (args.stage === "stage_4_path_repair") {
        expect(args.prompt).toContain("src/app/api/invitez/route.ts");
        expect(args.prompt).toContain("src/app/api/invites/route.ts");
        return {
          repairs: [
            {
              originalPath: "src/app/api/invitez/route.ts",
              repairedPath: "src/app/api/invites/route.ts",
            },
            {
              originalPath: "src/nonexistent/phantom.ts",
              repairedPath: null,
            },
          ],
        } as T;
      }

      throw new Error(`Unexpected Stage 4 call: ${args.stage}`);
    });

    const solveRes1 = await solveClusterPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/clusters/CL-01/solve",
        { workspaceId: ws.id },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    expect(solveRes1.status).toBe(200);
    const solveEvents1 = await readSSEEvents(solveRes1);
    expect(solveStages).toEqual(["stage_4_solve", "stage_4_path_repair"]);

    const stage4Evt1 = solveEvents1.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_4",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    expect(stage4Evt1.data.cacheHit).toBe(false);

    const solutionSet = stage4Evt1.data.payload as SolutionSetDoc;
    // Option A invalid path was repaired to canonical path and verified!
    const optA = solutionSet.options.find((o) => o.tier === "A")!;
    expect(optA.impactedFiles[0].path).toBe("src/app/api/invites/route.ts");
    expect(optA.impactedFiles[0].unverified).toBe(false);
    // 1 backend file, no migration, no auth -> E1 = 1.0
    expect(optA.verifiedEffort.stage).toBe("verified");
    expect(optA.verifiedEffort.score).toBe(1.0);

    // Option B phantom path stays flagged unverified: true; E1 computed deterministically from 3 verified files
    const optB = solutionSet.options.find((o) => o.tier === "B")!;
    const phantom = optB.impactedFiles.find((f) =>
      f.path.includes("phantom.ts"),
    )!;
    expect(phantom.unverified).toBe(true);
    // 3 verified files (base 1.5) + schema/migration (+1.5) + auth (+1.0) + full-stack (+0.5) = 4.5
    expect(optB.verifiedEffort.stage).toBe("verified");
    expect(optB.verifiedEffort.score).toBe(4.5);

    // Zero raw file contents persisted in SolutionSetDoc
    expect(JSON.stringify(solutionSet)).not.toContain(
      "return role === 'admin'",
    );

    // 5. Second Stage 4 call hits cache cleanly (zero LLM calls!)
    const solveRes2 = await solveClusterPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/clusters/CL-01/solve",
        { workspaceId: ws.id },
        { ...VALID_BYOK_HEADERS, cookie: anonCookie },
      ),
      { params: Promise.resolve({ id: "CL-01" }) },
    );
    const solveEvents2 = await readSSEEvents(solveRes2);
    const stage4Evt2 = solveEvents2.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_4",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    expect(stage4Evt2.data.cacheHit).toBe(true);
    expect(solveStages).toHaveLength(2);
  });
});

// ============================================================================
// Suite 2: 4-Guardrail Dev-Only Local Agent Bridge
// ============================================================================

describe("POST /api/local-bridge/launch — All 4 Security Guardrails", () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  beforeEach(() => {
    mockSpawn.mockReset();
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function setupBridgeFixture() {
    const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "signalspec-bridge-"));
    tempDirs.push(repoDir);
    process.env.ENABLE_LOCAL_AGENT_BRIDGE = "true";
    process.env.TARGET_REPO_DIR = repoDir;

    const anon = createAnonSessionPayload();
    const cookie = makeCookieHeader({
      [SESSION_COOKIES.ANON_SESSION_COOKIE]: encryptPayload(anon),
    });

    return {
      repoDir,
      realRepoDir: await fs.realpath(repoDir),
      token: anon.localBridgeToken!,
      cookie,
    };
  }

  it("Guardrail 1: rejects disabled env, production NODE_ENV, non-loopback host, and external x-forwarded-for with 403", async () => {
    const { token, cookie } = await setupBridgeFixture();

    const basePayload = {
      workspaceId: "ws-1",
      clusterId: "CL-01",
      slug: "fix-invites",
      specMarkdown: "# Verified Spec",
      dryRun: true,
    };

    // 1a. Disabled when ENABLE_LOCAL_AGENT_BRIDGE !== "true"
    process.env.ENABLE_LOCAL_AGENT_BRIDGE = "false";
    const resDisabled = await localBridgeLaunchPost(
      createJsonRequest("http://127.0.0.1:3000/api/local-bridge/launch", basePayload, {
        host: "127.0.0.1:3000",
        authorization: `Bearer ${token}`,
        cookie,
      }),
    );
    expect(resDisabled.status).toBe(403);
    expect(((await resDisabled.json()) as { code: string }).code).toBe(
      "LOCAL_BRIDGE_DISABLED",
    );

    // 1b. Disabled in production even if ENABLE_LOCAL_AGENT_BRIDGE === "true"
    process.env.ENABLE_LOCAL_AGENT_BRIDGE = "true";
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const resProd = await localBridgeLaunchPost(
      createJsonRequest("http://127.0.0.1:3000/api/local-bridge/launch", basePayload, {
        host: "127.0.0.1:3000",
        authorization: `Bearer ${token}`,
        cookie,
      }),
    );
    expect(resProd.status).toBe(403);
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";

    // 1c. Rejects non-loopback Host header
    const resHost = await localBridgeLaunchPost(
      createJsonRequest("http://127.0.0.1:3000/api/local-bridge/launch", basePayload, {
        host: "signalspec.example.com",
        authorization: `Bearer ${token}`,
        cookie,
      }),
    );
    expect(resHost.status).toBe(403);
    expect(((await resHost.json()) as { code: string }).code).toBe(
      "LOCAL_BRIDGE_LOOPBACK_ONLY",
    );

    // 1d. Rejects external x-forwarded-for IP
    const resXff = await localBridgeLaunchPost(
      createJsonRequest("http://127.0.0.1:3000/api/local-bridge/launch", basePayload, {
        host: "localhost:3000",
        "x-forwarded-for": "203.0.113.42",
        authorization: `Bearer ${token}`,
        cookie,
      }),
    );
    expect(resXff.status).toBe(403);
    expect(((await resXff.json()) as { code: string }).code).toBe(
      "LOCAL_BRIDGE_EXTERNAL_FORBIDDEN",
    );
  });

  it("Guardrail 2: rejects missing or mismatched per-session bearer token with 401", async () => {
    const { cookie } = await setupBridgeFixture();

    const payload = {
      workspaceId: "ws-1",
      clusterId: "CL-01",
      slug: "fix-invites",
      specMarkdown: "# Verified Spec",
      dryRun: true,
    };

    const resMissing = await localBridgeLaunchPost(
      createJsonRequest("http://127.0.0.1:3000/api/local-bridge/launch", payload, {
        host: "127.0.0.1:3000",
        cookie,
      }),
    );
    expect(resMissing.status).toBe(401);

    const resWrong = await localBridgeLaunchPost(
      createJsonRequest("http://127.0.0.1:3000/api/local-bridge/launch", payload, {
        host: "127.0.0.1:3000",
        authorization: "Bearer wrong-token-value",
        cookie,
      }),
    );
    expect(resWrong.status).toBe(401);
  });

  it("Guardrail 3: rejects non-allowlisted targetRepoDir (403) and unsafe slugs (400)", async () => {
    const { token, cookie } = await setupBridgeFixture();
    const otherDir = await fs.mkdtemp(path.join(os.tmpdir(), "signalspec-other-"));
    tempDirs.push(otherDir);

    // Non-allowlisted directory
    const resOtherDir = await localBridgeLaunchPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/local-bridge/launch",
        {
          workspaceId: "ws-1",
          clusterId: "CL-01",
          slug: "valid-slug",
          specMarkdown: "# Spec",
          targetRepoDir: otherDir,
          dryRun: true,
        },
        {
          host: "127.0.0.1:3000",
          authorization: `Bearer ${token}`,
          cookie,
        },
      ),
    );
    expect(resOtherDir.status).toBe(403);
    expect(((await resOtherDir.json()) as { code: string }).code).toBe(
      "TARGET_REPO_DIR_MISMATCH",
    );

    // Unsafe slugs (path traversal, shell injection, uppercase)
    for (const badSlug of ["../escape", "foo;rm-rf", "Bad_Slug", "-leading-dash"]) {
      const resBadSlug = await localBridgeLaunchPost(
        createJsonRequest(
          "http://127.0.0.1:3000/api/local-bridge/launch",
          {
            workspaceId: "ws-1",
            clusterId: "CL-01",
            slug: badSlug,
            specMarkdown: "# Spec",
            dryRun: true,
          },
          {
            host: "127.0.0.1:3000",
            authorization: `Bearer ${token}`,
            cookie,
          },
        ),
      );
      expect(resBadSlug.status).toBe(400);
    }
  });

  it("Guardrail 4: writes spec safely on dryRun, spawns claude with shell:false and static path, and handles ENOENT gracefully", async () => {
    const { realRepoDir, token, cookie } = await setupBridgeFixture();

    // 4a. Dry run writes file without invoking spawn
    const dryRes = await localBridgeLaunchPost(
      createJsonRequest(
        "http://[::1]:3000/api/local-bridge/launch",
        {
          workspaceId: "ws-1",
          clusterId: "CL-01",
          slug: "invite-rbac-fix",
          specMarkdown: "# Verified Spec\n\nImplement RBAC.",
          targetRepoDir: realRepoDir,
          dryRun: true,
        },
        {
          host: "[::1]:3000",
          authorization: `Bearer ${token}`,
          cookie,
        },
      ),
    );
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as {
      launched: boolean;
      specFilePath: string;
      cliCommand: string;
      message: string;
    };
    expect(dryBody.launched).toBe(false);
    expect(dryBody.specFilePath).toBe(".claude/specs/invite-rbac-fix.md");
    expect(dryBody.message).toBe("Spec written (dry run).");
    expect(mockSpawn).not.toHaveBeenCalled();

    const writtenContent = await fs.readFile(
      path.join(realRepoDir, ".claude", "specs", "invite-rbac-fix.md"),
      "utf8",
    );
    expect(writtenContent).toBe("# Verified Spec\n\nImplement RBAC.");

    // 4b. Live launch calls spawn("claude", [staticPath], { cwd, shell: false, detached: true, stdio: "ignore" })
    const unrefSpy = vi.fn();
    mockSpawn.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: 42424,
        unref: unrefSpy,
      });
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });

    const launchRes = await localBridgeLaunchPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/local-bridge/launch",
        {
          workspaceId: "ws-1",
          clusterId: "CL-01",
          slug: "invite-rbac-fix",
          specMarkdown: "# Verified Spec",
          dryRun: false,
        },
        {
          host: "127.0.0.1:3000",
          authorization: `Bearer ${token}`,
          cookie,
        },
      ),
    );
    expect(launchRes.status).toBe(200);
    const launchBody = (await launchRes.json()) as {
      launched: boolean;
      pid?: number;
      specFilePath: string;
    };
    expect(launchBody.launched).toBe(true);
    expect(launchBody.pid).toBe(42424);
    expect(unrefSpy).toHaveBeenCalledTimes(1);
    expect(mockSpawn).toHaveBeenCalledWith(
      "claude",
      ["Implement the verified specification at .claude/specs/invite-rbac-fix.md"],
      {
        cwd: realRepoDir,
        shell: false,
        detached: true,
        stdio: "ignore",
      },
    );

    // 4c. Missing `claude` binary (ENOENT) returns clean 200 without crashing Node
    mockSpawn.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: undefined,
        unref: vi.fn(),
      });
      const enoent = Object.assign(new Error("spawn claude ENOENT"), {
        code: "ENOENT",
      });
      queueMicrotask(() => child.emit("error", enoent));
      return child;
    });

    const enoentRes = await localBridgeLaunchPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/local-bridge/launch",
        {
          workspaceId: "ws-1",
          clusterId: "CL-01",
          slug: "invite-rbac-fix",
          specMarkdown: "# Verified Spec",
        },
        {
          host: "127.0.0.1:3000",
          "x-local-bridge-token": token,
          cookie,
        },
      ),
    );
    expect(enoentRes.status).toBe(200);
    const enoentBody = (await enoentRes.json()) as {
      launched: boolean;
      message: string;
    };
    expect(enoentBody.launched).toBe(false);
    expect(enoentBody.message).toContain("claude CLI not found on PATH");
  });
});

// ============================================================================
// Suite 3: Incremental Feedback Processing, Deduplication & Sources
// ============================================================================

describe("POST /api/signals/run — Incremental Accumulation", () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetMemoryDbForTests();
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function setupIndexedWorkspace() {
    const tempRepo = await createTempLocalRepo();
    tempDirs.push(tempRepo);
    process.env.TARGET_REPO_DIR = tempRepo;

    const anon = createAnonSessionPayload();
    const cookie = makeCookieHeader({
      [SESSION_COOKIES.ANON_SESSION_COOKIE]: encryptPayload(anon),
    });
    const ws = await createWorkspace({
      ownerType: "anon",
      ownerId: anon.anonSessionId,
      repoSource: "local",
      repoFullName: `local/${path.basename(tempRepo)}`,
    });

    setMockStructuredGeneratorForTests(async <T>() => {
      return {
        moduleMap: [
          {
            id: "workspace-invites",
            name: "Workspace Invites",
            layer: "backend",
            paths: ["src/app/api/invites/route.ts"],
            responsibility: "Handles invites.",
          },
        ],
        dataModelSummary: "Workspace and Invite tables.",
        architecturalGuardrails: [],
        productCapabilityMap: {
          productSummary: "Invite tool.",
          currentCapabilities: [],
          explicitNonCapabilities: [],
        },
      } as T;
    });

    const idxRes = await indexRepoPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/repos/index",
        { workspaceId: ws.id, repoSource: "local" },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    await readSSEEvents(idxRes);
    return { ws, anon, cookie };
  }

  it("accumulates incrementally across two runs without re-extracting old items, preserves signal overrides, and skips duplicates", async () => {
    const { ws, anon, cookie } = await setupIndexedWorkspace();

    const quoteA = "Invites expire before teammates can accept them.";
    const quoteB = "CSV export times out above five thousand rows.";
    let llmCalls = 0;

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string; prompt: string }) => {
      llmCalls++;
      if (args.stage === "stage_1_extract") {
        const signals = [];
        if (args.prompt.includes(quoteA)) {
          signals.push({
            id: "S-01",
            verbatimQuote: quoteA,
            authorId: "alice@acme.io",
            segment: "default",
            sourceLabel: "Intercom",
            type: "workflow_friction",
            sentiment: "frustrated",
            capabilityRelation: "bug_in_existing_flow",
            mappedModules: ["src/app/api/invites/route.ts"],
          });
        }
        if (args.prompt.includes(quoteB)) {
          signals.push({
            id: "S-01",
            verbatimQuote: quoteB,
            authorId: "bob@globex.io",
            segment: "enterprise",
            sourceLabel: "Zendesk",
            type: "blocker",
            sentiment: "blocked",
            capabilityRelation: "bug_in_existing_flow",
            mappedModules: ["src/app/api/invites/route.ts"],
          });
        }
        return { signals } as T;
      }
      if (args.stage === "stage_2_cluster") {
        return {
          clusters: [
            {
              id: "CL-01",
              slug: "invites-and-exports",
              title: "Invites and exports",
              summary: "Combined feedback cluster.",
              signalIds: ["S-01"],
              mappedModules: ["src/app/api/invites/route.ts"],
              dominantCapabilityRelation: "bug_in_existing_flow",
              contradiction: null,
            },
          ],
        } as T;
      }
      if (args.stage === "stage_2_assign") {
        return {
          assignments: [{ signalId: "S-02", issueId: "CL-01" }],
          newIssues: [],
        } as T;
      }
      throw new Error(`Unexpected stage ${args.stage}`);
    });

    // Run 1: quoteA
    const res1 = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: quoteA },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    expect(res1.status).toBe(200);
    const events1 = await readSSEEvents(res1);
    const run1 = (
      events1.find(
        (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
      ) as Extract<SSEEvent, { event: "stage_complete" }>
    ).data.payload as SignalRunDoc;
    expect(run1.signalUnits.map((s) => s.id)).toEqual(["S-01"]);
    expect(llmCalls).toBe(2);

    // Apply a user override to S-01 before Run 2
    await applyWorkspaceOverrides(
      ws.id,
      { anonSessionId: anon.anonSessionId },
      { signalOverrides: { "S-01": { type: "churn_risk", segment: "enterprise" } } },
    );

    // Run 2: quoteB -> incrementally assigned as S-02 without touching S-01 override
    const res2 = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: quoteB },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    expect(res2.status).toBe(200);
    const events2 = await readSSEEvents(res2);
    const run2 = (
      events2.find(
        (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
      ) as Extract<SSEEvent, { event: "stage_complete" }>
    ).data.payload as SignalRunDoc;
    expect(run2.signalUnits.map((s) => s.id)).toEqual(["S-01", "S-02"]);
    expect(run2.signalUnits[0].type).toBe("churn_risk");
    expect(run2.signalUnits[0].segment).toBe("enterprise");
    expect(run2.signalUnits[0].userOverrides).toEqual({
      type: "churn_risk",
      segment: "enterprise",
    });
    expect(llmCalls).toBe(4);

    // Run 3: identical feedback (quoteB already stored) -> 0 extra LLM calls
    const res3 = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: quoteB },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    const events3 = await readSSEEvents(res3);
    const stage2Cached = events3.find(
      (e) => e.event === "stage_complete" && e.data.stage === "stage_2",
    ) as Extract<SSEEvent, { event: "stage_complete" }>;
    const completeCached = events3.find(
      (e) => e.event === "complete",
    ) as Extract<SSEEvent, { event: "complete" }>;
    expect(stage2Cached.data.cacheHit).toBe(true);
    expect(completeCached.data.summary.cacheHit).toBe(true);
    expect(llmCalls).toBe(4);

    // Single oversized submission returns 413 without altering existing signals
    const oversized = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        {
          workspaceId: ws.id,
          rawText: "X".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 1),
        },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    expect(oversized.status).toBe(413);
    const after413 = await getHydratedWorkspace(ws.id, {
      anonSessionId: anon.anonSessionId,
    });
    expect(after413.latestRun?.signalUnits.map((s) => s.id)).toEqual(["S-01", "S-02"]);
  });

  it("retains multiple submissions exceeding 150 KB combined (per-submission 150 KB cap stays)", async () => {
    const { ws, anon, cookie } = await setupIndexedWorkspace();

    const item1 = `OLD_ITEM_MARKER ${"a".repeat(60_000)}`;
    const item2 = `MID_ITEM_MARKER ${"b".repeat(60_000)}`;
    const item3 = `NEW_ITEM_MARKER ${"c".repeat(60_000)}`;

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") return { signals: [] } as T;
      return { clusters: [] } as T;
    });

    const res1 = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: `${item1}\n\n${item2}` },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    expect(res1.status).toBe(200);
    await readSSEEvents(res1);

    const res2 = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id, rawText: item3 },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    expect(res2.status).toBe(200);
    await readSSEEvents(res2);

    const hydrated = await getHydratedWorkspace(ws.id, {
      anonSessionId: anon.anonSessionId,
    });
    expect(hydrated.storedCount).toBe(3);
    expect(hydrated.pendingCount).toBe(0);
    expect(hydrated.feedbackBytesUsed).toBeGreaterThan(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES);
  });

  it("processes synced feedback sources inbox items when run with no inline payload", async () => {
    const { ws, anon, cookie } = await setupIndexedWorkspace();

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") return { signals: [] } as T;
      return { clusters: [] } as T;
    });

    const syncRes = await syncSourcesPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/sources/sync",
        { workspaceId: ws.id, sourceIds: ["intercom-support"] },
        { cookie },
      ),
    );
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { syncedCount: number };
    expect(syncBody.syncedCount).toBeGreaterThan(0);

    const runRes = await runSignalsPost(
      createJsonRequest(
        "http://127.0.0.1:3000/api/signals/run",
        { workspaceId: ws.id },
        { ...VALID_BYOK_HEADERS, cookie },
      ),
    );
    expect(runRes.status).toBe(200);
    await readSSEEvents(runRes);

    const hydrated = await getHydratedWorkspace(ws.id, {
      anonSessionId: anon.anonSessionId,
    });
    expect(hydrated.storedCount).toBe(syncBody.syncedCount);
    expect(hydrated.pendingCount).toBe(0);
  });
});
