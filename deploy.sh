#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# SignalSpec — Idempotent GCP Cloud Run Free-Tier Deployment Script
# Target cost guardrail: $0-$2/mo
#   - Cloud Run: min-instances=0, max-instances=3, 1 vCPU / 1 GiB, HTTP/2
#   - Artifact Registry: keeps ONLY the 2 most recent images (<0.5 GB free tier)
#   - Firestore: single (default) Native DB, NO TTL/PITR/backups
#   - Secret Manager: <= 6 active secrets ($0/mo free tier)
#   - Zero paid networking: NO Load Balancers, Cloud Armor, Cloud SQL, Static IPs,
#     or VPC Connectors
# ==============================================================================

PROJECT_ID="${PROJECT_ID:-${GOOGLE_CLOUD_PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}}"
REGION="${REGION:-asia-south1}"
SERVICE_NAME="${SERVICE_NAME:-signalspec}"
AR_REPO="${AR_REPO:-signalspec}"
GITHUB_APP_SLUG="${NEXT_PUBLIC_GITHUB_APP_SLUG:-signalspec}"
APP_URL="${NEXT_PUBLIC_APP_URL:-}"
USE_LOCAL_DOCKER="${USE_LOCAL_DOCKER:-false}"
IMAGE_TAG="${IMAGE_TAG:-$(git rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d%H%M%S)}"

if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "(unset)" ]]; then
  echo "ERROR: GCP PROJECT_ID is not set." >&2
  echo "Run: export PROJECT_ID=your-gcp-project-id  (or gcloud config set project your-gcp-project-id)" >&2
  exit 1
fi

if ! command -v gcloud >/dev/null 2>&1; then
  echo "ERROR: gcloud CLI is required but not found in PATH." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "ERROR: curl is required for post-deploy health verification." >&2
  exit 1
fi

IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}:${IMAGE_TAG}"

CLEANUP_POLICY_FILE=""
CLOUDBUILD_FILE=""
cleanup() {
  if [[ -n "${CLEANUP_POLICY_FILE}" && -f "${CLEANUP_POLICY_FILE}" ]]; then
    rm -f "${CLEANUP_POLICY_FILE}"
  fi
  if [[ -n "${CLOUDBUILD_FILE}" && -f "${CLOUDBUILD_FILE}" ]]; then
    rm -f "${CLOUDBUILD_FILE}"
  fi
}
trap cleanup EXIT

echo "==> Deploying SignalSpec"
echo "    Project:      ${PROJECT_ID}"
echo "    Region:       ${REGION}"
echo "    Service:      ${SERVICE_NAME}"
echo "    Image:        ${IMAGE_URI}"
echo "    GitHub Slug:  ${GITHUB_APP_SLUG}"
echo "    Local Docker: ${USE_LOCAL_DOCKER}"

# ------------------------------------------------------------------------------
# Step 1: Enable ONLY required free-tier GCP APIs
# (Never provision Load Balancers, Cloud Armor, Cloud SQL, Static IPs, or VPC Connectors)
# ------------------------------------------------------------------------------
echo "==> [1/7] Enabling required GCP APIs..."
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  secretmanager.googleapis.com \
  cloudbuild.googleapis.com \
  aiplatform.googleapis.com \
  --project="${PROJECT_ID}"

# ------------------------------------------------------------------------------
# Step 2: Ensure Artifact Registry Docker repo + 2-image cleanup policy (<0.5 GB free tier)
# ------------------------------------------------------------------------------
echo "==> [2/7] Configuring Artifact Registry (${AR_REPO}) with 2-image retention..."
if ! gcloud artifacts repositories describe "${AR_REPO}" \
  --location="${REGION}" \
  --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${AR_REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="SignalSpec container images (free-tier 2-image retention)" \
    --project="${PROJECT_ID}"
fi

CLEANUP_POLICY_FILE="$(mktemp)"
cat > "${CLEANUP_POLICY_FILE}" <<'EOF'
[
  {
    "name": "keep-latest-2-images",
    "action": {
      "type": "Keep"
    },
    "mostRecentVersions": {
      "keepCount": 2
    }
  },
  {
    "name": "delete-older-images",
    "action": {
      "type": "Delete"
    },
    "condition": {
      "tagState": "ANY",
      "olderThan": "3600s"
    }
  }
]
EOF

gcloud artifacts repositories set-cleanup-policies "${AR_REPO}" \
  --location="${REGION}" \
  --project="${PROJECT_ID}" \
  --policy="${CLEANUP_POLICY_FILE}" \
  --no-dry-run

# ------------------------------------------------------------------------------
# Step 3: Ensure Firestore (default) Native database exists
# Note: TTL policies, PITR, and backups are intentionally left OFF (paid features).
# 24h anonymous workspace expiry is enforced lazily in application code.
# ------------------------------------------------------------------------------
echo "==> [3/7] Verifying Firestore (default) Native database..."
if ! gcloud firestore databases describe \
  --database="(default)" \
  --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud firestore databases create \
    --database="(default)" \
    --location="${REGION}" \
    --type=firestore-native \
    --project="${PROJECT_ID}"
fi

# ------------------------------------------------------------------------------
# Step 4: Inspect Secret Manager secrets (<= 6 active secrets) & grant runtime IAM
# ------------------------------------------------------------------------------
echo "==> [4/7] Verifying Secret Manager secrets (max 6) & runtime IAM..."
REQUIRED_SECRETS=(
  "SESSION_ENCRYPTION_KEY"
  "BYOK_ENCRYPTION_KEY"
)
OPTIONAL_SECRETS=(
  "GITHUB_PUBLIC_PAT"
  "GITHUB_CLIENT_ID"
  "GITHUB_CLIENT_SECRET"
  "DEMO_FALLBACK_GEMINI_KEY"
  "DEMO_PASSCODE"
  "STRIPE_SECRET_KEY"
)

MISSING_REQUIRED=()
SECRET_MOUNTS=()

for secret_name in "${REQUIRED_SECRETS[@]}"; do
  if gcloud secrets describe "${secret_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    SECRET_MOUNTS+=("${secret_name}=${secret_name}:latest")
  else
    MISSING_REQUIRED+=("${secret_name}")
  fi
done

if [[ ${#MISSING_REQUIRED[@]} -gt 0 ]]; then
  echo "ERROR: Missing required Secret Manager secrets in project '${PROJECT_ID}':" >&2
  for missing in "${MISSING_REQUIRED[@]}"; do
    echo "  - ${missing}" >&2
  done
  echo "Create them before deploying (see DEPLOYMENT.md), e.g.:" >&2
  echo "  printf '%s' 'VALUE' | gcloud secrets create SECRET_NAME --data-file=- --project=${PROJECT_ID}" >&2
  exit 1
fi

for opt_secret in "${OPTIONAL_SECRETS[@]}"; do
  if gcloud secrets describe "${opt_secret}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    SECRET_MOUNTS+=("${opt_secret}=${opt_secret}:latest")
    echo "    Mounting optional secret: ${opt_secret}"
  else
    echo "    Skipping optional secret (not found): ${opt_secret}"
  fi
done

PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
RUNTIME_SA="${RUNTIME_SA:-${PROJECT_NUMBER}-compute@developer.gserviceaccount.com}"

echo "    Granting Secret Accessor & Datastore User to ${RUNTIME_SA}..."
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/secretmanager.secretAccessor" \
  --condition=None \
  --quiet >/dev/null

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/datastore.user" \
  --condition=None \
  --quiet >/dev/null

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/aiplatform.user" \
  --condition=None \
  --quiet >/dev/null

# ------------------------------------------------------------------------------
# Step 5: Build & push container image (Cloud Build default or local Docker)
# ------------------------------------------------------------------------------
echo "==> [5/7] Building and pushing container image..."
if [[ "${USE_LOCAL_DOCKER}" == "true" ]]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: USE_LOCAL_DOCKER=true requires docker CLI in PATH." >&2
    exit 1
  fi
  gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet
  docker build \
    --platform linux/amd64 \
    --build-arg "NEXT_PUBLIC_APP_URL=${APP_URL}" \
    --build-arg "NEXT_PUBLIC_GITHUB_APP_SLUG=${GITHUB_APP_SLUG}" \
    -t "${IMAGE_URI}" \
    .
  docker push "${IMAGE_URI}"
else
  CLOUDBUILD_FILE="$(mktemp)"
  cat > "${CLOUDBUILD_FILE}" <<'EOF'
steps:
  - name: 'gcr.io/cloud-builders/docker'
    args:
      - 'build'
      - '--build-arg'
      - 'NEXT_PUBLIC_APP_URL=${_APP_URL}'
      - '--build-arg'
      - 'NEXT_PUBLIC_GITHUB_APP_SLUG=${_GITHUB_APP_SLUG}'
      - '-t'
      - '${_IMAGE_URI}'
      - '.'
images:
  - '${_IMAGE_URI}'
EOF

  gcloud builds submit \
    --project="${PROJECT_ID}" \
    --config="${CLOUDBUILD_FILE}" \
    --substitutions="_IMAGE_URI=${IMAGE_URI},_APP_URL=${APP_URL},_GITHUB_APP_SLUG=${GITHUB_APP_SLUG}" \
    .
fi

# ------------------------------------------------------------------------------
# Step 6: Deploy to Cloud Run with locked free-tier guardrails
# ------------------------------------------------------------------------------
echo "==> [6/7] Deploying ${SERVICE_NAME} to Cloud Run..."
SECRETS_CSV="$(IFS=,; echo "${SECRET_MOUNTS[*]}")"
INGEST_TICK_SA_EMAIL="${INGEST_TICK_SA_EMAIL:-signalspec-scheduler@${PROJECT_ID}.iam.gserviceaccount.com}"
INGEST_TICK_AUDIENCE="${INGEST_TICK_AUDIENCE:-}"
ENV_VARS="GOOGLE_CLOUD_PROJECT=${PROJECT_ID},NEXT_PUBLIC_GITHUB_APP_SLUG=${GITHUB_APP_SLUG},ENABLE_LOCAL_AGENT_BRIDGE=false,GOOGLE_VERTEX_PROJECT=${PROJECT_ID},GOOGLE_VERTEX_LOCATION=global,INGEST_TICK_SA_EMAIL=${INGEST_TICK_SA_EMAIL}"
if [[ -n "${APP_URL}" ]]; then
  ENV_VARS="${ENV_VARS},NEXT_PUBLIC_APP_URL=${APP_URL}"
  if [[ -z "${INGEST_TICK_AUDIENCE}" ]]; then
    INGEST_TICK_AUDIENCE="${APP_URL%/}/api/internal/ingest-tick"
  fi
fi
if [[ -n "${INGEST_TICK_AUDIENCE}" ]]; then
  ENV_VARS="${ENV_VARS},INGEST_TICK_AUDIENCE=${INGEST_TICK_AUDIENCE}"
fi

gcloud run deploy "${SERVICE_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --platform=managed \
  --image="${IMAGE_URI}" \
  --service-account="${RUNTIME_SA}" \
  --cpu=1 \
  --memory=1Gi \
  --min-instances=0 \
  --max-instances=3 \
  --concurrency=50 \
  --timeout=300 \
  --no-use-http2 \
  --cpu-throttling \
  --allow-unauthenticated \
  --set-env-vars="${ENV_VARS}" \
  --set-secrets="${SECRETS_CSV}"

# ------------------------------------------------------------------------------
# Step 7: Resolve *.run.app URL, sync NEXT_PUBLIC_APP_URL if unset, verify /api/healthz
# ------------------------------------------------------------------------------
echo "==> [7/7] Verifying deployed service health..."
SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --format='value(status.url)')"

if [[ -z "${SERVICE_URL}" ]]; then
  echo "ERROR: Could not resolve Cloud Run service URL for ${SERVICE_NAME}." >&2
  exit 1
fi

if [[ -z "${APP_URL}" ]]; then
  TICK_AUD="${INGEST_TICK_AUDIENCE:-${SERVICE_URL%/}/api/internal/ingest-tick}"
  echo "    Setting NEXT_PUBLIC_APP_URL=${SERVICE_URL} and INGEST_TICK_AUDIENCE=${TICK_AUD} on Cloud Run service..."
  gcloud run services update "${SERVICE_NAME}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --update-env-vars="NEXT_PUBLIC_APP_URL=${SERVICE_URL},INGEST_TICK_AUDIENCE=${TICK_AUD}" \
    --quiet
fi

HEALTH_RESPONSE="$(curl -fsS "${SERVICE_URL}/api/healthz")"
echo "==> Deployment complete!"
echo "    Service URL:     ${SERVICE_URL}"
echo "    Health Check:    ${HEALTH_RESPONSE}"
echo "    OAuth Callback:  ${SERVICE_URL}/api/auth/github/callback"
