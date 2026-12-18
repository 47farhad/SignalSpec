import { describe, expect, it } from "vitest";
import {
  isQualifiedRepoPath,
  mergeRepoManifests,
  parseRepoPath,
  qualifyRepoPath,
} from "@/lib/engine/repoPaths";

describe("engine/repoPaths — canonical multi-repo path helpers", () => {
  describe("qualifyRepoPath", () => {
    it("formats owner/repo:path/to/file and normalizes slashes/prefixes", () => {
      expect(qualifyRepoPath("acme/api", "src/routes/billing.ts")).toBe(
        "acme/api:src/routes/billing.ts",
      );
      expect(qualifyRepoPath(" acme/api ", "./src\\routes//billing.ts/")).toBe(
        "acme/api:src/routes/billing.ts",
      );
      expect(qualifyRepoPath("acme/api", "/README.md")).toBe(
        "acme/api:README.md",
      );
      expect(qualifyRepoPath("acme/web.app", "`app/page.tsx`")).toBe(
        "acme/web.app:app/page.tsx",
      );
    });

    it("does not double-qualify an already-qualified path", () => {
      expect(qualifyRepoPath("acme/api", "other/repo:src/index.ts")).toBe(
        "acme/api:src/index.ts",
      );
    });

    it("rejects invalid repoFullName or empty file paths", () => {
      expect(() => qualifyRepoPath("not-a-repo", "src/a.ts")).toThrow();
      expect(() => qualifyRepoPath("a/b/c", "src/a.ts")).toThrow();
      expect(() => qualifyRepoPath("../etc", "passwd")).toThrow();
      expect(() => qualifyRepoPath("acme/..", "src/a.ts")).toThrow();
      expect(() => qualifyRepoPath("acme/api", "")).toThrow();
      expect(() => qualifyRepoPath("acme/api", "///")).toThrow();
    });
  });

  describe("parseRepoPath & isQualifiedRepoPath", () => {
    it("parses qualified paths including wrapped backticks and dotted repo names", () => {
      expect(parseRepoPath("acme/billing.api:./src/index.ts")).toEqual({
        repoFullName: "acme/billing.api",
        path: "src/index.ts",
        qualified: true,
      });
      expect(parseRepoPath("`dubinc/dub:apps/web/app/page.tsx`")).toEqual({
        repoFullName: "dubinc/dub",
        path: "apps/web/app/page.tsx",
        qualified: true,
      });
      expect(isQualifiedRepoPath("acme/api:src/index.ts")).toBe(true);
    });

    it("treats unqualified paths as belonging to the primary repo (or null)", () => {
      expect(parseRepoPath("src/lib/auth.ts")).toEqual({
        repoFullName: null,
        path: "src/lib/auth.ts",
        qualified: false,
      });
      expect(parseRepoPath("./src/lib/auth.ts", "dubinc/dub")).toEqual({
        repoFullName: "dubinc/dub",
        path: "src/lib/auth.ts",
        qualified: false,
      });
      expect(isQualifiedRepoPath("src/lib/auth.ts")).toBe(false);
    });

    it("does not misclassify Windows drive paths, URLs, or colons inside deep paths", () => {
      expect(isQualifiedRepoPath("C:/dev/SignalSpec/src/index.ts")).toBe(false);
      expect(isQualifiedRepoPath("https://github.com/acme/api")).toBe(false);
      expect(isQualifiedRepoPath("src/pages/foo:bar.ts")).toBe(false);
      expect(isQualifiedRepoPath("acme/api:")).toBe(false);
      expect(isQualifiedRepoPath("../evil:src/index.ts")).toBe(false);
    });
  });

  describe("mergeRepoManifests", () => {
    it("merges, qualifies, deduplicates, and deterministically sorts multi-repo manifests", () => {
      const merged = mergeRepoManifests({
        "acme/web": ["src/app/page.tsx", "./src/app/page.tsx", ""],
        "acme/api": ["src/index.ts", "acme/api:README.md", "README.md"],
      });

      expect(merged).toEqual([
        "acme/api:README.md",
        "acme/api:src/index.ts",
        "acme/web:src/app/page.tsx",
      ]);
    });

    it("qualifies single-repo manifests by default, and keeps unqualified when qualifySingleRepo=false", () => {
      const single = { "dubinc/dub": ["./README.md", "package.json", "README.md"] };
      expect(mergeRepoManifests(single)).toEqual([
        "dubinc/dub:package.json",
        "dubinc/dub:README.md",
      ]);
      expect(mergeRepoManifests(single, { qualifySingleRepo: false })).toEqual([
        "package.json",
        "README.md",
      ]);
    });

    it("returns an empty array for empty input and throws on invalid repo keys", () => {
      expect(mergeRepoManifests({})).toEqual([]);
      expect(() => mergeRepoManifests({ invalid: ["a.ts"] })).toThrow();
    });
  });
});
