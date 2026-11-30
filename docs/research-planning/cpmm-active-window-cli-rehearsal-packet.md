# Step 7 CPMM Active-Window CLI: Offline Rehearsal Review Packet

**Status**: **Offline rehearsal prepared on branch `codex/step7-cli-rehearsal` for independent review (committed locally only, never pushed).** Runtime logic, accepted modules, profiles, and limits are unchanged (`main` integrated at `227394e515ac5a51abb120ddfca2483f90eb22e1`). No real configuration, credentials, provider requests, live target selection, operator packet, or live execution occurred.

All five qualification flags and every `CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS` entry stay literal `false`.

## 1. Exact Profile & Plan Digests

- **Profile**: `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` (`PROPOSED_NOT_APPROVED_FOR_LIVE_USE`), derived from `CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS` with two changes: `session.lifetimeMs: 350000 -> 365000`, `adapter.maxTrackedSignatures: 256 -> 22`.
- **Profile JSON SHA-256**: `cfbf15f9d5df96de1229c07d219c1f03296055d60369316e7eea3e622638b98f`.
- **Help Plan SHA-256** (`--help`, `runId: "<run id>"`): `a24f4b815fd96c77e14ec69b99b4275fb71b198431442c4de36778217922946b`.
- **Synthetic Dry-Run Plan SHA-256** (`runId: "rehearsal-dry-run"`, `FIXTURE_CPMM_POOL_ADDRESS`, mint `4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi`): `a17d1595f0aef24a4f0661a4e49fa14d316a1a6132ad2e5150acca4154803a62`.

## 2. Observed Resource Maxima (Synthetic Rehearsal)

| Resource / Boundary               | Limit (`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` + `CPMM_ACTIVE_WINDOW_CONSTANTS`) | Observed Rehearsal Value                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Total HTTP attempts               | `30` (`SOLANA_RPC` only; other lanes `0`; shared, never reset)                           | Up to `28` (`1` acq + `1` boot + `22` `getTransaction` + `1` `getSlot` + `1` `getBlockTime` + `2` enum pages)     |
| Tracked signatures                | `22` (`adapter.maxTrackedSignatures`)                                                    | `22` retrieved; `23rd` signature refused (`TRACKING_CAPACITY_REACHED`, `0` 23rd tx dispatch)                      |
| RPC pacing                        | `>= 2,500 ms` between consecutive `SOLANA_RPC` dispatches                                | Every consecutive RPC pair observed `>= 2,500 ms` apart (`RH02`)                                                  |
| Outstanding tx resolutions        | `4` (`owner.maxOutstandingResolutions`)                                                  | `5` simultaneous stalled tx notifications stopped cleanly with `PROCESSING_OVERFLOW` (`RH02`, exit `3`)           |
| Retries / WebSockets / Follow-ups | `0` retries, `1` WS connection, `0` auto follow-ups                                      | `0` retries (`HTTP 500` `RH01`, `HTTP 429` `RH04`), max `1` WS instance (`0` on acq failure), `0` auto follow-ups |
| Timing boundaries                 | `65,000 ms` warm-up; `15,000 ms` freshness; `300,000 ms` obs in `365,000 ms` session     | Warm-up `65,000 ms`, `FRESHNESS_DEADLINE` reached at `>= ack + 80,000 ms`, run elapsed `<= 365,000 ms` (`RH03`)   |
| Response & frame caps             | `16,384 B` acq, `262,144 B` RPC tx, `65,536 B` WS frame, `5,000 ms` shutdown grace       | Within limits; credential-bearing payloads redacted/withheld cleanly (`CL13`, `RH04`, `RH05`)                     |

## 3. Exit-Code Results Across Modes

| Exit Code | Verified Behavior & Rehearsal Scenarios                                                                                                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | `--help` (`CL01`, `CL18`), `--dry-run` in-process & child-process `tsx` (`CL01`, `RH05`), `--live` `DECIDED_PAPER_FLOW_ELIGIBLE` (`CL05`), `--live` `DECIDED_REFUSED` (`CL06`, `RH02(a)`, `RH03`), credentialed `--verify` on intact `DECIDED_*` (`CL05`, `CL06`, `RH01` `RUN_NOT_SUCCEEDED`) |
| `1`       | Argument refusals (`CL03`, `CL18`), existing output collision (`CL04`), invalid/missing `SOLANA_RPC_URL` (`CL16`), throwing setup loaders (`CL17`)                                                                                                                                            |
| `2`       | Default credential-free `--verify` (`ANALYSIS_CREDENTIALS_NOT_SUPPLIED`) in-process (`CL08`, `RH01`) and via child-process `tsx` (`RH05`)                                                                                                                                                     |
| `3`       | `ACQUISITION_NOT_REPRODUCED` (`RH01`), `BOOTSTRAP_NOT_ANCHORED` & `ENUMERATION_NOT_USABLE` (`CL07`), `RUN_NOT_SUCCEEDED` post-D drop (`CL10/CL15`), `PROCESSING_OVERFLOW` (`RH02(b)`), `HTTP_429_RECEIVED` (`RH04`), signal cleanup error preserving `3` (`CL11`)                             |
| `4`       | Missing/swapped sources (`CL08`), `CLAIMS_INCONSISTENT` (`CL09`), `RECOMPUTATION_MISMATCH` (`CL09b`), malformed manifest outcome projected to `UNKNOWN` (`CL09b`)                                                                                                                             |
| `5`       | `EVIDENCE_NOT_SEALED` when `cpmm-history` (`CL07`) or `cpmm-observations` (`RH01`) root is blocked                                                                                                                                                                                            |
| `6`       | `SIGINT` before `D` (`CANCELLED_BEFORE_DECISION`) and `SIGTERM` after `D` (`CL11`)                                                                                                                                                                                                            |
| `7`       | Listener removal failure overriding `0` or `2` only (`CL11`)                                                                                                                                                                                                                                  |

## 4. Coverage References

- **Primary combined CLI & rehearsal suite**: [`backend/src/scripts/cpmm-active-window.test.ts`](../../backend/src/scripts/cpmm-active-window.test.ts) (`CL01`–`CL18` including `CL09b`, plus `RH01`–`RH05`).
- **Supporting offline suites reused unchanged**: [`cpmm-active-window-composition.test.ts`](../../backend/src/scripts/cpmm-active-window-composition.test.ts), [`cpmm-active-window-result-evidence.test.ts`](../../backend/src/scripts/cpmm-active-window-result-evidence.test.ts), [`cpmm-pool-observation-run.test.ts`](../../backend/src/scripts/cpmm-pool-observation-run.test.ts).

## 5. Limitations & Disclosures

- **Synthetic offline only**: Exercised strictly with in-memory scripted `fetch`, fake WebSocket clients, virtual clock, injected timers/signals, and synthetic environment values. No live suitability, notification completeness, or qualification is established.
- **Verify/live boundary confirmed (`RH01`)**: `loadWebSocketConstructor` executes during `--live` dependency setup before acquisition runs (constructing `0` WS client instances if acquisition fails); `--verify` cannot observe runtime lifecycle failures (`runExecutionStatus: NOT_EXPOSED_BY_VERIFIER`), so `DECIDED_REFUSED` bundles with `RUN_NOT_SUCCEEDED` exit `0` under `--verify` while `--live` exits `3`. No runtime defects were found.
- **Earlier timing-failure disclosure preserved**: During pre-commit `node scripts/verify-isolated.mjs` on `codex/step7-composition-cli-contract` before `921d14a`, `backend/vitest.measurement-analysis.config.ts` hit one wall-clock timing assertion in `RaydiumTransportObservationProbe.test.ts:5096` (`expected 326 to be less than 250`). Test timeouts were not increased; subsequent full isolated verification on `921d14a` and Windows/Ubuntu CI on `227394e` passed completely.

## 6. Proposed Operator Limits (Unapproved Planning Values)

For separate future operator-packet review only (requires explicit target selection, pin verification, and explicit operator authorization):

- Profile `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` (`session.lifetimeMs: 365_000`, `maxHttpAttempts: 30`, `SOLANA_RPC.pacingMs: 2_500`, `requestTimeoutMs: 10_000`, `maxResponseBytes: 262_144`, `acquisition.durationMs: 15_000`, `owner.observationMs: 300_000`, `maxOutstandingResolutions: 4`, `adapter.maxTrackedSignatures: 22`, non-RPC lanes `0`) and `CPMM_ACTIVE_WINDOW_CONSTANTS` (`windowMs: 60_000`, `warmUpMarginMs: 5_000`, `enumerationMs: 30_000`, `maxDecisionAgeMs: 15_000`, `postDecisionMarginMs: 10_000`, `postRunSettleMs: 5_000`), single target pool/mint only, `0` retries, `0` automatic follow-ups.
