#!/usr/bin/env bash
# Smoke checks against a running network (make up first).
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck disable=SC1091
. ./.env.local

fail() { echo "FAIL: $*" >&2; exit 1; }
hex() { od -An -v -tx1 "$1" | tr -d ' \n'; }
rest() { # rest <macaroon> <curl args...>
  local mac=$1; shift
  curl -s --cacert "$ALICE_TLS_CERT" -H "Grpc-Metadata-macaroon: $(hex "$mac")" "$@"
}

check_paywall() { # check_paywall <path> <sats>
  local path=$1 want=$2 headers challenge inv decoded
  headers=$(curl -si "$APERTURE_URL$path")
  [[ $(head -1 <<<"$headers") == *" 429"* ]] &&
    fail "$path: Aperture rate limit hit (HTTP 429). Run \`make down && make up\` to restart Aperture, or wait a few minutes."
  [[ $(head -1 <<<"$headers") == *" 402"* ]] || fail "$path: expected 402"
  challenge=$(grep -i '^www-authenticate: L402' <<<"$headers" || true)
  [[ $challenge == *'macaroon="'* ]] || fail "$path: no macaroon in challenge"
  inv=$(sed -n 's/.*invoice="\([^"]*\)".*/\1/p' <<<"$challenge")
  [ -n "$inv" ] || fail "$path: no invoice in challenge"
  decoded=$(rest "$ALICE_PAY_MACAROON" "$ALICE_REST_URL/v1/payreq/$inv")
  grep -q "\"num_satoshis\": *\"$want\"" <<<"$decoded" ||
    fail "$path: invoice does not decode to $want sats on alice"
  echo "ok   $path -> 402, invoice is $want sats"
}

check_paywall /v1/snapshot 100
check_paywall /v1/report 500

out=$(rest "$ALICE_PAY_MACAROON" -X POST -d '{"value":"1"}' "$ALICE_REST_URL/v1/invoices")
grep -qi 'permission denied' <<<"$out" || fail "pay macaroon could addinvoice: $out"
echo "ok   pay-only macaroon cannot addinvoice"

chans=$(rest "$ALICE_READONLY_MACAROON" "$ALICE_REST_URL/v1/channels")
grep -q '"active": *true' <<<"$chans" ||
  fail "alice shows no active channel"
echo "ok   alice has an active channel"
echo "e2e: all checks passed"
