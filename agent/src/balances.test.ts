import { describe, expect, it } from "vitest";
import { aliceBalances } from "./balances.js";
import type { FetchLike } from "./lnd.js";

describe("aliceBalances", () => {
  it("reads local and remote sat from LND's string-typed REST reply, sending the macaroon", async () => {
    const seen: { url?: string; mac?: string } = {};
    const fetch: FetchLike = async (url, init) => {
      seen.url = url;
      seen.mac = init?.headers?.["Grpc-Metadata-macaroon"];
      return Response.json({ local_balance: { sat: "195827", msat: "195827000" }, remote_balance: { sat: "703" } });
    };
    expect(await aliceBalances("https://alice:8080", "0201ab", fetch)).toEqual({
      node: "alice",
      localSat: 195_827,
      remoteSat: 703,
    });
    expect(seen).toEqual({ url: "https://alice:8080/v1/balance/channels", mac: "0201ab" });
  });

  it("throws on an LND error", async () => {
    const fetch: FetchLike = async () => new Response("permission denied", { status: 403 });
    await expect(aliceBalances("https://alice:8080", "00", fetch)).rejects.toThrow(/403 permission denied/);
  });
});
