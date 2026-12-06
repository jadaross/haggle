#!/usr/bin/env bash
# Issue a new Haggle API key (macOS).
#
# 1. Copy HAGGLE_SECRET_KEY from Render (haggle-api → Environment) to the clipboard.
# 2. Run: scripts/new-api-key.sh
#
# The secret is read from the clipboard and the new key is put back on the
# clipboard. Neither is printed. Paste the key into the Haggle panel on Vinted:
# ⚙ settings → limits → API key → Save limits.
set -euo pipefail

API="${HAGGLE_API:-https://haggle-api.onrender.com}"
secret="$(pbpaste | tr -d '[:space:]')"
if [ -z "$secret" ]; then
  echo "Clipboard is empty. Copy HAGGLE_SECRET_KEY from Render first." >&2
  exit 1
fi
case "$secret" in
  hgl_*) echo "The clipboard holds an API key, not HAGGLE_SECRET_KEY. Copy the secret from Render." >&2; exit 1 ;;
esac

body="$(mktemp)"
trap 'rm -f "$body"' EXIT
code="$(curl -sS -o "$body" -w '%{http_code}' -X POST "$API/admin/api-keys" \
  -H "X-Admin-Secret: $secret" -H "Content-Type: application/json" -d '{"label":"me"}')"

case "$code" in
  201)
    key="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["api_key"])' "$body")"
    printf '%s' "$key" | pbcopy
    echo "New API key created and copied to the clipboard (ends …${key: -4})."
    echo "Paste it in the Haggle panel on Vinted: ⚙ settings → limits → API key → Save limits."
    ;;
  401) echo "Rejected (401): that isn't the current HAGGLE_SECRET_KEY. Copy it again from Render." >&2; exit 1 ;;
  *) echo "Unexpected response ($code). Is the backend up? Try: curl $API/health" >&2; exit 1 ;;
esac
