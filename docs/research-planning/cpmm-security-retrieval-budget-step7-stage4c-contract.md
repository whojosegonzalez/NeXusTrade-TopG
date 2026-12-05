# Step 7 CPMM Security Retrieval and Budget Contract (Stage 4c, Revision 2, For Review)

**Status**: design only, for independent review. Nothing is implemented, wired, approved or
authorized. No request, credential load, profile, limit, component pin, dependency, capture,
operator packet, wallet or historical-evidence change is part of this document. Every
qualification and admission flag stays `false`. Capture `cpmm-active-window-04` is not qualified
retroactively.

**Revision 2** answers the review of revision 1 (`761dd992619ea3d98a087fd53c7a3339f28b0eda`):

1. **Decided by review**: the enumeration cutoff slot as floor; FIFO on `SOLANA_RPC` (no session
   change); a first V3 profile with `32` RPC attempts (`8` reserved, `2` for LP and mint, `22` for
   transactions); both optional provider lanes **disabled** while T3 is open; the provider
   endpoint decision **deferred** until those providers are in scope; the `SECURITY` manifest link
   kept in Stage 4c; combined qualification kept in Q.
2. The actual `D` boundary: equality at `F`, timer overshoot, queued requests that reach `D`
   before dispatch, and bounded settlement of in-flight requests (§3).
3. The fixed queue-depth guarantee (`k <= 3`) is removed; tests decide outcomes from recorded
   dispatch and completion timestamps (§3.6, §12).
4. Flow policy is tested unchanged on the same inputs and `D`; V3's additional wait can move `D`,
   and that is documented (§3.5).
5. One finalized exchange set and ledger snapshot for evaluation and sealing, evaluated at the
   recorded `D`; the outcome when a dispatched exchange never yields observer evidence (§8).
6. V3 result verification: asynchronous, awaiting the Stage 4b verifier, binding the full enforced
   profile including attempt ceilings, and checking pacing and byte limits against the bundle
   (§9).
7. The component pin refreshes CL12 requires (§11).

It builds on:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  `RaydiumCpmmLpEvidence.ts` and `CpmmPaperSecurityContext.ts`, accepted and integrated.
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  `cpmm-security-evidence.ts`, accepted and integrated on `main` at
  `e911753a4ff8a5a2267f6d58e120e5b0a29a7cf8`. Its decision N3 assigns this slice the binding of
  session limits to the reviewed profile.
- The accepted active-window composition (`cpmm-active-window-composition.ts`), reconciliation
  (`cpmm-window-reconciliation.ts`), result evidence and CLI, and the V2 profile used by capture 04.

**Purpose**: retrieve the LP batch and the mint account inside one active-window run so that each
completes before `D` and is at most `15,000 ms` old at `D`, under a reviewed profile with an
explicit request budget; seal them with Stage 4b; and link the bundle from the run's result by
manifest digest, with the enforced profile bound to it. Combined qualification (paper-flow
eligibility and security at the same `D`) stays in Q.

## 0. Decisions in brief

| Id      | Decision (D: decided by review of revision 1; P: proposed here)                                                                                                                                                             |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C1**  | P. LP batch and mint account are called in the during-observation hook immediately after the enumeration returns a usable cutoff, before the first readiness poll (§3.2).                                                   |
| **C2**  | P. Readiness also waits for both security calls to settle; the freshness deadline `F = cutoff.retrievedAtMs + 15,000` is unchanged and never extended (§3.3).                                                               |
| **C3**  | P. At `D`, security calls not yet dispatched are cancelled before dispatch; in-flight ones settle within the request timeout or at session stop; nothing is dispatched after `D` (§3.4).                                    |
| **C4**  | D. Slot floor: the enumeration cutoff slot (§4.2).                                                                                                                                                                          |
| **C5**  | D. FIFO on `SOLANA_RPC`; no session or priority change (§3.6).                                                                                                                                                              |
| **C6**  | D. Profile `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3`: `SOLANA_RPC` 32 attempts (8 reserved, 2 security, 22 transactions); `RUGCHECK` and `SOLANA_TRACKER` disabled (T3 open); V1 and V2 unchanged (§5).               |
| **C7**  | D. Provider endpoints, keys and base URLs are deferred until the providers are in scope; V3 loads no new credential (§7).                                                                                                   |
| **C8**  | P. One finalized ledger snapshot and exchange set, taken after the run returns, feeds both evaluation (at the recorded `D`) and sealing; a dispatched exchange without observer evidence is never evaluated or sealed (§8). |
| **C9**  | D for the link, P for the details. Result manifest version `3` with a `SECURITY` role bound by manifest digest and the full enforced profile; asynchronous verification awaiting Stage 4b (§9).                             |
| **C10** | D. Combined qualification, including binding target, `D` and floor across bundles, stays in Q (§9.4).                                                                                                                       |

## 1. What exists and what is missing

| Need                            | Exists                                                                                  | Missing (this slice)                                                |
| ------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| LP and authority evaluation     | Stage 4a, pure                                                                          | Nothing                                                             |
| Sealing and verification        | Stage 4b                                                                                | Nothing                                                             |
| Requests at the right time      | AMM-bound `PaperCandidateSecurityEvidenceLoader.ts` (no `D`, no window)                 | Placement inside the active-window run, between cutoff and `D`      |
| A budget that admits them       | V2: 30 `SOLANA_RPC` attempts (8 reserved, 22 transactions)                              | V3: 32 attempts with 2 reserved for security                        |
| Bound session limits (N3)       | Stage 4b records `sessionLanes` as `SUPPLIED_SESSION_LIMITS`                            | The full enforced profile recorded and verified against the bundle  |
| Link from the run to the bundle | Result roles `ACQUISITION`, `BOOTSTRAP`, `ENUMERATION`, `OBSERVATION`; verifier is sync | A `SECURITY` role and an asynchronous verifier that awaits Stage 4b |

## 2. Scope

**In Stage 4c** (implementation after acceptance, then the CL12 pin refresh and any pin allowance
in separate commits, §11):

- `cpmm-active-window-composition.ts`: the V3 profile and its check, the security phase (§3), the
  finalization, evaluation and sealing (§8), the explicit profile label and digest in the result
  record (§9).
- `cpmm-active-window-result-evidence.ts`: manifest version `3`, the `SECURITY` role, the
  asynchronous verifier (§9).
- `cpmm-active-window.ts` (CLI): `--profile v3`, `--security-dir` for `--verify`, the new
  component map and pins (§11); V1 and V2 plans and outputs byte-for-byte unchanged.
- Tests and documentation (assessment, runbook, operator notes).

**Unchanged**: Stage 4a and 4b modules, `PaperRequestSession`, the run core
(`cpmm-pool-observation-run.ts`), the sanitizer, acquisition, history, observation, reconciliation
and paper-flow policy modules, the V1 and V2 profiles, every dependency and all historical
evidence. No live run is authorized; a V3 capture needs its own operator packet and explicit
approval.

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

- After step 3 returns usable, the hook calls `session.dispatch` for the LP batch and then the mint
  account (both `SOLANA_RPC`, owner `SECURITY`), without awaiting the first before calling the
  second, and before the first readiness poll. Both calls pass the run's `securityQueue` abort
  signal as **wait signals only** (never as link signals), so cancelling it can stop a queued call
  but never an in-flight request.
- The session's per-lane chain serves `SOLANA_RPC` calls in call order (FIFO) with `2,500 ms`
  dispatch pacing and serialization. Owner resolutions already chained wait ahead of them.
- Each call's dispatch time is at or after `R`: the calls are made only after the enumeration has
  returned, which is after its cutoff request was dispatched. Tests check this from recorded
  timestamps (S02).

### 3.3 Readiness with security

A security call is **settled** when its `dispatch` promise has returned, either refused before
dispatch (no ledger entry) or completed (its ledger entry has `completedAtMs`). Readiness in V3
requires both security calls settled in addition to the V2 conditions. `F` is not moved, and the
poll rule (`t >= F`) is unchanged.

### 3.4 The `D` boundary

- **Capture rule**: capture happens at the first poll with `ready` or `t >= F`; `D` is the clock
  read inside capture, so `D >= t`.
- **Equality at `F`**: if `D = F`, the flow decision age `D - R` is exactly `15,000 ms`, which the
  reconciliation accepts (it blocks only `D - R > 15,000`, `STALE_DATA`). Every security dispatch
  at `d >= R` then has age `D - d <= 15,000`, which Stage 4a accepts (inclusive). Completion
  `completedAtMs = D` is accepted (completion at or before `D`).
- **Timer overshoot**: sleeps and the event loop can return late, so a poll may read `t > F` and
  `D > F`. The code bounds nothing here. Then `D - R > 15,000`: the flow reconciliation blocks with
  `STALE_DATA`, and any security dispatch `d < D - 15,000` is stale for Stage 4a. Neither result
  can be positive; the security result is still evaluated and sealed as of that `D`.
- **Queued at `D`**: immediately after the clock read that sets `D`, inside the same synchronous
  capture, the hook aborts `securityQueue`. A security call that has not dispatched reaches the
  session's pre-dispatch recheck (after the previous `SOLANA_RPC` exchange finishes, which the
  request timeout bounds) and is refused with `CALLER_CANCELLED`: no ledger entry, so it can never
  be dispatched after `D`. It is recorded as Stage 4b `ABSENT` with reason `DECLINED`, and the run
  records the session's refusal code (`SECURITY_NOT_DISPATCHED_BY_D:CALLER_CANCELLED`). A call
  refused for any other reason (lane or session ceiling, session stopped, lifetime) is `DECLINED`
  with that code.
- **In-flight at `D`**: a request dispatched at `d <= D` and still in flight is not cancelled. It
  settles by `d + requestTimeoutMs (10,000)` as `REQUEST_TIMED_OUT`, or earlier, or at session stop
  as `REQUEST_ABORTED`; in every case the session sets `completedAtMs` and invokes the exchange
  observer in its `finally` block. The accepted timing relation (latest `E` is the nominal end
  minus the post-decision margin `10,000`, the decision age `15,000` and the enumeration deadline
  `30,000`) places `F` at least `10,000 ms` before the nominal end, so with `D <= F` an in-flight
  request settles by the nominal end of the observation. With overshoot it can settle later, and
  the session stop still bounds it. No new timer is added.
- **Late completions**: a request that completes after `D` keeps its real `completedAtMs`. Stage
  4a reports `COMPLETED_AFTER_DECISION` at the recorded `D` (§8), an established negative.

### 3.5 Flow is unchanged; `D` can move

- The paper-flow policy and the reconciliation are not changed. Given the same decision state and
  the same `D`, V2 and V3 produce the identical flow result (test F01).
- V3's readiness also waits for the security calls, so for the same live events `D` can be later
  than V2 would have chosen, up to `F`. A later `D` can include more settled records in the
  decision state, and so a different flow result than a V2 run of the same window. This is a
  property of the run, not of the policy, and is documented, not prevented. `D` never exceeds the
  V2 bound: the capture rule at `F` is unchanged.

### 3.6 Contention (FIFO, no fixed bound)

No queue-depth guarantee is claimed. Whether the mint account completes before `D` depends on the
owner resolutions chained ahead of it, their latencies and the pacing; the outcome is decided only
from the recorded `dispatchedAtMs`, `completedAtMs` and `D` (tests S03-S06). Contention can make
the mint account late, cancelled before dispatch or absent, giving an established negative or an
unavailable result, never a positive one. For scale only: capture 04 made `9` `SOLANA_RPC`
attempts (`3` of them `getTransaction`, all direct starts, none queued), `7` before `D`.

## 4. Requests

### 4.1 Exact bodies (Stage 4b §6.1, unchanged)

| Component      | Lane         | Owner, purpose                       | Request                                                                                                                      |
| -------------- | ------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `LP_BATCH`     | `SOLANA_RPC` | `SECURITY`, `CPMM_LP_SECURITY_BATCH` | `getMultipleAccounts` of `[pool, vault0, vault1, lpMint]`, `commitment: "confirmed"`, `encoding: "base64"`, `minContextSlot` |
| `MINT_ACCOUNT` | `SOLANA_RPC` | `SECURITY`, `CANDIDATE_MINT_ACCOUNT` | `getAccountInfo` of the mint, `encoding: "jsonParsed"`, `commitment: "confirmed"`                                            |
| `RUGCHECK`     | disabled     | none                                 | Not requested in V3: Stage 4b `ABSENT`, `NOT_REQUESTED`                                                                      |
| `BUNDLER`      | disabled     | none                                 | Not requested in V3: Stage 4b `ABSENT`, `NOT_REQUESTED`                                                                      |

- JSON-RPC ids come from the session's allocation; bodies are rendered exactly as Stage 4b
  regenerates them (I4).
- **Keys**: `pool` is the target; `vault0` and `vault1` come from the run's own adapter-validated
  acquisition snapshot; `lpMint` is derived with the installed SDK and `CPMM_LP_MINT_SEED_PINNED`.
  A derivation failure dispatches no LP batch (`ABSENT`, `NOT_REQUESTED`, run code
  `LP_MINT_DERIVATION_FAILED`).
- Exchanges are captured with `captureCpmmSecurityExchange` through the run's existing exchange
  observer fan-out (`registerExchangeObserver`), keyed by ledger `seq`.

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
`requestTimeoutMs` `10,000`; session lifetime, owner, queue and recorder limits. The security
phase sits inside the existing post-window budget (§3.4), so no lifetime relation changes.

### 5.2 Profile check (V3)

`checkCpmmActiveWindowProfile` keeps every relation. For V3 the allocation relation uses
`reservedAttempts = 10` (the existing `8` plus `2` security), so `maxHttpAttempts` equals
`SOLANA_RPC.maxAttempts` and is at least `10 + maxTrackedSignatures` (`32 >= 32`). V1 and V2 keep
`8`.

### 5.3 Cost per run

Two additional RPC calls (one `getMultipleAccounts` of four accounts, one `getAccountInfo`). No
provider calls, no retries.

## 6. Binding the enforced profile (N3)

- The result's lifecycle record carries the profile **label set explicitly** from the selected
  profile (today V1 and V2 are inferred from the queue setting; V3 is never inferred) and the
  complete enforced limits object, as V1 and V2 already record.
- New fields: `profileSha256`, the SHA-256 of `JSON.stringify(canonical(limits))` over the complete
  enforced `CpmmObservationRunLimits` (session `lifetimeMs`, `maxHttpAttempts`,
  `requestTimeoutMs`, every lane's `maxAttempts`, `pacingMs`, `maxResponseBytes`, and every owner,
  queue, adapter and recorder limit), using Stage 4b's canonical encoding; and `sessionLanesSha256`
  over exactly the `{ pacingMs, maxResponseBytes }` record per lane that the run passes to
  `sealCpmmSecurityEvidence`.
- The run derives `sessionLanes` only from the enforced V3 profile. The Stage 4b bundle format does
  not change; it keeps labelling the lanes `SUPPLIED_SESSION_LIMITS`, and §9 checks them.

## 7. Credentials and endpoints

- V3 uses only `SOLANA_RPC_URL` and `SOLANA_WS_URL`, handled as today. The sealer receives
  `credentials.urls = [SOLANA_RPC_URL, SOLANA_WS_URL]` and `credentials.additional = []`.
- Provider endpoints, base URLs and keys (RugCheck, Solana Tracker) are **deferred** to the slice
  that brings those providers into scope, after T3. V3 reads no provider configuration.

## 8. Finalization, evaluation and sealing

### 8.1 One finalized snapshot

- **When**: after the observation run returns. By then the session has stopped, so every security
  call has settled (§3.4) and every observer callback has run.
- **What**, taken once and frozen: the session ledger from `seq` 1 (one read of the whole ledger),
  and the captured raw exchanges for the `SECURITY` entries in it, keyed by `seq`.
- **Consistency**: every `SECURITY` ledger entry with one of the two purposes must have exactly one
  captured raw exchange whose `entry` equals it field for field, and every captured exchange must
  have its ledger entry. Calls refused before dispatch have neither and are `ABSENT`, `DECLINED`.
- The same frozen objects are passed to `buildCpmmSecurityEvaluationInput`, to Stage 4a and to
  `sealCpmmSecurityEvidence`; nothing is re-read between them.

### 8.2 Evaluation at the recorded `D`

Stage 4a is evaluated at the target, the cutoff floor and **the recorded `D`** from the decision
state, never at the finalization time. Exchanges keep their real completion times, so one that
completed after `D` stays late (`COMPLETED_AFTER_DECISION`). This is the same "computed after
sealing, as of `D`" basis as flow eligibility; no security answer exists at `D`. A builder
precondition `MISMATCH` is recorded and blocks the security result. The paper-flow decision never
depends on the security result or the seal.

### 8.3 A dispatched exchange without observer evidence

If a `SECURITY` ledger entry has no captured raw exchange (the observer fan-out recorded a failure,
`captureCpmmSecurityExchange` refused the observed evidence, or the entries differ):

- no Stage 4a evaluation is claimed: evaluating it as absent would report a dispatched request as
  never made;
- no seal is attempted: Stage 4b would refuse it (`LEDGER_SNAPSHOT_INVALID:UNCLAIMED_SECURITY_DISPATCH`)
  because the ledger holds the dispatch;
- the `SECURITY` role is `ABSENT` with `OBSERVER_EVIDENCE_MISSING:<component>` (or
  `OBSERVER_EVIDENCE_MISMATCH:<component>`), and the fan-out failure stays in the run's
  instrumentation record;
- the flow result is unchanged, and Q cannot qualify the run.

### 8.4 Sealing

`sealCpmmSecurityEvidence` with `bundleId` `<runId>-security` (at most 61 characters for a
52-character run id), the frozen ledger and exchanges, the V3 `sessionLanes`, the security
component versions (§11), the Stage 4a result as the claim, and the credentials of §7. A refusal or
write failure is recorded in the `SECURITY` role and changes nothing else.

## 9. Result linkage and verification

### 9.1 The `SECURITY` role (manifest version `3`, V3 only)

- `PRESENT`: `{ manifestSha256, bundleId, profileLabel, profileSha256, sessionLanesSha256 }`.
- `ABSENT` with a reason: `RUN_STOPPED_BEFORE_SECURITY`, `OBSERVER_EVIDENCE_MISSING:<component>`,
  `OBSERVER_EVIDENCE_MISMATCH:<component>`, `SEAL_REFUSED:<code>`, `WRITE_FAILED`.
- Manifest versions `1` and `2` are unchanged and verify exactly as today; V1 and V2 runs never
  write version `3`.

### 9.2 Asynchronous verification

- `verifyCpmmActiveWindowResult` stays synchronous and unchanged for versions `1` and `2`. On a
  version `3` manifest it verifies everything except the `SECURITY` role and returns a status that
  is never `VERIFIED`, with code `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION`, so a synchronous
  caller cannot mistake a V3 result for verified.
- New `verifyCpmmActiveWindowResultWithSecurity(resultDir, options & { securityDir })`, async: it
  runs the synchronous checks, then **awaits** `verifyCpmmSecurityEvidenceForBinding(securityDir)`
  and applies §9.3. The CLI's `--verify` always uses it and takes `--security-dir`; a V3 result
  without that directory is limited (exit `2`), like any missing source role.

### 9.3 Checks binding the profile to the bundle

1. The recorded label is `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3`; the recorded limits equal
   the module's frozen V3 constant; `profileSha256` equals the digest of both. A difference in any
   enforced value, attempt ceilings included, fails the role.
2. The bundle's manifest digest (of the bytes read) equals the role's `manifestSha256`.
3. The bundle's `sessionLanes` equal the profile's per-lane `{ pacingMs, maxResponseBytes }` for
   all four lanes, and hash to `sessionLanesSha256`.
4. Attempt ceilings against the bundle's ledger: total entries at most `maxHttpAttempts`; entries
   per lane at most that lane's `maxAttempts`; no entry on a disabled lane; at most two `SECURITY`
   entries, one per purpose.
5. The bundle's ledger agrees, field by field on the projected fields, with the observation
   bundle's recorded session ledger for every `seq` both hold (the same session).
6. The Stage 4b verification is reported beside the other roles (integrity, retention, transport,
   recomputation, scoped). Its scoped result is reported, not combined with flow.

### 9.4 What stays in Q

Binding the security bundle's supplied target, `D` and floor to the active window's pool, mint,
`D` and cutoff slot, and any combined eligibility, are Q's. Stage 4c records and verifies the link
and the profile only.

## 10. Failure handling (fail closed, no retries)

| Event                                    | Recorded as                                              | Stage 4a outcome at `D`                  |
| ---------------------------------------- | -------------------------------------------------------- | ---------------------------------------- |
| Call still queued at `D`                 | `ABSENT`, `DECLINED`; `SECURITY_NOT_DISPATCHED_BY_D:...` | `EVIDENCE_MISSING`                       |
| Lane or session ceiling, session stopped | `ABSENT`, `DECLINED` with the session's refusal code     | `EVIDENCE_MISSING`                       |
| LP mint derivation fails                 | LP `ABSENT`, `NOT_REQUESTED`                             | `EVIDENCE_MISSING`                       |
| Timeout or transport error               | Exchange `NOT_READ`                                      | `REQUEST_NOT_OK` / `RESPONSE_INCOMPLETE` |
| Response over the lane limit             | `PARTIAL_OVERFLOW`, withheld whole                       | `RESPONSE_INCOMPLETE` (METADATA basis)   |
| Non-2xx status                           | Exchange retained                                        | `REQUEST_NOT_OK`                         |
| Completed after `D`                      | Exchange retained, real completion time                  | `COMPLETED_AFTER_DECISION`               |
| `D > F` (overshoot)                      | As received                                              | Stale where `D - d > 15,000`             |
| Dispatched, no observer evidence         | No evaluation, no seal; role `ABSENT` (§8.3)             | Not evaluated                            |
| Seal refused or write failure            | Role `ABSENT` with reason                                | Runtime result kept in memory only       |

## 11. Component pins (CL12)

CL12 requires every component version in the CLI's maps to resolve to its source file's
last-change commit. Stage 4c needs:

- **Refreshed** (sources change in the implementation commit): `composition`
  (`cpmm-active-window-composition.ts`, now `7ab75c3`) and `resultEvidence`
  (`cpmm-active-window-result-evidence.ts`, now `7ab75c3`) in
  `CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_VERSIONS`.
- **Unchanged**: `runCore` (`d11a57a`), `observationEvidence` and `reconciliation` and
  `windowPlacement` (`7ab75c3`), `paperFlowPolicy` (`3570706`); every history and observation pin.
  If the implementation must touch the run core after all, `runCore` is refreshed too and the
  contract is revised first.
- **New map** `CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS` with sources, added to the CL12 loop,
  matching Stage 4b's `componentVersions` keys, at their current last-change commits:
  `lpEvidence` `ea19833` (`RaydiumCpmmLpEvidence.ts`), `securityContext` `6916c48`
  (`CpmmPaperSecurityContext.ts`), `acceptedSecurityContext` `1befecc`
  (`PaperCandidateSecurityContext.ts`), `mintParser` `26f0ddd` (`SolanaRpcMintAccountParser.ts`),
  `poolStateAdapter` `52809e6` (`RaydiumCpmmPoolStateAdapter.ts`), `requestSession` `bebe191`
  (`PaperRequestSession.ts`), `sanitizer` `573738f` (`evidence-credential-sanitizer.ts`),
  `securityEvidence` `e911753` (`cpmm-security-evidence.ts`).
- **Order**: the implementation commit changes the two sources, so CL12 drifts at that commit by
  design; a following pin-refresh commit changes only the version constants in
  `cpmm-active-window.ts` (which is not itself a pinned source) to the implementation commit, and
  CL12 holds from there. A new source file, if review prefers one for the retrieval helper, also
  needs an exact `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER` entry with near-miss refusals, in its own
  commit.

## 12. Tests (synthetic only; offline guard; fake timers; no network, environment or `data/`)

Outcomes are asserted from recorded timestamps, never from an assumed queue depth.

| Id  | Requirement                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P01 | V3 passes the V3 check with `reservedAttempts = 10`; each relation violated alone is reported; V1 and V2 checks, plans and outputs are byte-for-byte unchanged                                                                              |
| S01 | Both security calls are made after the enumeration returns and before the first readiness poll, LP first; none at `E`; V1 and V2 make none                                                                                                  |
| S02 | Every recorded security `dispatchedAtMs >= R`                                                                                                                                                                                               |
| S03 | Scripted timelines (resolutions ahead, latencies): for each security entry, the Stage 4a outcome equals the rule applied to its recorded `dispatchedAtMs`, `completedAtMs` and `D`; includes a fresh case, a late case and a cancelled case |
| S04 | Readiness waits for settled security calls; `F` is never extended; a mint account in flight at `F` gives `FRESHNESS_DEADLINE` and `COMPLETED_AFTER_DECISION`                                                                                |
| S05 | `D = F` exactly: flow not `STALE_DATA`; a security dispatch at `R` is fresh (age `15,000`); a completion at exactly `D` is accepted                                                                                                         |
| S06 | Overshoot `D = F + 1`: flow `STALE_DATA`; a security dispatch at `R` is stale; the bundle is still sealed and verifies                                                                                                                      |
| S07 | A call queued at `D` is refused `CALLER_CANCELLED` with no ledger entry, recorded `DECLINED`; no security dispatch is ever later than `D`                                                                                                   |
| S08 | In-flight at `D`: settles by timeout (`REQUEST_TIMED_OUT`, `completedAtMs <= d + 10,000`) or at session stop (`REQUEST_ABORTED`); observer evidence is present in both cases; finalization happens only after the run returns               |
| F01 | Flow unchanged: the same decision state and `D` through the paper-flow policy give identical V2 and V3 results                                                                                                                              |
| F02 | `D` can move: on one scripted event sequence, V3's `D` is later than V2's (and at most `F`) because readiness waits for security; documented, not an error                                                                                  |
| E01 | One snapshot: the builder, Stage 4a and the sealer receive identical frozen ledger and exchange objects (spies); nothing is re-read                                                                                                         |
| E02 | Evaluation uses the recorded `D`: with finalization long after `D`, a late completion stays `COMPLETED_AFTER_DECISION`                                                                                                                      |
| E03 | Observer failure for the mint account: no evaluation, no seal, role `OBSERVER_EVIDENCE_MISSING:MINT_ACCOUNT`, flow unchanged; a captured entry that differs from the ledger gives `OBSERVER_EVIDENCE_MISMATCH`                              |
| E04 | Seal refusal and injected write failure are recorded in the role and change no other result                                                                                                                                                 |
| V01 | The async verifier awaits Stage 4b and reports it; the sync verifier on manifest `3` is never `VERIFIED` (`SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION`); manifests `1` and `2` verify unchanged                                              |
| V02 | Profile binding: a changed `maxHttpAttempts`, lane `maxAttempts`, pacing, byte limit or timeout in the recorded limits, or a wrong digest, fails the role                                                                                   |
| V03 | Bundle agreement: lanes that differ from the profile, a ledger over a ceiling, an entry on a disabled lane, a third `SECURITY` entry, or a ledger that disagrees with the observation bundle fails the role                                 |
| V04 | A manifest digest that differs from the bytes read fails the role; a missing `--security-dir` is limited (exit `2`)                                                                                                                         |
| K01 | CL12: the refreshed composition pins, the unchanged pins and every entry of the new security map resolve to their sources' last-change commits                                                                                              |

## 13. Limitations (explicit)

- `D` stays a supplied assertion bounded by the consistent decision interval; security evaluation
  is computed after sealing, as of `D`.
- Timer overshoot is not bounded by the code; it makes the run stale, never positive.
- `SOLANA_RPC` contention can make the mint account late or cancel it before dispatch; such runs
  cannot qualify.
- V3's additional wait can move `D` relative to V2 for the same window (§3.5).
- RugCheck and the bundler are not requested while T3 is open, so their Stage 4a results are
  `EVIDENCE_MISSING`; `securityRequirementsComplete` stays literal `false`.
- The profile digest binds the bundle to the enforced profile, not to provider behavior or quota.
- No slot coherence between the LP batch and the mint account is claimed.
- Capture 04 cannot be qualified retroactively.

## 14. Questions for review

1. **Sync verifier on manifest `3`**: a never-`VERIFIED` status with
   `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION` (proposed), or refuse version `3` outright in the
   synchronous function?
2. **Retrieval code location**: inside `cpmm-active-window-composition.ts` (proposed; no new pinned
   file) or a new helper file with its own pin allowance and CL12 entry?
3. **Ledger agreement check (§9.3 item 5)**: include it in Stage 4c (proposed) or leave it to Q?
