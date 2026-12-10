# CPMM Active-Window V5 History Retrieval: Contract and Test Matrix (Revision 5.3d)

**Status: revision 5 is accepted for design (review, 2026-12-09). Revision 5.2 records the
operator's parameter and evidence decisions. Revision 5.3 records the operator's clarifications
and the offline implementation's choices. Revisions 5.3a to 5.3d record the CI candidate's
verifier corrections. All five are for review.**

- **Implementation is offline only.** S0–S6 and S8 of the [implementation plan](cpmm-v5-implementation-plan.md) (§12 there) were merged into `main` at `1273b29` by fast-forward through [PR #3](https://github.com/whojosegonzalez/NeXusTrade-TopG/pull/3) (`v5-offline-foundation`) on 2026-12-10 (UTC), with CI green on Windows and Ubuntu (PR run `48447219683`, push run `48449888894`; plan §17). The handoff integration (S7) is deferred. A new packet and any live request remain separate decisions. No request is made or approved.
- **V4 stays the path for the first qualifying capture.** Its profile, its limits (`ac8d7f1f…1ae4`), its composition and its manifest are unchanged by this document. **V5 live mode stays disabled:** the CLI refuses `--profile v5`.
- **D22:** the V5 design is accepted, and revision 5.2 fixes its parameters and the handoff's admission (§11). Adopting V5 for capture stays open.
- **Line numbers** this document cites in existing code, such as `PaperRequestSession.ts`, are at `9cc5078`, as in the plan, and are not renumbered for `1273b29`.

**Revision 5.3d (2026-12-09), a record the transitions and the ledger disagree on.** The
operator's correction to the verifier (report-only), with the scheduler's semantics kept: queued
work keeps the tracker busy, and a close-time `HISTORY_TRACKER_RESERVED` needs a `PENDING` record.

- **Complete transitions with no record, beside a tracker exchange, establish nothing.** The transitions show no call that wrote a record for the signature (none at all, or only calls the ledger refused), yet the ledger holds a tracker exchange for it. The record's state is then not established, whatever the exchange's times: every close claim about the signature is `RECORDED_ONLY` (§8.4).
- **Complete transitions with no record and no exchange** still rule the record out.
- **The ledger fallback is for truncated or missing transitions only.** The call may lie beyond the prefix, so an exchange in flight shows the record pending.
- **Record finalization in the definitions and rows.** §4.2's definitions, the close table, and V5-T41, V5-T51 and V5-T52 now state it. When an exchange was dispatched, its completion and the owner's `RECORDED` settlement bound the record's finalization. V5-T51 gains case (vi), the failed response that completed before `C` with its record still `PENDING`.

**Revision 5.3c (2026-12-09), close-time reservations.** The operator's correction to the
verifier (report-only). It also records what the scheduler always did, which §4.2's definitions had
stated differently:

- **The close classification's "pending" is the scheduler's own test** (`trackerPending`): the signature's resolution record is `PENDING` (§4.2 definitions, §8.4).
  - **Queued owner work is not a reservation.** The account call at `DIRECT_ACCOUNT_START` or `DEQUEUED_ACCOUNT_START` writes the record. A notification still queued (`ENQUEUED`) has none, although it keeps the tracker busy (§4.1 condition 4). Before revision 5.3c, §4.2 counted `ENQUEUED` as reserved; the scheduler never did.
  - **HTTP completion does not end it.** The record turns final after the adapter's exchange has ended.
  - **Owner settlement bounds it.** The owner settles the notification (`ACCOUNT_SETTLED`, outcome `RECORDED`) only after the record is final.
  - A call the ledger refused (`INVALID`, `CAPACITY_REFUSED`) writes no record.
- **What the sealed evidence supports at a time `t`:**
  - **Pending:** the record was written before `t`, and an exchange for it is still in flight at `t` (or never completed).
  - **Not pending:** before the account call, after the `RECORDED` settlement, or no record at all (complete transitions only).
  - **Not established:** between the exchange's end and the settlement, which the evidence does not time; a settlement, exchange end or account call in `t`'s millisecond; a truncated prefix, a duplicate first call, or a missing time or outcome. With the transitions truncated or missing, an exchange in flight still shows the record pending.
- **The tiers follow** (§8.4): `VERIFIED` or `UNSUPPORTED` when the bracket decides; otherwise the recorded close time decides, and `RECORDED_ONLY` where it is not established.
  - So a failed response that completed before the close, with the owner still settling, leaves `HISTORY_TRACKER_RESERVED` `RECORDED_ONLY`, never `UNSUPPORTED`. A `HISTORY_CAP` or `HISTORY_NOT_REACHED` claim for it is not `VERIFIED` either.
  - A failure settled before `C`'s bracket gives `HISTORY_CAP` or `HISTORY_NOT_REACHED` `VERIFIED`, as V5-T51 (ii), (v) and V5-T52 require.
- **This corrects the item revision 5.3b found.** Usable evidence still uses the HTTP completion.

**Revision 5.3b (2026-12-09), the yield classification.** The operator's correction to the
verifier (report-only; no accepted rule changed):

- **Tracker idleness is judged through owner settlement** (§4.1 condition 4, §8.1, §8.4). The scheduler's idle test is the connection owner's own queued and outstanding counts, which last until the owner settles each account. The verifier now uses the sealed owner transitions the same way.
  - Each notification is busy from `ENQUEUED` or `DIRECT_ACCOUNT_START` until `ACCOUNT_SETTLED`, `ACCOUNT_REJECTED`, `ACCOUNT_THREW` or, while queued, `ABANDONED`.
  - A tracker exchange's HTTP completion does not end it. HTTP completion stays the exchange's completion time for usability, holds and the timing report.
- **Three outcomes for a time `t`:**
  - **Busy:** an owner interval or a tracker exchange strictly covers `t`. A yield is `CONSISTENT`, and a history dispatch is `HISTORY_DISPATCH_WHILE_TRACKER_BUSY`.
  - **Ambiguous:** one only starts or ends in `t`'s millisecond, so the sealed evidence does not order it against the yield. A yield is `RECORDED_ONLY`, and a dispatch is no finding.
  - **Idle:** otherwise, with complete transitions. A yield is `UNSUPPORTED`.
  - With truncated or missing transitions, idleness cannot be shown: a yield not covered by a tracker exchange is `RECORDED_ONLY`.
- **This corrects two false findings.** A yield after the tracker's HTTP response but before the owner settled, and a yield in the millisecond of a zero-latency exchange, were both marked `HISTORY_CLAIM_UNSUPPORTED:YIELD`. The second is the item revision 5.3a found.
- **Found, corrected in revision 5.3c.** The reservation check of the close classifications ended a reservation at the first of the HTTP completion and the owner's end, while the scheduler's test is the resolution record's `PENDING` state.

**Revision 5.3a (2026-12-09), the corrected CI candidate.** The operator's corrections to the
verifier (report-only; no accepted rule changed):

- **A tracker copy is judged from its sealed response** (§5.1, §8.1, §8.4).
  - The verifier reads the observation bundle's sealed tracker responses through the manifest digest the result records. It reads them only when the observation is verified.
  - A tracker copy is usable only when its complete HTTP `200` response is a transaction whose first signature is the requested one.
  - A null result, an RPC error or another signature is not usable. For `DUPLICATE_OF_TRACKED`, the tracker's copy is then `FAILED` and `copyUsed` is `HISTORY`: history's valid copy wins. A `HISTORY_COVERED` claim resting on it is `UNSUPPORTED`.
  - A sealed body that is missing, redacted or unavailable proves nothing. The copy is `UNVERIFIED`, `copyUsed` is `HISTORY`, and a covered claim resting on it is `RECORDED_ONLY`.
- **Check 8 counts reservations as well as dispatches** against `22 − H` (§9).
  - Reservations come from the observation's sealed resolution-ledger records. Every adapter fact counts, except those given before a reservation: `INVALID_NOTIFICATION`, `INVALID_GATE`, `DUPLICATE_NOTIFICATION` and `TRACKING_CAPACITY_REACHED`.
  - Owner transitions are not used: they do not separate a capacity refusal from a reservation.
  - The findings are `TRACKER_CAPACITY_EXCEEDED:DISPATCHES` and `TRACKER_CAPACITY_EXCEEDED:RESERVATIONS`. Both refuse.
- **A verified count is kept apart from truncated evidence.** The report's `derived.trackerReservations` gives `evidence`, `count`, `lowerBound` and `upperBound`.
  - `VERIFIED`: every fact is known and every dispatch has its reserving record. `count` is exact.
  - `TRUNCATED`: a fact is unknown (pending, or the adapter threw), or a dispatch has no reserving record. `count` is null and only the bounds are given.
  - `UNAVAILABLE`: no records. The lower bound is the distinct dispatched signatures.
  - A lower bound over the capacity is an established excess and refuses. A count that could exceed it (an upper bound over, or none) is unavailable coverage, `TRACKER_RESERVATIONS_TRUNCATED` or `TRACKER_RESERVATIONS_UNAVAILABLE`. It is never reported as within the capacity.
- **Kept:** the three shared history pins in every plan, the reviewed runner pin, every refusal check, V5 live mode disabled, and V4 as the path for the first qualifying capture.
- **Found, corrected in revision 5.3b.** A yield in the same millisecond as a tracker exchange that starts and ends at that millisecond was marked `HISTORY_CLAIM_UNSUPPORTED:YIELD:<n>`. It did not refuse, and coverage stayed `AVAILABLE`.

**Revision 5.3 (2026-12-09), with the offline implementation.** The operator's clarifications:

- **R3's identity check applies to transaction results only** (§9). It checks a response body that was sealed as read and is complete, with HTTP `200`, whose JSON-RPC result is a transaction.
  - The transaction's first signature must be `requestedIdentity`. A different or missing signature is `RETRIEVAL_LEDGER_ENTRY_ALTERED:<seq>:responseIdentity`.
  - A complete HTTP error, an RPC error and a null result are not identity-checked. They keep their own dispositions, `HTTP_ERROR`, `RPC_ERROR` and `NOT_FOUND` (§8.1).
- **An unavailable verified ledger is unavailable coverage.**
  - When the observation's session ledger is not verified, the binding is not judged. History coverage is `UNAVAILABLE` (`RETRIEVAL_LEDGER_UNAVAILABLE`), with no R1 or R2 finding.
  - A verified ledger with zero history entries is judged: R5 applies, and coverage can be `AVAILABLE`.
  - Each case has its own regression.
- **A synthetic V5 run with security present,** beside the absent-security case, exercises the provider-lane and qualification checks V5 inherits from V4.
- **Kept:**
  - the `22`-retrieval ceiling (tracker capacity `22 − H`);
  - history out of the one-minute reconciliation;
  - V4 as the path for the first qualifying capture;
  - V5 live mode disabled;
  - the handoff's S1 admitting version `4` only.

**The implementation's choices, for review** (no accepted rule changed):

- **History coverage has three states.**
  - `REFUSED` when any refusing finding exists: §8.5's list, the §9 binding checks, R1–R5, or a failure inside the verifier (`HISTORY_VERIFIER_THREW`).
  - Otherwise `UNAVAILABLE` when the evidence to judge is missing: `RETRIEVAL_LEDGER_UNAVAILABLE`, `DECISION_NOT_CAPTURED`, `HISTORY_SET_UNAVAILABLE` (no sealed bootstrap page) or `HISTORY_WINDOW_UNBOUNDED`.
  - Otherwise `AVAILABLE`.
- **`HISTORY_WINDOW_UNBOUNDED`.** With no acknowledgement time in the decision state or the lifecycle, and history entries in the ledger, the window cannot be judged. That is unavailable coverage, not `HISTORY_DISPATCH_OUTSIDE_WINDOW`.
- **Report-only (H6).** The history verification is reported beside the result's status, codes, recomputed section and Q, and never changes them.
- **Q for version `5`** is V4's classifier, applied unchanged to the result read as version `4`. The classifier itself still refuses version `5`, as its existing test requires.
- **The `RETRIEVAL` bundle is sealed once, after the run ends.** Its role is `ABSENT` only with a reason, and an absent bundle gives `RETRIEVAL_BUNDLE_MISSING`, so history coverage is refused. The reasons are:
  - `BOOTSTRAP_PAGE_UNREADABLE`: no scheduler was built;
  - `NOT_REACHED`: the run ended first;
  - `SEAL_REFUSED:<code>`.
- **V5 requires the security retrieval and the provider credential.** The setup refusals are `PROFILE_V5_REQUIRES_SECURITY_RETRIEVAL` and `PROFILE_V5_REQUIRES_PROVIDER_CREDENTIAL`. The absent-security case is a security role that is `ABSENT` at run time.
- **Ledger-only fallback.** With truncated or missing owner transitions, the busy check (§8.1) uses the ledger alone. Its finding is labelled `HISTORY_DISPATCH_WHILE_TRACKER_BUSY:<seq>:LEDGER_ONLY`, recorded only.
- **Not reported in this version:** `trackerCapacityRefusals` and `queueWaitTimeoutOverlapMs` (§8.2) are `NOT_REPORTED_IN_THIS_VERSION`. The verifier does not yet derive them from the sealed bytes.
- **The CLI is unchanged.**
  - The existing parser refuses `--profile v5` ("--profile must be v1, v2, v3 or v4"), with or without `--live`, before anything loads. Existing tests pin that text.
  - So IR-5's `PROFILE_NOT_ADOPTED` code and offline `--profile v5` planning are not implemented.
  - V5 runs only through the composition API, in tests.

**Revision 5.2 (2026-12-09).** The operator's decisions:

- **History timeout `5,000 ms`** (`history.requestTimeoutMs`).
- **Dispatch margin `20,000 ms`** (`history.dispatchEndBeforeEnumerationMs`), a constant separate from the timeout, so `historyDispatchEnd = E − 20,000 ms`.
  - It is sized as one on-time hold (`5,000`), plus the owner's four outstanding tracker requests at the pacing interval (`4 × 2,500`), plus `5,000 ms` for late callbacks.
  - It lowers exposure, but establishes nothing: attribution stays `NOT_ESTABLISHED` (§5.3).
- **No return of unused slots** (`history.returnUnusedToTracker false`). The tracker's capacity `22 − H` is constant for the epoch.
- **V4-only handoff admission.** S1 admits result manifest version `4` only. A version `5` result is refused `MANIFEST_VERSION_UNSUPPORTED` until a separate decision (§9).
- **A separate `RETRIEVAL` bundle,** whose entries the V5 result verifier binds one-for-one to the verified observation session ledger (§9).
  - The observation link schema is unchanged. The bundle is not an observation-linked role, and the observation verifier is not changed.
  - New cases: V5-T54 (missing), V5-T55 (extra), V5-T56 (altered) and V5-T57 (zero dispatches).
- **Matrix corrections:**
  - V5-T38 now dispatches inside the exclusive window, at `E − 30,000 ms`.
  - V5-T43 tests the timeout independently of the dispatch cutoff.

**Accepted for design (2026-12-09).** The operator recorded revision 5 as accepted for design, and
kept:

- **observed-only timing:** the report holds waits, holds, overlap and dispatch slack, and causal attribution is `NOT_ESTABLISHED` in the first version (§8.2, §8.3);
- **tracker-idle-first selection** (§4.2);
- **the charged-dispatch budget `H`** (§3);
- **the frozen V5 profile binding,** with every history constant inside `limits.history` (§9).

The rest of revision 5 is the design basis for implementation review.

**Implementation plan (2026-12-09, for implementation review):** the [implementation plan](cpmm-v5-implementation-plan.md).

- It maps entry points, steps and test rows. Its D22 defaults were decided in revision 5.2.
- Revision 5.2 adopts its choice IR-1 (the separate `RETRIEVAL` bundle, §9) and IR-2 (the session's generic refusal name, §4.3), with the one-for-one ledger binding in the V5 result verifier instead of a linked observation role.
- The plan's revision of 2026-12-09 records the S0 and S1 results and the source pins a commit would refresh.

**Revision 5.1 (2026-12-09), before implementation review.** It adds clarifications and test rows
and changes no accepted rule. It adds one conformance finding with no status effect,
`HISTORY_ATTEMPT_AFTER_BUDGET`, and turns three dispositions into annotations.

- **T50's close cases are split into V5-T51.**
  - A tracker retrieval still pending at `C` is `HISTORY_TRACKER_RESERVED`, whatever the budget or time.
  - A failure that settled before `C`, which history could not retrieve, is `HISTORY_NOT_REACHED` when the window ended first and `HISTORY_CAP` when the budget was spent.
  - No history dispatch happens at or after `historyDispatchEnd`, so `H` charged dispatches mean the budget ran out first. The charged-dispatch count at `C` therefore decides (§4.2).
  - Revision 5's T50(iv), a yield with the budget already spent, cannot occur: history stops after the `H`-th dispatch. Its budget cases move to V5-T51 and V5-T52, without a yield.
- **An exhausted budget makes no lane attempt.** After the `H`-th dispatch, history makes no further lane entry, pacing wait, yield or refusal. The remaining signatures are classified at `C` only, and the verifier's `HISTORY_CAP` needs no recorded attempt (§4.2, §8.4). New case: V5-T52.
- **A duplicate's copy selection is stated exactly** (§5.1, §8.1, §8.5).
  - For the extended (five-minute and disposal) windows: the tracker's copy is used when it is usable by `D`, and otherwise history's copy when that is usable by `D`.
  - `W` uses tracker evidence only.
  - New case: V5-T53, where history completes by `D` and the tracker completes after `D`.
- **Dispositions and annotations.** `DUPLICATE_OF_TRACKED`, `RETRIEVED_IN_W` and `RETRIEVED_OUTSIDE_WINDOWS` become annotations on `RETRIEVED`, so each dispatched signature keeps exactly one disposition (§8.1).
- **Unchanged:**
  - the report-only scope (H6);
  - every threshold;
  - every strategy-input refusal, including D10's (`REFUSED: MISSING_MAX_SINGLE_DISPOSAL`);
  - the pending quiet-window, no-target and failed-transaction refusals.

**Revision 5 (2026-12-09), after the operator's paired shared-pause run:**

- **The timing report is narrowed to observations:** waits, holds, overlap with holds, and dispatch slack (§8.2).
  - **Causal attribution is `NOT_ESTABLISHED` in the first version** (§8.3). That covers history's contribution to any wait, to the enumeration's start, and to the cutoff, capacity, the owner queue or qualification.
  - **The case.** The operator ran a paired offline test with the real session. A shared `30 ms` host pause gave V5 zero dispatch slack and `2,450 ms` of lane wait; V4 waited `30 ms`, so the paired difference was `2,420 ms`.
  - **Why revision 4's lower bound is withdrawn.** Its "established lower bound", the `2,450 ms` of the wait inside the hold, overstated that difference, because the pause also delayed V4.
  - **Lab C10 reproduces it:** V5 slack `4`–`13 ms`, hold overlap `2,441`–`2,442 ms`, paired difference `2,415`–`2,425 ms`. New case: V5-T49.
  - **Removed from the report:**
    - `historyOnlyDelayMs`, `historyHeldPortionMs` and the enumeration upper bound;
    - conditions (a)–(f);
    - the schedule tolerance;
    - the `NONE`/`POSSIBLE`/`ESTABLISHED` effect records.
  - **Paired differences (C7–C10) stay lab results.** They are never report fields.
- **Tracker-idle-first selection is adopted for the design** (§4.2).
  - History selects a signature only while the tracker is idle. In the `refusal` callback, the tracker-idle condition now comes first.
  - If the tracker reserves the signature, or takes any other work, during history's pacing wait, history yields (not charged) and checks again after the tracker settles.
  - Then a successful tracker retrieval is covered, and a failed one stays eligible for history within the dispatch window and the charged-dispatch budget.
  - Run-time pending skips, and with them revision 4's order 2, no longer exist.
  - New case: V5-T50, for both outcomes. V5-T47 now checks that a claimed run-time pending skip is unsupported. A new sealed check confirms that history never dispatched while a tracker resolution was outstanding (§8.1).
- **Kept:**
  - the frozen profile binding, with the selection rule now in `limits.history` (§9);
  - the charged-dispatch budget `H`;
  - field statuses from sealed facts and `VERIFIED` classifications only.

**Earlier revisions, kept:**

- **Revision 4:** history creates waits exposed to late callbacks (C9); the shared definitions of pending evidence and a completed failure; classifications judged over sealed brackets.
- **Revision 3:** late callbacks lengthen holds (C8); `H` as a budget, with evidence checked before the cap; the history constants inside `limits.history`; the close in the enumeration-start step.
- **Revision 2:** the window's exclusive end checked at the dispatch timestamp; `TOTAL_WAIT` labels; the top-level V5 profile binding; history kept out of the one-minute reconciliation.

**What this is.** The Step 8 design (§3.9.4, §3.9.6) proposed V5 history retrievals for the
five-minute and disposal windows. This contract replaces its timing with measured behaviour and
specifies:

- the dispatch, selection, close and charging rules;
- the effects on the V4 tracker and on the enumeration;
- window membership;
- what the verifier observes and can verify;
- the profile binding.

Its definitions of the windows and report fields are the accepted §3.9.1–§3.9.5 rules, unchanged.

## 1. What the existing lane does (measured offline)

**The code.** All `SOLANA_RPC` requests go through one `PaperRequestSession` lane:

- **Serialized through response completion.** Each `dispatch` waits for the previous request's whole exchange, response body included (`PaperRequestSession.ts:495–501`). It releases the lane only after the exchange (`:551–553`). Lane `maxConcurrent` is `1`.
- **Paced dispatch to dispatch, by a timer only when needed.** The minimum spacing is `2,500 ms` (`:503–510`). The wait is a session timer (`sleep`, `setTimer`, `timers.setTimeout`, `:428–438`), armed only when the remaining wait is positive.
- **Timed out per request:** the stricter of the session's `requestTimeoutMs` (`10,000` in V4) and the request's own `timeoutMs` (`:549`, `:568–571`).
- **Ended or resumed only by a callback that actually runs.** A timeout, a linked abort or a pacing wait ends when its callback runs.
  - The ledger stamps `dispatchedAtMs` at dispatch, and `completedAtMs` when the exchange actually ends (`:677`).
  - The ledger does not record the timeout in force, whether a pacing timer was armed, or any host pause (`:114–129`).
- **Charged at dispatch only** (`:520–539`). A refusal before dispatch is never charged and writes no ledger entry (`:486–490`).
- **Two clock reads around the last check.** The owner's `refusal` callback runs (`:514–515`) before the session reads the clock for the dispatch timestamp (`:516`).

**The labs.** Five scripts drive the real session with V4's session limits, an in-process fake
transport and `fetch` replaced by a thrower. No request left the machine.

- `.tmp/v5-timing-lab/lane-hold-check.ts` (`898f65a7…04a2`): C1–C5.
- `.tmp/v5-timing-lab/boundary-and-indirect-check.ts` (`35d98a02…9e00`): C6–C7.
- `.tmp/v5-timing-lab/late-callback-check.ts` (`4f853ae0…c77d`): C8, run twice.
- `.tmp/v5-timing-lab/pacing-callback-check.ts` (`c6030f22…b64d`): C9, run twice.
- `.tmp/v5-timing-lab/host-pause-check.ts` (`684d0307…d2fd`): C10, run twice.

| Case    | Injected                                                                                                                                                                                                                                | Measured                                                                                                                                                                                                                                                                                                                                                     |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C1      | a `7,000 ms` history response; a tracker request `108 ms` after the history dispatch                                                                                                                                                    | the tracker dispatched **`6,900 ms`** after submission; `maxConcurrent` `1`; both charged                                                                                                                                                                                                                                                                    |
| C2      | as C1, with a `5,000 ms` history timeout                                                                                                                                                                                                | history `REQUEST_TIMED_OUT` at `5,011 ms`, **charged**; the tracker waited `4,902 ms`                                                                                                                                                                                                                                                                        |
| C3      | a history request queued behind a `3,000 ms` tracker request, then closed                                                                                                                                                               | refused `HISTORY_CLOSED` at the head: **not charged**, no ledger entry                                                                                                                                                                                                                                                                                       |
| C4      | an in-flight history request aborted `1,000 ms` after dispatch                                                                                                                                                                          | `REQUEST_ABORTED`, **charged**, released `0 ms` after the abort                                                                                                                                                                                                                                                                                              |
| C5      | history completing after a `D` fixed while it was in flight                                                                                                                                                                             | completed `1,003 ms` after `D`, **charged**                                                                                                                                                                                                                                                                                                                  |
| C6      | a clock that advances `1 ms` per read; an owner `refusal` comparing its own read with an exclusive deadline                                                                                                                             | the last `refusal` read was `deadline − 2` and passed; the dispatch was stamped **exactly at the deadline** and **charged**                                                                                                                                                                                                                                  |
| C7      | **Paired.** A tracker notification at `E − 5,900 ms` with a `2,000 ms` response. V5 only: history at `E − 6,000 ms` with a `4,900 ms` response                                                                                          | V5's enumeration dispatched **`1,403 ms`** later than V4's (the operator's case: `3,999 ms`)                                                                                                                                                                                                                                                                 |
| C8      | **Paired, late timeout and close.** V5 only: history at `E − 5,100 ms`, with a `5,000 ms` timeout whose callback runs `2,000 ms` late, and no response. Three tracker notifications follow                                              | **Late close:** observed hold `6,303`–`6,314 ms`; enumeration `6,261`–`6,262 ms` later than V4 (the operator's case: `6,200 ms`).<br>**Close in the enumeration-start step:** hold `5,107`–`5,115 ms`; enumeration `5,053`–`5,070 ms` later                                                                                                                  |
| C9      | **Paired, late pacing.** V5 only: history at `E − 5,100 ms` with a `100 ms` response. In both runs, a tracker notification `50 ms` later with a `6,000 ms` response. V5's pacing callback runs `1,500 ms` late; V4 arms no pacing timer | **Late:** observed hold `2,500 ms`; the tracker's slack `1,507`–`1,509 ms`; enumeration `3,940`–`3,943 ms` later, **more than the hold** (the operator's case: `4,000 ms`).<br>**On time:** slack `3`–`5 ms`; enumeration `2,447 ms` later                                                                                                                   |
| **C10** | **Paired, shared host pause.** V5 only: history with a `100 ms` response. In both runs, a tracker request `50 ms` later, after which the host blocks synchronously for `30 ms`                                                          | **V4:** tracker lane wait `30 ms`, slack `30 ms`.<br>**V5:** lane wait `2,445`–`2,455 ms`, slack `4`–`13 ms`, hold overlap `2,441`–`2,442 ms`: the pause was absorbed inside the wait.<br>**Paired difference:** `2,415`–`2,425 ms`, **less than the hold overlap.** The operator's case: zero slack, `2,450 ms` against `30 ms`, a difference of `2,420 ms` |

**Real response times.** The `27` sealed `getTransaction` exchanges took `88`–`126 ms`, with no
errors.

## 2. Limits (the V5 delta, for review)

| Item                                                                                                                  | V4                                                             | Proposed V5                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP attempts; `SOLANA_RPC` attempts                                                                                  | `34`; `32`                                                     | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Reserved; security                                                                                                    | `8`; `2`                                                       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Transaction retrievals                                                                                                | `22`, all tracker (`adapter.maxTrackedSignatures`)             | `22` in total: at most `H` charged history dispatches, and a tracker capacity of `22 − H`                                                                                                                                                                                                                                                                                                                                                                       |
| `history.maxDispatches`                                                                                               | —                                                              | `8`. `H = min(8, size of the history set)` is a **budget of charged history dispatches**, not a rank prefix (§3)                                                                                                                                                                                                                                                                                                                                                |
| `history.selectionLookbackMs`                                                                                         | —                                                              | `240,000`, back from the bootstrap page's completion (§3)                                                                                                                                                                                                                                                                                                                                                                                                       |
| `history.requestTimeoutMs`                                                                                            | —                                                              | `5,000` **(decided, revision 5.2)**. The session's `10,000` is not used for history                                                                                                                                                                                                                                                                                                                                                                             |
| `history.dispatchEndBeforeEnumerationMs`                                                                              | —                                                              | `20,000` **(decided, revision 5.2)**, its own constant, not derived from the timeout. The dispatch window is `[tAck, historyDispatchEnd)`, where `historyDispatchEnd = E − history.dispatchEndBeforeEnumerationMs = tAck + 45,000 ms` and `E = tAck + 65,000 ms` is the planned enumeration start (`cpmm-active-window-composition.ts:1172`). **Both ends are checked against the dispatch timestamp** (§4.3). The window holds about `18` paced dispatch slots |
| `history.close`                                                                                                       | —                                                              | `AT_ENUMERATION_START`: in the step that submits the enumeration's first request, or when the observation hook ends, whichever is first (§6)                                                                                                                                                                                                                                                                                                                    |
| `history.maxOutstanding`                                                                                              | —                                                              | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `history.selectOnlyWhenTrackerIdle`                                                                                   | —                                                              | `true`: history enters the lane, selects and dispatches only while the tracker is idle. In the `refusal` callback, the tracker-idle condition is checked first (§4.2)                                                                                                                                                                                                                                                                                           |
| `history.retryCompletedTrackerFailures`                                                                               | —                                                              | `true`                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `history.returnUnusedToTracker`                                                                                       | —                                                              | `false` **(decided, revision 5.2)**                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Where the history constants live                                                                                      | —                                                              | **all inside the V5 limits object as `limits.history`,** so the profile digest covers them (§9)                                                                                                                                                                                                                                                                                                                                                                 |
| Session change                                                                                                        | —                                                              | a per-request exclusive `dispatchBeforeMs` and an inclusive `dispatchNotBeforeMs`, compared with the dispatch timestamp before charging (§4.3)                                                                                                                                                                                                                                                                                                                  |
| Pacing, other timeouts, owner queue (`4` outstanding, `8` queued, `20,000 ms` wait), decision age, lifetime, recorder | V4 values                                                      | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| New exchange purpose                                                                                                  | —                                                              | `CPMM_HISTORY_GET_TRANSACTION` (owner `FLOW`, lane `SOLANA_RPC`)                                                                                                                                                                                                                                                                                                                                                                                                |
| New sealed evidence                                                                                                   | —                                                              | a separate `RETRIEVAL` bundle holding the history exchanges and the history scheduler record, `history-scheduler.json` (§8.4), present in every V5 result, also with zero dispatches (§9)                                                                                                                                                                                                                                                                       |
| Result manifest                                                                                                       | version `4`; profile checked through the security role's check | version `5`, with a top-level profile binding and the `RETRIEVAL` bundle's digest (§9)                                                                                                                                                                                                                                                                                                                                                                          |
| Observation evidence                                                                                                  | V4                                                             | unchanged: the observation manifest, its link schema, its linked roles (`BOOTSTRAP`, `ENUMERATION`) and its verifier. History exchanges appear there only in the counted other exchanges and the session ledger, as any other purpose does today                                                                                                                                                                                                                |
| Handoff admission (S1)                                                                                                | version `4`                                                    | version `4` only **(decided, revision 5.2)**. Version `5` is refused `MANIFEST_VERSION_UNSUPPORTED`                                                                                                                                                                                                                                                                                                                                                             |

## 3. The history set and the dispatch budget `H`

**The history set** comes from the bootstrap page only. It is the records with `err` null, newest
first, down to (not including) the first record whose known block time is earlier than the bootstrap
page's `completedAtMs − 240,000 ms`. Rank `1` is the newest.

- **Null block times:** a record with a null block time above that point is included. Its window membership is decided later (§7).
- **Failed records** are never retrieved. They invoke the pending failed-transaction policy wherever their membership is established (D23).
- **Why the bootstrap completion:** it precedes `tAck`, so the lookback covers at least as much as one from `tAck`.

**`H`, the dispatch budget.** `H = min(8, size of the history set)`, fixed when the bootstrap page
anchors, before the subscription.

**What `H` counts.** `H` limits **charged history dispatches**: ledger entries, whatever their
outcome. It does not select a fixed prefix of ranks.

- A signature skipped because it has usable tracker evidence (§4.2) costs nothing, and history moves on to the next rank.
- A signature whose tracker retrieval failed is eligible like any other, and costs one dispatch if history retrieves it.
- A signature is capped only when `H` dispatches were already charged and, at the close, it had neither usable nor pending evidence (§8.4).

**The tracker's capacity** is `22 − H` for the epoch (`14` to `22`). Unused budget is not returned
(decided in revision 5.2: `returnUnusedToTracker` `false`).

## 4. Dispatch rules

### 4.1 Timing conditions (early checks)

A history request may enter the lane only when all of the following hold. The same checks run in
the session's `refusal` callback after any pacing wait and before dispatch, **with condition 4
first.** They are early checks; the authoritative window check is §4.3.

| #   | Condition                                                              | Refusal when it fails (never charged)            |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| 4   | the tracker is idle: `0` active outstanding and `0` queued resolutions | `HISTORY_YIELDED`                                |
| 1   | now `>= tAck`, and the bootstrap page anchored                         | `HISTORY_NOT_STARTED`                            |
| 2   | now `< historyDispatchEnd`, and the history close has not happened     | `HISTORY_CLOSED`                                 |
| 3   | no history request outstanding                                         | (not entered)                                    |
| 5   | the session shows no request in flight on the lane                     | (not entered)                                    |
| 6   | fewer than `H` history dispatches charged                              | (not entered: history stops for the epoch, §4.2) |

**Waiting:**

- A history request waiting out pacing carries the close signal as a `waitSignal`.
- A refused history request releases the lane at once.
- After a refusal, the head is unchanged and history enters again when the conditions next hold. After `HISTORY_YIELDED`, that means after the tracker settles.

### 4.2 Selection: tracker idle first, then evidence, then the cap

**Definitions, shared by the scheduler and the verifier.** For a signature and the tracker:

| Term                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reserved**            | _(rev 5.3c)_ the tracker's resolution record for that signature exists: written `PENDING` by the account call at `DIRECT_ACCOUNT_START` or `DEQUEUED_ACCOUNT_START`. Queued owner work (`ENQUEUED`, not yet dequeued) has no record and is not reserved; it still keeps the tracker busy (§4.1 condition 4). _(Before rev 5.3c: the first `ENQUEUED` or `DIRECT_ACCOUNT_START`.)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Ended**               | _(rev 5.3c, 5.3d)_ two events, kept apart.<br>**The exchange ends** at its completion (the session's exchange-complete notification, `:677–680`, fired at the ledger's `completedAtMs`). Usable evidence is judged there.<br>**The record ends** when it leaves `PENDING`: the adapter returns, and the ledger writes the final disposition. The sealed evidence does not time that moment; it bounds it. When an exchange was dispatched, the record is final no earlier than the exchange's completion (one that never completed keeps it `PENDING`). It is final no later than the owner's settlement of the notification that wrote it (`ACCOUNT_SETTLED`, outcome `RECORDED`). `ACCOUNT_REJECTED` and `ACCOUNT_THREW` bound nothing, and `ABANDONED` ends queued work, which wrote no record.<br>_(Before rev 5.3c: the earlier of the exchange's completion and an owner transition ending the resolution without an exchange.)_ |
| **Usable evidence**     | ended with a successful, complete, signature-matched exchange: at the exchange's completion, whether or not the record is final yet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Pending evidence**    | reserved, and the record not yet final: the scheduler's `trackerPending` _(rev 5.3c)_. Shown while an exchange for it is in flight; ruled out before the account call and after the `RECORDED` settlement; not established between the exchange's completion and that settlement (§8.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **A completed failure** | a record final without usable evidence. It is neither usable nor pending. _(Rev 5.3c)_ A failed response whose record is still `PENDING` is pending evidence, not yet a completed failure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**Selection runs only while the tracker is idle, and only while fewer than `H` history dispatches
are charged:**

1. When history is ready to enter the lane, because §4.1's conditions hold.
2. In the `refusal` callback after any pacing wait, after condition 4 passes.
   - If the tracker reserved the head signature, or took any other work, during the wait, the tracker is not idle. History is refused `HISTORY_YIELDED`: not charged, no ledger entry, and the head unchanged.
   - It checks again when the tracker is next idle, after it settles.
3. At the close `C` (§6), for the final classification. After the budget is spent, this is the only selection.

**So when selection runs during the run, no signature is pending.** Every tracker reservation has
ended, either with usable evidence or as a completed failure.

**The steps for the signature at the head, newest first:**

| Step | Check                                                            | Outcome                                                 | Charged; budget   |
| ---- | ---------------------------------------------------------------- | ------------------------------------------------------- | ----------------- |
| 1    | It has usable evidence                                           | skip: `HISTORY_COVERED`; the next rank becomes the head | no; unchanged     |
| 2    | Otherwise: never reserved by the tracker, or a completed failure | dispatch, subject to §4.3                               | yes; one dispatch |

**When the budget is spent.** After the `H`-th charged dispatch, history stops for the epoch.

- It makes no further selection, lane entry, pacing wait, yield or refusal, and its attempt log gets no further entries.
- Every remaining eligible signature is classified at `C` only (V5-T52).
- The `H`-th dispatch may still be in flight. If the close aborts it, it stays charged and counts toward `H`.

**The final classification at `C`,** for every eligible signature not dispatched, first match:

| #   | At `C`                                                                                                                                                                                                                                    | Classification             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 1   | It has usable evidence                                                                                                                                                                                                                    | `HISTORY_COVERED`          |
| 2   | The tracker reserved it and its record is still `PENDING` _(rev 5.3c)_, whatever the budget or time, including a failed response that completed while the owner still settles. **This is the only place a pending classification arises** | `HISTORY_TRACKER_RESERVED` |
| 3   | `H` history dispatches were charged                                                                                                                                                                                                       | `HISTORY_CAP`              |
| 4   | Fewer than `H` were charged: the window ended (at `historyDispatchEnd`, or at the close) before history could dispatch it                                                                                                                 | `HISTORY_NOT_REACHED`      |

**Which limit applies.** No history dispatch happens at or after `historyDispatchEnd`. So when `H`
dispatches were charged, the budget was spent before the window ended, and the charged-dispatch
count at `C` decides between rows 3 and 4.

- A completed failure, its record final before `C` (the owner's `RECORDED` settlement shows it), gets row 3 or row 4.
- A tracker retrieval whose record is still `PENDING` at `C` gets row 2 (V5-T51), even when its failed response completed before `C`.

**Rules:**

- **The cap is applied only after the evidence check.** At `C`, a signature with usable or pending tracker evidence is never `HISTORY_CAP`.
- **A completed tracker failure is always eligible.** History retrieves it when the dispatch window (checked at the dispatch timestamp) and the budget allow. Otherwise it is classified at `C` by the table above.
- **Final outcomes:** a covered skip is final, because the signature already has usable evidence. A dispatched signature is never retried.
- **Recording:** the scheduler record holds each yield, skip and lane entry with its host-recorded time, and every final classification with `C`.

**Cost.** Dispatch timing is unchanged: history needs an idle tracker to dispatch in any case. A
yielded head can delay history's later dispatches until the tracker settles, so more signatures
may reach `historyDispatchEnd` undispatched (`HISTORY_NOT_REACHED`).

### 4.3 The authoritative window check, at the dispatch timestamp

Each history request carries `dispatchBeforeMs = historyDispatchEnd` (exclusive) and
`dispatchNotBeforeMs = tAck`. The session handles them as follows:

1. It reads the clock once for the dispatch.
2. It compares that value with both bounds, in the same synchronous step as its lifetime check (after `:516`).
3. Only then does it record the dispatch (`:521`).
   - When the value is `>= dispatchBeforeMs` or `< dispatchNotBeforeMs`, the request is refused `HISTORY_DISPATCH_WINDOW_CLOSED`. It is not charged, writes no ledger entry and does not stop the session.
   - Otherwise, that same value is the ledger's `dispatchedAtMs`.

The session's own refusal reason is the generic `DISPATCH_WINDOW_CLOSED`, which the scheduler records as
`HISTORY_DISPATCH_WINDOW_CLOSED` (implementation choice IR-2). The bounds are optional: a request
without them is handled exactly as in V4, with no extra clock read. Other lane requests are
unaffected. The verifier still checks every history entry (§8.1).

## 5. Effects on the V4 tracker and the enumeration

### 5.1 What stays V4

**The tracker** reserves, dispatches and records exactly as in V4, except that its capacity is
`22 − H`.

- History never causes a tracker refusal, and history reservations are not in the tracker's set.
- **A signature both listed and notified:** while the tracker is busy, history waits. Afterwards it skips the signature if the tracker's retrieval succeeded, or retrieves it if it failed (§4.2).
- If history retrieved a signature before the tracker reserved it, the tracker retrieves it again, charged to the tracker.
- **Which copy is used when both exist:**
  - **`W` uses tracker evidence only,** exactly as V4 does.
  - **The five-minute and disposal windows** use the tracker's copy when it is usable by `D`. Otherwise they use history's copy, when that is usable by `D`.
  - So history's copy covers the signature in those windows when history completed by `D` and the tracker's retrieval completed after `D`, failed, or was still in flight at `D` (V5-T53).

**History stays out of the one-minute reconciliation.** History exchanges, their dispositions and
their decoded swaps never enter:

- the resolution ledger;
- `W`'s reconciliation;
- the flow policy;
- Q;
- the decision state's readiness.

A history-retrieved signature that lies in `W` is reported (`RETRIEVED_IN_W`). `W` handles it exactly
as V4 would, from the tracker and enumeration evidence alone.

### 5.2 Holds, created waits and shared pauses (lab results)

**The hold interval** of a history request is `[dispatchedAt, max(release, dispatchedAt + 2,500))`.
`release` is when its exchange actually ends: the response completes, the timeout callback runs, or
the close's abort runs. The sealed ledger holds both ends, so the **observed hold** is known for
every history request.

**The configured bound,** `max(history.requestTimeoutMs, 2,500 ms)` (`5,000 ms`, decided in revision 5.2), limits
the hold only when the callback that ends the request runs on time. It is a profile value, not a
measurement.

**What the labs show about history's effect on later lane requests:**

- **Held work crossing `E`** (C7): the enumeration started `1,403 ms` later than V4's.
- **Late timeout and close callbacks lengthen the hold** (C8: `6,303`–`6,314 ms` with `5,000 ms` configured).
- **Late callbacks on waits history created push the difference beyond the hold** (C9: `3,940`–`3,943 ms` with a `2,500 ms` hold).
  - V4's tracker dispatched on arrival without a timer. V5's waited on a pacing timer, and that timer ran late.
- **Shared host pauses pull the difference below the hold overlap** (C10).
  - The pause delayed V4's tracker by `30 ms`. In V5 the same pause fell inside the wait behind the hold and left no trace: slack `4`–`13 ms`.
  - The paired difference was `2,415`–`2,425 ms`, against a hold overlap of `2,441`–`2,442 ms`.

**So one run's sealed times cannot separate history's effect from other host effects, in either
direction.**

- A late callback can make the difference larger than the hold.
- A shared pause can make it smaller than the overlap.
- A pause absorbed inside a wait leaves no trace at all.

**The first version therefore reports observations only and attributes nothing** (§8.2, §8.3).
Revision 4's conditional upper bound, its established lower bound and its schedule tolerance are
withdrawn.

**Paired results, for review only:**

| Lab                | Observed hold      | V5 hold overlap and slack of the held request                      | Paired difference                      |
| ------------------ | ------------------ | ------------------------------------------------------------------ | -------------------------------------- |
| C7                 | `4,901 ms`         | overlap about `4,800`; slack about `0` (the enumeration's: `7 ms`) | `1,403 ms` (enumeration)               |
| C8, late close     | `6,303`–`6,314 ms` | not recorded by the lab                                            | `6,261`–`6,262 ms` (enumeration)       |
| C8, close at start | `5,107`–`5,115 ms` | not recorded by the lab                                            | `5,053`–`5,070 ms` (enumeration)       |
| C9, late pacing    | `2,500 ms`         | overlap about `2,440`; slack `1,507`–`1,509 ms`                    | `3,940`–`3,943 ms` (enumeration)       |
| C9, on time        | `2,500 ms`         | slack `3`–`5 ms`                                                   | `2,447 ms` (enumeration)               |
| C10                | `2,500 ms`         | overlap `2,441`–`2,442`; slack `4`–`13 ms`                         | `2,415`–`2,425 ms` (tracker lane wait) |

These paired differences come from labs that inject one cause at a time. They are not report
fields, and no report field is derived from them.

### 5.3 What that can cost

**The enumeration and the cutoff.** The enumeration can start later than V4's, through held tracker
work, late callbacks, or late callbacks on created waits. No bound holds in general (§5.2). **What
a later start shifts:**

- the cutoff slot and its block time, and so `W = [cutoff − 60 s, cutoff)`, which then covers different transactions;
- the cutoff retrieval time, and so the freshness deadline and `D`;
- the share of the `30,000 ms` enumeration budget left for its pages.

The cutoff age rule (`<= 15,000 ms` from the cutoff retrieval to `D`) is unaffected, because it
starts at the retrieval.

**The owner queue.** A resolution queued beyond the `4` outstanding times out after `20,000 ms`.
That terminates the observation (`PROCESSING_OVERFLOW`, `QUEUE_WAIT_TIMEOUT`,
`CpmmPoolConnectionOwner.ts:1540–1542`).

- **Under V4**, a burst of `12` does not time out.
- **A hold of `h` ms** adds up to `h` to queued waits. Late callbacks add more.
- This is an estimate. V5-T5 measures it.

**Capacity.** The tracker's capacity falls to as low as `14`. AW03 used exactly `14`.

**So V5 can change `W`, `D` and the qualification inputs relative to V4, or end a run that V4
would have completed.**

- None of these is corrected or attributed.
- The report observes them (§8.2) and states that the difference from V4 is not established (§8.3).
- The qualification is computed exactly as V4 computes it, on the run's actual `W`.

**The dispatch margin (decided, revision 5.2).** History's last dispatch is before
`E − 20,000 ms`, so held work and late callbacks have more time to drain before `E`.

- **Sizing:** one on-time hold (`5,000 ms`), plus the owner's `4` outstanding tracker requests at the `2,500 ms` pacing (`10,000 ms`), plus `5,000 ms` for late callbacks.
- **Cost:** about `6` of the roughly `24` paced slots between `tAck` and `E − 5,000`, leaving about `18`. `H` is at most `8`.
- **What it does not establish:** it lowers exposure, but no bound on held work or on a late callback follows from it (§5.2). Attribution stays `NOT_ESTABLISHED` (§8.3).

## 6. The close, the enumeration start and the decision

**Where the close runs (proposed).** The history close runs in the step that submits the
enumeration's first request, just before submitting it, or when the observation hook ends,
whichever is first.

- In a callback of its own, the close can itself be late (C8).
- The close time `C` is host-recorded in the scheduler record. The verifier brackets it with sealed times (§8.4).

**At the close:**

- **A queued history request** is refused `HISTORY_CLOSED` at the head of the lane: not charged, no ledger entry (C3).
- **An in-flight history request** is aborted through a linked signal: `REQUEST_ABORTED`, charged, and the lane is released at once (C4, C8).
- **The enumeration's first request** is then submitted.
- **Every eligible signature not dispatched** gets its final classification (§4.2).

**At `D`:**

- The decision state records the history counters as of `D`: `H`, dispatched, complete, in flight, and skipped, yielded or refused by reason. This needs a new decision-state version.
- History is never part of readiness, and nothing about history moves `D` directly.
- A history exchange not complete at `D` is never used (H2).

## 7. Window membership

Membership is decided from the joined listing (the enumeration's pages joined at the anchor to the
bootstrap page), in on-chain time only.

| Listing state                                                                                                      | Membership in `[cutoff − L, cutoff)`                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Known block time                                                                                                   | `IN` when `cutoff − L <= blockTime × 1,000 < cutoff`, else `OUT`                                                                                                                                                                                                                                                                                                   |
| Null block time, with the joined listing's time order consistent                                                   | `IN` when its nearest known-time neighbours by slot are both `IN`; `OUT` when both are `OUT` on the same side; otherwise `UNKNOWN`. Consistent means:<br>• block time is non-decreasing in slot across both pages;<br>• the anchor's slot and time are equal on both pages;<br>• the enumeration's `timeOrder` is `CONSISTENT` (`CpmmWitnessedHistory.ts:828–876`) |
| Any record, when the time order is inconsistent                                                                    | `UNKNOWN`                                                                                                                                                                                                                                                                                                                                                          |
| A record listed twice with a different slot or time, or whose listed time differs from its retrieved transaction's | `UNKNOWN`                                                                                                                                                                                                                                                                                                                                                          |

**A window holding any `UNKNOWN` record is unavailable,** with `DISPOSAL_WINDOW_MEMBERSHIP_UNKNOWN`
or `COUNTS_WINDOW_MEMBERSHIP_UNKNOWN`.

- That status comes right after `*_WINDOW_NOT_LISTED`.
- It is new and for review, and it applies to V4 bundles too.
- It never yields zero.

## 8. What the verifier records

The verifier works at `--verify`, from sealed bytes only (MB6), with every run constant taken from
the frozen V5 profile (§9).

### 8.1 Dispatched history requests

**Per dispatched history-set signature, exactly one disposition:**

| Disposition                                                | When                                                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `RETRIEVED`                                                | HTTP `200`; body complete; JSON-RPC result non-null; the signature matches; complete at or before `D`      |
| `TIMED_OUT`                                                | ledger error `REQUEST_TIMED_OUT`                                                                           |
| `ABORTED_AT_CLOSE`                                         | ledger error `REQUEST_ABORTED`                                                                             |
| `IN_FLIGHT_AT_D`                                           | no completion at `D` in the decision state                                                                 |
| `COMPLETED_AFTER_D`                                        | `completedAtMs > D`                                                                                        |
| `RPC_ERROR`, `HTTP_ERROR`, `NOT_FOUND`, `EVIDENCE_INVALID` | respectively: an error object; a non-`200` status; a null result; a missing, mismatched or incomplete body |

**Annotations on a `RETRIEVED` signature.** Any that apply are added; they never change the
disposition.

| Annotation                  | When                                               | Records and effect                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DUPLICATE_OF_TRACKED`      | the tracker also has an exchange for the signature | the tracker copy's state: `USABLE_BY_D`, `COMPLETED_AFTER_D`, `IN_FLIGHT_AT_D`, `UNVERIFIED` _(rev 5.3a)_ or `FAILED`, judged from its sealed response _(rev 5.3a)_: usable only when it is a transaction naming the signature.<br>`copyUsed` for the five-minute and disposal windows: `TRACKER` when the tracker's copy is `USABLE_BY_D`, otherwise `HISTORY` (§5.1) |
| `RETRIEVED_IN_W`            | `IN` `W`                                           | reported only. `W` uses tracker evidence only (§5.1)                                                                                                                                                                                                                                                                                                                   |
| `RETRIEVED_OUTSIDE_WINDOWS` | `OUT` of the five-minute and disposal windows      | charged, not needed                                                                                                                                                                                                                                                                                                                                                    |

**Conformance checks:**

| Check                                                                                                                                                                               | Finding when it fails                                                                                                    | Effect                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `tAck <= dispatchedAtMs < historyDispatchEnd`, with `E` and `historyDispatchEnd` derived from `tAck` and the frozen profile                                                         | `HISTORY_DISPATCH_OUTSIDE_WINDOW`                                                                                        | every history-derived coverage refused   |
| The number of history entries is `<= H`, with `H` recomputed from the sealed bootstrap page and the frozen profile                                                                  | `HISTORY_BUDGET_EXCEEDED`                                                                                                | every history-derived coverage refused   |
| A `REQUEST_TIMED_OUT` entry lasted at least the frozen `history.requestTimeoutMs`, less `1 ms`                                                                                      | `HISTORY_TIMEOUT_INCONSISTENT`                                                                                           | every history-derived coverage refused   |
| **At every history dispatch, no tracker resolution was outstanding or queued,** from the sealed owner transitions and the tracker's ledger entries                                  | `HISTORY_DISPATCH_WHILE_TRACKER_BUSY`. With truncated transitions it is checked against the ledger only, and labelled so | a conformance finding; no status changes |
| Dispatches are in strictly increasing rank. Every signature ranked above a dispatched one, and not itself dispatched, has a `HISTORY_COVERED` skip that is not `UNSUPPORTED` (§8.4) | `HISTORY_ORDER_UNSUPPORTED`                                                                                              | a conformance finding; no status changes |
| The observed hold is `<=` the configured bound                                                                                                                                      | `HISTORY_HOLD_OVERRUN`, with the overrun in ms                                                                           | recorded only                            |

`W`, Q and the decision are never changed by these findings.

### 8.2 The timing report: observations only

**The V5 timing report holds only these.** They are computed from sealed timestamps and the frozen
pacing, labelled `OBSERVED`, and with waits also labelled `TOTAL_WAIT`. **Nothing here says why a
wait happened.**

| Record                                                                                                          | Definition                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notificationToDispatchMs` (per tracker request)                                                                | dispatch minus the notification's `receivedAtMs`                                                                                                                                        |
| `laneWaitMs` (per tracker request)                                                                              | dispatch minus its resolution's start (sealed owner transition `DIRECT_ACCOUNT_START` or `DEQUEUED_ACCOUNT_START`)                                                                      |
| `enumerationStartWaitMs`                                                                                        | the first enumeration request's dispatch minus `E`                                                                                                                                      |
| `observedHoldMs` (per history request)                                                                          | `max(completedAtMs, dispatchedAtMs + 2,500) − dispatchedAtMs`                                                                                                                           |
| `holdEndedBy` (per history request)                                                                             | `RESPONSE`, `TIMEOUT` or `CLOSE`, from the ledger error                                                                                                                                 |
| `timeoutCallbackLatenessMs` (ended by `TIMEOUT`)                                                                | `completedAtMs − (dispatchedAtMs + frozen history.requestTimeoutMs)`                                                                                                                    |
| `releaseAfterEMs` (ended by `CLOSE`)                                                                            | `completedAtMs − E`                                                                                                                                                                     |
| `holdOverlapMs` (per tracker request, and for the enumeration's first request)                                  | the time between its submission and its dispatch that lies inside history hold intervals. Submission is the resolution start for a tracker request, and `E` for the enumeration         |
| `requestsOverlappingHolds`                                                                                      | the number of those requests with `holdOverlapMs > 0`                                                                                                                                   |
| `earliestPermittedDispatchMs`, `dispatchSlackMs` (per tracker request, and for the enumeration's first request) | the earliest permitted dispatch is the latest of: its submission; the previous lane dispatch `+ 2,500 ms`; the previous lane request's completion. The slack is its dispatch minus that |
| `trackerCapacityRefusals`                                                                                       | each `TRACKING_CAPACITY_REACHED` refusal, with the number of signatures reserved at that moment and the capacity `22 − H`                                                               |
| `queueWaitTimeoutOverlapMs`                                                                                     | when the owner ended with `QUEUE_WAIT_TIMEOUT`: how much of the timed-out wait lay inside history hold intervals                                                                        |

**How to read these:**

- **Slack is not a measure of host delay.** A pause that falls inside a wait leaves zero slack (C10).
- **Overlap is not a measure of history's effect.** It can exceed the paired difference (C10) or fall short of it (C9).
- The configured bound appears beside these as a profile value only.

### 8.3 Causal attribution: `NOT_ESTABLISHED` in the first version

**These fields are always `NOT_ESTABLISHED`** in the first version:

| Field                                                      | Value             |
| ---------------------------------------------------------- | ----------------- |
| `historyContributionToTrackerWaitMs` (per tracker request) | `NOT_ESTABLISHED` |
| `historyContributionToEnumerationStartMs`                  | `NOT_ESTABLISHED` |
| `historyEffectOnCutoff`                                    | `NOT_ESTABLISHED` |
| `historyEffectOnTrackerCapacity`                           | `NOT_ESTABLISHED` |
| `historyEffectOnQueueTimeout`                              | `NOT_ESTABLISHED` |
| `historyEffectOnQualification`                             | `NOT_ESTABLISHED` |

**Why.** Each would need a counterfactual V4 timeline, and one run's sealed times do not fix it:

- Late callbacks on waits history created push the difference above the hold (C9).
- Shared host pauses pull it below the overlap (C10).
- A pause inside a wait leaves no trace.

The report states, for every V5 run:

- its `W`, `D` and Q may differ from a V4 run's;
- the overlap and capacity observations of §8.2 are the evidence available;
- history's effect is not established.

**Q and the flow verdict** are computed exactly as in V4, on the run's actual `W`.

**Paired differences stay lab results** (§5.2), never report fields. Attribution in a later version
would need evidence beyond one run's sealed times, such as a paired offline replay, and a new
review (§11).

### 8.4 History-set signatures that were not dispatched

**The scheduler record** (`history-scheduler.json`) is written by the run and listed in the
manifest. It holds:

- `H` and the tracker capacity;
- the eligible list (signature, rank, listed block time, `err`);
- `historyDispatchEnd`, the close time `C` and its cause;
- an attempt log: each yield, skip, entry into the lane and refusal, with its host-recorded time and outcome;
- the final classification of every eligible signature not dispatched.

It may echo `limits.history`, which must equal the frozen profile's (§9).

**Each classification is judged over a sealed bracket** around the time it was made:

| The signature                                                              | Bracket `[lo, hi]`                                                                                                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skipped during the run and ranked above a dispatched signature             | from the dispatch of the nearest earlier-ranked history request (or `tAck`) to the dispatch of the nearest later-ranked one                       |
| Ranked after the last dispatched signature, with fewer than `H` dispatched | from the last history dispatch (or `tAck`) to the upper end of `C`'s bracket                                                                      |
| Ranked after the `H`-th dispatch: classified at `C` only                   | `C`'s bracket: no earlier than the enumeration's start (`>= E`) and the last history dispatch, and no later than the enumeration's first dispatch |

**Each classification requires a condition `P` at the time `t` it was made:**

| Classification             | When made                         | `P(t)`                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HISTORY_COVERED`          | during the run (a skip) or at `C` | the tracker's retrieval ended with usable evidence at or before `t`                                                                                                                                                                                                                                                                         |
| `HISTORY_TRACKER_RESERVED` | **at `C` only**                   | reserved at or before `t` and not ended at `t`. _(Rev 5.3c)_ The record was written before `t` and is still `PENDING` at `t`: shown while an exchange for it is in flight; ruled out before the account call and after the `RECORDED` settlement; not established between the exchange's end and the settlement, or in a shared millisecond |
| `HISTORY_CAP`              | at `C`                            | `H` history dispatches charged before `t`, and neither of the above at `t`                                                                                                                                                                                                                                                                  |
| `HISTORY_NOT_REACHED`      | at `C`                            | fewer than `H` history dispatches, and neither of the first two at `t`                                                                                                                                                                                                                                                                      |

**Tiers:**

- **`VERIFIED`** when `P` holds for every `t` in the bracket, from sealed times.
- **`UNSUPPORTED`** when `P` holds for no `t` in the bracket.
- **Otherwise the host-recorded time decides:** `CONSISTENT` when `P` holds at it, `UNSUPPORTED` when it does not, and `RECORDED_ONLY` when `P` at that time depends on a missing sealed time.
- **When owner transitions are truncated,** the reservation time is bounded above by the tracker's ledger dispatch time. _(Rev 5.3c)_ An exchange in flight then still shows the record pending; nothing else rules it in or out unless the prefix holds the account call and its settlement. _(Rev 5.3d)_ With complete transitions that show no record beside a tracker exchange for the signature, the two disagree and nothing is established: `RECORDED_ONLY`.

**A run-time pending skip is not permitted.** A scheduler record that skips a signature during the
run as `HISTORY_TRACKER_RESERVED` is `UNSUPPORTED`, whatever the times. When a later rank was
dispatched, it is also `HISTORY_ORDER_UNSUPPORTED`.

**After a yield (tracker-idle-first):**

- **The yield** (`HISTORY_YIELDED` at `t`) is `CONSISTENT` when the sealed owner transitions show a tracker resolution reserved and not settled, or enqueued and not started, at `t`. It is `UNSUPPORTED` when they do not, and `RECORDED_ONLY` with truncated transitions. _(Rev 5.3b:)_ "Settled" is the owner's settlement, not the HTTP response. An interval or exchange that only starts or ends in `t`'s millisecond leaves the order unrecorded: `RECORDED_ONLY`.
- **When the tracker's retrieval succeeded,** history's later `HISTORY_COVERED` skip is judged as above.
- **When it failed,** the signature is a completed failure and is not skipped. History dispatches it within the window and the budget. That leaves a sealed ledger entry, after the tracker's resolution settled, which the busy check of §8.1 confirms. Otherwise it is classified at `C` as `HISTORY_CAP` or `HISTORY_NOT_REACHED`, by the charged-dispatch count (§4.2).
- **When it is still pending at `C`,** the signature is `HISTORY_TRACKER_RESERVED`, whatever the budget or time (V5-T51).

**A tracker failure before history considers the signature** is handled the same way: the signature
is a completed failure, dispatched or classified at `C`. A record that instead skips it is
`UNSUPPORTED`.

**Other recorded reasons:**

| Reason                                                                                                   | Check                                                           | Tier                             |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------- |
| Not eligible: `err` non-null; older than the lookback                                                    | the bootstrap page's bytes and its ledger `completedAtMs`       | `VERIFIED`                       |
| Intermediate `HISTORY_CLOSED` or `HISTORY_DISPATCH_WINDOW_CLOSED` at `t`                                 | `t >= historyDispatchEnd`, or `t` inside or after `C`'s bracket | `CONSISTENT`, else `UNSUPPORTED` |
| Intermediate `HISTORY_NOT_STARTED` at `t`                                                                | `t < tAck`                                                      | `CONSISTENT`, else `UNSUPPORTED` |
| Not entered at `t`: history outstanding, or lane busy                                                    | a history or lane ledger entry in flight at `t`                 | `CONSISTENT`, else `UNSUPPORTED` |
| The scheduler's internal order, and counts that exist only in the session's in-memory `refusalsByReason` | none                                                            | `RECORDED_ONLY`                  |

**Rules:**

- The verifier's tier is the one reported. A scheduler claim that is `UNSUPPORTED` is a V5 conformance finding.
- **`HISTORY_CAP` needs no recorded attempt.** It is judged over `C`'s bracket from the sealed ledger and owner transitions alone (V5-T52).
- **No attempts after the budget is spent.** An attempt-log entry after the `H`-th charged dispatch is `UNSUPPORTED`, with `HISTORY_ATTEMPT_AFTER_BUDGET`. That covers a lane entry, a pacing wait, a yield or a refusal. It is a conformance finding, and no status changes.
- A missing scheduler record in a version `5` bundle is `HISTORY_SCHEDULER_EVIDENCE_MISSING`, and every history-derived coverage is refused.

### 8.5 From evidence to field statuses

These rules give the statuses of the five-minute and disposal windows. `W`'s statuses are V4's,
from tracker and enumeration evidence only (§5.1).

Statuses depend only on sealed facts and on `VERIFIED` classifications. For each successful listed
signature `IN` the five-minute or disposal window, the first matching rule decides:

| #   | Rule                                                                                                                                                                                                                          | Result                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | Usable evidence by `D`: a `RETRIEVED` exchange by the tracker or by history, complete at or before `D`. History's copy counts even when the tracker's retrieval completed after `D`, failed, or was in flight at `D` (V5-T53) | covered                                                                                                                     |
| 2   | History dispatched it                                                                                                                                                                                                         | from its disposition: `IN_FLIGHT_AT_D` or `COMPLETED_AFTER_D` gives an after-`D` gap; anything else gives an incomplete gap |
| 3   | `HISTORY_CAP`, `VERIFIED`                                                                                                                                                                                                     | a cap gap                                                                                                                   |
| 4   | The tracker reserved it and had not ended at `D` (in flight or queued at `D`, or completed after `D`), from the ledger or owner transitions                                                                                   | an after-`D` gap                                                                                                            |
| 5   | Otherwise                                                                                                                                                                                                                     | an incomplete gap                                                                                                           |

Rule 5 includes:

- a completed tracker failure that history could not retrieve, because the window closed (`HISTORY_NOT_REACHED`) or because the cap is not `VERIFIED`;
- a signature `HISTORY_TRACKER_RESERVED` at `C` whose tracker retrieval then failed before `D`. When that retrieval succeeds by `D`, rule 1 covers the signature; when it has not ended at `D`, rule 4 applies;
- every `CONSISTENT`, `UNSUPPORTED` or `RECORDED_ONLY` classification;
- signatures outside the history set.

**With tracker-idle-first selection,** a tracker failure that settles while history's window and
budget allow is retried by history, and then rule 1 or 2 decides.

**The field's status:**

- `*_RETRIEVAL_CAP` when any gap is a cap gap;
- otherwise `*_RETRIEVAL_AFTER_D` when every gap is after `D`;
- otherwise `*_RETRIEVAL_INCOMPLETE`.

**All history-derived coverage is refused** on:

- `HISTORY_DISPATCH_OUTSIDE_WINDOW`;
- `HISTORY_BUDGET_EXCEEDED`;
- `HISTORY_TIMEOUT_INCONSISTENT`;
- `HISTORY_SCHEDULER_EVIDENCE_MISSING`;
- any §9 binding finding.

## 9. Sealed evidence and the profile binding

**History exchanges are sealed in a separate `RETRIEVAL` bundle (revision 5.2; implementation
choice IR-1 adopted).** Revision 5.1 placed them in the observation manifest, counted against the
recorder's `32` exchange records. That is withdrawn.

- **What the bundle holds:** per history dispatch, the request body, a copy of the session's ledger entry and the response body as read (complete or not), each with its SHA-256; the scheduler record `history-scheduler.json` (§8.4); and a bundle manifest.
- **Where it is bound:** the version `5` result manifest records the bundle as its own role, `retrieval`, with its status, relative directory and manifest SHA-256, beside `security`. The bundle is present in every version `5` result, also with zero history dispatches.
- **The observation evidence is unchanged:** its manifest, its link schema, its linked roles (`BOOTSTRAP`, `ENUMERATION`), `ROLE_PURPOSES` and its verifier. The `RETRIEVAL` bundle is not an observation-linked role.
  - The observation recorder already counts every purpose other than `CPMM_TX_PURPOSE` as an other exchange only (`CpmmPoolObservationRecorder.ts:1501–1507`). Its sealer refuses any other purpose as a snapshot exchange (`cpmm-pool-observation-evidence.ts:1136`).
  - So history exchanges appear in the observation evidence only as counts and as entries in its session ledger, exactly as V4's other purposes do. No history body enters the observation bundle, and none is counted against its `32` records.

**The one-for-one ledger binding (in the V5 result verifier).** The verifier binds the bundle to the
observation's **verified** session ledger: the interval the observation verifier already checks
(`CoreCapture.observationSessionLedger`). Let `L` be that ledger's entries with purpose
`CPMM_HISTORY_GET_TRANSACTION`, and `B` the bundle's exchange entries.

| #              | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Finding                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| R1             | Every entry of `L` has exactly one entry of `B` with the same `seq`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `RETRIEVAL_LEDGER_ENTRY_MISSING:<seq>`                                                                   |
| R2             | Every entry of `B` has exactly one entry of `L` with the same `seq`. A `seq` outside the interval, a `seq` of another purpose (a tracker entry relabelled) and a repeated `seq` all fail                                                                                                                                                                                                                                                                                                                                                                             | `RETRIEVAL_LEDGER_ENTRY_EXTRA:<seq>`                                                                     |
| R3 _(rev 5.3)_ | In each matched pair, every ledger field is equal: `lane`, `owner`, `purpose`, `requestedIdentity`, `jsonRpcId`, `dispatchedAtMs`, `completedAtMs`, `httpStatus`, `bodyComplete` and `error`. The request body is the canonical `getTransaction` body for `requestedIdentity` and `jsonRpcId`. A transaction result (HTTP `200`, a complete body sealed as read, a JSON-RPC result that is a transaction) has `requestedIdentity` as its first signature. Complete HTTP errors, RPC errors and null results are not identity-checked and keep their own dispositions | `RETRIEVAL_LEDGER_ENTRY_ALTERED:<seq>:<field>`; `:responseIdentity` for a different or missing signature |
| R4             | The bundle exists, its manifest digest equals the result manifest's, and every file digest matches                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `RETRIEVAL_BUNDLE_MISSING`, or `RETRIEVAL_BUNDLE_DIGEST_MISMATCH`                                        |
| R5             | With `L` empty, `B` is empty and the scheduler record is present (zero dispatches is evidence too, not an absence)                                                                                                                                                                                                                                                                                                                                                                                                                                                   | R2's finding for each entry of `B`; `HISTORY_SCHEDULER_EVIDENCE_MISSING` without the record              |

- **Every timing and budget check** (§8.1, §8.4) uses the ledger's values from `L`, never the bundle's copies. Responses and their contents come from `B` only after R1–R4 hold for that pair.
- **Effect of any R1–R5 finding:** every history-derived coverage is refused, and the bundle would be refused at S1. `W`, Q and the decision are unchanged, because `W` uses tracker evidence only and the one-minute reconciliation never loads the bundle (§6 of the implementation plan).
- **What the binding cannot show.** The session ledger holds no response-body digest. A response body changed together with every digest up to the result manifest is detected only where its content contradicts the ledger (R3's identity check), the same trust anchor every sealed V4 body has.

**How V4 binds its profile.** The check runs inside the security role's check
(`cpmm-active-window-result-evidence.ts:2370–2402`):

- The lifecycle's label and limits are compared with the frozen V4 constant, even when the role is `ABSENT`.
- The role's `profileSha256` is checked when it is present (`:2443–2444`).

V4 is unchanged by this contract.

**The V5 profile.** A frozen constant: proposed name `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5`,
with its own label.

- Its limits object is V4's limits plus one member, `history`, which holds **every** history constant:
  - `maxDispatches` `8`;
  - `selectionLookbackMs` `240,000`;
  - `requestTimeoutMs` `5,000`;
  - `dispatchEndBeforeEnumerationMs` `20,000`;
  - `close` `AT_ENUMERATION_START`;
  - `maxOutstanding` `1`;
  - `selectOnlyWhenTrackerIdle` `true`;
  - `skipWithUsableTrackerEvidence` `true`;
  - `retryCompletedTrackerFailures` `true`;
  - `revisitSkipped` `false`;
  - `returnUnusedToTracker` `false`;
  - `purpose` `CPMM_HISTORY_GET_TRANSACTION`.
- The tracker capacity `adapter.maxTrackedSignatures − H` is derived, not stored.
- `profileSha256 = sha256(canonicalJson(limits))` (`:2042–2044`) covers `history`.
- No history constant exists outside the limits object.
- The verifier's only own constant is the `1 ms` clock rounding of the timeout check.

**Where the binding appears:**

- **The top-level `profile` of every version `5` result manifest:** the label, `profileSha256`, and the scheduler record's SHA-256.
- **The lifecycle's `profile`:** the label and the complete limits.
- **The security role**, when present: its label and digest.
- **The scheduler record,** inside the `RETRIEVAL` bundle: an optional echo of `limits.history`, with `H`.
- **The result manifest's `retrieval` role:** the bundle's manifest SHA-256 (R4 above).

The binding is present unconditionally: with `H` `0`, with zero history dispatches, and with the
security role `ABSENT`.

**The verifier's checks.** The verifier never takes a constant from the bundle to decide anything.

| #              | Check                                                                                                                                                                | Finding                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1              | The top-level label and the lifecycle's label are the V5 label                                                                                                       | `PROFILE_LABEL`                                                                  |
| 2              | The lifecycle's limits are canonically equal to the frozen V5 limits                                                                                                 | `PROFILE_LIMITS`                                                                 |
| 3              | The top-level `profileSha256` equals the digest of the frozen V5 limits, not of the bundle's own limits                                                              | `PROFILE_BINDING_MISMATCH`                                                       |
| 4              | When the security role is present, its label and digest equal the top-level ones                                                                                     | `PROFILE_BINDING_MISMATCH`                                                       |
| 5              | Every echo of a history constant equals the frozen `limits.history`                                                                                                  | `HISTORY_CONSTANTS_MISMATCH`                                                     |
| 6              | The scheduler record exists in the `RETRIEVAL` bundle, and its digest matches                                                                                        | `HISTORY_SCHEDULER_EVIDENCE_MISSING`                                             |
| 7              | A version `4` manifest carries no history exchange and no scheduler record                                                                                           | `HISTORY_EVIDENCE_IN_V4_BUNDLE`                                                  |
| 8 _(rev 5.3a)_ | Tracker reservations (from the sealed resolution-ledger records) and dispatches are `<= 22 − H`. A truncated count that could exceed it is unavailable, never within | `TRACKER_CAPACITY_EXCEEDED:DISPATCHES`, `TRACKER_CAPACITY_EXCEEDED:RESERVATIONS` |

**What the verifier derives from the frozen profile:** `H`, `historyDispatchEnd`, the tracker
capacity, the configured hold bound and the timeout check.

**Effects of the findings:**

- Every finding in the table refuses the history-derived coverage.
- Checks 1–6 and R1–R5 would also refuse the bundle at S1 if version `5` were admitted. Until then, S1 refuses every version `5` result (`MANIFEST_VERSION_UNSUPPORTED`).
- **The handoff's S1 admits version `4` only (decided, revision 5.2).** A version `5` result is refused `MANIFEST_VERSION_UNSUPPORTED` at S1, whatever its findings. Admitting version `5` is a separate decision.

**What the binding cannot show.** It binds the timeout the run claims. A shorter timeout in force is
detected from timing; a longer one looks the same as a late callback.

## 10. Test matrix (proposed; offline; only the S1 session cases are written)

**How the tests run:**

- a fake transport, an injected clock and timers, `fetch` blocked and no credentials, unless a row names sealed evidence;
- V4's session limits plus the §2 values.

**How to read the matrix:**

- "Lab" marks a row whose timing was already measured. Test ids are stable.
- Rows marked _(rev 5)_ changed in revision 5, which added V5-T49 and V5-T50 and withdrew V5-T45.
- Rows marked _(rev 5.1)_ changed in revision 5.1, which adds V5-T51–V5-T53.
- Rows marked _(rev 5.2)_ changed in revision 5.2, which adds V5-T54–V5-T57 (V5-T1–V5-T57).
- Revision 5.3 adds no row id. Its regressions (the R3 dispositions, the signature check, the unavailable ledger beside zero history entries, and the security-present run) are listed with the offline results in the implementation plan's §12.
- Revisions 5.3a to 5.3d add no row id either. Their regressions are in the implementation plan (§13 to §16). Revision 5.3b's cases (the zero-latency tie, the post-response settlement gap and a provably idle yield) sit beside V5-T26. Revision 5.3c's (a pending record after a failed response, with the budget spent and left; a failure finalized before the close; queued work; ties and missing evidence) sit beside V5-T41, V5-T51 and V5-T52, and so do revision 5.3d's (complete transitions with no record beside an exchange, and the truncated control).
- _(Rev 5.3d)_ V5-T41, V5-T51 and V5-T52 state their reservations, completions and settlements in terms of the record (§4.2). A failure whose response completed inside or before the bracket while the owner still settled is `RECORDED_ONLY` for every claim about it (V5-T51 (vi)).
- Revision 5.3a's regressions cover tracker copies judged from sealed responses, reservations counted against `22 − H`, truncated against verified evidence, and the sealed reader.
- **Lab shapes under revision 5.2.** Labs C7–C9 dispatched history at `E − 6,000` or `E − 5,100`, which revision 5.2's window refuses. Rows built on those shapes (V5-T12–V5-T14, V5-T37, V5-T44) dispatch history inside the window, at the latest at `historyDispatchEnd − 1`. Their lab numbers stay as measured under revision 5 and are not expectations for revision 5.2: paired differences are measured again by the harness.
- **Paired V4/V5 differences are checked by the test harness as lab results.** They never appear in the V5 report. In every V5 report, every attribution field is `NOT_ESTABLISHED`.

_Lane timing, the window and the close:_

| Id                    | Case                                                                                                                                                 | Expected                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T1** _(rev 5)_   | **Slow history response** (Lab C1): `7,000 ms`, with the `10,000 ms` alternative timeout; a tracker notification `100 ms` after the history dispatch | the tracker dispatches about `6,900 ms` after its notification; lane `maxConcurrent` `1`; both charged. Report: `laneWaitMs` (`TOTAL_WAIT`), `holdOverlapMs` about `6,900`, `dispatchSlackMs` about `0`, `observedHoldMs` about `7,008`; attribution `NOT_ESTABLISHED`                                                                                                           |
| **V5-T2**             | **Slow history response with the proposed timeout** (Lab C2)                                                                                         | `TIMED_OUT` at `5,000 ms`, charged once, never retried; the tracker waits `<= 5,000 ms` plus timer latency                                                                                                                                                                                                                                                                       |
| **V5-T3** _(rev 5)_   | **Tracker work arriving while history is in flight:** `3` notifications during one history request                                                   | the three dispatch in order. Each has its own wait, overlap and slack in the report; attribution `NOT_ESTABLISHED`                                                                                                                                                                                                                                                               |
| **V5-T4** _(rev 5)_   | Tracker work arriving while history waits out pacing (not dispatched)                                                                                | history refused `HISTORY_YIELDED` in the `refusal` callback (condition 4 first): not charged, no ledger entry, head unchanged. It enters again only after the tracker settles. The tracker dispatches no later than without history                                                                                                                                              |
| **V5-T5** _(rev 5)_   | Bursts of `8` to `12` notifications: with no hold, a `5,000 ms` hold, a `10,000 ms` hold, a late timeout callback, and a late pacing callback        | the smallest burst that reaches `QUEUE_WAIT_TIMEOUT` is measured for each (lab result). The report shows `queueWaitTimeoutOverlapMs`, with attribution `NOT_ESTABLISHED`                                                                                                                                                                                                         |
| **V5-T6** _(rev 5.2)_ | **The window's exclusive end at the dispatch timestamp** (Lab C6), with `historyDispatchEnd = E − 20,000 ms`                                         | refused `HISTORY_DISPATCH_WINDOW_CLOSED` at the dispatch timestamp: no ledger entry, not charged, session not stopped. A timestamp of `historyDispatchEnd − 1` (`E − 20,001`) dispatches. Session level (S1, implemented offline): the generic `DISPATCH_WINDOW_CLOSED` at a timestamp of exactly `dispatchBeforeMs`, after an owner check that passed at `dispatchBeforeMs − 2` |
| **V5-T7**             | The same race at the start bound (`tAck`)                                                                                                            | a dispatch timestamp `< tAck` is refused the same way                                                                                                                                                                                                                                                                                                                            |
| **V5-T8**             | **Queued history at the close** (Lab C3)                                                                                                             | refused `HISTORY_CLOSED` at the head; no ledger entry; not charged                                                                                                                                                                                                                                                                                                               |
| **V5-T9**             | **In-flight history at the close** (Lab C4; Lab C8)                                                                                                  | aborted by the close in the enumeration-start step: `REQUEST_ABORTED`, charged, `ABORTED_AT_CLOSE`, `holdEndedBy` `CLOSE`                                                                                                                                                                                                                                                        |
| **V5-T10**            | **History misses the decision** (Lab C5)                                                                                                             | `IN_FLIGHT_AT_D`, then `COMPLETED_AFTER_D`; never used; an after-`D` gap; `D` not delayed                                                                                                                                                                                                                                                                                        |
| **V5-T11**            | The observation hook ends early during history                                                                                                       | history closes at once; nothing is dispatched after; `C` is the hook end                                                                                                                                                                                                                                                                                                         |

_Paired V4/V5 runs (differences are lab results):_

| Id                     | Case                                                                                                                                                                                                                                                                                                                                                                       | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T12** _(rev 5)_   | **History ending before the enumeration, with tracker work crossing its planned start** (Lab C7 shape, through the full composition). The same notifications, responses and clock on both                                                                                                                                                                                  | **V5 report:** the observed waits, holds, overlap and slack; every attribution field `NOT_ESTABLISHED`.<br>**Lab result:** the enumeration difference (C7: `1,403 ms`; the operator's case: `3,999 ms`), and any difference in the cutoff slot, `W`, `D`, the flow outcome and Q.<br>No history result appears in `W`'s reconciliation, the flow policy or Q                                                                                                                                                                                                                                                                             |
| **V5-T13** _(rev 5)_   | V5-T12 with the tracker's response short enough to finish before `E`                                                                                                                                                                                                                                                                                                       | the V5 report still shows the tracker's hold overlap; attribution `NOT_ESTABLISHED`. Lab result: no difference in the enumeration, cutoff, `W`, `D` or Q                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **V5-T14** _(rev 5)_   | V5-T12 with no tracker notification during any hold interval                                                                                                                                                                                                                                                                                                               | the V5 report shows `requestsOverlappingHolds` `0`, and attribution still `NOT_ESTABLISHED`, never `NONE`. Lab result: V4 and V5 identical                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **V5-T37** _(rev 5.2)_ | **Paired, late timeout and close callbacks** (Lab C8's shape, moved inside the window): history dispatched at `historyDispatchEnd − 1` (`E − 20,001`), no response, the `5,000 ms` timeout callback delayed past `C` (`16,000 ms` late), three tracker notifications during the hold: (i) the close in its own late callback; (ii) the close in the enumeration-start step | **Report:** `observedHoldMs` about `20,000` plus the close callback's lateness (i), or about `20,000` (ii); `holdEndedBy` `CLOSE`; `releaseAfterEMs`; `HISTORY_HOLD_OVERRUN`, recorded only; the tracker requests' overlap and slack; attribution `NOT_ESTABLISHED`.<br>**Lab result:** the paired difference is measured, not predicted. Lab C8 (`6,260 ms` (i), `5,050`–`5,070 ms` (ii)) was measured at `E − 5,100` under revision 5's window and is not an expectation for revision 5.2. With the `20,000 ms` margin, a hold reaches `C` only when its timeout callback is more than `15,000 ms` late. No refusal arises from timing |
| **V5-T38** _(rev 5.2)_ | **A late timeout callback ending a history request alone,** inside the exclusive window: dispatched at `E − 30,000 ms`; no response; the timeout callback `2,000 ms` late; one tracker notification inside the hold                                                                                                                                                        | dispatched and `TIMED_OUT`, charged; no `HISTORY_DISPATCH_OUTSIDE_WINDOW`; `observedHoldMs` about `7,000`, ending about `E − 23,000`; `timeoutCallbackLatenessMs` about `2,000`; `HISTORY_HOLD_OVERRUN`, recorded only; the tracker's `laneWaitMs` and `holdOverlapMs` about `7,000`; attribution `NOT_ESTABLISHED`. (Revision 5 dispatched at `E − 20,000 ms`, which revision 5.2's exclusive end refuses)                                                                                                                                                                                                                              |
| **V5-T44** _(rev 5)_   | **Paired, a late callback on a wait that history created** (Lab C9; the operator's `4,000 ms` case)                                                                                                                                                                                                                                                                        | **Report:** `observedHoldMs` `2,500`; the tracker's `laneWaitMs` about `3,950`, `holdOverlapMs` about `2,450` and `dispatchSlackMs` about `1,500`; `enumerationStartWaitMs` about `4,900`; attribution `NOT_ESTABLISHED`.<br>**Lab result:** about `3,940 ms`, beyond the hold. No refusal                                                                                                                                                                                                                                                                                                                                               |
| **V5-T45**             | _Withdrawn in revision 5._ The schedule tolerance is dropped, and slack is reported as measured                                                                                                                                                                                                                                                                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **V5-T49**             | **Paired, a shared host pause** (Lab C10; the operator's case). V5: history with a `100 ms` response. In both: a tracker request `50 ms` later, followed by the same synchronous `30 ms` host pause                                                                                                                                                                        | **V4 report:** the tracker's `laneWaitMs` about `30`, `dispatchSlackMs` about `30`, `holdOverlapMs` `0`.<br>**V5 report:** `laneWaitMs` about `2,450`, `dispatchSlackMs` about `0` (lab: `4`–`13`), `holdOverlapMs` about `2,440`; attribution `NOT_ESTABLISHED`. No report field equals, bounds or estimates the paired difference.<br>**Lab result:** about `2,420 ms` (lab: `2,415`–`2,425 ms`), less than V5's hold overlap. That is why revision 4's lower bound is withdrawn                                                                                                                                                       |
| **V5-T39** _(rev 5)_   | **The report holds observations only,** checked on the reports of V5-T12, V5-T37, V5-T44 and V5-T49                                                                                                                                                                                                                                                                        | every timing field is one of: wait, hold, hold-end cause, callback lateness, overlap, slack, capacity refusal, queue-timeout overlap. Every attribution field is `NOT_ESTABLISHED`. No field carries `ESTABLISHED`, `ESTABLISHED_LOWER_BOUND`, `ESTIMATE_UPPER_BOUND` or `NONE` for timing. No paired difference or configured bound appears as a measurement                                                                                                                                                                                                                                                                            |

_Charging, capacity and the reconciliation:_

| Id                     | Case                                                                                                                                                                                                                                                                                                                                                                                            | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T15** _(rev 5)_   | A full synthetic run: history set `12`, `20` notifications                                                                                                                                                                                                                                                                                                                                      | `H` `8`; the tracker refuses its 15th notification; `trackerCapacityRefusals` shows `14` reserved against a capacity of `14`; attribution `NOT_ESTABLISHED`. `SOLANA_RPC` attempts `<= 32`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **V5-T16**             | Every outcome charged correctly: `OK`, HTTP `500`, RPC error, null result, timeout, late timeout, abort at the close, completion after `D`, oversized body                                                                                                                                                                                                                                      | exactly one attempt each. Skips, yields and refusals are never charged and never use budget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **V5-T17** _(rev 5.1)_ | A signature both listed and notified: (i) the tracker reserves it first; (ii) history retrieves it first, and both copies are usable by `D`                                                                                                                                                                                                                                                     | (i) history yields while the tracker is busy. Afterwards the signature is `HISTORY_COVERED` if the tracker succeeded, or dispatched if it failed.<br>(ii) retrieved twice: `RETRIEVED`, annotated `DUPLICATE_OF_TRACKED` with the tracker's copy `USABLE_BY_D` and `copyUsed` `TRACKER`. `W` uses tracker evidence only. A tracker copy after `D` is V5-T53                                                                                                                                                                                                                                                                                                                           |
| **V5-T18**             | A history-retrieved signature that lies in `W`                                                                                                                                                                                                                                                                                                                                                  | `RETRIEVED_IN_W`; `W`, the flow outcome and Q equal a V4 run's on the same tracker and enumeration evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **V5-T53**             | **A duplicate where history completes by `D` and the tracker after `D`.** History dispatches the signature while the tracker is idle, and it is `RETRIEVED` by `D`. The tracker then reserves the same signature from a notification, and its retrieval completes after `D`. The signature is `IN` the five-minute and disposal windows. A variant also places it in `W` (synthetic membership) | **History:** `RETRIEVED`, annotated `DUPLICATE_OF_TRACKED` with the tracker's copy `COMPLETED_AFTER_D` and `copyUsed` `HISTORY`.<br>**Five-minute and disposal windows:** covered by history's copy (§8.5 rule 1), never an after-`D` gap.<br>**`W`: tracker evidence only.** The tracker's after-`D` copy is never used (H2). History's copy never enters `W`'s reconciliation, the flow policy or Q. `W`'s outcome equals a V4 run's on the same tracker and enumeration evidence. The `W` variant is also annotated `RETRIEVED_IN_W`.<br>**Variants:** the tracker's retrieval fails, or is still in flight at `D`: the same, with the tracker's copy `FAILED` or `IN_FLIGHT_AT_D` |
| **V5-T19**             | V4 unchanged                                                                                                                                                                                                                                                                                                                                                                                    | V4 limits hash `ac8d7f1f…1ae4`; no history purpose or scheduler record; outputs byte-identical to V4 without the V5 code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

_`H`, the evidence checks and tracker failures:_

| Id                     | Case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T40** _(rev 5)_   | **`H = 8`, the tracker reserved rank 1, and rank 9 is otherwise eligible** (history set `12`): (i) the tracker's retrieval of rank 1 succeeds; (ii) it fails; (iii) the tracker reserves rank 1 during history's pacing wait                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | (i) rank 1 `HISTORY_COVERED`, not charged; ranks 2–9 dispatched, `8` charged; rank 9 `RETRIEVED`; no rank from 1 to 9 capped. (ii) rank 1 is a completed failure, so ranks 1–8 are dispatched, and rank 9 is `HISTORY_CAP` unless it has evidence. (iii) history yields, then (i) or (ii) after the tracker settles (see V5-T50)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **V5-T41**             | **The cap only after the evidence check,** with the budget spent on ranks 1–8:<br>• Rank 10's tracker retrieval succeeded before `C`'s bracket.<br>• Rank 11's record was written before the bracket, and its exchange completes after `D`.<br>• Rank 12's record was written after the bracket, and its retrieval fails.<br>• Rank 13 has no tracker evidence.<br>• Rank 14's tracker retrieval failed inside `C`'s bracket: its exchange completed, and the owner settled it (`RECORDED`), inside the bracket.<br>• A record that claims `HISTORY_CAP` for rank 10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | rank 10 `HISTORY_COVERED` (`VERIFIED`), covered. Rank 11 `HISTORY_TRACKER_RESERVED` at `C` (`VERIFIED`), an after-`D` gap. Ranks 12 and 13 `HISTORY_CAP` (`VERIFIED`), cap gaps. Rank 14 `HISTORY_CAP` judged by the recorded `C` _(rev 5.3c)_: `CONSISTENT` after the settlement, `UNSUPPORTED` while the exchange was in flight, `RECORDED_ONLY` between its completion and the settlement or in a shared millisecond; an incomplete gap either way. The record's claim for rank 10 is `UNSUPPORTED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **V5-T42** _(rev 5)_   | **Budget, order and busy violations, built by hand:**<br>• `9` history entries with `H = 8`;<br>• rank 3 recorded as `HISTORY_COVERED` while rank 4 was dispatched, with no usable tracker evidence before rank 4's dispatch;<br>• a history dispatch while a tracker resolution was outstanding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `HISTORY_BUDGET_EXCEEDED`, and every history-derived coverage refused. Rank 3's skip `UNSUPPORTED`, with `HISTORY_ORDER_UNSUPPORTED`. `HISTORY_DISPATCH_WHILE_TRACKER_BUSY`. No status change from the last two                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **V5-T46**             | **A tracker failure before history considers the signature:** (i) budget available; (ii) budget spent, failure before `C`'s bracket; (iii) a hand-built record that skips it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | (i) history dispatches it: charged; covered by history's copy if `RETRIEVED`. (ii) `HISTORY_CAP` (`VERIFIED`); a cap gap if it lies in a window. (iii) `UNSUPPORTED`, and `HISTORY_ORDER_UNSUPPORTED` when a later rank was dispatched; an incomplete gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **V5-T47** _(rev 5)_   | **A run-time pending skip cannot occur.** A hand-built record in which history skipped a signature as `HISTORY_TRACKER_RESERVED` during the run, and the tracker's retrieval later failed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `UNSUPPORTED`, because it is not permitted under tracker-idle-first; `HISTORY_ORDER_UNSUPPORTED` when a later rank was dispatched; an incomplete gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **V5-T50** _(rev 5.1)_ | **Tracker-idle-first, outcomes during the run.** The tracker reserves the head signature during history's pacing wait, with time and budget left. Variants after the tracker settles:<br>(i) the tracker's retrieval succeeds;<br>(ii) it fails.<br>The close cases are V5-T51                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | **In both variants:** history is refused `HISTORY_YIELDED` in the `refusal` callback, before any evidence check. It is not charged, writes no ledger entry and keeps the head, and it does not enter the lane again until the tracker settles. The sealed owner transitions show no tracker resolution outstanding at any history dispatch.<br>(i) `HISTORY_COVERED`: skipped, not charged, budget unchanged; the next rank is considered; covered by the tracker's copy.<br>(ii) the signature is dispatched by history, charged once, with its dispatch timestamp before `historyDispatchEnd`; if `RETRIEVED`, covered by history's copy                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **V5-T51**             | **Tracker-idle-first, close cases.** History cannot retrieve the signature before `C`.<br>**Time runs out** (a yielded head, as in V5-T50, with fewer than `H` charged):<br>(i) the tracker's retrieval is still pending at `C`: its record written before `C`'s bracket, and its exchange still in flight at the bracket's upper end;<br>(ii) it fails, and the owner settles it (`RECORDED`) after `historyDispatchEnd` but before `C`'s bracket;<br>(iii) it fails and is settled (`RECORDED`) before `historyDispatchEnd`, but pacing puts history's dispatch timestamp at `historyDispatchEnd`.<br>**The budget is spent** (`H` charged; no yield, because history has stopped):<br>(iv) a later-ranked signature's tracker retrieval is still pending at `C`, as in (i);<br>(v) a later-ranked signature's tracker retrieval failed and was settled (`RECORDED`) before `C`'s bracket, on either side of `historyDispatchEnd`.<br>_(Rev 5.3c)_ **Either way:**<br>(vi) a failed response completed before `C`, its record still `PENDING` until the owner settles after `C` | (i), (iv) `HISTORY_TRACKER_RESERVED` (`VERIFIED`), never `HISTORY_NOT_REACHED` or `HISTORY_CAP`. The field is covered if the tracker's retrieval succeeds by `D`, an after-`D` gap if it has not ended at `D`, and an incomplete gap if it fails between `C` and `D`.<br>(ii) not dispatched, never charged: not entered after the window end, or refused `HISTORY_CLOSED` or `HISTORY_DISPATCH_WINDOW_CLOSED`. `HISTORY_NOT_REACHED` (`VERIFIED`); an incomplete gap.<br>(iii) refused `HISTORY_DISPATCH_WINDOW_CLOSED` at the dispatch timestamp: not charged, no ledger entry. `HISTORY_NOT_REACHED` (`VERIFIED`); an incomplete gap.<br>(v) `HISTORY_CAP` (`VERIFIED`), on either side of `historyDispatchEnd`; a cap gap.<br>(vi) `HISTORY_TRACKER_RESERVED`, `RECORDED_ONLY`: the evidence does not time the record's finalization between the completion and the settlement. Never `UNSUPPORTED`; a `HISTORY_NOT_REACHED` or `HISTORY_CAP` claim for it is not `VERIFIED` either.<br>In (iv) and (v), the attempt log has no entry after the `H`-th dispatch (V5-T52) |
| **V5-T52**             | **An exhausted budget at the close, with no pacing attempt.** History set `12`, `H` `8`, ranks 1–8 dispatched. Rank 9 has no tracker evidence. Rank 10's tracker retrieval succeeded before `C`'s bracket. Rank 12's failed, and the owner settled it (`RECORDED`), before that bracket. Rank 11's record was written before that bracket, and its exchange is still in flight after it.<br>(i) The 8th dispatch completes well before `historyDispatchEnd`.<br>(ii) The 8th dispatch is still in flight at `C`, and the close aborts it.<br>(iii) A hand-built scheduler record logs a pacing wait or a yield for rank 9 after the 8th dispatch                                                                                                                                                                                                                                                                                                                                                                                                                                  | (i), (ii) **after the 8th dispatch, history makes no lane entry, pacing wait, yield or refusal.** The lab sees exactly `8` history `dispatch` calls and no history pacing timer after the 8th. The attempt log has no entry after it. Tracker requests submitted after the 8th hold ends show `holdOverlapMs` `0`.<br>At `C`: rank 9 `HISTORY_CAP` (`VERIFIED`), rank 10 `HISTORY_COVERED`, rank 11 `HISTORY_TRACKER_RESERVED`, rank 12 `HISTORY_CAP` (`VERIFIED`). The verifier needs no attempt entry for any of them.<br>In (ii) the 8th is `ABORTED_AT_CLOSE`: charged, and counted toward `H`.<br>(iii) the entry is `UNSUPPORTED`, with `HISTORY_ATTEMPT_AFTER_BUDGET`; no status change                                                                                                                                                                                                                                                                                                                                                                               |
| **V5-T48** _(rev 5)_   | **Statuses do not depend on unverified classifications:** one not-dispatched, tracker-failed signature `IN` a window, classified `HISTORY_CAP` (`VERIFIED`), `HISTORY_CAP` (`CONSISTENT`), `HISTORY_NOT_REACHED`, and as a hand-built run-time pending skip (`UNSUPPORTED`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | a cap gap, then incomplete gaps for the other three. Field statuses differ only where a `VERIFIED` cap exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

_Window membership:_

| Id         | Case                                                                                                  | Expected                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **V5-T20** | **A listed signature whose window membership cannot be established**                                  | `DISPOSAL_WINDOW_MEMBERSHIP_UNKNOWN`; never counted, never zero   |
| **V5-T21** | A null-time record with both neighbours `IN` (or both `OUT` on one side), and a consistent time order | `IN` (or `OUT`); the field can be `MEASURED`                      |
| **V5-T22** | The time order is inconsistent across the join                                                        | every record `UNKNOWN`; both fields `*_WINDOW_MEMBERSHIP_UNKNOWN` |
| **V5-T23** | A listed time that differs from the retrieved transaction's                                           | that record `UNKNOWN`                                             |
| **V5-T24** | Selection skew: an `IN` record older than the lookback                                                | `*_RETRIEVAL_INCOMPLETE`, never wrong                             |

_Recorded reasons and the scheduler record:_

| Id                   | Case                                                                                                 | Expected                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T25** _(rev 5)_ | Each classification and reason in §8.4, with a scheduler record that agrees with the sealed evidence | tiers as §8.4. Run-time skips are `HISTORY_COVERED` only. `HISTORY_TRACKER_RESERVED` appears only at `C`. Yields and intermediate refusals are `CONSISTENT` |
| **V5-T26**           | A `HISTORY_YIELDED` claim at a time when the sealed owner transitions show the tracker idle          | `UNSUPPORTED`; no status changes                                                                                                                            |
| **V5-T27**           | The same claim with truncated owner transitions                                                      | `RECORDED_ONLY`                                                                                                                                             |
| **V5-T28**           | A recorded reason that would change a status if trusted                                              | the field still has the gap §8.5 gives; the reason changes nothing                                                                                          |
| **V5-T29**           | A history ledger entry with `dispatchedAtMs >= historyDispatchEnd`, built by hand                    | `HISTORY_DISPATCH_OUTSIDE_WINDOW`; every history-derived coverage refused; `W`, Q and the decision unchanged                                                |

_The profile binding:_

| Id                     | Case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T30**             | **V5 with zero history dispatches:** (i) `H` `0`; (ii) `H` `3`, all yielded until the close; (iii) all covered, or pending at the close                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | each sealed as version `5`, with the top-level binding, the scheduler record and tracker capacity `22 − H`. Verified as V5, never as V4                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **V5-T31**             | V5 with the run stopped before security (security role `ABSENT`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | the top-level binding is present and verified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **V5-T32**             | Binding mismatches: the V4 label or a wrong digest in a version `5` manifest; the security role's label differing; no scheduler record; version `4` carrying a history exchange; too many tracker reservations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `PROFILE_LABEL` or `PROFILE_BINDING_MISMATCH`; `PROFILE_BINDING_MISMATCH`; `HISTORY_SCHEDULER_EVIDENCE_MISSING`; `HISTORY_EVIDENCE_IN_V4_BUNDLE`; `TRACKER_CAPACITY_EXCEEDED:DISPATCHES` or `:RESERVATIONS` _(rev 5.3a)_                                                                                                                                                                                                                                                                                                                                                                                             |
| **V5-T43** _(rev 5.2)_ | **A history constant changed while the limits digest is intact:**<br>(i) the scheduler record echoes `requestTimeoutMs` as `10,000`, `dispatchEndBeforeEnumerationMs` as `5,000`, or `selectOnlyWhenTrackerIdle` as `false`, while the lifecycle's limits and the top-level digest are the frozen V5 values;<br>(ii) the lifecycle's limits say `10,000`, with a digest recomputed over them.<br>**The timeout and the cutoff, each on its own** (every other value frozen):<br>(iii) the run used a `3,000 ms` timeout, with every dispatch inside `[tAck, E − 20,000)` and at least one `REQUEST_TIMED_OUT`;<br>(iv) the run used a `10,000 ms` timeout, every dispatch inside the window;<br>(v) the run used the frozen `5,000 ms` timeout with revision 5's cutoff `E − 5,000`, and dispatched at `E − 10,000`;<br>(vi) the run used a cutoff earlier than the frozen one (`E − 30,000`);<br>(vii) both: a `3,000 ms` timeout and a dispatch at `E − 10,000` | (i) `HISTORY_CONSTANTS_MISMATCH`: bundle refused at S1, history coverage refused, and every check still uses the frozen values. (ii) `PROFILE_LIMITS` and `PROFILE_BINDING_MISMATCH`.<br>(iii) `HISTORY_TIMEOUT_INCONSISTENT` only: no `HISTORY_DISPATCH_OUTSIDE_WINDOW`. (iv) `HISTORY_HOLD_OVERRUN`, recorded only; no window finding. (v) `HISTORY_DISPATCH_OUTSIDE_WINDOW` only: no timeout finding. (vi) no finding: a stricter cutoff looks the same as fewer dispatches. (vii) both findings, each from its own check. The timeout check never reads the cutoff, and the window check never reads the timeout |
| **V5-T54** _(rev 5.2)_ | **Missing retrieval evidence:** (i) one history entry of the verified observation ledger has no bundle entry (the bundle entry removed, the bundle and result manifests rehashed); (ii) the `RETRIEVAL` bundle absent while the ledger has history entries; (iii) the bundle present but its manifest digest differing from the result manifest's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | (i) `RETRIEVAL_LEDGER_ENTRY_MISSING:<seq>`; (ii) `RETRIEVAL_BUNDLE_MISSING` and `RETRIEVAL_LEDGER_ENTRY_MISSING:<seq>` for each entry; (iii) `RETRIEVAL_BUNDLE_DIGEST_MISMATCH`. Every history-derived coverage refused; `W`, Q and the decision unchanged; the observation verifies exactly as before                                                                                                                                                                                                                                                                                                               |
| **V5-T55** _(rev 5.2)_ | **Extra retrieval evidence:** a bundle entry (i) with a `seq` absent from the ledger interval; (ii) with the `seq` of a tracker (`CPMM_TX_PURPOSE`) entry, relabelled as history; (iii) repeating a matched `seq`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `RETRIEVAL_LEDGER_ENTRY_EXTRA:<seq>` in each case; every history-derived coverage refused; `W`, Q and the decision unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **V5-T56** _(rev 5.2)_ | **Altered retrieval evidence,** one change per case in a matched bundle entry, with every bundle digest recomputed: `dispatchedAtMs` `± 1`; `completedAtMs`; `error`; `httpStatus`; `bodyComplete`; `requestedIdentity`; `jsonRpcId`; the request body; a complete response body naming another signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `RETRIEVAL_LEDGER_ENTRY_ALTERED:<seq>:<field>` for the changed field; the timing checks still use the ledger's values; every history-derived coverage refused; `W`, Q and the decision unchanged. A response body changed without recomputing digests gives `RETRIEVAL_BUNDLE_DIGEST_MISMATCH`                                                                                                                                                                                                                                                                                                                       |
| **V5-T57** _(rev 5.2)_ | **Zero dispatches:** (i) `H` `0`; (ii) `H` `3`, all yielded until the close; (iii) every signature covered; (iv) as (i)–(iii), with one fabricated bundle entry; (v) as (i)–(iii), with the scheduler record removed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | (i)–(iii) the bundle is present with zero exchange entries and the scheduler record, and the binding verifies with zero pairs. (iv) `RETRIEVAL_LEDGER_ENTRY_EXTRA:<seq>`. (v) `HISTORY_SCHEDULER_EVIDENCE_MISSING`. In every case `W`, Q and the decision unchanged                                                                                                                                                                                                                                                                                                                                                  |

_The sealed runs and the suite:_

| Id                     | Case                                                                                               | Expected                                                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **V5-T33**             | Classifications and dispositions recomputed at `--verify` against a scheduler claim that disagrees | the sealed bytes win; the claim is `UNSUPPORTED`                                                                                      |
| **V5-T34**             | AW05, sealed V4, read only                                                                         | no history exchanges or scheduler record; HD1 and HC1 unchanged (`*_RETRIEVAL_INCOMPLETE`)                                            |
| **V5-T35** _(rev 5.2)_ | A version `5` result at the handoff, with and without binding findings                             | `REFUSED: MANIFEST_VERSION_UNSUPPORTED` at S1 in both cases (decided: S1 admits version `4` only). Version `4` admission is unchanged |
| **V5-T36**             | The whole suite                                                                                    | no network request; no credential or `.env` read; the wallet (`7f2c2353…ed9`) and every sealed manifest unchanged (HX1, HX2)          |

## 11. Accepted for design, and open under D22

**Accepted for design (2026-12-09),** with revision 5:

- observed-only timing, with causal attribution `NOT_ESTABLISHED` in the first version (§8.2, §8.3);
- tracker-idle-first selection, with completed tracker failures retried by history (§4.2);
- the charged-dispatch budget `H`, with the evidence check before the cap (§3, §4.2);
- the frozen V5 profile binding, with every history constant inside `limits.history` (§9);
- with them, the rest of revision 5's design:
  - covered skips are final, and dispatched signatures are never retried;
  - the close runs in the enumeration-start step;
  - the window check is made at the dispatch timestamp (§4.3);
  - history stays out of `W`'s reconciliation (§5.1).

Revision 5.1 adds clarifications and V5-T51–V5-T53 for implementation review. It changes no accepted
rule.

**Decided in revision 5.2 (2026-12-09):**

- `history.requestTimeoutMs` `5,000 ms` (was open item 2);
- `history.dispatchEndBeforeEnumerationMs` `20,000 ms`, its own constant (was open item 3);
- no return of unused history budget, `returnUnusedToTracker` `false` (was open item 4);
- S1 admits version `4` only; version `5` is refused `MANIFEST_VERSION_UNSUPPORTED` (was open item 6, now a separate decision);
- the separate `RETRIEVAL` bundle, bound one-for-one to the verified observation session ledger in the V5 result verifier, with the observation link schema unchanged (§9).

**Still open under D22** (numbered as in revision 5.1; items 2, 3, 4 and 6 are decided above):

1. Adopt V5 for capture, or keep V4 (the default). V4 stays the path for the first qualifying capture, and V5 live mode stays disabled.
2. Whether other clock-threshold deadlines should use the §4.3 session change.
3. The new `*_WINDOW_MEMBERSHIP_UNKNOWN` status, which also applies to V4 bundles.
4. Whether a hold overrun should ever refuse history-derived coverage (proposed: recorded only).
5. Any later causal attribution. It needs evidence beyond one run's sealed times, such as a paired offline replay, and a new review.
6. Admitting version `5` at S1, if V5 is adopted.

**Separate decisions, none made:** implementation beyond the offline foundation (S0–S6 and S8,
merged into `main` at `1273b29`; plan §17), a new packet, adopting V5 for capture (the proposed
`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5` constant is coded offline in S3, and
`--profile v5 --live` is refused), any capture and any live request.
