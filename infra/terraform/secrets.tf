resource "google_secret_manager_secret" "session_encryption_key" {
  project   = var.project_id
  secret_id = "SESSION_ENCRYPTION_KEY"

  replication {
    auto {}
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.apis]
}

# Created out of band with a random version (like SESSION_ENCRYPTION_KEY), then adopted here.
import {
  to = google_secret_manager_secret.byok_encryption_key
  id = "projects/${var.project_id}/secrets/BYOK_ENCRYPTION_KEY"
}

resource "google_secret_manager_secret" "byok_encryption_key" {
  project   = var.project_id
  secret_id = "BYOK_ENCRYPTION_KEY"

  replication {
    auto {}
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.apis]
}

data "google_secret_manager_secret" "optional" {
  for_each = toset(var.active_optional_secrets)

  project   = var.project_id
  secret_id = each.key

  depends_on = [google_project_service.apis]
}
