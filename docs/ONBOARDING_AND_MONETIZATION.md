# Onboarding & Monetisation — Implementation Spec

Status: design locked 2026-12-19. Supersedes [`VERTEX_PAYMENT_PLAN.md`](VERTEX_PAYMENT_PLAN.md) (mock card flow) and the "no billing" clauses of MASTER_PLAN §5 / README "Non-goals".

**Goal.** A first-time visitor pastes feedback (or loads a sample, or opens the demo), sees a ranked list of real problems in under a minute with no sign-in and no key, writes one free spec, and meets a paywall that quotes their own numbers. Pro is bought through Stripe Checkout in test mode and unlocks the exact action the user was blocked on.

**Rules for implementers (read first).**
1. Edit only the files your workstream owns (§9). If you are blocked by another workstream's file, write it down in your report. Do not fix it yourself.
2. During Phase 1, `tsc` errors in files owned by another workstream are expected. Your own files must type-check against the contracts in §8. Run your own tests with `npx vitest run <paths>`. The full gate runs in Phase 2.
3. AGENTS.md hard rules still apply: no `console.*`, no `localStorage`, no `node:*` in `src/lib/engine/*`, tenant-scoped Firestore paths, smallest diff, reuse existing helpers (`runDocTransaction`, `readDoc`/`writeDoc`, `buildCookieOptions`, `parsePublicGitHubRepoUrl`, `redactSecrets`, `ModalShell`, `Button`, `Badge`, `Card`, `ProgressBar`, `MonoText`).
4. Copy in this doc is final. Use it word for word, including typographic quotes and apostrophes (’).
5. UI follows Paper & Ink ([`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md)): semantic colour only, mono + `tabular-nums` for numbers, ids, paths and prices, and Newsreader (`font-display`) only for headlines and quotes.

---

## 1. Decisions at a glance

| Topic | Decision |
|---|---|
| Hero action | Paste feedback (+ optional public repo URL), then **See what to build**. No sign-in, no key. The hero also offers **Try with sample feedback** (prefill) and **Explore a demo project**. |
| Hosted AI | Server Vertex AI via ADC (provider id stays `vertex` internally; the UI calls it "SignalSpec AI"). It is the automatic fallback when the request has no BYOK key, passcode or saved account key. It is never selectable as a BYOK provider. |
| Credit unit | **1 credit = 1 spec** = one non-cached `POST /api/clusters/[id]/solve` on hosted AI. Analysis (index, run, rebuild) costs no credits but has daily fair-use caps. BYOK, the saved account key, cached solutions and the demo never consume anything. |
| Allowances | Anonymous: 1 spec per anon session. Free (signed in): 3 specs per UTC calendar month, including specs used anonymously before sign-in. Pro: 100 specs per billing month, plus top-up packs of 50 specs for $10 (Pro only, never expire). |
| Abuse/cost caps | Per-actor daily analysis caps, an anon per-IP-hash daily cap (so clearing cookies doesn't help), and separate global daily caps for free and Pro hosted actions (§2.3). Free and anon use Gemini Flash for both model tiers. |
| Plans | Free: 1 project, public repos, copy/download spec. Pro ($29/mo): unlimited projects, private repos, background ingestion + digest, one-click GitHub issue / Claude Code command, 100 specs. BYOK is always free. |
| Paywall moments | (a) Anon second **Ship this** → "That was your free spec." (b) Free out of specs. (c) Pro out of specs → top-up. (d) Pro features: **Watch my feedback**, private repo, second project, one-click handoff. All of these use one `UpgradeModal` that quotes the user's own numbers. |
| Stripe | No SDK. Plain `fetch` to the REST API with form encoding. Checkout Sessions with inline `price_data`. **No webhook**: a confirm route retrieves the session server-side. Subscription renewal and cancellation are checked lazily when the period ends. One new secret: `STRIPE_SECRET_KEY` (must start with `sk_test_`). |
| Customer portal | `POST /v1/billing_portal/sessions` needs the test-mode portal settings saved once in the Stripe dashboard (ops step). If Stripe refuses, the route returns 503 `PORTAL_UNAVAILABLE` and the UI shows an inline note. |
| Stripe unset (local) | Upgrade buttons are disabled with "Billing isn’t set up on this server." There is no dev bypass. |
| Mock Vertex checkout | Deleted: card panel, routes, entitlement cookie and account entitlement doc. Pro and credits replace it (§5). |
| Anonymous projects | They use the existing anon workspace (`ownerType: "anon"`, 24 h TTL, encrypted anon cookie) and render in the normal `/projects/[id]` shell. On GitHub sign-in, every anon workspace of that session is **claimed** (owner fields rewritten; subcollections untouched) and anon spec usage is carried into the account. |
| No repo | Analysis runs repo-less: issues are ranked with quotes, and files show as "Connect a repo to see the files this touches". **Ship this** asks for a public repo URL, then re-runs the analysis in a new project with that repo (§6.3). |
| Demo | `/projects/demo-dub?entry=demo` becomes a 3-step coach-mark tour (Issue → Approach → Ship) that replaces the replay toast. It costs zero LLM calls. No extra sample datasets: one live sample prefill plus the precomputed demo is enough. |
| Jargon | The first-run surfaces (landing, try box, progress, aha, upgrade) never say Decision Gate, Readiness, BYOK, provider or model. The issue detail chapters stay unchanged to avoid test churn. Disabled "coming soon" connectors are removed from the handoff panel. |

---

## 2. Credit model

### 2.1 What is metered

| Action | Route | Hosted (no key) | BYOK / saved key / passcode |
|---|---|---|---|
| Index a repo | `POST /api/repos/index` | 1 **analysis** action (daily caps) | free, unmetered |
| Analyse feedback | `POST /api/signals/run` | 1 analysis action | free |
| Rebuild issues | `POST /api/projects/[id]/rebuild` | 1 analysis action | free |
| Write a spec | `POST /api/clusters/[id]/solve` (cache miss only) | **1 credit** + 1 action on the global cap | free |
| Background tick | `POST /api/internal/ingest-tick` | Pro only, 1 action on the global Pro cap per project run | saved key: Pro only, unmetered |
| Demo project | — | never calls an LLM | — |

Solve debits the credit **before** the SSE stream opens. It refunds the credit if the stream ends without emitting `stage_complete` for `stage_4`, whether from an error, an abort or a timeout. Daily caps are never refunded.

### 2.2 Ledgers

- **Signed in:** `users/{githubUserId}/billing/account` (`BillingAccountDoc`). A spec draws from the period allowance first, then from `topUpCredits`.
  - Free period: when `nowMs >= periodEndsAt`, set `periodCreditsUsed = 0` and `periodEndsAt` = the start of the next UTC month. This happens on read and is persisted.
  - Pro period: `periodEndsAt` = fulfilment time + 1 calendar month. When it lapses, the server calls `GET /v1/subscriptions/{id}`. If the status is `active`, `trialing` or `past_due`, it advances `periodEndsAt` by whole months until it is in the future and resets used to 0. Any other status downgrades to Free and keeps `topUpCredits`. If Stripe is unset or the call fails, nothing changes and the check retries on the next read.
- **Anonymous:** `anonUsage/{anonSessionId}` (`AnonUsageDoc`). The allowance is 1, with no reset because the session dies after 24 h.
- **Claim on sign-in:** if `anonUsage.claimedBy === null`, add `specsUsed` to the account's `periodCreditsUsed`, capped at the allowance, then set `claimedBy`. This is why the anon modal says "Sign in free for 2 more specs".

### 2.3 Fair-use caps (`BILLING` in `constants.ts`; buckets in `rateLimits/*`; 24 h window; reuse `evaluateBucket`)

| Bucket doc | Applies to | Cap/day |
|---|---|---|
| `rateLimits/hosted_analysis_{actorKey}` | analysis actions; `actorKey` = `gh_{uid}` or `anon_{anonSessionId}` | anon 6 · free 6 · pro 60 |
| `rateLimits/hosted_ip_{ipHash}` | anon only, analysis + spec | 10 |
| `rateLimits/hosted_global_free` | anon + free, analysis + spec | 30 |
| `rateLimits/hosted_global_pro` | Pro, analysis + spec + background | 60 |

When a cap is hit, the server returns 429 `HOSTED_AI_DAILY_LIMIT`. When credits run out, it returns 402 `CREDITS_EXHAUSTED`. If there is neither a GitHub nor an anon session, it returns 401 `SIGN_IN_REQUIRED`.

Cost: with `gemini-3-flash-preview` for both tiers, the worst case is about $0.03–0.05 per action, so roughly $1/day at the free cap. That fits a judging window under the existing $10/mo budget alert. After judging, lower `GLOBAL_FREE` and the other caps (a one-line constant change). Pro uses the default Vertex models (`gemini-3-flash-preview` / `gemini-3.1-pro-preview`). Its 60/day global cap exists because anyone can "buy" Pro with the test card.

---

## 3. Plan gates (all server-enforced; the client mirrors them only for UX)

| Gate | Where | Response when not Pro |
|---|---|---|
| Second project | `POST /api/projects`, `POST /api/try` (signed in) | 402 `{ code: "PRO_REQUIRED", feature: "projects" }` if `listProjectsForUser(uid).length >= BILLING.FREE_PROJECT_LIMIT` (excluding `fromProjectId` in `/api/try`) |
| Private repo | `POST /api/projects` (any `repoSource: "oauth"`), `POST /api/projects/[id]/repos` (oauth), `POST /api/workspaces` (oauth) | 402 `feature: "private_repos"` |
| Background ingestion | `ingest-tick` `runProject` before resolving a model | skip with `skipReason: "plan_required"`, 1 h backoff, status `skipped_plan` |
| Top-up pack | `POST /api/billing/checkout` `kind: "topup"` | 402 `feature: "topup"` |
| One-click handoff | `DualHandoffPanel` (client only: it builds a URL or a string from data the user already has) | opens UpgradeModal `feature: "handoff"` |

Existing data is grandfathered. Projects or private repos a Free user already has keep working. Only new creations are gated.

---

## 4. Stripe architecture (test mode only)

File: `src/lib/billing/stripe.ts` (server only). It is the only file allowed to contain `api.stripe.com`.

- **Key guard.** `STRIPE_SECRET_KEY` is read on every call.
  - Unset → `StripeNotConfiguredError` (503 `BILLING_NOT_CONFIGURED`).
  - Starts with `sk_live_` or `rk_live_` → `StripeLiveKeyRefusedError` (503 `STRIPE_LIVE_KEY_REFUSED`). `fetch` is never called.
  - Must otherwise match `/^sk_test_[A-Za-z0-9]+$/`, or it is treated as not configured.
  - `isStripeConfigured()` returns true only when the key matches.
- **Transport.** `fetch(\`${STRIPE_API_BASE}${path}\`, { method, headers: { Authorization: \`Bearer ${key}\`, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params), signal: AbortSignal.timeout(15_000) })`. Do not send `Stripe-Version`: only stable fields are read (listed below). A non-2xx response throws `StripeRequestError` (502 `STRIPE_ERROR`) with the generic message `Stripe request failed (HTTP {status}).` Stripe's text is never echoed or logged.
- **`createCheckoutSession({ kind, githubUserId, customerId, successUrl, cancelUrl })`** → `POST /checkout/sessions` → returns `{ id, url }`. Form fields:

| Field | `pro` | `topup` |
|---|---|---|
| `mode` | `subscription` | `payment` |
| `line_items[0][price_data][currency]` | `usd` | `usd` |
| `line_items[0][price_data][unit_amount]` | `2900` | `1000` |
| `line_items[0][price_data][product_data][name]` | `SignalSpec Pro` | `SignalSpec · 50 specs` |
| `line_items[0][price_data][recurring][interval]` | `month` | — |
| `line_items[0][quantity]` | `1` | `1` |
| `client_reference_id`, `metadata[githubUserId]` | uid | uid |
| `metadata[kind]` | `pro` | `topup` |
| `customer` | if `customerId` | `customerId` (always present: top-up is Pro-only) |
| `success_url` | `{APP}/billing/return?session_id={CHECKOUT_SESSION_ID}&resume={enc(resume)}` | same |
| `cancel_url` | `{APP}{resume}` | same |

  `APP` = `process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin` with trailing `/` stripped, as in the auth callback. `{CHECKOUT_SESSION_ID}` stays literal (URLSearchParams percent-encodes it, and Stripe decodes it).
- **`retrieveCheckoutSession(id)`** → `GET /checkout/sessions/{id}`. Call it only when `id` matches `/^cs_test_[A-Za-z0-9]+$/` (otherwise 400 `INVALID_SESSION_ID`). Fields read: `status`, `payment_status`, `mode`, `client_reference_id`, `metadata.kind`, `customer`, `subscription`, `livemode`.
- **`getSubscriptionStatus(id)`** → `GET /subscriptions/{id}` → `status`.
- **`createPortalSession(customerId, returnUrl)`** → `POST /billing_portal/sessions` (`customer`, `return_url`) → `{ url }`. Any Stripe error maps to 503 `PORTAL_UNAVAILABLE`.

**Fulfilment (`POST /api/billing/confirm`).** Require a GitHub session, then retrieve the session and check, in this order:
1. `livemode === true` → 400 `STRIPE_LIVE_MODE_REFUSED`.
2. `client_reference_id !== uid` → 403 `CHECKOUT_FORBIDDEN`.
3. `status !== "complete" || payment_status !== "paid"` → 409 `CHECKOUT_INCOMPLETE`.

Then call `fulfillCheckout` in one `runDocTransaction`. If `users/{uid}/checkoutSessions/{sessionId}` already exists, it returns the current status (idempotent, 200). Otherwise it writes `{ kind, fulfilledAt }` and updates the account:
- `pro` → `plan: "pro"`, `periodCreditsUsed: 0`, `periodEndsAt: addOneMonth(now)`, `stripeCustomerId`, `stripeSubscriptionId`.
- `topup` → `topUpCredits += 50`, and sets `stripeCustomerId` if it is missing.

After a `pro` fulfilment, call `resumeProjectsForNewModel(uid, "KEY_INVALID")` so paused and plan-skipped projects are picked up by the next tick.

Card data never reaches our servers: there are no card fields anywhere in `src/`.

---

## 5. Mock Vertex checkout: removal list

Hosted AI is now credit- and plan-gated, so the mock card flow goes entirely.

| Delete | Owner |
|---|---|
| `src/app/api/billing/mock-checkout/route.ts`, `src/app/api/billing/entitlement/route.ts`, `src/lib/payments/mockCheckout.ts`, `src/lib/payments/__tests__/mockCheckout.test.ts` | WS-A |
| `crypto.ts`: `createVertexEntitlementPayload`, `readVertexEntitlement`, `writeVertexEntitlementCookie`, `isValidVertexEntitlementPayload` | WS-A |
| `llmCredentials.ts`: `saveAccountVertexEntitlement`, `getAccountVertexEntitlementState`, `getAccountVertexEntitlement`, `vertexEntitlementPath` | WS-A |
| `structuredClient.ts`: `VertexPaymentRequiredError` and the `rawProvider === "vertex"` branch (a vertex header without a key is now treated as "no key"); `backgroundContext.ts`: `resolveAccountVertexContext` | WS-B |
| `src/components/modals/MockCheckoutPanel.tsx`, `src/hooks/useVertexEntitlement.ts`; the vertex provider in `BYOKSettingsModal` / `useBYOKKeys`; the `vertexEntitled` prop of `SavedKeyCard` | WS-C |
| `useAccountKey.ts`: `isVertexEntitled`, `hasInteractiveModel`, `buildFallbackLLMHeaders`, `InteractiveModelInput` | WS-E |
| Types/constants: `VertexEntitlementPayload`, `VertexEntitlementStatus`, `AccountVertexEntitlementStatus`, `SESSION_COOKIES.VERTEX_ENTITLEMENT_COOKIE` / `_TTL_MS`, `BackgroundErrorCode` `"VERTEX_EXPIRED"`, `processingMode` `"vertex"` | Phase 2 |

Existing `users/{uid}/entitlements/vertex` docs and old cookies are simply ignored. No migration is needed (all of it was test-mode). Keep `ACCOUNT_COLLECTIONS.ENTITLEMENTS` until Phase 2, then remove it.

---

## 6. Anonymous path

### 6.1 Flow
1. TryBox `POST /api/try { rawText, repoUrl? }`. The server creates an anon workspace (it reuses or creates the anon cookie, as `POST /api/workspaces` does) or a GitHub project if the user is signed in. It stores the feedback (`storeManualFeedbackItems`) and makes no LLM call.
2. The client navigates to `/projects/{projectId}?entry=try`. `WorkspaceShell` renders `FirstRunProgress`, which streams `POST /api/repos/index` (only if a repo is attached and not indexed) and then `POST /api/signals/run { workspaceId }`. Both are hosted analysis actions.
3. When the issues are ready, `AhaSummary` shows. **Ship this** → `/projects/{id}/issues/{cl}?resume=solve` → solve (1 credit).
4. Second **Ship this** → the client sees `credits.remaining === 0` → UpgradeModal (credits variant). The server enforces the same limit with 402.

### 6.2 Server changes this needs (WS-B unless noted)
- `WorkspaceShell` stops requiring auth for non-demo projects. `GET /api/workspaces/[id]` already authorises anon owners by cookie.
- `/api/signals/run`: return `REPO_NOT_INDEXED` only when `workspace.repos.length > 0` and none are indexed.
- `lib/ingest/core.ts`: when `workspace.repos.length === 0`, use a local `EMPTY_REPO_GRAPH: RepoGraph`.
  - `repoFullName`, `defaultBranch`, `commitSha`: `""`.
  - `indexerVersion`: the existing constant.
  - Numbers: 0. Arrays: `[]`.
  - `dataModelSummary`: `"No repository connected."`
  - `productCapabilityMap`: empty per its type.
  - Set `normalizeMappedModule = () => ""`, and verify that empty modules are dropped (via `dedupeStrings`) so issues get `mappedModules: []`.
  - Keep returning `repo_not_indexed` when repos are attached but none are indexed.
- `/api/repos/index` already accepts anon owners of a project. Do not change its access logic.
- Claim (WS-A): in `api/auth/github/callback`, after the session is built, run `const anon = readAnonSession(req); if (anon) await claimAnonSession(anon.anonSessionId, githubUserId).catch(() => {});`.
  - `claimAnonSession` calls the new `claimAnonWorkspaces(anonSessionId, githubUserId)` in `firestore.ts`. That function finds workspaces with an equality query (`ownerType == "anon"`, `ownerId == anonSessionId`) and, for each unexpired one, sets `ownerType: "github"`, `ownerId: uid`, `expiresAt: null`, `updatedAt`.
  - It then merges `anonUsage` (§2.2).
  - The Free project limit is not applied to claims.

### 6.3 No repo → connect later
`ConnectRepoDialog` posts `POST /api/try { fromProjectId, repoUrl }`. The server:
1. checks ownership (`getWorkspaceWithAccessCheck`) and that the old project has 0 repos;
2. copies its feedback items (`listFeedbackItems` → `rows` with `text`, `authorId`, `segment`, `sourceLabel`) into a new project with the repo;
3. deletes the old project if it is GitHub-owned (`deleteProject`). Anon ones simply expire.

The client then navigates to the new project with `?entry=try`. Analysis is free, so the user loses nothing.

---

## 7. Screens & copy

### 7.1 Landing (`src/app/page.tsx`)
Section order: Hero (headline, subhead, TryBox) → `HeroVisual` (keep) → How it works → Why (keep) → **Pricing** (`id="pricing"`) → Privacy → closing CTA (keep). Header nav: `How it works · Pricing · Privacy`. The header CTA stays **Try the demo**.

- **Headline:** `See what your customers need built next.`
- **Subhead:** `Paste your customer feedback. SignalSpec ranks the problems by how many customers they cost you, backs each one with real quotes, maps it to the files in your repo, and writes the spec your coding agent needs. Free to try, no sign-up.`
- **STEPS:**
  1. `Paste feedback` — `Support chats, reviews, call notes, emails. No sign-up and no API key.`
  2. `See what to build` — `Problems ranked by how many customers they cost you, each with verbatim quotes and the files it touches.`
  3. `Ship the fix` — `Get a ready-to-build spec for Claude Code, Cursor or a GitHub issue.`
- **PROMISES[1]:** title `Bring your own key, free forever`, body `Prefer your own Anthropic, OpenAI or Gemini key? It’s free on every plan, never uses credits, and stays in your browser tab unless you save it.`

### 7.2 TryBox (`id="try"`, inside the hero)
```
┌ Card ─────────────────────────────────────────────────────────────────┐
│ Customer feedback                                                     │
│ ┌───────────────────────────────────────────────────────────────────┐ │
│ │ Paste support chats, reviews, call notes… one message per line.   │ │  textarea, 7 rows
│ └───────────────────────────────────────────────────────────────────┘ │
│ GitHub repo (optional)  [ https://github.com/owner/repo            ] │  mono input
│ [ See what to build → ]   Try with sample feedback · Explore a demo project │
│ Free · no sign-up · your first spec is on us                          │  text-meta fg-subtle
└───────────────────────────────────────────────────────────────────────┘
```
- The primary button is disabled until the textarea has ≥ `TRY_LIMITS.MIN_FEEDBACK_CHARS` (40) trimmed characters.
- If the repo URL is non-empty, validate it against `GITHUB_PUBLIC_REPO_REGEX` on blur and on submit. Error: `Use a public repo like https://github.com/owner/repo`.
- If the byte length is > `STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES`, show `That’s more than 150 KB. Paste a smaller batch.`
- While the request is in flight, the button reads `Setting up…` (disabled).
- **Try with sample feedback** (ghost button) fills `SAMPLE_FEEDBACK` + `SAMPLE_REPO_URL`, moves focus to the primary button, and announces through `aria-live`: `Sample loaded: 10 messages from Dub customers.` It does not auto-submit.
- **Explore a demo project** is a link to `/projects/demo-dub?entry=demo`.
- Responses:
  - 201 → `router.push(\`/projects/${projectId}?entry=try\`)`.
  - 402 → `openUpgrade({ variant: "feature", feature: "projects", resume: "/" })`.
  - Other errors → render `error` from the JSON in `role="alert"` (danger tone), with fallback `Something went wrong. Try again.`

### 7.3 First-run progress (`FirstRunProgress`, main column; the rail is hidden while it runs)
```
┌ Card (max-w-[640px], centered) ──────────────────────────────────┐
│ Reading your feedback                       font-display 26px    │
│ Usually under a minute. Keep this tab open.  text-meta subtle    │
│ ████████████░░░░░░░░  62%                    ProgressBar info    │
│ ✓ Reading dubinc/dub                         (only if a repo)    │
│ ◌ Pulling out what customers said            ← active: spinner + │
│     Extracting signals from batch 1/1…         progress.detail   │
│ ○ Grouping and ranking issues                                    │
└──────────────────────────────────────────────────────────────────┘
```
- Overall percent: index takes 0–35 (`p * 0.35`), and the run takes 35–100 (`35 + p * 0.65`). Without a repo, the run takes 0–100.
- The "Pulling out" row is active for `stage_1` progress, and "Grouping" for `stage_2`.
- Errors: show `error.message` with buttons `Try again` (restarts the failed step) plus:
  - `HOSTED_AI_DAILY_LIMIT` → `Use your own API key` (dispatches `OPEN_BYOK_EVENT`).
  - `CREDITS_EXHAUSTED` / `PRO_REQUIRED` → `See plans` (`openUpgrade`).
- When `signals/run` completes: call `onDone()` (the parent runs `refreshWorkspace()`) and `notifyBillingChanged()`.

### 7.4 Aha screen (`AhaSummary`)
It renders in main when there is no `issueId` and `rankedClusters.length > 0`. It is also rendered inside the rail with `xl:hidden` on small screens. It replaces "Select an issue to solve it."
```
4 issues from 24 quotes                               [ 1 of 1 free spec left ]
Ranked by how many customers each one costs you. Every quote is verbatim.

┌ Card ───────────────────────────────────────────────────────────────────┐
│ #1  Link analytics drop to zero on custom domains          8.42  mono   │
│     9 customers · Churn risk (Badge warning)                            │
│     “We moved to our own domain and the click charts went to zero.”     │  .quote serif
│     — derek.shaw@meridiancloud.io · [S-04]                              │  CitationChip
│     Touches  apps/web/lib/analytics.ts · apps/web/app/… · +3            │  MonoText ×2 + count
│                                                   [ Ship this → ]       │  primary on #1
└─────────────────────────────────────────────────────────────────────────┘
(#2, #3: same card, “Ship this” secondary.)   See all issues in the list.  (xl only: “in the list”)
┌ Card, sunken ─────────────────────────────────────────────── [Pro] ┐
│ Keep this list current                                              │
│ New feedback changes the ranking. Pro re-checks it every 15 minutes │
│ and tells you what changed since your last visit.                   │
│                                              [ Watch my feedback ]  │
└─────────────────────────────────────────────────────────────────────┘
```
- Show the top 3 by `rankedClusters` (active lens).
- Score: `priorityScore.toFixed(2)`. Customers: `effectiveAccountCount` (`customer`/`customers`). Badge: the dominant signal type's label, as the rail shows it.
- Quote: the first verified signal of the cluster, in `signalIds` order.
- Files: the first 2 of `mappedModules` (`splitRepoPath` for display) plus `+N`. If `mappedModules` is empty, show `Connect a repo to see the files this touches.` (text-meta subtle).
- Headline: `{issues} {issue|issues} from {quotes} {quote|quotes}`, where quotes = verified, non-excluded signals (`activeSignalCount`).
- **Ship this:**
  - Project has repos → `router.push(\`/projects/${id}/issues/${cl}?resume=solve\`)`.
  - No repos → open `ConnectRepoDialog`.
- **Watch my feedback:**
  - Pro → hidden. `BackgroundStatus` shows "Watching" instead.
  - Not Pro → `openUpgrade({ variant: "feature", feature: "background", resume: \`/projects/${id}?resume=watch\`, stats })`.
  - Pro with no repo → the card reads `Connect a repo to start watching.`, and the button `Connect a repo` opens `ConnectRepoDialog`.

### 7.5 ConnectRepoDialog (`ModalShell size="sm"`)
- **Title:** `Which repo should the spec use?`
- **Description:** `SignalSpec reads the repo (read-only) to name the real files each fix touches. We’ll re-rank your issues with your code in view.`
- **Input:** label `Public GitHub repo`, placeholder `https://github.com/owner/repo`.
- **Primary:** `Re-run with this repo`. **Ghost:** `Cancel`.
- **Footnote link:** `Private repo? That’s on Pro.`, which calls `openUpgrade({ variant: "feature", feature: "private_repos", resume })`.
- Errors render inline.

### 7.6 Workspace header additions (WorkspaceShell)
- `<CreditMeter>` sits left of **Add feedback** (not in the demo).
- Anon project: a link-button `Save this project` → `/api/auth/github/login?returnTo={here}`, with `title="Projects you start without signing in are kept for 24 hours."`.
- Repo-less project with an issue open: a Card above the Approach chapter reads `Connect a repo to write this spec.`, with a `Connect a repo` button that opens `ConnectRepoDialog`.
- Toasts (reuse `runToast`):
  - `unlocked=pro` → `You’re on Pro. 100 specs a month, private repos and feedback watching are on.`
  - `unlocked=credits` → `50 specs added.`
  - `resume=watch` and the user is Pro → `Watching your feedback. New items are processed every 15 min.`

### 7.7 UpgradeModal (`ModalShell size="md"`, mounted by `GlobalModalsHost` on `OPEN_UPGRADE_EVENT`)
`{issues}`/`{quotes}` come from `detail.stats`. If `stats` is absent, drop the sentence that contains them. `{date}` is `periodEndsAt` formatted `MMM d` (en-US, UTC).

| Plan · variant | Title | Body | Primary | Secondary |
|---|---|---|---|---|
| anon · credits | `That was your free spec.` | `You have {issues} issues from {quotes} quotes. Sign in free for 2 more specs this month, or go Pro for 100 a month and keep this list current every 15 minutes.` | `Sign in and go Pro — $29/mo` → checkout `pro` | `Sign in for 2 more free specs` → login `returnTo=resume` |
| free · credits | `You’ve used your 3 free specs this month.` | `You still have {issues} issues from {quotes} quotes to work through. Pro gives you 100 specs a month and keeps this list current every 15 minutes. Free specs reset on {date}.` | `Upgrade to Pro — $29/mo` | `Use my own API key` |
| pro · credits | `You’ve used this month’s 100 specs.` | `Add 50 more now, or use your own API key — it’s always free. Your specs reset on {date}.` | `Buy 50 specs — $10` → checkout `topup` | `Use my own API key` |
| any · `background` | `Keep this list current.` | `You have {issues} issues from {quotes} quotes. Pro re-checks new feedback every 15 minutes and tells you what changed since your last visit.` | see below | `Not now` |
| any · `private_repos` | `Private repos are a Pro feature.` | `Connect private GitHub repos so every spec names the real files it touches. Access is read-only and source code is never stored.` | | `Not now` |
| any · `projects` | `Free includes one project.` | `Pro gives you unlimited projects, each with up to 5 repos.` | | `Not now` |
| any · `handoff` | `Ship in one click with Pro.` | `Pro opens a ready-to-go GitHub issue or copies the Claude Code command for you. Copying the spec stays free.` | | `Not now` |

- **Feature primary:** anon → `Sign in and go Pro — $29/mo`; free → `Upgrade to Pro — $29/mo`.
- **Checklist** (every row except pro · credits), each item with a success-tone `Check` icon: `100 specs a month` · `Private repos and unlimited projects` · `Watches your feedback every 15 min` · `One-click GitHub issue and Claude Code`.
- **Footer** (text-meta subtle): `Stripe test mode · card 4242 4242 4242 4242 · no real charge. Your own API key is always free.`
- **Links:**
  - Checkout = `/billing/checkout?kind={pro|topup}&resume={enc(resume)}`.
  - Login = `/api/auth/github/login?returnTo={enc(resume)}`.
  - `Use my own API key` closes the modal and dispatches `OPEN_BYOK_EVENT`.
- If `status.stripeConfigured === false`, the primary is disabled and the helper reads `Billing isn’t set up on this server.`

### 7.8 Pricing section (landing)
```
Simple pricing. Your own key is always free.                         (h2)
┌ Free ───────────────────────────┐ ┌ Pro ─────────────────── $29/mo ┐
│ $0                              │ │ 100 specs a month                │
│ ✓ 3 specs a month on us         │ │ ✓ Unlimited projects             │
│ ✓ 1 project, public repos       │ │ ✓ Private repos                  │
│ ✓ Copy or download any spec     │ │ ✓ Watches feedback every 15 min  │
│                                 │ │   + “Since your last visit”      │
│ [ Start free ]  → #try          │ │ ✓ One-click GitHub issue & Claude Code │
└─────────────────────────────────┘ │ [ Go Pro ] → /billing/checkout?kind=pro&resume=%2Fprojects │
                                    └──────────────────────────────────┘
Need more specs on Pro? Add 50 for $10, any time.
A spec is SignalSpec writing 2–3 code-grounded approaches for one issue. Ranking your feedback is free (fair-use daily limit).
Bring your own Anthropic, OpenAI or Gemini key: unlimited and free on every plan.
Payments run in Stripe test mode — use card 4242 4242 4242 4242.
```
The Pro card uses `shadow-raised` and a `Badge tone="info"` reading `Most teams`. Prices are mono `tabular-nums`.

### 7.9 Credit meter (`CreditMeter`, a pill link to `/settings`)
- `usingOwnKey` → `Using your key`.
- anon/free → `{remaining} of {allowance} free {spec|specs} left`.
- pro → `{remaining} {spec|specs} left`.
- When `remaining === 0`, add a warning dot.
- `status === null` → render nothing.
- Numbers are mono `tabular-nums`. Classes: `focus-ring inline-flex h-7 items-center gap-1.5 rounded-full border border-line px-2.5 text-meta text-fg-muted hover:text-fg`.

### 7.10 Settings (`/settings`, standalone page with a minimal header: mark + `← Back to SignalSpec` → `/projects`)
```
Settings                                                          (h1 display-sm)
Plan
┌ Card ─────────────────────────────────────────────────────────────┐
│ Pro · $29/mo                               Renews Jan 19           │
│ Specs this month  ████████░░  86 of 100 left · +50 extra           │
│ [ Buy 50 specs — $10 ]   [ Manage subscription ↗ ]                 │
└────────────────────────────────────────────────────────────────────┘
Your own AI key
┌ Card ─────────────────────────────────────────────────────────────┐
│ Use your Anthropic, OpenAI or Gemini key instead of specs. It’s    │
│ always free and never uses credits.                                │
│ [ Open key settings ]                                              │
└────────────────────────────────────────────────────────────────────┘
```
- **Free:** `Free` · `{remaining} of 3 free specs left · resets {date}` · `[Upgrade to Pro — $29/mo]`.
- **Anon:** `You’re not signed in.` · `[Sign in with GitHub]` (returnTo `/settings`). The key card still renders.
- **Manage subscription:** `POST /api/billing/portal` → `window.location.assign(url)`. On 503, show inline `Subscription management isn’t available right now.` Only rendered when `hasBillingAccount`.
- `?unlocked=pro|credits` → success banner `Welcome to Pro.` / `50 specs added.`
- **Open key settings** dispatches `OPEN_BYOK_EVENT`.

### 7.11 Billing redirect pages (client, wrapped in `<Suspense>`)
- **`/billing/checkout?kind&resume`:** centered Card `Taking you to secure checkout…` + spinner + `Stripe test mode · card 4242 4242 4242 4242`. It calls `POST /api/billing/checkout { kind, resume }`:
  - 200 → `window.location.assign(url)`.
  - 401 → `window.location.assign(\`/api/auth/github/login?returnTo=${enc(location.pathname + location.search)}\`)`.
  - 409 `ALREADY_PRO` → `router.replace(resume)`.
  - 503 → `Billing isn’t set up on this server yet.` + `Back` (to resume).
  - Other → `Checkout couldn’t start. Try again.` + `Try again`.
- **`/billing/return?session_id&resume`:** `Confirming your payment…`. It calls `POST /api/billing/confirm`:
  - 200 → show `You’re on Pro` / `50 specs added` for 1.2 s, call `notifyBillingChanged()`, then `router.replace(resume + (resume.includes("?") ? "&" : "?") + "unlocked=" + (kind === "pro" ? "pro" : "credits"))`.
  - 409 → `Your payment hasn’t gone through yet.` + `Check again`.
  - Other → error message + `Back to SignalSpec`.
- `resume` is sanitised on both pages and on the server (WS-A, reused): it must start with `/`, must not start with `//`, and must not contain `\r`, `\n` or `\\`. Otherwise it becomes `/projects`.

### 7.12 Resume semantics (WorkspaceShell, once per mount after `ws.status === "ready"`)
`resume=solve` (with an issue selected and no solution set) → `requestSolve(issueId)`. `resume=watch` → toast if Pro. `resume=private-repo` → `projects.openSettings(projectId)`. Then `router.replace` to the same path without `resume`/`unlocked`, keeping `entry`.

`requestSolve(clusterId)`:
1. If not `usingOwnKey` and `billing.status?.credits.remaining === 0` → `openUpgrade({ variant: "credits", resume: \`/projects/${id}/issues/${clusterId}?resume=solve\`, stats })`. Stop.
2. Otherwise `solveCluster(clusterId)`. `onError` with status 402 → `openUpgrade(paymentRequiredDetail(...))`. On complete or error → `notifyBillingChanged()`.

Here `usingOwnKey = byok.hasActiveKey || byok.hasPasscode || Boolean(processing.credential && !processing.credential.lastError)`.

### 7.13 Demo tour (`DemoTour`, replaces the replay toast when `isDemo && entry=demo`)
A fixed card at `bottom-5 right-5 w-[340px] rounded-paper bg-surface p-4 shadow-overlay`, showing `{n} of 3` (mono) and `Skip tour` (ghost). Esc closes it. The anchor element gets `ring-2 ring-info-line ring-offset-4 ring-offset-canvas` (classList, removed on step change and on unmount) and `scrollIntoView({ block: "center", behavior: "smooth" })`.

| Step | Anchor | Title | Body | Next action |
|---|---|---|---|---|
| 1 | `[data-cluster-id="{top}"]` | `The loudest problem, ranked` | `{quotes} messages from real customers became {issues} issues. This one costs you the most users, and every quote links back to who said it.` | `Next` → push `/projects/demo-dub/issues/{top}?entry=demo` |
| 2 | `#chapter-approach` | `Pick an approach` | `Each option names the real files it touches, checked against the dubinc/dub repo. Next picks the recommended one.` | `Next` → `onSelectRecommended()` (`ws.selectOptionTier(top, "A")`) |
| 3 | `#chapter-ship` | `Ship it` | `Copy the spec for your coding agent. Pro opens a GitHub issue or the Claude Code command in one click.` | `Try it with my feedback` → `/#try` · `Done` |

---

## 8. Contracts (Phase 0 writes everything in this section)

### 8.1 `src/types/signalspec.ts` (append the section "Billing, credits & onboarding")
```ts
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
```
Additive edits: `skipReason?: "no_model" | "repo_not_indexed" | "plan_required" | null`, and `processingMode` adds `"hosted"`. Removals happen in Phase 2 (§5).

### 8.2 `src/lib/constants.ts`
```ts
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
```
Also add `FIRESTORE_COLLECTIONS.ANON_USAGE = "anonUsage"`, `ACCOUNT_COLLECTIONS.BILLING = "billing"` and `ACCOUNT_COLLECTIONS.CHECKOUT_SESSIONS = "checkoutSessions"`.

### 8.3 Server module signatures (Phase 0 creates these files; WS-A fills the bodies)
`src/lib/billing/hostedAI.ts`
```ts
export class HostedAIError extends Error {
  constructor(readonly status: 401 | 402 | 429,
              readonly code: "SIGN_IN_REQUIRED" | "CREDITS_EXHAUSTED" | "HOSTED_AI_DAILY_LIMIT",
              readonly plan: BillingPlan, message: string) { super(message); this.name = "HostedAIError"; }
}
export interface HostedAIGrant { ctx: LLMExecutionContext; refund: () => Promise<void> }
/** Checks caps, debits a credit for "spec", and returns the hosted Vertex context (plan-specific models). `req` is used only for the anon IP hash. */
export async function consumeHostedAI(p: { req?: NextRequest; githubUserId?: string; anonSessionId?: string;
  kind: HostedAIKind; nowMs?: number }): Promise<HostedAIGrant>;
/** JSON `{ error, code, plan }` with `err.status` (Phase 0 implements this fully). */
export function hostedAIErrorResponse(err: HostedAIError): NextResponse;
```
`src/lib/billing/plan.ts`
```ts
export async function getBillingStatus(v: { githubUserId?: string; anonSessionId?: string }, nowMs?: number): Promise<BillingStatus>;
export async function isProActive(githubUserId: string, nowMs?: number): Promise<boolean>;
/** 402 PaymentRequiredBody `{ code: "PRO_REQUIRED", feature }` (Phase 0 implements this fully). */
export function proRequiredResponse(feature: PlanFeature): NextResponse;
export function sanitizeResumePath(raw: unknown): string; // §7.11 rules, default "/projects" (Phase 0 implements)
```
`proRequiredResponse` messages:
- `private_repos` → `Private repositories are a Pro feature.`
- `projects` → `Free includes one project. Upgrade to Pro for unlimited projects.`
- `background` → `Watching feedback is a Pro feature.`
- `handoff` → `One-click handoff is a Pro feature.`
- `topup` → `Spec packs are available on Pro.`

`HostedAIError` messages:
- `SIGN_IN_REQUIRED` → `Start from the home page to try SignalSpec.`
- `CREDITS_EXHAUSTED`:
  - anon → `You’ve used your free spec. Sign in to get 2 more this month.`
  - free → `You’ve used your 3 free specs this month.`
  - pro → `You’ve used this month’s specs. Add 50 more or use your own API key.`
- `HOSTED_AI_DAILY_LIMIT` → `Free AI is busy today. Try again tomorrow, or add your own API key — it’s always free.`

### 8.4 Client contracts (Phase 0 writes these in full)
- `src/hooks/useBillingStatus.ts`: `useBillingStatus(enabled = true): { status: BillingStatus | null; loading: boolean; refresh(): Promise<void> }` calls `GET /api/billing/status` (`cache: "no-store"`, `credentials: "same-origin"`) and refetches on `BILLING_CHANGED_EVENT`. `notifyBillingChanged()` dispatches that event. Export both from `src/hooks/index.ts`.
- `src/components/billing/openUpgrade.ts`: `openUpgrade(detail: UpgradeRequestDetail): void` dispatches `OPEN_UPGRADE_EVENT`. `paymentRequiredDetail(body: unknown, resume: string, stats?): UpgradeRequestDetail | null` maps a `PaymentRequiredBody` (`CREDITS_EXHAUSTED` → credits; `PRO_REQUIRED` → feature) and returns null otherwise.
- `src/components/billing/CreditMeter.tsx`: `CreditMeter({ status, usingOwnKey = false, className })`, per §7.9.
- New `useAccountKey` API (written by WS-E, consumed by WS-C and WS-D): `ACCOUNT_CHANGED_EVENT` (moved here); `type ProcessingMode = "saved_key" | "hosted" | "none"`; `deriveProcessingMode(credential, isPro)` (not Pro → `none`; healthy credential → `saved_key`; else `hosted`); `useAccountKey(enabled)` is unchanged; `useProcessingMode(enabled = true)` → `{ ...useAccountKey, isPro, mode }`, where `isPro = useBillingStatus(enabled).status?.plan === "pro"`.
- New `resolveInteractiveLLMContext` return type (written by WS-B): `Promise<{ hosted: true } | { hosted: false; ctx: LLMExecutionContext; viaAccount: boolean }>`. Order: request headers → (signed in) saved key → `{ hosted: true }`. Forbidden-token and demo-rate-limit errors are rethrown unchanged.

### 8.5 Firestore
| Path | Doc | Writer |
|---|---|---|
| `users/{uid}/billing/account` | `BillingAccountDoc` | `src/lib/db/billing.ts` only |
| `users/{uid}/checkoutSessions/{cs_test_…}` | `CheckoutFulfillmentDoc` | `fulfillCheckout` |
| `anonUsage/{anonSessionId}` | `AnonUsageDoc` | `consumeHostedAI`, `claimAnonSession` |
| `rateLimits/hosted_*` | existing `RateLimitDoc` | `consumeHostedAI` |
| `workspaces/{id}` | owner fields rewritten on claim | `claimAnonWorkspaces` |

### 8.6 API surface
| Route | Auth | Body → 200 | Errors |
|---|---|---|---|
| `GET /api/billing/status` | any | → `BillingStatus` (`Cache-Control: no-store`) | 500 `BILLING_STATUS_FAILED` |
| `POST /api/billing/checkout` | GitHub | `CreateCheckoutRequest` → `CreateCheckoutResponse` | 400 `INVALID_CHECKOUT_KIND`, 401 `GITHUB_AUTH_REQUIRED`, 402 `PRO_REQUIRED` (topup), 409 `ALREADY_PRO`, 503 `BILLING_NOT_CONFIGURED` \| `STRIPE_LIVE_KEY_REFUSED`, 502 `STRIPE_ERROR` |
| `POST /api/billing/confirm` | GitHub | `ConfirmCheckoutRequest` → `ConfirmCheckoutResponse` | 400 `INVALID_SESSION_ID` \| `STRIPE_LIVE_MODE_REFUSED`, 401, 403 `CHECKOUT_FORBIDDEN`, 409 `CHECKOUT_INCOMPLETE`, 502, 503 |
| `POST /api/billing/portal` | GitHub | → `PortalSessionResponse` (`return_url` = `{APP}/settings`) | 401, 404 `NO_BILLING_ACCOUNT`, 503 `BILLING_NOT_CONFIGURED` \| `PORTAL_UNAVAILABLE` |
| `POST /api/try` | any (creates the anon cookie if missing) | `TryRequest` → 201 `TryResponse` | 400 `INVALID_TRY_REQUEST` \| `EMPTY_FEEDBACK_AFTER_SCRUB` \| `PROJECT_HAS_REPO` \| the existing public-URL error code, 402 `PRO_REQUIRED` (projects), 403/404 (`fromProjectId`), 413 `PAYLOAD_TOO_LARGE` |
| `POST /api/repos/index`, `/api/signals/run`, `/api/projects/[id]/rebuild` | unchanged | unchanged | + 429 `HOSTED_AI_DAILY_LIMIT`, 401 `SIGN_IN_REQUIRED`; − 402 `VERTEX_PAYMENT_REQUIRED` |
| `POST /api/clusters/[id]/solve` | unchanged | unchanged | + 402 `CREDITS_EXHAUSTED`, 429, 401 `SIGN_IN_REQUIRED` |
| `POST /api/projects`, `/api/projects/[id]/repos`, `/api/workspaces` | unchanged | unchanged | + 402 `PRO_REQUIRED` |
| ~~`GET /api/billing/entitlement`~~, ~~`POST /api/billing/mock-checkout`~~ | deleted | | |

Notes on these routes:
- Every billing route sets `dynamic = "force-dynamic"` and `Cache-Control: no-store`.
- `/api/try` stores `sourceLabel: "Pasted feedback"`. Project name: the repo name (`owner/repo` → `repo`), else `My feedback`.
- `/api/try` pre-validates with `scrubFeedbackInput`, the same block `signals/run` uses.

---

## 9. Work breakdown (strict file ownership)

Phases: **P0 contracts** (one agent) → **P1: WS-A, WS-B, WS-C, WS-D, WS-E in parallel** → **P2 integration & QA** (one agent; may touch any file). Test files live in `__tests__/` next to the code.

### P0 — Contracts · backend/mechanical · Claude Sonnet
- **Create:** `src/lib/billing/hostedAI.ts`, `src/lib/billing/plan.ts` (§8.3 signatures; unimplemented bodies `throw new Error("Not implemented (WS-A)")`; fully implement `HostedAIError`, `hostedAIErrorResponse`, `proRequiredResponse`, `sanitizeResumePath`), `src/hooks/useBillingStatus.ts`, `src/components/billing/openUpgrade.ts`, `src/components/billing/CreditMeter.tsx`.
- **Modify (additive only):** `src/types/signalspec.ts`, `src/lib/constants.ts`, `src/hooks/index.ts` (export `useBillingStatus`, `notifyBillingChanged`).
- **Tests:** `src/components/billing/__tests__/creditMeter.test.tsx` (4 copy states + null); `src/lib/billing/__tests__/planHelpers.test.ts` (`sanitizeResumePath`, `proRequiredResponse` body/status).
- **Accept:** `npx tsc --noEmit` and `npm test` pass; no existing behaviour changes.

### WS-A — Billing core, Stripe, claim, infra · backend/mechanical · Gemini Helium
- **Goal:** §2 ledgers and caps, §4 Stripe, §5 server deletions, §6.2 claim, secret wiring.
- **Create:**
  - `src/lib/billing/stripe.ts`
  - `src/lib/db/billing.ts` (`getBillingAccount` with free rollover, `saveBillingAccount`, `getAnonUsage`, `fulfillCheckout`, `claimAnonSession`, `addOneMonth`, `nextUtcMonthStart`, and the transaction helpers used by `consumeHostedAI`)
  - `src/app/api/billing/{status,checkout,confirm,portal}/route.ts`
- **Modify:**
  - fill in `src/lib/billing/hostedAI.ts` and `src/lib/billing/plan.ts`
  - `src/lib/db/firestore.ts`: export `hashIpAddress`, `evaluateBucket`, `RateLimitDoc`; add `claimAnonWorkspaces`; `resumeProjectsForNewModel(uid, pausedCode: "KEY_INVALID")` also clears `skipReason === "plan_required"`
  - `src/lib/db/llmCredentials.ts`, `src/lib/security/crypto.ts` (deletions), `src/app/api/auth/github/callback/route.ts` (claim)
  - `.env.example`: add `# Secret #5b (Optional): Stripe TEST-mode secret key (must start with sk_test_; live keys are refused)` and `STRIPE_SECRET_KEY=`
  - `deploy.sh`: add `"STRIPE_SECRET_KEY"` to `OPTIONAL_SECRETS`
  - `infra/terraform/variables.tf`: add `STRIPE_SECRET_KEY` to the `active_optional_secrets` validation list and message
  - `infra/terraform/terraform.tfvars`: leave unchanged (ops adds the key after creating the secret version)
- **Delete:** §5 rows marked WS-A.
- **Tests:**
  - rewrite `src/app/api/__tests__/billingRoutes.test.ts`: status for anon/free/pro; checkout 401/402/409/503/live-key 503 with `fetch` never called; params posted to Stripe (form body contains `mode=subscription`, `unit_amount`, `recurring`, `client_reference_id`, encoded `{CHECKOUT_SESSION_ID}`); confirm happy/idempotent/forbidden/incomplete/livemode; portal 404/503
  - new `src/lib/billing/__tests__/stripe.test.ts`, `src/lib/billing/__tests__/hostedAI.test.ts` (debit order allowance → top-up; refund restores the source; anon 1 spec; IP cap blocks a second anon session; global caps; free models vs pro models; lazy Pro renewal extend/downgrade with mocked `fetch`)
  - new `src/lib/db/__tests__/billing.test.ts` (rollover, fulfil idempotency, claim merges usage once and rewrites owners)
  - update `src/lib/db/__tests__/llmCredentials.test.ts` (remove vertex cases)
  - update `src/lib/security/__tests__/complianceAudit.test.ts` (§10)
- **Accept:** own tests green; no card-field identifiers in `src/`; `terraform fmt -check` passes.

### WS-B — LLM routing, metering, gates, `/api/try`, repo-less pipeline · backend/mechanical · Gemini Helium
- **Goal:** hosted fallback + metering in the 4 LLM routes and the tick (§2.1), plan gates (§3), `/api/try` (§6, §8.6), repo-less analysis (§6.2).
- **Create:** `src/app/api/try/route.ts`.
- **Modify:**
  - `src/lib/llm/structuredClient.ts` (delete the vertex branch and error; export `extractClientIp`)
  - `src/lib/llm/backgroundContext.ts`: `resolveSavedKeyContext(uid)` (saved key with no `lastError`, else null); `resolveBackgroundLLMContext(uid)` = saved key → hosted Pro ctx (`DEFAULT_PROVIDER_MODELS.vertex`)
  - `src/lib/ingest/helpers.ts`: new `resolveInteractiveLLMContext` (§8.4); `classifyBackgroundError` drops the vertex branch
  - `src/lib/ingest/core.ts` (repo-less)
  - `src/app/api/{signals/run,repos/index,clusters/[id]/solve,projects/[id]/rebuild,internal/ingest-tick,projects,projects/[id]/repos,workspaces}/route.ts`
- **Route pattern:** `const r = await resolveInteractiveLLMContext(req, uid); let ctx, grant; if (r.hosted) { grant = await consumeHostedAI({ req, githubUserId: uid, anonSessionId, kind }); ctx = grant.ctx; } else ctx = r.ctx;`. Catch `HostedAIError` → `hostedAIErrorResponse(err)`.
- **Solve:** `kind: "spec"`, after the cache check; refund per §2.1 (a `delivered` flag set when `stage_4` is emitted; `finally { if (!delivered) await grant?.refund() }`).
- **Tick:** if `!isProActive(owner)` → skip `plan_required` (`skipped_plan`). If the background ctx is `vertex` → `consumeHostedAI({ githubUserId, kind: "analysis" })`, and on `HostedAIError` skip `no_model` with backoff.
- **Tests:**
  - update `src/lib/llm/__tests__/structuredClient.test.ts`, `structuredClientProvider.test.ts`, `src/app/api/__tests__/accountAndIngestTick.test.ts` (Pro-gated tick, hosted Pro context, plan_required skip), `projectsAndSuggestions.test.ts` (second project 402, oauth repo 402)
  - fix any of `pipelinesAndBridge`, `multiRepoPipelines`, `signalsRunFailures`, `sourcesAndWebhook`, `src/lib/ingest/__tests__/incrementalIngestion.test.ts` that break
  - new `src/app/api/__tests__/tryAndGates.test.ts`: anon try sets the cookie and creates a repo-less workspace; signed-in free second try 402; `fromProjectId` copies items and deletes the old GitHub project; repo-less `signals/run` produces issues with `mappedModules: []`; solve with no key debits 1 credit and refunds when generation throws; a BYOK-header solve with exhausted credits is not 402 and never calls `consumeHostedAI` (spy)
- **Accept:** own tests green; `src/lib/engine/*` untouched.

### WS-C — Landing, pricing, upgrade modal, settings, billing pages, BYOK cleanup · UI · Claude Sonnet
- **Goal:** §7.1, 7.2, 7.7, 7.8, 7.10, 7.11; remove vertex from the BYOK UI.
- **Create:**
  - `src/components/landing/TryBox.tsx`, `src/components/landing/PricingSection.tsx`
  - `src/data/sampleFeedback.ts`: `SAMPLE_FEEDBACK` = the first 10 `[Source: …]` blocks of `RAW_FEEDBACK_DOCUMENT` in `demoDubWorkspace.ts`, copied verbatim, ≤ 4 KB; `SAMPLE_REPO_URL = "https://github.com/dubinc/dub"`
  - `src/components/billing/UpgradeModal.tsx`, `src/components/billing/BillingSettings.tsx`
  - `src/app/settings/page.tsx`, `src/app/billing/checkout/page.tsx`, `src/app/billing/return/page.tsx`
- **Modify:** `src/app/page.tsx`, `src/components/landing/LandingHeader.tsx` (nav), `src/components/modals/GlobalModalsHost.tsx` (listen to `OPEN_UPGRADE_EVENT`, render `UpgradeModal`), `src/components/modals/BYOKSettingsModal.tsx` (`PROVIDER_ORDER` back to 3, remove vertex branches and the panel), `src/components/modals/SavedKeyCard.tsx` (drop `vertexEntitled`; copy `Delete your saved key? Background processing switches to SignalSpec AI on Pro, or stops.`), `src/components/modals/index.ts`, `src/hooks/useBYOKKeys.ts` (remove vertex parsing/headers; `hasActiveKey = Boolean(settings?.apiKey)`).
- **Delete:** `src/components/landing/HeroActions.tsx`, `src/components/landing/__tests__/HeroActions.test.tsx`, `src/components/modals/MockCheckoutPanel.tsx`, `src/hooks/useVertexEntitlement.ts`.
- **Tests:**
  - new `src/components/landing/__tests__/landing.test.tsx`: TryBox disabled < 40 chars; invalid repo error; sample prefill fills both fields; submit posts `/api/try` and pushes `?entry=try`; 402 dispatches upgrade; pricing shows `$29/mo`, `$10`, the test-card line
  - new `src/components/billing/__tests__/billingUi.test.tsx`: UpgradeModal copy per row of §7.7, checkout/login hrefs, disabled when not configured; BillingSettings free/pro/anon; return page confirm → replace with `unlocked`
  - update `src/components/modals/__tests__/byokSettingsModal.test.tsx` and `src/components/modals/__tests__/widgetsAndHooks.test.tsx` (delete the vertex `useBYOKKeys` case only)
- **Accept:** own tests green; landing renders without auth; no card inputs anywhere.

### WS-D — Workspace first-run, aha, solve gating, tour, handoff locks · UI · Claude Sonnet
- **Goal:** §6.1 client, §7.3–7.6, 7.12, 7.13.
- **Create:** `src/components/onboarding/FirstRunProgress.tsx`, `src/components/onboarding/AhaSummary.tsx`, `src/components/onboarding/ConnectRepoDialog.tsx`, `src/components/onboarding/DemoTour.tsx`.
- **Modify `src/components/workspace/WorkspaceShell.tsx`:**
  - Remove the signed-out early `SignInNotice` return. Use `canFetchPrivate = projectId !== DEMO_WORKSPACE_ID`. On load 401, or on 403 while signed out → `SignInNotice`.
  - Drop `modelInput`, `hasInteractiveModel` and `fallbackHeadersRef`. Pass no `headers` and `canProcess={true}`.
  - `addFeedbackBlocked = !isDemo && repos.length > 0 && indexedCount === 0`.
  - First run (`entry === "try" && !isDemo && latestRun === null`): hide the aside and render `FirstRunProgress`.
  - Replace "Select an issue to solve it." with `AhaSummary` (main, plus an `xl:hidden` copy in the aside).
  - `requestSolve` wired to `SolutionOptionsComparison.onGenerate`.
  - Header `CreditMeter` + anon `Save this project`; the repo-less connect card.
  - Resume/unlocked effect and toasts.
  - `DemoTour` instead of the replay toast.
  - `BackgroundStatus` new props `onWatch` / `isPro`.
  - `DualHandoffPanel locked={billing.status?.plan !== "pro"}`.
- **Modify, other files:**
  - `src/components/workspace/SSEProgressRail.tsx`: new optional `onUpgrade`; for codes `CREDITS_EXHAUSTED` | `PRO_REQUIRED` show `See plans`; for `HOSTED_AI_DAILY_LIMIT` show `Use your own API key` (`onConfigureKey`). Keep the existing branches.
  - `src/hooks/useSSEStream.ts`: the 402 fallback code becomes `CREDITS_EXHAUSTED`.
  - `src/components/handoff/DualHandoffPanel.tsx`: delete the coming-soon connector list. `locked` prop: **Open GitHub issue** and **Copy Claude Code command** render as secondary buttons with `Badge tone="info"` `Pro`, and their click calls `openUpgrade({ variant: "feature", feature: "handoff", resume: location.pathname })`. Copy/Download spec stay free.
- **Tests:**
  - update `src/components/workspace/__tests__/workspaceInteractions.test.tsx` ("Select an issue" → aha assertions), `backgroundIngestion.test.tsx`, `feedbackSources.test.tsx` (vertex title only if it breaks), `src/components/handoff/__tests__/evidenceAndHandoff.test.tsx` (connectors removed, locks)
  - new `src/components/onboarding/__tests__/onboarding.test.tsx`: FirstRunProgress runs index then run (mock `fetch` SSE) and calls `onDone`; skips index without a repo; AhaSummary top 3, quote, files or the "Connect a repo" line, Ship this href; anon second Ship this with `remaining 0` opens upgrade (no `fetch`); ConnectRepoDialog posts `fromProjectId`; DemoTour steps 1→3 and Skip
- **Accept:** own tests green; the try flow works signed out against the dev server (in-memory store) with `GOOGLE_VERTEX_PROJECT` set, or with a mocked generator in tests.

### WS-E — Project chrome gates & processing mode · UI · Claude Sonnet
- **Goal:** §8.4 `useAccountKey`; Pro locks in the sidebar, settings dialog and onboarding; Pro "watching" semantics in `BackgroundStatus`.
- **Modify:**
  - `src/hooks/useAccountKey.ts` (§8.4); `src/hooks/index.ts` (drop `useVertexEntitlement` and removed helpers; export new ones)
  - `src/components/projects/ProjectsShell.tsx`: `useProcessingMode(authenticated)`; `hasCredentials: true` (hosted AI is always available); no fallback headers
  - `src/components/projects/ProjectsSidebar.tsx`: footer replaces the key button with `<CreditMeter status usingOwnKey />` + `Settings` link (gear) → `/settings`. Signed out: add the line `Projects you start without signing in are kept for 24 hours.` above Sign in. The `+` button opens `openUpgrade({ variant: "feature", feature: "projects", resume: pathname })` when not Pro and ≥ 1 project; `ApiError` 402 from create does the same.
  - `src/components/projects/BackgroundStatus.tsx`:
    - mode `none` → detail `Not watching. Pro re-checks new feedback every 15 min.` with a `Watch my feedback` button + `Pro` badge → `onWatch()`
    - mode `hosted` → `On · every 15 min via SignalSpec AI`
    - remove `renew_vertex`
    - `sidebarGlyph` mode type follows
  - `src/components/projects/ProjectSettingsDialog.tsx`: for a non-Pro user, private-repo suggestion rows show a `Pro` badge and their Add button calls `openUpgrade({ variant: "feature", feature: "private_repos", resume: \`/projects/${id}?resume=private-repo\` })`; a 402 from `addRepo` does the same
  - `src/components/projects/ProjectOnboarding.tsx`: 402 → `openUpgrade`
- **Tests:** update `src/components/projects/__tests__/projects.test.tsx` and `backgroundStatus.test.tsx`; add cases for the sidebar meter/settings link, the new-project lock, the private-repo lock, and the `none` → Watch button.
- **Accept:** own tests green.

### P2 — Integration & QA · mixed · Claude Sonnet
1. Remove the obsolete contracts (§5 Phase-2 row, `ACCOUNT_COLLECTIONS.ENTITLEMENTS`), the now-unused `SSEProgressRail` `demoReplay` mode and its 3 tests in `widgetsAndHooks.test.tsx`, and any leftover imports.
2. Run `npm run lint && npx tsc --noEmit && npm test && npm run build`. Fix integration breaks.
3. Update the docs: `AGENTS.md` (§10 wording), `README.md` (replace "Non-goals" billing sentence with `No live payments: Stripe runs in test mode only. No cloud sandboxes for agents — SignalSpec is a control plane, not an executor.`; add the Pricing line and the routes `/settings`, `/billing/*`), `docs/PROJECT_STATUS.md` (new build-history row, deployed-state Stripe notes), `docs/MASTER_PLAN.md` (§5 commercial boundaries → pointer to this doc; §8 background resolution; §10 billing docs; §11 billing + try routes; §12 env table: `STRIPE_SECRET_KEY` optional secret #6), and a top-of-file note in `docs/VERTEX_PAYMENT_PLAN.md`: `Superseded by ONBOARDING_AND_MONETIZATION.md (2026-12-19).`
4. Browser QA of §11's demo script at 1440 px and 390 px.

**Dependency graph:** P0 → {A, B, C, D, E} → P2. Inside P1: B and C/D/E call A's functions only through the P0 stubs. D and C use E's `useAccountKey` API only as specified in §8.4.

---

## 10. Compliance test & AGENTS.md wording

**`complianceAudit.test.ts` (WS-A):**
- Header item 5 → `Exact deterministic engine math, pure isomorphism, Stripe test-mode only (no SDK, no live keys, no card data) & BYOK never metered`.
- Domain 5's static test (keep the engine `node:*` part) becomes `…and billing stays Stripe test-mode only`. Replace the regex ban with:
  - (a) no `from "stripe"` / `require("stripe")` anywhere in `src/`;
  - (b) no `/\b(?:sk|rk|pk)_live_[A-Za-z0-9]/` in non-test `src/`;
  - (c) `api.stripe.com` appears only in `lib/constants.ts` (`STRIPE_API_BASE`) and `lib/billing/stripe.ts` imports it;
  - drop the `paywall|creditsRemaining|createCheckoutSession|specsRemaining` ban.
- Replace the mock-checkout test with **"billing never handles card data or live keys"**:
  - files under `app/api/billing/**` and `lib/billing/**` contain no `console.`, no `localStorage`, and no `/\b(cardNumber|card_number|cvc|cvv|exp_month|exp_year)\b/i`;
  - with `STRIPE_SECRET_KEY="sk_live_x"`, `POST /api/billing/checkout` (signed-in cookie) returns 503 `STRIPE_LIVE_KEY_REFUSED` and a `fetch` spy is never called;
  - `resolveInteractiveLLMContext` with an `X-LLM-Api-Key: sk-ant-api03-…` header returns `{ hosted: false }`, so BYOK is never metered.

**AGENTS.md:** replace the bullet that starts "No real payment processors…" with:
> - Payments are **Stripe test mode only**: plain `fetch` to the Stripe REST API in `src/lib/billing/stripe.ts` (no Stripe SDK); `STRIPE_SECRET_KEY` must start with `sk_test_` — live keys and `livemode: true` sessions are refused server-side. Card data is entered only on Stripe-hosted Checkout and never touches our servers, logs or Firestore. Plans (Free / Pro) and spec credits for hosted AI (server Vertex via ADC) are enforced server-side (402 `CREDITS_EXHAUSTED` / `PRO_REQUIRED`). BYOK providers are always free: never metered, never consume credits, never gated. See `docs/ONBOARDING_AND_MONETIZATION.md`.

---

## 11. Ops checklist & judge demo script

**Ops (in order):**
1. In the Stripe dashboard (test mode), copy the `sk_test_…` key. Then go to **Settings → Billing → Customer portal** and click **Save** once, which is required for the portal.
2. `printf '%s' 'sk_test_…' | gcloud secrets create STRIPE_SECRET_KEY --data-file=- --project=signalspec-prod`. This is secret #6 of 6: `DEMO_FALLBACK_GEMINI_KEY` / `DEMO_PASSCODE` no longer fit and are no longer needed.
3. Add `"STRIPE_SECRET_KEY"` to `active_optional_secrets` in `infra/terraform/terraform.tfvars`, then apply (CI `terraform.yml`), then deploy (CI `deploy.yml`). `runtime` already has `roles/aiplatform.user`.
4. Smoke test:
   - `GET /api/billing/status` → `{ plan: "anon", credits.remaining: 1, stripeConfigured: true }`.
   - Run the sample once to warm the `dubinc/dub` public snapshot cache. Do this again on the morning of judging.
5. After judging, lower the `BILLING` caps (or unset the secret to disable upgrades).

**Demo script (≈ 2 min plus model wait; if the free cap is hit, start with the 30 s demo tour):**
1. Open `/`. The headline says what the product does. Click **Try with sample feedback**, then **See what to build**. There is no sign-in and no key.
2. Watch the progress card stream: "Reading dubinc/dub → Pulling out what customers said → Grouping and ranking issues".
3. The aha screen appears: "4 issues from 10 quotes" (counts depend on the run), each with a verbatim quote, score and real file paths. The header shows `1 of 1 free spec left`.
4. Click **Ship this** on #1. 2–3 approaches stream in, naming verified files. Pick one; **Copy spec** works. **Open GitHub issue** shows a `Pro` lock.
5. Click **Watch my feedback**. The modal reads "Keep this list current. You have 4 issues from 10 quotes…" Click **Sign in and go Pro — $29/mo**, sign in with GitHub, and you land on Stripe Checkout. Pay with `4242 4242 4242 4242`, any future date, any CVC.
6. Back on the same project: the toast reads "You’re on Pro…", the status reads "On · every 15 min via SignalSpec AI", and the meter shows `100 specs left`. The anon project was claimed into the account.
7. Open `/settings`: Pro, credits, **Buy 50 specs — $10**, **Manage subscription**.

---

## 12. Deliberately not built
Stripe webhooks, a live mode, annual plans, coupons, team seats, invoices UI, extra sample datasets, a hosted model picker, usage history, email receipts beyond Stripe's own, a dev billing bypass, and renaming the issue-detail jargon.
