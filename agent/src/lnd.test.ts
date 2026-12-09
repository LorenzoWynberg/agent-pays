import { describe, expect, it } from "vitest";
import { LndClient, LndError, type FetchLike } from "./lnd.js";

const BOB = "027e9c8eed128beb937c638f18168d844c5dc36ac7e61703cfe8cccaaab5c19bea";
const CAROL = "02fede132b4be34afa561528bf9bc4aab9ea0d7353a6a444ee7143ea5136bedb00";

/** A response whose body arrives in the given chunks, as LND's REST gateway streams it. */
function streamed(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(enc.encode(chunk));
      c.close();
    },
  });
  return new Response(body, { status });
}

type Call = { url: string; init?: Parameters<FetchLike>[1] };
function client(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return respond({ url, init });
  };
  return { lnd: new LndClient("https://alice:8080", "0201abcd", fetch), calls };
}

const succeeded = {
  status: "SUCCEEDED",
  fee_sat: "1",
  value_sat: "100",
  payment_preimage: "56db7e65",
  failure_reason: "FAILURE_REASON_NONE",
  htlcs: [
    {
      status: "SUCCEEDED",
      route: {
        hops: [
          { pub_key: BOB, fee: "1", amt_to_forward: "100", chan_capacity: "200000" },
          { pub_key: CAROL, fee: "0", amt_to_forward: "100" },
        ],
      },
    },
  ],
};

describe("LndClient.sendPayment", () => {
  it("posts the invoice with the macaroon header and reads a single final line", async () => {
    const { lnd, calls } = client(() => streamed([JSON.stringify({ result: succeeded }) + "\n"]));
    const p = await lnd.sendPayment({ invoice: "lnbcrt1", feeLimitSat: 10, timeoutSeconds: 30 });
    expect(p).toEqual({
      status: "SUCCEEDED",
      preimage: "56db7e65",
      feeSat: 1,
      valueSat: 100,
      hops: [
        { pubkey: BOB, feeSat: 1, forwardSat: 100 },
        { pubkey: CAROL, feeSat: 0, forwardSat: 100 },
      ],
    });
    expect(calls[0]!.url).toBe("https://alice:8080/v2/router/send");
    expect(calls[0]!.init?.headers?.["Grpc-Metadata-macaroon"]).toBe("0201abcd");
    expect(JSON.parse(calls[0]!.init!.body!)).toMatchObject({
      payment_request: "lnbcrt1",
      fee_limit_sat: "10",
      timeout_seconds: 30,
    });
  });

  it("reads past in-flight updates, across lines split between chunks, to the final status", async () => {
    const lines = [
      JSON.stringify({ result: { status: "IN_FLIGHT", htlcs: [] } }),
      JSON.stringify({ result: succeeded }),
    ].join("\n");
    const mid = lines.length - 40;
    const { lnd } = client(() => streamed([lines.slice(0, mid), lines.slice(mid)])); // no trailing newline
    expect((await lnd.sendPayment({ invoice: "x", feeLimitSat: 1, timeoutSeconds: 1 })).status).toBe("SUCCEEDED");
  });

  it("returns FAILED with LND's failure reason", async () => {
    const failed = { result: { status: "FAILED", failure_reason: "FAILURE_REASON_NO_ROUTE", htlcs: [] } };
    const { lnd } = client(() =>
      streamed([JSON.stringify({ result: { status: "IN_FLIGHT" } }) + "\n", JSON.stringify(failed) + "\n"]),
    );
    expect(await lnd.sendPayment({ invoice: "x", feeLimitSat: 1, timeoutSeconds: 1 })).toEqual({
      status: "FAILED",
      failureReason: "FAILURE_REASON_NO_ROUTE",
    });
  });

  it("throws on a streamed error, an HTTP error, and a stream with no final status", async () => {
    const send = (r: Response) => client(() => r).lnd.sendPayment({ invoice: "x", feeLimitSat: 1, timeoutSeconds: 1 });
    await expect(send(streamed([JSON.stringify({ error: { code: 2, message: "invoice is already paid" } })]))).rejects.toThrow(
      /already paid/,
    );
    await expect(send(new Response("permission denied", { status: 403 }))).rejects.toBeInstanceOf(LndError);
    await expect(send(streamed([JSON.stringify({ result: { status: "IN_FLIGHT" } }) + "\n"]))).rejects.toThrow(/final status/);
  });
});

describe("LndClient.decodePayReq and nodeAlias", () => {
  it("turns LND's string int64 fields into numbers", async () => {
    const { lnd, calls } = client(() =>
      Response.json({
        destination: CAROL,
        payment_hash: "4e06",
        num_satoshis: "100",
        timestamp: "1765252106",
        expiry: "86400",
      }),
    );
    expect(await lnd.decodePayReq("lnbcrt1u1")).toEqual({
      amountSat: 100,
      paymentHash: "4e06",
      destination: CAROL,
      timestamp: 1765252106,
      expiry: 86400,
    });
    expect(calls[0]!.url).toBe("https://alice:8080/v1/payreq/lnbcrt1u1");
  });

  it("reads a node's alias, and returns null when the graph lookup fails", async () => {
    const ok = client(() => Response.json({ node: { alias: "bob", pub_key: BOB } }));
    expect(await ok.lnd.nodeAlias(BOB)).toBe("bob");
    const missing = client(() => new Response("{}", { status: 404 }));
    expect(await missing.lnd.nodeAlias(BOB)).toBeNull();
  });
});
