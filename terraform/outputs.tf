output "url" {
  description = "Where the portal is."
  value       = local.settings.PORTAL_URL
}

output "service_account" {
  description = "The account of the portal."
  value       = google_service_account.portal.email
}

output "dns_records" {
  description = "What to add to your domain so that it reaches the portal."
  value       = [for record in try(google_cloud_run_domain_mapping.portal[0].status[0].resource_records, []) : "${record.type} ${record.name} ${record.rrdata}"]
}
