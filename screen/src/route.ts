// The route panel's numbers. LND reports a route as the hops after the payer;
// each hop forwards `forwardSat` onward (the last hop: what it receives) and
// keeps `feeSat` for doing so. So the amount on the channel INTO a hop is
// what it forwards plus what it keeps, and the payer's first leg carries the
// whole cost.

import type { Hop } from "agent/events";

export type Station = { alias: string; role: "payer" | "router" | "payee"; feeSat: number };
export type Leg = { from: string; to: string; sat: number };
export type RouteDrawing = { stations: Station[]; legs: Leg[]; totalSat: number; feeSat: number };

export const PAYER = "alice";

/** The demo network before any payment: alice pays carol through bob. */
export const DEMO_ROUTE: Hop[] = [
  { alias: "bob", pubkey: "", feeSat: 0, forwardSat: 0 },
  { alias: "carol", pubkey: "", feeSat: 0, forwardSat: 0 },
];

export function drawRoute(route: Hop[], payer = PAYER): RouteDrawing {
  const stations: Station[] = [
    { alias: payer, role: "payer", feeSat: 0 },
    ...route.map((h, i): Station => ({ alias: h.alias, role: i === route.length - 1 ? "payee" : "router", feeSat: h.feeSat })),
  ];
  const legs = route.map((h, i): Leg => ({ from: stations[i]!.alias, to: h.alias, sat: h.forwardSat + h.feeSat }));
  const feeSat = route.reduce((s, h) => s + h.feeSat, 0);
  return { stations, legs, totalSat: legs[0]?.sat ?? 0, feeSat };
}
