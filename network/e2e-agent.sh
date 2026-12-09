#!/usr/bin/env bash
# The agent and lnget against a running network (make up first).
#  1. A scripted agent run (no LLM) buys /v1/snapshot and /v1/report, then
#     /v1/snapshot again: two `paid` events routed through bob, the repeat
#     served from the token cache, and alice's channel balance down by exactly
#     the amounts plus the fees the events report.
#  2. The 250,000 sat /v1/bulk is more than alice's channel can carry: the
#     agent is refused no_route and alice's balance does not move.
#  3. Lightning Labs' lnget pays the same API from alice's pay-only macaroon.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck disable=SC1091
. ./.env.local

fail() { echo "FAIL: $*" >&2; exit 1; }
# Aperture rate-limits unauthenticated 402 challenges per client IP (~10 in a
# burst, then ~1 per 5 min). This script spends four: three agent, one lnget.
rate_limited() {
  fail "Aperture rate limit hit (HTTP 429) on $1: too many unpaid requests recently. Run \`make down && make up\` to restart Aperture, or wait a few minutes."
}
hex() { od -An -v -tx1 "$1" | tr -d ' \n'; }
balance() { # alice's spendable channel balance, in sat
  curl -s --cacert "$ALICE_TLS_CERT" -H "Grpc-Metadata-macaroon: $(hex "$ALICE_READONLY_MACAROON")" \
    "$ALICE_REST_URL/v1/balance/channels" |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).local_balance.sat))'
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# 1. The scripted agent run.
before=$(balance)
status=0
(cd ../agent && pnpm exec tsx src/cli.ts --scripted /v1/snapshot /v1/report /v1/snapshot) >"$tmp/events.jsonl" || status=$?
grep -q '"reason":"rate_limited"' "$tmp/events.jsonl" && rate_limited "the agent's scripted run"
[ "$status" -eq 0 ] || fail "scripted run refused or failed: $(cat "$tmp/events.jsonl")"
cost=$(node - "$tmp/events.jsonl" <<'EOF'
const fs = require("node:fs");
const events = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
const fail = (m) => { console.error(m); process.exit(1); };
const paid = events.filter((e) => e.type === "paid");
if (paid.length !== 2) fail(`expected 2 paid events (the repeat must pay nothing), got ${paid.length}`);
const amounts = paid.map((e) => e.amountSat).join(",");
if (amounts !== "100,500") fail(`expected payments of 100 and 500 sat, got ${amounts}`);
for (const p of paid) {
  if (!p.route.some((h) => h.alias === "bob")) fail(`payment of ${p.amountSat} did not route through bob: ${JSON.stringify(p.route)}`);
}
const data = events.filter((e) => e.type === "data");
if (data.length !== 3 || data.some((d) => d.status !== 200)) fail(`expected three 200 responses, got ${JSON.stringify(data.map((d) => d.status))}`);
const cost = paid.reduce((s, p) => s + p.amountSat + p.feeSat, 0);
const answer = events.at(-1);
if (answer.type !== "answer" || answer.spentSat !== cost) fail(`answer reports ${answer.spentSat} spent, events add to ${cost}`);
console.log(cost);
EOF
) || exit 1
echo "ok   agent paid 100 + 500 sat through bob, repeat call paid nothing"

after=$(balance)
for _ in 1 2 3 4 5; do
  [ $((before - after)) -eq "$cost" ] && break
  sleep 1
  after=$(balance)
done
[ $((before - after)) -eq "$cost" ] ||
  fail "alice's balance dropped by $((before - after)) sat, the events report $cost"
echo "ok   alice's balance dropped by exactly $cost sat (amounts + fees)"

# 2. Over liquidity: budget and ceiling high enough that only the network can refuse.
before=$after
status=0
(cd ../agent && AGENT_BUDGET_SAT=300000 pnpm exec tsx src/cli.ts --scripted --max-sats 300000 /v1/bulk) >"$tmp/bulk.jsonl" || status=$?
grep -q '"reason":"rate_limited"' "$tmp/bulk.jsonl" && rate_limited "the agent's /v1/bulk run"
[ "$status" -ne 0 ] || fail "/v1/bulk was bought, expected a no_route refusal: $(cat "$tmp/bulk.jsonl")"
grep -q '"type":"paid"' "$tmp/bulk.jsonl" && fail "/v1/bulk paid: $(cat "$tmp/bulk.jsonl")"
grep -q '"reason":"no_route"' "$tmp/bulk.jsonl" || fail "/v1/bulk: expected no_route, got $(cat "$tmp/bulk.jsonl")"
after=$(balance)
[ "$after" -eq "$before" ] || fail "alice's balance moved by $((before - after)) sat on a refused /v1/bulk"
echo "ok   /v1/bulk (250,000 sat) refused no_route, alice's balance unchanged"

# 3. The lnget cross-check.
LNGET=${LNGET:-lnget}
command -v "$LNGET" >/dev/null ||
  fail "lnget not found: put it on PATH or set LNGET=/path/to/lnget. Build v1.1.0 from source:
  git clone https://github.com/lightninglabs/lnget && cd lnget && git checkout v1.1.0 && make build"
# A fresh token dir and events DB per run: lnget v1.1.0 fails reopening an
# existing events DB (lightninglabs/lnget#27).
cat >"$tmp/lnget.yaml" <<EOF
ln:
  mode: lnd
  lnd:
    host: "$ALICE_GRPC_HOST"
    tls_cert: "$ALICE_TLS_CERT"
    macaroon: "$ALICE_PAY_MACAROON"
    network: regtest
tokens:
  dir: "$tmp/lnget-tokens"
events:
  enabled: true
  db_path: "$tmp/lnget-events.db"
EOF
status=0
out=$(cd "$tmp" && "$LNGET" --config "$tmp/lnget.yaml" --logfile "$tmp/lnget.log" --json --no-progress \
  --max-cost 200 -o snapshot.json "$APERTURE_URL/v1/snapshot" 2>&1) || status=$?
grep -qiE '429|rate limit' <<<"$out" && rate_limited "lnget"
[ "$status" -eq 0 ] || fail "lnget failed: $out"
grep -q '"status_code": *200' <<<"$out" || fail "lnget did not get a 200: $out"
grep -q '"l402_paid": *true' <<<"$out" || fail "lnget did not pay: $out"
echo "ok   lnget paid the same API from alice's pay-only macaroon"
echo "e2e-agent: all checks passed"
