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

resource "google_secret_manager_secret" "optional" {
  for_each = toset(var.active_optional_secrets)

  project   = var.project_id
  secret_id = each.key

  replication {
    auto {}
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.apis]
}
