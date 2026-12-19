resource "google_cloud_run_v2_service" "signalspec" {
  project  = var.project_id
  name     = var.service_name
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"

  template {
    service_account                  = google_service_account.runtime.email
    max_instance_request_concurrency = 50
    timeout                          = "300s"

    scaling {
      min_instance_count = 0
      max_instance_count = 3
    }

    containers {
      image = var.initial_image

      ports {
        container_port = 8080
        name           = "http1"
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }

      env {
        name  = "GOOGLE_VERTEX_PROJECT"
        value = var.project_id
      }

      env {
        name  = "GOOGLE_VERTEX_LOCATION"
        value = var.vertex_location
      }

      env {
        name  = "NEXT_PUBLIC_GITHUB_APP_SLUG"
        value = var.github_app_slug
      }

      env {
        name  = "ENABLE_LOCAL_AGENT_BRIDGE"
        value = "false"
      }

      env {
        name  = "NEXT_PUBLIC_APP_URL"
        value = var.app_url
      }

      env {
        name  = "INGEST_TICK_AUDIENCE"
        value = local.ingest_tick_url
      }

      env {
        name  = "INGEST_TICK_SA_EMAIL"
        value = google_service_account.scheduler.email
      }

      env {
        name = "SESSION_ENCRYPTION_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.session_encryption_key.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "BYOK_ENCRYPTION_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.byok_encryption_key.secret_id
            version = "latest"
          }
        }
      }

      dynamic "env" {
        for_each = toset(var.active_optional_secrets)
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = data.google_secret_manager_secret.optional[env.key].secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
      scaling,
    ]
  }

  depends_on = [
    google_project_service.apis,
    google_secret_manager_secret.session_encryption_key,
    google_secret_manager_secret.byok_encryption_key,
    google_project_iam_member.runtime,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.signalspec.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
