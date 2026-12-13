output "pages_project_name" {
  value = module.ai_secops_pages.pages_project_name
}

output "cloud_run_service_url" {
  value       = module.cloud_run_lab.service_uri
  description = "Set as CLOUD_RUN_ORIGIN_AI_SECOPS in 0trust-lab-router after the first deploy."
}

output "kms_token_key_version" {
  value       = local.key_version_ids["token"]
  description = "KMS key version that signs Broker delegated tokens."
}

output "kms_approval_key_version" {
  value = local.key_version_ids["approval"]
}

output "kms_ledger_key_version" {
  value = local.key_version_ids["ledger"]
}

output "kms_soar_key_version" {
  value       = local.key_version_ids["soar"]
  description = "KMS key version that signs outbound Tines 3B ES256 Dispatch JWTs."
}

output "tines_webhook_url_secret_id" {
  value       = google_secret_manager_secret.tines_webhook_url.secret_id
  description = "Populate out of band with scripts/set-tines-secrets.sh."
}

output "tines_public_key_secret_id" {
  value       = google_secret_manager_secret.tines_public_key.secret_id
  description = "Tines 3B ECDSA public key PEM for asymmetric signature verification."
}

output "agent_identity_issuer" {
  value       = local.agent_issuer
  description = "Issuer the Broker requires on agent ID tokens."
}

output "evidence_bucket_name" {
  value       = google_storage_bucket.evidence.name
  description = "Retention-locked bucket holding signed ledger rows and sealed batches."
}
