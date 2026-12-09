# agent-pays

Watch an AI agent pay for an API with sats over Lightning (L402), live, on a local regtest network.

Built on Lightning Labs' stack: LND, Aperture and lightning-agent-tools. Regtest only: no real sats.

## Run the agent

Needs Node 22 and pnpm. With the network up (`make up`, which writes `network/.env.local`), put an Anthropic API key in `agent/.env.local`:

```sh
echo 'ANTHROPIC_API_KEY=…' > agent/.env.local
make agent                       # event server on 127.0.0.1:8787
curl -X POST localhost:8787/ask -d '{"question":"What is the BTC price right now?"}'
curl -N localhost:8787/events    # every step as Server-Sent Events
```

The agent pays from alice's pay-only macaroon, within a session budget (`AGENT_BUDGET_SAT`, default 1000) and a per-call `max_sats`; every refusal is an event too. Other ways to run it, from `agent/`:

- `pnpm start --ask "…"`: one question, events printed as JSON lines.
- `pnpm scripted [/v1/snapshot /v1/report …]`: no LLM, buys each URL in order (what `make e2e` runs).

Optional settings in `agent/.env.local`: `AGENT_MODEL` (default `claude-sonnet-5-5`), `AGENT_BUDGET_SAT`, `AGENT_FEE_LIMIT_SAT` (default 10), `AGENT_PORT` (default 8787).

## Checks

- `make gate`: seller vet and tests, agent typecheck and unit tests. No Docker.
- `make e2e`: brings the network up, then checks the paywall, a scripted agent run (two payments through bob, a repeat paid from cache, alice's balance down by exactly amounts plus fees) and an `lnget` payment. Needs `lnget` v1.1.0 on `PATH` or in `LNGET`.
