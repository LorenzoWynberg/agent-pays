import type { AgentEvent } from "agent/events";
import { useMemo } from "react";
import { toCards } from "./cards";

type Props = { events: AgentEvent[]; aliceLocalSat?: number; running: boolean };

const scrollIn = (el: HTMLLIElement | null) => el?.scrollIntoView({ block: "nearest", behavior: "smooth" });

export function Timeline({ events, aliceLocalSat, running }: Props) {
  const cards = useMemo(() => toCards(events, aliceLocalSat), [events, aliceLocalSat]);

  if (cards.length === 0) {
    return (
      <section className="timeline empty" aria-label="What the agent did">
        <p>{running ? "Starting the run…" : "Ask a question, or break something. Every step of the payment shows up here, from the 402 to the data."}</p>
      </section>
    );
  }

  return (
    <section className="timeline" aria-label="What the agent did">
      <ol aria-live="polite">
        {cards.map((c, i) => (
          <li key={i} className={`step tone-${c.tone}`} ref={i === cards.length - 1 ? scrollIn : undefined}>
            <span className="mark" aria-hidden="true">
              {i + 1}
            </span>
            <div className="step-body">
              <h3>{c.title}</h3>
              <p className="line">{c.line}</p>
              {c.facts.length > 0 ? (
                <dl>
                  {c.facts.map((f) => (
                    <div key={f.label}>
                      <dt>{f.label}</dt>
                      <dd className={f.hex ? "hex" : undefined}>{f.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          </li>
        ))}
        {running ? <li className="step tone-pending" aria-hidden="true"><span className="mark" /><div className="step-body"><p className="line">working…</p></div></li> : null}
      </ol>
    </section>
  );
}
