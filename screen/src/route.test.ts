import { describe, expect, it } from "vitest";
import { drawRoute } from "./route";

describe("drawRoute", () => {
  it("alice → bob → carol: the first leg carries price plus bob's fee, the last the price", () => {
    const d = drawRoute([
      { alias: "bob", pubkey: "02b0b", feeSat: 1, forwardSat: 100 },
      { alias: "carol", pubkey: "02ca401", feeSat: 0, forwardSat: 100 },
    ]);
    expect(d.stations).toEqual([
      { alias: "alice", role: "payer", feeSat: 0 },
      { alias: "bob", role: "router", feeSat: 1 },
      { alias: "carol", role: "payee", feeSat: 0 },
    ]);
    expect(d.legs).toEqual([
      { from: "alice", to: "bob", sat: 101 },
      { from: "bob", to: "carol", sat: 100 },
    ]);
    expect(d).toMatchObject({ totalSat: 101, feeSat: 1 });
  });

  it("each router keeps the difference between what it receives and forwards", () => {
    const d = drawRoute([
      { alias: "bob", pubkey: "b", feeSat: 3, forwardSat: 502 },
      { alias: "dave", pubkey: "d", feeSat: 2, forwardSat: 500 },
      { alias: "carol", pubkey: "c", feeSat: 0, forwardSat: 500 },
    ]);
    expect(d.legs.map((l) => l.sat)).toEqual([505, 502, 500]);
    expect(d.legs.slice(0, -1).map((l, i) => l.sat - d.legs[i + 1]!.sat)).toEqual([3, 2]);
    expect(d).toMatchObject({ totalSat: 505, feeSat: 5 });
  });

  it("a direct channel: one leg, no fee", () => {
    const d = drawRoute([{ alias: "carol", pubkey: "c", feeSat: 0, forwardSat: 100 }]);
    expect(d.legs).toEqual([{ from: "alice", to: "carol", sat: 100 }]);
    expect(d.stations.map((s) => s.role)).toEqual(["payer", "payee"]);
  });
});
