// Configuration. Read in order, later wins:
//   network/.env.local  (written by network/up.sh: alice's REST URL, TLS cert,
//                        pay-only and read-only macaroons, Aperture URL)
//   agent/.env.local    (gitignored: ANTHROPIC_API_KEY, optional overrides)
//   the process environment.

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MODEL = "claude-sonnet-5-5";

export type Config = {
  aliceRestUrl: string;
  aliceTlsCert: string;
  alicePayMacaroon: string;
  /** Read-only macaroon for alice's balances; the screen's balance panel needs it. */
  aliceReadonlyMacaroon?: string;
  apertureUrl: string;
  anthropicApiKey?: string;
  model: string;
  budgetSat: number;
  feeLimitSat: number;
  paymentTimeoutSeconds: number;
  port: number;
};

/** Parses `KEY=value` lines; quotes around a value are dropped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!.trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      value = value.slice(1, -1);
    }
    out[m[1]!] = value;
  }
  return out;
}

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../..");

function readEnv(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const vars = parseEnvFile(readFileSync(path, "utf8"));
  // Paths in an env file are relative to the file that names them.
  for (const key of ["ALICE_TLS_CERT", "ALICE_PAY_MACAROON", "ALICE_READONLY_MACAROON"]) {
    const v = vars[key];
    if (v && !isAbsolute(v)) vars[key] = resolve(dirname(path), v);
  }
  return vars;
}

function int(vars: Record<string, string | undefined>, key: string, def: number): number {
  const v = vars[key];
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${key} must be a non-negative integer, got "${v}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, root = REPO_ROOT): Config {
  const vars: Record<string, string | undefined> = {
    ...readEnv(resolve(root, "network/.env.local")),
    ...readEnv(resolve(root, "agent/.env.local")),
    ...env,
  };
  const required = (key: string): string => {
    const v = vars[key];
    if (!v) throw new Error(`${key} is not set: run \`make up\` to write network/.env.local`);
    return v;
  };
  return {
    aliceRestUrl: required("ALICE_REST_URL").replace(/\/$/, ""),
    aliceTlsCert: required("ALICE_TLS_CERT"),
    alicePayMacaroon: required("ALICE_PAY_MACAROON"),
    aliceReadonlyMacaroon: vars.ALICE_READONLY_MACAROON || undefined,
    apertureUrl: required("APERTURE_URL").replace(/\/$/, ""),
    anthropicApiKey: vars.ANTHROPIC_API_KEY || undefined,
    model: vars.AGENT_MODEL || DEFAULT_MODEL,
    budgetSat: int(vars, "AGENT_BUDGET_SAT", 1000),
    feeLimitSat: int(vars, "AGENT_FEE_LIMIT_SAT", 10),
    paymentTimeoutSeconds: int(vars, "AGENT_PAYMENT_TIMEOUT_SECONDS", 30),
    port: int(vars, "AGENT_PORT", 8787),
  };
}
