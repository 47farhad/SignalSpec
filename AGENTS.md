# AGENTS.md — SignalSpec

Shared instructions for all coding agents (Claude Code, Antigravity, Codex, etc.). `CLAUDE.md` imports this file.

Read first: [`README.md`](README.md) (overview), [`docs/MASTER_PLAN.md`](docs/MASTER_PLAN.md) (authoritative spec: formulas, schemas, API/SSE contracts, env vars), [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) (deployed state, open items).

## Commands
- `npm run dev` · `npm run lint` · `npm run typecheck` · `npm test` (Vitest) · `npm run build`
- Full gate before claiming done: `npm run lint && npx tsc --noEmit && npm test && npm run build`
- Deploy: GitHub Actions CI/CD (`.github/workflows/{ci,deploy,terraform}.yml`) + Terraform (`infra/terraform/`, runtime in `asia-south1`, state bucket `signalspec-prod-tfstate` in `us-central1`, dedicated `signalspec-runtime` SA); `./deploy.sh` is a manual CLI fallback (see `DEPLOYMENT.md`). Always target `--project=signalspec-prod`.

## Hard rules (spec-locked, covered by `complianceAudit.test.ts`)
- Shared types live in `src/types/signalspec.ts` and constants in `src/lib/constants.ts`; treat as frozen contracts — change deliberately, update tests.
- `src/lib/engine/*` is pure and deterministic (no `node:*` imports, runs on client and server). LLMs never compute scores or `sourceOffset`.
- No `git clone`, no `shell: true`, no `console.*`, no `localStorage`. BYOK keys live in browser `sessionStorage` by default. Signed-in GitHub users may opt in to save their key to their account: encrypted at rest (AES-256-GCM, key HKDF-derived from `BYOK_ENCRYPTION_KEY` (falls back to `SESSION_ENCRYPTION_KEY`), AAD bound to user + provider) under `users/{githubUserId}/llmCredentials` via `encryptApiKeyAtRest` only — never logged or returned, used only for that user's background ingestion, deletable. Never accept `claude.ai` consumer OAuth tokens.
- Private repo source is never persisted or logged; tenant-scoped Firestore paths (`users/{githubUserId}/...`).
- Local Agent Bridge is dev-only with 4 guardrails; must stay disabled in production.
- Payments are **Stripe test mode only**: plain `fetch` to the Stripe REST API in `src/lib/billing/stripe.ts` (no Stripe SDK); `STRIPE_SECRET_KEY` must start with `sk_test_` — live keys and `livemode: true` sessions are refused server-side. Card data is entered only on Stripe-hosted Checkout and never touches our servers, logs or Firestore. Plans (Free / Pro) and spec credits for hosted AI (server Vertex via ADC) are enforced server-side (402 `CREDITS_EXHAUSTED` / `PRO_REQUIRED`). BYOK providers are always free: never metered, never consume credits, never gated. See `docs/ONBOARDING_AND_MONETIZATION.md`.
- Prioritization formula and lens table: MASTER_PLAN §6 Stage 3. UI rubric (Paper & Ink light theme, semantic color only, mono for ids/paths/scores, `tabular-nums`): [`docs/WORKSPACE_UI_UX_REDESIGN.md`](docs/WORKSPACE_UI_UX_REDESIGN.md) + [`docs/PROJECTS_UI_UX.md`](docs/PROJECTS_UI_UX.md) + MASTER_PLAN §3.

## Conventions
- Tests sit next to code in `__tests__/`. Keep diffs minimal, match existing patterns, reuse existing utilities.
- Keep `next.config.ts` `serverExternalPackages: ['@google-cloud/firestore']` and `output: 'standalone'`.
- Cloud Run uses `--no-use-http2` (see PROJECT_STATUS).
