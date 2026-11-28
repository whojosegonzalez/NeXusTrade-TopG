# CPMM Witnessed History and On-Chain Cutoff: Step 7 Slice 1 Implementation Contract

**Status**: Contract, revised after review; implemented and **accepted offline by independent review** at `e96966d` (§12, §13). Revised after review (§11 records the accepted decisions). It turns the design-only proposal in assessment §8.38.31 into an implementation-ready contract and resolves its open points against the APIs at `ca35ebf6b4c9744b5ee339979b529785e769def8`. It authorizes no implementation, request, operator command, credential load or live run. All qualification flags remain `false`; CPMM stays excluded from admission.

## 0. Scope

**In this slice** (isolated, unwired):

- `CpmmWitnessedHistory.ts`: a pure evidence analyzer and a bounded collector that dispatches through an **injected** `PaperRequestSession`.
- Synthetic, portable tests and fixtures.
- Exact runner-pin additions for the new files, in a separate commit.

**Not in this slice**: sealing or an evidence schema (slice 2); the CPMM reconciliation evaluator and any ledger cross-check (slice 3); wiring into `cpmm-pool-observation-run.ts`; profile, budget or limit changes; qualification or admission promotion; CLI, operator script or live use. No accepted component changes: `PaperRequestSession`, the fan-out, `CpmmPoolAccountAcquisition`, `CpmmResolutionAccountingLedger`, the adapter, the decoder, the activity check, the AMM enumerator and the evaluator stay as they are.

## 1. Session integration without changing `PaperRequestSession`

The session has one constructor-time observer, `onExchangeComplete`, and per-request `onDispatched`. Both are used exactly as `CpmmPoolAccountAcquisition` already uses them.

1. **Wiring.** `CpmmWitnessedHistoryCollector` exposes `readonly onExchangeComplete: (e: PaperRequestExchangeEvidence) => void`. The owner passes it at session construction, either alone or as one observer of the accepted `createExchangeObserverFanOut` (label `witnessed-history`, which matches the fan-out's `LABEL_PATTERN`). It never throws and never returns a value, because the fan-out counts either as an instrumentation failure.
2. **Ownership by sequence.** Before each dispatch the collector creates a slot: `{ kind, url, requestBody, jsonRpcId, maxResponseBytes }`. The dispatch passes `onDispatched(entry)`, which the session calls once, synchronously, when the request is counted; the collector stores a copy of that ledger entry. `onExchangeComplete` claims evidence **only** when `evidence.entry.seq === slot.dispatched.seq`. Then every dispatch field must equal the stored entry: `seq`, `lane`, `owner`, `purpose`, `requestedIdentity`, `jsonRpcId`, `dispatchedAtMs`. The evidence must also have `method === "POST"`, `url` and `requestBody` equal to the slot's, `maxResponseBytes` equal to the slot's, and a `body` that is `null` or a `Buffer` no longer than that cap. Purpose labels are compared but are never sufficient on their own; evidence from other owners, including same-purpose requests with another `seq`, is ignored.
3. **Timing.** The session invokes the observer in `dispatch`'s `finally`, before `dispatch()` returns, so the claimed copy exists when the collector's await resumes.
4. **Failure states** (terminal, never retried): `EVIDENCE_DUPLICATED` (a second claim for the same `seq`); `EVIDENCE_ENTRY_MISMATCH:<field>`; `EVIDENCE_BODY_MISMATCH`; `EVIDENCE_MISSING` (dispatched, but no claimed evidence when `dispatch()` returned).
5. **Exactly-once sequence accounting.** Every owned `seq` must appear **exactly once** in each of three records:
   - the collector's dispatch records (from `onDispatched`; a second `onDispatched` for one slot, or two slots sharing a `seq`, gives `DISPATCH_RECORD_DUPLICATED`);
   - its claimed exchanges (`EVIDENCE_MISSING` / `EVIDENCE_DUPLICATED` above);
   - the final session ledger: the collector records `session.getLedgerLength()` before its first dispatch, and in the decision boundary (§2.4) reads `session.getLedgerSince(start)` once. An owned `seq` absent there gives `LEDGER_ENTRY_MISSING`, present more than once gives `LEDGER_ENTRY_DUPLICATED`, and present once but different from the claimed copy gives `LEDGER_EVIDENCE_MISMATCH`.

   All three sets must be equal. Entries in the range that belong to other owners (sequence numbers the collector never recorded) are permitted and ignored.

6. **Copies.** Each claimed exchange is copied exactly once (frozen entry, `Buffer.from(body)`). No URL, header or body is logged or written in this slice.
7. **Clock.** Times come from `session.now()` through a guard that refuses non-safe-integer and regressing reads (`CLOCK_FAILURE`), as in the acquisition.

**Request identity fields** (accepted by review: all lane `SOLANA_RPC`, owner `FLOW`, ids from `session.nextJsonRpcId()`):

| Request           | `purpose`                        | `requestedIdentity` |
| ----------------- | -------------------------------- | ------------------- |
| Bootstrap page    | `CPMM_HISTORY_BOOTSTRAP_PAGE`    | pool address        |
| Cutoff slot       | `CPMM_HISTORY_CUTOFF_SLOT`       | pool address        |
| Cutoff block time | `CPMM_HISTORY_CUTOFF_BLOCK_TIME` | pool address        |
| Enumeration page  | `CPMM_HISTORY_PAGE`              | pool address        |

## 2. Operations, ceilings and deadlines

One collector instance serves one pool binding on one session. It offers two operations, each callable at most once, and **never chains them automatically** (`ALREADY_STARTED` otherwise).

**`bootstrap(options)`: optional, in this slice** (accepted by review). Its limits are offline implementation limits, not a live approval.

- Exactly **one** `getSignaturesForAddress` head page (`limit: 20`, `commitment: "confirmed"`, no `before`, no `minContextSlot`).
- **Its own ceiling and deadline**: 1 request; one absolute acquisition deadline of at most 10,000 ms from the operation's start; request timeout `min(10,000 ms, remaining)`; at most 5,000 ms of settled cleanup after the deadline.
- Output: a `BOOTSTRAP_PAGE` anchor claim from the page's newest record, carrying that exchange's `seq`; or `BOOTSTRAP_EMPTY` (no records: no anchor, so no window can be covered); or a failure.
- It is **not** counted in the enumeration's five requests. Per collector instance the hard ceiling is **6** requests (1 + 5).
- Why separate: an anchor's block time must be strictly before the window start (rule R6), so the bootstrap precedes the observed window, typically by at least the window length. Putting it inside the enumeration's 30,000 ms deadline would make that impossible.

**`enumerate(options)`: cutoff plus witnessed enumeration.**

- Sequence: `getSlot` → `getBlockTime(S_c)` → at most **3** `getSignaturesForAddress` pages; at most **5** requests.
- One absolute deadline of at most 30,000 ms from the operation's start; request timeout `min(10,000 ms, remaining)`; at most 5,000 ms of settled cleanup after the deadline.
- The session's ≥ 2,500 ms `SOLANA_RPC` pacing applies, so 5 requests need at least 10 s.
- A `BOOTSTRAP_PAGE` anchor requires the bootstrap exchange to have completed before `enumerate` starts (`ANCHOR_SOURCE_NOT_SETTLED` otherwise). Like the bootstrap's, these limits are offline implementation limits, not a live approval.
- **Stop rules**:
  - Stop at `ANCHOR_WITNESSED`.
  - A short page without the anchor is `ANCHOR_NOT_FOUND`; reaching the page cap is `MAX_PAGES_EXHAUSTED`.
  - Any failure is terminal, with zero further requests, and a refusal before the first dispatch sends nothing.

**Neither operation** extends or changes the session's lifetime, ceilings or pacing. A session stop, a refusal or a 429 ends the operation (`SESSION_STOPPED` / `SESSION_REFUSED`). No retry, redirect, fallback, `until`, other lane, WebSocket or follow-up.

### 2.1 No overlap; order

- At most one operation is in progress per collector at any time. Calling either operation while the other is in progress (including during its bounded cleanup) is refused immediately, sends nothing and changes nothing (`OPERATION_IN_PROGRESS`).
- Each operation runs at most once (`ALREADY_STARTED`).
- If the bootstrap is used, it must precede the enumeration: calling `bootstrap` after `enumerate` has started is refused (`BOOTSTRAP_AFTER_ENUMERATION`).

### 2.2 Bounded waiting behind unrelated session work

The session serializes and paces its `SOLANA_RPC` lane, so an owned request can wait behind other owners' requests. As in `CpmmPoolAccountAcquisition`, the collector bounds **its own** wait, not the session's queue:

- Each dispatch is raced against the operation's deadline and cancellation. When either fires, the collector stops waiting at once.
- A **sticky refusal** is set at the same moment and returned from the dispatch's `refusal` callback, which the session checks before and after every pacing wait and immediately before dispatch. A queued owned request can therefore never be dispatched later: the session declines it, and the collector records `DEADLINE_EXPIRED` / `OPERATOR_CANCELLED` with zero further requests.
- `waitSignals` and `linkSignals` carry the operation's own `AbortController`, so a pacing wait is cut short and an in-flight owned request is aborted.

### 2.3 Cleanup affects only owned work

- Cleanup aborts only the collector's own controller, clears only its own timers and removes only its own listeners (caller signal, session `onStop` handling).
- It **never** calls `session.stop()`, never changes session limits, and never touches other owners' requests, queue positions or evidence.
- After the deadline, at most 5,000 ms of settled cleanup is allowed for an owned in-flight request. If it is still unsettled then, the result is `CLEANUP_UNSETTLED`.

### 2.4 Final decision boundary

After cleanup has settled, or its bound has expired, the operation decides once and synchronously, with no further `await`:

1. one guarded clock read (`CLOCK_FAILURE` if it throws, is not a safe integer, or regresses);
2. sampling of the **actual** cancellation state: the collector's own controller and the caller's `AbortSignal.aborted` as they are now, not a cached flag;
3. the ledger read for exactly-once accounting (§1, item 5);
4. construction of the frozen, immutable result.

A cancellation or clock failure observed at this boundary prevents a success outcome. Earlier failures keep their place, because the failure list only appends. Nothing that happens after the result is built can change it.

## 3. Exact request bodies

The key order is fixed. The analyzer rebuilds each body and compares the exact strings.

- Bootstrap page: `{"jsonrpc":"2.0","id":<id>,"method":"getSignaturesForAddress","params":["<pool>",{"limit":20,"commitment":"confirmed"}]}`
- Cutoff slot: `{"jsonrpc":"2.0","id":<id>,"method":"getSlot","params":[{"commitment":"confirmed"}]}`
- Cutoff block time: `{"jsonrpc":"2.0","id":<id>,"method":"getBlockTime","params":[<S_c>]}`
- Page 1: `{"jsonrpc":"2.0","id":<id>,"method":"getSignaturesForAddress","params":["<pool>",{"limit":20,"commitment":"confirmed","minContextSlot":<S_c>}]}`
- Page k > 1: as page 1 with `"before":"<oldest signature of page k-1>"` appended after `minContextSlot`.

**Specification evidence** (confirmed by review against Agave commit `27e36edc8ae4a2af48a75fdfdda74b5e369b15c3`):

- `rpc/src/rpc.rs`: `getSignaturesForAddress` forwards `minContextSlot` from its config, and `getBlockTime` takes a slot.
- `rpc-client-api/src/custom_error.rs`: `MinContextSlotNotReached` maps to JSON-RPC `-32016`.

Sources: <https://github.com/anza-xyz/agave/blob/27e36edc8ae4a2af48a75fdfdda74b5e369b15c3/rpc/src/rpc.rs> and <https://github.com/anza-xyz/agave/blob/27e36edc8ae4a2af48a75fdfdda74b5e369b15c3/rpc-client-api/src/custom_error.rs>.

This is evidence about the reference implementation at that commit only. It makes **no** claim about which Agave version, or which implementation, the provider (Helius) runs. `CONTEXT_SLOT_NOT_REACHED` is therefore mapped from `-32016`, while the provider's behaviour stays a recorded assumption (§5).

## 4. Response analysis

- **Transport**: claimed evidence must have HTTP 200 and `bodyState: COMPLETE`. `PARTIAL_OVERFLOW` gives `RESPONSE_LIMIT_EXCEEDED`, `NOT_READ` gives `TRANSPORT_ERROR`, and any other status gives `HTTP_ERROR`.
- **Response caps**: 65,536 bytes per page (the activity check's reviewed cap) and 4,096 bytes for `getSlot` and `getBlockTime`.
- **Pages**: parsed by the activity check's `analyzePoolActivityResponse(body, requestId)`, **unchanged**: at most 20 records, canonical signatures, safe slots, nullable bounded `blockTime`, confirmed/finalized status, no duplicates, newest-first, bounded `err`. `RPC_ERROR` `-32016` gives `CONTEXT_SLOT_NOT_REACHED` (§3 specification evidence).
- **`getSlot`**: fatal UTF-8; JSON-RPC 2.0; matching id; exactly `{jsonrpc, id, result}`; `result` a safe integer ≥ 0. An error envelope gives `CUTOFF_UNAVAILABLE` with its code.
- **`getBlockTime`**: as above, with `result` a safe integer in `[1, MAX_BLOCK_TIME_SEC]` (the decoder's exported bound), or `null`, which gives `MISSING_SOURCE_CUTOFF`.
- **Continuity** (enumeration pages):
  - Page k+1's `before` is page k's oldest signature.
  - Its newest slot is ≤ page k's oldest slot.
  - No signature repeats across pages (`DUPLICATE_ACROSS_PAGES`).
  - A page whose oldest record does not advance is `NON_PROGRESSING_PAGE`.
  - Ordering and boundary breaks are `ORDERING_VIOLATION` and `BOUNDARY_VIOLATION`.
- **Bytes**: no credential scanning happens in this slice because nothing is persisted. Slice 2 seals the claimed copies through the accepted credential sanitizer, and any redacted or withheld bytes then make the evidence `EVIDENCE_LIMITED`.

## 5. Provenance: verified here, verified upstream, or supplied

"Verified here" means checked by this slice from claimed exchange bytes. That establishes what the provider **said** in that exchange, never on-chain truth or index completeness.

| Fact                            | Status in this slice                      | Supporting evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pool address and candidate mint | **Supplied assertion**, verified upstream | `RaydiumCpmmPoolStateSuccess` from an `ACQUIRED` `CpmmPoolAccountAcquisition`, which checked the CPMM owner program, vault authorities, token programs, auth bump and mints (`verification.*` all literal `true`); sealed form: acquisition evidence `ACQUIRED_REPRODUCED`. This slice checks only that `ok` is `true`, every `verification` flag is literally `true`, and both addresses equal the binding. An AMM v4-shaped context is refused (`POOL_BINDING_REFUSED`). |
| Acquisition context slot        | **Supplied assertion**, verified upstream | The acquisition's response `context.slot` (`contextSlot`). Used only as a lower bound: `S_c` below it gives `CUTOFF_BEFORE_ACQUISITION`.                                                                                                                                                                                                                                                                                                                                   |
| Cutoff slot `S_c`               | **Verified here**                         | The claimed `getSlot` exchange (`seq`, exact body, id, strict result).                                                                                                                                                                                                                                                                                                                                                                                                     |
| Cutoff time `T_c`               | **Verified here**                         | The claimed `getBlockTime` exchange, whose single param equals `S_c`.                                                                                                                                                                                                                                                                                                                                                                                                      |
| Cutoff precedes history         | **Verified here**                         | Ledger entries: `getBlockTime` completed before page 1 was dispatched, and every page carries `minContextSlot: S_c`.                                                                                                                                                                                                                                                                                                                                                       |
| `minContextSlot` was honoured   | **Provider assumption**                   | Not verifiable: neither `getSignaturesForAddress` nor `getBlockTime` returns a context slot. Recorded in `providerAssumptions`.                                                                                                                                                                                                                                                                                                                                            |
| History records                 | **Verified here** as provider content     | Claimed page exchanges, strict parse, continuity. Completeness of the provider's address index is assumed, never established.                                                                                                                                                                                                                                                                                                                                              |
| Anchor from `BOOTSTRAP_PAGE`    | **Verified here**                         | This collector's own bootstrap exchange (its `seq` is recorded in the claim). Witnessing is verified here (§6, R4).                                                                                                                                                                                                                                                                                                                                                        |
| Anchor from `LEDGER_RECORD`     | **Supplied assertion**, verified upstream | A `CpmmSignatureAccountingRecord` with non-null `verifiedSlot`. The ledger sets that only for decoder-replayable, `VERIFIED` exchanges past every pre-decoding check, and that verification is not repeated here. This slice checks signature form and slot range, and that the witnessing page record has the same slot and, when `verifiedBlockTimeSec` is non-null, the same block time.                                                                                |
| Window `[start, end)`           | **Supplied assertion** (owner input)      | Shape only: safe integers, `start < end`.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Dispatch and completion times   | Local record                              | The session clock (guarded), not on-chain time.                                                                                                                                                                                                                                                                                                                                                                                                                            |

## 6. Timestamp, null and boundary rules (exact)

Notation: `t(r) = r.blockTime × 1000` when `r.blockTime` is non-null. Windows are on-chain milliseconds `[W.start, W.end)` (inclusive start, exclusive end), matching the ledger's `CpmmAccountingWindow`.

- **R1 Units.** `blockTime` is integer seconds, so `t` is an exact multiple of 1,000. Window bounds are safe integers with `W.start < W.end`.
- **R2 One time per slot.** All records with the same slot, including the anchor's record and, at `S_c`, the cutoff, must carry the same non-null `blockTime` or `null`. Two different non-null values for one slot give `TIME_ORDER_CONTRADICTION`.
- **R3 Monotone times.** Across records ordered by slot, non-null times never decrease as slot increases. Records with slot ≤ `S_c` must have `t ≤ T_c × 1000`, and records with slot > `S_c` must have `t ≥ T_c × 1000`. Any violation gives `TIME_ORDER_CONTRADICTION`, which blocks every window.
- **R4 Anchor.** The anchor is witnessed only when its signature appears in an enumeration page with the claimed slot and, if a block time was claimed, the same block time (`ANCHOR_IDENTITY_MISMATCH` otherwise). Its page record must have a non-null `blockTime` (`ANCHOR_TIME_UNKNOWN`: no window can be covered), and its slot must be strictly below `S_c` (`ANCHOR_NOT_BEFORE_CUTOFF`).
- **R5 Classification by slot**, never by intra-slot provider order:
  - `AFTER_CUTOFF`: slot > `S_c`.
  - `BETWEEN`: anchor slot < slot ≤ `S_c`.
  - `ANCHOR_SLOT`: slot equals the anchor's slot, any record other than the anchor.
  - `OLDER_THAN_ANCHOR`: slot below the anchor's slot (records after the anchor on its page). Retained, never in a window.
- **R6 Coverage of window W**: `t(anchor) < W.start` (**strict**) and `W.end ≤ T_c × 1000`. Otherwise `WINDOW_NOT_COVERED`.
  - By R2, every `ANCHOR_SLOT` record has `t = t(anchor) < W.start`, and every record at slot `S_c` has `t = T_c × 1000 ≥ W.end`. Both lie outside W whatever their intra-slot order, so same-slot ordering is never needed.
  - The end rule is the same as the ledger's `WINDOW_BEYOND_CUTOFF` check.
- **R7 Membership.** A `BETWEEN` record with non-null `t` is in W if and only if `W.start ≤ t < W.end`.
- **R8 Null block time** (simplified by review for this slice). If **any** `BETWEEN` record has `blockTime: null`, every window evaluated against this evidence is `AMBIGUOUS_TIMESTAMP`, which blocks. The record is never placed into or out of a window. Inference from neighbouring records' times, or from a non-null record at the same slot, is **deferred** to a later slice. Null times on `AFTER_CUTOFF`, `ANCHOR_SLOT` and `OLDER_THAN_ANCHOR` records do not affect windows: the anchor's own time must still be non-null (R4).
- **R9 Window result.** `COVERED` with the exact list of member signatures, or one of `WINDOW_NOT_COVERED`, `AMBIGUOUS_TIMESTAMP`, `TIME_ORDER_CONTRADICTION` or `EVIDENCE_NOT_USABLE` (the operation did not end with `ANCHOR_WITNESSED` and `CUTOFF_BOUND`). It reconciles nothing and qualifies nothing.

## 7. Outcomes

- **Operation**: `ANCHOR_WITNESSED`, `ANCHOR_NOT_FOUND`, `MAX_PAGES_EXHAUSTED`, `MAX_RECORDS_EXCEEDED`, `NON_PROGRESSING_PAGE`, `ORDERING_VIOLATION`, `BOUNDARY_VIOLATION`, `DUPLICATE_ACROSS_PAGES`, `MALFORMED_PAGE(reason)`, `BOOTSTRAP_EMPTY`.
- **Cutoff**: `CUTOFF_BOUND`, `MISSING_SOURCE_CUTOFF`, `CUTOFF_UNAVAILABLE(code)`, `INVALID_SOURCE_CUTOFF`, `CUTOFF_BEFORE_ACQUISITION`.
- **Transport and lifecycle**: `RPC_ERROR(code)`, `CONTEXT_SLOT_NOT_REACHED`, `HTTP_ERROR`, `RESPONSE_LIMIT_EXCEEDED`, `TRANSPORT_ERROR`, `DEADLINE_EXPIRED`, `OPERATOR_CANCELLED`, `CLOCK_FAILURE`, `CLEANUP_UNSETTLED`, `SESSION_STOPPED`, `SESSION_REFUSED`.
- **Evidence**: `EVIDENCE_MISSING`, `EVIDENCE_DUPLICATED`, `EVIDENCE_ENTRY_MISMATCH:<field>`, `EVIDENCE_BODY_MISMATCH`, `DISPATCH_RECORD_DUPLICATED`, `LEDGER_ENTRY_MISSING`, `LEDGER_ENTRY_DUPLICATED`, `LEDGER_EVIDENCE_MISMATCH`.
- **Binding and anchor**: `POOL_BINDING_REFUSED`, `ANCHOR_IDENTITY_MISMATCH`, `ANCHOR_TIME_UNKNOWN`, `ANCHOR_NOT_BEFORE_CUTOFF`, `ANCHOR_SOURCE_NOT_SETTLED`.
- **Usage**: `ALREADY_STARTED`, `OPERATION_IN_PROGRESS`, `BOOTSTRAP_AFTER_ENUMERATION`, `OPTIONS_INVALID`.

Only `ANCHOR_WITNESSED` with `CUTOFF_BOUND` and no evidence or binding failure yields usable evidence. Everything else fails closed with no retry.

**Results** carry:

- `outcome`, `cutoffOutcome` and `requestCount`;
- the claimed exchanges (frozen copies, with `seq`);
- `cutoff` (`{ slot, blockTimeSec, getSlotSeq, getBlockTimeSeq }`);
- `anchor` (the claim and its witnessing page and index);
- `records` (with their R5 class);
- `providerAssumptions`: the evaluator's `DEFAULT_PROVIDER_INDEX_ASSUMPTIONS` verbatim, plus the CPMM additions from §8.38.31 §5;
- `unresolvedUncertainties`: `DEFAULT_UNRESOLVED_UNCERTAINTIES` verbatim;
- the literal flags `isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`, `notificationCompletenessEstablished`, `quietWindowEstablished` and `qualificationEligible`, all `false`.

**Conversions**:

- `toCpmmAccountingCutoff(e)` gives `{ slot: S_c, blockTimeMs: T_c × 1000, provenance: "ON_CHAIN_BLOCK_TIME" }`, the ledger's unchanged input type.
- `toSourceCutoffEvidence(e)` gives the evaluator's `getBlockTime` shape, with `responseField: "result"`, the parsed payload and `requestContext: { slot: S_c }`.

## 8. Portable fixtures

- **Every CI input is synthetic and committed.** A new `backend/src/candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.ts` provides:
  - deterministic canonical 64-byte signatures from seeds (`encodeBase58`);
  - a synthetic CPMM binding and a minimal `RaydiumCpmmPoolStateSuccess`, following the decoder tests' `adaptedPool` pattern;
  - JSON-RPC body builders for pages, `getSlot` and `getBlockTime`;
  - a scripted `fetchFn` keyed by the **exact** request body, where an unknown body fails the test;
  - a virtual clock and timers for the session.
- **Test placement.** Tests live in `backend/src/candidate-scanner/`, so the existing measurement-analysis selection runs them in isolated verification with no config change. They inject the session's `fetchFn` and never touch `globalThis.fetch`, the network, environment files or `data/`.
- **Historical captures are optional.** At most one read-only local regression: replaying `cpmm-activity-check-02`'s sealed page through the page rules, guarded by `it.skipIf(!existsSync(...))`. Because `data/` is git-ignored it is always skipped in CI, and it is reported as skipped, never as a pass. No test depends on it.

## 9. Planned tests (synthetic; injected session, fetch, clock and timers)

**Seq ownership and evidence**

- **C01**: a same-purpose exchange from another owner, with a different `seq`, is ignored.
- **C02**: a forged exchange with a matching `seq` but a different `purpose`, `jsonRpcId`, URL or body gives the corresponding mismatch failure.
- **C03**: a duplicate claim gives `EVIDENCE_DUPLICATED`.
- **C04**: dispatched without evidence gives `EVIDENCE_MISSING`; a second `onDispatched` for one slot gives `DISPATCH_RECORD_DUPLICATED`.
- **C05**: exactly-once accounting across dispatch records, claimed exchanges and the final ledger. A missing owned ledger entry gives `LEDGER_ENTRY_MISSING`, a duplicated one `LEDGER_ENTRY_DUPLICATED`, and an altered copy `LEDGER_EVIDENCE_MISMATCH`. Interleaved unrelated session entries are accepted.
- **C06**: wiring through `createExchangeObserverFanOut` next to other observers works, and the collector never returns or throws.

**Operations and limits**

- **C07**: bootstrap sends exactly one request with the exact body; an empty page gives `BOOTSTRAP_EMPTY`.
- **C08**: bootstrap and enumerate are never chained, a second call is `ALREADY_STARTED`, and the instance never exceeds 6 requests. Calling either operation while the other runs, its cleanup included, gives `OPERATION_IN_PROGRESS` and sends nothing; `bootstrap` after `enumerate` has started gives `BOOTSTRAP_AFTER_ENUMERATION`.
- **C09**: `enumerate` with a `BOOTSTRAP_PAGE` anchor before the bootstrap settles gives `ANCHOR_SOURCE_NOT_SETTLED` and sends nothing.
- **C10**: the happy path has exact bodies (cutoff first, `minContextSlot`, `before` cursors), at most 5 requests and ≥ 2,500 ms spacing.
- **C11**: the stop rules: anchor on page 1, a short page, and the page cap.
- **C12**: deadlines for each operation separately (the bootstrap's 10 s and the enumeration's 30 s), cancellation, a throwing or regressing clock, a hung fetch (`CLEANUP_UNSETTLED`), a session stop and a 429. Each is followed by zero further requests and no leftover owned timers or listeners.
- **C12a** (bounded waiting): an owned request queued behind a slow unrelated request on the same session times out or is cancelled while still queued. The collector returns within its bound, the session later **declines** the queued request through the sticky refusal (never dispatched; the owned dispatch count is unchanged), and the unrelated request completes untouched. `session.stop()` is never called by the collector.
- **C12b** (decision boundary): a clock that aborts the caller's signal during the final guarded read, and a cancellation arriving after cleanup but before the result, each prevent success, and an earlier failure keeps first place. The result object is frozen, and later signal or clock activity cannot change it.

**Parsing and cutoff**

- **C13**: page rules come from the unchanged activity analyzer; malformed records are refused.
- **C14**: `getSlot` and `getBlockTime` strictness, a null block time (`MISSING_SOURCE_CUTOFF`), a forged slot param (`INVALID_SOURCE_CUTOFF`), a page dispatched before the cutoff completed, and `CUTOFF_BEFORE_ACQUISITION`.
- **C15**: overflow (`RESPONSE_LIMIT_EXCEEDED`), `NOT_READ` and non-200 responses.

**Rules R2–R9** (each with exact-boundary cases)

- **C16**: same-slot conflicting times give `TIME_ORDER_CONTRADICTION`; non-monotone times; times inconsistent with the cutoff.
- **C17**: anchor identity, unknown time and not-before-cutoff.
- **C18**: classification by slot: `ANCHOR_SLOT` records listed before or after the anchor are both outside every window, and slot-`S_c` records are outside W.
- **C19**: coverage boundaries: `t(anchor) = W.start` is not covered and `t(anchor) = W.start − 1000` is; `W.end = T_c × 1000` is covered and `W.end = T_c × 1000 + 1` is not.
- **C20**: membership at `W.start` (in) and at `W.end` (out).
- **C21**: any `BETWEEN` record with a null block time makes every window `AMBIGUOUS_TIMESTAMP`, even one it clearly could not fall into, and even with a non-null record at the same slot (no inference in this slice). Null times on `AFTER_CUTOFF`, `ANCHOR_SLOT` and `OLDER_THAN_ANCHOR` records leave covered windows unaffected.

**Binding, conversions and flags**

- **C22**: binding refusals: not `ok`, a verification flag not literally `true`, mismatched addresses, and an AMM-shaped context.
- **C23**: the conversions are accepted by the **unchanged** ledger `summarize` for a covered window, and refused there with `WINDOW_BEYOND_CUTOFF` for an uncovered one; the evaluator's documented `getBlockTime` rules hold.
- **C24**: the non-certification flags are literal `false`, and the default assumptions and uncertainties are included verbatim.
- **C25**: importing is inert, there is no default fetch, and a static import check finds no `RaydiumAmmV4*` import.
- **C26** (optional, local only): the `cpmm-activity-check-02` page replay, skipped when absent.

Validation follows established practice: targeted mutations from an exit-0 baseline, TypeScript, ESLint and Prettier checks, and bounded runs of the affected suites and of full isolated verification.

## 10. Files and runner-pin impact

| File                                                                    | Change                                                                                                                  |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `backend/src/candidate-scanner/CpmmWitnessedHistory.ts`                 | New: analyzer, collector, conversions                                                                                   |
| `backend/src/candidate-scanner/CpmmWitnessedHistory.test.ts`            | New: C01–C26                                                                                                            |
| `backend/src/candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.ts` | New: portable synthetic fixtures                                                                                        |
| `backend/src/scripts/paper-pilot-handoff.ts` and `.test.ts`             | Separate commit: the three exact paths added to `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusal tests |
| Assessment and runbook                                                  | Short status pointers                                                                                                   |

The pin accepts **additions** by exact path only; there is no exact-blob mechanism for added files today. The pin commit therefore names exactly these three paths, refuses near-miss names, and preserves `REVIEWED_RUNNER_COMMIT` and every accepted blob entry. No other file changes.

## 11. Review decisions (accepted)

1. **Bootstrap**: accepted as a separately invoked operation, with 1 request, a 10,000 ms acquisition deadline and bounded cleanup. The enumeration remains at most 5 requests within 30,000 ms, with at most 6 requests per collector instance. These are **offline implementation limits, not a live approval**.
2. **Owner and purposes**: owner `FLOW` and the four purpose labels in §1 are accepted.
3. **R8**: simplified for this slice. Any `BETWEEN` record with a null block time makes the window `AMBIGUOUS_TIMESTAMP`, and neighbour or same-slot inference is deferred.
4. **Exactly-once accounting**: each owned `seq` appears exactly once in the dispatch records, the claimed exchanges and the final session ledger. Missing entries and duplicates fail, and unrelated session entries remain permissible (§1, item 5).
5. **No overlap and order**: overlapping operations are refused, and the bootstrap must precede the enumeration if it is used (§2.1).
6. **Bounded waiting**: waiting behind unrelated session work is bounded by the operation's deadline. Deadline or cancellation sets a sticky refusal, so a queued owned request can never dispatch later, and cleanup affects only owned work (§2.2, §2.3).
7. **Decision boundary**: after cleanup, one guarded clock read, then the actual cancellation state, then the immutable result with no further `await` (§2.4).
8. **Specification evidence**: Agave `27e36edc8ae4a2af48a75fdfdda74b5e369b15c3`, recorded without any claim about the provider's version (§3).

## 12. Status

**Offline implementation accepted by independent review through `e96966d2429fc5f19bf2f9a9c19d3ccb7d6c9807`**, and integrated into `main` by fast-forward (both CI verification jobs passed on the branch and on `main`, and the real pin check gives `PIN_OK`). The five commits are:

- the pure analyzer (`a8dd60a`);
- the bounded collector (`a783255`);
- the exact runner-pin paths (`0f58328`);
- a review-fix commit for the four blockers found on `0f58328` (`eee53cf`, §13);
- a review-fix commit for the session-state blocker found on `eee53cf` (`e96966d`, §13).

The acceptance is of an **offline, unwired** implementation. It is not a live approval: the limits in §2 remain offline implementation limits, and any live use needs a reviewed request profile, an operator packet and explicit operator approval. Sealing and observation linkage are proposed separately in the [slice 2 contract](cpmm-history-evidence-step7-slice2-contract.md). Every test is synthetic and offline. No provider request, credential load, operator command or live run has been made or is authorized. All qualification flags remain `false`, and CPMM stays excluded from admission.

## 13. Implementation notes and limitations (slice 1)

**As implemented**, where this differs from or adds to the contract text above:

- **Decision boundary order** (§2.4, as clarified in review): the ledger and evidence reads come first, then one guarded clock read, then the actual cancellation state, then the deadline against that same clock read, then the actual session state, then the frozen result. There is no `await` after cleanup.
- **Deadline at the boundary** (review blocker 1): success is possible only if the boundary clock read is strictly before the operation's absolute deadline. A read at or after it adds `DEADLINE_EXPIRED`. The 5,000 ms cleanup grace bounds cleanup only; it never extends the time in which success is allowed. Earlier failures keep first place.
- **Session state at the boundary** (review of `eee53cf`): after the guarded clock read, the collector reads `session.isOpen()`. A session that another owner stopped, or that is otherwise not open, prevents success with `SESSION_STOPPED`. That covers a stop from the final response observer, during cleanup, or during the final clock read. A throwing accessor counts as not open. Earlier failures keep first place, and every claimed exchange stays retained. The collector only reads the session state: cleanup remains owned-only, and the collector never stops the shared session.
- **Response accounting** (review blocker 2): before any body is parsed, the pure analyzer checks every bootstrap, cutoff and page exchange against what the accepted bounded reader (`PaperRequestSession` over `readBoundedStream`) can produce. Any other shape is `ACCOUNTING_INVALID`:
  - `maxResponseBytes` equals the request kind's cap (65,536 bytes for pages and the bootstrap, 4,096 for `getSlot` and `getBlockTime`);
  - `COMPLETE`: a `Buffer` within the cap, `observedBodyBytes` equal to its length, `bodyComplete` true, no error and a status;
  - `PARTIAL_OVERFLOW`: exactly the cap retained, more than the cap observed, `bodyComplete` false and `RESPONSE_TOO_LARGE`;
  - `NOT_READ`: no body and no count, `bodyComplete` false and a recorded error.

  Legitimate overflow still gives `RESPONSE_LIMIT_EXCEEDED`, unread responses give `TRANSPORT_ERROR` or `HTTP_ERROR`, and an empty `COMPLETE` body reaches the parser.

- **Chronology** (review blocker 3): each exchange's timestamps must be safe non-negative integers, with completion at or after dispatch. Each exchange after the first must be dispatched at or after the previous exchange's completion (the requests are sequential), and at least `MIN_SOLANA_RPC_PACING_MS` (2,500 ms) after the previous dispatch. Equality is allowed at each boundary. A violation is `CHRONOLOGY_INVALID` or `PACING_INVALID`. Increasing sequence numbers alone are not accepted as chronology. The page-before-cutoff rule keeps its own detail, `PAGE_DISPATCHED_BEFORE_CUTOFF`.
- **Where these failures appear**:
  - on the cutoff pair: `CUTOFF_FAILED` with `INVALID_SOURCE_CUTOFF` and detail `CUTOFF_SLOT:<code>` or `CUTOFF_BLOCK_TIME:<code>`;
  - on a page: the new outcome `EXCHANGE_INVALID` with detail `PAGE_<k>:<code>`;
  - on the bootstrap: `EXCHANGE_INVALID` with the bare code.
- **Retention** (review blocker 4): `result.exchanges` holds every owned exchange claimed before the decision, once each and in dispatch order. That includes exchanges that cancellation, the deadline or another failure kept the analysis from using. They are audit evidence only: `usable` stays false whenever there is a failure. `result.unclaimedDispatches` lists each owned dispatch without a claimed exchange, as `{ kind, seq, jsonRpcId, dispatchedAtMs, reason }`, where the reason is one of:
  - `NOT_SETTLED`: the session ledger had not completed it at the decision, so the evidence is genuinely unsettled;
  - `EVIDENCE_NOT_CLAIMED`: it completed but nothing was claimed;
  - the claim issue (`EVIDENCE_ENTRY_MISMATCH:<field>` or `EVIDENCE_BODY_MISMATCH`).

  Queued requests that were never dispatched appear in neither list.

**Limitations** (unchanged by the fixes unless stated):

- **Internal consistency only.** The accounting and chronology checks confirm that a record is consistent with the accepted reader and the session clock. They cannot prove that the bytes or timestamps are what a provider actually sent. When exchanges are re-analyzed offline they are supplied evidence.
- **Pacing floor.** The pacing check uses the 2,500 ms floor, not a larger pacing a session might be configured with. Spacing between the bootstrap and the enumeration is not checked by the pure analyzer, because the two are analyzed separately. The session still enforces lane pacing at dispatch.
- **Loose status check.** The accounting check requires an integer HTTP status from 0 to 999, not a specific status class. The transport classes above still decide the outcome.
- **Not sealed.** Retained exchanges are in-memory copies only: nothing is sealed, persisted, logged or credential-scanned in this slice (slice 2).
- **Two accepted mutation survivors** carry over from `a783255`: "usable ignores the cutoff outcome" in the analyzer, and "no sticky refusal" in the collector. Both were judged equivalent under the current call paths.
- **Never run against a provider.** The collector has run only against synthetic scripted fetches with fake timers.
