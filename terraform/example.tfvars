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

# domain = "oncall.example.com"
