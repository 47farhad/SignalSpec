# SignalSpec — Security & Specification Compliance Audit Report

**Audit Scope:** Full line-by-line static and behavioral security + Master Specification compliance review of `src/**` (Stages 0–5, Auth/OAuth, Firestore persistence, BYOK LLM transport, SSRF & prompt-injection defenses, deterministic math engines, and Local Agent Bridge).  
**Automated Regression Suite:** `src/lib/security/__tests__/complianceAudit.test.ts` (15/15 passing)  
**Overall Verdict:** **PASS** (4 defense-in-depth findings identified and remediated inline during audit)

---

## 1. Executive Summary & Audit Matrix

| # | Audit Domain | Verdict | Key Verification Evidence |
| :-: | :--- | :-: | :--- |
| 1 | **Zero `git clone` & Zero `shell: true` Execution** | **PASS** | Static scan across all non-test `src/**/*.{ts,tsx}` confirms `0` executable `git clone`, `exec(`, `execSync(`, `execFile(`, `spawnSync(`, or `shell: true`. `node:child_process` (`spawn`) is imported **only** in `src/app/api/local-bridge/launch/route.ts:1` with explicit `shell: false` (`:125`). |
| 2 | **Zero Secret / BYOK / Consumer OAuth / Raw Private Code Persistence or Logging** | **PASS** *(Hardened)* | `0` `localStorage` references and `0` `console.*` calls in `src/`. BYOK keys live strictly in `sessionStorage` (`src/hooks/useBYOKKeys.ts:79,122,128`). Both client (`useBYOKKeys.ts:16-37`) and server (`structuredClient.ts:103-168`) block `sk-ant-oat*`, `sk-ant-ort*`, `sk-ant-sid*`, `sessionKey=sk-ant-sid*`, and `CLAUDE_CODE_OAUTH_TOKEN`. `redactSecrets` (`crypto.ts:538-555`) + literal key scrubber (`structuredClient.ts:243-258`) strip secrets from errors & stacks. Zero raw `RepoFileContent` persisted in Firestore docs (`types/signalspec.ts:573-654`). GitHub OAuth uses User Access Tokens in AES-256-GCM `HttpOnly; SameSite=Lax; Secure(prod)` cookies with 401 refresh (`github.ts:190-209`). |
| 3 | **Strict Private Tenant Cache Isolation (`ownerGithubId`), Lazy 24h Anon Expiry & 150 KB Cap** | **PASS** *(Hardened)* | `resolveRepoSnapshotPath` (`firestore.ts:248-267`) enforces `users/${githubUserId}/repoSnapshots/${key}` for `oauth` and throws `TenantIsolationError` if `githubUserId` is missing. `readRepoSnapshotWithTenantCheck` (`firestore.ts:284-324`) now enforces strict prefix isolation for **all three** scopes (`oauth`, `public`, `local`) and rejects `..`. `POST /api/repos/index` (`repos/index/route.ts:132-140`) enforces `ws.repoSource === body.repoSource`. Lazy 24h anon expiry throws `WorkspaceExpiredError` (`410`, `firestore.ts:417-419`). Firestore uses `(default)` DB only (`firestore.ts:135-138`). Payloads `> 150 KB` rejected with `413 PAYLOAD_TOO_LARGE` (`deduper.ts:588-591`, `signals/run/route.ts:182-193`, `firestore.ts:507-519`). |
| 4 | **SSRF Defense & Prompt-Injection Defense** | **PASS** | `GITHUB_PUBLIC_REPO_REGEX` (`constants.ts:302-303`) + `parsePublicGitHubRepoUrl` (`crypto.ts:446-505`) reject non-HTTPS, internal/metadata hosts (`169.254.169.254`, `localhost`, `127.0.0.1`, `[::1]`), custom ports, traversal (`..`, `.`), queries, fragments, and subpaths. `createUntrustedXmlFence` (`prompts.ts:62-86`) generates fresh 12-byte (24-hex) cryptographic nonces per call and neutralizes embedded closing/opening tags via `neutralizeXmlFenceTag` (`prompts.ts:47-56`). `enforceTokenBudget` (`prompts.ts:122-132`) enforces Stage 0's `35,000`-token hard ceiling (`repos/index/route.ts:431-435`). |
| 5 | **Exact Deterministic Engine Math (Stages 1, 3, 4, 5), Isomorphism & Zero Billing** | **PASS** | Strategy Lens table (`constants.ts:52-91`), `SEGMENT_WEIGHTS` (`constants.ts:94-97`), author-dedup highest-severity + enterprise tie-breaker (`scorer.ts:228-309`), $E_0 / E_1$ brackets & modifiers clamped to `[1.0, 5.0]` (`constants.ts:103-118`, `scorer.ts:76-176`), and Agent Readiness `25 + 20 + 40 + 15 = 100%` (`constants.ts:125-131`, `compiler.ts:34-104`) match the Master Specification identically. `src/lib/engine/*.ts` has `0` `node:*` imports. `0` billing/Stripe SDK/paywall code exists in the app. |
| 6 | **All 4 Local Agent Bridge Guardrails (`/api/local-bridge/launch`)** | **PASS** *(Hardened)* | Guardrail 1 (`launch/route.ts:55-81,155-188`): requires `ENABLE_LOCAL_AGENT_BRIDGE === "true"`, `NODE_ENV !== "production"`, loopback `Host`, and rejects non-loopback `x-forwarded-for`, `x-real-ip`, and `x-forwarded-host`. Guardrail 2 (`:193-207`): constant-time per-session `localBridgeToken` check via `crypto.timingSafeEqual` (`crypto.ts:397-429`). Guardrail 3 (`:222-371`): `fs.realpath` containment inside `TARGET_REPO_DIR`, strict `/^[a-z0-9][a-z0-9-]{0,62}$/` slug validation, and `lstat` symlink rejection. Guardrail 4 (`:103-149,376-403`): writes `.claude/specs/<slug>.md` and invokes `spawn("claude", ["Implement the verified specification at .claude/specs/<slug>.md"], { cwd: realTargetDir, shell: false, detached: true, stdio: "ignore" })`. |

---

## 2. Detailed Domain-by-Domain Compliance Findings

### Domain 1: Zero `git clone` & Zero `shell: true` Execution
- **GitHub Ingestion (`src/lib/repo/github.ts:389-596`):** Uses GitHub REST (`GET /repos/{owner}/{repo}`, `GET /branches/{default}`, `GET /git/trees/{sha}?recursive=1` with `truncated: true` priority subtree fallback at `:339-387`) and a single batched `POST https://api.github.com/graphql` query (`:524-595`) with binary skipping (`isBinary === true`) and line/byte caps. Zero `git` binary or `child_process` invocations.
- **Local Dev Provider (`src/lib/repo/local.ts:43-262`):** Disabled in production (`:46-52`), uses pure `node:fs/promises` directory traversal with `fs.realpath` containment (`:196-209`) and skips symlinks (`:99`) and null-byte binaries (`:221`).
- **Process Execution Isolation (`src/app/api/local-bridge/launch/route.ts:1,120-129`):** Only non-test file importing `node:child_process`; imports `spawn` exclusively and passes `{ shell: false }`.

### Domain 2: Secrets, BYOK Transport, Consumer OAuth Guard, GitHub OAuth & Zero Raw Code at Rest
- **Stateless BYOK Storage (`src/hooks/useBYOKKeys.ts:70-137`):** Stored strictly in `window.sessionStorage` under `signalspec_byok_v1`; zero `localStorage` usage across `src/`. Sent per request via `X-LLM-Api-Key`, `X-LLM-Provider`, `X-LLM-Model-Fast`, `X-LLM-Model-Deep`, and `X-Demo-Passcode` (`src/lib/constants.ts:306-312`).
- **Forbidden Consumer OAuth Rejection:** Both client (`src/hooks/useBYOKKeys.ts:16-37`) and server (`src/lib/llm/structuredClient.ts:103-120,166-168`) reject `sk-ant-oat*`, `sk-ant-ort*`, `sk-ant-sid*`, `sessionKey=sk-ant-sid*`, and `CLAUDE_CODE_OAUTH_TOKEN` (HTTP `400 FORBIDDEN_CONSUMER_OAUTH_TOKEN`).
- **Error & Log Redaction:** Zero `console.*` calls in `src/` (excluding tests). `redactSecrets` (`src/lib/security/crypto.ts:538-555`) redacts `sk-*`, `gh[pousr]_*`, `github_pat_*`, `AIza*`, `Bearer *`, and JWTs across API routes, SSE error framing (`src/lib/llm/sse.ts:103`), and `GitHubApiError` (`src/lib/repo/github.ts:68`). `scrubErrorMessage` (`src/lib/llm/structuredClient.ts:243-258`) additionally scrubs the active literal BYOK key and fallback Gemini key from both error messages and stack traces (`:93-95`).
- **GitHub App User-to-Server OAuth:**
  - CSRF state protected via encrypted `HttpOnly` cookie and constant-time comparison (`src/app/api/auth/github/login/route.ts:34-51`, `callback/route.ts:51-68`) plus open-redirect sanitization (`login/route.ts:7-19`, `callback/route.ts:28-33`).
  - Session cookies encrypted with AES-256-GCM (`v1.<12B-iv>.<16B-tag>.<cipher>`, `src/lib/security/crypto.ts:128-212`) with `httpOnly: true`, `sameSite: "lax"`, `path: "/"`, and `secure: process.env.NODE_ENV === "production"` (`:218-226`). Production startup throws `EncryptionConfigError` if `SESSION_ENCRYPTION_KEY` is absent or not 32 bytes (`:113-117`).
  - Uses User Access Tokens only (zero `/app/installations/*/access_tokens` calls). Automatic 401 refresh calls `POST https://github.com/login/oauth/access_token` with `grant_type: "refresh_token"` (`src/lib/repo/github.ts:114-159,190-209`) and updates the encrypted cookie (`repos/index/route.ts:68-73,334`, `repos/private-list/route.ts:49-51`, `clusters/[id]/solve/route.ts:67-74,475`), or clears the cookie on `GitHubReauthRequiredError`.
- **Zero Raw Private Code at Rest:** `RepoSnapshotDoc`, `SignalRunDoc`, `SolutionSetDoc`, and `CompiledSpecDoc` (`src/types/signalspec.ts:573-654`) never include `RepoFileContent` or raw file bodies. Stage 0 (`repos/index/route.ts:502-515`) and Stage 4 (`clusters/[id]/solve/route.ts:435-443,612-622`) hold raw file content strictly in request-scoped memory.

### Domain 3: Tenant Cache Isolation, Lazy 24h Expiry, 150 KB Cap & Free-Tier Firestore
- **Private Cache Isolation (`src/lib/db/firestore.ts:248-324`):**
  - `public` $\to$ `publicRepoSnapshots/{key}`
  - `oauth` $\to$ `users/{githubUserId}/repoSnapshots/{key}` (throws `TenantIsolationError` if `githubUserId` is missing)
  - `local` $\to$ `users/local-dev/repoSnapshots/{key}` (isolated away from `publicRepoSnapshots`)
  - Read-side `readRepoSnapshotWithTenantCheck` (`:284-324`) validates prefix confinement for all three `repoSource` modes and blocks path traversal (`..`).
- **Lazy 24h Anon Expiry (`src/lib/db/firestore.ts:331-334,416-419`):** Anonymous Path B workspaces receive `expiresAt = now + 24h` (`SESSION_COOKIES.ANON_WORKSPACE_TTL_MS = 86_400_000`) and fail lazily with `WorkspaceExpiredError` (`status: 410`).
- **Firestore `(default)` DB & 1 MiB Safety:** `new Firestore({ projectId, ignoreUndefinedProperties: true })` (`firestore.ts:135-138`) targets only the `(default)` database without custom DB IDs, TTL policies, or paid add-ons. `STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES = 150 * 1024` is enforced both pre-SSE (`deduper.ts:588-591`, `signals/run/route.ts:182-193`) and at Firestore write time (`firestore.ts:507-519`) returning `413 PAYLOAD_TOO_LARGE`.
- **Fallback Gemini Rate Limiting (`firestore.ts:1064-1152`):** Atomic Firestore transaction enforcing `3 runs/IP/hour` and `25 global runs/day` (`constants.ts:348-353`).

### Domain 4: SSRF Defense & Prompt-Injection Defense
- **SSRF Validation (`src/lib/constants.ts:302-303`, `src/lib/security/crypto.ts:446-505`):** Enforces `^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$`, rejects whitespace/control chars, `.`/`..` traversal segments, non-HTTPS schemes, metadata IPs, loopback hosts, ports, query strings, fragments, and subpaths. All outbound GitHub requests target hardcoded `https://api.github.com` / `https://github.com/login/oauth/access_token` constants (`github.ts:79-81`).
- **Prompt-Injection Fencing & Token Budget (`src/lib/llm/prompts.ts:47-132`):** Every untrusted input surface (Stage 0 repo snapshot `:246`, Stage 1 customer feedback `:340`, Stage 1 repair `:372`, Stage 2 signals `:448`, Stage 4 raw files `:595`, Stage 4 signals `:599`) is enclosed in a fresh per-call 12-byte cryptographic hex XML fence (`<untrusted_<label>_<24-hex>>`) with `neutralizeXmlFenceTag` neutralization and a `SECURITY BOUNDARY:` system directive. Stage 0 enforces the `35,000`-token ceiling via `enforceTokenBudget` (`repos/index/route.ts:431-435`) before invoking the LLM.

### Domain 5: Exact Deterministic Engine Math, Isomorphism & Zero Billing
- **Strategy Lenses (`src/lib/constants.ts:52-91`):**
  - `balanced`: $\alpha = 0.5$, `[3.0, 2.5, 1.5, 1.0]`
  - `stop_churn`: $\alpha = 0.0$, `[5.0, 3.5, 1.0, 0.25]`
  - `quick_wins`: $\alpha = 1.5$, `[3.0, 2.5, 1.5, 1.0]`
- **Segment Multipliers & Author Tie-Breaker (`src/lib/constants.ts:94-97`, `src/lib/engine/scorer.ts:228-309`):** `enterprise = 1.5`, `default = 1.0`; same `authorId` counts once per cluster using maximum severity weight under lens $L$ and `enterprise` multiplier if any of their signals in the cluster is `enterprise`.
- **Two-Stage Effort $E_0 / E_1$ (`src/lib/constants.ts:103-118`, `src/lib/engine/scorer.ts:76-176`):** Base brackets `1–2 -> 1.0`, `3–4 -> 1.5`, `5–6 -> 2.0`, `7+ -> 2.5`; modifiers `+1.5` DB/Schema, `+1.0` Auth/Billing/Middleware, `+0.5` Full-Stack span; strictly clamped to `[1.0, 5.0]`.
- **Agent Readiness (`src/lib/constants.ts:125-131`, `src/lib/engine/compiler.ts:34-104`):** `25` (option selected) `+ 20` (all paths verified) `+ 40` (proportional Decision Gates, or `40` if 0 gates) `+ 15` (verified evidence & acceptance criteria) `= 100%`.
- **Isomorphism & Zero Billing:** `src/lib/engine/*.ts` contains zero `node:*` or Node built-in imports (including pure synchronous FIPS 180-4 `sha256HexSync` in `deduper.ts:84-164`). Zero billing, Stripe SDK, paywall, or usage-counter code exists in the application.

### Domain 6: All 4 Local Agent Bridge Guardrails (`/api/local-bridge/launch`)
1. **Guardrail 1 — Dev-Only & Loopback Enforcement (`launch/route.ts:55-81,155-188`, `crypto.ts:386-391`):** Hard-disabled unless `ENABLE_LOCAL_AGENT_BRIDGE === "true"` AND `NODE_ENV !== "production"`; rejects non-loopback `Host`, `x-forwarded-for`, `x-real-ip`, and `x-forwarded-host` with HTTP `403`.
2. **Guardrail 2 — Per-Session Constant-Time Bearer Auth (`launch/route.ts:193-207`, `crypto.ts:397-429`):** Compares bearer token against encrypted session cookie's `localBridgeToken` via `crypto.timingSafeEqual` over SHA-256 digests and raw buffers; rejects missing/invalid tokens with HTTP `401`.
3. **Guardrail 3 — Realpath Root & Slug Containment (`launch/route.ts:19,222-371`):** Validates `TARGET_REPO_DIR` via `fs.realpath`, enforces exact directory equality when `body.targetRepoDir` is provided, enforces `SAFE_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/`, verifies `.claude/specs/<slug>.md` remains strictly inside `realTargetDir`, blocks symlinks via `fs.lstat`, and caps spec size at `250 KB`.
4. **Guardrail 4 — Static File Path Argument & `shell: false` (`launch/route.ts:103-149,376-403`):** Writes spec markdown to disk and invokes `spawn("claude", ["Implement the verified specification at .claude/specs/<slug>.md"], { cwd: realTargetDir, shell: false, detached: true, stdio: "ignore" })` without passing raw markdown or shell syntax as CLI arguments.

---

## 3. Security Remediations Applied During Audit

Four defense-in-depth gaps were uncovered during line-by-line review and patched immediately:

1. **Client-Side Consumer OAuth Parity (`src/hooks/useBYOKKeys.ts:15-37`):**  
   *Finding:* `validateBYOKKey` previously matched only `/^sk-ant-o(?:at|rt)/i`, allowing `CLAUDE_CODE_OAUTH_TOKEN=...` or `sk-ant-sid...` to be saved into `sessionStorage` before server rejection.  
   *Fix:* Aligned `FORBIDDEN_CONSUMER_OAUTH_PATTERNS` identically with `src/lib/llm/structuredClient.ts` (`sk-ant-oat`, `sk-ant-ort`, `sk-ant-sid`, `sessionKey=sk-ant-sid`, `CLAUDE_CODE_OAUTH_TOKEN`, with optional leading `Bearer ` stripping).
2. **Bidirectional Snapshot Scope Enforcement (`src/lib/db/firestore.ts:284-324`):**  
   *Finding:* `readRepoSnapshotWithTenantCheck` enforced prefix checks only when `workspace.repoSource === "oauth"`, leaving `public` and `local` workspaces without defensive prefix validation on `workspace.repoSnapshotPath`.  
   *Fix:* Enforced strict prefix confinement for all three modes (`public` $\to$ `publicRepoSnapshots/`, `oauth` $\to$ `users/${githubUserId}/repoSnapshots/`, `local` $\to$ `users/local-dev/repoSnapshots/`) and rejected `..` traversal segments with `TenantIsolationError`.
3. **Workspace `repoSource` Binding Check on Indexing (`src/app/api/repos/index/route.ts:132-140`):**  
   *Finding:* `POST /api/repos/index` did not verify that `body.repoSource` matched the referenced workspace's `repoSource` before updating `repoSnapshotPath`.  
   *Fix:* Added explicit `ws.repoSource !== body.repoSource` check returning HTTP `400 REPO_SOURCE_MISMATCH`.
4. **Extended Reverse-Proxy Loopback Guard (`src/app/api/local-bridge/launch/route.ts:55-81`):**  
   *Finding:* Guardrail 1 inspected `Host` and `x-forwarded-for`, but not `x-real-ip` or `x-forwarded-host`.  
   *Fix:* Extended `hasNonLoopbackForwardedIp` to reject non-loopback `x-real-ip` and `x-forwarded-host` headers with HTTP `403 LOCAL_BRIDGE_EXTERNAL_FORBIDDEN`.

---

## 4. Automated Verification Results

| Verification Check | Command | Result |
| :--- | :--- | :--- |
| Compliance Audit Regression Suite | `npx vitest run src/lib/security/__tests__/complianceAudit.test.ts` | **PASS** (15/15 tests) |
| Full Automated Test Suite | `npx vitest run` | **PASS** (15/15 test files, 147/147 tests) |
| TypeScript Strict Typecheck | `npx tsc --noEmit` | **PASS** (0 errors) |
| ESLint Check | `npm run lint` | **PASS** (0 warnings, 0 errors) |
