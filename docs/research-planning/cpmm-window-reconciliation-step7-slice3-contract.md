# CPMM Bounded Window Reconciliation: Step 7 Slice 3 Implementation Contract

**Status**: Independent review accepted the architecture and the D1–D8 defaults (§14) for this isolated, unwired evaluator, and added two requirements: transaction-result availability at the decision time (§6 item 8) and two explicit comparison rules (§4). **The implementation is accepted** after independent review through `1fac3697ff2ce0e1e0ac08416174714d57afda80` (§15; the reviewer independently passed all 23 reconciliation tests, reran the original reproductions and the genuine control, and confirmed `PIN_OK`). It authorizes no request, operator command, operator packet, credential load or live run. All qualification and admission flags remain literal `false`, and CPMM stays excluded from admission (`DexScreenerSingleCandidateMarketParser.ts` still rejects `"CPMM"`).

It builds on accepted work only:

- slice 1, the witnessed history collector and analyzer (`CpmmWitnessedHistory.ts`), accepted at `e96966d2429fc5f19bf2f9a9c19d3ccb7d6c9807` ([slice 1 contract](cpmm-witnessed-history-step7-contract.md));
- slice 2, the history bundle verifier (stage A, accepted through `3edb5d93e88a118c077cae57492103244b00e45b`) and observation evidence schema 4 with history linkage (stage B, accepted through `2b1ee9030464e2cd16cda218057b00392d35787d`) ([slice 2 contract](cpmm-history-evidence-step7-slice2-contract.md));
- the CPMM resolution accounting ledger (`CpmmResolutionAccountingLedger.ts`, assessment §8.38.17 item 13), whose rules are restated here and never changed;
- the reconciliation design in assessment §8.38.31 §6 and §9.

## 0. Scope

**In this slice** (isolated and unwired):

- One new module, `backend/src/scripts/cpmm-window-reconciliation.ts`, with two layers:
  1. a **read-only loader**, `loadCpmmWindowReconciliationEvidence(input)`, which runs the accepted verifiers unchanged and reads the few sealed documents the comparison needs, each bound by digest to what those verifiers checked (§2.2);
  2. a **pure evaluator**, `evaluateCpmmWindowReconciliation(loaded, options)`: no file, clock, network, timer or environment access.
- Its synthetic test file, the test's addition by name to `scripts/vitest.cpmm-scripts.config.ts`, and exact runner-pin additions in a separate commit (§12).

**Not in this slice** (§13): wiring into a run, CLI, operator script or packet; any new request or transaction retrieval; resource or budget allocation; security, LP or Stage 4 checks; paper-trading integration; any change to an accepted component; and any review of the pending CPMM policies (§7).

**What the evaluator answers**: for one exact pool, one epoch and one bounded window, does the observation's CPMM accounting agree, signature for signature, with the witnessed provider history covering that window? At best the answer is a **provider-relative accounting agreement**. It is never cryptographic or production completeness, never notification completeness, never a quiet or active window qualification, and never admission.

## 1. Accepted components used, and how

| Component                                                                                 | Used for                                                                                                                                                                                                                                                                             | Not used / not changed                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `verifyCpmmObservationEvidence` (schema 4)                                                | Observation integrity, retention, acquisition binding, rederivation (collector replay, ledger structure, transaction analysis) and `historyLinkage`, all computed afresh by the verifier.                                                                                            | Called unchanged with explicitly supplied options. Its result is consumed, never recomputed.                                                                                                                                                                                                                 |
| `verifyCpmmHistoryEvidence` (stage A)                                                     | The enumeration bundle's usability, reanalysis, dependencies and its own window evaluation of the window in §3 (`windows: [W]`).                                                                                                                                                     | Called unchanged; no helper is added to its module.                                                                                                                                                                                                                                                          |
| `CpmmWitnessedHistory.ts`                                                                 | Types, and `evaluateCpmmHistoryWindow` (R6–R9) over the loaded evidence.                                                                                                                                                                                                             | No collector is constructed and nothing is dispatched.                                                                                                                                                                                                                                                       |
| `CpmmResolutionAccountingLedger.ts`                                                       | Types and its placement, lateness and epoch-wide gap rules, restated in §4 and §5 and applied to the sealed records.                                                                                                                                                                 | No ledger is constructed, re-executed or summarized offline. A test cross-checks the evaluator's placement against the real `summarize` of the same genuine run (§11, W18).                                                                                                                                  |
| `RollingTradeFlowTracker` interface                                                       | Nothing at evaluation time: tracker state is not sealed. The only tracker-facing evidence is the ledger's recorded ingestion accounting, which stays "the runtime's report, never proven".                                                                                           | `evaluateWindow()`, `getRecordedGaps()` and `getLastObservationTimestampMs()` are never called. Their read-only use belongs to later runtime wiring (§13), and no flow counts are produced here.                                                                                                             |
| `ExactPoolWindowReconciliationEvaluator.ts` (AMM v4; inspected for its established rules) | Rules carried over in spirit: resolution evidence mandatory for every in-window signature; failure never overwritten by success; causality before freshness; literal `false` flags. Its default assumptions and uncertainties arrive only inside the verified history evidence (§8). | **Not imported or called.** Its `TrackedRaydiumPoolContext` and `validateTrackedPoolContext` pool validation, resolution bridge, budget projection and PAPER quiet- and active-window policies are not reused. A static test refuses any `RaydiumAmmV4*` or `ExactPoolWindowReconciliationEvaluator` import. |

## 2. Inputs and provenance

### 2.1 Provenance classes

- **Verified**: computed afresh by an accepted verifier from sealed bytes in this evaluation, or read from a sealed document whose bytes hash to an entry of a manifest that verifier checked (§2.2). Verified means consistent with what was recorded and reproduced offline. It is never on-chain truth or index completeness.
- **Verified structurally**: checked by the observation verifier for internal consistency only. The ledger is never re-executed, and ingestion is never replayed.
- **Supplied assertion**: given by the caller, checked for shape only, and named as supplied in the result.
- **Provider-relative assumption**: never established; listed verbatim (§10).

### 2.2 Loader input and what it reads

`loadCpmmWindowReconciliationEvidence({ observationDir, acquisitionDir, historyDirs: { bootstrap?, enumeration }, analysisSecrets })`. Every value is supplied explicitly and read through own data properties. Nothing comes from configuration or the environment.

1. `verifyCpmmObservationEvidence(observationDir, { acquisitionDir, historyDirs, analysisSecrets })`, unchanged.
2. Observation documents: the loader reads the manifest bytes once, and their SHA-256 must equal the verification's `manifestSha256`. It then reads `run-plan.json`, `collector.json`, `ledger.json` and `session-ledger.json`; each file's SHA-256 must equal its manifest entry.
3. Enumeration documents: the loader reads `history-manifest.json`, whose SHA-256 must equal the enumeration role's `linkedManifestSha256` and `manifestSha256` in `historyLinkage`. It then reads `operation.json` and `history-plan.json` (for the acquisition-derived binding), and each file's SHA-256 must equal its manifest entry. Nothing is read from a bundle whose manifest is not the linked one.
4. Computes `W` from the loaded cutoff (§3), then calls `verifyCpmmHistoryEvidence(enumerationDir, { acquisitionDir, bootstrapDir, windows: [W] })` unchanged. That verification's `manifestSha256` must equal the linked digest.

Reads are bounded, confined and link-refusing, using the accepted verifiers' own limits (`CPMM_EVIDENCE_VERIFIER_LIMITS`, `CPMM_HISTORY_EVIDENCE_LIMITS`). The bounded-read helpers are ported with a provenance note, as stage A ported them from the observation sealer.

Any observation digest disagreement is `EVIDENCE_CHANGED_AFTER_VERIFICATION`, an enumeration digest disagreement (at the read or in stage A's own verification) is `HISTORY_DIGEST_MISMATCH`, and an unreadable enumeration document is `HISTORY_EVIDENCE_UNAVAILABLE`; the documents involved are not used. Two default-off test seams (`afterObservationVerification`, `afterHistoryRead`) let tests change a bundle between these steps; nothing else calls them. Digest equality makes every loaded document byte-identical to what the verifier checked. A change between the reads is therefore detected, never prevented. The loader writes nothing, creates nothing and reads nothing outside the supplied directories.

### 2.3 Inputs to the evaluator

| Input                                                                                                        | Source                               | Provenance                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Observation integrity, retention, acquisition binding, rederivation, `historyLinkage`                        | §2.2 step 1                          | Verified                                                                                                                                                                                                                                                                                                                                    |
| Pool binding and epoch                                                                                       | `run-plan.json` (`binding`, `epoch`) | Verified (integrity); the binding is acquisition-bound only when `poolContextProvenance` is `ACQUIRED_BOUND`                                                                                                                                                                                                                                |
| Collector epoch report (`subscription`, `acknowledgedAtMs`, `closedAtMs`, `state`, `collectionClean`)        | `collector.json`                     | Verified by replay only when `rederivation.components.collector.status` is `REPRODUCED` with `epochReportCompared: true`; otherwise not usable                                                                                                                                                                                              |
| Accounting records, epochs and counters                                                                      | `ledger.json`                        | Verified structurally (`STRUCTURALLY_CONSISTENT`). A record's `verifiedSlot` and `verifiedBlockTimeSec` count as corroborated only with `coverage.eventMetadata: true` and transaction analysis `REPRODUCED`. Dispositions, ingestion counts and tracker acceptance remain the runtime's report.                                            |
| History evidence (`records` with class, slot, block time and `err`; `cutoff` with `retrievedAtMs`; `anchor`) | `operation.json` `evidence`          | Verified only when the enumeration verification is `usable` with reanalysis `REPRODUCED`. Stage A then compared the recorded evidence with its reproduction on every analysis key, including `records`, `cutoff` and `anchor` (`EVIDENCE_KEYS`). Otherwise not usable.                                                                      |
| History decision time (`decidedAtMs`)                                                                        | `operation.json`                     | Verified against stage A's timing rules                                                                                                                                                                                                                                                                                                     |
| Window evaluation of `W`                                                                                     | §2.2 step 4                          | Verified by stage A over its reproduced evidence                                                                                                                                                                                                                                                                                            |
| Transaction completion times                                                                                 | `session-ledger.json` `window`       | Verified only through a binding: the observation verifier's transaction rederivation pairs an exchange `seq` with its `signature` (`comparison: MATCHED`), and the session-ledger window entry with that `seq` must be the observation's `CPMM_GET_TRANSACTION` request for that signature. An unbound timestamp is never used (§6 item 8). |
| `decisionTimeMs`                                                                                             | `options` of the evaluator           | **Supplied assertion** (host milliseconds). The evaluator reads no clock.                                                                                                                                                                                                                                                                   |
| `analysisSecrets`                                                                                            | loader input                         | Supplied explicitly and passed only to the observation verifier, which already requires them for transaction analysis. Synthetic values in tests. Never logged, retained or returned.                                                                                                                                                       |

**Loader provenance mark.** The loader registers its frozen result in a module-private `WeakSet`. Given anything else, the evaluator still evaluates every rule, but always adds the blocking code `INPUT_PROVENANCE_UNVERIFIED`. Synthetic in-memory inputs can therefore exercise each rule, but only genuine verified bundles can ever reach a non-blocked status.

**LINKED alone establishes nothing beyond linkage.** `LINKED` says only that the bundles are consistent with one session. It never makes the history usable (stage A usability is checked separately), never shows complete coverage (the window evaluation does that), and never establishes session identity (`sessionIdentityEstablished` stays literal `false` and is copied to the result).

## 3. One exact pool, epoch and bounded window

- **Pool**: the observation plan's `binding` (`poolAddress`, `candidateMint`). It must be acquisition-bound (`poolContextProvenance` and `acquisitionProvenance` both `ACQUIRED_BOUND`, `acquisitionBinding.status` `REPRODUCED`). It must equal the enumeration's acquisition-derived binding: linkage's `CONTRADICTED:BINDING` covers that, and the evaluator checks it again from the loaded documents (`POOL_BINDING_MISMATCH`). An AMM v4-shaped context is never accepted.
- **Epoch**: the plan's `epoch`. The collector epoch report and the window use that epoch. Ledger records of any other epoch are other-epoch evidence (§5). If the ledger retains an epoch other than the plan's, the result is `LEDGER_EPOCHS_UNEXPECTED`.
- **Window** (on-chain milliseconds, start inclusive, end exclusive, matching `CpmmAccountingWindow`). It is derived from the verified cutoff, never supplied: `W.endMs = cutoff.blockTimeSec × 1000` and `W.startMs = W.endMs − 60,000`. The 60,000 ms length is the established exact-pool window, and ending exactly at the cutoff block time satisfies R6's end rule with equality. If the cutoff is unavailable, no window exists and the comparison is `NOT_EVALUATED` (policy decision D1, §14).
- **Coverage**: `evaluateCpmmHistoryWindow(evidence, W)` must be `COVERED`. Its signature list must equal stage A's own window result for `W` exactly, in the same order (`HISTORY_WINDOW_DISAGREEMENT` otherwise). `WINDOW_NOT_COVERED` and `WINDOW_INVALID` block as `HISTORY_WINDOW_NOT_COVERED` and `HISTORY_WINDOW_INVALID`, and `AMBIGUOUS_TIMESTAMP`, `TIME_ORDER_CONTRADICTION` and `EVIDENCE_NOT_USABLE` as `HISTORY_WINDOW_<status>`.

## 4. The comparison

Notation: `H` is the covered history signature set for `W`. `R` is the set of all history records in the loaded evidence, of any class. `L` is the set of ledger first records of the plan's epoch placed in `W`.

**Known values only.** A null verified slot or block time is an unknown position (`POSITION_UNKNOWN`), never a conflict with a known history value. Only known values are compared, and two known values that differ are a contradiction.

**Placement** restates the ledger's `summarize` rule with the verified cutoff (`S_c`, `T_c × 1000`):

- `UNKNOWN` when `verifiedSlot` or `verifiedBlockTimeSec` is null;
- `AFTER_CUTOFF` when `verifiedSlot > S_c` or the verified time is after `T_c × 1000`;
- `IN` when `W.startMs ≤ verifiedBlockTimeSec × 1000 < W.endMs`;
- `OUT` otherwise.

Notified values never place a record.

**Per signature** (each check runs independently; one finding never hides another):

| Case                                                                                                                                                                                                     | Outcome                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `s ∈ H`, no ledger first record for `s` in any epoch                                                                                                                                                     | `HISTORY_ONLY` (blocks)                                                                     |
| `s ∈ H`, its first record belongs to another epoch                                                                                                                                                       | `CROSS_EPOCH_EVIDENCE` (blocks)                                                             |
| `s ∈ H`, record of this epoch with placement `UNKNOWN`                                                                                                                                                   | `POSITION_UNKNOWN` (blocks)                                                                 |
| `s ∈ H` or `s ∈ L`: known verified slot ≠ the history record's slot                                                                                                                                      | `METADATA_CONFLICT_SLOT` (blocks)                                                           |
| `s ∈ H` or `s ∈ L`: known verified block time ≠ the history record's block time                                                                                                                          | `METADATA_CONFLICT_BLOCK_TIME` (blocks)                                                     |
| Any first record of the selected epoch with `metadataConflict: true`, whatever its placement (`OUT` and `AFTER_CUTOFF` included)                                                                         | `METADATA_CONFLICT_LEDGER` (blocks)                                                         |
| `s ∈ L`, `s ∉ R`                                                                                                                                                                                         | `NOTIFIED_NOT_IN_HISTORY` (always blocks: provider-index evidence contradicting the stream) |
| `s ∈ L`, `s ∈ R` but `s ∉ H`                                                                                                                                                                             | The slot and time conflicts above, plus `NOTIFIED_NOT_IN_HISTORY`                           |
| Disposition `PENDING`, `UNRESOLVED` or `INGESTION_INCOMPLETE`                                                                                                                                            | `UNRESOLVED_RECORD` (blocks), with the disposition and `blockingClass` listed               |
| Disposition `POLICY_PENDING`, `NO_TARGET_SWAP_POLICY_UNREVIEWED`                                                                                                                                         | `POLICY_PENDING_NO_TARGET_SWAP` (blocks; §7)                                                |
| Disposition `POLICY_PENDING`, `FAILED_TRANSACTION_POLICY_UNREVIEWED`, or a history record in `H` with non-null `err` (whatever its primary class: history-only, another epoch's record, or this epoch's) | `POLICY_PENDING_FAILED_TRANSACTION` (blocks; §7)                                            |
| History `err` non-null and disposition `INGESTED`, whatever the record's epoch                                                                                                                           | `METADATA_CONFLICT_FAILURE_STATUS` (blocks)                                                 |
| `INGESTED`, same epoch, placement `IN`, slot and time equal, no conflict, history `err` null                                                                                                             | `MATCHED`                                                                                   |

**When the comparison runs.** It runs whenever the window is covered and agreed and the sealed accounting records are readable. An inconsistent ledger structure blocks on its own (`OBSERVATION_LEDGER_NOT_CONSISTENT`) but does not stop the comparison, so no other applicable blocker is hidden.

**Secondary blockers are independent of the primary class.** History-policy blockers (a non-null `err`) are evaluated for every signature in `H` before any classification exit, so a failed record that is history-only or of another epoch's ledger record still blocks as `POLICY_PENDING_FAILED_TRANSACTION`. Its primary list does not change.

**Comparison sets.** Every signature in `H ∪ L` appears in exactly one primary list. Where several cases apply, the first in this order wins: `crossEpoch`, `historyOnly`, `notifiedNotInHistory`, `positionUnknown`, `unresolved`, `policyPending`, `conflicted`, `completionUnavailable`, `completionAfterDecision`, `matched`. Every blocking code that applies is still reported. Conflicts are also listed separately with their kind, and a conflicting signature is never in `matched`. Each list is sorted and bounded by its source: `H` holds at most 60 records (3 pages of 20), and `L` at most the ledger's retained records.

**Epoch-wide metadata conflicts.** As the accepted `summarize` does, a conflicted first record of the selected epoch blocks every window of the epoch, even when it is placed `OUT` or `AFTER_CUTOFF`. A conflicted first record of another epoch blocks when a retained duplicate of it was received in the selected epoch, or when its dropped duplicate details hide whether one was.

**Unknown positions anywhere in the epoch.** As in the ledger, a first record of this epoch with placement `UNKNOWN` is counted in every window of the epoch, so it blocks even when its signature is not in `H` (`POSITION_UNKNOWN`).

## 5. Gaps, lateness and other-epoch evidence

- **Receipt frontier** = `decisionTimeMs`: evidence received after the decision was not available to it (policy decision D5).
- **Late records**:
  - `LATE_RECORD` (blocks) for a first record of this epoch placed `IN` or `UNKNOWN` with `hostReceivedAtMs > decisionTimeMs`.
  - Also for a duplicate occurrence of a placed record received in this epoch after the frontier.
  - Lateness is a distinct-signature count, as in the ledger.
- **Lateness not decidable**: when a placed record has `duplicateDetailsDropped > 0`, the receipts of the dropped occurrences are unknown, so it is `LATE_RECORD_UNKNOWN` (blocks; the sealed ledger keeps only the retained details, not the in-memory aggregates).
- **Cross-epoch duplicates**: a duplicate received in this epoch of a first record from another epoch, where that record is placed `IN` or `UNKNOWN`, blocks (`CROSS_EPOCH_DUPLICATE`) unless the record is `INGESTED`, placed `IN` and conflict-free. That exception is the ledger's own `referencedIngested` rule: visible and non-blocking, but never counted as matched. Records placed `OUT` or `AFTER_CUTOFF` are skipped, as in the ledger. Which epochs received duplicates comes from the retained duplicate details; when details were dropped for such a record, it is `LATE_RECORD_UNKNOWN` as above.
- **Ledger-wide accounting gaps** (each blocks as `LEDGER_ACCOUNTING_GAP_<CODE>`, the ledger's own epoch-wide gap set):
  - any of the epoch's `invalid` codes non-zero;
  - `capacityRefused` non-zero;
  - `unattributedOccurrences`, `recordCapacityRefused`, `epochCapacityRefused` or `openEpochRefused` non-zero;
  - `saturated`.
- **Collection gaps**: the collector epoch report must be usable (§2.3), with `subscription: "ACKNOWLEDGED"` and `collectionClean: true` (`COLLECTION_NOT_CLEAN`, `SUBSCRIPTION_NOT_ACKNOWLEDGED`).
- **Observation timing**:
  - `acknowledgedAtMs ≤ W.startMs`, otherwise `WARM_UP`. This compares a host time with an on-chain time, as the AMM evaluator's warm-up rule does (policy decision D4).
  - The epoch must still have been open at the decision: `closedAtMs` null with state `OPEN`, or `closedAtMs ≥ decisionTimeMs`. Otherwise it is `OBSERVATION_ENDED_BEFORE_DECISION`.
  - A `CLOSED` epoch with an unknown close instant is `OBSERVATION_TIMING_UNAVAILABLE`.
- **Retention**: observation retention must be `COMPLETE` (`OBSERVATION_RETENTION_INCOMPLETE`). Recorder retention loss can hide notifications and exchanges, so it blocks.

## 6. Freshness and timing

The reviewed CPMM rule (assessment §8.38.31 §3 B9 and §9): **decision age ≤ 15,000 ms from cutoff retrieval**. The cutoff retrieval time is `evidence.cutoff.retrievedAtMs`: the `getBlockTime` exchange's `completedAtMs`. Slice 1 sets it, and stage A reproduces it (`RECORDED_CUTOFF_TIME`). The 15,000 ms limit is the AMM evaluator's existing default, fixed here as `CPMM_RECONCILIATION_MAX_DECISION_AGE_MS = 15_000`; it is not configurable.

The checks run in this order, and every failure is reported:

1. `decisionTimeMs` must be a positive safe integer; otherwise `INVALID_INPUT` with `DECISION_TIME_INVALID`.
2. `cutoff.retrievedAtMs` and the history `decidedAtMs` must be present and safe integers. A missing or invalid one is `TIMING_UNAVAILABLE_CUTOFF_RETRIEVAL` or `TIMING_UNAVAILABLE_HISTORY_DECISION`, and the checks that need it are reported `NOT_EVALUATED`, never assumed.
3. **Causality**:
   - `decisionTimeMs < cutoff.retrievedAtMs` is `FUTURE_DATED_EVIDENCE_CUTOFF_RETRIEVAL`;
   - `decisionTimeMs < decidedAtMs` is `FUTURE_DATED_EVIDENCE_HISTORY_DECISION` (the history was not yet decided).
4. **Freshness**: `decisionAgeMs = decisionTimeMs − cutoff.retrievedAtMs`. Exactly 15,000 ms is accepted, and 15,001 ms is `STALE_DATA`. Nothing is re-stamped, extended or advanced.
5. **Contradictory timing**: a cutoff block time after its own retrieval (`T_c × 1000 > cutoff.retrievedAtMs`) is `TIMING_CONTRADICTED_CUTOFF_AFTER_RETRIEVAL`, and blocks (policy decision D3).
6. **Epoch start**: `decisionTimeMs` before the epoch's `observationStartMs` is `FRONTIER_BEFORE_EPOCH_START`, the ledger's own refusal of such a frontier.
7. **Information only**: `onChainCutoffAgeMs = decisionTimeMs − T_c × 1000` is reported, but not applied (policy decision D2).
8. **Transaction-result availability**. Receiving a notification before the decision does not show that its resolution evidence was available then: the `getTransaction` response can complete afterwards. For every transaction result used to support a match (each signature that would otherwise be `MATCHED`):
   - its completion time is taken only from the bound session-ledger entry (§2.3): exactly one rederived exchange for the signature with `comparison: MATCHED`, and exactly one window entry with that `seq`, purpose `CPMM_GET_TRANSACTION`, `requestedIdentity` equal to the signature, and a safe-integer `completedAtMs` at or after its `dispatchedAtMs`;
   - an unavailable or invalid bound completion (no analysis, no or several bound exchanges, no or several entries, a mismatched entry, or a null or invalid time) is `TIMING_UNAVAILABLE_TRANSACTION_COMPLETION`;
   - completion after `decisionTimeMs` is `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION`;
   - completion exactly at `decisionTimeMs` is accepted.

   A signature failing either check is listed in `comparison.completionUnavailable` or `comparison.completionAfterDecision` and is never `MATCHED`.

   **Limitation**: HTTP completion does not show that the tracker had ingested the events by that instant. Ingestion acceptance stays the recorded runtime claim, and snapshots taken at the decision boundary belong to later runtime wiring (§13).

Host times come from the session clock that recorded them, and on-chain times from block times. The result keeps the two apart, labelled `timeBasis: "HOST"` or `"ON_CHAIN"`.

## 7. Policies that stay pending

No CPMM no-target, failed-transaction, quiet-window or active-window policy has been reviewed (assessment §8.38.31 §9; ledger `CpmmPolicyPending`). The evaluator therefore approves none of them:

- **No-target swap**, and **failed transaction** (including any history record in `H` with a non-null `err`): each blocks as `POLICY_PENDING_*`. History `err` is never compared with a resolved `meta.err` here, because no CPMM failed-transaction validator exists.
- **Quiet window** (`H` and `L` both empty, nothing else blocking): `QUIET_WINDOW_POLICY_PENDING`, never reconciled. `quietWindowEstablished` stays `false`.
- **Active window** (every signature in a non-empty `H` matched, nothing blocking): `RECONCILED_ACTIVE_WINDOW_POLICY_PENDING`. This is an accounting agreement only. The result carries `policy.activeWindow: "UNREVIEWED"` and `activeWindowEstablished: false`, produces no buy or sell counts, and nothing downstream may treat it as flow sufficiency or qualification.

The AMM v4 PAPER quiet- and active-window opt-ins and the AMM failed-transaction policy (`PAPER_FAILED_TRANSACTION_POLICY`) are AMM-specific and are not reused.

## 8. Result

`evaluateCpmmWindowReconciliation` returns a deep-frozen object:

- `status`, with fixed precedence `INVALID_INPUT` > `BLOCKED` > `QUIET_WINDOW_POLICY_PENDING` > `RECONCILED_ACTIVE_WINDOW_POLICY_PENDING`.
- `blocking`: the sorted set of fixed codes (§5, §6, the table below). Codes carry no signature, path or provider text; signatures appear only in `comparison`.
- `stages`: `{ observation, linkage, history, window, timing, comparison }`, each `EVALUATED` or `NOT_EVALUATED` with a fixed reason. A stage that lacks its data is reported as not evaluated, never as passing.
- `pool`, `epoch`, and `window` (`{ startMs, endMs, timeBasis: "ON_CHAIN", cutoffSlot, cutoffBlockTimeMs }`).
- `timing`: `decisionTimeMs` (marked supplied), `cutoffRetrievedAtMs`, `historyDecidedAtMs`, `decisionAgeMs`, `maxDecisionAgeMs: 15000`, `onChainCutoffAgeMs`, `acknowledgedAtMs` and `closedAtMs`.
- `comparison`: the §4 lists and `conflicts`.
- `linkage`: the enumeration and bootstrap role statuses, `ledgerAnchor`, `otherExchangeCounts`, and `sessionIdentityEstablished: false`, all copied.
- `provenance`: one entry per §2.3 input with its class.
- `policy`: `{ noTargetSwap, failedTransaction, quietWindow, activeWindow }`, each `"UNREVIEWED"`.
- `providerAssumptions`: the verified history evidence's own list verbatim (the AMM evaluator's `DEFAULT_PROVIDER_INDEX_ASSUMPTIONS` followed by `CPMM_HISTORY_PROVIDER_ASSUMPTIONS`, as slice 1 builds it and stage A reproduces it), plus the §10 additions. The AMM evaluator module itself is not imported.
- `unresolvedUncertainties`: the verified history evidence's list verbatim (`DEFAULT_UNRESOLVED_UNCERTAINTIES`), plus the §10 additions.
- `nonCertifications`, each literal `false` in every outcome: `isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`, `notificationCompletenessEstablished`, `quietWindowEstablished`, `activeWindowEstablished`, `flowCountsProduced`, `sessionIdentityEstablished`, `qualificationEligible`, `admissionEligible` and `replayableCaptureEstablished`.

**Fixed blocking codes** (every one blocks):

| Group       | Codes                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input       | `INPUT_PROVENANCE_UNVERIFIED`, `EVIDENCE_CHANGED_AFTER_VERIFICATION`; `INVALID_INPUT` causes: `DECISION_TIME_INVALID`, `OPTIONS_INVALID`; defensive only, never expected: `COMPARISON_NOT_EVALUATED`, `COMPARISON_INCOMPLETE`                                                                                                                                                                                                           |
| Observation | `OBSERVATION_INTEGRITY_FAILED`, `OBSERVATION_NOT_SCHEMA_4`, `OBSERVATION_RETENTION_INCOMPLETE`, `OBSERVATION_ACQUISITION_NOT_BOUND`, `OBSERVATION_COLLECTOR_NOT_REPRODUCED`, `OBSERVATION_LEDGER_NOT_CONSISTENT`, `OBSERVATION_LEDGER_METADATA_NOT_CORROBORATED`                                                                                                                                                                        |
| Linkage     | `LINK_ENUMERATION_MISSING`, or `LINK_ENUMERATION_<STATUS>` for any status but `LINKED` (`NO_OVERLAP` included); `LINK_BOOTSTRAP_MISSING` or `LINK_BOOTSTRAP_<STATUS>` for a `BOOTSTRAP_PAGE` anchor whose bootstrap role is absent or neither `LINKED` nor `NO_OVERLAP` (D7); `LINK_LEDGER_ANCHOR_CONTRADICTED` or `LINK_LEDGER_ANCHOR_UNAVAILABLE` for a `LEDGER_RECORD` anchor; `LINK_COUNT_DISAGREES`, `LINK_COUNT_UNAVAILABLE` (D8) |
| History     | `HISTORY_NOT_USABLE`, `HISTORY_DIGEST_MISMATCH`, `HISTORY_EVIDENCE_UNAVAILABLE`, `HISTORY_WINDOW_NOT_COVERED`, `HISTORY_WINDOW_INVALID`, `HISTORY_WINDOW_<STATUS>`, `HISTORY_WINDOW_DISAGREEMENT`                                                                                                                                                                                                                                       |
| Pool, epoch | `POOL_BINDING_MISMATCH`, `EPOCH_MISMATCH` (no plan epoch, or a collector epoch report of another epoch), `LEDGER_EPOCHS_UNEXPECTED`, `CROSS_EPOCH_EVIDENCE`, `CROSS_EPOCH_DUPLICATE`; and `LEDGER_ACCOUNTING_GAP_EPOCH_NOT_RETAINED` when the ledger retains no accounting for the plan's epoch                                                                                                                                         |
| Comparison  | `HISTORY_ONLY`, `NOTIFIED_NOT_IN_HISTORY`, `UNRESOLVED_RECORD`, `POSITION_UNKNOWN`, `LATE_RECORD`, `LATE_RECORD_UNKNOWN`, `METADATA_CONFLICT_SLOT`, `METADATA_CONFLICT_BLOCK_TIME`, `METADATA_CONFLICT_LEDGER`, `METADATA_CONFLICT_FAILURE_STATUS`, `POLICY_PENDING_NO_TARGET_SWAP`, `POLICY_PENDING_FAILED_TRANSACTION`, `LEDGER_ACCOUNTING_GAP_<CODE>`                                                                                |
| Collection  | `COLLECTION_NOT_CLEAN`, `SUBSCRIPTION_NOT_ACKNOWLEDGED`, `WARM_UP`, `OBSERVATION_ENDED_BEFORE_DECISION`, `OBSERVATION_TIMING_UNAVAILABLE`                                                                                                                                                                                                                                                                                               |
| Timing      | `TIMING_UNAVAILABLE_CUTOFF_RETRIEVAL`, `TIMING_UNAVAILABLE_HISTORY_DECISION`, `FUTURE_DATED_EVIDENCE_CUTOFF_RETRIEVAL`, `FUTURE_DATED_EVIDENCE_HISTORY_DECISION`, `STALE_DATA`, `TIMING_CONTRADICTED_CUTOFF_AFTER_RETRIEVAL`, `FRONTIER_BEFORE_EPOCH_START`, `TIMING_UNAVAILABLE_TRANSACTION_COMPLETION`, `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION`                                                                                |

`<STATUS>` and `<CODE>` take values only from the accepted modules' own closed enumerations, so every code is drawn from a fixed, finite set.

## 9. Read-only behaviour and bounds

- **Loader**: reads only the supplied directories and the dependency directories it passes to the accepted verifiers. It writes, creates and renames nothing, and starts no timer, socket or process. It holds no credential beyond the explicit `analysisSecrets` it passes through. It never throws: malformed input (a non-object, a getter, a proxy, revoked ones included, a relative path or a non-string secret) returns a frozen result with `loaderFindings: ["INPUT_INVALID"]`, before any verification or file read and without exception text.
- **Evaluator**: pure. It has no clock (the decision time is supplied), no I/O, no network, no timers, no environment or configuration reads, and never throws: any internal exception becomes `INVALID_INPUT` with `OPTIONS_INVALID`. Inputs are read through own data properties, copied, and never mutated or frozen.
- **No requests**: nothing is dispatched, resolved or retried. A `HISTORY_ONLY` signature stays blocking; resolving it would need a separately reviewed retrieval and allocation (§13).
- **Bounds**: the verifiers' limits bound every read. `H` holds at most 60 signatures, and `L` at most the ledger's retained records. The evaluator allocates nothing from an unvalidated length.
- **Importing is inert**: the module has no CLI and no default directory, and reads no environment.

## 10. Provider-relative assumptions and limitations

In addition to the default and CPMM history assumptions carried verbatim:

- The history window set is what the provider's address-signature index returned up to the cutoff. Index lag or omission of intermediate transactions stays undetectable, and a witnessed anchor proves only that the anchor appeared. A `RECONCILED_ACTIVE_WINDOW_POLICY_PENDING` result is provider-relative agreement between two provider-dependent sources: the stream and the index.
- `logsSubscribe` mentions and the address index may differ in coverage. Any difference blocks, and is never treated as a correction (§8.38.31 §5).
- Ledger records are verified structurally only. Dispositions, ingestion counts and tracker acceptance are the recorded runtime report. A bound HTTP completion time shows when the transaction response was available, not when the tracker ingested its events. The ledger is not re-executed, and no tracker state is sealed, so stream gaps visible only to the tracker are not evaluated.
- Linkage shows consistency with one session, never identity.
- Host and on-chain clocks are compared only where §5 and §6 say so, without a reviewed skew tolerance.
- History `err` is not checked against a resolved transaction error, and R8 null-time inference stays deferred (slice 1 §11 item 3).

## 11. Synthetic tests (offline guard, no `data/` input)

Genuine bundles come from composed runs of the accepted components over synthetic transports, scripted fetches and virtual clocks, as in the stage B tests. Pure-rule cases use synthetic in-memory inputs and therefore also carry `INPUT_PROVENANCE_UNVERIFIED`. Each test asserts exact `status`, `blocking` and `comparison` contents.

- **W01 Active, genuine**:
  - Inputs: the bootstrap precedes the window (`NO_OVERLAP`), the enumeration is `LINKED`, and every signature in `H` is `INGESTED` with equal slot and time.
  - Expected: `RECONCILED_ACTIVE_WINDOW_POLICY_PENDING`, every flag literal `false`, a frozen result and unchanged inputs.
- **W02 Quiet, genuine**: `H` and `L` empty; expected `QUIET_WINDOW_POLICY_PENDING`, never reconciled.
- **W03** `HISTORY_ONLY`: a history signature with no ledger record, and one whose record belongs to another epoch.
- **W04** `NOTIFIED_NOT_IN_HISTORY`: a ledger record placed in `W` that is absent from the history, and one present in the history at another class, with its conflicts.
- **W05** Slot, block time and ledger `metadataConflict` conflicts, each alone.
- **W06** Each unresolved disposition and blocking class; both `POLICY_PENDING` kinds; a history `err` with an `INGESTED` record.
- **W07** `POSITION_UNKNOWN` outside `H`; `LATE_RECORD` at the frontier (equal accepted, +1 late); `LATE_RECORD_UNKNOWN` with dropped details; a cross-epoch duplicate both blocking and in the `referencedIngested` exception.
- **W08** Each `LEDGER_ACCOUNTING_GAP_<CODE>`.
- **W09** Window statuses: the anchor time at `W.startMs`, plus ambiguous, time-order, not-usable and disagreeing cases.
- **W10 LINKED is not enough**: a linked history that is not usable; an enumeration with `NO_OVERLAP`; counts that disagree or are unavailable; a ledger anchor contradicted or unavailable; a missing bootstrap role.
- **W11** Observation gates: integrity, schema 3 (refused), retention, collector replay, ledger structure and metadata corroboration.
- **W12 Timing**:
  - age 15,000 ms accepted, 15,001 ms `STALE_DATA`;
  - a decision before the retrieval or before the history decision;
  - a missing or invalid decision time, cutoff retrieval time or history decision time;
  - a cutoff after its retrieval;
  - `WARM_UP` at `acknowledgedAtMs = W.startMs` (accepted) and +1;
  - an epoch closed before the decision, and a closed epoch with an unknown close time;
  - a decision before the epoch's observation start.
- **W13** Pool binding mismatch and an unexpected epoch.
- **W14 Loader**: a file changed between verification and the read (through a default-off, test-only hook), a history manifest that is not the linked digest, a link or special file, and an oversized file. Each case is refused with the fixed code and no partial use.
- **W15** Several blockers at once, all reported in fixed order; precedence across `INVALID_INPUT`, `BLOCKED` and the two policy-pending statuses.
- **W16 Purity**: no file, clock, network, timer or environment access during evaluation (spies and the offline guard); importing is inert; no `RaydiumAmmV4*` or AMM evaluator import (static check); the tracker is never touched.
- **W17** The non-certification flags are literal `false`, and the assumptions and uncertainties are carried verbatim, in every outcome.
- **W18 Placement parity**: on the genuine run, the evaluator's `L`, `positionUnknown` and late sets equal what the real in-memory ledger's `summarize` reports for the same window and frontier.
- **W19 Transaction completion (genuine bundles)**:
  - the notification received before the decision but its `getTransaction` completed after it: `FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION`;
  - completion exactly at the decision: accepted;
  - completion unavailable (no analysis binding): `TIMING_UNAVAILABLE_TRANSACTION_COMPLETION`.

  Pure cases cover each unbound or invalid entry.

- **W20 Comparison rules**: a null verified slot or time against a known history value is `POSITION_UNKNOWN` without a conflict; a conflicted record of the selected epoch placed `OUT` or `AFTER_CUTOFF` still blocks; a conflicted record of another epoch blocks only when referenced from the selected epoch.

Validation follows established practice:

- each regression shown failing before its fix, during implementation;
- targeted mutations, each run after its test exists;
- TypeScript, ESLint and Prettier;
- the guarded CPMM script suite and the affected suites;
- the real pin check;
- no project timeout changed.

## 12. Files, pin and CI

| File                                                                           | Change                                                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/scripts/cpmm-window-reconciliation.ts`                            | New: loader and pure evaluator                                                                                            |
| `backend/src/scripts/cpmm-window-reconciliation.test.ts`                       | New: W01–W18, with its own composed-run harness (D6)                                                                      |
| `scripts/vitest.cpmm-scripts.config.ts` and `scripts/verify-isolated.test.mjs` | The new test added by name to the guarded CPMM selection and to the isolated-selection assertion; nothing else            |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`                    | Separate commit: the two exact new paths added to `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusal tests |
| This contract, assessment §8.38.34 and runbook §21                             | Status only                                                                                                               |

- **Runner pin**: additions by exact path only. `REVIEWED_RUNNER_COMMIT` and every reviewed blob and tree modification stay unchanged. No accepted module (observation evidence, history evidence, witnessed history, ledger, collector, recorder, session, adapter, decoder, tracker, AMM evaluator) changes, so no other pin entry is touched. The real pin check (`--pin-only --pinned-commit <sha>`) must give `PIN_OK` on each commit.
- **CI**: isolated verification on `ubuntu-latest` and `windows-latest` runs the CPMM script selection, so the new test runs on both. The tests compose genuine runs, so they remove their own copies and fixtures as the stage B block does, keeping the suite's cleanup within its existing hook timeout without changing it.
- **This contract commit** is documentation only. No pin entry is affected, and the real pin check is run on it.

## 13. Separation from later work

Each of these needs its own contract, review and approval. None is implied by slice 3:

- **Runtime wiring**: calling the evaluator from `cpmm-pool-observation-run.ts` or any CLI, operator script or packet; decision-time use with live in-memory state; reading the tracker's recorded gaps and last observation time; sealing a reconciliation result (slice 3 writes nothing and adds no evidence schema).
- **Additional transaction retrievals**: resolving `HISTORY_ONLY` signatures through the ledger and adapter, more history pages, R8 inference.
- **Resource allocation**: any profile, budget, lane or limit change, and any live request allocation.
- **Security and LP checks**: CPMM LP and security evidence (Stage 4).
- **Paper-trading integration**: candidate-flow conversion, buy gate, flow counts, admission and the market parser's `"CPMM"` refusal.
- **Policies**: CPMM no-target, failed-transaction (with an `err` validator), quiet-window and active-window policies.

## 14. Policy decisions for review

These cannot be resolved from accepted requirements. Each has a proposed default, chosen to fail closed:

1. **D1 Window definition.** Proposed: one 60,000 ms window ending exactly at the verified cutoff block time, never supplied by the caller. The alternative is a caller-supplied window ending at or before the cutoff, which widens the inputs that are only supplied assertions.
2. **D2 On-chain age.** The reviewed CPMM rule measures decision age from cutoff retrieval. The AMM evaluator measures it from the on-chain cutoff time (assessment §8.10.6, the freshness ceiling). Proposed: apply only the reviewed CPMM rule, and report the on-chain age without applying it, because it mixes a host clock with block time. The alternative is to apply both.
3. **D3 Cutoff after its retrieval.** Proposed: block (`TIMING_CONTRADICTED_CUTOFF_AFTER_RETRIEVAL`), because there is no reviewed skew tolerance. This may block genuine runs if block times lead the host clock.
4. **D4 Warm-up across clocks.** Proposed: require the subscription acknowledgement at or before `W.startMs`, comparing host time with on-chain time as the AMM warm-up rule does. The alternative needs a reviewed clock-relation rule.
5. **D5 Receipt frontier.** Proposed: the frontier is the supplied decision time.
6. **D6 Test harness.** Proposed: the new test builds its own composed runs from the accepted components (a port of the stage B harness with a provenance note), leaving the accepted test file unchanged. The alternative is to extract a shared fixture module, which changes an accepted test file.
7. **D7 Bootstrap linkage.** Proposed: `NO_OVERLAP` is acceptable for the bootstrap role only, since its page normally precedes the observation window. The enumeration must be `LINKED`.
8. **D8 Count unavailability.** Proposed: an other-exchange count that is unavailable under recorder key overflow blocks (`LINK_COUNT_UNAVAILABLE`), never assumed to agree.

## 15. Implementation status (accepted)

The implementation of this revised contract is accepted through `1fac3697ff2ce0e1e0ac08416174714d57afda80` and integrated into `main`. It changes no accepted component, imports no AMM v4 evaluator or pool validation, calls no tracker, and wires, retrieves, allocates and approves nothing.

- **Module**: `backend/src/scripts/cpmm-window-reconciliation.ts` exports `loadCpmmWindowReconciliationEvidence(input, hooks?)`, `evaluateCpmmWindowReconciliation(loaded, { decisionTimeMs })` and the fixed constants (`CPMM_RECONCILIATION_WINDOW_MS`, `CPMM_RECONCILIATION_MAX_DECISION_AGE_MS`, the non-certifications and the §10 assumption and uncertainty additions). The loader's result is deep-frozen and registered for the provenance mark; the evaluator never throws.
- **Tests**: `backend/src/scripts/cpmm-window-reconciliation.test.ts`, W01–W20 (20 tests). The genuine passing and genuine blocking bundles come from composed runs of the accepted components (the stage B harness ported with a provenance note: a 90-second observation and a tracker clock that follows the virtual clock). Genuine scenarios: active (W01, W12, W16–W18), quiet (W02), history-only (W03), notified-not-in-history (W04), a `LEDGER_RECORD` anchor on the in-window swap (W09, not covered), schema 3 (W11), and a swap notified after the history decided whose `getTransaction` completed after its receipt (W19: completion after the decision blocks, completion exactly at the decision is accepted, and the same active run loaded without analysis credentials gives `TIMING_UNAVAILABLE_TRANSACTION_COMPLETION`). Every other rule is a pure case on a mutated copy of a genuine loaded result.
- **Placement parity** (W18): on the genuine run the evaluator's in-window, unknown-position and late sets equal what the real ledger's `summarize` reports for the same window and frontier, at the decision and at a frontier before the receipt.
- **Mutations**: 86 targeted mutations of the module, each run after its test existed and counted as caught only when its intended test failed. 84 were caught by the intended test, none by another test only, and none failed for infrastructure reasons. The two survivors are equivalent: dropping the explicit symbolic-link check (the final `lstat` already fails `isFile()` for a link) and dropping only one of the two size checks (the other still refuses the file); dropping both size checks is caught. One mutation (analysis availability unchecked) first survived because the `MATCHED` filter shadowed it; a W19 case with analysis `UNAVAILABLE` but a stale `MATCHED` exchange now makes it observable.
- **Selection**: the test is listed by name in `scripts/vitest.cpmm-scripts.config.ts` and in the isolated-selection assertion (`scripts/verify-isolated.test.mjs`). The two exact runner-pin additions and their near-miss refusals are a separate commit; `REVIEWED_RUNNER_COMMIT` and every reviewed blob entry are unchanged.
- **Review findings on `cc8929226603aa30b52f3fa9d8fb8abe45aa2b86`** (two issues, reproduced as failing regressions first, then fixed in `1fac3697ff2ce0e1e0ac08416174714d57afda80`; accepted):
  1. **Failed-transaction policy depended on the primary class.** A failed history-only record (genuine bundle) reported only `HISTORY_ONLY`, and a failed history record of another epoch's ledger record reported only `CROSS_EPOCH_EVIDENCE`. The history-policy check now runs before the classification exits (W21, W21b); the primary lists and their precedence are unchanged, and a failure-status contradiction with an `INGESTED` record is a conflict whatever its epoch.
  2. **The loader could throw on malformed input.** A revoked proxy as `analysisSecrets` threw from `Array.isArray`. Proxies are now refused before any operation that can throw on them, and input parsing never throws; malformed inputs return a frozen `INPUT_INVALID` result before any verification or file read (W22). Explicit secrets and the genuine controls are unchanged.
  - Tests: W21, W21b and W22 (each shown failing against `cc89292` first; the 20 existing tests passed there), and a W06 assertion that a failed record of this epoch stays policy-pending as its primary class. Nine further targeted mutations for the fixes: seven are caught by the intended test, among them the check moved back behind the history-only or cross-epoch exits, the failure-status conflict limited to this epoch, a failed history-only record reclassified, proxy arrays accepted, and `own()` reading proxies (a live proxy around valid input must be refused without touching a trap). The two survivors are equivalent layered defences: refusing proxies before `Array.isArray`, and the catch-all in input parsing, each prevent the throw on its own. The whole set (95) was rerun on the fixed module: 91 caught by the intended test, none by another test only, no infrastructure failures, and four equivalent survivors (these two and the two above).
- **Infrastructure note**: one of three full guarded runs hit the existing observation-evidence suite's 10-second `afterAll` cleanup hook with every test passing (316/316); the two reruns were clean. The same happened once in three runs after the review fixes (319/319 passing, two clean reruns). That suite is unchanged by slice 3, and no timeout was changed.
