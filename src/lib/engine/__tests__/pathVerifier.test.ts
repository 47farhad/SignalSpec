import { describe, expect, it } from "vitest";
import type { ImpactedFile } from "../../../types/signalspec";
import {
  applyPathRepairs,
  findClosestManifestPaths,
  levenshteinDistance,
  normalizeRepoPath,
  verifyImpactedPaths,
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
});
