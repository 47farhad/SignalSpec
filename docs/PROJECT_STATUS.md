# SignalSpec — Project Status & Handover

_Last updated: 2026-12-18_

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

## Deployed state

- GCP project: **`signalspec-prod`** (billing linked). The local default `gcloud` project (`sb-12-prod`) is intentionally untouched — always pass `--project=signalspec-prod`.
- Cloud Run service `signalspec`, region `asia-south1` (Mumbai): https://signalspec-enndsztika-el.a.run.app
- Config: min 0 / max 3 instances, 1 vCPU, 1 GiB, concurrency 50, timeout 300s, CPU throttling, `ENABLE_LOCAL_AGENT_BRIDGE=false`.
- Firestore `(default)` Native DB in `asia-south1` (no TTL/PITR/backups); Artifact Registry `signalspec` in `asia-south1` (keeps latest 2 images); Terraform remote state bucket `signalspec-prod-tfstate` remains in `us-central1` (Always Free US GCS); Secret Manager currently holds `SESSION_ENCRYPTION_KEY` only.
- Live smoke test (passing): healthz, SSR of `/` and `/workspace/demo-dub`, demo API (24 signals / 4 clusters), workspace create with HttpOnly+Secure cookie, owner read 200, no-cookie read 403, local bridge 403 in prod.
- IaC/CI: Terraform in `infra/terraform/` and GitHub Actions in `.github/workflows/` (`ci.yml`, `deploy.yml`, `terraform.yml`) with keyless Workload Identity Federation. `deploy.sh` stays as a manual fallback. See `DEPLOYMENT.md` §4b.

- Vertex AI (paid option, test mode): provider `vertex` via ADC (`signalspec-runtime` has `roles/aiplatform.user`; env `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION=us-central1`). Gated server-side by the mock entitlement cookie from `POST /api/billing/mock-checkout` (`GET /api/billing/entitlement`); see [`VERTEX_PAYMENT_PLAN.md`](VERTEX_PAYMENT_PLAN.md). Pending deploy: terraform apply (enables `aiplatform` / `billingbudgets` APIs, IAM, env) then image deploy.
- Budget alert: `billingAccounts/01B848-8E32CB-2815E3/budgets/10829a81-6645-40ab-9386-9db0a8d211c3` ("signalspec-prod monthly budget", 10 USD/month, thresholds 50/90/100% + 100% forecast), created via `gcloud` (not Terraform; the CI deployer SA has no billing role).

### Decision that deviates from the plan
The plan asked for HTTP/2 (`--use-http2`). Cloud Run's flag makes it speak cleartext h2c to the container, but Next's `server.js` is HTTP/1.1, which broke requests. The service uses **`--no-use-http2`**; Cloud Run still serves HTTP/2 to clients over TLS. `deploy.sh` and `DEPLOYMENT.md` reflect this.

## Not done / next steps

1. **Path B (public repo indexing)** needs `GITHUB_PUBLIC_PAT` in Secret Manager (added to `active_optional_secrets` in `infra/terraform/terraform.tfvars` and pushed to `main`) and a user BYOK key.
2. **Path C (private repos)** needs a GitHub App (Contents + Metadata read-only, OAuth during install, expiring tokens, callback `https://<service>.run.app/api/auth/github/callback`) → secrets `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, added to `active_optional_secrets` + `github_app_slug` in `infra/terraform/terraform.tfvars`, plus the `NEXT_PUBLIC_GITHUB_APP_SLUG` GitHub repo variable; push to `main` so `terraform.yml` mounts the secrets and `deploy.yml` rebuilds (`./deploy.sh` remains a manual fallback).
3. Optional: `DEMO_FALLBACK_GEMINI_KEY` + `DEMO_PASSCODE` for keyless reviewers (max 6 secrets total to stay free).
4. Live (non-demo) LLM pipelines (`/api/repos/index`, `/api/signals/run`, `/api/clusters/[id]/solve`) are covered by unit tests with mocked providers; they have **not** been exercised end-to-end against real GitHub/LLM APIs.
5. Landing page hero & header were updated for GitHub sign-in + demo project entry, while the full landing redesign pass (redesign spec §5.4) and visual QA in a real browser (redesign spec §5.1 step 12) remain to do.
6. Deferred from multi-repo projects UI ([`PROJECTS_UI_UX.md`](PROJECTS_UI_UX.md)): feedback-bytes gauge in `FeedbackIngestionPanel`, multi-repo graph switching in `EvidenceDrawer` (currently uses the primary `repoGraph` only), focus return to the triggering list row after closing dialogs, fork/archived pills in the repo picker, and server-side `/projects` redirect before client hydration.
7. Future (deliberately disabled in UI): Cursor Cloud Agents, GitHub `@claude`/`@copilot` trigger, Linear Agent connectors; real payment processing (only the mock Vertex checkout exists).

## Gotchas

- `next.config.ts` must keep `serverExternalPackages: ['@google-cloud/firestore']` or the standalone build breaks.
- `.env*` is gitignored; `.env.example` is force-tracked and must contain placeholders only.
- Never log or persist BYOK keys, GitHub tokens or raw private source (enforced by `src/lib/security/__tests__/complianceAudit.test.ts`).
