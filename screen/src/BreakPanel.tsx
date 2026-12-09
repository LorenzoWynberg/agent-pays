import type { BreakCase } from "agent/break";

export const BREAK_BUTTONS: Record<BreakCase, { label: string; what: string }> = {
  tiny_budget: { label: "Shrink the budget", what: "A 50 sat budget against the 500 sat report." },
  strict_expiry: { label: "Demand a long expiry", what: "The agent wants a year before the invoice expires." },
  over_liquidity: { label: "Buy too big", what: "A 250,000 sat API through a channel of about 200,000." },
};

const CASES = Object.keys(BREAK_BUTTONS) as BreakCase[];

export function BreakPanel({ disabled, onBreak }: { disabled: boolean; onBreak: (c: BreakCase) => void }) {
  return (
    <section className="break" aria-labelledby="break-title">
      <h2 id="break-title">Break it</h2>
      <p className="left">Each is a real purchase the agent must refuse. Nothing gets paid.</p>
      <ul>
        {CASES.map((c) => (
          <li key={c}>
            <button type="button" disabled={disabled} onClick={() => onBreak(c)}>
              <span className="b-label">{BREAK_BUTTONS[c].label}</span>
              <span className="b-what">{BREAK_BUTTONS[c].what}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
