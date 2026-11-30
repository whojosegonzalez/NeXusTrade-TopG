# CPMM Active-Window Composition CLI: Step 7 Contract

**Status**: Draft for independent review, documentation only, on `codex/step7-composition-cli-contract`. Nothing here is implemented. It authorizes no live run, operator command, operator packet or credential load, and adds no command to the runbook. Every qualification, admission and completeness flag stays literal `false`.

It builds on the offline composition accepted through `56120d3451716d968c38299a9bd5516e0f91ebbd` ([composition contract](cpmm-active-window-composition-step7-contract.md)). That acceptance is offline only.

## 1. Scope

**One thin entry point**, `backend/src/scripts/cpmm-active-window.ts`. It does only these things:

- parse arguments;
- build and print a plan with its digest;
- call accepted functions;
- map their frozen results to report lines and an exit code;
- settle the process.

**No duplicated logic.** The CLI never:

- acquires, observes, enumerates or decides;
- seals or verifies anything itself;
- evaluates reconciliation or the flow policy;
- computes an outcome.

**What it reuses, unchanged**:

| Need                    | Reused from                                                                                                                                                                                                                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live composition (§3.3) | `runCpmmActiveWindowComposition`                                                                                                                                                                                                                                                   |
| Verification            | `verifyCpmmActiveWindowResult`                                                                                                                                                                                                                                                     |
| Profile check           | `checkCpmmActiveWindowProfile`                                                                                                                                                                                                                                                     |
| Profile and constants   | `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1`, `CPMM_ACTIVE_WINDOW_CONSTANTS`, `CPMM_RUN_COMPOSITION_LIMITS`                                                                                                                                                                     |
| Output roots            | The existing root-segment constants                                                                                                                                                                                                                                                |
| Observation CLI exports | `isSolanaAddress`, `settleCpmmObservationProcess`, `isCpmmObservationMainModule`, `printableError`, `CPMM_OBSERVATION_COMPONENT_VERSIONS`, `CPMM_OBSERVATION_RUN_CONSTANTS`, `CPMM_OBSERVATION_SIGNALS`, `CPMM_OBSERVATION_CONFIG_ERRORS` and `CPMM_OBSERVATION_DEPENDENCY_ERRORS` |

**What stays unchanged**:

- `cpmm-pool-observation.ts` and its tests;
- its short and extended profiles;
- every accepted module.

**Not in scope**:

- an operator packet, operator preparation or a runbook live command;
- simulated entries, orders or positions;
- strategy, thresholds or admission.

## 2. Modes and arguments

Run from the repository root through `node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-active-window.ts`.

| Mode                   | Arguments                                                                                                                                                                                                                                            | Loads                                                                                                                                       | Writes                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Help**               | `--help`, alone                                                                                                                                                                                                                                      | Nothing                                                                                                                                     | Nothing. Prints the usage and the plan with placeholders.                              |
| **Dry run** (default)  | `--pool <address> --mint <address> --run-id <id>`                                                                                                                                                                                                    | Nothing: no configuration, credential, `fetch` or `ws` client                                                                               | Nothing. Checks the five outputs are absent, then prints the plan and its digest (§4). |
| **Live** (decision K1) | The dry-run arguments plus `--live`                                                                                                                                                                                                                  | Configuration, only after every argument and output check passes, through the existing `loadDaemonEnvironment` and `resolveSolanaEndpoints` | The five bundles, through the accepted composition only                                |
| **Verify**             | `--verify <result-dir>`, plus exactly one directory flag for each role the result's table marks `PRESENT` (`--acquisition-dir`, `--bootstrap-dir`, `--enumeration-dir`, `--observation-dir`), plus optionally `--analysis-credentials` (decision K2) | Nothing by default. With `--analysis-credentials`, the RPC endpoint configuration only. No request either way.                              | Nothing                                                                                |

**Argument rules**, the observation CLI's own:

- Unknown, repeated, positional or empty arguments are refused with fixed text that never echoes an argument (`[CLI_INVALID_ARG]`, exit 1).
- Modes cannot be combined.
- `--pool` and `--mint` must be canonical base58 for 32 bytes, and must differ.
- `--run-id` must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,51}$`. That is the composition's limit, so `<runId>-enumeration` stays a valid history bundle ID.
- There is **no `--profile` flag**. The only profile is the proposed composition profile, and `--profile` is refused.
- An existing output directory is refused (`[OUTPUT_EXISTS:<ROLE>]`, exit 1) before any configuration is loaded, in the dry run too.

**The verify mode's directory flags** must be absolute or relative to the repository root.

- They are resolved, never searched for.
- One supplied for an absent role is passed through, so the verifier reports `SOURCE_ROLE_UNEXPECTED`; the CLI does not decide that itself.
- One missing for a present role is likewise left to the verifier, which reports `SOURCE_MISSING`.

## 3. Behaviour per mode

### 3.1 Help and dry run

These modes construct no session, transport or client, and never read the environment or a credential file. A static test refuses `process.env`, `fetch(`, `ws` and configuration imports outside the live path's lazy loader (CL02).

### 3.2 Verify

The CLI calls `verifyCpmmActiveWindowResult(resultDir, { sources, analysisSecrets? })` once and reports what it returns. Without `--analysis-credentials`, `analysisSecrets` is omitted. The accepted verifier then still checks existence, digests, integrity, dependencies, linkage, the role table and the claims, and limits only the transaction analysis (§7.6 of the composition contract).

**Evidence classes**, each printed with the verifier's fixed codes:

| Class                 | Verifier result                                                                                                                                                                        | Printed                                                                                           | Exit |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---- |
| Valid, decided        | `VERIFIED`; outcome `DECIDED_PAPER_FLOW_ELIGIBLE` or `DECIDED_REFUSED`                                                                                                                 | The outcome and the verified-after-capture section (§5)                                           | 0    |
| Valid, refused        | `VERIFIED`; outcome `DECIDED_REFUSED`                                                                                                                                                  | Every refusal code                                                                                | 0    |
| Partial (no decision) | `VERIFIED`; one of the six pre-decision outcomes                                                                                                                                       | The role table with absence reasons, and the recorded-only failures                               | 3    |
| Analysis-limited      | `ANALYSIS_UNAVAILABLE`                                                                                                                                                                 | "transaction analysis not reproduced: no analysis credentials supplied"; no eligibility or counts | 2    |
| Invalid               | `INTEGRITY_FAILED`, `SOURCE_FAILED`, `DECISION_STATE_INCONSISTENT`, `CLAIMS_INCONSISTENT` or `RECOMPUTATION_MISMATCH`; or a `VERIFIED` bundle whose outcome is `EVIDENCE_NOT_VERIFIED` | The status and codes; no eligibility or counts                                                    | 4    |
| Not sealed            | A `VERIFIED` bundle whose outcome is `EVIDENCE_NOT_SEALED`                                                                                                                             | The role marked `SEAL_FAILED`                                                                     | 5    |

### 3.3 Live (if K1 is accepted)

**Setup**:

- The CLI builds the same plan as the dry run, and refuses unless `checkCpmmActiveWindowProfile` returns no codes.
- It loads the configuration lazily: an https RPC URL and an explicit wss stream URL, each without a fragment.
- It loads the `ws` client lazily.

**The run**: one call to `runCpmmActiveWindowComposition`, with:

- the real `fetch` and clock;
- `setTimeout` and `clearTimeout`;
- an `AbortSignal` linked to the signal listeners (§6);
- `historyComponentVersions` (§4);
- the observation component versions and run constants, unchanged.

It then reports the frozen result. `--live` is not operator approval, and the help text says so.

**Testing**: the live path is exercised offline only, with injected dependencies, as the accepted observation CLI's is. This contract adds no live command to the runbook.

## 4. Plan and digest

The plan is printed in every mode except verify. It is a JSON object with fixed key order:

- `kind: "CPMM_ACTIVE_WINDOW_CLI_PLAN"`, `version: 1`;
- `executionContext: "PAPER_RESEARCH_OBSERVATION_ONLY"`;
- `mode` (`HELP`, `DRY_RUN` or `LIVE`);
- `liveExecution: "NOT_APPROVED: offline acceptance only; no operator-limit review or approval"`;
- `liveFlag` (the observation CLI's meaning: not approval);
- `profile`:
  - `label: "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1"`;
  - `status: "PROPOSED_NOT_APPROVED_FOR_LIVE_USE"`;
  - the complete `limits`, `runConstants`, `compositionConstants` and `runCompositionLimits`;
  - `derivedFrom: "PROPOSED_EXTENDED_OBSERVATION_PROFILE_V1"`, with `changes` (lifetime 350,000 → 365,000 ms; tracked signatures 256 → 22);
- `target`: pool and mint, or placeholders in help;
- `runId`;
- `outputs`: the five project-relative directories (acquisition, bootstrap, enumeration, observation, result) and `existingOutput: "REFUSED"`;
- `budget`:
  - the session lifetime;
  - attempts by use (acquisition 2, bootstrap 1, enumeration at most 5, transactions at most 22, ceiling 30);
  - `SOLANA_RPC` pacing, 2,500 ms;
  - one WebSocket connection with one subscription;
  - no retry, rerun or backfill;
- `timeline`:
  - the warm-up (60,000 + 5,000 ms after acknowledgement);
  - the enumeration bound (30,000 ms);
  - the freshness ceiling (15,000 ms);
  - the post-decision margin (10,000 ms);
  - the hook bounds (15,000 and 5,000 ms);
- `componentVersions`:
  - `observation`: `CPMM_OBSERVATION_COMPONENT_VERSIONS`;
  - `history`: a new constant, `CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS`, with its source paths. Like the observation CLI's versions, it holds the commit that last changed each file, and a test checks each value against `git log` (CL12).
  - `composition`: the same commit-of-last-change for `cpmm-pool-observation-run.ts`, the composition, the result evidence, slice 3 and the policy;
- `eligibility`:
  - `basis: "VERIFIED_AFTER_CAPTURE_AS_OF_D"`;
  - `answerAtDecisionTime: "NOT_AVAILABLE"` (§5);
- `flags`: every qualification and non-certification flag, each `false`.

The digest is the SHA-256 of the printed plan JSON, computed as the observation CLI computes its own. The same arguments always give the same digest. The plan holds no credential, URL or environment value: the live configuration is never part of it.

## 5. Decision time versus verification after capture

The CLI must never present eligibility as something known at the decision.

- **Runtime section**, labelled `RUNTIME OBSERVATION`:
  - whether a decision was captured;
  - D;
  - the readiness reason;
  - the attempts before and after D;
  - stop reasons, cancellation and hook outcomes.

  It never contains eligibility or counts.

- **Verified section**, labelled `VERIFIED AFTER CAPTURE, AS OF D`:
  - the outcome;
  - `paperOnlyFlowEligible`;
  - counts, only when eligible and `VERIFIED`;
  - every refusal code.

  It is preceded by the fixed line: `No answer was available at decision time; this was computed after sealing, as of D.`

- **Exit codes never encode eligibility.** An eligible and a refused decided result both exit 0. Eligibility is read from the report, never inferred from success.
- **The final JSON report line** carries `eligibilityBasis: "VERIFIED_AFTER_CAPTURE"` and `answerAtDecisionTime: "NOT_AVAILABLE"`, and keeps the two sections in separate keys.

## 6. Cancellation, shutdown and exit codes

**Cancellation (live only)**:

- SIGINT and SIGTERM listeners are installed only around the composition call. The first signal prints `[LIVE] <signal> received` once and aborts the composition's signal.
- The accepted composition then settles within its own bounds and seals and verifies what it has. Before a decision the outcome is `CANCELLED_BEFORE_DECISION`; after one, the decision is refused with `RUN_NOT_SUCCEEDED`.
- Listener installation failures and removal failures are handled exactly as in the observation CLI (`[SIGNAL_INSTALL_FAILED]` before any run; `SIGNAL_REMOVE_FAILED:<signal>` reported after).
- Help, dry run and verify install no listeners.

**Shutdown**: once the result is known, the CLI calls `settleCpmmObservationProcess(exitCode)`. That sets the exit code and lets the process drain; only a process still alive 5,000 ms later is forced to exit, with the same code and the existing fixed notice.

**Exit codes** (the observation CLI's numbering, with this composition's meanings):

| Code | Meaning                                                                                                                      |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| 0    | Help, dry run, or a decided result (eligible or refused) whose result bundle is `VERIFIED`                                   |
| 1    | Invalid arguments, configuration or output; `SETUP_REFUSED`; an unexpected error. Nothing is written.                        |
| 2    | Evidence limited: `ANALYSIS_UNAVAILABLE` (verify without credentials)                                                        |
| 3    | The run ended without a decision (a pre-decision outcome), with intact, verified evidence                                    |
| 4    | Evidence not verified (any non-`VERIFIED` status other than limited, or outcome `EVIDENCE_NOT_VERIFIED`)                     |
| 5    | A bundle could not be sealed (`EVIDENCE_NOT_SEALED` or the result seal failed)                                               |
| 6    | Cancelled (a signal was received): `CANCELLED_BEFORE_DECISION`, or a decision refused for `RUN_NOT_SUCCEEDED` after a signal |
| 7    | The result would have exited 0, 2 or 3, but a signal listener could not be removed                                           |

**Precedence**: 5 > 4 > 6 > 3 > 2 > 0. Code 7 replaces only 0, 2 and 3, and the failure is still reported.

**Output safety**: no credential, URL, raw configuration or free exception text is ever printed. Refusals are fixed messages, and errors go through `printableError` and the existing fixed configuration and dependency refusals.

## 7. Proposed files, pin and tests

| Path                                                                           | Change                                                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/scripts/cpmm-active-window.ts`                                    | New thin entry point (§1–§6). Imports only.                                                                                                                                 |
| `backend/src/scripts/cpmm-active-window.test.ts`                               | New offline tests: injected `fetch`, `ws` constructor, clock, timers, signal source and configuration loader. Composed runs reuse the accepted composition through the CLI. |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`                    | Two exact allowed-addition paths with near-miss refusals, **in a separate commit**. `REVIEWED_RUNNER_COMMIT` and the reviewed blobs are unchanged.                          |
| `scripts/vitest.cpmm-scripts.config.ts` and `scripts/verify-isolated.test.mjs` | The test added by name                                                                                                                                                      |
| This contract, the assessment (§8.38.37) and the runbook (§24)                 | Status and record; the runbook documents help, dry run and verify only                                                                                                      |

**Tests** (CL01–CL14):

| ID   | Case                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| CL01 | Help and dry run: exact plan, stable digest, five outputs, profile and versions. Nothing loaded, opened or written; no listener installed.       |
| CL02 | Static: no `process.env`, `fetch(`, `ws`, configuration or composition logic outside the lazy live path; imports limited to the accepted modules |
| CL03 | Argument refusals, including `--profile`, combined modes and over-long run IDs. Fixed text, never echoed, exit 1.                                |
| CL04 | Existing outputs refused before configuration, in the dry run and live                                                                           |
| CL05 | Verify, valid decided eligible (genuine bundle): exit 0, the two sections, the fixed decision-time line                                          |
| CL06 | Verify, decided refused (quiet window): exit 0, refusals printed, no counts                                                                      |
| CL07 | Verify, partial (empty bootstrap): exit 3, role table and absence reasons                                                                        |
| CL08 | Verify without `--analysis-credentials`: exit 2; with a missing or swapped source: exit 4                                                        |
| CL09 | Verify of tampered bundles (counts, non-certifications, decision-time copy): exit 4 with the verifier's codes                                    |
| CL10 | Live, offline, with injected dependencies: an eligible run exits 0; a pre-decision outcome exits 3; a seal failure exits 5                       |
| CL11 | Cancellation before and after D: exit 6, evidence sealed; listeners removed; a removal failure gives exit 7 for 0, 2 or 3 only                   |
| CL12 | Component versions equal each source file's last-change commit; the observation CLI's constants unchanged                                        |
| CL13 | No credential, URL or host in any output line, report or written file                                                                            |
| CL14 | Eligibility never encoded in the exit code: eligible and refused decided runs both exit 0, and the report distinguishes them                     |

## 8. Decisions for review

1. **K1 Live mode.**
   - **Proposed**: include `--live` in the implementation, exercised offline only with injected dependencies. This matches the accepted observation CLI, keeps one entry point, and adds no runbook command and no approval.
   - **Alternative**: implement help, dry run and verify first, and add `--live` in a later contract.
2. **K2 Analysis credentials in verify.**
   - **Proposed**: an explicit `--analysis-credentials` flag. It loads only the RPC endpoint configuration through the reviewed loader, makes no request and prints nothing from it. Without it, analysis-bearing results can never be confirmed as `VERIFIED` (exit 2).
   - **Alternative**: verify never loads configuration, as the observation CLI's `--verify` does.
3. **K3 Decided-refused exit code.**
   - **Proposed**: 0, because a refusal is a valid, verified outcome, not a failure.
   - **Alternative**: a distinct code for decided-refused, which would make the exit code partly encode eligibility. It is not proposed.
4. **K4 Composition component versions.**
   - **Proposed**: record them in the plan only (information). The result manifest keeps the observation and history versions the accepted composition already records.
