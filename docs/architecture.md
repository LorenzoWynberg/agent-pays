# Architecture

Regtest only. `make up` builds the network below from `network/up.sh`, and `make demo` adds the agent server and the screen on top.

## The network

```text
 agent (Node)  ---REST--->  alice  ==200,000 sat==  bob  ==1,000,000 sat==  carol  <---gRPC---  Aperture  --->  seller (Go)
 screen (React)                                                                                  :8081           :8090
```

- **bitcoind** (Bitcoin Core 30.4, regtest). `up.sh` mines 101 blocks for spendable coins, funds alice and bob with 1 BTC each, and mines 6 blocks after each channel opens so it confirms.
- **alice, bob, carol**: three LND nodes (`lightninglabs/lnd:v0.21.8-beta`), one container each, all on the compose network `agent-pays`. Alice is the buyer, bob only routes, carol is the seller's node. Only alice's REST port (`127.0.0.1:8180`) and gRPC port (`127.0.0.1:11009`) are published to the host, plus Aperture's `8081` below.
- **Channels**: alice to bob 200,000 sat (alice opened it, so the balance starts on her side, about 196,500 spendable after the reserve and commitment fee), and bob to carol 1,000,000 sat. Alice has no channel to carol, so every payment routes through bob. Alice's channel is deliberately smaller than the 250,000 sat `/v1/bulk` price, which is what the "Buy too big" case relies on.
- **Aperture** (`lightninglabs/aperture:v0.6.4`, `127.0.0.1:8081`) is the L402 paywall. It asks carol's node for invoices with carol's invoice-only macaroon, prices each path from `network/aperture.yaml` (`/v1/snapshot` 100 sat, `/v1/report` 500 sat, `/v1/bulk` 250,000 sat), and proxies paid requests to the seller. It reads prices only at start.
- **seller** (`seller/`, Go, `seller:8090`, not published to the host) serves `/v1/snapshot` (a static price and the live regtest block height from bitcoind) and `/v1/report`. It knows nothing about Lightning: Aperture sits in front of it.

## The event flow

1. The screen opens `GET /events` (Server-Sent Events) on the agent server and reads `GET /balances` for alice's channel.
2. The user asks a question, and the screen sends `POST /ask {"question": ...}`. The break-it buttons send `POST /break {"case": ...}` instead. The server answers `202` and runs in the background (a second start while one is running gets `409`).
3. The run (`agent/src/runs.ts`) drives the buyer (`agent/src/buyer.ts`): it requests the URL through Aperture, reads the 402 challenge, has alice's node decode the invoice, checks the budget, pays through alice's node, then retries with the macaroon and preimage. With an Anthropic key a model decides what to buy; without one a scripted path buys the snapshot and then the report.
4. Each step is an `AgentEvent` (`agent/src/events.ts`): `thinking`, `request`, `challenge`, `invoice`, `paying`, `paid` (with the route hops and fees), `retry`, `data`, `refused` (with one of nine reasons), `answer`. The server broadcasts each one to every connected `/events` client. Nothing is replayed, so the stream is opened before a run starts.
5. The screen (`screen/src/cards.ts`) turns each event into one card with a plain-English line, and `paid.route` into the payment path.

The agent talks to alice's LND over REST (`ALICE_REST_URL`), not gRPC. The screen never talks to Lightning: it only sees the events.

## Where the macaroons live

`up.sh` copies credentials out of the containers into `network/creds/` (gitignored, wiped by `make down`) and writes their paths to `network/.env.local`, which the agent reads:

| File | What it is | Who uses it |
| --- | --- | --- |
| `alice-pay.macaroon` | baked by `up.sh`: GetInfo, GetNodeInfo, DecodePayReq, GetVersion, SendPaymentV2, TrackPaymentV2. No invoice creation, no channel or wallet access | the agent's payments, and lnget |
| `alice-readonly.macaroon` | LND's stock read-only macaroon | the agent server, for `/balances` |
| `alice-tls.cert` | alice's TLS certificate | the agent and lnget |
| `aperture/invoice.macaroon`, `aperture/tls.cert` | carol's invoice-only macaroon and certificate | Aperture, to ask carol for invoices |

Alice's admin macaroon stays inside her container. A fresh bake mints a new macaroon, so `up.sh` bakes the pay-only one once and re-running `make up` keeps it. The L402 tokens the agent earns (macaroon plus preimage) are held in the agent's memory for the life of the server process.
