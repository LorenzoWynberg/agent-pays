import { type AgentEvent, REFUSAL_REASONS } from "agent/events";
import { describe, expect, it } from "vitest";
import { REFUSALS, toCard, toCards } from "./cards";

const route = [
  { alias: "bob", pubkey: "02b0b", feeSat: 1, forwardSat: 100 },
  { alias: "carol", pubkey: "02ca401", feeSat: 0, forwardSat: 100 },
];

// One of each AgentEvent type, the way a real run emits them.
const EVENTS: Record<AgentEvent["type"], AgentEvent> = {
  thinking: { type: "thinking", text: "The snapshot has both numbers." },
  request: { type: "request", url: "http://localhost:8081/v1/snapshot" },
  challenge: { type: "challenge", url: "http://localhost:8081/v1/snapshot", invoice: "lnbcrt1u1p5abcdefghijklmnopqrstuvwxyz0123456789" },
  invoice: { type: "invoice", amountSat: 100, paymentHash: "4e06aa", expiresAt: "2026-12-09T05:00:00.000Z", destination: "02ca401" },
  paying: { type: "paying", amountSat: 100, feeLimitSat: 10 },
  paid: { type: "paid", amountSat: 100, feeSat: 1, preimage: "ab".repeat(32), route },
  retry: { type: "retry", url: "http://localhost:8081/v1/snapshot" },
  data: { type: "data", status: 200, body: { btc_usd: 64250, block_height: 912 } },
  refused: { type: "refused", reason: "over_budget", detail: { amountSat: 500, feeLimitSat: 10, limitSat: 50 } },
  answer: { type: "answer", text: "BTC is $64,250 at block 912.", spentSat: 101, budgetLeftSat: 899 },
};

describe("toCard: every AgentEvent type", () => {
  it.each(Object.values(EVENTS))("$type has a title and a one-line explainer", (e) => {
    const card = toCard(e);
    expect(card.title).not.toBe("");
    expect(card.line).not.toBe("");
    expect(card.line).not.toMatch(/\n/);
  });

  it("gives each kind of step its tone", () => {
    const tones = Object.fromEntries(Object.values(EVENTS).map((e) => [e.type, toCard(e).tone]));
    expect(tones).toEqual({
      thinking: "reason",
      request: "step",
      challenge: "step",
      invoice: "step",
      paying: "paid",
      paid: "paid",
      retry: "step",
      data: "data",
      refused: "refused",
      answer: "answer",
    });
  });

  it("invoice says how long it stays payable", () => {
    expect(toCard(EVENTS.invoice, { now: Date.parse("2026-12-08T05:00:00.000Z") }).line).toBe(
      "alice's node decoded the invoice: 100 sat to the seller's node, payable for the next 24 h.",
    );
  });

  it("challenge says 402 and that an invoice came with it", () => {
    expect(toCard(EVENTS.challenge).line).toBe(
      "The seller answered 402 Payment Required and attached a Lightning invoice, plus a macaroon that becomes the access token once paid.",
    );
  });

  it("paid names the hop through bob and his fee", () => {
    expect(toCard(EVENTS.paid).line).toMatch(/through bob to the seller; bob kept 1 sat as a routing fee/);
    expect(toCard(EVENTS.paid).facts).toContainEqual({ label: "Total cost", value: "101 sat" });
  });

  it("data straight after a request was served from the token cache", () => {
    expect(toCard(EVENTS.data, { prev: EVENTS.request }).line).toMatch(/already held a paid token/);
    expect(toCard(EVENTS.data, { prev: EVENTS.retry }).line).toMatch(/checked the proof of payment/);
  });
});

describe("refusal cards: every RefusalReason", () => {
  it("has copy for each reason the agent can give", () => {
    expect(Object.keys(REFUSALS).sort()).toEqual([...REFUSAL_REASONS].sort());
  });

  it.each(REFUSAL_REASONS)("%s renders as a refused card", (reason) => {
    const card = toCard({ type: "refused", reason });
    expect(card.tone).toBe("refused");
    expect(card.title).not.toBe("");
    expect(card.line).not.toMatch(/undefined|NaN/);
  });

  const refused = (reason: (typeof REFUSAL_REASONS)[number], detail: unknown) => toCard({ type: "refused", reason, detail });

  it("budget and limit refusals quote the real numbers", () => {
    expect(refused("over_budget", { amountSat: 500, feeLimitSat: 10, limitSat: 50 }).line).toBe(
      "The invoice asks 500 sat plus up to 10 sat in routing fees, and only 50 sat of the budget is left, so the agent did not pay.",
    );
    expect(refused("over_max_sats", { amountSat: 500, feeLimitSat: 10, limitSat: 300 }).line).toMatch(/at most 300 sat/);
  });

  it("invoice_expired says the agent demanded more time than the invoice has", () => {
    expect(refused("invoice_expired", { expiresAt: "2026-12-09T05:00:00.000Z", secondsLeft: 3599, marginSeconds: 31536000 }).line).toBe(
      "The invoice stays payable for 60 min, but the agent demands at least 365 days of time-to-expiry before it pays, so it stopped.",
    );
  });

  it("no_route compares the price with alice's outbound when both are known", () => {
    const e: AgentEvent = { type: "refused", reason: "no_route", detail: { failureReason: "FAILURE_REASON_INSUFFICIENT_BALANCE" } };
    expect(toCard(e, { invoiceSat: 250_000, aliceLocalSat: 195_827 }).line).toBe(
      "The invoice asks 250,000 sat, and alice's channel can send at most 195,827 sat. No path can carry that much, so nothing was paid.",
    );
    expect(toCard(e).facts).toEqual([{ label: "LND says", value: "FAILURE_REASON_INSUFFICIENT_BALANCE", hex: true }]);
  });

  it("payment_failed warns when the outcome is unknown", () => {
    expect(refused("payment_failed", { outcomeUnknown: true }).line).toMatch(/outcome is unknown/);
  });

  it("rate_limited gives the wait and the reset", () => {
    expect(refused("rate_limited", { status: 429, retryAfter: "300" }).line).toMatch(/wait 5 min.*make down && make up/);
  });
});

describe("toCards", () => {
  it("carries the run's invoice amount to a later no_route card", () => {
    const cards = toCards(
      [
        { ...EVENTS.invoice, amountSat: 250_000 } as AgentEvent,
        { type: "refused", reason: "no_route", detail: { failureReason: "FAILURE_REASON_NO_ROUTE" } },
      ],
      195_000,
    );
    expect(cards[1]!.line).toMatch(/asks 250,000 sat.*at most 195,000 sat/);
  });
});
