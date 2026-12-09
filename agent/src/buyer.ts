// The L402 flow, one step per event:
//   GET → 402 → parse the challenge → decode the invoice → checks → pay
//   → read the route → retry with `Authorization: L402 <macaroon>:<preimage>`
//   → data.
// Every way of not paying, and every paid call the seller then refuses, is a
// `refused` event and a result the model reads.

import type { Budget } from "./budget.js";
import type { Emit, Hop, RefusalReason } from "./events.js";
import { authorization, parseL402, type L402Scheme } from "./l402.js";
import { LndError, type FetchLike, type LndClient } from "./lnd.js";

/** By default an invoice must stay payable this long after we decide to pay it. */
const DEFAULT_EXPIRY_MARGIN_MS = 30_000;

const NO_ROUTE_FAILURES = new Set(["FAILURE_REASON_NO_ROUTE", "FAILURE_REASON_INSUFFICIENT_BALANCE"]);

export type BuyResult =
  | { ok: true; status: number; body: unknown; paidSat: number; feeSat: number; cached: boolean }
  | { ok: false; reason: RefusalReason; detail?: unknown };

type Token = { scheme: L402Scheme; macaroon: string; preimage: string };

export type BuyerOptions = {
  lnd: Pick<LndClient, "decodePayReq" | "sendPayment" | "nodeAlias">;
  /** Fetch used for the seller (Aperture). */
  fetch: FetchLike;
  budget: Budget;
  emit: Emit;
  feeLimitSat: number;
  paymentTimeoutSeconds: number;
  /** How long an invoice must still be payable when we decide to pay it. */
  expiryMarginMs?: number;
  now?: () => number;
};

export class Buyer {
  /** Paid tokens per URL, so a repeat call does not pay twice. */
  private readonly tokens = new Map<string, Token>();
  private readonly now: () => number;
  private readonly expiryMarginMs: number;

  constructor(private readonly o: BuyerOptions) {
    this.now = o.now ?? Date.now;
    this.expiryMarginMs = o.expiryMarginMs ?? DEFAULT_EXPIRY_MARGIN_MS;
  }

  private refuse(reason: RefusalReason, detail?: unknown): BuyResult {
    this.o.emit({ type: "refused", reason, detail });
    return { ok: false, reason, detail };
  }

  private async get(url: string, token?: Token): Promise<{ status: number; headers: Headers; body: unknown }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = authorization(token.scheme, token.macaroon, token.preimage);
    const res = await this.o.fetch(url, { headers });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON: keep the text
    }
    return { status: res.status, headers: res.headers, body };
  }

  /**
   * Redeems a paid token: data, or `seller_rejected` with the preimage when the
   * seller still refuses (any 4xx/5xx) or cannot be reached. Never pays again.
   */
  private async redeem(url: string, token: Token, paidSat: number, feeSat: number, cached: boolean): Promise<BuyResult> {
    let res;
    try {
      res = await this.get(url, token);
    } catch (err) {
      return this.refuse("seller_rejected", { error: String(err), preimage: token.preimage, cached });
    }
    if (res.status >= 400) {
      return this.refuse("seller_rejected", { status: res.status, preimage: token.preimage, cached });
    }
    return this.data(res.status, res.body, paidSat, feeSat, cached);
  }

  private data(status: number, body: unknown, paidSat: number, feeSat: number, cached: boolean): BuyResult {
    this.o.emit({ type: "data", status, body });
    return { ok: true, status, body, paidSat, feeSat, cached };
  }

  /**
   * Buys `url`, spending from `budget` when given (one question's own budget)
   * and from the constructor's otherwise. The token cache spans both.
   */
  async buy(url: string, maxSats: number, budget: Budget = this.o.budget): Promise<BuyResult> {
    const { emit, lnd } = this.o;
    const cached = this.tokens.get(url);
    emit({ type: "request", url });

    if (cached) return this.redeem(url, cached, 0, 0, true);

    const first = await this.get(url);
    // Aperture rate-limits unauthenticated challenges per client IP: report it,
    // with the server's Retry-After, and never retry in a loop.
    if (first.status === 429) {
      return this.refuse("rate_limited", { status: 429, retryAfter: first.headers.get("retry-after") });
    }
    if (first.status !== 402) return this.data(first.status, first.body, 0, 0, false);

    const header = first.headers.get("www-authenticate");
    const challenge = parseL402(header);
    if (!challenge) return this.refuse("not_l402", { status: 402, wwwAuthenticate: header });
    emit({ type: "challenge", url, invoice: challenge.invoice });

    let inv;
    try {
      inv = await lnd.decodePayReq(challenge.invoice);
    } catch (err) {
      return this.refuse("not_l402", { error: `invoice did not decode: ${String(err)}` });
    }
    const expiresAtMs = (inv.timestamp + inv.expiry) * 1000;
    emit({
      type: "invoice",
      amountSat: inv.amountSat,
      paymentHash: inv.paymentHash,
      expiresAt: new Date(expiresAtMs).toISOString(),
      destination: inv.destination,
    });

    if (inv.amountSat <= 0) return this.refuse("amountless_invoice", { paymentHash: inv.paymentHash });
    const leftMs = expiresAtMs - this.now();
    if (leftMs < this.expiryMarginMs) {
      return this.refuse("invoice_expired", {
        expiresAt: new Date(expiresAtMs).toISOString(),
        secondsLeft: Math.floor(leftMs / 1000),
        marginSeconds: Math.ceil(this.expiryMarginMs / 1000),
      });
    }

    const feeLimitSat = this.o.feeLimitSat;
    const fits = budget.check(inv.amountSat, feeLimitSat, maxSats);
    if (!fits.ok) return this.refuse(fits.reason, fits.detail);

    emit({ type: "paying", amountSat: inv.amountSat, feeLimitSat });
    let payment;
    try {
      payment = await lnd.sendPayment({
        invoice: challenge.invoice,
        feeLimitSat,
        timeoutSeconds: this.o.paymentTimeoutSeconds,
      });
    } catch (err) {
      // An HTTP error before the stream starts means LND refused the payment.
      // Anything later (a streamed error, a broken or short stream) may have
      // left an HTLC in flight or settled: say so, so nobody pays it twice.
      const known = err instanceof LndError && err.status !== undefined;
      return this.refuse("payment_failed", { error: String(err), outcomeUnknown: !known });
    }
    if (payment.status === "FAILED") {
      // Both mean no path can carry the amount: LND reports INSUFFICIENT_BALANCE
      // when alice's own outbound liquidity is short, before any HTLC is sent.
      const reason = NO_ROUTE_FAILURES.has(payment.failureReason) ? "no_route" : "payment_failed";
      return this.refuse(reason, { failureReason: payment.failureReason });
    }

    budget.record(inv.amountSat, payment.feeSat);
    const route: Hop[] = await Promise.all(
      payment.hops.map(async (h) => ({
        alias: (await lnd.nodeAlias(h.pubkey)) ?? h.pubkey.slice(0, 12),
        pubkey: h.pubkey,
        feeSat: h.feeSat,
        forwardSat: h.forwardSat,
      })),
    );
    emit({ type: "paid", amountSat: inv.amountSat, feeSat: payment.feeSat, preimage: payment.preimage, route });

    const token: Token = { scheme: challenge.scheme, macaroon: challenge.macaroon, preimage: payment.preimage };
    this.tokens.set(url, token);

    emit({ type: "retry", url });
    return this.redeem(url, token, inv.amountSat, payment.feeSat, false);
  }
}
