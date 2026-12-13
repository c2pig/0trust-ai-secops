variable "cloudflare_account_id" {
  type        = string
  description = "Cloudflare account ID."
}

variable "cloudflare_zone_id" {
  type        = string
  description = "Cloudflare zone ID for 0trust.dev."
}

variable "state_kv_namespace_id" {
  type        = string
  description = "Shared STATE_KV namespace ID."
}

variable "environment" {
  type        = string
  default     = "production"
  description = "Deployment environment."
}

variable "gcp_project_id" {
  type        = string
  description = "GCP project ID."
}

variable "gcp_region" {
  type        = string
  default     = "us-central1"
  description = "GCP region."
}

variable "cloud_run_image" {
  type        = string
  description = "Container image URI for zerotrust-lab-ai-secops."
}

variable "firestore_collection" {
  type        = string
  default     = "kv_state"
  description = "Firestore Native collection for session state storage (keys lab:ai-secops:<sid>, 1h TTL)."
}

variable "lab_router_secret_id" {
  type        = string
  description = "Secret Manager secret ID for LAB_ROUTER_SECRET."
}

variable "deployer_service_account_email" {
  type        = string
  description = "Deployer service account email (sa-deploy-ai-secops)."
}

variable "otlp_endpoint" {
  type        = string
  default     = "https://otlp-gateway-prod-ap-southeast-1.grafana.net/otlp"
  description = "OTLP endpoint (Grafana Cloud). Empty turns export off."
}

variable "otlp_auth_header_secret_id" {
  type        = string
  default     = "grafana-otlp-auth-header"
  description = "Secret Manager secret ID for OTLP_AUTH_HEADER."
}

variable "agent_engine_resource" {
  type        = string
  default     = ""
  description = "Deployed Agent Runtime agent: projects/<number>/locations/<region>/reasoningEngines/<id>. Empty keeps sandbox Agent Identity."
}

variable "agent_identity_audience" {
  type        = string
  default     = "https://lab.0trust.dev/ai-secops"
  description = "Audience the agent mints its ID token for and the Broker requires."
}

variable "agent_api_enabled" {
  type        = bool
  default     = true
  description = "Serve the agent-only API (/agent-api/exchange and /agent-api/mcp)."
}

variable "agent_runs_remote" {
  type        = bool
  default     = false
  description = "Run SecOps skill turns through the Agent Runtime agent when agent_engine_resource is set."
}

variable "agent_api_base_url" {
  type        = string
  default     = ""
  description = "Cloud Run run.app origin the agent calls (registered in Agent Registry), no trailing slash."
}

variable "evidence_retention_days" {
  type        = number
  default     = 90
  description = "Retention (days) of the shared evidence bucket."
}

variable "evidence_retention_locked" {
  type        = bool
  default     = false
  description = "Lock the shared evidence bucket retention policy (irreversible)."
}

variable "evidence_auditor_members" {
  type        = list(string)
  default     = []
  description = "IAM members granted read-only access to the evidence bucket."
}

variable "evidence_session_buckets" {
  type        = bool
  default     = true
  description = "Create per-lease retention-locked buckets ai-secops-ev-<leaseId> alongside the shared bucket."
}
