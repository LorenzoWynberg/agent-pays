import { describe, expect, it } from "vitest";
import { Budget } from "./budget.js";

describe("Budget", () => {
  it("allows a call when amount plus fee limit fits both ceilings exactly", () => {
    expect(new Budget(110).check(100, 10, 110)).toEqual({ ok: true });
  });

  it("refuses over_max_sats on the worst case, not the price alone", () => {
    expect(new Budget(1000).check(100, 10, 105)).toEqual({
      ok: false,
      reason: "over_max_sats",
      detail: { amountSat: 100, feeLimitSat: 10, limitSat: 105 },
    });
  });

  it("refuses over_budget against what is left, and records the real cost", () => {
    const b = new Budget(700);
    b.record(100, 1);
    b.record(500, 2);
    expect(b.spentSat).toBe(603);
    expect(b.leftSat).toBe(97);
    expect(b.check(90, 10, 1000)).toMatchObject({ ok: false, reason: "over_budget", detail: { limitSat: 97 } });
    expect(b.check(87, 10, 1000)).toEqual({ ok: true });
  });
});
