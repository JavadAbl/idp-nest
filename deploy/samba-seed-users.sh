#!/bin/bash
# Seed the dev Samba AD DC with test users (compose.dev.yml).
#
# Runs inside the container right after samba-domain-provision and BEFORE
# `samba -F`, so samba-tool talks to the local sam.ldb directly (no running
# server to race with). Idempotent: existing users are skipped, so it is safe
# on every restart and safe to run by hand:
#
#   docker compose -f compose.dev.yml exec samba-ad-dc idp-seed-users
#
# Config (compose.dev.yml environment):
#   SEED_USERS          comma-separated sAMAccountNames (default user1,user2,user3)
#   SEED_USER_PASSWORD  password for each, min 7 chars + complexity (default
#                       domain-password-123 — matches .env / test fixtures)
#   SEED_USERS_AS      create as (default user1,user2,user3)
#
# NOTE: passwords are passed to samba-tool as *arguments* ("$SEED_USER_PASSWORD"),
# so the shell handles quoting. Never copy `'pass'` from docs literally into
# cmd.exe — there the quotes become part of the password (DSID 52e on bind).

set -uo pipefail

SEED_USERS="${SEED_USERS:-user1,user2,user3}"
PASSWORD="${SEED_USER_PASSWORD:-domain-password-123}"
# Groups the seeded users are added to (comma separated, optional).
# NB: the local variable is NOT called GROUPS — bash defines GROUPS as a
# readonly array of the caller's group IDs, so assigning to it fails silently
# and the loop ends up adding everyone to group "0" (root's gid).
SEED_GROUPS="${SEED_USER_GROUPS:-}"

log() { echo "[idp-seed-users] $*"; }
warn() { echo "[idp-seed-users] WARN: $*" >&2; }

if [ -z "${PASSWORD}" ]; then
  warn "SEED_USER_PASSWORD is empty — skipping (AD requires a password)"
  exit 0
fi

# Wait for the provisioned DB to be readable. samba-domain-provision has just
# returned, but on a cold volume the sam.ldb may still be settling. samba -F
# has NOT started yet, so samba-tool works directly against the local DB.
READABLE=false
for _ in $(seq 1 30); do
  if samba-tool user list >/dev/null 2>&1; then
    READABLE=true
    break
  fi
  sleep 1
done
if [ "${READABLE}" != true ]; then
  warn "sam.ldb is not readable — skipping user seeding (the container will still start)"
  exit 0
fi

EXISTING="$(samba-tool user list 2>/dev/null || true)"
created=0
skipped=0
failed=0

IFS=',' read -ra USERS <<< "${SEED_USERS}"
for raw in "${USERS[@]}"; do
  user="$(echo "${raw}" | xargs)" # trim surrounding whitespace
  [ -n "${user}" ] || continue

  if grep -qx -- "${user}" <<< "${EXISTING}"; then
    log "user '${user}' already exists — skipped"
    skipped=$((skipped + 1))
    continue
  fi

  # Password is an argv element, so bash quoting is correct here — this is the
  # one place where `'pass'` is safe (unlike a Windows shell).
  if samba-tool user create "${user}" "${PASSWORD}" >/tmp/seed-${user}.log 2>&1; then
    log "user '${user}' created"
    created=$((created + 1))
  else
    # Do not abort container startup: a bad password policy or a name clash
    # must not turn into a crash loop. Surface the reason instead.
    warn "user '${user}' could not be created:"
    sed 's/^/  /' "/tmp/seed-${user}.log" >&2 || true
    failed=$((failed + 1))
    continue
  fi

  if [ -n "${SEED_GROUPS}" ]; then
    IFS=',' read -ra GS <<< "${SEED_GROUPS}"
    for g in "${GS[@]}"; do
      g="$(echo "${g}" | xargs)"
      [ -n "${g}" ] || continue
      samba-tool group addmembers "${g}" "${user}" >/dev/null 2>&1 \
        && log "  added '${user}' to group '${g}'" \
        || warn "  could not add '${user}' to group '${g}'"
    done
  fi
done

log "done — created=${created} existing=${skipped} failed=${failed}"
exit 0
