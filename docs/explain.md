# Explainer

Questions this demo raises, answered short. Each answer ends with where to see it: a card on the screen (`make demo`) or an exercise in [the lab](lab.md). Everything is regtest.

## What is an invoice, and what is in it?

An invoice is a signed, one-use payment request from the person being paid. It carries the destination node's public key, the amount, the payment hash, an expiry, a description and a timestamp. Nothing is hidden in the long `lnbcrt...` string: any node can decode it, and that is how the agent checks the price before paying anything. An invoice with no amount is one the agent refuses, because the payer would be the one naming the price.

See it: the "Invoice for 500 sat" card (payment hash, who it pays, how long it stays payable). Lab exercise 2 makes one and decodes it by hand.

## Payment hash versus preimage: why is the preimage a receipt?

The preimage is a random secret, and the payment hash is its SHA-256. The invoice carries the hash, so the payer can lock the payment to it without knowing the secret. The seller's node reveals the preimage only when the payment arrives, so holding it is proof the payment went through, and nobody can produce it without paying. In L402 the macaroon plus the preimage is the access token. One honest limit: the recipient knew the preimage from the start, so it proves the payment reached them, not more.

See it: the "Paid 500 sat" card shows the preimage as the receipt, and the "Retries with proof" card sends it back. Lab exercise 3 hashes the preimage with `openssl` and gets the payment hash.

## What is routing, and why does bob get a fee?

Alice has a channel to bob and bob has a channel to carol, but alice has none to carol. So the payment goes alice to bob to carol, and bob forwards it. Forwarding uses his channel balances and locks his liquidity for the moment it is in flight, so he charges for it. His policy here is a base of 1 sat plus 1 part per million of the amount, which is why a 100 sat payment cost alice 101 sat, a 500 sat one 501. Carol, the last hop, charges nothing.

See it: the payment path above the timeline shows the amount on each hop and bob's fee, and the "Paid" card says "bob kept 1 sat". Lab exercise 4.

## Liquidity: why can a payment fail when the wallet has sats?

A channel is a balance split between two sides. What you can send is your local balance in the first channel, and what the receiver can take in is the remote balance of the last one. Alice's channel is 200,000 sat, and about 196,500 of it starts on her side, the rest going to the commitment fee. Of that, 2,000 is reserve she cannot spend. So a 250,000 sat purchase fails however the rest of her funds look. LND answers that case with `FAILURE_REASON_INSUFFICIENT_BALANCE` at once, before any payment is sent. `FAILURE_REASON_NO_ROUTE` is the other case: pathfinding found no usable path, or every attempt along the way failed. The agent reports both as `no_route`.

See it: the "Buy too big" button runs the `/v1/bulk` case (priced 250,000 sat in `network/aperture.yaml`) and the "No route can carry it" card shows what LND said. Lab exercise 5 does the same with `lncli`.

## What is a macaroon, and why is the agent's pay-only?

A macaroon is a bearer credential that carries its own restrictions. LND mints them with a list of allowed calls, and anything outside the list is refused with `permission denied`. A caveat is a condition added to a macaroon, by whoever issues it or holds it, such as an expiry, and it can never be removed. The agent's macaroon carries no caveats: its restriction is the list of calls it was baked with, which allows reading node info, decoding invoices and sending payments, and nothing else. It cannot create invoices, open channels or read the wallet balance. It has no spending cap of its own, though, so if it leaks the most that can be lost is alice's channel balance. lnget also calls `GetVersion` when it connects, so alice's macaroon includes that one extra call; without it lnget fails with a misleading "no Lightning backend configured".

See it: the "alice's channel" panel is read with a separate read-only macaroon. Lab exercise 10 tries the pay-only macaroon against calls it is not allowed, and exercise 9 shows the `GetVersion` failure. The list is in `network/up.sh`.

## What is L402, and why does it suit agents?

L402 is HTTP 402 Payment Required plus Lightning. The server answers with a macaroon and an invoice. The client pays and sends back the macaroon with the preimage, and from then on the token is the login. Nobody signs up, nobody enters a card number, and the price comes back in the same response that asks for it, so a program can read the price, decide, pay and retry in one loop. That is what an agent needs: payment that a program can do without a human or an account.

See it: the first four cards of any run (Calls, 402 Payment Required, Invoice, Paying) are the protocol, and "Retries with proof" and "Data" finish it. Lab exercise 8 does it with `curl`, and exercise 9 with lnget.

## Why does Aperture mint a new invoice for every unauthenticated request, and what is its rate limit?

Aperture does not remember who asked. Each request without a valid token gets a fresh challenge: a new invoice from carol's node, and a new macaroon tied to that invoice's payment hash, with a secret Aperture stores for it, so one invoice can never back two tokens. That has a cost: an unauthenticated client could make the seller hold unlimited unpaid invoices and stored secrets. So Aperture v0.6.4 limits challenges per client network, by default 10 per hour with a burst of 10, and past that it answers `429 Too Many Requests` with a `Retry-After` header. A request carrying a valid token is not a challenge and is not counted, which is why a second request to a paid URL costs nothing.

See it: the "Rate limited" card after a long session (the agent reports it and does not retry in a loop). Lab exercise 8 has the note on the limit.

## What are the agent's budget and refusals, and why does each matter?

Each question gets a budget (1,000 sat by default), and each call gets a `max_sats`. Before paying, the agent checks the worst case, the price plus its fee limit, against both. It also checks that the invoice has an amount, has not expired and will stay payable for a margin. Every decision not to pay is a visible `refused` event with a reason. An autonomous payer has no human to ask, so these checks are the only judgement in the loop: a refusal on price stops overspending, on expiry stops a payment that may land after the offer is dead, and on an amountless invoice stops it paying an amount nobody quoted. It never pays again after a seller rejects a paid request, since the preimage already proves it paid, and a payment that breaks off midway is reported as outcome unknown and not retried.

See it: the three "Break it" buttons and their red refusal cards (Over budget, Invoice would expire, No route). The reasons are listed in `agent/src/events.ts`. Lab exercises 6 and 7 show expiry and the fee limit.

## Custodial or non-custodial, and where would a ledger sit?

In this demo alice's node holds the agent's coins and the agent holds a pay-only macaroon for it: non-custodial, one node, one agent. That does not scale to many agents, because each would need its own node and channels. Phase 2 would be a custodial ledger in front of one shared node: each agent gets a balance and a key with per-agent limits in a database, and the ledger pays from the shared node on its behalf. My [`sats_ledger`](https://github.com/LorenzoWynberg/sats_ledger) is that kind of ledger, a double-entry ledger of sats with AI agent keys that have a daily limit. The trade is that the operator, not the agent, holds the funds, and the limits move from the macaroon to the ledger. It is built in sats_ledger, not here, and it runs on this repo's network: agents hold sats in the ledger and call the `pay_l402` MCP tool, sats_ledger checks an owner-signed per-agent Lightning daily limit, records the debit, pays from the shared alice node, refunds unused fee budget, and a reconciler settles payments left in doubt. Its README section "Lightning and L402" explains it.

See it: the budget panel ("This run's budget") is the per-agent limit in miniature, enforced in the agent itself. Lab exercise 10 shows the node-level limit the macaroon gives.
