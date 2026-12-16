import { describe, expect, it } from "vitest";
import {
  selectRepositoryTiers,
  truncateToByteCap,
  truncateToLineCap,
} from "@/lib/repo/tierSelector";
import { STAGE_0_LIMITS } from "@/lib/constants";

describe("repo/tierSelector — 3-tier token-budgeted selection", () => {
  it("filters out build artifacts, lockfiles, binary assets, and tests", () => {
    const rawTree = [
      "README.md",
      "package.json",
      "CLAUDE.md",
      "node_modules/react/index.js",
      ".next/server/chunks/1.js",
      "dist/bundle.js",
      "package-lock.json",
      "pnpm-lock.yaml",
      "public/logo.png",
      "public/icon.svg",
      "fonts/inter.woff2",
      "src/__tests__/app.test.ts",
      "src/lib/auth/rbac.spec.ts",
      "src/components/Button.stories.tsx",
      "src/lib/auth/rbac.ts",
      "prisma/schema.prisma",
      "src/app/api/invites/route.ts",
    ];

    const result = selectRepositoryTiers(rawTree);

    expect(result.canonicalManifest).toEqual([
      "CLAUDE.md",
      "package.json",
      "README.md",
      "src/app/api/invites/route.ts",
      "src/lib/auth/rbac.ts",
      "prisma/schema.prisma",
    ]);

    expect(result.tier1Paths).toEqual(["README.md", "package.json", "CLAUDE.md"]);
    expect(result.tier2AnchorPaths).toContain("prisma/schema.prisma");
    expect(result.tier2AnchorPaths).toContain("src/lib/auth/rbac.ts");
    expect(result.tier2AnchorPaths).toContain("src/app/api/invites/route.ts");
    expect(result.estimatedTokens).toBeLessThanOrEqual(
      STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING,
    );
  });

  it("caps canonicalManifest at 400 paths and preserves selected Tier 1/2 anchors", () => {
    const rawTree: string[] = [
      "README.md",
      "package.json",
      ".cursorrules",
      "prisma/schema.prisma",
      "src/middleware.ts",
      "src/app/api/health/route.ts",
    ];

    for (let i = 0; i < 650; i++) {
      rawTree.push(`src/features/feature-${String(i).padStart(4, "0")}/index.ts`);
    }

    const result = selectRepositoryTiers(rawTree);

    expect(result.canonicalManifest.length).toBe(STAGE_0_LIMITS.MAX_MANIFEST_PATHS);
    expect(result.canonicalManifest).toContain("prisma/schema.prisma");
    expect(result.canonicalManifest).toContain("src/middleware.ts");
    expect(result.canonicalManifest).toContain("src/app/api/health/route.ts");
    expect(result.tier1Paths).toEqual(["README.md", "package.json", ".cursorrules"]);
    expect(result.estimatedTokens).toBeLessThanOrEqual(
      STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING,
    );
  });

  it("balances Tier 2 anchors across Schema/DB, Auth/Billing, and Router buckets (max 10)", () => {
    const rawTree: string[] = ["README.md", "package.json"];

    // 20 API routes (should NOT starve schema or auth buckets)
    for (let i = 1; i <= 20; i++) {
      rawTree.push(`src/app/api/resource-${String(i).padStart(2, "0")}/route.ts`);
    }
    // 5 schema/db files
    rawTree.push(
      "prisma/schema.prisma",
      "drizzle/schema.ts",
      "migrations/001_init.sql",
      "migrations/002_invites.sql",
      "db/schema/users.ts",
    );
    // 5 auth/billing files
    rawTree.push(
      "src/middleware.ts",
      "src/lib/auth/rbac.ts",
      "src/lib/billing/plans.ts",
      "src/lib/stripe/webhook.ts",
      "src/lib/permissions/check.ts",
    );

    const result = selectRepositoryTiers(rawTree);

    expect(result.tier2AnchorPaths.length).toBe(STAGE_0_LIMITS.TIER2_MAX_FILES);

    const schemaSelected = result.tier2AnchorPaths.filter(
      (p) => p.includes("prisma") || p.includes("drizzle") || p.includes("migrations") || p.includes("db/schema"),
    );
    const authSelected = result.tier2AnchorPaths.filter(
      (p) => p.includes("middleware") || p.includes("auth") || p.includes("billing") || p.includes("stripe") || p.includes("permissions"),
    );
    const routerSelected = result.tier2AnchorPaths.filter((p) =>
      p.includes("app/api/"),
    );

    // Balanced 4 / 3 / 3 distribution across the 3 buckets
    expect(schemaSelected.length).toBeGreaterThanOrEqual(3);
    expect(authSelected.length).toBeGreaterThanOrEqual(3);
    expect(routerSelected.length).toBeGreaterThanOrEqual(3);
    expect(result.tier2AnchorPaths).toContain("prisma/schema.prisma");
    expect(result.tier2AnchorPaths).toContain("drizzle/schema.ts");
  });

  it("produces deterministic ordering regardless of raw input order", () => {
    const paths = [
      "lib/utils.ts",
      "packages/core/index.ts",
      "app/page.tsx",
      "src/index.ts",
      "package.json",
      "README.md",
    ];

    const a = selectRepositoryTiers(paths);
    const b = selectRepositoryTiers([...paths].reverse());

    expect(a).toEqual(b);
    expect(a.canonicalManifest).toEqual([
      "package.json",
      "README.md",
      "src/index.ts",
      "app/page.tsx",
      "packages/core/index.ts",
      "lib/utils.ts",
    ]);
  });
});

describe("repo/tierSelector — line & byte truncation helpers", () => {
  it("truncates to maxLines cleanly and preserves shorter files", () => {
    const short = "line1\nline2\nline3";
    expect(truncateToLineCap(short, 5)).toEqual({
      text: short,
      truncated: false,
      lineCount: 3,
    });

    const long = Array.from({ length: 300 }, (_, i) => `line-${i + 1}`).join("\n");
    const capped = truncateToLineCap(long, 250);
    expect(capped.truncated).toBe(true);
    expect(capped.lineCount).toBe(250);
    expect(capped.text.split("\n")).toHaveLength(250);
    expect(capped.text.startsWith("line-1\n")).toBe(true);
    expect(capped.text.endsWith("line-250")).toBe(true);
  });

  it("truncates to maxBytes without corrupting multi-byte UTF-8 characters", () => {
    const emojiText = "🚀".repeat(20); // 4 bytes each = 80 bytes
    const capped = truncateToByteCap(emojiText, 10);
    expect(capped.truncated).toBe(true);
    expect(capped.byteSize).toBeLessThanOrEqual(10);
    expect(capped.byteSize).toBe(8); // exactly 2 complete 4-byte emojis
    expect(capped.text).toBe("🚀🚀");
    expect(capped.text).not.toContain("\uFFFD");
  });
});
