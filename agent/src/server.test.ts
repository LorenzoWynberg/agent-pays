import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { Emit } from "./events.js";
import type { BreakCase } from "./break.js";
import { createEventServer, type Handlers } from "./server.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function serve(over: Partial<Handlers> = {}) {
  const calls = { breaks: [] as BreakCase[] };
  let release = () => {};
  const server = createEventServer({
    ask: async () => {},
    breakIt: async (c: BreakCase, emit: Emit) => {
      calls.breaks.push(c);
      emit({ type: "thinking", text: c });
      await new Promise<void>((r) => (release = r));
    },
    balances: async () => ({ node: "alice", localSat: 195_000, remoteSat: 5_000 }),
    ...over,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    release();
    server.closeAllConnections();
    return new Promise((r) => server.close(() => r()));
  };
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
  return { base, post, calls, release: () => release() };
}

describe("POST /break", () => {
  it("starts the named case and broadcasts its events", async () => {
    const s = await serve();
    const events = await fetch(s.base + "/events");
    const reader = events.body!.getReader();
    await reader.read(); // ": connected"
    const res = await s.post("/break", { case: "tiny_budget" });
    expect(res.status).toBe(202);
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toBe('data: {"type":"thinking","text":"tiny_budget"}\n\n');
    expect(s.calls.breaks).toEqual(["tiny_budget"]);
    await reader.cancel();
  });

  it("refuses an unknown case and a body that is not JSON", async () => {
    const s = await serve();
    const unknown = await s.post("/break", { case: "drain_wallet" });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "case must be one of tiny_budget, strict_expiry, over_liquidity" });
    expect((await s.post("/break", "nope")).status).toBe(400);
    expect(s.calls.breaks).toEqual([]);
  });

  it("shares the one-run-at-a-time lock with /ask, and releases it when the run ends, even by throwing", async () => {
    let fail = false;
    const s = await serve({ ask: async () => (fail ? Promise.reject(new Error("boom")) : undefined) });
    expect((await s.post("/break", { case: "strict_expiry" })).status).toBe(202);
    expect((await s.post("/ask", { question: "price?" })).status).toBe(409);
    expect((await s.post("/break", { case: "over_liquidity" })).status).toBe(409);
    s.release();
    await new Promise((r) => setTimeout(r, 10));
    fail = true;
    expect((await s.post("/ask", { question: "price?" })).status).toBe(202);
    await new Promise((r) => setTimeout(r, 10));
    expect((await s.post("/ask", { question: "again?" })).status).toBe(202);
  });
});

describe("GET /balances", () => {
  it("returns alice's balances", async () => {
    const s = await serve();
    const res = await fetch(s.base + "/balances");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ node: "alice", localSat: 195_000, remoteSat: 5_000 });
  });

  it("answers 503 with the reason when they cannot be read", async () => {
    const s = await serve({ balances: async () => Promise.reject(new Error("ALICE_READONLY_MACAROON is not set")) });
    const res = await fetch(s.base + "/balances");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "ALICE_READONLY_MACAROON is not set" });
  });
});
