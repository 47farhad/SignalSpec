/**
 * SignalSpec — Frozen Shared Domain Contracts & API/SSE Types
 *
 * Pure, zero-runtime-dependency TypeScript module serving as the single source
 * of truth across Stages 0–5 (deterministic engine, GitHub/Repo indexing,
 * BYOK LLM pipelines, Firestore 1 MiB-safe documents, SSE streaming contracts,
 * and frontend Split Workspace / Evidence Drawer / Spec Compiler).
 *
 * Strictly browser- and server-safe: DO NOT import external packages here.
 */

// ============================================================================
// 1. Core Enums & String Unions
// ============================================================================

/** Source mode used to connect and index a repository (zero-clone contract). */
export type RepoSource = "public" | "oauth" | "local";

/** Workspace ownership boundary enforced on read/write APIs and Firestore. */
export type OwnerType = "github" | "anon" | "demo";

/** Deterministic prioritization lens selectable instantaneously on the client. */
export type StrategyLens =
  | "balanced"
  | "stop_churn"
  | "quick_wins"
  | "key_accounts";

/** Discrete customer signal severity/intent category extracted in Stage 1. */
export type SignalType =
  | "churn_risk"
  | "blocker"
  | "workflow_friction"
  | "feature_request";

/** Emotional/urgency posture detected in a customer signal quote. */
export type SignalSentiment =
  | "frustrated"
  | "blocked"
  | "churn_risk"
  | "neutral";

/** Account tier multiplier used in deterministic priority scoring. */
export type SignalSegment = "enterprise" | "default";

/** Relationship between a customer signal and current repository capabilities. */
export type CapabilityRelation =
  | "bug_in_existing_flow"
  | "missing_capability"
  | "user_misunderstanding";

/** Option tier label for Stage 4 feasible engineering solutions. */
export type SolutionOptionTier = "A" | "B" | "C";

/** Architectural archetype corresponding to a Stage 4 solution option. */
export type SolutionArchetype =
  | "tactical_patch"
  | "architectural_fix"
  | "config_ux_guardrail";

/** Binary selection for a pre-baked Stage 5 Decision Gate pill. */
export type DecisionChoice = "A" | "B";

/** Failure-mode severity rating for Stage 5 spec edge cases. */
export type RiskLevel = "low" | "medium" | "high";

/** Supported BYOK LLM providers (Vercel AI SDK adapters). */
export type LLMProviderId = "anthropic" | "google" | "openai" | "vertex";

/** Coarse architectural layer tag assigned to Stage 0 repository modules. */
export type ModuleLayer =
  | "frontend"
  | "backend"
  | "database"
  | "auth_billing"
  | "shared"
  | "infra";

/** Whether an effort score is provisional (Stage 3 E0) or verified (Stage 4 E1). */
export type EffortStage = "provisional" | "verified";

/** Kind of modification proposed for a file in a Stage 4 solution option. */
export type ImpactedFileChangeType = "modify" | "create" | "config";

/**
 * Canonical file identifier in a multi-repo project: `owner/repo:path/to/file`.
 * An unqualified path (`path/to/file`) refers to the project's primary repository
 * for backward compatibility with single-repo workspaces and the `dubinc/dub` demo.
 */
export type QualifiedRepoPath = string;

/** Result of parsing a potentially qualified multi-repo path. */
export interface ParsedRepoPath {
  /** Canonical `"owner/repo"` prefix, resolved primary repo, or null if unqualified with no primary given. */
  repoFullName: string | null;
  /** Normalized repository-relative POSIX file path. */
  path: string;
  /** True when the input carried an explicit `owner/repo:` prefix. */
  qualified: boolean;
}

// ============================================================================
// 2. Stage 0 — RepoGraph & 3-Tier Token-Budgeted Selector Types
// ============================================================================

/** Raw repository file payload loaded via GitHub GraphQL batch or local reader. */
export interface RepoFileContent {
  /** Repository-relative POSIX path (e.g. "src/lib/auth/rbac.ts"). */
  path: string;
  /** UTF-8 file text (possibly line-truncated per Stage 0 / Stage 4 caps). */
  content: string;
  /** Raw byte size of the loaded content. */
  byteSize: number;
  /** True when the file was truncated to fit line or byte ceilings. */
  truncated: boolean;
  /** Number of lines included in `content`. */
  lineCount: number;
}

/** Output of deterministic Stage 0 tier selection prior to fetching file bodies. */
export interface TierSelectionResult {
  /** Filtered, capped (<= 400) canonical list of repository-relative file paths. */
  canonicalManifest: string[];
  /** Tier 1 paths (~5k tokens): README, root manifest, CLAUDE.md / .cursorrules. */
  tier1Paths: string[];
  /** Tier 2 architecture anchors (~15k–20k tokens, max 10 files): schemas, auth, billing, routers. */
  tier2AnchorPaths: string[];
  /** Pre-flight heuristic token estimate for Stage 0 indexing input. */
  estimatedTokens: number;
}

/** High-level logical module discovered during Stage 0 repository indexing. */
export interface RepoModule {
  /** Stable kebab-case identifier (e.g. "workspace-invites", "auth-rbac"). */
  id: string;
  /** Human-readable module name. */
  name: string;
  /** Primary architectural layer for blast-radius classification. */
  layer: ModuleLayer;
  /** Repository-relative paths belonging to this module (subset of canonicalManifest). */
  paths: string[];
  /** Concise summary of what this module owns in the product. */
  responsibility: string;
  /** Optional notable exports, API routes, or entrypoints inside this module. */
  keyExportsOrRoutes?: string[];
}

/** Plain-English capability entry describing an existing feature area in the repo. */
export interface ProductCapabilityEntry {
  /** Product capability area name (e.g. "Workspace Invitations"). */
  area: string;
  /** Plain-English summary of what the codebase currently implements. */
  summary: string;
  /** Canonical repository paths backing this capability. */
  relatedPaths: string[];
}

/** Plain-English map of what the repository currently supports vs. does not support. */
export interface ProductCapabilityMap {
  /** High-level product description grounded strictly in repository evidence. */
  productSummary: string;
  /** Capabilities verified to exist in the indexed codebase. */
  currentCapabilities: ProductCapabilityEntry[];
  /** Explicit gaps or absent capabilities observable from the repository map. */
  explicitNonCapabilities: string[];
}

/** Structured architectural and capability model produced by Stage 0. */
export interface RepoGraph {
  /** Canonical "owner/repo" identifier. */
  repoFullName: string;
  /** Repository default branch name (e.g. "main"). */
  defaultBranch: string;
  /** Exact Git commit SHA indexed for cache invalidation and traceability. */
  commitSha: string;
  /** Pipeline version tag (e.g. "v1") included in snapshot cache keys. */
  indexerVersion: string;
  /** Approximate input token count consumed to build this RepoGraph. */
  tokenCount: number;
  /** Filtered canonical file manifest used as the Stage 4 path-verification ground truth. */
  canonicalManifest: string[];
  /** Tier 1 files loaded in Stage 0. */
  selectedTier1Paths: string[];
  /** Tier 2 architecture anchor files loaded in Stage 0. */
  selectedTier2Paths: string[];
  /** Discovered modules mapped to repo paths. */
  moduleMap: RepoModule[];
  /** Concise summary of database tables/models and data boundaries. */
  dataModelSummary: string;
  /** Key engineering constraints, conventions, or guardrails inferred from the repo. */
  architecturalGuardrails: string[];
  /** Grounded product capability inventory used for Stage 1/2 classification. */
  productCapabilityMap: ProductCapabilityMap;
}

// ============================================================================
// 3. Stage 1 — Feedback Ingestion, Scrubbing, Verification & Deduplication
// ============================================================================

/** Structured row parsed from CSV upload or structured feedback ingestion. */
export interface StructuredFeedbackRow {
  /** Raw feedback body text for a single entry. */
  text: string;
  /** Optional author or account identifier for deterministic deduplication. */
  authorId?: string | null;
  /** Optional account segment tag ("enterprise" | "default"). */
  segment?: SignalSegment;
  /** Optional source channel label (e.g. "Intercom", "GitHub Issue #412"). */
  sourceLabel?: string;
}

/** Deterministic mapping between a span in `scrubbedBuffer` and the raw input text. */
export interface ScrubbedOffsetSegment {
  /** Inclusive start UTF-16 code-unit offset inside `scrubbedBuffer`. */
  scrubbedStart: number;
  /** Exclusive end UTF-16 code-unit offset inside `scrubbedBuffer`. */
  scrubbedEnd: number;
  /** Inclusive start UTF-16 code-unit offset inside `rawInputTruncated`. */
  rawStart: number;
  /** Exclusive end UTF-16 code-unit offset inside `rawInputTruncated`. */
  rawEnd: number;
}

/** Output of Stage 1 deterministic pre-LLM scrubbing and secret redaction. */
export interface ScrubResult {
  /** Raw feedback text bounded by the 150 KB Firestore safety cap. */
  rawInputTruncated: string;
  /** Canonical noise-stripped, secret-redacted text passed to the Stage 1 extractor. */
  scrubbedBuffer: string;
  /** SHA-256 hex digest of `scrubbedBuffer` for deterministic caching. */
  scrubbedInputHash: string;
  /** Ordered offset segments mapping `scrubbedBuffer` spans back to `rawInputTruncated`. */
  offsetMap: ScrubbedOffsetSegment[];
  /** Count of credentials/secrets redacted prior to LLM transmission. */
  redactedSecretsCount: number;
  /** Count of low-signal noise lines (greetings, signatures, "+1", "bump") stripped. */
  strippedNoiseLinesCount: number;
}

/** Editable user overrides applied to an individual extracted SignalUnit. */
export type SignalUserOverrides = Partial<
  Pick<
    SignalUnit,
    "type" | "segment" | "capabilityRelation" | "mappedModules" | "excluded"
  >
>;

/** Discrete, verbatim-verified customer evidence unit extracted in Stage 1. */
export interface SignalUnit {
  /** Stable citation ID ("S-01" .. "S-N"). */
  id: string;
  /** Source feedback item ID under `workspaces/{id}/inbox/{itemId}` (absent on legacy/demo signals). */
  feedbackItemId?: string;
  /** Exact substring verified against `scrubbedBuffer`. */
  verbatimQuote: string;
  /** [start, end] offsets inside `scrubbedBuffer`, computed deterministically by verifier.ts. */
  sourceOffset: [number, number];
  /** Optional [start, end] offsets mapped back into `rawInputTruncated` via `offsetMap`. */
  rawOffset?: [number, number];
  /** Normalized author/account identifier when available, else null. */
  authorId: string | null;
  /** Account segment determining the scoring multiplier (enterprise = 1.5, default = 1.0). */
  segment: SignalSegment;
  /** Human-readable channel/source label (e.g. "GitHub Issue #412", "Intercom", "Discord"). */
  sourceLabel: string;
  /** Classified signal severity/intent category. */
  type: SignalType;
  /** Classified customer sentiment. */
  sentiment: SignalSentiment;
  /** Whether the signal reflects a bug, missing capability, or user misunderstanding. */
  capabilityRelation: CapabilityRelation;
  /** Candidate repository file paths or module paths linked to this signal. */
  mappedModules: string[];
  /** True only when `verifier.ts` matched `verbatimQuote` deterministically in `scrubbedBuffer`. */
  verified: boolean;
  /** Explanation recorded when a signal fails verification and is quarantined. */
  quarantineReason?: string;
  /** Primary signal ID if this signal was flagged as a near-duplicate during deduplication. */
  duplicateOfId?: string | null;
  /** When true, excluded by user override from deterministic cluster scoring. */
  excluded?: boolean;
  /** Human-in-the-loop overrides that take precedence over LLM-assigned tags. */
  userOverrides?: SignalUserOverrides;
  /** ISO-8601 UTC timestamp when this signal was extracted. */
  createdAt?: string;
}

/** Output of Stage 1 deterministic author and Jaccard text-similarity deduplication. */
export interface DeduplicationResult {
  /** Signals annotated with `duplicateOfId` where near-duplicates were detected. */
  signals: SignalUnit[];
  /** False when author metadata is absent and dedup relied on token-Jaccard similarity. */
  authorDedupVerified: boolean;
  /** Estimated number of unique affected accounts across active signals. */
  uniqueAccountCount: number;
  /** Number of duplicate signal pairs detected and collapsed. */
  dedupedPairsCount: number;
}

// ============================================================================
// 4. Stage 2 & 3 — Opportunity Clusters, Contradictions & Deterministic Scoring
// ============================================================================

/** Explicit opposing customer requirements isolated within a single cluster. */
export interface ClusterContradiction {
  /** Plain-English summary of the product/engineering tension. */
  summary: string;
  /** Short label for position A (e.g. "Self-Serve Instant Invites"). */
  sideALabel: string;
  /** Signal IDs supporting side A. */
  sideASignalIds: string[];
  /** Short label for position B (e.g. "Enterprise Admin-Gated RBAC"). */
  sideBLabel: string;
  /** Signal IDs supporting side B. */
  sideBSignalIds: string[];
}

/** Deterministic blast-radius / effort breakdown clamped to [1.0, 5.0]. */
export interface EffortBreakdown {
  /** Final clamped effort score in [1.0, 5.0]. */
  score: number;
  /** "provisional" (E0 from Stage 2 mappedModules) or "verified" (E1 from Stage 4 files). */
  stage: EffortStage;
  /** Count of unique modules/files used to compute the base effort bracket. */
  uniqueModuleCount: number;
  /** Base bracket score before architectural risk modifiers (1.0, 1.5, 2.0, or 2.5). */
  baseScore: number;
  /** True when paths intersect DB schemas/migrations (+1.5 modifier). */
  touchesSchemaOrDb: boolean;
  /** True when paths intersect auth, RBAC, billing, or middleware (+1.0 modifier). */
  touchesAuthOrBilling: boolean;
  /** True when paths span both frontend and backend surfaces (+0.5 modifier). */
  spansFrontendAndBackend: boolean;
}

/** Clustered product opportunity linked to customer signals and repo modules. */
export interface OpportunityCluster {
  /** Unique cluster identifier (e.g. "CL-01"). */
  id: string;
  /** URL/filename-safe kebab-case slug used for `.claude/specs/<slug>.md`. */
  slug: string;
  /** Concise opportunity title. */
  title: string;
  /** Grounded problem summary referencing customer evidence. */
  summary: string;
  /** Ordered list of member SignalUnit IDs. */
  signalIds: string[];
  /** Repository paths or module paths linked to this opportunity. */
  mappedModules: string[];
  /** Dominant capability classification across signals in this cluster. */
  dominantCapabilityRelation: CapabilityRelation;
  /** Explicit contradiction between customer groups, or null if aligned. */
  contradiction: ClusterContradiction | null;
  /** Optional cached Stage 3 provisional effort (E0). */
  provisionalEffort?: EffortBreakdown;
  /** Optional Stage 4 verified effort (E1) once solutions are generated. */
  verifiedEffort?: EffortBreakdown | null;
  /** Provenance list of cluster IDs merged into this cluster by user override. */
  mergedFromClusterIds?: string[];
  /** True when the user explicitly overrode `mappedModules` via `update_modules`. */
  manualModules?: boolean;
  /** True when the user explicitly provided the title (e.g. manual split). */
  manualTitle?: boolean;
  /** ISO-8601 UTC timestamp when this issue was created. */
  createdAt?: string;
  /** ISO-8601 UTC timestamp when this issue was last modified. */
  updatedAt?: string;
}

/** Pure deterministic ranking result produced by `scorer.ts` for a given lens. */
export interface ClusterScoreResult {
  /** Scored cluster ID. */
  clusterId: string;
  /** Strategy lens under which this score was computed. */
  lens: StrategyLens;
  /** Final priority score: weightedImpactSum / (effort.score ^ alpha_L). */
  priorityScore: number;
  /** Numerator sum of (w_type * w_segment) after author deduplication tie-breaking. */
  weightedImpactSum: number;
  /** Effective count of deduplicated accounts contributing to the score. */
  effectiveAccountCount: number;
  /** Deduplicated accounts counted once under their most severe type (fixed order, not lens-dependent). */
  accountsBySeverity: Record<SignalType, number>;
  /** Deduplicated accounts with any `enterprise` signal in the cluster. */
  enterpriseAccountCount: number;
  /** Effort breakdown (verified E1 when present, otherwise provisional E0). */
  effort: EffortBreakdown;
  /** 1-based rank among all scored clusters under this lens. */
  rank: number;
}

// ============================================================================
// 5. Stage 4 — Feasible Solution Options & Deterministic Path Verification
// ============================================================================

/** Concrete repository file referenced by a Stage 4 engineering solution option. */
export interface ImpactedFile {
  /** Canonical `"owner/repo"` identifier in multi-repo projects; absent means the project's primary repo. */
  repoFullName?: string;
  /** Repository-relative POSIX path verified against `canonicalManifest` (unless `isNewFile`). */
  path: string;
  /** True when this file is explicitly proposed as a `[NEW FILE]` to be created. */
  isNewFile: boolean;
  /** True if the path failed deterministic verification even after targeted repair. */
  unverified?: boolean;
  /** Original LLM-proposed path when deterministic normalization corrected it. */
  normalizedFrom?: string;
  /** Type of file operation required by this solution. */
  changeType: ImpactedFileChangeType;
  /** Concise description of the change inside this file. */
  changeSummary: string;
  /** Optional functions, classes, components, or exported symbols touched. */
  symbols?: string[];
}

/** Output of Stage 4 deterministic path validation against `canonicalManifest`. */
export interface PathVerificationResult {
  /** Files processed through deterministic verification (normalized or flagged). */
  verifiedFiles: ImpactedFile[];
  /** Invalid existing paths paired with top closest canonical manifest candidates for repair. */
  invalidPathsNeedingRepair: Array<{
    originalPath: string;
    candidates: string[];
    /** Canonical `"owner/repo"` identifier when verifying across multiple repositories. */
    repoFullName?: string;
  }>;
  /** True when every non-new file matched `canonicalManifest` without errors. */
  allVerified: boolean;
}

/** Structured trade-off lists for a Stage 4 solution option. */
export interface SolutionTradeoffs {
  pros: string[];
  cons: string[];
  risks: string[];
}

/** Concrete, codebase-grounded engineering solution path (Option A, B, or C). */
export interface SolutionOption {
  /** Option tier ("A" | "B" | "C"). */
  tier: SolutionOptionTier;
  /** Solution archetype ("tactical_patch" | "architectural_fix" | "config_ux_guardrail"). */
  archetype: SolutionArchetype;
  /** Short, concrete engineering title. */
  title: string;
  /** One-line positioning tagline (e.g. "Low Blast Radius / Fast Ship"). */
  tagline: string;
  /** Concrete architectural description grounded in read source files. */
  approachSummary: string;
  /** Detailed implementation notes and symbol-level constraints. */
  architectureNotes: string[];
  /** Verified repository files impacted or created by this option. */
  impactedFiles: ImpactedFile[];
  /** True when this option requires a database schema change or migration. */
  requiresMigration: boolean;
  /** True when this option modifies authentication, RBAC, or billing paths. */
  touchesAuthOrBilling: boolean;
  /** Signal IDs directly addressed by this option. */
  resolvedSignalIds: string[];
  /** Signal IDs intentionally deferred by this option. */
  deferredSignalIds: string[];
  /** Optional explanation of how this option resolves or scopes a cluster contradiction. */
  contradictionResolution?: string;
  /** Explicit engineering pros, cons, and risks. */
  tradeoffs: SolutionTradeoffs;
  /** Verified Stage 4 effort breakdown (E1) computed deterministically from `impactedFiles`. */
  verifiedEffort: EffortBreakdown;
}

// ============================================================================
// 6. Stage 5 — Interactive Spec Compiler, Decision Gates & Dual Handoff
// ============================================================================

/** Deterministic spec patch payload applied when a Decision Gate option is chosen. */
export interface DecisionGateOptionPatch {
  /** Short pill label displayed in the Decision Gate UI. */
  label: string;
  /** Explicit Non-Goal lines injected into the compiled spec when chosen. */
  nonGoalsToAdd: string[];
  /** Testable Given/When/Then acceptance criteria injected when chosen. */
  acceptanceCriteriaToAdd: string[];
  /** Concrete architectural/execution contract clause injected when chosen. */
  contractClause: string;
}

/** Pre-baked binary Decision Gate enabling zero-latency client-side spec patching. */
export interface DecisionGatePatch {
  /** Stable gate identifier (e.g. "DG-01"). */
  id: string;
  /** Binary product/engineering decision question to resolve before coding. */
  question: string;
  /** Optional concise context note explaining why the decision matters. */
  contextNote?: string;
  /** Optional signal IDs motivating this decision gate. */
  relatedSignalIds?: string[];
  /** Optional suggested default choice (never auto-locks unless selected by user). */
  defaultChoice?: DecisionChoice;
  /** Binary patch definitions for Option A and Option B. */
  options: {
    A: DecisionGateOptionPatch;
    B: DecisionGateOptionPatch;
  };
}

/** Failure mode or boundary condition documented in Section 4 of the compiled spec. */
export interface SpecEdgeCase {
  /** Triggering scenario or boundary condition. */
  scenario: string;
  /** Expected system behavior and recovery handling. */
  expectedHandling: string;
  /** Risk severity ("low" | "medium" | "high"). */
  riskLevel: RiskLevel;
  /** Optional signal IDs referencing evidence for this edge case. */
  relatedSignalIds?: string[];
}

/** Base spec scaffold generated alongside Stage 4 solutions and patched deterministically in Stage 5. */
export interface BaseSpecDraft {
  /** Problem statement containing inline `[S-04]` customer evidence citations. */
  problemStatement: string;
  /** In-scope bullet items keyed by selected SolutionOptionTier. */
  inScopeByTier: Partial<Record<SolutionOptionTier, string[]>>;
  /** Baseline Non-Goals present prior to Decision Gate patching. */
  baseNonGoals: string[];
  /** Structured edge cases and failure modes. */
  edgeCases: SpecEdgeCase[];
  /** Baseline Given/When/Then acceptance criteria present prior to patching. */
  baseAcceptanceCriteria: string[];
  /** Baseline execution constraints/guardrails for the coding agent or engineer. */
  baseExecutionContract: string[];
}

/** Granular 0–100% Agent Readiness score computed deterministically by `compiler.ts`. */
export interface AgentReadinessBreakdown {
  /** Total readiness percentage (0–100). */
  total: number;
  /** Points awarded for selecting a Solution Option (0 or 25). */
  optionSelectedScore: number;
  /** Points awarded when all impacted file paths are verified (0 or 20). */
  pathsVerifiedScore: number;
  /** Proportional points awarded for resolved Decision Gates (0–40; 40 if 0 gates). */
  decisionGatesScore: number;
  /** Points awarded when verified evidence citations and acceptance criteria exist (0–15). */
  evidenceAndCriteriaScore: number;
  /** Count of Decision Gates with an active A/B choice. */
  resolvedGatesCount: number;
  /** Total Decision Gates defined for this cluster. */
  totalGatesCount: number;
  /** Count of impacted files still flagged `unverified: true`. */
  unverifiedPathsCount: number;
}

/** Structured 5-section compiled specification with separated patched items for UI highlighting. */
export interface CompiledSpecSections {
  /** Section 1: Problem statement with inline `[S-XX]` evidence citations. */
  problemStatement: string;
  /** Section 2: Selected solution architecture narrative. */
  solutionArchitecture: string;
  /** Section 2: Verified impacted files & symbols for the selected option. */
  impactedFiles: ImpactedFile[];
  /** Section 3: Explicit in-scope deliverables. */
  inScope: string[];
  /** Section 3: Full merged Non-Goals list (base + patched). */
  nonGoals: string[];
  /** Section 3: Subset of Non-Goals newly injected by active Decision Gates. */
  patchedNonGoals: string[];
  /** Section 4: Edge cases and failure modes. */
  edgeCases: SpecEdgeCase[];
  /** Section 5: Full merged Given/When/Then acceptance criteria (base + patched). */
  acceptanceCriteria: string[];
  /** Section 5: Subset of acceptance criteria newly injected by active Decision Gates. */
  patchedAcceptanceCriteria: string[];
  /** Execution contract clauses (base + patched) governing agent/engineer execution. */
  executionContract: string[];
  /** Subset of execution contract clauses newly injected by active Decision Gates. */
  patchedContractClauses: string[];
}

/** Complete Stage 5 compiled specification & Dual Handoff output. */
export interface CompiledSpecOutput {
  /** Cluster ID this spec belongs to. */
  clusterId: string;
  /** Kebab-case slug used for `.claude/specs/<slug>.md`. */
  slug: string;
  /** Opportunity / spec title. */
  title: string;
  /** Currently selected Stage 4 option tier, or null if not yet selected. */
  selectedOptionTier: SolutionOptionTier | null;
  /** Active Decision Gate choices keyed by gate ID (e.g. `{ "DG-01": "A" }`). */
  activeGateChoices: Record<string, DecisionChoice>;
  /** Live Agent Readiness breakdown (0–100%). */
  readiness: AgentReadinessBreakdown;
  /** Structured sections rendered in the Interactive Spec Compiler UI. */
  sections: CompiledSpecSections;
  /** Full Markdown spec formatted for `.claude/specs/<slug>.md` and coding agents. */
  agentSpecMarkdown: string;
  /** Crisp Engineering Handoff Packet Markdown formatted for human engineers / issues. */
  engineerHandoffMarkdown: string;
  /** Ready-to-run local coding agent CLI command referencing `.claude/specs/<slug>.md`. */
  cliCommand: string;
  /** Optional pre-filled GitHub Issue creation URL for human handoff. */
  githubIssueUrl?: string;
}

// ============================================================================
// 7. Firestore Document Shapes (Section 10 — 1 MiB Safe)
// ============================================================================

/**
 * Cached Stage 0 repository snapshot stored at:
 * - `publicRepoSnapshots/{repoKey_sha_indexerVersion}` (public repos)
 * - `users/{githubUserId}/repoSnapshots/{repoKey_sha_indexerVersion}` (private repos)
 */
export interface RepoSnapshotDoc {
  repoFullName: string;
  commitSha: string;
  indexerVersion: string;
  canonicalManifest: string[];
  repoGraph: RepoGraph;
  tokenCount: number;
  /** ISO-8601 UTC timestamp. */
  createdAt: string;
}

/** Repository reference attached to a multi-repo project (`WorkspaceDoc.repos`). */
export interface ProjectRepoRef {
  /** Canonical `"owner/repo"` identifier. */
  repoFullName: string;
  /** Source mode used to connect and index this repository. */
  repoSource: RepoSource;
  /** Full Firestore document path pointing to the indexed RepoSnapshotDoc, or null if unindexed. */
  repoSnapshotPath: string | null;
  /** Optional repository default branch name (e.g. "main"). */
  defaultBranch?: string;
  /** ISO-8601 UTC timestamp when this repository was attached to the project. */
  addedAt: string;
}

/**
 * Top-level project / workspace metadata document stored at `workspaces/{workspaceId}`.
 *
 * A project IS a workspace document so existing `runs`, `solutionSets`, and
 * `compiledSpecs` subcollections are reused unchanged. `repoSource`, `repoFullName`,
 * and `repoSnapshotPath` mirror `repos[0]` (the primary repo) for backward compatibility.
 */
export interface WorkspaceDoc {
  id: string;
  ownerType: OwnerType;
  ownerId: string;
  /** Human-readable project name (defaults to `repoFullName` for legacy single-repo docs). */
  name: string;
  /** Ordered repositories attached to this project (index 0 is primary; capped at `PROJECT_LIMITS.MAX_REPOS_PER_PROJECT`). */
  repos: ProjectRepoRef[];
  /** Primary repository source mode (mirrors `repos[0].repoSource` for backward compatibility). */
  repoSource: RepoSource;
  /** Primary repository `"owner/repo"` (mirrors `repos[0].repoFullName`; empty string when 0 repos are attached). */
  repoFullName: string;
  /** Full Firestore document path pointing to the primary indexed RepoSnapshotDoc, or null if unindexed. */
  repoSnapshotPath: string | null;
  activeLens: StrategyLens;
  /** Latest Stage 1–2 run document ID under `workspaces/{workspaceId}/runs`. */
  latestRunId?: string | null;
  /** Monotonic sequence counter for stable signal IDs (`S-01`, `S-02`, ...). */
  nextSignalSeq?: number;
  /** Monotonic sequence counter for stable issue IDs (`CL-01`, `CL-02`, ...). */
  nextIssueSeq?: number;
  /** Equality-indexed flag for querying workspaces with pending feedback items. */
  hasPendingFeedback?: boolean;
  /** ISO-8601 timestamp of the oldest pending feedback item (null when none pending). */
  oldestPendingAt?: string | null;
  /** Per-project background processing status summary. */
  background?: WorkspaceBackgroundStatus;
  /** ISO-8601 marker stamped once a legacy `latestRun` has been lazily migrated. */
  migratedToIncrementalAt?: string | null;
  /** ISO-8601 expiry for anonymous Path B workspaces (24h lazy TTL), or null for persistent/demo. */
  expiresAt: string | null;
  /** ISO-8601 UTC timestamp. */
  createdAt: string;
  /** ISO-8601 UTC timestamp. */
  updatedAt: string;
}

/** Alias emphasizing that a multi-repo project is stored directly as a `WorkspaceDoc`. */
export type ProjectDoc = WorkspaceDoc;

/**
 * Stage 1–2 feedback ingestion and clustering run stored at:
 * `workspaces/{workspaceId}/runs/{runId}`
 *
 * Raw and scrubbed text fields are capped at 150 KB each to stay well below Firestore's 1 MiB limit.
 */
export interface SignalRunDoc {
  id: string;
  scrubbedInputHash: string;
  extractorVersion: string;
  /** SHA-256 fingerprint of the indexed repository snapshot set used for this run (cache validation). */
  repoContextFingerprint?: string;
  rawInputTruncated: string;
  /** UTF-16 code-unit lengths of each feedback item in `rawInputTruncated` (joined by `"\n\n"`), oldest-first. */
  corpusItemLengths?: number[];
  scrubbedBuffer: string;
  offsetMap: ScrubbedOffsetSegment[];
  authorDedupVerified: boolean;
  signalUnits: SignalUnit[];
  clusters: OpportunityCluster[];
  /** Number of oldest feedback items dropped to stay within the 150 KB rolling cap. */
  droppedItemsCount?: number;
  /** Total UTF-8 bytes of the oldest feedback items dropped during this run. */
  droppedBytes?: number;
  /** ISO-8601 UTC timestamp. */
  createdAt: string;
}

/**
 * Stage 4 on-demand solution set cached at:
 * `workspaces/{workspaceId}/solutionSets/{clusterFingerprint}`
 */
export interface SolutionSetDoc {
  clusterId: string;
  /** SHA-256 fingerprint of repoSnapshotPath + sorted(signalIds) + mappedModules + solverVersion. */
  clusterFingerprint: string;
  repoSnapshotPath: string;
  options: SolutionOption[];
  decisionGates: DecisionGatePatch[];
  baseSpecDraft: BaseSpecDraft;
  /** ISO-8601 UTC timestamp. */
  createdAt: string;
}

/**
 * Persisted Stage 5 compiled spec state stored at:
 * `workspaces/{workspaceId}/compiledSpecs/{clusterId}`
 */
export interface CompiledSpecDoc {
  clusterId: string;
  selectedOptionTier: SolutionOptionTier | null;
  activeGateChoices: Record<string, DecisionChoice>;
  readinessScore: number;
  markdownSnapshot: string;
  /** ISO-8601 UTC timestamp. */
  updatedAt: string;
}

/**
 * Rate-limit counter document stored at `rateLimits/{bucketKey}` for fallback Gemini protection.
 */
export interface RateLimitDoc {
  count: number;
  /** ISO-8601 UTC timestamp marking the start of the active rate-limit window. */
  windowStart: string;
}

// ============================================================================
// 8. API Payloads, Auth/BYOK, Overrides & SSE Event Union (Sections 8, 9, 11)
// ============================================================================

/** Client-only BYOK settings held exclusively in browser `sessionStorage`. */
export interface BYOKClientSettings {
  provider: LLMProviderId;
  apiKey: string;
  modelFast?: string;
  modelDeep?: string;
  demoPasscode?: string;
}

/** Decrypted payload stored inside the AES-256-GCM encrypted GitHub OAuth session cookie. */
export interface GitHubSessionPayload {
  githubUserId: string;
  githubLogin: string;
  avatarUrl?: string;
  /** Opaque GitHub App User-to-Server access token (unbounded string, never logged). */
  accessToken: string;
  /** Optional opaque GitHub App refresh token for automatic 401 refresh. */
  refreshToken?: string;
  /** Unix epoch milliseconds when the user access token expires. */
  tokenExpiresAt?: number;
  /** Per-session random bearer token used solely for dev-only Local Agent Bridge auth. */
  localBridgeToken?: string;
  /** Unix epoch milliseconds when this session cookie was issued. */
  issuedAt: number;
}

/** Decrypted payload stored inside the AES-256-GCM encrypted anonymous Path B cookie. */
export interface AnonSessionPayload {
  anonSessionId: string;
  /** Per-session random bearer token used solely for dev-only Local Agent Bridge auth. */
  localBridgeToken?: string;
  /** Unix epoch milliseconds when issued. */
  issuedAt: number;
  /** Unix epoch milliseconds when this anonymous session expires (24h TTL). */
  expiresAt: number;
}

/** Response returned by `GET /api/auth/me`. */
export interface AuthMeResponse {
  authenticated: boolean;
  githubUser?: {
    id: string;
    login: string;
    avatarUrl?: string;
  };
  anonSessionId?: string;
  /** True only when the dev-only Local Agent Bridge is explicitly enabled on the server. */
  localBridgeEnabled: boolean;
  /** Per-session random bearer token exposed only when `localBridgeEnabled` is true. */
  localBridgeToken?: string;
  /** True when both GitHub App OAuth credentials (`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`) are configured. */
  githubOAuthConfigured: boolean;
}

/** Summary entry returned by `GET /api/repos/private-list` for the Private Repo Picker modal. */
export interface PrivateRepoSummary {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  description: string | null;
  /** ISO-8601 UTC timestamp of last repository push/update. */
  updatedAt: string;
}

/** Enriched GitHub repository metadata returned by paginated listing and used for repo suggestions. */
export interface AccessibleRepo extends PrivateRepoSummary {
  /** Repository owner login (user or organization). */
  owner: string;
  /** Primary repository language, or null if undetected. */
  language: string | null;
  /** GitHub repository topics. */
  topics: string[];
  /** ISO-8601 UTC timestamp of last push, or null if unavailable. */
  pushedAt: string | null;
  /** True when the repository is a fork. */
  fork: boolean;
  /** True when the repository is archived on GitHub. */
  archived: boolean;
}

/** Single deterministically ranked repository suggestion returned by `GET /api/repos/suggestions`. */
export interface RepoSuggestion {
  repo: AccessibleRepo;
  /** Deterministic relevance score (>= 0, higher is more relevant). */
  score: number;
  /** Short human-readable explanation of why this repository was suggested. */
  reason: string;
}

/** Response returned by `GET /api/repos/suggestions`. */
export interface RepoSuggestionsResponse {
  suggestions: RepoSuggestion[];
  /** Total accessible candidate repositories evaluated (after excluding already-attached repos). */
  totalCandidates: number;
}

/** Discriminated union of human-in-the-loop cluster mutations persisted via PATCH overrides. */
export type ClusterMutationAction =
  | {
      action: "merge";
      /** Cluster to be absorbed into `targetClusterId`. */
      sourceClusterId: string;
      /** Destination cluster that keeps combined signals and modules. */
      targetClusterId: string;
    }
  | {
      action: "split";
      /** Existing cluster to remove `signalIds` from. */
      sourceClusterId: string;
      /** One or more signal IDs moved out of `sourceClusterId`. */
      signalIds: string[];
      /** Existing destination cluster ID, or omit to spawn a new cluster. */
      targetClusterId?: string;
      /** Optional title when spawning a new cluster from split signals. */
      newClusterTitle?: string;
      /** Optional summary when spawning a new cluster from split signals. */
      newClusterSummary?: string;
    }
  | {
      action: "update_modules";
      /** Target cluster whose `mappedModules` are overridden. */
      clusterId: string;
      /** Replacement list of canonical module/file paths (immediately recomputes E0). */
      mappedModules: string[];
    };

/** Per-cluster Stage 5 selection patch stored via `PATCH /api/workspaces/[id]/overrides`. */
export interface SpecSelectionPatch {
  selectedOptionTier?: SolutionOptionTier | null;
  activeGateChoices?: Record<string, DecisionChoice>;
}

/** Request body accepted by `PATCH /api/workspaces/[id]/overrides`. */
export interface WorkspaceOverridesPatchRequest {
  activeLens?: StrategyLens;
  signalOverrides?: Record<string, SignalUserOverrides>;
  clusterMutations?: ClusterMutationAction[];
  specSelections?: Record<string, SpecSelectionPatch>;
}

/**
 * Full hydrated project / workspace bundle returned by `GET /api/workspaces/[id]`
 * and matched identically by the Path A `demoDubWorkspace` fixture.
 */
export interface HydratedWorkspacePayload {
  workspace: WorkspaceDoc;
  /** Primary repository graph (backward compatibility; matches `repoGraphsByRepo[workspace.repoFullName]` when indexed). */
  repoGraph: RepoGraph | null;
  /** Per-repository graphs keyed by canonical `"owner/repo"` for all indexed repos in the project. */
  repoGraphsByRepo: Record<string, RepoGraph>;
  latestRun: SignalRunDoc | null;
  /** UTF-8 byte length of the project's current rolling feedback corpus (latest run, 0 if none). */
  feedbackBytesUsed: number;
  solutionSetsByClusterId: Record<string, SolutionSetDoc>;
  compiledSpecsByClusterId: Record<string, CompiledSpecDoc>;
  /** Server-tracked background processing state for this project. */
  background: WorkspaceBackgroundStatus;
  /** Count of feedback items waiting to be processed (`status === "pending"`). */
  pendingCount: number;
  /** Count of non-dropped stored feedback items retained in this project. */
  storedCount: number;
  /** Retention window in days (`FEEDBACK_RETENTION_DAYS`). */
  retentionDays: number;
  /** Changes processed since the signed-in user's `lastVisitAt`, or null on first visit / no changes. */
  sinceLastVisit: SinceLastVisitSummary | null;
}

/** Repository descriptor accepted when creating a project or attaching a repository. */
export interface ProjectRepoInput {
  repoSource: RepoSource;
  /** Canonical `"owner/repo"` identifier (required for `oauth`; optional for `public` when `repoUrl` is set). */
  repoFullName?: string;
  /** Full GitHub HTTPS URL for `public` repos (validated against `GITHUB_PUBLIC_REPO_REGEX`). */
  repoUrl?: string;
  /** Optional default branch hint (e.g. "main"). */
  defaultBranch?: string;
}

/** Request payload for `POST /api/projects`. */
export interface CreateProjectRequest {
  name: string;
  repos?: ProjectRepoInput[];
  activeLens?: StrategyLens;
}

/** Request payload for `PATCH /api/projects/[id]`. */
export interface UpdateProjectRequest {
  name: string;
}

/** Request payload for `POST /api/projects/[id]/repos`. */
export type AddProjectRepoRequest = ProjectRepoInput;

/** Request payload for `DELETE /api/projects/[id]/repos`. */
export interface RemoveProjectRepoRequest {
  repoFullName: string;
}

/** Project item returned by `GET /api/projects`, optionally annotated with the caller's `lastVisitAt`. */
export type ProjectListItem = ProjectDoc & { lastVisitAt?: string };

/** Response returned by `GET /api/projects`. */
export interface ListProjectsResponse {
  projects: ProjectListItem[];
}

/** Response returned by `POST /api/projects`, `GET/PATCH /api/projects/[id]`, and `POST/DELETE /api/projects/[id]/repos`. */
export interface ProjectResponse {
  project: ProjectDoc;
}

/** Response returned by `DELETE /api/projects/[id]`. */
export interface DeleteProjectResponse {
  deleted: true;
  id: string;
}

/** Request payload for `POST /api/workspaces`. */
export interface CreateWorkspaceRequest {
  repoSource: RepoSource;
  repoFullName: string;
  repoUrl?: string;
  activeLens?: StrategyLens;
}

/**
 * Request payload for `POST /api/repos/index` (Stage 0 SSE).
 *
 * Indexes a single repository and attaches its snapshot to the specified project/workspace
 * (matching `repoFullName` inside `workspace.repos` when targeting a multi-repo project).
 */
export interface IndexRepoRequest {
  /** Existing project/workspace ID to attach the snapshot to (optional when creating on the fly). */
  workspaceId?: string;
  /** Alias for `workspaceId` when indexing one repository of a multi-repo project. */
  projectId?: string;
  repoSource: RepoSource;
  /** Full GitHub HTTPS URL for `public` repos (validated against `GITHUB_PUBLIC_REPO_REGEX`). */
  repoUrl?: string;
  /** Canonical `"owner/repo"` identifier of the target repo (required for `oauth` or multi-repo projects). */
  repoFullName?: string;
  /** Optional explicit branch override; defaults to repository default branch. */
  branch?: string;
  /** Bypass snapshot cache and force re-indexing when true. */
  forceRefresh?: boolean;
}

/**
 * Request payload for `POST /api/signals/run` (Stages 1–2 SSE).
 *
 * Operates across all indexed repositories attached to the project (`workspaceId`),
 * using qualified paths (`owner/repo:path/to/file`) for multi-repo attribution.
 */
export interface RunSignalsRequest {
  /** Project / workspace ID whose indexed repositories provide analysis context. */
  workspaceId: string;
  /** Raw pasted feedback buffer (mutually optional with `rows`; max 150 KB). */
  rawText?: string;
  /** Structured rows parsed from CSV upload. */
  rows?: StructuredFeedbackRow[];
  /** Optional default source channel label applied to rows missing a label. */
  sourceLabel?: string;
  /** Bypass run cache and force re-extraction when true. */
  forceRefresh?: boolean;
}

/**
 * Request payload for `POST /api/clusters/[id]/solve` (Stages 4–5 SSE).
 *
 * Operates across all indexed repositories attached to the project (`workspaceId`),
 * resolving qualified paths (`owner/repo:path/to/file`) against per-repo manifests.
 */
export interface SolveClusterRequest {
  /** Project / workspace ID containing the cluster and its indexed repositories. */
  workspaceId: string;
  /** Optional cluster ID echo (primary source is the `[id]` route segment). */
  clusterId?: string;
  /** Bypass cached solutionSet and force fresh Stage 4 generation when true. */
  forceRefresh?: boolean;
}

/** Request payload for dev-only `POST /api/local-bridge/launch`. */
export interface LocalBridgeLaunchRequest {
  workspaceId: string;
  clusterId: string;
  /** Kebab-case slug written strictly to `<TARGET_REPO_DIR>/.claude/specs/<slug>.md`. */
  slug: string;
  /** Compiled agent specification Markdown content to write. */
  specMarkdown: string;
  /** Optional explicit local target directory (must match server allowlist `TARGET_REPO_DIR`). */
  targetRepoDir?: string;
  /** When true, writes the spec file and validates guardrails without spawning the CLI. */
  dryRun?: boolean;
}

/** Response payload for dev-only `POST /api/local-bridge/launch`. */
export interface LocalBridgeLaunchResponse {
  launched: boolean;
  specFilePath: string;
  cliCommand: string;
  pid?: number;
  message: string;
}

/** Response returned by `GET /api/healthz`. */
export interface HealthzResponse {
  status: "ok";
  /** ISO-8601 UTC timestamp. */
  timestamp: string;
}

/** Typed Server-Sent Event union emitted by Stage 0, Stage 1–2, and Stage 4–5 routes. */
export type SSEEvent =
  | {
      event: "progress";
      data: { stage: string; step: string; detail: string; percent: number };
    }
  | {
      event: "stage_complete";
      data: { stage: string; payload: unknown; cacheHit: boolean };
    }
  | {
      event: "error";
      data: { code: string; message: string; retryable: boolean };
    }
  | {
      event: "complete";
      data: { workspaceId: string; summary: Record<string, unknown> };
    };

// ============================================================================
// 9. Configuration Helper Types (Consumed by `src/lib/constants.ts`)
// ============================================================================

/** Strategy Lens mathematical and UI configuration entry. */
export interface StrategyLensConfig {
  readonly id: StrategyLens;
  readonly label: string;
  readonly description: string;
  /** Effort exponent alpha_L in Priority = Impact / E^alpha_L. */
  readonly effortExponent: number;
  /** Signal type severity weights under this Strategy Lens. */
  readonly typeWeights: Readonly<Record<SignalType, number>>;
  /** Optional per-lens account segment multipliers (falls back to global `SEGMENT_WEIGHTS`). */
  readonly segmentWeights?: Readonly<Record<SignalSegment, number>>;
}

/** Default fast/deep model tier configuration for a supported BYOK provider. */
export interface ProviderModelConfig {
  readonly provider: LLMProviderId;
  readonly label: string;
  /** Fast, low-latency model used for Stage 1 extraction and repair loops. */
  readonly fast: string;
  /** Deeper reasoning model used for Stage 0 indexing, Stage 2 clustering, and Stage 4 solutions. */
  readonly deep: string;
}

/** Deterministic base-effort bracket keyed by unique module/file count. */
export interface EffortBaseBracket {
  readonly minModules: number;
  readonly maxModules: number;
  readonly score: number;
}

/** Deterministic pre-LLM secret redaction rule. */
export interface SecretRedactionRule {
  readonly name: string;
  /** Global regex (`g` flag) intended for `String.prototype.replace` / `match`. */
  readonly pattern: RegExp;
  readonly replacement: string;
}

// ============================================================================
// 10. Sandbox Connected Sources & Workspace Inbox
// ============================================================================

/** Supported external customer-feedback channels (GitHub Issues intentionally excluded). */
export type FeedbackSourceProvider = "intercom" | "slack" | "zendesk" | "discord";

/** Descriptor for a selectable feedback source channel shown in the Sources tab. */
export interface FeedbackSourceChannel {
  id: string;
  provider: FeedbackSourceProvider;
  channelName: string;
  description: string;
  mode: "sandbox";
  itemCount: number;
  enterpriseCount: number;
}

/** Normalized customer feedback item persisted under `workspaces/{id}/inbox/{itemId}`. */
export interface InboxFeedbackItem {
  id: string;
  workspaceId: string;
  provider: FeedbackSourceProvider;
  externalId: string;
  channelName: string;
  text: string;
  authorId: string | null;
  segment: SignalSegment;
  sourceLabel: string;
  receivedAt: string;
  consumedByRunId: string | null;
  status?: FeedbackItemStatus;
  processedAt?: string | null;
  scrubbedText?: string;
}

/** Incoming webhook payload for `POST /api/webhooks/feedback/[workspaceId]`. */
export interface WebhookIngestRequest {
  provider: FeedbackSourceProvider;
  externalId?: string;
  channelName?: string;
  text: string;
  authorId?: string | null;
  segment?: SignalSegment;
}

/** Request payload for `POST /api/sources/sync`. */
export interface SourceSyncRequest {
  workspaceId: string;
  sourceIds: string[];
}

/** Response returned by `POST /api/sources/sync`. */
export interface SourceSyncResponse {
  syncedCount: number;
  skippedDuplicates: number;
  items: InboxFeedbackItem[];
  rows: StructuredFeedbackRow[];
}

/** Response returned by `GET /api/workspaces/[id]/inbox`. */
export interface WorkspaceInboxResponse {
  items: InboxFeedbackItem[];
  unreadCount: number;
  webhookToken: string | null;
}

// ============================================================================
// Account Model Credentials & Background Ingestion (MASTER_PLAN §8, §10)
// ============================================================================

/** Providers whose BYOK key may be saved to an account (Vertex uses the server's ADC instead). */
export type SavedLLMProviderId = Exclude<LLMProviderId, "vertex">;

/**
 * Firestore doc `users/{githubUserId}/llmCredentials/default`. The API key is stored only as
 * AES-256-GCM `ciphertext` (HKDF-derived key, AAD bound to user + provider), never in plaintext.
 */
export interface LLMCredentialDoc {
  provider: SavedLLMProviderId;
  ciphertext: string;
  keyLast4: string;
  modelFast?: string;
  modelDeep?: string;
  /** ISO-8601 UTC timestamps. */
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  /** Redacted reason the last background use failed (e.g. provider rejected the key). */
  lastError?: string;
  /** ISO-8601 UTC timestamp when `lastError` was recorded. */
  rejectedAt?: string;
}

/** Safe credential metadata returned to the owner (no ciphertext, no plaintext). */
export type LLMCredentialMetadata = Omit<LLMCredentialDoc, "ciphertext">;

/** Response for `GET|PUT|DELETE /api/account/llm-key`. */
export interface AccountLLMKeyResponse {
  credential: LLMCredentialMetadata | null;
}

/** Request body for `PUT /api/account/llm-key`. */
export interface SaveAccountLLMKeyRequest {
  provider: SavedLLMProviderId;
  apiKey: string;
  models?: { fast?: string; deep?: string };
}

/** Firestore doc `workspaces/{workspaceId}/ingestState/lease`: overlap lock + daily run cap. */
export interface IngestLeaseDoc {
  holder: string;
  /** Unix epoch ms; the lease is free once this passes. */
  expiresAt: number;
  /** UTC `YYYY-MM-DD` of the `runsToday` window. */
  day: string;
  runsToday: number;
}

// ============================================================================
// Incremental Feedback Ingestion, Status & Since-Last-Visit (MASTER_PLAN §6, §10, §11)
// ============================================================================

/** Provider origin of a stored feedback item (external connectors + manual paste/CSV). */
export type FeedbackItemProvider = FeedbackSourceProvider | "manual" | "csv";

/** Processing lifecycle status of a stored feedback item. */
export type FeedbackItemStatus = "pending" | "processed" | "quarantined" | "dropped";

/**
 * Stored feedback item persisted under `workspaces/{id}/inbox/{itemId}`
 * (evolved from `InboxFeedbackItem` to hold all external and manual feedback).
 */
export interface FeedbackItemDoc {
  id: string;
  workspaceId: string;
  provider: FeedbackItemProvider;
  externalId: string;
  channelName: string;
  /** Secret-redacted raw feedback text. */
  text: string;
  /** Noise-stripped, secret-redacted text verified against extracted signal quotes. */
  scrubbedText: string;
  /** Offset mapping from `scrubbedText` back to `text`. */
  offsetMap?: ScrubbedOffsetSegment[];
  authorId: string | null;
  segment: SignalSegment;
  sourceLabel: string;
  receivedAt: string;
  status: FeedbackItemStatus;
  processedAt: string | null;
  /** Full SHA-256 hex digest of the dedupe key (`provider:externalId` or `manual:<content>`). */
  dedupeKey: string;
  /** Backward-compatible link to the batch/run ID that processed this item; null while pending. */
  consumedByRunId: string | null;
  /** Redacted failure reason when quarantined. */
  failureReason?: string | null;
}

/** High-level background processing state displayed per project. */
export type BackgroundProcessingState =
  | "idle"
  | "processing"
  | "rebuilding"
  | "paused"
  | "retrying";

/** Normalized error code surfaced in project background status. */
export type BackgroundErrorCode =
  | "KEY_INVALID"
  | "RATE_LIMITED"
  | "PROVIDER_ERROR";

/** Last redacted error recorded on a project's background status. */
export interface BackgroundProcessingError {
  code: BackgroundErrorCode;
  message: string;
  at: string;
}

/**
 * Per-project background status stored on `workspaces/{id}.background`.
 * `processingMode` and `nextRunAt` are computed by the integrator/API layer from
 * account credentials and `BACKGROUND_PROCESS_INTERVAL_MIN`.
 */
export interface WorkspaceBackgroundStatus {
  state: BackgroundProcessingState;
  pendingCount: number;
  lastProcessedAt: string | null;
  lastProcessedCount: number;
  failedItemCount: number;
  startedAt?: string | null;
  retryAt?: string | null;
  /** Percentage completion on a 0–100 scale while `state === "rebuilding"`, or null otherwise. */
  rebuildProgress?: number | null;
  lastError?: BackgroundProcessingError | null;
  processingMode?: "saved_key" | "hosted" | "none";
  nextRunAt?: string | null;
  /** ISO-8601 timestamp before which the background tick skips this workspace, or null. */
  nextEligibleAt?: string | null;
  /** Reason the background tick last skipped and backed off this workspace, or null. */
  skipReason?: "no_model" | "repo_not_indexed" | "plan_required" | null;
}

/**
 * Persistent manual cluster merge/split constraints stored at
 * `workspaces/{id}/ingestState/constraints` and enforced during rebuild.
 */
export interface ClusterConstraintsDoc {
  /** Signal IDs that must remain in the same issue (from manual merges / move-splits). */
  mustLinkGroups: string[][];
  /** Unordered pairs `[sigA, sigB]` that must stay in separate issues (from manual splits). */
  cannotLinkPairs: Array<[string, string]>;
  updatedAt: string;
}

/** Per-user per-project visit watermark at `users/{uid}/projectVisits/{projectId}`. */
export interface ProjectVisitDoc {
  projectId: string;
  /** Baseline timestamp used to compute `sinceLastVisit`. */
  lastVisitAt: string;
  /** Most recent open timestamp used to apply the 30-min grace window. */
  lastOpenedAt: string;
  /** Balanced-lens ranks (`clusterId -> 1-based rank`) recorded at `lastVisitAt`. */
  ranksAtLastVisit?: Record<string, number>;
  /**
   * Frozen baseline of the summary shown on the last fresh open. `sinceLastVisit` is computed from it
   * (instead of `lastVisitAt`) until dismiss or the next fresh open after the grace window.
   */
  summarySince?: string;
  summaryRanks?: Record<string, number>;
  updatedAt: string;
}

/** Compact per-batch change entry at `workspaces/{id}/ingestChangelog/{entryId}`. */
export interface IngestChangeLogDoc {
  id: string;
  at: string;
  kind: "batch" | "rebuild";
  newSignals: number;
  newIssueIds: string[];
  grownByIssueId: Record<string, number>;
  ranksBefore: Record<string, number>;
  ranksAfter: Record<string, number>;
}

/** Summary of changes processed since a user's `lastVisitAt`. */
export interface SinceLastVisitSummary {
  since: string;
  newSignals: number;
  newIssueIds: string[];
  movedIssues: Array<{ id: string; fromRank: number; toRank: number }>;
  grownIssues: Array<{ id: string; addedSignals: number }>;
}

/** Request payload for `POST /api/projects/[id]/feedback` (store-only, no LLM). */
export interface StoreFeedbackRequest {
  rawText?: string;
  rows?: StructuredFeedbackRow[];
  sourceLabel?: string;
}

/** Response returned by `POST /api/projects/[id]/feedback`. */
export interface StoreFeedbackResponse {
  added: number;
  duplicates: number;
  pendingCount: number;
}

/** Request payload for `POST /api/projects/[id]/visit`. */
export interface RecordVisitRequest {
  /** When true (explicit dismiss), advances `lastVisitAt` immediately regardless of grace window. */
  dismiss?: boolean;
}

/** Response returned by `POST /api/projects/[id]/visit`. */
export interface RecordVisitResponse {
  lastVisitAt: string;
  advanced: boolean;
  sinceLastVisit: SinceLastVisitSummary | null;
}

// ---------------------------------------------------------------------------
// Billing, credits & onboarding (docs/ONBOARDING_AND_MONETIZATION.md §8.1)
// ---------------------------------------------------------------------------

export type BillingPlan = "anon" | "free" | "pro";
export type PlanFeature = "private_repos" | "projects" | "background" | "handoff" | "topup";
export type HostedAIKind = "analysis" | "spec";
export type CheckoutKind = "pro" | "topup";

/** `users/{githubUserId}/billing/account`. No card data, ever. */
export interface BillingAccountDoc {
  plan: "free" | "pro";
  /** Specs used in the current period against the plan allowance. */
  periodCreditsUsed: number;
  /** Unix ms. Free: start of next UTC month. Pro: end of the paid month (extended lazily). */
  periodEndsAt: number;
  /** Purchased top-up specs; consumed after the allowance; never expire. */
  topUpCredits: number;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  updatedAt: string;
}
/** `anonUsage/{anonSessionId}` */
export interface AnonUsageDoc { specsUsed: number; claimedBy: string | null; createdAt: string }
/** `users/{githubUserId}/checkoutSessions/{stripeSessionId}`: fulfilment idempotency marker. */
export interface CheckoutFulfillmentDoc { kind: CheckoutKind; fulfilledAt: string }

export interface BillingCredits { allowance: number; used: number; topUp: number; remaining: number }
/** `GET /api/billing/status` */
export interface BillingStatus {
  plan: BillingPlan;
  signedIn: boolean;
  credits: BillingCredits;
  /** Unix ms when the allowance resets; null for anonymous. */
  periodEndsAt: number | null;
  stripeConfigured: boolean;
  /** A Stripe customer exists, so the portal link can be shown. */
  hasBillingAccount: boolean;
}
export interface CreateCheckoutRequest { kind: CheckoutKind; resume?: string }
export interface CreateCheckoutResponse { url: string }
export interface ConfirmCheckoutRequest { sessionId: string }
export interface ConfirmCheckoutResponse { fulfilled: CheckoutKind; status: BillingStatus }
export interface PortalSessionResponse { url: string }
/** 402 body for credit / plan gates. */
export interface PaymentRequiredBody {
  error: string;
  code: "CREDITS_EXHAUSTED" | "PRO_REQUIRED";
  plan?: BillingPlan;
  feature?: PlanFeature;
}
/** `POST /api/try`: exactly one of `rawText` / `fromProjectId`; `fromProjectId` requires `repoUrl`. */
export interface TryRequest { rawText?: string; repoUrl?: string; fromProjectId?: string }
export interface TryResponse { projectId: string; repo: ProjectRepoRef | null; pendingCount: number }
/** `detail` of `OPEN_UPGRADE_EVENT`. `resume` is a safe relative path. */
export interface UpgradeRequestDetail {
  variant: "credits" | "feature";
  feature?: PlanFeature;
  resume: string;
  stats?: { issues: number; quotes: number };
}

// ---------------------------------------------------------------------------
// Home dashboard overview (docs/DASHBOARD_AND_FOCUS_UI.md §3.3)
// ---------------------------------------------------------------------------

/** One changed or top issue on the home dashboard. */
export interface ProjectOverviewIssue {
  id: string;
  title: string;
  /** Balanced-lens priority score and 1-based rank (engine `rankClusters`). */
  priorityScore: number;
  rank: number;
  signalCount: number;
  /** Most common signal type among the issue's active signals (ties: churn_risk > blocker > workflow_friction > feature_request). */
  dominantType: SignalType | null;
  change?:
    | { kind: "new" }
    | { kind: "moved"; fromRank: number; toRank: number }
    | { kind: "grew"; addedSignals: number };
}

/** One UTC day in the 14-day home dashboard activity series. */
export interface ProjectActivityDay {
  date: string;       // UTC 'YYYY-MM-DD'
  signals: number;    // new signals processed that day
  newIssues: number;  // issues first created that day
}

/** Signal-type and enterprise counts over active (verified, non-excluded, deduped) signals. */
export interface ProjectSignalMix {
  churn_risk: number;
  blocker: number;
  workflow_friction: number;
  feature_request: number;
  /** Active signals from enterprise-segment accounts. */
  enterprise: number;
}

/** Compact recent activity event derived from the ingest changelog. */
export interface ProjectActivityEvent {
  at: string;            // ISO
  kind: "batch" | "rebuild";
  newSignals: number;
  newIssues: number;
}

/** Condensed per-project stats for `GET /api/projects/overview`. */
export interface ProjectOverview {
  projectId: string;
  issueCount: number;
  signalCount: number;        // verified, non-excluded signals
  accountCount: number;       // engine deduper unique accounts
  pendingCount: number;
  storedCount: number;
  background: WorkspaceBackgroundStatus;
  topIssues: ProjectOverviewIssue[];     // top 3 by balanced rank
  sinceLastVisit: {
    since: string;
    newSignals: number;
    newIssueCount: number;
    movedCount: number;
    grownCount: number;
    changedIssues: ProjectOverviewIssue[]; // up to 3, new first, then moved up, then grew
  } | null;               // null when no visit yet or no changes
  /** Last 14 UTC days, oldest first, always exactly 14 entries (zeros when quiet). */
  activity: ProjectActivityDay[];
  /** Counts over active (verified, non-excluded, deduped) signals. */
  signalMix: ProjectSignalMix;
  /** Up to 6 most recent change-log entries, newest first. */
  recentEvents: ProjectActivityEvent[];
}

export interface ProjectsOverviewResponse {
  overviews: ProjectOverview[];
  /** Project ids whose overview failed to load (dashboard shows a per-card retry). */
  failed: string[];
}
