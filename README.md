# agent-pays

Watch an AI agent pay for an API with sats over Lightning (L402), live, on a local regtest network.

Built on Lightning Labs' stack: LND, Aperture and lightning-agent-tools. Regtest only: no real sats.

## The demo

Needs Docker, Node 22 and pnpm.

```sh
make demo        # the network, the agent server and the screen; open http://127.0.0.1:5173
```

Type a question and watch the agent work: it hits the 402, decodes the invoice, pays through bob hop by hop, gets the preimage, retries and gets the data, one card per step with a line saying what just happened. The payment path shows the amount on each hop and bob's fee; the side panel shows the run's budget and alice's channel balances. The break-it buttons run three real purchases the agent must refuse: a 50 sat budget against the 500 sat report, an expiry margin longer than any invoice lives, and a 250,000 sat API (`/v1/bulk`) bigger than alice's channel. Ctrl-C stops the agent and the screen; `make down` stops the network.

Two things reset with `make down && make up`: Aperture reads its prices only at start, so run it once after pulling a change to `network/aperture.yaml` (such as `/v1/bulk`); and Aperture rate-limits unpaid requests (about ten in a burst, then one per five minutes), so a long session can end in a "Rate limited" card.

Without an Anthropic key the agent skips the model and runs its scripted path (buy the snapshot, then the report) and says so on the first card. To let the model reason about the question, put a key in `agent/.env.local`:

```sh
echo 'ANTHROPIC_API_KEY=…' > agent/.env.local
```

## Run the agent on its own

With the network up (`make up`, which writes `network/.env.local`):

```sh
make agent                       # event server on 127.0.0.1:8787
curl -N localhost:8787/events    # every step as Server-Sent Events; open this first, nothing is replayed
curl -X POST localhost:8787/ask -d '{"question":"What is the BTC price right now?"}'
curl -X POST localhost:8787/break -d '{"case":"tiny_budget"}'   # or strict_expiry, over_liquidity
curl localhost:8787/balances     # alice's channel balances, read with her read-only macaroon
```

The agent pays from alice's pay-only macaroon. Each question gets its own budget (`AGENT_BUDGET_SAT`, default 1000) and each call a `max_sats`; a URL already paid for is served again from its token at no cost. Every refusal is an event too (including `rate_limited` when Aperture answers 429). Other ways to run it, from `agent/`:

- `pnpm start --ask "…"`: one question, events printed as JSON lines.
- `pnpm scripted [/v1/snapshot /v1/report …]`: no LLM, buys each URL in order (what `make e2e` runs).

Optional settings in `agent/.env.local`: `AGENT_MODEL` (default `claude-sonnet-5-5`), `AGENT_BUDGET_SAT`, `AGENT_FEE_LIMIT_SAT` (default 10; a call's `max_sats` must cover price plus this), `AGENT_PORT` (default 8787; the screen's dev server proxies to the same port).

## Checks

- `make gate`: seller vet and tests, agent and screen typecheck and unit tests. No Docker.
- `make e2e`: brings the network up, then checks the paywall, a scripted agent run (two payments through bob, a repeat paid from cache, alice's balance down by exactly amounts plus fees), the 250,000 sat `/v1/bulk` refused `no_route` with alice's balance unchanged, and an `lnget` payment. Needs `lnget` v1.1.0 on `PATH` or in `LNGET`. Aperture rate-limits unpaid requests (about ten in a burst, then one per five minutes); if a check reports HTTP 429, `make down && make up` restarts it.
