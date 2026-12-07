#!/usr/bin/env python3
"""Live probe: full OIDC login for a client+resource, print the AT claims.

Usage: python3 probe_login.py <client_id> <client_secret> <resource_ns> [username password]
"""
import hashlib
import base64
import json
import re
import sys
import urllib.request as ur
import urllib.parse
import urllib.error
import http.cookiejar

B = 'http://localhost:3000'
CLIENT, SECRET, NS = sys.argv[1], sys.argv[2], sys.argv[3]
USER = sys.argv[4] if len(sys.argv) > 4 else 'scope-e2e-user'
PASS = sys.argv[5] if len(sys.argv) > 5 else 'scope-e2e-pass-123'
REDIRECT = sys.argv[6] if len(sys.argv) > 6 else 'http://localhost:4100/callback'
RESOURCE = f'http://localhost:3000/rs/{NS}'

verifier = 'dbg-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789'
challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()

cj = http.cookiejar.CookieJar()


class NoRedirect(ur.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


op = ur.build_opener(ur.HTTPCookieProcessor(cj))
op_noredir = ur.build_opener(ur.HTTPCookieProcessor(cj), NoRedirect)

qs = (
    f'client_id={CLIENT}&response_type=code&scope=openid'
    f'&redirect_uri={urllib.parse.quote(REDIRECT)}&resource={urllib.parse.quote(RESOURCE)}'
    f'&code_challenge={challenge}&code_challenge_method=S256&state=dbg&nonce=dbg'
)
r = op.open(B + '/oidc/auth?' + qs)
inter = r.url
op.open(inter)
req = ur.Request(inter, data=json.dumps({'username': USER, 'password': PASS}).encode(), headers={'content-type': 'application/json'})
def open_noredir(opener, req):
    try:
        return opener.open(req)
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307):
            class R:
                headers = e.headers
                code = e.code
            return R
        raise

r3 = open_noredir(op_noredir, req)  # 303 → resume path in Location
resume = r3.headers['Location']
r4 = open_noredir(op_noredir, B + resume if resume.startswith('/') else resume)
final = r4.headers['Location']
code = re.search(r'code=([^&]+)', final).group(1)

basic = base64.b64encode(f'{CLIENT}:{SECRET}'.encode()).decode()
body = (
    f'grant_type=authorization_code&code={code}'
    f'&redirect_uri={urllib.parse.quote(REDIRECT)}&code_verifier={verifier}'
    f'&resource={urllib.parse.quote(RESOURCE)}'
)
req = ur.Request(B + '/oidc/token', data=body.encode(), headers={'authorization': 'Basic ' + basic, 'content-type': 'application/x-www-form-urlencoded'})
try:
    tok = json.load(op.open(req))
except urllib.error.HTTPError as e:
    print('token error:', e.code, e.read()[:200])
    sys.exit(1)
at = tok['access_token']
payload = json.loads(base64.urlsafe_b64decode(at.split('.')[1] + '=='))
print(json.dumps({'claims': payload.get('claims'), 'aud': payload.get('aud'), 'sub': payload.get('sub')}, indent=2))
