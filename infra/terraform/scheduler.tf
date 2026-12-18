# ---------------------------------------------------------------------------
# Background feedback ingestion tick (Cloud Scheduler -> Cloud Run, OIDC)
# The route verifies the Google-signed ID token (audience + this SA's email).
# ---------------------------------------------------------------------------

locals {
  ingest_tick_url = "${trimsuffix(var.app_url, "/")}/api/internal/ingest-tick"
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "signalspec-scheduler"
  display_name = "SignalSpec Cloud Scheduler (ingest tick)"

  depends_on = [google_project_service.apis]
}

resource "google_cloud_run_v2_service_iam_member" "scheduler_invoker" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.signalspec.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.scheduler.email}"
}

resource "google_service_account_iam_member" "github_deployer_act_as_scheduler" {
  service_account_id = google_service_account.scheduler.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.github_deployer.email}"
}

resource "google_cloud_scheduler_job" "ingest_tick" {
  project          = var.project_id
  region           = var.region
  name             = "signalspec-ingest-tick"
  description      = "Processes pending project feedback in the background."
  schedule         = "*/15 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = local.ingest_tick_url

    oidc_token {
      service_account_email = google_service_account.scheduler.email
      audience              = local.ingest_tick_url
    }
  }

  depends_on = [
    google_project_service.apis,
    google_project_iam_member.github_deployer,
    google_service_account_iam_member.github_deployer_act_as_scheduler,
  ]
}
