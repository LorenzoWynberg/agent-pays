// Entry point.
//   pnpm --filter agent start                 event server for the screen (needs ANTHROPIC_API_KEY)
//   pnpm --filter agent start --ask "…"       one question, events printed as JSON lines
//   pnpm --filter agent scripted [url …]      no LLM: buy each URL in order, events as JSON lines
// A scripted URL may be a path (`/v1/snapshot`), taken relative to APERTURE_URL.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { Agent, fetch as undiciFetch } from "undici";
import { Budget } from "./budget.js";
import { Buyer } from "./buyer.js";
import { loadConfig, type Config } from "./config.js";
import type { AgentEvent, Emit } from "./events.js";
import { ask } from "./llm.js";
import { LndClient, type FetchLike } from "./lnd.js";
import { createEventServer } from "./server.js";

function lndClient(cfg: Config): LndClient {
  // alice's REST certificate is self-signed: trust exactly that certificate.
  const dispatcher = new Agent({ connect: { ca: readFileSync(cfg.aliceTlsCert) } });
  const fetch: FetchLike = (url, init) =>
    undiciFetch(url, { ...init, dispatcher }) as unknown as Promise<Response>;
  const macaroonHex = readFileSync(cfg.alicePayMacaroon).toString("hex");
  return new LndClient(cfg.aliceRestUrl, macaroonHex, fetch);
}

function newBuyer(cfg: Config, lnd: LndClient, budget: Budget, emit: Emit): Buyer {
  return new Buyer({
    lnd,
    fetch: (url, init) => fetch(url, init),
    budget,
    emit,
    feeLimitSat: cfg.feeLimitSat,
    paymentTimeoutSeconds: cfg.paymentTimeoutSeconds,
  });
}

const printEvent: Emit = (e: AgentEvent) => process.stdout.write(JSON.stringify(e) + "\n");

async function scripted(cfg: Config, urls: string[], maxSats: number): Promise<number> {
  const budget = new Budget(cfg.budgetSat);
  const buyer = newBuyer(cfg, lndClient(cfg), budget, printEvent);
  const targets = urls.length ? urls : ["/v1/snapshot", "/v1/report"];
  let refused = 0;
  for (const t of targets) {
    const url = t.startsWith("/") ? cfg.apertureUrl + t : t;
    try {
      if (!(await buyer.buy(url, maxSats)).ok) refused++;
    } catch (err) {
      // The seller could not be reached before any payment; keep going so the
      // run still ends with its answer event.
      console.error(`${url}: ${String(err)}`);
      refused++;
    }
  }
  printEvent({
    type: "answer",
    text: `scripted run: ${targets.length - refused} of ${targets.length} bought`,
    spentSat: budget.spentSat,
    budgetLeftSat: budget.leftSat,
  });
  return refused ? 1 : 0;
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

  const client = new Anthropic(cfg.anthropicApiKey ? { apiKey: cfg.anthropicApiKey } : {});
  const lnd = lndClient(cfg);
  // One budget for the life of the process: the session the agent tracks.
  const budget = new Budget(cfg.budgetSat);
  // One buyer too, so its token cache spans runs; events go to the current run.
  // Safe because the server allows one run at a time (409 otherwise).
  let emitTo: Emit = printEvent;
  const buyer = newBuyer(cfg, lnd, budget, (e) => emitTo(e));
  const run = async (question: string, emit: Emit) => {
    emitTo = emit;
    try {
      return await ask(question, {
        client,
        model: cfg.model,
        apertureUrl: cfg.apertureUrl,
        budget,
        feeLimitSat: cfg.feeLimitSat,
        buy: (url, maxSats) => buyer.buy(url, maxSats),
        emit,
      });
    } catch (err) {
      const text = `Run failed: ${err instanceof Error ? err.message : String(err)}`;
      emit({ type: "answer", text, spentSat: budget.spentSat, budgetLeftSat: budget.leftSat });
      throw err;
    }
  };

  if (values.ask) {
    await run(values.ask, printEvent);
    return 0;
  }

  const server = createEventServer(run, (m) => console.error(m));
  server.listen(cfg.port, "127.0.0.1", () => {
    console.error(`agent: POST http://127.0.0.1:${cfg.port}/ask, events at GET /events (model ${cfg.model})`);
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
