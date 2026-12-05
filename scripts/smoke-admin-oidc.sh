#!/usr/bin/env bash
# End-to-end OIDC login smoke for the admin console (docs/10 Phase 2):
# SPA-style code flow with PKCE against the running IdP, then the guarded
# admin API with the exchanged token. Mirrors apps/admin-web's
# OidcCallback.tsx + startOidcLogin() exactly (same params, same exchange).
set -euo pipefail

IDP="${IDP:-http://localhost:3000}"
REDIRECT="http://localhost:5173/callback"
RESOURCE="$IDP/rs/idp"
CLIENT_ID="admin-console"
VERIFIER="smoke-test-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789"
CHALLENGE=$(printf '%s' "$VERIFIER" | openssl dgst -sha256 -binary | basenc --base64url | tr -d '=')
JAR=$(mktemp)

echo "1) authorize (→ login interaction)"
AUTH=$(curl -s -c "$JAR" -o /dev/null -w '%{http_code} %{redirect_url}' -G "$IDP/oidc/auth" \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "response_type=code" \
  --data-urlencode "scope=openid profile email" \
  --data-urlencode "redirect_uri=$REDIRECT" \
  --data-urlencode "resource=$RESOURCE" \
  --data-urlencode "code_challenge=$CHALLENGE" \
  --data-urlencode "code_challenge_method=S256" \
  --data-urlencode "nonce=smoke-nonce")
CODE3=${AUTH%% *}; LOC=${AUTH#* }
[[ "$CODE3" == "303" ]] || { echo "FAIL auth: $AUTH"; exit 1; }
INTERACTION=$(echo "$LOC" | sed 's|/auth|/interaction/auth|')  # /oidc/auth/:uid → /oidc/interaction/:uid
echo "   → interaction at ${INTERACTION%%\?*}"

echo "2) login interaction (admin credentials)"
curl -s -b "$JAR" -c "$JAR" -o /dev/null "$INTERACTION"
SUBMIT=$(curl -s -b "$JAR" -c "$JAR" -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$INTERACTION" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data-urlencode "username=admin" \
  --data-urlencode "password=${IDP_ADMIN_PASSWORD:-admin}")
CODE3=${SUBMIT%% *}; LOC=${SUBMIT#* }
[[ "$CODE3" == "303" ]] || { echo "FAIL submit: $SUBMIT"; exit 1; }
echo "   → resume at ${LOC%%\?*}"

echo "3) resume → code"
RESUME=$(curl -s -b "$JAR" -c "$JAR" -o /dev/null -w '%{http_code} %{redirect_url}' "$LOC")
CODE3=${RESUME%% *}; CB=${RESUME#* }
[[ "$CODE3" == "303" ]] || { echo "FAIL resume: $RESUME"; exit 1; }
CODE=$(echo "$CB" | sed -n 's/.*[?&]code=\([^&]*\).*/\1/p')
[[ -n "$CODE" ]] || { echo "FAIL no code in $CB"; exit 1; }
echo "   → code ${CODE:0:12}…"

echo "4) SPA exchange endpoint (secret stays server-side)"
EXCHANGE=$(curl -s -X POST "$IDP/api/auth/exchange" -H 'content-type: application/json' \
  -d "{\"code\":\"$CODE\",\"codeVerifier\":\"$VERIFIER\",\"redirectUri\":\"$REDIRECT\",\"resource\":\"$RESOURCE\"}")
TOKEN=$(echo "$EXCHANGE" | python3 -c "import json,sys; print(json.load(sys.stdin).get('accessToken',''))" 2>/dev/null || true)
[[ -n "$TOKEN" ]] || { echo "FAIL exchange: $EXCHANGE"; exit 1; }
echo "   → token ${TOKEN:0:20}…"

echo "5) token carries idp.admin claims + sid"
echo "$TOKEN" | python3 -c "
import base64, json, sys
p = sys.stdin.read().strip().split('.')[1]
p += '=' * (-len(p) % 4)
d = json.loads(base64.urlsafe_b64decode(p))
claims = d.get('claims', [])
assert 'idp.admin' in claims, 'no idp.admin in ' + str(claims)
assert 'sid' in d, 'no sid'
print('   -> sub=%s aud=%s sid=%s claims=%s' % (d['sub'][:8], d.get('aud'), d['sid'][:8], claims))
"

echo "6) guarded admin API with the OIDC token"
HTTP=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $TOKEN" "$IDP/api/users")
[[ "$HTTP" == "200" ]] || { echo "FAIL api: $HTTP"; exit 1; }
echo "   → GET /api/users = 200"

echo "7) effective-claims with the OIDC token"
USERID=$(curl -s -H "authorization: Bearer $TOKEN" "$IDP/api/users" | python3 -c "import json,sys; print(json.load(sys.stdin)['items'][0]['id'])")
HTTP=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $TOKEN" "$IDP/api/users/$USERID/claims/effective")
[[ "$HTTP" == "200" ]] || { echo "FAIL effective: $HTTP"; exit 1; }
echo "   → GET /api/users/:id/claims/effective = 200"

rm -f "$JAR"
echo "ALL OIDC SMOKE STEPS PASSED"
