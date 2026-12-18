import { describe, expect, it } from "vitest";
import type {
  BaseSpecDraft,
  DecisionGatePatch,
  OpportunityCluster,
  SignalUnit,
  SolutionOption,
} from "../../../types/signalspec";
import {
  buildGitHubIssueUrl,
  compileInteractiveSpec,
  computeAgentReadiness,
} from "../compiler";

const SAMPLE_SIGNALS: SignalUnit[] = [
  {
    id: "S-01",
    verbatimQuote: "Our new hires keep hitting expired invite links.",
    sourceOffset: [0, 47],
    authorId: "founder@selfserve.io",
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
    verbatimQuote: "Security requires admin approval on every workspace invite.",
    sourceOffset: [48, 107],
    authorId: "ciso@enterprise.com",
    segment: "enterprise",
    sourceLabel: "Churn Email",
    type: "churn_risk",
    sentiment: "churn_risk",
    capabilityRelation: "missing_capability",
    mappedModules: ["src/lib/auth/rbac.ts"],
    verified: true,
  },
];

const SAMPLE_CLUSTER: OpportunityCluster = {
  id: "CL-01",
  slug: "workspace-invite-policy",
  title: "Workspace Invite Expiry & Approval Policy",
  summary: "Self-serve wants instant reusable invites; enterprise requires admin gating.",
  signalIds: ["S-01", "S-02"],
  mappedModules: ["src/app/api/invites/route.ts", "src/lib/auth/rbac.ts"],
  dominantCapabilityRelation: "missing_capability",
  contradiction: {
    summary: "Instant self-serve links vs admin-gated enterprise approval.",
    sideALabel: "Instant Invites",
    sideASignalIds: ["S-01"],
    sideBLabel: "Admin-Gated RBAC",
    sideBSignalIds: ["S-02"],
  },
};

const SAMPLE_OPTIONS: SolutionOption[] = [
  {
    tier: "A",
    archetype: "tactical_patch",
    title: "7-Day Reusable Invite Links (No Migration)",
    tagline: "Low Blast Radius / Fast Ship",
    approachSummary: "Extend invite TTL to 7 days in the existing API route.",
    architectureNotes: ["Keep existing invite token table unchanged."],
    impactedFiles: [
      {
        path: "src/app/api/invites/route.ts",
        isNewFile: false,
        unverified: false,
        changeType: "modify",
        changeSummary: "Increase TTL to 7 days and allow resend",
        symbols: ["POST", "createInviteToken"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-01"],
    deferredSignalIds: ["S-02"],
    tradeoffs: {
      pros: ["Ships in hours without DB migration."],
      cons: ["Defers enterprise RBAC approval workflow."],
      risks: ["Longer-lived tokens require revocation endpoint."],
    },
    verifiedEffort: {
      score: 1.0,
      stage: "verified",
      uniqueModuleCount: 1,
      baseScore: 1.0,
      touchesSchemaOrDb: false,
      touchesAuthOrBilling: false,
      spansFrontendAndBackend: false,
    },
  },
  {
    tier: "B",
    archetype: "architectural_fix",
    title: "Workspace Invite Policy Enum + RBAC Guard",
    tagline: "Complete Resolution",
    approachSummary: "Add workspace-level invite policy toggle enforced in RBAC.",
    architectureNotes: ["Enforce policy before token generation."],
    impactedFiles: [
      {
        path: "src/app/api/invites/route.ts",
        isNewFile: false,
        unverified: false,
        changeType: "modify",
        changeSummary: "Check invite policy before minting link",
      },
      {
        path: "src/lib/auth/rbac.ts",
        isNewFile: false,
        unverified: true, // Intentionally unverified to test readiness drop
        changeType: "modify",
        changeSummary: "Add canApproveInvite helper",
      },
    ],
    requiresMigration: true,
    touchesAuthOrBilling: true,
    resolvedSignalIds: ["S-01", "S-02"],
    deferredSignalIds: [],
    contradictionResolution:
      "Resolves both sides via workspace-level policy default.",
    tradeoffs: {
      pros: ["Satisfies both self-serve and enterprise."],
      cons: ["Requires schema migration."],
      risks: ["Migration locking on large workspaces table."],
    },
    verifiedEffort: {
      score: 3.5,
      stage: "verified",
      uniqueModuleCount: 2,
      baseScore: 1.0,
      touchesSchemaOrDb: true,
      touchesAuthOrBilling: true,
      spansFrontendAndBackend: false,
    },
  },
];

const SAMPLE_GATES: DecisionGatePatch[] = [
  {
    id: "DG-01",
    question: "Should workspace invites require admin approval by default?",
    options: {
      A: {
        label: "Instant links (Self-Serve default)",
        nonGoalsToAdd: ["Do not build an admin approval queue in this PR."],
        acceptanceCriteriaToAdd: [
          "Given a member creates an invite, When opened within 7 days, Then the invitee joins immediately.",
        ],
        contractClause:
          "Keep invite status auto-approved; omit approval middleware.",
      },
      B: {
        label: "Admin-gated (Enterprise RBAC)",
        nonGoalsToAdd: [
          "Do not allow non-admin members to bypass invite approval.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a non-admin submits an invite, When persisted, Then status is PENDING_APPROVAL.",
        ],
        contractClause:
          "Enforce RBAC check in src/lib/auth/rbac.ts before issuing invite token.",
      },
    },
  },
  {
    id: "DG-02",
    question: "Should invite links support multi-use or single-use tokens?",
    options: {
      A: {
        label: "Single-use tokens",
        nonGoalsToAdd: ["Do not allow token reuse after first redemption."],
        acceptanceCriteriaToAdd: [
          "Given an invite token was redeemed, When opened again, Then return 410 Gone.",
        ],
        contractClause: "Mark invite token consumed atomically on first redemption.",
      },
      B: {
        label: "Multi-use team links",
        nonGoalsToAdd: ["Do not cap invite link redemptions in v1."],
        acceptanceCriteriaToAdd: [
          "Given a valid 7-day link, When two teammates accept it, Then both join the workspace.",
        ],
        contractClause: "Keep invite token active until explicit revocation or expiry.",
      },
    },
  },
];

const SAMPLE_DRAFT: BaseSpecDraft = {
  problemStatement:
    "Self-serve teams hit expired invite links [S-01], while enterprise security demands admin gating [S-02].",
  inScopeByTier: {
    A: ["Update invite token TTL to 7 days in `src/app/api/invites/route.ts`."],
    B: [
      "Add `invite_policy` setting and RBAC check across invite API and settings UI.",
    ],
  },
  baseNonGoals: ["Do not redesign the email delivery provider."],
  edgeCases: [
    {
      scenario: "Invite link expires mid-signup",
      expectedHandling: "Show clear resend CTA without losing entered email.",
      riskLevel: "medium",
      relatedSignalIds: ["S-01"],
    },
  ],
  baseAcceptanceCriteria: [
    "Given an expired invite link, When visited, Then display an actionable error with resend option.",
  ],
  baseExecutionContract: [
    "Preserve backward compatibility for existing active invite tokens.",
  ],
};

describe("compiler.ts — Stage 5 Interactive Spec Compiler & Agent Readiness", () => {
  describe("computeAgentReadiness (0% -> 60% -> 80% -> 100%)", () => {
    it("computes exact additive readiness across option selection, path verification, decision gates, and evidence", () => {
      // 0%: nothing selected, unresolved gates, 0 evidence
      const zero = computeAgentReadiness({
        selectedOption: null,
        decisionGates: SAMPLE_GATES,
        activeGateChoices: {},
        verifiedSignalCount: 0,
        acceptanceCriteriaCount: 0,
      });
      expect(zero.total).toBe(0);

      // 60%: Option A selected (+25), all paths verified (+20), evidence+AC (+15), 0/2 gates (+0)
      const sixty = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: SAMPLE_GATES,
        activeGateChoices: {},
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 1,
      });
      expect(sixty.total).toBe(60);

      // 80%: 1/2 gates resolved (+20)
      const eighty = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: SAMPLE_GATES,
        activeGateChoices: { "DG-01": "A" },
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 2,
      });
      expect(eighty.total).toBe(80);
      expect(eighty.resolvedGatesCount).toBe(1);

      // 100%: 2/2 gates resolved (+40)
      const hundred = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: SAMPLE_GATES,
        activeGateChoices: { "DG-01": "A", "DG-02": "B" },
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 3,
      });
      expect(hundred.total).toBe(100);

      // Unverified path strips +20 pathsVerifiedScore (Option B has 1 unverified file)
      const unverifiedPenalty = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[1],
        decisionGates: SAMPLE_GATES,
        activeGateChoices: { "DG-01": "B", "DG-02": "A" },
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 3,
      });
      expect(unverifiedPenalty.pathsVerifiedScore).toBe(0);
      expect(unverifiedPenalty.unverifiedPathsCount).toBe(1);
      expect(unverifiedPenalty.total).toBe(80);

      // 0 decision gates automatically awards full +40 decisionGatesScore
      const zeroGates = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: [],
        activeGateChoices: {},
        verifiedSignalCount: 1,
        acceptanceCriteriaCount: 1,
      });
      expect(zeroGates.decisionGatesScore).toBe(40);
      expect(zeroGates.total).toBe(100);
    });
  });

  describe("buildGitHubIssueUrl", () => {
    it("validates owner/repo and safely truncates huge Markdown bodies under 6,500 chars", () => {
      expect(
        buildGitHubIssueUrl({
          repoFullName: "https://github.com/dubinc/dub",
          title: "Bad",
          bodyMarkdown: "Body",
        })
      ).toBeUndefined();

      const normal = buildGitHubIssueUrl({
        repoFullName: "dubinc/dub",
        title: "[SignalSpec] Fix invites",
        bodyMarkdown: "## Summary\nFix invite links.",
        labels: ["signalspec", "bug"],
      });
      expect(normal).toBeDefined();
      expect(normal!.startsWith("https://github.com/dubinc/dub/issues/new?")).toBe(
        true
      );
      expect(normal).toContain("labels=signalspec%2Cbug");

      const hugeBody = "Detailed spec requirement line.\n".repeat(400);
      const truncated = buildGitHubIssueUrl({
        repoFullName: "dubinc/dub",
        title: "[SignalSpec] Huge spec",
        bodyMarkdown: hugeBody,
      });
      expect(truncated).toBeDefined();
      expect(truncated!.length).toBeLessThanOrEqual(6500);
      expect(decodeURIComponent(truncated!)).toContain("Truncated");
    });
  });

  describe("compileInteractiveSpec — Live Decision Gate Patching & Dual Handoff", () => {
    it("deterministically patches Non-Goals, Acceptance Criteria, Execution Contract, and Dual Handoff Markdown", () => {
      const compiledA = compileInteractiveSpec({
        cluster: SAMPLE_CLUSTER,
        signals: SAMPLE_SIGNALS,
        options: SAMPLE_OPTIONS,
        decisionGates: SAMPLE_GATES,
        baseSpecDraft: SAMPLE_DRAFT,
        selectedOptionTier: "A",
        activeGateChoices: { "DG-01": "A", "DG-02": "A" },
        repoFullName: "dubinc/dub",
      });

      expect(compiledA.readiness.total).toBe(100);
      expect(compiledA.sections.patchedNonGoals).toEqual([
        "Do not build an admin approval queue in this PR.",
        "Do not allow token reuse after first redemption.",
      ]);
      expect(compiledA.sections.nonGoals).toHaveLength(3);
      expect(compiledA.sections.patchedAcceptanceCriteria).toHaveLength(2);
      expect(compiledA.sections.acceptanceCriteria).toHaveLength(3);
      expect(compiledA.sections.patchedContractClauses).toEqual([
        "Keep invite status auto-approved; omit approval middleware.",
        "Mark invite token consumed atomically on first redemption.",
      ]);

      // Verify exact CLI command & 5-section Agent Spec Markdown
      expect(compiledA.cliCommand).toBe(
        'claude "Read and implement .claude/specs/workspace-invite-policy.md, adhering strictly to all Non-Goals, Execution Contract clauses, and Given/When/Then Acceptance Criteria."'
      );
      expect(compiledA.agentSpecMarkdown).toContain(
        "## 1. Problem Statement & Customer Evidence"
      );
      expect(compiledA.agentSpecMarkdown).toContain(
        "## 2. Selected Solution Architecture & Impacted Files"
      );
      expect(compiledA.agentSpecMarkdown).toContain(
        "## 3. Explicit Scope, Non-Goals & Execution Contract"
      );
      expect(compiledA.agentSpecMarkdown).toContain(
        "## 4. Edge Cases & Failure Modes"
      );
      expect(compiledA.agentSpecMarkdown).toContain(
        "## 5. Testable Acceptance Criteria (Given / When / Then)"
      );
      expect(compiledA.agentSpecMarkdown).toContain("[S-01]");
      expect(compiledA.agentSpecMarkdown).toContain(
        "Do not build an admin approval queue in this PR."
      );

      // Verify Engineer Handoff Packet & GitHub Issue URL
      expect(compiledA.engineerHandoffMarkdown).toContain(
        "# Engineering Handoff: Workspace Invite Expiry & Approval Policy"
      );
      expect(compiledA.githubIssueUrl).toMatch(
        /^https:\/\/github\.com\/dubinc\/dub\/issues\/new\?/
      );

      // Flipping DG-01 from A -> B updates patches live
      const compiledB = compileInteractiveSpec({
        cluster: SAMPLE_CLUSTER,
        signals: SAMPLE_SIGNALS,
        options: SAMPLE_OPTIONS,
        decisionGates: SAMPLE_GATES,
        baseSpecDraft: SAMPLE_DRAFT,
        selectedOptionTier: "A",
        activeGateChoices: { "DG-01": "B", "DG-02": "A" },
      });

      expect(compiledB.sections.patchedNonGoals).toContain(
        "Do not allow non-admin members to bypass invite approval."
      );
      expect(compiledB.sections.patchedNonGoals).not.toContain(
        "Do not build an admin approval queue in this PR."
      );
      expect(compiledB.sections.patchedContractClauses[0]).toContain(
        "src/lib/auth/rbac.ts"
      );
      expect(compiledB.githubIssueUrl).toBeUndefined();
    });

    it("supports 3-gate proportional readiness progression (0% -> 60% -> 73% -> 87% -> 100%) and barrel re-exports", async () => {
      const threeGates: DecisionGatePatch[] = [
        ...SAMPLE_GATES,
        {
          id: "DG-03",
          question: "Should revoked invites notify the inviter?",
          options: {
            A: {
              label: "Silent revoke",
              nonGoalsToAdd: ["Do not send email on invite revocation."],
              acceptanceCriteriaToAdd: [
                "Given an admin revokes an invite, When confirmed, Then no email is queued.",
              ],
              contractClause: "Revoke invite row without triggering mailer.",
            },
            B: {
              label: "Email audit notification",
              nonGoalsToAdd: ["Do not add Slack webhooks in this PR."],
              acceptanceCriteriaToAdd: [
                "Given an admin revokes an invite, When confirmed, Then send audit email to inviter.",
              ],
              contractClause: "Dispatch revocation email via existing mailer.",
            },
          },
        },
      ];

      const r0 = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: threeGates,
        activeGateChoices: {},
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 1,
      });
      const r1 = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: threeGates,
        activeGateChoices: { "DG-01": "A" },
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 2,
      });
      const r2 = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: threeGates,
        activeGateChoices: { "DG-01": "A", "DG-02": "B" },
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 3,
      });
      const r3 = computeAgentReadiness({
        selectedOption: SAMPLE_OPTIONS[0],
        decisionGates: threeGates,
        activeGateChoices: { "DG-01": "A", "DG-02": "B", "DG-03": "A" },
        verifiedSignalCount: 2,
        acceptanceCriteriaCount: 4,
      });

      expect([r0.total, r1.total, r2.total, r3.total]).toEqual([
        60, 73, 87, 100,
      ]);

      // Verify clean barrel re-export surface
      const barrel = await import("../index");
      expect(typeof barrel.sha256HexSync).toBe("function");
      expect(typeof barrel.verifySignalUnits).toBe("function");
      expect(typeof barrel.rankClusters).toBe("function");
      expect(typeof barrel.verifyImpactedPaths).toBe("function");
      expect(typeof barrel.compileInteractiveSpec).toBe("function");
    });

    it("groups impacted files under ### owner/repo headings when >1 repo is involved and keeps single-repo output byte-identical", () => {
      // Single-repo with absent repoFullName vs explicit matching repoFullName -> byte-identical
      const singleWithoutRepoField = compileInteractiveSpec({
        cluster: SAMPLE_CLUSTER,
        signals: SAMPLE_SIGNALS,
        options: SAMPLE_OPTIONS,
        decisionGates: SAMPLE_GATES,
        baseSpecDraft: SAMPLE_DRAFT,
        selectedOptionTier: "A",
        activeGateChoices: { "DG-01": "A" },
        repoFullName: "dubinc/dub",
      });

      const singleWithExplicitRepoField = compileInteractiveSpec({
        cluster: SAMPLE_CLUSTER,
        signals: SAMPLE_SIGNALS,
        options: [
          {
            ...SAMPLE_OPTIONS[0],
            impactedFiles: SAMPLE_OPTIONS[0].impactedFiles.map((f) => ({
              ...f,
              repoFullName: "dubinc/dub",
            })),
          },
        ],
        decisionGates: SAMPLE_GATES,
        baseSpecDraft: SAMPLE_DRAFT,
        selectedOptionTier: "A",
        activeGateChoices: { "DG-01": "A" },
        repoFullName: "dubinc/dub",
      });

      expect(singleWithExplicitRepoField.agentSpecMarkdown).toBe(
        singleWithoutRepoField.agentSpecMarkdown,
      );
      expect(singleWithExplicitRepoField.engineerHandoffMarkdown).toBe(
        singleWithoutRepoField.engineerHandoffMarkdown,
      );
      expect(singleWithoutRepoField.agentSpecMarkdown).not.toContain(
        "### dubinc/dub",
      );
      expect(singleWithoutRepoField.engineerHandoffMarkdown).not.toContain(
        "### dubinc/dub",
      );

      // Multi-repo: preserves first-seen repo order and groups both markdown outputs
      const multiRepoOption: SolutionOption = {
        ...SAMPLE_OPTIONS[0],
        impactedFiles: [
          {
            // Absent repoFullName -> defaults to primary acme/web
            path: "src/components/InviteModal.tsx",
            isNewFile: false,
            unverified: false,
            changeType: "modify",
            changeSummary: "Add 7-day toggle",
          },
          {
            repoFullName: "acme/api",
            path: "src/routes/invites.ts",
            isNewFile: false,
            unverified: false,
            changeType: "modify",
            changeSummary: "Extend invite TTL",
          },
          {
            repoFullName: "acme/web",
            path: "src/lib/apiClient.ts",
            isNewFile: false,
            unverified: false,
            changeType: "modify",
            changeSummary: "Pass TTL param",
          },
        ],
      };

      const compiledMulti = compileInteractiveSpec({
        cluster: SAMPLE_CLUSTER,
        signals: SAMPLE_SIGNALS,
        options: [multiRepoOption],
        decisionGates: SAMPLE_GATES,
        baseSpecDraft: SAMPLE_DRAFT,
        selectedOptionTier: "A",
        activeGateChoices: { "DG-01": "A" },
        repoFullName: "acme/web",
      });

      for (const md of [
        compiledMulti.agentSpecMarkdown,
        compiledMulti.engineerHandoffMarkdown,
      ]) {
        const webHeadingIdx = md.indexOf("### acme/web\n");
        const apiHeadingIdx = md.indexOf("### acme/api\n");
        const modalIdx = md.indexOf("`src/components/InviteModal.tsx`");
        const clientIdx = md.indexOf("`src/lib/apiClient.ts`");
        const apiRouteIdx = md.indexOf("`src/routes/invites.ts`");

        expect(webHeadingIdx).toBeGreaterThan(-1);
        expect(apiHeadingIdx).toBeGreaterThan(webHeadingIdx);
        expect(modalIdx).toBeGreaterThan(webHeadingIdx);
        expect(clientIdx).toBeGreaterThan(modalIdx);
        expect(apiHeadingIdx).toBeGreaterThan(clientIdx);
        expect(apiRouteIdx).toBeGreaterThan(apiHeadingIdx);
      }
    });
  });
});
