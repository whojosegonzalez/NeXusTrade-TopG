# Step 7 CPMM Security Retrieval and Budget Contract (Stage 4c, Revision 3, Implemented Offline, For Review)

**Status**: implemented offline from revision 3 (`566c2634bf5b29cf0b1fe5f432a4735af102dc01`)
for independent review; §17 records the implementation and the corrections made during it (§4.1,
§9.1, §9.2, §10.1 and §10.3 are corrected in place). Nothing is approved or authorized for live
use: no live run, capture, operator packet, credential load, wallet or historical-evidence change
is part of this work. Every qualification and admission flag stays `false`. Capture
`cpmm-active-window-04` is not qualified retroactively.

**Revision 3** answers the review of revision 2 (`d668acf34d766388a972122f5190d9c26c67a685`):

1. **Decided by review**: synchronous callers of a V3 result get the explicit status
   `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION`; the retrieval helper stays private in
   `cpmm-active-window-composition.ts`; ledger agreement stays in Stage 4c.
2. Ledger agreement is specified (§10): the minimal ledger fields each verifier exposes from its
   own verified read, coverage of the verified observation interval by the Stage 4b ledger, the
   comparison of dispatch and completion fields present in both snapshots, and the one legitimate
   transition (an entry pending in the observation snapshot and completed in the later one), with
   controls for missing rows, contradictory fields and that transition (§13, L01-L10).
3. A bounded wait for the two tracked requests before the final snapshot is frozen, and the
   outcome for an unresolved call or missing observer evidence (§8.1, §8.3).
4. What happens to a queued call when a timer wakes after `F`, and a case where `D > F` makes the
   flow stale while a later RPC dispatch is fresh on its own (§3.5, S09).
5. The affected component pins (§12), and the V1/V2 compatibility promise separated from the plan
   metadata that changes when the CL12 pins are refreshed (§14).

Revision 2 recorded the earlier decisions: the enumeration cutoff slot as floor, FIFO on
`SOLANA_RPC`, V3 with `32` RPC attempts (`8` reserved, `2` for LP and mint, `22` for
transactions), both optional provider lanes disabled while T3 is open, provider endpoints
deferred, the `SECURITY` manifest link in Stage 4c and combined qualification in Q.

It builds on:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  `RaydiumCpmmLpEvidence.ts` and `CpmmPaperSecurityContext.ts`, accepted and integrated.
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  `cpmm-security-evidence.ts`, accepted and integrated on `main` at
  `e911753a4ff8a5a2267f6d58e120e5b0a29a7cf8`. Its decision N3 assigns this slice the binding of
  session limits to the reviewed profile.
- The accepted active-window composition (`cpmm-active-window-composition.ts`), run core
  (`cpmm-pool-observation-run.ts`), observation evidence, reconciliation, result evidence and CLI,
  and the V2 profile used by capture 04.

**Purpose**: retrieve the LP batch and the mint account inside one active-window run so that each
completes before `D` and is at most `15,000 ms` old at `D`, under a reviewed profile with an
explicit request budget; seal them with Stage 4b; and link the bundle from the run's result by
manifest digest, with the enforced profile and the session ledger bound to it. Combined
qualification (paper-flow eligibility and security at the same `D`) stays in Q.

## 0. Decisions in brief

| Id      | Decision (D: decided by review; P: proposed here)                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C1**  | P. LP batch and mint account are called in the during-observation hook right after the enumeration returns a usable cutoff, before the first readiness poll (§3.2).             |
| **C2**  | P. Readiness also waits for both security calls to settle; `F = cutoff.retrievedAtMs + 15,000` is unchanged and never extended (§3.3).                                          |
| **C3**  | P. At `D` the run cancels security calls not yet dispatched; in-flight ones settle within the request timeout or at session stop; nothing is dispatched after `D` (§3.4, §3.5). |
| **C4**  | D. Slot floor: the enumeration cutoff slot (§4.2).                                                                                                                              |
| **C5**  | D. FIFO on `SOLANA_RPC`; no session or priority change (§3.6).                                                                                                                  |
| **C6**  | D. Profile V3: `SOLANA_RPC` 32 attempts (8 reserved, 2 security, 22 transactions); `RUGCHECK` and `SOLANA_TRACKER` disabled while T3 is open; V1 and V2 unchanged (§5).         |
| **C7**  | D. Provider endpoints, keys and base URLs are deferred until the providers are in scope; V3 loads no new credential (§7).                                                       |
| **C8**  | P. After a bounded settle wait, one frozen ledger snapshot and exchange set feeds evaluation (at the recorded `D`) and sealing (§8).                                            |
| **C9**  | D. Result manifest version `3` with a `SECURITY` role, verified asynchronously; synchronous callers get `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION` (§9).                       |
| **C10** | D. Ledger agreement between the observation and the Stage 4b bundle is checked in Stage 4c, from ledger fields each verifier exposes from its own verified read (§10).          |
| **C11** | D. The retrieval helper is private to `cpmm-active-window-composition.ts`; no new source file or pin allowance (§2).                                                            |
| **C12** | D. Combined qualification, including binding target, `D` and floor across bundles, stays in Q (§9.4).                                                                           |

## 1. What exists and what is missing

| Need                            | Exists                                                                                     | Missing (this slice)                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| LP and authority evaluation     | Stage 4a, pure                                                                             | Nothing                                                                  |
| Sealing and verification        | Stage 4b                                                                                   | A verified ledger projection in its binding result (§10.1)               |
| Requests at the right time      | AMM-bound `PaperCandidateSecurityEvidenceLoader.ts` (no `D`, no window)                    | Placement inside the active-window run, between cutoff and `D`           |
| A budget that admits them       | V2: 30 `SOLANA_RPC` attempts (8 reserved, 22 transactions)                                 | V3: 32 attempts with 2 reserved for security                             |
| Bound session limits (N3)       | Stage 4b records `sessionLanes` as `SUPPLIED_SESSION_LIMITS`                               | The full enforced profile recorded and verified against the bundle       |
| Observation session ledger      | Sealed in `session-ledger.json`; consumers re-read it through the verified manifest digest | Exposed by the observation verifier from its own verified read (§10.1)   |
| Link from the run to the bundle | Roles `ACQUISITION`, `BOOTSTRAP`, `ENUMERATION`, `OBSERVATION`; synchronous verifier       | A `SECURITY` role, an asynchronous verifier and ledger agreement (§9-10) |

## 2. Scope

**In Stage 4c** (one implementation commit, then a pin-refresh commit, §12):

- `cpmm-active-window-composition.ts`: the V3 profile and its check, a private retrieval helper
  (§3), the settle wait, finalization, evaluation and sealing (§8), the explicit profile label and
  digests in the result record (§6).
- `cpmm-active-window-result-evidence.ts`: manifest version `3`, the `SECURITY` role, the
  asynchronous verifier, ledger agreement, and the synchronous status for V3 (§9, §10).
- `cpmm-pool-observation-evidence.ts`: an additive verified `sessionLedger` projection in the
  verification result (§10.1). Nothing it seals, reads, checks or reports today changes.
- `cpmm-security-evidence.ts`: an additive verified `ledger` projection in
  `verifyCpmmSecurityEvidenceForBinding` (§10.1). Sealing, the bundle format and every existing
  verification field are unchanged; the Stage 4b contract receives an amendment note.
- `cpmm-active-window.ts` (CLI): `--profile v3`, `--security-dir` for `--verify`, the new
  component map and refreshed pins (§12).
- Tests and documentation (assessment, runbook, operator notes).

**Unchanged**: Stage 4a modules, `PaperRequestSession`, the run core, the recorder, the sanitizer,
acquisition, history, reconciliation, window placement and paper-flow policy modules, the V1 and V2
profiles, every dependency and all historical evidence. If the implementation needs the run core
after all, the contract is revised first. No live run is authorized; a V3 capture needs its own
operator packet and explicit approval.

## 3. Placement and the `D` boundary

### 3.1 The accepted timeline (unchanged)

1. Subscription acknowledged at `tAck`.
2. Wait until `E = tAck + 60,000 + 5,000`.
3. One enumeration (deadline `30,000 ms`); a usable result carries
   `cutoff { slot, retrievedAtMs = R }`.
4. Readiness loop: each poll reads `t = session.now()`; if nothing is outstanding, queued or
   pending, or `t >= F` with `F = R + 15,000`, the hook captures; otherwise it sleeps
   `min(100, F - t)` ms.
5. Capture: one further clock read gives `D`, then the snapshot is taken synchronously.

### 3.2 The security phase (V3 only, between steps 3 and 4)

- After step 3 returns usable, the private helper calls `session.dispatch` for the LP batch and
  then the mint account (both `SOLANA_RPC`, owner `SECURITY`), without awaiting the first before
  calling the second, and before the first readiness poll. It keeps both dispatch promises (the
  two **tracked requests**). Both calls pass the run's `securityQueue` abort signal as **wait
  signals only**, never as link signals, so cancelling it can stop a queued call but never an
  in-flight request.
- The session's per-lane chain serves `SOLANA_RPC` calls in call order (FIFO) with `2,500 ms`
  pacing. Owner resolutions already chained wait ahead of them.
- Each security dispatch is at or after `R`: the calls are made only after the enumeration has
  returned, after its cutoff request was dispatched. Tests check this from recorded timestamps.

### 3.3 Readiness with security

A tracked request is **settled** when its `dispatch` promise has returned, refused before dispatch
(no ledger entry) or completed (its ledger entry has `completedAtMs`). Readiness in V3 requires
both tracked requests settled in addition to the V2 conditions. `F` is not moved, and the poll
rule (`t >= F`) is unchanged.

### 3.4 The `D` boundary

- **Capture rule**: capture happens at the first poll with `ready` or `t >= F`; `D` is the clock
  read inside capture, so `D >= t`.
- **Equality at `F`**: if `D = F`, the flow decision age `D - R` is exactly `15,000 ms`, which the
  reconciliation accepts (it blocks only `D - R > 15,000`, `STALE_DATA`). Every security dispatch
  at `d >= R` then has age `D - d <= 15,000`, which Stage 4a accepts (inclusive). A completion at
  exactly `D` is accepted.
- **Overshoot**: a timer can wake late, so a poll can read `t > F` and capture `D > F` (§3.5).
  Then `D - R > 15,000` and the flow reconciliation blocks with `STALE_DATA`.
- **Cancellation at `D`**: in the same synchronous capture, immediately after the clock read that
  sets `D`, the hook aborts `securityQueue`. No code runs between the clock read and the abort, so
  no dispatch can interleave.
- **In-flight at `D`**: a request dispatched at `d <= D` and still in flight is not cancelled. It
  settles by `d + requestTimeoutMs (10,000)` as `REQUEST_TIMED_OUT`, or earlier, or at session
  stop as `REQUEST_ABORTED`; in every case the session sets `completedAtMs` and invokes the
  exchange observer in its `finally` block. The accepted timing relation (latest `E` is the nominal
  end minus the post-decision margin `10,000`, the decision age `15,000` and the enumeration
  deadline `30,000`) places `F` at least `10,000 ms` before the nominal end, so with `D <= F` an
  in-flight request settles by the nominal end. With overshoot it can still be in flight when the
  observation snapshot is read; the session stop then settles it (§10.3).
- **Late completions**: a request that completes after `D` keeps its real `completedAtMs`. Stage
  4a reports `COMPLETED_AFTER_DECISION` at the recorded `D` (§8.2), an established negative.

### 3.5 Timers that wake after `F`

The run has no timer at `F` of its own; `F` is enforced only by the readiness poll, which can wake
late. Security calls are cancelled at `D`, never at `F`: a timer armed for `F` could wake late in
the same way, and only the cancellation inside capture guarantees nothing is dispatched after `D`.
For a call still queued when `F` passes:

| When its wait ends (pacing sleep or the previous `SOLANA_RPC` request) | Outcome                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| In `(F, D]`, before capture                                            | The pre-dispatch recheck passes (`securityQueue` not yet aborted); it dispatches at `d <= D`. Its own age `D - d` is below `15,000` and `d >= R`, so it can be fresh by itself |
| After `D`                                                              | A pacing sleep is interrupted by the abort; a wait on the previous request ends normally; either way the recheck refuses `CALLER_CANCELLED`, with no ledger entry              |

So with `D > F` the flow is stale while a security dispatch made in `(F, D]` can be fresh, and
even pass Stage 4a by itself if it completed by `D`. That is not a qualifying run: the flow result
is `STALE_DATA`, and Q never combines a stale flow with a fresh security result (S09).

### 3.6 Flow is unchanged; `D` can move

- The paper-flow policy and the reconciliation are not changed. Given the same decision state and
  the same `D`, V2 and V3 produce the identical flow result (F01).
- V3's readiness also waits for the tracked requests, so for the same live events `D` can be later
  than V2 would choose, up to `F`. A later `D` can include more settled records and so a different
  flow result than a V2 run of the same window. This is documented, not prevented (F02).

### 3.7 Contention (FIFO, no fixed bound)

No queue-depth guarantee is claimed. Whether the mint account completes before `D` depends on the
owner resolutions chained ahead of it, their latencies and the pacing; outcomes are decided only
from the recorded `dispatchedAtMs`, `completedAtMs` and `D` (S03-S09). Contention can make the
mint account late, cancelled before dispatch or absent, giving an established negative or an
unavailable result, never a positive one. For scale only: capture 04 made `9` `SOLANA_RPC`
attempts (`3` of them `getTransaction`), `7` before `D`.

## 4. Requests

### 4.1 Exact bodies (Stage 4b §6.1, unchanged)

| Component      | Lane         | Owner, purpose                       | Request                                                                                                                      |
| -------------- | ------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `LP_BATCH`     | `SOLANA_RPC` | `SECURITY`, `CPMM_LP_SECURITY_BATCH` | `getMultipleAccounts` of `[pool, vault0, vault1, lpMint]`, `commitment: "confirmed"`, `encoding: "base64"`, `minContextSlot` |
| `MINT_ACCOUNT` | `SOLANA_RPC` | `SECURITY`, `CANDIDATE_MINT_ACCOUNT` | `getAccountInfo` of the mint, `encoding: "jsonParsed"`, `commitment: "confirmed"`                                            |
| `RUGCHECK`     | disabled     | none                                 | Not requested in V3: Stage 4b `ABSENT`, `NOT_REQUESTED`                                                                      |
| `BUNDLER`      | disabled     | none                                 | Not requested in V3: Stage 4b `ABSENT`, `NOT_REQUESTED`                                                                      |

- JSON-RPC ids are **explicit and caller-assigned** (corrected during implementation): the helper
  takes each id from `session.nextJsonRpcId()` and passes the same value in the body and as the
  dispatch's `jsonRpcId`, because the session records the id its caller supplies. Bodies are
  rendered exactly as Stage 4b regenerates them (I4).
- **Keys**: `pool` is the target; `vault0` and `vault1` come from the run's own adapter-validated
  acquisition snapshot; `lpMint` is derived with the installed SDK and `CPMM_LP_MINT_SEED_PINNED`.
  A derivation failure dispatches no LP batch (`ABSENT`, `NOT_REQUESTED`, run code
  `LP_MINT_DERIVATION_FAILED`).
- Exchanges are captured with `captureCpmmSecurityExchange` through the run's existing exchange
  observer fan-out, keyed by ledger `seq`.

### 4.2 Slot floor (decided: the cutoff slot)

`minimumContextSlot` is the enumeration cutoff slot. The mint request keeps the accepted form
without a floor; both context slots are reported, with no coherence claimed.

## 5. Profile V3 and budget

### 5.1 Limits (only these change from V2)

| Limit                          | V2  | V3  | Reason                                                                     |
| ------------------------------ | --- | --- | -------------------------------------------------------------------------- |
| `session.maxHttpAttempts`      | 30  | 32  | Equals `SOLANA_RPC.maxAttempts` (provider lanes disabled)                  |
| `SOLANA_RPC.maxAttempts`       | 30  | 32  | 2 acquisition + 1 bootstrap + 5 enumeration + 2 security + 22 transactions |
| `adapter.maxTrackedSignatures` | 22  | 22  | Unchanged, so flow coverage is not reduced                                 |

Everything else equals V2: `SOLANA_RPC` pacing `2,500 ms` and `262,144` response bytes;
`RUGCHECK`, `SOLANA_TRACKER` and `DEXSCREENER` disabled (`0` attempts, pacing `1`, `1` byte);
`requestTimeoutMs` `10,000`; session lifetime, owner, queue and recorder limits.

### 5.2 Profile check (V3)

`checkCpmmActiveWindowProfile` keeps every relation. For V3 the allocation relation uses
`reservedAttempts = 10` (the existing `8` plus `2` security), so `maxHttpAttempts` equals
`SOLANA_RPC.maxAttempts` and is at least `10 + maxTrackedSignatures` (`32 >= 32`). V1 and V2 keep
`8`.

### 5.3 Cost per run

Two additional RPC calls (one `getMultipleAccounts` of four accounts, one `getAccountInfo`). No
provider calls, no retries.

## 6. Binding the enforced profile (N3)

- The lifecycle record carries the profile **label set explicitly** from the selected profile
  (V1 and V2 are inferred from the queue setting today; V3 is never inferred) and the complete
  enforced limits object, as V1 and V2 already record.
- New V3 fields: `profileSha256`, the SHA-256 of Stage 4b's canonical JSON encoding of the
  complete enforced `CpmmObservationRunLimits` (session `lifetimeMs`, `maxHttpAttempts`,
  `requestTimeoutMs`, every lane's `maxAttempts`, `pacingMs` and `maxResponseBytes`, and every
  owner, queue, adapter and recorder limit); and `sessionLanesSha256` over exactly the
  `{ pacingMs, maxResponseBytes }` record per lane that the run passes to the sealer.
- The run derives `sessionLanes` only from the enforced V3 profile. The Stage 4b bundle format does
  not change; it keeps labelling the lanes `SUPPLIED_SESSION_LIMITS`, and §9.3 checks them.

## 7. Credentials and endpoints

- V3 uses only `SOLANA_RPC_URL` and `SOLANA_WS_URL`, handled as today. The sealer receives
  `credentials.urls = [SOLANA_RPC_URL, SOLANA_WS_URL]` and `credentials.additional = []`.
- Provider endpoints, base URLs and keys (RugCheck, Solana Tracker) are **deferred** to the slice
  that brings those providers into scope, after T3. V3 reads no provider configuration.

## 8. Settle wait, finalization, evaluation and sealing

### 8.1 Bounded wait for the tracked requests

- **When**: after the observation run returns. The run core has already read the observation
  snapshot and stopped the session, which aborts every in-flight request.
- **What**: the composition awaits both tracked dispatch promises, raced against
  `CPMM_SECURITY_SETTLE_MS = 2,000`, measured with the composition's injected timers. The bound is
  a guard: after the stop, settlement is only the propagation of the abort. It is not extended and
  never retried. A tracked request never made (enumeration unusable, run stopped earlier) needs no
  wait.
- **Unresolved**: if a tracked promise has not settled by the bound, the run records
  `SECURITY_CALL_UNRESOLVED:<component>`, takes no security snapshot, claims no evaluation and
  attempts no seal; the `SECURITY` role is `ABSENT` with that reason. A settlement after the bound
  is discarded: the promise's handler only writes to a record that is already closed. The flow
  result is unchanged, and Q cannot qualify the run.

### 8.2 One frozen snapshot and evaluation at the recorded `D`

- After both tracked requests settle, the composition reads the whole session ledger from `seq` 1
  once and takes the captured raw exchanges for its `SECURITY` entries, keyed by `seq`. Both are
  frozen; nothing is re-read.
- **Consistency**: every `SECURITY` ledger entry with one of the two purposes has exactly one
  captured raw exchange whose `entry` equals it field for field, and every captured exchange has
  its ledger entry. Calls refused before dispatch have neither and are `ABSENT`, `DECLINED`, with
  the session's refusal code recorded (`SECURITY_NOT_DISPATCHED_BY_D:CALLER_CANCELLED` for a call
  queued at `D`).
- The same frozen objects go to `buildCpmmSecurityEvaluationInput`, to Stage 4a and to
  `sealCpmmSecurityEvidence`.
- Stage 4a is evaluated at the target, the cutoff floor and **the recorded `D`**, never at the
  finalization time. Exchanges keep their real completion times, so a completion after `D` stays
  `COMPLETED_AFTER_DECISION`. A builder precondition `MISMATCH` blocks the security result. The
  paper-flow decision never depends on the security result or the seal.

### 8.3 Missing observer evidence

If a settled, dispatched tracked request has a `SECURITY` ledger entry but no captured raw exchange
(the fan-out recorded an observer failure, `captureCpmmSecurityExchange` refused the observed
evidence, or the captured entry differs from the ledger entry):

- no Stage 4a evaluation is claimed: evaluating it as absent would report a dispatched request as
  never made;
- no seal is attempted: Stage 4b would refuse it
  (`LEDGER_SNAPSHOT_INVALID:UNCLAIMED_SECURITY_DISPATCH`);
- the `SECURITY` role is `ABSENT` with `OBSERVER_EVIDENCE_MISSING:<component>` or
  `OBSERVER_EVIDENCE_MISMATCH:<component>`; the fan-out failure stays in the instrumentation
  record;
- the flow result is unchanged, and Q cannot qualify the run.

### 8.4 Sealing

`sealCpmmSecurityEvidence` with `bundleId` `<runId>-security` (at most 61 characters for a
52-character run id), the frozen ledger and exchanges, the V3 `sessionLanes`, the security
component versions (§12), the Stage 4a result as the claim, and the credentials of §7. A refusal
or write failure is recorded in the `SECURITY` role and changes nothing else.

## 9. Result linkage and verification

### 9.1 The `SECURITY` role (manifest version `3`, V3 only)

- `PRESENT`: `{ manifestSha256, bundleId, profileLabel, profileSha256, sessionLanesSha256 }`.
- `ABSENT` with a reason: `RUN_STOPPED_BEFORE_SECURITY`, `DECISION_NOT_CAPTURED` (added during
  implementation: the calls were made but no `D` exists to evaluate at),
  `SECURITY_CALL_UNRESOLVED:<component>`, `OBSERVER_EVIDENCE_MISSING:<component>`,
  `OBSERVER_EVIDENCE_MISMATCH:<component>`, `SEAL_REFUSED:<code>`. A write failure is a Stage 4b
  refusal with its own code, so it is recorded as `SEAL_REFUSED:<code>` (no separate
  `WRITE_FAILED`).
- The role is a separate manifest field `security` (the four-role table is unchanged) and is
  copied into the lifecycle record, which must equal it.
- Manifest versions `1` and `2` are unchanged and verify exactly as today; V1 and V2 runs never
  write version `3`.

### 9.2 Synchronous and asynchronous verification

- `CpmmActiveWindowResultStatus` gains `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION`. The
  synchronous `verifyCpmmActiveWindowResult` returns it for a version `3` manifest whose other
  roles all verify, in place of `VERIFIED`. A failure in another role keeps its existing status. A
  version `1` or `2` manifest can never produce it, and every existing status and code is
  unchanged.
- New `verifyCpmmActiveWindowResultWithSecurity(resultDir, options & { securityDir })`, async: it
  runs the synchronous checks, then **awaits** `verifyCpmmSecurityEvidenceForBinding(securityDir)`
  and applies §9.3 and §10. It returns `VERIFIED` only when the synchronous checks reached
  `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION` and the `SECURITY` role passes; on a version `1` or
  `2` manifest it returns exactly the synchronous result. The CLI's `--verify` always uses it and
  takes `--security-dir`; a V3 result without that directory is `SOURCE_FAILED` with
  `SOURCE_MISSING:SECURITY` (exit `4`), exactly like any other missing source role (corrected
  during implementation: missing source roles already exit `4`; exit `2` is only the missing
  analysis credential).

### 9.3 Checks binding the profile to the bundle

1. The recorded label is `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3`; the recorded limits equal
   the module's frozen V3 constant; `profileSha256` equals their digest. A difference in any
   enforced value, attempt ceilings included, fails the role.
2. The bundle's manifest digest (of the bytes read) equals the role's `manifestSha256`.
3. The bundle's `sessionLanes` equal the profile's per-lane `{ pacingMs, maxResponseBytes }` for
   all four lanes and hash to `sessionLanesSha256`.
4. Attempt ceilings against the bundle's ledger: total entries at most `maxHttpAttempts`; entries
   per lane at most that lane's `maxAttempts`; no entry on a disabled lane; at most two `SECURITY`
   entries, one per purpose.
5. Ledger agreement with the observation (§10).
6. The Stage 4b verification is reported beside the other roles (integrity, retention, transport,
   recomputation, scoped). Its scoped result is reported, not combined with flow.

### 9.4 What stays in Q

Binding the security bundle's supplied target, `D` and floor to the active window's pool, mint,
`D` and cutoff slot, and any combined eligibility, are Q's. Stage 4c records and verifies the link,
the profile and the ledger agreement only.

## 10. Ledger agreement (in Stage 4c)

### 10.1 What each verifier exposes, from its own verified read

Both projections are additive output fields, built from the documents the verifier already read
and validated in that call; the result verifier never reads either ledger file again.

- **Observation** (`verifyCpmmObservationEvidence`): `sessionLedger`, either `null` or
  `{ start, endLength, entries }`. `start` and `endLength` are the sealed values; `entries` are the
  sealed window's entries with exactly the eleven ledger fields: `seq`, `lane`, `owner`, `purpose`,
  `requestedIdentity`, `jsonRpcId`, `dispatchedAtMs`, `completedAtMs`, `httpStatus`,
  `bodyComplete`, `error`. It is non-null only when integrity is `ok`, the window status is
  `READ`, every entry has exactly those fields with valid types, and the `seq` values run without
  a gap from `start + 1` to `endLength`. Otherwise it is `null` (implementation: no separate code;
  the agreement then reports `LEDGER_AGREEMENT_UNAVAILABLE:OBSERVATION`), and no existing field,
  status or code changes. The projection is opt-in (`exposeSessionLedger: true`), so verification
  objects for every other caller are unchanged.
- **Stage 4b** (`verifyCpmmSecurityEvidenceForBinding`): `ledger`, either `null` or
  `{ endLength, entries }`, from the same `readAndVerify` bundle. Each entry has `ownership`,
  `seq`, `lane`, `owner`, `purpose`, `dispatchedAtMs`, `completedAtMs`; an `OWNED` entry also has
  `component`, `requestedIdentity`, `jsonRpcId`, `httpStatus`, `bodyComplete`, `error` (exactly
  the fields the bundle stores). It is non-null whenever integrity is `VERIFIED`, whatever the
  scoped status, so negative and unavailable bundles are still checked; the binding `context`
  keeps its existing rule.

### 10.2 Coverage and comparison

The verified observation interval is `seq` `start + 1` to `endLength`. Stage 4b entries with
`seq <= start` (acquisition, bootstrap) are not compared: the observation does not hold them.

| Rule                     | Requirement                                                                                                                                                                        | Finding                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| A1 Coverage              | The Stage 4b ledger runs from `seq` 1 without a gap and its `endLength` equals the observation's (the session stops right after the observation snapshot, so nothing can be added) | `SECURITY_LEDGER_COVERAGE`                 |
| A2 Rows                  | Every `seq` in the interval appears exactly once in each projection                                                                                                                | `LEDGER_ROW_MISSING:<side>:<seq>`          |
| A3 Dispatch fields       | Equal for every `seq`: `lane`, `owner`, `purpose`, `dispatchedAtMs`; for an `OWNED` Stage 4b entry also `requestedIdentity`, `jsonRpcId`                                           | `LEDGER_DISPATCH_MISMATCH:<seq>:<field>`   |
| A4 Completed in both     | Observation `completedAtMs` non-null: Stage 4b `completedAtMs` equal; for an `OWNED` entry also `httpStatus`, `bodyComplete`, `error`                                              | `LEDGER_COMPLETION_MISMATCH:<seq>:<field>` |
| A5 Pending, then settled | Observation `completedAtMs` null: the legitimate transition of §10.3 holds                                                                                                         | `LEDGER_TRANSITION_INVALID:<seq>:<reason>` |
| A6 Ownership             | Every Stage 4b `OWNED` entry is in the interval and has owner `SECURITY`, matching the observation's `owner` and `purpose`                                                         | `LEDGER_DISPATCH_MISMATCH:<seq>:ownership` |

Any finding fails the `SECURITY` role. The other roles and the flow result are not affected.

### 10.3 The legitimate transition

The observation snapshot is read by the recorder before the session stops; the Stage 4b snapshot
is read after the stop and the settle wait. An entry in flight at the first read (possible with
overshoot, §3.4) is pending there and settled in the second. That is legitimate only when:

1. the observation entry has a pending form the session can produce: `completedAtMs` null,
   `bodyComplete` false, `error` null, and `httpStatus` either null (no response yet) or an
   integer (corrected during implementation: the session records the status when the headers
   arrive, before the body is read, so a response whose body is still being read is pending with
   a status) (reason `FORM`);
2. its dispatch fields agree (A3);
3. a status already recorded is preserved wherever both projections carry it: for an `OWNED`
   entry with a non-null observation `httpStatus`, the Stage 4b `httpStatus` is equal (reason
   `STATUS_CHANGED`; the session keeps the status when it later records a timeout, abort or
   network error). `UNRELATED` Stage 4b entries carry no status, so nothing is compared there;
4. in Stage 4b it is either still pending (allowed only for an `UNRELATED` entry; an `OWNED` entry
   was captured, so it completed: reason `OWNED_PENDING`), or completed with `completedAtMs` at or
   after both its `dispatchedAtMs` and `T_obs`, the greatest `dispatchedAtMs` or `completedAtMs`
   anywhere in the observation window (reason `BEFORE_OBSERVATION_READ`). The window was read
   after every time it records, so a request pending at that read cannot have completed before
   `T_obs`.

The reverse, completed in the observation and pending or different in Stage 4b, is never
legitimate (A4).

## 11. Failure handling (fail closed, no retries)

| Event                                    | Recorded as                                              | Stage 4a outcome at `D`                  |
| ---------------------------------------- | -------------------------------------------------------- | ---------------------------------------- |
| Call still queued at `D`                 | `ABSENT`, `DECLINED`; `SECURITY_NOT_DISPATCHED_BY_D:...` | `EVIDENCE_MISSING`                       |
| Lane or session ceiling, session stopped | `ABSENT`, `DECLINED` with the session's refusal code     | `EVIDENCE_MISSING`                       |
| LP mint derivation fails                 | LP `ABSENT`, `NOT_REQUESTED`                             | `EVIDENCE_MISSING`                       |
| Timeout or transport error               | Exchange `NOT_READ`                                      | `REQUEST_NOT_OK` / `RESPONSE_INCOMPLETE` |
| Response over the lane limit             | `PARTIAL_OVERFLOW`, withheld whole                       | `RESPONSE_INCOMPLETE` (METADATA basis)   |
| Non-2xx status                           | Exchange retained                                        | `REQUEST_NOT_OK`                         |
| Completed after `D`                      | Exchange retained, real completion time                  | `COMPLETED_AFTER_DECISION`               |
| `D > F`                                  | As received; flow `STALE_DATA`                           | Stale where `D - d > 15,000`             |
| Tracked request unresolved at the bound  | No snapshot, no seal; role `ABSENT` (§8.1)               | Not evaluated                            |
| Dispatched, no observer evidence         | No evaluation, no seal; role `ABSENT` (§8.3)             | Not evaluated                            |
| Seal refused or write failure            | Role `ABSENT` with reason                                | Runtime result kept in memory only       |
| Ledger agreement fails at verification   | Role fails (§10.2)                                       | Reported, not trusted                    |

## 12. Component pins (CL12)

CL12 requires every component version in the CLI's maps to resolve to its source file's
last-change commit. The implementation commit changes four pinned sources:

| Map and key                         | Source                                  | Now       | After the pin refresh     |
| ----------------------------------- | --------------------------------------- | --------- | ------------------------- |
| Composition `composition`           | `cpmm-active-window-composition.ts`     | `7ab75c3` | The implementation commit |
| Composition `resultEvidence`        | `cpmm-active-window-result-evidence.ts` | `7ab75c3` | The implementation commit |
| Composition `observationEvidence`   | `cpmm-pool-observation-evidence.ts`     | `7ab75c3` | The implementation commit |
| New security map `securityEvidence` | `cpmm-security-evidence.ts`             | `e911753` | The implementation commit |

- **Unchanged**: composition `runCore` (`d11a57a`), `reconciliation` and `windowPlacement`
  (`7ab75c3`), `paperFlowPolicy` (`3570706`); every observation and history pin.
- **New map** `CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS` with its sources map, added to the
  CL12 loop, with Stage 4b's `componentVersions` keys: `lpEvidence` `ea19833`, `securityContext`
  `6916c48`, `acceptedSecurityContext` `1befecc`, `mintParser` `26f0ddd`, `poolStateAdapter`
  `52809e6`, `requestSession` `bebe191`, `sanitizer` `573738f`, and `securityEvidence` as above.
- **Order**: the implementation commit changes the four sources, so CL12 drifts at that commit by
  design; a following pin-refresh commit changes only the version constants in
  `cpmm-active-window.ts` (not itself a pinned source), and CL12 holds from there. No new source
  file, so no pin allowance (C11).

## 13. Tests (synthetic only; offline guard; fake timers; no network, environment or `data/`)

Outcomes are asserted from recorded timestamps, never from an assumed queue depth. Each ledger
control starts from a genuine pair (an observation bundle and a Stage 4b bundle sealed from the
same synthetic session), which must pass before the one edit.

| Id  | Requirement                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P01 | V3 passes the V3 check with `reservedAttempts = 10`; each relation violated alone is reported; V1 and V2 checks unchanged                                                                             |
| S01 | Both security calls are made after the enumeration returns and before the first readiness poll, LP first; none at `E`; V1 and V2 make none                                                            |
| S02 | Every recorded security `dispatchedAtMs >= R`                                                                                                                                                         |
| S03 | Scripted timelines: for each security entry, the Stage 4a outcome equals the rule applied to its recorded `dispatchedAtMs`, `completedAtMs` and `D`; fresh, late and cancelled cases                  |
| S04 | Readiness waits for settled tracked requests; `F` is never extended; a mint account in flight at `F` gives `FRESHNESS_DEADLINE` and `COMPLETED_AFTER_DECISION`                                        |
| S05 | `D = F` exactly: flow not `STALE_DATA`; a security dispatch at `R` is fresh (age `15,000`); a completion at exactly `D` is accepted                                                                   |
| S06 | Overshoot `D = F + 1`: flow `STALE_DATA`; a security dispatch at `R` is stale; the bundle is still sealed and verifies                                                                                |
| S07 | A call queued at `D` is refused `CALLER_CANCELLED` with no ledger entry, recorded `DECLINED`; a pacing sleep is interrupted at `D`; no security dispatch is later than `D`                            |
| S08 | In-flight at `D`: settles by timeout (`completedAtMs <= d + 10,000`) or at session stop (`REQUEST_ABORTED`); observer evidence present in both cases                                                  |
| S09 | Timer wakes after `F`: `D = F + 400`; the mint account, queued, dispatches at `F + 100` and completes at `F + 300`; flow `STALE_DATA`, LP (at `R`) stale, mint account fresh by itself; not qualified |
| W01 | Settle wait: both tracked requests settle within `CPMM_SECURITY_SETTLE_MS`; the snapshot is taken once, after both settle                                                                             |
| W02 | Unresolved: a tracked promise that never settles gives `SECURITY_CALL_UNRESOLVED:<component>`, no snapshot, no seal, flow unchanged; a later settlement changes nothing                               |
| F01 | Flow unchanged: the same decision state and `D` through the paper-flow policy give identical V2 and V3 results                                                                                        |
| F02 | `D` can move: on one scripted event sequence, V3's `D` is later than V2's (at most `F`) because readiness waits for the tracked requests                                                              |
| E01 | One snapshot: the builder, Stage 4a and the sealer receive identical frozen objects (spies); nothing is re-read                                                                                       |
| E02 | Evaluation uses the recorded `D`: with finalization long after `D`, a late completion stays `COMPLETED_AFTER_DECISION`                                                                                |
| E03 | Observer failure for the mint account: no evaluation, no seal, role `OBSERVER_EVIDENCE_MISSING:MINT_ACCOUNT`, flow unchanged; a captured entry that differs gives `OBSERVER_EVIDENCE_MISMATCH`        |
| E04 | Seal refusal and injected write failure are recorded in the role and change no other result                                                                                                           |
| V01 | Sync verifier on manifest `3` returns `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION`, never `VERIFIED`; with another role failing it keeps that status; async awaits Stage 4b and returns `VERIFIED`     |
| V02 | Profile binding: a changed `maxHttpAttempts`, lane `maxAttempts`, pacing, byte limit or timeout in the recorded limits, or a wrong digest, fails the role                                             |
| V03 | Bundle agreement: lanes that differ from the profile, a ledger over a ceiling, an entry on a disabled lane or a third `SECURITY` entry fails the role                                                 |
| V04 | A manifest digest that differs from the bytes read fails the role; a missing `--security-dir` is limited (exit `2`)                                                                                   |
| L01 | Exposure: each projection comes from the verifier's own read (no second read of either ledger file, by spy); a file changed after that read is not used; `null` when integrity fails                  |
| L02 | Exposure is additive: on every existing observation and Stage 4b fixture, all prior verification fields, statuses and codes are identical                                                             |
| L03 | Coverage: a Stage 4b ledger one entry shorter, or one longer, than the observation fails `SECURITY_LEDGER_COVERAGE`                                                                                   |
| L04 | Missing rows: a row removed from either side (resealed) fails `LEDGER_ROW_MISSING` for that side                                                                                                      |
| L05 | Contradictory dispatch fields: each of `lane`, `owner`, `purpose`, `dispatchedAtMs` and, for `OWNED`, `requestedIdentity` and `jsonRpcId`, changed alone, fails `LEDGER_DISPATCH_MISMATCH`            |
| L06 | Contradictory completion fields: `completedAtMs` and, for `OWNED`, `httpStatus`, `bodyComplete` and `error`, changed alone on an entry completed in both, fails `LEDGER_COMPLETION_MISMATCH`          |
| L07 | Valid transition: an entry pending in the observation and completed later (at or after `T_obs`) passes, for `UNRELATED` and `OWNED` entries; an `UNRELATED` entry pending in both passes              |
| L08 | Invalid transitions: completion before `T_obs`, an observation pending entry not in the pending form, an `OWNED` entry pending in Stage 4b, and completed-then-pending each fail                      |
| L09 | A failed agreement fails only the `SECURITY` role; the flow result and other roles are unchanged                                                                                                      |
| C01 | Compatibility (§14): V1 and V2 runs on fixed scripted inputs give identical requests, ledgers, decision states, flow results and evidence; historical fixtures verify with identical results          |
| C02 | Plan metadata: the V1 and V2 dry-run plans differ from the pre-change plans only in the three refreshed composition version values and the resulting `planDigestSha256`                               |
| K01 | CL12: the refreshed pins, the unchanged pins and every entry of the new security map resolve to their sources' last-change commits                                                                    |

## 14. Compatibility (V1 and V2)

**Promised, unchanged by Stage 4c**:

- V1 and V2 profiles, limits, request sequence, readiness, capture, `D`, decision state, flow
  results, evidence files and formats, and result manifest versions `1` and `2`.
- Verification of every historical bundle (captures 01 to 04, their acquisition, history,
  observation and result bundles, and Stage 4b fixtures): the same statuses, codes and fields as
  before. The new verifier fields are additive and the new status is reachable only from manifest
  version `3`.

**Not promised, and expected to change at the pin-refresh commit** (metadata, not behavior):

- The CLI's printed plan for V1 and V2 lists the composition map, so the `composition`,
  `resultEvidence` and `observationEvidence` values change, and with them `planDigestSha256`.
- New V1 and V2 results record those new values in their manifest's `componentVersions`.
- The new security map appears in the plan for V3 only, so V1 and V2 plans gain no key.
- Historical plan digests (for example capture 04's `3f4993b9…`) remain the records of what ran at
  their commits. No verifier recomputes them, and the result verifier checks recorded component
  versions as strings, so historical verification does not depend on current pins.

## 15. Limitations (explicit)

- `D` stays a supplied assertion bounded by the consistent decision interval; security evaluation
  is computed after sealing, as of `D`.
- Timer overshoot is not bounded by the code; it makes the flow stale, and Q never combines a
  stale flow with a fresh security result.
- `SOLANA_RPC` contention can make the mint account late or cancel it before dispatch; such runs
  cannot qualify.
- V3's additional wait can move `D` relative to V2 for the same window (§3.6).
- RugCheck and the bundler are not requested while T3 is open, so their Stage 4a results are
  `EVIDENCE_MISSING`; `securityRequirementsComplete` stays literal `false`.
- Ledger agreement compares only fields present in both snapshots: `UNRELATED` entries carry no
  status, body or error fields in the Stage 4b bundle, so those are compared only where the
  observation and Stage 4b both record them (`OWNED` entries).
- `T_obs` is a lower bound on the observation read time, not the read time itself.
- The profile digest binds the bundle to the enforced profile, not to provider behavior or quota.
- No slot coherence between the LP batch and the mint account is claimed.
- Capture 04 cannot be qualified retroactively.

## 16. Questions for review

1. **Settle bound**: `CPMM_SECURITY_SETTLE_MS = 2,000` (proposed), or another value?
2. **Coverage**: exact `endLength` equality (proposed, since the session stops right after the
   observation snapshot), or allow the Stage 4b ledger to extend past the observation interval
   with those entries uncompared?
3. **Stage 4b amendment**: record the additive `ledger` projection as a short amendment to the
   Stage 4b contract (proposed), or as a Stage 4c-only note?

## 17. Implementation record (for review)

### 17.1 What exists (uncommitted to `main`; local commits only)

- `cpmm-active-window-composition.ts`: `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3` (V2 with
  `32` attempts), its label, `CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS` (`reservedAttempts` `2`,
  `settleMs` `2,000`), `checkCpmmActiveWindowProfile(limits, security)`, the option
  `securityRetrieval: { componentVersions }` and the private helper (keys, observer, dispatch,
  readiness, cancellation at `D`, settle wait, frozen snapshot, Stage 4a at `D`, seal, role).
- `cpmm-active-window-result-evidence.ts`: manifest version `3` with the `security` field, the
  status `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION`, `verifyCpmmActiveWindowResultWithSecurity`,
  the profile and lanes digests, and `checkCpmmSecurityLedgerAgreement` (§10).
- `cpmm-pool-observation-evidence.ts`: the opt-in `sessionLedger` projection (§10.1).
- `cpmm-security-evidence.ts`: `verifyCpmmSecurityEvidenceForBinding` also returns `ledger` and
  `sessionLanes` (the Stage 4b amendment, Stage 4b contract §16).
- `cpmm-active-window.ts`: `--profile v3`, `--security-dir`, verify always through the
  asynchronous verifier, the V3-only security output, attempts and component map in the plan, and
  `CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS` with its sources in CL12.

### 17.2 Corrections and clarifications settled by the implementation

| Item               | Settled                                                                                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §10.3 pending form | A pending observation row may carry an integer `httpStatus` (headers before body); an `OWNED` status already recorded must be preserved (`STATUS_CHANGED`)                                                      |
| §4.1 ids           | Explicit, caller-assigned ids from `session.nextJsonRpcId()`, the same value in the body and the ledger                                                                                                         |
| §9.2 exit code     | A V3 result verified without `--security-dir` exits `4` (`SOURCE_MISSING:SECURITY`), as every missing source role does                                                                                          |
| §9.1 reasons       | `DECISION_NOT_CAPTURED` added; write failures are `SEAL_REFUSED:<code>`                                                                                                                                         |
| §10.1 code         | No `SESSION_LEDGER_NOT_EXPOSABLE` code; a null projection yields `LEDGER_AGREEMENT_UNAVAILABLE:OBSERVATION`                                                                                                     |
| Setup refusals     | `SECURITY_REQUIRES_PROFILE_V3`, `SECURITY_REQUIRES_WINDOW_SEMANTICS`, `PROFILE_V3_REQUIRES_SECURITY_RETRIEVAL`, `SECURITY_COMPONENT_VERSIONS_INVALID`, `OUTPUT_EXISTS:SECURITY`                                 |
| Canonical encoding | `profileSha256` and `sessionLanesSha256` are SHA-256 of sorted-key JSON                                                                                                                                         |
| Declined calls     | Recorded as `SECURITY_NOT_DISPATCHED_BY_D:<session refusal>` in the lifecycle; the Stage 4b slot is `ABSENT`, `DECLINED`                                                                                        |
| Failed agreement   | Fails the `SECURITY` role, so the result verification is `SOURCE_FAILED` and the run's outcome `EVIDENCE_NOT_VERIFIED`; the flow section itself is unchanged                                                    |
| Test seams         | `dropSecurityCapture` and `holdSecurityRequest` (tests only, default absent), next to the existing `beforeObservationSeal` seam                                                                                 |
| Opt-in read        | `exposeSessionLedger` is accepted by the credentials key check and read as an own data property only; a revoked proxy or accessor is not an opt-in and never throws                                             |
| Profile, any role  | Review fix: the recorded label and complete V3 limits are checked for every version `3` result, also when the role is `ABSENT` (`PROFILE_LABEL`, `PROFILE_LIMITS` fail the role)                                |
| Security entries   | Review fix: every `SECURITY` ledger entry must be the LP batch or mint-account purpose (`SECURITY_ENTRY_PURPOSE:<seq>`) on `SOLANA_RPC` (`SECURITY_ENTRY_LANE:<seq>`), at most one of each (`SECURITY_ENTRIES`) |

### 17.3 Tests (synthetic, offline guard)

Composition (`cpmm-active-window-composition.test.ts`, "Stage 4c"): P01, setup refusals,
S01/S02/W01 and F02 (V2 `D` earlier than V3 `D`, equal counts), L01/L02 (projection equals the
sealed window, additive, null after tampering), V01, V02/V04, S04/S05/E02, S07 (a call waiting on
the chain at `D` refused `CALLER_CANCELLED`), S08 (timeout after `D`), S06/S09 (a poll woken `400`
ms late: flow `STALE_DATA`, LP timed out, mint account dispatched at `F` and complete by `D`), W02,
E03 and E04. V05 (review fix): an `ABSENT`-role result with valid V3 metadata verifies as a flow
result, and a wrong label or wrong limits each fail the role with the flow result unchanged. V03
(review fix): resealed copies of the genuine Stage 4b bundle, rebound to the result, with an
unexpected `SECURITY` purpose, a security purpose on a disabled lane, a disabled lane used by another
owner and one attempt over the `32` `SOLANA_RPC` and total ceilings each fail through the result
verifier; the same bundle resealed without an edit is the passing control. Result evidence ("Stage 4c ledger agreement"): L03-L08 from one genuine pair sealed
from a real `PaperRequestSession` whose mint-account response has headers (`200`) and a body still
pending at the observation snapshot; the stop then records `REQUEST_ABORTED` with the status kept,
and the pair agrees with one pending transition. CLI (`cpmm-active-window.test.ts`): P01/C02 plans,
a V3 live rehearsal verified with and without `--security-dir`, and CL12 over the new map.

C01 was also checked outside the suites: five scripted V1/V2 windows (active, burst, quiet, late
page) gave byte-identical requests, decision states, flow results, verification and evidence files
before and after the change; and the four historical captures verify with identical output.

### 17.4 Not covered, and limitations

- A pacing sleep interrupted at `D` (S07's second form) is not reachable on the scripted timeline:
  the page request's own timeout keeps the LP dispatch at least `2,500 ms` before `F`. The chain
  wait is covered instead.
- E01 is covered by the single frozen snapshot in code, not by spies; L01's "no second read" is
  covered by equality with the sealed window and the tamper control, not by an fs spy.
- V03's resealed bundles edit the ledger only; plan lanes that differ from the profile
  (`SESSION_LANES_MISMATCH`) are still exercised only through genuine bundles.
- In the run core the owner's `25,000 ms` drain outlasts the `10,000 ms` request timeout, so a
  pending row at the observation snapshot arises only for a security request dispatched late
  (overshoot); the corrected rule is exercised at the session level, not end to end.
- Historical verification was compared without `--analysis-credentials` (no credential is read),
  so the transaction analysis replay of captures 01-04 was not re-run.
- In the guarded run, the `afterAll` clean-up of `cpmm-pool-observation-evidence.test.ts` (an
  unchanged file, 8,578 temporary files) can exceed its `10,000 ms` hook limit on this machine. It
  does so with the unchanged sources as well (same file count); all 107 tests in the file pass.
