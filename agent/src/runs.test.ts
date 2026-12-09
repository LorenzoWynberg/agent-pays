import { describe, expect, it } from "vitest";
import { Budget } from "./budget.js";
import type { BuyResult } from "./buyer.js";
import type { AgentEvent, Emit } from "./events.js";
import { BREAK_CASES } from "./break.js";
import { createRuns, type BuyerLike, type RunsDeps } from "./runs.js";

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
  it("gives each question a fresh budget, the model path included, from one shared buyer", async () => {
    const budgets: Budget[] = [];
    const t = setup({
      llm: async (_q, o) => {
        budgets.push(o.budget);
        await o.buy(`${APERTURE}/v1/report`, 600);
      },
    });
    await t.runs.ask("a", t.emit);
    await t.runs.ask("b", t.emit);
    expect(budgets.map((b) => [b.spentSat, b.leftSat])).toEqual([
      [501, 499],
      [0, 1000], // the second question starts full; the shared buyer's cache serves the repeat
    ]);
    expect(t.log.built).toHaveLength(1);
  });

  it("ends a run that throws with an answer, so the screen stops waiting", async () => {
    const t = setup({ llm: async () => Promise.reject(new Error("model down")) });
    await expect(t.runs.ask("a", t.emit)).rejects.toThrow("model down");
    expect(t.answers()).toEqual([{ type: "answer", text: "Run failed: model down", spentSat: 0, budgetLeftSat: 1000 }]);
  });
});

describe("breakIt", () => {
  it("tiny_budget: the 500 sat report against 50 sat is over_budget, nothing spent", async () => {
    const t = setup();
    await t.runs.breakIt("tiny_budget", t.emit);
    expect(t.events.find((e) => e.type === "refused")).toMatchObject({
      reason: "over_budget",
      detail: { amountSat: 500, limitSat: 50 },
    });
    expect(t.answers()[0]).toMatchObject({ spentSat: 0, budgetLeftSat: 50 });
  });

  it("each case says what it does, buys through a fresh buyer with no token cache, and ends with an answer", async () => {
    const t = setup();
    for (const c of BREAK_CASES) await t.runs.breakIt(c, t.emit);
    expect(t.events.filter((e) => e.type === "thinking")).toHaveLength(BREAK_CASES.length);
    expect(t.answers()).toHaveLength(BREAK_CASES.length);
    expect(t.log.built).toHaveLength(1 + BREAK_CASES.length); // the shared buyer plus one per case
    expect(t.log.built.map((b) => b.expiryMarginMs)).toEqual([undefined, undefined, 365 * 24 * 3600 * 1000, undefined]);
    expect(t.events.filter((e) => e.type === "request").map((e) => new URL((e as { url: string }).url).pathname)).toEqual([
      "/v1/report",
      "/v1/snapshot",
      "/v1/bulk",
    ]);
  });
});
