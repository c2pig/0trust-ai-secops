provider "cloudflare" {}

provider "google" {
  project = var.gcp_project_id
  region  = var.gcp_region
}

locals {
  signing_keys = {
    token    = "key-delegated-token-es256"
    approval = "key-approval-es256"
    ledger   = "key-ledger-es256"
    soar     = "key-soar-dispatch-es256"
  }
  agent_trust_domain = "agents.global.proj-${data.google_project.this.number}.system.id.goog"
  agent_issuer       = "https://sts.googleapis.com/v1/projects/${data.google_project.this.number}/locations/global/workloadIdentityPools/${local.agent_trust_domain}"
  agent_real         = var.agent_engine_resource != ""
  key_version_ids    = module.kms_signer.key_version_ids
}

data "google_project" "this" {
  project_id = var.gcp_project_id
}

# ==============================================================================
# Plane 1 · Static SPA Hosting (Cloudflare Pages)
# ==============================================================================
module "ai_secops_pages" {
  source = "git::https://github.com/c2pig/managed-infrastructure.git//modules/cloudflare-pages-lab?ref=v1.2.0"

  cloudflare_account_id = var.cloudflare_account_id
  cloudflare_zone_id    = var.cloudflare_zone_id
  state_kv_namespace_id = var.state_kv_namespace_id
  pages_project_name    = "0trust-ai-secops"
  enable_custom_domain  = false

  plain_env_vars = {
    ENVIRONMENT = var.environment
  }

  secret_env_vars = {}
}

# ==============================================================================
# Required APIs
# ==============================================================================
resource "google_project_service" "lab_apis" {
  for_each = toset(["cloudkms.googleapis.com", "storage.googleapis.com", "aiplatform.googleapis.com"])

  project            = var.gcp_project_id
  service            = each.value
  disable_on_destroy = false
}

# ==============================================================================
# Plane 3 · GCP Cloud KMS (4 ES256 SOFTWARE keys, ~$0.24/mo)
#   token    : Broker delegated tokens (JWKS served at /.well-known/jwks.json)
#   approval : Single-use args-bound human approval tokens
#   ledger   : Hash-chained ledger rows and sealed Merkle batches
#   soar     : Outbound Tines 3B Dispatch JWTs (zero shared secrets)
# ==============================================================================
module "kms_signer" {
  source = "git::https://github.com/c2pig/managed-infrastructure.git//modules/kms-signer?ref=v1.2.0"

  gcp_project_id = var.gcp_project_id
  gcp_region     = var.gcp_region
  key_ring_name  = "kr-ai-secops"

  keys = {
    token    = { name = "key-delegated-token-es256" }
    approval = { name = "key-approval-es256" }
    ledger   = { name = "key-ledger-es256" }
    soar     = { name = "key-soar-dispatch-es256" }
  }

  iam_bindings = {
    for k in keys(local.signing_keys) : k => {
      key    = k
      role   = "roles/cloudkms.signerVerifier"
      member = "serviceAccount:${module.cloud_run_lab.service_account_email}"
    }
  }

  labels = {
    environment = var.environment
    lab         = "ai-secops"
  }

  depends_on = [google_project_service.lab_apis]
}

# ==============================================================================
# Plane 2 · Cloud Run BFF, Broker, Skill MCP Server, Approval, SOAR & Ledger
# ==============================================================================
module "cloud_run_lab" {
  source = "git::https://github.com/c2pig/managed-infrastructure.git//modules/cloud-run-lab?ref=v1.2.0"

  gcp_project_id                 = var.gcp_project_id
  gcp_region                     = var.gcp_region
  lab_slug                       = "ai-secops"
  image                          = var.cloud_run_image
  environment                    = var.environment
  firestore_collection           = var.firestore_collection
  lab_router_secret_id           = var.lab_router_secret_id
  deployer_service_account_email = var.deployer_service_account_email
  enable_vertex_ai               = true

  plain_env_vars = merge(
    {
      GCP_KMS_TOKEN_KEY_VERSION       = local.key_version_ids["token"]
      GCP_KMS_APPROVAL_KEY_VERSION    = local.key_version_ids["approval"]
      GCP_KMS_LEDGER_KEY_VERSION      = local.key_version_ids["ledger"]
      GCP_KMS_SOAR_KEY_VERSION        = local.key_version_ids["soar"]
      KMS_SANDBOX_FALLBACK            = "false"
      KMS_FAIL_CLOSED                 = "true"
      LLM_SANDBOX_FALLBACK            = "false"
      AGENT_IDENTITY_SANDBOX_FALLBACK = local.agent_real ? "false" : "true"
      EVIDENCE_BUCKET                 = google_storage_bucket.evidence.name
      EVIDENCE_RETENTION_DAYS         = tostring(var.evidence_retention_days)
    },
    local.agent_real ? {
      AGENT_IDENTITY_ISSUER   = local.agent_issuer
      AGENT_IDENTITY_AUDIENCE = var.agent_identity_audience
      AGENT_ENGINE_RESOURCE   = var.agent_engine_resource
    } : {},
    var.agent_api_enabled ? { AGENT_API_ENABLED = "true" } : {},
    var.agent_runs_remote ? { AGENT_RUNS_REMOTE = "true" } : {},
    var.agent_api_base_url != "" ? { AGENT_API_BASE_URL = var.agent_api_base_url } : {},
    var.otlp_endpoint != "" ? { OTLP_ENDPOINT = var.otlp_endpoint } : {},
    var.evidence_session_buckets ? {
      EVIDENCE_SESSION_BUCKETS  = "true"
      EVIDENCE_SESSION_LOCATION = var.gcp_region
    } : {}
  )

  secret_env_vars = var.otlp_auth_header_secret_id != "" ? { OTLP_AUTH_HEADER = var.otlp_auth_header_secret_id } : {}
}

# ==============================================================================
# Tines 3B SOAR Configuration (zero shared secrets; webhook URL + Tines ECDSA public key)
# Populated out of band with scripts/set-tines-secrets.sh. No local SOAR fallback.
# ==============================================================================
resource "google_secret_manager_secret" "tines_webhook_url" {
  project   = var.gcp_project_id
  secret_id = "ais-tines-webhook-url"

  replication {
    auto {}
  }

  labels = {
    managed-by  = "terraform"
    environment = var.environment
    lab         = "ai-secops"
    owner       = "ai-secops"
    scope       = "lab"
  }
}

resource "google_secret_manager_secret" "tines_public_key" {
  project   = var.gcp_project_id
  secret_id = "ais-tines-public-key"

  replication {
    auto {}
  }

  labels = {
    managed-by  = "terraform"
    environment = var.environment
    lab         = "ai-secops"
    owner       = "ai-secops"
    scope       = "lab"
  }
}

resource "google_secret_manager_secret_iam_member" "runtime_tines_url_reader" {
  project   = var.gcp_project_id
  secret_id = google_secret_manager_secret.tines_webhook_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${module.cloud_run_lab.service_account_email}"
}

resource "google_secret_manager_secret_iam_member" "runtime_tines_pubkey_reader" {
  project   = var.gcp_project_id
  secret_id = google_secret_manager_secret.tines_public_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${module.cloud_run_lab.service_account_email}"
}

# ==============================================================================
# Plane 4 · Evidence Store (shared bucket + per-lease retention-locked buckets)
# ==============================================================================
resource "google_storage_bucket" "evidence" {
  project                     = var.gcp_project_id
  name                        = "${var.gcp_project_id}-ais-evidence"
  location                    = var.gcp_region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  retention_policy {
    retention_period = var.evidence_retention_days * 86400
    is_locked        = var.evidence_retention_locked
  }

  lifecycle_rule {
    condition {
      age = var.evidence_retention_days + 1
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    managed-by  = "terraform"
    environment = var.environment
    lab         = "ai-secops"
    purpose     = "audit-evidence"
  }

  depends_on = [google_project_service.lab_apis]
}

resource "google_storage_bucket_iam_member" "runtime_evidence_writer" {
  bucket = google_storage_bucket.evidence.name
  role   = "roles/storage.objectCreator"
  member = "serviceAccount:${module.cloud_run_lab.service_account_email}"
}

resource "google_storage_bucket_iam_member" "auditor_evidence_reader" {
  for_each = toset(var.evidence_auditor_members)

  bucket = google_storage_bucket.evidence.name
  role   = "roles/storage.objectViewer"
  member = each.value
}

locals {
  session_bucket_condition = {
    title       = "ai-secops-ev-buckets-only"
    description = "Only per-lease evidence buckets named ai-secops-ev-*"
    expression  = "resource.name.startsWith(\"projects/_/buckets/ai-secops-ev-\")"
  }
}

resource "google_project_iam_custom_role" "ais_session_bucket_creator" {
  count       = var.evidence_session_buckets ? 1 : 0
  project     = var.gcp_project_id
  role_id     = "aisSessionBucketCreator"
  title       = "AIS session evidence bucket creator"
  description = "Create buckets only. Name scoping is enforced in code."
  permissions = ["storage.buckets.create"]
}

resource "google_project_iam_custom_role" "ais_session_evidence_writer" {
  count       = var.evidence_session_buckets ? 1 : 0
  project     = var.gcp_project_id
  role_id     = "aisSessionEvidenceWriter"
  title       = "AIS session evidence writer"
  description = "Read bucket metadata, lock retention policy and create objects in ai-secops-ev-* buckets."
  permissions = ["storage.buckets.get", "storage.buckets.update", "storage.objects.create"]
}

resource "google_project_iam_custom_role" "ais_session_bucket_cleaner" {
  count       = var.evidence_session_buckets ? 1 : 0
  project     = var.gcp_project_id
  role_id     = "aisSessionBucketCleaner"
  title       = "AIS session evidence bucket cleaner"
  description = "List and delete expired ai-secops-ev-* buckets (daily cleanup workflow only)."
  permissions = ["storage.buckets.get", "storage.buckets.delete", "storage.objects.list", "storage.objects.delete"]
}

resource "google_project_iam_custom_role" "ais_session_bucket_lister" {
  count       = var.evidence_session_buckets ? 1 : 0
  project     = var.gcp_project_id
  role_id     = "aisSessionBucketLister"
  title       = "AIS session evidence bucket lister"
  description = "List buckets in the project for session bucket cleanup."
  permissions = ["storage.buckets.list"]
}

resource "google_project_iam_member" "runtime_session_bucket_creator" {
  count   = var.evidence_session_buckets ? 1 : 0
  project = var.gcp_project_id
  role    = google_project_iam_custom_role.ais_session_bucket_creator[0].id
  member  = "serviceAccount:${module.cloud_run_lab.service_account_email}"
}

resource "google_project_iam_member" "runtime_session_evidence_writer" {
  count   = var.evidence_session_buckets ? 1 : 0
  project = var.gcp_project_id
  role    = google_project_iam_custom_role.ais_session_evidence_writer[0].id
  member  = "serviceAccount:${module.cloud_run_lab.service_account_email}"

  condition {
    title       = local.session_bucket_condition.title
    description = local.session_bucket_condition.description
    expression  = local.session_bucket_condition.expression
  }
}

resource "google_project_iam_member" "deployer_session_bucket_lister" {
  count   = var.evidence_session_buckets ? 1 : 0
  project = var.gcp_project_id
  role    = google_project_iam_custom_role.ais_session_bucket_lister[0].id
  member  = "serviceAccount:${var.deployer_service_account_email}"
}

resource "google_project_iam_member" "deployer_session_bucket_cleaner" {
  count   = var.evidence_session_buckets ? 1 : 0
  project = var.gcp_project_id
  role    = google_project_iam_custom_role.ais_session_bucket_cleaner[0].id
  member  = "serviceAccount:${var.deployer_service_account_email}"

  condition {
    title       = local.session_bucket_condition.title
    description = local.session_bucket_condition.description
    expression  = local.session_bucket_condition.expression
  }
}
