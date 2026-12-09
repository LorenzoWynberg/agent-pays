// The AgentEvent union is the seam the screen (#5) builds on: it draws
// `paid.route` as the payment path and picks a card from `refused.reason`.
// Keep these shapes stable; import them from this module only.

export type Hop = {
  alias: string;
  pubkey: string;
  feeSat: number;
  forwardSat: number;
};

export const REFUSAL_REASONS = [
  "not_l402",
  "invoice_expired",
  "amountless_invoice",
  "over_max_sats",
  "over_budget",
  "no_route",
  "payment_failed",
  "seller_rejected",
  "rate_limited",
] as const;

export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export type AgentEvent =
  | { type: "thinking"; text: string }
  | { type: "request"; url: string }
  | { type: "challenge"; url: string; invoice: string }
  | {
      type: "invoice";
      amountSat: number;
      paymentHash: string;
      expiresAt: string;
      destination: string;
    }
  | { type: "paying"; amountSat: number; feeLimitSat: number }
  | {
      type: "paid";
      amountSat: number;
      feeSat: number;
      preimage: string;
      route: Hop[];
    }
  | { type: "retry"; url: string }
  | { type: "data"; status: number; body: unknown }
  | { type: "refused"; reason: RefusalReason; detail?: unknown }
  | { type: "answer"; text: string; spentSat: number; budgetLeftSat: number };

export type Emit = (event: AgentEvent) => void;
