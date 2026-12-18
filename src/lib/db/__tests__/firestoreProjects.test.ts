import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_LIMITS } from "@/lib/constants";
import {
  addRepoToProject,
  buildRepoSnapshotKey,
  createProject,
  createWorkspace,
  deleteProject,
  getHydratedWorkspace,
  getProjectForUser,
  listMemoryDbPathsForTests,
  listProjectsForUser,
  ProjectRepoLimitError,
  ProjectRepoNotFoundError,
  ProjectValidationError,
  removeRepoFromProject,
  renameProject,
  resetMemoryDbForTests,
  saveCompiledSpec,
  saveRepoSnapshot,
  saveSignalRun,
  saveSolutionSet,
  TenantIsolationError,
  updateWorkspaceFields,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from "@/lib/db/firestore";
import type { RepoSnapshotDoc, SignalRunDoc } from "@/types/signalspec";

function makeSnapshot(repoFullName: string): RepoSnapshotDoc {
  return {
    repoFullName,
    commitSha: "abcdef123456",
    indexerVersion: "v1",
    canonicalManifest: ["README.md", "src/index.ts"],
    repoGraph: {
      repoFullName,
      defaultBranch: "main",
      commitSha: "abcdef123456",
      indexerVersion: "v1",
      tokenCount: 1000,
      canonicalManifest: ["README.md", "src/index.ts"],
      selectedTier1Paths: ["README.md"],
      selectedTier2Paths: [],
      moduleMap: [],
      dataModelSummary: `${repoFullName} schema`,
      architecturalGuardrails: [],
      productCapabilityMap: {
        productSummary: `${repoFullName} product`,
        currentCapabilities: [],
        explicitNonCapabilities: [],
      },
    },
    tokenCount: 1000,
    createdAt: new Date().toISOString(),
  };
}

function makeRun(): SignalRunDoc {
  return {
    id: "run_1",
    scrubbedInputHash: "hash_1",
    extractorVersion: "v1",
    rawInputTruncated: "Billing fails",
    scrubbedBuffer: "Billing fails",
    offsetMap: [{ scrubbedStart: 0, scrubbedEnd: 13, rawStart: 0, rawEnd: 13 }],
    authorDedupVerified: false,
    signalUnits: [],
    clusters: [],
    createdAt: new Date().toISOString(),
  };
}

describe("db/firestore — multi-repo project CRUD & tenant isolation", () => {
  beforeEach(() => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    resetMemoryDbForTests();
    vi.useRealTimers();
  });

  it("creates projects with optional repos, mirrors primary repo, and deduplicates", async () => {
    const empty = await createProject({
      githubUserId: "u_alice",
      name: "  Empty Project  ",
    });
    expect(empty.id.startsWith("prj_")).toBe(true);
    expect(empty.ownerType).toBe("github");
    expect(empty.ownerId).toBe("u_alice");
    expect(empty.name).toBe("Empty Project");
    expect(empty.repos).toEqual([]);
    expect(empty.repoFullName).toBe("");
    expect(empty.repoSnapshotPath).toBeNull();
    expect(empty.expiresAt).toBeNull();

    const multi = await createProject({
      githubUserId: "u_alice",
      name: "Billing Suite",
      repos: [
        { repoFullName: "acme/billing-api", repoSource: "oauth", defaultBranch: "main" },
        { repoFullName: "ACME/BILLING-API", repoSource: "oauth" }, // dup
        { repoFullName: "acme/billing-web", repoSource: "public" },
      ],
    });
    expect(multi.repos).toHaveLength(2);
    expect(multi.repoFullName).toBe("acme/billing-api");
    expect(multi.repoSource).toBe("oauth");
    expect(multi.repos[0].defaultBranch).toBe("main");
    expect(multi.repos[1].repoSource).toBe("public");
  });

  it("rejects empty names and initial repo lists exceeding MAX_REPOS_PER_PROJECT", async () => {
    await expect(
      createProject({ githubUserId: "u_alice", name: "   " }),
    ).rejects.toThrow(ProjectValidationError);

    const tooMany = Array.from(
      { length: PROJECT_LIMITS.MAX_REPOS_PER_PROJECT + 1 },
      (_, i) => ({ repoFullName: `acme/repo-${i}`, repoSource: "oauth" as const }),
    );
    await expect(
      createProject({ githubUserId: "u_alice", name: "Big", repos: tooMany }),
    ).rejects.toThrow(ProjectRepoLimitError);
  });

  it("lists only github-owned projects for the calling user (excluding demo, anon, other users) sorted by updatedAt desc", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const p1 = await createProject({ githubUserId: "u_alice", name: "First" });

    vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
    const p2 = await createProject({ githubUserId: "u_alice", name: "Second" });

    await createProject({ githubUserId: "u_bob", name: "Bob's" });
    await createWorkspace({
      id: "demo-dub",
      ownerType: "demo",
      ownerId: "system",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });
    await createWorkspace({
      ownerType: "anon",
      ownerId: "anon_1",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });

    const aliceProjects = await listProjectsForUser("u_alice");
    expect(aliceProjects.map((p) => p.id)).toEqual([p2.id, p1.id]);

    const bobProjects = await listProjectsForUser("u_bob");
    expect(bobProjects.map((p) => p.name)).toEqual(["Bob's"]);
  });

  it("enforces owner checks on get/rename/delete/addRepo/removeRepo and blocks demo/other users", async () => {
    const aliceProj = await createProject({
      githubUserId: "u_alice",
      name: "Alice Core",
      repos: [{ repoFullName: "acme/api", repoSource: "oauth" }],
    });
    await createWorkspace({
      id: "demo-dub",
      ownerType: "demo",
      ownerId: "system",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });

    await expect(getProjectForUser("missing", "u_alice")).rejects.toThrow(
      WorkspaceNotFoundError,
    );
    await expect(getProjectForUser(aliceProj.id, "u_bob")).rejects.toThrow(
      WorkspaceForbiddenError,
    );
    await expect(
      renameProject(aliceProj.id, "u_bob", "Hijacked"),
    ).rejects.toThrow(WorkspaceForbiddenError);
    await expect(deleteProject(aliceProj.id, "u_bob")).rejects.toThrow(
      WorkspaceForbiddenError,
    );
    await expect(
      addRepoToProject(aliceProj.id, "u_bob", {
        repoFullName: "evil/repo",
        repoSource: "public",
      }),
    ).rejects.toThrow(WorkspaceForbiddenError);
    await expect(
      removeRepoFromProject(aliceProj.id, "u_bob", "acme/api"),
    ).rejects.toThrow(WorkspaceForbiddenError);

    // Demo is not mutable/accessible as a GitHub project
    await expect(renameProject("demo-dub", "u_alice", "Hacked")).rejects.toThrow(
      WorkspaceForbiddenError,
    );
    await expect(deleteProject("demo-dub", "u_alice")).rejects.toThrow(
      WorkspaceForbiddenError,
    );
  });

  it("adds/removes repos with idempotent dedupe, cap enforcement, and primary-repo mirror updates", async () => {
    const proj = await createProject({
      githubUserId: "u_alice",
      name: "Platform",
    });

    const afterFirst = await addRepoToProject(proj.id, "u_alice", {
      repoFullName: "acme/api",
      repoSource: "oauth",
    });
    expect(afterFirst.repoFullName).toBe("acme/api");
    expect(afterFirst.repos).toHaveLength(1);

    // Duplicate add (different casing) is idempotent
    const afterDup = await addRepoToProject(proj.id, "u_alice", {
      repoFullName: "ACME/API",
      repoSource: "oauth",
    });
    expect(afterDup.repos).toHaveLength(1);

    // Fill up to MAX_REPOS_PER_PROJECT
    for (let i = 1; i < PROJECT_LIMITS.MAX_REPOS_PER_PROJECT; i++) {
      await addRepoToProject(proj.id, "u_alice", {
        repoFullName: `acme/svc-${i}`,
        repoSource: "oauth",
      });
    }

    // Re-adding an existing repo at the cap still succeeds (idempotent)
    const stillAtCap = await addRepoToProject(proj.id, "u_alice", {
      repoFullName: "acme/api",
      repoSource: "oauth",
    });
    expect(stillAtCap.repos).toHaveLength(PROJECT_LIMITS.MAX_REPOS_PER_PROJECT);

    // Adding a 6th repo (exceeding MAX_REPOS_PER_PROJECT = 5) throws
    expect(PROJECT_LIMITS.MAX_REPOS_PER_PROJECT).toBe(5);
    await expect(
      addRepoToProject(proj.id, "u_alice", {
        repoFullName: "acme/overflow",
        repoSource: "oauth",
      }),
    ).rejects.toThrow(ProjectRepoLimitError);

    // Removing primary repo promotes next repo to primary mirror
    const afterRemovePrimary = await removeRepoFromProject(
      proj.id,
      "u_alice",
      "ACME/API",
    );
    expect(afterRemovePrimary.repoFullName).toBe("acme/svc-1");
    expect(afterRemovePrimary.repos).toHaveLength(
      PROJECT_LIMITS.MAX_REPOS_PER_PROJECT - 1,
    );

    // Removing absent repo throws 404
    await expect(
      removeRepoFromProject(proj.id, "u_alice", "acme/nonexistent"),
    ).rejects.toThrow(ProjectRepoNotFoundError);
  });

  it("renames and deletes projects including their subcollections", async () => {
    const proj = await createProject({
      githubUserId: "u_alice",
      name: "Old Name",
    });

    const renamed = await renameProject(proj.id, "u_alice", "New Name");
    expect(renamed.name).toBe("New Name");

    await saveSignalRun(proj.id, makeRun());
    await saveSolutionSet(proj.id, {
      clusterId: "CL-01",
      clusterFingerprint: "fp_1",
      repoSnapshotPath: "publicRepoSnapshots/x",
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
      createdAt: new Date().toISOString(),
    });
    await saveCompiledSpec(proj.id, {
      clusterId: "CL-01",
      selectedOptionTier: "A",
      activeGateChoices: {},
      readinessScore: 100,
      markdownSnapshot: "# spec",
      updatedAt: new Date().toISOString(),
    });

    await deleteProject(proj.id, "u_alice");

    const remaining = listMemoryDbPathsForTests().filter((p) =>
      p.includes(proj.id),
    );
    expect(remaining).toEqual([]);
  });

  it("hydrates mixed public + oauth repos in repoGraphsByRepo while enforcing per-repo tenant checks", async () => {
    const proj = await createProject({
      githubUserId: "u_alice",
      name: "Hybrid",
      repos: [
        { repoFullName: "acme/private-api", repoSource: "oauth" },
        { repoFullName: "dubinc/dub", repoSource: "public" },
      ],
    });

    const privPath = await saveRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "u_alice",
      snapshotKey: buildRepoSnapshotKey("acme/private-api", "aaa"),
      doc: makeSnapshot("acme/private-api"),
    });
    const pubPath = await saveRepoSnapshot({
      repoSource: "public",
      snapshotKey: buildRepoSnapshotKey("dubinc/dub", "bbb"),
      doc: makeSnapshot("dubinc/dub"),
    });

    await updateWorkspaceFields(proj.id, {
      repos: [
        { ...proj.repos[0], repoSnapshotPath: privPath },
        { ...proj.repos[1], repoSnapshotPath: pubPath },
      ],
    });

    const hydrated = await getHydratedWorkspace(proj.id, {
      githubUserId: "u_alice",
    });
    expect(hydrated.repoGraph?.repoFullName).toBe("acme/private-api");
    expect(Object.keys(hydrated.repoGraphsByRepo).sort()).toEqual([
      "acme/private-api",
      "dubinc/dub",
    ]);

    // Cross-tenant private snapshot attached to a repo must still be blocked
    const bobPath = await saveRepoSnapshot({
      repoSource: "oauth",
      githubUserId: "u_bob",
      snapshotKey: buildRepoSnapshotKey("bob/secret", "ccc"),
      doc: makeSnapshot("bob/secret"),
    });
    await updateWorkspaceFields(proj.id, {
      repos: [{ ...proj.repos[0], repoSnapshotPath: bobPath }],
    });
    await expect(
      getHydratedWorkspace(proj.id, { githubUserId: "u_alice" }),
    ).rejects.toThrow(TenantIsolationError);
  });
});
