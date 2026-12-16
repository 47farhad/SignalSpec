terraform {
  required_version = ">= 1.9.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }

  backend "gcs" {
    bucket = "signalspec-prod-tfstate"
    prefix = "signalspec/prod"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
