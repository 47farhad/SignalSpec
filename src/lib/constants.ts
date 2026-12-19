/**
 * SignalSpec — Frozen Shared Constants, Weights, Limits & Classification Rules
 *
 * Pure, zero-runtime-dependency TypeScript module imported identically across
 * Next.js server/client bundles, Vitest suites, and standalone `tsx` scripts.
 *
 * Strictly browser- and server-safe: DO NOT import external packages here.
 */

import type {
  EffortBaseBracket,
  LLMProviderId,
  ProviderModelConfig,
  SecretRedactionRule,
  SignalSegment,
  StrategyLens,
  StrategyLensConfig,
} from "../types/signalspec";

// ============================================================================
// 1. Pipeline / Cache Versions & Demo Identifiers
// ============================================================================

/** Stage 0 RepoGraph indexer schema/prompt version included in snapshot cache keys. */
export const INDEXER_VERSION = "v1" as const;

/** Stage 1–2 signal extraction & clustering version included in run cache keys. */
export const EXTRACTOR_VERSION = "v1" as const;

/** Stage 4 solution & Decision Gate generator version included in solutionSet keys. */
export const SOLVER_VERSION = "v1" as const;

/** Canonical workspace ID for the pre-indexed Path A `dubinc/dub` instant demo. */
export const DEMO_WORKSPACE_ID = "demo-dub" as const;

/** Default internal redirect destination after completing GitHub OAuth sign-in. */
export const DEFAULT_POST_AUTH_PATH = "/projects" as const;

/** Limits governing multi-repo projects and deterministic repository suggestions. */
export const PROJECT_LIMITS = {
  /** Maximum repositories attached to a single project. */
  MAX_REPOS_PER_PROJECT: 5,
  /** Maximum character length of a project display name. */
  MAX_PROJECT_NAME_LENGTH: 100,
  /** Default number of ranked repository suggestions returned by `GET /api/repos/suggestions`. */
  DEFAULT_REPO_SUGGESTIONS: 10,
  /** Maximum number of ranked repository suggestions allowed per request. */
  MAX_REPO_SUGGESTIONS: 30,
  /** Maximum pages of `GET /user/repos?per_page=100` fetched when listing accessible repos. */
  MAX_GITHUB_REPO_PAGES: 10,
} as const;

// ============================================================================
// 2. Stage 3 — Deterministic Prioritization & Effort Constants
// ============================================================================

/** Canonical display order for the Focus selector. */
export const STRATEGY_LENS_ORDER: readonly StrategyLens[] = [
  "balanced",
  "stop_churn",
  "quick_wins",
  "key_accounts",
] as const;

/**
 * Exact deterministic Focus (Strategy Lens) weights and effort exponents (Stage 3).
 *
 * Formula: Priority Score = Sum(w_type^(L) * w_segment^(L)) / (E ^ alpha_L)
 */
export const STRATEGY_LENS_CONFIG: Readonly<
  Record<StrategyLens, StrategyLensConfig>
> = {
  balanced: {
    id: "balanced",
    label: "Best value",
    description: "The most customer pain relieved for the effort.",
    effortExponent: 0.5,
    typeWeights: {
      churn_risk: 3.0,
      blocker: 2.5,
      workflow_friction: 1.5,
      feature_request: 1.0,
    },
  },
  // Legacy id; user-facing name is "Biggest pain".
  stop_churn: {
    id: "stop_churn",
    label: "Biggest pain",
    description: "The most severe, most widespread pain points, whatever the effort.",
    effortExponent: 0.0,
    typeWeights: {
      churn_risk: 5.0,
      blocker: 3.5,
      workflow_friction: 1.0,
      feature_request: 0.25,
    },
  },
  quick_wins: {
    id: "quick_wins",
    label: "Quick fixes",
    description: "Small, low-risk fixes that still help customers.",
    effortExponent: 1.5,
    typeWeights: {
      churn_risk: 3.0,
      blocker: 2.5,
      workflow_friction: 1.5,
      feature_request: 1.0,
    },
  },
  key_accounts: {
    id: "key_accounts",
    label: "Key accounts",
    description: "Pain points from your enterprise customers first.",
    effortExponent: 0.5,
    typeWeights: {
      churn_risk: 3.0,
      blocker: 2.5,
      workflow_friction: 1.5,
      feature_request: 1.0,
    },
    segmentWeights: {
      enterprise: 3.0,
      default: 1.0,
    },
  },
} as const;

/** Account segment multipliers applied during deterministic cluster scoring. */
export const SEGMENT_WEIGHTS: Readonly<Record<SignalSegment, number>> = {
  enterprise: 1.5,
  default: 1.0,
} as const;

/**
 * Deterministic two-stage Effort / Blast Radius constants (E0 Provisional & E1 Verified).
 * Final score is strictly clamped to [1.0, 5.0].
 */
export const EFFORT_CONSTANTS = {
  BASE_BRACKETS: [
    { minModules: 1, maxModules: 2, score: 1.0 },
    { minModules: 3, maxModules: 4, score: 1.5 },
    { minModules: 5, maxModules: 6, score: 2.0 },
    { minModules: 7, maxModules: Number.POSITIVE_INFINITY, score: 2.5 },
  ] as readonly EffortBaseBracket[],
  MODIFIERS: {
    SCHEMA_OR_DB: 1.5,
    AUTH_OR_BILLING: 1.0,
    FULL_STACK_SPAN: 0.5,
  },
  MIN_SCORE: 1.0,
  MAX_SCORE: 5.0,
  CLAMP: [1.0, 5.0] as const,
} as const;

// ============================================================================
// 3. Stage 5 — Live Agent Readiness Weights (0–100%)
// ============================================================================

/** Exact additive weights for the live Stage 5 Agent Readiness gauge. */
export const AGENT_READINESS_WEIGHTS = {
  OPTION_SELECTED: 25,
  PATHS_VERIFIED: 20,
  DECISION_GATES: 40,
  EVIDENCE_AND_CRITERIA: 15,
  MAX_SCORE: 100,
} as const;

// ============================================================================
// 4. Stage 0 — Token Budget Limits & Deterministic Path Classifiers
// ============================================================================

/** Hard token and file ceilings for Stage 0 3-tier zero-clone repository indexing. */
export const STAGE_0_LIMITS = {
  MAX_MANIFEST_PATHS: 400,
  README_MAX_LINES: 250,
  TIER2_MAX_FILES: 10,
  TIER2_FILE_MAX_LINES: 250,
  TOKEN_BUDGET_TARGET_MIN: 25_000,
  TOKEN_BUDGET_HARD_CEILING: 35_000,
} as const;

/**
 * Stateless path patterns stripped from the repository tree prior to building
 * `canonicalManifest` (build artifacts, lockfiles, media/fonts, and tests).
 */
export const IGNORED_TREE_PATTERNS: readonly RegExp[] = [
  /(^|\/)(node_modules|\.next|\.git|dist|build|out|\.turbo|\.vercel|coverage|\.cache|vendor)(\/|$)/i,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/i,
  /\.(png|jpe?g|gif|webp|ico|bmp|avif|tiff?|svg|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|pdf|zip|tar|gz|tgz|7z|wasm|exe|dll|so|dylib|map)$/i,
  /(^|\/)(__tests__|__mocks__|cypress|playwright|e2e)(\/|$)/i,
  /\.(test|spec|stories)\.[^/]+$/i,
] as const;

/** Root package/dependency manifests prioritized in Stage 0 Tier 1. */
export const ROOT_MANIFEST_FILENAMES = [
  "package.json",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
] as const;

/** Repository-level AI agent context files prioritized in Stage 0 Tier 1 when present. */
export const AGENT_CONTEXT_FILENAMES = ["CLAUDE.md", ".cursorrules"] as const;

/** Accepted README filenames prioritized in Stage 0 Tier 1 (capped to 250 lines). */
export const README_FILENAMES = [
  "README.md",
  "readme.md",
  "README.mdx",
  "README",
] as const;

/**
 * Stateless regexes identifying database schema, ORM model, and migration paths.
 * Shared by Stage 0 `tierSelector.ts` (Tier 2 anchors) and Stage 3 `scorer.ts` (+1.5 effort).
 */
export const SCHEMA_DB_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)schema\.prisma$/i,
  /\.prisma$/i,
  /(^|\/)drizzle\/schema\.[^/]+$/i,
  /(^|\/)drizzle\.config\.[^/]+$/i,
  /(^|\/)models\.py$/i,
  /(^|\/)models\/[^/]+\.py$/i,
  /\.sql$/i,
  /(^|\/)migrations(\/|$)/i,
  /(^|\/)(db|database)\/(schema|models|tables)(\.|\/)/i,
] as const;

/**
 * Stateless regexes identifying auth, RBAC, billing, Stripe, and middleware paths.
 * Shared by Stage 0 `tierSelector.ts` (Tier 2 anchors) and Stage 3 `scorer.ts` (+1.0 effort).
 */
export const AUTH_BILLING_MIDDLEWARE_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)middleware\.(ts|tsx|js|mjs|cjs)$/i,
  /(^|\/)auth(\.|\/)/i,
  /(^|\/)rbac(\.|\/)/i,
  /(^|\/)permissions?(\.|\/)/i,
  /(^|\/)stripe(\.|\/)/i,
  /(^|\/)billing(\.|\/)/i,
  /(^|\/)subscriptions?(\.|\/)/i,
  /(^|\/)(next-auth|session)\.(ts|tsx|js|mjs|py|go)$/i,
] as const;

/**
 * Stateless regexes identifying top-level API route and router anchor files
 * selected for Stage 0 Tier 2 indexing.
 */
export const TOP_LEVEL_ROUTER_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)app\/api\/.+\/route\.(ts|tsx|js|mjs)$/i,
  /(^|\/)pages\/api\/.+\.(ts|tsx|js|mjs)$/i,
  /(^|\/)routes\/.+\.(ts|tsx|js|mjs|py|go|rs)$/i,
  /(^|\/)router\.(ts|tsx|js|mjs|py|go|rs)$/i,
  /(^|\/)urls\.py$/i,
  /(^|\/)trpc\/routers\/.+\.(ts|js)$/i,
] as const;

/**
 * Stateless regexes classifying frontend UI/client surfaces.
 * Used with `BACKEND_PATH_PATTERNS` by `scorer.ts` to detect full-stack span (+0.5 effort).
 */
export const FRONTEND_PATH_PATTERNS: readonly RegExp[] = [
  /\.(tsx|jsx|vue|svelte|css|scss|sass|less)$/i,
  /(^|\/)(components|hooks|styles|ui|views|screens|layouts)\//i,
  /(^|\/)app\/(?!api\/).*(page|layout|loading|error)\.(ts|tsx|js|jsx)$/i,
  /(^|\/)pages\/(?!api\/)/i,
] as const;

/**
 * Stateless regexes classifying backend/API/server/database surfaces.
 * Used with `FRONTEND_PATH_PATTERNS` by `scorer.ts` to detect full-stack span (+0.5 effort).
 */
export const BACKEND_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)(app\/api|pages\/api|api|server|routes|controllers|services|workers|jobs|prisma|drizzle|migrations)\//i,
  /(^|\/)lib\/(db|auth|billing|stripe|repo|llm|security|api|server)\//i,
  /(^|\/)middleware\.(ts|tsx|js|mjs|cjs)$/i,
  /\.(py|go|rs|sql|prisma)$/i,
] as const;

// ============================================================================
// 5. Stage 1 & Stage 4 — Ingestion, Redaction & Solution Limits
// ============================================================================

/** Stage 1 anti-garbage-in ceilings, similarity thresholds, and credential redaction rules. */
export const STAGE_1_LIMITS = {
  /** Maximum raw feedback payload size (150 KB) to guarantee Firestore 1 MiB safety. */
  MAX_RAW_INPUT_BYTES: 150 * 1024,
  /** Token-Jaccard similarity threshold above which authorless signals collapse as duplicates. */
  JACCARD_SIMILARITY_THRESHOLD: 0.82,
  /**
   * Ordered secret redaction patterns applied deterministically BEFORE any LLM call.
   * Each `pattern` carries the `g` flag for `String.prototype.replace` / `match`.
   */
  SECRET_REDACTION_PATTERNS: [
    {
      name: "bearer_token",
      pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
      replacement: "Bearer [REDACTED_TOKEN]",
    },
    {
      name: "jwt",
      pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      replacement: "[REDACTED_JWT]",
    },
    {
      name: "github_token",
      pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
      replacement: "[REDACTED_GITHUB_TOKEN]",
    },
    {
      name: "api_key_sk",
      pattern: /\bsk(?:[-_](?:ant|proj|live|test))?[-_][A-Za-z0-9_-]{16,}\b/g,
      replacement: "[REDACTED_API_KEY]",
    },
    {
      name: "google_api_key",
      pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
      replacement: "[REDACTED_GOOGLE_KEY]",
    },
  ] as readonly SecretRedactionRule[],
} as const;

/** Stage 4 on-demand raw file fetch and deterministic path-repair limits. */
export const STAGE_4_LIMITS = {
  MIN_MAPPED_FILES: 4,
  MAX_MAPPED_FILES: 8,
  /** Maximum raw file size (50 KB) fetched per file in Stage 4; larger files are truncated. */
  MAX_RAW_FILE_BYTES: 50 * 1024,
  /** Number of closest canonical manifest paths supplied to the Stage 4 path repair call. */
  REPAIR_CANDIDATE_COUNT: 15,
} as const;

// ============================================================================
// 6. Security, GitHub SSRF, BYOK LLM & Session Constants
// ============================================================================

/** Strict SSRF-safe regex validating public GitHub repository URLs (Path B). */
export const GITHUB_PUBLIC_REPO_REGEX =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/;

/** Stateless per-request HTTP headers carrying browser-only BYOK credentials & overrides. */
export const LLM_HEADERS = {
  API_KEY: "X-LLM-Api-Key",
  PROVIDER: "X-LLM-Provider",
  MODEL_FAST: "X-LLM-Model-Fast",
  MODEL_DEEP: "X-LLM-Model-Deep",
  DEMO_PASSCODE: "X-Demo-Passcode",
} as const;

/** Default fast (extraction/repair) and deep (indexing/clustering/solving) models per provider. */
export const DEFAULT_PROVIDER_MODELS: Readonly<
  Record<LLMProviderId, ProviderModelConfig>
> = {
  anthropic: {
    provider: "anthropic",
    label: "Anthropic",
    fast: "claude-haiku-4-5",
    deep: "claude-sonnet-4-5",
  },
  google: {
    provider: "google",
    label: "Google Gemini",
    fast: "gemini-2.5-flash",
    deep: "gemini-2.5-pro",
  },
  openai: {
    provider: "openai",
    label: "OpenAI",
    fast: "gpt-4.1-mini",
    deep: "gpt-4.1",
  },
  vertex: {
    provider: "vertex",
    label: "Vertex AI",
    fast: "gemini-3-flash-preview",
    deep: "gemini-3.1-pro-preview",
  },
} as const;

/** Default Vertex AI location (`global` serves Gemini 3.x models; independent of the Cloud Run region). */
export const VERTEX_DEFAULT_LOCATION = "global";

/** Encrypted HttpOnly cookie names and anonymous Path B workspace expiry duration. */
export const SESSION_COOKIES = {
  GITHUB_SESSION_COOKIE: "signalspec_gh_session",
  ANON_SESSION_COOKIE: "signalspec_anon_session",
  GITHUB_OAUTH_STATE_COOKIE: "signalspec_gh_oauth_state",
  /** 24-hour lazy expiry for unauthenticated Path B workspaces. */
  ANON_WORKSPACE_TTL_MS: 24 * 60 * 60 * 1000,
} as const;

/** Firestore-backed rate limits protecting the optional passcode-gated fallback Gemini key. */
export const FALLBACK_RATE_LIMITS = {
  MAX_RUNS_PER_IP_PER_HOUR: 3,
  MAX_GLOBAL_RUNS_PER_DAY: 25,
  IP_WINDOW_MS: 60 * 60 * 1000,
  GLOBAL_WINDOW_MS: 24 * 60 * 60 * 1000,
} as const;

// ============================================================================
// 7. SSE Framing & Firestore Collection Names
// ============================================================================

/** Required HTTP response headers for all SSE streaming pipeline endpoints (Section 11). */
export const SSE_RESPONSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

/** Heartbeat interval (`: keep-alive\n\n`) in milliseconds to prevent Cloud Run / proxy idle timeouts. */
export const SSE_KEEPALIVE_INTERVAL_MS = 15_000 as const;

/** Per-call LLM timeout; a hung or runaway generation fails fast instead of eating the 300 s Cloud Run budget. */
export const LLM_CALL_TIMEOUT_MS = 120_000 as const;

/** Total budget for an interactive `POST /api/signals/run` pipeline (Cloud Run request timeout is 300 s). */
export const INTERACTIVE_RUN_BUDGET_MS = 240_000 as const;

/** Canonical Firestore collection and subcollection names (1 MiB-safe schema, Section 10). */
export const FIRESTORE_COLLECTIONS = {
  PUBLIC_REPO_SNAPSHOTS: "publicRepoSnapshots",
  USERS: "users",
  REPO_SNAPSHOTS: "repoSnapshots",
  WORKSPACES: "workspaces",
  RUNS: "runs",
  SOLUTION_SETS: "solutionSets",
  COMPILED_SPECS: "compiledSpecs",
  INBOX: "inbox",
  SIGNALS: "signals",
  ISSUES: "issues",
  INGEST_CHANGELOG: "ingestChangelog",
  PROJECT_VISITS: "projectVisits",
  RATE_LIMITS: "rateLimits",
  ANON_USAGE: "anonUsage",
} as const;

/** Safety caps for workspace inbox items ingested from sandbox sources or webhooks. */
export const INBOX_LIMITS = {
  MAX_ITEMS_PER_WORKSPACE: 100,
  MAX_ITEM_TEXT_BYTES: 8_192,
} as const;

// ============================================================================
// Account Model Credentials & Background Ingestion Tick (MASTER_PLAN §8, §10, §11)
// ============================================================================

/** Account-scoped subcollections under `users/{githubUserId}` and workspace ingest state. */
export const ACCOUNT_COLLECTIONS = {
  LLM_CREDENTIALS: "llmCredentials",
  INGEST_STATE: "ingestState",
  BILLING: "billing",
  CHECKOUT_SESSIONS: "checkoutSessions",
} as const;

/** Limits for `POST /api/internal/ingest-tick` (Cloud Run request timeout is 300 s). */
export const INGEST_TICK_LIMITS = {
  MAX_PROJECTS_PER_TICK: 20,
  /** Maximum eligible pending workspaces scanned per tick to find up to `MAX_PROJECTS_PER_TICK` runnable ones. */
  MAX_CANDIDATES_PER_TICK: 200,
  TICK_BUDGET_MS: 240_000,
  PER_PROJECT_BUDGET_MS: 120_000,
  MIN_PROJECT_BUDGET_MS: 15_000,
  MAX_ITEMS_PER_PROJECT: 50,
  MAX_RUNS_PER_PROJECT_PER_DAY: 24,
  LEASE_TTL_MS: 5 * 60_000,
  /** Backoff applied before re-checking a workspace whose owner has no background model. */
  SKIP_BACKOFF_NO_MODEL_MS: 60 * 60_000,
  /** Backoff applied before re-checking a workspace with no indexed repository. */
  SKIP_BACKOFF_UNINDEXED_MS: 60 * 60_000,
} as const;

// ============================================================================
// 9. Incremental Feedback Ingestion, Retention & Since-Last-Visit Constants
// ============================================================================

/** Days stored feedback items are retained before pruning during processing/rebuild. */
export const FEEDBACK_RETENTION_DAYS = 90 as const;

/** Minutes after a project open during which refreshes keep the same `lastVisitAt` baseline. */
export const SINCE_LAST_VISIT_GRACE_MIN = 30 as const;

/** Scheduled interval (minutes) between automatic background ingestion ticks. */
export const BACKGROUND_PROCESS_INTERVAL_MIN = 15 as const;

/** Per-batch Stage 1 extraction, rebuild overlap, and storage guardrails. */
export const INGEST_BATCH_LIMITS = {
  MAX_ITEMS_PER_BATCH: 20,
  MAX_BATCH_BYTES: 32 * 1024,
  MAX_STORED_ITEMS_PER_WORKSPACE: 2_000,
  MAX_CHANGE_LOG_ENTRIES: 50,
  /** Minimum signal-set Jaccard overlap required to preserve an issue ID across rebuild. */
  OVERLAP_MATCH_THRESHOLD: 0.4,
  /** Backoff delay (ms) advertised when retrying after a transient provider error. */
  TRANSIENT_RETRY_DELAY_MS: 15 * 60_000,
} as const;

/** Plans, credits and hosted-AI fair-use caps (docs/ONBOARDING_AND_MONETIZATION.md §2). */
export const BILLING = {
  CURRENCY: "usd",
  PRO_PRICE_CENTS: 2900,
  TOPUP_PRICE_CENTS: 1000,
  TOPUP_CREDITS: 50,
  ANON_FREE_SPECS: 1,
  FREE_MONTHLY_SPECS: 3,
  PRO_MONTHLY_SPECS: 100,
  FREE_PROJECT_LIMIT: 1,
  ANALYSES_PER_DAY: { anon: 6, free: 6, pro: 60 },
  ANON_IP_ACTIONS_PER_DAY: 10,
  GLOBAL_FREE_ACTIONS_PER_DAY: 30,
  GLOBAL_PRO_ACTIONS_PER_DAY: 60,
  WINDOW_MS: 24 * 60 * 60 * 1000,
  /** Free and anonymous hosted runs use Flash for both tiers to cap cost. */
  FREE_HOSTED_MODELS: { fast: "gemini-3-flash-preview", deep: "gemini-3-flash-preview" },
} as const;
export const STRIPE_API_BASE = "https://api.stripe.com/v1";
export const BILLING_ACCOUNT_DOC_ID = "account";
export const TRY_LIMITS = { MIN_FEEDBACK_CHARS: 40 } as const;
/** Client window events. */
export const OPEN_UPGRADE_EVENT = "signalspec:open-upgrade";
export const BILLING_CHANGED_EVENT = "signalspec:billing-changed";
