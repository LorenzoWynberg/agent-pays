// The event server the screen talks to:
//   POST /ask {"question": "…"}  starts a run (409 while one is running)
//   GET  /events                 Server-Sent Events, one AgentEvent per message
// Every connected client receives every event from the moment it connects.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AgentEvent } from "./events.js";

export type Run = (question: string, emit: (e: AgentEvent) => void) => Promise<unknown>;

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

export function createEventServer(run: Run, log: (msg: string) => void = () => {}): Server {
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
      if (running) return json(res, 409, { error: "a run is already in progress" });
      running = true;
      json(res, 202, { started: true });
      run(question, broadcast)
        .catch((err: unknown) => log(`run failed: ${String(err)}`))
        .finally(() => {
          running = false;
        });
      return;
    }

    json(res, 404, { error: "not found" });
  });
}
