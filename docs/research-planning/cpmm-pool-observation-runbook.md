# CPMM Pool Observation — Operator Runbook

**Status:** Roadmap Step 4 (offline rehearsal) was accepted for a single bounded capture, Roadmap Step 5 (`cpmm-observation-01`) passed under separate operator approval and independent review, and Roadmap Step 6 (`cpmm-observation-02`, `--profile extended` at commit `0002d0b18e3337d23ee813c058c783a3e4341925`) passed as a bounded extended transport/evidence observation and was independently verified offline. For both `cpmm-observation-01` and `cpmm-observation-02`, all 18 manifest-listed files match and offline verification exits `0`, with zero notifications received and all five qualification flags `false`. Live transaction-processing coverage remains outstanding. Live execution remains **NOT_APPROVED** for any further run: earlier approvals are consumed and do not cover further captures. Nothing in this runbook approves a live run. Only `--help`, the dry run and read-only verification may be used.

Entry point: `backend/src/scripts/cpmm-pool-observation.ts` (assessment §8.38.17 item 17 T, roadmap Step 3). It runs the accepted composition core (`cpmm-pool-observation-run.ts`) once for one explicit Raydium CPMM pool and candidate mint. It adds no acquisition, observation, sealing or verification logic of its own. It is observation only: no purchase, order, position, strategy, admission, daemon or paper trading.

## 1. Commands

Run every command from the repository root (`U:\Projects\TopG`). `<POOL>` and `<MINT>` are the exact base58 pool and candidate-mint addresses. `<RUN_ID>` is a new run id.

**Help** (prints usage and the plan with placeholders; nothing loaded, opened or written):

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-observation.ts --help
```

**Dry run** (the default without `--live`; no configuration or credential loaded, no transport constructed, no request, nothing written):

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-observation.ts --pool <POOL> --mint <MINT> --run-id <RUN_ID> [--profile <short|extended>]
```

It prints the profile label and status, the live status, the plan digest (SHA-256) and the full plan as JSON: target, output directories, the complete effective limits, the budget and the separate local overhead. Specifying `--profile extended` builds and displays the plan under the proposed extended limits.

**Verify a sealed run** (read-only and offline; see §7):

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-observation.ts --verify data/research/cpmm-observations/<RUN_ID> --acquisition-dir data/research/cpmm-acquisitions/<RUN_ID>
```

Examples (verifying the accepted Step 5 and Step 6 captures):

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-observation.ts --verify data/research/cpmm-observations/cpmm-observation-01 --acquisition-dir data/research/cpmm-acquisitions/cpmm-observation-01
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-observation.ts --verify data/research/cpmm-observations/cpmm-observation-02 --acquisition-dir data/research/cpmm-acquisitions/cpmm-observation-02
```

For empty-transaction captures like `cpmm-observation-01` and `cpmm-observation-02`, this verification exits `0` (complete evidence).

**Live mode**: `--live` exists so that the acquiring path can be tested offline with injected dependencies. This runbook gives no live command. A live command is to be written only after the profile, or a revised one, is approved in Step 4. `--live` only selects the acquiring mode; it is not, and does not record, operator approval.

## 2. Argument rules

- The modes are `--help` (alone), `--pool --mint --run-id [--profile <short|extended>] [--live]`, and `--verify <observation-dir> --acquisition-dir <acquisition-dir>`. Modes cannot be combined.
- `--profile` optionally selects the observation profile (`short` [default] or `extended`). `--profile` cannot be combined with `--help` or `--verify`. Missing, unknown, or repeated `--profile` values are refused with `[CLI_INVALID_ARG]`. Both profiles remain strictly not approved for live use.
- `--pool` and `--mint` must be canonical base58 encodings of exactly 32 bytes and must differ. There is no discovery, target selection or substitution.
- `--run-id` matches `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` and names both bundles: `data/research/cpmm-acquisitions/<RUN_ID>` and `data/research/cpmm-observations/<RUN_ID>`. If either exists, the run is refused (`[OUTPUT_EXISTS]`) before any configuration is loaded, in the dry run too. Sealed bundles are never overwritten.
- Unknown flags, positional arguments, repeated flags (including `--flag=value` forms) and missing values are refused with fixed text (`[CLI_INVALID_ARG]`). The refusal never echoes an argument.

## 3. Configuration (live only)

- Loaded only in `--live`, after every argument and output check, through the existing daemon configuration loader (`loadDaemonEnvironment`), and resolved by the reviewed endpoint resolver (`resolveSolanaEndpoints`).
- `SOLANA_RPC_URL` must be https and `SOLANA_WS_URL` must be configured explicitly as wss. The stream URL is never derived from the RPC URL. Neither may contain a fragment.
- Refusals are fixed messages (`[MISSING_CONFIGURATION]`, `[INVALID_CONFIGURATION]`) raised before `fetch` or the `ws` client is loaded, before any signal handler is installed and before anything is written.
- Credential values, raw configuration and free exception text are never printed. Only refusals the entry point creates itself are printed as text; an error's own prefix is never trusted. A failing dependency gets a fixed refusal with its error text withheld: `[CONFIGURATION_LOAD_FAILED]` (the configuration loader), `[WS_CLIENT_LOAD_FAILED]` (the `ws` client) or `[SIGNAL_INSTALL_FAILED]` (a signal listener). Any other error prints only `[UNEXPECTED_ERROR]`. The core redacts both endpoint URLs from the evidence.

## 4. Proposed profiles (not approved)

### Short profile `PROPOSED_SHORT_OBSERVATION_PROFILE_V1` (default)

These are the complete effective limits the core receives in `--live` with `--profile short`; nothing is overridden at run time. The dry run prints the same values.

| Group              | Proposed values                                                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session            | lifetime 105,000 ms; 10 HTTP attempts; request timeout 10,000 ms                                                                                                                                                                                                                                       |
| Lanes              | `SOLANA_RPC` 10 attempts, pacing 2,500 ms, 262,144 bytes per response; `RUGCHECK`, `SOLANA_TRACKER` and `DEXSCREENER` 0 attempts                                                                                                                                                                       |
| Acquisition        | duration 15,000 ms; timeout 5,000 ms; 16,384 bytes per response                                                                                                                                                                                                                                        |
| Connection owner   | observation 60,000 ms; subscribe ack 10,000 ms; unsubscribe ack 5,000 ms; ping every 20,000 ms; pong 5,000 ms; 3 pings; 4 pong replies; 16 control frames of at most 125 bytes; 4 outstanding retrievals; 8 retained unprocessed; drain 20,000 ms; cleanup 5,000 ms                                    |
| WebSocket wrapper  | 65,536 bytes per frame; 16 fragments; 64 buffered chunks; handshake 5,000 ms; close 5,000 ms                                                                                                                                                                                                           |
| Collector          | 65,536 bytes per frame; 128 frames and 1,048,576 bytes per epoch; 129 retained frame records; 128 retained notifications; 1 epoch                                                                                                                                                                      |
| Ledger             | 128 signature records; 4 duplicate details per record; 1 epoch                                                                                                                                                                                                                                         |
| Transaction source | 128 tracked signatures; 262,144 bytes per response                                                                                                                                                                                                                                                     |
| Evidence recorders | 10 pending exchange evidence; observation recorder: 160 incoming records (1,048,576 bytes), 8 outgoing (8,192 bytes), 64 control (8,192 bytes), 128 lifecycle, 16 exchanges (2,621,440 body bytes), 256 ledger calls, 16 instrumentation failures, 262,144 bytes per record, 200,000 finish-copy nodes |
| Fan-out            | 8 retained failures                                                                                                                                                                                                                                                                                    |
| Run constants      | epoch 1; subscribe request id 1; unsubscribe request id 2                                                                                                                                                                                                                                              |

### Extended profile `PROPOSED_EXTENDED_OBSERVATION_PROFILE_V1`

Selected via `--profile extended`. Both profiles remain strictly not approved for live use.

| Group              | Proposed extended values                                                                                                                                                                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session            | lifetime 350,000 ms; 30 HTTP attempts; request timeout 10,000 ms                                                                                                                                                                                                                                         |
| Lanes              | `SOLANA_RPC` 30 attempts, pacing 2,500 ms, 262,144 bytes per response; `RUGCHECK`, `SOLANA_TRACKER` and `DEXSCREENER` 0 attempts                                                                                                                                                                         |
| Acquisition        | duration 15,000 ms; timeout 5,000 ms; 16,384 bytes per response                                                                                                                                                                                                                                          |
| Connection owner   | observation 300,000 ms; subscribe ack 10,000 ms; unsubscribe ack 5,000 ms; ping every 20,000 ms; pong 5,000 ms; 16 pings; 16 pong replies; 36 control frames of at most 125 bytes; 4 outstanding retrievals; 8 retained unprocessed; drain 25,000 ms; cleanup 5,000 ms                                   |
| WebSocket wrapper  | 65,536 bytes per frame; 16 fragments; 64 buffered chunks; handshake 5,000 ms; close 5,000 ms                                                                                                                                                                                                             |
| Collector          | 65,536 bytes per frame; 256 frames and 2,097,152 bytes per epoch; 257 retained frame records; 256 retained notifications; 1 epoch                                                                                                                                                                        |
| Ledger             | 256 signature records; 4 duplicate details per record; 1 epoch                                                                                                                                                                                                                                           |
| Transaction source | 256 tracked signatures; 262,144 bytes per response                                                                                                                                                                                                                                                       |
| Evidence recorders | 30 pending exchange evidence; observation recorder: 320 incoming records (2,097,152 bytes), 16 outgoing (16,384 bytes), 64 control (8,192 bytes), 128 lifecycle, 32 exchanges (8,388,608 body bytes), 512 ledger calls, 16 instrumentation failures, 262,144 bytes per record, 400,000 finish-copy nodes |
| Fan-out            | 8 retained failures                                                                                                                                                                                                                                                                                      |
| Run constants      | epoch 1; subscribe request id 1; unsubscribe request id 2                                                                                                                                                                                                                                                |

Values in the offline tests are test inputs, not approved live limits.

## 5. Budget

**Session lifetime** (one shared lifetime, never extended): acquisition 15,000 + observation 60,000 + unsubscribe ack 5,000 + max(drain 20,000, cleanup 5,000) = 100,000 ms, plus a 5,000 ms margin = 105,000 ms.

**Requests** (one shared budget, never reset; no retries):

| Use                    | Attempts                                                                 |
| ---------------------- | ------------------------------------------------------------------------ |
| Account acquisition    | 2 `getMultipleAccounts` (discovery, then the paced snapshot)             |
| Transaction retrievals | at most 8 `getTransaction` (what remains), serialized on the lane        |
| Other lanes            | 0                                                                        |
| **Session ceiling**    | **10**                                                                   |
| WebSocket              | 1 connection, 1 subscription; no reconnect, retry, fallback or follow-up |

**Outstanding limit** (the owner's 4 outstanding retrievals): the owner reserves a slot for every notification it hands to the ledger, before the ledger knows whether the signature is a duplicate. The limit therefore counts hand-offs that have not settled, not requests. A fifth hand-off while four are unsettled ends the run with `PROCESSING_OVERFLOW:OUTSTANDING_LIMIT` (exit 3), even if all five are duplicates that need no request. Notifications that arrive in the same tick count together. With retrievals serialized and paced at 2,500 ms, a run can finish cleanly only on a quiet pool: at most 8 distinct swaps in the observation window, and never a fifth hand-off while four are unsettled. A busy pool ends with truthful, sealed evidence and no excess request (rehearsal findings F1 and F4).

**Local sealing and verification** (file writes and offline re-derivation; no request or connection):

- The **acquisition** bundle is sealed and verified after the snapshot and before observation, while the shared session lifetime runs. That time uses the lifetime: observation starts only if the remaining lifetime still covers the owner's ceiling, so a slow seal ends the run at the stage boundary (`SESSION_LIFETIME_INSUFFICIENT`, or `SESSION_STOPPED` once the lifetime has run out) instead of extending anything.
- The **observation** bundle is sealed and verified after the session has shut down. That time is outside the session lifetime.
- The evidence limits (the sanitizer's 8,388,608 bytes per file; the verifier's 1,048,576-byte manifest, 8,388,608 bytes per file, 268,435,456 bytes in total and 4,096 entries) bound the data written and read, not the time taken. There is no hard wall-clock bound on local sealing and verification.
- The **shutdown fallback** is separate: once the result is known, the exit code is set and the process drains. Only a process still alive 5,000 ms later is forced to exit, with the same code and `[CPMM_POOL_OBSERVATION_SHUTDOWN_FORCED]`. It does not bound sealing or verification, which finish before the result.

## 6. Outcome reporting and exit codes

A live run prints separate lines for the execution status and first failure, the clock failure and cancellation, cleanup failures, the entry point's own cleanup failures (`SIGNAL_REMOVE_FAILED:<signal>`), the session stop reason and the owner's terminal cause, the request counts (HTTP attempts, acquisition requests, transaction retrievals, WebSocket connections), each bundle's path and seal, acquisition integrity and computed outcome, observation integrity, retention, re-derivation, the acquisition binding and the five qualification flags (all `false`). The last line is the same report as JSON. The run then ends: no follow-up, retry or reacquisition.

| Code | Meaning                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | Help, dry run, or a successful run with complete, reproduced evidence (for `--verify`: complete evidence, including zero-transaction captures)   |
| 1    | Invalid arguments, configuration, output location or setup refusal (nothing written), or unexpected error                                        |
| 2    | Evidence intact but limited (incomplete retention, or transaction responses present but re-derivation not reproduced due to missing credentials) |
| 3    | The run failed; its evidence is intact                                                                                                           |
| 4    | Evidence not verified (integrity, acquisition binding or a re-derivation mismatch)                                                               |
| 5    | A bundle could not be sealed; nothing is reacquired                                                                                              |
| 6    | Cancelled (Ctrl+C or termination); the evidence is intact                                                                                        |
| 7    | The run would have exited 0 or 2, but a signal listener could not be removed                                                                     |

A sealing failure takes precedence over evidence that does not verify, which takes precedence over cancellation, then a failed run, then limited evidence. A listener that could not be removed replaces only 0 and 2 (with 7); every other code is kept and the failure is still reported.

**Cancellation**: while the core runs, SIGINT and SIGTERM abort its signal (printing `[LIVE] <signal> received` once); the core then settles, seals and verifies what it has. The listeners exist only while the core runs. On every exit, removal is attempted for every listener whose registration was attempted, including one that attached and then threw, and a failed removal does not stop the others. A failed removal is reported as `SIGNAL_REMOVE_FAILED:<signal>` in the entry-point cleanup line and in the JSON report (`entryPoint.signalCleanupFailures`); the core's result and evidence are reported unchanged. A listener left attached does nothing after the run. If installing a listener fails, the core never runs and the refusal is `[SIGNAL_INSTALL_FAILED]` (exit 1), naming any failed removal.

## 7. Verification and its limitation

`--verify` reads both bundles and writes nothing. It loads no configuration or credential.

- **Empty-transaction capture**: when an observation captures zero transaction responses (e.g. `cpmm-observation-01` or `cpmm-observation-02`, where zero pool notifications arrived and no transaction retrievals were dispatched), no transaction re-analysis is required. All implemented components (collector, ledger, transport, owner report, pool context) are reproduced, retention is complete, and offline verification exits `0` (`complete evidence`).
- **Capture with transaction responses**: when an observation contains transaction responses, re-analysing them without the run's provider credentials is unavailable (`ANALYSIS_CREDENTIALS_NOT_SUPPLIED`). Because transaction outcomes are not re-decoded offline, an otherwise intact bundle verifies as limited (exit `2`).

Integrity, retention and the acquisition binding are checked in both cases. A missing, altered or different acquisition bundle does not bind (exit 4).

Retention covers only what reached the recorder. A frame that the WebSocket wrapper or the `ws` client refuses (an oversized frame or control payload) is never recorded, so retention can read complete while the run failed. Such a refusal shows in `transport-diagnostics.json` (`refusedPayloadLimit`, `control.refused`) and in the owner's terminal cause, and the run exits 3 (rehearsal finding F2).

## 8. After a run

1. **Preservation**: do not edit, move or rerun into a sealed directory. A further run needs a new run id and its own approval.
2. **Wallet**: confirm the frozen virtual wallet (`.tmp/virtual-wallet.json`) is unchanged. The entry point never reads or writes it.

## 9. Accepted Step 5 Capture: `cpmm-observation-01`

Roadmap Step 5 was executed under explicit operator approval for run ID `cpmm-observation-01` at commit `ac9d6f2d3836ba2605059c0e7df713e07fa1435c` and accepted by independent offline review.

- **Target**: Raydium CPMM WSOL/USDC pool `47hq28mcL7q5GhBg7epyGF2dnuJd4MKFt8QhT7CzYUp4`, candidate mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC).
- **Bundles & manifests**:
  - Acquisition bundle: `data/research/cpmm-acquisitions/cpmm-observation-01`, manifest SHA-256 `49273a4fa5b1dfb55c9d8184e3e2e0a711e28d778ea99a5581db68f2d2df8d83` (7 files). Outcome `ACQUIRED`, integrity `VERIFIED`, re-derivation `ACQUIRED_REPRODUCED`.
  - Observation bundle: `data/research/cpmm-observations/cpmm-observation-01`, manifest SHA-256 `f8026f11a99b6a548f91437d2763f01c43836cb8664f5bec21a209e80ec3b845` (11 files). Observation binding `REPRODUCED`.
  - Total: 18 manifest-listed files, byte-identical.
- **Protocol execution**: 60-second observation (`startedAtMs: 1795510166545`, nominal end `1795510226545`, settled `1795510226815`), acknowledged `logsSubscribe` (`149` bytes, `{ mentions: ["47hq28mcL7q5GhBg7epyGF2dnuJd4MKFt8QhT7CzYUp4"] }`, `confirmed` commitment; ack `42` bytes, subscription ID `51204270`), acknowledged `logsUnsubscribe` (`71` bytes; ack `38` bytes), 2 pings matched by 2 pongs, clean transport closure.
- **Requests & budget**: exactly 2 HTTP account requests (discovery and paced snapshot), 0 transaction retrievals, 1 WebSocket connection. No retries, no secondary requests.
- **Activity**: 0 pool notifications were received during the 60-second observation window. All 5 qualification flags remain `false`.
- **Wallet & verification**: virtual wallet unchanged (`7f2c2353ac2f62cac1bb98703742ab19c74ac5521635af6f49bbe777ad020ed9`). Offline credential-free verification (`--verify`) exits `0`.

## 10. Verified Step 6 Capture: `cpmm-observation-02`

Roadmap Step 6 was executed under separate operator approval for run ID `cpmm-observation-02` (`--profile extended`) via `.tmp/runbooks/cpmm-observation-02-operator.ps1` (SHA-256 `4d92f7825e91eb7ad7749afb78e362ced4a7e9d8338c886832ce53ef3ab92b8d`) at commit `0002d0b18e3337d23ee813c058c783a3e4341925`, and passed independent verification as a bounded extended transport/evidence observation.

- **Target**: Raydium CPMM WSOL/USDC pool `47hq28mcL7q5GhBg7epyGF2dnuJd4MKFt8QhT7CzYUp4`, candidate mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC).
- **Bundles & manifests**:
  - Acquisition bundle: `data/research/cpmm-acquisitions/cpmm-observation-02`, manifest SHA-256 `960b66a19d8a7a74e5391af896febe546d8558b90f0c5852798a8a5e49a0af5f` (7 files). Outcome `ACQUIRED`, integrity `VERIFIED`, re-derivation `ACQUIRED_REPRODUCED`, snapshot slot `473455432`.
  - Observation bundle: `data/research/cpmm-observations/cpmm-observation-02`, manifest SHA-256 `ee813da654c2fc7c090d789827f93cc1acfceab827cb15257adb58afa2fbaaeb` (11 files). Binding `REPRODUCED`, retention `COMPLETE`.
  - Total: 18 manifest-listed files, byte-identical.
- **Protocol execution**: 300-second nominal window (`startedAtMs: 1795547184385`, nominal end `1795547484385`, `UNSUBSCRIBE_RESPONSE` at `1795547484531`, settled `1795547484667`), acknowledged `logsSubscribe` (`149` bytes, `{ mentions: ["47hq28mcL7q5GhBg7epyGF2dnuJd4MKFt8QhT7CzYUp4"] }`, `confirmed` commitment; ack `42` bytes, subscription ID `55625496`), acknowledged `logsUnsubscribe` (`71` bytes; ack `38` bytes), 14 client pings matched by 14 pongs (recorder control `42/42`), normal `1000` close, zero cleanup failures.
- **Requests & budget**: exactly 2 HTTP account requests (`getMultipleAccounts` on `SOLANA_RPC`), 0 transaction retrievals, 1 WebSocket connection. No retries, reconnects, or secondary requests.
- **Activity & remaining gap**: 0 pool notifications received, 0 transaction retrievals, 0 decoded swaps; all 5 qualification flags remain `false`. Live transaction-processing coverage remains outstanding.
- **Offline binding audit & next prerequisite**: Offline inspection confirms the wire subscription matches `poolAddress` (which `RaydiumCpmmSwapDecoder` requires at swap instruction account index 3) and that cumulative protocol fees/reserves shifted on this pool between `01` (slot `473283318`) and `02` (slot `473455432`), while effective depth remained small (`~163.06` USDC / `~2.35` WSOL). Zero notifications establishes only that no matching events arrived during the window (not pool dormancy or provider fault). Before another capture is proposed, a bounded single-page activity/target check (assessment §8.38.20) is needed to screen for quiet-to-moderate recent cadence (`~1`–`4`/min, burst `<= 4`) while strictly separating activity metadata, received notifications, and verified swaps.
- **Wallet & verification**: virtual wallet unchanged (`7f2c2353ac2f62cac1bb98703742ab19c74ac5521635af6f49bbe777ad020ed9`). Both sealed operator scripts (`01` and `02`) remain preserved and consumed. Offline credential-free `--verify` exits `0`.

## 11. Pre-Capture Bounded Activity-Page Checker (Not Approved for Live Use)

Entry point: `backend/src/scripts/cpmm-pool-activity-check.ts` (assessment §8.38.20). Dispatches at most one HTTP `getSignaturesForAddress` query (`limit: 20`, `confirmed` commitment, 10 s deadline, 64 KiB cap) for an explicit pool address, with zero transaction retrievals, zero DexScreener lookups, zero WebSockets, zero pagination, and zero retries. Live execution is **NOT_APPROVED**; only `--help`, the inert dry run, and offline `--verify` may be used:

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-activity-check.ts --help
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-activity-check.ts --pool <POOL> --out-dir data/research/cpmm-activity-checks/<RUN_NAME>
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-pool-activity-check.ts --verify data/research/cpmm-activity-checks/<RUN_NAME>
```

Offline-review hardening (`AC14`–`AC18`): CLI parser errors return fixed refusal text without echoing positional URLs or unknown options; acquisition is gated by one 10-second wall window whose deadline (`deadlineAtMs`) bounds every session/request timer across startup, `open()`, and `dispatch()` delays; malformed `blockTime` (> `8_640_000_000_000`) or deeply nested/oversized `err` structures (> depth `32` or > `1_024` nodes) seal `MALFORMED_RESPONSE` (`exit 3`); and `--verify` enforces `lstatSync` non-link/regular-file/size caps (`64 KiB` manifest, `512 KiB` artifacts) before reading any bytes. Pin-only verification requires `paper-pilot-handoff.ts --pin-only --pinned-commit <COMMIT>`.

## 12. Accepted Pre-Capture Check: `cpmm-activity-check-01` and Target Review

Approved pre-capture activity check `cpmm-activity-check-01` executed via `.tmp/runbooks/cpmm-activity-check-01-operator.ps1` (SHA-256 `e5d5535063315bd305d97d5dfb806c6641843171ffbeddb2ff300ed6b819d4ae`) at commit `c6920a407c0042959bfa42483357acc39363d17a` and was accepted by independent review. That operator approval is now **consumed**.

- **Bundle & verification**: `data/research/cpmm-activity-checks/cpmm-activity-check-01` (`evidence-manifest.json` SHA-256 `1cd1c6a7fd069170b7e7f170e0808e21d52dce54250e7dfb01504c41f5cf7312`); `PAGE_RECEIVED`, integrity `OK`, offline reanalysis `REPRODUCED`, exits `0`. Wallet unchanged (`7f2c2353ac2f62cac1bb98703742ab19c74ac5521635af6f49bbe777ad020ed9`).
- **Observed metadata**: 1 `getSignaturesForAddress` request; 20 records returned (`13` succeeded, `7` failed `InstructionError: [0, { Custom: 1 }]`, `0` null `blockTime`, `maxPerSlot: 1`); returned `blockTime` span `2026-11-24 17:46:57`–`22:05:30` UTC (`15,513` s $\approx$ `4.31` hours; `13` succeeded records span `13,428` s across `12` gaps for a mean succeeded interval of `18.65` min; newest record `1,322` s old at check start `22:27:32.770Z`).
- **Alignment with Captures `01` & `02`**: No returned `blockTime` falls inside Capture `02`'s nominal window (`19:06:24`–`19:11:24` UTC; nearest straddled records at `19:04:52Z` and `19:31:21Z`), and Capture `01` (`08:49:26`–`08:50:26` UTC) predates the oldest returned record (`17:46:57Z`) so the returned page cannot explain Capture `01`.
- **Limitations**: Full page of 20 is potentially truncated; all 9 `nonCertifications` remain `false` (no verified swaps, complete history, provider fault, or qualification established).
- **Target decision & smallest next step (planning only)**: Do not repeat an extended observation on `47hq28mcL7q5GhBg7epyGF2dnuJd4MKFt8QhT7CzYUp4`. Public read-only research (`2026-11-24T22:51:58Z`–`59Z`, assessment §8.38.21) shortlisted three WSOL-paired Raydium CPMM candidates and recommends `USELESS` / WSOL (`Q2sPHPdUWFMg7M7wwrQKLrn619cAucfRsmhVJffodSp`, candidate mint `Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk`) for one separately approved single-page check via `cpmm-pool-activity-check.ts`. Recency/cadence thresholds are selection heuristics (never guarantees of future notifications, successful capture, retention sufficiency, or qualification); `maxPerSlot <= 4` does not bound outstanding handoffs because different-slot notifications, delayed delivery, duplicates, or slow serialized retrievals can still overflow the four-handoff limit; and existing extended limits (`300 s`, `30` HTTP attempts / up to `28` retrievals at `2,500 ms` spacing, `4` outstanding handoffs) remain hard ceilings with possible early refusal. No operator wrapper or live execution is created or approved.

## 13. Accepted Pre-Capture Check: `cpmm-activity-check-02` (`CYBERLEEK/WSOL`)

Independent review selected `CYBERLEEK/WSOL` after refreshed public metadata (`2026-11-24T23:02:13Z`, provisional selection clues only) reported `3` tx over `5m` and `58` over `1h`. Approved check `cpmm-activity-check-02` executed at commit `70d16467ad91c80325361d4c4575b6b02ee5059c` via `.tmp/runbooks/cpmm-activity-check-02-operator.ps1` (SHA-256 `1fd370ae4c4d879bb59099967722f26d4179af7291303cdf7b831e852ba703b7`) and was accepted by independent review. That metadata-check approval is now **consumed**.

- **Bundle & verification**: Pool `G8kgi7aUpeX8EVR8VMkrth9SKEv5BietWC33UjAiiMGh` (ref mint `ApZuxdpzMrbEYTGEzeY9afh5pj9d6qPRJCTgQYiipbKg`), `data/research/cpmm-activity-checks/cpmm-activity-check-02` (`evidence-manifest.json` SHA-256 `8e7a119b47871737086fa460394af3269929d49380eebd0cbd23a12b91c02d7b`); `PAGE_RECEIVED`, integrity `OK`, reanalysis `REPRODUCED`, exits `0`. Wallet unchanged (`7f2c2353ac2f62cac1bb98703742ab19c74ac5521635af6f49bbe777ad020ed9`).
- **Observed metadata**: 1 `getSignaturesForAddress` request; `20` records (`18` succeeded, `2` failed `InstructionError: [1, { Custom: 1 }]`, `0` null `blockTime`), `20` distinct slots (`maxPerSlot: 1`); returned `blockTime` range `2026-11-24T23:42:45Z`–`23:57:19Z` (`874` s span); check started `23:58:17.902Z` (newest record age `58` s).
- **Limitations**: Full page of `20` is potentially truncated; all nine `nonCertifications` remain `false`. These facts do not establish future notification capacity, verified swaps, complete history, or qualification (different-slot notifications, delayed delivery, duplicates, and slow serialized retrievals can still overflow the 4-handoff ceiling).

## 14. Bounded Diagnostic Capture: `cpmm-observation-03` & Solana v1 (`SIMD-0385`) Next-Step Design

Approved extended capture `cpmm-observation-03` on `CYBERLEEK/WSOL` (`G8kgi7aUpeX8EVR8VMkrth9SKEv5BietWC33UjAiiMGh`, candidate mint `ApZuxdpzMrbEYTGEzeY9afh5pj9d6qPRJCTgQYiipbKg`) executed at commit `9873edae6d0823e7edf5cf6307beb6c977c97a10` via `.tmp/runbooks/cpmm-observation-03-operator.ps1` (SHA-256 `fa9dec6f8fccf53d7d7e50f82a041c2481ef7380675ca1805ececbc64376ee2e`) and was accepted by independent review as a **bounded diagnostic capture**. This capture approval is now **consumed**.

- **Bundles & integrity**: Acquisition `data/research/cpmm-acquisitions/cpmm-observation-03` (`57f6f2329ca20d8e5df72ef167f609e58ddb13e0072b0bc9abdbf7d8390a84eb`, `7` files) and observation `data/research/cpmm-observations/cpmm-observation-03` (`12f5fac06c54ba51d17e845a2e607ca8cfa72bf1566440851946a73cf8757f0e`, `16` files). Retention `COMPLETE`; **all `23` manifest-listed files match**. Wallet unchanged (`7f2c2353ac2f62cac1bb98703742ab19c74ac5521635af6f49bbe777ad020ed9`).
- **Execution & decoded findings**: Five-minute (`300 s`, `2026-11-25T00:18:28.234Z`–`00:23:28.234Z`) observation completed cleanly (`14` matching ping/pong exchanges, acknowledged unsubscribe, zero cleanup failures). `5` notifications; `7` HTTP requests (`2` acquisition + `5` `getTransaction` retrievals `000003.json`–`000007.json`).
  - `000003.json` (`seq: 3`, sig `39suvMcMTQeQoqPH2CD4StqZoDLD3Vr6c6ZaF1WBzuwBC1CGmtyBnhZ5WgoHXoVUnWn4FJo6vYnnwQjczJ51f7mF`, `version: 0`, slot `473542878`): produced `1` decoded swap accepted by the tracker (`INGESTED: 1`); credentialed live execution + pure-decoder cross-check reproduced it (`Exit code 0`).
  - `000004.json`–`000007.json` (`seq: 4`–`7`): retained HTTP `200` JSON-RPC error `-32015` responses (`transaction version 1` rejected against requests capped at `"maxSupportedTransactionVersion": 0`), recorded as `UNRESOLVED` / `TRANSACTION_UNAVAILABLE` (`RPC_ERROR` / `JSON_RPC_ERROR`).
- **Verification mode & qualification status**: Credential-free `--verify` exits **`2`** (`ANALYSIS_CREDENTIALS_NOT_SUPPLIED`)—it verifies manifests/retention/binding (`ACQUIRED_REPRODUCED`, `REPRODUCED`) but skips transaction-response re-analysis (`transaction analysis UNAVAILABLE`) and must **not** be reported as full transaction-analysis reproduction. **All qualification flags remain `false`.**
- **Proposed smallest Solana v1 (`SIMD-0385`) change before another live capture** (full audit in assessment §8.38.23):
  1. **Decoder (`RaydiumCpmmSwapDecoder.ts`)**: Extend `version` check (`"legacy" | 0 | 1`); branch `version === 1` separately in `resolveAccounts()` (SIMD-0385 has no `addressTableLookups` and empty `meta.loadedAddresses`, matching `"legacy"`, unlike the current `v0` `else` branch); validate `message.transactionConfig` (`UiTransactionConfig` `{ priorityFee, computeUnitLimit, loadedAccountsDataSizeLimit, heapSize }`, forbidden on `"legacy"`/`0`); ignore v1 `ComputeBudgetProgram` no-op instructions.
  2. **Adapter & Evidence Verifier (`RaydiumCpmmTransactionSourceAdapter.ts`, `cpmm-pool-observation-evidence.ts`)**: Keep `CPMM_GET_TRANSACTION_CONFIG` (`maxSupportedTransactionVersion: 0`) intact and add `CPMM_GET_TRANSACTION_V1_CONFIG` (`maxSupportedTransactionVersion: 1`), gating `expectedRequestBody` by evidence schema version (preserving schema v1/v2 `maxSupportedTransactionVersion: 0` so `cpmm-observation-03` does **not** fail with `MISMATCH:REQUEST_BODY`, while enforcing `1` on schema v3+).
  3. **Tests & Fixture Provenance**: Add regression tests preserving `"legacy"`/`0` + historical `03` replay, rejecting unknown/malformed versions or invalid `v1` fields, and testing a synthetic `SIMD-0385` `v1` payload. Note explicitly that `000004.json`–`000007.json` hold only `-32015` errors (zero v1 payload); synthetic `v1` test fixtures must never be presented—and relabelled `v0` fixtures must never be substituted—as genuine observed `v1` mainnet evidence.

## 15. Solana v1 (`SIMD-0385`) Compatibility: Implemented Offline

This implements the §14 design. Full detail is in assessment §8.38.24. All work was offline: no RPC, socket, credential read, live execution or operator packet. No capture was modified. All qualification flags remain `false`.

- **Request policy:**
  - `CPMM_GET_TRANSACTION_CONFIG` (cap `0`) is preserved for historical evidence.
  - New runs send `CPMM_GET_TRANSACTION_V1_CONFIG` (cap `1`), exported as `CPMM_RUN_TRANSACTION_REQUEST`.
  - The adapter's `maxSupportedTransactionVersion` is required, and response versions are bound to it: cap 0 accepts legacy/v0; cap 1 accepts legacy/v0/v1. A contradictory or unknown version is `UNRESOLVED` / `UNSUPPORTED_TRANSACTION_VERSION`.
- **Decoder:**
  - v1 is static-only: no `addressTableLookups`, and `loadedAddresses` empty.
  - `transactionConfig` must have exactly four keys, with `null` when unset; it is forbidden on legacy/v0.
  - SIMD-0385 limits are enforced: 12 signatures, 64 accounts, 64 instructions, 255 accounts per instruction, 4,096 bytes recomputed exactly, and the heap range.
  - Application limit: `priorityFee` must be at most `Number.MAX_SAFE_INTEGER`.
  - Sources are pinned: SIMD `6cc17538`, Agave `318c00ca` and solana-sdk `7b382f65`.
- **Evidence schemas:**
  - Schema 1: unbound, cap 0.
  - Schema 2: bound, cap 0 (for example, `cpmm-observation-03`).
  - Schema 3: bound, cap 1, with `transactionRequest` stated in the plan and the report. New runs seal schema 3.
  - Every acquisition-bound schema verifies its dependency. Unknown schemas and inconsistent manifest/report/context/plan policies are refused. The policy comes from the manifest and is never inferred from a response.
- **Historical verification:** credential-free verification of captures `01`–`03` is byte-identical before and after the change. Capture `03` still has five cap-0 requests matched and four retained `-32015` exchanges recorded as `RPC_ERROR` / `JSON_RPC_ERROR`. Its transaction analysis is still `UNAVAILABLE` without credentials, which is not full re-analysis.
- **Before any new capture:**
  - ~~Refresh the stale `adapter`/`decoder` component pins.~~ Done in a follow-up commit after independent review accepted `0d3e6de06b4ef384dd5e893f34db7ec52459fc5b`: both now pin `0d3e6de` (verified as the last commit changing each file); the other seven pins were checked and are current. No operator packet has been prepared.
  - Recompute the plan digests: the CLI plan now includes `transactionRequest`.
  - Prepare a separately approved operator packet.

  The v1 fixtures are **synthetic** and are not observed mainnet evidence.

## 16. Bounded Diagnostic Capture `cpmm-observation-04` & Retrospective v1 Retrieval Proposal

Independent review accepted `cpmm-observation-04` (`CYBERLEEK/WSOL`, `--profile extended`) as a **successful bounded diagnostic capture**. It ran at commit `161b24d4e326480338bbe137687067e07eb0be19` via `.tmp/runbooks/cpmm-observation-04-operator.ps1` (SHA-256 `6a0e83cb7fa3c641e89e3e2a41580a5b0eca9fd461923fc2f22b8e66092e7886`). Its approval is **consumed**. Full detail is in assessment §8.38.25.

- **Execution:**
  - Full `300 s` window (`2026-11-27T10:37:20.431Z`–`10:42:20.431Z`).
  - `3` HTTP requests (`2` acquisition, `1` `getTransaction`).
  - `1` WebSocket; `14`/`14` ping/pong; acknowledged unsubscribe; close `1000`; clean shutdown.
  - Wallet unchanged.
- **Evidence:**
  - Acquisition `dddaf814f672ffbf75386619789cdefc911cb17a2ac28216a4807946d8955801`: `VERIFIED` / `ACQUIRED_REPRODUCED`.
  - Observation `916c26ae6ebf15b84f23fcf38140596348b4cb04e1bc095a42bde3924c6783c0`: integrity `OK`, binding `REPRODUCED`.
  - Retention `COMPLETE`.
- **Result:**
  - One corroborated **BUY** from a **version-0** transaction: `1NzN8L6f…`, slot `474519283`, `10,315` lamports in for `683,735,286` base units out.
  - Ingested once; corroborated by the credentialed live re-derivation and an offline pure-decoder cross-check.
- **Policy exercised:** the cap-1 request policy (`maxSupportedTransactionVersion: 1`) and the schema-3 acquisition binding were exercised successfully.
- **Limitations:**
  - Credential-free `--verify` exits `2` (`ANALYSIS_CREDENTIALS_NOT_SUPPLIED`); this is **not** full transaction re-analysis.
  - Genuine v1 payload validation remains **open**: no v1 transaction has been observed.
  - All five qualification flags remain `false`.
- **Proposal, design only (assessment §8.38.26):**
  - What: one bounded retrospective cap-1 `getTransaction` for capture-03 signature `4XcLrDWBcAHkgmK8oF9PqeKitaJy1sNZG2xetTuL8EbazpGjexiCBo2BUGThoV2FgdG8h7AF58imedW2sjtBMimm` (slot `473543189`; `exchanges/000004.json` holds only the cap-0 request and the `-32015` error).
  - Limits: `1` request, `0` WebSocket, `0` retries or fallback, `10 s` timeout, `15 s` session, `256 KiB` response cap.
  - Evidence: sealed as separate supplemental evidence under `data/research/cpmm-retrospective-transactions/`, bound read-only to capture 03's verified manifests, exchange, notification and ledger record.
  - Isolation: never counted as fresh flow, never ingested, never modifying either capture.
  - Not authorized: no implementation, operator command, credential load, request, socket or rerun.

## 17. Retrospective Cap-1 Transaction Tool: Implemented Offline

The §16 design is implemented, with the review's corrections. Full detail is in assessment §8.38.27.

- **Files:** `backend/src/scripts/cpmm-retrospective-transaction.ts`, plus synthetic tests.
- **Not done:** no operator script, credential load, request, socket or execution. Captures and wallet are unchanged, and all qualification flags remain `false`.
- **Request:**
  - At most **one** cap-1 `getTransaction`, for the fixed capture-03 signature `4XcLrDWB…` (owner `SECURITY`, purpose `CPMM_RETROSPECTIVE_GET_TRANSACTION`).
  - Preflight binds capture 03 read-only (manifests, exchange, notification, ledger record, pool). A refusal sends nothing.
  - One absolute `15 s` deadline starts before the session. The `10 s` request timeout is capped by the remaining time, and at most `5 s` of settled cleanup follows.
  - Cancellation and clock failures prevent success through the final decision.
- **Analysis:**
  - Live analysis uses the accepted credential-aware analyzer.
  - Credential-free `--verify` replays the pure decoder plus strict envelope, id, signature, slot and request checks. It does not repeat the credential scan, and it cannot replay redacted, withheld or incomplete bytes.
- **Outcomes:**
  - A bound version-1 payload refused by the decoder stays `UNRESOLVED` and does not establish a decoder defect.
  - `TRANSACTION_FAILED` is separate.
  - JSON-RPC errors, including `-32015`, stay `RPC_ERROR`.
  - The source's version claim is compared only after identity and slot binding.
- **Evidence:** separate, exclusive-create supplemental bundles under `data/research/cpmm-retrospective-transactions/`. They are never fresh flow and never ingested.
- **Validation:**
  - 11/11 synthetic tests; 16/17 targeted mutations caught, and the 17th is equivalent (a redundant timeout cap).
  - The real dry run bound capture 03 (`VERIFIED`) and wrote nothing.
  - The handoff pin allowlist was extended exactly (13/13).
- **Before any execution:** a separate operator packet and explicit operator approval.

- **Review blockers on `989190d` reproduced and fixed** (assessment §8.38.28):
  - **Listener cleanup:** the terminal decision now runs after listener cleanup and re-checks cancellation (including the external signal) and the guarded clock.
  - **Response accounting:** the sealed response is checked against the bounded reader: body state, original/observed/stored bytes, and the 262,144-byte cap.
  - **Timing:** dispatch must be strictly before the deadline; start/dispatch/completion/end ordering and attempt/entry/response presence are checked.
  - **Validation:** 14/14 tests; 26/26 targeted mutations caught after a clean baseline.
  - **Not done:** no operator packet or execution.
- **Two remaining cases on `641ee35` reproduced and fixed** (assessment §8.38.29):
  - **Final clock read:** the terminal decision reads the guarded clock before sampling internal and external cancellation.
  - **Overflow prefix:** `PARTIAL_OVERFLOW` must retain exactly 262,144 original bytes, as the bounded reader does.
  - **Validation:** 16/16 tests; 28/28 targeted mutations caught after an exit-0 baseline.
  - **Not done:** no operator packet or execution.

## 18. Retrospective Retrieval `cpmm-retrospective-tx-01` & Witnessed-History Proposal

Independent review accepted `cpmm-retrospective-tx-01`. It ran once at commit `facddd85e7f4b0c59ae6419e693b350dafac9201` via `.tmp/runbooks/cpmm-retrospective-tx-01-operator.ps1` (SHA-256 `414bb7cf9eb31aae02fb1063afe4f88cc3aa260353f9baa60de7983f7a3755e3`). Full detail is in assessment §8.38.30.

- **Evidence:** manifest SHA-256 `5493be0be933cf26845e6c307f23e4bd9d0434e5d542e86b30478872b403e92f` under `data/research/cpmm-retrospective-transactions/cpmm-retrospective-tx-01`.
- **Request:** exactly **one** HTTP request: a cap-1 `getTransaction` (owner `SECURITY`), completed in 137 ms.
- **Response:** complete **24,580 bytes**, stored unredacted. It is a **version-1** transaction with the expected signature `4XcLrDWB…` at slot `473543189` (`meta.err: null`, static accounts only, all four `transactionConfig` keys present).
- **Result:** one historical **SELL** (`4,400,618,230,899` base units in, `83,488,739` lamports out), decoder logs `CORROBORATED`. This is the first observed genuine v1 payload, and the v1 path decoded it exactly. Broader v1 coverage is still not established.
- **Verification:** integrity `OK`, source `VERIFIED`, replay `REPRODUCED`, offline `--verify` exit `0`. The credential-aware scan is not repeated offline.
- **Unchanged:** no fresh flow and no ingestion. The one-request approval is **consumed**. Captures `03` and `04` and their recorded outcomes are unchanged (capture 03's `000004.json` is still `RPC_ERROR` / `JSON_RPC_ERROR`). The wallet is unchanged, and all qualification flags remain `false`.
- **Proposal, design only (assessment §8.38.31):** CPMM-bound witnessed history and on-chain cutoff evidence, as an isolated, unwired first slice (`CpmmWitnessedHistory.ts`).
  - Cutoff: a sealed `getSlot` → `getBlockTime(slot)` pair.
  - History: then at most 3 newest-first `getSignaturesForAddress` pages (`limit: 20`, `minContextSlot` = cutoff slot, `before` cursors) until a bound anchor appears.
  - Bounds: at most 5 requests, one 30 s deadline, no retries or `until`.
  - Reuse: the AMM enumerator's contract semantics, the evaluator's cutoff rules and assumptions, and the activity check's page analyzer, all unchanged. No AMM v4 context is spoofed.
  - Use: it supplies the CPMM ledger's existing cutoff input and a signature set for a later reconciliation evaluator.
  - Limits: the evidence stays provider-relative, never cryptographic completeness.
  - Not authorized: no implementation, operator command, credential load, request, socket or rerun.

## 19. Step 7 Slice 1 Contract: Witnessed History and Cutoff (For Review)

The implementation contract for the isolated history/cutoff slice is in [`cpmm-witnessed-history-step7-contract.md`](cpmm-witnessed-history-step7-contract.md) (assessment §8.38.32). It covers:

- sequence-based exchange ownership without changing `PaperRequestSession`;
- verified versus supplied facts;
- exact same-slot, null-time and window-boundary rules;
- the bootstrap as a separate one-request operation;
- portable synthetic fixtures.

It was revised after review (contract §11): the bootstrap and enumeration limits are accepted as offline implementation limits only, the null-time rule is simplified, and exactly-once sequence accounting, refusal of overlapping operations, bounded waiting and the final decision boundary are added.

**Status**: offline implementation accepted by independent review through `e96966d` and integrated into `main` (unwired, synthetic tests only; not a live approval). Contract §12 and §13 record the commits, the review fixes and the limitations. There is no operator command for it. Nothing here authorizes a request, credential load or live run.

## 20. Step 7 Slice 2 Contract: History Evidence and Observation Linkage (For Review)

The contract for sealing and verifying history evidence, and for linking it to observation evidence, is in [`cpmm-history-evidence-step7-slice2-contract.md`](cpmm-history-evidence-step7-slice2-contract.md) (assessment §8.38.33). It proposes three separately reviewed stages: minimal collector metadata, a separate history bundle sealer and verifier, and observation evidence schema 4 linking history bundles by manifest digest. Stage 0 (additive collector metadata) is accepted after independent review at `cfa8683`. Stage A (the history bundle sealer and offline verifier) is accepted after independent review through `3edb5d9`; stage B (observation evidence schema 4 and its history linkage) is accepted after independent review through `2b1ee90`. Nothing is wired, run or authorized by slice 2. There is no operator command for it.

## 21. Step 7 Slice 3 Contract: Bounded Window Reconciliation (For Review)

The contract for reconciling one CPMM observation window against linked, verified history evidence is in [`cpmm-window-reconciliation-step7-slice3-contract.md`](cpmm-window-reconciliation-step7-slice3-contract.md) (assessment §8.38.34). Review accepted its architecture and defaults, and the isolated, unwired evaluator is accepted after independent review through `1fac369`. Nothing is wired, run or authorized by it, and there is no operator command for it.

## 22. Step 7 CPMM Paper-Only Flow Policy Contract (For Review)

The contract for deriving paper-only buy and sell counts from fully reconciled, nonempty CPMM windows is in [`cpmm-paper-flow-policy-step7-contract.md`](cpmm-paper-flow-policy-step7-contract.md) (assessment §8.38.35). Review accepted its direction and decisions, and the isolated, unwired policy is accepted after independent review through `9cd15fd`. Nothing is wired, run or authorized by it, and there is no operator command for it.

## 23. Step 7 CPMM Active-Window Composition Contract (For Review)

The draft contract for composing one bounded, active-only CPMM observation with history, reconciliation and the paper-flow policy is in [`cpmm-active-window-composition-step7-contract.md`](cpmm-active-window-composition-step7-contract.md) (assessment §8.38.36). Revision 2's offline implementation is accepted after independent review through `56120d3`, which is offline acceptance only and not live authorization: the bounded optional run hooks, the composition, the decision snapshot, the result sealer and verifier, and the separate proposed profile (contract §13). The result-evidence fixes for the review of `2414c8f` (claim binding, sealer confinement, credential-free source checks) are recorded in contract §13.1. The proposed profile is for offline use only. Nothing is wired to a CLI, run live or authorized by it, there is no operator command for it, and neither profile in §4 is changed by it.

## 24. Step 7 CPMM Active-Window Composition CLI (Offline Accepted)

The thin composition CLI is accepted offline after independent review through `921d14a` ([`cpmm-active-window-cli-step7-contract.md`](cpmm-active-window-cli-step7-contract.md), assessment §8.38.37). This is offline acceptance only and does not authorize any live run, operator packet, or credential load. It reuses the accepted composition and verifier, and the observation CLI in §1–§8 is unchanged. Only the commands below may be used. This runbook gives no live command: `--live` exists only so that the acquiring path can be tested offline with injected dependencies, and it is not operator approval.

**Help** (nothing loaded or written):

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-active-window.ts --help
```

**Dry run** (no configuration, credential, `fetch` or `ws`; nothing written). It prints the complete plan and its SHA-256 digest:

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-active-window.ts --pool <POOL> --mint <MINT> --run-id <RUN_ID>
```

**Verify a sealed result** (read-only; nothing written). Give one directory for each role the result marks present.

- Without `--analysis-credentials` it loads no configuration, still checks sources, links, roles and claims, and exits 2 when only the transaction analysis is unavailable.
- With `--analysis-credentials` it reads `SOLANA_RPC_URL` (https) from the configuration for the analysis only. It never prints it, and makes no request.

```bash
node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-active-window.ts --verify data/research/cpmm-active-window-results/<RUN_ID> --acquisition-dir data/research/cpmm-acquisitions/<RUN_ID> --bootstrap-dir data/research/cpmm-history/<RUN_ID>-bootstrap --enumeration-dir data/research/cpmm-history/<RUN_ID>-enumeration --observation-dir data/research/cpmm-observations/<RUN_ID>
```

**Exit codes**:

| Code | Meaning                                                                         |
| ---- | ------------------------------------------------------------------------------- |
| 0    | A verified decided result, eligible or policy-refused, or an informational mode |
| 1    | Invalid                                                                         |
| 2    | Limited                                                                         |
| 3    | A partial run or an operational failure                                         |
| 4    | Not verified                                                                    |
| 5    | Not sealed                                                                      |
| 6    | Cancelled                                                                       |
| 7    | A listener could not be removed, otherwise 0 or 2                               |

Eligibility is never encoded in the exit code: read the report's "verified after capture, as of D" section (`NOT_VERIFIED` or `NOT_AVAILABLE` on invalid or limited evidence, never a positive claim; unknown manifest outcomes project to `UNKNOWN`). No answer is available at decision time.

## 25. Step 7 CPMM Active-Window CLI Offline Rehearsal (Offline Accepted)

The offline rehearsal review packet for the combined CLI under `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` is accepted offline through `810d147` (142 affected tests, pin check, and recorded digests passed; corrected for exact `29 / 30` HTTP accounting in `RH02` and `NOT_READ` HTTP 429 non-disclosure in `RH04`) and recorded in [`cpmm-active-window-cli-rehearsal-packet.md`](cpmm-active-window-cli-rehearsal-packet.md) (assessment §8.38.38). It uses synthetic dependencies only (`CL01`–`CL18`, `RH01`–`RH05`) and leaves runtime logic, profiles, limits, wallet, and operator permissions unchanged. It authorizes no live run or operator packet.

## 26. Live Composition Capture `cpmm-active-window-01` Outcome & Next Nonempty Proposal (Step 7 Incomplete)

The approved `cpmm-active-window-01` execution on `CYBERLEEK/WSOL` (`G8kgi7aUpeX8EVR8VMkrth9SKEv5BietWC33UjAiiMGh` / `ApZuxdpzMrbEYTGEzeY9afh5pj9d6qPRJCTgQYiipbKg`, plan `913ca41252c888c70c914b4f631fe8a9b09be6b4562a05b6f99fecdd42002306`) is reviewed offline, its `.tmp/runbooks/cpmm-active-window-01-operator.ps1` approval is **consumed**, and all existing code, limits, credentials, wallet, captures, and scripts remain unchanged (assessment §8.38.39):

- **Manifest SHA-256 Digests** (`0` missing/mismatched files across all five manifests):
  - Acquisition: `2f1dd39dab6c0d22e2b5cfb8fb2f7e335064a134b0fed969234a98f3d973a6ea`
  - Bootstrap: `c721ba9c1c2bd912bc4471b7b4b8d742e813e8e9ab3c8f917203676339d19eb5`
  - Enumeration: `914039f2000d44367cc3d7d625ea90151c45bc082a919fa2ca1bfb818b2ee49c`
  - Observation: `3e12f346ee120fb3bac7a4bb25dd80162fa976bf96b2b2e702a1fe07d915994e`
  - Result: `3e1e757e850d5cacf3962fe97778e755e166919ebc44942aa36918a092cdce2f`
- **Operational vs Policy vs Verification Outcomes**:
  - **Operational success**: Bootstrap preceded observation (`01:28:40.637Z`, anchoring `4Z2r...` with `blockTime` `01:23:13.000Z`, `327.637 s` before bootstrap completion), followed by a clean five-minute WS observation (`2026-12-01T01:28:40.657Z`–`01:33:40.796Z`, `tAck = 01:28:41.138Z`, enumeration started `01:29:46.152Z` >= `tAck + 65 s`, `300,139 ms`, close `1000`, `14` pings/`14` pongs), `6` `SOLANA_RPC` HTTP attempts (`2` acq + `1` boot + `3` enum, `0` tx retrievals), `0` accepted notifications, clean shutdown, and `COMPLETE` retention (`35` stored payloads).
  - **Policy refusal**: Window `W = [cutoffBlockTimeMs - 60,000, cutoffBlockTimeMs) = [01:28:45.000Z, 01:29:45.000Z)` (`cutoffSlot: 475980903`) had `0` observed matching records and `0` accepted notifications (without claiming complete market history), yielding `DECIDED_REFUSED` / `QUIET_WINDOW_POLICY_PENDING` (with `PAPER_FLOW_REFUSED`), `paperOnlyFlowEligible: false`, `counts: null`, and all qualification/admission flags `false`.
  - **Verification distinction**: Live `--live` verification returned `VERIFIED` (exit `0`), whereas credential-free `--verify` returned expected `ANALYSIS_UNAVAILABLE` / exit `2` (`ANALYSIS_CREDENTIALS_NOT_SUPPLIED`).
- **Step 7 Status & Minimal Proposal for One Nonempty Reconciled Window**: Step 7 remains **incomplete** (quiet/refusal path validated only). Without changing limits or quiet-window policy: (1) perform read-only public market triage (no credentials/RPC); (2) seek separate approval for a fresh single-page `cpmm-pool-activity-check.ts` check (**address-activity metadata only**—no transaction versions or confirmed swaps); and (3) require heuristic compatibility with unchanged bounds: bootstrap precedes observation, enumeration begins no earlier than `tAck + 65 seconds`, and `W = [cutoffBlockTimeMs - 60,000, cutoffBlockTimeMs)`; **at most `22` transaction retrieval attempts, zero retries**, across the **entire `300`-second observation** (a sustained `10`-second cadence / ~`30` arrivals would exceed `22`); avoid bursts overflowing `owner.maxOutstandingResolutions = 4` under `2,500 ms` pacing; and recognize the `60`-record enumeration capacity (`3` pages) includes the anchor plus newer/post-cutoff records, so reaching the anchor is not guaranteed. All criteria are non-guarantee heuristics. No executable operator packet is prepared.

## 27. Public Market Shortlist for Next Bounded Test (`2026-12-01T02:06:03Z`–`02:06:20Z`)

Non-credentialed public market metadata only (`api-v3.raydium.io`, `api.dexscreener.com`, `api.geckoterminal.com`; zero Helius/Solana RPC calls; full details in assessment §8.38.40). All values below are **public-source claims**, distinct from on-chain verified facts:

1. **`CEO` / `WSOL`** (`BEkAQKhTwmozKZcswjDmpq7eg1Gk4hm3nfoH6XgPHAPb`, mint `FfpFYBVWHHHmAvh67A1xrQxZNGvURSvMzUjyFNPfLoat`) — **Recommended for one separately reviewed single-page metadata check**: Raydium `Standard` / `CPMM` (`0.01` fee, `burnPercent: 99.99`, TVL `$92,286.79`); DexScreener `m5: 6`, `h1: 77` (`~1.28`/min, `~6.4`/5m), `h6: 620`, `h24: 4,420`; GeckoTerminal `m5: 2`, `m15: 9`, `m30: 34`, `h1: 71` (`48` unique traders). Best headroom under `22` retrievals / `4` outstanding handoffs, though `~2`-day age, tapering from `h24`, `m5 = 2–6` quiet-window risk, and unknown non-swap/failed txs or `maxPerSlot` bursts apply.
2. **`STEADY` / `WSOL`** (`FA2wage4WKTwYgtPmkaxsegNYze7Anje4bYzZLHyMTkA`, mint `AvvXpCVph4PtJ5urfhetPkdZYh8o4uW7CawUA2MK8hFT`): Raydium `Standard` / `CPMM` (`0.0205` fee, TVL `$100,084.97`); DexScreener `m5: 9`, `h1: 116`, `h6: 1,165`, `h24: 5,657`; GeckoTerminal `m5: 10`, `h1: 119` (`79` unique traders). Tight headroom vs `22` retrievals if `h6`/`h24` pace (`~16–20`/5m) resumes plus `2.05%` fee.
3. **`USELESS` / `WSOL`** (`Q2sPHPdUWFMg7M7wwrQKLrn619cAucfRsmhVJffodSp`, mint `Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk`): Raydium `Standard` / `CPMM` (`0.0025` fee, TVL `$2,497,451.27`); DexScreener `m5: 27` (rose from `18` at `02:05:19Z`), `h1: 139`, `h6: 1,056`, `h24: 4,417`; GeckoTerminal `m5: 27` (`3` buys/`3` buyers, `24` sells/`3` sellers). Deepest TVL/maturity, but live `m5 = 27` burst already exceeded `22` retrievals in `300 s`.

No future activity, completeness, or eligibility is promised, and no operator packet is created.

## 28. Accepted Pre-Capture Check: `cpmm-activity-check-03` (`STEADY/WSOL`)

Following refreshed public DexScreener metadata (`2026-12-01T02:13:16Z`) reporting five-minute swaps of `CEO 20`, `STEADY 10`, and `USELESS 14` (preserving the §27 shortlist as a dated historical observation), approved single-page metadata check `cpmm-activity-check-03` on `STEADY/WSOL` (`FA2wage4WKTwYgtPmkaxsegNYze7Anje4bYzZLHyMTkA`, context mint `AvvXpCVph4PtJ5urfhetPkdZYh8o4uW7CawUA2MK8hFT`) executed at pinned commit `492a7a7768fbcd864229f787f2ecb5b0da0dd3e7` via `.tmp/runbooks/cpmm-activity-check-03-operator.ps1` (SHA-256 `20e83e32ab83658c10852b5a9ab5e06a0c58f64df707f8c816edd8346a4c25fa`) and was reviewed offline (assessment §8.38.41). That metadata-check approval is now **consumed**.

- **Verified Bundle & Result**: `data/research/cpmm-activity-checks/cpmm-activity-check-03`, manifest `evidence-manifest.json` SHA-256 `7b20f101b7fdbba2d8738bee5360f30e9ac912f5d738fe3b9d28f86198045b01`; `cpmm-pool-activity-check.ts --verify` exited `0` (`PAGE_RECEIVED`, `Integrity: OK`, `REPRODUCED`).
- **Observed Page Metadata**: `20` successful records (`0` failed, `0` null-`blockTime`), newest age `9` seconds (`03:06:30Z` at check start `03:06:39.316Z`), timestamps spanning `310` seconds (`03:01:20Z`–`03:06:30Z`), `maxPerSlot = 1` (`20` distinct slots), with `6` records within a `10`-second span (`03:01:42Z`–`03:01:52Z`) and a `113`-second gap (`03:03:29Z`–`03:05:22Z`).
- **Non-certification**: These are address-activity metadata observations only—never decoded swaps, streaming arrival times, complete history (`POTENTIALLY_TRUNCATED`), or certified capture suitability (all nine `nonCertifications` flags remain `false`). No live capture is authorized without separate packet review and approval.

## 29. Live Composition Capture `cpmm-active-window-02` Outcome (`STEADY/WSOL`, Burst Overflow) & Minimal Burst-Handling Design

The approved `cpmm-active-window-02` run (`STEADY/WSOL`, `FA2wage4WKTwYgtPmkaxsegNYze7Anje4bYzZLHyMTkA` / `AvvXpCVph4PtJ5urfhetPkdZYh8o4uW7CawUA2MK8hFT`, plan `bfdc5a431f83a3b56338ef7e06af22d98210b9d00c11c732262098e194a115b1`) is reviewed offline, its `.tmp/runbooks/cpmm-active-window-02-operator.ps1` (`63a977d28082644b378f42a63358a90e77c6dd69137910799980150a81d61ece`) approval is **consumed**, and Step 7 remains **incomplete** (assessment §8.38.42):

- **Sealed Manifests (`4` reached bundles, `0` missing / `0` mismatched; Enumeration `NOT_REACHED`)**:
  - Acquisition: `b14f24b052ad56b5e22cd02ce66409c83f59371491b79206c7d8c6e4ad1a7ba0`
  - Bootstrap: `d92f2f1befaf685b9cd5224698d38a6bf2531c90066adb10bb5db05c8fd618f8`
  - Observation: `0298d693f2b2e9a5804f4263f6fce232d66a6504d7a5e67a5b876995cca2b86e`
  - Result: `e68ef2120d202f74295a05a98c18398ea9639d83ab98618d510aaf0dfdecbd85`
- **Outcome Separation**:
  - **Evidence intact**: Clean sealing (`LIVE` `VERIFIED`, `COMPLETE` retention with `27` stored payloads, `SETTLED` cleanup at `closeCode: 1000`, `0` late activity).
  - **Operational failure**: Ended at `16,891 ms` (~`16.9 s`, `03:29:33.672Z`–`03:29:50.563Z`, settled `50.699Z`) with `OBSERVATION_ENDED_BEFORE_DECISION` / `PROCESSING_OVERFLOW:OUTSTANDING_LIMIT` (live exit `3`, preserved over credential-free `--verify` exit `2` `ANALYSIS_UNAVAILABLE`). `5` HTTP attempts (`2` acq, `1` boot, `2` `getTransaction`), `7` accepted notifications (`3` reporting transaction errors; `6` arrived in `243 ms`), `6` accounting calls (`1` `INGESTED` swap, `1` `POLICY_PENDING` no-target swap, `4` `UNRESOLVED` after cancellation), and `1` explicitly unprocessed `CAPACITY` record (frame `8`).
  - **Eligibility unavailable**: No enumeration or decision `D`; `counts: null`, `paperOnlyFlowEligible: false`, refusals `["NOT_EVALUATED:SOURCE_ABSENT", "RUN_NOT_SUCCEEDED", "SOURCE_ABSENT:ENUMERATION"]`.
- **Offline Reproduction & Minimal Proposal**: Reproduced deterministically in a scratch offline harness with real owner/session modules (`16,891 ms`, `5` HTTP attempts, `7` notifications, `1` `INGESTED`, `1` `POLICY_PENDING`, `4` `UNRESOLVED`, `1` `CAPACITY` overflow). Minimal design proposal (docs only; limits/code unchanged): insert a **bounded pre-handoff FIFO queue** (`maxQueuedResolutions = 8`, `maxQueueWaitMs = 20,000 ms`) in `CpmmPoolConnectionOwner` while keeping `maxOutstandingResolutions = 4` and `2,500 ms` RPC pacing unchanged, accounting every accepted/queued/drained/abandoned notification (`drop = 0`), requiring queue drainage before `D`, and keeping `failedTransaction: UNREVIEWED`, `noTargetSwap: UNREVIEWED`, `quietWindow: UNREVIEWED`, and `activeWindow: UNREVIEWED` strictly pending and blocking. No runtime edits, new packet, or rerun is authorized.

## 30. Step 7 Bounded Pre-Handoff Burst Queue Implementation-Ready Contract (Design Only)

The revised implementation-ready contract for opt-in bounded burst queuing (`8`-entry FIFO, `20,000 ms` max queue wait, `4` active resolutions, `2,500 ms` pacing, `22` tx / `30` HTTP, `maxRetainedUnprocessed = 16`) is documented in [`cpmm-bounded-burst-queue-contract.md`](cpmm-bounded-burst-queue-contract.md) (assessment §8.38.43). It preserves queue-disabled legacy behavior, `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` (`cfbf15f9...`), schemas `1–4`, and blocking `quietWindow`/`noTargetSwap`/`failedTransaction` policies while specifying Stage A–C modules, schema `5`, `ownerStatus()` boundary checks at `D`, component pins, and full offline tests. No runtime edits, packet, or capture is authorized.

## 31. Stage A Bounded Pre-Handoff Owner Queue Implementation (`codex/step7-bounded-queue-owner`)

Stage A is **independently accepted** through `39398ec26179b5a2762fd5db9cca0f45f321dfc0` (`308` affected tests, `5` retained review probes, typecheck, ESLint, Prettier, and pin validation passed) in `backend/src/candidate-scanner/CpmmPoolConnectionOwner.ts` and `backend/src/candidate-scanner/CpmmPoolConnectionOwner.test.ts` on `codex/step7-bounded-queue-owner` (from `c79ca5466fc32fe00640bdb6f47c27bb17743643`; assessment §8.38.44–§8.38.46):

- **Delivered**: Queue disabled by default (preserving legacy `OUTSTANDING_LIMIT` behavior and legacy `handoff` shape); opt-in `pendingQueue` (`8`-entry FIFO, `20,000 ms` absolute wait, `128`-entry transition bound, `maxRetainedUnprocessed >= maxQueuedResolutions + 1`); autonomous head expiry via `armWake`; closed dequeue-boundary verification (`verifyDequeueBoundary` re-observes via `observe()`, takes guarded `now`, checks `nestedAdvanceRequests` reentrancy, cancellation, `pendingQueue[0]` identity, and deadlines with no trailing external reads before `shift()`/`dispatchToLedger()`); atomic counter/transition updates around clock callbacks (`finishAccountOutcome` and sync-throw `catch` without stranding cleanup); normal `OBSERVATION_COMPLETED` drain without reopening intake vs abnormal termination abandonment; frozen zero-side-effect `getReadinessSnapshot()`; preservation of original receipt metadata, duplicates, and failed-tx claims; `74/74` offline owner tests (`O1`–`O38f`, `Q1`–`Q12`, `3` `REVIEW` regressions, and `4` `FINAL_BOUNDARY` cases/controls, assessment §8.38.44–§8.38.46) passing.
- **Explicitly Deferred (Stages B & C)**: Run-core wiring (`cpmm-pool-observation-run.ts`), schema `5` (`cpmm-pool-observation-evidence.ts`), `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2` and boundary readiness checks at `D` (`cpmm-active-window-composition.ts`, `cpmm-active-window-result-evidence.ts`), CLI selectors, and refreshing `CPMM_OBSERVATION_COMPONENT_VERSIONS` / `CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_VERSIONS` (whose `owner` pin `"446eec4"` remains stale against Stage A commits until Stage C). Step 7 remains incomplete; no live run or packet is authorized.

## 32. Stage B Run-Core Queue Plumbing & Schema 5 Evidence (`codex/step7-bounded-queue-owner`)

Stage B is **independently accepted through `b302602a90eeddac7feb4c8a1dd49c097f5d37c5`** on `codex/step7-bounded-queue-owner` (`backend/src/scripts/cpmm-pool-observation-run.ts`, `backend/src/scripts/cpmm-pool-observation-evidence.ts`, and their synthetic test suites; assessment §8.38.47–§8.38.49):

- **Delivered**: Pre-start validation and wiring of optional `limits.pendingQueue` into `CpmmPoolConnectionOwner` and `run-plan.json` (with queue-disabled default preserved); frozen `duringObservation.ownerStatus()` readiness snapshot accessor without mutable owner exposure; `CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION = 5` (standalone `BASE_MANIFEST_KEYS` or optional `LINKED_MANIFEST_KEYS` + `historyDirs`), preserving schemas `1`–`4`, `V1` profiles/digests, and `maxSupportedTransactionVersion: 1`; `checkOwnerQueueStructure` structural verification of FIFO non-overtaking, original `receivedAtMs`, immutable deadlines, pre-expiry dispatch, causal receipt/lifecycle/partial-exchange chronology (evaluating known dispatch/completion facts independently, preserving duplicates, throws/rejections, cancellations, and non-HTTP outcomes, limiting proof when timing is missing, and flagging prefix contradictions even in truncated logs where `ACCOUNT_SETTLED` is dropped), partitioned queued vs never-queued `OWNERSHIP_LOST` conservation (complete and truncated), exceptions (`ACCOUNT_THREW`, `ACCOUNT_REJECTED`), abandonment, and `ledger.calls` cross-checks; separation of integrity (`ok`), truncated retention (`OWNER_QUEUE_TRANSITIONS_TRUNCATED` -> `queueProofAvailable: false`, `frontierComplete: false`), `MISMATCH` contradictions, and run failure outcomes; offline suites (`42/42` in `cpmm-pool-observation-run.test.ts` and `107/107` in `cpmm-pool-observation-evidence.test.ts`, including `Q5`–`Q14` review regressions, partial-timing controls, and truncated-log mutations).
- **Stage C (independently accepted offline)**: implementation `c78413994476f0c00ee1997e9346802a71871d1f` and pin refresh `34dcb2734fe4f8ce8e223f6f06223e44637aa3ea` were accepted. The active-window CLI defaults to `--profile v1` (linked observation schema 4, decision state 1); `--profile v2` opts into linked observation schema 5 and decision state 2. The verifier checks the complete queue prefix and pending work at the guarded decision time. The separate V2 rehearsal uses only synthetic dependencies. Help, dry run and verification do not authorize a live run. Live runs and operator packets remain deferred.

## 33. Live Composition Capture `cpmm-active-window-04` (`STEADY/WSOL`, V2): First Eligible Nonempty Window (Approval Consumed)

Independent review accepts `cpmm-active-window-04` as a successful bounded, nonempty, reconciled live paper-flow window (assessment §8.38.50). The run used `--profile v2` (`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2`, queue enabled) on `STEADY/WSOL` (pool `FA2wage4WKTwYgtPmkaxsegNYze7Anje4bYzZLHyMTkA`, mint `AvvXpCVph4PtJ5urfhetPkdZYh8o4uW7CawUA2MK8hFT`) at `ef504ccc597631e550828c1923a2a6ee6ddde037` through `.tmp/aw04-packet/cpmm-active-window-04-operator.ps1` (`e37533f0525d018c2e472f53691f6452ecad22e5db50fd21db668c09930b35f6`; live plan `3f4993b913b62d976890c19401bd3edf0e66fcf59114bee542d41ef9dad846d6`). The run 04 approval is **consumed**; `.tmp/aw04-packet/attempt.started` (empty, created `2026-12-04T21:35:59.486Z`) is preserved and must not be deleted.

- **Sealed manifests** (all listed files re-hashed offline: `0` missing, `0` mismatched):
  - Acquisition (`7/7`): `f905c68c868a4935db846d6a60c2d4cdb32904336ba040ef160bcf82dee9fbff`
  - Bootstrap (`6/6`): `1dc9ceb1fc2a5fdbd0071dde633dea001c2b15213d4fbcb4c32e4b2563cabb72`
  - Enumeration (`8/8`): `6081b84b60c8a6ce3859806c32f5f6cc72ec52cf395f6bf81a297fd47503c15f`
  - Observation (`15/15`, schema `5`, `WINDOW_SCOPED_FAILURES_V1`): `8a9012f9fdd4d05167e787728c809fbfd6973c5c9bebf37c94269608e6f7a2a4`
  - Result (`3/3`, manifest version `2`): `93f8ce69c41dd1183cff692d7c56e30f5b963208dd38e0b1f26c6bf69f59a059`
- **Outcome**: `DECIDED_PAPER_FLOW_ELIGIBLE`, live exit `0`. Selected window `W = [21:36:10.000Z, 21:37:10.000Z)` (cutoff slot `477527229`): `0` BUYs, `1` SELL (`dd8q56pX...vHtY`, slot `477527217`, version `0`), flow ratio `0`, no reconciliation blockers. `D = 21:37:15.998Z`, decision age `2,525 ms` (limit `15,000`), decision-state checks `CONSISTENT`.
- **Requests**: `9` `SOLANA_RPC` HTTP attempts, all `200` and complete (`2` acquisition, `1` bootstrap, `3` enumeration, `3` `getTransaction`; `7` before `D`, `2` after), `0` on other lanes; `1` WebSocket, `3` accepted notifications, `14` pings / `14` pongs, close `1000`, clean shutdown and `SETTLED` cleanup. Queue enabled but unused (`0` enqueued, `3` direct starts).
- **After the window**: a version-`1` BUY (`5gieYcC8...mXKmWs`) decoded successfully but is outside the decision window; another post-cutoff transaction (`4ZtJ3iqu...kUrx`) remains `UNSUPPORTED_INSTRUCTION`. Neither affects the decision.
- **Verification**: in-run verification `VERIFIED`/`REPRODUCED` for all four sources. Independent credential-free `--verify` exits `2` with only `ANALYSIS_CREDENTIALS_NOT_SUPPLIED`. Independent pure decoding reproduced the in-window SELL. Eligibility was computed after sealing, as of `D`; no answer was available at `D`, and `D` remains a supplied assertion bounded by the consistent interval `[21:37:15.997Z, 21:37:58.393Z)`.
- **Retention**: complete (`44` observation payloads, `0` redacted, withheld or omitted). The bundles live under the git-ignored `data/research/`; they are local-only and must be preserved.
- **Not established**: all qualification and admission flags remain `false`. No LP, mint-authority or token-security evidence was collected, so this window cannot be qualified retroactively. One window says nothing about strategy thresholds.

## 34. Remaining Step 7 Milestones & Stage 4a LP/Security Evidence Contract (Revision 2, For Review)

The remaining inventory is in assessment §8.38.51. The quiet-window, no-target-swap and in-window failed-transaction policies block only windows that invoke them, not the accepted active-window path. Automatic creation discovery (Stage 5) is not required for a fixed-target paper pilot. Eligibility remains computed after sealing, as of `D`. The next proposed slice is revision 2 of [`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md) (assessment §8.38.52): pure, offline, unwired CPMM LP evidence with strict LP account guards in front of the accepted mint parser, and a CPMM security context that evaluates raw LP evidence at its own target and `D` and requires completion times at or before `D` for every component. From pinned source `b3187ae` it proposes the holder-burn-only method (`burned = lp_supply - 100 - lpMintSupply`, qualified when `100 * burned >= 90 * (lp_supply - 100)`) and the expected LP mint (PDA, SPL Token, decimals `9`, CPMM authority, no freeze authority). Whether RugCheck and the bundler proxy are required stays open, so its aggregate never reports all security requirements complete. No implementation, request, profile, packet or capture is authorized.

## 35. Stage 4a LP and Security Evaluators (Implemented, Accepted)

Review accepted contract revision 2 (`18ccf8f`), including the holder-burn-only LP method and the expected LP mint. Stage 4a is implemented as pure, offline, unwired modules, and independent review accepted the implementation through `6916c4857b7b5738c2fd4b718e83fda2a37372c2` (assessment §8.38.53): `RaydiumCpmmLpEvidence.ts` and `CpmmPaperSecurityContext.ts`, with tests in the guarded CPMM selection. Implementation clarifications are recorded in §0 of [`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md). Operators have nothing new to run: there is no request, profile, packet, capture or CLI change, and the LP mint account is still not acquired. Sealing (S4b) and retrieval inside the run (S4c, with a limits review) come next.

## 36. Stage 4b Security Evidence Sealing Contract (Revision 2, Accepted for Implementation)

Stage 4a is integrated on `main` at `a8ea43e` (assessment §8.38.53). The next slice is proposed in [`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md) (assessment §8.38.54): a sealer and read-only verifier that would keep one CPMM security evaluation's requests, responses and ledger entries under `data/research/cpmm-security/<bundleId>/`, recompute the Stage 4a LP and authority result from the retained bytes, and report integrity, retention and recomputation separately. Revision 2 adds component-aware credential handling (clean jsonParsed mint responses are kept; encoded account bytes are still decoded and scanned), full transport and ledger timing checks, and rules that keep contradictions provable from request metadata when a response body is withheld. It is design only. Operators have nothing new to run: no request, profile, packet, capture or CLI change, and no credential handling changes. Retrieval inside the run stays in Stage 4c.

## 37. Stage 4b Security Evidence Sealer and Verifier (Implemented, Accepted, Integrated)

Review accepted contract revision 2 (`ca9a85c`) for offline implementation; revision 3 records its six decisions and the implementation (assessment §8.38.55). `backend/src/scripts/cpmm-security-evidence.ts` can seal one CPMM security evaluation's exchanges and ledger under `data/research/cpmm-security/<bundleId>/` and verify a bundle read-only by recomputing the Stage 4a result from retained bytes. Nothing calls it yet. Operators have nothing new to run: no request, profile, packet, capture, CLI or credential-handling change, and no bundle exists. Retrieval inside the run, with session limits bound to a reviewed profile identifier and limits digest, stays in Stage 4c.

Review accepted Stage 4b at `e911753`, which is now on `main` (fast-forward from `a8ea43e`; Windows, Ubuntu and CodeQL passed, assessment §8.38.55). Nothing changes for operators: the sealer and verifier are not called by any run or CLI.

## 38. Stage 4c Security Retrieval and Budget Contract (Revision 3, For Review)

[`cpmm-security-retrieval-budget-step7-stage4c-contract.md`](cpmm-security-retrieval-budget-step7-stage4c-contract.md) (assessment §8.38.56) proposes retrieving the LP batch and the mint account inside an active-window run, after the enumeration cutoff and before `D`, under a proposed `--profile v3` (`32` `SOLANA_RPC` attempts: `8` reserved, `2` security, `22` transactions; RugCheck and Solana Tracker disabled while T3 is open), then sealing them with Stage 4b and linking the bundle from the result, verified with `--verify --security-dir` (which also checks that the security bundle's session ledger agrees with the observation's). It is design only. Operators have nothing new to run: V1 and V2 are unchanged, no V3 profile, packet or capture exists, no new credential is needed (provider endpoints are deferred), and a V3 capture would need its own operator packet and explicit approval. When the CL12 pins are refreshed after implementation, V1 and V2 dry-run plans will show new component version values and a new plan digest; their behavior does not change.

## 39. Stage 4c Security Retrieval (Implemented Offline, For Review)

The Stage 4c contract is implemented offline on local commits for review (assessment §8.38.57). The CLI now accepts `--profile v3` (help, dry run and, as for V1 and V2, a technically possible but unapproved `--live`), and `--verify ... --security-dir <dir>` for a version `3` result. Operators have nothing new to run: no V3 live run, capture or operator packet is approved, no new credential is needed, and V1 and V2 behave exactly as before. After the pin-refresh commit, V1 and V2 dry-run plans show new `composition`, `resultEvidence` and `observationEvidence` version values and a new plan digest; nothing else changes. Verifying a V1 or V2 result is unchanged; a V3 result verified without `--security-dir` exits `4` with `SOURCE_MISSING:SECURITY`.

## 40. Combined Paper Qualification Q (Implemented Offline, For Review)

Q is implemented offline on local commits for review (assessment §8.38.58). `--verify ... --security-dir <dir>` of a version `3` result now prints a `[VERIFY] Qualification:` line and adds a `qualification` section (`status`, `primaryClass`, `reasons`) to the report. It is computed on verification, never sealed, and never changes the exit code; the best status is `REQUIREMENTS_UNDECIDED` while the RugCheck and bundler requirements (T3) are undecided. Operators have nothing new to run: no live run, capture, operator packet or credential change is approved, and verifying a V1 or V2 result prints exactly what it did before. After the pin-refresh commit, dry-run plans show new `resultEvidence` and (V3) `securityEvidence` version values and a new plan digest.

## 41. Live Composition Capture `cpmm-active-window-05` (`STEADY/WSOL`, V4): Sealed, Qualification Refused (Approval Consumed)

`cpmm-active-window-05` is a completed, sealed V4 capture whose window was quiet and whose LP was not burned, so it cannot qualify (assessment §8.38.59). It is the first live run with in-run LP and mint retrieval and with both T3 providers enabled ([`cpmm-t3-provider-requirements-step7-contract.md`](cpmm-t3-provider-requirements-step7-contract.md), [`cpmm-t3-provider-response-url-detection-step7-contract.md`](cpmm-t3-provider-response-url-detection-step7-contract.md)). The run used `--profile v4` (`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4`) on `STEADY/WSOL` (pool `FA2wage4WKTwYgtPmkaxsegNYze7Anje4bYzZLHyMTkA`, mint `AvvXpCVph4PtJ5urfhetPkdZYh8o4uW7CawUA2MK8hFT`) at `e25e9888977df01178b8794b80a07a693bdab13e` through `.tmp/aw05-packet/cpmm-active-window-05-operator.ps1` (`7b0aad42437a0fa1904c7f4031605503f4055e28755c37c6e67d0717aa43453d`; live plan `129a67ad28753a3f261639782542120ebbdbf91a44f08592c05a36c7be24b32e`). The wrapper exited `0`. The run 05 approval is **consumed**; `.tmp/aw05-packet/attempt.started` (empty, created `2026-12-06T08:34:20.685Z`) is preserved and must not be deleted, and the wrapper must not be run again.

- **Sealed manifests** (all listed files re-hashed offline: `0` missing, `0` mismatched; each directory also holds its manifest):
  - Acquisition (`7`): `136b8967bd164bba52fade3553335b553f4ddd382bd6edbfa162bad6ebd49efe`
  - Bootstrap (`6`): `3833904c6ac91adf955b710eb00488604bc8e74e05680ef37478697295e983de`
  - Enumeration (`8`): `9e158bde94da9595e0d7fc6f35f449c17a440f20fb5eb40fe4f2cfee73472cfc`
  - Observation (`14`): `b42507c5c45882d35c5638be414a22fc47cdddd46e1e94c365f95017cb7132a7`
  - Result (`3`, manifest version `4`): `4de90c835256148dcea25595642cc9589fe31853257decab53920531d916032b`
  - Security (`9`, evidence schema `3`): `ee981000bee7e859f63d648ad08ad7aad7f9e257a6f5495265c2612ed49c2d46`
- **Outcome**: run `SUCCEEDED`; result `SEALED`, in-run verification `VERIFIED` for all four sources. Decision `DECIDED_REFUSED` (`VERIFICATION:PAPER_FLOW_REFUSED`; refusals `PAPER_FLOW_REFUSED`, `QUIET_WINDOW_POLICY_PENDING`; `paperOnlyFlowEligible: false`, counts `null`).
- **Quiet decision window**: `W = [08:34:32.000Z, 08:35:32.000Z)` (cutoff slot `478116284`) held no records in either the stream or the address index (matched, history-window and in-window ledger lists all empty), so the unreviewed quiet-window policy refused the window. `D = 08:35:42.667Z`, decision age `7,537 ms` (limit `15,000`). Two signatures arrived after the cutoff (`3Lf9H9ux...FBFH` resolved after `D`, `4Ug5Ca1z...4LqE` `UNSUPPORTED_INSTRUCTION`); neither is a decision input.
- **LP**: `0%` burned against the `90%` requirement (`CPMM_HOLDER_BURN_ONLY_V1`, `BELOW_THRESHOLD`): `burned` `0`, issued and LP mint supply `3,209,492,104,228`, pool `lpSupply` `3,209,492,104,328` (`100` initial unminted). Mint and freeze authorities are both disabled. LP and authorities are therefore not satisfied, and this is the only failed security requirement.
- **Providers**: both bodies retained in full and unredacted. RugCheck: `76,361` of `76,361` bytes, `AVAILABLE` (score `1`, no danger risk). Solana Tracker bundlers: `18,970` of `18,970` bytes, `QUALIFIED_PAPER_PROXY` (`bundlerPct` about `0.044`). Under schema `3` the five HTTPS links in the RugCheck body (metadata, image, locker, launchpad logo and URL) are retained; there are no HTTP links, and neither body holds a credential.
- **Requests**: `12` HTTP attempts, all `200` and complete: `10` `SOLANA_RPC` (`2` acquisition, `1` bootstrap, `3` enumeration, `1` LP batch, `1` mint, `2` `getTransaction` after `D`), `1` `RUGCHECK`, `1` `SOLANA_TRACKER`, `0` `DEXSCREENER`; `10` before `D`. One WebSocket, `2` accepted notifications, close `1000`, clean.
- **Verification limit**: credential-free `--verify --security-dir` exits `2` with `ANALYSIS_UNAVAILABLE` / `ANALYSIS_CREDENTIALS_NOT_SUPPLIED`. It checks sources, links, roles, claims, the security bundle (`VERIFIED`, ledger `AGREES`, scoped `ESTABLISHED` for LP and authorities) and provider retention, but it does not reproduce transaction analysis, and Q is `NOT_EVALUABLE`. The qualification refusal is read from the sealed flow refusal plus the verified LP failure; no credentialed Q status was computed for this record.
- **Retention**: complete (`41` observation payloads; `6` security payloads original; `0` redacted, withheld or omitted anywhere). No credentials, endpoint URLs or headers recorded. The bundles live under the git-ignored `data/research/`; they are local-only and must be preserved.
- **Not established**: all qualification and admission flags remain `false`. One quiet window says nothing about the pair's typical activity, and RugCheck's `lpLockedPct` (about `98.5%`, a locker claim) is not a burn. The pair fails the LP requirement, so another capture on it cannot qualify while its LP stays unburned.

## 42. Target Selection for the Next V4 Capture (Proposal, For Review)

[`cpmm-target-selection-step7-proposal.md`](cpmm-target-selection-step7-proposal.md) (assessment §8.38.60) proposes screening candidates for the existing LP burn requirement first and recent activity second. A pass on the first screen is the accepted evaluator's `QUALIFIED` at the unchanged `90%`, from one same-slot batch of pool, both vaults and LP mint (plus one discovery read for a pool with no retained vault addresses); the margin only ranks passes. The activity page is a separate request. Public burn and locker figures are shortlist clues only. The proposal lists what the retained evidence can establish and what needs a separately approved request. It is a proposal only. Operators have nothing new to run: no request, discovery, packet, capture or approval is authorized, and `STEADY/WSOL` is excluded by the first screen.

## 43. Bounded LP Screen Contract (Revision 4, For Review)

[`cpmm-lp-screen-step7-contract.md`](cpmm-lp-screen-step7-contract.md) (assessment §8.38.61) designs the LP screen for §42: one same-slot batch of pool, both vaults and LP mint, evaluated by the accepted Stage 4a evaluator, plus one discovery read only for a pool with no sealed acquisition. Revision 2 makes verification of a retained-path screen take the acquisition explicitly (`--verify <dir> --acquisition-dir <acq>`, digest matched), rebuilds discovery-path batch inputs from the retained discovery response, binds every request and response to the ledger before recomputing, and admits a candidate to the activity check only with a fully reproduced `PASS`. Revision 3 anchors the `25 s` deadline to the session's open time, makes a screen instant at or after the deadline non-definitive, lets a cancellation before the screen instant win, leaves run numbering to the operator packet while the tool enforces the run-ID format and exclusive directory creation, and separates faithfully recorded provider refusals (exit `3`) from evidence contradictions (exit `4`). Revision 4 requires an overflow to keep exactly `16,384` bytes, classifies discovery transport and HTTP status before any rebuild, and requires a dispatch whose timestamp reaches the deadline to send nothing. That last rule needs a one-line change to the shared request session, proposed in the contract's Appendix A and not applied; implementation waits for its review. It is design only. Operators have nothing new to run: no script, packet or approval exists, and the activity page remains a separate check with its own approval.

## 44. Public Shortlist Refresh `lp-refresh-01` (`2026-12-08T03:36:14Z`–`03:36:21Z`): `USELESS/WSOL` Shortlisted as a Clue (Approval Consumed)

`lp-refresh-01` is a completed public-metadata refresh that chose the next LP-screen target (assessment §8.38.62). It followed two LP screens that both reproduced `FAIL` (`BELOW_THRESHOLD`): `cpmm-lp-screen-01` (`CYBERLEEK/WSOL`, retained-acquisition path, `0.00068%` burned, manifest `2b78873d…0dbc`) and `cpmm-lp-screen-02` (`CEO/WSOL`, discovery path, `0%`, manifest `6e8b2d46…69e7`). Raydium `burnPercent` had read above `96%` for pools measured at `0%`, so the refresh replaces it with a supply estimate. The operator ran `.tmp/lp-refresh-packet/lp-shortlist-refresh.mjs` (`5487f21943f57e9711fe200fcc3cce6bf2cef7f24b50b4b6d2d3bdae7584c1a9`, 67 offline tests) with `--live --out .tmp/lp-refresh-01` after separate approval. The run exited `0`. The approval is **consumed**; do not rerun into the same directory.

- **Requests**: `8` of the `10` allowed public GETs, all HTTP `200` and complete, dispatched at least `1,001 ms` apart, with no credentials, RPC, retries or redirects. Order: Raydium list pages `1` and `2` (page 2 because page 1 kept fewer than `10` pools), one DexScreener and one GeckoTerminal request for the `5` kept pools, `3` RugCheck reports, and one Raydium `pools/info/ids` read for the `3` pools whose RugCheck market matched.
- **Evidence** (`.tmp/lp-refresh-01`, git-ignored, local-only; preserve): `requests.json` (`3559ae8a…b809`), `shortlist.json` (`ea2b47d3…2527`) and `8` bodies in `bodies/`. Every body matches the SHA-256 recorded in `requests.json`. Two independent offline checks reproduced the result: a Codex check matched all eight hashes and the shortlist, and a replay of the bodies through the approved tool reproduced `shortlist.json` byte for byte.
- **Evaluated pools** (`5` Raydium CPMM pools paired with WSOL, all three mints under SPL Token):

  | Pool                        | Activity fit       | Estimated holder burn       | Raydium `burnPercent` (clue) |
  | --------------------------- | ------------------ | --------------------------- | ---------------------------- |
  | `USELESS` `Q2sPHPdU…dodSp`  | `MARGINAL`         | **`92.099468%`** (supports) | `98.43`                      |
  | `MINT` `A3BXHzvt…qt98f`     | `MARGINAL`         | `0%` (below)                | `100`                        |
  | `READY` `AiP94aqc…S2Drxm`   | `MARGINAL`         | `0%` (below)                | `0`                          |
  | `TENDIES` `7zgFCRqu…RpYG4E` | `OVER_BUDGET_RISK` | not requested               | `99.99`                      |
  | `FLOAT` `FJk9sajd…e2bn5A`   | `QUIET_RISK`       | not requested               | `99.99`                      |

- **Shortlist**: one pool, `USELESS/WSOL`: pool `Q2sPHPdUWFMg7M7wwrQKLrn619cAucfRsmhVJffodSp`, mint `Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk`, LP mint `5rASbyrUYh4eVmZpgN6MxVY2w83dC4PFg9U9WYc9HW7g`. Why it was selected:
  - **Supply estimate**: Raydium `lpAmount` `3,642.838695486`, so pool `lp_supply` `3,642,838,695,486` and issued `3,642,838,695,386`. RugCheck `lp.tokenSupply` (the LP mint supply) is `287,803,636,001`, so `3,355,035,059,385` is estimated burned (`92.099468%`, `2.1` points above `90%`). The two reads completed `610 ms` apart. RugCheck lists `20` holders summing to `287,778,572,373` (a partial list).
  - **Authorities**: RugCheck reports mint and freeze authorities `null` and the SPL Token program.
  - **Activity**: `MARGINAL`. Public swap pace was about `10` per `300 s` in each window (m5 `4`–`6`, h1 `117`–`127`, h6 `684`–`688`; DexScreener and GeckoTerminal agree), inside the budget but above the preferred `5`–`10`. The GeckoTerminal h1 unique-trader lower bound is `14`, below `20`.
- **Not established**: the shortlist is a clue, not a screen result. The estimate's RugCheck half has been validated on one `0%` pool only, and neither API states its observation time. RugCheck's `lpLockedPct` (`98.43`) equals Raydium's `burnPercent` and counts locked plus burned LP. Public swap counts are lower bounds on address records: USELESS's archived address history (2026-10-25) ran at about `118` records per `300 s`, with `68%` failed, so its fit for the V4 activity limits is unresolved. The holder-burn requirement is unchanged: only a sealed `cpmm-lp-screen-03` that reproduces `PASS` at `90%` admits the pool to the activity check. That screen needs its own packet and approval.

## 45. LP Screen `cpmm-lp-screen-03` (`USELESS/WSOL`, Discovery Path, `2026-12-08T05:16:17Z`): `PASS` Reproduced, Admitted to Activity Screening (Approval Consumed)

The approved LP screen `cpmm-lp-screen-03` on the §44 shortlist pool ran once from `.tmp/lp03-packet/cpmm-lp-screen-03-operator.ps1` (`7a20a25aeb255f977661eaa8d6c73ea970410bcf2b1bd55693f4d362f52c6611`) at commit `9cc5078cca8173e6ec0c44ef25d27173d00bd30e` on a clean `main` (assessment §8.38.63). The operator ran it after separate approval. Run ID `cpmm-lp-screen-03` is **consumed**: the claim `.tmp/lp03-packet/attempt.started` and the sealed run directory are preserved, and the outcome is recorded in `.tmp/lp03-packet/RESULT.md`. Do not rerun.

- **Requests**: `2` Helius requests, the packet's hard cap, both HTTP `200` with complete bodies, no retries or follow-ups. Discovery `getMultipleAccounts([pool])` returned context slot `478870343`. The LP batch `getMultipleAccounts([pool, vault0, vault1, lpMint])` was sent `2,502 ms` later with `minContextSlot` `478870343` and returned context slot `478870354`.
- **Result**: `EVALUATED`, evaluator `QUALIFIED`, screen result **`PASS`**. Issued LP `3,642,838,695,386`; LP mint supply `287,803,636,001`; burned `3,355,035,059,385`, which is **`92.099468%`** (`9,209` bps, `209` bps above the unchanged `90%` threshold). The sealed LP mint supply equals the RugCheck `lp.tokenSupply` that §44 used, so the refresh estimate is confirmed on chain at that slot.
- **Exit codes and reproduction**: the operator wrapper and the live CLI exited `0`, and the wrapper's credential-free `--verify` exited `0`. A separate credential-free `--verify` reproduced the result (`REPRODUCED`, first failure none), and Codex independently reproduced `PASS` at `92.099468%`.
- **Evidence** (`data/research/cpmm-lp-screens/cpmm-lp-screen-03`, git-ignored; preserve): manifest `2154309c13e0db047276a51f16df96a689c4f98b798cd002ab63ff73aafad83d`. No credential or endpoint text appears in the evidence or the decoded bodies.
- **Gate**: **`USELESS/WSOL` is admitted to activity screening** (fully reproduced `PASS`). This is not qualification or admission: all non-certification flags remain `false`, locks are not counted, the candidate mint account was not read, and only a V4 capture's own check at its own `D` counts.
- **Next**: activity screen `cpmm-activity-check-04` (one `getSignaturesForAddress` page, limit `20`, `confirmed`, through the unchanged `cpmm-pool-activity-check.ts`) is prepared offline for review in `.tmp/ac04-packet`. It is reviewed against the target-selection proposal's activity heuristics (recency, pace, gaps, clustering, failed records). USELESS's archived address history (about `118` records per `300 s`, `68%` failed) means its V4 fit is still open. No request is authorized until the operator approves that packet separately.

## 46. Activity Check `cpmm-activity-check-04` (`USELESS/WSOL`, `2026-12-08T07:11:31Z`): Page Verified, Outside the Activity Heuristics; V4 Capture Held (Approval Consumed)

The approved activity check `cpmm-activity-check-04` on the §45 pool ran once from `.tmp/ac04-packet/cpmm-activity-check-04-operator.ps1` (revision 2, `5139d82e267062e81bf5e815773e161be72b657fcfa7382decf2ed760a166e88`) at commit `9cc5078cca8173e6ec0c44ef25d27173d00bd30e` on a clean `main` (assessment §8.38.64). The operator ran it after separate approval. Run ID `cpmm-activity-check-04` is **consumed**: the claim `.tmp/ac04-packet/attempt.started` and the sealed run directory are preserved, and the outcome is recorded in `.tmp/ac04-packet/RESULT.md`. Do not rerun.

- **Request**: `1` Helius `getSignaturesForAddress(pool, {limit: 20, commitment: "confirmed"})`, the packet's hard cap, dispatched `2026-12-08T07:11:31.713Z`, HTTP `200`, complete body (`4,965` bytes) in `111 ms`. No retries, transaction retrievals, WebSockets or follow-ups. The live plan digest `31e84bfe5a481ee77a4485ba416949a78398edb94216f4bb7428b157b5ee8442` was printed as reviewed.
- **Exit codes and reproduction**: the live CLI and the operator wrapper exited `0`; the wrapper's credential-free `--verify` exited `0` (`Integrity: OK`, `PAGE_RECEIVED`, `REPRODUCED`), and its offline criteria report exited `0`. A separate credential-free `--verify` and criteria run reproduced both. Codex matched the manifest and independently reproduced the page and the activity report offline.
- **Evidence** (`data/research/cpmm-activity-checks/cpmm-activity-check-04`, git-ignored; preserve): manifest `5fb15b290669bdd7aea38109380db85a569a9ba07e45ca1ff42560f4a79d3620`. No credential or endpoint text appears in the evidence or the stored response body.
- **Page**: `20` records (full page, `POTENTIALLY_TRUNCATED`), all `finalized`, `0` null block times, block times `07:10:08Z`–`07:11:21Z` (`73 s`), slots `478902338`–`478902687`, `8` distinct slots. `7` succeeded and `13` failed (`InstructionError` `Custom: 6005` at instruction `1` (`11`) or `2` (`2`); the page does not identify the program). Each of the `5` slots holding several records holds exactly one success and `2` or `3` failures.
- **Against the target-selection heuristics** (review only; `2` of `5` within):

  | Signal                           | Observed                                                                    | Heuristic                                | Status  |
  | -------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------- | ------- |
  | Newest record age at check start | `10 s`                                                                      | `<= 60 s`                                | within  |
  | Pace                             | `20` records over `73 s` = `16.44` per minute                               | `2` to `4` per minute                    | outside |
  | Largest gap                      | `47 s` (`07:10:34Z`–`07:11:21Z`)                                            | `< 60 s`                                 | within  |
  | Clustering                       | `maxPerSlot 4`; `14` records in one `10 s` window (`07:10:26Z`–`07:10:34Z`) | `maxPerSlot <= 4`; at most `4` in `10 s` | outside |
  | Failed records                   | `13` of `20`                                                                | `0` preferred                            | outside |

  Extrapolated from this one page only, the pace projects to about `82` address records per `300 s`, against the V4 ceiling of `22` transaction retrievals. That is an extrapolation, not a measurement of any `300 s` window.

- **Decision: the USELESS/WSOL V4 capture is held.** The LP screen remains a reproduced `PASS` at `92.099468%` holder burn (§45). The hold rests on the verified page's pace, burst and failed share; a capture would face retrieval-budget and handoff exhaustion and the pending in-window failed-transaction policy. No `cpmm-active-window-06` packet is prepared. All non-certification flags remain `false`; the page establishes no swaps, completeness or future activity.
- **Next**: an offline proposal for the next candidate search is in `.tmp/next-candidate-search-proposal.md`, for review. No request is authorized until the operator approves one separately; the `90%` requirement, the screen budgets and the V4 limits are unchanged.

## 47. Public Shortlist Refresh `lp-refresh-02` (`2026-12-08T08:48:08Z`–`08:48:21Z`): `EMPTY_SHORTLIST`, No LP-Screen Candidate (Approval Consumed)

`lp-refresh-02` is the wider public-metadata refresh proposed after §46 (assessment §8.38.65). The operator ran `.tmp/lp-refresh-02-packet/lp-shortlist-refresh.mjs` (revision 4.1, `7094a2bb0a33cddd1d4c357bb44a4d25bfe78bea3bcf609afb20b7b326e30e74`, 90 offline tests) with `--live --out .tmp/lp-refresh-02` after separate approval and a pre-run hash check, exit `0`. The approval is **consumed**; do not rerun into the same directory. Run ID `cpmm-lp-screen-04` remains **unused**: no LP-screen packet is prepared.

- **Requests**: `14` of the `18` allowed public GETs, all HTTP `200`, complete and valid JSON (`347,050` bytes), dispatched at least `1,000 ms` apart, with no credentials, RPC, retries or redirects. Order: Raydium list pages `1`–`5` (stop `PAGE_CAP`; page 5 still reported `hasNextPage: true`), DexScreener and GeckoTerminal for activity batch 1 (`10` pools) and batch 2 (`3` pools), `4` RugCheck reports, and one Raydium `pools/info/ids` read for the `4` matched pools.
- **Evidence** (`.tmp/lp-refresh-02`, git-ignored, local-only; preserve): `requests.json` (`d71fa1d8…ab9c`), `shortlist.json` (`c459e908…303b`) and `14` bodies. Every body matches the size and SHA-256 recorded in `requests.json`. Codex matched all `14` hashes and reproduced the shortlist byte for byte offline; a separate replay of the bodies through the approved tool, with the recorded URLs and completion times, reproduced `shortlist.json` byte for byte.
- **Unusable inputs**: none. No `INVALID_JSON`, HTTP error, timeout, paging note, single-source window, `IDS_CAP` or `TIMING` code. The four RugCheck reports completed `1.0`–`3.7 s` before the `ids` read. Recorded but not decisive: conflicting m5 counts for `USELESS` and `TENDIES` (both over budget either way). By design, `2` CPMM/WSOL rows with Token-2022 candidate mints (`LENDR`, `SENSE`) were not kept.
- **Result**: `13` CPMM/WSOL/SPL pools kept and evaluated; **`EMPTY_SHORTLIST`**.

  | Triage                 | Pools                                    | RugCheck                                               |
  | ---------------------- | ---------------------------------------- | ------------------------------------------------------ |
  | `OVER_BUDGET_RISK` (4) | `USELESS`, `TENDIES`, `READY`, `IDLE`    | not requested                                          |
  | `QUIET_RISK` (5)       | `FLOAT`, `NPC`, `HAROLD`, `Roth`, `HIGH` | not requested                                          |
  | `NEAR_BAND` (4)        | `MINT`, `timmy`, `AIRTIGHT`, `CEO`       | requested; estimated holder burn **`0%`** for all four |

  The four estimated pools show Raydium `burnPercent` `99.95`–`100`, equal to RugCheck `lpLockedPct`, with `raydium_locker` entries: their LP is locked, not burned. `CEO`'s `0%` estimate matches its sealed `cpmm-lp-screen-02` result. No pool was `IN_BAND`.

- **Not established**: holder burn for the `9` pools not sent to RugCheck; activity at any later time; address-record pace (public swaps are lower bounds). The `90%` holder-burn requirement, the LP-first order and the V4 limits are unchanged.
- **Next**: an offline proposal for the next search is in `.tmp/next-search-after-lp-refresh-02.md`, for review. No request is authorized until the operator approves one separately.

## 48. Public Shortlist Refresh `lp-refresh-03` (`2026-12-08T10:40:09Z`–`10:40:19Z`): `EMPTY_SHORTLIST`, No LP-Screen Candidate (Approval Consumed)

`lp-refresh-03` is option A of the proposal after §47: it continued the Raydium `default` sort on pages `6`–`10` (assessment §8.38.66). The operator ran `.tmp/lp-refresh-03-packet/lp-shortlist-refresh.mjs` (revision 5.1, `22ecdabf257d73eaa7c8afe70b8641f49bca6bcdb1613f27f8cfa2ca67d3282c`, 98 offline tests) with `--live --out .tmp/lp-refresh-03`, after separate approval and a pre-run hash and output-path check. The run exited `0`. The approval is **consumed**; do not rerun into the same directory. Run ID `cpmm-lp-screen-04` remains **unused**, and no LP-screen packet is prepared.

- **Requests**: `11` of the `18` allowed public GETs. All were HTTP `200`, complete and valid JSON (`293,928` bytes), dispatched at least `1,003 ms` apart, with no credentials, RPC, retries or redirects. In order:
  - Raydium list pages `6`–`10`;
  - DexScreener and GeckoTerminal for activity batch 1 (`10` pools) and batch 2 (`4` pools);
  - `1` RugCheck report;
  - one Raydium `pools/info/ids` read.
- **Paging**: the recorded stop was **`VOLUME_FLOOR` on page 10**, whose last row was `$4,404`, below the `$5,000` floor. Page 10 was also the page cap, so paging would have stopped there either way. `VOLUME_FLOOR` took precedence because the tool checks the floor before the page cap. Every page reported `hasNextPage: true`. Each page's last-row volume:

  | Page            | 6         | 7        | 8        | 9        | 10       |
  | --------------- | --------- | -------- | -------- | -------- | -------- |
  | Last-row volume | `$10,714` | `$8,278` | `$6,532` | `$5,146` | `$4,404` |

  The list ran from `$13,736` (page 6, first row) down to `$4,404`, with no `day.volume` inversion in the `100` rows. Page 6 started just below `lp-refresh-02`'s page 5 floor of `$13,984`.

- **Overlap**: `100` rows; `3` previously seen IDs, all on page 6; `0` repeated rows; `14` new pools kept. The three seen IDs:
  - `CYBERLEEK` and `STEADY` were excluded; both would otherwise have been kept (`SEEN_EXCLUDED:2`);
  - `SENSE` has a Token-2022 mint, so it would not have been kept anyway.

  Pages 7–10 were entirely new ground. Of the `100` rows, `60` were CPMM and `40` AMM v4. `24` were CPMM with exactly one WSOL side, and `16` of those were all-SPL Token.

- **Evidence** (`.tmp/lp-refresh-03`, git-ignored, local-only; preserve): `requests.json` (`e5d7bf78…4603`), `shortlist.json` (`ead36b18…a02c`) and `11` bodies.
  - Every body matches the size and SHA-256 recorded in `requests.json`.
  - Codex matched all `11` hashes and sizes, reproduced the request order, and replayed the shortlist byte for byte offline.
  - A separate replay of the bodies through the approved tool, with fetch disabled and the recorded URLs and completion times, also reproduced `shortlist.json` byte for byte.
- **Unusable inputs**: none. There was no `INVALID_JSON`, HTTP error, timeout, paging note, single-source window, `IDS_CAP` or `TIMING` code. The RugCheck report completed `715 ms` before the `ids` read. One discrepancy was recorded but not decisive: `Anon` had conflicting m5 counts (`0`/`8`), and it is quiet on h6 either way.
- **Result**: `14` pools evaluated, **`EMPTY_SHORTLIST`**.

  | Triage                 | Pools                                                                                                    | RugCheck                                  |
  | ---------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
  | `OVER_BUDGET_RISK` (1) | `TLOOP` (h1 `115`–`116` at `$13,301` volume)                                                             | not requested                             |
  | `QUIET_RISK` (12)      | `PURPE`, `SDEX`, `BB84`, `MORI`, `Anon`, `KITTY`, `PEAK`, `MEME`, `KORI`, `Saviour`, `GRASS`, `PHILCOIN` | not requested                             |
  | `NEAR_BAND` (1)        | `HWAN`                                                                                                   | requested; estimated holder burn **`0%`** |

  `HWAN/WSOL` details:
  - pool `54GEDRRdaYFg4zCavCrYmcvVZzFMEak3LuWhr7Q8qWi1`, a LaunchLab-migrated pool;
  - issued LP `4,193,626,133,171`, exactly equal to its LP mint supply;
  - Raydium `burnPercent` `100`, RugCheck `lpLockedPct` `100`, held in `raydium_locker`;
  - its LP is locked, not burned.

- **Not established**: holder burn for the `13` pools not sent to RugCheck; activity at any other time; address-record pace (public swaps are lower bounds). The `90%` holder-burn requirement, the LP-first order and the V4 limits are unchanged.
- **Next**: an offline proposal for the next search is in `.tmp/next-search-after-lp-refresh-03.md` (revision 2). Its option A, a fixed-list burn-estimate pass of at most `9` public GETs, is built offline for review in `.tmp/lp-burn-pass-01-packet`. No request is authorized until the operator approves one separately.

## 49. Public Burn-Estimate Pass `lp-burn-pass-01` (`2026-12-08T20:04:00Z`–`20:04:09Z`): Two LP-Screen Leads, `SDEX` and `FLOAT` (Approval Consumed)

`lp-burn-pass-01` is option A of the proposal after §48 (`.tmp/next-search-after-lp-refresh-03.md`, revision 2; assessment §8.38.67). The operator ran `.tmp/lp-burn-pass-01-packet/lp-burn-estimate-pass.mjs` (`2bd4e1ba2fa0ea4651ec1614cadece9e03d0b9139a132436238b6c54e666f949`, 32 offline tests) with `--live --out .tmp/lp-burn-pass-01`, after separate approval and a pre-run hash and output-path check. The run exited `0`. The approval is **consumed**; do not rerun into the same directory.

- **Targets**: eight fixed pools, frozen in this order before the run: `GRASS`, `HIGH`, `FLOAT`, `SDEX`, `KITTY`, `MEME`, `NPC`, `Anon`. These were the skipped `QUIET_RISK` pools of `lp-refresh-02` and `-03` closest to the quiet floor. `burnPercent` was recorded as an advisory clue only and never selected, ordered or excluded a pool.
- **Requests**: `9` of the `9` allowed public GETs. All were HTTP `200`, complete and valid JSON (`781,689` bytes), dispatched at least `1,002 ms` apart, with no credentials, RPC, retries, redirects or substitutions. In order: eight RugCheck reports in the frozen order, then one Raydium `pools/info/ids` read for the eight matched pools. The largest RugCheck-to-`ids` gap was `8,313 ms` (`GRASS`), within the `60 s` pairing tolerance.
- **Evidence** (`.tmp/lp-burn-pass-01`, git-ignored, local-only; preserve): `requests.json` (`4972f4de…e78a`), `burn-pass.json` (`b1863218…bf56`) and `9` bodies.
  - Every body matches the size and SHA-256 recorded in `requests.json`.
  - Codex verified all `9` response hashes and reproduced `burn-pass.json` byte for byte offline.
  - A separate replay of the bodies through the approved tool, with fetch disabled and the recorded URLs, dispatch and completion times, reproduced both `burn-pass.json` and `requests.json` byte for byte.
- **Usable estimates** (`7`): `burned = (pool lp_supply − 100) − RugCheck LP mint supply`.

  | #   | Pool                    | Estimate                           | State      |
  | --- | ----------------------- | ---------------------------------- | ---------- |
  | 4   | `SDEX` `GXgciySr…bxBL`  | `100.000000%` (LP mint supply `0`) | `SUPPORTS` |
  | 3   | `FLOAT` `FJk9sajd…bn5A` | `99.998652%`                       | `SUPPORTS` |
  | 7   | `NPC` `FAn5gzoJ…FNh9`   | `99.996376%`                       | `SUPPORTS` |
  | 5   | `KITTY` `7dNW2mhC…tGPm` | `66.119043%`                       | `BELOW`    |
  | 8   | `Anon` `AeGBjqTe…4CBg`  | `0.000107%`                        | `BELOW`    |
  | 1   | `GRASS` `3GsB3iPB…ZhtG` | `0.000000%`                        | `BELOW`    |
  | 6   | `MEME` `FpsG1kCT…UFis`  | `0.000000%`                        | `BELOW`    |

- **Unknown** (`1`): `HIGH` (`CqvMZmWD…sPMu`) is `UNKNOWN (HOLDERS_EXCEED_SUPPLY)`. Its RugCheck report lists LP holders summing to more than the reported LP mint supply, so the report is internally inconsistent and no estimate is made. Taken at face value it would be about `75.7%`, below the threshold either way; this is not decisive.
- **Public authority status** (RugCheck, reported apart from the estimates): `DISABLED_SPL_TOKEN` for `HIGH`, `FLOAT`, `SDEX`, `KITTY` and `MEME`; `NOT_MET` for `GRASS`, `NPC` and `Anon`, each of which reports a mint authority.
- **Result**: **`LEADS_FOR_LP_SCREEN_REVIEW`**, `2` leads. A lead needs a supported estimate (≥ `90%`) and public authorities `DISABLED_SPL_TOKEN`.
  1. `SDEX/WSOL`: pool `GXgciySr4BWvqeVHhdh4rgfGzfv65b6wze3AcecUbxBL`, mint `J1sHNawTwQrRCga3w5uREEwTbrDZKT5j6WobLQKZSDEX`, LP mint `CP3EqCZkonYvtSQvRR7cMdakDSGN7ZsG3YyF39KdpeEM`, `100.000000%`.
  2. `FLOAT/WSOL`: pool `FJk9sajdc2Q4heRPPu3yLzkmf2ZByZkpiHQLv9e2bn5A`, mint `Bv1a7cEj5aRnJQhMw4kRQqAFesMSd5LwcDnUzq52BMmr`, LP mint `ELjRVgM9icb5Gg5pD8fxPZ595htAwJSrv5a16LdLGN4v`, `99.998652%`.

  `NPC` supported the burn threshold, but its public authority status is `NOT_MET`, so it is not a lead.

- **Not established**: on-chain holder burn for any pool (the estimates are public clues; a `PASS` needs a sealed, reproduced LP screen); activity, which was not re-measured (`SDEX` and `FLOAT` triaged `QUIET_RISK` when last measured); the candidate mints' on-chain authorities. The `90%` holder-burn requirement, the LP-first order and the V4 limits are unchanged.
- **Next**: `cpmm-lp-screen-04` is prepared offline for `SDEX/WSOL` in `.tmp/lp04-packet` (discovery path, at most `2` Helius requests, zero retries; the four-account batch only after a successful discovery). Run ID `cpmm-lp-screen-04` is **unclaimed**. No Helius request is authorized until the operator approves one separately. `FLOAT/WSOL` remains a second lead with no packet.

## 50. LP Screen `cpmm-lp-screen-04` (`SDEX/WSOL`, Discovery Path, `2026-12-08T20:44:00Z`): `PASS` at `100%` Reproduced, Admitted to Activity Screening (Approval Consumed)

The approved LP screen `cpmm-lp-screen-04` on the §49 lead ran once from `.tmp/lp04-packet/cpmm-lp-screen-04-operator.ps1` (`0f6b96b319251bcbe51454db7a85381ca2a50bf57e08db22c1832308bc03066e`) at commit `9cc5078cca8173e6ec0c44ef25d27173d00bd30e` on a clean `main` (assessment §8.38.68). The doc records were set aside for the run in a path-scoped stash (`1d930b25476d1d677c46e7814e45eeb5b8efa321`) and restored from it afterwards; the stash is kept as a backup. The operator ran it after separate approval. Run ID `cpmm-lp-screen-04` is **consumed**: the claim `.tmp/lp04-packet/attempt.started` and the sealed run directory are preserved, and the outcome is recorded in `.tmp/lp04-packet/RESULT.md`. Do not rerun.

- **Requests**: `2` Helius requests, the packet's hard cap, both HTTP `200` with complete bodies, no retries or follow-ups. Discovery `getMultipleAccounts([pool])` returned context slot `479131034`. The LP batch `getMultipleAccounts([pool, vault0, vault1, lpMint])` was sent `2,513 ms` later with `minContextSlot` `479131034` and returned context slot `479131047`.
- **Result**: `EVALUATED`, evaluator `QUALIFIED`, screen result **`PASS`**. Counts are raw LP units (LP mint decimals `9`). Issued LP `1,212,435,565,198` raw units; LP mint supply **`0`**; burned `1,212,435,565,198` raw units, which is **`100%`** (`10,000` bps, `1,000` bps above the unchanged `90%` threshold). The sealed LP mint supply equals the RugCheck value that §49 used, so the burn-pass estimate is confirmed on chain at that slot.
- **Exit codes and reproduction**: the operator wrapper and the live CLI exited `0`, and the wrapper's credential-free `--verify` exited `0`. A separate credential-free `--verify` reproduced the result (`REPRODUCED`, first failure none), and Codex independently reproduced `PASS` at `100%` holder burn.
- **Evidence** (`data/research/cpmm-lp-screens/cpmm-lp-screen-04`, git-ignored; preserve): manifest `e57a3c4de895bee0f5971bcb8550440ab2592593f0b909cbe56885e680cf4c2b`; all five sealed files match it. No credential or endpoint text appears in the evidence or the decoded bodies.
- **Gate**: **`SDEX/WSOL` is admitted to activity screening** (fully reproduced `PASS`). This is not qualification or admission: all non-certification flags remain `false`, locks are not counted, the candidate mint account was not read, and only a V4 capture's own check at its own `D` counts.
- **Next**: activity screen `cpmm-activity-check-05` (one `getSignaturesForAddress` page, limit `20`, `confirmed`, through the unchanged `cpmm-pool-activity-check.ts`) is prepared offline for review in `.tmp/ac05-packet`, from the executed check-04 packet. Its criteria report covers recency, pace, gaps, clustering and failed records. SDEX was `QUIET_RISK` on public swaps in `lp-refresh-03` (m5 `0`, h1 `6`, h6 `74`), so pace and gaps are the signals to watch. Check 05 is unclaimed, and no request is authorized until the operator approves that packet separately. `FLOAT/WSOL` remains the second burn-pass lead, with no packet.

## 51. Activity Check `cpmm-activity-check-05` (`SDEX/WSOL`, `2026-12-08T22:17:17Z`): Page Verified, Outside the Activity Heuristics on Recency, Pace and Gaps; V4 Capture Held (Approval Consumed)

The approved activity check `cpmm-activity-check-05` on the §50 pool ran once from `.tmp/ac05-packet/cpmm-activity-check-05-operator.ps1` (`ea5ead891232604a311d8e50a4e144c39a0354e1a89b37a7a423448a9bb7bf22`) at commit `9cc5078cca8173e6ec0c44ef25d27173d00bd30e` on a clean `main` (assessment §8.38.69). The doc records were set aside for the run in a path-scoped stash (`59e7b6123bd4824d75891bcc8a9290818309c78b`) and restored from it afterwards; the stash is kept as a backup. The operator ran it after separate approval. Run ID `cpmm-activity-check-05` is **consumed**: the claim `.tmp/ac05-packet/attempt.started` and the sealed run directory are preserved, and the outcome is recorded in `.tmp/ac05-packet/RESULT.md`. Do not rerun.

- **Request**: `1` Helius `getSignaturesForAddress(pool, {limit: 20, commitment: "confirmed"})`, the packet's hard cap, dispatched `2026-12-08T22:17:17.925Z`, HTTP `200`, complete body (`4,511` bytes) in `125 ms`. No retries, transaction retrievals, WebSockets or follow-ups. The live plan digest `ba77bd06b6e7d8acd9aba3b93d4fa3bcb563d17b16d54a21548ee142d71cc973` was printed as reviewed.
- **Exit codes and reproduction**: the live CLI and the operator wrapper exited `0`; the wrapper's credential-free `--verify` exited `0` (`Integrity: OK`, `PAGE_RECEIVED`, `REPRODUCED`), and its offline criteria report exited `0`. A separate credential-free `--verify` and criteria run reproduced both. Codex matched the manifest and independently reproduced the page and the criteria offline.
- **Evidence** (`data/research/cpmm-activity-checks/cpmm-activity-check-05`, git-ignored; preserve): manifest `1ed949569d2870c1f2e09b717e666691cf3916174a76d407b1dfd6aca848045b`. No credential or endpoint text appears in the evidence or the stored response body.
- **Page**: `20` records (full page, `POTENTIALLY_TRUNCATED`), all `finalized`, `0` null block times, block times `19:00:47Z`–`21:43:22Z` (`9,755 s`), slots `479102021`–`479147692`, `7` distinct slots. All `20` succeeded and `0` failed. The records come in `7` bursts, one per slot: six of `3` records with consecutive transaction indices, and the oldest of `2` (probably cut by the page limit). What the bursts are is not established.
- **Against the target-selection heuristics** (review only; `2` of `5` within):

  | Signal                           | Observed                                                 | Heuristic                                | Status  |
  | -------------------------------- | -------------------------------------------------------- | ---------------------------------------- | ------- |
  | Newest record age at check start | `2,035 s`                                                | `<= 60 s`                                | outside |
  | Pace                             | `20` records over `9,755 s` = `0.12` per minute          | `2` to `4` per minute                    | outside |
  | Largest gap                      | `3,057 s` (`19:14:12Z`–`20:05:09Z`)                      | `< 60 s`                                 | outside |
  | Clustering                       | `maxPerSlot 3`; at most `3` records in any `10 s` window | `maxPerSlot <= 4`; at most `4` in `10 s` | within  |
  | Failed records                   | `0` of `20`                                              | `0` preferred                            | within  |

- **Capture decision**: **held** on recency, pace and the largest gap. At this pace a `300 s` window would expect about `0.6` address records (V4 ceiling `22` retrievals), so a V4 capture would most likely see nothing. Clustering and failed records were within the heuristics. No active-window packet is prepared for this pool. The LP screen remains a reproduced `PASS` at `100%` (§50).
- **Next**: `cpmm-lp-screen-05` is prepared offline for `FLOAT/WSOL`, the second `lp-burn-pass-01` lead (§49), in `.tmp/lp05-packet`, from the executed run-04 packet: discovery path, at most `2` Helius requests, zero retries, the four-account batch only after a successful discovery. The pool, the FLOAT mint `Bv1a7cEj5aRnJQhMw4kRQqAFesMSd5LwcDnUzq52BMmr` and the LP mint `ELjRVgM9icb5Gg5pD8fxPZ595htAwJSrv5a16LdLGN4v` (the CPMM PDA) were bound offline against two Raydium list pages, the RugCheck report and the Raydium `ids` read. Run ID `cpmm-lp-screen-05` is **unclaimed**, and no request is authorized until the operator approves that packet separately. FLOAT was `QUIET_RISK` in `lp-refresh-01` and `-02` (h1 `31`–`32`, then `7`), so its activity is also uncertain.

## 52. LP Screen `cpmm-lp-screen-05` (`FLOAT/WSOL`, Discovery Path, `2026-12-08T23:50:14Z`): `PASS` at `99.998652%` Reproduced, Admitted to Activity Screening (Approval Consumed)

The approved LP screen `cpmm-lp-screen-05` on the second §49 lead ran once from `.tmp/lp05-packet/cpmm-lp-screen-05-operator.ps1` (`3b65c7cb6d1bd63bc4bd18eb0dbc3707966f0a03b0f6001f33f782eda43a62be`) at commit `9cc5078cca8173e6ec0c44ef25d27173d00bd30e` on a clean `main` (assessment §8.38.70). The doc records were set aside for the run in a path-scoped stash (`1e4691712047cecc8d6ed52879e36d7686751708`) and restored from it afterwards; the stash is kept as a backup. The operator ran it after separate approval. Run ID `cpmm-lp-screen-05` is **consumed**: the claim `.tmp/lp05-packet/attempt.started` and the sealed run directory are preserved, and the outcome is recorded in `.tmp/lp05-packet/RESULT.md`. Do not rerun.

- **Requests**: `2` Helius requests, the packet's hard cap, both HTTP `200` with complete bodies, no retries or follow-ups. Discovery `getMultipleAccounts([pool])` returned context slot `479183318`. The LP batch `getMultipleAccounts([pool, vault0, vault1, lpMint])` was sent `2,501 ms` later with `minContextSlot` `479183318` and returned context slot `479183330`.
- **Result**: `EVALUATED`, evaluator `QUALIFIED`, screen result **`PASS`**. Counts are raw LP units (LP mint decimals `9`). Issued LP `10,188,608,425,375` raw units; LP mint supply `137,273,358`; burned `10,188,471,152,017` raw units, which is **`99.998652%`** (`9,999` bps, `999` bps above the unchanged `90%` threshold). The sealed LP mint supply equals the RugCheck value that §49 used, so the burn-pass estimate is confirmed on chain at that slot.
- **Exit codes and reproduction**: the operator wrapper and the live CLI exited `0`, and the wrapper's credential-free `--verify` exited `0`. A separate credential-free `--verify` reproduced the result (`REPRODUCED`, first failure none, gate `ADMITTED`), and Codex independently reproduced `PASS`.
- **Evidence** (`data/research/cpmm-lp-screens/cpmm-lp-screen-05`, git-ignored; preserve): manifest `c99e0e1084f2eba65833c766c7976a8f6dffb00ad18b81d20210633baee2bff6`; all five sealed files match it. No credential or endpoint text appears in the evidence.
- **Pool flags**: unlike SDEX, the sealed FLOAT pool account has the creator fee enabled (`enable_creator_fee` `1`, `creator_fee_on` `1`, upstream `OnlyToken0`, i.e. WSOL). The reviewed pool-state adapter accepts these values. This screen does not assess what the flags mean for a capture.
- **Gate**: **`FLOAT/WSOL` is admitted to activity screening** (fully reproduced `PASS`). This is not qualification or admission: all non-certification flags remain `false`, locks are not counted, the candidate mint account was not read, and only a V4 capture's own check at its own `D` counts.
- **Next**: activity screen `cpmm-activity-check-06` (one `getSignaturesForAddress` page, limit `20`, `confirmed`, through the unchanged `cpmm-pool-activity-check.ts`) is prepared offline for review in `.tmp/ac06-packet`, from the executed check-05 packet, with the same five criteria. FLOAT was `QUIET_RISK` on public swaps in `lp-refresh-01` and `-02` (h1 `31`–`32`, then `7`), so recency, pace and gaps are the signals to watch. Check 06 is unclaimed, and no request is authorized until the operator approves that packet separately.

## 53. Activity Check `cpmm-activity-check-06` (`FLOAT/WSOL`, `2026-12-09T00:19:41Z`): Page Verified, Outside the Activity Heuristics on Recency, Pace, Gaps and Failed Records; V4 Capture Held; Live Candidate Runs Paused (Approval Consumed)

The approved activity check `cpmm-activity-check-06` on the §52 pool ran once from `.tmp/ac06-packet/cpmm-activity-check-06-operator.ps1` (`96a25fc208b2f32ec96023291104fc47c854af9795f7de0be4e79e0efe87d768`) at commit `9cc5078cca8173e6ec0c44ef25d27173d00bd30e` on a clean `main` (assessment §8.38.71). The doc records were set aside for the run in a path-scoped stash (`15dff7cb01751eb920e231d7381fbae35aaccad0`) and restored from it afterwards; the stash is kept as a backup. The operator ran it after separate approval. Run ID `cpmm-activity-check-06` is **consumed**: the claim `.tmp/ac06-packet/attempt.started` and the sealed run directory are preserved, and the outcome is recorded in `.tmp/ac06-packet/RESULT.md`. Do not rerun.

- **Request**: `1` Helius `getSignaturesForAddress(pool, {limit: 20, commitment: "confirmed"})`, the packet's hard cap, dispatched `2026-12-09T00:19:41.826Z`, HTTP `200`, complete body (`4,694` bytes) in `115 ms`. No retries, transaction retrievals, WebSockets or follow-ups. The live plan digest `9898794079d36dfad8473ea39990ed4af259968eb0f3c9722144b9fae3501e45` was printed as reviewed.
- **Exit codes and reproduction**: the live CLI and the operator wrapper exited `0`; the wrapper's credential-free `--verify` exited `0` (`Integrity: OK`, `PAGE_RECEIVED`, `REPRODUCED`), and its offline criteria report exited `0`. A separate credential-free `--verify` and criteria run (fetch blocked) reproduced both and left the sealed files byte-identical. Codex matched the manifest and independently reproduced the page and the criteria offline.
- **Evidence** (`data/research/cpmm-activity-checks/cpmm-activity-check-06`, git-ignored; preserve): manifest `1efa995f391695344d130eafbfc462f56ab0b6e70e0fca841dc32f7cea3fc6c2`. No credential or endpoint text appears in the evidence or the stored response body.
- **Page**: `20` records (full page, `POTENTIALLY_TRUNCATED`), all `finalized`, `0` null block times, `0` memos, block times `23:15:20Z`–`00:14:31Z` (`3,551 s`), slots `479173516`–`479190134`, `16` distinct slots. `15` succeeded and `5` failed, with four different `InstructionError` codes (`Custom 1005` at instruction `4`; `Custom 1` and twice `Custom 1510146049` at instruction `0`; `Custom 6001` at instruction `1`); the page does not identify the programs. Only two slots hold several records: `479177901` (`23:30:55Z`, `4` records, `2` failed) and `479176245` (`23:25:00Z`, `2` records, `1` failed).
- **Against the target-selection heuristics** (review only; `1` of `5` within):

  | Signal                           | Observed                                                 | Heuristic                                | Status  |
  | -------------------------------- | -------------------------------------------------------- | ---------------------------------------- | ------- |
  | Newest record age at check start | `310 s`                                                  | `<= 60 s`                                | outside |
  | Pace                             | `20` records over `3,551 s` = `0.34` per minute          | `2` to `4` per minute                    | outside |
  | Largest gap                      | `1,041 s` (`23:47:45Z`–`00:05:06Z`)                      | `< 60 s`                                 | outside |
  | Clustering                       | `maxPerSlot 4`; at most `4` records in any `10 s` window | `maxPerSlot <= 4`; at most `4` in `10 s` | within  |
  | Failed records                   | `5` of `20`                                              | `0` preferred                            | outside |

- **Capture decision**: **held** on recency (`310 s`), pace (`0.34` per minute), the largest gap (`1,041 s`) and failed records (`5` of `20`). At this pace a `300 s` window would expect about `1.7` address records (V4 ceiling `22` retrievals), and any in-window failure would invoke the pending failed-transaction policy. Clustering was within the heuristic. **FLOAT's LP `PASS` stands** (§52). No active-window packet is prepared.
- **Pause**: live candidate runs are **paused**. All three reproduced LP passes are held on activity: `USELESS` too busy with many failures (§46), `SDEX` too quiet (§51) and `FLOAT` quiet with failures (this section). No refresh, LP screen, activity check or V4 packet is prepared. The summary and the proposed conditions for reopening target selection are in assessment §8.38.72 (revision 4), for review. A held pool reopens only on a usable public counts read that passes the quiet and over-budget checks together, with no `UNKNOWN` window. The `30`-minute freshness limit applies when the Helius page would run; if the read has gone stale by then, the page does not run and the case returns for review. There is no waiting period. The first option for review is the `cpmm-public-counts-01` packet (`.tmp/pc01-packet`, assessment §8.38.74): at most `4` credential-free GETs for `SDEX` and `FLOAT`. `USELESS` is left out: about `82` address records per `300 s`, extrapolated from one page. Any later Helius page needs a plausible fit from that read and separate approval. A new refresh needs a stated reason to reach meaningfully different pools. Every public-to-address comparison records its windows, overlap and coverage, and labels public window endpoints `INFERRED` when they come from the host completion time. A numeric rate ratio is given only when comparable coverage is established; otherwise it is omitted. The in-window failed-transaction refusal is reviewed offline in assessment §8.38.73 and kept, with a checklist for the Step 8 handoff. The `90%` holder-burn requirement, the five activity heuristics, the LP-first order, the screen budgets and the V4 limits are unchanged, and any new request needs the operator's separate approval.

## 54. Public Counts Packet `cpmm-public-counts-01` (SDEX, FLOAT; Built Offline, Not Run) and Step 8 Handoff Design

- **Packet**: `.tmp/pc01-packet` (revision 3), tool `public-counts-check.mjs` (`3eafdaa15e00ca5cdeb4d9012547f06dd47972273e5fa32bd9bb54a452469ebe`; revisions 1 `2f2cd253…27ad` and 2 `967e38b5…95f4` are superseded).
  - **Requests**: exactly `4` credential-free GETs (DexScreener and GeckoTerminal, one each per pool), with zero retries and zero redirects.
  - **Identity**: exact pool identity checks.
  - **Checks**: the existing quiet and over-budget checks, applied together. `PLAUSIBLE_FIT` needs usable exact-pool responses from both sources, each with at least one usable count window. With one source down, or with an exact-pool response that has no usable count window, the other's counts stay visible and the fit is `UNKNOWN`, or `NOT_A_FIT` if those counts fail a check.
  - **Labels**: inferred window endpoints, no ratio.
  - **Freshness**: a `30`-minute Helius dispatch deadline per pool.
  - **Evidence**: written to `.tmp/public-counts-01`; `--verify` reproduces the result offline and rejects any ledger record whose outcome disagrees with its HTTP status (`LEDGER_STATUS`).
  - **Offline checks**: `33` of `33` tests and `20` of `20` mutations. See assessment §8.38.74 and the packet `README.md`.
- **Run**: once, on `2026-12-09`, after the operator's separate approval; both pools `NOT_A_FIT` (§55).
- **Not run** (as built): the live read needs the operator's separate approval. If approved, the operator runs, from the repository root:

  ```powershell
  node .tmp/pc01-packet/public-counts-check.mjs --live --expected-sha256 3eafdaa15e00ca5cdeb4d9012547f06dd47972273e5fa32bd9bb54a452469ebe
  ```

  Then they share the output for review.

- **After the read**: a Helius activity page needs a `PLAUSIBLE_FIT`, its own packet, separate approval and dispatch before the recorded deadline.
- **Step 8**: [`cpmm-step8-evidence-handoff-design.md`](cpmm-step8-evidence-handoff-design.md), design only and report-only. It covers the handoff principles, the V4-to-strategy field mapping, the typed path to the exact recomputed LP `burned` and `issued` amounts, decisions D1–D8 (the market-input decisions are carried forward for review) and the acceptance-test matrix. The operator accepted the LP extraction design (§3.3, path P1) to carry forward as report-only on 2026-12-08; no decision is adopted. Strategy wiring follows a reviewed V4 evidence capture.
- **Unchanged**: the failed-transaction refusal, the `90%` holder-burn requirement, the activity criteria and the request budgets. Live candidate runs stay paused until a request is approved.

## 55. Public Counts Read `cpmm-public-counts-01` (SDEX, FLOAT; `2026-12-09T01:36:51Z`): Both `NOT_A_FIT` on the Quiet Check; Activity Holds Stand (Approval Consumed)

The approved read `cpmm-public-counts-01` (§54; assessment §8.38.75) ran once. The operator ran it after separate approval, from the repository root, with tool `.tmp/pc01-packet/public-counts-check.mjs` revision 3 (`3eafdaa15e00ca5cdeb4d9012547f06dd47972273e5fa32bd9bb54a452469ebe`). A PowerShell block first checked the tool hash and that `.tmp/public-counts-01` did not exist. Run ID `cpmm-public-counts-01` is **consumed**: its evidence directory is created exclusively, so the tool refuses a rerun.

- **Requests**: `4` of `4` credential-free GETs, all HTTP `200` with complete bodies, `1,004`–`1,010 ms` apart, no retries or redirects. Dispatched `01:36:51.537Z`–`01:36:54.742Z`: DexScreener SDEX (`2,652` bytes, `196 ms`), GeckoTerminal SDEX (`1,691`, `292 ms`), DexScreener FLOAT (`2,670`, `108 ms`), GeckoTerminal FLOAT (`1,737`, `185 ms`). All four named the exact pool. No Helius, RPC or other request.
- **Result** (swaps per `300 s`, lower–higher of the two sources):

  | Pool         | m5     | h1            | h6            | Over-budget | Quiet           | Fit                                    |
  | ------------ | ------ | ------------- | ------------- | ----------- | --------------- | -------------------------------------- |
  | `SDEX/WSOL`  | `0.00` | `0.50`        | `0.93`        | `PASS`      | `FAIL` (h1, h6) | **`NOT_A_FIT`** (`CHECK_FAILED:quiet`) |
  | `FLOAT/WSOL` | `0.00` | `0.83`–`0.92` | `0.85`–`0.86` | `PASS`      | `FAIL` (h1, h6) | **`NOT_A_FIT`** (`CHECK_FAILED:quiet`) |

  Both sources were usable for both pools: no single-source, missing or conflicting window.

- **Freshness cutoffs, recorded as cutoffs only**:
  - SDEX: read at `2026-12-09T01:36:51.733Z`, cutoff `2026-12-09T02:06:51.733Z`;
  - FLOAT: read at `2026-12-09T01:36:53.661Z`, cutoff `2026-12-09T02:06:53.661Z`.

  Each cutoff is the latest dispatch time a Helius page could have used against this read. Neither is a count-window endpoint or an activity time, and neither authorizes anything. No page is proposed from this read.

- **Verification**: the operator's offline `--verify` reproduced all four responses and both results. A separate credential-free `--verify` with `fetch` blocked returned `VERIFIED` (exit `0`) and left the evidence byte-identical.
- **Evidence** (`.tmp/public-counts-01`, git-ignored; **preserve**, never delete or rewrite): `requests.json` `961510c8eb7eb4652ebdab99fe63fe732d37fb64f90d75f98c19b595e0caed12`, `public-counts.json` `b0e8559c258713a722c63bcecbf202f458c32abe033715df5714daf6f58c8d25`, and four bodies (hashes in assessment §8.38.75).
- **Holds**: **the SDEX (§51) and FLOAT (§53) activity holds stand.** Their LP `PASS`es stand as admission evidence. No activity check, LP screen or V4 packet is prepared, and live candidate runs stay paused.
- **Next**: an offline proposal on whether to run another candidate search is in `.tmp/next-search-after-pc01.md`, for review. Any new request needs separate approval.
  - **Revision 2 (2026-12-09)** corrects the overlap: `4` pool IDs were shared overall, and `0` eligible CPMM/WSOL/SPL IDs.
  - It also narrows S3 to a one-GET probe that stops after page 1. At revision 2 the probe was not yet requested; it has since run once (§56).
  - **Packet built (2026-12-09), then run once (§56)**: `.tmp/txo01-packet` (`cpmm-tx-order-probe-01`).
    - Tool SHA-256: `699067519b43a5ae287593a70435b7e19124f5755457f2b78f26623f6c12286a`.
    - The request: one pinned page-1 GET, with `1` attempt, `0` retries and no redirects.
    - Offline `--verify` recomputes the verdict.
    - `26` tests pass, and `28` of `28` mutations are caught.
    - Evidence would go to `.tmp/tx-order-probe-01`, which must not exist before the run.
    - The run needs the operator's separate approval (assessment §8.38.75).
    - **Ran once on 2026-12-09:** `ABOVE_BAND`, recorded in §56.
  - Live requests stay paused.

## 56. Transaction-Ordered List Probe `cpmm-tx-order-probe-01` (S3; `2026-12-09T02:58:57Z`): `ABOVE_BAND`, Last Row `3,679` Swaps in 24 Hours, No Unseen WSOL Row in the Band (Approval Consumed)

The operator ran the approved S3 probe once from the repository root (§55; assessment §8.38.76), using tool `.tmp/txo01-packet/tx-order-probe.mjs` (`699067519b43a5ae287593a70435b7e19124f5755457f2b78f26623f6c12286a`). A PowerShell block first checked the tool hash and that `.tmp/tx-order-probe-01` did not exist. Run ID `cpmm-tx-order-probe-01` is **consumed**.

- **Request**: `1` of `1` GET, HTTP `200`, a complete `32,809`-byte body in `193 ms`. There were no retries or redirects, and no credentials, RPC or Helius.
- **Result**: **`ABOVE_BAND`** (`LAST_ROW_ABOVE_BAND`), as expected in advance.
  - **The page**: form verified, `20` Raydium rows; the h24 order is verified on page 1, from `33,845` down to `3,679`.
  - **Last row** (`#20`, `58fzJMbX…q3z9`, already seen, WSOL): **`3,679` swaps in 24 hours**, above the `2,304` over-budget line.
  - **Discovery band** (`576`–`1,728`): no row.
  - **Unseen WSOL rows**: `5` (`#4`, `#8`, `#9`, `#14`, `#15`), at `5,424`–`13,984`. **None is in the band**; all are above the over-budget line.
  - **Overlap**: `12` of `20` rows were already seen.
- **Verification**:
  - the operator's offline verification and independent recompute both gave `ABOVE_BAND`;
  - a credential-free `--verify` with `fetch` blocked returned `VERIFIED` (exit `0`);
  - a recompute without tool code, with the seen set rebuilt from the retained list bodies, matched.
- **Evidence** (`.tmp/tx-order-probe-01`, git-ignored; **preserve**): `requests.json` `75401bb3250954843bdc1fb301281becea2feb9a572e127e66cefc5d160f3537`, `probe.json` `f57912afa66b23930a43fd42fc15216a3467f55864526728aae47de9be234698`, and the body `bee68d9ada8757dcf575669f5c6a7e3b199730d8f4f3a763e1beafb37bce85be`. The record is in `.tmp/txo01-packet/RESULT.md`.
- **Process shutdown (separate from the result)**: after the last summary line, the process printed `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94`, and PowerShell reported exit code `-1073740791` (`0xC0000409`).
  - The evidence was complete before the exit and verifies.
  - An offline investigation (`.tmp/txo01-shutdown-lab/README.md`) did not reproduce the assertion in `2,820` local runs, so whether the forced `process.exit()` causes it is not established.
  - The five earlier operator-run fetch tools, which end the same way, exited `0`.
  - **Closed as unreproduced** (operator decision, 2026-12-09). The executed packet and its evidence are preserved unchanged.
  - **Mitigation for the next probe packet** (only when a separately reviewed reason to build one exists; effect on the assertion **unconfirmed**): use `process.exitCode` instead of `process.exit()`. Before review, check that:
    - successful and refused paths keep their exit codes (`0` / `1` / `2`);
    - a Windows loopback run writes evidence that verifies.

    A pre-check on a lab copy of this tool passed: all `13` exit-code cases matched the executed tool, and `25` loopback runs verified.

- **Next**: S3 stops here, as its rule says for `ABOVE_BAND`. Live candidate requests stay paused. Any provider request or deeper search needs the operator's separate approval.
