# CPMM Active-Window Composition CLI: Step 7 Contract

**Status**: **Offline implementation accepted after independent review through `921d14a466aaa9ed5a370f138b71fe82e6ba45b3`** (137 affected tests, 4 review checks, all 10 version comparisons, and the pin check independently passed; integrated into `main` by fast-forward). **This acceptance is offline only.** It authorizes no live run, operator command, operator packet, or credential load, and adds no live command to the runbook. Every qualification, admission and completeness flag stays literal `false`.

It builds on the offline composition accepted through `56120d3451716d968c38299a9bd5516e0f91ebbd` ([composition contract](cpmm-active-window-composition-step7-contract.md)). That acceptance is offline only.

The [AW03 follow-up](cpmm-active-window-scoped-failures.md) specifies the manifest selector and
updated pins for new captures. The historical CLI contract below does not change old bundles.

## 1. Scope

**One thin entry point**, `backend/src/scripts/cpmm-active-window.ts`. It does only these things:

- parse arguments;
- build and print a plan with its digest;
- call accepted functions;
- map their frozen results to report lines and an exit code;
- settle the process.

**No duplicated logic.** The CLI never acquires, observes, enumerates, decides, seals, verifies, evaluates or computes an outcome itself.

**Reused unchanged**:

- from the composition: `runCpmmActiveWindowComposition`, `verifyCpmmActiveWindowResult`, `checkCpmmActiveWindowProfile`, `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` and its label, `CPMM_ACTIVE_WINDOW_CONSTANTS`, `CPMM_RUN_COMPOSITION_LIMITS` and the output root segments;
- from the observation CLI: `isSolanaAddress`, `settleCpmmObservationProcess` (with `CPMM_OBSERVATION_SHUTDOWN_GRACE_MS`), `isCpmmObservationMainModule`, `CPMM_OBSERVATION_COMPONENT_VERSIONS`, `CPMM_OBSERVATION_RUN_CONSTANTS`, `CPMM_OBSERVATION_SIGNALS`, the `CpmmObservationSignalSource` type, `CPMM_OBSERVATION_CONFIG_ERRORS` and `CPMM_OBSERVATION_DEPENDENCY_ERRORS`;
- from the configuration: the existing `loadDaemonEnvironment` and `resolveSolanaEndpoints`, both loaded lazily.

**Correction**: the observation CLI's `printableError` trusts only refusals created inside that module, through a private set. The new CLI therefore keeps its own small fixed-text refusal set with the same rule: only its own refusals are printed as text, and any other error prints `[UNEXPECTED_ERROR]`.

**Unchanged**: `cpmm-pool-observation.ts`, its tests, its profiles and every accepted module, including the manifest schemas (K4).

**Not in scope**:

- an operator packet, operator preparation or a runbook live command;
- simulated entries, orders or positions;
- strategy, thresholds or admission.

## 2. Modes and arguments

Run from the repository root through `node backend/node_modules/tsx/dist/cli.mjs backend/src/scripts/cpmm-active-window.ts`.

| Mode                          | Arguments                                                                                                                   | Configuration                                                                | `fetch` / `ws`             | Writes                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------- | ------------------------------------- |
| **Help**                      | `--help`, alone                                                                                                             | None                                                                         | None                       | Never                                 |
| **Dry run** (default)         | `--pool <address> --mint <address> --run-id <id>`                                                                           | None                                                                         | None                       | Never                                 |
| **Live** (K1)                 | The dry-run arguments plus `--live`                                                                                         | Loaded lazily, after every argument and output check                         | Loaded after configuration | Only through the accepted composition |
| **Verify**                    | `--verify <result-dir>`, plus `--acquisition-dir`, `--bootstrap-dir`, `--enumeration-dir` and `--observation-dir` as needed | None by default                                                              | **Never**                  | Never                                 |
| **Verify, credentialed** (K2) | Verify plus `--analysis-credentials`                                                                                        | Loaded lazily: `SOLANA_RPC_URL` only, which must be https without a fragment | **Never**                  | Never                                 |

**Argument rules**, the observation CLI's own:

- Unknown, repeated, positional or empty values, and `--flag=value` forms, are refused with fixed text that never echoes an argument (`[CLI_INVALID_ARG]`, exit 1).
- Modes cannot be combined.
- `--pool` and `--mint` must be canonical base58 for 32 bytes, and must differ.
- `--run-id` must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,51}$` (the composition's limit).
- There is no `--profile` flag; it is refused as unknown.
- **In the dry run and live**, an existing output is refused with `[OUTPUT_EXISTS] <role>` (exit 1), before any configuration is loaded.
- **In verify**, the directory flags are resolved against the repository root, never searched for, and passed straight to the verifier. A directory for an absent role, or a missing directory for a present one, is reported by the verifier (`SOURCE_ROLE_UNEXPECTED`, `SOURCE_MISSING`), never decided by the CLI.

**"Nothing written" is promised only where it is guaranteed** (refinement 4):

- Help, dry run and both verify modes never call a writer.
- In live mode, a refusal before the composition call writes nothing.
- After the composition is called, anything written is the accepted composition's own sealed evidence, which is never overwritten. An unexpected error at that point may leave such bundles behind.

## 3. Behaviour and reports per mode

Reports contain **only what accepted public APIs return** (refinement 1). The CLI never rereads raw bundle files, never infers a missing observation, and never widens an accepted API. A field an API does not expose is printed with the fixed value `NOT_EXPOSED_BY_<API>`.

### 3.1 Help and dry run

These modes construct no session, transport or client, read no environment and install no listener. They print fixed status lines, the plan (§4) and its digest.

### 3.2 Verify (default and credentialed)

The CLI makes exactly one call: `verifyCpmmActiveWindowResult(resultDir, { sources, analysisSecrets? })`.

- **Default verify** omits `analysisSecrets`. The accepted verifier still checks existence, digests, integrity, dependencies, linkage, the role table and the claims, and limits only the transaction analysis.
- **Credentialed verify** passes `analysisSecrets: [SOLANA_RPC_URL]`. That is the same rule the live run uses: the run core's analysis secrets are the RPC URL plus any further secrets, and the CLI passes none.
- **Neither mode** loads `fetch` or `ws`, or makes a request.

**The verify report** carries the verifier's `status`, `codes`, `manifestSha256` and `outcome` projected through the closed, known outcome vocabulary (`UNKNOWN` for anything outside that vocabulary, never stringifying or retaining untrusted values). When `recomputed` is not null, it also carries:

- `decisionTimeMs`, `notEvaluated` and the role classifications (`integrity`, `replay`, `recorded`);
- the links, the refusals and the decision-state check status;
- `paperFlowEligibleAsOfDecision`: `true` only when `status === "VERIFIED"` and `outcome === "DECIDED_PAPER_FLOW_ELIGIBLE"` (with `recomputed` eligible), `false` for other verified sealed outcomes, and `NOT_VERIFIED` whenever verification fails or the bundle is `EVIDENCE_NOT_SEALED` / `EVIDENCE_NOT_VERIFIED` / `UNKNOWN` outcome;
- counts, only when `status === "VERIFIED"` and `outcome === "DECIDED_PAPER_FLOW_ELIGIBLE"` (otherwise `null`).

When `recomputed` is null, those fields are `NOT_AVAILABLE`. Text lines use the same projected outcome (`UNKNOWN`) and gated eligibility (`yes`, `no`, or `NOT_VERIFIED`). Three fields are always fixed, because the verifier does not expose them: `runtimeLifecycle`, `roleAbsenceReasons` and `runExecutionStatus`, each `NOT_EXPOSED_BY_VERIFIER`.

**Verify exit codes describe the evidence only**, never this process's own run:

| Verifier result                                                                                                                                                                 | Exit |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| A status other than `VERIFIED` and `ANALYSIS_UNAVAILABLE` (`INTEGRITY_FAILED`, `SOURCE_FAILED`, `DECISION_STATE_INCONSISTENT`, `CLAIMS_INCONSISTENT`, `RECOMPUTATION_MISMATCH`) | 4    |
| `VERIFIED` with outcome `EVIDENCE_NOT_SEALED`                                                                                                                                   | 5    |
| `VERIFIED` with outcome `EVIDENCE_NOT_VERIFIED`                                                                                                                                 | 4    |
| `ANALYSIS_UNAVAILABLE` (default verify, source checks passed)                                                                                                                   | 2    |
| `VERIFIED` with a pre-decision outcome, `CANCELLED_BEFORE_DECISION` included (a partial run)                                                                                    | 3    |
| `VERIFIED` with a decided outcome, eligible or policy-refused                                                                                                                   | 0    |

Verify cannot see whether the sealed run itself failed after D: the run status is in the runtime lifecycle, which the verifier does not expose. It therefore reports `runExecutionStatus: NOT_EXPOSED_BY_VERIFIER`, and its exit code stays about the evidence.

### 3.3 Live (K1, exercised only with synthetic injected dependencies)

**Setup**:

- The CLI builds the same plan as the dry run, and refuses unless `checkCpmmActiveWindowProfile` returns no codes.
- It loads the configuration through the existing loader, then resolves the endpoints: an explicit wss stream URL, an https RPC URL, and no fragment in either. Each refusal is a fixed `CPMM_OBSERVATION_CONFIG_ERRORS` or `CPMM_OBSERVATION_DEPENDENCY_ERRORS` text.
- It loads the `ws` client.

**The run**: one call to `runCpmmActiveWindowComposition`, with:

- `secrets: []`;
- the injected or real `fetch`, clock and timers;
- an `AbortSignal` linked to the signal listeners;
- `historyComponentVersions` (§4);
- the observation component versions and run constants.

**The live report** carries only fields of the composition's frozen public result:

- the projected outcome (through the closed live outcome vocabulary, `UNKNOWN` otherwise), first failure and refusals;
- eligibility (`true` / `false` when sealed and verified with an eligible or refused/partial outcome; `NOT_VERIFIED` otherwise), and counts only when eligible and `SUCCEEDED`;
- the source table, with its absence reasons;
- the links;
- the decision: captured, D, and the snapshot's readiness;
- the run's status, first failure, clock failure, cleanup failures, session stop reason, HTTP attempts, owner terminal cause and transport factory calls;
- the verified-after-capture section;
- the result bundle's seal and its verification status and codes.

The lifecycle details the composition seals but does not return, such as attempts by purpose, the hook end reason and the capture refusal, are printed as `NOT_EXPOSED_BY_COMPOSITION_RESULT`.

**Live exit codes** (K3 and refinement 2), first matching rule:

| Rule                                                                                                                  | Exit   |
| --------------------------------------------------------------------------------------------------------------------- | ------ |
| `SETUP_REFUSED`: 6 when a signal was received, otherwise 1                                                            | 1 or 6 |
| `EVIDENCE_NOT_SEALED`, or the result bundle not sealed                                                                | 5      |
| `EVIDENCE_NOT_VERIFIED`, or the result bundle's verification not `VERIFIED`                                           | 4      |
| A signal was received, or the outcome is `CANCELLED_BEFORE_DECISION`                                                  | 6      |
| A pre-decision outcome (verified partial run)                                                                         | 3      |
| A decided outcome whose run is not `SUCCEEDED`: an operational failure after D, such as a socket or hook failure (K3) | 3      |
| A decided outcome, eligible or ordinary policy-refused, with collection succeeded and the evidence verified           | 0      |

## 4. Plan and digest

The plan is printed in help, the dry run and live, as a JSON object with fixed key order:

- `kind: "CPMM_ACTIVE_WINDOW_CLI_PLAN"`, `version: 1`;
- `executionContext: "PAPER_RESEARCH_OBSERVATION_ONLY"`, `mode`;
- `liveExecution`: "NOT_APPROVED", for offline acceptance only;
- `liveFlag`: not approval;
- `profile`:
  - its `label` and `status` (not approved for live use);
  - the complete `limits`, the run constants, the composition constants and the hook bounds;
  - `derivedFrom`, the extended profile, and the two `changes`;
- `target`, `runId`;
- `outputs`: the five project-relative directories and `existingOutput: "REFUSED"`;
- `endpoints`: labels only, never values;
- `sessionBudget` (refinement 4, inside the never-extended session lifetime):
  - the lifetime;
  - the acquisition and bootstrap bounds;
  - the owner ceiling;
  - the attempt allocation (2 + 1 + 5 + 22 = 30), the lane and pacing;
  - one connection, no retry;
- `timeline`: the warm-up, the enumeration bound, the freshness ceiling, the post-decision margin and the settle bound;
- `localOverhead` (refinement 4, separate from the session):
  - the acquisition seal and verification run inside the lifetime;
  - the history, observation and result seals and every verification run after the session has stopped;
  - there is no hard wall-clock bound, and the data bounds limit size, not time;
- `shutdownFallback` (refinement 4, separate again): the 5,000 ms grace once the result is known. It bounds neither sealing nor verification.
- `componentVersions`:
  - `observation`;
  - `history`, from `CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS` with its sources;
  - `composition`, plan only (K4);
- `eligibility`: `basis: "VERIFIED_AFTER_CAPTURE_AS_OF_D"` and `answerAtDecisionTime: "NOT_AVAILABLE"`;
- `flags`: all `false`.

The digest is the SHA-256 of the printed plan JSON. The plan holds no credential, URL or environment value.

**Component versions**: each value names the commit that last changed its source file when this CLI was implemented (§9 lists them). Because `.github/workflows/isolated-verification.yml` uses `fetch-depth: 0`, CL12 resolves every version through `git` against its source file's last-change commit and verifies every source path exists.

## 5. Decision time versus verification after capture

- **Runtime section**, labelled `RUNTIME OBSERVATION`: it holds no eligibility or counts.
- **Verified section**, labelled `VERIFIED AFTER CAPTURE, AS OF D`. It is preceded by the fixed line `No answer was available at decision time; this was computed after sealing, as of D.`
- **Exit codes never encode eligibility.** An eligible and an ordinary policy-refused result both exit 0 (K3).
- **The final JSON line** carries `eligibilityBasis: "VERIFIED_AFTER_CAPTURE"` and `answerAtDecisionTime: "NOT_AVAILABLE"`, with the runtime and verified sections in separate keys.

## 6. Cancellation, shutdown and exit codes

**Cancellation (live only)**:

- SIGINT and SIGTERM listeners exist only around the composition call. The first signal prints `[LIVE] <signal> received` once and aborts the composition's signal.
- Installation and removal follow the observation CLI. A listener that attached and then threw is still removed. A failed install refuses the run with `[SIGNAL_INSTALL_FAILED]` and names any cleanup failure.
- Help, the dry run and both verify modes install no listeners.

**Shutdown**: `settleCpmmObservationProcess(exitCode)`.

**Exit codes**:

| Code | Meaning                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 0    | Help or dry run, or a verified decided result: eligible or ordinary policy-refused, with collection succeeded |
| 1    | Invalid arguments, configuration or output; `SETUP_REFUSED`; an unexpected error                              |
| 2    | Evidence limited (default verify)                                                                             |
| 3    | A verified partial run, or an operational failure with intact evidence, including one after D                 |
| 4    | Evidence not verified                                                                                         |
| 5    | A bundle could not be sealed                                                                                  |
| 6    | Cancelled: this process received a signal                                                                     |
| 7    | A signal listener could not be removed, when the code would otherwise have been 0 or 2                        |

**Precedence**: 5 > 4 > 6 > 3 > 2 > 0.

- A listener-removal failure replaces **only 0 or 2** with 7 (refinement 2). With any other code it is reported alongside the earlier failure, and that code stands.
- Nothing prints a credential, URL, raw configuration or free exception text.

## 7. Files, pin and tests

| Path                                                                           | Change                                                                                                                                                                   |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend/src/scripts/cpmm-active-window.ts`                                    | The thin entry point                                                                                                                                                     |
| `backend/src/scripts/cpmm-active-window.test.ts`                               | Offline tests with injected dependencies. Composed live runs use synthetic transports. The harness is ported from the accepted composition test, with a provenance note. |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`                    | Two exact allowed-addition paths with near-miss refusals, **in a separate commit**                                                                                       |
| `scripts/vitest.cpmm-scripts.config.ts` and `scripts/verify-isolated.test.mjs` | The test added by name                                                                                                                                                   |
| This contract, assessment §8.38.37 and runbook §24                             | Status and record. The runbook documents help, dry run and verify only.                                                                                                  |

**Tests**: CL01–CL14 from revision 0, adjusted as below, plus CL15–CL18 for the refinements.

| ID    | Case                                                                                                                                                                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CL01  | Help and dry run: exact plan, stable digest, five outputs, session budget, local overhead and shutdown fallback kept apart. Nothing loaded or written; no listener.                                                                                                          |
| CL02  | Static: configuration access only in the live and credentialed-verify loaders; `ws` and `fetch` only in the live path; no composition logic; imports limited to accepted modules.                                                                                            |
| CL03  | Argument refusals, including `--profile`, combined modes, `--flag=value` and over-long run IDs: fixed text, never echoed, exit 1                                                                                                                                             |
| CL04  | Existing outputs refused before configuration, in the dry run and live                                                                                                                                                                                                       |
| CL05  | Verify, valid decided eligible: exit 0; two sections; the fixed decision-time line; only verifier fields; fields it does not expose marked as such                                                                                                                           |
| CL06  | Verify, policy-refused (a genuine quiet window): exit 0; refusals printed; no counts                                                                                                                                                                                         |
| CL07  | Verify, partial (a genuine empty bootstrap): exit 3                                                                                                                                                                                                                          |
| CL08  | Default verify: exit 2 with no configuration loaded. A missing or swapped source: exit 4, with the verifier's codes and still no configuration.                                                                                                                              |
| CL09  | Verify of tampered bundles: exit 4 with the verifier's codes; eligibility is `NOT_VERIFIED` (never `yes`/`true`) and counts are `null`                                                                                                                                       |
| CL09b | Malformed result manifest outcomes (untrusted string URL, object, array, throwing `toString`) project to `UNKNOWN` without echoing or retaining raw values; recomputation mismatches also gate eligibility (`NOT_VERIFIED`); valid-outcome controls keep their known outcome |
| CL10  | Live with injected synthetic dependencies: eligible gives 0; a pre-decision outcome gives 3; a seal failure gives 5                                                                                                                                                          |
| CL11  | Cancellation before and after D gives 6. Listeners are removed. A removal failure turns 0 into 7, and leaves 3 at 3 with the failure reported.                                                                                                                               |
| CL12  | Every history and composition component version exists at its source path and resolves in `git` to its source file's last-change commit. The observation CLI's constants are unchanged.                                                                                      |
| CL13  | No credential, URL or host in any output line, report or written file                                                                                                                                                                                                        |
| CL14  | Eligibility never in the exit code: eligible and policy-refused both 0, distinguished in the report                                                                                                                                                                          |
| CL15  | Post-decision socket failure: decided, refused with `RUN_NOT_SUCCEEDED`, exit 3, set against the clean policy-refusal control (0)                                                                                                                                            |
| CL16  | Credentialed verify: loads only the configuration, reads only `SOLANA_RPC_URL`, never calls `fetch` or the `ws` loader, makes no request; `VERIFIED` gives exit 0. A non-https URL is refused with fixed text.                                                               |
| CL17  | Safe error reporting: a throwing configuration loader, a `ws` loader or an internal dependency prints only fixed text; the entry point's catch prints `[UNEXPECTED_ERROR]` for anything it did not create                                                                    |
| CL18  | The actual entry point: the main-module guard runs nothing on import; `settleCpmmObservationProcess` is the only exit path; there is one `process.exit` (the backstop's, in the reused helper)                                                                               |

## 8. Decisions (review of `2e1cfe0`)

1. **K1**: `--live` is included, exercised only with synthetic injected dependencies.
2. **K2**: an explicit `--analysis-credentials` flag for read-only verification.
3. **K3**: eligible and ordinary policy-refused results both exit 0 when collection succeeded and the evidence verifies. An operational failure stays nonzero, even after D (exit 3).
4. **K4**: composition versions are in the plan only. The accepted manifest schemas are unchanged.

## 9. Implementation record

**Status of record**: Offline implementation accepted through `921d14a466aaa9ed5a370f138b71fe82e6ba45b3` after independent review (137 affected tests, 4 review checks, all 10 version comparisons, and the pin check passed). No real configuration or credential was loaded, no provider request was made, no operator packet exists, and nothing ran live.

- **Entry point** (`cpmm-active-window.ts`):
  - It parses arguments, builds the plan and its digest, and calls `runCpmmActiveWindowComposition` (live) or `verifyCpmmActiveWindowResult` (verify).
  - It maps their frozen public results to the mode-specific reports and exit codes of §3 and §6, and settles through `settleCpmmObservationProcess`.
  - Configuration is reached only through `readConfiguration`, which the live path and `--analysis-credentials` call. `ws` is reached only through `loadInstalledWebSocket`, and `fetch` only in the live path.
  - It has its own fixed-text refusal set, and `printableCpmmActiveWindowError`.
- **Component versions**: history `historyCollector cfa8683`, `requestSession bebe191`, `acquisitionEvidence e3d875d`, `sanitizer 573738f`, `historyEvidence 8e6d940`. Composition, in the plan only: `runCore 942e610`, `composition 942e610`, `resultEvidence 56120d3`, `reconciliation 1fac369`, `paperFlowPolicy 3570706`. Each is verified in `git` against the commit that last changed its source (`isolated-verification.yml` uses `fetch-depth: 0`).
- **Tests** (`cpmm-active-window.test.ts`, 17 tests covering CL01–CL18, including CL09b; several IDs share a test):
  - Live runs use the accepted composition, with injected synthetic `fetch`, a fake `ws` client, a virtual clock, injected timers, a fake signal source and an injected configuration.
  - The verify tests run against bundles those live runs sealed.
  - CL18 spawns the real entry point under `tsx`, with a configuration-free environment and a 45 s per-test timeout, as the accepted observation CLI test does.
  - The driver waits in real time while no virtual timer is pending, because the live path's lazy imports take real time.
  - The test is added by name to the guarded selection and the isolated-selection assertion.
- **Targeted reversions**: 12 reversions of the exit-code mapping, the cleanup rule, the credential gating, the report and the argument and output checks, each counted only when its intended test failed. All 12 were caught by the intended test. One (removing the live pre-decision rule) first survived, because the only pre-decision live case also had a failed run; CL07 gained an anchor-less enumeration whose run succeeded. There were no infrastructure failures, and the source was restored and checked by SHA-256.
- **Pin**: the two exact allowances and their near-miss refusals are a separate commit.

**Limitations**:

- **Verify cannot see a sealed run's operational failure after D.** That needs the runtime lifecycle, which the verifier does not expose, so it reports `runExecutionStatus: NOT_EXPOSED_BY_VERIFIER` and its exit code stays about the evidence.
- **Some live lifecycle details are not shown.** Attempts by purpose, the hook end reason and the capture refusal are sealed but not returned by the composition, so the live report marks them `NOT_EXPOSED_BY_COMPOSITION_RESULT`.
- **The forced-exit notice reuses the observation CLI's text**, because `settleCpmmObservationProcess` is reused unchanged.
- **Review fixes (on `1e73cff2082ba01afeda611a70a0511eebfa4f8d`)**: outcomes in `--verify` and `--live` project strictly through the closed `CpmmActiveWindowOutcome` vocabulary (`UNKNOWN` otherwise, never stringifying or retaining untrusted values); eligibility and counts are gated on overall verification success (`VERIFIED` and sealed/verified non-error outcome), showing `NOT_VERIFIED` (or `NOT_AVAILABLE` when uncomputed) and `counts: null` on invalid or limited evidence; `CL12` verifies all 10 component version commits directly against `git` (matching `isolated-verification.yml`'s `fetch-depth: 0`); and 5/5 targeted reversions of these guards were caught and restored with matching SHA-256.
