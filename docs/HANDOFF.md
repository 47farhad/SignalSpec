# SignalSpec — Handoff for a New Chat/Agent

_2026-12-16. Start here, then read `AGENTS.md`, `README.md`, `docs/PROJECT_STATUS.md`; `docs/MASTER_PLAN.md` is the authoritative spec._

## Where things stand
- Repo: https://github.com/47farhad/SignalSpec (private), branch `main`, everything committed and pushed.
- Code complete for all 6 stages. Last gate: lint, tsc, 147/147 tests (15 suites), `next build` all pass.
- Deployed: GCP project `signalspec-prod`, Cloud Run `signalspec`, Firestore `(default)`, and Artifact Registry `signalspec` in `asia-south1` (Mumbai) at https://signalspec-enndsztika-el.a.run.app (Terraform remote state bucket `signalspec-prod-tfstate` remains in `us-central1`). Live smoke test passes (health, SSR, demo workspace, Firestore create, tenant isolation, bridge disabled).
- Only **Path A** (pre-indexed `dubinc/dub` demo) works end-to-end in production today.
- Always pass `--project=signalspec-prod` to gcloud (the user's default project is `sb-12-prod`; do not touch it).

## Remaining work (in priority order)

### 1. Enable Path B — public repo indexing (needs user input)
- User must create a read-only fine-grained GitHub PAT (public repos only) → store as secret `GITHUB_PUBLIC_PAT`:
  `printf '%s' 'TOKEN' | gcloud secrets create GITHUB_PUBLIC_PAT --data-file=- --project=signalspec-prod`
- Add `"GITHUB_PUBLIC_PAT"` to `active_optional_secrets` in `infra/terraform/terraform.tfvars` and push to `main` (so `terraform.yml` mounts the secret; `./deploy.sh` remains a manual fallback, and `NEXT_PUBLIC_GITHUB_APP_SLUG` defaults to `signalspec`).
- Path B also needs a user BYOK key (Anthropic/Gemini/OpenAI) entered in the UI.
- Use `request_secret` to collect the token; never paste secrets in chat or commit them.

### 2. Enable Path C — private repos (needs user input)
- User creates a **GitHub App** (can't be automated): permissions strictly `Contents: Read-only` + `Metadata: Read-only`; webhooks off; enable "Request user authorization (OAuth) during installation" and "Expire user authorization tokens"; callback URL `https://signalspec-enndsztika-el.a.run.app/api/auth/github/callback`.
- Create secrets `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`; add them to `active_optional_secrets` and update `github_app_slug` in `infra/terraform/terraform.tfvars`, set the `NEXT_PUBLIC_GITHUB_APP_SLUG` GitHub repo variable (it is baked into the client build, so a rebuild is required), and push to `main` so `terraform.yml` mounts the secrets and `deploy.yml` rebuilds with the new slug (`./deploy.sh` remains a manual fallback).
- Keep total active secrets ≤ 6 (currently 1: `SESSION_ENCRYPTION_KEY`).

### 3. Verify live LLM pipelines for real
`/api/repos/index`, `/api/signals/run`, `/api/clusters/[id]/solve` are only tested with mocked providers/GitHub. After step 1, run a real end-to-end: index a small public repo with a real BYOK key, paste ~20 feedback items, open a cluster, check quotes verify, file paths verify, SSE streams survive Cloud Run (300s timeout, keep-alive every 15s). Fix whatever real APIs break.

### 4. Optional
- `DEMO_FALLBACK_GEMINI_KEY` + `DEMO_PASSCODE` secrets (keyless reviewer mode; rate-limited in Firestore).
- Visual check in a real browser of landing, workspace, evidence drawer and handoff panel (Stage 4 polish was verified by component tests, not by eyes).
- Set a GCP budget alert on `signalspec-prod` as a cost safety net.
- Disabled "Coming soon" connector seams (Cursor Cloud Agents, GitHub `@claude`, Linear) and billing are intentionally out of scope.

## Gotchas
- Cloud Run uses `--no-use-http2` (h2c breaks Next's HTTP/1.1 server). Don't switch back.
- Keep `serverExternalPackages: ['@google-cloud/firestore']` in `next.config.ts`.
- `.env*` is gitignored; `.env.example` is force-tracked (placeholders only).
- Hard security rules are enforced by `src/lib/security/__tests__/complianceAudit.test.ts`; run the full gate before claiming done: `npm run lint && npx tsc --noEmit && npm test && npm run build`.
- Tooling: Claude Code reads `CLAUDE.md` → `@AGENTS.md`; Antigravity reads `AGENTS.md` natively (verified). Windows host: use Git Bash/PowerShell syntax accordingly.
