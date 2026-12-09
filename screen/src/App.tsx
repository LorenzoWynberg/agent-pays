import type { AgentEvent } from "agent/events";
import { type FormEvent, useMemo, useState } from "react";
import { BreakPanel } from "./BreakPanel";
import { RoutePanel } from "./RoutePanel";
import { Timeline } from "./Timeline";
import { useAgent } from "./useAgent";
import { Wallet } from "./Wallet";

const FIRST_QUESTION = "What's the BTC price and the block height?";

/** The last payment of the run, how many there were, and whether the last try found no route. */
function routeOf(events: AgentEvent[]) {
  let route;
  let paidCount = 0;
  let blocked = false;
  for (const e of events) {
    if (e.type === "paid") {
      route = e.route;
      paidCount++;
      blocked = false;
    }
    if (e.type === "refused") blocked = e.reason === "no_route";
  }
  return { route, paidCount, blocked };
}

export function App() {
  const { events, connected, running, balances, error, start } = useAgent();
  const [question, setQuestion] = useState(FIRST_QUESTION);
  const route = useMemo(() => routeOf(events), [events]);

  const ask = (e: FormEvent) => {
    e.preventDefault();
    if (question.trim()) start({ kind: "ask", question: question.trim() });
  };

  return (
    <div className="app">
      <header className="top">
        <h1>
          agent
          <svg className="bolt" viewBox="0 0 12 20" aria-hidden="true">
            <path d="M7.5 0 0 11.5h4.6L3.4 20 12 7.8H7.2L7.5 0Z" />
          </svg>
          pays
        </h1>
        <p className="tagline">An AI agent buying data with sats over Lightning (L402), on a local regtest network.</p>
        <p className={`conn ${connected ? "on" : "off"}`} role="status">
          {connected ? "agent connected" : "agent server not reachable: run make demo"}
        </p>
      </header>

      <form className="ask" onSubmit={ask}>
        <label htmlFor="q">Ask the agent</label>
        <input id="q" value={question} onChange={(e) => setQuestion(e.target.value)} autoComplete="off" />
        <button type="submit" disabled={running || !connected}>
          {running ? "Working…" : "Ask"}
        </button>
      </form>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}

      <RoutePanel {...route} />

      <main className="grid">
        <Timeline events={events} aliceLocalSat={balances?.localSat} running={running} />
        <aside>
          <Wallet events={events} balances={balances} />
          <BreakPanel disabled={running || !connected} onBreak={(c) => start({ kind: "break", case: c })} />
        </aside>
      </main>
    </div>
  );
}
