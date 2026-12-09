// Every AgentEvent becomes one card on the timeline: a title, and one plain
// English line saying what just happened, written for someone new to
// Lightning. A refusal card says what went wrong and why the agent stopped,
// with the real numbers from its detail.

import type { AgentEvent, RefusalReason } from "agent/events";
import { sat } from "./format";

/** The visual language: what kind of step this was. */
export type Tone = "reason" | "step" | "paid" | "refused" | "data" | "answer";

export type Fact = { label: string; value: string; hex?: boolean };

export type Card = { tone: Tone; title: string; line: string; facts: Fact[] };

/** What a card can know from the events before it and the node balances. */
export type CardContext = {
  /** The event just before this one in the run. */
  prev?: AgentEvent;
  /** The amount of the last invoice decoded in this run. */
  invoiceSat?: number;
  /** alice's spendable outbound balance, when known. */
  aliceLocalSat?: number;
  /** The clock, for "payable for the next …". */
  now?: number;
};

const short = (hex: string, keep = 10) => (hex.length > keep * 2 + 1 ? `${hex.slice(0, keep)}…${hex.slice(-keep)}` : hex);
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};
const duration = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  if (s < 120) return `${s} s`;
  if (s < 2 * 3600) return `${Math.round(s / 60)} min`;
  if (s < 2 * 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
};

type Detail = Record<string, unknown>;
const num = (d: Detail, k: string): number | undefined => (typeof d[k] === "number" ? (d[k] as number) : undefined);
const str = (d: Detail, k: string): string | undefined => (typeof d[k] === "string" ? (d[k] as string) : undefined);

type RefusalCopy = (d: Detail, ctx: CardContext) => { title: string; line: string; facts?: Fact[] };

const priceAndFee = (d: Detail) => `${sat(num(d, "amountSat") ?? 0)} plus up to ${sat(num(d, "feeLimitSat") ?? 0)} in routing fees`;

export const REFUSALS: Record<RefusalReason, RefusalCopy> = {
  not_l402: (d) => ({
    title: "Not an L402 paywall",
    line: "The seller asked for payment but sent no Lightning invoice the agent could read, so there was nothing it could safely pay.",
    facts: str(d, "error") ? [{ label: "Why", value: str(d, "error")! }] : [],
  }),
  invoice_expired: (d) => {
    const left = num(d, "secondsLeft") ?? 0;
    const margin = num(d, "marginSeconds");
    return {
      title: "Invoice would expire",
      line:
        margin !== undefined
          ? `The invoice stays payable for ${duration(left)}, but the agent demands at least ${duration(margin)} of time-to-expiry before it pays, so it stopped.`
          : `The invoice stays payable for only ${duration(left)}, too little to pay it safely, so the agent stopped.`,
      facts: str(d, "expiresAt") ? [{ label: "Expires", value: new Date(str(d, "expiresAt")!).toLocaleString() }] : [],
    };
  },
  amountless_invoice: () => ({
    title: "Invoice has no amount",
    line: "The invoice leaves the amount open for the payer to fill in. The agent will not pay a price the seller did not name.",
  }),
  over_max_sats: (d) => ({
    title: "Over this call's limit",
    line: `The invoice asks ${priceAndFee(d)}, and this call may spend at most ${sat(num(d, "limitSat") ?? 0)}, so the agent did not pay.`,
  }),
  over_budget: (d) => ({
    title: "Over budget",
    line: `The invoice asks ${priceAndFee(d)}, and only ${sat(num(d, "limitSat") ?? 0)} of the budget is left, so the agent did not pay.`,
  }),
  no_route: (d, ctx) => ({
    title: "No route can carry it",
    line:
      ctx.invoiceSat !== undefined && ctx.aliceLocalSat !== undefined && ctx.invoiceSat > ctx.aliceLocalSat
        ? `The invoice asks ${sat(ctx.invoiceSat)}, and alice's side of the channel holds ${sat(ctx.aliceLocalSat)}, less a channel reserve of about 2,000 sat she cannot spend. No path can carry that much, so nothing was paid.`
        : "No path through the network could carry this payment, so nothing was paid.",
    facts: str(d, "failureReason") ? [{ label: "LND says", value: str(d, "failureReason")!, hex: true }] : [],
  }),
  payment_failed: (d) => ({
    title: "Payment failed",
    line:
      d.outcomeUnknown === true
        ? "The payment broke off midway and its outcome is unknown: it may still settle, so the agent will not pay this invoice again."
        : "The Lightning payment failed before it reached the seller, so nothing was spent.",
    facts: [
      ...(str(d, "failureReason") ? [{ label: "LND says", value: str(d, "failureReason")!, hex: true }] : []),
      ...(str(d, "error") ? [{ label: "Error", value: str(d, "error")! }] : []),
    ],
  }),
  seller_rejected: (d) => ({
    title: "Paid, but refused",
    line: `The agent paid, yet the seller still answered ${num(d, "status") ?? "with an error"}. The preimage proves the payment, so it will not pay again.`,
    facts: str(d, "preimage") ? [{ label: "Preimage", value: short(str(d, "preimage")!), hex: true }] : [],
  }),
  rate_limited: (d) => {
    const retry = Number(str(d, "retryAfter") ?? NaN);
    return {
      title: "Rate limited",
      line: `Aperture is limiting unpaid requests from this machine (HTTP 429)${Number.isFinite(retry) ? `; it asks to wait ${duration(retry)}` : ""}. Restart the network with make down && make up to reset it.`,
    };
  },
};

export function toCard(e: AgentEvent, ctx: CardContext = {}): Card {
  switch (e.type) {
    case "thinking":
      return { tone: "reason", title: "Thinking", line: e.text, facts: [] };
    case "request":
      return { tone: "step", title: `Calls ${pathOf(e.url)}`, line: `The agent asks the paid API for ${pathOf(e.url)}.`, facts: [] };
    case "challenge":
      return {
        tone: "step",
        title: "402 Payment Required",
        line: "The seller answered 402 Payment Required and attached a Lightning invoice, plus a macaroon that becomes the access token once paid.",
        facts: [{ label: "Invoice", value: short(e.invoice, 14), hex: true }],
      };
    case "invoice":
      return {
        tone: "step",
        title: `Invoice for ${sat(e.amountSat)}`,
        line: `alice's node decoded the invoice: ${sat(e.amountSat)} to the seller's node, payable for the next ${duration((Date.parse(e.expiresAt) - (ctx.now ?? Date.now())) / 1000)}.`,
        facts: [
          { label: "Payment hash", value: short(e.paymentHash), hex: true },
          { label: "Pays to", value: short(e.destination), hex: true },
        ],
      };
    case "paying":
      return {
        tone: "paid",
        title: "Paying",
        line: `The price fits the limits, so alice sends ${sat(e.amountSat)} and allows up to ${sat(e.feeLimitSat)} for routing fees.`,
        facts: [],
      };
    case "paid": {
      const routers = e.route.slice(0, -1).filter((h) => h.feeSat > 0);
      const via = e.route.slice(0, -1).map((h) => h.alias);
      const fees = routers.map((h) => `${h.alias} kept ${sat(h.feeSat)}`).join(", ");
      return {
        tone: "paid",
        title: `Paid ${sat(e.amountSat)}`,
        line: `The payment hopped ${via.length ? `through ${via.join(", ")} ` : ""}to the seller${fees ? `; ${fees} as a routing fee` : ""}. The seller released the preimage: the receipt.`,
        facts: [
          { label: "Preimage", value: short(e.preimage), hex: true },
          { label: "Total cost", value: sat(e.amountSat + e.feeSat) },
        ],
      };
    }
    case "retry":
      return {
        tone: "step",
        title: "Retries with proof",
        line: "The agent calls again, now sending the macaroon with the preimage as proof that it paid.",
        facts: [],
      };
    case "data": {
      const fromCache = ctx.prev?.type === "request";
      const ok = e.status < 400;
      return {
        tone: "data",
        title: ok ? `Data, HTTP ${e.status}` : `HTTP ${e.status}`,
        line: fromCache
          ? `The agent already held a paid token for this API, so the seller answered ${e.status} with no new payment.`
          : `The seller checked the proof of payment and answered ${e.status} with the data.`,
        facts: [{ label: "Body", value: preview(e.body) }],
      };
    }
    case "refused": {
      const copy = REFUSALS[e.reason]((e.detail ?? {}) as Detail, ctx);
      return { tone: "refused", title: copy.title, line: copy.line, facts: copy.facts ?? [] };
    }
    case "answer":
      return {
        tone: "answer",
        title: "Answer",
        line: e.text,
        facts: [
          { label: "Spent", value: sat(e.spentSat) },
          { label: "Budget left", value: sat(e.budgetLeftSat) },
        ],
      };
  }
}

function preview(body: unknown): string {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

/** Each event's card, with the context the events before it give. */
export function toCards(events: AgentEvent[], aliceLocalSat?: number): Card[] {
  let invoiceSat: number | undefined;
  return events.map((e, i) => {
    if (e.type === "invoice") invoiceSat = e.amountSat;
    return toCard(e, { prev: events[i - 1], invoiceSat, aliceLocalSat });
  });
}
