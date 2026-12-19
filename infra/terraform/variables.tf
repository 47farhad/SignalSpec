variable "project_id" {
  description = "GCP project ID for SignalSpec."
  type        = string
}

variable "region" {
  description = "Default GCP region for SignalSpec resources."
  type        = string
}

variable "vertex_location" {
  description = "Vertex AI location used for Gemini calls (independent of the Cloud Run region)."
  type        = string
  default     = "global"
}

variable "service_name" {
  description = "Cloud Run service name."
  type        = string
}

variable "ar_repo" {
  description = "Artifact Registry Docker repository ID."
  type        = string
}

variable "github_repo" {
  description = "GitHub repository in owner/name format allowed to authenticate via WIF."
  type        = string
}

variable "github_app_slug" {
  description = "Public GitHub App slug exposed to the Next.js frontend."
  type        = string
}

variable "app_url" {
  description = "Public Cloud Run service URL."
  type        = string
}

variable "initial_image" {
  description = "Initial container image URI (ignored after import; updated by CI/CD)."
  type        = string
}

variable "active_optional_secrets" {
  description = "Optional Secret Manager secret names that have versions and should be mounted in Cloud Run."
  type        = list(string)
  default     = []

  validation {
    condition = alltrue([
      for s in var.active_optional_secrets : contains([
        "GITHUB_PUBLIC_PAT",
        "GITHUB_CLIENT_ID",
        "GITHUB_CLIENT_SECRET",
        "DEMO_FALLBACK_GEMINI_KEY",
        "DEMO_PASSCODE",
        "STRIPE_SECRET_KEY",
      ], s)
    ])
    error_message = "active_optional_secrets may only contain: GITHUB_PUBLIC_PAT, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, DEMO_FALLBACK_GEMINI_KEY, DEMO_PASSCODE, STRIPE_SECRET_KEY."
  }
}
