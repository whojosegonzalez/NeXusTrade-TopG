# Step 7 CPMM LP and Token-Security Evidence Contract (Stage 4a, For Review)

**Status**: design only, for independent review. Nothing here is implemented, wired, or
authorized to run. No request, credential, profile, limit, pin, dependency, wallet, evidence or
operator-script change is part of this document. All qualification and admission flags stay
`false`.

**Purpose**: the smallest next implementation slice for the remaining CPMM LP and security work
(roadmap Stage 4, assessment §8.38.17 item 5 table). It produces **pure, offline, unwired**
evaluators over caller-supplied evidence. Sealing, runtime retrieval, combined qualification and
strategy integration are later slices (§9).

**Inputs used**: the Stage 4 roadmap row (assessment §8.38.17, "Verifies protocol-correct LP
burn/lock (>= 90%); audits Token-2022 extensions or enforces canonical SPL Token restriction");
the accepted CPMM pool-state adapter contract (§8.38.17 items 1-3, upstream commit
`b3187ae53a1b95a201f855a59024a12ca8f5b51a`); the accepted PAPER security context
(`PaperCandidateSecurityContext.ts`, fixed 15 s decision-time policy); the accepted paper-flow
policy contract (§11 lists "Security and LP checks (Stage 4)" as outside it); and capture
`cpmm-active-window-04` (§8.38.50), the first eligible window, which carried no LP or security
evidence.

## 1. What exists and what is missing

| Need                         | Exists (reviewed)                                                                                                                                                                                      | Missing for CPMM                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pool and vault facts         | `RaydiumCpmmPoolStateAdapter.ts`: 637-byte `PoolState`, two vaults, bump 253, equal slots, canonical SPL Token only (Token-2022 refused), `lpSupply` kept as pool-reported metadata with no burn claim | Nothing; reused unchanged                                                                                                                                                             |
| LP mint facts                | None for CPMM. The acquisition path fetches the pool and two vaults only (capture 04 `accounts.json`: `POOL`, `VAULT0`, `VAULT1`)                                                                      | The LP mint account, bound to `pool.lp_mint` at the same context slot                                                                                                                 |
| LP derivation                | AMM v4 only: `LpScreeningBridge.ts` with `RAYDIUM_AMM_V4_LP_RESERVE_VS_SUPPLY` and exact `100n * (L - S) >= 90n * L`                                                                                   | A CPMM-specific derivation. The AMM v4 method's `protocolLp` input has no counterpart among the reviewed CPMM `PoolState` fields, so it is not reused. The definition is open (§8 L1) |
| Mint and freeze authority    | `parseSolanaRpcMintAccountResponse` and `evaluateAuthorityEvidence` through the accepted context's jsonParsed envelope checks; only an explicitly observed null is `DISABLED`                          | Nothing new; reused through the accepted context (§4)                                                                                                                                 |
| Token program                | Pool-state adapter refuses Token-2022; the mint parser accepts both programs                                                                                                                           | A CPMM-level check that the mint account's program is also canonical SPL Token                                                                                                        |
| RugCheck, bundler proxy      | Accepted validators inside the accepted context (mint-level, protocol-neutral)                                                                                                                         | Nothing new; whether they are required for CPMM is open (§8 T3)                                                                                                                       |
| Freshness                    | `PAPER_SECURITY_CONTEXT_POLICY`: `maxEvidenceAgeMs: 15_000`, LP clock skew `0`, future-dated evidence unavailable                                                                                      | Application to CPMM LP evidence and binding to the active-window decision instant `D`                                                                                                 |
| Sealing, retrieval, wiring   | None for CPMM security evidence                                                                                                                                                                        | Later slices (§9)                                                                                                                                                                     |
| Public `burnPercent` figures | Raydium API values recorded only as public-source claims (§8.38.40)                                                                                                                                    | Never an input. They stay claims                                                                                                                                                      |

## 2. Scope of this slice

New files only:

- `backend/src/candidate-scanner/RaydiumCpmmLpEvidence.ts` and its test: pure CPMM LP evaluator
  (§3).
- `backend/src/candidate-scanner/CpmmPaperSecurityContext.ts` and its test: pure composition of
  the CPMM LP result with the accepted token-level results at one decision time (§4).

Plus the guarded test-selection entries and a separate pin commit adding the four exact paths to
`ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER` (§7). No accepted module is modified.

Out of this slice: sealing (§9 S4b), requests and profiles (§9 S4c), combined qualification (§9
Q), strategy thresholds and admission (§9 Z), Token-2022 extension audits, LP-lock programs (§8
L2), and anything that reads `data/`.

## 3. `RaydiumCpmmLpEvidence.ts`

### 3.1 Input (caller-supplied, never fetched)

```ts
interface CpmmLpEvidenceInput {
  executionContext: "PAPER_SIMULATION";
  target: { poolAddress: string; candidateMint: string };
  decisionTimeMs: number; // the active-window D, supplied by the caller
  minimumContextSlot: number; // caller-supplied lower bound (§8 F2)
  snapshot: {
    requestedAddresses: readonly [string, string, string, string]; // pool, vault0, vault1, lpMint
    expectedRequestId: number | string;
    dispatchedAtMs: number; // request initiation, as the accepted loader records it
    completedAtMs: number;
    httpStatus: number;
    bodyComplete: boolean;
    response: unknown; // parsed JSON-RPC getMultipleAccounts body, base64 encoding
  };
}
```

One `getMultipleAccounts` response supplies all four accounts, so they share one provider
context slot. That is provider-relative slot consistency, not an atomic read and not cluster-tip
freshness (the same limitation the pool-state adapter records).

### 3.2 Checks, in order (first failure wins; every failure is a refusal, never a default)

1. **Context and target**: `executionContext` must be `PAPER_SIMULATION`
   (`EXECUTION_CONTEXT_PROHIBITED`); both addresses canonical base58, candidate not WSOL
   (`INVALID_TARGET`); `decisionTimeMs` and `minimumContextSlot` positive safe integers
   (`INVALID_DECISION_TIME`, `INVALID_MINIMUM_SLOT`).
2. **Envelope** (same rules as the accepted mint-account envelope): 2xx, `bodyComplete`,
   JSON-RPC `2.0`, exact `id`, no `error`, `result` present, valid `context.slot`, `value` an array
   of exactly four entries, none null (`ACCOUNT_NOT_FOUND:<position>`), base64 data only.
   Codes: `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`, `JSON_RPC_*`, `CONTEXT_SLOT_INVALID`,
   `ACCOUNT_SET_INVALID`.
3. **Slot floor**: `context.slot >= minimumContextSlot` (`CONTEXT_SLOT_BELOW_MINIMUM`).
4. **Pool state**: positions 0-2 go to the accepted `RaydiumCpmmPoolStateAdapter` with the
   response context slot as each account's slot. Any adapter refusal passes through as
   `POOL_STATE_REFUSED:<adapter code>` (including Token-2022 and bump refusals).
5. **Requested identities**: `requestedAddresses[0] === target.poolAddress`, and positions 1-3
   equal the pool's recorded `token_0_vault`, `token_1_vault` and `lp_mint`
   (`REQUESTED_ACCOUNT_MISMATCH`). The module never derives an address from the caller's target.
6. **LP mint**: owner program canonical SPL Token (`LP_MINT_PROGRAM_UNSUPPORTED`); parsed with
   the accepted `parseSolanaRpcMintAccountResponse` (`BASE64_LAYOUT`) on a per-account envelope
   rebuilt from the one response (`LP_MINT_PARSE_FAILED:<category>`); initialized
   (`LP_MINT_UNINITIALIZED`); decimals equal the pool's `lp_mint_decimals`
   (`LP_DECIMALS_MISMATCH`); authority expectations per §8 L3 (`LP_MINT_AUTHORITY_UNEXPECTED`).
7. **Freshness** (§5): `FUTURE_DATED_EVIDENCE`, `STALE_RETRIEVAL_EVIDENCE`,
   `COMPLETED_AFTER_DECISION`, `RETRIEVAL_TIMES_INVALID`.
8. **Supply facts**: `poolLpSupply > 0` (`LP_SUPPLY_ZERO`); `lpMintSupply <= poolLpSupply`
   unless the pinned source shows otherwise (`LP_SUPPLY_INCONSISTENT`; §8 L1).
9. **Metric**: computed only under a decided L1 definition, with exact integers
   (`100n * counted >= 90n * denominator`, the reviewed roadmap threshold). Until L1 is decided
   the result is `POLICY_PENDING` with all facts present, and it blocks.

### 3.3 Output (frozen)

`status`: `QUALIFIED | BELOW_THRESHOLD | POLICY_PENDING | REFUSED`, plus `code`, the exact facts
(`poolLpSupply`, `lpMintSupply` and counted amounts as base-10 strings, `lpMintDecimals`,
`lpMintAuthority`, `lpMintFreezeAuthority`), `method` (the decided L1 label, or `null`),
provenance (`contextSlot`, `requestId`, `dispatchedAtMs`, `completedAtMs`, `retrievalAgeMs`,
`httpStatus`), `providerAssumptions`, `unresolvedUncertainties` (including "deployed bytecode
correspondence to `b3187ae` is unverified"), and `evidenceBoundary: { strategyGateAdmitted: false }`.
`BELOW_THRESHOLD` is an observed result, distinct from every unavailable or refused result
(the AMM bridge's `0` versus `null` distinction, kept).

## 4. `CpmmPaperSecurityContext.ts`

Composes, for one target and one `decisionTimeMs`:

- `lp`: the §3 result;
- `authorities`, `rugCheck`, `bundler`: from the accepted `evaluatePaperCandidateSecurityContext`
  called with the same target (`poolId` = CPMM pool, `mintAddress` = candidate), the same
  `decisionTimeMs`, and **no `lp` evidence**. The accepted context's own `lp` field must be
  unavailable and is discarded; supplying AMM LP evidence refuses (`AMM_LP_EVIDENCE_SUPPLIED`).
  No validation is reimplemented.

Additional CPMM rules:

- The mint account's `tokenProgram` must be canonical SPL Token; Token-2022 refuses
  (`UNSUPPORTED_TOKEN_PROGRAM`), matching the pool-state adapter's restriction (§8 T1).
- A per-component freshness recheck at a later time reuses the accepted
  `findPaperSecurityEvidenceExpiredAt` for token-level parts and an equivalent pure function for
  `lp` (monotonic, no extension, no skew).
- Output: per-component results, `securityEvidenceComplete` (true only when every component
  required under §8 T3 is available, fresh at `D`, and passes its reviewed rule: LP `QUALIFIED`,
  both authorities `DISABLED`), `nonCertifications` (all `false`, including `qualificationEligible`,
  `admissionEligible`, `strategyAdmissionEligible`), and no AMM marker
  (`paperQuietStreamQualified`, `paperActiveWindowQualified`, `isPaperQualified`) is set or read.
- No RugCheck or bundler threshold is applied here. Those are Gate 11 strategy inputs (§9 Z).

## 5. Freshness and timing (inherited, not new)

- Age is `D - dispatchedAtMs`, `0 <= age <= 15_000` ms, clock skew `0`
  (`PAPER_SECURITY_CONTEXT_POLICY`). The flow side keeps its own inherited rule (decision at most
  15,000 ms after the verified cutoff retrieval).
- Evidence whose response completed after `D` was not available at `D` and refuses
  (`COMPLETED_AFTER_DECISION`), mirroring the reconciliation's completion-after-decision refusal.
- Consequence recorded from capture 04: its acquisition snapshot was dispatched at
  `21:36:02.811Z`, 73,187 ms before `D` (`21:37:15.998Z`). Acquisition-time evidence would be
  stale under the inherited 15 s rule, so security evidence must be retrieved close to `D` (§9
  S4c). This is an observation, not a new threshold.

## 6. Evidence provenance

Every component keeps: request identity, JSON-RPC id, dispatch and completion times, HTTP status,
body completeness, context slot (RPC), and the exact response. Nothing is re-stamped. Results say
"provider-relative" explicitly: a context slot is provider telemetry; pool-reported `lp_supply`
is pool state at that slot, not an independent supply proof; deployed-program correspondence to
the pinned source is unverified. Public market figures (`burnPercent`, TVL) never enter.

## 7. Tests (synthetic only; no `data/` input; no network, sockets, timers, files or environment)

| Id   | Case                                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LS01 | Genuine synthetic batch (pool via `AuthoritativeCpmmFixtures` with `authBump: 253`, vaults, an 82-byte SPL mint built from literal offsets) gives all facts                    |
| LS02 | Under a decided L1: exactly 90% gives `QUALIFIED`; one base unit less gives `BELOW_THRESHOLD`; without a decision, `POLICY_PENDING` with identical facts                       |
| LS03 | `poolLpSupply = 0`; `lpMintSupply > poolLpSupply`                                                                                                                              |
| LS04 | Requested LP mint, vault or pool address differs from the pool's recorded value                                                                                                |
| LS05 | LP mint owned by Token-2022 or another program; uninitialized; decimals mismatch; unexpected authority (per L3)                                                                |
| LS06 | Pool-state refusals pass through: Token-2022 candidate, bump 254, WSOL decimals, vault mismatch                                                                                |
| LS07 | Envelope: non-2xx, incomplete body, wrong version or id, `error` member, missing `result`, bad context slot, three or five accounts, a null account, non-base64 data           |
| LS08 | Context slot below `minimumContextSlot`                                                                                                                                        |
| LS09 | Freshness: age `0` and `15,000` accepted; `15,001` stale; dispatch after `D`; completion after `D`; completion before dispatch                                                 |
| LS10 | Context and target: not `PAPER_SIMULATION`; WSOL or non-canonical target; invalid `D` or slot floor                                                                            |
| LS11 | Inputs not mutated; results frozen; no favourable default for any missing field                                                                                                |
| LS12 | Static: no `fetch`, socket, `fs`, environment or timer use; no import of `RaydiumAmmV4*`, `LpScreeningBridge` or `RaydiumAmmLpAccounting`; no `burnPercent` input              |
| SC01 | Genuine composition: LP plus jsonParsed mint (both authorities null), RugCheck and bundler, all fresh, give per-component availability                                         |
| SC02 | Mint authority present or freeze authority present: that check fails, nothing else changes                                                                                     |
| SC03 | Mint account program Token-2022: `UNSUPPORTED_TOKEN_PROGRAM` although the accepted parser accepts it                                                                           |
| SC04 | Token-level evidence for another mint: the accepted `REQUEST_IDENTITY_MISMATCH` passes through                                                                                 |
| SC05 | One component stale: only that component is unavailable; `securityEvidenceComplete` is `false`                                                                                 |
| SC06 | AMM LP evidence supplied: `AMM_LP_EVIDENCE_SUPPLIED`                                                                                                                           |
| SC07 | Later recheck: monotonic expiry per component, identical to the accepted helper for token-level parts                                                                          |
| SC08 | Every non-certification flag `false`; no AMM marker set; static test that only `PaperCandidateSecurityContext` (and modules it already imports) bring in AMM code transitively |

Targeted reversions (as in earlier slices) cover each refusal, the 90% boundary, the slot floor,
completion after `D`, and the AMM-evidence refusal.

## 8. Open decisions (required before or during implementation)

| Id     | Decision                                                                                                                                                                                                                                                                                               | Recommendation                                                                                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L1** | What "LP burned" means for CPMM: which supply counts as burned (pool `lp_supply` versus LP mint supply, LP held by burn addresses) and the denominator, including any amount the pinned source never mints at initialization. **Blocking for the metric**; facts and refusals can be implemented first | Derive it only from the pinned upstream source (`b3187ae`, `initialize`, `deposit`, `withdraw`), reviewed and quoted in the implementation contract. No method is assumed here. Until decided, `POLICY_PENDING`           |
| **L2** | LP locks (Raydium lock programs or third-party lockers): counted toward the 90% or not                                                                                                                                                                                                                 | Not counted in this slice. Locked LP needs its own program layout and custody review. The method label states "burn only", so locked pools may read `BELOW_THRESHOLD`; that is a disclosed limitation, not a safety claim |
| **L3** | Expected LP mint authority and freeze authority                                                                                                                                                                                                                                                        | Verify against the pinned source before implementation. Refuse anything else                                                                                                                                              |
| **L4** | Upstream pin for LP semantics                                                                                                                                                                                                                                                                          | Reuse `b3187ae` (already reviewed for layout). Deployed-bytecode correspondence remains an unverified external dependency                                                                                                 |
| **T1** | Token-2022: audit extensions or keep the restriction                                                                                                                                                                                                                                                   | Keep the canonical SPL Token restriction (already enforced by the pool-state adapter; this satisfies the roadmap's "or"). No extension audit                                                                              |
| **T2** | Mint authority evidence form: the accepted jsonParsed `getAccountInfo` (separate request and slot) or base64 inside the LP batch                                                                                                                                                                       | The accepted jsonParsed path, unchanged                                                                                                                                                                                   |
| **T3** | Whether RugCheck and the bundler proxy are required for CPMM `securityEvidenceComplete`. They need the `RUGCHECK` and `SOLANA_TRACKER` lanes (both `maxAttempts: 0` in the V2 profile) and a Solana Tracker key                                                                                        | Evaluate them when supplied, report status, and leave "required" to the combined-qualification decision (§9 Q). Until then `securityEvidenceComplete` requires LP and authorities only and says so                        |
| **F1** | Freshness anchor                                                                                                                                                                                                                                                                                       | The active-window `D`, 15,000 ms, skew `0`, completion at or before `D` (inherited)                                                                                                                                       |
| **F2** | Slot floor for the LP batch                                                                                                                                                                                                                                                                            | Caller-supplied here. The retrieval slice decides between the acquisition context slot and the history cutoff slot                                                                                                        |

## 9. Later slices (named so this one stays small)

- **S4b, sealing**: a security evidence bundle (retained requests and responses, manifest,
  credential-free binding verification, re-derivation through §3 and §4), linked from the
  active-window result as a new source role.
- **S4c, retrieval**: requests inside the run, placed so every component is fresh at `D`. It needs
  a new profile (the V2 budget is 30 HTTP attempts with 8 reserved and 22 for transactions;
  `SOLANA_RPC` pacing 2,500 ms), lane allocations, and credentials for any provider lane. Separate
  limits review.
- **Q, combined CPMM paper qualification**: paper-flow eligibility and `securityEvidenceComplete`
  at the same `D`, for the same pool, mint and epoch, with `D`'s provenance limits stated.
- **Z, strategy integration and final wiring review**: `CandidateFlowResult` conversion, Gate 11
  thresholds, buy gates, parser admission (`"CPMM"` stays refused in
  `DexScreenerSingleCandidateMarketParser.ts` until then), coordinator and runner wiring.

Capture `cpmm-active-window-04` cannot be qualified retroactively: it has no LP mint account, no
mint-account evidence, and its only pool snapshot is 73 s older than `D`.
