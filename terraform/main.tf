data "google_project" "portal" {
  project_id = var.project
}

locals {
  config = jsondecode(file("${path.module}/${var.config_file}"))
  number = data.google_project.portal.number
  images = "${var.region}-docker.pkg.dev/${var.project}/${var.name}/${var.name}"

  # What the portal reads in each project, taken from the products of its configuration.
  cloud_projects    = toset([for product in local.config.products : product.googleCloud.project if try(product.googleCloud, null) != null])
  database_projects = toset([for product in local.config.products : product.databases.project if try(product.databases, null) != null])
  reads = merge(
    { for pair in setproduct(local.cloud_projects, ["run.viewer", "cloudscheduler.viewer", "monitoring.viewer"]) :
    "${pair[0]} ${pair[1]}" => { project = pair[0], role = "roles/${pair[1]}" } },
    { for pair in setproduct(local.database_projects, ["cloudsql.viewer", "monitoring.viewer"]) :
    "${pair[0]} ${pair[1]}" => { project = pair[0], role = "roles/${pair[1]}" } },
  )

  # The values of these secrets are never here: only their names.
  secrets = {
    for name, secret in {
      ANTHROPIC_API_KEY      = var.anthropic_key_secret
      ON_CALL_SLACK_TOKEN    = var.slack_token_secret
      ON_CALL_SENTRY_TOKEN   = var.sentry_token_secret
      ON_CALL_DATADOG_TOKEN  = var.datadog_token_secret
      GITHUB_APP_ID          = try(var.github_app_secrets.id, null)
      GITHUB_APP_PRIVATE_KEY = try(var.github_app_secrets.private_key, null)
      GITHUB_TOKEN           = var.github_token_secret
      ON_CALL_TWILIO_ACCOUNT = try(var.twilio_secrets.account, null)
      ON_CALL_TWILIO_KEY     = try(var.twilio_secrets.key, null)
      ON_CALL_TWILIO_SECRET  = try(var.twilio_secrets.secret, null)
    } : name => secret if secret != null
  }

  settings = {
    for name, value in {
      PORTAL_CONFIG             = "/config/portal.json"
      PORTAL_URL                = var.domain == null ? "https://${var.name}-${local.number}.${var.region}.run.app" : "https://${var.domain}"
      IAP_AUDIENCE              = "/projects/${local.number}/locations/${var.region}/services/${var.name}"
      ON_CALL_BUCKET            = google_storage_bucket.schedule.name
      ON_CALL_SLACK_DM          = var.slack_direct_messages ? null : "off"
      ON_CALL_SLACK_DM_FINDINGS = var.tell_findings ? "on" : "off"
      ON_CALL_SLACK_CHANNEL     = var.slack_announcements_channel
      ON_CALL_CALLS             = var.phone_calls ? "on" : "off"
      ON_CALL_TWILIO_FROM       = var.twilio_from
    } : name => value if value != null
  }
}

resource "google_project_service" "needed" {
  for_each = toset([
    "artifactregistry.googleapis.com",
    "cloudbuild.googleapis.com",
    "iap.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "storage.googleapis.com",
  ])

  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "images" {
  repository_id = var.name
  location      = var.region
  format        = "DOCKER"
  description   = "Images of the portal"

  depends_on = [google_project_service.needed]
}

# The account of the portal. It can only look at the projects of the products.

resource "google_service_account" "portal" {
  account_id   = var.name
  display_name = "On-call portal"
}

resource "google_project_iam_member" "reads" {
  for_each = local.reads

  project = each.value.project
  role    = each.value.role
  member  = google_service_account.portal.member
}

# The on-call schedule, which is the only thing that the portal saves.

resource "google_storage_bucket" "schedule" {
  name                        = coalesce(var.bucket, "${var.project}-${var.name}")
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_storage_bucket_iam_member" "schedule" {
  bucket = google_storage_bucket.schedule.name
  role   = "roles/storage.objectUser"
  member = google_service_account.portal.member
}

# The configuration of the company, and the keys that were stored by hand.

resource "google_secret_manager_secret" "config" {
  secret_id = "${var.name}-config"

  replication {
    auto {}
  }

  depends_on = [google_project_service.needed]
}

resource "google_secret_manager_secret_version" "config" {
  secret      = google_secret_manager_secret.config.id
  secret_data = file("${path.module}/${var.config_file}")

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_secret_manager_secret_iam_member" "config" {
  secret_id = google_secret_manager_secret.config.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.portal.member
}

resource "google_secret_manager_secret_iam_member" "keys" {
  for_each = local.secrets

  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.portal.member
}

# One instance that never sleeps: it is what sends the messages to who is on call.

resource "google_cloud_run_v2_service" "portal" {
  name                = var.name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  iap_enabled         = true
  deletion_protection = false

  template {
    service_account = google_service_account.portal.email

    scaling {
      min_instance_count = 1
      max_instance_count = 1
    }

    containers {
      image = var.image

      resources {
        limits            = { cpu = "1", memory = "1Gi" }
        cpu_idle          = false
        startup_cpu_boost = true
      }

      dynamic "env" {
        for_each = local.settings
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }

      volume_mounts {
        name       = "config"
        mount_path = "/config"
      }
    }

    volumes {
      name = "config"
      secret {
        secret = google_secret_manager_secret.config.secret_id
        items {
          path    = "portal.json"
          version = google_secret_manager_secret_version.config.version
        }
      }
    }
  }

  lifecycle {
    # Written by whatever published the service last.
    ignore_changes = [client, client_version, template[0].labels, template[0].annotations]
  }

  depends_on = [
    google_project_service.needed,
    google_secret_manager_secret_iam_member.config,
    google_secret_manager_secret_iam_member.keys,
    google_storage_bucket_iam_member.schedule,
  ]
}

# Google signs people in before anything reaches the portal, and only lets in the members.

resource "google_project_service_identity" "sign_in" {
  provider = google-beta
  service  = "iap.googleapis.com"

  depends_on = [google_project_service.needed]
}

resource "google_cloud_run_v2_service_iam_member" "sign_in" {
  name     = google_cloud_run_v2_service.portal.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:service-${local.number}@gcp-sa-iap.iam.gserviceaccount.com"

  depends_on = [google_project_service_identity.sign_in]
}

resource "google_iap_web_cloud_run_service_iam_member" "members" {
  for_each = var.members

  cloud_run_service_name = google_cloud_run_v2_service.portal.name
  location               = var.region
  role                   = "roles/iap.httpsResourceAccessor"
  member                 = each.value
}

resource "google_cloud_run_domain_mapping" "portal" {
  count = var.domain == null ? 0 : 1

  name     = var.domain
  location = var.region

  metadata {
    namespace = var.project
  }

  spec {
    route_name = google_cloud_run_v2_service.portal.name
  }

  lifecycle {
    # Google does not say it back, so a mapping made by hand would look like it has to be made again.
    ignore_changes = [spec[0].certificate_mode]
  }
}
