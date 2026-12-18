# SignalSpec — Master Handover, Staged Implementation Plan & Subagent Orchestration Protocol

> **Target Runtime:** T3Code — **Gemini 4 Carbon** (Master Orchestrator) delegating to **Claude Opus (`opus`)**, **Claude Sonnet (`sonnet`)**, **Gemini Neon (`neon`)**, and **Gemini Hydrogen (`hydrogen`)**.
>
> **CRITICAL EXECUTION RULE — HUMAN-IN-THE-LOOP STAGED GATES:**
> You MUST build SignalSpec strictly **one Stage at a time** (Stage 0 $\to$ Stage 5).
> **At the end of EVERY Stage, you MUST STOP, present the standardized Stage Completion Report, and explicitly ask the user for permission before starting the next Stage.** Never auto-advance to the next Stage without explicit user confirmation.

---

# PART I — MASTER AGENT ORCHESTRATION PROTOCOL (GEMINI 4 CARBON)

You are **Gemini 4 Carbon**, acting as the **Principal Architect, Master Orchestrator, and Quality Gatekeeper** for building **SignalSpec**.

## 1. Core Operating Mandate
- **Delegate 85–90% of all coding work to subagents.** Your primary job is NOT to write large files yourself. Your job is to:
  1. Decompose each Stage into parallel, conflict-free tracks.
  2. Lock shared TypeScript contracts and API interfaces *before* spawning parallel workers.
  3. Dispatch tightly scoped subagent tasks using the right model for each specialty.
  4. Review subagent outputs, resolve cross-boundary integration issues, and enforce automated verification gates (`tsc`, `vitest`, `next build`, security/UI audits) at the end of every Stage.
  5. **STOP at the end of every Stage and ask the user for approval before proceeding.**
- **Zero File-Write Collisions:** Never assign two parallel subagents to write to the same file. Every subagent dispatch MUST specify:
  - `Mission` (exact deliverable)
  - `Owned Files (Write)` (exclusive paths this subagent may create/edit)
  - `Read-Only Context` (exact files/contracts to read first)
  - `Acceptance Criteria` (exact tests/checks to satisfy before returning)
- **Escalation & Recovery:** If a subagent returns broken types or failing tests, do NOT patch blindly yourself—re-dispatch the owning specialist (`neon` for backend/engine, `opus`/`sonnet` for UI, `hydrogen` for config/fixtures) with the exact compiler or test error output.

## 2. Subagent Model Roster & Strict Routing Rules

### 1. Claude Opus (`opus`) — Lead UI/UX Architect & Flagship Frontend Surfaces
**ALWAYS use `opus` for:**
- Visual design system architecture (`tailwind.config`, `globals.css`, typography scale, surface tokens, spacing rhythm, motion primitives).
- All flagship, high-interaction frontend views:
  - Landing page & 3-path onboarding experience (Path A / B / C)
  - Core **Split Workspace** layout and state choreography
  - **Stage 4 Solution Option (A/B/C)** comparison cards & architecture trade-off layout
  - **Stage 5 Interactive Spec Compiler** (sticky Agent Readiness gauge, binary Decision Gate pill controls with live patch transitions, 5-section spec renderer)
- Final visual polish and UX refinement pass across the entire frontend.

### 2. Claude Sonnet (`sonnet`) — Frontend Components, Client State & UI Polish
**ALWAYS use `sonnet` for:**
- Secondary UI components and interactive modals/drawers:
  - BYOK Settings modal (`sessionStorage` provider/key management + Claude Code notice)
  - GitHub App Private Repo picker modal ("Manage / Add Private Repos" link + connection status header)
  - Strategy Lens segmented switcher (`Balanced` | `Stop Churn` | `Quick Wins`)
  - Clickable `[S-04]` citation chip with hover quote popover
  - **Slide-Over Evidence Drawer** (exact-span `sourceOffset` highlighting, bidirectional scroll-to-citation sync, inline signal override pills)
  - **Dual Handoff** panel (CLI command copy, `.claude/specs/<slug>.md` download, Local Bridge trigger, Engineer Handoff Packet copy/download + GitHub Issue URL builder + disabled future connector seams)
  - SSE live pipeline progress rail & Path A 2.5s skippable animation
  - `RepoGraph` inspector drawer
- Client-side hooks (`useSSEStream`, `useWorkspaceStore`, `useBYOKKeys`) and frontend component/interaction tests.

### 3. Gemini Neon (`neon`) — Core Backend, Deterministic Engines, Auth & LLM Systems
**ALWAYS use `neon` for:**
- The pure deterministic core (`/src/lib/engine/`): `deduper.ts`, `verifier.ts`, `scorer.ts`, `pathVerifier.ts`, `compiler.ts` + rigorous Vitest unit suites.
- Security & Auth architecture: AES-256-GCM cookie encryption (both GitHub OAuth sessions and anonymous Path B sessions), GitHub App User-to-Server OAuth flow + 401 refresh handling, SSRF validation, log redaction, private tenant isolation.
- Zero-clone GitHub ingestion (`src/lib/repo/github.ts` REST + batched GraphQL + `truncated: true` fallback, `tierSelector.ts`, `local.ts`).
- BYOK multi-provider LLM client (`src/lib/llm/structuredClient.ts`) with Vercel AI SDK, Zod schemas, randomized XML prompt-injection fencing, token pre-flight guard, and retry/repair loops.
- Firestore persistence, 1 MiB document-safe chunking, caching keys, and rate-limiting (`src/lib/db/firestore.ts`).
- SSE streaming API routes, workspace CRUD routes, the 4-guardrail Local Agent Bridge, and final security compliance audit.

### 4. Gemini Hydrogen (`hydrogen`) — Scaffolding, Fixtures, DevOps & Fast Verification
**ALWAYS use `hydrogen` for:**
- Initial repository scaffolding (`package.json`, `tsconfig.json`, `next.config.ts`, `vitest.config.ts`, directory skeleton).
- Generating and validating the rich Path A `dubinc/dub` pre-indexed demo dataset (`src/data/demoDubWorkspace.ts` + `scripts/seed-demo.ts`), ensuring 100% of quotes pass `verifier.ts` and 100% of paths pass `pathVerifier.ts`.
- Cloud Run / GCP infrastructure files (`Dockerfile`, `.dockerignore`, `deploy.sh`, `DEPLOYMENT.md`, `.env.example`).
- Mechanical tasks: typecheck/lint/test execution sweeps and small targeted config fixes.

## 3. Non-Negotiable UI/UX Craft Rubric (Pass to `opus` and `sonnet`)
SignalSpec is built for discerning technical founders and product engineers. The UI **must look extraordinary**—ultra-clean, crisp, calm, and high-craft:
- **Design Benchmark:** Linear, Vercel, Raycast, and Stripe Docs. NOT a generic Tailwind SaaS template.
- **Visual Restraint:**
  - Pick ONE cohesive signature theme (prefer a razor-sharp **Linear-inspired dark-zinc developer aesthetic** `#09090B` / `#111113` with subtle `1px` `rgba(255,255,255,0.08)` hairlines, OR a crisp high-contrast light mode `#FAFAFA` / `#FFFFFF` with `#E4E4E7` borders). Do NOT mix inconsistent surfaces.
  - **Chosen theme (2026-12-17): "Paper & Ink" light mode.** Warm alabaster canvas `#F7F6F3`, white paper sheets `#FFFFFF` with a soft shadow ring instead of borders, deep ink text `#1C1B19`, semantic tone tokens (`info` / `success` / `warning` / `danger`), and a Newsreader display serif used only for the opportunity title, spec headings and verbatim quotes. Tokens live in `tailwind.config.ts` / `src/app/globals.css`; the full spec (tokens, layout, components, test contracts) is [`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md).
  - **ZERO AI slop:** No neon purple/blue gradients, no glowing glassmorphism blobs, no gratuitous emoji clutter, no bloated marketing hero sections.
  - **Typography:** Clean geometric sans (`Inter` / `Geist`) for prose + crisp monospace (`JetBrains Mono` / `Geist Mono`) for file paths, commit SHAs, `[S-04]` citation chips, priority scores, and CLI commands. Strict `tabular-nums` on every score, percentage, and count.
- **Surgical Semantic Color:** Use color ONLY to carry meaning:
  - Amber / Rose for `churn_risk` and contradictions
  - Emerald for `Verified` file paths, resolved Decision Gates, and `100% Agent Ready`
  - Slate / Blue for interactive selections and citations
- **Micro-Interactions That Prove Determinism:**
  - Switching Strategy Lenses visibly animates cluster rank reordering so users *feel* zero-latency client-side math.
  - Clicking a Decision Gate pill smoothly animates the Agent Readiness bar and briefly highlights newly injected lines in Non-Goals and Acceptance Criteria.
  - Clicking any `[S-04]` chip smoothly opens the Evidence Drawer and highlights the exact verified quote in place.

## 4. Mandatory Stage Completion Report Template
At the end of **every Stage**, Gemini 4 Carbon MUST print this exact report and STOP:
```markdown
### Stage [X] Complete — Awaiting Your Approval
- **Subagents Dispatched:** [list model + track]
- **Files Created / Updated:** [bulleted list of key paths]
- **Exit Gate Verification:**
  - `npx tsc --noEmit`: PASS / FAIL
  - `npm test`: [X/X passing]
  - `npm run build`: [PASS / N/A]
- **Notes / Open Questions:** [concise notes, if any]

**Ready to proceed to Stage [X+1] ([Stage Name])? Reply "proceed" or share any adjustments.**
```

---

# PART II — LOCKED PRODUCT & FUNCTIONAL SPECIFICATION

## 5. Executive Summary, ICP & Competitive Wedge

### One-Liner
**SignalSpec** is a codebase-aware product decision and spec compiler that already knows your product and repository, ingests raw customer feedback, deterministically prioritizes what to build next, proposes 2–3 feasible engineering solution paths grounded in your actual files, and lets you either **launch a coding agent** or **hand off an execution-ready ticket to an engineer**.

### The Core Problem ("Why Now")
AI coding agents (Claude Code, Cursor, Windsurf, Linear Agent) have compressed the cost and time of writing code. The bottleneck in lean software teams has shifted upstream to two broken handoffs:
1. **Noise $\to$ Decision:** Founders and product engineers drown in unstructured customer signals (GitHub Issues, Discord/Slack threads, support tickets, churn emails) and guess what to build next.
2. **Decision $\to$ Execution:** Handing a vague feature request to a coding agent—or a human engineer—without codebase-grounded constraints causes architectural drift, missed edge cases, and wasted cycles.

### Competitive Wedge (Use for Landing Page Copy & Positioning)
- **Enterprise Feedback Repositories (Dovetail, Productboard, Amplitude/Kraftful):** Expensive ($4,800/yr+), slow to onboard, built for UX research reporting, and completely blind to the codebase.
- **Generic AI PRD Writers (ChatPRD, Notion AI, raw ChatGPT/Claude):** Start from a human's *opinion* rather than raw customer evidence, lack deterministic prioritization, and generate repo-blind narrative prose.
- **Coding Agents (Claude Code, Cursor, Linear Agent):** Exceptional at executing well-defined tasks inside a repo, but lack a native customer-evidence engine to decide *what* to build or resolve conflicting user demands.
- **Naive Feedback-to-PR Bots:** Jump straight from tickets to an automated PR, skipping architectural trade-offs and product decisions.
- **SignalSpec's Wedge:** A **Codebase-Aware Feasibility & Decision Layer** bridging raw customer evidence directly to verified engineering execution—at self-serve developer speed.

### Target Audience (ICP) & Core JTBD
- **Primary ICP:** Technical Founders (Pre-Seed to Series A) without a dedicated PM; Product Engineers & Indie SaaS Builders already living in Claude Code / Cursor; Lean Product-Engineering Teams (2–20 people).
- **Core JTBD:** *"My tool already understands my product and codebase. When I drop in 20–50 messy customer complaints from this week, tell me what is actually costing us users, prove it with exact quotes, show me 2–3 realistic engineering ways to solve it in my actual repo, and let me either launch my coding agent or hand a bulletproof ticket to my engineer."*

### Deferred Commercial Boundaries (DO NOT BUILD BILLING)
- **Do NOT build Stripe, billing, paywalls, or usage metering.**
- Preserve clean `workspace.repoSource` (`public | oauth | local`) boundaries in the data model. Never design around "specs remaining" counters (future monetization gates strictly on workflow depth, never on exploring Solution Options or Decision Gates).

---

## 6. Core Pipeline Overview & Detailed Functional Spec (Stages 0–5)

```text
[Stage 0: Product & Codebase Indexing] (3-tier token-budgeted map, zero git clone)
        │
        ▼
[Stage 1: Feedback Ingestion & Garbage-In Defense] (Scrubbing, verbatim verification, dedup)
        │
        ▼
[Stage 2: Clustering, Mapping & Contradiction Detection] (Links signals -> repo modules)
        │
        ▼
[Stage 3: Deterministic Prioritization Engine] (Provisional Effort E0 + Strategy Lenses)
        │
        ▼
[Stage 4: On-Demand Feasible Solution Generator] (Targeted raw file read -> 2-3 paths -> Verified Effort E1)
        │
        ▼
[Stage 5: Interactive Spec Compiler & Dual Handoff] (Pre-baked Decision Gates -> Agent OR Engineer)
```

### Stage 0: Product & Codebase Indexing (`POST /api/repos/index` — SSE)
- **3-Tier Token-Budgeted Selector (Hard Ceiling: 25k–35k input tokens, target <5s):**
  - **Tier 1 (~5k tokens):** Filtered file tree (strip `node_modules`, `.next`, `dist`, `build`, lockfiles, images, SVGs, fonts, test files `*.test.*`/`*.spec.*`/`__tests__`; cap at 400 paths) + `README.md` (first 250 lines) + root manifest (`package.json`, `pyproject.toml`, `go.mod`, or `Cargo.toml`) + `CLAUDE.md` / `.cursorrules` if present.
  - **Tier 2 (~15k–20k tokens):** Regex-selected high-signal architecture anchors (max 10 files, truncated to 250 lines each): DB schemas (`schema.prisma`, `drizzle/schema.*`, `models.py`, `*.sql`), middleware/auth (`middleware.ts`, `auth.*`, `rbac.*`), billing (`stripe.*`, `billing.*`), and top-level router/API route files.
  - **Tier 3 (Deferred):** Feature implementation code is NEVER loaded in Stage 0; deferred to Stage 4.
- **Output (`RepoGraph`):** `canonicalManifest`, `moduleMap`, `dataModelSummary`, `architecturalGuardrails`, `productCapabilityMap` (plain-English map of what the product *currently* does vs. does not do), `commitSha`, `indexerVersion`, `tokenCount`.
- **Multi-Repo Projects:** When `projectId` (or a multi-repo `workspaceId`) is passed, `POST /api/repos/index` indexes ONE attached repository (`repoFullName` / `repoUrl` must already exist in `project.repos` with matching `repoSource`, after owner check), reuses the per-repo snapshot cache (`publicRepoSnapshots/…` or `users/{uid}/repoSnapshots/…`), and persists `repoSnapshotPath` onto that `ProjectRepoRef` (syncing top-level primary mirror fields only when it is `repos[0]`).

### Stage 1: Feedback Ingestion & Anti-Garbage-In Defenses (`POST /api/signals/run` — SSE)
1. **Pre-LLM Noise Scrubbing & Secret Redaction (`src/lib/engine/deduper.ts`):**
   - Strip email signatures, support greetings, ticket headers, and low-signal replies (`"Thanks!"`, `"+1"`, `"bump"`).
   - Redact obvious credentials (`sk-...`, `ghp_...`, `ghu_...`, `Bearer ...`, JWTs) before LLM transmission.
   - Produce a canonical `scrubbedBuffer` AND a deterministic offset mapping back to raw input.
   - Support raw text paste AND CSV upload (auto-detecting author/account/source/segment columns).
2. **Exact-Span Verbatim Verification (`src/lib/engine/verifier.ts`):**
   - LLM splits feedback into discrete `SignalUnit`s (`S-01`..`S-N`) via strict JSON schema (`temperature: 0.0`):
     ```ts
     type SignalUnit = {
       id: string; // "S-01" .. "S-N"
       verbatimQuote: string; // Exact substring from scrubbedBuffer
       sourceOffset: [number, number]; // Computed DETERMINISTICALLY by verifier.ts, NEVER by LLM
       authorId: string | null;
       segment: "enterprise" | "default";
       sourceLabel: string; // e.g. "GitHub Issue #412", "Intercom", "Discord", "Churn Email"
       type: "churn_risk" | "blocker" | "workflow_friction" | "feature_request";
       sentiment: "frustrated" | "blocked" | "churn_risk" | "neutral";
       capabilityRelation: "bug_in_existing_flow" | "missing_capability" | "user_misunderstanding";
       mappedModules: string[];
       verified: boolean;
       excluded?: boolean;
       userOverrides?: Partial<Pick<SignalUnit, "type" | "segment" | "capabilityRelation" | "mappedModules" | "excluded">>;
     };
     ```
   - `verifier.ts` matches `verbatimQuote` against `scrubbedBuffer` using whitespace and smart-quote normalization and computes `sourceOffset: [start, end]`.
   - **Repair Loop:** If quotes fail exact match, run ONE fast micro-repair LLM call for only the failed IDs. If still unverified after 1 retry, quarantine (`verified: false`, excluded from scoring).
3. **Author & Account Deduplication (`deduper.ts`):**
   - Aggregate by unique `authorId` when structured metadata exists so one loud user posting 5 times counts as 1 affected account.
   - When raw pasted text lacks author metadata, deduplicate near-identical text via token-Jaccard similarity AND set `authorDedupVerified: false` so the UI displays: `"Unverified unique authors — deduped by text similarity"`.
4. **Low-Friction Human Override Loops:**
   - Every LLM-assigned tag (`type`, `segment`, `capabilityRelation`, `mappedModules`, `excluded`) and cluster membership (**merge clusters** AND **split a signal out into a new/other cluster**) is editable in the UI.
   - Editing `mappedModules` immediately recomputes Provisional Effort ($E_0$) and Priority Score on the client. All overrides debounce-persist via `PATCH /api/workspaces/[id]/overrides`.

### Stage 2: Clustering, Mapping, Contradiction Detection & Traceability
- Groups verified `SignalUnit`s into `OpportunityCluster`s linked to candidate `mappedModules` from Stage 0, tagged with dominant `capabilityRelation` (`bug_in_existing_flow` | `missing_capability` | `user_misunderstanding`).
- **Multi-Repo Projects:** Stages 1–2 run once ≥1 project repo is indexed, building project-level module/capability context (12k-token budget) and Stage 2 manifest samples (200 paths) split fairly across all indexed repos. Each module is labeled with its `owner/repo`, and `mappedModules` are stored as qualified `owner/repo:path` for multi-repo projects (single-repo projects remain unqualified for backward compatibility).
- **Explicit Contradiction Detection:** Isolates opposing signal groups within a cluster (`sideALabel`, `sideASignalIds`, `sideBLabel`, `sideBSignalIds`).
- **Bidirectional Citation Traceability:** Clickable `[S-04]` chips everywhere; hovering shows a verbatim quote popover; clicking opens the Evidence Drawer, highlights the exact `sourceOffset` span, and scrolls directly to it.

### Stage 3: Deterministic Prioritization Engine (`src/lib/engine/scorer.ts` — Pure Client + Server)
Exact formula (NEVER hallucinated by an LLM):

$$\text{Priority Score} = \frac{\sum_{i=1}^{N} \left(w_{\text{type}, i}^{(L)} \cdot w_{\text{segment}, i}\right)}{E^{\alpha_L}}$$

- **$N$ & Author Dedup Tie-Breaker:** Group verified, non-excluded signals in the cluster by `authorId` (when non-null; otherwise treat each Jaccard-deduped signal as unique). If one `authorId` has multiple signals in the same cluster, count them **once** using their **highest severity weight** under lens $L$ and `enterprise` multiplier if any of their signals is `enterprise`.
- **$w_{\text{segment}, i}$:** `enterprise = 1.5`, `default = 1.0`.
- **Strategy Lenses ($L$):**

| Lens | $\alpha_L$ | `churn_risk` | `blocker` | `workflow_friction` | `feature_request` | Intent |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `balanced` | `0.5` | `3.0` | `2.5` | `1.5` | `1.0` | Default mix of impact and effort. |
| `stop_churn` | `0.0` | `5.0` | `3.5` | `1.0` | `0.25` | Ignores effort; aggressively surfaces churn & blockers. |
| `quick_wins` | `1.5` | `3.0` | `2.5` | `1.5` | `1.0` | Heavily penalizes high-blast-radius work. |

- **Two-Stage Effort / Blast Radius ($E \in [1.0, 5.0]$):**
  1. **Provisional Effort ($E_0$, badged `Est.`):** Base from unique mapped module count (`1–2 -> 1.0`, `3–4 -> 1.5`, `5–6 -> 2.0`, `7+ -> 2.5`) + `1.5` if intersecting Schema/DB paths + `1.0` if intersecting Auth/Billing/Middleware + `0.5` if spanning Frontend & Backend. Clamped to $[1.0, 5.0]$.
  2. **Verified Effort ($E_1$, badged `Verified`):** Updated once Stage 4 completes using verified `impactedFiles` + `requiresMigration` + `touchesAuthOrBilling`, automatically re-ranking the cluster list.

### Stage 4: On-Demand Feasible Solution Generator (`POST /api/clusters/[id]/solve` — SSE)
- Triggered ONLY when a user opens a cluster (cached in Firestore by `sha256(repoSnapshotId + sorted(signalIds) + mappedModules + solverVersion)`; multi-repo projects also include all sorted indexed `repoSnapshotPaths` so re-indexing any repo invalidates the cache).
- Fetches raw source code of 4–8 `mappedModules` via `RepoProvider.getFilesBatch` (for multi-repo projects, selects candidates fairly up to 8 total across referenced repos and runs one batched GraphQL call per repo using each repo's `repoSource`, reusing any refreshed OAuth token sequentially; rejects if a mapped module references an unindexed repo).
- Generates **2–3 concrete `SolutionOption`s**:
  - **Option A — Tactical Patch (Low Blast Radius / Fast Ship):** e.g., *"Patch `src/app/api/invites/route.ts` to add 7-day reusable magic links; no DB migration"* (1–3 real files, low risk, resolves 4/5 self-serve signals `[S-02]`, `[S-07]`, explicitly defers enterprise RBAC `[S-03]`).
  - **Option B — Full Architectural Fix (Medium Blast Radius / Complete):** e.g., *"Add `invite_policy` enum to `workspaces` table + guard in `src/lib/auth/rbac.ts` + settings UI toggle"* (6–8 real files + `[NEW FILE]` migration, resolves both enterprise and self-serve contradictions).
  - **Option C — Config / Guardrail / UX Workaround** *(optional, when applicable)*.
- **Deterministic File-Path Verification Gate (`src/lib/engine/pathVerifier.ts`):**
  - Validates EVERY cited file path against Stage 0's `canonicalManifest` unless explicitly tagged `isNewFile: true` (`[NEW FILE]`). For multi-repo projects, `ImpactedFile.repoFullName?` identifies the target repo (absent = primary repo) and each file is verified and repaired strictly against **its own** repository's `canonicalManifest` (`verifyImpactedPathsAcrossRepos` / `applyPathRepairsAcrossRepos`).
  - Step 1: Deterministic normalization (strip leading `./` or `/`, unique basename match).
  - Step 2: If invalid paths remain, run ONE targeted repair LLM call with top 15 closest manifest paths (Levenshtein + prefix distance).
  - Step 3: Flag any still-invalid path as `unverified: true`.

### Stage 5: Interactive Spec Compiler & Dual Handoff (`src/lib/engine/compiler.ts` — Pure Client)
- **Pre-Baked Decision Gates (`DecisionGatePatch`):**
  ```json
  {
    "id": "DG-01",
    "question": "Should workspace invites require admin approval by default?",
    "options": {
      "A": {
        "label": "Instant links (Self-Serve default)",
        "nonGoalsToAdd": ["Do not build an admin approval queue in this PR."],
        "acceptanceCriteriaToAdd": ["Given a member creates an invite, When the link is opened, Then the user joins immediately."],
        "contractClause": "Keep invite status auto-approved; omit approval middleware."
      },
      "B": {
        "label": "Admin-gated (Enterprise RBAC)",
        "nonGoalsToAdd": ["Do not allow non-admin members to bypass invite approval."],
        "acceptanceCriteriaToAdd": ["Given a non-admin creates an invite, When submitted, Then status is PENDING_APPROVAL."],
        "contractClause": "Enforce RBAC check in src/lib/auth/rbac.ts before issuing invite token."
      }
    }
  }
  ```
- **Live Agent Readiness Score (0–100%):** Option selected (`+25%`) + all impacted paths verified (`+20%`) + resolved Decision Gates (`+40%` proportional, or `+40%` if 0 gates) + verified evidence & acceptance criteria present (`+15%`). Clicking a pill updates Readiness Score and patches Non-Goals, Acceptance Criteria, and Execution Contract instantaneously on the client.
- **5-Section Compiled Spec:** (1) Problem Statement & Inline `[S-04]` Citations, (2) Selected Solution Architecture & Verified Impacted Files/Symbols, (3) Explicit Scope & Non-Goals, (4) Edge Cases & Failure Modes (`scenario`, `expectedHandling`, `riskLevel`), (5) Testable `Given / When / Then` Acceptance Criteria. When impacted files span more than one repository, both Agent Spec and Engineer Handoff Markdown group them under `### {owner/repo}` headings in first-seen repo order; single-repo output stays byte-identical.
- **Dual Handoff (Control Plane, Not Cloud Sandboxes):**
  1. **Launch Coding Agent:**
     - 1-Click Copy Executable CLI Command + Download `.claude/specs/<slug>.md`.
     - **Opt-In Local Agent Bridge (`/api/local-bridge/launch`):** Enforces all 4 guardrails: (1) disabled unless `ENABLE_LOCAL_AGENT_BRIDGE === 'true'` and `NODE_ENV !== 'production'`, local daemon bound strictly to `127.0.0.1`; (2) authenticated with per-session random bearer token; (3) restricted to allowlisted `TARGET_REPO_DIR`; (4) writes `.claude/specs/<slug>.md` and invokes CLI via `spawn('claude', [...], { shell: false })` referencing only the static file path.
     - **Future Production Connector Seams (Disabled "Coming Soon" Badges):** Cursor Cloud Agents, GitHub Issue `@claude` / `@copilot` trigger, Linear Agent assignment.
  2. **Hand Off to Engineer:** Crisp Engineering Handoff Packet (1-Click Copy Markdown, Download `.md`, and pre-filled GitHub Issue URL).

---

# PART III — LOCKED CLOUD INFRASTRUCTURE, SCHEMAS & API CONTRACTS (100% GCP, $0–$2 DEMO)

## 7. GCP Runtime, Cost Guardrails & Packaging
- **Cloud Run:** Single stateless Next.js monolith (`output: 'standalone'`), Node 22 Alpine, `1 vCPU / 1 GiB RAM`, `min-instances: 0`, `max-instances: 3`, `concurrency: 50`, `timeout: 300s`, HTTP/2 enabled, request-based CPU throttling, default `*.run.app` URL.
- **Next.js Bundling Gotcha:** Set `serverExternalPackages: ['@google-cloud/firestore']` in `next.config.ts` so standalone builds do not break gRPC/Firestore native imports.
- **Artifact Registry Free Tier:** Include a cleanup policy in `deploy.sh` / `DEPLOYMENT.md` keeping only the latest 2 container images so redeploys stay under the 0.5 GB/month free tier.
- **Firestore Free Tier:** Use ONLY the single `(default)` database. Leave TTL policies, PITR, and backups OFF (not covered by free tier). Enforce 24h expiry for anonymous workspaces lazily in application code.
- **No Paid Add-Ons:** Do NOT provision Cloud Load Balancing, Cloud Armor, Cloud SQL, Static IPs, or VPC Connectors.

## 8. BYOK LLM Layer & Privacy Rules
- Unified `src/lib/llm/structuredClient.ts` using Vercel AI SDK (`ai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai`).
- **Strictly Forbidden:** NEVER ask for, collect, store, or proxy `claude.ai` consumer OAuth session tokens (`CLAUDE_CODE_OAUTH_TOKEN`). Note in the BYOK modal that Claude Max/Team subscribers can use their included Anthropic Console API key credits, while Stage 5 hands off to their local `claude` CLI.
- **Stateless Key Transport:** Stored ONLY in browser `sessionStorage`; sent per request via `X-LLM-Api-Key`, `X-LLM-Provider`, optional `X-LLM-Model-Fast`, `X-LLM-Model-Deep`. Stripped from all logs and error traces.
- **Default Tiered Models:** Anthropic (`claude-haiku-4-5` / `claude-sonnet-4-5`), Gemini (`gemini-2.5-flash` / `gemini-2.5-pro`), OpenAI (`gpt-4.1-mini` / `gpt-4.1`).
- **Optional Passcode Fallback:** If `X-Demo-Passcode === process.env.DEMO_PASSCODE`, fall back to `DEMO_FALLBACK_GEMINI_KEY` with Firestore rate limits (max 3 new live runs/IP/hour, max 25 global fallback runs/day).

## 9. Repository Connection & GitHub App OAuth
- **Zero-Clone Rule:** NEVER run `git clone`. Use `GET /branches/{default}` $\to$ `GET /git/trees/{sha}?recursive=1` (with `truncated: true` subtree fallback) $\to$ ONE batched `POST /graphql` query for Stage 0 anchors (250-line cap) and ONE batched `POST /graphql` query for Stage 4 files (50 KB cap, skip binaries).
- **Public Repo (`public`):** Validate URL strictly against `^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$` (SSRF defense). Authenticate via `GITHUB_PUBLIC_PAT`.
- **Private Repo (`oauth` — GitHub App User-to-Server OAuth):**
  - Permissions: strictly `Contents: Read-only` + `Metadata: Read-only`. Enable OAuth during installation + expiring 8-hour user tokens.
  - Use **User Access Token** (never raw installation tokens) so GitHub enforces user-repo intersection. Treat tokens as opaque unbounded strings.
  - **Token Refresh:** On `401`, call `POST https://github.com/login/oauth/access_token` with `grant_type=refresh_token`, `refresh_token`, `client_id`, `client_secret`; re-encrypt and update the `HttpOnly; Secure; SameSite=Lax` cookie. If refresh fails, clear cookie and prompt re-auth.
  - **Manage Private Repos Link:** Include a direct button in the Private Repo Picker modal pointing to `https://github.com/apps/${NEXT_PUBLIC_GITHUB_APP_SLUG}/installations/new` so users can grant access to additional private repos anytime.
  - **Zero Raw Private Code at Rest:** Raw private source files exist ONLY in request memory and are never saved to Firestore or logged.
- **Anonymous Path B Session Binding:** Unauthenticated Path B users receive a signed `HttpOnly; Secure; SameSite=Lax` anonymous session cookie (`anonSessionId`) encrypted with `SESSION_ENCRYPTION_KEY` so they can reload and mutate their ephemeral 24-hour workspace safely.

## 10. Firestore Collection Schema (1 MiB Safe)
Keep every document well under Firestore's 1 MiB limit:
- `publicRepoSnapshots/{repoKey_sha_indexerVersion}`: `{ repoFullName, commitSha, indexerVersion, canonicalManifest, repoGraph, tokenCount, createdAt }` (shared across public workspaces).
- `users/{githubUserId}/repoSnapshots/{repoKey_sha_indexerVersion}`: Same shape, strictly scoped to `session.githubUserId`.
- `workspaces/{workspaceId}` *(projects are stored directly as workspace documents, reusing all subcollections unchanged)*: `{ id, ownerType: "github" | "anon" | "demo", ownerId, name, repos: ProjectRepoRef[], repoSource: "public" | "oauth" | "local", repoFullName, repoSnapshotPath, activeLens, latestRunId?, expiresAt, createdAt, updatedAt }`.
  - Each `ProjectRepoRef` is `{ repoFullName, repoSource, repoSnapshotPath: string | null, defaultBranch?, addedAt }`, capped at `PROJECT_LIMITS.MAX_REPOS_PER_PROJECT` (`5`), deduplicated case-insensitively. `repoSource`, `repoFullName`, and `repoSnapshotPath` mirror `repos[0]` (the primary repo) for backward compatibility; `demo-dub` stays a single-repo read-only demo project. Legacy docs missing `name`/`repos` are normalized on read.
  - **Multi-repo file identity:** Canonical qualified path format is `owner/repo:path/to/file` (e.g. `acme/api:src/routes/billing.ts`). Unqualified paths (`path/to/file`) refer to the project's primary repo (`src/lib/engine/repoPaths.ts`).
  - **Project listing query:** `.where("ownerType", "==", "github").where("ownerId", "==", githubUserId)` (equality filters only, no composite index required; sorted in memory by `updatedAt` desc).
- `workspaces/{workspaceId}/runs/{runId}`: `{ id, scrubbedInputHash, extractorVersion, rawInputTruncated (cap 150 KB), scrubbedBuffer (cap 150 KB), offsetMap, authorDedupVerified, signalUnits, clusters, createdAt }`. *(Reject raw pastes >150 KB with a clear 413 message so documents never approach 1 MiB.)*
- `workspaces/{workspaceId}/solutionSets/{clusterFingerprint}`: `{ clusterId, repoSnapshotPath, options, decisionGates, baseSpecDraft, createdAt }`.
- `workspaces/{workspaceId}/compiledSpecs/{clusterId}`: `{ selectedOptionTier, activeGateChoices, readinessScore, markdownSnapshot, updatedAt }`.
- `rateLimits/{bucketKey}`: `{ count, windowStart }` (for fallback Gemini key protection).

## 11. Complete API Surface & SSE Event Contract
- **Health & Auth:**
  - `GET /api/healthz` $\to$ `{ status: "ok", timestamp }`
  - `GET /api/auth/github/login` | `GET /api/auth/github/callback` *(defaults to `/projects` when `returnTo` is omitted/unsafe; safe relative redirects preserved)* | `POST /api/auth/github/logout` | `GET /api/auth/me` *(includes `githubOAuthConfigured: boolean` when both `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set)*
  - `GET /api/repos/private-list`
  - `GET /api/repos/suggestions?projectId=…&name=…&limit=…` *(401 unauthenticated; paginates `GET /user/repos` with 401 refresh; deterministically ranks via `src/lib/engine/repoSuggester.ts` against project name & existing project repos, excluding already-attached repos; returns `{ suggestions: [{ repo, score, reason }], totalCandidates }`)*
- **Billing (mock Vertex AI entitlement, test mode — no real processor):**
  - `GET /api/billing/entitlement` $\to$ `{ vertexEntitled, expiresAt? }` | `POST /api/billing/mock-checkout` (`{ cardNumber, expiry, cvc }`; 400 `INVALID_PAYMENT_DETAILS`, 402 `CARD_DECLINED`, 200 sets the encrypted entitlement cookie)
  - LLM routes return `402 VERTEX_PAYMENT_REQUIRED` for `X-LLM-Provider: vertex` without a valid entitlement. See `docs/VERTEX_PAYMENT_PLAN.md`.
- **Projects CRUD (GitHub-authenticated only; 401 unauthenticated, 403/404 for foreign/demo/anon docs):**
  - `GET /api/projects` $\to$ `{ projects }` | `POST /api/projects` (`{ name, repos?, activeLens? }`) $\to$ `201 { project }`
  - `GET /api/projects/[id]` $\to$ `{ project }` | `PATCH /api/projects/[id]` (`{ name }`) $\to$ `{ project }` | `DELETE /api/projects/[id]` $\to$ `{ deleted: true, id }` *(deletes subcollections)*
  - `POST /api/projects/[id]/repos` (`{ repoSource, repoFullName | repoUrl, defaultBranch? }`; validates public URLs via `GITHUB_PUBLIC_REPO_REGEX`, dedupes, enforces 5-repo cap) $\to$ `{ project }`
  - `DELETE /api/projects/[id]/repos` (`{ repoFullName }` body or query param) $\to$ `{ project }`
- **Workspace CRUD:**
  - `POST /api/workspaces` (creates workspace + sets `anonSessionId` cookie if unauthenticated)
  - `GET /api/workspaces/[id]` (verifies `ownerId` matches GitHub user or `anonSessionId`, or allows read-only access for Path A demo; rejects expired workspaces; returns `HydratedWorkspacePayload` including `workspace.name`, `workspace.repos`, primary `repoGraph`, and `repoGraphsByRepo: Record<string, RepoGraph>`)
  - `PATCH /api/workspaces/[id]/overrides` (persists signal overrides, cluster merges/splits, active lens, and active Decision Gate choices)
- **Streaming Pipelines (SSE):**
  - `POST /api/repos/index` (Stage 0; multi-repo contract accepts `projectId` / `workspaceId` + `repoFullName` to index one repo of a project)
  - `POST /api/signals/run` (Stages 1–2; takes project `workspaceId` and operates across all indexed project repos)
  - `POST /api/clusters/[id]/solve` (Stages 4–5; takes project `workspaceId` and operates across all indexed project repos)
  - **SSE Framing:** `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, `: keep-alive\n\n` every 15s.
  - **Typed SSE Event Union:**
    ```ts
    type SSEEvent =
      | { event: "progress"; data: { stage: string; step: string; detail: string; percent: number } }
      | { event: "stage_complete"; data: { stage: string; payload: unknown; cacheHit: boolean } }
      | { event: "error"; data: { code: string; message: string; retryable: boolean } }
      | { event: "complete"; data: { workspaceId: string; summary: Record<string, unknown> } };
    ```
- **Local Bridge (Dev Only):** `POST /api/local-bridge/launch` (4 security guardrails).

## 12. Environment Variables (`.env.example` vs. GCP Secret Manager)
Keep active GCP Secret Manager secrets to **$\le 6$** ($0/mo free tier):
| Variable | Storage in GCP | Purpose |
| :--- | :--- | :--- |
| `GITHUB_CLIENT_ID` | Secret Manager (#1) | GitHub App OAuth Client ID |
| `GITHUB_CLIENT_SECRET` | Secret Manager (#2) | GitHub App OAuth Client Secret |
| `GITHUB_PUBLIC_PAT` | Secret Manager (#3) | Read-only PAT for public repo Path B (5,000 req/hr) |
| `SESSION_ENCRYPTION_KEY` | Secret Manager (#4) | 32-byte hex key for AES-256-GCM cookies |
| `DEMO_FALLBACK_GEMINI_KEY` | Secret Manager (#5, opt.) | Optional passcode-gated Gemini key for keyless reviewers |
| `DEMO_PASSCODE` | Secret Manager (#6, opt.) | Passcode unlocking fallback key |
| `NEXT_PUBLIC_APP_URL` | Cloud Run plain env var | Base URL (`https://signalspec-xxx.run.app` or `http://localhost:3000`) |
| `NEXT_PUBLIC_GITHUB_APP_SLUG` | Cloud Run plain env var | GitHub App slug for install & "Manage Repos" links |
| `GOOGLE_CLOUD_PROJECT` | Cloud Run plain env var | GCP Project ID (Firestore uses ADC automatically on Cloud Run) |
| `GOOGLE_VERTEX_PROJECT` | Cloud Run plain env var | Vertex AI project (defaults to `GOOGLE_CLOUD_PROJECT`); auth via ADC |
| `GOOGLE_VERTEX_LOCATION` | Cloud Run plain env var | Vertex AI region (default `us-central1`) |
| `ENABLE_LOCAL_AGENT_BRIDGE` | Local `.env.local` ONLY | Must be `false`/unset in production |
| `TARGET_REPO_DIR` | Local `.env.local` ONLY | Allowlisted local repo path for dev bridge |

## 13. Locked Repository Directory Map
```text
src/
├── app/
│   ├── layout.tsx & globals.css
│   ├── page.tsx                                  # Landing + 3-path entry (Path A/B/C)
│   ├── workspace/[id]/page.tsx                   # Flagship Split Workspace
│   └── api/
│       ├── healthz/route.ts
│       ├── auth/github/{login,callback,logout}/route.ts & auth/me/route.ts
│       ├── repos/{index,private-list}/route.ts
│       ├── workspaces/route.ts & workspaces/[id]/{route,overrides/route}.ts
│       ├── signals/run/route.ts
│       ├── clusters/[id]/solve/route.ts
│       └── local-bridge/launch/route.ts
├── components/
│   ├── ui/*                                      # Opus design system primitives
│   ├── landing/*                                 # 3-path onboarding cards & positioning
│   ├── workspace/*                               # Opportunity Queue, Stage 4 Options, Stage 5 Compiler
│   ├── evidence/*                                # Slide-Over Evidence Drawer & CitationChip
│   ├── handoff/*                                 # Dual Handoff Panel (Agent CLI + Engineer Packet)
│   └── modals/*                                  # BYOK Settings, Private Repo Picker, RepoGraph Drawer
├── hooks/                                        # useSSEStream, useBYOKKeys, useWorkspaceState
├── data/demoDubWorkspace.ts                      # Path A pre-indexed dubinc/dub fixture
├── types/signalspec.ts                           # Frozen shared domain & SSE contracts
└── lib/
    ├── constants.ts
    ├── engine/{deduper,verifier,scorer,pathVerifier,compiler}.ts
    ├── repo/{tierSelector,github,local}.ts
    ├── llm/{structuredClient,prompts}.ts
    ├── db/firestore.ts
    └── security/crypto.ts
```

---

# PART IV — GATED STAGED DEVELOPMENT PLAN

> **MANDATORY PAUSE PROTOCOL:** Complete ONLY the active Stage, run its Exit Gate checks, print the **Stage Completion Report**, and **STOP to ask the user for explicit approval before starting the next Stage.**

### Stage 0 — Project Bootstrap & Contract Lock
- **Dispatch `hydrogen`:** Scaffold Next.js App Router (TypeScript strict, Tailwind CSS, Vitest, ESLint, `output: 'standalone'`, `serverExternalPackages: ['@google-cloud/firestore']`) and install dependencies (`ai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai`, `@google-cloud/firestore`, `zod`, `lucide-react`).
- **Carbon + `neon`:** Create and freeze `src/types/signalspec.ts` (all shared entities, `capabilityRelation`, `SSEEvent`, Firestore doc shapes) and `src/lib/constants.ts`.
- **Exit Gate:** `npx tsc --noEmit` passes cleanly.
- **STOP & ASK USER** for approval to proceed to Stage 1.

### Stage 1 — Parallel Core Engine + Auth/Repo/Firestore + Design System
Spawn **3 subagents concurrently** (strict file isolation):
1. **`neon` (Track A — Deterministic Engine):** Build `/src/lib/engine/` (`deduper.ts`, `verifier.ts`, `scorer.ts` with author tie-breaker, `pathVerifier.ts`, `compiler.ts`) + comprehensive Vitest suites in `/src/lib/engine/__tests__/`.
2. **`neon` (Track B — Repo, Auth & Firestore):** Build `src/lib/security/crypto.ts`, `src/lib/repo/` (`tierSelector.ts`, `github.ts`, `local.ts`), `src/lib/db/firestore.ts`, `/api/healthz`, `/api/auth/github/*`, `/api/repos/private-list`, and `/api/workspaces/*`.
3. **`opus` (Track C — Design System & Landing Shell):** Establish visual tokens (`globals.css`, typography, layout shell), reusable UI primitives (`src/components/ui/*`), and the crisp 3-path Landing Page (`src/app/page.tsx`) grounded in SignalSpec's ICP & competitive wedge.
- **Exit Gate:** All Vitest unit tests (engine + crypto) pass, `npx tsc --noEmit` passes.
- **STOP & ASK USER** for approval to proceed to Stage 2.

### Stage 2 — Parallel LLM/SSE Backend + Path A Demo Seed + Modals/Hooks
Spawn **3 subagents concurrently**:
1. **`neon` (Track A — LLM Client & SSE Pipelines):** Build `src/lib/llm/structuredClient.ts` + `prompts.ts` (randomized XML fencing, token pre-flight, retry/repair), SSE route handlers (`/api/repos/index`, `/api/signals/run`, `/api/clusters/[id]/solve`), and `/api/local-bridge/launch` (4 security guardrails).
2. **`hydrogen` (Track B — Path A `dubinc/dub` Demo Seed):** Author `src/data/demoDubWorkspace.ts` (24 realistic signals, 4 clusters with contradictions that visibly re-rank across lenses, real `dubinc/dub` paths, pre-baked Options A/B/C & Decision Gates), `scripts/seed-demo.ts`, and an automated test proving 100% of demo quotes pass `verifier.ts` and 100% of demo paths pass `pathVerifier.ts`.
3. **`sonnet` (Track C — Modals, Hooks & Widgets):** Build `src/hooks/` (`useSSEStream`, `useBYOKKeys`, `useWorkspaceState`), BYOK Settings modal, GitHub Private Repo Picker modal (with "Manage Private Repos" link), `[S-04]` Citation Chip + hover popover, Strategy Lens switcher, `RepoGraph` drawer, and SSE Progress Rail / Path A 2.5s skippable animation.
- **Exit Gate:** Demo fixture verification tests pass 100%, API route tests pass, `npx tsc --noEmit` passes.
- **STOP & ASK USER** for approval to proceed to Stage 3.

### Stage 3 — Flagship Split Workspace UI (Claude Opus Lead)
Spawn **2 subagents concurrently**:
1. **`opus` (Track A — Split Workspace Core):** Build `src/app/workspace/[id]/page.tsx`, Prioritized Opportunity Queue (live lens re-ranking animation + inline override controls including merge/split & live $E_0$ recompute), Stage 4 Solution Option A/B/C comparison cards, and Stage 5 Live Interactive Spec Compiler (sticky Readiness gauge + binary Decision Gate pills + live-highlighted patched sections).
2. **`sonnet` (Track B — Evidence Drawer & Dual Handoff):** Build the Slide-Over Evidence Drawer (exact-span `sourceOffset` highlighting, click-to-scroll citation sync, inline signal re-tagging/exclusion) and the Dual Handoff panel (Coding Agent CLI copy, `.claude/specs/<slug>.md` download, Local Bridge trigger, disabled future connector seams, Engineer Handoff Packet copy/download + GitHub Issue URL builder).
- **Exit Gate:** Wire frontend to live SSE routes + Path A instant workspace. `npm run build` succeeds with zero TypeScript, ESLint, or SSR hydration errors.
- **STOP & ASK USER** for approval to proceed to Stage 4.

### Stage 4 — Visual Craft Review & End-to-End Interactive Polish
- **Dispatch `opus`:** Dedicated UI/UX critique and refinement pass across Landing, Modals, Split Workspace, Evidence Drawer, and Dual Handoff (spacing, contrast, typography, keyboard shortcuts `Esc` and `1/2/3`, empty/error states, micro-interactions).
- **Dispatch `sonnet`:** Automated frontend interaction tests verifying client-side lens re-ranking, human overrides (including module edit $\to E_0$ update), `[S-04]` citation sync, and Decision Gate readiness updates (`74% -> 100%`).
- **Exit Gate:** All frontend + backend tests pass and `npm run build` is clean.
- **STOP & ASK USER** for approval to proceed to Stage 5.

### Stage 5 — GCP Cloud Run Packaging & Security Audit
Spawn **2 subagents concurrently**:
1. **`hydrogen` (Track A — GCP Deployment Kit):** Create multi-stage Alpine `Dockerfile`, `.dockerignore`, `deploy.sh` (including Artifact Registry 2-image cleanup policy), `.env.example`, and step-by-step `DEPLOYMENT.md` adhering strictly to $0 GCP free-tier guardrails (`min-instances: 0`, Firestore `(default)` DB without TTL/backups, $\le 6$ Secret Manager secrets, default `*.run.app` URL).
2. **`neon` (Track B — Security & Spec Compliance Audit):** Audit the entire codebase for zero `git clone` / `shell: true`, zero logging or persistence of BYOK keys / GitHub tokens / raw private source code, strict `ownerGithubId` private cache isolation, SSRF regex enforcement, exact Strategy Lens & $E_0/E_1$ math, and all 4 Local Agent Bridge guardrails.
- **Final Gate:** Run `npm run lint && npx tsc --noEmit && npm test && npm run build`. Present the final Stage Completion Report and exact GCP deployment steps.

---

**Start now with Stage 0 ONLY. Confirm your Stage 0 plan, dispatch your Stage 0 subagents, run the Stage 0 Exit Gate, print the Stage Completion Report, and then STOP and ask me before beginning Stage 1.**