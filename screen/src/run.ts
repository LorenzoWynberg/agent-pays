// What the panels derive from the current run's events.

import type { AgentEvent, Hop } from "agent/events";

/** The last payment's route, how many payments there were, and whether the last try found no route. */
export function routeOf(events: AgentEvent[]): { route?: Hop[]; paidCount: number; blocked: boolean } {
  let route: Hop[] | undefined;
  let paidCount = 0;
  let blocked = false;
  for (const e of events) {
    if (e.type === "paid") {
      route = e.route;
      paidCount++;
      blocked = false;
    }
    if (e.type === "refused") blocked = e.reason === "no_route";
  }
  return { route, paidCount, blocked };
}

/** Spent so far from the `paid` events and, once it lands, the run's total from its `answer`. */
export function budgetOf(events: AgentEvent[]): { spentSat: number; totalSat?: number } {
  let spentSat = 0;
  for (const e of events) {
    if (e.type === "paid") spentSat += e.amountSat + e.feeSat;
    if (e.type === "answer") return { spentSat: e.spentSat, totalSat: e.spentSat + e.budgetLeftSat };
  }
  return { spentSat };
}
