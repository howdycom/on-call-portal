variable "project" {
  description = "The Google Cloud project where the portal runs."
  type        = string
}

variable "region" {
  description = "The region where the portal runs. Custom domains only work in some of them."
  type        = string
  default     = "us-central1"
}

variable "name" {
  description = "The name of the service, its account and its image repository."
  type        = string
  default     = "on-call-portal"
}

variable "image" {
  description = "The full address of the image to run. deploy.sh builds one for each commit and fills it in."
  type        = string
}

variable "config_file" {
  description = "The configuration of your company, from this folder. It is stored as a secret, never in the image."
  type        = string
  default     = "../portal.config.json"
}

variable "members" {
  description = "Who can open the portal, such as user:ada@example.com, group:engineering@example.com or domain:example.com."
  type        = set(string)

  validation {
    condition     = alltrue([for member in var.members : can(regex("^(user|group|domain):[^@:]+(@[^@:]+)?$", member))])
    error_message = "Write each member as user:, group: or domain:. The portal cannot be open to everybody."
  }
}

variable "github_app_secrets" {
  description = "The secrets with the id and the private key of the GitHub App that reads your repositories."
  type = object({
    id          = string
    private_key = string
  })
  default = null
}

variable "github_token_secret" {
  description = "The secret with a read-only GitHub token, when you do not use an App."
  type        = string
  default     = null

  validation {
    condition     = (var.github_token_secret == null) != (var.github_app_secrets == null)
    error_message = "Set github_app_secrets or github_token_secret, and only one of them."
  }
}

variable "slack_token_secret" {
  description = "The secret with the token of the Slack app. Without it, the portal does not read or write in Slack."
  type        = string
  default     = null
}

variable "anthropic_key_secret" {
  description = "The secret with the Anthropic API key of the copilot. Without it, the portal has no copilot."
  type        = string
  default     = null
}

variable "sentry_token_secret" {
  description = "The secret with a token of Sentry that can only read issues. It needs the part sentry of the configuration."
  type        = string
  default     = null
}

variable "datadog_token_secret" {
  description = "The secret with a token of Datadog that can only read monitors and events. It needs the part datadog of the configuration."
  type        = string
  default     = null
}

variable "slack_direct_messages" {
  description = "Whether who is on call gets a direct message for each new message in the channels."
  type        = bool
  default     = true
}

variable "tell_findings" {
  description = "Whether the problems that the portal finds by itself are sent as direct messages too."
  type        = bool
  default     = false
}

variable "slack_announcements_channel" {
  description = "The id of the channel for the Monday announcement. It also turns on the personal reminders."
  type        = string
  default     = null
}

variable "twilio_secrets" {
  description = "The secrets with the account SID of Twilio, and the SID and the secret of an API key that can start calls."
  type = object({
    account = string
    key     = string
    secret  = string
  })
  default = null
}

variable "twilio_from" {
  description = "The Twilio number that the calls come from, with + and the country code."
  type        = string
  default     = null
}

variable "phone_calls" {
  description = "Whether the alerts in onCall.calls of the configuration call by phone after hours."
  type        = bool
  default     = false

  validation {
    condition     = !var.phone_calls || (var.twilio_secrets != null && var.twilio_from != null && var.slack_token_secret != null)
    error_message = "The calls need twilio_secrets, twilio_from and slack_token_secret."
  }
}

variable "domain" {
  description = "An address of yours for the portal, such as oncall.example.com. Its domain has to be verified in Google first."
  type        = string
  default     = null
}

variable "bucket" {
  description = "The name of the bucket with the on-call schedule. By default, the project and the name of the service."
  type        = string
  default     = null
}
