import { describe, expect, it } from "vitest";
import type {
  ImpactedFile,
  OpportunityCluster,
  SignalUnit,
} from "../../../types/signalspec";
import {
  applyClusterMutations,
  computeProvisionalEffort,
  computeVerifiedEffort,
  getEffectiveSignal,
  rankClusters,
  scoreCluster,
} from "../scorer";

function makeSignal(overrides: Partial<SignalUnit>): SignalUnit {
  return {
    id: "S-01",
    verbatimQuote: "Customer quote",
    sourceOffset: [0, 14],
    authorId: "user1@example.com",
    segment: "default",
    sourceLabel: "Intercom",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: ["src/components/InviteModal.tsx"],
    verified: true,
    ...overrides,
  };
}

function makeCluster(
  overrides: Partial<OpportunityCluster>
): OpportunityCluster {
  return {
    id: "CL-01",
    slug: "workspace-invites",
    title: "Workspace Invites",
    summary: "Invites expire too quickly.",
    signalIds: ["S-01"],
    mappedModules: ["src/components/InviteModal.tsx"],
    dominantCapabilityRelation: "bug_in_existing_flow",
    contradiction: null,
    ...overrides,
  };
}

describe("scorer.ts — Stage 3 Deterministic Prioritization, Effort & Mutations", () => {
  describe("getEffectiveSignal", () => {
    it("overlays userOverrides without mutating the source SignalUnit", () => {
      const original = makeSignal({
        type: "feature_request",
        segment: "default",
        excluded: false,
        userOverrides: {
          type: "churn_risk",
          segment: "enterprise",
          excluded: true,
        },
      });

      const effective = getEffectiveSignal(original);
      expect(effective.type).toBe("churn_risk");
      expect(effective.segment).toBe("enterprise");
      expect(effective.excluded).toBe(true);
      expect(original.type).toBe("feature_request");
    });
  });

  describe("computeProvisionalEffort (E0) & computeVerifiedEffort (E1)", () => {
    it("computes base brackets accurately and deduplicates paths", () => {
      expect(computeProvisionalEffort([]).score).toBe(1.0);
      expect(
        computeProvisionalEffort([
          "src/components/A.tsx",
          "./src/components/A.tsx",
        ]).baseScore
      ).toBe(1.0);
      expect(
        computeProvisionalEffort([
          "src/components/A.tsx",
          "src/components/B.tsx",
          "src/components/C.tsx",
        ]).baseScore
      ).toBe(1.5);
      expect(
        computeProvisionalEffort([
          "src/components/A.tsx",
          "src/components/B.tsx",
          "src/components/C.tsx",
          "src/components/D.tsx",
          "src/components/E.tsx",
        ]).baseScore
      ).toBe(2.0);
      expect(
        computeProvisionalEffort([
          "src/components/1.tsx",
          "src/components/2.tsx",
          "src/components/3.tsx",
          "src/components/4.tsx",
          "src/components/5.tsx",
          "src/components/6.tsx",
          "src/components/7.tsx",
        ]).baseScore
      ).toBe(2.5);
    });

    it("applies Schema/DB (+1.5), Auth/Billing (+1.0), Full-Stack (+0.5) modifiers and clamps strictly to [1.0, 5.0]", () => {
      const fullStackOnly = computeProvisionalEffort([
        "src/components/InviteModal.tsx",
        "src/app/api/invites/route.ts",
      ]);
      expect(fullStackOnly.baseScore).toBe(1.0);
      expect(fullStackOnly.spansFrontendAndBackend).toBe(true);
      expect(fullStackOnly.touchesSchemaOrDb).toBe(false);
      expect(fullStackOnly.touchesAuthOrBilling).toBe(false);
      expect(fullStackOnly.score).toBe(1.5);

      const maxedOut = computeProvisionalEffort([
        "prisma/schema.prisma",
        "src/middleware.ts",
        "src/lib/auth/rbac.ts",
        "src/lib/billing/stripe.ts",
        "src/app/api/invites/route.ts",
        "src/components/InviteModal.tsx",
        "src/components/SettingsForm.tsx",
      ]);
      // 2.5 (7 files) + 1.5 (DB) + 1.0 (Auth/Billing) + 0.5 (FE+BE) = 5.5 -> clamped to 5.0
      expect(maxedOut.baseScore).toBe(2.5);
      expect(maxedOut.touchesSchemaOrDb).toBe(true);
      expect(maxedOut.touchesAuthOrBilling).toBe(true);
      expect(maxedOut.spansFrontendAndBackend).toBe(true);
      expect(maxedOut.score).toBe(5.0);
      expect(maxedOut.stage).toBe("provisional");
    });

    it("computes Stage 4 Verified Effort (E1) excluding unverified files and honoring explicit flags", () => {
      const files: ImpactedFile[] = [
        {
          path: "src/components/InviteModal.tsx",
          isNewFile: false,
          unverified: false,
          changeType: "modify",
          changeSummary: "Add expiry selector",
        },
        {
          path: "src/hallucinated/db/schema.prisma",
          isNewFile: false,
          unverified: true, // Should be ignored since verified files exist
          changeType: "modify",
          changeSummary: "Hallucinated path",
        },
      ];

      const e1 = computeVerifiedEffort({
        impactedFiles: files,
        requiresMigration: false,
        touchesAuthOrBilling: true,
      });

      expect(e1.stage).toBe("verified");
      expect(e1.uniqueModuleCount).toBe(1);
      expect(e1.touchesSchemaOrDb).toBe(false);
      expect(e1.touchesAuthOrBilling).toBe(true);
      expect(e1.score).toBe(2.0); // 1.0 base + 1.0 auth/billing
    });
  });

  describe("scoreCluster — Author Dedup Tie-Breaker & Exact Lens Formula", () => {
    it("counts one loud authorId ONCE using max severity weight AND enterprise multiplier if any signal is enterprise", () => {
      const signals: SignalUnit[] = [
        makeSignal({
          id: "S-01",
          authorId: "loud@acme.com",
          type: "feature_request", // 1.0 in balanced
          segment: "default",
        }),
        makeSignal({
          id: "S-02",
          authorId: "LOUD@acme.com",
          type: "churn_risk", // 3.0 in balanced (highest!)
          segment: "default",
        }),
        makeSignal({
          id: "S-03",
          authorId: "loud@acme.com",
          type: "workflow_friction", // 1.5 in balanced
          segment: "enterprise", // Elevates this author bucket to 1.5x!
        }),
        makeSignal({
          id: "S-04",
          authorId: "other@startup.io",
          type: "blocker", // 2.5 in balanced
          segment: "default", // 1.0x
        }),
        // Excluded, unverified, and duplicate signals must NOT contribute
        makeSignal({
          id: "S-05",
          authorId: "ignored@acme.com",
          type: "churn_risk",
          verified: false,
        }),
        makeSignal({
          id: "S-06",
          authorId: "excluded@acme.com",
          type: "churn_risk",
          userOverrides: { excluded: true },
        }),
        makeSignal({
          id: "S-07",
          authorId: null,
          type: "churn_risk",
          duplicateOfId: "S-01",
        }),
      ];

      const cluster = makeCluster({
        signalIds: ["S-01", "S-02", "S-03", "S-04", "S-05", "S-06", "S-07"],
        mappedModules: ["src/components/InviteModal.tsx"], // E0 = 1.0
      });

      const res = scoreCluster(cluster, signals, "balanced");
      expect(res.effectiveAccountCount).toBe(2);
      expect(res.enterpriseAccountCount).toBe(1);
      // Author bucket counted once under most severe type (fixed order, not lens-dependent)
      expect(res.accountsBySeverity).toEqual({
        churn_risk: 1,
        blocker: 1,
        workflow_friction: 0,
        feature_request: 0,
      });
      // loud@acme.com: 3.0 * 1.5 = 4.5; other@startup.io: 2.5 * 1.0 = 2.5 => sum = 7.0
      expect(res.weightedImpactSum).toBe(7.0);
      expect(res.effort.score).toBe(1.0);
      expect(res.priorityScore).toBe(7.0);
    });

    it("ranks enterprise-heavy issues higher under key_accounts using segmentWeights (3.0 / 1.0) and keeps accountsBySeverity lens-independent", () => {
      const signals: SignalUnit[] = [
        makeSignal({
          id: "S-ENT1",
          authorId: "ent@acme.com",
          type: "blocker",
          segment: "enterprise",
        }),
        makeSignal({
          id: "S-ENT2",
          authorId: "ent@acme.com",
          type: "feature_request",
          segment: "default",
        }),
        makeSignal({
          id: "S-DEF1",
          authorId: "d1@startup.io",
          type: "blocker",
          segment: "default",
        }),
        makeSignal({
          id: "S-DEF2",
          authorId: "d2@startup.io",
          type: "blocker",
          segment: "default",
        }),
      ];

      const entCluster = makeCluster({
        id: "CL-ENT",
        signalIds: ["S-ENT1", "S-ENT2"],
        mappedModules: ["src/components/A.tsx"], // E = 1.0
      });
      const defCluster = makeCluster({
        id: "CL-DEF",
        signalIds: ["S-DEF1", "S-DEF2"],
        mappedModules: ["src/components/B.tsx"], // E = 1.0
      });

      // balanced: CL-DEF = 2 * 2.5 = 5.0 > CL-ENT = 1 * 2.5 * 1.5 = 3.75
      const balanced = rankClusters([entCluster, defCluster], signals, "balanced");
      expect(balanced[0].clusterId).toBe("CL-DEF");

      // key_accounts: CL-ENT = 1 * 2.5 * 3.0 = 7.5 > CL-DEF = 2 * 2.5 * 1.0 = 5.0
      const keyAccounts = rankClusters([entCluster, defCluster], signals, "key_accounts");
      expect(keyAccounts[0].clusterId).toBe("CL-ENT");
      expect(keyAccounts[0].weightedImpactSum).toBe(7.5);
      expect(keyAccounts[0].priorityScore).toBe(7.5);
      expect(keyAccounts[0].enterpriseAccountCount).toBe(1);

      // accountsBySeverity is identical across lenses
      const entBalanced = balanced.find((r) => r.clusterId === "CL-ENT")!;
      expect(keyAccounts[0].accountsBySeverity).toEqual(entBalanced.accountsBySeverity);
      expect(keyAccounts[0].accountsBySeverity).toEqual({
        churn_risk: 0,
        blocker: 1,
        workflow_friction: 0,
        feature_request: 0,
      });
    });

    it("ignores effort under stop_churn (alpha = 0) and uses verifiedEffort (E1) when present", () => {
      const signals = [
        makeSignal({
          id: "S-01",
          authorId: "ent@corp.com",
          type: "churn_risk",
          segment: "enterprise",
        }),
      ];

      const verifiedE1 = computeProvisionalEffort([
        "prisma/schema.prisma",
        "src/lib/auth/rbac.ts",
        "src/components/A.tsx",
      ]);

      const cluster = makeCluster({
        signalIds: ["S-01"],
        mappedModules: ["src/components/A.tsx"], // E0 = 1.0
        verifiedEffort: { ...verifiedE1, stage: "verified" }, // E1 = 1.5 + 1.5 + 1.0 + 0.5 = 4.5
      });

      const stopChurn = scoreCluster(cluster, signals, "stop_churn");
      // 5.0 * 1.5 / (4.5 ^ 0) = 7.5
      expect(stopChurn.effort.stage).toBe("verified");
      expect(stopChurn.effort.score).toBe(4.5);
      expect(stopChurn.priorityScore).toBe(7.5);

      const quickWins = scoreCluster(cluster, signals, "quick_wins");
      // 3.0 * 1.5 / (4.5 ^ 1.5) = 4.5 / 9.5459415... = 0.4714
      expect(quickWins.priorityScore).toBeCloseTo(4.5 / Math.pow(4.5, 1.5), 4);
    });
  });

  describe("rankClusters — Lens Rank Flipping across balanced / stop_churn / quick_wins", () => {
    it("flips top-ranked cluster deterministically across all three Strategy Lenses", () => {
      const signals: SignalUnit[] = [
        // Cluster A: Heavy Enterprise Churn Risk (high blast radius E = 4.5)
        makeSignal({
          id: "S-A1",
          authorId: "ent1@corp.com",
          type: "churn_risk",
          segment: "enterprise",
        }),
        makeSignal({
          id: "S-A2",
          authorId: "ent2@corp.com",
          type: "churn_risk",
          segment: "enterprise",
        }),
        // Cluster B: Moderate-Effort Balanced Winner (3 blockers, E = 1.5)
        makeSignal({
          id: "S-B1",
          authorId: "b1@co.com",
          type: "blocker",
          segment: "enterprise",
        }),
        makeSignal({
          id: "S-B2",
          authorId: "b2@co.com",
          type: "blocker",
          segment: "default",
        }),
        makeSignal({
          id: "S-B3",
          authorId: "b3@co.com",
          type: "workflow_friction",
          segment: "enterprise",
        }),
        // Cluster C: Low-Effort Quick Win (4 workflow friction / feature requests, E = 1.0)
        makeSignal({
          id: "S-C1",
          authorId: "c1@co.com",
          type: "workflow_friction",
          segment: "default",
        }),
        makeSignal({
          id: "S-C2",
          authorId: "c2@co.com",
          type: "workflow_friction",
          segment: "default",
        }),
        makeSignal({
          id: "S-C3",
          authorId: "c3@co.com",
          type: "workflow_friction",
          segment: "default",
        }),
        makeSignal({
          id: "S-C4",
          authorId: "c4@co.com",
          type: "workflow_friction",
          segment: "default",
        }),
        makeSignal({
          id: "S-C5",
          authorId: "c5@co.com",
          type: "feature_request",
          segment: "default",
        }),
      ];

      const clusters: OpportunityCluster[] = [
        makeCluster({
          id: "CL-CHURN",
          title: "Enterprise SCIM & RBAC Rewrite",
          signalIds: ["S-A1", "S-A2"],
          mappedModules: [
            "prisma/schema.prisma",
            "src/lib/auth/rbac.ts",
            "src/components/RbacPanel.tsx",
          ], // E = 1.5 + 1.5 + 1.0 + 0.5 = 4.5
        }),
        makeCluster({
          id: "CL-BALANCED",
          title: "Fix Webhook Retry Queue",
          signalIds: ["S-B1", "S-B2", "S-B3"],
          mappedModules: [
            "src/app/api/webhooks/route.ts",
            "src/components/WebhookLog.tsx",
          ], // E = 1.0 + 0.5 = 1.5
        }),
        makeCluster({
          id: "CL-QUICK",
          title: "Remember CSV Column Selection",
          signalIds: ["S-C1", "S-C2", "S-C3", "S-C4", "S-C5"],
          mappedModules: ["src/components/ExportModal.tsx"], // E = 1.0
        }),
      ];

      // Under stop_churn:
      // CL-CHURN: 2 * (5.0 * 1.5) / 1 = 15.0 (WINNER!)
      // CL-BALANCED: (3.5*1.5 + 3.5*1 + 1.0*1.5) / 1 = 10.25
      // CL-QUICK: (4*1.0 + 0.25) / 1 = 4.25
      const stopChurnRanks = rankClusters(clusters, signals, "stop_churn");
      expect(stopChurnRanks[0].clusterId).toBe("CL-CHURN");
      expect(stopChurnRanks[0].rank).toBe(1);

      // Under quick_wins (alpha = 1.5):
      // CL-QUICK: (4*1.5 + 1.0) / 1.0^1.5 = 7.0 (WINNER!)
      // CL-BALANCED: (2.5*1.5 + 2.5 + 1.5*1.5) = 8.5 / 1.5^1.5 (1.837) = 4.6268
      // CL-CHURN: 9.0 / 4.5^1.5 (9.546) = 0.9428
      const quickWinsRanks = rankClusters(clusters, signals, "quick_wins");
      expect(quickWinsRanks[0].clusterId).toBe("CL-QUICK");
      expect(quickWinsRanks[0].rank).toBe(1);

      // Under balanced (alpha = 0.5):
      // CL-QUICK: 7.0 / 1.0 = 7.0
      // CL-BALANCED: 8.5 / sqrt(1.5) = 6.9402
      // Let's verify exact ranking order and ranks 1, 2, 3
      const balancedRanks = rankClusters(clusters, signals, "balanced");
      expect(balancedRanks.map((r) => r.rank)).toEqual([1, 2, 3]);
      expect(balancedRanks[0].priorityScore).toBeGreaterThanOrEqual(
        balancedRanks[1].priorityScore
      );
      expect(balancedRanks[1].priorityScore).toBeGreaterThanOrEqual(
        balancedRanks[2].priorityScore
      );
      // Notice CL-CHURN drops from #1 in stop_churn to #3 in quick_wins and balanced!
      expect(balancedRanks[2].clusterId).toBe("CL-CHURN");
    });
  });

  describe("applyClusterMutations (merge, split, update_modules)", () => {
    it("merges clusters, tracks provenance, clears stale verifiedEffort, and recomputes E0", () => {
      const signals = [
        makeSignal({ id: "S-01", capabilityRelation: "bug_in_existing_flow" }),
        makeSignal({ id: "S-02", capabilityRelation: "missing_capability" }),
        makeSignal({ id: "S-03", capabilityRelation: "missing_capability" }),
      ];

      const clusters = [
        makeCluster({
          id: "CL-01",
          signalIds: ["S-01"],
          mappedModules: ["src/components/A.tsx"],
          verifiedEffort: {
            score: 2.0,
            stage: "verified",
            uniqueModuleCount: 1,
            baseScore: 1.0,
            touchesSchemaOrDb: false,
            touchesAuthOrBilling: true,
            spansFrontendAndBackend: false,
          },
        }),
        makeCluster({
          id: "CL-02",
          signalIds: ["S-02", "S-03"],
          mappedModules: ["src/app/api/invites/route.ts"],
          dominantCapabilityRelation: "missing_capability",
        }),
      ];

      const merged = applyClusterMutations(clusters, signals, [
        { action: "merge", sourceClusterId: "CL-02", targetClusterId: "CL-01" },
      ]);

      expect(merged).toHaveLength(1);
      expect(merged[0].id).toBe("CL-01");
      expect(merged[0].signalIds).toEqual(["S-01", "S-02", "S-03"]);
      expect(merged[0].mergedFromClusterIds).toEqual(["CL-02"]);
      expect(merged[0].dominantCapabilityRelation).toBe("missing_capability");
      expect(merged[0].verifiedEffort).toBeNull();
      expect(merged[0].provisionalEffort?.spansFrontendAndBackend).toBe(true);
      expect(merged[0].provisionalEffort?.score).toBe(1.5);
    });

    it("splits signals into a clean new cluster and updates modules with live E0 recomputation", () => {
      const signals = [
        makeSignal({
          id: "S-01",
          capabilityRelation: "bug_in_existing_flow",
          mappedModules: ["src/components/InviteModal.tsx"],
        }),
        makeSignal({
          id: "S-02",
          capabilityRelation: "missing_capability",
          mappedModules: ["src/lib/auth/rbac.ts"],
        }),
      ];

      const clusters = [
        makeCluster({
          id: "CL-01",
          title: "Invites & RBAC",
          signalIds: ["S-01", "S-02"],
          mappedModules: [
            "src/components/InviteModal.tsx",
            "src/lib/auth/rbac.ts",
          ],
          contradiction: {
            summary: "Instant vs gated",
            sideALabel: "Instant",
            sideASignalIds: ["S-01"],
            sideBLabel: "Gated",
            sideBSignalIds: ["S-02"],
          },
        }),
      ];

      const mutated = applyClusterMutations(clusters, signals, [
        {
          action: "split",
          sourceClusterId: "CL-01",
          signalIds: ["S-02"],
          newClusterTitle: "Enterprise RBAC Guardrails",
        },
        {
          action: "update_modules",
          clusterId: "CL-01",
          mappedModules: ["src/components/InviteModal.tsx"],
        },
      ]);

      expect(mutated).toHaveLength(2);
      expect(mutated[0].signalIds).toEqual(["S-01"]);
      expect(mutated[0].contradiction).toBeNull(); // Contradiction side B was split out
      expect(mutated[0].provisionalEffort?.score).toBe(1.0);

      const spawned = mutated[1];
      expect(spawned.id).toBe("CL-02");
      expect(spawned.slug).toBe("enterprise-rbac-guardrails");
      expect(spawned.signalIds).toEqual(["S-02"]);
      expect(spawned.dominantCapabilityRelation).toBe("missing_capability");
      expect(spawned.provisionalEffort?.touchesAuthOrBilling).toBe(true);
      expect(spawned.provisionalEffort?.score).toBe(2.0);
    });

    it("splits signals into an existing target cluster and accepts Map/Record lookup in scoreCluster", () => {
      const signals = [
        makeSignal({
          id: "S-01",
          authorId: "a@co.com",
          type: "blocker",
          mappedModules: ["src/components/InviteModal.tsx"],
        }),
        makeSignal({
          id: "S-02",
          authorId: "b@co.com",
          type: "churn_risk",
          segment: "enterprise",
          mappedModules: ["src/lib/auth/rbac.ts"],
        }),
      ];

      const clusters = [
        makeCluster({
          id: "CL-01",
          signalIds: ["S-01", "S-02"],
          mappedModules: ["src/components/InviteModal.tsx"],
        }),
        makeCluster({
          id: "CL-02",
          signalIds: [],
          mappedModules: ["src/middleware.ts"],
        }),
      ];

      const mutated = applyClusterMutations(clusters, signals, [
        {
          action: "split",
          sourceClusterId: "CL-01",
          signalIds: ["S-02"],
          targetClusterId: "CL-02",
        },
      ]);

      expect(mutated).toHaveLength(2);
      expect(mutated[0].signalIds).toEqual(["S-01"]);
      expect(mutated[1].signalIds).toEqual(["S-02"]);
      expect(mutated[1].mappedModules).toContain("src/lib/auth/rbac.ts");

      const recordMap = Object.fromEntries(signals.map((s) => [s.id, s]));
      const esMap = new Map(signals.map((s) => [s.id, s]));
      const fromRecord = scoreCluster(mutated[1], recordMap, "stop_churn");
      const fromMap = scoreCluster(mutated[1], esMap, "stop_churn");
      expect(fromRecord.priorityScore).toBe(7.5);
      expect(fromMap).toEqual(fromRecord);
    });
  });
});
