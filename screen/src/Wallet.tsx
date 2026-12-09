import type { AgentEvent } from "agent/events";
import type { Balances } from "./useAgent";

const fmt = (n: number) => n.toLocaleString("en-US");

/** Spent and left for the current run, from its `paid` events and, once it lands, its `answer`. */
export function budgetOf(events: AgentEvent[]): { spentSat: number; totalSat?: number } {
  let spentSat = 0;
  for (const e of events) {
    if (e.type === "paid") spentSat += e.amountSat + e.feeSat;
    if (e.type === "answer") return { spentSat: e.spentSat, totalSat: e.spentSat + e.budgetLeftSat };
  }
  return { spentSat };
}

export function Wallet({ events, balances }: { events: AgentEvent[]; balances: Balances | null }) {
  const { spentSat, totalSat } = budgetOf(events);
  const share = totalSat ? Math.min(1, spentSat / totalSat) : 0;
  return (
    <section className="wallet" aria-labelledby="wallet-title">
      <h2 id="wallet-title">This run's budget</h2>
      <p className="spent">
        <strong>{fmt(spentSat)}</strong> sat spent
      </p>
      <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={totalSat ?? 0} aria-valuenow={spentSat} aria-label="Budget spent">
        <span style={{ inlineSize: `${share * 100}%` }} />
      </div>
      <p className="left">
        {totalSat !== undefined ? `${fmt(totalSat - spentSat)} of ${fmt(totalSat)} sat left` : "Each run gets its own budget; the total shows with the answer."}
      </p>

      <h2>alice's channel</h2>
      {balances ? (
        <dl className="balances">
          <div>
            <dt>can send</dt>
            <dd>{fmt(balances.localSat)} sat</dd>
          </div>
          <div>
            <dt>can receive</dt>
            <dd>{fmt(balances.remoteSat)} sat</dd>
          </div>
        </dl>
      ) : (
        <p className="left">Balances are not available: the agent server reads them with alice's read-only macaroon.</p>
      )}
    </section>
  );
}
