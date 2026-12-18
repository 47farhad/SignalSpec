import { describe, expect, it } from "vitest";
import type { ImpactedFile } from "../../../types/signalspec";
import {
  applyPathRepairs,
  applyPathRepairsAcrossRepos,
  findClosestManifestPaths,
  levenshteinDistance,
  normalizeRepoPath,
  verifyImpactedPaths,
  verifyImpactedPathsAcrossRepos,
} from "../pathVerifier";

const SAMPLE_MANIFEST = [
  "prisma/schema.prisma",
  "src/app/api/invites/route.ts",
  "src/app/api/domains/route.ts",
  "src/app/api/webhooks/route.ts",
  "src/lib/auth/rbac.ts",
  "src/lib/billing/stripe.ts",
  "src/components/invites/InviteModal.tsx",
  "src/components/domains/DomainTable.tsx",
  "src/middleware.ts",
];

function makeFile(overrides: Partial<ImpactedFile>): ImpactedFile {
  return {
    path: "src/lib/auth/rbac.ts",
    isNewFile: false,
    changeType: "modify",
    changeSummary: "Add invite role check",
    ...overrides,
  };
}

describe("pathVerifier.ts — Stage 4 Deterministic Path Verification & Repair", () => {
  describe("normalizeRepoPath", () => {
    it("normalizes slashes, leading ./ and /, backticks, and accidental [NEW FILE] prefixes", () => {
      expect(normalizeRepoPath("./src/lib/auth/rbac.ts")).toBe(
        "src/lib/auth/rbac.ts"
      );
      expect(normalizeRepoPath("/src//lib\\auth\\rbac.ts")).toBe(
        "src/lib/auth/rbac.ts"
      );
      expect(normalizeRepoPath("[NEW FILE] ./src/lib/invites/policy.ts")).toBe(
        "src/lib/invites/policy.ts"
      );
      expect(normalizeRepoPath("`src/middleware.ts`")).toBe(
        "src/middleware.ts"
      );
    });
  });

  describe("levenshteinDistance & findClosestManifestPaths", () => {
    it("computes exact Levenshtein distances", () => {
      expect(levenshteinDistance("kitten", "sitting")).toBe(3);
      expect(levenshteinDistance("rbac.ts", "rbac.ts")).toBe(0);
      expect(levenshteinDistance("", "abc")).toBe(3);
    });

    it("ranks closest manifest paths by directory prefix, basename similarity, and Levenshtein", () => {
      const candidates = findClosestManifestPaths(
        "src/app/api/invite/route.ts",
        SAMPLE_MANIFEST,
        3
      );
      expect(candidates).toHaveLength(3);
      expect(candidates[0]).toBe("src/app/api/invites/route.ts");
    });
  });

  describe("verifyImpactedPaths", () => {
    it("verifies new files, normalized exact paths, case-insensitive paths, and unique basename matches", () => {
      const files: ImpactedFile[] = [
        // Exact match after normalization
        makeFile({ path: "./src/lib/auth/rbac.ts" }),
        // Case-insensitive full-path match
        makeFile({ path: "SRC/Middleware.TS" }),
        // Unique basename match (only one InviteModal.tsx in manifest)
        makeFile({ path: "components/InviteModal.tsx" }),
        // Explicitly proposed [NEW FILE]
        makeFile({
          path: "[NEW FILE] src/lib/invites/policy.ts",
          isNewFile: true,
          changeType: "create",
        }),
      ];

      const result = verifyImpactedPaths(files, SAMPLE_MANIFEST);
      expect(result.allVerified).toBe(true);
      expect(result.invalidPathsNeedingRepair).toEqual([]);

      expect(result.verifiedFiles[0].path).toBe("src/lib/auth/rbac.ts");
      expect(result.verifiedFiles[0].normalizedFrom).toBe(
        "./src/lib/auth/rbac.ts"
      );
      expect(result.verifiedFiles[0].unverified).toBe(false);

      expect(result.verifiedFiles[1].path).toBe("src/middleware.ts");
      expect(result.verifiedFiles[1].normalizedFrom).toBe("SRC/Middleware.TS");

      expect(result.verifiedFiles[2].path).toBe(
        "src/components/invites/InviteModal.tsx"
      );
      expect(result.verifiedFiles[2].normalizedFrom).toBe(
        "components/InviteModal.tsx"
      );

      expect(result.verifiedFiles[3].path).toBe("src/lib/invites/policy.ts");
      expect(result.verifiedFiles[3].unverified).toBe(false);
    });

    it("does NOT auto-match ambiguous basenames and flags them for 1-shot repair with candidates", () => {
      // Three different `route.ts` files exist in SAMPLE_MANIFEST!
      const files: ImpactedFile[] = [
        makeFile({ path: "src/app/api/invite/route.ts" }),
        makeFile({ path: "src/does/not/exist.ts" }),
      ];

      const result = verifyImpactedPaths(files, SAMPLE_MANIFEST);
      expect(result.allVerified).toBe(false);
      expect(result.verifiedFiles[0].unverified).toBe(true);
      expect(result.verifiedFiles[1].unverified).toBe(true);
      expect(result.invalidPathsNeedingRepair).toHaveLength(2);
      expect(result.invalidPathsNeedingRepair[0].originalPath).toBe(
        "src/app/api/invite/route.ts"
      );
      expect(result.invalidPathsNeedingRepair[0].candidates[0]).toBe(
        "src/app/api/invites/route.ts"
      );
    });
  });

  describe("applyPathRepairs", () => {
    it("applies valid canonical repairs and keeps still-hallucinated repairs flagged unverified", () => {
      const initial = verifyImpactedPaths(
        [
          makeFile({ path: "src/app/api/invite/route.ts" }),
          makeFile({ path: "src/ghost/missing.ts" }),
        ],
        SAMPLE_MANIFEST
      );

      const repaired = applyPathRepairs(
        initial.verifiedFiles,
        SAMPLE_MANIFEST,
        {
          "src/app/api/invite/route.ts": "src/app/api/invites/route.ts",
          "src/ghost/missing.ts": "src/still/hallucinated.ts",
        }
      );

      expect(repaired[0].path).toBe("src/app/api/invites/route.ts");
      expect(repaired[0].unverified).toBe(false);
      expect(repaired[0].normalizedFrom).toBe("src/app/api/invite/route.ts");

      expect(repaired[1].path).toBe("src/ghost/missing.ts");
      expect(repaired[1].unverified).toBe(true);
    });
  });

  describe("verifyImpactedPathsAcrossRepos & applyPathRepairsAcrossRepos", () => {
    const MANIFESTS_BY_REPO = {
      "acme/web": [
        "src/app/page.tsx",
        "src/components/BillingModal.tsx",
        "src/routes/index.ts",
      ],
      "acme/api": [
        "src/routes/billing.ts",
        "src/routes/webhooks.ts",
        "src/routes/index.ts",
        "prisma/schema.prisma",
      ],
    };

    it("verifies each file strictly against its own repo manifest (valid in B fails when attributed to A)", () => {
      const files: ImpactedFile[] = [
        // Absent repoFullName defaults to primary repo (acme/web)
        makeFile({ path: "src/app/page.tsx" }),
        // Explicit repoFullName matching acme/api
        makeFile({ repoFullName: "acme/api", path: "src/routes/billing.ts" }),
        // File exists in acme/api (unique basename!) but NOT in acme/web -> MUST be unverified
        makeFile({ repoFullName: "acme/web", path: "src/routes/billing.ts" }),
        // Qualified path prefix without repoFullName -> extracted and verified against acme/api
        makeFile({ path: "acme/api:prisma/schema.prisma" }),
        // Both repoFullName and matching prefix -> stripped to repo-relative path
        makeFile({
          repoFullName: "acme/web",
          path: "acme/web:src/components/BillingModal.tsx",
        }),
        // [NEW FILE] rule unchanged in non-primary repo
        makeFile({
          repoFullName: "acme/api",
          path: "src/routes/export.ts",
          isNewFile: true,
          changeType: "create",
        }),
        // Unknown / unindexed repo -> flagged unverified with empty candidates
        makeFile({
          repoFullName: "acme/unknown",
          path: "src/index.ts",
        }),
      ];

      const result = verifyImpactedPathsAcrossRepos(files, {
        manifestsByRepo: MANIFESTS_BY_REPO,
        primaryRepoFullName: "acme/web",
      });

      expect(result.allVerified).toBe(false);
      expect(result.verifiedFiles[0]).toMatchObject({
        repoFullName: "acme/web",
        path: "src/app/page.tsx",
        unverified: false,
      });
      expect(result.verifiedFiles[1]).toMatchObject({
        repoFullName: "acme/api",
        path: "src/routes/billing.ts",
        unverified: false,
      });
      expect(result.verifiedFiles[2]).toMatchObject({
        repoFullName: "acme/web",
        path: "src/routes/billing.ts",
        unverified: true,
      });
      expect(result.verifiedFiles[3]).toMatchObject({
        repoFullName: "acme/api",
        path: "prisma/schema.prisma",
        unverified: false,
      });
      expect(result.verifiedFiles[4]).toMatchObject({
        repoFullName: "acme/web",
        path: "src/components/BillingModal.tsx",
        unverified: false,
      });
      expect(result.verifiedFiles[5]).toMatchObject({
        repoFullName: "acme/api",
        path: "src/routes/export.ts",
        isNewFile: true,
        unverified: false,
      });
      expect(result.verifiedFiles[6]).toMatchObject({
        repoFullName: "acme/unknown",
        path: "src/index.ts",
        unverified: true,
      });

      // Candidates for acme/web:src/routes/billing.ts must ONLY come from acme/web
      const webInvalid = result.invalidPathsNeedingRepair.find(
        (i) => i.originalPath === "acme/web:src/routes/billing.ts",
      );
      expect(webInvalid).toBeDefined();
      expect(webInvalid!.repoFullName).toBe("acme/web");
      expect(webInvalid!.candidates.every((c) => c.startsWith("acme/web:"))).toBe(
        true,
      );

      const unknownInvalid = result.invalidPathsNeedingRepair.find(
        (i) => i.originalPath === "acme/unknown:src/index.ts",
      );
      expect(unknownInvalid?.candidates).toEqual([]);
    });

    it("applies same-repo repairs and rejects cross-repo substitutions", () => {
      const initial = verifyImpactedPathsAcrossRepos(
        [
          // Ambiguous basename `route.ts` / typo in acme/api
          makeFile({ repoFullName: "acme/api", path: "src/routes/index.ts" }),
          makeFile({ repoFullName: "acme/web", path: "src/routes/billing.ts" }),
          makeFile({ repoFullName: "acme/api", path: "src/routes/bill.ts" }),
        ],
        {
          manifestsByRepo: {
            "acme/web": ["src/routes/home.ts", "src/routes/settings.ts"],
            "acme/api": ["src/routes/billing.ts", "src/routes/webhooks.ts"],
          },
          primaryRepoFullName: "acme/web",
        },
      );

      // Force unverified state on a realistic multi-repo typo scenario (same basename exists in manifest? Use ambiguous `bill.ts` vs two files)
      const unverifiedInput: ImpactedFile[] = [
        makeFile({
          repoFullName: "acme/web",
          path: "src/routes/billing.ts",
          unverified: true,
        }),
        makeFile({
          repoFullName: "acme/api",
          path: "src/routes/index.ts",
          unverified: true,
        }),
      ];
      expect(initial.verifiedFiles[0].unverified).toBe(true);

      const repaired = applyPathRepairsAcrossRepos(
        unverifiedInput,
        {
          manifestsByRepo: MANIFESTS_BY_REPO,
          primaryRepoFullName: "acme/web",
        },
        {
          // Attempted cross-repo repair (acme/api path for acme/web file) -> MUST be rejected
          "acme/web:src/routes/billing.ts": "acme/api:src/routes/billing.ts",
          // Valid same-repo repair -> accepted
          "acme/api:src/routes/index.ts": "acme/api:src/routes/index.ts",
        },
      );

      expect(repaired[0].unverified).toBe(true);
      expect(repaired[1].unverified).toBe(false);
      expect(repaired[1].repoFullName).toBe("acme/api");
      expect(repaired[1].path).toBe("src/routes/index.ts");
    });
  });
});
