import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyWorkspaceOverrides,
  buildRepoSnapshotKey,
  computeClusterFingerprint,
  consumeFallbackRateLimit,
  createWorkspace,
  getHydratedWorkspace,
  getRepoSnapshot,
  getSolutionSet,
  getWorkspaceWithAccessCheck,
  listMemoryDbPathsForTests,
  PayloadTooLargeError,
  resetMemoryDbForTests,
  resolveRepoSnapshotPath,
  saveRepoSnapshot,
  saveSignalRun,
  saveSolutionSet,
  TenantIsolationError,
  WorkspaceExpiredError,
  WorkspaceForbiddenError,
} from "@/lib/db/firestore";
import {
  FALLBACK_RATE_LIMITS,
  SESSION_COOKIES,
  STAGE_1_LIMITS,
} from "@/lib/constants";
import type {
  RepoSnapshotDoc,
  SignalRunDoc,
  SolutionSetDoc,
} from "@/types/signalspec";

function makeSnapshotDoc(repoFullName: string): RepoSnapshotDoc {
  return {
    repoFullName,
    commitSha: "abc123def",
    indexerVersion: "v1",
    canonicalManifest: ["README.md", "src/lib/auth/rbac.ts", "prisma/schema.prisma"],
    repoGraph: {
      repoFullName,
      defaultBranch: "main",
      commitSha: "abc123def",
      indexerVersion: "v1",
      tokenCount: 12000,
      canonicalManifest: ["README.md", "src/lib/auth/rbac.ts", "prisma/schema.prisma"],
      selectedTier1Paths: ["README.md"],
      selectedTier2Paths: ["src/lib/auth/rbac.ts", "prisma/schema.prisma"],
      moduleMap: [],
      dataModelSummary: "Users and Workspaces tables.",
      architecturalGuardrails: ["Use RBAC helper"],
      productCapabilityMap: {
        productSummary: "Test repo",
        currentCapabilities: [],
        explicitNonCapabilities: [],
      },
    },
    tokenCount: 12000,
    createdAt: new Date().toISOString(),
  };
}

function makeSampleRun(): SignalRunDoc {
  return {
    id: "run_01",
    scrubbedInputHash: "hash_01",
    extractorVersion: "v1",
    rawInputTruncated: "Invites expire too quickly and break enterprise onboarding.",
    scrubbedBuffer: "Invites expire too quickly and break enterprise onboarding.",
    offsetMap: [{ scrubbedStart: 0, scrubbedEnd: 58, rawStart: 0, rawEnd: 58 }],
    authorDedupVerified: true,
    signalUnits: [
      {
        id: "S-01",
        verbatimQuote: "Invites expire too quickly",
        sourceOffset: [0, 26],
        authorId: "acct_1",
        segment: "default",
        sourceLabel: "Intercom",
        type: "workflow_friction",
        sentiment: "frustrated",
        capabilityRelation: "bug_in_existing_flow",
        mappedModules: ["src/app/api/invites/route.ts"],
        verified: true,
      },
      {
        id: "S-02",
        verbatimQuote: "break enterprise onboarding",
        sourceOffset: [31, 58],
        authorId: "acct_2",
        segment: "enterprise",
        sourceLabel: "Churn Email",
        type: "churn_risk",
        sentiment: "churn_risk",
        capabilityRelation: "missing_capability",
        mappedModules: ["src/lib/auth/rbac.ts", "prisma/schema.prisma"],
        verified: true,
      },
    ],
    clusters: [
      {
        id: "CL-01",
        slug: "invite-links",
        title: "Invite Links",
        summary: "Invite expiration friction.",
        signalIds: ["S-01"],
        mappedModules: ["src/app/api/invites/route.ts"],
        dominantCapabilityRelation: "bug_in_existing_flow",
        contradiction: null,
      },
      {
        id: "CL-02",
        slug: "enterprise-rbac",
        title: "Enterprise RBAC",
        summary: "Admin-gated invites.",
        signalIds: ["S-02"],
        mappedModules: ["src/lib/auth/rbac.ts"],
        dominantCapabilityRelation: "missing_capability",
        contradiction: null,
      },
    ],
    createdAt: new Date().toISOString(),
  };
}

describe("db/firestore — private tenant isolation & snapshot caching", () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    resetMemoryDbForTests();
  });

  it("isolates OAuth private snapshots under users/{githubUserId}/repoSnapshots and blocks missing githubUserId", async () => {
    const key = buildRepoSnapshotKey("acme/secret-saas", "deadbeef123", "v1");
    expect(key).toBe("acme__secret-saas__deadbeef123__v1");

    // Must throw if githubUserId is absent for oauth repoSource
    expect(() =>
      resolveRepoSnapshotPath({ repoSource: "oauth", snapshotKey: key }),
    ).toThrow(TenantIsolationError);

    const user1Path = await saveRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "gh_user_1",
      snapshotKey: key,
      doc: makeSnapshotDoc("acme/secret-saas"),
    });
    expect(user1Path).toBe(`users/gh_user_1/repoSnapshots/${key}`);

    // User 1 can read their own snapshot
    const foundUser1 = await getRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "gh_user_1",
      snapshotKey: key,
    });
    expect(foundUser1?.repoFullName).toBe("acme/secret-saas");

    // User 2 CANNOT read User 1's private snapshot
    const foundUser2 = await getRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "gh_user_2",
      snapshotKey: key,
    });
    expect(foundUser2).toBeNull();

    // Public cache CANNOT read User 1's private snapshot
    const foundPublic = await getRepoSnapshot({
      repoSource: "public",
      snapshotKey: key,
    });
    expect(foundPublic).toBeNull();

    // Local snapshots are never placed under publicRepoSnapshots
    const localPath = await saveRepoSnapshot({
      repoSource: "local",
      snapshotKey: key,
      doc: makeSnapshotDoc("local/my-app"),
    });
    expect(localPath).toBe(`users/local-dev/repoSnapshots/${key}`);
    expect(
      listMemoryDbPathsForTests().some((p) =>
        p.startsWith("publicRepoSnapshots/"),
      ),
    ).toBe(false);
  });
});

describe("db/firestore — workspace ownership, lazy 24h anon expiry, 150KB cap & overrides", () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    resetMemoryDbForTests();
    vi.useRealTimers();
  });

  it("enforces ownership checks and lazy 24-hour expiry for anonymous Path B workspaces", async () => {
    vi.useFakeTimers();
    const baseTime = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(baseTime);

    const anonWs = await createWorkspace({
      ownerType: "anon",
      ownerId: "anon_session_abc",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });

    expect(anonWs.expiresAt).toBe(
      new Date(
        baseTime.getTime() + SESSION_COOKIES.ANON_WORKSPACE_TTL_MS,
      ).toISOString(),
    );

    // Owner can access within 24h
    const loaded = await getWorkspaceWithAccessCheck(anonWs.id, {
      anonSessionId: "anon_session_abc",
    });
    expect(loaded.id).toBe(anonWs.id);

    // Different anonymous session is forbidden (403)
    await expect(
      getWorkspaceWithAccessCheck(anonWs.id, {
        anonSessionId: "anon_session_other",
      }),
    ).rejects.toThrow(WorkspaceForbiddenError);

    // Advance clock past 24h -> lazy expiry throws 410 WorkspaceExpiredError
    vi.setSystemTime(
      new Date(baseTime.getTime() + SESSION_COOKIES.ANON_WORKSPACE_TTL_MS + 1000),
    );
    await expect(
      getWorkspaceWithAccessCheck(anonWs.id, {
        anonSessionId: "anon_session_abc",
      }),
    ).rejects.toThrow(WorkspaceExpiredError);

    vi.useRealTimers();
  });

  it("allows unauthenticated read access to demo workspaces but rejects server mutations", async () => {
    const demoWs = await createWorkspace({
      id: "demo-dub",
      ownerType: "demo",
      ownerId: "system",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });
    expect(demoWs.expiresAt).toBeNull();

    const readOk = await getWorkspaceWithAccessCheck("demo-dub", {});
    expect(readOk.ownerType).toBe("demo");

    await expect(
      applyWorkspaceOverrides("demo-dub", {}, { activeLens: "stop_churn" }),
    ).rejects.toThrow(WorkspaceForbiddenError);
  });

  it("rejects SignalRunDoc payloads exceeding 150 KB to guarantee Firestore 1 MiB safety", async () => {
    const ws = await createWorkspace({
      ownerType: "github",
      ownerId: "gh_42",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });

    const oversized = "x".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 10);
    const run = makeSampleRun();
    run.rawInputTruncated = oversized;

    await expect(saveSignalRun(ws.id, run)).rejects.toThrow(
      PayloadTooLargeError,
    );
  });

  it("persists overrides: activeLens, signalOverrides, cluster merge/split/update_modules (with E0), and specSelections", async () => {
    const ws = await createWorkspace({
      ownerType: "github",
      ownerId: "gh_99",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });
    await saveSignalRun(ws.id, makeSampleRun());

    const viewer = { githubUserId: "gh_99" };

    // 1. Update lens + signal override + update_modules (recomputes E0!) + specSelection
    const afterUpdate = await applyWorkspaceOverrides(ws.id, viewer, {
      activeLens: "quick_wins",
      signalOverrides: {
        "S-01": { type: "blocker", segment: "enterprise" },
      },
      clusterMutations: [
        {
          action: "update_modules",
          clusterId: "CL-01",
          mappedModules: [
            "src/components/InviteModal.tsx",
            "src/app/api/invites/route.ts",
            "src/lib/auth/rbac.ts",
            "prisma/schema.prisma",
          ],
        },
      ],
      specSelections: {
        "CL-01": {
          selectedOptionTier: "B",
          activeGateChoices: { "DG-01": "A" },
        },
      },
    });

    expect(afterUpdate.workspace.activeLens).toBe("quick_wins");
    const s01 = afterUpdate.latestRun?.signalUnits.find((s) => s.id === "S-01");
    expect(s01?.type).toBe("blocker");
    expect(s01?.segment).toBe("enterprise");

    // 4 modules (base 1.5) + schema (+1.5) + auth (+1.0) + full-stack (+0.5) = 4.5
    const cl01 = afterUpdate.latestRun?.clusters.find((c) => c.id === "CL-01");
    expect(cl01?.provisionalEffort?.score).toBe(4.5);
    expect(cl01?.provisionalEffort?.touchesSchemaOrDb).toBe(true);
    expect(cl01?.provisionalEffort?.touchesAuthOrBilling).toBe(true);
    expect(cl01?.provisionalEffort?.spansFrontendAndBackend).toBe(true);

    expect(afterUpdate.compiledSpecsByClusterId["CL-01"]?.selectedOptionTier).toBe("B");
    expect(afterUpdate.compiledSpecsByClusterId["CL-01"]?.activeGateChoices).toEqual({
      "DG-01": "A",
    });

    // 2. Merge CL-02 into CL-01
    const afterMerge = await applyWorkspaceOverrides(ws.id, viewer, {
      clusterMutations: [
        { action: "merge", sourceClusterId: "CL-02", targetClusterId: "CL-01" },
      ],
    });
    expect(afterMerge.latestRun?.clusters).toHaveLength(1);
    expect(afterMerge.latestRun?.clusters[0].signalIds).toEqual(["S-01", "S-02"]);
    expect(afterMerge.latestRun?.clusters[0].mergedFromClusterIds).toEqual(["CL-02"]);

    // 3. Split S-02 out into a new cluster
    const afterSplit = await applyWorkspaceOverrides(ws.id, viewer, {
      clusterMutations: [
        {
          action: "split",
          sourceClusterId: "CL-01",
          signalIds: ["S-02"],
          newClusterTitle: "Enterprise Controls",
        },
      ],
    });
    expect(afterSplit.latestRun?.clusters).toHaveLength(2);
    const spawned = afterSplit.latestRun?.clusters.find(
      (c) => c.title === "Enterprise Controls",
    );
    expect(spawned?.signalIds).toEqual(["S-02"]);
    expect(spawned?.provisionalEffort?.touchesSchemaOrDb).toBe(true);
  });

  it("computes deterministic cluster fingerprints and caches SolutionSetDoc", async () => {
    const ws = await createWorkspace({
      ownerType: "github",
      ownerId: "gh_1",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });

    const fp1 = computeClusterFingerprint({
      repoSnapshotPath: "publicRepoSnapshots/dubinc__dub__abc__v1",
      signalIds: ["S-02", "S-01"],
      mappedModules: ["b.ts", "a.ts"],
    });
    const fp2 = computeClusterFingerprint({
      repoSnapshotPath: "publicRepoSnapshots/dubinc__dub__abc__v1",
      signalIds: ["S-01", "S-02"],
      mappedModules: ["a.ts", "b.ts"],
    });
    expect(fp1).toBe(fp2);
    expect(fp1).toHaveLength(64);

    const doc: SolutionSetDoc = {
      clusterId: "CL-01",
      clusterFingerprint: fp1,
      repoSnapshotPath: "publicRepoSnapshots/dubinc__dub__abc__v1",
      options: [],
      decisionGates: [],
      baseSpecDraft: {
        problemStatement: "Test",
        inScopeByTier: {},
        baseNonGoals: [],
        edgeCases: [],
        baseAcceptanceCriteria: [],
        baseExecutionContract: [],
      },
      createdAt: new Date().toISOString(),
    };

    await saveSolutionSet(ws.id, doc);
    expect(await getSolutionSet(ws.id, fp1)).toEqual(doc);

    const hydrated = await getHydratedWorkspace(ws.id, { githubUserId: "gh_1" });
    expect(hydrated.solutionSetsByClusterId["CL-01"]?.clusterFingerprint).toBe(fp1);
  });
});

describe("db/firestore — fallback Gemini rate limits (3/IP/hr + 25/global/day)", () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    resetMemoryDbForTests();
  });

  it("enforces max 3 runs per IP per hour and resets after window elapses", async () => {
    const t0 = Date.parse("2026-02-01T10:00:00.000Z");

    expect((await consumeFallbackRateLimit("203.0.113.10", t0)).allowed).toBe(true);
    expect((await consumeFallbackRateLimit("203.0.113.10", t0 + 1000)).allowed).toBe(true);
    expect((await consumeFallbackRateLimit("203.0.113.10", t0 + 2000)).allowed).toBe(true);

    // 4th within same hour is blocked
    const blocked = await consumeFallbackRateLimit("203.0.113.10", t0 + 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain("Per-IP");

    // Different IP is still allowed
    expect((await consumeFallbackRateLimit("203.0.113.11", t0 + 3000)).allowed).toBe(true);

    // After 1 hour, first IP resets
    const afterHour = await consumeFallbackRateLimit(
      "203.0.113.10",
      t0 + FALLBACK_RATE_LIMITS.IP_WINDOW_MS + 1000,
    );
    expect(afterHour.allowed).toBe(true);
  });

  it("enforces max 25 global fallback runs per day across distinct IPs", async () => {
    const t0 = Date.parse("2026-02-02T00:00:00.000Z");

    for (let i = 0; i < FALLBACK_RATE_LIMITS.MAX_GLOBAL_RUNS_PER_DAY; i++) {
      const res = await consumeFallbackRateLimit(`198.51.100.${i}`, t0 + i * 100);
      expect(res.allowed).toBe(true);
    }

    // 26th global run on a fresh IP is blocked
    const blocked = await consumeFallbackRateLimit("198.51.100.200", t0 + 5000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain("Daily global");

    // Resets after 24 hours
    const nextDay = await consumeFallbackRateLimit(
      "198.51.100.200",
      t0 + FALLBACK_RATE_LIMITS.GLOBAL_WINDOW_MS + 1000,
    );
    expect(nextDay.allowed).toBe(true);
  });
});
