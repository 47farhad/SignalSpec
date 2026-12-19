# SignalSpec — Project Status & Handover

_Last updated: 2026-12-19_

## Build history

Built in 6 gated stages (0→5) by an orchestrating agent delegating to subagents, per [`MASTER_PLAN.md`](MASTER_PLAN.md) (Part I = orchestration protocol, Part II = locked product spec, Part III = infra/schemas/API contracts, Part IV = staged plan). The user waived per-stage approval ("proceed with all stages").

| Stage | Scope | Gate result |
| :-- | :-- | :-- |
| 0 | Scaffold, frozen contracts (`types/signalspec.ts`, `constants.ts`) | tsc pass |
| 1 | Deterministic engine, crypto/repo/Firestore/auth APIs, design system + landing | 62 tests |
| 2 | BYOK LLM client + SSE routes, local bridge, `dubinc/dub` demo seed, hooks/modals | 97 tests |
| 3 | Split workspace, options, spec compiler, evidence drawer, dual handoff | 111 tests, build ok |
| 4 | Visual polish, 21 end-to-end workspace interaction tests | 132 tests |
| 5 | Cloud Run kit, security/spec audit | lint + tsc + **147/147 tests** (15 suites) + build pass |
| UI | "Paper & Ink" light-theme workspace redesign ([`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md)): new tokens + Newsreader serif, 4-chapter single-scroll workspace with sticky chapter nav, replay toast, progressive disclosure; landing swept to stay legible on light | lint + tsc + **167/167 tests** (17 suites) + build pass |
| Projects | Multi-repo projects ([`PROJECTS_UI_UX.md`](PROJECTS_UI_UX.md)): `WorkspaceDoc` with `name` + `repos[]` and `owner/repo:path` qualification (`repoPaths.ts`), project CRUD + deterministic repo suggestions/search (`q`), `/projects/**` shell + settings dialog, multi-repo Stage 0/1–2/4–5 pipelines & Dual Handoff | lint + tsc + **239/239 tests** (24 suites) + build pass |
| Background ingestion | Incremental feedback ingestion, opt-in encrypted saved account keys (`users/{uid}/llmCredentials`), account Vertex entitlement, 15-min Cloud Scheduler tick (`POST /api/internal/ingest-tick`), issue rebuild (`POST /api/projects/[id]/rebuild`), 90-day retention, per-user `"Since your last visit"` (`POST /api/projects/[id]/visit`) & UI ([`BACKGROUND_INGESTION_UI.md`](BACKGROUND_INGESTION_UI.md)) | lint + tsc + **354/354 tests** (35 suites) + build + `terraform fmt`/`validate` pass |
| Onboarding & monetisation | Paste-feedback first run with no sign-in or key (anon projects claimed on GitHub sign-in, repo-less analysis), hosted AI (server Vertex via ADC) with Free / Pro plans and spec credits, Stripe Checkout in test mode (plain `fetch`, no SDK, no webhook), `/settings` + `/billing/*`, upgrade modal, demo tour; mock Vertex checkout removed ([`ONBOARDING_AND_MONETIZATION.md`](ONBOARDING_AND_MONETIZATION.md)) | lint + tsc + **481/481 tests** (45 suites) + build pass |

## Deployed state

- GCP project: **`signalspec-prod`** (billing linked). The local default `gcloud` project (`sb-12-prod`) is intentionally untouched — always pass `--project=signalspec-prod`.
- Cloud Run service `signalspec`, region `asia-south1` (Mumbai): https://signalspec-enndsztika-el.a.run.app
- Config: min 0 / max 3 instances, 1 vCPU, 1 GiB, concurrency 50, timeout 300s, CPU throttling, `ENABLE_LOCAL_AGENT_BRIDGE=false`.
- Firestore `(default)` Native DB in `asia-south1` (no TTL/PITR/backups); Artifact Registry `signalspec` in `asia-south1` (keeps latest 2 images); Terraform remote state bucket `signalspec-prod-tfstate` remains in `us-central1` (Always Free US GCS); Secret Manager holds `SESSION_ENCRYPTION_KEY`, `BYOK_ENCRYPTION_KEY`, `GITHUB_PUBLIC_PAT`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (GitHub App slug `signalspec-app`; live `/api/auth/me` reports `githubOAuthConfigured: true`).
- Live smoke test (passing): healthz, SSR of `/` and `/workspace/demo-dub`, demo API (24 signals / 4 clusters), workspace create with HttpOnly+Secure cookie, owner read 200, no-cookie read 403, local bridge 403 in prod.
- IaC/CI: Terraform in `infra/terraform/` and GitHub Actions in `.github/workflows/` (`ci.yml`, `deploy.yml`, `terraform.yml`) with keyless Workload Identity Federation. `deploy.sh` stays as a manual fallback. See `DEPLOYMENT.md` §4b.

- Hosted AI + billing (test mode): provider `vertex` via ADC (`signalspec-runtime` has `roles/aiplatform.user`; env `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION=global`; the Gemini 3 models are not served from `us-central1`) is the automatic fallback when a request has no BYOK key, metered by plan/credits and fair-use caps ([`ONBOARDING_AND_MONETIZATION.md`](ONBOARDING_AND_MONETIZATION.md); the mock entitlement flow in [`VERTEX_PAYMENT_PLAN.md`](VERTEX_PAYMENT_PLAN.md) is superseded and removed). Stripe uses the optional secret `STRIPE_SECRET_KEY` (`sk_test_…` only; unset = upgrades disabled, "Billing isn’t set up on this server."). Pending deploy: terraform apply (enables `aiplatform` / `billingbudgets` APIs, IAM, env) then image deploy.
- Background ingestion scheduler (`infra/terraform/scheduler.tf`): Cloud Scheduler job `signalspec-ingest-tick` (`*/15 * * * *`), dedicated `signalspec-scheduler` SA, and `INGEST_TICK_AUDIENCE` / `INGEST_TICK_SA_EMAIL` env vars on Cloud Run are pending first Terraform apply.
- Budget alert: `billingAccounts/01B848-8E32CB-2815E3/budgets/10829a81-6645-40ab-9386-9db0a8d211c3` ("signalspec-prod monthly budget", 10 USD/month, thresholds 50/90/100% + 100% forecast), created via `gcloud` (not Terraform; the CI deployer SA has no billing role).

### Decision that deviates from the plan
The plan asked for HTTP/2 (`--use-http2`). Cloud Run's flag makes it speak cleartext h2c to the container, but Next's `server.js` is HTTP/1.1, which broke requests. The service uses **`--no-use-http2`**; Cloud Run still serves HTTP/2 to clients over TLS. `deploy.sh` and `DEPLOYMENT.md` reflect this.

## Not done / next steps

1. Path B (public repos) and Path C (GitHub App sign-in, private repos) are configured in production; verify by signing in and adding repos (grant access via "Manage GitHub access" if the repo list is empty).
2. Firestore read-modify-write helpers now run in transactions; in-flight streams stop with `PROJECT_DELETED` if their project is deleted.
3. Stripe ops (in order): copy the test `sk_test_…` key and click **Save** once in Stripe dashboard → Settings → Billing → Customer portal (test mode); `printf '%s' 'sk_test_…' | gcloud secrets create STRIPE_SECRET_KEY --data-file=- --project=signalspec-prod` (secret #6 of 6; `DEMO_FALLBACK_GEMINI_KEY` / `DEMO_PASSCODE` no longer fit); add `"STRIPE_SECRET_KEY"` to `active_optional_secrets` in `infra/terraform/terraform.tfvars`, then run CI `terraform.yml` and `deploy.yml`. Smoke test: `GET /api/billing/status` → `plan: "anon"`, `credits.remaining: 1`, `stripeConfigured: true`; run the sample once to warm the `dubinc/dub` snapshot cache. Not yet verified: the flow end-to-end against real Stripe test mode, and browser QA at 1440 px / 390 px.
4. Live (non-demo) LLM pipelines (`/api/repos/index`, `/api/signals/run`, `/api/clusters/[id]/solve`, `/api/projects/[id]/rebuild`, `/api/internal/ingest-tick`) are covered by unit tests with mocked providers; they have **not** been exercised end-to-end against real GitHub, Cloud Scheduler, or LLM APIs.
5. Pre-apply IAM grant needed for Terraform: grant `roles/cloudscheduler.admin` to `github-deployer@signalspec-prod.iam.gserviceaccount.com` before the first `terraform apply` provisions `signalspec-ingest-tick`.
6. Account-saved BYOK keys are encrypted with a key HKDF-derived from `BYOK_ENCRYPTION_KEY`; ciphertexts from before it existed (derived from `SESSION_ENCRYPTION_KEY`) still decrypt and are re-encrypted on first use. Rotate `SESSION_ENCRYPTION_KEY` only once legacy ciphertexts have migrated (any not yet loaded will show a decryption error and must be re-saved). Rotating `BYOK_ENCRYPTION_KEY` itself invalidates saved keys.
7. Deferred UI items from [`BACKGROUND_INGESTION_UI.md`](BACKGROUND_INGESTION_UI.md): `PUT /api/account/llm-key` validates key format without a live provider test call; saved-key delete confirmation omits the `{n} projects` count (`projectsUsingKey`).
8. Landing page hero & header were updated for GitHub sign-in + demo project entry, while the full landing redesign pass (redesign spec §5.4) and visual QA in a real browser (redesign spec §5.1 step 12) remain to do.
9. Multi-repo UI follow-ups: `Esc` does not navigate from an issue back to the list (spec only uses it for overlays); repo chips show the repo spelling from the module path rather than the canonical name.
10. Future (deliberately disabled in UI): Cursor Cloud Agents, GitHub `@claude`/`@copilot` trigger, Linear Agent connectors; live (non-test) payments are deliberately not built.

## Gotchas

- `next.config.ts` must keep `serverExternalPackages: ['@google-cloud/firestore']` or the standalone build breaks.
- `.env*` is gitignored; `.env.example` is force-tracked and must contain placeholders only.
- Never log or persist BYOK keys, GitHub tokens or raw private source (enforced by `src/lib/security/__tests__/complianceAudit.test.ts`).
