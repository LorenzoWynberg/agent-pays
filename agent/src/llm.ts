// The LLM loop: Claude gets the question, a catalogue of paid APIs and one
// tool, `buy(url, max_sats)`. Each call runs the L402 flow in Buyer, whose
// events go to the screen; the tool result (data or a refusal) goes back to
// the model so it can reason about what it bought or why it did not.

import Anthropic from "@anthropic-ai/sdk";
import type { Budget } from "./budget.js";
import type { BuyResult } from "./buyer.js";
import { REFUSAL_REASONS, type Emit } from "./events.js";

const MAX_TURNS = 8;

const BUY_TOOL: Anthropic.Beta.BetaTool = {
  name: "buy",
  description:
    "Fetch a paid API over L402. Pays the Lightning invoice the API asks for from the agent's wallet, " +
    "but only if the invoice amount plus the routing fee limit fits within max_sats and the session budget. " +
    `Returns the API's JSON on success, or a refusal reason (${REFUSAL_REASONS.join(", ")}) explaining why nothing was bought. ` +
    "A URL already paid for is served again from its cached token at no cost.",
  input_schema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Full URL of one API from the catalogue." },
      max_sats: {
        type: "integer",
        description: "Most you will spend on this call, in satoshis, routing fee included.",
      },
    },
    required: ["url", "max_sats"],
    additionalProperties: false,
  },
  strict: true,
};

function systemPrompt(apertureUrl: string, budget: Budget, feeLimitSat: number): string {
  return [
    "You are an agent that answers questions by buying data from paid APIs over the Lightning Network (L402).",
    "You pay in satoshis from your own wallet on a local regtest network; the sats are not real, but treat the budget as if they were.",
    "",
    "Catalogue (prices are what the API charges; routing adds a small fee on top):",
    `- ${apertureUrl}/v1/snapshot (100 sat): current BTC/USD price and the latest block height.`,
    `- ${apertureUrl}/v1/report (500 sat): a 30-day BTC/USD daily OHLC and volume report.`,
    "",
    `Session budget: ${budget.leftSat} sat left of ${budget.totalSat}.`,
    `Each call reserves a routing fee limit of ${feeLimitSat} sat on top of the price, so set max_sats to at least the price plus ${feeLimitSat}.`,
    "Buy only what the question needs and pick the cheapest API that answers it.",
    "If a purchase is refused, say why in your answer rather than retrying blindly.",
    "Answer in a few sentences and say what you paid for.",
  ].join("\n");
}

export type LlmOptions = {
  client: Anthropic;
  model: string;
  apertureUrl: string;
  budget: Budget;
  feeLimitSat: number;
  buy: (url: string, maxSats: number) => Promise<BuyResult>;
  emit: Emit;
};

type BuyInput = { url: string; max_sats: number };

function validInput(input: unknown, apertureUrl: string): BuyInput | string {
  const i = input as Partial<BuyInput> | null;
  if (!i || typeof i.url !== "string" || !Number.isInteger(i.max_sats) || (i.max_sats as number) <= 0) {
    return "buy needs a url string and a positive integer max_sats";
  }
  if (!i.url.startsWith(apertureUrl + "/")) return `buy only pays APIs under ${apertureUrl}/`;
  return { url: i.url, max_sats: i.max_sats as number };
}

/** Runs one question to an answer and emits the `answer` event. */
export async function ask(question: string, o: LlmOptions): Promise<string> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: question }];
  const finish = (text: string) => {
    o.emit({ type: "answer", text, spentSat: o.budget.spentSat, budgetLeftSat: o.budget.leftSat });
    return text;
  };

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await o.client.beta.messages.create({
      model: o.model,
      max_tokens: 16000,
      // On a safety-classifier refusal, the API re-runs the request on its
      // recommended fallback model instead of returning the refusal.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      system: systemPrompt(o.apertureUrl, o.budget, o.feeLimitSat),
      tools: [BUY_TOOL],
      messages,
    });

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    if (response.stop_reason === "refusal") {
      return finish(text || "The model declined to answer this question.");
    }
    if (response.stop_reason !== "tool_use") return finish(text);

    if (text) o.emit({ type: "thinking", text });
    messages.push({ role: "assistant", content: response.content });

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      const input = block.name === "buy" ? validInput(block.input, o.apertureUrl) : `unknown tool ${block.name}`;
      if (typeof input === "string") {
        results.push({ type: "tool_result", tool_use_id: block.id, content: input, is_error: true });
        continue;
      }
      try {
        const result = await o.buy(input.url, input.max_sats);
        results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(result) });
      } catch (err) {
        results.push({ type: "tool_result", tool_use_id: block.id, content: `buy failed: ${String(err)}`, is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }
  return finish("Stopped: too many tool calls without an answer.");
}
