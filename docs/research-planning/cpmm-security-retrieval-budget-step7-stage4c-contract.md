# Step 7 CPMM Security Retrieval and Budget Contract (Stage 4c, Revision 1, For Review)

**Status**: design only, for independent review. Nothing is implemented, wired, approved or
authorized. No request, credential load, profile, limit, component pin, dependency, capture,
operator packet, wallet or historical-evidence change is part of this document. Every
qualification and admission flag stays `false`. Capture `cpmm-active-window-04` is not qualified
retroactively.

It builds on:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  `RaydiumCpmmLpEvidence.ts` and `CpmmPaperSecurityContext.ts`, accepted and integrated.
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  `cpmm-security-evidence.ts`, capture, shared builder, claim projection, sealer and read-only
  verifier, accepted at `e911753a4ff8a5a2267f6d58e120e5b0a29a7cf8`. Its decision N3 assigns this
  slice the binding of session limits to the reviewed profile identifier and limits digest.
- The accepted active-window composition (`cpmm-active-window-composition.ts`) and its V2 profile
  (`PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2`), used by capture 04.

**Purpose**: retrieve the four security components inside one active-window run so that each
completes before `D` and is at most `15,000 ms` old at `D`, under a reviewed profile with an
explicit request budget; then seal them with Stage 4b and record the bundle's digest and the
profile binding in the run's result. Combined qualification (paper-flow eligibility and security
at the same `D`) stays in Q.

## 0. Decisions proposed in brief

| Id      | Proposal                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **C1**  | Security requests are dispatched in the during-observation hook immediately after the enumeration returns a usable cutoff, before the readiness loop, never earlier (§3).                                                      |
| **C2**  | Readiness additionally waits for every dispatched security exchange to settle; the freshness deadline (`cutoff.retrievedAtMs + 15,000`) is unchanged and never extended (§3.2).                                                |
| **C3**  | Freshness holds by construction: dispatch is at or after the cutoff retrieval and `D` is at most the cutoff retrieval plus `15,000 ms`. Stage 4a still checks it; a late completion is an established negative (§3.3).         |
| **C4**  | Slot floor (F2): the enumeration cutoff slot (§4.2).                                                                                                                                                                           |
| **C5**  | A new profile `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3`: `SOLANA_RPC` 32 attempts (10 reserved, 22 transactions), `RUGCHECK` 1, `SOLANA_TRACKER` 1, 34 in total; existing profiles unchanged (§5).                       |
| **C6**  | The profile's lane limits have a canonical limits digest (Stage 4b §5.2 encoding); the run passes exactly those limits to Stage 4b, and the result records the profile label and digest beside the bundle's manifest (§6, N3). |
| **C7**  | Provider base URLs are fixed constants of the profile, not configuration; only the Solana Tracker key is a new credential, optional, and supplied to the sealer explicitly (§7).                                               |
| **C8**  | Evaluation and sealing run after the observation seal, as of `D`, like flow eligibility; a seal failure never changes the flow decision (§8).                                                                                  |
| **C9**  | The active-window result gains a `SECURITY` source role bound by manifest digest; result manifest version `3` (§9).                                                                                                            |
| **C10** | Every failure (lane ceiling, session closed, timeout, overflow, non-2xx, missing key) fails closed to an established negative or an absent component; nothing retries (§10).                                                   |

## 1. What exists and what is missing

| Need                            | Exists                                                                                  | Missing (this slice)                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| LP and authority evaluation     | Stage 4a, pure                                                                          | Nothing                                                                  |
| Sealing and verification        | Stage 4b                                                                                | Nothing                                                                  |
| Requests at the right time      | AMM-bound `PaperCandidateSecurityEvidenceLoader.ts` (no `D`, no window)                 | Placement inside the active-window run, between cutoff and `D`           |
| A budget that admits them       | V2: 30 `SOLANA_RPC` attempts (8 reserved, 22 transactions); provider lanes `0` attempts | A reviewed V3 profile with security attempts and provider lanes          |
| Bound session limits (N3)       | Stage 4b records `sessionLanes` as `SUPPLIED_SESSION_LIMITS`                            | Profile identifier and limits digest recorded by the run, checkable by Q |
| Link from the run to the bundle | Result roles `ACQUISITION`, `BOOTSTRAP`, `ENUMERATION`, `OBSERVATION`                   | A `SECURITY` role bound by manifest digest                               |

## 2. Scope

**In Stage 4c** (implementation after acceptance of this contract, then a separate pin-allowance
commit if any new file is added):

- `cpmm-active-window-composition.ts`: the V3 profile, its profile check relations, the security
  phase (§3), readiness, the post-run evaluation and sealing call (§8).
- `cpmm-active-window-result-evidence.ts`: the `SECURITY` role and manifest version `3` (§9).
- `cpmm-active-window.ts` (CLI): `--profile v3`, the optional Solana Tracker key, help text; V1
  and V2 behavior byte-for-byte unchanged.
- A small module-private retrieval helper (new file or inside the composition; review decides),
  which only builds the four requests and records observer evidence through Stage 4b's capture.
- Tests, documentation (assessment, runbook, operator notes).

**Unchanged**: Stage 4a and 4b modules, `PaperRequestSession`, the sanitizer, the acquisition,
history, observation and reconciliation modules, the V1 and V2 profiles, every component pin,
dependency and historical evidence. No live run is authorized by this contract; a V3 capture
needs its own operator packet and explicit approval.

## 3. Placement and timing

### 3.1 The accepted timeline (unchanged)

1. Acknowledgement of the subscription at `tAck`.
2. Wait until `E = tAck + 60,000 + 5,000` (window plus warm-up).
3. One enumeration (deadline `30,000 ms`); a usable result carries `cutoff { slot, retrievedAtMs }`.
4. Readiness loop (`100 ms` polls) until nothing is outstanding, queued or pending, or until the
   freshness deadline `F = cutoff.retrievedAtMs + 15,000`.
5. `D` captured once, synchronously, at that poll.

### 3.2 The security phase (new, between steps 3 and 4)

- Immediately after step 3 returns a usable cutoff, and before the first readiness poll, the hook
  issues four dispatch calls in this order: LP batch and mint account on `SOLANA_RPC` (in that
  order), RugCheck on `RUGCHECK` and the bundler on `SOLANA_TRACKER`. Provider lanes run
  concurrently with `SOLANA_RPC`; within `SOLANA_RPC` the session's per-lane chain serves calls in
  call order with `2,500 ms` dispatch pacing and serialization.
- Readiness (step 4) additionally requires every security exchange that was dispatched to have
  settled (its observer evidence recorded). The freshness deadline `F` is not moved.
- A component the profile disables or the run cannot request (no key, lane ceiling) is not
  dispatched and is `ABSENT` (`NOT_REQUESTED` or `DECLINED`); readiness does not wait for it.

### 3.3 Freshness and completion

- **Age**: every security dispatch is at or after `cutoff.retrievedAtMs` (the call is made after
  the enumeration settles), and `D <= F = cutoff.retrievedAtMs + 15,000`. So
  `D - dispatchedAtMs <= 15,000` for every component by construction. Stage 4a still checks it.
- **Completion**: with readiness `READY`, every dispatched security exchange completed before `D`.
  With `FRESHNESS_DEADLINE`, a security exchange still in flight completes after `D`: Stage 4a
  reports `COMPLETED_AFTER_DECISION` (metadata-decided, Stage 4b METADATA basis), an established
  negative. The deadline is never extended to wait for security.
- **Rejected alternatives**: dispatching at `E` (before the enumeration) can precede `D` by more
  than `15,000 ms` (the enumeration alone may take `30,000 ms`); dispatching after `D` is refused
  by Stage 4a's completion rule.

### 3.4 Lane arithmetic (worst case, stated, not assumed away)

Let `k` be the number of `SOLANA_RPC` dispatches already chained ahead of the LP batch when it is
called (owner resolutions in flight or queued). With pacing `2,500 ms`, the LP batch dispatches
no earlier than `2,500 * (k + 1)` after the previous dispatch and the mint account `2,500 ms`
after that. The mint account completes before `F` only if
`2,500 * (k + 2) + latency <= 15,000` measured from the last enumeration dispatch, so at most
`k = 3` with low latency. Beyond that the run reaches `F`, the mint account is late, and the
result is an established negative, never a positive. No priority lane or session change is
proposed (Q6). For scale: capture 04 made `9` `SOLANA_RPC` attempts in total (`3` of them
`getTransaction`, all direct starts, none queued), `7` before `D` and `2` after.

## 4. Requests

### 4.1 Exact bodies (Stage 4b §6.1, unchanged)

| Component      | Lane             | Owner, purpose                        | Request                                                                                                                      |
| -------------- | ---------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `LP_BATCH`     | `SOLANA_RPC`     | `SECURITY`, `CPMM_LP_SECURITY_BATCH`  | `getMultipleAccounts` of `[pool, vault0, vault1, lpMint]`, `commitment: "confirmed"`, `encoding: "base64"`, `minContextSlot` |
| `MINT_ACCOUNT` | `SOLANA_RPC`     | `SECURITY`, `CANDIDATE_MINT_ACCOUNT`  | `getAccountInfo` of the mint, `encoding: "jsonParsed"`, `commitment: "confirmed"`                                            |
| `RUGCHECK`     | `RUGCHECK`       | `SECURITY`, `RUGCHECK_REPORT`         | `GET <RUGCHECK_BASE>/v1/tokens/{mint}/report`, `Accept: application/json`                                                    |
| `BUNDLER`      | `SOLANA_TRACKER` | `SECURITY`, `SOLANA_TRACKER_BUNDLERS` | `GET <SOLANA_TRACKER_BASE>/tokens/{mint}/bundlers`, `Accept: application/json`, `x-api-key`                                  |

- JSON-RPC ids come from the session's existing allocation; the bodies are rendered exactly as
  Stage 4b regenerates them, so I4 holds by construction.
- **Keys**: `pool` is the run's target; `vault0` and `vault1` come from the run's own acquisition
  snapshot (already in memory, adapter-validated); `lpMint` is derived with the installed SDK and
  `CPMM_LP_MINT_SEED_PINNED`, exactly as Stage 4a derives and checks it. A derivation failure
  dispatches no LP batch (`ABSENT`, `NOT_REQUESTED`), which Stage 4a reports as
  `EVIDENCE_MISSING`.
- Each exchange is captured with `captureCpmmSecurityExchange` in the session's
  `onExchangeComplete` observer; the raw exchanges stay in memory.

### 4.2 Slot floor (F2, proposed: the cutoff slot)

`minimumContextSlot` is the enumeration cutoff slot. It is the newest slot the run has already
verified before the security phase, and it ties the LP context to the window rather than to the
acquisition snapshot (which, in capture 04, was `73 s` older than `D`). The acquisition slot is the
alternative (Q1). The mint request keeps the accepted form without a floor (Stage 4b, accepted);
both context slots are reported, with no coherence claimed.

## 5. Profile V3 and budget

### 5.1 Proposed limits (only the session changes from V2)

| Limit                                    | V2       | V3 (proposed)       | Reason                                                                     |
| ---------------------------------------- | -------- | ------------------- | -------------------------------------------------------------------------- |
| `session.maxHttpAttempts`                | 30       | 34                  | Sum of lane attempts                                                       |
| `SOLANA_RPC.maxAttempts`                 | 30       | 32                  | 2 acquisition + 1 bootstrap + 5 enumeration + 2 security + 22 transactions |
| `SOLANA_RPC.pacingMs`                    | 2,500    | 2,500               | Unchanged session rule                                                     |
| `SOLANA_RPC.maxResponseBytes`            | 262,144  | 262,144             | Unchanged; the LP batch and mint responses are a few KiB                   |
| `RUGCHECK` attempts, pacing, bytes       | 0, 1, 1  | 1, 1,000, 1,048,576 | One report; the AMM profiles' RugCheck response limit                      |
| `SOLANA_TRACKER` attempts, pacing, bytes | 0, 1, 1  | 1, 1,000, 1,048,576 | One bundler response                                                       |
| `DEXSCREENER`                            | disabled | disabled            |                                                                            |
| `adapter.maxTrackedSignatures`           | 22       | 22                  | Unchanged, so flow coverage is not reduced                                 |
| `session.lifetimeMs`, owner, queue       | V2       | V2                  | Unchanged; the security phase sits inside the existing post-window budget  |
| `requestTimeoutMs`                       | 10,000   | 10,000              | Unchanged; a provider timeout is a `NOT_READ` exchange                     |

All provider response limits stay below the sanitizer's `8 MiB` payload ceiling used by Stage 4b.

### 5.2 Profile check relations (V3)

`checkCpmmActiveWindowProfile` keeps the lifetime and observation relations. The allocation
relation becomes, for V3 only:

- `maxHttpAttempts` equals the sum of every lane's `maxAttempts`;
- `SOLANA_RPC.maxAttempts >= reservedAttempts (8) + securityRpcAttempts (2) + maxTrackedSignatures`;
- `RUGCHECK.maxAttempts` and `SOLANA_TRACKER.maxAttempts` are each `0` or `1`.

V1 and V2 keep the existing relation (`maxHttpAttempts === SOLANA_RPC.maxAttempts`), so their
checks and outputs are unchanged.

### 5.3 Cost per run

Two additional RPC calls (one `getMultipleAccounts` of four accounts, one `getAccountInfo`), one
unauthenticated RugCheck call and one keyed Solana Tracker call. No retries. The alternative that
keeps 30 RPC attempts reduces tracked signatures to 20 (Q2).

## 6. Binding session limits to the profile (N3)

- **Limits digest**: SHA-256 of `JSON.stringify(canonical(sessionLanes))`, using Stage 4b's
  canonical encoding (sorted keys; no BigInt here), where `sessionLanes` is exactly the
  `{ pacingMs, maxResponseBytes }` record per lane that the run passes to
  `sealCpmmSecurityEvidence`.
- The composition derives `sessionLanes` from the V3 profile only; there is no other source.
- The active-window result records `{ profileLabel, limitsDigest }` in its `SECURITY` role (§9).
- **Q checks** that the bundle's `sessionLanes` hash to the recorded digest and that the label is a
  reviewed profile whose own digest matches. Stage 4b's bundle keeps labelling the limits
  `SUPPLIED_SESSION_LIMITS`; its format does not change.

## 7. Credentials and endpoints

- `SOLANA_RPC_URL` and `SOLANA_WS_URL`: unchanged handling.
- `SOLANA_TRACKER_API_KEY` (new, optional): read only for `--live --profile v3`, never printed,
  passed in the `x-api-key` header and in the sealer's `credentials.additional`. Without it the
  bundler is `ABSENT`, `NOT_REQUESTED`, and the profile still runs (T3 is open).
- RugCheck is called without a key.
- **Base URLs are profile constants**: `https://api.rugcheck.xyz` and
  `https://data.solanatracker.io` (the existing defaults). Configuration cannot redirect them,
  because the bundle never records a URL and so could not reveal a substituted host (Q4).
- The sealer receives `credentials.urls = [SOLANA_RPC_URL, SOLANA_WS_URL]` and
  `credentials.additional = [SOLANA_TRACKER_API_KEY]` when present. A credential the sanitizer
  rejects refuses the seal (`CREDENTIAL_INPUT_INVALID`), recorded in the result.

## 8. Evaluation and sealing in the run

- **After the observation seal**, as flow eligibility is computed today: build the Stage 4a input
  with `buildCpmmSecurityEvaluationInput` from the raw exchanges captured by `D` (the ledger
  snapshot at `D` decides which exchanges exist), evaluate with
  `evaluateCpmmPaperSecurityContext` at the run's target, `D` and floor, and treat a builder
  precondition `MISMATCH` as blocking.
- **Seal** with `sealCpmmSecurityEvidence`: `bundleId` `<runId>-security`, the whole session ledger
  from `seq` 1 at sealing time, the V3 `sessionLanes`, component versions from the run's pinned
  set, the runtime result as the claim.
- **Separation**: the paper-flow decision never depends on the security result or on the seal; a
  seal refusal or write failure is recorded in the result and changes nothing else.
- **Late exchanges**: exchanges that complete after `D` are still sealed (they are evidence);
  Stage 4a reports them as completed after the decision.

## 9. Result linkage

- New role `SECURITY`, present only for V3 runs:
  - `PRESENT`: `{ manifestSha256, profileLabel, limitsDigest, bundleId }`;
  - `ABSENT` with a reason: `PROFILE_WITHOUT_SECURITY` (V1, V2), `RUN_STOPPED_BEFORE_SECURITY`,
    `SEAL_REFUSED:<code>`, `WRITE_FAILED`.
- Result manifest version `3`; versions `1` and `2` verify exactly as today.
- The result verifier calls `verifyCpmmSecurityEvidenceForBinding`, checks the digest of the bytes
  read against the role, and reports the security verification beside the other roles. It does
  not combine security and flow (Q).

## 10. Failure handling (fail closed, no retries)

| Event                                        | Recorded as                              | Stage 4a outcome at `D`                      |
| -------------------------------------------- | ---------------------------------------- | -------------------------------------------- |
| Lane or session attempt ceiling reached      | `ABSENT`, `DECLINED`                     | `EVIDENCE_MISSING` (established negative)    |
| Session closed or signal aborted before call | `ABSENT`, `NOT_REQUESTED`                | `EVIDENCE_MISSING`                           |
| Request timeout or transport error           | Exchange `NOT_READ`, body `NOT_CAPTURED` | `REQUEST_NOT_OK` / `RESPONSE_INCOMPLETE`     |
| Response over the lane limit                 | `PARTIAL_OVERFLOW`, withheld whole       | `RESPONSE_INCOMPLETE` (METADATA basis)       |
| Non-2xx status                               | Exchange retained                        | `REQUEST_NOT_OK`                             |
| Completed after `D` (freshness deadline hit) | Exchange retained                        | `COMPLETED_AFTER_DECISION`                   |
| No Solana Tracker key                        | Bundler `ABSENT`, `NOT_REQUESTED`        | Bundler `EVIDENCE_MISSING`; scope unaffected |
| LP mint derivation fails                     | LP `ABSENT`, `NOT_REQUESTED`             | `EVIDENCE_MISSING`                           |
| Seal refused or write failure                | `SECURITY` role `ABSENT` with reason     | Unchanged runtime result; nothing to verify  |

## 11. Tests (synthetic only; offline guard; fake timers; no network, environment or `data/`)

| Id  | Requirement                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 | V3 profile passes the V3 check; V1 and V2 checks and outputs unchanged; each V3 relation violated alone is reported                                                             |
| R02 | Security dispatch happens after the cutoff retrieval and before the first readiness poll, in the §3.2 order; never at `E`                                                       |
| R03 | Readiness waits for dispatched security exchanges; `F` is never extended; a late mint account gives `FRESHNESS_DEADLINE` and `COMPLETED_AFTER_DECISION`                         |
| R04 | Lane arithmetic: with `k = 3` resolutions chained ahead the mint completes before `F` at low latency; with `k = 4` it is late and the result is an established negative         |
| R05 | Request bodies equal Stage 4b's regeneration (I4) with the cutoff floor; LP keys from the acquisition snapshot and the pinned-seed PDA                                          |
| R06 | Provider URLs are the fixed constants; configuration cannot change them; the key is sent only to Solana Tracker and never appears in output, logs or the bundle                 |
| R07 | Missing key: bundler `NOT_REQUESTED`, run continues; lane ceiling: `DECLINED`                                                                                                   |
| R08 | Post-run evaluation as of `D` and sealing produce a bundle that verifies `ESTABLISHED` for genuine synthetic evidence; the flow decision is identical with and without security |
| R09 | Seal refusal and injected write failure are recorded in the `SECURITY` role and change no other result                                                                          |
| R10 | Limits digest: computed from the V3 lanes, equal to the bundle's `sessionLanes` digest; a changed lane limit changes it                                                         |
| R11 | Result manifest `3` with `SECURITY`; versions `1` and `2` verify unchanged; a digest mismatch in the role fails verification                                                    |
| R12 | Timeout, overflow and non-2xx exchanges are captured and sealed as Stage 4b expects (transport rules hold)                                                                      |

## 12. Limitations (explicit)

- `D` stays a supplied assertion bounded by the consistent decision interval; security evaluation
  is computed after sealing, as of `D`, like flow eligibility.
- `SOLANA_RPC` contention can push the mint account past `F` (§3.4); the outcome is a negative, not
  a positive, but such runs cannot qualify.
- Provider availability and response schemas are outside the code's control; T3 decides whether
  they are required. Until then `securityRequirementsComplete` stays literal `false`.
- The limits digest binds the bundle to a profile, not to the provider's actual behavior or quota.
- No slot coherence between the LP batch and the mint account is claimed.
- Capture 04 cannot be qualified retroactively.

## 13. Questions for review

1. **Q1 Slot floor**: the enumeration cutoff slot (proposed) or the acquisition slot?
2. **Q2 Budget**: raise `SOLANA_RPC` to 32 and the total to 34 (proposed), or keep 30 and track 20
   signatures?
3. **Q3 Providers in V3**: request RugCheck and the bundler while T3 is open (proposed, one
   attempt each), or leave both lanes disabled until T3 is decided?
4. **Q4 Base URLs**: fixed profile constants (proposed) or configuration?
5. **Q5 Result linkage**: add the `SECURITY` role and manifest version `3` in Stage 4c (proposed),
   or defer all linkage to Q?
6. **Q6 Priority**: accept FIFO contention on `SOLANA_RPC` with the stated fail-closed outcome
   (proposed), or change the session to prioritize security requests (not proposed)?
