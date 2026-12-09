// The event server the screen talks to:
//   POST /ask {"question": "…"}  starts a run (409 while one is running)
//   POST /break {"case": "…"}    starts a break-it run, one of BREAK_CASES (409 likewise)
//   GET  /events                 Server-Sent Events, one AgentEvent per message
//   GET  /balances               alice's channel balances, read server-side
// Every connected client receives every event from the moment it connects;
// nothing is replayed, so a client opens /events before it starts a run.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AgentEvent, Emit } from "./events.js";
import { BREAK_CASES, isBreakCase, type BreakCase } from "./break.js";

export type Run = (question: string, emit: Emit) => Promise<unknown>;

export type Handlers = {
  ask: Run;
  breakIt: (c: BreakCase, emit: Emit) => Promise<unknown>;
  /** Throws when balances cannot be read (no read-only macaroon, LND down). */
  balances: () => Promise<unknown>;
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { ...CORS, "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 64 * 1024) throw new Error("body too large");
  }
  return body;
}

export function createEventServer(handlers: Handlers, log: (msg: string) => void = () => {}): Server {
  const clients = new Set<ServerResponse>();
  let running = false;

  const broadcast = (event: AgentEvent) => {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const c of clients) c.write(frame);
  };

  return createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    if (req.method === "GET" && path === "/events") {
      res.writeHead(200, {
        ...CORS,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    // Starts one run in the background; the events carry its progress.
    const start = (res: ServerResponse, go: () => Promise<unknown>) => {
      if (running) return json(res, 409, { error: "a run is already in progress" });
      running = true;
      json(res, 202, { started: true });
      go()
        .catch((err: unknown) => log(`run failed: ${String(err)}`))
        .finally(() => {
          running = false;
        });
    };

    if (req.method === "POST" && path === "/ask") {
      let question: unknown;
      try {
        question = (JSON.parse(await readBody(req)) as { question?: unknown }).question;
      } catch {
        return json(res, 400, { error: 'body must be JSON: {"question": "…"}' });
      }
      if (typeof question !== "string" || !question.trim()) {
        return json(res, 400, { error: "question must be a non-empty string" });
      }
      return start(res, () => handlers.ask(question, broadcast));
    }

    if (req.method === "POST" && path === "/break") {
      let c: unknown;
      try {
        c = (JSON.parse(await readBody(req)) as { case?: unknown }).case;
      } catch {
        return json(res, 400, { error: 'body must be JSON: {"case": "…"}' });
      }
      if (!isBreakCase(c)) return json(res, 400, { error: `case must be one of ${BREAK_CASES.join(", ")}` });
      return start(res, () => handlers.breakIt(c, broadcast));
    }

    if (req.method === "GET" && path === "/balances") {
      try {
        return json(res, 200, await handlers.balances());
      } catch (err) {
        return json(res, 503, { error: err instanceof Error ? err.message : String(err) });
      }
    }

    json(res, 404, { error: "not found" });
  });
}
