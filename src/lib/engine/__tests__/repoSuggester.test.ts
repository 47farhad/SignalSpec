import { describe, expect, it } from "vitest";
import {
  suggestRepos,
  tokenizeIdentifier,
} from "@/lib/engine/repoSuggester";
import type { AccessibleRepo } from "@/types/signalspec";

const NOW_MS = Date.parse("2026-12-18T12:00:00.000Z");

function makeRepo(
  fullName: string,
  overrides: Partial<AccessibleRepo> = {},
): AccessibleRepo {
  const [owner = "acme"] = fullName.split("/");
  return {
    id: Math.abs(
      Array.from(fullName).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7),
    ),
    fullName,
    owner,
    defaultBranch: "main",
    private: true,
    description: null,
    language: null,
    topics: [],
    pushedAt: "2025-01-01T00:00:00.000Z", // old by default (no recency boost)
    fork: false,
    archived: false,
    updatedAt: "2025-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("engine/repoSuggester — deterministic repository suggestion scorer", () => {
  describe("tokenizeIdentifier", () => {
    it("splits kebab-case, snake_case, camelCase, PascalCase, and acronyms", () => {
      expect(tokenizeIdentifier("billing-web-app")).toEqual([
        "billing",
        "web",
        "app",
      ]);
      expect(tokenizeIdentifier("billing_invoice_worker")).toEqual([
        "billing",
        "invoice",
        "worker",
      ]);
      expect(tokenizeIdentifier("billingApiService")).toEqual([
        "billing",
        "api",
        "service",
      ]);
      expect(tokenizeIdentifier("HTTPSProxyServer")).toEqual([
        "https",
        "proxy",
        "server",
      ]);
    });

    it("removes stop words, single-character tokens, and duplicates", () => {
      expect(tokenizeIdentifier("The a-b Billing and billing for API")).toEqual([
        "billing",
        "api",
      ]);
      expect(tokenizeIdentifier("")).toEqual([]);
    });
  });

  describe("suggestRepos", () => {
    it("ranks exact and token project-name matches above topic/description/unrelated repos", () => {
      const candidates: AccessibleRepo[] = [
        makeRepo("other/random-tool", { description: "Unrelated CLI" }),
        makeRepo("other/invoices", {
          description: "Handles customer billing receipts",
        }),
        makeRepo("other/payments-core", { topics: ["billing", "saas"] }),
        makeRepo("other/billing-worker"),
        makeRepo("other/billing"),
      ];

      const { suggestions, totalCandidates } = suggestRepos({
        candidates,
        projectName: "Billing",
        nowMs: NOW_MS,
      });

      expect(totalCandidates).toBe(5);
      expect(suggestions.map((s) => s.repo.fullName)).toEqual([
        "other/billing",
        "other/billing-worker",
        "other/payments-core",
        "other/invoices",
        "other/random-tool",
      ]);
      expect(suggestions[0].reason).toContain("“billing”");
      expect(suggestions[2].reason).toMatch(/topic matches/i);
      expect(suggestions[3].reason).toMatch(/description mentions/i);
      expect(suggestions[4].reason).toBe("Accessible repository");
      expect(suggestions[4].score).toBe(0);
    });

    it("matches camelCase/snake_case project names against kebab-case repo names", () => {
      const candidates = [
        makeRepo("acme/invoice-sync-service"),
        makeRepo("acme/unrelated"),
      ];

      const { suggestions } = suggestRepos({
        candidates,
        projectName: "invoiceSync",
        nowMs: NOW_MS,
      });

      expect(suggestions[0].repo.fullName).toBe("acme/invoice-sync-service");
      expect(suggestions[0].score).toBeGreaterThan(20);
      expect(suggestions[0].reason).toContain("“invoice”");
      expect(suggestions[0].reason).toContain("“sync”");
    });

    it("explains an exact name match even when tokenization differs", () => {
      const { suggestions } = suggestRepos({
        candidates: [makeRepo("acme/signalspec"), makeRepo("acme/unrelated")],
        projectName: "SignalSpec",
        nowMs: NOW_MS,
      });

      expect(suggestions[0].repo.fullName).toBe("acme/signalspec");
      expect(suggestions[0].reason).toMatch(/^Name matches “signalspec”/i);
    });

    it("scores affinity with existing project repos (owner, prefix, tokens, language, topics)", () => {
      const existing = [
        makeRepo("acme/billing-api", {
          language: "TypeScript",
          topics: ["payments", "webhooks"],
        }),
      ];

      const candidates = [
        // Already in project -> must be excluded (case-insensitive)
        makeRepo("ACME/BILLING-API", { language: "TypeScript" }),
        // Same owner + shared prefix + shared token + shared language + shared topic
        makeRepo("acme/billing-web", {
          language: "TypeScript",
          topics: ["payments"],
        }),
        // Same owner only
        makeRepo("acme/docs", { language: "MDX" }),
        // Different owner, same language + shared topic
        makeRepo("other/sdk", { language: "TypeScript", topics: ["webhooks"] }),
        // Different owner, nothing shared
        makeRepo("other/notes", { language: "Python" }),
      ];

      const { suggestions, totalCandidates } = suggestRepos({
        candidates,
        projectName: "Billing",
        existingRepos: existing,
        nowMs: NOW_MS,
      });

      expect(totalCandidates).toBe(4);
      expect(
        suggestions.some(
          (s) => s.repo.fullName.toLowerCase() === "acme/billing-api",
        ),
      ).toBe(false);

      expect(suggestions[0].repo.fullName).toBe("acme/billing-web");
      expect(suggestions[0].reason).toContain("same owner as acme/billing-api");

      const docs = suggestions.find((s) => s.repo.fullName === "acme/docs")!;
      const sdk = suggestions.find((s) => s.repo.fullName === "other/sdk")!;
      const notes = suggestions.find((s) => s.repo.fullName === "other/notes")!;

      expect(docs.score).toBeGreaterThan(sdk.score);
      expect(sdk.score).toBeGreaterThan(notes.score);
      expect(sdk.reason).toMatch(/uses TypeScript/i);
    });

    it("applies a small recency boost without overriding a strong name match", () => {
      const candidates = [
        makeRepo("other/brand-new", { pushedAt: "2026-12-17T12:00:00.000Z" }), // 1 day (+3)
        makeRepo("other/last-month", { pushedAt: "2026-12-01T12:00:00.000Z" }), // 17 days (+2)
        makeRepo("other/last-quarter", { pushedAt: "2026-10-15T12:00:00.000Z" }), // 64 days (+1)
        makeRepo("other/stale", { pushedAt: "2024-01-01T00:00:00.000Z" }), // 0
        makeRepo("other/billing-old", { pushedAt: "2024-01-01T00:00:00.000Z" }), // +12
      ];

      const { suggestions } = suggestRepos({
        candidates,
        projectName: "Billing",
        nowMs: NOW_MS,
      });

      expect(suggestions.map((s) => s.repo.fullName)).toEqual([
        "other/billing-old",
        "other/brand-new",
        "other/last-month",
        "other/last-quarter",
        "other/stale",
      ]);
      expect(suggestions[1].score).toBe(3);
      expect(suggestions[1].reason).toBe("Recently updated");
      expect(suggestions[2].score).toBe(2);
      expect(suggestions[3].score).toBe(1);
    });

    it("respects limit, excludeFullNames, deduplication, and deterministic tie-breaking", () => {
      const candidates = [
        makeRepo("acme/zeta"),
        makeRepo("acme/alpha"),
        makeRepo("acme/alpha"), // duplicate
        makeRepo("acme/excluded"),
      ];

      const { suggestions, totalCandidates } = suggestRepos({
        candidates,
        excludeFullNames: ["ACME/EXCLUDED"],
        limit: 1,
        nowMs: NOW_MS,
      });

      expect(totalCandidates).toBe(2);
      expect(suggestions).toHaveLength(1);
      expect(suggestions[0].repo.fullName).toBe("acme/alpha");
    });

    it("caps description matches and handles empty candidates", () => {
      const empty = suggestRepos({ candidates: [], projectName: "Billing", nowMs: NOW_MS });
      expect(empty).toEqual({ suggestions: [], totalCandidates: 0 });

      const verbose = makeRepo("other/x", {
        description: "one two three four five six seven eight",
      });
      const { suggestions } = suggestRepos({
        candidates: [verbose],
        projectName: "one two three four five six seven eight",
        nowMs: NOW_MS,
      });
      expect(suggestions[0].score).toBe(16);
    });

    it("filters candidates case-insensitively by fullName or description before ranking and limit", () => {
      const filler = Array.from({ length: 35 }, (_, i) =>
        makeRepo(`acme/filler-${String(i).padStart(2, "0")}`, {
          pushedAt: "2026-12-17T12:00:00.000Z",
        }),
      );
      const candidates = [
        ...filler,
        makeRepo("other/legacy-payments", {
          description: "Handles checkout webhooks",
        }),
        makeRepo("other/deep-archive", {
          description: "Internal Ledger reconciliation service",
        }),
      ];

      // Without query, limit=30 omits the older non-matching repos
      const unfiltered = suggestRepos({
        candidates,
        projectName: "acme",
        limit: 30,
        nowMs: NOW_MS,
      });
      expect(unfiltered.totalCandidates).toBe(37);
      expect(unfiltered.suggestions).toHaveLength(30);
      expect(
        unfiltered.suggestions.some((s) => s.repo.fullName === "other/deep-archive"),
      ).toBe(false);

      // Query matches description case-insensitively before limit
      const byDesc = suggestRepos({
        candidates,
        projectName: "acme",
        query: "LEDGER",
        limit: 30,
        nowMs: NOW_MS,
      });
      expect(byDesc.totalCandidates).toBe(1);
      expect(byDesc.suggestions.map((s) => s.repo.fullName)).toEqual([
        "other/deep-archive",
      ]);

      // Query matches fullName case-insensitively before limit
      const byName = suggestRepos({
        candidates,
        projectName: "acme",
        query: "Payments",
        limit: 30,
        nowMs: NOW_MS,
      });
      expect(byName.totalCandidates).toBe(1);
      expect(byName.suggestions.map((s) => s.repo.fullName)).toEqual([
        "other/legacy-payments",
      ]);
    });

    it("skips archived repos in unfiltered suggestions while still returning them via query", () => {
      const candidates = [
        makeRepo("acme/billing-api"),
        makeRepo("acme/billing-legacy", { archived: true, description: "Old billing" }),
        makeRepo("acme/billing-fork", { fork: true }),
      ];

      const unfiltered = suggestRepos({
        candidates,
        projectName: "Billing",
        nowMs: NOW_MS,
      });
      expect(unfiltered.totalCandidates).toBe(2);
      expect(unfiltered.suggestions.map((s) => s.repo.fullName)).not.toContain(
        "acme/billing-legacy",
      );
      expect(unfiltered.suggestions.map((s) => s.repo.fullName)).toContain(
        "acme/billing-fork",
      );

      const searched = suggestRepos({
        candidates,
        projectName: "Billing",
        query: "legacy",
        nowMs: NOW_MS,
      });
      expect(searched.totalCandidates).toBe(1);
      expect(searched.suggestions[0].repo.fullName).toBe("acme/billing-legacy");
      expect(searched.suggestions[0].repo.archived).toBe(true);
    });
  });
});
