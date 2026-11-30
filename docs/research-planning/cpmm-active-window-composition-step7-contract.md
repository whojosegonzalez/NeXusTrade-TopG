# CPMM Active-Window Paper-Flow Composition: Step 7 Implementation Contract

**Status**: Draft for independent review, on `codex/step7-paper-flow-composition-contract`. Documentation only: nothing here is implemented. It authorizes no request, operator command, operator packet, credential load or live run. Every qualification, admission and completeness flag stays literal `false`, and CPMM stays excluded from admission (`DexScreenerSingleCandidateMarketParser.ts` still rejects `"CPMM"`).

It builds on accepted work only:

- the acquisition and the offline observation run core (`cpmm-pool-observation-run.ts`, roadmap steps 3–6);
- the witnessed history collector (slice 1, accepted at `e96966d`; [contract](cpmm-witnessed-history-step7-contract.md));
- history evidence and observation schema 4 linkage (slice 2, accepted through `2b1ee90`; [contract](cpmm-history-evidence-step7-slice2-contract.md));
- the bounded window reconciliation (slice 3, accepted through `1fac3697ff2ce0e1e0ac08416174714d57afda80`; [contract](cpmm-window-reconciliation-step7-slice3-contract.md));
- the paper-only active-window flow policy and its read-only observation helper (accepted through `9cd15fdb2c26965753dbd1821db087637c4dae8f`; [contract](cpmm-paper-flow-policy-step7-contract.md)).

**Goal**: one bounded, active-only CPMM observation that composes acquisition, history, reconciliation and paper-flow evaluation, with truthful timing and durable evidence.

**In the implementation this contract proposes** (offline, unwired, synthetic transports only):

- one composition that runs acquisition, bootstrap, subscription, warm-up, enumeration, a runtime decision, shutdown, sealing and verification on one session;
- a decision-state snapshot captured once at the runtime decision (§4);
- a derived result bundle that keeps runtime observations apart from facts verified after capture, and its verifier (§7);
- one proposed composition profile, identified separately from the existing profiles (§5.3).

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
| `CpmmWitnessedHistoryCollector`                                                | `bootstrap()` (1 request, 10 s) and `enumerate({ anchor })` (at most 5 requests, 30 s), each at most once, on a caller's session through the fan-out                                                                           | Unwired. Only the slice 2 and 3 test harnesses construct it                                              |
| `sealCpmmHistoryEvidence` and schema 4 observation linkage                     | Seal each history operation, and link both roles to the observation's session window                                                                                                                                           | Called only from tests                                                                                   |
| `loadCpmmWindowReconciliationEvidence` and `evaluateCpmmWindowReconciliation`  | Load sealed, digest-bound bundles, then evaluate one window at a supplied `decisionTimeMs`                                                                                                                                     | Cannot run before every bundle is sealed. The decision time is a supplied assertion                      |
| `readCpmmObservationTransactionEvents` and `evaluateCpmmPaperActiveWindowFlow` | Decoded events from the verifier's own inspection, and paper-only counts for a fully reconciled, nonempty window                                                                                                               | Same: it works on sealed evidence only, at a supplied decision time                                      |

**The gap is a timing contradiction, not a missing rule.** Reconciliation (slice 3 §5 and §6) requires all of these at the decision time `D`:

- the observation epoch was still open (`closedAtMs ≥ D`);
- `D` is at most 15,000 ms after the cutoff retrieval;
- every matched transaction result completed at or before `D`;
- no in-window record was received after `D`.

The loader, however, reads only sealed bundles, and the observation bundle can be sealed only after the session has shut down, well after `D`. So no eligibility answer can exist at the instant the decision is made. The composition must not resolve this by backdating, by relaxing the freshness or closed-epoch rules, or by treating the time of a later verification as the decision time.

## 2. The timing boundary

### 2.1 Two instants, never merged

| Instant                            | What it is                                                                                                                                                                                                                           | Who sets it                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| **Runtime decision `D`** (host ms) | One reading of the run's guarded session clock, taken while the observation epoch is open, after the enumeration has decided. At `D` the runtime captures what it knows (§4) and fixes `D` as the reconciliation's receipt frontier. | The composition, exactly once. Never supplied, recomputed or adjusted afterwards.      |
| **Verification after capture `V`** | Any later time at which the sealed bundles are loaded and evaluated as of `D`.                                                                                                                                                       | Whoever verifies, during the same composition after sealing or later from the bundles. |

### 2.2 Rules

1. **The runtime decision makes no eligibility claim.** At `D` the runtime only fixes the decision point and captures the decision state. No simulated action consumes an answer at `D` in this contract.
2. **Eligibility exists only as a fact verified after capture, "as of `D`".** It is computed by the accepted loader and evaluators with `decisionTimeMs` equal to the captured `D`, and by nothing else. The result names it `verifiedAfterCapture`, never a runtime decision.
3. **No backdating.**
   - The composition calls the evaluators with the captured `D` and no other value.
   - A missing, invalid or inconsistent `D` means no evaluation at all (`DECISION_NOT_CAPTURED` or `DECISION_STATE_INCONSISTENT`, §7.4), never a fallback time.
   - Nothing is re-stamped, advanced or extended.
4. **No relaxed rules.** Slice 3's 15,000 ms freshness ceiling, its causality checks, the open-epoch requirement at `D`, the transaction-completion check, the warm-up rule and the lateness rules all apply unchanged at `D`. `V` is never checked for freshness, and is never used as a decision time.
5. **Consistency with the evidence.** A `D` chosen after the fact would have to agree with the sealed session ledger's dispatch order, the ledger's receipt times and the collector's epoch report. The result verifier checks that agreement (§4.4).

   **Limitation**: these checks detect an inconsistent record. They cannot prove that an unmodified host produced it.

6. **Later work.** A simulated entry would need an answer available at `D`. That needs a runtime evaluation over the decision state, confirmed by verification after capture before it counts. It belongs to a later contract and is not proposed here.

## 3. Lifecycle

All times are on the run's guarded session clock unless marked on-chain. Every phase uses the one session, and each phase's deadline bounds its own wait, never the session's queue.

| #   | Phase                          | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                         | Requests                    | Bound                                                                                                                        | Ends the composition when                                                                                                      |
| --- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 0   | Setup                          | Validate every option, the profile (§5.2) and that none of the five output directories exists. Construct nothing before this passes.                                                                                                                                                                                                                                                                                                                 | 0                           | None                                                                                                                         | Any refusal: `SETUP_REFUSED`, nothing written                                                                                  |
| 1   | Acquisition                    | Unchanged: acquire, seal and verify the acquisition                                                                                                                                                                                                                                                                                                                                                                                                  | 2 `getMultipleAccounts`     | The profile's acquisition duration                                                                                           | Not `ACQUIRED_REPRODUCED`: `ACQUISITION_NOT_REPRODUCED`                                                                        |
| 2   | Bootstrap                      | `collector.bootstrap()` before the observation window opens, so the anchor's block time precedes the window (slice 1 R6)                                                                                                                                                                                                                                                                                                                             | 1 `getSignaturesForAddress` | 10,000 ms deadline, plus at most 5,000 ms of cleanup                                                                         | Not a `BOOTSTRAP_PAGE` anchor (`BOOTSTRAP_EMPTY` or a failure): `BOOTSTRAP_NOT_ANCHORED`. The observation is not started (K5). |
| 3   | Subscription acknowledgement   | The run's existing stage-boundary checks (remaining lifetime covers the owner's ceiling), then one owner and one connection. The epoch opens on acknowledgement (`t_ack`).                                                                                                                                                                                                                                                                           | 0                           | The owner's `ackTimeoutMs`                                                                                                   | Owner terminal before the decision: `OBSERVATION_ENDED_BEFORE_DECISION`                                                        |
| 4   | Sufficient observation history | Read `t_ack` from `collector.epochReport(epoch).acknowledgedAtMs` (polled every `decisionPollMs`), then wait through the injected timers until `E = t_ack + 60,000 + warmUpMarginMs` (K3: 5,000 ms). The 60,000 ms is the window length, so the cutoff block time can satisfy slice 3's warm-up rule (`acknowledgedAtMs ≤ W.startMs`). Notifications are handled as usual meanwhile.                                                                 | 0 (transactions only, §5)   | `E` must leave room for phases 5 and 6 before `nominalEnd − postDecisionMarginMs`. The profile check guarantees this (§5.2). | Cancellation or owner terminal: as above                                                                                       |
| 5   | Enumeration and cutoff         | `collector.enumerate({ anchor: bootstrapAnchor, deadlineMs })`: `getSlot`, then `getBlockTime(S_c)` (whose completion is `cutoff.retrievedAtMs`), then at most 3 pages. `deadlineMs = min(E + 30,000, nominalEnd − postDecisionMarginMs)`.                                                                                                                                                                                                           | At most 5                   | Its own deadline, plus at most 5,000 ms of cleanup                                                                           | Not `usable`: `ENUMERATION_NOT_USABLE:<outcome>`. No second enumeration.                                                       |
| 6   | Decision                       | After the enumeration decides, check readiness every `decisionPollMs` (K4: 100 ms). Decide at the earliest instant that is either ready (no ledger record of the epoch is `PENDING`) or at the freshness deadline `cutoff.retrievedAtMs + 15,000`. If the enumeration decided after that deadline, decide at once. At the decision: one guarded clock read (`D`), then the snapshot (§4) synchronously, in the same turn with no await between them. | 0                           | The wait never extends past the freshness deadline. A capture is made only while the epoch is still `OPEN`.                  | Clock fault, or the epoch no longer open at capture: `DECISION_NOT_CAPTURED`                                                   |
| 7   | Shutdown                       | The owner keeps its fixed `observationMs`. The composition never shortens the observation, and never cancels it to end it early, because cancellation fails the run. Notifications after `D` are recorded as usual, as late or after-cutoff evidence. Then the run's existing unsubscribe, drain, cleanup, `recorder.finish` and session finalization.                                                                                               | Transactions only           | The owner's existing ceilings                                                                                                | An owner failure after `D` makes the run fail. It is still sealed, and still evaluated as `DECIDED_REFUSED`.                   |
| 8   | Sealing                        | After the session has stopped: the bootstrap and enumeration history bundles (`stopReasonAfterDecision` is the session stop reason, read once after finalization), then the observation as schema 4 with both `historyDirs`.                                                                                                                                                                                                                         | 0                           | The existing evidence limits                                                                                                 | A seal failure: `EVIDENCE_NOT_SEALED`. Nothing is recaptured.                                                                  |
| 9   | Verification                   | The existing acquisition binding and observation verification, now with `historyDirs` (linkage). Then, after capture: the slice 3 loader and evaluator at `D`, the read-only events helper, and the paper-flow policy at `D` (opt-in `PAPER_SIMULATION`), followed by the decision-state consistency checks (§4.4).                                                                                                                                  | 0                           | Local reads only                                                                                                             | An integrity, binding or linkage failure: `EVIDENCE_NOT_VERIFIED`                                                              |
| 10  | Result                         | Seal the derived result bundle (§7), verify it, and return a frozen result whose `outcome` is fixed (§6.4)                                                                                                                                                                                                                                                                                                                                           | 0                           | Local                                                                                                                        | A result bundle that fails to seal or verify: `EVIDENCE_NOT_SEALED` or `EVIDENCE_NOT_VERIFIED`                                 |

**Recorder and window alignment.** Stage B's linkage counts assume that the recorder and the session window start together (slice 2 limitation). The composition keeps the run's existing order: the observation's session window starts right before `owner.run()`, after the bootstrap. The bootstrap is therefore outside the window, and is acceptable as `NO_OVERLAP` for its role only (slice 3 D7). The enumeration falls inside the window and must be `LINKED`. A genuine composed test asserts both roles and the exact other-exchange counts (§10, C01).

## 4. Decision-state snapshot

### 4.1 Why one is needed

Two things cannot be shown from the sealed evidence alone:

1. **That `D` was fixed at runtime.** Without a capture, `D` would be a value supplied after sealing, which is exactly the backdating this contract forbids.
2. **What the ledger had ingested at `D`.** Slice 3 §6 item 8 and the paper-flow contract both left this open: a bound HTTP completion shows that the response was available, not that the tracker had ingested it. A record's disposition at `D` is the ledger's own report at that instant. It is still a runtime claim, but taken at the decision boundary, not at seal time.

### 4.2 Smallest scope

- It lives in the new composition module only. It adds nothing to the public interface of any accepted component, apart from the phase interface in K1 if option A is chosen (§8).
- It is captured once, synchronously, at `D`, from public read-only accessors that already exist:

| Field                 | Source at `D`                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `decisionTimeMs`      | The guarded clock read itself                                                                                                                                  |
| `sessionLedgerLength` | `session.getLedgerLength()`                                                                                                                                    |
| `sessionEntries`      | `session.getLedgerSince(observationLedgerStart)`: `seq`, `purpose`, `requestedIdentity`, `dispatchedAtMs` and `completedAtMs` (null while in flight or queued) |
| `ledgerRecords`       | `ledger.records()` of the plan's epoch: `signature`, `hostReceivedAtMs`, `disposition`, `ingestion.status`, `verifiedSlot` and `verifiedBlockTimeSec`          |
| `ledgerCounters`      | `ledger.counters()` and the epoch's `ledger.epochs()` entry                                                                                                    |
| `collectorEpoch`      | `collector.epochReport(epoch)`: `subscription`, `acknowledgedAtMs`, `state` and `closedAtMs`                                                                   |
| `enumeration`         | From the enumeration result object: `decidedAtMs`, `usable`, `outcome`, the cutoff (`slot`, `blockTimeSec`, `retrievedAtMs`) and the anchor `seq`              |
| `readiness`           | `READY` or `FRESHNESS_DEADLINE` (§3 phase 6), and the poll count                                                                                               |

- **The tracker is not read.** `getRecordedGaps()`, `getLastObservationTimestampMs()` and `evaluateWindow()` are not used, because counts come only from decoded events (accepted P2 and P4). The basis of a tracker gap (host or on-chain time) is unreviewed for CPMM, and the ledger already carries the epoch-wide gaps that slice 3 blocks on. Reading the tracker would widen the hook surface for no rule this contract needs.

### 4.3 Provenance

- **In process**: the snapshot is a deep-frozen plain object, registered in a module-private `WeakSet`. A narrow pure check, `isCpmmActiveWindowDecisionState(value)` (membership only, never throws), is the only way to recognize one. The result sealer refuses any other object (`DECISION_STATE_PROVENANCE_UNVERIFIED`).

  This is the same mechanism as the slice 3 loader mark and the accepted P1 helper. Copies, spreads, JSON round trips, `structuredClone` results and rebuilt objects are refused, even with identical content.

- **After sealing**: the in-process mark no longer applies. Provenance is the result bundle's manifest digest, its binding to the source manifests, and the consistency checks below.

### 4.4 Consistency checks (verification after capture)

Each check is evaluated against the sealed, digest-bound source documents, and each failure blocks as `DECISION_STATE_INCONSISTENT:<CHECK>`:

1. **`DECISION_TIME`**: a positive safe integer, equal in the snapshot and the result.
2. **`SESSION_BRACKET`**: the snapshot's `sessionLedgerLength` lies inside the observation's sealed session window.
   - Every sealed window entry with a lower `seq` was dispatched at or before `D`.
   - Every entry with that `seq` or higher was dispatched at or after `D`.
   - An entry the snapshot saw as completed has exactly that sealed `completedAtMs`, which is at or before `D`.
   - An entry the snapshot saw as incomplete completed at or after `D`, or never.

   A `D` moved later than the capture contradicts the dispatch order, and one moved earlier contradicts a recorded completion.

3. **`LEDGER_FRONTIER`**: every snapshot record exists in the sealed ledger with the same epoch and receipt, and every sealed first record of the epoch received strictly before `D` is in the snapshot.

   A sealed record received exactly at `D` but absent from the snapshot was not known at the decision. If it is placed `IN` or `UNKNOWN`, it blocks as `RECORD_NOT_IN_DECISION_STATE`.

4. **`COLLECTOR_EPOCH`**: the snapshot shows the subscription acknowledged and the epoch `OPEN`, with `acknowledgedAtMs` equal to the sealed epoch report's. The sealed `closedAtMs` is at or after `D`.
5. **`ENUMERATION`**: the snapshot's `decidedAtMs`, cutoff and anchor `seq` equal the sealed enumeration operation's, and `decidedAtMs ≤ D`.
6. **Ingestion at the decision**: for every signature that slice 3 lists as `matched`, the snapshot's disposition at `D` was `INGESTED` with ingestion `COMPLETE`. Otherwise it is `INGESTION_NOT_OBSERVED_AT_DECISION`. This narrows the slice 3 and paper-flow ingestion limitation to "the ledger reported it at `D`", which remains a runtime claim.

The checks only add blockers: they never turn a slice 3 or paper-flow refusal into eligibility.

## 5. One session budget

### 5.1 Joint accounting

There is one `PaperRequestSession`, with one lifetime that is never extended and one attempt ceiling that is never reset. Requests go only to the `SOLANA_RPC` lane, which is serialized and paced at ≥ 2,500 ms; every other lane is 0. Each operation keeps its own ceiling:

| Use              | Attempts                                     | When                                | Own ceiling (unchanged)                                  |
| ---------------- | -------------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| Acquisition      | 2                                            | Phase 1                             | `CPMM_ACQUISITION_REQUESTS = 2`                          |
| Bootstrap        | 1                                            | Phase 2                             | `CPMM_HISTORY_LIMITS.bootstrapMaxRequests = 1`           |
| Enumeration      | At most 5                                    | Phase 5                             | `enumerationMaxRequests = 5` (`instanceMaxRequests = 6`) |
| `getTransaction` | One per tracked distinct signature, no retry | Phases 3–7, interleaved on the lane | The adapter's `maxTrackedSignatures`                     |
| WebSocket        | 1 connection, 1 subscription                 | Phases 3–7                          | No reconnect, retry or fallback                          |

The result reports the attempts by purpose, split into before and after `D`, all from the sealed session ledger.

**The interleaving is the real constraint.**

- Enumeration requests queue behind in-flight and queued `getTransaction` requests (the owner allows 4 outstanding resolutions).
- The pages and any in-window `getTransaction` still pending after the cutoff retrieval must all complete within 15,000 ms of it. With the lane paced from each dispatch, three pages complete about 7,500 ms after the `getBlockTime` dispatch at the earliest.
- So the path can succeed only for low-activity windows. A busy window ends as `DECIDED_REFUSED`, with `STALE_DATA`, `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION` or `UNRESOLVED_RECORD`. That is a truthful refusal: no request is added or retried, and no wait is extended.

### 5.2 Existing profiles are preserved and checked, not changed

The composition validates its profile before constructing anything. Neither existing profile satisfies the joint ceilings, so both are refused unchanged; neither is edited.

| Profile                                        | Joint check                                                                                                                                                                                                                                                                                                                                     | Result                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Short (`…_SHORT_OBSERVATION_PROFILE_V1`)       | `observationMs` is 60,000. The minimum is `ackTimeoutMs + 60,000 + warmUpMarginMs + 30,000 + 15,000 + postDecisionMarginMs` = 10,000 + 60,000 + 5,000 + 30,000 + 15,000 + 10,000 = 130,000 ms.                                                                                                                                                  | `PROFILE_INSUFFICIENT:OBSERVATION`                                    |
| Extended (`…_EXTENDED_OBSERVATION_PROFILE_V1`) | The lifetime of 350,000 ms covers acquisition 15,000 + owner ceiling 330,000 + margin 5,000. It does not cover the bootstrap's 10,000 + 5,000 cleanup before the owner. 30 attempts minus 2 + 1 + 5 leaves 22, but `maxTrackedSignatures` is 256, so transactions dispatched before phase 5 can exhaust the ceiling and starve the enumeration. | `PROFILE_INSUFFICIENT:LIFETIME` and `PROFILE_INSUFFICIENT:ALLOCATION` |

The relations checked, all reported:

- `lifetimeMs ≥ acquisition.durationMs + 15,000 + ownerCeiling + 5,000`;
- `observationMs ≥ 130,000`;
- `maxHttpAttempts = SOLANA_RPC.maxAttempts ≥ 2 + 1 + 5 + maxTrackedSignatures`.

All of the run's own relations still apply unchanged.

### 5.3 Proposed composition profile (a separate change, K2)

`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1`, proposed only for offline tests and a later operator review, and not approved for live use. It is the extended profile with exactly two changes:

| Value                          | Extended   | Proposed   | Why                                                                                                                                                                            |
| ------------------------------ | ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session lifetime               | 350,000 ms | 365,000 ms | Adds the bootstrap deadline (10,000) and its cleanup bound (5,000) before the owner                                                                                            |
| Adapter `maxTrackedSignatures` | 256        | 22         | 30 − (2 + 1 + 5): `getTransaction` can never take the enumeration's attempts. A 23rd distinct signature is `TRACKING_CAPACITY_REACHED`, which blocks as a ledger capacity gap. |

Everything else is unchanged from the extended profile: 30 attempts, 2,500 ms pacing, a 300,000 ms observation, 4 outstanding resolutions, and the collector, ledger, recorder and wrapper limits.

**Alternative for K2**: also shorten `observationMs` to 150,000 ms (lifetime 215,000 ms). The decision falls at most about 120 s into the observation (phases 3–6). The remaining 180 s of the extended observation only add exposure: a post-decision overflow or socket failure fails the run and makes `collectionClean` false, so the decision is refused. Shorter is safer, but it is a third limit change, so it is offered and not assumed.

## 6. Cancellation, deadlines, pending work and outcomes

### 6.1 Nothing automatic

The composition never:

- re-acquires, bootstraps twice or enumerates twice;
- retries or reruns anything;
- fetches a transaction for a history-only signature, or backfills one;
- extends a deadline or the lifetime.

Every refusal is final for the run, and a new attempt needs a new run id (and, when live, its own approval).

### 6.2 Per phase

- **Cancellation** (the caller's `AbortSignal`):
  - before the session opens: `SETUP_REFUSED` (`CANCELLED_BEFORE_START`), with nothing written;
  - during acquisition, bootstrap or enumeration: the operation's existing sticky refusal, so a queued owned request is never dispatched later (`OPERATOR_CANCELLED`);
  - during warm-up or the decision wait: no enumeration or decision follows;
  - during the observation: the owner's existing cancellation.

  Whatever was captured is sealed and verified as today, and the outcome is `CANCELLED_BEFORE_DECISION`. After `D`, cancellation fails the run, and the outcome is `DECIDED_REFUSED` with `RUN_NOT_SUCCEEDED`.

- **Deadlines**:
  - the bootstrap (10,000 ms) and the enumeration (§3 phase 5) each have their own;
  - the decision's is the freshness deadline, capped by `nominalEnd − postDecisionMarginMs`;
  - the owner's are its existing ones.

  A history operation that is still running when the owner settles is ended by its own signal and deadline, and records the failure. It is never awaited past them.

- **Queued and pending work at `D`**:
  - Queued or in-flight `getTransaction` requests complete after `D` and are recorded with that completion. If an in-window one was needed for a match, it blocks as `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION`.
  - They are never cancelled to tidy the decision, because cancellation would record a failure. They are never awaited beyond the freshness deadline.
  - Owner envelopes not yet handed to the ledger have no record. Their signatures show as `HISTORY_ONLY` and block.
- **Gaps**:
  - the ledger's epoch-wide accounting gaps, collection gaps and incomplete retention block through slice 3, unchanged;
  - a runtime overflow ends the owner and fails the run.
- **Stale evidence**: `STALE_DATA` blocks. There is no re-enumeration and no new cutoff.
- **`HISTORY_ONLY`**: blocks. Nothing is fetched to repair it.
- **Policies that stay pending**: quiet windows, no-target outcomes and failed transactions refuse with their existing codes.

### 6.3 Eligibility

`paperOnlyFlowEligible` can be `true` only when all of these hold:

- the run is `SUCCEEDED`;
- every bundle verifies, including the history linkage;
- `D` was captured and every check in §4.4 holds;
- the paper-flow policy at `D` returns eligible.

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

Then, as overrides in this order:

1. `EVIDENCE_NOT_SEALED`
2. `EVIDENCE_NOT_VERIFIED`

Otherwise:

- `DECIDED_REFUSED`: a decision was captured, and eligibility is false for a listed reason;
- `DECIDED_PAPER_FLOW_ELIGIBLE`: the only positive outcome.

Each outcome carries the first failure's fixed code. The run's first failure, clock failure and cleanup failures are copied unchanged.

## 7. Derived result bundle

### 7.1 Location and source bindings

The bundle is written to `data/research/cpmm-active-window-results/<runId>/` and never overwritten (`OUTPUT_EXISTS` at setup). Its sources are the existing bundles, unchanged:

- `cpmm-acquisitions/<runId>`;
- `cpmm-history/<runId>-bootstrap` and `cpmm-history/<runId>-enumeration`;
- `cpmm-observations/<runId>`.

The observation is schema 4; no source schema changes.

### 7.2 Files

| File                          | Section and provenance                                                                                                                                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result-manifest.json`        | Kind `CPMM_ACTIVE_WINDOW_RESULT`, version 1. SHA-256 of every file in the bundle. Source bindings: each source manifest's SHA-256 and relative directory, plus the composition component versions (commit ids, as in the observation manifest).                                                          |
| `runtime-lifecycle.json`      | **Runtime observation**: phase instants on the session clock, attempts by purpose before and after `D`, stop reasons, cancellation, the run's first failure and clock failure, the profile label and its full limits, and the outcome.                                                                   |
| `runtime-decision-state.json` | **Runtime observation**: the §4.2 snapshot, or `null` when no decision was captured.                                                                                                                                                                                                                     |
| `verified-after-capture.json` | **Verified after capture, as of `D`**: the slice 3 result, the paper-flow result, the §4.4 checks and the eligibility, or `null` with a fixed reason when no decision was captured or a source did not verify. It contains no runtime-only field, and `V` is not stored, so it reproduces byte for byte. |

### 7.3 Separation rules

- A runtime observation is never relabelled as verified.
- The verified section reads only sealed, digest-bound source documents, plus `D`, whose consistency it checks.
- No eligibility or count field appears in a runtime file.
- The result is sealed with the existing evidence sanitizer and residue scan: no endpoint, credential or provider text.

### 7.4 Verifier

`verifyCpmmActiveWindowResult(resultDir, { acquisitionDir, historyDirs, observationDir, analysisSecrets })` is read-only. It:

1. Checks the result bundle's integrity (bounded, confined, link-refusing reads with the existing verifier limits).
2. Checks each supplied source manifest's digest against its binding.
3. Recomputes the loader, slice 3 at the sealed `D`, the helper, the policy and the §4.4 checks.
4. Requires the recomputation to equal `verified-after-capture.json` exactly.

Its status is one of:

- `VERIFIED`;
- `INTEGRITY_FAILED`;
- `SOURCE_BINDING_MISMATCH`;
- `RECOMPUTATION_MISMATCH`;
- `ANALYSIS_UNAVAILABLE`: no analysis credentials were supplied, so the result is limited, never eligible;
- `DECISION_STATE_INCONSISTENT`.

It never throws, and never reads outside the supplied directories.

## 8. Architecture: where the composition hooks in (K1)

The run core must gain a history observer on its fan-out, a bootstrap before the observation, enumeration and decision during it, and history sealing before the observation seal. Two shapes are possible.

**Option A (recommended): an additive, default-absent `composition` option on `runCpmmPoolObservation`.**

- `observers`: further fan-out observers, appended after the accepted three (adapter evidence first, as now).
- `beforeObservation(ctx)`: awaited after the acquisition verifies and before the stage-boundary checks. The context holds read-only views (bound functions only) of the session, the acquisition result, its directory and its manifest digest. It returns proceed or stop.
- `duringObservation(ctx)`: started when the owner starts. Its context holds read-only views of the session, `ledger.records()`, `epochs()`, `counters()` and `collector.epochReport()`, plus the epoch, the observation start, the nominal end and a signal that aborts when the owner settles. The run awaits it, bounded by its own deadlines, after the owner settles and before `recorder.finish`.
- `beforeObservationSeal(ctx)`: called after finalization. It returns `historyDirs` for a schema 4 seal and verification, or `null` for schema 3.

A hook that throws fails the run at its stage with `COMPOSITION_HOOK_FAILED`. **With the option absent, behaviour and bundles are byte-identical**: the accepted run test file is unchanged and passes, and a parity test compares bundle digests with and without `composition: undefined`.

This is a change to an accepted, live-used composition core, so it needs explicit approval, as P1 did.

**Option B: a new module that recomposes the accepted components directly**, porting the run's lifecycle with a provenance note.

- It leaves `cpmm-pool-observation-run.ts` untouched.
- It duplicates about 500 lines of clock guarding, cancellation and finalization logic that review has already accepted, and the copy could drift from it.
- Parity can only be shown indirectly, because the history exchanges change every bundle.

## 9. Proposed files, pin and CLI impact

| Path                                                                           | Change                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/scripts/cpmm-active-window-composition.ts`                        | New: `runCpmmActiveWindowComposition(options)`, the profile check, the readiness wait, decision capture and the `WeakSet` mark, and `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1` (K2). Endpoints, `fetch`, the WebSocket constructor, clock, timers, cancellation and secrets are all injected. |
| `backend/src/scripts/cpmm-active-window-composition.test.ts`                   | New: the §10 matrix, with a composed-run harness ported from the accepted slice 3 and paper-flow tests (provenance note). Those files stay unchanged.                                                                                                                                              |
| `backend/src/scripts/cpmm-active-window-result-evidence.ts`                    | New: `sealCpmmActiveWindowResult` and `verifyCpmmActiveWindowResult`                                                                                                                                                                                                                               |
| `backend/src/scripts/cpmm-active-window-result-evidence.test.ts`               | New: the result bundle's sealing, verification and tamper cases                                                                                                                                                                                                                                    |
| `backend/src/scripts/cpmm-pool-observation-run.ts`                             | Option A only: the additive `composition` option. Already an exact-path allowed addition, so no pin change. Its accepted test file is unchanged.                                                                                                                                                   |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`                    | Exact `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER` entries for the four new paths, with near-miss refusals, **in a separate commit**. `REVIEWED_RUNNER_COMMIT` and every reviewed blob are unchanged.                                                                                                 |
| `scripts/vitest.cpmm-scripts.config.ts` and `scripts/verify-isolated.test.mjs` | Both new test files added by name                                                                                                                                                                                                                                                                  |
| Contract, assessment (§8.38.36) and runbook (§23)                              | Status and implementation record                                                                                                                                                                                                                                                                   |

**CLI**: there is none in the implementation slice. It is an offline core, as roadmap step 3 was. A later entry point (`cpmm-active-window.ts`, with help, a dry run that prints the plan digest and the budget, and a read-only `--verify` over the five directories) would be new. It would not be a flag on the accepted `cpmm-pool-observation.ts`, which stays unchanged. A live mode, exit codes for it, operator preparation and an operator packet are later work, each needing its own review.

**CI**: isolated verification on `ubuntu-latest` and `windows-latest` runs the guarded CPMM selection, so both new tests run on both platforms. Each test removes its own bundles, and no test timeout changes.

## 10. Offline end-to-end test matrix

The setup for every test:

- offline guard only: no network, no credential file and no `data/`;
- synthetic transports, scripted fetches and a virtual clock;
- the accepted components, sealers and verifiers unchanged.

Every test asserts the exact `outcome`, first failure, attempts by purpose and the `verified-after-capture` contents.

| ID  | Case                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C01 | Genuine active window, end to end. It runs acquisition, bootstrap, acknowledgement, warm-up, enumeration, decision, shutdown, the five bundles and the result bundle, and gives `DECIDED_PAPER_FLOW_ELIGIBLE` with exact counts. It also checks: linkage bootstrap `NO_OVERLAP` and enumeration `LINKED`, with exact other-exchange counts; the result verifier `VERIFIED`; and source bindings equal to each manifest. |
| C02 | Decision timing: `D` is read once; `D ≥` enumeration `decidedAtMs`; `D ≤` the later of the freshness deadline and the enumeration's decision; the epoch is open at `D`. Spies show both evaluators are called with exactly `D` and never another time.                                                                                                                                                                  |
| C03 | Readiness: an in-window `getTransaction` is pending when the enumeration decides. The decision waits until it completes, then decides, and is eligible.                                                                                                                                                                                                                                                                 |
| C04 | Freshness deadline with a pending in-window transaction: the decision is captured at the deadline and refuses with `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION`. No extra wait or request.                                                                                                                                                                                                                            |
| C05 | Stale: the pages are queued behind transactions until after the deadline. The decision comes at enumeration completion and refuses with `STALE_DATA`. There is exactly one enumeration.                                                                                                                                                                                                                                 |
| C06 | Warm-up: a cutoff block time too early for the acknowledgement refuses with `WARM_UP`. There is no re-enumeration.                                                                                                                                                                                                                                                                                                      |
| C07 | `HISTORY_ONLY` and notified-not-in-history: each refuses, with zero `getTransaction` for the history-only signature.                                                                                                                                                                                                                                                                                                    |
| C08 | Genuine quiet window, no-target transaction and failed transaction: each refuses with its pending-policy code.                                                                                                                                                                                                                                                                                                          |
| C09 | Empty or failed bootstrap: `BOOTSTRAP_NOT_ANCHORED`. The observation is never started. The acquisition, the bootstrap bundle and the result are sealed, with zero further requests.                                                                                                                                                                                                                                     |
| C10 | Enumeration `ANCHOR_NOT_FOUND`, `MAX_PAGES_EXHAUSTED`, 429 or deadline: `ENUMERATION_NOT_USABLE`, with no decision, no retry and the evidence sealed.                                                                                                                                                                                                                                                                   |
| C11 | Cancellation at setup, acquisition, bootstrap, warm-up, enumeration, the decision wait and after `D`. Each gives its outcome, and nothing is dispatched after the cancellation.                                                                                                                                                                                                                                         |
| C12 | Owner failure before `D` (acknowledgement timeout, outstanding overflow, socket close) gives `OBSERVATION_ENDED_BEFORE_DECISION`. Failure after `D` gives `DECIDED_REFUSED` with `RUN_NOT_SUCCEEDED`.                                                                                                                                                                                                                   |
| C13 | Budget: the joint ceiling 2 + 1 + 5 + 22 = 30 holds exactly. A 23rd distinct signature is `TRACKING_CAPACITY_REACHED` and refuses, and the enumeration is never starved. The short and extended profiles are refused before construction with the §5.2 codes. The session is never reset or extended.                                                                                                                   |
| C14 | A clock fault (invalid, regressed or throwing) at the decision read: `DECISION_NOT_CAPTURED`.                                                                                                                                                                                                                                                                                                                           |
| C15 | Decision-state provenance: spread, JSON, `structuredClone`, re-frozen and rebuilt copies of a genuine snapshot are refused by the sealer (`DECISION_STATE_PROVENANCE_UNVERIFIED`).                                                                                                                                                                                                                                      |
| C16 | Result verifier: each result file altered; a source bundle swapped for another run's; `D` moved by ±1 ms and by a larger amount with the result digests resealed; a record dropped from the snapshot. Each is detected, with the §4.4 check named (`SESSION_BRACKET`, `LEDGER_FRONTIER`, `RECORD_NOT_IN_DECISION_STATE`) or the binding or recomputation mismatch.                                                      |
| C17 | Separation: runtime files contain no eligibility or count field; the verified file contains no runtime-only field; `V` is absent; the bundle reproduces byte for byte on re-verification.                                                                                                                                                                                                                               |
| C18 | Option A parity: with `composition` absent, bundles are byte-identical to the accepted run's, and the accepted run test file passes unchanged. A throwing hook gives `COMPOSITION_HOOK_FAILED`.                                                                                                                                                                                                                         |
| C19 | Static checks: no AMM v4 import, no `fetch` or WebSocket outside the injected ones, no configuration or environment read, no `data/` path outside `projectRoot`.                                                                                                                                                                                                                                                        |
| C20 | Every non-certification stays literal `false` in every outcome. Only `paperOnlyFlowEligible` may be `true`. No entry, order, position or wallet field exists.                                                                                                                                                                                                                                                           |

Mutations follow the established practice: each one is counted only when its intended test fails.

## 11. Decisions for review

1. **K1 Architecture.** Proposed: option A, the additive default-absent `composition` option on `runCpmmPoolObservation`, with byte-identical behaviour when it is absent (§8). The alternative is option B, a new module that ports the run lifecycle.
2. **K2 Profile.** Proposed: `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1`, the extended profile with a 365,000 ms lifetime and 22 tracked signatures (§5.3). The alternative also shortens the observation to 150,000 ms (lifetime 215,000 ms). The existing profiles are not edited.
3. **K3 Margins.** Proposed: `warmUpMarginMs = 5,000` (block-time granularity and confirmed-commitment lag) and `postDecisionMarginMs = 10,000`, so the epoch is provably open at the latest possible `D`. Both are fixed constants.
4. **K4 Readiness.** Proposed: ready when no ledger record of the epoch is `PENDING`, polled every 100 ms through the injected timers, bounded by the freshness deadline. Nothing reads owner internals.
5. **K5 Bootstrap failure.** Proposed: stop before the observation, because no decision would be possible and the observation would only spend transaction requests. The alternative observes anyway, for transport evidence only.
6. **K6 Decision-state durability.** Proposed: the snapshot is held in memory and written only in the result bundle, after shutdown, as every write is today. A crash after `D` leaves no result and is not recovered or rerun. The alternative is a write-once file at `D`, which adds a write during the observation and proves nothing more about timing.

## 12. Assumptions and uncertainties

These are added to the inherited slice 3 and paper-flow lists:

- `D` is the host's own guarded session clock. The consistency checks detect a disagreement with the sealed evidence, never a modified host that fabricates a consistent record.
- Warm-up compares a host time with an on-chain block time (slice 3 D4). The margin reduces refusals; it does not establish a clock relation.
- Readiness sees ledger records only. A notification still queued in the owner at `D` has no record, and surfaces as `HISTORY_ONLY` (a refusal, never a hidden gap).
- Feasibility is limited to low-activity windows (§5.1). This is a property of the shared paced lane and the 15,000 ms freshness rule, not something to tune away here.
- Everything remains provider-relative: one RPC provider's index and stream, with no completeness of any kind.
