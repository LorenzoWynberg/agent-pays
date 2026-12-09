// alice's channel balances for the screen, read with her read-only macaroon
// through LND's REST `GET /v1/balance/channels`. The macaroon stays on the
// server: the browser only ever sees these numbers.

import type { FetchLike } from "./lnd.js";

export type Balances = {
  node: "alice";
  /** What alice can still send: her side of her channels. */
  localSat: number;
  /** What alice can receive: the far side of her channels. */
  remoteSat: number;
};

type Amount = { sat?: string } | undefined;
const sat = (a: Amount): number => Number(a?.sat ?? 0);

export async function aliceBalances(baseUrl: string, macaroonHex: string, fetch: FetchLike): Promise<Balances> {
  const res = await fetch(baseUrl + "/v1/balance/channels", { headers: { "Grpc-Metadata-macaroon": macaroonHex } });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET /v1/balance/channels: ${res.status} ${text}`);
  const d = JSON.parse(text) as { local_balance?: Amount; remote_balance?: Amount };
  return { node: "alice", localSat: sat(d.local_balance), remoteSat: sat(d.remote_balance) };
}
