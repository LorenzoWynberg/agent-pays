#!/usr/bin/env bash
# Bring the regtest network up and write network/.env.local. Safe to re-run:
# every step checks the current state first and only acts if it must.
set -euo pipefail

cd "$(dirname "$0")"
HERE=$(pwd)
CREDS="$HERE/creds"
dc() { docker compose "$@"; }
btc() { dc exec -T bitcoind bitcoin-cli -regtest -rpcuser=regtest -rpcpassword=regtest "$@"; }
miner() { btc -rpcwallet=miner "$@"; }
lncli() { local n=$1; shift; dc exec -T "$n" lncli --network=regtest "$@"; }
field() { sed -n "s/.*\"$1\": *\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}.*/\1/p" | head -1; }
log() { printf '==> %s\n' "$*"; }
# has <pattern> <cmd...>: capture first, then grep, so grep -q closing the pipe
# early cannot fail the producer under pipefail.
has() { local pat=$1 out; shift; out=$("$@") && grep -q "$pat" <<<"$out"; }
retry() { # retry <tries> <cmd...>: once a second until it succeeds
  local n=$1; shift
  local i
  for ((i = 0; i < n; i++)); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done
  echo "timed out waiting for: $*" >&2; return 1
}

mkdir -p "$CREDS/aperture"

log "starting bitcoind, lnd nodes and the seller"
dc up -d --build bitcoind alice bob carol seller
retry 60 btc getblockchaininfo

if ! miner getwalletinfo >/dev/null 2>&1; then
  btc loadwallet miner >/dev/null 2>&1 || btc createwallet miner >/dev/null
fi
MINER_ADDR=$(miner getnewaddress)
mine() { miner generatetoaddress "$1" "$MINER_ADDR" >/dev/null; }

HEIGHT=$(btc getblockcount)
if ((HEIGHT < 101)); then
  log "mining $((101 - HEIGHT)) blocks for spendable coinbase"
  mine $((101 - HEIGHT))
fi

synced() { has '"synced_to_chain": *true' lncli "$1" getinfo; }
for n in alice bob carol; do retry 90 synced "$n"; done

pubkey() { lncli "$1" getinfo | field identity_pubkey; }
ALICE_PUB=$(pubkey alice); BOB_PUB=$(pubkey bob); CAROL_PUB=$(pubkey carol)

fund() { # fund <node>: send 1 BTC if the node's wallet is empty
  local bal
  bal=$(lncli "$1" walletbalance | field total_balance)
  if [ "${bal:-0}" = 0 ]; then
    log "funding $1"
    miner sendtoaddress "$(lncli "$1" newaddress p2wkh | field address)" 1 >/dev/null
    mine 1
  fi
}
fund alice
fund bob
mine 1 # confirm funds from this or an interrupted earlier run
confirmed() { [ "$(lncli "$1" walletbalance | field confirmed_balance)" != 0 ]; }
retry 60 confirmed alice
retry 60 confirmed bob

open_channel() { # open_channel <from> <to> <to-pub> <to-host> <sats>
  local from=$1 to=$2 pub=$3 host=$4 sats=$5
  lncli "$from" connect "$pub@$host:9735" >/dev/null 2>&1 || true
  if has chan_id lncli "$from" listchannels --peer="$pub" ||
    has "$pub" lncli "$from" pendingchannels; then
    return
  fi
  log "opening $from -> $to ($sats sats)"
  lncli "$from" openchannel --node_key="$pub" --local_amt="$sats" >/dev/null
  mine 6
}
open_channel alice bob "$BOB_PUB" bob 200000
open_channel bob carol "$CAROL_PUB" carol 1000000

active() { has '"active": *true' lncli "$1" listchannels --peer="$2"; }
if ! active alice "$BOB_PUB" || ! active bob "$CAROL_PUB"; then
  mine 6
fi
retry 60 active alice "$BOB_PUB"
retry 60 active bob "$CAROL_PUB"

# alice must have gossip for bob -> carol before she can route to carol
graph_complete() { has '"num_channels": *2[^0-9]' lncli alice getnetworkinfo; }
retry 90 graph_complete

log "copying credentials into network/creds"
cp_from() { dc cp "$1:$2" "$3" >/dev/null; }
LND_DATA=/root/.lnd/data/chain/bitcoin/regtest
cp_from alice /root/.lnd/tls.cert "$CREDS/alice-tls.cert"
cp_from alice "$LND_DATA/readonly.macaroon" "$CREDS/alice-readonly.macaroon"
cp_from carol /root/.lnd/tls.cert "$CREDS/aperture/tls.cert"
cp_from carol "$LND_DATA/invoice.macaroon" "$CREDS/aperture/invoice.macaroon"

# A fresh bake mints a new macaroon, so only bake once. down.sh clears creds/.
# GetVersion is for lnget (lndclient version-checks on connect); still no invoice creation.
if [ ! -s "$CREDS/alice-pay.macaroon" ]; then
  log "baking alice's pay-only macaroon"
  lncli alice bakemacaroon --save_to=/tmp/pay.macaroon \
    uri:/lnrpc.Lightning/GetInfo \
    uri:/lnrpc.Lightning/GetNodeInfo \
    uri:/lnrpc.Lightning/DecodePayReq \
    uri:/verrpc.Versioner/GetVersion \
    uri:/routerrpc.Router/SendPaymentV2 \
    uri:/routerrpc.Router/TrackPaymentV2 >/dev/null
  cp_from alice /tmp/pay.macaroon "$CREDS/alice-pay.macaroon"
fi
chmod 755 "$CREDS" "$CREDS/aperture"
chmod 644 "$CREDS"/*.cert "$CREDS"/*.macaroon "$CREDS"/aperture/*

log "starting aperture"
dc up -d aperture
paywalled() { [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:8081/v1/snapshot)" = 402 ]; }
retry 60 paywalled

cat > "$HERE/.env.local" <<ENV
ALICE_REST_URL=https://localhost:8180
ALICE_GRPC_HOST=localhost:11009
ALICE_TLS_CERT="$CREDS/alice-tls.cert"
ALICE_PAY_MACAROON="$CREDS/alice-pay.macaroon"
ALICE_READONLY_MACAROON="$CREDS/alice-readonly.macaroon"
APERTURE_URL=http://localhost:8081
ENV

log "network is up; env written to network/.env.local"
