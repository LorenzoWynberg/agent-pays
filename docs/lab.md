# Lightning lab

Ten exercises on the regtest network from `make up`. By the end you will have done by hand every Lightning operation the demo automates: make an invoice, pay it, read the receipt, watch a payment route through a middle node, hit the limits that make payments fail, pay for an API call with L402, and see what a restricted macaroon protects.

Everything here is regtest: fake coins on a private chain, nothing real is at risk. Every command below was run against the live stack and the quoted output is real. Your pubkeys, hashes, balances and timestamps will differ; the field names and the shape of the output will not.

## Setup

You need the network up (`make up`), `jq`, and a shell at the repo root. Define one helper in the terminal you use for the whole lab. It runs `lncli`, the LND command line, inside one of the node containers:

```sh
lnc() { local n=$1; shift; docker compose -p agent-pays exec -T "$n" lncli --network=regtest "$@"; }
```

`lnc alice getinfo` now means "run `lncli getinfo` on alice's node". The network is three nodes in a line, and the fixed roles below are used throughout:

- **alice** is the buyer (the agent in the demo).
- **bob** is a middle node that only forwards payments.
- **carol** is the seller's node. Aperture, the paywall proxy in front of the seller, asks carol for invoices.

Alice has a channel to bob, bob has a channel to carol, and alice has no channel to carol. That is the whole point: alice pays carol through bob.

## 1. Look around

```sh
for n in alice bob carol; do echo "== $n"; lnc $n getinfo | grep -E '"(alias|identity_pubkey|num_active_channels|num_peers|synced_to_chain)"'; lnc $n channelbalance | jq -c '{local: .local_balance.sat, remote: .remote_balance.sat}'; done
lnc alice listchannels | jq '.channels[] | {peer_alias, active, capacity, local_balance, remote_balance, chan_id}'
lnc bob listchannels | jq -c '.channels[] | {peer_alias, capacity, local_balance, remote_balance, initiator}'
```

What to look for:

- `getinfo`: `"synced_to_chain": true`. Alice and carol each have `"num_active_channels": 1`, bob has `2`. `identity_pubkey` is a node's identity: the public key you connect to and pay.
- Alice's one channel is to bob (`"peer_alias": "bob"`), `"capacity": "200000"` sat, `"active": true`. Bob's two channels are the mirror image of that one and a `"capacity": "1000000"` one to carol.
- A **channel** is a shared balance two nodes lock on-chain, then update between themselves without touching the chain. **`local_balance`** is the sats on your side: what you can send. **`remote_balance`** is the sats on the other side: what you can receive. On a fresh network alice's channel looks like `local_balance` about 196,500 and `remote_balance` 0. Mine had already moved a little: alice `{"local":"195326","remote":"1203"}`, bob `{"local":"996533","remote":"196526"}` (his two channels added together), carol `{"local":"1200","remote":"995330"}`.
- `capacity` is not the sum of what you can spend: each side also keeps a **channel reserve** (2,000 sat here, `local_chan_reserve_sat` in `listchannels`) it cannot spend, and the commitment fee comes out of the opener's side.

Why it matters: a Lightning payment is just these two numbers shifting, one channel at a time. Every failure later in the lab is one of them running out.

## 2. Make an invoice by hand

```sh
lnc carol addinvoice --amt=1000 --memo="lab: coffee"
PR=<paste the payment_request value from that output>
lnc alice decodepayreq "$PR" | jq '{destination, payment_hash, num_satoshis, expiry, description, timestamp}'
lnc alice payinvoice --force "$PR" | tail -3
```

What to look for:

- `addinvoice` returns `r_hash`, `payment_request` and `payment_addr`. The **invoice** (`payment_request`, the long `lnbcrt10u1...` string) is a signed, one-use payment request. `lnbcrt` means bitcoin regtest, `10u` means 10 micro-bitcoin, which is 1,000 sat. **`r_hash`** is the **payment hash**: the lock on this payment.
- `decodepayreq` shows nothing is hidden in the string. `destination` is carol's pubkey (the one from `getinfo` in exercise 1), `num_satoshis` is `"1000"`, `payment_hash` equals `r_hash`, `expiry` is `"86400"` (seconds, the 24 hour default), `description` is `lab: coffee`.
- `payinvoice` ends with `Amount + fee:   1000 + 1.001 sat` and `Payment status: SUCCEEDED, preimage: <64 hex characters>`. `--force` skips the "really pay?" prompt, which cannot be answered through `docker compose exec -T`. The progress table above the last lines is redrawn with terminal escape codes while it runs, which is why the command pipes to `tail`.

Why it matters: everything the agent does is "get an invoice, check it, pay it". Reading it with `decodepayreq` before paying is what lets an agent refuse a price it did not expect.

## 3. The receipt: preimage and payment hash

```sh
lnc alice listpayments --max_payments=1 | jq -r '.payments[0] | .payment_hash, .payment_preimage, .status'
PRE=$(lnc alice listpayments --max_payments=1 | jq -r '.payments[0].payment_preimage')
echo "$PRE" | xxd -r -p | openssl dgst -sha256 | sed 's/.*= //'
lnc carol lookupinvoice "$(lnc alice listpayments --max_payments=1 | jq -r '.payments[0].payment_hash')" | jq '{r_preimage, r_hash, state, settled, amt_paid_sat}'
```

What to look for:

- `payment_hash` is `b7a2cf6e...0d18` in my run and `payment_preimage` is `86e7a52c...76b0`.
- The third command hashes the preimage with SHA-256 (`xxd -r -p` turns the hex text into raw bytes first, which is what gets hashed) and prints exactly the `payment_hash`. Check they match with your own eyes.
- On carol, `r_preimage` is the same preimage, `"state": "SETTLED"`, `"settled": true`, `"amt_paid_sat": "1000"`.

Why it matters: the **preimage** is the secret that unlocks the payment. Carol knew it from the start and only revealed it when the money arrived, so having it is proof of payment nobody can fake without paying. The L402 token in exercise 8 is exactly this: macaroon plus preimage.

## 4. Routing: the hop through bob and his fee

```sh
lnc alice listpayments --max_payments=1 | jq '.payments[0].htlcs[0].route | {total_fees_msat, hops: [.hops[] | {chan_id, pub_key, fee_msat, amt_to_forward_msat}]}'
lnc bob getinfo | jq -r .identity_pubkey
lnc bob feereport | jq '.channel_fees[0] | {base_fee_msat, fee_per_mil}'
lnc bob fwdinghistory | jq '.forwarding_events[-1] | {peer_alias_in, peer_alias_out, amt_in, amt_out, fee_msat}'
lnc carol lookupinvoice "$(lnc alice listpayments --max_payments=1 | jq -r '.payments[0].payment_hash')" | jq '{memo, value, state, amt_paid_sat, settle_index}'
```

What to look for:

- The route has **two hops**: first `pub_key` `027e9c8e...` (it is bob's, the second command prints it) with `"fee_msat": "1000"` (for a 300 sat payment: 1 sat), then carol with `"fee_msat": "0"`. The payment never goes alice to carol directly: alice has no channel to carol. A **routing fee** is what each middle node charges to forward. The last hop (carol, the recipient) charges nothing.
- Bob's fee policy is `base_fee_msat` `1000` plus `fee_per_mil` `1` (1 part per million of the amount): 1 sat plus a rounding amount, which is why the 1,000 sat payment cost `1.001` sat and the 300 sat one cost 1 sat.
- `fwdinghistory` on bob shows he forwarded it: `peer_alias_in` alice, `peer_alias_out` carol, `amt_in` one sat more than `amt_out`. Bob earned that difference.
- carol's `lookupinvoice` shows `"state": "SETTLED"` and `amt_paid_sat` equal to the invoice (`1000` for the coffee): carol received the full price and alice paid that plus bob's fee.

Why it matters: this is why the sender always pays a bit more than the price, and why a fee limit exists (exercise 7).

## 5. Liquidity: pay more than the channel can carry

```sh
for n in alice bob carol; do printf '%s ' $n; lnc $n channelbalance | jq -c '{local: .local_balance.sat, remote: .remote_balance.sat}'; done
# 1. Ask for more than alice has in total:
PR=$(lnc carol addinvoice --amt=250000 --memo="lab: too big" | jq -r .payment_request)
lnc alice payinvoice --force "$PR" | tail -2
# 2. Ask for an amount that fits, and look at the balances again:
PR=$(lnc carol addinvoice --amt=150000 --memo="lab: big but fits" | jq -r .payment_request)
lnc alice payinvoice --force "$PR" | tail -1
for n in alice bob carol; do printf '%s ' $n; lnc $n channelbalance | jq -c '{local: .local_balance.sat, remote: .remote_balance.sat}'; done
# 3. Now ask for more than is left on alice's side:
PR=$(lnc carol addinvoice --amt=100000 | jq -r .payment_request)
lnc alice payinvoice --force "$PR" | tail -2
```

What to look for:

- Step 1 fails at once: `Payment status: FAILED, reason: FAILURE_REASON_INSUFFICIENT_BALANCE`. The 250,000 sat invoice is simply larger than alice's whole channel (about 195,000 sat, less the 2,000 reserve).
- Step 2 succeeds, and balances shifted: before alice `{"local":"195326","remote":"1203"}`, bob `{"local":"996533","remote":"196526"}`, carol `{"local":"1200","remote":"995330"}`; after alice `{"local":"45325","remote":"151204"}`, bob `{"local":"996534","remote":"196525"}`, carol `{"local":"151200","remote":"845330"}`. Alice lost 150,001 sat (150,000 plus 1 fee), carol gained 150,000, and bob's total moved by +1: his fee. Sats did not travel anywhere: each channel's balance moved from one side to the other.
- Step 3 fails again with `FAILURE_REASON_INSUFFICIENT_BALANCE`: alice has about 45,000 left on her side, the 100,000 invoice is larger. Carol could pay alice back (that would refill alice's side), but she needs alice to invoice her: `lnc alice addinvoice --amt=150000` then `lnc carol payinvoice --force <that invoice>` puts the network back where it started.

Why it matters: **sending capacity is the local balance of the first channel, receiving capacity is the remote balance of the last one**, and the demo's buyer has finite sats. When the agent's wallet runs dry, this is the error it gets.

## 6. Expiry: a late payment is refused

```sh
PR=$(lnc carol addinvoice --amt=500 --expiry=5 --memo="lab: short fuse" | jq -r .payment_request)
sleep 7
lnc alice payinvoice --force "$PR" | tail -2
lnc carol listinvoices --max_invoices=1 | jq '.invoices[0] | {memo, state}'
```

What to look for:

- `[lncli] rpc error: code = Unknown desc = invoice expired. Valid until 2026-12-09 04:49:38 +0000 UTC`. Alice's own node refuses before sending anything: no HTLC (the in-flight, locked payment on each channel) is ever created.
- Carol's `listinvoices` shows that invoice `"state": "CANCELED"`: carol marks an invoice cancelled once it has expired, so it can no longer be paid.

Why it matters: an invoice is a price quote with a deadline. An old challenge cannot be paid after its deadline.

## 7. Fee limit: refuse to overpay for routing

```sh
PR=$(lnc carol addinvoice --amt=1000 --memo="lab: fee limit" | jq -r .payment_request)
lnc alice payinvoice --force --fee_limit=0 "$PR" | tail -2
lnc alice payinvoice --force --fee_limit=1 "$PR" | tail -2
lnc alice payinvoice --force --fee_limit=2 "$PR" | tail -1
```

What to look for:

- `--fee_limit=0` fails with `Payment status: FAILED, reason: FAILURE_REASON_NO_ROUTE`. Not "fee too high": LND searches for a route that fits the limit, finds none, and reports no route.
- `--fee_limit=1` fails the same way, even though bob's fee reads "1 sat". The real fee is 1,001 msat (1.001 sat), which is over a 1 sat limit.
- `--fee_limit=2` succeeds: `Payment status: SUCCEEDED, preimage: ...`. Check `lnc alice listpayments | jq -c '.payments[-1] | {fee_msat, status}'` for `{"fee_msat":"1001","status":"SUCCEEDED"}`. Retrying the same invoice after a failed attempt is fine, because nothing was ever locked.

Why it matters: the fee limit is the sender's only control over what the route costs. lnget's `--max-fee` (default 10 sat) is this exact setting.

## 8. L402 by hand

L402 is HTTP 402 Payment Required plus Lightning. The server answers a request with a payment challenge (a **macaroon**, a signed bearer token, and an invoice); you pay the invoice, and the preimage you get back, together with the macaroon, is your credential. The macaroon carries **caveats**: conditions the server checks on every use (here, which service it is good for).

```sh
curl -si http://localhost:8081/v1/snapshot | grep -iE '^(HTTP|www-authenticate: L402)' | cut -c1-140
CH=$(curl -si http://localhost:8081/v1/snapshot | grep -i '^www-authenticate: L402' | tr -d '\r')
MAC=$(sed -n 's/.*macaroon="\([^"]*\)".*/\1/p' <<<"$CH")
INV=$(sed -n 's/.*invoice="\([^"]*\)".*/\1/p' <<<"$CH")
lnc alice decodepayreq "$INV" | jq '{destination, num_satoshis, description, payment_hash}'
PRE=$(lnc alice payinvoice --force "$INV" | tail -1 | sed 's/.*preimage: *//')
curl -si -H "Authorization: L402 $MAC:$PRE" http://localhost:8081/v1/snapshot
```

What to look for:

- The first command prints `HTTP/1.1 402 Payment Required` and two `Www-Authenticate` lines: Aperture sends the same challenge under the old name `LSAT` and the new name `L402`. Take either.
- The invoice decodes to `"num_satoshis": "100"`, `"description": "L402"` and a `destination` equal to carol's pubkey. The price in `aperture.yaml` (100 sat for `/v1/snapshot`, 500 for `/v1/report`) is what the invoice says.
- After paying, the last request returns `HTTP/1.1 200 OK` and a JSON body like `{"as_of":"2026-12-09T04:50:01Z","block_height":116,"btc_usd":64250,"network":"regtest","note":"Static price, live regtest height. Paid for with a Lightning L402 token."}`.
- Same token again: `curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: L402 $MAC:$PRE" http://localhost:8081/v1/snapshot` is `200` every time, with no new payment. A wrong preimage (64 zeros in place of `$PRE`) is `402`. The same token on `/v1/report` is `402`: the macaroon says `services=snapshot:0` (`echo "$MAC" | base64 -d | strings` shows the caveat), so it is not good for the other endpoint.

Why it matters: this is the whole protocol. lnget in exercise 9 and the demo's agent do exactly these steps.

> **Aperture limits challenges per client address.** Each unauthenticated request that gets a 402 uses one of a small allowance (Aperture v0.6.4's source default: 10 challenges per hour per client network, with a burst of 10, so about one refills every six minutes). Past it, Aperture answers `429 Too Many Requests` with a `Retry-After` header and `rate limit exceeded` in the body (its log says `Challenge limit exceeded for key ip:...`). This lab uses a handful, but if you repeat the paywall exercises a lot you will hit it: wait out the `Retry-After`. Requests that carry a valid token are not challenges and are not counted.

## 9. The same thing with their tool: lnget

lnget is Lightning Labs' curl-like client. It asks for the URL, sees the 402, pays the invoice from your node, keeps the token, retries. There is no release binary, and `go install` of it fails on a clean machine ([lightninglabs/lnget#26](https://github.com/lightninglabs/lnget/pull/26), a PR), so build the v1.1.0 tag from a clone (needs Go):

```sh
LAB=${TMPDIR:-/tmp}/agent-pays-lab; mkdir -p "$LAB"
git clone --depth 1 --branch v1.1.0 https://github.com/lightninglabs/lnget "$LAB/lnget-src"
(cd "$LAB/lnget-src" && go build -o "$LAB/lnget" ./cmd/lnget)
"$LAB/lnget" version   # prints "version": "0.1.0": the v1.1.0 tag reports that
```

Write the config by hand rather than with `lnget config init`, so the keys are in front of you. It points lnget at alice's gRPC port (`localhost:11009`) with her TLS cert and her **pay-only macaroon** from `network/creds`:

```sh
CREDS=$PWD/network/creds
cat > "$LAB/config.yaml" <<EOF
ln:
  mode: lnd
  lnd:
    host: localhost:11009
    tls_cert: $CREDS/alice-tls.cert
    macaroon: $CREDS/alice-pay.macaroon
    network: regtest
l402:
  max_cost_sats: 1000
tokens:
  dir: $LAB/tokens
events:
  enabled: true
  db_path: $LAB/events.db
EOF
```

Keep `tokens.dir` and `events.db_path` inside `$LAB` and delete them to start over (see the rough edges for why the events database matters).

**The macaroon needs one permission you might not expect.** lnget connects through Lightning Labs' `lndclient`, which first calls `verrpc.Versioner/GetVersion` to check LND's version. `make up` bakes alice's pay-only macaroon with `GetVersion` in its list (`network/up.sh`, `bakemacaroon`), but a network brought up before that change has a macaroon without it, and lnget then fails with a misleading error. If the first paid request below says `no Lightning backend configured` while `ln.mode` is plainly set, that is this. Fix it with `make down && make up` to rebake it, or bake a copy by hand for the lab (it is the same list plus `GetVersion`; no invoice creation either way):

```sh
lnc alice bakemacaroon --save_to=/tmp/pay-lab.macaroon uri:/lnrpc.Lightning/GetInfo uri:/lnrpc.Lightning/GetNodeInfo uri:/lnrpc.Lightning/DecodePayReq uri:/verrpc.Versioner/GetVersion uri:/routerrpc.Router/SendPaymentV2 uri:/routerrpc.Router/TrackPaymentV2
docker compose -p agent-pays cp alice:/tmp/pay-lab.macaroon "$LAB/pay-lab.macaroon"
sed -i.bak "s|^    macaroon:.*|    macaroon: $LAB/pay-lab.macaroon|" "$LAB/config.yaml"
```

Now the sequence. Run each and compare.

```sh
LNGET="$LAB/lnget --config $LAB/config.yaml"
$LNGET --dry-run http://localhost:8081/v1/snapshot
$LNGET --max-cost 50 -o - http://localhost:8081/v1/snapshot
$LNGET -o - http://localhost:8081/v1/snapshot
$LNGET -o - http://localhost:8081/v1/snapshot
$LNGET tokens list
```

What to look for:

- `--dry-run` previews without paying (it still asks the server, so it uses one of the challenges described in exercise 8): `"requires_l402": true`, `"payment_scheme": "L402"`, `"invoice_amount_sat": 100`, `"within_budget": true`, `"max_cost_sats": 1000`, `"has_cached_token": false`. It prints that JSON on stdout, then exits `10` with `Error: dry run completed successfully` and the usage text on stderr (see rough edges).
- `--max-cost 50` is below the 100 sat price, so lnget refuses to pay: `Payment failed: invoice exceeds maximum cost: 100 sats exceeds maximum 50 sats`, exit code `2`, no body. Nothing was paid (`lnc alice listpayments` has no new entry). The limit lives on the client, so a server cannot talk it into more.
- The third command pays and returns the page: stderr says `L402 payment required for localhost:8081, paying...` then `Payment complete, retrying request...`, stdout is the same JSON body as exercise 8, exit `0`. Alice's latest payment is `{"value_sat":"100","fee_msat":"1000","status":"SUCCEEDED"}`: the 100 sat price plus 1 sat to bob. (If it fails with `no Lightning backend configured`, see the macaroon note above.)
- The fourth command asks for the same URL and gets the page **without paying again**: lnget found the token it saved for `localhost:8081` and sent it. `lnc alice listpayments` still ends with the same payment and Aperture logged no new challenge.
- `tokens list` shows that token: `"domain": "localhost:8081"`, `"payment_hash"`, `"amount_sat": 100`, `"fee_sat": 1`, `"pending": false`.
- **Aperture v0.6.4 accepted lnget's token**: the retry returned `200`. lnget sends the paid macaroon with the preimage added as a caveat rather than the macaroon as issued ([lightninglabs/lnget#23](https://github.com/lightninglabs/lnget/issues/23)), and this Aperture did not mind.
- From the second run on you will see `Warning: event logging unavailable (failed to run migration ... duplicate column name: scheme)`: harmless, and listed under rough edges.
- To make lnget pay again, delete `$LAB/tokens`.

Why it matters: lnget is the off-the-shelf version of what the demo agent does, so running it shows which parts of the agent are just plumbing around these four steps.

## 10. Macaroons: what a restricted credential protects

A **macaroon** is a credential you can restrict: LND mints them with a list of allowed calls, and a node refuses anything outside that list. Alice has three: the node's own admin macaroon (inside her container, never copied out), a read-only one, and the pay-only one the agent uses.

```sh
docker compose -p agent-pays cp network/creds/alice-pay.macaroon alice:/tmp/pay.macaroon
lp() { docker compose -p agent-pays exec -T alice lncli --network=regtest --macaroonpath=/tmp/pay.macaroon "$@"; }
lnc alice printmacaroon --macaroon_file=/tmp/pay.macaroon | jq '{permissions, caveats}'
lp getinfo | jq -r .alias
lp addinvoice --amt=1
lp listchannels
lp payinvoice --force "$(lnc carol addinvoice --amt=300 | jq -r .payment_request)" | tail -1
```

What to look for:

- `printmacaroon` on the pay-only macaroon lists its `permissions`: `uri:/lnrpc.Lightning/GetInfo`, `GetNodeInfo`, `DecodePayReq`, `uri:/routerrpc.Router/SendPaymentV2`, `TrackPaymentV2` (and `uri:/verrpc.Versioner/GetVersion` once rebaked; see exercise 9), and `"caveats": null`.
- `lp getinfo` works (prints `alice`). `lp addinvoice --amt=1` and `lp listchannels` both fail with `[lncli] rpc error: code = Unknown desc = permission denied`. `lp payinvoice` succeeds with `Payment status: SUCCEEDED`.
- Over REST the same call looks like `{"code":2, "message":"permission denied", "details":[]}`, which is what `network/e2e.sh` checks (`ALICE_REST_URL` in `network/.env.local`).
- A caveat is a restriction added at bake time, which no one can strip off afterwards. Try one: `lnc alice bakemacaroon --timeout=60 --save_to=/tmp/short.macaroon uri:/lnrpc.Lightning/GetInfo`, then `lnc alice printmacaroon --macaroon_file=/tmp/short.macaroon | jq -c .caveats` shows `["time-before 2026-12-09T04:52:02.010846627Z"]`. Used before it passes it works; used after, the node says `caveat "time-before ..." not satisfied: macaroon has expired`.

Why it matters: the agent can spend alice's money but cannot create invoices (it could not take payments from anyone to itself), open or close channels, or read the wallet balance. If the agent's key leaks, the damage is limited to what it can already pay for, not the node.

## Rough edges

Things that surprised us in lnget v1.1.0 or Aperture v0.6.4, each a candidate for an upstream issue (only #27 is filed from here; see [upstream.md](upstream.md)):

- **`--verbose` does nothing.** The flag is declared but never read, so `-v` prints no more than without it. Use `--debuglevel` or the log file (`~/.lnget/lnget.log`) instead.
- **Misleading "no Lightning backend configured".** When the LN backend fails to start (here, `GetVersion error: permission denied`), lnget only prints `Warning: LN backend failed to start (...), L402 payments disabled`, then fails the payment with `no Lightning backend configured; set ln.mode in config or use --config to specify an lnd connection`, even though `ln.mode` is set.
- **Full usage text on a runtime payment failure.** The error is followed by the whole `Usage: ... Examples: ...` help (about 80 lines on stderr). The same happens for `--dry-run`, which prints `Error: dry run completed successfully` and exits `10`.
- **Reopening the events database logs a warning.** The first run creates `events.db`; every later run with the same `events.db_path` prints `Warning: event logging unavailable (failed to run migration 000002_add_scheme.up.sql: SQL logic error: duplicate column name: scheme (1))` and carries on without event logging ([lightninglabs/lnget#27](https://github.com/lightninglabs/lnget/issues/27)).
- **`go install` fails** on a clean machine, so the lab builds from a tagged clone ([lightninglabs/lnget#26](https://github.com/lightninglabs/lnget/pull/26), a PR).
- **POST bodies do not trigger payment** ([lightninglabs/lnget#22](https://github.com/lightninglabs/lnget/issues/22)). The lab uses GET only.
- **The Authorization header sends the paid macaroon** with the preimage appended as a caveat, not the macaroon as issued ([lightninglabs/lnget#23](https://github.com/lightninglabs/lnget/issues/23), fix in [#24](https://github.com/lightninglabs/lnget/pull/24)). Aperture v0.6.4 accepted it anyway: see exercise 9.
- **A 429 from Aperture looks like success.** When Aperture's challenge limit is hit (exercise 8), lnget exits `0`, prints `rate limit exceeded` as if it were the page, and `--dry-run` reports `"requires_l402": false` for a URL that does require payment.
- **Aperture sends two `Www-Authenticate` headers** for the same challenge, one `LSAT` and one `L402`, and lnget's log calls it `prefix=LSAT`.
- **`lnget ln status` is optimistic** with a pay-only macaroon: `"connected": true` next to `"error": "failed to get wallet balance: ... permission denied"`.
