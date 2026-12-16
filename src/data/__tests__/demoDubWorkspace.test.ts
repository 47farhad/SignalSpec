import { describe, expect, it } from "vitest";
import {
  DEMO_DUB_WORKSPACE,
  createDemoDubWorkspaceSnapshot,
} from "@/data/demoDubWorkspace";
import { DEMO_WORKSPACE_ID } from "@/lib/constants";
import { computeClusterFingerprint } from "@/lib/db/firestore";
import {
  compileInteractiveSpec,
  computeProvisionalEffort,
  computeVerifiedEffort,
  rankClusters,
  scoreCluster,
  verifyImpactedPaths,
  verifySignalUnits,
} from "@/lib/engine";

describe("Path A dubinc/dub Demo Dataset (DEMO_DUB_WORKSPACE)", () => {
  it("satisfies workspace metadata, snapshot clone isolation, and 24/4 structural invariants", () => {
    const snapshot = createDemoDubWorkspaceSnapshot();
    expect(snapshot).not.toBe(DEMO_DUB_WORKSPACE);
    expect(snapshot.workspace).not.toBe(DEMO_DUB_WORKSPACE.workspace);

    expect(snapshot.workspace.id).toBe(DEMO_WORKSPACE_ID);
    expect(snapshot.workspace.ownerType).toBe("demo");
    expect(snapshot.workspace.repoSource).toBe("public");
    expect(snapshot.workspace.repoFullName).toBe("dubinc/dub");
    expect(snapshot.workspace.activeLens).toBe("balanced");
    expect(snapshot.workspace.expiresAt).toBeNull();

    expect(snapshot.repoGraph).not.toBeNull();
    expect(snapshot.repoGraph!.canonicalManifest.length).toBeGreaterThanOrEqual(60);
    expect(snapshot.repoGraph!.canonicalManifest.length).toBeLessThanOrEqual(80);
    expect(snapshot.repoGraph!.commitSha).toMatch(/^[a-f0-9]{40}$/);

    expect(snapshot.latestRun).not.toBeNull();
    const run = snapshot.latestRun!;
    expect(run.signalUnits).toHaveLength(24);
    expect(run.signalUnits.map((s) => s.id)).toEqual(
      Array.from({ length: 24 }, (_, idx) => `S-${String(idx + 1).padStart(2, "0")}`),
    );
    expect(run.clusters).toHaveLength(4);
    expect(run.clusters.map((c) => c.id)).toEqual(["CL-01", "CL-02", "CL-03", "CL-04"]);

    const clustersWithContradiction = run.clusters.filter((c) => c.contradiction !== null);
    expect(clustersWithContradiction.length).toBeGreaterThanOrEqual(2);
    expect(clustersWithContradiction.map((c) => c.id)).toEqual(["CL-01", "CL-04"]);
  });

  it("verifies 100% of all 24 signal quotes deterministically against scrubbedBuffer", () => {
    const run = DEMO_DUB_WORKSPACE.latestRun!;
    const { verifiedSignals, failedSignalIds } = verifySignalUnits(
      run.signalUnits,
      run.scrubbedBuffer,
      run.offsetMap,
    );

    expect(failedSignalIds).toEqual([]);
    expect(verifiedSignals).toHaveLength(24);

    for (let i = 0; i < run.signalUnits.length; i++) {
      const stored = run.signalUnits[i];
      const recomputed = verifiedSignals[i];
      expect(stored.verified).toBe(true);
      expect(recomputed.verified).toBe(true);
      expect(stored.sourceOffset).toEqual(recomputed.sourceOffset);
      expect(
        run.scrubbedBuffer.slice(stored.sourceOffset[0], stored.sourceOffset[1]),
      ).toBe(stored.verbatimQuote);
    }
  });

  it("verifies 100% of signal mappedModules, cluster mappedModules, and all Stage 4 Option A/B/C file paths", () => {
    const manifest = DEMO_DUB_WORKSPACE.repoGraph!.canonicalManifest;
    const manifestSet = new Set(manifest);
    const run = DEMO_DUB_WORKSPACE.latestRun!;

    for (const signal of run.signalUnits) {
      expect(signal.mappedModules.length).toBeGreaterThan(0);
      for (const modPath of signal.mappedModules) {
        expect(manifestSet.has(modPath)).toBe(true);
      }
    }

    for (const cluster of run.clusters) {
      for (const modPath of cluster.mappedModules) {
        expect(manifestSet.has(modPath)).toBe(true);
      }
      expect(cluster.provisionalEffort).toEqual(
        computeProvisionalEffort(cluster.mappedModules),
      );

      const solutionSet = DEMO_DUB_WORKSPACE.solutionSetsByClusterId[cluster.id];
      expect(solutionSet).toBeDefined();
      expect(solutionSet.clusterFingerprint).toBe(
        computeClusterFingerprint({
          repoSnapshotPath: solutionSet.repoSnapshotPath,
          signalIds: cluster.signalIds,
          mappedModules: cluster.mappedModules,
        }),
      );
      expect(solutionSet.options.map((o) => o.tier)).toEqual(["A", "B", "C"]);
      expect(solutionSet.decisionGates.length).toBeGreaterThanOrEqual(2);

      for (const option of solutionSet.options) {
        const verification = verifyImpactedPaths(option.impactedFiles, manifest);
        expect(verification.allVerified).toBe(true);
        expect(verification.invalidPathsNeedingRepair).toEqual([]);
        expect(option.verifiedEffort).toEqual(
          computeVerifiedEffort({
            impactedFiles: option.impactedFiles,
            requiresMigration: option.requiresMigration,
            touchesAuthOrBilling: option.touchesAuthOrBilling,
          }),
        );
      }
    }
  });

  it("exercises author deduplication and visibly flips cluster ranks across Strategy Lenses", () => {
    const run = DEMO_DUB_WORKSPACE.latestRun!;

    // CL-01 has 7 signals but 1 loud enterprise author posting twice (S-01 & S-06) -> 6 effective accounts
    const cl01 = run.clusters.find((c) => c.id === "CL-01")!;
    const cl01Score = scoreCluster(cl01, run.signalUnits, "balanced");
    expect(cl01.signalIds).toHaveLength(7);
    expect(cl01Score.effectiveAccountCount).toBe(6);

    const balancedRanks = rankClusters(run.clusters, run.signalUnits, "balanced");
    const stopChurnRanks = rankClusters(run.clusters, run.signalUnits, "stop_churn");
    const quickWinsRanks = rankClusters(run.clusters, run.signalUnits, "quick_wins");

    expect(balancedRanks.map((r) => r.clusterId)).toEqual([
      "CL-03",
      "CL-02",
      "CL-01",
      "CL-04",
    ]);
    expect(stopChurnRanks.map((r) => r.clusterId)).toEqual([
      "CL-01",
      "CL-03",
      "CL-02",
      "CL-04",
    ]);
    expect(quickWinsRanks.map((r) => r.clusterId)).toEqual([
      "CL-02",
      "CL-03",
      "CL-04",
      "CL-01",
    ]);

    // Rank #1 differs across all three Strategy Lenses
    expect(stopChurnRanks[0].clusterId).not.toBe(quickWinsRanks[0].clusterId);
    expect(balancedRanks[0].clusterId).not.toBe(stopChurnRanks[0].clusterId);
    expect(balancedRanks[0].clusterId).not.toBe(quickWinsRanks[0].clusterId);
  });

  it("compiles CL-01 from partially-resolved (<100%) to 100% Agent Ready when all Decision Gates are resolved", () => {
    const run = DEMO_DUB_WORKSPACE.latestRun!;
    const cl01 = run.clusters.find((c) => c.id === "CL-01")!;
    const cl01Solutions = DEMO_DUB_WORKSPACE.solutionSetsByClusterId["CL-01"];
    const initialSpecDoc = DEMO_DUB_WORKSPACE.compiledSpecsByClusterId["CL-01"];

    expect(initialSpecDoc).toBeDefined();
    expect(initialSpecDoc.selectedOptionTier).toBe("B");
    expect(initialSpecDoc.activeGateChoices).toEqual({ "DG-01": "B" });

    const initialCompiled = compileInteractiveSpec({
      cluster: cl01,
      signals: run.signalUnits,
      options: cl01Solutions.options,
      decisionGates: cl01Solutions.decisionGates,
      baseSpecDraft: cl01Solutions.baseSpecDraft,
      selectedOptionTier: initialSpecDoc.selectedOptionTier,
      activeGateChoices: initialSpecDoc.activeGateChoices,
      repoFullName: DEMO_DUB_WORKSPACE.workspace.repoFullName,
    });

    expect(initialCompiled.readiness.total).toBe(initialSpecDoc.readinessScore);
    expect(initialCompiled.readiness.total).toBeGreaterThanOrEqual(75);
    expect(initialCompiled.readiness.total).toBeLessThan(100);
    expect(initialCompiled.readiness.resolvedGatesCount).toBe(1);
    expect(initialCompiled.readiness.totalGatesCount).toBe(2);

    // Resolving DG-02 transitions Readiness to 100% Agent Ready
    const fullyResolvedCompiled = compileInteractiveSpec({
      cluster: cl01,
      signals: run.signalUnits,
      options: cl01Solutions.options,
      decisionGates: cl01Solutions.decisionGates,
      baseSpecDraft: cl01Solutions.baseSpecDraft,
      selectedOptionTier: "B",
      activeGateChoices: { "DG-01": "B", "DG-02": "B" },
      repoFullName: DEMO_DUB_WORKSPACE.workspace.repoFullName,
    });

    expect(fullyResolvedCompiled.readiness.total).toBe(100);
    expect(fullyResolvedCompiled.readiness.resolvedGatesCount).toBe(2);
    expect(fullyResolvedCompiled.readiness.unverifiedPathsCount).toBe(0);
    expect(fullyResolvedCompiled.sections.patchedNonGoals.length).toBeGreaterThan(0);
    expect(
      fullyResolvedCompiled.sections.patchedAcceptanceCriteria.length,
    ).toBeGreaterThan(0);
    expect(fullyResolvedCompiled.githubIssueUrl).toContain(
      "https://github.com/dubinc/dub/issues/new?",
    );
  });
});
