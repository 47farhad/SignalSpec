# SignalSpec Deployment & Operations Runbook

SignalSpec is packaged as a stateless Next.js 15 (`output: 'standalone'`) monolith running on **Google Cloud Run** (`node:22-alpine`, `1 vCPU / 1 GiB RAM`, scale-to-zero) with **Cloud Firestore** (`(default)` Native database) and **Secret Manager** (`<= 6` active secrets), engineered to run within a **$0–$2/month** GCP free-tier budget.

---

## 1. Local Quickstart

### Prerequisites
- **Node.js 22+** and **npm**
- *(Optional)* A BYOK LLM API key (Anthropic, Google Gemini, or OpenAI) stored in browser `sessionStorage` via the UI Settings modal
- *(Optional)* A GCP project if testing live Firestore persistence locally

### Run Locally
```bash
npm install
cp .env.example .env.local
```

1. **Instant Path A Demo (`dubinc/dub`):**
   No GCP project, GitHub OAuth app, or LLM key is required to explore the pre-indexed Path A `dubinc/dub` workspace.
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) and launch the pre-indexed demo workspace. When `GOOGLE_CLOUD_PROJECT` is unset locally, SignalSpec uses its built-in in-memory fallback store.

2. **Public & Private Repos Locally:**
   Populate `GITHUB_PUBLIC_PAT` (public repos) and/or `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `SESSION_ENCRYPTION_KEY` (`openssl rand -hex 32`) in `.env.local`.

3. **Optional Local Agent Bridge (Dev Only):**
   To enable one-click spec handoff to your local `claude` CLI in development, set both variables in `.env.local` (never in production):
   ```bash
   ENABLE_LOCAL_AGENT_BRIDGE=true
   TARGET_REPO_DIR=/absolute/path/to/your/local/repo
   ```
   The `/api/local-bridge/launch` endpoint enforces 4 security guardrails:
   1. Disabled unless `ENABLE_LOCAL_AGENT_BRIDGE=true` and `NODE_ENV !== "production"`, and rejects non-loopback `Host` / `X-Forwarded-For` requests.
   2. Authenticated with a constant-time per-session bearer token (`Authorization: Bearer ...` or `X-Local-Bridge-Token`).
   3. Restricted strictly to the allowlisted `TARGET_REPO_DIR`.
   4. Writes `.claude/specs/<slug>.md` inside `TARGET_REPO_DIR` and invokes `spawn("claude", [...], { shell: false })` referencing only the static relative spec path.

---

## 2. GitHub App Creation Checklist (Private Repo OAuth)

Create a GitHub App at **GitHub Settings -> Developer settings -> GitHub Apps -> New GitHub App**:

- **GitHub App name / slug:** e.g. `signalspec` (set `NEXT_PUBLIC_GITHUB_APP_SLUG` to this exact slug so the `"Manage / Add Private Repos"` link resolves `https://github.com/apps/<slug>/installations/new`).
- **Homepage URL:** `https://<your-cloud-run-service>.run.app` (update after first Cloud Run deploy if unknown beforehand).
- **Callback URL:**
  - Local dev: `http://localhost:3000/api/auth/github/callback`
  - Production: `https://<your-cloud-run-service>.run.app/api/auth/github/callback`
- **OAuth & Token Settings:**
  - Check **Request user authorization (OAuth) during installation**.
  - Keep **Expire user authorization tokens** enabled (8-hour expiring user access tokens with refresh token rotation).
- **Webhook:** Uncheck **Active** (not needed; zero webhook infra).
- **Repository permissions (Read-only minimum privilege):**
  - **Contents:** `Read-only`
  - **Metadata:** `Read-only`
  - Leave all other permissions set to `No access`.
- Generate a **Client Secret** and record both `Client ID` (`GITHUB_CLIENT_ID`) and `Client Secret` (`GITHUB_CLIENT_SECRET`).

---

## 3. GCP Project, Firestore & Secret Manager Setup

### Set Target Project & Region
```bash
export PROJECT_ID="your-gcp-project-id"
export REGION="asia-south1"
gcloud config set project "${PROJECT_ID}"
```

### Enable Required APIs & Create Firestore `(default)` Database
`./deploy.sh` handles this idempotently, or you can pre-create the database manually:
```bash
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  secretmanager.googleapis.com \
  cloudbuild.googleapis.com

gcloud firestore databases create \
  --database="(default)" \
  --location="${REGION}" \
  --type=firestore-native
```
> **Free-Tier Rule:** Use ONLY the single `(default)` Native database. Leave **TTL policies, Point-in-Time Recovery (PITR), and scheduled backups OFF** (paid features). SignalSpec enforces 24-hour anonymous workspace expiry lazily in application code.

### Create Secret Manager Secrets (`<= 6` Active Secrets)
GCP Secret Manager provides **6 active secret versions/month free**. Create the 4 required secrets first, plus up to 2 optional demo fallback secrets:

```bash
# 1. GitHub App Client ID (Required)
printf '%s' 'Iv1.your_client_id' | gcloud secrets create GITHUB_CLIENT_ID --data-file=-

# 2. GitHub App Client Secret (Required)
printf '%s' 'your_client_secret' | gcloud secrets create GITHUB_CLIENT_SECRET --data-file=-

# 3. Read-only GitHub PAT for public repos (Required)
printf '%s' 'github_pat_your_readonly_token' | gcloud secrets create GITHUB_PUBLIC_PAT --data-file=-

# 4. 32-byte hex AES-256-GCM cookie encryption key (Required)
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create SESSION_ENCRYPTION_KEY --data-file=-

# 4b. 32-byte hex HKDF root for opt-in saved BYOK keys (Required; decoupled from SESSION_ENCRYPTION_KEY rotation)
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create BYOK_ENCRYPTION_KEY --data-file=-

# 5. Optional: Passcode-gated Gemini API key for keyless reviewers
# printf '%s' 'AIzaSy...' | gcloud secrets create DEMO_FALLBACK_GEMINI_KEY --data-file=-

# 6. Optional: Passcode unlocking DEMO_FALLBACK_GEMINI_KEY
# printf '%s' 'your-demo-passcode' | gcloud secrets create DEMO_PASSCODE --data-file=-
```

> **Important Secret Version Cost Hygiene:** Secret Manager charges per **active** secret version above 6. Whenever you rotate a secret (`gcloud secrets versions add ...`), **destroy** the previous version so total active versions stay `<= 6`:
> ```bash
> gcloud secrets versions destroy <OLD_VERSION> --secret=<SECRET_NAME>
> ```

---

## 4. One-Command Deployment (`./deploy.sh`)

Ensure `deploy.sh` is executable and run it from the repository root:
```bash
chmod +x deploy.sh
NEXT_PUBLIC_GITHUB_APP_SLUG="signalspec" ./deploy.sh
```

What `deploy.sh` performs idempotently:
1. Enables only the 5 required free-tier APIs (`run`, `artifactregistry`, `firestore`, `secretmanager`, `cloudbuild`).
2. Creates Artifact Registry repo `signalspec` (if missing) and applies a **2-image retention cleanup policy** (`keepCount: 2`, deleting older/untagged images).
3. Verifies or creates the Firestore `(default)` Native database.
4. Verifies required Secret Manager secrets (`<= 6` total) and grants the Cloud Run runtime service account `roles/secretmanager.secretAccessor` and `roles/datastore.user`.
5. Builds and pushes the `node:22-alpine` standalone image via Cloud Build (or local Docker with `USE_LOCAL_DOCKER=true`).
6. Deploys to Cloud Run with locked flags: `--cpu=1 --memory=1Gi --min-instances=0 --max-instances=3 --concurrency=50 --timeout=300 --no-use-http2 --cpu-throttling --allow-unauthenticated` (Cloud Run terminates external HTTP/2 over TLS automatically while speaking HTTP/1.1 to Next.js `server.js`) and `ENABLE_LOCAL_AGENT_BRIDGE=false`, plus `INGEST_TICK_AUDIENCE` and `INGEST_TICK_SA_EMAIL` so Cloud Scheduler's background ingestion tick stays configured.
7. Resolves the assigned `https://*.run.app` URL, updates `NEXT_PUBLIC_APP_URL` and `INGEST_TICK_AUDIENCE` if unset on initial deploy, and verifies `GET /api/healthz`.

> **First-Deploy OAuth Callback Sync:** After the first deploy prints your `https://<service>.run.app` URL, add `https://<service>.run.app/api/auth/github/callback` as the Callback URL in your GitHub App settings. On subsequent redeploys, pass `NEXT_PUBLIC_APP_URL="https://<service>.run.app" ./deploy.sh` so the build-time URL matches immediately.

### Verify Artifact Registry 2-Image Cleanup Policy
```bash
gcloud artifacts repositories list-cleanup-policies signalspec \
  --location="${REGION}" \
  --project="${PROJECT_ID}"

gcloud artifacts docker images list \
  "${REGION}-docker.pkg.dev/${PROJECT_ID}/signalspec/signalspec"
```

---

## 4b. Terraform + GitHub Actions CI/CD

Infrastructure is defined in `infra/terraform/` (Cloud Run, Firestore `(default)`, and Artifact Registry in `asia-south1` Mumbai; remote state bucket `signalspec-prod-tfstate` in `us-central1`) and shipped by `.github/workflows/`:

| Workflow | Trigger | Purpose |
| :--- | :--- | :--- |
| `ci.yml` | PR / push to `main` | Full gate (lint, tsc, tests, build), `terraform fmt`/`validate`, and `terraform plan` on PRs touching `infra/terraform/**` |
| `deploy.yml` | Push to `main` (non-docs/infra) or manual | Gate, build image (SHA tag) to Artifact Registry, `gcloud run services update --image`, `/api/healthz` smoke test |
| `terraform.yml` | Manual (`plan`/`apply`) or push touching `infra/terraform/**` | Plan + apply under the `production` environment (enable required reviewers there for manual approval) |

Auth is keyless via Workload Identity Federation (`google-github-actions/auth`); no service account keys are stored in GitHub.

Required GitHub repository **variables** (Settings → Secrets and variables → Actions → Variables): `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_WIF_PROVIDER`, `GCP_DEPLOYER_SA`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_GITHUB_APP_SLUG`.

`./deploy.sh` (section 4) remains available as a manual CLI fallback.

---

## 5. Optional Firestore Demo Seeding

SignalSpec serves the pre-indexed `dubinc/dub` Path A workspace directly from `src/data/demoDubWorkspace.ts`, and you can also pre-populate it in Firestore (`workspaces/demo-dub` and `publicRepoSnapshots/...`) using the included verification seeder:

```bash
# Requires Application Default Credentials (gcloud auth application-default login)
GOOGLE_CLOUD_PROJECT="${PROJECT_ID}" npx tsx scripts/seed-demo.ts
```

The script writes the demo workspace, `RepoGraph`, `SignalRun`, `SolutionSet`s, and `CompiledSpec`s to Firestore and runs a round-trip hydration check.

---

## 6. GCP Free-Tier Cost Guardrail Summary ($0–$2/mo)

| Resource | Locked Configuration | Paid Traps Explicitly Avoided | Expected Cost |
| :--- | :--- | :--- | :--- |
| **Cloud Run** | `min-instances=0`, `max-instances=3`, `1 vCPU`, `1 GiB`, `concurrency=50`, `timeout=300s`, `--cpu-throttling`, `--no-use-http2`, default `*.run.app` URL | No `min-instances >= 1`, no Cloud Load Balancing, no Cloud Armor, no Static IPs, no VPC Connectors | `$0.00–$0.50/mo` (covered by 2M reqs + 360k vCPU-sec free tier) |
| **Artifact Registry** | Single Docker repo with `keepCount: 2` cleanup policy deleting older/untagged images | Unbounded image builds exceeding 0.5 GB storage | `$0.00–$0.10/mo` (< 0.5 GB free tier) |
| **Cloud Firestore** | Single `(default)` Native DB, 150 KB input cap, 24h anon expiry enforced lazily in app code | No TTL policies, no PITR, no scheduled backups, no secondary DBs | `$0.00/mo` (1 GiB + 50k reads / 20k writes daily free tier) |
| **Secret Manager** | `<= 6` active secrets (`5` required + `0–1` optional), destroy old versions on rotation | > 6 active secret versions | `$0.00/mo` (6 active versions free) |
| **Cloud SQL / Redis** | Not used (stateless app + Firestore + in-browser `sessionStorage` BYOK keys) | Managed Postgres / Memorystore fixed monthly charges | `$0.00/mo` |
| **Estimated Total** | **Low-to-moderate demo traffic** | **All always-on/enterprise GCP add-ons excluded** | **$0–$2/month** |
