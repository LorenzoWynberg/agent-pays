// The screen's one connection to the agent server: the event stream, the
// current run's events, alice's balances, and starting a run. The server
// does not replay, so the stream is opened on mount, before any run starts.

import type { AgentEvent } from "agent/events";
import type { BreakCase } from "agent/break";
import type { Balances } from "agent/lnd";
import { useCallback, useEffect, useState } from "react";

export type Start = { kind: "ask"; question: string } | { kind: "break"; case: BreakCase };

async function readBalances(): Promise<Balances | null> {
  try {
    const res = await fetch("/balances");
    return res.ok ? ((await res.json()) as Balances) : null;
  } catch {
    return null;
  }
}

export function useAgent() {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [running, setRunning] = useState(false);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // A failed refresh keeps the last balances rather than blanking them.
    const refresh = () => readBalances().then((b) => live && b && setBalances(b));
    refresh();
    const source = new EventSource("/events");
    source.onopen = () => {
      setConnected(true);
      // The server does not replay: after a reconnect a run's answer may be
      // lost, so stop waiting for it (a new run still gets 409 while one runs).
      setRunning(false);
    };
    source.onerror = () => setConnected(false);
    source.onmessage = (msg: MessageEvent<string>) => {
      const event = JSON.parse(msg.data) as AgentEvent;
      setEvents((prev) => [...prev, event]);
      if (event.type === "paid" || event.type === "answer") refresh();
      if (event.type === "answer") setRunning(false);
    };
    return () => {
      live = false;
      source.close();
    };
  }, []);

  const start = useCallback(async (s: Start) => {
    setError(null);
    setEvents([]);
    setRunning(true);
    const [path, body] = s.kind === "ask" ? ["/ask", { question: s.question }] : ["/break", { case: s.case }];
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.status === 202) return;
      setRunning(false);
      const reply = (await res.json().catch(() => ({}))) as { error?: string };
      setError(res.status === 409 ? "A run is already in progress. Wait for its answer." : (reply.error ?? `The agent server answered ${res.status}.`));
    } catch {
      setRunning(false);
      setError("The agent server is not reachable. Start it with make demo.");
    }
  }, []);

  return { events, connected, running, balances, error, start };
}
