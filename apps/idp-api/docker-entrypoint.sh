#!/bin/sh
set -e

# Apply the Prisma schema to the SQL Server database on startup.
# Idempotent — adds missing tables/columns/constraints.
npx prisma db push

# Ensure a signing keyset exists (compose mounts the idp-jwks volume at
# /app/jwks). First boot of a fresh volume generates the ES256 key; an
# existing keyset — including one mid-rotation (docs/11) — is left alone.
JWKS="${OIDC_JWKS_PATH:-jwks.json}"
if [ ! -f "$JWKS" ]; then
  echo "no keyset at $JWKS — generating (first boot or fresh volume)"
  node scripts/generate-jwks.mjs "$JWKS"
fi

exec "$@"
