output "service_url" {
  description = "Live Cloud Run service URL."
  value       = google_cloud_run_v2_service.signalspec.uri
}

output "wif_provider_name" {
  description = "Workload Identity Provider resource name for GitHub Actions."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "github_deployer_sa_email" {
  description = "Email of the GitHub Actions deployer service account."
  value       = google_service_account.github_deployer.email
}

output "runtime_sa_email" {
  description = "Email of the Cloud Run runtime service account."
  value       = google_service_account.runtime.email
}

output "artifact_registry_url" {
  description = "Artifact Registry Docker repository URL."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.signalspec.repository_id}"
}

output "scheduler_sa_email" {
  description = "Email of the Cloud Scheduler service account that invokes the ingest tick."
  value       = google_service_account.scheduler.email
}
