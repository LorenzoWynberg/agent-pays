import { describe, expect, it } from "vitest";
import { parseL402 } from "./l402.js";

const MAC = "AgEEbHNhdAJCAABO+/abc=";
const INV = "lnbcrt1u1p433hv6pp5fcrg";

describe("parseL402", () => {
  it.each(["L402", "LSAT"] as const)("reads a %s challenge with quoted values", (scheme) => {
    expect(parseL402(`${scheme} macaroon="${MAC}", invoice="${INV}"`)).toEqual({ scheme, macaroon: MAC, invoice: INV });
  });

  it("prefers L402 when Aperture sends both headers joined into one value", () => {
    // fetch joins repeated headers with ", "; Aperture sends LSAT first.
    const joined = `LSAT macaroon="old", invoice="${INV}", L402 macaroon="${MAC}", invoice="${INV}"`;
    expect(parseL402(joined)).toEqual({ scheme: "L402", macaroon: MAC, invoice: INV });
  });
});
