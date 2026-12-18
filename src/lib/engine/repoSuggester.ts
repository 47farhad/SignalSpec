/**
 * Pure Deterministic Repository Suggestion Scorer.
 *
 * Ranks a user's accessible GitHub repositories for a project using deterministic
 * lexical matching (project name tokens vs. repo name, topics, and description;
 * kebab/snake/camel/Pascal case aware), sibling-repository affinity (same owner,
 * shared name prefix/tokens, shared language, shared topics), and a small recency
 * boost. Zero LLM involvement.
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import { PROJECT_LIMITS } from "../constants";
import type { AccessibleRepo, RepoSuggestion } from "../../types/signalspec";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "my",
  "of",
  "on",
  "or",
  "our",
  "the",
  "to",
  "with",
]);

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const WEIGHTS = {
  EXACT_PROJECT_NAME_MATCH: 15,
  PROJECT_TOKEN_IN_NAME: 12,
  PROJECT_TOKEN_IN_TOPIC: 8,
  PROJECT_TOKEN_IN_DESCRIPTION: 4,
  PROJECT_DESCRIPTION_CAP: 16,
  SAME_OWNER: 10,
  SHARED_NAME_PREFIX: 8,
  SHARED_NAME_TOKEN: 6,
  SHARED_NAME_TOKEN_CAP: 18,
  SHARED_LANGUAGE: 4,
  SHARED_TOPIC: 5,
  SHARED_TOPIC_CAP: 15,
  RECENCY_7D: 3,
  RECENCY_30D: 2,
  RECENCY_90D: 1,
} as const;

/** Minimal seed metadata describing a repository already attached to the project. */
export type ExistingRepoSeed = Pick<
  AccessibleRepo,
  "fullName" | "owner" | "language" | "topics"
>;

export interface SuggestReposInput {
  /** All candidate repositories visible to the authenticated user. */
  candidates: readonly AccessibleRepo[];
  /** Target project display name (optional when suggesting purely from existing repos). */
  projectName?: string;
  /** Optional case-insensitive substring filter applied to `fullName` and `description` before ranking/limit. */
  query?: string;
  /** Repositories already attached to the project (excluded from output; used as similarity seeds). */
  existingRepos?: readonly ExistingRepoSeed[];
  /** Optional extra `owner/repo` names to exclude from output. */
  excludeFullNames?: readonly string[];
  /** Maximum number of suggestions to return (clamped to `PROJECT_LIMITS.MAX_REPO_SUGGESTIONS`). */
  limit?: number;
  /** Reference epoch timestamp in ms for deterministic recency boost (defaults to `Date.now()`). */
  nowMs?: number;
}

export interface SuggestReposResult {
  suggestions: RepoSuggestion[];
  totalCandidates: number;
}

/**
 * Splits an identifier or prose string into deduplicated lowercase tokens,
 * handling `kebab-case`, `snake_case`, `camelCase`, `PascalCase`, slashes, and punctuation.
 */
export function tokenizeIdentifier(input: string): string[] {
  if (!input) return [];
  const expanded = input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

  const rawParts = expanded.split(/[^A-Za-z0-9]+/);
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const part of rawParts) {
    const lower = part.toLowerCase();
    if (lower.length < 2 || STOP_WORDS.has(lower) || seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    tokens.push(lower);
  }

  return tokens;
}

function getRepoShortName(fullName: string): string {
  const slashIdx = fullName.indexOf("/");
  return slashIdx === -1 ? fullName : fullName.slice(slashIdx + 1);
}

function getRepoPrefix(shortName: string): string | null {
  const match = /^([A-Za-z0-9]+)[-_]/.exec(shortName);
  if (!match) return null;
  const prefix = match[1].toLowerCase();
  return prefix.length >= 2 && !STOP_WORDS.has(prefix) ? prefix : null;
}

function normalizeCompact(input: string): string {
  return tokenizeIdentifier(input).join("");
}

function computeRecencyBoost(
  timestamp: string | null | undefined,
  nowMs: number,
): number {
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return 0;
  const ageMs = nowMs - parsed;
  if (ageMs < 0) return WEIGHTS.RECENCY_7D;
  if (ageMs <= 7 * MS_PER_DAY) return WEIGHTS.RECENCY_7D;
  if (ageMs <= 30 * MS_PER_DAY) return WEIGHTS.RECENCY_30D;
  if (ageMs <= 90 * MS_PER_DAY) return WEIGHTS.RECENCY_90D;
  return 0;
}

interface ReasonClause {
  weight: number;
  text: string;
}

function formatQuotedList(items: string[], maxItems = 2): string {
  return items
    .slice(0, maxItems)
    .map((item) => `“${item}”`)
    .join(", ");
}

function formatReason(clauses: ReasonClause[], recencyBoost: number): string {
  if (clauses.length === 0) {
    return recencyBoost > 0 ? "Recently updated" : "Accessible repository";
  }
  clauses.sort((a, b) => b.weight - a.weight || a.text.localeCompare(b.text, "en"));
  const joined = clauses
    .slice(0, 3)
    .map((c) => c.text)
    .join("; ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/**
 * Deterministically ranks `candidates` by relevance to `projectName` and `existingRepos`,
 * excluding any repository already attached to the project.
 */
export function suggestRepos(input: SuggestReposInput): SuggestReposResult {
  const nowMs = input.nowMs ?? Date.now();
  const requestedLimit = input.limit ?? PROJECT_LIMITS.DEFAULT_REPO_SUGGESTIONS;
  const limit = Math.max(
    0,
    Math.min(Math.floor(requestedLimit), PROJECT_LIMITS.MAX_REPO_SUGGESTIONS),
  );

  const existingRepos = input.existingRepos ?? [];
  const excludedSet = new Set<string>();
  for (const repo of existingRepos) {
    excludedSet.add(repo.fullName.trim().toLowerCase());
  }
  for (const name of input.excludeFullNames ?? []) {
    excludedSet.add(name.trim().toLowerCase());
  }

  const projectTokens = tokenizeIdentifier(input.projectName ?? "");
  const compactProjectName = normalizeCompact(input.projectName ?? "");

  // Precompute sibling-repo indexes for O(1) lookup per candidate
  const ownerToExisting = new Map<string, string>();
  const prefixToExisting = new Map<string, string>();
  const existingNameTokens = new Map<string, string>();
  const existingLanguages = new Map<string, string>();
  const existingTopics = new Set<string>();

  for (const repo of existingRepos) {
    const ownerKey = repo.owner.trim().toLowerCase();
    if (ownerKey && !ownerToExisting.has(ownerKey)) {
      ownerToExisting.set(ownerKey, repo.fullName);
    }

    const shortName = getRepoShortName(repo.fullName);
    const prefix = getRepoPrefix(shortName);
    if (prefix && !prefixToExisting.has(prefix)) {
      prefixToExisting.set(prefix, repo.fullName);
    }

    for (const token of tokenizeIdentifier(shortName)) {
      if (!existingNameTokens.has(token)) {
        existingNameTokens.set(token, repo.fullName);
      }
    }

    if (repo.language) {
      const langKey = repo.language.trim().toLowerCase();
      if (langKey && !existingLanguages.has(langKey)) {
        existingLanguages.set(langKey, repo.language.trim());
      }
    }

    for (const topic of repo.topics ?? []) {
      const normalized = topic.trim().toLowerCase();
      if (normalized) {
        existingTopics.add(normalized);
      }
    }
  }

  // Filter out excluded, non-matching, & duplicate candidates
  const normalizedQuery = input.query?.trim().toLowerCase() ?? "";
  const seenCandidates = new Set<string>();
  const eligible: AccessibleRepo[] = [];
  for (const candidate of input.candidates) {
    const key = candidate.fullName.trim().toLowerCase();
    if (!key || excludedSet.has(key) || seenCandidates.has(key)) continue;
    if (candidate.archived && !normalizedQuery) continue;
    if (normalizedQuery) {
      const matchesFullName = key.includes(normalizedQuery);
      const matchesDesc = (candidate.description ?? "")
        .toLowerCase()
        .includes(normalizedQuery);
      if (!matchesFullName && !matchesDesc) continue;
    }
    seenCandidates.add(key);
    eligible.push(candidate);
  }

  const scored: RepoSuggestion[] = eligible.map((candidate) => {
    let score = 0;
    const clauses: ReasonClause[] = [];

    const shortName = getRepoShortName(candidate.fullName);
    const repoNameTokenSet = new Set(tokenizeIdentifier(shortName));
    const compactRepoName = normalizeCompact(shortName);

    const normalizedTopics = (candidate.topics ?? [])
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const topicTokenSet = new Set<string>();
    for (const topic of normalizedTopics) {
      topicTokenSet.add(topic);
      for (const tok of tokenizeIdentifier(topic)) {
        topicTokenSet.add(tok);
      }
    }

    const descriptionTokenSet = new Set(
      tokenizeIdentifier(candidate.description ?? ""),
    );

    // 1. Project name token matches
    if (compactProjectName.length >= 2 && compactRepoName === compactProjectName) {
      score += WEIGHTS.EXACT_PROJECT_NAME_MATCH;
    }

    const matchedInName: string[] = [];
    const matchedInTopic: string[] = [];
    const matchedInDescription: string[] = [];

    for (const token of projectTokens) {
      if (repoNameTokenSet.has(token)) {
        matchedInName.push(token);
      }
      if (topicTokenSet.has(token)) {
        matchedInTopic.push(token);
      }
      if (descriptionTokenSet.has(token)) {
        matchedInDescription.push(token);
      }
    }

    if (matchedInName.length > 0) {
      const pts = matchedInName.length * WEIGHTS.PROJECT_TOKEN_IN_NAME;
      score += pts;
      clauses.push({
        weight:
          pts +
          (compactRepoName === compactProjectName
            ? WEIGHTS.EXACT_PROJECT_NAME_MATCH
            : 0),
        text: `name matches ${formatQuotedList(matchedInName)}`,
      });
    } else if (compactProjectName.length >= 2 && compactRepoName === compactProjectName) {
      // Same name, different tokenization (e.g. "SignalSpec" vs "signalspec").
      clauses.push({
        weight: WEIGHTS.EXACT_PROJECT_NAME_MATCH,
        text: `name matches ${formatQuotedList([shortName])}`,
      });
    }

    if (matchedInTopic.length > 0) {
      const pts = matchedInTopic.length * WEIGHTS.PROJECT_TOKEN_IN_TOPIC;
      score += pts;
      clauses.push({
        weight: pts,
        text: `topic matches ${formatQuotedList(matchedInTopic)}`,
      });
    }

    if (matchedInDescription.length > 0) {
      const pts = Math.min(
        matchedInDescription.length * WEIGHTS.PROJECT_TOKEN_IN_DESCRIPTION,
        WEIGHTS.PROJECT_DESCRIPTION_CAP,
      );
      score += pts;
      clauses.push({
        weight: pts,
        text: `description mentions ${formatQuotedList(matchedInDescription)}`,
      });
    }

    // 2. Affinity with repositories already in the project
    const ownerKey = candidate.owner.trim().toLowerCase();
    const sameOwnerRepo = ownerToExisting.get(ownerKey);
    if (sameOwnerRepo) {
      score += WEIGHTS.SAME_OWNER;
      clauses.push({
        weight: WEIGHTS.SAME_OWNER,
        text: `same owner as ${sameOwnerRepo}`,
      });
    }

    const candidatePrefix = getRepoPrefix(shortName);
    const samePrefixRepo = candidatePrefix
      ? prefixToExisting.get(candidatePrefix)
      : undefined;
    if (samePrefixRepo && candidatePrefix) {
      score += WEIGHTS.SHARED_NAME_PREFIX;
      clauses.push({
        weight: WEIGHTS.SHARED_NAME_PREFIX,
        text: `shares prefix “${candidatePrefix}” with ${samePrefixRepo}`,
      });
    }

    const sharedTokens: string[] = [];
    let sharedTokenSource: string | null = null;
    for (const token of repoNameTokenSet) {
      const source = existingNameTokens.get(token);
      if (source) {
        sharedTokens.push(token);
        if (!sharedTokenSource) sharedTokenSource = source;
      }
    }
    if (sharedTokens.length > 0) {
      const pts = Math.min(
        sharedTokens.length * WEIGHTS.SHARED_NAME_TOKEN,
        WEIGHTS.SHARED_NAME_TOKEN_CAP,
      );
      score += pts;
      // Avoid repeating the exact same token if already called out via prefix
      if (!samePrefixRepo || sharedTokens.length > 1 || sharedTokens[0] !== candidatePrefix) {
        clauses.push({
          weight: pts,
          text: `shares ${formatQuotedList(sharedTokens)} with ${sharedTokenSource}`,
        });
      }
    }

    if (candidate.language) {
      const matchedLang = existingLanguages.get(
        candidate.language.trim().toLowerCase(),
      );
      if (matchedLang) {
        score += WEIGHTS.SHARED_LANGUAGE;
        clauses.push({
          weight: WEIGHTS.SHARED_LANGUAGE,
          text: `uses ${matchedLang}`,
        });
      }
    }

    const sharedTopics: string[] = [];
    for (const topic of normalizedTopics) {
      if (existingTopics.has(topic) && !sharedTopics.includes(topic)) {
        sharedTopics.push(topic);
      }
    }
    if (sharedTopics.length > 0) {
      const pts = Math.min(
        sharedTopics.length * WEIGHTS.SHARED_TOPIC,
        WEIGHTS.SHARED_TOPIC_CAP,
      );
      score += pts;
      clauses.push({
        weight: pts,
        text: `shared topic ${formatQuotedList(sharedTopics)}`,
      });
    }

    // 3. Small recency boost
    const recencyBoost = computeRecencyBoost(
      candidate.pushedAt ?? candidate.updatedAt,
      nowMs,
    );
    score += recencyBoost;

    return {
      repo: candidate,
      score: Math.round(score * 100) / 100,
      reason: formatReason(clauses, recencyBoost),
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aTime = a.repo.pushedAt ?? a.repo.updatedAt ?? "";
    const bTime = b.repo.pushedAt ?? b.repo.updatedAt ?? "";
    if (bTime !== aTime) return bTime.localeCompare(aTime, "en");
    return a.repo.fullName.localeCompare(b.repo.fullName, "en");
  });

  return {
    suggestions: scored.slice(0, limit),
    totalCandidates: eligible.length,
  };
}
