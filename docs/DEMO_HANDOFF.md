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

## First task in this chat: choose the demo project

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

## Known risks (from PROJECT_STATUS)

- **Live LLM pipelines have never run end to end against real GitHub or LLM APIs**; they're covered only by unit tests with mocked providers. The dry run is required.
- Hosted Vertex AI on the deployed site is still pending a Terraform apply and an image deploy. Use the user's own key.
- Browser visual QA (1440 px / 390 px) and the full landing redesign pass are still open. Check the UI for rough edges before recording.
- The only path verified live is the `dubinc/dub` demo (`/projects/demo-dub?entry=demo`). Keep it as a **backup** in case the real repo run is flaky.
- Recording locally is recommended: own key, no plan limits, and the dev-only **Local Agent Bridge** can launch Claude Code in one click (`ENABLE_LOCAL_AGENT_BRIDGE=true`, `TARGET_REPO_DIR`). That makes a strong "instant fix" moment. It needs `.env.local` set up with Firestore and GitHub App credentials (see `.env.example`).
- Keep API keys, tokens and real customer names off screen.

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
