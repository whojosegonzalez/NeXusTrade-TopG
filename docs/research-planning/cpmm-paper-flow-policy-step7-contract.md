# CPMM Paper-Only Active-Window Flow Policy: Step 7 Implementation Contract

**Status**: Independent review accepted the contract's direction and decided P1–P5 (§12), adding an unforgeable-provenance requirement for the helper's result (§4). **The implementation is accepted** after independent review through `9cd15fdb2c26965753dbd1821db087637c4dae8f` (§14; the reviewer independently passed all 15 policy tests, the 115 existing observation and reconciliation tests, additional provenance and counting checks, and confirmed `PIN_OK`). It authorizes no request, operator command, operator packet, credential load or live run. Every qualification, admission and completeness flag stays literal `false`, and CPMM stays excluded from admission (`DexScreenerSingleCandidateMarketParser.ts` still rejects `"CPMM"`).

It builds on accepted work only:

- the witnessed history collector (slice 1, accepted at `e96966d`);
- history evidence and observation schema 4 linkage (slice 2, accepted through `2b1ee90`);
- the bounded window reconciliation (slice 3, accepted through `1fac3697ff2ce0e1e0ac08416174714d57afda80`; [slice 3 contract](cpmm-window-reconciliation-step7-slice3-contract.md));
- the CPMM decoder, transaction source adapter and resolution accounting ledger (assessment §8.38.17).

## 0. Scope

**One policy, narrowly scoped.** It covers a nonempty CPMM reconciliation window where every history signature in the window matched a successfully resolved target-pool swap. For such a window, the policy may derive paper-only buy and sell counts from corroborated decoded swap events.

**Still pending and blocking**: quiet windows; no-target outcomes (`RESOLVED_NO_TARGET_SWAP`); failed transactions (`RECORDED_FAILED_TRANSACTION` or a history record with a non-null `err`). None of these is approved here, and each refuses.

**In this contract's implementation slice** (isolated and unwired):

- a new module, `backend/src/scripts/cpmm-paper-flow-policy.ts`, with a pure evaluator over the slice 3 loader's result plus the decoded swap events (§2);
- one additive, read-only export from the accepted observation-evidence module that exposes those decoded events from the verifier's own inspection. This is the one change to an accepted component, and it needs explicit approval (decision P1, §12);
- synthetic tests, the selection entries and the exact runner-pin additions in a separate commit (§10).

**Not in this contract** (§11): runtime wiring; security and LP checks; parser admission; strategy integration (`CandidateFlowResult` conversion, buy gates, thresholds); new requests; resource or budget allocation.

## 1. Established AMM conventions, and what is not reused

The AMM paper path was inspected:

- the evaluator's `paperActiveWindowPolicy`, quiet-window policy and `toCandidateFlowResult`;
- `PaperReconciledCandidateFlowAdapter` with `PaperQualificationContext`.

| Convention                                                                                                                                                   | Here                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Explicit opt-in object with `executionContext` limited to `PAPER_SIMULATION` or `BACKTEST`; anything else refuses                                            | Same contexts, but a **separate, CPMM-named** opt-in (§3); the AMM `paperActiveWindowPolicy` and `allowActiveWindowQualification` are never read |
| Active-window counts from candidate-bound, deduplicated decoded swaps whose count equals each resolution's decoded-event count; every event carries its slot | Same principle, applied to sealed, digest-bound CPMM evidence (§4–§6)                                                                            |
| Flow ratio `sells === 0 ? (buys > 0 ? buys : 1.0) : round2(buys / sells)` (the adapter's `expectedFlowRatio`)                                                | Same formula, so later integration cannot disagree with it (§7)                                                                                  |
| Freshness ceiling 15,000 ms; causality before freshness                                                                                                      | Inherited unchanged from the accepted slice 3 evaluation (retrieval-based, D2); nothing is re-measured differently                               |
| Qualification context carrying epoch, window span, reason, assumptions and uncertainties                                                                     | The same information in a CPMM-specific result (§8); no `PaperCandidateFlowResult` is produced                                                   |

**Not reused**:

- AMM pool validation (`validateTrackedPoolContext`, `TrackedRaydiumPoolContext`);
- the AMM resolution bridge and its `ResolvedSignatureRecord` statuses;
- the AMM quiet-window and failed-transaction policies (`PAPER_FAILED_TRANSACTION_POLICY`).

No AMM module is imported, and a static test refuses `RaydiumAmmV4*` and `ExactPoolWindowReconciliationEvaluator` imports. No AMM qualification marker (`paperQuietStreamQualified`, `paperActiveWindowQualified`) is set or read.

## 2. Inputs and provenance

| Input                                                          | Source                                                                                                                                        | Provenance                                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Loaded reconciliation evidence                                 | slice 3 `loadCpmmWindowReconciliationEvidence` (branded, frozen)                                                                              | Verified; anything unbranded always refuses (`INPUT_PROVENANCE_UNVERIFIED`)                 |
| Reconciliation result                                          | **Recomputed** by calling the accepted `evaluateCpmmWindowReconciliation(loaded, { decisionTimeMs })`; a supplied result is never accepted    | Verified                                                                                    |
| Decoded swap events per transaction exchange                   | P1 helper (§4): the accepted analyzer's events, from the observation verifier's own single inspection, for exchanges it compared as `MATCHED` | Verified offline from sealed bytes (decoder replay); provider content, never on-chain truth |
| Ledger first records (disposition, fact, ingestion accounting) | slice 3 loaded `ledger.json` records                                                                                                          | Verified structurally; ingestion acceptance is the **recorded runtime claim**               |
| `decisionTimeMs`                                               | options                                                                                                                                       | Supplied assertion; the same value is passed to the slice 3 evaluation                      |
| Opt-in and execution context                                   | options                                                                                                                                       | Supplied assertion, shape only                                                              |

**Required inputs the accepted evidence does not yet expose**:

1. **Decoded events.** The observation verifier decodes each sealed transaction response with the accepted `analyzeCpmmTransactionResponse`. It exposes only `decoded.kind`, `code`, `detail`, `replay`, `decoderStatus` and `bodyState`. Internally it keeps an event count, slot and block time, but never the events themselves (side, outer instruction index, swap position, amounts). Without them no buy or sell count can be derived honestly (decision P1).
2. **Per-signature event-count corroboration.** The ledger structural check reports only the aggregate `eventTotalsCorroborated`. With the events, the policy checks each signature itself (§6).
3. **Per-event tracker acceptance.** Tracker state is not sealed. Only each record's aggregate ingestion accounting exists, so per-event acceptance stays unknown (limitation, §6).

## 3. Opt-in and requirements

```ts
evaluateCpmmPaperActiveWindowFlow(loaded, {
  decisionTimeMs, // HOST ms, supplied
  cpmmPaperFlowPolicy: { enabled: true, executionContext: "PAPER_SIMULATION" | "BACKTEST" },
  transactionEvents, // P1 helper output for the same observation
});
```

The options are read through own data properties only; proxies are refused before use and the evaluator never throws.

- **Opt-in**: `enabled` must be literal `true` (else `POLICY_NOT_OPTED_IN`). The `executionContext` must be `PAPER_SIMULATION` or `BACKTEST`, and anything else, `PRODUCTION` included, is `EXECUTION_CONTEXT_NOT_PAPER`. The opt-in is snapshotted before evaluation, so caller mutation cannot change it.
- **Reconciliation**: the recomputed slice 3 status must be exactly `RECONCILED_ACTIVE_WINDOW_POLICY_PENDING` with an empty `blocking` list. Anything else is `RECONCILIATION_NOT_ACTIVE`, with the slice 3 status and blocking codes copied verbatim, never reinterpreted. `QUIET_WINDOW_POLICY_PENDING` is reported as `QUIET_WINDOW_POLICY_PENDING`.

  This inherits every slice 3 requirement unchanged:
  - provenance: the loader's brand, digest binding and Stage A usability; `LINKED` alone is never enough;
  - freshness: the decision may be at most 15,000 ms after the verified cutoff retrieval, causality comes first, and a cutoff block time after its retrieval blocks;
  - transaction completion: each bound `getTransaction` completion must be at or before the decision;
  - epoch: one epoch, with no cross-epoch evidence or duplicates;
  - gaps: collection clean, subscription acknowledged, no warm-up, the observation open at the decision, no ledger-wide accounting gap, no late or unknown-position record, and no metadata conflict.

- **Window composition**: `comparison.historyWindow` must be nonempty and equal `comparison.matched`, and `comparison.ledgerInWindow` must equal the same set (`WINDOW_NOT_FULLY_MATCHED` otherwise; defensive, since slice 3 already blocks).
- **Per matched signature**, the ledger first record must be of the plan's epoch, with:
  - `disposition: "INGESTED"`, `factKind: "RESOLVED_SWAPS"` and `policyPending: null`; otherwise `FACT_NOT_RESOLVED_SWAPS`, or `POLICY_PENDING_NO_TARGET_SWAP` / `POLICY_PENDING_FAILED_TRANSACTION` for those facts.
  - Its history record must have `err: null`; otherwise `POLICY_PENDING_FAILED_TRANSACTION`, which slice 3 already blocks.

## 4. Corroborated decoded events (P1)

**Helper (P1, accepted)**: an additive, read-only export of `cpmm-pool-observation-evidence.ts`, the same pattern as stage B's accepted `readCpmmHistoryEvidenceForLinkage`.

`readCpmmObservationTransactionEvents(dir, options)` returns `{ verification, transactionEvents }` from **one** inspection.

- `verification` is exactly what `verifyCpmmObservationEvidence(dir, options)` returns.
- `transactionEvents` is present only when integrity holds and transaction analysis is `AVAILABLE` (otherwise `null`). It holds one entry `{ seq, signature, events }` per exchange whose comparison is `MATCHED` and whose decoded kind is `RESOLVED_SWAPS` with `replay: "DECODER_REPLAYABLE"`.
- The `events` come from the **same** analyzer invocation the verifier makes during **the same** inspection: no second file read and no second decoding pass. Limited internal plumbing carries them out of the inspection; the verifier's public results and schemas 1–4 stay exactly as they are.
- Each event is **snapshotted field by field**: `eventId`, `signature`, `outerInstructionIndex`, `swapIndex`, `poolId`, `tokenMint`, `side`, `slot`, `blockTimeSec`, `eventTimestampMs`, `receiptTimestampMs`, `timestampProvenance`. The `bigint` amounts are converted directly to exact base-10 integer strings (`tokenAmount` in candidate-token base units, `solAmount` in WSOL lamports), never through JSON or floating point (P2). A missing or non-integer amount is `null`, and the policy refuses it (`EVENT_INVALID:tokenAmount` or `EVENT_INVALID:solAmount`).

**Unforgeable provenance (review requirement).** Digest equality, readonly types and `Object.freeze` cannot show that a result came from the helper. The helper therefore registers each complete, deep-frozen result in a **module-private `WeakSet`**. A narrow, pure export, `isCpmmObservationTransactionEventsResult(value)`, answers whether a value is such a registered result: a membership check, no reads and no traps, never throws. A copy of a genuine result (spread, JSON round-trip, `structuredClone`, re-frozen or rebuilt field by field) is a different object and is never registered, so it can never regain provenance.

Before granting eligibility the policy requires all four:

- the loaded evidence is genuine slice 3 loader output (that module's own brand, checked through the reconciliation it recomputes: `INPUT_PROVENANCE_UNVERIFIED` otherwise);
- the event result is genuine helper output (`EVENTS_PROVENANCE_UNVERIFIED` otherwise);
- the two observation manifest digests are equal (`EVENTS_DIGEST_MISMATCH`);
- every counted transaction's signature and exchange `seq` match (`EVENTS_BINDING_MISMATCH`).

**Binding to the reconciliation**: the policy uses the helper's result only after both checks pass:

- its `verification.manifestSha256` equals the slice 3 loader's observation `manifestSha256` (`EVENTS_DIGEST_MISMATCH` otherwise);
- each matched signature's events come from the exchange `seq` that slice 3 bound for its completion (`timing.transactionCompletions[].seq`), with an exactly matching signature (`EVENTS_BINDING_MISMATCH` otherwise).

A signature with no such entry is `EVENTS_UNAVAILABLE`.

**Alternative (A)**, not chosen (P1 accepted): the new module would re-derive the events itself. It would read the sealed exchange file, the collector notification, the run plan and the pool context (all digest-bound, as the slice 3 loader does), reproduce the pool through the accepted pure `adaptRaydiumCpmmPoolState`, and call `analyzeCpmmTransactionResponse` with the explicit secrets and the plan's `maxSupportedTransactionVersion`. It would then require its `kind` and `code` to equal the verifier's `MATCHED` result for that `seq`. That changes no accepted module, but it duplicates the verifier's binding logic (exact-bytes extraction, notification lookup, pool reproduction), which could drift from the accepted verifier.

## 5. Event identity, deduplication and orientation

For each matched signature `s`, every event must satisfy all of these checks (each failure is `EVENT_INVALID:<field>`, and one invalid event refuses the window):

- **Identity**: `signature === s`; `eventId === \`${s}:${outerInstructionIndex}:${swapIndex}\``(the decoder's form, identical to the tracker's`deriveCanonicalSwapKey`); `outerInstructionIndex`and`swapIndex` are safe non-negative integers.
- **Pool and mint**: `poolId === binding.poolAddress`, `tokenMint === binding.candidateMint`, the observation's acquisition-bound binding.
- **On-chain time**:
  - `slot` equals the history record's slot and the ledger's `verifiedSlot`;
  - `blockTimeSec` equals the history record's block time and the ledger's `verifiedBlockTimeSec`;
  - `eventTimestampMs === blockTimeSec × 1000` and lies in `W`;
  - `timestampProvenance === "ON_CHAIN_BLOCK_TIME"`.
- **Receipt**: `receiptTimestampMs` equals the ledger record's `hostReceivedAtMs` (the notification's receipt) and is at or before the decision.
- **Side**: `"BUY"` or `"SELL"`.

**Deduplication and multiplicity**:

- **Several target swaps in one transaction** are distinct events, keyed by `(signature, outerInstructionIndex, swapIndex)`, and each counts once. Two events with the same key are a contradiction (`EVENT_DUPLICATED`), never silently dropped.
- **Routed transactions**: a swap reached through another program's cross-program invocation is a target-pool event like any other (the decoder rebuilds the call tree). Swaps on other pools in the same transaction are never events (the decoder's `nonTargetSwaps`), and a non-swap CPMM instruction touching the target pool already refuses the whole transaction at decoding.
- **Repeated notifications**: a duplicate notification never triggers a second `getTransaction` (the ledger records a duplicate occurrence without an adapter call). Slice 3 also binds exactly one `MATCHED` exchange per signature, so a repeated notification can never add events. A second `RESOLVED_SWAPS` exchange for one signature is `EVENTS_BINDING_MISMATCH`.
- **Across signatures**: event keys include the signature, so distinct transactions never collide; a repeated key across the whole window is `EVENT_DUPLICATED`.

**Orientation** follows the accepted decoder's rule for a candidate/WSOL pool:

- a swap whose input mint is WSOL is a **BUY** (SOL in, candidate token out);
- any other target swap is a **SELL**.

The policy requires the pool's two mints to be exactly the candidate mint and WSOL. Any other pair is `ORIENTATION_UNSUPPORTED`, never guessed. The accepted pool adapter already refuses a non-WSOL pair at acquisition (`NON_WSOL_PAIR`), so this check is defensive. `tokenAmount` (candidate-token base units) and `solAmount` (WSOL lamports) are carried as exact base-10 integer strings for audit only, never scaled, rounded or used in counts (P2).

## 6. Ingestion accounting (consistency, never a source of counts)

For each matched signature's ledger record:

- `ingestion.status === "COMPLETE"`, `ingestion.total === ingestion.accepted`, and `rejected`, `unattempted` and `indeterminate` are all `0`;
- `ingestion.total` equals the number of corroborated decoded events for that signature.

Any disagreement is `INGESTION_ACCOUNTING_MISMATCH`.

**Counts come only from the decoded events** (§7), never from `ingestion.total`, `accepted`, the epoch accounting or any ledger aggregate. A record with consistent ingestion totals but no corroborated events is `EVENTS_UNAVAILABLE`, not a count.

**Limitation, stated in every result**: tracker acceptance is the recorded runtime claim, and per-event acceptance is not sealed. A bound HTTP completion shows when the response was available, not when the tracker ingested the events. Decision-boundary snapshots belong to later runtime wiring.

## 7. Counts and flow ratio

- `buys` is the number of corroborated, deduplicated target-pool **swap events** with side `BUY` whose on-chain time lies in `W`; `sells` is the same for `SELL`. Units are swap events, not transactions, wallets or volume, and amounts are never weighted.
- `flowRatio` follows the established convention: `sells === 0 ? (buys > 0 ? buys : 1.0) : Number((buys / sells).toFixed(2))`. Here it is always computed from `buys > 0 || sells > 0`, because the window is nonempty and every matched signature has at least one event.
- `W` is slice 3's window: 60,000 ms of on-chain time ending at the verified cutoff block time. It is labelled as on-chain time; its age relative to the decision is the inherited slice 3 timing.
- **No thresholds or decisions**: no minimum, maximum, ratio threshold, spike rule, buy gate or strategy decision is defined here. Counts are evidence for later, separately reviewed strategy integration.

## 8. Result and refusal codes

`evaluateCpmmPaperActiveWindowFlow` returns a deep-frozen object:

- `status`: `PAPER_FLOW_ELIGIBLE` or `REFUSED`.
- `refusals`: the sorted, fixed codes, all applicable ones reported (none hides another):
  - `INVALID_INPUT`, `INPUT_PROVENANCE_UNVERIFIED`, `POLICY_NOT_OPTED_IN`, `EXECUTION_CONTEXT_NOT_PAPER`;
  - `RECONCILIATION_NOT_ACTIVE`, `QUIET_WINDOW_POLICY_PENDING`, `WINDOW_NOT_FULLY_MATCHED`;
  - `FACT_NOT_RESOLVED_SWAPS`, `POLICY_PENDING_NO_TARGET_SWAP`, `POLICY_PENDING_FAILED_TRANSACTION`;
  - `EVENTS_UNAVAILABLE`, `EVENTS_PROVENANCE_UNVERIFIED`, `EVENTS_DIGEST_MISMATCH`, `EVENTS_BINDING_MISMATCH`, `EVENT_INVALID:<field>`, `EVENT_DUPLICATED`, `ORIENTATION_UNSUPPORTED`;
  - `INGESTION_ACCOUNTING_MISMATCH`.
- `reconciliation`: the recomputed slice 3 `status`, `blocking`, `window`, `timing` and `comparison.matched`, copied.
- `counts`: `{ buys, sells, flowRatio, unit: "SWAP_EVENTS" }`, or `null` unless eligible.
- `events`: every counted event as `{ eventId, signature, side, slot, blockTimeSec, outerInstructionIndex, swapIndex, tokenAmount, solAmount }`, sorted by key; empty unless eligible.
- `perSignature`: for each matched signature, `{ signature, seq, eventCount, ingestionTotal, ingestionAccepted }`.
- `paperFlow`: present only when eligible: `{ policy: "CPMM_ACTIVE_WINDOW_FLOW_V1", executionContext, validatedEpoch, windowStartMs, windowEndMs, timeBasis: "ON_CHAIN", decisionTimeMs, decisionAgeMs, reason }`. The `reason` is a fixed template with the counts and the provider-relative qualifier.
- `providerAssumptions` and `unresolvedUncertainties`: slice 3's lists verbatim, plus the §6 limitation and the decoded-event provenance note.
- `markers` (§9) and `nonCertifications`.

## 9. Markers

Exactly one positive marker, which is paper-only:

- `paperOnlyFlowEligible: true`, only when the status is `PAPER_FLOW_ELIGIBLE`. It means: under the explicit CPMM paper opt-in, in a paper or backtest context, this window's counts are derived from corroborated, reconciled, provider-relative evidence.

Literal `false` in every outcome:

- `isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`, `notificationCompletenessEstablished`;
- `quietWindowEstablished`, `sessionIdentityEstablished`;
- `qualificationEligible`, `admissionEligible`, `strategyAdmissionEligible`, `productionFlowEligible`;
- `replayableCaptureEstablished`.

The AMM markers (`paperQuietStreamQualified`, `paperActiveWindowQualified`, `isPaperQualified`) are not used. Converting the result into a `CandidateFlowResult` is later strategy integration (§11).

## 10. Files, pin and CI

| File                                                                           | Change                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/scripts/cpmm-paper-flow-policy.ts`                                | New: the pure policy evaluator                                                                                                                                                                                                                                                                                                                                                        |
| `backend/src/scripts/cpmm-paper-flow-policy.test.ts`                           | New: the §13 matrix                                                                                                                                                                                                                                                                                                                                                                   |
| `backend/src/scripts/cpmm-pool-observation-evidence.ts`                        | P1 only: the additive read-only helper, its provenance check and the internal plumbing that carries the analyzer's events out of the one inspection. The file has been allowed by exact path as an addition since the reviewed runner (stages 0 and B relied on that), so no pin change. Its accepted test file is unchanged: the helper's tests are in the new test file (F12, F15). |
| `scripts/vitest.cpmm-scripts.config.ts` and `scripts/verify-isolated.test.mjs` | The new test by name in the guarded CPMM selection and the isolated-selection assertion                                                                                                                                                                                                                                                                                               |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`                    | Separate commit: the two exact new paths in `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusals; `REVIEWED_RUNNER_COMMIT` and every reviewed blob entry unchanged                                                                                                                                                                                                      |
| This contract, assessment §8.38.35, runbook §22                                | Status only                                                                                                                                                                                                                                                                                                                                                                           |

- **Pin**: the real pin check (`--pin-only --pinned-commit <sha>`) must give `PIN_OK` at the tip. The implementation commit alone is expected to refuse until the pin commit, as in slice 3.
- **CI**: isolated verification on `ubuntu-latest` and `windows-latest` runs the guarded CPMM selection, so the new test runs on both. The tests reuse slice 3's composed-run harness pattern, with per-test cleanup, and no timeout changes.

## 11. Outside this contract

- **Runtime wiring**: calling this from a run, CLI, operator script or packet; decision-time snapshots; reading the tracker.
- **Security and LP checks** (Stage 4), and **parser admission**: `"CPMM"` stays refused.
- **Strategy integration**: `CandidateFlowResult` or `RetestSpotInfo` conversion, buy gates, thresholds and decisions.
- **New requests and resource allocation**: no retrieval, profile, budget or lane change.
- **The other policies**: quiet windows, no-target outcomes and failed transactions stay pending and blocking.

## 12. Decisions for review

Decided by review:

1. **P1 Decoded-event exposure: accepted.** The additive read-only helper in the observation-evidence module (§4), with unforgeable in-process provenance; no duplicate decoding or binding logic.
2. **P2 Event amounts: accepted.** Exact base-10 integer strings in the audit output: candidate-token base units and WSOL lamports, with no floating-point conversion or scaling.
3. **P3 Duplicate event keys: accepted.** Refused (`EVENT_DUPLICATED`).
4. **P4 Receipt binding: accepted.** Exact match with the ledger record's `hostReceivedAtMs`.
5. **P5 Opt-in name: accepted.** The separate `cpmmPaperFlowPolicy`.

## 13. Synthetic test matrix (offline guard, no `data/` input)

Genuine composed bundles (the slice 3 harness pattern) for every passing case and the genuine refusals; pure cases on mutated copies of a genuine loaded result, which always also refuse `INPUT_PROVENANCE_UNVERIFIED`.

| Id  | Case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F01 | Genuine single BUY swap: eligible, `buys 1, sells 0, flowRatio 1`; frozen result; inputs unchanged                                                                                                                                                                                                                                                                                                                                                                                                    |
| F02 | Genuine BUY and SELL in separate transactions: `1/1`, ratio `1`; and 2 BUY / 1 SELL: ratio `2`                                                                                                                                                                                                                                                                                                                                                                                                        |
| F03 | Genuine transaction with two target swaps (distinct keys): both counted; a routed (CPI) target swap counted; a non-target-pool swap in the same transaction not counted                                                                                                                                                                                                                                                                                                                               |
| F04 | Genuine repeated notification: one exchange, events counted once                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| F05 | Opt-in: absent, `enabled` not literal `true`, `PRODUCTION`, an unknown context, the AMM option names only, a proxy or getter options object, and mutation after the call                                                                                                                                                                                                                                                                                                                              |
| F06 | Reconciliation not active: each slice 3 status (quiet, blocked with codes copied verbatim, invalid input), and a supplied reconciliation result ignored in favour of the recomputed one                                                                                                                                                                                                                                                                                                               |
| F07 | Genuine quiet window, a genuine no-target transaction and a genuine failed transaction: each refuses with its pending-policy code                                                                                                                                                                                                                                                                                                                                                                     |
| F08 | Event identity and orientation: each `EVENT_INVALID:<field>` alone; a duplicated key within a signature and across the window; `ORIENTATION_UNSUPPORTED`                                                                                                                                                                                                                                                                                                                                              |
| F09 | Binding: a helper result from another observation (`EVENTS_DIGEST_MISMATCH`), events from another seq or signature, a second `RESOLVED_SWAPS` exchange, and a missing entry                                                                                                                                                                                                                                                                                                                           |
| F10 | Ingestion: status not `COMPLETE`, accepted below total, each nonzero rejected, unattempted or indeterminate count, and a total different from the event count; consistent totals without events never yield counts                                                                                                                                                                                                                                                                                    |
| F11 | Freshness and completion inherited: the slice 3 stale, future-dated and late-completion cases refuse here with `RECONCILIATION_NOT_ACTIVE`                                                                                                                                                                                                                                                                                                                                                            |
| F12 | The helper (P1): `verification` deep-equals the verifier on every fixture, schemas 1–4 unchanged, one inspection, nothing returned on integrity failure or unavailable analysis                                                                                                                                                                                                                                                                                                                       |
| F13 | Purity and inertness: no clock, network, timer, tracker or file access during evaluation; no AMM import; importing is inert                                                                                                                                                                                                                                                                                                                                                                           |
| F15 | Provenance: a copy of a genuine helper result keeping its verification and digest, with one BUY changed to SELL, an event removed, an event added, or an instruction index changed, refuses `EVENTS_PROVENANCE_UNVERIFIED` even when every other field is consistent; spread, JSON, `structuredClone`, re-frozen and field-by-field rebuilt copies of an unmodified genuine result also refuse; `isCpmmObservationTransactionEventsResult` is true only for the helper's own objects and never throws |
| F14 | Every non-certification and marker is literal `false` in every outcome except `paperOnlyFlowEligible` when eligible; assumptions and uncertainties verbatim                                                                                                                                                                                                                                                                                                                                           |

Validation follows established practice:

- each regression shown failing before its fix;
- targeted mutations, counted only when the intended test fails, with infrastructure failures reported separately;
- TypeScript, ESLint and Prettier;
- the guarded CPMM suites and full isolated verification;
- the real pin check;
- no timeout change.

## 14. Implementation status (accepted)

The implementation of this revised contract is accepted through `9cd15fdb2c26965753dbd1821db087637c4dae8f` and integrated into `main`. Nothing is wired, no parser admission or strategy threshold exists, and no request, credential or live work was involved.

- **Helper** (`cpmm-pool-observation-evidence.ts`): the verifier's body became the internal `inspectObservation(outDir, options, sink)`. `verifyCpmmObservationEvidence` calls it with no sink, so its results are unchanged; the existing observation suite (92 tests) and the slice 3 suite pass unchanged. `readCpmmObservationTransactionEvents` passes a sink, which the transaction analysis fills at the exact point where it records a `MATCHED`, replayable `RESOLVED_SWAPS` exchange, from that same analyzer call. Events are snapshotted field by field, with the decoder's `bigint` amounts converted straight to base-10 strings. Results are registered in a module-private `WeakSet`, checked by `isCpmmObservationTransactionEventsResult`.
- **Policy** (`cpmm-paper-flow-policy.ts`): `evaluateCpmmPaperActiveWindowFlow` and the pure `collectCpmmPaperFlowEvents`, which validates every event and refuses duplicate keys. The evaluator applies it to genuine helper output only. It is exported so each event rule can be tested directly, because genuine decoder output never carries a malformed or duplicated event and forged copies fail provenance first. Also exported: `cpmmPaperFlowRatio` and the fixed constants.
- **Tests** (`cpmm-paper-flow-policy.test.ts`, F01–F15, 15 tests): genuine composed bundles for one BUY; BUY and SELL in separate transactions (1/1 and 2/1); two target swaps in one transaction plus a swap on another pool (not counted); a routed swap reached through another program's invocation (counted, with its nested position); a repeated notification (one exchange, counted once); a quiet window; a no-target transaction; and a failed transaction. Pure cases use mutated copies of a genuine loaded result, which always also refuse `INPUT_PROVENANCE_UNVERIFIED`. F15 fabricates copies of a genuine helper result with BUY changed to SELL, an event removed or added, or an instruction index changed, plus spread, JSON, `structuredClone`, re-frozen, rebuilt and prototype copies of an unmodified result. Every one refuses `EVENTS_PROVENANCE_UNVERIFIED`. The harness is ported from the accepted slice 3 test with a provenance note (nested call trees, sells, several swaps per transaction, other pools, failures, repeated notifications); the accepted test files are unchanged.
- **Mutations**: 50 targeted mutations of the policy and the helper, each counted only when its intended test failed. 48 were caught by the intended test, none only by another test, and none failed for infrastructure reasons. Five first did not count: three gaps were closed with added cases (a matched record whose fact is not a resolved swap, a ledger-consistent receipt after the decision, and unavailable analysis in F12). The two remaining survivors are equivalent: keeping counts on refusal (the refusal path never passes counts), and returning events despite an integrity failure (a failed integrity leaves no rederivation components, so analysis is never `AVAILABLE`).
- **Selection and pin**: the test is listed by name in `scripts/vitest.cpmm-scripts.config.ts` and the isolated-selection assertion. The two exact runner-pin additions and their near-miss refusals are a separate commit; `REVIEWED_RUNNER_COMMIT` and every reviewed blob entry are unchanged.
