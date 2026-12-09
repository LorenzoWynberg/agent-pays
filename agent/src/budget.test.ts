import { expect, it } from "vitest";
import { Budget } from "./budget.js";

it("checks the worst case against both ceilings and records the real cost", () => {
  const b = new Budget(713);
  expect(b.check(100, 10, 110)).toEqual({ ok: true }); // exactly fits max_sats
  b.record(100, 1);
  b.record(500, 2);
  expect([b.spentSat, b.leftSat]).toEqual([603, 110]);
  expect(b.check(100, 10, 1000)).toEqual({ ok: true }); // exactly fits what is left
  expect(b.check(101, 10, 1000)).toMatchObject({ ok: false, reason: "over_budget", detail: { limitSat: 110 } });
});
