# Upstream drafts (lightninglabs/lnget)

Drafts for issues the lab ([docs/lab.md](lab.md), exercise 9 and "Rough edges") turned up in lnget. **Nothing here has been filed.** Each draft was checked on 2026-12-09 against lnget `main` at `c855f41` (also the `v1.1.0` tag, which is what the lab builds) and against lnget's issues and pull requests, open and closed (searches for `verbose`, `429`, `rate`, `dry-run`, `usage`, `backend`, `status`, `exit`: none covers these). The file:line references are on that commit and need re-checking before filing.

lnget's and lnd's contribution guidelines ask for issue before PR, and a maintainer's yes before code, so every draft is an issue. The order is by value: the `--verbose` proposal first, because it is the one the demo's step-by-step screen would have used.

## Already done

- A comment on [lightninglabs/lnget#24](https://github.com/lightninglabs/lnget/pull/24) (the fix for [#23](https://github.com/lightninglabs/lnget/issues/23): the HTTP `Authorization` header sends the paid macaroon with the preimage appended as a caveat), with the regtest result against Aperture v0.6.4.
- [lightninglabs/lnget#27](https://github.com/lightninglabs/lnget/issues/27): the events database migration re-runs on every open.

Also open and relevant, not drafted here: [#22](https://github.com/lightninglabs/lnget/issues/22) (POST body never triggers payment; the lab did not reproduce it, it uses GET only), [#25](https://github.com/lightninglabs/lnget/pull/25) (L402 discovery, which would let an agent read prices before paying), and [#26](https://github.com/lightninglabs/lnget/pull/26) (a PR, not an issue, for the broken `go install`).

Repro setup for every draft: bring the network up (`make up`), build lnget `v1.1.0` and write its config as in lab exercise 9, then `LNGET="$LAB/lnget --config $LAB/config.yaml"`.

## 1. `--verbose` is declared but never read

**Existing issue:** none. New issue.

**Title:** `cli: --verbose / -v is accepted but has no effect`

**Body:**

`lnget -v` and `output.verbose` are accepted but nothing reads them, so `-v` prints exactly what no flag prints. For a tool whose job is spending money on the caller's behalf, the L402 steps are what a caller wants to see: which challenge came back, what the invoice asks, what was paid and what it cost.

Repro (regtest, Aperture v0.6.4, lnget `v1.1.0`):

```sh
$LNGET -o - http://localhost:8081/v1/snapshot       # pays 100 sat
rm -r "$LAB/tokens"
$LNGET -v -o - http://localhost:8081/v1/snapshot    # pays again; stderr is the same two lines
```

Expected: `-v` adds the steps to stderr.
Actual: no difference. `--debuglevel` and the log file work, but the flag the help text advertises (`Verbose output`) does not.

Code on `main`:
- `cli/root.go:80` declares `verbose bool` and `cli/root.go:214-215` registers `--verbose` / `-v`. Nothing else in `cli/` or `client/` reads `flags.verbose`.
- `config/config.go:116-117` has `Output.Verbose` (`output.verbose`) with a default at `config/config.go:228` and `config/config.go:321`. Nothing reads it either.

Proposal, if a maintainer is willing: with `-v`, print each L402 step to stderr (challenge received, invoice amount and payment hash, payment result with fee and hop count, retry status), and with `--json -v` add those steps to the JSON result. I would send the PR only after a yes, following the repo's rules.

## 2. A 429 from the server exits 0, and `--dry-run` says `requires_l402: false`

**Existing issue:** none. New issue. (Related to nothing open; `ExitRateLimited` is defined and unused, see below.)

**Title:** `cli: HTTP 429 is treated as success in stdout mode, and --dry-run reports requires_l402=false for it`

**Body:**

When the server rate-limits (Aperture does: it limits 402 challenges per client network and then answers `429 Too Many Requests` with `Retry-After`), lnget in stdout mode prints the 429 body as if it were the page and exits 0. `--dry-run` reports `"requires_l402": false` for a URL that does require payment. A script cannot tell either from success.

Repro (regtest, Aperture v0.6.4 default limit of 10 challenges per client network per hour):

```sh
for i in $(seq 12); do curl -s -o /dev/null http://localhost:8081/v1/snapshot; done
$LNGET -o - http://localhost:8081/v1/snapshot; echo "exit=$?"
$LNGET --dry-run http://localhost:8081/v1/snapshot
```

Expected: a non-zero exit, `ExitRateLimited` (6) with the `retry_after_sec` the code comment promises; and a dry-run that says it was rate limited rather than that no payment is required.
Actual: stdout is `rate limit exceeded`, `exit=0`; dry-run prints `"requires_l402": false` and exits 10 as if the preview worked.

Code on `main`:
- `cli/root.go:656-668` (`-o -`) and `cli/root.go:686-699` (stdout mode) copy the body and return without looking at `resp.StatusCode`. The file-download path does check: `client/client.go:217-223` returns an error for anything but 200/206.
- `cli/errors.go:31-33` defines `ExitRateLimited = 6` ("The JSON error body includes a retry_after_sec field when available") and `cli/errors.go:130` `ErrRateLimitedNew`, and `cli/schema.go:79` documents the code. Outside tests, nothing returns it.
- `cli/root.go:862-883`: the dry-run sets `RequiresL402` only for a 402 response with a recognised challenge, so a 429 on the HEAD request falls through with the default `false`.

Whether other non-2xx statuses in stdout mode should also fail is a separate question (curl does not, without `-f`); the ask here is only that a 429 map to the exit code lnget already defines for it.

## 3. "no Lightning backend configured" hides the real error

**Existing issue:** none. New issue.

**Title:** `cli: a backend that fails to start is reported later as "no Lightning backend configured"`

**Body:**

If the Lightning backend is configured but fails to start (for example the macaroon lacks permission for the `GetVersion` call that `lndclient` makes on connect), lnget prints a one-line warning and carries on with a no-op backend. When a 402 then arrives, the failure the user sees is `no Lightning backend configured; set ln.mode in config or use --config to specify an lnd connection`, which is wrong: `ln.mode` is set and the config is read. The real cause is only in the earlier warning, and in a script that only keeps the final error or the exit code it is gone.

Repro (regtest): use a pay-only macaroon baked without `uri:/verrpc.Versioner/GetVersion` (lab exercise 9 shows the list), then:

```sh
$LNGET -o - http://localhost:8081/v1/snapshot
```

Expected: the payment error names the backend failure (`permission denied` on `GetVersion`).
Actual: `Warning: LN backend failed to start (... GetVersion ... permission denied), L402 payments disabled`, then the final error `no Lightning backend configured; set ln.mode in config ...`.

Code on `main`:
- `cli/root.go:584-591` and `cli/root.go:596-604` swap in `ln.NewNoopBackend()` on a create or start error, dropping the error after printing the warning.
- `ln/noop.go:13-14` (`ErrNoBackend` text) and `ln/noop.go:42` return the generic error from `PayInvoice`.

A small fix: give the no-op backend the original error to wrap (or a distinct "backend unavailable: <cause>" message when the mode is set).

## 4. Usage text after runtime errors; `--dry-run` prints `Error: dry run completed successfully`

**Existing issue:** none. New issue. Keep it to the noise, since the exit code 10 itself is documented design.

**Title:** `cli: runtime errors print the full usage text, and a successful --dry-run is printed as an error`

**Body:**

When a command fails after its arguments parsed fine, lnget prints the error and then the whole help text (about 80 lines on stderr). A payment that is refused for being over `--max-cost`, a failed backend, or a plain network error all do it, which buries the one line that matters. The same path prints `Error: dry run completed successfully` for a successful `--dry-run`, with the usage text under it.

Repro (regtest):

```sh
$LNGET --max-cost 50 -o - http://localhost:8081/v1/snapshot 2>&1 >/dev/null | head -5
$LNGET --dry-run http://localhost:8081/v1/snapshot 2>&1 >/dev/null | head -5
```

Expected: the error alone, then the exit code. Usage text only for usage mistakes (unknown flag, missing URL).
Actual: `Payment failed: invoice exceeds maximum cost: ...`, then cobra's `Error: ...` line, then `Usage: lnget [flags] <url>` and the examples (exit 2); the dry-run prints `Error: dry run completed successfully` then the same usage (exit 10).

Code on `main`:
- No `SilenceUsage` or `SilenceErrors` is set anywhere (searched `*.go`), so cobra itself prints `Error: ...` and then the usage text for every error returned from `RunE`. The root command is built at `cli/root.go:109`. `cmd/lnget/main.go:15-28` then prints the error a second time (as JSON on stderr when stdout is not a terminal, as `Error: ...` when it is).
- `cli/errors.go:138-146` (`ErrDryRunPassedNew`) returns a success as an error to carry exit code 10, and `cli/root.go:853` and `cli/root.go:887` return it. The exit code itself is documented (`cli/schema.go:80`, "dry-run completed (no action taken)"), so this draft does not ask to change it, only to stop labelling it `Error:` and attaching usage.

Setting `SilenceUsage` once `RunE` has started (for example in a `PersistentPreRun`), and `SilenceErrors` on the root command so `cmd/lnget/main.go` is the only place an error is printed, would cover both.

## 5. `lnget ln status` reports `connected: true` next to a permission error

**Existing issue:** none. New issue. Lowest value: it only matters for restricted macaroons, which is the agent case.

**Title:** `ln status: "connected" is true even when the node info call failed`

**Body:**

`lnget ln status` sets `connected` as soon as the backend starts, then calls `GetInfo` for node details. With a pay-only macaroon (no wallet access) the call fails and the error is recorded, but `connected` stays `true`, so the output says both at once.

Repro (regtest, the pay-only macaroon from lab exercise 9):

```sh
$LNGET --json ln status
```

Expected: either a clear "connected, but node details unavailable (permission denied)", or `connected` reflecting the failure.
Actual: `"connected": true` next to `"error": "failed to get wallet balance: ... permission denied"`.

Code on `main`:
- `cli/ln.go:423-428` sets `status.Connected = true` after `Start`, and `cli/ln.go:430-432` sets `status.Error` if `GetInfo` fails without resetting it.
- `ln/lnd.go:160-164`: `GetInfo` returns an error when `WalletBalance` is denied, even though the node info call before it worked, so the whole call fails for the one extra permission. A node-info call that tolerates a missing balance would also make `status` useful for an agent's macaroon.
