// What the event server runs: a question (`/ask`) or a break-it case
// (`/break`). Each question gets a fresh budget; one buyer serves every
// question so its token cache spans them, and a URL already paid for costs
// nothing the second time. Without a model key a question runs the scripted
// path. Each break-it case is a real purchase through a fresh buyer (no token
// cache) set up so that it must be refused.

import type { BreakCase } from "./break.js";
import { Budget } from "./budget.js";
import type { Buyer, BuyResult } from "./buyer.js";
import type { Emit } from "./events.js";

type BreakPlan = { path: string; budgetSat: number; maxSats: number; expiryMarginMs?: number; why: string };

const YEAR_MS = 365 * 24 * 3600 * 1000;

const BREAK_PLANS: Record<BreakCase, BreakPlan> = {
  tiny_budget: {
    path: "/v1/report",
    budgetSat: 50,
    maxSats: 1000,
    why: "Break it: the agent has a 50 sat budget and tries to buy the 500 sat report.",
  },
  strict_expiry: {
    path: "/v1/snapshot",
    budgetSat: 1000,
    maxSats: 1000,
    expiryMarginMs: YEAR_MS,
    why: "Break it: the agent insists an invoice stay payable for a year after it decides to pay, longer than any invoice here lives.",
  },
  over_liquidity: {
    path: "/v1/bulk",
    budgetSat: 300_000,
    maxSats: 300_000,
    why: "Break it: the agent tries the 250,000 sat bulk API, more than alice's channel holds.",
  },
};

/** The paths a question buys when no model is available. */
export const SCRIPTED_PATHS = ["/v1/snapshot", "/v1/report"];

export type BuyerLike = Pick<Buyer, "buy">;

export type RunsDeps = {
  apertureUrl: string;
  budgetSat: number;
  /** The per-call ceiling the scripted path uses. */
  maxSats: number;
  newBuyer: (o: { emit: Emit; expiryMarginMs?: number }) => BuyerLike;
  /** The model path; absent when no API key is set. */
  llm?: (question: string, o: { budget: Budget; buy: BuyerLike["buy"]; emit: Emit }) => Promise<unknown>;
  log?: (msg: string) => void;
};

/**
 * Buys each target in order from `budget`, then emits the answer. A seller
 * that cannot be reached counts as not bought and the run carries on, so it
 * still ends with its answer. Returns how many were not bought.
 */
export async function scriptedRun(
  targets: string[],
  o: { apertureUrl: string; maxSats: number; budget: Budget; buy: BuyerLike["buy"]; emit: Emit; log?: (m: string) => void },
): Promise<number> {
  let refused = 0;
  const facts: string[] = [];
  for (const t of targets) {
    const url = t.startsWith("/") ? o.apertureUrl + t : t;
    try {
      const r = await o.buy(url, o.maxSats, o.budget);
      if (r.ok) facts.push(...snapshotFacts(r.body));
      else refused++;
    } catch (err) {
      o.log?.(`${url}: ${String(err)}`);
      refused++;
    }
  }
  o.emit({
    type: "answer",
    text: [`scripted run: ${targets.length - refused} of ${targets.length} bought`, ...facts].join(". "),
    spentSat: o.budget.spentSat,
    budgetLeftSat: o.budget.leftSat,
  });
  return refused;
}

/** What the snapshot says, for an answer written without a model. */
function snapshotFacts(body: unknown): string[] {
  const b = body as { btc_usd?: unknown; block_height?: unknown } | null;
  if (typeof b?.btc_usd !== "number" || typeof b.block_height !== "number") return [];
  return [`BTC/USD ${b.btc_usd.toLocaleString("en-US")} at block ${b.block_height}`];
}

export function createRuns(deps: RunsDeps) {
  // One buyer for every question; its events go to the current run.
  // Safe because the server allows one run at a time.
  let emitTo: Emit = () => {};
  const shared = deps.newBuyer({ emit: (e) => emitTo(e) });

  const failed = (emit: Emit, budget: Budget, err: unknown) => {
    const text = `Run failed: ${err instanceof Error ? err.message : String(err)}`;
    emit({ type: "answer", text, spentSat: budget.spentSat, budgetLeftSat: budget.leftSat });
  };

  async function ask(question: string, emit: Emit): Promise<unknown> {
    emitTo = emit;
    const budget = new Budget(deps.budgetSat);
    const buy: BuyerLike["buy"] = (url, maxSats, b = budget) => shared.buy(url, maxSats, b);
    try {
      if (deps.llm) return await deps.llm(question, { budget, buy, emit });
      emit({
        type: "thinking",
        text: "No model key is set (ANTHROPIC_API_KEY), so the agent skips reasoning about the question and runs its scripted path: buy the snapshot, then the report.",
      });
      return await scriptedRun(SCRIPTED_PATHS, { apertureUrl: deps.apertureUrl, maxSats: deps.maxSats, budget, buy, emit, log: deps.log });
    } catch (err) {
      failed(emit, budget, err);
      throw err;
    }
  }

  async function breakIt(c: BreakCase, emit: Emit): Promise<BuyResult> {
    const plan = BREAK_PLANS[c];
    const budget = new Budget(plan.budgetSat);
    emit({ type: "thinking", text: plan.why });
    try {
      const buyer = deps.newBuyer({ emit, expiryMarginMs: plan.expiryMarginMs });
      const result = await buyer.buy(deps.apertureUrl + plan.path, plan.maxSats, budget);
      const text = result.ok
        ? "The purchase went through, so this case did not break anything."
        : `The agent refused to pay (${result.reason}) and stopped, having spent ${budget.spentSat} sat.`;
      emit({ type: "answer", text, spentSat: budget.spentSat, budgetLeftSat: budget.leftSat });
      return result;
    } catch (err) {
      failed(emit, budget, err);
      throw err;
    }
  }

  return { ask, breakIt };
}
