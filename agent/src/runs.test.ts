import { describe, expect, it } from "vitest";
import { Budget } from "./budget.js";
import type { BuyResult } from "./buyer.js";
import type { AgentEvent, Emit } from "./events.js";
import { BREAK_CASES, createRuns, type BuyerLike, type RunsDeps } from "./runs.js";

const APERTURE = "http://aperture:8081";
const PRICES: Record<string, number> = { "/v1/snapshot": 100, "/v1/report": 500, "/v1/bulk": 250_000 };

/** A stand-in buyer: pays each path's price plus 1 sat fee, caching tokens like the real one. */
function stubBuyer(o: { emit: Emit; expiryMarginMs?: number }, log: { built: { expiryMarginMs?: number }[] }): BuyerLike {
  log.built.push({ expiryMarginMs: o.expiryMarginMs });
  const paid = new Set<string>();
  return {
    async buy(url, maxSats, budget = new Budget(0)): Promise<BuyResult> {
      o.emit({ type: "request", url });
      if (paid.has(url)) return { ok: true, status: 200, body: {}, paidSat: 0, feeSat: 0, cached: true };
      const price = PRICES[new URL(url).pathname]!;
      const fits = budget.check(price, 10, maxSats);
      if (!fits.ok) {
        o.emit({ type: "refused", reason: fits.reason, detail: fits.detail });
        return { ok: false, reason: fits.reason, detail: fits.detail };
      }
      budget.record(price, 1);
      paid.add(url);
      const body = url.endsWith("/v1/snapshot") ? { btc_usd: 64250, block_height: 117 } : {};
      return { ok: true, status: 200, body, paidSat: price, feeSat: 1, cached: false };
    },
  };
}

function setup(over: Partial<RunsDeps> = {}) {
  const log = { built: [] as { expiryMarginMs?: number }[] };
  const runs = createRuns({
    apertureUrl: APERTURE,
    budgetSat: 1000,
    maxSats: 1000,
    newBuyer: (o) => stubBuyer(o, log),
    ...over,
  });
  const events: AgentEvent[] = [];
  const emit: Emit = (e) => events.push(e);
  const answers = () => events.filter((e) => e.type === "answer");
  return { runs, events, emit, answers, log };
}

describe("ask: no model key", () => {
  it("says so, then buys the snapshot and the report from a fresh budget", async () => {
    const t = setup();
    await t.runs.ask("what's the BTC price?", t.emit);
    expect(t.events[0]).toMatchObject({ type: "thinking" });
    expect((t.events[0] as { text: string }).text).toMatch(/No model key/);
    expect(t.events.filter((e) => e.type === "request").map((e) => (e as { url: string }).url)).toEqual([
      `${APERTURE}/v1/snapshot`,
      `${APERTURE}/v1/report`,
    ]);
    expect(t.answers()).toEqual([{ type: "answer", text: "scripted run: 2 of 2 bought. BTC/USD 64,250 at block 117", spentSat: 602, budgetLeftSat: 398 }]);
  });
});

describe("ask: one budget per question", () => {
  it("starts the second question from a full budget, and a repeat URL is free from the token cache", async () => {
    const t = setup();
    await t.runs.ask("first", t.emit);
    await t.runs.ask("second", t.emit);
    expect(t.answers().map((a) => (a as { spentSat: number }).spentSat)).toEqual([602, 0]);
    expect(t.answers()[1]).toMatchObject({ budgetLeftSat: 1000 });
    expect(t.log.built).toHaveLength(1); // one buyer, one token cache, for every question
  });

  it("hands the model path the question's own budget", async () => {
    const budgets: Budget[] = [];
    const t = setup({
      llm: async (_q, o) => {
        budgets.push(o.budget);
        await o.buy(`${APERTURE}/v1/report`, 600);
      },
    });
    await t.runs.ask("a", t.emit);
    await t.runs.ask("b", t.emit);
    expect(budgets.map((b) => b.spentSat)).toEqual([501, 0]);
    expect(budgets[0]).not.toBe(budgets[1]);
  });
});

describe("breakIt", () => {
  const run = async (c: (typeof BREAK_CASES)[number]) => {
    const t = setup();
    await t.runs.breakIt(c, t.emit);
    return t;
  };

  it("tiny_budget: the 500 sat report against 50 sat is over_budget, nothing spent", async () => {
    const t = await run("tiny_budget");
    expect(t.events.find((e) => e.type === "refused")).toMatchObject({
      reason: "over_budget",
      detail: { amountSat: 500, limitSat: 50 },
    });
    expect(t.answers()[0]).toMatchObject({ spentSat: 0, budgetLeftSat: 50 });
  });

  it("strict_expiry: a fresh buyer demanding a year of time-to-expiry", async () => {
    const t = await run("strict_expiry");
    expect(t.log.built.at(-1)!.expiryMarginMs).toBe(365 * 24 * 3600 * 1000);
    expect(t.events.find((e) => e.type === "request")).toEqual({ type: "request", url: `${APERTURE}/v1/snapshot` });
  });

  it("over_liquidity: a budget and ceiling big enough that only the network can refuse /v1/bulk", async () => {
    const t = await run("over_liquidity");
    expect(t.events.find((e) => e.type === "request")).toEqual({ type: "request", url: `${APERTURE}/v1/bulk` });
    expect(t.events.some((e) => e.type === "refused")).toBe(false); // the stub network pays; the real one cannot
  });

  it("each case starts with what it is doing and ends with an answer, from a buyer with no token cache", async () => {
    const t = setup();
    for (const c of BREAK_CASES) await t.runs.breakIt(c, t.emit);
    expect(t.events.filter((e) => e.type === "thinking")).toHaveLength(BREAK_CASES.length);
    expect(t.answers()).toHaveLength(BREAK_CASES.length);
    expect(t.log.built).toHaveLength(1 + BREAK_CASES.length); // the shared buyer plus one per case
  });
});
