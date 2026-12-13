#!/usr/bin/env bash
# Populate Tines 3B webhook URL and Tines asymmetric ECDSA public key PEM in Secret Manager (no shared secrets).
# Usage: GCP_PROJECT_ID=zerotrust-dev-c2pig ./scripts/set-tines-secrets.sh <webhook-url> <tines-public-key.pem>
set -euo pipefail
PROJECT="${GCP_PROJECT_ID:-zerotrust-dev-c2pig}"
WEBHOOK_URL="${1:?usage: set-tines-secrets.sh <https://...3b.run/...> <tines-public-key.pem>}"
PUBKEY_FILE="${2:?usage: set-tines-secrets.sh <https://...3b.run/...> <tines-public-key.pem>}"

if [[ ! "$WEBHOOK_URL" =~ ^https://[a-zA-Z0-9.-]+\.(3b\.run|tines\.com)/ ]]; then
  echo "error: webhook URL must be https://*.3b.run/* or https://*.tines.com/*" >&2
  exit 2
fi
test -s "$PUBKEY_FILE"

printf '%s' "$WEBHOOK_URL" | gcloud secrets versions add ais-tines-webhook-url --project="$PROJECT" --data-file=-
gcloud secrets versions add ais-tines-public-key --project="$PROJECT" --data-file="$PUBKEY_FILE"
echo "Updated ais-tines-webhook-url and ais-tines-public-key in $PROJECT."
