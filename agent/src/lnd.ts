// A small client for the parts of LND's REST API the agent uses. Paying runs
// on alice's pay-only macaroon (DecodePayReq, SendPaymentV2, GetNodeInfo);
// the screen's balances on a second client with her read-only macaroon
// (ChannelBalance). The macaroon travels hex-encoded in `Grpc-Metadata-macaroon`.

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<Response>;

export type DecodedInvoice = {
  amountSat: number;
  paymentHash: string;
  destination: string;
  /** Unix seconds the invoice was created. */
  timestamp: number;
  /** Seconds after `timestamp` the invoice stays payable. */
  expiry: number;
};

/** alice's side and the far side of her channels, in sat. */
export type Balances = {
  /** What alice can still send. */
  localSat: number;
  /** What alice can receive. */
  remoteSat: number;
};

type PaymentHop = { pubkey: string; feeSat: number; forwardSat: number };

export type Payment =
  | {
      status: "SUCCEEDED";
      preimage: string;
      feeSat: number;
      hops: PaymentHop[];
    }
  | { status: "FAILED"; failureReason: string };

export class LndError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LndError";
  }
}

// LND's REST gateway renders int64 fields as JSON strings.
const num = (v: unknown): number => (v === undefined || v === null || v === "" ? 0 : Number(v));

export class LndClient {
  constructor(
    private readonly baseUrl: string,
    private readonly macaroonHex: string,
    private readonly fetch: FetchLike,
  ) {}

  private headers(): Record<string, string> {
    return { "Grpc-Metadata-macaroon": this.macaroonHex };
  }

  private async getJson(path: string): Promise<Record<string, unknown>> {
    const res = await this.fetch(this.baseUrl + path, { headers: this.headers() });
    const text = await res.text();
    if (!res.ok) throw new LndError(`GET ${path}: ${res.status} ${text}`, res.status);
    return JSON.parse(text) as Record<string, unknown>;
  }

  async decodePayReq(invoice: string): Promise<DecodedInvoice> {
    const d = await this.getJson(`/v1/payreq/${encodeURIComponent(invoice)}`);
    return {
      amountSat: num(d.num_satoshis),
      paymentHash: String(d.payment_hash ?? ""),
      destination: String(d.destination ?? ""),
      timestamp: num(d.timestamp),
      expiry: num(d.expiry),
    };
  }

  /** Needs a macaroon with read access (the read-only one), not the pay-only one. */
  async channelBalances(): Promise<Balances> {
    type Amount = { sat?: string } | undefined;
    const d = (await this.getJson("/v1/balance/channels")) as { local_balance?: Amount; remote_balance?: Amount };
    return { localSat: num(d.local_balance?.sat), remoteSat: num(d.remote_balance?.sat) };
  }

  /** The node's alias, or null when the graph does not know it. */
  async nodeAlias(pubkey: string): Promise<string | null> {
    try {
      const d = await this.getJson(`/v1/graph/node/${pubkey}`);
      const node = d.node as { alias?: string } | undefined;
      return node?.alias || null;
    } catch {
      return null;
    }
  }

  /**
   * Pays an invoice through SendPaymentV2. The REST gateway streams one JSON
   * object per line, `{"result": Payment}` for each update (or `{"error": …}`);
   * this reads until the payment reaches a final status.
   */
  async sendPayment(opts: {
    invoice: string;
    feeLimitSat: number;
    timeoutSeconds: number;
  }): Promise<Payment> {
    const res = await this.fetch(this.baseUrl + "/v2/router/send", {
      method: "POST",
      headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_request: opts.invoice,
        fee_limit_sat: String(opts.feeLimitSat),
        timeout_seconds: opts.timeoutSeconds,
        no_inflight_updates: true,
      }),
    });
    if (!res.ok || !res.body) {
      throw new LndError(`POST /v2/router/send: ${res.status} ${await res.text()}`, res.status);
    }
    for await (const line of readLines(res.body)) {
      const msg = JSON.parse(line) as {
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      if (msg.error) throw new LndError(`send: ${msg.error.message ?? JSON.stringify(msg.error)}`);
      const final = finalPayment(msg.result);
      if (final) return final;
    }
    throw new LndError("send: stream ended before the payment reached a final status");
  }
}

function finalPayment(p: Record<string, unknown> | undefined): Payment | null {
  if (!p) return null;
  if (p.status === "FAILED") {
    return { status: "FAILED", failureReason: String(p.failure_reason ?? "FAILURE_REASON_NONE") };
  }
  if (p.status !== "SUCCEEDED") return null;
  type RestHop = { pub_key?: string; fee?: string; amt_to_forward?: string };
  type Htlc = { status?: string; route?: { hops?: RestHop[] } };
  const htlcs = (p.htlcs as Htlc[] | undefined) ?? [];
  const settled = htlcs.find((h) => h.status === "SUCCEEDED");
  return {
    status: "SUCCEEDED",
    preimage: String(p.payment_preimage ?? ""),
    feeSat: num(p.fee_sat),
    hops: (settled?.route?.hops ?? []).map((h) => ({
      pubkey: String(h.pub_key ?? ""),
      feeSat: num(h.fee),
      forwardSat: num(h.amt_to_forward),
    })),
  };
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield line;
    }
  }
  const rest = (buf + decoder.decode()).trim();
  if (rest) yield rest;
}
