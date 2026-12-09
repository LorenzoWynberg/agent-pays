import { describe, expect, it } from "vitest";
import { authorization, parseL402 } from "./l402.js";

const MAC = "AgEEbHNhdAJCAABO+/abc=";
const INV = "lnbcrt1u1p433hv6pp5fcrg";

describe("parseL402", () => {
  it("reads an L402 challenge with quoted values", () => {
    expect(parseL402(`L402 macaroon="${MAC}", invoice="${INV}"`)).toEqual({
      scheme: "L402",
      macaroon: MAC,
      invoice: INV,
    });
  });

  it("reads the legacy LSAT scheme", () => {
    expect(parseL402(`LSAT macaroon="${MAC}", invoice="${INV}"`)?.scheme).toBe("LSAT");
  });

  it("prefers L402 when Aperture sends both headers joined into one value", () => {
    // fetch joins repeated headers with ", "; Aperture sends LSAT first.
    const joined = `LSAT macaroon="old", invoice="${INV}", L402 macaroon="${MAC}", invoice="${INV}"`;
    expect(parseL402(joined)).toEqual({ scheme: "L402", macaroon: MAC, invoice: INV });
  });

  it("accepts unquoted values and any case of scheme and key", () => {
    expect(parseL402(`l402 Macaroon=${MAC}, INVOICE=${INV}`)).toEqual({ scheme: "L402", macaroon: MAC, invoice: INV });
  });

  it("skips other schemes and incomplete challenges", () => {
    expect(parseL402(`Bearer realm="x", L402 macaroon="${MAC}"`)).toBeNull();
    expect(parseL402(`Basic realm="x", L402 macaroon="${MAC}", invoice="${INV}"`)?.macaroon).toBe(MAC);
    expect(parseL402(null)).toBeNull();
    expect(parseL402("")).toBeNull();
  });
});

describe("authorization", () => {
  it("is <scheme> <macaroon>:<preimage>", () => {
    expect(authorization("L402", MAC, "ff00")).toBe(`L402 ${MAC}:ff00`);
  });
});
