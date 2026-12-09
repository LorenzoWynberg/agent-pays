// Entry point.
//   pnpm --filter agent start                 event server for the screen (scripted path without ANTHROPIC_API_KEY)
//   pnpm --filter agent start --ask "…"       one question, events printed as JSON lines
//   pnpm --filter agent scripted [url …]      no LLM: buy each URL in order, events as JSON lines
// A scripted URL may be a path (`/v1/snapshot`), taken relative to APERTURE_URL.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { Agent, fetch as undiciFetch } from "undici";
import { aliceBalances } from "./balances.js";
import { Budget } from "./budget.js";
import { Buyer } from "./buyer.js";
import { loadConfig, type Config } from "./config.js";
import type { AgentEvent, Emit } from "./events.js";
import { ask } from "./llm.js";
import { LndClient, type FetchLike } from "./lnd.js";
import { createRuns, SCRIPTED_PATHS, scriptedRun } from "./runs.js";
import { createEventServer } from "./server.js";

// alice's REST certificate is self-signed: trust exactly that certificate.
function aliceFetch(cfg: Config): FetchLike {
  const dispatcher = new Agent({ connect: { ca: readFileSync(cfg.aliceTlsCert) } });
  return (url, init) => undiciFetch(url, { ...init, dispatcher }) as unknown as Promise<Response>;
}

function lndClient(cfg: Config): LndClient {
  const macaroonHex = readFileSync(cfg.alicePayMacaroon).toString("hex");
  return new LndClient(cfg.aliceRestUrl, macaroonHex, aliceFetch(cfg));
}

function newBuyer(cfg: Config, lnd: LndClient, o: { emit: Emit; budget?: Budget; expiryMarginMs?: number }): Buyer {
  return new Buyer({
    lnd,
    fetch: (url, init) => fetch(url, init),
    budget: o.budget ?? new Budget(cfg.budgetSat),
    emit: o.emit,
    feeLimitSat: cfg.feeLimitSat,
    paymentTimeoutSeconds: cfg.paymentTimeoutSeconds,
    expiryMarginMs: o.expiryMarginMs,
  });
}

const printEvent: Emit = (e: AgentEvent) => process.stdout.write(JSON.stringify(e) + "\n");

async function scripted(cfg: Config, urls: string[], maxSats: number): Promise<number> {
  const budget = new Budget(cfg.budgetSat);
  const buyer = newBuyer(cfg, lndClient(cfg), { emit: printEvent, budget });
  const refused = await scriptedRun(urls.length ? urls : SCRIPTED_PATHS, {
    apertureUrl: cfg.apertureUrl,
    maxSats,
    budget,
    buy: (url, max) => buyer.buy(url, max),
    emit: printEvent,
    log: (m) => console.error(m),
  });
  return refused ? 1 : 0;
}

function balancesReader(cfg: Config) {
  const path = cfg.aliceReadonlyMacaroon;
  if (!path) return async () => Promise.reject(new Error("ALICE_READONLY_MACAROON is not set: run `make up`"));
  const macaroonHex = readFileSync(path).toString("hex");
  const fetch = aliceFetch(cfg);
  return () => aliceBalances(cfg.aliceRestUrl, macaroonHex, fetch);
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      scripted: { type: "boolean", default: false },
      ask: { type: "string" },
      "max-sats": { type: "string", default: "1000" },
    },
  });
  const cfg = loadConfig();
  const maxSats = Number(values["max-sats"]);
  if (!Number.isInteger(maxSats) || maxSats <= 0) throw new Error(`--max-sats must be a positive integer, got "${values["max-sats"]}"`);
  if (values.scripted) return scripted(cfg, positionals, maxSats);

  const lnd = lndClient(cfg);
  const key = cfg.anthropicApiKey;
  const client = key ? new Anthropic({ apiKey: key }) : undefined;
  const runs = createRuns({
    apertureUrl: cfg.apertureUrl,
    budgetSat: cfg.budgetSat,
    maxSats,
    newBuyer: (o) => newBuyer(cfg, lnd, o),
    llm: client
      ? (question, o) =>
          ask(question, { client, model: cfg.model, apertureUrl: cfg.apertureUrl, feeLimitSat: cfg.feeLimitSat, ...o })
      : undefined,
    log: (m) => console.error(m),
  });

  if (values.ask) {
    await runs.ask(values.ask, printEvent);
    return 0;
  }

  const server = createEventServer({ ...runs, balances: balancesReader(cfg) }, (m) => console.error(m));
  server.listen(cfg.port, "127.0.0.1", () => {
    const mode = client ? `model ${cfg.model}` : "no ANTHROPIC_API_KEY: scripted path";
    console.error(`agent: POST http://127.0.0.1:${cfg.port}/ask or /break, events at GET /events (${mode})`);
  });
  return new Promise(() => {});
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
