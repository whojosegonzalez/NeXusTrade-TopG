# CPMM Active-Window Paper-Flow Composition: Step 7 Implementation Contract

**Status**: Draft for independent review, revision 1, on `codex/step7-paper-flow-composition-contract`. Documentation only: nothing here is implemented.

Review of `68259e6` found four issues, each addressed here:

1. **Session sequence bracket**: corrected (§4.4).
2. **Detection claim**: corrected; the test is now boundary-crossing (§2.3, C16).
3. **Option A hooks**: now implementable and bounded (§8).
4. **Partial-run evidence**: defined (§7).

Review retained these choices **for offline implementation planning only**:

- Option A;
- the separate 365,000 ms / 22-signature profile;
- the margins;
- the readiness rule;
- the bootstrap-stop rule;
- the memory-only decision snapshot.

The existing profiles stay unchanged, and none of this is live approval. It authorizes no request, operator command, operator packet, credential load or live run. Every qualification, admission and completeness flag stays literal `false`, and CPMM stays excluded from admission (`DexScreenerSingleCandidateMarketParser.ts` still rejects `"CPMM"`).

It builds on accepted work only:

- the acquisition and the offline observation run core (`cpmm-pool-observation-run.ts`, roadmap steps 3–6);
- the witnessed history collector (slice 1, accepted at `e96966d`; [contract](cpmm-witnessed-history-step7-contract.md));
- history evidence and observation schema 4 linkage (slice 2, accepted through `2b1ee90`; [contract](cpmm-history-evidence-step7-slice2-contract.md));
- the bounded window reconciliation (slice 3, accepted through `1fac3697ff2ce0e1e0ac08416174714d57afda80`; [contract](cpmm-window-reconciliation-step7-slice3-contract.md));
- the paper-only active-window flow policy and its read-only observation helper (accepted through `9cd15fdb2c26965753dbd1821db087637c4dae8f`; [contract](cpmm-paper-flow-policy-step7-contract.md)).

**Goal**: one bounded, active-only CPMM observation that composes acquisition, history, reconciliation and paper-flow evaluation, with truthful timing and durable evidence.

**In the implementation this contract proposes** (offline, unwired, synthetic transports only):

- one composition that runs acquisition, bootstrap, subscription, warm-up, enumeration, a runtime decision, shutdown, sealing and verification on one session, through a bounded, additive and default-absent hook on the accepted run core (§8);
- a decision-state snapshot captured once at the runtime decision (§4);
- a derived result bundle with an explicit source-role table, which keeps runtime observations apart from facts verified after capture, and its verifier (§7);
- one composition profile, separate from the existing profiles (§5.3).

**Not in this contract**:

- simulated entries, orders or positions;
- quiet-window, no-target or failed-transaction policies, which keep refusing;
- security or LP checks;
- parser admission;
- strategy conversion or thresholds;
- a live command, operator preparation, an operator packet or live execution.

All existing admission and completeness restrictions remain.

## 1. What exists, and the gap

| Accepted piece                                                                 | What it does today                                                                                                                                                                                                             | What it does not do                                                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `runCpmmPoolObservation`                                                       | One `PaperRequestSession` (one budget, one paced `SOLANA_RPC` lane): acquire, seal and verify the acquisition (`ACQUIRED_REPRODUCED`), run one owner and one connection, finish the recorder, shut down, seal schema 3, verify | Constructs no history collector, seals no history, links nothing (schema 3), and has no decision instant |
| `CpmmWitnessedHistoryCollector`                                                | `bootstrap()` (1 request, 10 s) and `enumerate({ anchor })` (at most 5 requests, 30 s), each at most once, dispatched through a real `PaperRequestSession` instance and claimed through the fan-out                            | Unwired. Only the slice 2 and 3 test harnesses construct it                                              |
| `sealCpmmHistoryEvidence` and schema 4 observation linkage                     | Seal each started history operation (a usage refusal is refused as `USAGE_REFUSAL`), and link either or both roles to the observation's session window                                                                         | Called only from tests                                                                                   |
| `loadCpmmWindowReconciliationEvidence` and `evaluateCpmmWindowReconciliation`  | Load sealed, digest-bound bundles, then evaluate one window at a supplied `decisionTimeMs`                                                                                                                                     | Cannot run before every bundle is sealed. The decision time is a supplied assertion                      |
| `readCpmmObservationTransactionEvents` and `evaluateCpmmPaperActiveWindowFlow` | Decoded events from the verifier's own inspection, and paper-only counts for a fully reconciled, nonempty window                                                                                                               | Same: it works on sealed evidence only, at a supplied decision time                                      |

**The gap is a timing contradiction.** Reconciliation (slice 3 §5 and §6) requires all of these at the decision time `D`:

- the epoch was still open;
- `D` is at most 15,000 ms after the cutoff retrieval;
- every matched transaction result completed by `D`;
- no in-window record was received after `D`.

The loader, however, reads only sealed bundles, and those exist only after shutdown. So no eligibility answer can exist at the instant the decision is made. The composition must not resolve this by backdating, by relaxing the freshness or closed-epoch rules, or by using the time of a later verification as the decision time.

## 2. The timing boundary

### 2.1 Two instants, never merged

| Instant                            | What it is                                                                                                                                                                                                                    | Who sets it                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Runtime decision `D`** (host ms) | One reading of the run's guarded session clock, taken while the epoch is open, after the enumeration has decided. At `D` the runtime captures the decision state (§4) and fixes `D` as the reconciliation's receipt frontier. | The composition, exactly once. Never supplied, recomputed or adjusted afterwards.  |
| **Verification after capture `V`** | Any later time at which the sealed bundles are loaded and evaluated as of `D`.                                                                                                                                                | Whoever verifies: the composition after sealing, or anyone later from the bundles. |

### 2.2 Rules

1. **The runtime decision makes no eligibility claim.** It fixes the decision point and captures the decision state. No simulated action consumes an answer at `D`.
2. **Eligibility exists only as a fact verified after capture, "as of `D`".** It is computed by the accepted loader and evaluators with `decisionTimeMs` equal to the captured `D`, and by nothing else.
3. **No backdating.**
   - The evaluators receive the captured `D` and no other value.
   - A missing, invalid or inconsistent `D` means no evaluation at all, never a fallback time.
   - Nothing is re-stamped, advanced or extended.
4. **No relaxed rules.** Freshness, causality, the open epoch at `D`, transaction completion, warm-up and lateness all apply unchanged at `D`. `V` is never checked for freshness, and is never a decision time.
5. **Provenance and consistency are different things** (§2.3).
6. **Later work.** A simulated entry would need a runtime answer at `D`, confirmed by verification after capture before it counts. That belongs to a later contract.

### 2.3 Runtime provenance versus later consistency checking

- **Runtime provenance** holds only in process. The snapshot object was produced by the composition's own capture function at its clock read: it is registered in a module-private `WeakSet`, and the result sealer accepts nothing else (§4.3). Once the result bundle is written, this guarantee does not travel with the bytes.
- **Later consistency checking** (§4.4) can only show that the sealed decision state agrees with the other sealed evidence. It detects a `D`, or snapshot content, that **crosses a recorded boundary**:
  - a session dispatch or completion;
  - a ledger receipt;
  - the subscription acknowledgement or the epoch close;
  - the enumeration's decision.
- **What it cannot detect**: the sealed evidence constrains `D` only to an interval between the nearest captured boundary at or before it and the nearest uncaptured boundary after it (`consistentDecisionInterval`, §4.4).
  - A `D` moved within that interval, by any amount including far more than 1 ms, contradicts no recorded event. After the result digests are resealed, it cannot necessarily be detected.
  - The same holds for a snapshot rewritten so that it stays consistent.
  - A move inside the interval can still change slice 3's outcome, for example its freshness.

  The interval is reported as information. It is never used as a decision time or a tolerance.

## 3. Lifecycle

All times are on the run's guarded session clock unless marked on-chain. Every phase uses the one session, and each phase's deadline bounds its own wait, never the session's queue. The hook mechanics are in §8.

| #   | Phase                          | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                 | Requests                  | Bound                                                                                                                     | Ends the composition when                                                                                                |
| --- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 0   | Setup                          | Validate every option and the profile (§5.2), and check that none of the five output directories exists. Construct nothing before this passes.                                                                                                                                                                                                                                                                                               | 0                         | None                                                                                                                      | Any refusal: `SETUP_REFUSED`, nothing written                                                                            |
| 1   | Acquisition                    | Unchanged: acquire, seal and verify the acquisition                                                                                                                                                                                                                                                                                                                                                                                          | 2                         | The profile's acquisition duration                                                                                        | Not `ACQUIRED_REPRODUCED`: `ACQUISITION_NOT_REPRODUCED`                                                                  |
| 2   | Bootstrap                      | Inside `beforeObservation`: construct the collector on the real session, register its observer in the reserved fan-out slot, then `bootstrap()`. The anchor's block time must precede the window (slice 1 R6).                                                                                                                                                                                                                               | 1                         | Hook bound 15,000 ms (bootstrap deadline 10,000 plus 5,000 cleanup)                                                       | Not a `BOOTSTRAP_PAGE` anchor: the hook returns `STOP`, giving `BOOTSTRAP_NOT_ANCHORED`. The observation is not started. |
| 3   | Subscription acknowledgement   | The run's existing stage-boundary checks, then one owner and one connection. `duringObservation` starts in the same turn as `owner.run()`.                                                                                                                                                                                                                                                                                                   | 0                         | The owner's `ackTimeoutMs`                                                                                                | Owner terminal before the decision: `OBSERVATION_ENDED_BEFORE_DECISION`                                                  |
| 4   | Sufficient observation history | Poll `collector.epochReport(epoch).acknowledgedAtMs` (`t_ack`) every 100 ms, then wait through the injected timers until `E = t_ack + 60,000 + 5,000`.                                                                                                                                                                                                                                                                                       | 0 (transactions only, §5) | The profile check guarantees that phases 5 and 6 fit before `nominalEnd − 10,000`                                         | The hook signal aborts (owner settled or caller cancelled): as above                                                     |
| 5   | Enumeration and cutoff         | `collector.enumerate({ anchor, deadlineMs, signal })`: `getSlot`, then `getBlockTime(S_c)` (whose completion is `cutoff.retrievedAtMs`), then at most 3 pages. `deadlineMs = min(E + 30,000, nominalEnd − 10,000)`, and `signal` is the hook signal.                                                                                                                                                                                         | At most 5                 | Its own deadline, plus at most 5,000 ms of cleanup                                                                        | Not `usable`: `ENUMERATION_NOT_USABLE:<outcome>`. No second enumeration.                                                 |
| 6   | Decision                       | Check readiness every 100 ms. Decide at the first poll that finds no ledger record of the epoch `PENDING`, or at the freshness deadline `cutoff.retrievedAtMs + 15,000`, whichever comes first. If the enumeration decided after that deadline, decide at once. The capture is one guarded clock read (`D`), then the snapshot synchronously, with no await in between, and only if the hook signal has not aborted and the epoch is `OPEN`. | 0                         | The wait never extends past the freshness deadline                                                                        | A clock fault, an aborted signal or a closed epoch at capture: `DECISION_NOT_CAPTURED`                                   |
| 7   | Shutdown                       | The owner keeps its fixed `observationMs`; it is never shortened or cancelled early. The hook settles after the decision; any history operation still running ends by its own signal and deadline. Then the run's existing unsubscribe, drain, cleanup, `recorder.finish` and session finalization.                                                                                                                                          | Transactions only         | The owner's ceilings. The run waits at most `min(5,000, remaining lifetime)` for the hook after the owner settles (§8.3). | An owner failure after `D`: the run fails, its evidence is still sealed, and the outcome is `DECIDED_REFUSED`            |
| 8   | Sealing                        | After the session has stopped. `beforeObservationSeal` seals each started history operation, then the run seals the observation linking exactly the history roles it returns. If the run never reaches the observation seal, the composition seals the started history operations itself after the run returns (§7.2).                                                                                                                       | 0                         | The existing evidence limits                                                                                              | A seal failure: that role is `ABSENT` (`SEAL_FAILED`). Nothing is recaptured or resealed.                                |
| 9   | Verification                   | Each present role is verified with exactly its own dependencies (§7.3). Then, when all four roles are present and a decision was captured: the slice 3 loader and evaluator at `D`, the read-only events helper, the paper-flow policy at `D` (`PAPER_SIMULATION`), and the §4.4 checks.                                                                                                                                                     | 0                         | Local reads only                                                                                                          | An integrity, binding or linkage failure: `EVIDENCE_NOT_VERIFIED`                                                        |
| 10  | Result                         | Seal the derived result bundle (§7), verify it, and return the frozen result                                                                                                                                                                                                                                                                                                                                                                 | 0                         | Local                                                                                                                     | Result not sealed or not verified: `EVIDENCE_NOT_SEALED` or `EVIDENCE_NOT_VERIFIED`                                      |

**Recorder and window alignment.** The observation's session window starts right before `owner.run()`, after the bootstrap. The bootstrap is outside the window and acceptable as `NO_OVERLAP` for its role (slice 3 D7). The enumeration is inside the window and must be `LINKED` (C01).

## 4. Decision-state snapshot

### 4.1 Why one is needed

1. It shows that `D` was fixed at runtime, not supplied after sealing.
2. It records what the ledger reported as ingested at `D`. This is the boundary snapshot that slice 3 §6 item 8 and the paper-flow contract deferred. It is still a runtime claim, but taken at the decision instead of at seal time.

### 4.2 Scope

It lives only in the new composition module, and is captured once, synchronously, at `D`, from public read-only accessors that already exist. Here `W0` is `observationLedgerStart`, the session ledger length before `owner.run()`.

| Field                           | Source at `D`                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `decisionTimeMs`                | The guarded clock read itself                                                                                                                         |
| `observationLedgerStart` (`W0`) | From the hook context                                                                                                                                 |
| `sessionLedgerLength` (`L`)     | `session.getLedgerLength()`. Sequences are 1-based, so the captured entries are those with `seq ≤ L`.                                                 |
| `sessionEntries`                | `session.getLedgerSince(W0)`: the complete frozen entries with `seq` from `W0 + 1` to `L` (every `PaperRequestLedgerEntry` field)                     |
| `ledgerRecords`                 | `ledger.records()` of the plan's epoch: `signature`, `hostReceivedAtMs`, `disposition`, `ingestion.status`, `verifiedSlot` and `verifiedBlockTimeSec` |
| `ledgerCounters`                | `ledger.counters()` and the epoch's `ledger.epochs()` entry                                                                                           |
| `collectorEpoch`                | `collector.epochReport(epoch)`: `subscription`, `acknowledgedAtMs`, `state` and `closedAtMs`                                                          |
| `enumeration`                   | From the enumeration result object: `decidedAtMs`, `usable`, `outcome`, the cutoff (`slot`, `blockTimeSec`, `retrievedAtMs`) and the anchor `seq`     |
| `readiness`                     | `READY` or `FRESHNESS_DEADLINE`, and the poll count                                                                                                   |

The tracker is not read: counts come only from decoded events, and the ledger already carries the epoch-wide gaps that slice 3 blocks on.

### 4.3 Provenance

- **In process**: a deep-frozen plain object registered in a module-private `WeakSet`. `isCpmmActiveWindowDecisionState(value)` is a pure membership check that never throws. The result sealer refuses anything else (`DECISION_STATE_PROVENANCE_UNVERIFIED`), including spread, JSON, `structuredClone`, re-frozen and rebuilt copies.
- **After sealing**: the result manifest digest, its source bindings, and the §4.4 consistency checks. Those are not provenance (§2.3).

### 4.4 Consistency checks (verification after capture)

The checks are evaluated against the sealed observation's session-ledger window `(W0, W1]`, where `W1` is the final length, and against its sealed ledger, collector and enumeration documents. Each failure blocks as `DECISION_STATE_INCONSISTENT:<CHECK>`.

1. **`DECISION_TIME`**: a positive safe integer, equal in the snapshot and the result.
2. **`SESSION_PREFIX`**: `W0` equals the sealed window start, and `W0 ≤ L ≤ W1`. `sessionEntries` is exactly the sealed window's prefix of sequences `W0 + 1` to `L`: in order, each exactly once, none missing and none duplicated. Each entry's dispatch fields (`seq`, `lane`, `owner`, `purpose`, `requestedIdentity`, `jsonRpcId`, `dispatchedAtMs`) equal the sealed entry's.
3. **`SESSION_BRACKET`** (sequences are 1-based):
   - every entry with `seq ≤ L` was dispatched at or before `D`;
   - every sealed entry with `seq > L` was dispatched at or after `D`.
4. **`SESSION_COMPLETION`**:
   - **A captured entry the snapshot saw completed** must equal the sealed entry field for field: `completedAtMs`, `httpStatus`, `bodyComplete` and `error`, with `completedAtMs ≤ D`.
   - **A captured entry the snapshot saw incomplete** must have a sealed `completedAtMs` that is null or at or after `D`.
   - **An entry with `seq > L`** must have a sealed `completedAtMs` that is null or at or after `D`.
5. **`LEDGER_FRONTIER`**:
   - every snapshot record exists in the sealed ledger with the same epoch and receipt;
   - every sealed first record of the epoch received strictly before `D` is in the snapshot.

   A sealed record received exactly at `D` but absent from the snapshot was not known at the decision. If it is placed `IN` or `UNKNOWN`, it blocks as `RECORD_NOT_IN_DECISION_STATE`.

6. **`COLLECTOR_EPOCH`**: the snapshot shows the subscription acknowledged and the epoch `OPEN`, with `acknowledgedAtMs` equal to the sealed report's, and the sealed `closedAtMs ≥ D`.
7. **`ENUMERATION`**: the snapshot's `decidedAtMs`, cutoff and anchor `seq` equal the sealed enumeration operation's, and `decidedAtMs ≤ D`.
8. **Ingestion at the decision**: every slice 3 `matched` signature was `INGESTED` with ingestion `COMPLETE` in the snapshot. Otherwise it blocks as `INGESTION_NOT_OBSERVED_AT_DECISION`.

**`consistentDecisionInterval`** (information only):

- `lowerMs` is the latest of:
  - the dispatch and captured-completion times of entries with `seq ≤ L`;
  - the snapshot's receipts;
  - `acknowledgedAtMs`;
  - the enumeration's `decidedAtMs`.
- `upperMs` is the earliest of:
  - the dispatch time of `seq L + 1`;
  - any sealed completion of an entry the snapshot saw incomplete;
  - the receipt of any sealed record of the epoch that is not in the snapshot;
  - `closedAtMs`.

`D` must lie in `[lowerMs, upperMs]` (`DECISION_OUTSIDE_CONSISTENT_INTERVAL`). Within that interval it cannot be distinguished (§2.3). These checks only add blockers: they never turn a refusal into eligibility.

## 5. One session budget

### 5.1 Joint accounting

There is one session, with a lifetime that is never extended and an attempt ceiling that is never reset. Only the `SOLANA_RPC` lane is used, paced at ≥ 2,500 ms; every other lane is 0.

| Use              | Attempts                                     | When                                | Own ceiling (unchanged)                                  |
| ---------------- | -------------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| Acquisition      | 2                                            | Phase 1                             | `CPMM_ACQUISITION_REQUESTS = 2`                          |
| Bootstrap        | 1                                            | Phase 2                             | `CPMM_HISTORY_LIMITS.bootstrapMaxRequests = 1`           |
| Enumeration      | At most 5                                    | Phase 5                             | `enumerationMaxRequests = 5` (`instanceMaxRequests = 6`) |
| `getTransaction` | One per tracked distinct signature, no retry | Phases 3–7, interleaved on the lane | The adapter's `maxTrackedSignatures`                     |
| WebSocket        | 1 connection, 1 subscription                 | Phases 3–7                          | No reconnect, retry or fallback                          |

Attempts are reported by purpose, before and after `D`, from the sealed session ledger.

The enumeration queues behind in-flight `getTransaction` requests (4 outstanding resolutions at most). With the lane paced from each dispatch, the pages complete about 7,500 ms after the `getBlockTime` dispatch at the earliest. So only low-activity windows can succeed. A busy window ends as `DECIDED_REFUSED` (`STALE_DATA`, `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION` or `UNRESOLVED_RECORD`), with no added request or extended wait.

### 5.2 Existing profiles are checked and refused unchanged

| Profile  | Joint check                                                                                                                                      | Result                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Short    | `observationMs` is 60,000. The minimum is 10,000 + 60,000 + 5,000 + 30,000 + 15,000 + 10,000 = 130,000 ms.                                       | `PROFILE_INSUFFICIENT:OBSERVATION`                                    |
| Extended | The 350,000 ms lifetime does not cover the 15,000 ms bootstrap hook bound. 256 tracked signatures can starve the enumeration within 30 attempts. | `PROFILE_INSUFFICIENT:LIFETIME` and `PROFILE_INSUFFICIENT:ALLOCATION` |

The relations checked, all reported:

- `lifetimeMs ≥ acquisition.durationMs + 15,000 + ownerCeiling + 5,000`;
- `observationMs ≥ 130,000`;
- `maxHttpAttempts = SOLANA_RPC.maxAttempts ≥ 2 + 1 + 5 + maxTrackedSignatures`.

All of the run's own relations still apply.

### 5.3 Composition profile (retained for offline planning; not approved for live use)

`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` is the extended profile with exactly two changes:

- **Session lifetime**: 350,000 → **365,000 ms**, adding the bootstrap hook bound (10,000 + 5,000).
- **`maxTrackedSignatures`**: 256 → **22**, which is 30 − (2 + 1 + 5).

Everything else is unchanged. The 5,000 ms lifetime margin also bounds the run's wait for the hook after the owner settles: `min(5,000, remaining lifetime)`, §8.3. The existing short and extended profiles and the observation CLI are not edited.

## 6. Cancellation, deadlines, pending work and outcomes

### 6.1 Nothing automatic

The composition never:

- re-acquires, bootstraps twice or enumerates twice;
- retries or reruns anything;
- fetches a transaction for a history-only signature, or backfills one;
- extends a deadline or the lifetime;
- reseals a bundle.

A new attempt needs a new run id.

### 6.2 Per phase

- **Cancellation**: the caller's `AbortSignal` is linked into every hook signal.
  - Before the session opens: `SETUP_REFUSED` (`CANCELLED_BEFORE_START`).
  - During acquisition, bootstrap or enumeration: that operation's sticky refusal, so a queued owned request is never dispatched later.
  - During warm-up or the decision wait: no enumeration or decision follows.
  - During the observation: the owner's existing cancellation.

  Captured evidence is sealed. The outcome is `CANCELLED_BEFORE_DECISION` before `D`, and `DECIDED_REFUSED` (`RUN_NOT_SUCCEEDED`) after it.

- **Deadlines**:
  - the bootstrap hook bound is 15,000 ms;
  - the enumeration uses `min(E + 30,000, nominalEnd − 10,000)`;
  - the decision uses the freshness deadline;
  - the hook settle wait is `min(5,000, remaining lifetime)`;
  - the owner keeps its own deadlines.

  Hook timeouts are in §8.3.

- **Queued and pending work at `D`**:
  - Queued or in-flight `getTransaction` requests complete after `D` and are recorded as such. They are never cancelled to tidy the decision.
  - Owner envelopes not yet handed to the ledger have no record, and surface as `HISTORY_ONLY`.
- **Gaps, stale evidence, `HISTORY_ONLY`**: each blocks through slice 3, unchanged. There is no re-enumeration and nothing is fetched to repair.
- **Pending policies**: quiet windows, no-target outcomes and failed transactions refuse with their existing codes.

### 6.3 Eligibility

`paperOnlyFlowEligible` can be `true` only when all of these hold:

- the run is `SUCCEEDED`;
- all four source roles are `PRESENT` and verified, with the observation linked to both history roles;
- `D` was captured and every §4.4 check holds;
- the policy at `D` is eligible.

Otherwise counts are `null` and every refusal code is listed.

### 6.4 Terminal outcomes (fixed set)

The first applicable outcome, in lifecycle order:

1. `SETUP_REFUSED`
2. `ACQUISITION_NOT_REPRODUCED`
3. `BOOTSTRAP_NOT_ANCHORED`
4. `CANCELLED_BEFORE_DECISION`
5. `OBSERVATION_ENDED_BEFORE_DECISION`
6. `ENUMERATION_NOT_USABLE`
7. `DECISION_NOT_CAPTURED`

Then these override, in this order:

1. `EVIDENCE_NOT_SEALED`
2. `EVIDENCE_NOT_VERIFIED`

Otherwise:

- `DECIDED_REFUSED`;
- `DECIDED_PAPER_FLOW_ELIGIBLE`: the only positive outcome.

The first failure carries its phase and fixed code. The run's own result is copied unchanged.

## 7. Derived result bundle and partial-run evidence

### 7.1 Files

The bundle is written to `data/research/cpmm-active-window-results/<runId>/` and never overwritten.

| File                          | Section and provenance                                                                                                                                                                                                                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result-manifest.json`        | Kind `CPMM_ACTIVE_WINDOW_RESULT`, version 1. The SHA-256 of each bundle file, the **source-role table** (§7.2), the outcome, and the component versions.                                                                                                                                                                          |
| `runtime-lifecycle.json`      | **Runtime observation**: phase instants, attempts by purpose before and after `D`, hook outcomes, stop reasons, cancellation, the run's result codes, the profile label and its limits, and each role's **recorded** outcome (including roles that were never sealed).                                                            |
| `runtime-decision-state.json` | **Runtime observation**: the §4.2 snapshot, or `null` when no decision was captured.                                                                                                                                                                                                                                              |
| `verified-after-capture.json` | **Verified after capture**:<br>• each present role's reproduced outcome and agreement (§7.4);<br>• when applicable, the slice 3 result, the paper-flow result, the §4.4 checks, `consistentDecisionInterval` and eligibility, or `NOT_EVALUATED` with a fixed reason.<br>`V` is not stored, so the file reproduces byte for byte. |

Runtime observations are never relabelled as verified. No eligibility or count field appears in a runtime file. The bundle is written with the existing evidence sanitizer and residue scan.

### 7.2 Source roles

There are four roles: `ACQUISITION`, `BOOTSTRAP`, `ENUMERATION` and `OBSERVATION`. Each table entry is one of:

- `{ role, status: "PRESENT", relativeDir, manifestSha256 }`;
- `{ role, status: "ABSENT", reason }`.

A role is `PRESENT` exactly when its accepted sealer returned `ok`. The absence reasons form a closed set:

- **`NOT_REACHED`**: the lifecycle ended before the phase that would produce the role.
- **`OPERATION_NOT_STARTED`**: the history operation was refused before any dispatch (a usage refusal, which the history sealer refuses as `USAGE_REFUSAL`), or its hook failed before calling it.
- **`NOT_PRODUCED`**: the phase ran, but produced nothing sealable (for example `recorder.finish` failed, so there is no snapshot).
- **`SEAL_FAILED`**: the sealer refused. Its code is in `runtime-lifecycle.json`.

Sealing order and linkage:

- The acquisition is sealed by the run, whatever its outcome.
- A started history operation is sealed exactly once: by `beforeObservationSeal` when the run reaches the observation seal, otherwise by the composition after the run returns.
- The observation records `linkedHistoryRoles`: exactly the history roles that `beforeObservationSeal` returned (schema 4), or none (schema 3).

**Role presence by terminal outcome** (✓ means required `PRESENT`; any other entry lists the only allowed absence reasons):

| Outcome                                          | ACQUISITION        | BOOTSTRAP                                                              | ENUMERATION                                                            | OBSERVATION                                       |
| ------------------------------------------------ | ------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| `ACQUISITION_NOT_REPRODUCED`                     | ✓ or `SEAL_FAILED` | `NOT_REACHED`                                                          | `NOT_REACHED`                                                          | `NOT_REACHED`                                     |
| `BOOTSTRAP_NOT_ANCHORED`                         | ✓                  | ✓, `OPERATION_NOT_STARTED` or `SEAL_FAILED`                            | `NOT_REACHED`                                                          | `NOT_REACHED`                                     |
| `CANCELLED_BEFORE_DECISION`                      | ✓ or `SEAL_FAILED` | As reached: ✓, `NOT_REACHED`, `OPERATION_NOT_STARTED` or `SEAL_FAILED` | As reached: ✓, `NOT_REACHED`, `OPERATION_NOT_STARTED` or `SEAL_FAILED` | ✓, `NOT_REACHED`, `NOT_PRODUCED` or `SEAL_FAILED` |
| `OBSERVATION_ENDED_BEFORE_DECISION`              | ✓                  | ✓                                                                      | ✓ if started; otherwise `NOT_REACHED` or `OPERATION_NOT_STARTED`       | ✓, `NOT_PRODUCED` or `SEAL_FAILED`                |
| `ENUMERATION_NOT_USABLE`                         | ✓                  | ✓                                                                      | ✓, or `OPERATION_NOT_STARTED`                                          | ✓, `NOT_PRODUCED` or `SEAL_FAILED`                |
| `DECISION_NOT_CAPTURED`                          | ✓                  | ✓                                                                      | ✓                                                                      | ✓, `NOT_PRODUCED` or `SEAL_FAILED`                |
| `DECIDED_REFUSED`, `DECIDED_PAPER_FLOW_ELIGIBLE` | ✓                  | ✓                                                                      | ✓                                                                      | ✓ (linked to both history roles)                  |

Three outcomes are not rows:

- **`SETUP_REFUSED`**: no source and no result bundle is written.
- **`EVIDENCE_NOT_SEALED`**: at least one role is `SEAL_FAILED`; every other role is as its phase reached.
- **`EVIDENCE_NOT_VERIFIED`**: roles are as their phase reached, and at least one `PRESENT` role fails its own verification.

### 7.3 Dependencies required to verify each present role

| Role                          | Verified by                                                                                                                                          | Requires                                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `ACQUISITION`                 | `verifyCpmmPoolAcquisitionEvidence(dir)`                                                                                                             | Nothing                                                                                             |
| `BOOTSTRAP`                   | `verifyCpmmHistoryEvidence(dir, { acquisitionDir })`                                                                                                 | `ACQUISITION` present                                                                               |
| `ENUMERATION`                 | `verifyCpmmHistoryEvidence(dir, { acquisitionDir, bootstrapDir, windows })`                                                                          | `ACQUISITION` and `BOOTSTRAP` present. The anchor is always the bootstrap page in this composition. |
| `OBSERVATION`                 | `verifyCpmmObservationEvidence(dir, { acquisitionDir, historyDirs, analysisSecrets })`, with `historyDirs` exactly the recorded `linkedHistoryRoles` | `ACQUISITION` present, and every linked history role present                                        |
| Slice 3, helper, policy, §4.4 | The accepted loader and evaluators at the sealed `D`                                                                                                 | All four present, both history roles linked, and a captured decision                                |

A role whose dependency is absent, as allowed by §7.2, is not verified. It is reported `NOT_EVALUATED: DEPENDENCY_ABSENT:<ROLE>`, never verified against a substitute.

### 7.4 Reproducing recorded failures without inventing evidence

For each role, the verified section holds `{ role, recordedOutcome, reproducedOutcome, agreement }`:

- **`REPRODUCED`**: the role is present, and its accepted verifier reproduces the recorded outcome, a failure included. For example, an acquisition failure is reproduced by the acquisition verifier, and a failed or `BOOTSTRAP_EMPTY` bootstrap by stage A's reanalysis.
- **`DISAGREES`**: the role is present, and the reproduction differs. This blocks as `EVIDENCE_NOT_VERIFIED`.
- **`RUNTIME_ONLY`**: the role is absent. Its recorded outcome stays a runtime observation and is never reproduced.

The verifier never creates a placeholder bundle, never treats an absent history as empty, and never substitutes a default. Every evaluation that needs an absent role is `NOT_EVALUATED: SOURCE_ABSENT:<ROLE>`.

### 7.5 Expected absence versus a missing or altered source

`verifyCpmmActiveWindowResult` distinguishes:

| Condition                                                                                                                                                                  | Status                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `ABSENT` with a reason the outcome allows, and no directory supplied for it                                                                                                | Expected; not an error                                        |
| `ABSENT`, but a directory is supplied for that role                                                                                                                        | `SOURCE_ROLE_UNEXPECTED:<ROLE>` (the directory is never read) |
| `ABSENT` with a reason the outcome does not allow, or a required role absent                                                                                               | `ROLE_TABLE_INCONSISTENT`                                     |
| `ABSENT` for `ENUMERATION` with `NOT_REACHED` or `OPERATION_NOT_STARTED`, while the present observation's sealed session window holds `CPMM_HISTORY_*` enumeration entries | `ROLE_ABSENCE_CONTRADICTED:ENUMERATION`                       |
| `PRESENT`, but no directory supplied, or the directory is missing or unreadable                                                                                            | `SOURCE_MISSING:<ROLE>`                                       |
| `PRESENT`, and the directory's manifest digest differs from the binding                                                                                                    | `SOURCE_BINDING_MISMATCH:<ROLE>`                              |
| `PRESENT`, and the role's own verifier fails integrity                                                                                                                     | `SOURCE_INTEGRITY_FAILED:<ROLE>`                              |
| The observation's linkage differs from `linkedHistoryRoles`                                                                                                                | `SOURCE_LINKAGE_MISMATCH`                                     |

### 7.6 Verifier

```ts
verifyCpmmActiveWindowResult(
  resultDir: string,
  options: {
    sources: { acquisition?: string; bootstrap?: string; enumeration?: string; observation?: string };
    analysisSecrets: readonly string[];
  },
): CpmmActiveWindowResultVerification;
```

The verifier is read-only and never throws. It reads only the supplied directories, with bounded, confined and link-refusing reads under the existing verifier limits.

Its status is one of:

- `VERIFIED`: the bundle is intact, the role table is consistent, every present role verifies and agrees, and the verified section recomputes exactly. For a partial outcome this means the partial record is consistent, never eligibility.
- `INTEGRITY_FAILED`;
- `SOURCE_FAILED`, with the §7.5 codes;
- `RECOMPUTATION_MISMATCH`;
- `ANALYSIS_UNAVAILABLE`: limited, never eligible;
- `DECISION_STATE_INCONSISTENT`.

## 8. Option A: the bounded run hook

### 8.1 Exact API (additive to `cpmm-pool-observation-run.ts`)

```ts
export interface CpmmObservationRunOptions {
  // ...every existing field, unchanged...
  /** Additive and default-absent. When absent, the run, its fan-out and its bundles are byte-identical. */
  readonly composition?: CpmmObservationRunComposition;
}

export interface CpmmObservationRunComposition {
  /** Awaited once, after the acquisition verifies as ACQUIRED_REPRODUCED, before the stage-boundary checks. */
  readonly beforeObservation: (ctx: CpmmRunBeforeObservationContext) => Promise<"OBSERVE" | "STOP">;
  /** Started once, in the same turn as owner.run(). Its promise is raced against the bound in §8.3. */
  readonly duringObservation: (ctx: CpmmRunDuringObservationContext) => Promise<void>;
  /** Called once, synchronously, after session finalization and before the observation seal. */
  readonly beforeObservationSeal: (ctx: CpmmRunBeforeSealContext) => CpmmRunHistoryDirs | null;
}

export interface CpmmRunBeforeObservationContext {
  /** The real shared instance: the accepted history collector requires it. */
  readonly session: PaperRequestSession;
  /** Registers the one observer for the reserved fan-out slot. Callable once, only while this hook runs. */
  readonly registerExchangeObserver: (observe: (e: PaperRequestExchangeEvidence) => void) => void;
  readonly acquisition: {
    readonly adapted: RaydiumCpmmPoolStateSuccess;
    readonly poolAccountSlot: number;
    readonly outDir: string;
    readonly manifestSha256: string;
  };
  /** The run's injected timers. */
  readonly timers: PaperRequestSessionTimers;
  /** Aborts at the hook deadline, on caller cancellation, or on a run failure (a clock fault, for example). */
  readonly signal: AbortSignal;
  /** Equal to now + CPMM_RUN_COMPOSITION_LIMITS.beforeObservationMs. */
  readonly deadlineMs: number;
}

export interface CpmmRunDuringObservationContext {
  readonly session: PaperRequestSession;
  readonly ledger: {
    readonly records: () => readonly CpmmSignatureAccountingRecord[];
    readonly epochs: () => readonly CpmmEpochAccounting[];
    readonly counters: () => CpmmLedgerCounters;
  };
  readonly collector: { readonly epochReport: (epoch: number) => CpmmCollectionEpochReport | null };
  readonly epoch: number;
  readonly observationLedgerStart: number;
  readonly observationStartMs: number;
  /** observationStartMs + observationMs. */
  readonly nominalEndMs: number;
  readonly timers: PaperRequestSessionTimers;
  /** Aborts when the owner's run settles, on caller cancellation, or on a run failure. */
  readonly signal: AbortSignal;
}

export interface CpmmRunBeforeSealContext {
  /** The session's stop reason, read once after finalization. */
  readonly sessionStopReason: string | null;
}

export interface CpmmRunHistoryDirs {
  readonly bootstrap?: string;
  readonly enumeration?: string;
}

export const CPMM_RUN_COMPOSITION_LIMITS = Object.freeze({
  /** Bootstrap deadline 10,000 plus its 5,000 cleanup bound. */
  beforeObservationMs: 15_000,
  /** Further bounded by the remaining session lifetime. */
  settleAfterOwnerMs: 5_000,
});
```

**How the real session and the observer reach the collector, without changing the collector:**

1. **The fan-out slot.** When `composition` is present, the run appends one observer to the accepted fan-out at construction, after the existing three: label `witnessed-history`, matching the fan-out's label pattern. It delegates to the registered function, and does nothing until one is registered. When `composition` is absent, the fan-out has exactly the existing three observers.
2. **Construction on the real session.** Inside `beforeObservation`, the composition constructs the accepted `CpmmWitnessedHistoryCollector` with `ctx.session` (the real instance), the composition's own `rpcUrl`, `binding = target`, `pool = ctx.acquisition.adapted`, `acquisitionContextSlot = ctx.acquisition.poolAccountSlot` and `timers = ctx.timers`.
3. **Registration before the bootstrap.** The composition calls `registerExchangeObserver(collector.onExchangeComplete)` before `bootstrap()`. The collector claims evidence only by its own dispatched `seq`, and ignores the acquisition's earlier exchanges (slice 1 §1).
4. **Registration rules.** A second registration, or a registration after the hook settles, throws inside the hook, which fails it (`COMPOSITION_HOOK_FAILED`).
5. **Session use.** The composition uses only what the accepted collector already calls (`dispatch`, `nextJsonRpcId`, `now`, `isOpen`, `getStopReason`, `getLedgerLength`, `getLedgerSince`). It never calls `open`, `stop` or `onStop`. Tests assert that the session's `open`, `stop` and `onStop` call counts equal those of a run without composition.

### 8.2 Ownership of cleanup

- **The run** owns the session (`open`, `stop`, finalization), the owner, the transport, the recorder, the fan-out, and its hook-bound timers, which are cleared when the hook settles or times out.
- **The composition** owns the collector and its operations, whose deadlines, sticky refusals and cleanup follow the accepted collector's own bounds. It also owns its warm-up and readiness poll timers, which it clears when it settles or its signal aborts, and the history and result seals after the run.
- **Neither** extends or resets the session.

### 8.3 Deadlines, cancellation and timeouts

| Hook                    | Bound                                                                                                                                     | Outcome codes (each a run failure at an existing stage, so `firstFailure` keeps lifecycle order)                                                                                                                                                                                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `beforeObservation`     | 15,000 ms from its call, raced through the injected timers. The caller's cancellation ends the wait at once.                              | All at stage `STAGE_BOUNDARY`, and the observation is not started:<br>• `"OBSERVE"`: continue to the existing stage-boundary checks;<br>• `"STOP"`: `COMPOSITION_STOPPED`;<br>• a rejection, a throw or any other value: `COMPOSITION_HOOK_FAILED:BEFORE_OBSERVATION`;<br>• the bound expires: `COMPOSITION_HOOK_TIMEOUT:BEFORE_OBSERVATION`;<br>• the caller cancels: `CANCELLED`. |
| `duringObservation`     | Its signal aborts when the owner's run settles. The run then waits at most `min(5,000, session deadline − now)` before `recorder.finish`. | At stage `OBSERVATION`:<br>• a rejection: `COMPOSITION_HOOK_FAILED:DURING_OBSERVATION`;<br>• not settled within the bound: `COMPOSITION_HOOK_TIMEOUT:DURING_OBSERVATION`.<br>The run continues to `recorder.finish`, finalization and sealing either way.                                                                                                                           |
| `beforeObservationSeal` | Synchronous, so it cannot stall asynchronously. Like local sealing today, it has no wall-clock bound.                                     | At stage `OBSERVATION_EVIDENCE`:<br>• a throw: `COMPOSITION_HOOK_FAILED:BEFORE_OBSERVATION_SEAL`, and the observation is sealed with no links (schema 3);<br>• a returned value the sealer refuses: the existing `SEAL_FAILED:<code>`, with no second seal attempt.                                                                                                                 |

**The core always settles.** No hook's promise is awaited past its bound. The run attaches settle handlers to every hook promise, so a late rejection is never unhandled.

**Late completion changes nothing and allows nothing:**

1. The run reads each hook's result only through a one-shot latch that closes at the bound. A later settlement is ignored.
2. The hook signal is aborted at the bound. The accepted collector's sticky refusal then declines any queued owned request, and its in-flight request is aborted.
3. The session is stopped at finalization, which refuses every later dispatch.
4. The fan-out slot's registration is closed.
5. The composition's capture latch closes when its signal aborts, so a capture attempted later is refused (`DECISION_NOT_CAPTURED:HOOK_SETTLED`).
6. The run's result is frozen at its existing `decide()` boundary. The composition builds its own result only after the run returns, from that frozen result and the snapshot reference held when the latch closed.

**Owner termination during the enumeration.** The owner settles, so the hook signal aborts. The enumeration is cancelled through its own signal: a sticky refusal, and the in-flight page aborted. It settles within its cleanup bound, records the failure, and is sealed (it dispatched) and linked. No decision is captured, and the outcome is `OBSERVATION_ENDED_BEFORE_DECISION`.

### 8.4 Parity

With `composition` absent:

- validation, the fan-out (three observers), the stage order, the result object and every bundle byte are identical;
- the accepted `cpmm-pool-observation-run.test.ts`, the CLI tests and every other existing test pass unchanged.

The option is validated only when present (`OPTIONS_INVALID:COMPOSITION` for anything else, before construction).

### 8.5 Composition API (new modules)

```ts
// cpmm-active-window-composition.ts
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1: CpmmObservationRunLimits; // §5.3
export const CPMM_ACTIVE_WINDOW_CONSTANTS = Object.freeze({
  windowMs: 60_000,
  warmUpMarginMs: 5_000,
  postDecisionMarginMs: 10_000,
  decisionPollMs: 100,
  maxDecisionAgeMs: 15_000,
});
export function runCpmmActiveWindowComposition(
  options: CpmmActiveWindowCompositionOptions, // the run's options without `composition`; `limits` checked per §5.2
): Promise<CpmmActiveWindowCompositionResult>;
export function isCpmmActiveWindowDecisionState(value: unknown): boolean;

export interface CpmmActiveWindowCompositionResult {
  readonly kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT";
  readonly version: 1;
  readonly outcome: CpmmActiveWindowOutcome; // §6.4
  readonly firstFailure: { readonly phase: string; readonly code: string } | null;
  /** The accepted run's frozen result, unchanged; null for SETUP_REFUSED. */
  readonly run: CpmmObservationRunResult | null;
  readonly sources: readonly CpmmActiveWindowSourceRole[]; // §7.2
  readonly decision: { readonly captured: boolean; readonly decisionTimeMs: number | null };
  readonly verifiedAfterCapture: CpmmActiveWindowVerifiedSection | null;
  readonly resultBundle: { readonly seal: unknown; readonly verification: unknown } | null;
  readonly paperOnlyFlowEligible: boolean;
  readonly counts: {
    readonly buys: number;
    readonly sells: number;
    readonly flowRatio: number;
  } | null;
  readonly nonCertifications: Readonly<Record<string, false>>;
}

// cpmm-active-window-result-evidence.ts
export function sealCpmmActiveWindowResult(
  input: CpmmActiveWindowResultSealInput,
): CpmmActiveWindowResultSeal;
export function verifyCpmmActiveWindowResult(
  resultDir: string,
  options: CpmmActiveWindowResultVerifyOptions,
): CpmmActiveWindowResultVerification; // §7.6
```

The output directories, all named by `runId`:

- `cpmm-acquisitions/<runId>`;
- `cpmm-history/<runId>-bootstrap` and `cpmm-history/<runId>-enumeration`;
- `cpmm-observations/<runId>`;
- `cpmm-active-window-results/<runId>`.

All of them are under `<projectRoot>/data/research/`, and each is checked for absence at setup.

## 9. Proposed files, pin and CLI impact

| Path                                                                           | Change                                                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/scripts/cpmm-pool-observation-run.ts`                             | The additive `composition` option and its bounds (§8). The file is already an exact-path allowed addition, so the pin does not change. Its accepted test file is unchanged. |
| `backend/src/scripts/cpmm-active-window-composition.ts` and `.test.ts`         | New: the composition, the profile check, the decision capture and its mark, and the §10 composition tests. The harness is ported with a provenance note.                    |
| `backend/src/scripts/cpmm-active-window-result-evidence.ts` and `.test.ts`     | New: the result sealer and verifier, and the role, tamper and partial-source tests                                                                                          |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`                    | Exact allowed-addition entries for the four new paths, with near-miss refusals, **in a separate commit**. `REVIEWED_RUNNER_COMMIT` and every reviewed blob are unchanged.   |
| `scripts/vitest.cpmm-scripts.config.ts` and `scripts/verify-isolated.test.mjs` | Both new tests added by name                                                                                                                                                |
| Contract, assessment §8.38.36 and runbook §23                                  | Status and implementation record                                                                                                                                            |

**CLI**: none in the implementation slice. A later entry point would be new (`cpmm-active-window.ts`: help, dry run, read-only `--verify`), never a flag on the accepted observation CLI. A live mode, operator preparation and an operator packet are later work.

**CI**: both new tests run on `ubuntu-latest` and `windows-latest`. They clean up after themselves, and no test timeout changes.

## 10. Offline end-to-end test matrix

The setup for every test:

- offline guard only: no network, no credential file and no `data/`;
- synthetic transports, scripted fetches and a virtual clock;
- the accepted components, sealers and verifiers unchanged.

Every test asserts the exact `outcome`, first failure, attempts by purpose, source-role table and verified section. Mutations count only when the intended test fails.

| ID  | Case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C01 | Genuine active window, end to end. It gives `DECIDED_PAPER_FLOW_ELIGIBLE` with exact counts. All four roles are `PRESENT`; the bootstrap is `NO_OVERLAP` and the enumeration `LINKED`, with exact other-exchange counts; the result verifier gives `VERIFIED` with each role `REPRODUCED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| C02 | Decision timing: `D` is read once. `D` is at or after the enumeration's `decidedAtMs`, and at or before the later of the freshness deadline and that decision. The epoch is open at `D`. Spies show both evaluators receive exactly `D`. The session's `open`, `stop` and `onStop` counts equal those of a run without composition.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| C03 | Readiness waits for a pending in-window `getTransaction`, then decides, and is eligible.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| C04 | At the freshness deadline with a pending in-window transaction: `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION`. No extra wait or request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| C05 | Pages queued past the deadline: decided at the enumeration's completion, giving `STALE_DATA`. There is exactly one enumeration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| C06 | Cutoff block time too early for the acknowledgement: `WARM_UP`. No re-enumeration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| C07 | `HISTORY_ONLY` and notified-not-in-history refuse, with zero `getTransaction` for the history-only signature.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| C08 | A genuine quiet window, no-target transaction and failed transaction each refuse with their pending-policy code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| C09 | **Partial run, bootstrap empty or failed**: `BOOTSTRAP_NOT_ANCHORED`, with 3 attempts in total.<br>• **Roles**: `ACQUISITION` ✓, `BOOTSTRAP` ✓ (sealed by the composition after the run returns), `ENUMERATION` and `OBSERVATION` `NOT_REACHED`.<br>• **Verification**: with only the acquisition and bootstrap directories, the result is `VERIFIED`, with the bootstrap failure `REPRODUCED` by stage A and every evaluation that needs a missing role `NOT_EVALUATED: SOURCE_ABSENT`.<br>• **Wrong supply**: supplying an observation directory gives `SOURCE_ROLE_UNEXPECTED:OBSERVATION` without reading it.<br>• **Usage refusal**: a bootstrap that is refused before dispatch gives `OPERATION_NOT_STARTED`, with no bootstrap bundle.                                                                                                                                                                                                                                                                                                                      |
| C10 | Enumeration `ANCHOR_NOT_FOUND`, `MAX_PAGES_EXHAUSTED`, 429 or deadline: `ENUMERATION_NOT_USABLE`. All four roles are `PRESENT`, the enumeration failure is `REPRODUCED`, there is no decision and no retry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| C11 | Cancellation at setup, acquisition, bootstrap, warm-up, enumeration, the decision wait and after `D`. Each gives its outcome and the role table allowed by §7.2, and nothing is dispatched after the cancellation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| C12 | Owner failure before `D` (acknowledgement timeout, overflow, socket close): `OBSERVATION_ENDED_BEFORE_DECISION`, with the enumeration `PRESENT` if it started and `NOT_REACHED` otherwise. Owner failure after `D`: `DECIDED_REFUSED` with `RUN_NOT_SUCCEEDED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| C13 | Budget: 2 + 1 + 5 + 22 = 30 exactly. A 23rd signature gives `TRACKING_CAPACITY_REACHED` and refuses, and the enumeration is never starved. The short and extended profiles are refused before construction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| C14 | A clock fault at the decision read: `DECISION_NOT_CAPTURED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| C15 | Snapshot provenance: spread, JSON, `structuredClone`, re-frozen and rebuilt copies are refused by the sealer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| C16 | **Boundary-crossing tamper** (result digests resealed each time). Each case below is detected by the named check:<br>• `D` moved past the next dispatch (`SESSION_BRACKET`);<br>• `D` moved before a captured dispatch (`SESSION_BRACKET`);<br>• `D` moved past an uncaptured completion (`SESSION_COMPLETION`);<br>• `D` moved before a captured completion (`SESSION_COMPLETION`);<br>• `D` moved past an uncaptured receipt (`LEDGER_FRONTIER` or `RECORD_NOT_IN_DECISION_STATE`);<br>• `D` moved before a captured receipt (`LEDGER_FRONTIER`);<br>• `D` moved after `closedAtMs` (`COLLECTOR_EPOCH`) or before the enumeration's decision (`ENUMERATION`);<br>• `L` off by one in either direction, an entry dropped or duplicated in `sessionEntries` (`SESSION_PREFIX`);<br>• a completed entry's status changed (`SESSION_COMPLETION`).<br>**Documented limitation**: `D` moved within `consistentDecisionInterval` by more than 1 ms (to `lowerMs` and to `upperMs` when the interval is wide) passes every check, and the reported interval is unchanged. |
| C17 | Separation: no eligibility or count field in runtime files, no runtime-only field in the verified file, `V` absent, and byte-identical re-verification.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| C18 | Parity: with `composition` absent, the fan-out has three observers, bundles are byte-identical, and the accepted run and CLI tests pass unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| C19 | Static checks: no AMM v4 import, no `fetch` or WebSocket outside the injected ones, no configuration or environment read, and no `data/` outside `projectRoot`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| C20 | Every non-certification is literal `false` in every outcome. Only `paperOnlyFlowEligible` may be `true`. There is no entry, order, position or wallet field.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| C21 | **Stalled `beforeObservation`** (never settles):<br>• At exactly 15,000 ms: `COMPOSITION_HOOK_TIMEOUT:BEFORE_OBSERVATION`. The observation is not started, and the run and the composition settle.<br>• A later resolution with `"OBSERVE"`, and a later dispatch attempt through the collector, change nothing: the result is deep-equal, and no ledger entry is added.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| C22 | **`beforeObservation` failures**: a rejection, a throw, an invalid value, a second `registerExchangeObserver` call, or a call after the hook settled each give `COMPOSITION_HOOK_FAILED:BEFORE_OBSERVATION`. Caller cancellation during the hook gives `CANCELLED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| C23 | **Stalled `duringObservation`** after the owner settles:<br>• It gives `COMPOSITION_HOOK_TIMEOUT:DURING_OBSERVATION` at the 5,000 ms bound, and at a shorter bound when the remaining lifetime is shorter. The session is stopped and the evidence sealed.<br>• Afterwards, a late dispatch attempt adds no ledger entry, a late capture is refused (`DECISION_NOT_CAPTURED:HOOK_SETTLED`), and the result is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| C24 | A rejecting `duringObservation`: `COMPOSITION_HOOK_FAILED:DURING_OBSERVATION`. A throwing `beforeObservationSeal`: the observation is sealed as schema 3 with `linkedHistoryRoles: []`, and the history bundles are sealed by the composition and `PRESENT` but unlinked, so eligibility is impossible. A returned directory the sealer refuses: `SEAL_FAILED`, with no second attempt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| C25 | **Owner termination during the enumeration** (socket close between pages): the enumeration is cancelled through the hook signal, nothing is dispatched after the owner settles, and the enumeration is sealed and linked. `OBSERVATION_ENDED_BEFORE_DECISION`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| C26 | **Missing or altered sources**: a `PRESENT` role not supplied, deleted, unreadable, or swapped for another run's bundle gives `SOURCE_MISSING`, `SOURCE_INTEGRITY_FAILED` or `SOURCE_BINDING_MISMATCH`. A role table edited (digests resealed) to mark a required role `ABSENT` gives `ROLE_TABLE_INCONSISTENT`. Marking the enumeration `NOT_REACHED` while the observation window holds enumeration entries gives `ROLE_ABSENCE_CONTRADICTED:ENUMERATION`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| C27 | **Recorded failures reproduced**: an acquisition failure (C11 cancellation), a failed bootstrap (C09) and an `ENUMERATION_NOT_USABLE` (C10) are each `REPRODUCED` by the role's own verifier. A recorded outcome edited to disagree (digests resealed) gives `DISAGREES`, which is `EVIDENCE_NOT_VERIFIED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| C28 | **Session prefix**: genuine runs where the decision falls exactly after a dispatch, exactly at a completion, and with in-flight entries at `D` all pass `SESSION_PREFIX`, `SESSION_BRACKET` and `SESSION_COMPLETION` with `seq ≤ L` captured. A `getLedgerSince` result reordered or truncated in the sealed copy is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## 11. Decisions

Review retained these for offline implementation planning. They are not live approval.

1. **K1 Architecture**: option A, the additive, default-absent, bounded `composition` hook (§8).
2. **K2 Profile**: `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1`, with a 365,000 ms lifetime and 22 tracked signatures (§5.3). The existing profiles stay unchanged.
3. **K3 Margins**: a 5,000 ms warm-up margin and a 10,000 ms post-decision margin.
4. **K4 Readiness**: no `PENDING` record of the epoch, polled every 100 ms, bounded by the freshness deadline.
5. **K5 Bootstrap failure**: stop before the observation.
6. **K6 Snapshot durability**: memory only until the result bundle is sealed. A crash after `D` leaves no result and is not recovered or rerun.

## 12. Assumptions and uncertainties

These are added to the inherited slice 3 and paper-flow lists:

- `D` is the host's guarded session clock. Runtime provenance is in-process only.
- Later checks show consistency with recorded boundaries. Within `consistentDecisionInterval`, a different `D`, or a consistently rewritten snapshot, cannot necessarily be detected after resealing (§2.3).
- Warm-up compares a host time with an on-chain block time (slice 3 D4).
- Readiness sees ledger records only. Work still queued in the owner surfaces as `HISTORY_ONLY`.
- Feasibility is limited to low-activity windows (§5.1).
- Everything is provider-relative: one provider's index and stream, with no completeness of any kind.
