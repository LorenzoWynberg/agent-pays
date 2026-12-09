import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL, loadConfig, parseEnvFile } from "./config.js";

describe("parseEnvFile", () => {
  it("reads the quoted values network/up.sh writes, and skips comments", () => {
    expect(
      parseEnvFile('# comment\nALICE_REST_URL=https://localhost:8180\nALICE_TLS_CERT="/x/alice tls.cert"\nexport K=\'v\'\n\nbad line\n'),
    ).toEqual({ ALICE_REST_URL: "https://localhost:8180", ALICE_TLS_CERT: "/x/alice tls.cert", K: "v" });
  });
});

describe("loadConfig", () => {
  it("layers network/.env.local, agent/.env.local and the environment, later wins", () => {
    const root = mkdtempSync(join(tmpdir(), "agent-config-"));
    mkdirSync(join(root, "network"));
    mkdirSync(join(root, "agent"));
    writeFileSync(
      join(root, "network/.env.local"),
      'ALICE_REST_URL=https://localhost:8180/\nALICE_TLS_CERT="creds/tls.cert"\nALICE_PAY_MACAROON="/abs/pay.macaroon"\nAPERTURE_URL=http://localhost:8081\nAGENT_BUDGET_SAT=5\n',
    );
    writeFileSync(join(root, "agent/.env.local"), "ANTHROPIC_API_KEY=from-file\nAGENT_BUDGET_SAT=50\n");
    const cfg = loadConfig({ AGENT_BUDGET_SAT: "500" }, root);
    expect(cfg).toMatchObject({
      aliceRestUrl: "https://localhost:8180",
      aliceTlsCert: join(root, "network/creds/tls.cert"),
      alicePayMacaroon: "/abs/pay.macaroon",
      apertureUrl: "http://localhost:8081",
      anthropicApiKey: "from-file",
      model: DEFAULT_MODEL,
      budgetSat: 500,
    });
  });

  it("names the missing key and how to get it", () => {
    const root = mkdtempSync(join(tmpdir(), "agent-config-"));
    expect(() => loadConfig({}, root)).toThrow(/ALICE_REST_URL is not set: run `make up`/);
  });
});
