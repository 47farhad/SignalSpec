# Demo & Interview Handoff

Start here. This chat is about **presenting SignalSpec**: picking a demo project, seeding feedback, rehearsing the run end to end, recording a 5–10 minute video, and preparing for the interview. Unless the demo needs it, this chat is not for product feature work.

## The situation

- The user built SignalSpec and is interviewing for an **engineering position**. The interview will be about this product.
- The interviewer is a **product manager**. Expect questions about the problem, the users, trade-offs, prioritization and scope, not only about the code.
- Before the interview, the user must record a **5–10 minute demo video** showing SignalSpec end to end on a **real project**. It should look polished and impressive.

## What SignalSpec is (30-second version)

A codebase-aware product decision and spec compiler. It takes raw customer feedback in, decides what to build, and produces a spec ready for execution:

1. **Index a repo** (no `git clone`, token-budgeted map of the file tree, README, schema, auth and billing files).
2. **Ingest feedback**: scrub noise and secrets, extract signals whose quotes must be exact substrings of the input, dedupe by author and similarity.
3. **Cluster** the signals into stable issues (`CL-01`…) and flag contradictions.
4. **Prioritize deterministically**. The score is plain arithmetic, never an LLM's output. The user picks a **Focus** ("What should we fix first?"): Best value, Biggest pain, Quick fixes or Key accounts. Each row explains its rank in words ("14 customers · 5 critical · likely small fix"), a Map view plots impact vs effort, and "How it's ranked" shows the arithmetic. Effort starts as an estimate and is verified after solving. See [`PRIORITIZATION_UX.md`](PRIORITIZATION_UX.md).
5. **Solve** an issue: 2–3 options (tactical patch / full fix / workaround). Every cited file path is checked against the repo manifest.
6. **Compile a spec**. Decision Gates (product questions) patch the non-goals, acceptance criteria and execution contract, and a Readiness % shows completeness.
7. **Hand off**: a Claude Code CLI command plus `.claude/specs/<slug>.md`, or a Markdown packet or pre-filled GitHub issue link for an engineer.

**Framing to keep:** SignalSpec *decides and specifies*. The coding agent (Claude Code) *executes*. SignalSpec never writes code or opens PRs itself. Don't blur this in the video; a PM will notice.

Pitch: AI made code cheap, so the bottleneck moved upstream, to **noise → decision** and **decision → execution**. Target users are technical founders and lean teams of 2–20 people using Claude Code or Cursor.

Background reading: [`README.md`](../README.md), [`MASTER_PLAN.md`](MASTER_PLAN.md) §5–6 (product and pipeline), [`PROJECT_STATUS.md`](PROJECT_STATUS.md) (deployed state and open items).

## Decisions already made

- **No live feedback connectors for the demo.** The vision is automatic ingestion from Discord, WhatsApp, Reddit, review sites and so on, but that won't be built in time. Pasting feedback manually looks too manual on camera.
- **Plan:** start the video with reviews **already ingested (seeded)** against a real project, then show prioritization, picking a solution, the spec, and Claude Code fixing it from the handoff.
- **Seed through the real webhook, not a fake fixture.** `POST /api/webhooks/feedback/[workspaceId]` ([route](../src/app/api/webhooks/feedback/[workspaceId]/route.ts)) accepts `{ provider, externalId?, channelName?, text, authorId?, segment? }`. A small script posts the reviews, and they go through the real pipeline. In the video, say that connectors push into this webhook and were simulated for the demo.
  - The channel list today is `"intercom" | "slack" | "zendesk" | "discord"` (`FeedbackSourceProvider`, [`src/types/signalspec.ts`](../src/types/signalspec.ts) ~L1125). Showing Reddit, WhatsApp or App Store labels means extending that frozen type. It's a small, deliberate change, plus test updates.

## Current plan & state (updated 2026-12-19)

Decisions locked in from the previous chat — start here:

- **Demo project chosen:** the 4 private **`nlf-6-*`** repos under `47farhad` (`nlf-6-web`, `nlf-6-backend`, `nlf-6-admin`, `nlf-6-hoodies`).
- **Running on the live SignalSpec app** (`https://signalspec-enndsztika-el.a.run.app`), not locally:
  - The user's main account is already **Pro** (private repos allowed) and `signalspec-app` already has access to all 4 `nlf-6-*` repos.
  - **Verified directly in prod** (`signalspec-prod`, `asia-south1`, `PROJECT_STATUS.md` is stale): `aiplatform.googleapis.com`, `billingbudgets.googleapis.com`, `cloudscheduler.googleapis.com`, `firestore.googleapis.com`, and `run.googleapis.com` are enabled; `signalspec-runtime@signalspec-prod.iam.gserviceaccount.com` has `roles/aiplatform.user`; Cloud Run has `GOOGLE_VERTEX_PROJECT=signalspec-prod`, `GOOGLE_VERTEX_LOCATION=global`, `STRIPE_SECRET_KEY` bound (`GET /api/billing/status` → `stripeConfigured: true`), `INGEST_TICK_SA_EMAIL`, `INGEST_TICK_AUDIENCE`, and `ENABLE_LOCAL_AGENT_BRIDGE=false`.
- **CI/CD & prod isolation for `nlf-6-*`:**
  - SignalSpec is read-only against GitHub (indexes `main`, never pushes or opens PRs).
  - For the live fix on camera, use **dedicated local checkouts on a local-only branch** (e.g. `demo/signalspec`) and **never push** — especially protecting `nlf-6-backend`'s auto-deploy workflows (`deploy-production.yml`, `deploy-staging.yml`). Point local `.env.local` only at dummy/dev data; never use prod DBs, buckets, tokens, or real attendee PII on camera.
- **Handoff method (Option 1 — zero code change):** `ENABLE_LOCAL_AGENT_BRIDGE=false` in prod, so on camera copy the generated Claude Code CLI command (or download `.claude/specs/<slug>.md`) from `DualHandoffPanel` and paste it into a local terminal sitting in the `demo/signalspec` branch.
- **Seed dataset & webhook script pushed to `main` (`ebec95c`) and deployed** (Deploy run `50522052245` green):
  - [`scripts/demo/nlf-6-feedback.json`](../scripts/demo/nlf-6-feedback.json) — **37 fictional items** (`intercom`: 9, `discord`: 11, `zendesk`: 6, `slack`: 11; 6 `enterprise` society heads; `.example` addresses only):
    1. **Attendee card print/download & name clipping (`/card/[id]` in `nlf-6-web`)** — 10 items (8 unique + 2 same-author duplicates, 2 `enterprise`) — clear #1 winner with a small, visible fix.
    2. **Module clash handling & team roster (`/register` in `nlf-6-web`)** — 8 items with a **deliberate contradiction** (`ClashNotice`: hard-block overlapping modules vs. allow override for multi-member delegations) to trigger a Decision Gate.
    3. **Gate QR scanner speed & re-scan feedback (`/scan` in `nlf-6-admin`)** — 6 items.
    4. **Hoodie exchange filtering & match clarity (`SupplyDemandBoard` / `MatchStatusBanner` in `nlf-6-hoodies`)** — 5 items.
    5. **Certificates (`/c/[code]`, `/certificates`)** — 4 items.
    6. **Noise** — 4 items (`+1`, `thanks!`, `same here lol`, `bump — any update?`).
  - [`scripts/demo/seed-webhook.mjs`](../scripts/demo/seed-webhook.mjs) — zero-dependency script targeting `POST https://signalspec-enndsztika-el.a.run.app/api/webhooks/feedback/<workspaceId>` with `x-signalspec-webhook-token` (`--dry-run` verified).

## Where to continue next (fresh chat checklist)

1. **Create & index the 4-repo `nlf-6-*` project** on the live app. Verify `nlf-6-web` after indexing (it has 688 blobs vs. the `400` manifest path cap — check that key app/component files made it in).
2. **Seed feedback through the real webhook** (get the full `webhookToken` from the inbox API response if the UI truncates it):
   ```powershell
   node scripts/demo/seed-webhook.mjs --workspace-id "<WORKSPACE_ID>" --token "<WEBHOOK_TOKEN>"
   ```
3. **Run the live end-to-end dry run** (first live verification of Vertex AI + GitHub indexing + clustering): process the inbox, confirm noise scrubbing, deduping, and the `/register` contradiction, and verify `/card/[id]` ranks #1.
4. **Solve, decide, compile, and hand off:** solve the top issue, answer Decision Gates, copy the Claude Code command from `DualHandoffPanel`, and apply the fix in a local-only `demo/signalspec` branch (no pushes).
5. **Rehearse, record, and prep interview Q&A:** record the 5–10 min video (keep `dubinc/dub` at `/projects/demo-dub?entry=demo` as backup), then polish PM talking points.

## First task in this chat: choose the demo project (completed)

Ask the user which repo(s) they have in mind, then evaluate them against these criteria:

- **The user owns and knows it well**, so they can defend the suggestions in the interview.
- **A real user-facing product** with users and visible features, so complaints sound believable. Not a library or CLI.
- **Small to medium size.** The indexer keeps at most 400 paths and about 10 key files; huge monorepos index poorly and tiny repos give nothing to choose between.
- **Has a DB schema, auth or billing.** Effort scoring and the patch-versus-full-fix contrast depend on them.
- **Preferably one repo.** Multi-repo (up to 5) works, but each repo is another thing that can fail on camera.
- **Public, or run locally.** Private repos need Pro on the hosted app. Locally, with the user's own API key, that limit doesn't apply.

## After the repo is chosen

1. **Draft the seed feedback**: 30–50 items tied to real features in the repo.
   - 3–5 clear themes, one of them an obvious winner with a **small, visible fix**.
   - Include noise ("+1", "thanks!"), duplicates from the same author, a few `enterprise`-segment customers, and **one contradiction**, so the defenses and Decision Gates have something to show.
   - Spread the items across channels and authors. No real customer PII.
2. **Write the webhook seeding script.**
3. **Dry-run end to end locally** with the user's own key: index, seed, process, rank, solve the top issue, compile, hand off, and have Claude Code apply the fix. Fix whatever breaks.
4. **Rehearse, then record.** LLM output varies; record the good take. Solutions are cached once generated, so reopening an issue stays stable.

## Known risks (from PROJECT_STATUS / live checks)

- **Live LLM pipelines have not yet been run end to end against real GitHub or Vertex AI APIs**; unit tests use mocked providers. The dry run is required (prod Vertex AI env/IAM/APIs *are* now verified live on `signalspec-prod`).
- Browser visual QA (1440 px / 390 px) and the full landing redesign pass are still open. Check the UI for rough edges before recording.
- `nlf-6-web` has 688 blobs vs. the `400` manifest path cap (`PROJECT_LIMITS.MAX_MANIFEST_PATHS`). Confirm key source files were indexed.
- The only path previously verified live is the `dubinc/dub` demo (`/projects/demo-dub?entry=demo`). Keep it as a **backup** in case the real repo run is flaky.
- The dev-only Local Agent Bridge is disabled on the live app (`ENABLE_LOCAL_AGENT_BRIDGE=false`). Use Option 1 (copy CLI command → paste in local `demo/signalspec` terminal).
- Keep API keys, tokens, prod credentials, and real attendee/customer names off screen.

## Draft video outline (5–10 min)

1. **Problem (~45 s):** code got cheap; deciding what to build and specifying it is the bottleneck.
2. **Feedback already ingested (~1 min):** the inbox across channels, with noise scrubbed and quotes verified.
3. **Ranked issues (~1.5 min):** read a row's reason line, switch Focus from Best value to Biggest pain and watch rows move with their reasons, then open the Map view (it's arithmetic, not AI opinion).
4. **Open the top issue (~2 min):** cited quotes, the contradiction, and 2–3 options citing real files.
5. **Decide (~1.5 min):** answer the Decision Gates and watch the spec and Readiness % fill in.
6. **Hand off and fix (~1.5 min):** launch Claude Code from the spec, then show the diff and a before/after in the app.
7. **Close (~30 s):** roadmap (live connectors; the Cursor, GitHub `@claude` and Linear handoffs are already stubbed as "Coming soon").

## Interview talking points for a PM

- **Evidence over opinion:** every claim traces to an exact customer quote.
- **Explainable prioritization:** the score is deterministic, every rank is explained in words, and the Focus options are explicit strategy choices. We describe what customers said, never predict what they'll do.
- **Trade-offs made explicit:** contradictions become Decision Gates, and scope is written down as non-goals and acceptance criteria.
- **Codebase grounding:** effort is verified against real files, so it knows what's cheap and what's risky.
- **Engineering credibility:** a pure scoring engine, quote and path verification, 481 tests, Terraform with keyless CI/CD on Cloud Run, and privacy (bring-your-own key in session storage, private source never persisted, Stripe in test mode only).
- **Honest scoping:** what's built versus stubbed, and why connectors come after decision quality.

## Project rules to respect

Follow [`AGENTS.md`](../AGENTS.md): keep diffs minimal, treat `src/types/signalspec.ts` and `src/lib/constants.ts` as frozen contracts (change deliberately and update tests), keep the engine pure, use no `console.*` or `localStorage`, and run the full gate before claiming anything is done: `npm run lint && npx tsc --noEmit && npm test && npm run build`.
