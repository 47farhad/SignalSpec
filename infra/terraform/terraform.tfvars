project_id              = "signalspec-prod"
region                  = "asia-south1"
service_name            = "signalspec"
ar_repo                 = "signalspec"
github_repo             = "47farhad/SignalSpec"
github_app_slug         = "signalspec-app"
app_url                 = "https://signalspec-enndsztika-el.a.run.app"
initial_image           = "asia-south1-docker.pkg.dev/signalspec-prod/signalspec/signalspec:20261216101223"
active_optional_secrets = [
  "GITHUB_PUBLIC_PAT",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
]
