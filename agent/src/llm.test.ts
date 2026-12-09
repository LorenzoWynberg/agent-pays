import type Anthropic from "@anthropic-ai/sdk";
import { expect, it } from "vitest";
import { Budget } from "./budget.js";
import type { AgentEvent } from "./events.js";
import { ask } from "./llm.js";

// The agent's one safety property: whatever URL the model asks for, it only
// ever pays APIs under APERTURE_URL.
it("refuses to buy a URL outside APERTURE_URL and tells the model why", async () => {
  const requests: Anthropic.Beta.MessageCreateParams[] = [];
  const replies = [
    {
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "t1", name: "buy", input: { url: "http://evil.example/v1/snapshot", max_sats: 200 } }],
    },
    { stop_reason: "end_turn", content: [{ type: "text", text: "I could not buy that." }] },
  ];
  const client = {
    beta: {
      messages: {
        create: async (params: Anthropic.Beta.MessageCreateParams) => {
          requests.push(structuredClone(params));
          return replies.shift();
        },
      },
    },
  } as unknown as Anthropic;
  const bought: string[] = [];
  const events: AgentEvent[] = [];

  await ask("What is the BTC price?", {
    client,
    model: "test-model",
    apertureUrl: "http://localhost:8081",
    budget: new Budget(1000),
    feeLimitSat: 10,
    buy: async (url) => {
      bought.push(url);
      throw new Error("must not be called");
    },
    emit: (e) => events.push(e),
  });

  expect(bought).toEqual([]);
  expect(requests[1]!.messages.at(-1)!.content).toEqual([
    { type: "tool_result", tool_use_id: "t1", content: "buy only pays APIs under http://localhost:8081/", is_error: true },
  ]);
  expect(events.at(-1)).toEqual({ type: "answer", text: "I could not buy that.", spentSat: 0, budgetLeftSat: 1000 });
});
