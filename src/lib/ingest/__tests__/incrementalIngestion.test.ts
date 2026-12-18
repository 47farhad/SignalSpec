import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as feedbackPost } from "@/app/api/projects/[id]/feedback/route";
import { POST as rebuildPost } from "@/app/api/projects/[id]/rebuild/route";
import { POST as visitPost } from "@/app/api/projects/[id]/visit/route";
import { POST as runSignalsPost } from "@/app/api/signals/run/route";
import {
  DEMO_WORKSPACE_ID,
  FEEDBACK_RETENTION_DAYS,
  LLM_HEADERS,
  SESSION_COOKIES,
  SINCE_LAST_VISIT_GRACE_MIN,
  STAGE_1_LIMITS,
} from "@/lib/constants";
import {
  applyWorkspaceOverrides,
  buildRepoSnapshotKey,
  clearInboxItems,
  computeClusterFingerprint,
  createProject,
  deleteWorkspaceIssue,
  deleteWorkspaceSignal,
  getHydratedWorkspace,
  getProjectVisit,
  getSolutionSet,
  listFeedbackItems,
  listWorkspaceIssues,
  listWorkspaceSignals,
  migrateLegacyRunIfNeeded,
  recordProjectVisit,
  resetMemoryDbForTests,
  saveFeedbackItem,
  saveRepoSnapshot,
  saveSignalRun,
  saveSolutionSet,
  updateWorkspaceBackground,
  updateWorkspaceRepoSnapshot,
  upsertInboxItems,
} from "@/lib/db/firestore";
import { acquireIngestLease } from "@/lib/db/ingestLeases";
import * as pipelineModule from "@/lib/ingest/pipeline";
import {
  listWorkspacesWithPendingFeedback,
  processPendingFeedback,
} from "@/lib/ingest/pipeline";
import { acquireProcessingLease, releaseProcessingLease } from "@/lib/ingest/lease";
import { processPendingFeedbackInternal } from "@/lib/ingest/core";
import { rebuildProjectIssues } from "@/lib/ingest/rebuild";
import {
  type LLMExecutionContext,
  setMockStructuredGeneratorForTests,
} from "@/lib/llm/structuredClient";
import { encryptPayload } from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  RepoGraph,
  SignalRunDoc,
  SSEEvent,
} from "@/types/signalspec";

const VALID_BYOK_HEADERS = {
  [LLM_HEADERS.API_KEY]: "sk-ant-api03-testkey1234567890abcdef",
  [LLM_HEADERS.PROVIDER]: "anthropic",
};

const MOCK_LLM_CTX: LLMExecutionContext = {
  provider: "anthropic",
  apiKey: "sk-ant-api03-testkey1234567890abcdef",
  modelFast: "claude-haiku-4-5",
  modelDeep: "claude-sonnet-4-5",
  usedFallbackKey: false,
};

function makeGhCookie(githubUserId: string, githubLogin = "alice"): string {
  const payload: GitHubSessionPayload = {
    githubUserId,
    githubLogin,
    accessToken: `ghu_${githubUserId}_1234567890`,
    issuedAt: Date.now(),
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

async function readSSEEvents(res: Response): Promise<SSEEvent[]> {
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

async function setupIndexedProject(githubUserId = "101", name = "Billing") {
  const project = await createProject({
    githubUserId,
    name,
    repos: [{ repoFullName: "acme/app", repoSource: "public" }],
  });
  const repoGraph: RepoGraph = {
    repoFullName: "acme/app",
    defaultBranch: "main",
    commitSha: "abc1234",
    indexerVersion: "v1",
    tokenCount: 1000,
    canonicalManifest: [
      "src/api/invites.ts",
      "src/api/billing.ts",
      "src/api/webhooks.ts",
      "src/lib/auth.ts",
    ],
    selectedTier1Paths: ["src/api/invites.ts"],
    selectedTier2Paths: ["src/lib/auth.ts"],
    moduleMap: [
      {
        id: "invites",
        name: "Invites",
        layer: "backend",
        paths: ["src/api/invites.ts"],
        responsibility: "Team invites",
      },
      {
        id: "billing",
        name: "Billing",
        layer: "auth_billing",
        paths: ["src/api/billing.ts"],
        responsibility: "Billing and invoices",
      },
    ],
    dataModelSummary: "Users, invites, invoices",
    architecturalGuardrails: [],
    productCapabilityMap: {
      productSummary: "Acme SaaS",
      currentCapabilities: [],
      explicitNonCapabilities: [],
    },
  };
  const snapPath = await saveRepoSnapshot({
    repoSource: "public",
    snapshotKey: buildRepoSnapshotKey("acme/app", "abc1234"),
    doc: {
      repoFullName: "acme/app",
      commitSha: "abc1234",
      indexerVersion: "v1",
      canonicalManifest: repoGraph.canonicalManifest,
      repoGraph,
      tokenCount: 1000,
      createdAt: new Date().toISOString(),
    },
  });
  await updateWorkspaceRepoSnapshot(project.id, "acme/app", snapPath);
  return { project, snapPath };
}

describe("Incremental Feedback Ingestion Pipeline & Routes", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    resetMemoryDbForTests();
    setMockStructuredGeneratorForTests(null);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setMockStructuredGeneratorForTests(null);
    process.env = { ...originalEnv };
  });

  it("exports the exact runtime symbols from src/lib/ingest/pipeline.ts", () => {
    expect(Object.keys(pipelineModule).sort()).toEqual([
      "listWorkspacesWithPendingFeedback",
      "processPendingFeedback",
    ]);
  });

  it("stores manual feedback without an LLM key, deduplicates, enforces 413, redacts secrets, and lists pending projects oldest-first", async () => {
    const { project: p1 } = await setupIndexedProject("101", "First");
    const { project: p2 } = await setupIndexedProject("101", "Second");
    const cookie = makeGhCookie("101");

    // Store on p1 (no X-LLM-* header!) with a secret & duplicate paragraph
    const res1 = await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${p1.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          rawText:
            "Invite links expire too fast with key sk-ant-api03-supersecretkey1234567890.\n\n" +
            "Invite links expire too fast with key sk-ant-api03-supersecretkey1234567890.\n\n" +
            "Billing invoice PDF cuts off line items.",
        }),
      }),
      { params: Promise.resolve({ id: p1.id }) },
    );
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as { added: number; duplicates: number; pendingCount: number };
    expect(body1).toEqual({ added: 2, duplicates: 1, pendingCount: 2 });

    // Re-submitting identical content returns 200 with 0 added
    const dupRes = await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${p1.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ rawText: "Billing invoice PDF cuts off line items." }),
      }),
      { params: Promise.resolve({ id: p1.id }) },
    );
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toEqual({ added: 0, duplicates: 1, pendingCount: 2 });

    // Secret was redacted before persistence
    const items = await listFeedbackItems(p1.id);
    expect(items.every((i) => !i.text.includes("supersecretkey1234567890"))).toBe(true);
    expect(items.every((i) => i.status === "pending")).toBe(true);

    // >150 KB returns 413
    const bigRes = await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${p1.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ rawText: "x".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 1) }),
      }),
      { params: Promise.resolve({ id: p1.id }) },
    );
    expect(bigRes.status).toBe(413);

    // Store on p2 slightly later -> p1 appears first in listWorkspacesWithPendingFeedback
    await new Promise((r) => setTimeout(r, 10));
    await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${p2.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ rawText: "Webhooks need retry headers." }),
      }),
      { params: Promise.resolve({ id: p2.id }) },
    );

    const pending = await listWorkspacesWithPendingFeedback(10);
    expect(pending.map((p) => p.workspaceId)).toEqual([p1.id, p2.id]);
    expect(pending[0].ownerGithubUserId).toBe("101");
  });

  it("enforces tenant isolation (401/403) and demo read-only (403) across new routes", async () => {
    const { project } = await setupIndexedProject("101", "Private");
    const bobCookie = makeGhCookie("202", "bob");

    for (const [handler, url, body] of [
      [feedbackPost, `http://localhost/api/projects/${project.id}/feedback`, { rawText: "hi" }],
      [visitPost, `http://localhost/api/projects/${project.id}/visit`, {}],
      [rebuildPost, `http://localhost/api/projects/${project.id}/rebuild`, {}],
    ] as const) {
      // Unauthenticated -> 401
      const unauth = await handler(
        new NextRequest(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: project.id }) },
      );
      expect(unauth.status).toBe(401);

      // Foreign user -> 403
      const foreign = await handler(
        new NextRequest(url, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: bobCookie },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: project.id }) },
      );
      expect(foreign.status).toBe(403);

      // Demo -> 403
      const demo = await handler(
        new NextRequest(url.replace(project.id, DEMO_WORKSPACE_ID), {
          method: "POST",
          headers: { "content-type": "application/json", cookie: bobCookie },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: DEMO_WORKSPACE_ID }) },
      );
      expect(demo.status).toBe(403);
    }
  });

  it("verifies quotes per-item with item-relative offsets, allocates stable IDs across batches, and runs incremental Stage 2 assignment respecting manualModules", async () => {
    const { project } = await setupIndexedProject("101");
    const cookie = makeGhCookie("101");

    const q1 = "Invite links expire after 24 hours before teammates accept.";
    const q2 = "Invoice PDF export omits VAT registration numbers.";
    const q3 = "We also need reusable 7-day invite URLs for contractors.";

    // Batch 1: two items
    await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${project.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          rows: [
            { text: `Prefix padding here. ${q1}`, authorId: "a@acme.io", segment: "enterprise" },
            { text: `Other note: ${q2}`, authorId: "b@acme.io", segment: "default" },
          ],
        }),
      }),
      { params: Promise.resolve({ id: project.id }) },
    );

    const itemsBefore = await listFeedbackItems(project.id);
    const item1 = itemsBefore.find((i) => i.text.includes(q1))!;
    const item2 = itemsBefore.find((i) => i.text.includes(q2))!;

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: item1.id,
              verbatimQuote: q1,
              authorId: "a@acme.io",
              segment: "enterprise",
              sourceLabel: "CSV Upload",
              type: "churn_risk",
              sentiment: "churn_risk",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
            {
              id: "S-02",
              feedbackItemId: item2.id,
              verbatimQuote: q2,
              authorId: "b@acme.io",
              segment: "default",
              sourceLabel: "CSV Upload",
              type: "workflow_friction",
              sentiment: "frustrated",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/api/billing.ts"],
            },
          ],
        } as T;
      }
      if (args.stage === "stage_2_cluster") {
        return {
          clusters: [
            {
              id: "CL-01",
              slug: "invite-links",
              title: "Invite link expiration",
              summary: "Invites expire quickly.",
              signalIds: ["S-01"],
              mappedModules: ["src/api/invites.ts"],
              dominantCapabilityRelation: "bug_in_existing_flow",
              contradiction: null,
            },
            {
              id: "CL-02",
              slug: "invoice-pdf",
              title: "Invoice PDF export",
              summary: "Missing VAT.",
              signalIds: ["S-02"],
              mappedModules: ["src/api/billing.ts"],
              dominantCapabilityRelation: "missing_capability",
              contradiction: null,
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected stage ${args.stage}`);
    });

    const batch1 = await processPendingFeedback(project.id, MOCK_LLM_CTX);
    expect(batch1.processedItems).toBe(2);
    expect(batch1.newSignals).toBe(2);
    expect(batch1.newIssueIds).toEqual(["CL-01", "CL-02"]);
    expect(batch1.updatedIssueIds).toEqual([]);

    const sigs1 = await listWorkspaceSignals(project.id);
    const s1 = sigs1.find((s) => s.id === "S-01")!;
    const s2 = sigs1.find((s) => s.id === "S-02")!;
    expect(s1.feedbackItemId).toBe(item1.id);
    expect(item1.scrubbedText.slice(s1.sourceOffset[0], s1.sourceOffset[1])).toBe(q1);
    expect(s2.feedbackItemId).toBe(item2.id);
    // Offset is relative to item2 (not concatenated corpus!)
    expect(item2.scrubbedText.slice(s2.sourceOffset[0], s2.sourceOffset[1])).toBe(q2);
    expect(s2.sourceOffset[0]).toBeLessThan(item1.scrubbedText.length);

    // Manually override CL-01 mappedModules
    await applyWorkspaceOverrides(
      project.id,
      { githubUserId: "101" },
      { clusterMutations: [{ action: "update_modules", clusterId: "CL-01", mappedModules: ["src/lib/auth.ts"] }] },
    );

    // Batch 2: add q3 + a near-duplicate of q1 from same author (should be deduped) + new topic q4
    const q4 = "Webhook delivery logs should expose HTTP status codes.";
    await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${project.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          rows: [
            { text: q3, authorId: "c@acme.io", segment: "default" },
            { text: q4, authorId: "d@acme.io", segment: "default" },
            { text: `${q1} Please fix.`, authorId: "a@acme.io", segment: "enterprise" },
          ],
        }),
      }),
      { params: Promise.resolve({ id: project.id }) },
    );

    const seenStages: string[] = [];
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      seenStages.push(args.stage ?? "");
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01", // temporary ID -> must become S-03!
              verbatimQuote: q3,
              authorId: "c@acme.io",
              segment: "default",
              sourceLabel: "CSV Upload",
              type: "feature_request",
              sentiment: "neutral",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/api/invites.ts"],
            },
            {
              id: "S-02", // -> S-04
              verbatimQuote: q4,
              authorId: "d@acme.io",
              segment: "default",
              sourceLabel: "CSV Upload",
              type: "workflow_friction",
              sentiment: "frustrated",
              capabilityRelation: "missing_capability",
              mappedModules: ["src/api/webhooks.ts"],
            },
            {
              id: "S-03", // -> S-05, duplicate of S-01 (same author + same quote)
              verbatimQuote: q1,
              authorId: "a@acme.io",
              segment: "enterprise",
              sourceLabel: "CSV Upload",
              type: "churn_risk",
              sentiment: "churn_risk",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
          ],
        } as T;
      }
      if (args.stage === "stage_2_assign") {
        return {
          assignments: [{ signalId: "S-03", issueId: "CL-01" }],
          newIssues: [
            {
              id: "NEW-1", // -> must become CL-03
              slug: "webhook-logs",
              title: "Webhook delivery logs",
              summary: "Expose status codes.",
              signalIds: ["S-04"],
              mappedModules: ["src/api/webhooks.ts"],
              dominantCapabilityRelation: "missing_capability",
              contradiction: null,
            },
          ],
          updatedIssues: [
            {
              issueId: "CL-01",
              additionalMappedModules: ["src/api/invites.ts"], // ignored because manualModules=true
              contradiction: {
                summary: "Short-lived vs 7-day reusable",
                sideALabel: "Strict expiry",
                sideASignalIds: ["S-01"],
                sideBLabel: "7-day reusable",
                sideBSignalIds: ["S-03"],
              },
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected stage ${args.stage}`);
    });

    const batch2 = await processPendingFeedback(project.id, MOCK_LLM_CTX);
    expect(seenStages).toEqual(["stage_1_extract", "stage_2_assign"]);
    expect(batch2.processedItems).toBe(3);
    expect(batch2.newSignals).toBe(3);
    expect(batch2.updatedIssueIds).toEqual(["CL-01"]);
    expect(batch2.newIssueIds).toEqual(["CL-03"]);

    const sigs2 = await listWorkspaceSignals(project.id);
    expect(sigs2.map((s) => s.id)).toEqual(["S-01", "S-02", "S-03", "S-04", "S-05"]);
    expect(sigs2.find((s) => s.id === "S-05")?.duplicateOfId).toBe("S-01");

    const issues2 = await listWorkspaceIssues(project.id);
    const cl01 = issues2.find((i) => i.id === "CL-01")!;
    expect(cl01.signalIds).toEqual(["S-01", "S-03"]);
    expect(cl01.mappedModules).toEqual(["src/lib/auth.ts"]); // manualModules preserved!
    expect(cl01.contradiction?.sideBSignalIds).toEqual(["S-03"]);
    expect(issues2.find((i) => i.id === "CL-03")?.signalIds).toEqual(["S-04"]);
  });

  it("preserves manual merges/splits and overlapping issue IDs across rebuild, and invalidates changed solutionSets", async () => {
    const { project, snapPath } = await setupIndexedProject("101");
    const cookie = makeGhCookie("101");

    const now = new Date().toISOString();
    // Seed 3 signals across 2 issues via legacy run
    await saveSignalRun(project.id, {
      id: "run_seed",
      scrubbedInputHash: "h",
      extractorVersion: "v1",
      rawInputTruncated: "a\nb\nc",
      scrubbedBuffer: "a\nb\nc",
      offsetMap: [],
      authorDedupVerified: true,
      signalUnits: [
        { id: "S-01", verbatimQuote: "a", sourceOffset: [0, 1], authorId: "u1", segment: "default", sourceLabel: "x", type: "blocker", sentiment: "blocked", capabilityRelation: "bug_in_existing_flow", mappedModules: ["src/api/invites.ts"], verified: true },
        { id: "S-02", verbatimQuote: "b", sourceOffset: [2, 3], authorId: "u2", segment: "default", sourceLabel: "x", type: "blocker", sentiment: "blocked", capabilityRelation: "bug_in_existing_flow", mappedModules: ["src/api/invites.ts"], verified: true },
        { id: "S-03", verbatimQuote: "c", sourceOffset: [4, 5], authorId: "u3", segment: "default", sourceLabel: "x", type: "feature_request", sentiment: "neutral", capabilityRelation: "missing_capability", mappedModules: ["src/api/billing.ts"], verified: true },
      ],
      clusters: [
        { id: "CL-01", slug: "invites", title: "Invites", summary: "s", signalIds: ["S-01", "S-02"], mappedModules: ["src/api/invites.ts"], dominantCapabilityRelation: "bug_in_existing_flow", contradiction: null },
        { id: "CL-02", slug: "billing", title: "Billing", summary: "s", signalIds: ["S-03"], mappedModules: ["src/api/billing.ts"], dominantCapabilityRelation: "missing_capability", contradiction: null },
      ],
      createdAt: now,
    });

    // Manually split S-02 out of CL-01 into CL-03, and merge CL-02 + CL-03? Just split S-02 into a new cluster CL-03!
    await applyWorkspaceOverrides(
      project.id,
      { githubUserId: "101" },
      {
        clusterMutations: [
          { action: "split", sourceClusterId: "CL-01", signalIds: ["S-02"], newClusterTitle: "Custom Split" },
          { action: "update_modules", clusterId: "CL-02", mappedModules: ["src/lib/auth.ts"] },
        ],
      },
    );

    // Cache a stale solutionSet and a matching solutionSet for CL-02
    const validFp = computeClusterFingerprint({
      repoSnapshotPath: snapPath,
      signalIds: ["S-03"],
      mappedModules: ["src/lib/auth.ts"],
    });
    const staleFp = "deadbeef0000000000000000";
    for (const fp of [validFp, staleFp]) {
      await saveSolutionSet(project.id, {
        clusterId: "CL-02",
        clusterFingerprint: fp,
        repoSnapshotPath: snapPath,
        options: [],
        decisionGates: [],
        baseSpecDraft: {
          problemStatement: "p",
          inScopeByTier: {},
          baseNonGoals: [],
          edgeCases: [],
          baseAcceptanceCriteria: [],
          baseExecutionContract: [],
        },
        createdAt: now,
      });
    }

    // LLM proposes putting S-01 and S-02 back together — rebuild must enforce cannot-link split!
    let stage1Called = false;
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") stage1Called = true;
      if (args.stage === "stage_2_cluster") {
        return {
          clusters: [
            {
              id: "PROPOSED-A",
              slug: "invites-all",
              title: "Invites merged by LLM",
              summary: "LLM tried to merge split signals",
              signalIds: ["S-01", "S-02"],
              mappedModules: ["src/api/invites.ts"],
              dominantCapabilityRelation: "bug_in_existing_flow",
              contradiction: null,
            },
            {
              id: "PROPOSED-B",
              slug: "billing-new",
              title: "Billing renamed",
              summary: "Billing",
              signalIds: ["S-03"],
              mappedModules: ["src/api/billing.ts"],
              dominantCapabilityRelation: "missing_capability",
              contradiction: null,
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected stage ${args.stage}`);
    });

    const res = await rebuildPost(
      new NextRequest(`http://localhost/api/projects/${project.id}/rebuild`, {
        method: "POST",
        headers: { ...VALID_BYOK_HEADERS, cookie },
      }),
      { params: Promise.resolve({ id: project.id }) },
    );
    expect(res.status).toBe(200);
    const events = await readSSEEvents(res);
    expect(stage1Called).toBe(false);
    expect(events.some((e) => e.event === "complete")).toBe(true);

    const issues = await listWorkspaceIssues(project.id);
    expect(issues).toHaveLength(3);
    // S-01 and S-02 must stay in SEPARATE issues!
    const clOfS1 = issues.find((i) => i.signalIds.includes("S-01"))!;
    const clOfS2 = issues.find((i) => i.signalIds.includes("S-02"))!;
    const clOfS3 = issues.find((i) => i.signalIds.includes("S-03"))!;
    expect(clOfS1.id).toBe("CL-01");
    expect(clOfS2.id).toBe("CL-03");
    expect(clOfS2.title).toBe("Custom Split"); // manualTitle preserved
    expect(clOfS3.id).toBe("CL-02");
    expect(clOfS3.mappedModules).toEqual(["src/lib/auth.ts"]); // manualModules preserved

    // Stale solutionSet deleted, valid one kept
    expect(await getSolutionSet(project.id, staleFp)).toBeNull();
    expect(await getSolutionSet(project.id, validFp)).not.toBeNull();
  });

  it("prunes items older than 90 days along with their signals and empty issues", async () => {
    const { project } = await setupIndexedProject("101");
    const t0 = Date.parse("2026-01-01T00:00:00.000Z");

    await saveFeedbackItem(project.id, {
      id: "old_item",
      workspaceId: project.id,
      provider: "manual",
      externalId: "old_item",
      channelName: "Manual Paste",
      text: "Old bug report from last quarter.",
      scrubbedText: "Old bug report from last quarter.",
      authorId: "u1",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date(t0).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k1",
      consumedByRunId: null,
    });

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "old_item",
              verbatimQuote: "Old bug report from last quarter.",
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "old-bug",
            title: "Old bug",
            summary: "Old",
            signalIds: ["S-01"],
            mappedModules: ["src/api/invites.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });

    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, { nowMs: t0 });
    expect(await listWorkspaceIssues(project.id)).toHaveLength(1);

    // Advance clock past 90 days + 1s and run again
    const tExpired = t0 + FEEDBACK_RETENTION_DAYS * 86_400_000 + 1_000;
    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, { nowMs: tExpired });

    expect(await listFeedbackItems(project.id)).toHaveLength(0);
    expect(await listWorkspaceSignals(project.id)).toHaveLength(0);
    expect(await listWorkspaceIssues(project.id)).toHaveLength(0);
  });

  it("enforces shared processing lease: 409 PROCESSING_IN_PROGRESS for manual/rebuild and skippedReason locked for background", async () => {
    const { project } = await setupIndexedProject("101");
    const cookie = makeGhCookie("101");

    // Simulate an active background tick holding the lease via ingestLeases.ts
    const tickLease = await acquireIngestLease(project.id, "tick_abc");
    expect(tickLease.acquired).toBe(true);

    // Manual /api/signals/run -> 409
    const manualRes = await runSignalsPost(
      new NextRequest("http://localhost/api/signals/run", {
        method: "POST",
        headers: { "content-type": "application/json", ...VALID_BYOK_HEADERS, cookie },
        body: JSON.stringify({
          workspaceId: project.id,
          rawText: "Invoice export keeps timing out for large enterprise accounts.",
        }),
      }),
    );
    expect(manualRes.status).toBe(409);
    expect(((await manualRes.json()) as { code: string }).code).toBe("PROCESSING_IN_PROGRESS");

    // Rebuild -> 409
    const rebuildRes = await rebuildPost(
      new NextRequest(`http://localhost/api/projects/${project.id}/rebuild`, {
        method: "POST",
        headers: { ...VALID_BYOK_HEADERS, cookie },
      }),
      { params: Promise.resolve({ id: project.id }) },
    );
    expect(rebuildRes.status).toBe(409);

    // Background processPendingFeedback -> skips cleanly
    const bgRes = await processPendingFeedback(project.id, MOCK_LLM_CTX);
    expect(bgRes.skippedReason).toBe("locked");

    // Release and confirm a manual holder can now acquire
    await releaseProcessingLease(project.id, "tick_abc");
    const reacquired = await acquireProcessingLease(project.id, "manual_xyz", { bypassDailyCap: true });
    expect(reacquired.acquired).toBe(true);
    await releaseProcessingLease(project.id, "manual_xyz");
  });

  /** Stores one feedback item and processes it into signal S-01 / issue CL-01 at `atMs`. */
  async function seedProcessedSignal(projectId: string, atMs: number): Promise<void> {
    await saveFeedbackItem(projectId, {
      id: "item_a",
      workspaceId: projectId,
      provider: "manual",
      externalId: "item_a",
      channelName: "Manual Paste",
      text: "SSO login loops on Safari.",
      scrubbedText: "SSO login loops on Safari.",
      authorId: "u1",
      segment: "enterprise",
      sourceLabel: "Manual",
      receivedAt: new Date(atMs).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "ka",
      consumedByRunId: null,
    });

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "item_a",
              verbatimQuote: "SSO login loops on Safari.",
              authorId: "u1",
              segment: "enterprise",
              sourceLabel: "Manual",
              type: "churn_risk",
              sentiment: "churn_risk",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/lib/auth.ts"],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "sso-safari-loop",
            title: "SSO Safari loop",
            summary: "SSO fails on Safari.",
            signalIds: ["S-01"],
            mappedModules: ["src/lib/auth.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });

    await processPendingFeedbackInternal(projectId, MOCK_LLM_CTX, { nowMs: atMs });
  }

  it("computes sinceLastVisit with 30-min grace window and explicit dismiss", async () => {
    const { project } = await setupIndexedProject("101");
    const t0 = Date.parse("2026-05-01T10:00:00.000Z");

    // First visit ever: baseline set, no banner
    const first = await recordProjectVisit(project.id, { githubUserId: "101" }, { nowMs: t0 });
    expect(first.advanced).toBe(true);
    expect(first.sinceLastVisit).toBeNull();
    expect(first.lastVisitAt).toBe(new Date(t0).toISOString());

    await seedProcessedSignal(project.id, t0 + 5 * 60_000);

    // Re-open 10 min later (within 30-min grace): returns summary AND does NOT advance lastVisitAt
    const withinGrace = await recordProjectVisit(
      project.id,
      { githubUserId: "101" },
      { nowMs: t0 + 10 * 60_000 },
    );
    expect(withinGrace.advanced).toBe(false);
    expect(withinGrace.lastVisitAt).toBe(new Date(t0).toISOString());
    expect(withinGrace.sinceLastVisit?.newSignals).toBe(1);
    expect(withinGrace.sinceLastVisit?.newIssueIds).toEqual(["CL-01"]);

    // Hydrate also exposes sinceLastVisit
    const hydrated = await getHydratedWorkspace(project.id, { githubUserId: "101" });
    expect(hydrated.sinceLastVisit?.newSignals).toBe(1);
    expect(hydrated.retentionDays).toBe(FEEDBACK_RETENTION_DAYS);

    // Explicit dismiss within grace advances immediately and clears banner
    const dismissed = await recordProjectVisit(
      project.id,
      { githubUserId: "101" },
      { dismiss: true, nowMs: t0 + 12 * 60_000 },
    );
    expect(dismissed.advanced).toBe(true);
    expect(dismissed.sinceLastVisit).toBeNull();

    // After > 30 min idle, next open advances lastVisitAt
    const afterGrace = await recordProjectVisit(
      project.id,
      { githubUserId: "101" },
      { nowMs: t0 + (12 + SINCE_LAST_VISIT_GRACE_MIN + 1) * 60_000 },
    );
    expect(afterGrace.advanced).toBe(true);
  });

  it("keeps the since-last-visit summary stable across refreshes and polls until dismiss", async () => {
    const { project } = await setupIndexedProject("101");
    const viewer = { githubUserId: "101" };
    const t0 = Date.parse("2026-05-01T10:00:00.000Z");
    const since = new Date(t0).toISOString();

    await recordProjectVisit(project.id, viewer, { nowMs: t0 });
    await seedProcessedSignal(project.id, t0 + 5 * 60_000);

    // Fresh open after the grace window advances lastVisitAt but returns the summary since the old baseline.
    const openAt = t0 + 3 * 60 * 60_000;
    const opened = await recordProjectVisit(project.id, viewer, { nowMs: openAt });
    expect(opened.advanced).toBe(true);
    expect(opened.sinceLastVisit).toMatchObject({ since, newSignals: 1 });

    // Refresh / 60 s poll re-hydrates: the summary is unchanged and the visit is never advanced.
    for (let i = 0; i < 2; i++) {
      const hydrated = await getHydratedWorkspace(project.id, viewer);
      expect(hydrated.sinceLastVisit).toMatchObject({ since, newSignals: 1 });
    }
    expect((await getProjectVisit("101", project.id))?.lastVisitAt).toBe(new Date(openAt).toISOString());

    // A re-open within grace keeps the same summary.
    const again = await recordProjectVisit(project.id, viewer, { nowMs: openAt + 5 * 60_000 });
    expect(again.advanced).toBe(false);
    expect(again.sinceLastVisit).toMatchObject({ since, newSignals: 1 });

    // Dismiss advances immediately and clears the frozen summary.
    const dismissed = await recordProjectVisit(project.id, viewer, { dismiss: true, nowMs: openAt + 6 * 60_000 });
    expect(dismissed.sinceLastVisit).toBeNull();
    expect((await getHydratedWorkspace(project.id, viewer)).sinceLastVisit).toBeNull();
  });

  it("lazily and idempotently migrates a legacy latestRun into signals and issues once", async () => {
    const { project } = await setupIndexedProject("101");
    const legacy: SignalRunDoc = {
      id: "run_legacy",
      scrubbedInputHash: "hash1",
      extractorVersion: "v1",
      rawInputTruncated: "Legacy feedback text",
      scrubbedBuffer: "Legacy feedback text",
      offsetMap: [],
      authorDedupVerified: false,
      signalUnits: [
        {
          id: "S-04",
          verbatimQuote: "Legacy feedback text",
          sourceOffset: [0, 20],
          authorId: null,
          segment: "default",
          sourceLabel: "Legacy",
          type: "workflow_friction",
          sentiment: "neutral",
          capabilityRelation: "bug_in_existing_flow",
          mappedModules: ["src/api/invites.ts"],
          verified: true,
        },
      ],
      clusters: [
        {
          id: "CL-03",
          slug: "legacy-issue",
          title: "Legacy issue",
          summary: "From legacy run",
          signalIds: ["S-04"],
          mappedModules: ["src/api/invites.ts"],
          dominantCapabilityRelation: "bug_in_existing_flow",
          contradiction: null,
        },
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await saveSignalRun(project.id, legacy);

    // Run migration twice concurrently / sequentially
    const [m1, m2] = await Promise.all([
      migrateLegacyRunIfNeeded(project.id),
      migrateLegacyRunIfNeeded(project.id),
    ]);
    expect(m1.migratedToIncrementalAt).toBeTruthy();
    expect(m2.migratedToIncrementalAt).toBeTruthy();
    expect(m1.nextSignalSeq).toBe(5);
    expect(m1.nextIssueSeq).toBe(4);

    expect((await listWorkspaceSignals(project.id)).map((s) => s.id)).toEqual(["S-04"]);
    expect((await listWorkspaceIssues(project.id)).map((c) => c.id)).toEqual(["CL-03"]);
  });

  it("invalidates cached solutionSets when retention pruning removes/shrinks issues or incremental assignment grows them", async () => {
    const { project, snapPath } = await setupIndexedProject("101");
    const t0 = Date.parse("2026-01-01T00:00:00.000Z");

    await saveFeedbackItem(project.id, {
      id: "old_1",
      workspaceId: project.id,
      provider: "manual",
      externalId: "old_1",
      channelName: "Manual Paste",
      text: "Old invite issue.",
      scrubbedText: "Old invite issue.",
      authorId: "u1",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date(t0).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_old_1",
      consumedByRunId: null,
    });
    await saveFeedbackItem(project.id, {
      id: "fresh_1",
      workspaceId: project.id,
      provider: "manual",
      externalId: "fresh_1",
      channelName: "Manual Paste",
      text: "Fresh billing issue.",
      scrubbedText: "Fresh billing issue.",
      authorId: "u2",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date(t0 + (FEEDBACK_RETENTION_DAYS - 1) * 86_400_000).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_fresh_1",
      consumedByRunId: null,
    });

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "old_1",
              verbatimQuote: "Old invite issue.",
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
            {
              id: "S-02",
              feedbackItemId: "fresh_1",
              verbatimQuote: "Fresh billing issue.",
              authorId: "u2",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/billing.ts"],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "old-invite",
            title: "Old invite",
            summary: "Old",
            signalIds: ["S-01"],
            mappedModules: ["src/api/invites.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
          {
            id: "CL-02",
            slug: "fresh-billing",
            title: "Fresh billing",
            summary: "Fresh",
            signalIds: ["S-02"],
            mappedModules: ["src/api/billing.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });

    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, {
      nowMs: t0 + (FEEDBACK_RETENTION_DAYS - 1) * 86_400_000,
    });

    const fp1 = computeClusterFingerprint({
      repoSnapshotPath: snapPath,
      signalIds: ["S-01"],
      mappedModules: ["src/api/invites.ts"],
    });
    const fp2 = computeClusterFingerprint({
      repoSnapshotPath: snapPath,
      signalIds: ["S-02"],
      mappedModules: ["src/api/billing.ts"],
    });
    const emptyDraft = {
      problemStatement: "p",
      inScopeByTier: {},
      baseNonGoals: [],
      edgeCases: [],
      baseAcceptanceCriteria: [],
      baseExecutionContract: [],
    };
    await saveSolutionSet(project.id, {
      clusterFingerprint: fp1,
      clusterId: "CL-01",
      repoSnapshotPath: snapPath,
      options: [],
      decisionGates: [],
      baseSpecDraft: emptyDraft,
      createdAt: new Date(t0).toISOString(),
    });
    await saveSolutionSet(project.id, {
      clusterFingerprint: fp2,
      clusterId: "CL-02",
      repoSnapshotPath: snapPath,
      options: [],
      decisionGates: [],
      baseSpecDraft: emptyDraft,
      createdAt: new Date(t0).toISOString(),
    });

    // Prune old_1 past 90 days -> CL-01 deleted and its solutionSet removed; CL-02 preserved
    const tPrune = t0 + FEEDBACK_RETENTION_DAYS * 86_400_000 + 1_000;
    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, { nowMs: tPrune });
    expect(await getSolutionSet(project.id, fp1)).toBeNull();
    expect(await getSolutionSet(project.id, fp2)).not.toBeNull();

    // Add a new item assigned to CL-02 -> CL-02's stale solutionSet is also invalidated
    await saveFeedbackItem(project.id, {
      id: "fresh_2",
      workspaceId: project.id,
      provider: "manual",
      externalId: "fresh_2",
      channelName: "Manual Paste",
      text: "Another billing report.",
      scrubbedText: "Another billing report.",
      authorId: "u3",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date(tPrune + 1_000).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_fresh_2",
      consumedByRunId: null,
    });
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "fresh_2",
              verbatimQuote: "Another billing report.",
              authorId: "u3",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/billing.ts"],
            },
          ],
        } as T;
      }
      return {
        assignments: [{ signalId: "S-03", issueId: "CL-02" }],
        newIssues: [],
      } as T;
    });
    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, { nowMs: tPrune + 2_000 });
    expect(await getSolutionSet(project.id, fp2)).toBeNull();
  });

  it("clearInboxItems preserves manual and CSV feedback items while clearing external items", async () => {
    const { project } = await setupIndexedProject("101");
    const cookie = makeGhCookie("101");
    await feedbackPost(
      new NextRequest(`http://localhost/api/projects/${project.id}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ rawText: "Manual paste feedback." }),
      }),
      { params: Promise.resolve({ id: project.id }) },
    );
    await upsertInboxItems(project.id, { githubUserId: "101" }, [
      {
        provider: "slack",
        externalId: "sl_1",
        channelName: "#support",
        text: "Slack message feedback.",
        authorId: "u1",
        segment: "default",
        sourceLabel: "Slack #support",
      },
    ]);

    const cleared = await clearInboxItems(project.id, { githubUserId: "101" });
    expect(cleared).toBe(1);
    const remaining = await listFeedbackItems(project.id);
    expect(remaining.map((i) => i.provider)).toEqual(["manual"]);
  });

  it("translates assembled latestRun sourceOffsets across multiple items and does not resurrect pruned legacy runs", async () => {
    const { project } = await setupIndexedProject("101");
    const q1 = "First item verbatim quote.";
    const q2 = "Second item verbatim quote.";
    const nowBase = Date.now();
    await saveFeedbackItem(project.id, {
      id: "it_1",
      workspaceId: project.id,
      provider: "manual",
      externalId: "it_1",
      channelName: "Manual Paste",
      text: `AAA ${q1}`,
      scrubbedText: `AAA ${q1}`,
      authorId: "u1",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date(nowBase).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_it_1",
      consumedByRunId: null,
    });
    await saveFeedbackItem(project.id, {
      id: "it_2",
      workspaceId: project.id,
      provider: "manual",
      externalId: "it_2",
      channelName: "Manual Paste",
      text: `BBB ${q2}`,
      scrubbedText: `BBB ${q2}`,
      authorId: "u2",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date(nowBase + 1_000).toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_it_2",
      consumedByRunId: null,
    });

    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "it_1",
              verbatimQuote: q1,
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
            {
              id: "S-02",
              feedbackItemId: "it_2",
              verbatimQuote: q2,
              authorId: "u2",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/billing.ts"],
            },
          ],
        } as T;
      }
      return {
        clusters: [
          {
            id: "CL-01",
            slug: "both",
            title: "Both",
            summary: "Both",
            signalIds: ["S-01", "S-02"],
            mappedModules: ["src/api/invites.ts"],
            dominantCapabilityRelation: "bug_in_existing_flow",
            contradiction: null,
          },
        ],
      } as T;
    });

    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX);
    const hydrated = await getHydratedWorkspace(project.id, { githubUserId: "101" });
    const run = hydrated.latestRun!;
    for (const sig of run.signalUnits) {
      expect(run.scrubbedBuffer.slice(sig.sourceOffset[0], sig.sourceOffset[1])).toBe(
        sig.verbatimQuote,
      );
    }

    // Migrated legacy workspace with all signals/issues removed must not resurrect legacyRun
    const { project: leg } = await setupIndexedProject("101", "LegacyEmpty");
    await saveSignalRun(leg.id, {
      id: "run_old",
      scrubbedInputHash: "h",
      extractorVersion: "v1",
      rawInputTruncated: "Old",
      scrubbedBuffer: "Old",
      offsetMap: [],
      authorDedupVerified: false,
      signalUnits: [
        {
          id: "S-01",
          verbatimQuote: "Old",
          sourceOffset: [0, 3],
          authorId: null,
          segment: "default",
          sourceLabel: "Legacy",
          type: "blocker",
          sentiment: "blocked",
          capabilityRelation: "bug_in_existing_flow",
          mappedModules: [],
          verified: true,
        },
      ],
      clusters: [
        {
          id: "CL-01",
          slug: "old",
          title: "Old",
          summary: "Old",
          signalIds: ["S-01"],
          mappedModules: [],
          dominantCapabilityRelation: "bug_in_existing_flow",
          contradiction: null,
        },
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await migrateLegacyRunIfNeeded(leg.id);
    await deleteWorkspaceSignal(leg.id, "S-01");
    await deleteWorkspaceIssue(leg.id, "CL-01");
    const legHydrated = await getHydratedWorkspace(leg.id, { githubUserId: "101" });
    expect(legHydrated.latestRun).toBeNull();
  });

  it("does not persist orphaned signals when aborted after Stage 1, and preserves omitted signals on rebuild (or skips on abort)", async () => {
    const { project } = await setupIndexedProject("101");
    await saveFeedbackItem(project.id, {
      id: "ab_1",
      workspaceId: project.id,
      provider: "manual",
      externalId: "ab_1",
      channelName: "Manual Paste",
      text: "Abort test quote.",
      scrubbedText: "Abort test quote.",
      authorId: "u1",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date().toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_ab_1",
      consumedByRunId: null,
    });

    const controller = new AbortController();
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        controller.abort();
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "ab_1",
              verbatimQuote: "Abort test quote.",
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
          ],
        } as T;
      }
      throw new Error("Stage 2 should not run after abort");
    });

    const aborted = await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, {
      signal: controller.signal,
    });
    expect(aborted.skippedReason).toBe("aborted");
    expect(await listWorkspaceSignals(project.id)).toHaveLength(0);
    expect((await listFeedbackItems(project.id))[0].status).toBe("pending");
    expect((await getHydratedWorkspace(project.id, { githubUserId: "101" })).background.state).toBe("idle");

    // Process normally, then rebuild where LLM omits S-01 -> fallback cluster preserves it
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "ab_1",
              verbatimQuote: "Abort test quote.",
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
          ],
        } as T;
      }
      return { clusters: [] } as T;
    });
    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX);
    const rebuilt = await rebuildProjectIssues(project.id, MOCK_LLM_CTX);
    expect(rebuilt.issueCount).toBe(1);
    expect((await listWorkspaceIssues(project.id))[0].signalIds).toEqual(["S-01"]);

    // Aborted rebuild leaves existing issues untouched
    const rebuildCtrl = new AbortController();
    setMockStructuredGeneratorForTests(async <T>() => {
      rebuildCtrl.abort();
      return {
        clusters: [
          {
            id: "CL-99",
            slug: "replaced",
            title: "Replaced",
            summary: "Should not persist",
            signalIds: ["S-01"],
            mappedModules: ["src/api/billing.ts"],
            dominantCapabilityRelation: "missing_capability",
            contradiction: null,
          },
        ],
      } as T;
    });
    await rebuildProjectIssues(project.id, MOCK_LLM_CTX, { signal: rebuildCtrl.signal });
    expect((await listWorkspaceIssues(project.id))[0].title).toBe("Additional customer feedback");
    expect((await getHydratedWorkspace(project.id, { githubUserId: "101" })).background.state).toBe("idle");
  });

  it("filters backed-off projects in listWorkspacesWithPendingFeedback and auto-recovers when a repo is indexed", async () => {
    const { project: indexed, snapPath } = await setupIndexedProject("101", "Indexed");
    const unindexed = await createProject({
      githubUserId: "101",
      name: "Unindexed",
      repos: [{ repoFullName: "acme/app", repoSource: "public" }],
    });
    const noModel = await createProject({
      githubUserId: "202",
      name: "NoModel",
      repos: [{ repoFullName: "acme/app", repoSource: "public" }],
    });
    const now = Date.now();
    await updateWorkspaceBackground(indexed.id, {}, { hasPendingFeedback: true, oldestPendingAt: new Date(now + 1000).toISOString() });
    await updateWorkspaceBackground(
      unindexed.id,
      { skipReason: "repo_not_indexed", nextEligibleAt: new Date(now + 60_000).toISOString() },
      { hasPendingFeedback: true, oldestPendingAt: new Date(now).toISOString() },
    );
    await updateWorkspaceBackground(
      noModel.id,
      { skipReason: "no_model", nextEligibleAt: new Date(now + 60_000).toISOString() },
      { hasPendingFeedback: true, oldestPendingAt: new Date(now - 1000).toISOString() },
    );

    const initial = await listWorkspacesWithPendingFeedback(10, now);
    expect(initial).toEqual([{ workspaceId: indexed.id, ownerGithubUserId: "101", hasIndexedRepo: true }]);

    // Attaching a snapshot immediately makes the repo_not_indexed project eligible again.
    await updateWorkspaceRepoSnapshot(unindexed.id, "acme/app", snapPath);
    const afterIndex = await listWorkspacesWithPendingFeedback(10, now);
    expect(afterIndex.map((c) => c.workspaceId)).toEqual([unindexed.id, indexed.id]);
    expect(afterIndex[0].hasIndexedRepo).toBe(true);

    // Once backoff expires, the no_model project is returned again.
    const afterExpiry = await listWorkspacesWithPendingFeedback(10, now + 60_001);
    expect(afterExpiry.map((c) => c.workspaceId)).toEqual([noModel.id, unindexed.id, indexed.id]);
  });

  it("aborts in-flight LLM calls at deadlineMs and skips repair/Stage 2 without half-persisting", async () => {
    const { project } = await setupIndexedProject("101");
    await saveFeedbackItem(project.id, {
      id: "dl_1",
      workspaceId: project.id,
      provider: "manual",
      externalId: "dl_1",
      channelName: "Manual Paste",
      text: "Deadline test quote.",
      scrubbedText: "Deadline test quote.",
      authorId: "u1",
      segment: "default",
      sourceLabel: "Manual",
      receivedAt: new Date().toISOString(),
      status: "pending",
      processedAt: null,
      dedupeKey: "k_dl_1",
      consumedByRunId: null,
    });

    // 1. In-flight Stage 1 call receives abortSignal and rejects on deadline.
    setMockStructuredGeneratorForTests(async <T>(args: { abortSignal?: AbortSignal }) => {
      expect(args.abortSignal).toBeDefined();
      return await new Promise<T>((_resolve, reject) => {
        args.abortSignal!.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        );
      });
    });

    const timedOut = await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, {
      deadlineMs: Date.now() + 25,
    });
    expect(timedOut.skippedReason).toBe("aborted");
    expect(await listWorkspaceSignals(project.id)).toHaveLength(0);
    expect((await listFeedbackItems(project.id))[0].status).toBe("pending");
    expect((await getHydratedWorkspace(project.id, { githubUserId: "101" })).background.state).toBe("idle");

    // 2. Deadline expires right after Stage 1 returns an unverified quote -> no repair, no Stage 2.
    const stages: string[] = [];
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      stages.push(args.stage ?? "unknown");
      if (args.stage === "stage_1_extract") {
        await new Promise((r) => setTimeout(r, 30));
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "dl_1",
              verbatimQuote: "nonexistent quote needing repair",
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected stage ${args.stage}`);
    });

    const beforeRepair = await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX, {
      deadlineMs: Date.now() + 15,
    });
    expect(beforeRepair.skippedReason).toBe("aborted");
    expect(stages).toEqual(["stage_1_extract"]);
    expect((await listFeedbackItems(project.id))[0].status).toBe("pending");
    expect((await getHydratedWorkspace(project.id, { githubUserId: "101" })).background.state).toBe("idle");

    // 3. Rebuild passes abortSignal from deadlineMs and resets background state cleanly on abort.
    setMockStructuredGeneratorForTests(async <T>(args: { stage?: string }) => {
      if (args.stage === "stage_1_extract") {
        return {
          signals: [
            {
              id: "S-01",
              feedbackItemId: "dl_1",
              verbatimQuote: "Deadline test quote.",
              authorId: "u1",
              segment: "default",
              sourceLabel: "Manual",
              type: "blocker",
              sentiment: "blocked",
              capabilityRelation: "bug_in_existing_flow",
              mappedModules: ["src/api/invites.ts"],
            },
          ],
        } as T;
      }
      return { clusters: [] } as T;
    });
    await processPendingFeedbackInternal(project.id, MOCK_LLM_CTX);
    setMockStructuredGeneratorForTests(async <T>(args: { abortSignal?: AbortSignal }) => {
      expect(args.abortSignal).toBeDefined();
      return await new Promise<T>((_resolve, reject) => {
        args.abortSignal!.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        );
      });
    });
    const abortedRebuild = await rebuildProjectIssues(project.id, MOCK_LLM_CTX, {
      deadlineMs: Date.now() + 25,
    });
    expect(abortedRebuild.issueCount).toBe(1);
    expect((await listWorkspaceIssues(project.id))).toHaveLength(1);
    expect((await getHydratedWorkspace(project.id, { githubUserId: "101" })).background.state).toBe("idle");
  });
});
