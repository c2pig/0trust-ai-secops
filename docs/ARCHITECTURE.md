# AI SecOps Analyst Agent (`0trust-ai-secops`)

> **Public Route:** `https://lab.0trust.dev/ai-secops`  
> **API Prefix:** `/api/ai-secops/*` · **KV / Firestore Prefix:** `lab:ai-secops:` (1h TTL)  
> **Terraform State:** `gs://0trust-dev-tfstate` (`prefix = "labs/ai-secops"`)

![AI SecOps Analyst Agent Architecture](diagrams/ai_secops_architecture.svg)

## Architecture Planes

1. **Edge Front Door (`0trust-lab-router` + Cloudflare Access):**
   - Protects `/ai-secops` and `/api/ai-secops/*`, mints Turnstile-gated leases, signs `X-Lab-Router-Token`, emits client spans to `zerotrust-lab-ai-secops`, and propagates `traceparent` + `x-0trust-traceparent`.
2. **Analyst Desk & Read-Only Control Plane (`src/`):**
   - **Left Pane (`DeskPane.tsx`):** Role switcher (`Sam Patel` ↔ `Lee Ortega`), `afi.event/v1` scenario replay launcher, interactive AI SecOps chat window with clickable `[evt-*]` citations, withheld-claim badge, prompt-injection quarantine banner, inline args-bound Approval Card, and Auditor Chain Verifier.
   - **Right Pane (`ControlPlane.tsx`):** Strictly read-only control plane (no triggers, no `driver.js` steps inside it) showing Agent Identity, RFC 8693 Broker exchanges, Skill MCP traces, Injection Quarantine, Tines 3B status, and Hash-Chained Ledger.
3. **J08 Agent Platform & Read-Only Skill MCP Server (`/agent-api/*`):**
   - Vertex AI Agent Runtime agent (`agent/secops_agent.py`) authenticates with Agent Identity (`AGENT_API_ENABLED=true`) through the shared egress Agent Gateway (`agent-egress-gw`, registry entries `wb6-mcp`, `wb6-exchange`, `wb6-origin`).
   - Delegation token is carried in `X-Ais-Delegation` (never `Authorization`).
   - Six fixed-template read-only skills (`query_events`, `correlate`, `explain_decision`, `draft_case`, `propose_action`, `lookup_playbook`) enforce row/byte caps, pseudonymous ids, injection quoting, and citation validation.
4. **Cloud KMS `ES256` Broker, Approvals & Secretless Tines 3B (`kr-ai-secops`):**
   - Four isolated ES256 keys (`token`, `approval`, `ledger`, `soar`).
   - Broker ceiling allows only `read:telemetry` and `propose:action` (`soar:execute`, `alert:tune`, `rule:disable` are always denied).
   - Approval Service binds single-use `ES256` tokens to canonical `args_hash` and requires Sam (`lee` receives `403 ROLE_CANNOT_APPROVE`).
   - **Tines 3B (`0trust-secops`):** Zero shared secrets and fail-closed (no local SOAR fallback). Outbound calls carry a 60s Cloud KMS `ES256` Dispatch JWT (`Authorization: Bearer`) bound to `body_sha256`; Tines 3B verifies via `/.well-known/jwks.json` and signs responses with its asymmetric ECDSA key (`ais-tines-public-key`).
5. **Hash-Chained Evidence & Grafana Service Map:**
   - Append-only KMS-signed ledger backed by retention-locked GCS (`zerotrust-dev-c2pig-ais-evidence` + per-lease `ai-secops-ev-*` buckets).
   - `@c2pig/lab-runtime` (`readTraceparent`, `withModule`, `tracedFetch`, `peerFetch`) traces inbound calls, internal modules (`agent-client`, `broker`, `skills`, `approval`, `soar`, `ledger`), and outbound peers (`vertex-ai`, `kms`, `secretmanager`, `tines`, `gcs`) into Grafana Tempo Service Map and dashboard `0trust-wb-ai-secops`.

Router authentication: Cloud Run and Pages Functions fallback verify signed `X-Lab-Router-Token` JWTs (`ES256`, `https://lab.0trust.dev/.well-known/router-jwks.json`, `exp <= 60s`) via `@c2pig/lab-runtime` (`0.4.4`). The former shared secret is retired and no longer mounted.

Cloud Run holds the first request after idle until `/healthz` passes; the shared Terraform module probes it every second to keep that wait short.
