import { describe, expect, it } from "vitest";
import { Budget } from "./budget.js";
import { Buyer } from "./buyer.js";
import type { AgentEvent } from "./events.js";
import type { DecodedInvoice, FetchLike, LndClient, Payment } from "./lnd.js";

const URL = "http://aperture:8081/v1/snapshot";
const NOW = Date.UTC(2026, 11, 9, 4, 0, 0);
const BOB = "02b0b";
const CAROL = "02ca401";
const CHALLENGE = 'LSAT macaroon="mac", invoice="lnbcrt1", L402 macaroon="mac", invoice="lnbcrt1"';

type Seller = (auth: string | undefined) => Response;
const payWall: Seller = (auth) =>
  auth === "L402 mac:pre"
    ? Response.json({ btc_usd: 64250 })
    : new Response("payment required", { status: 402, headers: { "WWW-Authenticate": CHALLENGE } });

const invoice = (over: Partial<DecodedInvoice> = {}): DecodedInvoice => ({
  amountSat: 100,
  paymentHash: "4e06",
  destination: CAROL,
  timestamp: NOW / 1000 - 60,
  expiry: 3600,
  ...over,
});

const paid: Payment = {
  status: "SUCCEEDED",
  preimage: "pre",
  feeSat: 1,
  hops: [
    { pubkey: BOB, feeSat: 1, forwardSat: 100 },
    { pubkey: CAROL, feeSat: 0, forwardSat: 100 },
  ],
};

function setup(
  o: { seller?: Seller; invoice?: DecodedInvoice; pay?: () => Promise<Payment>; budget?: number; expiryMarginMs?: number } = {},
) {
  const events: AgentEvent[] = [];
  const counts = { seller: 0, pay: 0 };
  const seller = o.seller ?? payWall;
  const fetch: FetchLike = async (_url, init) => {
    counts.seller++;
    return seller(init?.headers?.Authorization);
  };
  const lnd: Pick<LndClient, "decodePayReq" | "sendPayment" | "nodeAlias"> = {
    decodePayReq: async () => o.invoice ?? invoice(),
    sendPayment: async () => {
      counts.pay++;
      return (o.pay ?? (async () => paid))();
    },
    nodeAlias: async (pk) => ({ [BOB]: "bob", [CAROL]: "carol" })[pk] ?? null,
  };
  const budget = new Budget(o.budget ?? 1000);
  const buyer = new Buyer({
    lnd,
    fetch,
    budget,
    emit: (e) => events.push(e),
    feeLimitSat: 10,
    paymentTimeoutSeconds: 30,
    expiryMarginMs: o.expiryMarginMs,
    now: () => NOW,
  });
  return { buyer, events, counts, budget, types: () => events.map((e) => e.type) };
}

describe("Buyer.buy: paying", () => {
  it("walks the whole L402 flow and reports the route through bob", async () => {
    const t = setup();
    const result = await t.buyer.buy(URL, 200);
    expect(result).toEqual({ ok: true, status: 200, body: { btc_usd: 64250 }, paidSat: 100, feeSat: 1, cached: false });
    expect(t.types()).toEqual(["request", "challenge", "invoice", "paying", "paid", "retry", "data"]);
    expect(t.events).toContainEqual({ type: "challenge", url: URL, invoice: "lnbcrt1" });
    expect(t.events).toContainEqual({ type: "paying", amountSat: 100, feeLimitSat: 10 });
    expect(t.events).toContainEqual({
      type: "paid",
      amountSat: 100,
      feeSat: 1,
      preimage: "pre",
      route: [
        { alias: "bob", pubkey: BOB, feeSat: 1, forwardSat: 100 },
        { alias: "carol", pubkey: CAROL, feeSat: 0, forwardSat: 100 },
      ],
    });
    expect(t.budget.spentSat).toBe(101);
  });

  it("serves a repeat call from the token cache without paying again", async () => {
    const t = setup();
    await t.buyer.buy(URL, 200);
    t.events.length = 0;
    const again = await t.buyer.buy(URL, 200);
    expect(again).toMatchObject({ ok: true, status: 200, paidSat: 0, cached: true });
    expect(t.types()).toEqual(["request", "data"]);
    expect(t.counts.pay).toBe(1);
    expect(t.budget.spentSat).toBe(101);
  });

  it("spends from a per-call budget when given, keeping one token cache", async () => {
    const t = setup();
    const first = new Budget(1000);
    await t.buyer.buy(URL, 200, first);
    expect(first.spentSat).toBe(101);
    expect(t.budget.spentSat).toBe(0);

    const second = new Budget(1000);
    expect(await t.buyer.buy(URL, 200, second)).toMatchObject({ ok: true, cached: true });
    expect(second.spentSat).toBe(0);
    expect(t.counts.pay).toBe(1);
  });
});

describe("Buyer.buy: refusals", () => {
  const refusedWith = async (t: ReturnType<typeof setup>, maxSats = 200) => {
    const r = await t.buyer.buy(URL, maxSats);
    expect(r.ok).toBe(false);
    const last = t.events.at(-1)!;
    expect(last.type).toBe("refused");
    return { result: r, event: last as Extract<AgentEvent, { type: "refused" }> };
  };

  it("not_l402: a 402 without an L402 or LSAT challenge", async () => {
    const t = setup({ seller: () => new Response("", { status: 402, headers: { "WWW-Authenticate": 'Bearer realm="x"' } }) });
    expect((await refusedWith(t)).event.reason).toBe("not_l402");
    expect(t.counts.pay).toBe(0);
  });

  it("rate_limited: Aperture answers the unauthenticated request with 429", async () => {
    const t = setup({
      seller: () => new Response("rate limit exceeded", { status: 429, headers: { "Retry-After": "300" } }),
    });
    expect((await refusedWith(t)).event).toEqual({
      type: "refused",
      reason: "rate_limited",
      detail: { status: 429, retryAfter: "300" },
    });
    expect(t.counts).toEqual({ seller: 1, pay: 0 });
  });

  it("amountless_invoice: an invoice for zero sats", async () => {
    const t = setup({ invoice: invoice({ amountSat: 0 }) });
    expect((await refusedWith(t)).event.reason).toBe("amountless_invoice");
    expect(t.counts.pay).toBe(0);
  });

  it("invoice_expired: under 30 seconds left, while 30 seconds is enough", async () => {
    const late = setup({ invoice: invoice({ timestamp: NOW / 1000 - 3571, expiry: 3600 }) }); // 29 s left
    expect((await refusedWith(late)).event.reason).toBe("invoice_expired");
    expect(late.counts.pay).toBe(0);
    const edge = setup({ invoice: invoice({ timestamp: NOW / 1000 - 3570, expiry: 3600 }) }); // 30 s left
    expect((await edge.buyer.buy(URL, 200)).ok).toBe(true);
  });

  it("invoice_expired: a margin longer than the invoice's whole lifetime refuses a fresh invoice", async () => {
    const t = setup({ invoice: invoice({ timestamp: NOW / 1000, expiry: 3600 }), expiryMarginMs: 3601_000 });
    expect((await refusedWith(t)).event).toEqual({
      type: "refused",
      reason: "invoice_expired",
      detail: { expiresAt: new Date(NOW + 3600_000).toISOString(), secondsLeft: 3600, marginSeconds: 3601 },
    });
    expect(t.counts.pay).toBe(0);
  });

  it("over_max_sats: price plus fee limit above the call's ceiling", async () => {
    const t = setup();
    const { event } = await refusedWith(t, 109);
    expect(event).toEqual({
      type: "refused",
      reason: "over_max_sats",
      detail: { amountSat: 100, feeLimitSat: 10, limitSat: 109 },
    });
    expect(t.counts.pay).toBe(0);
  });

  it("over_budget: price plus fee limit above what the session has left", async () => {
    const t = setup({ budget: 105 });
    expect((await refusedWith(t)).event.reason).toBe("over_budget");
    expect(t.counts.pay).toBe(0);
  });

  it("no_route: LND finds no path", async () => {
    const t = setup({ pay: async () => ({ status: "FAILED", failureReason: "FAILURE_REASON_NO_ROUTE" }) });
    expect((await refusedWith(t)).event).toEqual({
      type: "refused",
      reason: "no_route",
      detail: { failureReason: "FAILURE_REASON_NO_ROUTE" },
    });
    expect(t.budget.spentSat).toBe(0);
  });

  it("no_route: alice's own outbound liquidity is short (INSUFFICIENT_BALANCE), the LND reason kept", async () => {
    const t = setup({ pay: async () => ({ status: "FAILED", failureReason: "FAILURE_REASON_INSUFFICIENT_BALANCE" }) });
    expect((await refusedWith(t)).event).toEqual({
      type: "refused",
      reason: "no_route",
      detail: { failureReason: "FAILURE_REASON_INSUFFICIENT_BALANCE" },
    });
    expect(t.budget.spentSat).toBe(0);
  });

  it("payment_failed: any other failure, and a broken stream marked outcome unknown", async () => {
    const failed = setup({ pay: async () => ({ status: "FAILED", failureReason: "FAILURE_REASON_TIMEOUT" }) });
    expect((await refusedWith(failed)).event.reason).toBe("payment_failed");
    const broken = setup({ pay: async () => Promise.reject(new Error("stream ended")) });
    expect((await refusedWith(broken)).event).toMatchObject({
      reason: "payment_failed",
      detail: { outcomeUnknown: true },
    });
    expect(broken.budget.spentSat).toBe(0);
  });

  it("seller_rejected: still refused after paying, reports the preimage and never pays again", async () => {
    const t = setup({ seller: (auth) => (auth ? new Response("no", { status: 402 }) : payWall(undefined)) });
    const { event } = await refusedWith(t);
    expect(event).toEqual({
      type: "refused",
      reason: "seller_rejected",
      detail: { status: 402, preimage: "pre", cached: false },
    });
    expect(t.budget.spentSat).toBe(101); // the payment went through

    const again = await refusedWith(t);
    expect(again.event.reason).toBe("seller_rejected");
    expect(t.counts.pay).toBe(1);
  });
});
