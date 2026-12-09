// The break-it cases the screen can ask for with POST /break: part of the
// contract between the agent server and the screen, like events.ts. What
// each case does lives in runs.ts.

export const BREAK_CASES = ["tiny_budget", "strict_expiry", "over_liquidity"] as const;
export type BreakCase = (typeof BREAK_CASES)[number];
export const isBreakCase = (v: unknown): v is BreakCase => (BREAK_CASES as readonly unknown[]).includes(v);
