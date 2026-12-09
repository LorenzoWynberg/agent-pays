// Spending limits. A payment must fit two ceilings before it is sent: the
// caller's per-call `max_sats`, and what is left of the session budget. Both
// are checked against the worst case, the invoice amount plus the fee limit;
// what is recorded afterwards is the real cost, the amount plus the fee paid.

export type BudgetCheck =
  | { ok: true }
  | {
      ok: false;
      reason: "over_max_sats" | "over_budget";
      detail: { amountSat: number; feeLimitSat: number; limitSat: number };
    };

export class Budget {
  private spent = 0;

  constructor(readonly totalSat: number) {}

  get spentSat(): number {
    return this.spent;
  }

  get leftSat(): number {
    return this.totalSat - this.spent;
  }

  check(amountSat: number, feeLimitSat: number, maxSats: number): BudgetCheck {
    const worst = amountSat + feeLimitSat;
    if (worst > maxSats) {
      return { ok: false, reason: "over_max_sats", detail: { amountSat, feeLimitSat, limitSat: maxSats } };
    }
    if (worst > this.leftSat) {
      return { ok: false, reason: "over_budget", detail: { amountSat, feeLimitSat, limitSat: this.leftSat } };
    }
    return { ok: true };
  }

  record(amountSat: number, feeSat: number): void {
    this.spent += amountSat + feeSat;
  }
}
