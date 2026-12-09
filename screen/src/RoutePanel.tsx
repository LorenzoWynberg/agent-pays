import type { Hop } from "agent/events";
import { DEMO_ROUTE, drawRoute } from "./route";

const W = 1000;
const Y = 96;
const PAD = 110;
const ROLE = { payer: "the agent's wallet", router: "routes the payment", payee: "the seller's node" } as const;

type Props = {
  /** The route of the last payment in this run; none yet draws the demo network. */
  route?: Hop[];
  /** Changes with every payment, restarting the animation. */
  paidCount: number;
  /** The last attempt was refused for lack of a route. */
  blocked: boolean;
};

const fmt = (n: number) => n.toLocaleString("en-US");

export function RoutePanel({ route, paidCount, blocked }: Props) {
  const paid = route !== undefined;
  const d = drawRoute(route ?? DEMO_ROUTE);
  const step = (W - 2 * PAD) / Math.max(1, d.stations.length - 1);
  const x = (i: number) => PAD + i * step;
  const last = d.stations.length - 1;
  const payee = d.stations[last]!;

  return (
    <section className="route" aria-labelledby="route-title">
      <header className="route-head">
        <h2 id="route-title">The payment path</h2>
        <p className="route-sum" aria-live="polite">
          {blocked
            ? "No path could carry the payment, so nothing left alice's wallet."
            : paid
              ? `alice paid ${fmt(d.totalSat)} sat: ${fmt(d.totalSat - d.feeSat)} sat reached ${payee.alias}, ${fmt(d.feeSat)} sat went to routing fees.`
              : "alice pays carol through bob. Each payment lights up hop by hop."}
        </p>
      </header>

      <div className="route-wire">
        <svg viewBox={`0 0 ${W} 190`} role="img" aria-label={d.stations.map((s) => s.alias).join(" to ")}>
          <g key={paidCount} className={paid ? "live" : blocked ? "blocked" : "idle"}>
            {d.legs.map((leg, i) => (
              <g key={`${leg.from}-${leg.to}`} style={{ ["--i" as string]: i }}>
                <line className="leg-base" x1={x(i)} y1={Y} x2={x(i + 1)} y2={Y} />
                <line className="leg-flow" x1={x(i)} y1={Y} x2={x(i + 1)} y2={Y} pathLength={1} />
                {paid ? (
                  <text className="leg-amt" x={(x(i) + x(i + 1)) / 2} y={Y - 18}>
                    {fmt(leg.sat)} sat
                  </text>
                ) : null}
              </g>
            ))}
            {blocked ? (
              <text className="leg-block" x={(x(0) + x(1)) / 2} y={Y + 9}>
                ✕
              </text>
            ) : null}
            {paid ? (
              <circle className="preimage" r={7} cy={Y} style={{ ["--from" as string]: `${x(last)}px`, ["--to" as string]: `${x(0)}px`, ["--n" as string]: d.legs.length }} />
            ) : null}
            {d.stations.map((s, i) => (
              <g key={s.alias} className={`station ${s.role}`} style={{ ["--i" as string]: i }}>
                <circle cx={x(i)} cy={Y} r={20} />
                <text className="alias" x={x(i)} y={Y + 52}>
                  {s.alias}
                </text>
                <text className="role" x={x(i)} y={Y + 76}>
                  {ROLE[s.role]}
                </text>
                {paid && s.role === "router" ? (
                  <text className="fee" x={x(i)} y={Y - 34}>
                    keeps {fmt(s.feeSat)} sat
                  </text>
                ) : null}
              </g>
            ))}
          </g>
        </svg>
      </div>
      <p className="route-key">
        <span className="key-flow">sats moving forward</span>
        <span className="key-preimage">preimage coming back: the receipt</span>
      </p>
    </section>
  );
}
