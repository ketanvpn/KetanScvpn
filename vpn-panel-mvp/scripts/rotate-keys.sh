#!/usr/bin/env bash
set -euo pipefail

# Generate strong API/admin keys and print export lines.
# Does not auto-edit .env to avoid accidental breakage.

gen_key() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 48 | tr -d '\n' | tr '/+' '_-' | cut -c1-48
  else
    head -c 48 /dev/urandom | base64 | tr -d '\n' | tr '/+' '_-' | cut -c1-48
  fi
}

API_KEY_NEW="$(gen_key)"
ADMIN_API_KEY_NEW="$(gen_key)"

cat <<EOF
# Copy into .env then restart service
API_KEY=${API_KEY_NEW}
ADMIN_API_KEY=${ADMIN_API_KEY_NEW}
EOF
