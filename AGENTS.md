# AI SecOps Analyst Agent (`0trust-ai-secops` — `lab.0trust.dev/ai-secops`)
Local: `docs/ARCHITECTURE.md`, `docs/diagrams/ai_secops_architecture.svg` (enforced by `.github/workflows/diagram-check.yml`).
Global sync targets in `c2pig/0trust.dev`: `docs/ARCHITECTURE.md`, `docs/diagrams/platform_capability_zoomin.svg` (when `lab.manifest.json`, `/api/ai-secops/*` endpoints, `lab:ai-secops:` KV prefixes, KMS key ring `kr-ai-secops`, the Broker JWKS endpoint, or the Tines 3B boundary change).
Follow `0trust.dev/AGENTS.md` for scoped diagram sync and PR/merge rules.

## Guardrails
- Strict role separation: the right pane (SecOps Control Plane) has no attack/trigger buttons and no `driver.js` tour anchored inside it. Every signal comes from the Analyst Desk chat and role controls on the left. The page-level Guided mode, mission cards and Lab Tour (header button, steps on the mode switch, path, task card and left pane only) are allowed.
- Read and propose only: the AI agent never holds `soar:execute` or `alert:tune` / `rule:disable`. Approval requires Sam's human sign-off (`args_hash` bound, single use, KMS ES256 signed). Lee (auditor) cannot approve.
- Real Cloud KMS (four ES256 keys: `token`, `approval`, `ledger`, `soar`) runs only on Cloud Run (keyless SA IAM). CI, tests and the Pages fallback use ephemeral P-256 doubles (`KMS_SANDBOX_FALLBACK=true`); Agent Identity uses `AGENT_IDENTITY_SANDBOX_FALLBACK`. A production fallback must log a warning.
- Real Tines 3B integration only (no local SOAR playbook fallback) and zero shared secrets: outbound calls carry a short-lived KMS `ES256` Dispatch JWT (`Authorization: Bearer`) bound to `body_sha256`; Tines 3B verifies via WB6's public key / JWKS and signs responses with its asymmetric Secrets Service key (`ais-tines-public-key`). Fail closed when unconfigured or unreachable.
- Only synthetic identities (`*@fincore.example`) and pseudonymous actor ids may appear in replay fixtures, tokens, ledger rows, or Tines payloads. Never forward visitor PII.
- Every factual claim rendered by the chat assistant must cite a verified event id returned by read-only query templates; uncited claims are withheld.
- The ledger is append-only; ledger rows are never rewritten. Tamper tests mutate state only through the `insider` action.
- Run `npm test`, `npm run build`, `terraform fmt/validate` locally; leave `terraform apply` and deploys to GitHub Actions or the approved Mac apply.
