# Copy this file to portal.tfvars, which Git ignores, and change it.

project = "acme-tools"
region  = "us-central1"

# Who can open the portal. Who can change the schedule is decided inside it.
members = [
  "group:engineering@example.com",
]

# The names of secrets that you create by hand, so that their values never go through Terraform.
github_app_secrets = {
  id          = "on-call-portal-github-app-id"
  private_key = "on-call-portal-github-app-key"
}
slack_token_secret   = "on-call-portal-slack-token"
anthropic_key_secret = "on-call-portal-anthropic-key"

# What Sentry and Datadog know that never reached Slack. They also need their part of the configuration.
# sentry_token_secret  = "on-call-portal-sentry-token"
# datadog_token_secret = "on-call-portal-datadog-token"

# Calls after hours. Turn them on when the team has tried them from Schedule.
# twilio_secrets = {
#   account = "on-call-portal-twilio-account"
#   key     = "on-call-portal-twilio-key"
#   secret  = "on-call-portal-twilio-secret"
# }
# twilio_from = "+15550100100"
# phone_calls = true

# domain = "oncall.example.com"
