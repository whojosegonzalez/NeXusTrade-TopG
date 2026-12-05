# Step 7 CPMM LP and Token-Security Evidence Contract (Stage 4a, Revision 2, Implemented and Accepted)

**Status**: revision 2 was accepted by independent review at
`18ccf8fc81542f18c477835ac8c1769dafefae65`, including L1 and L3. Stage 4a is implemented as pure,
offline, unwired modules (§0), and independent review accepted the implementation through
`6916c4857b7b5738c2fd4b718e83fda2a37372c2` (§0 item 11). Nothing is wired or authorized to run. No
request, credential, profile, limit, component pin, dependency, wallet, evidence or operator-script
change is part of this slice. All qualification and admission flags stay `false`.

**Revision 2** answers the review of `018df473fb16a7c7be637b507cc13345a1e22778`:

1. strict LP account guards before the accepted mint parser (§4.2);
2. dispatch and completion metadata with causality checks for every token-level component (§6.2);
3. LP evidence evaluated inside the context at its own target and decision time, with a
   genuine-result check for later slices (§5.4, §6.1);
4. L1 and L3 decided from the pinned upstream source (§3);
5. an aggregate that cannot read as "all security requirements complete" (§6.3);
6. inventory corrections (assessment §8.38.51).

## 0. Implementation record (Stage 4a, accepted)

Files: `backend/src/candidate-scanner/RaydiumCpmmLpEvidence.ts`, `CpmmPaperSecurityContext.ts`
and their tests, plus exact entries in the guarded CPMM test selection
(`scripts/vitest.cpmm-scripts.config.ts`, asserted in `scripts/verify-isolated.test.mjs`). The
four paths are added to `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER` in a separate commit.

Implementation clarifications accepted with the go-ahead, and the resulting contract changes:

1. **Asynchronous evaluator.** The installed `@solana/web3.js` is `3.1.1`, which has no
   `findProgramAddressSync`. The LP mint PDA comes from `await PublicKey.findProgramAddress(...)`
   with `PublicKey.toBytes()`. So `evaluateRaydiumCpmmLpEvidence` returns
   `Promise<CpmmLpEvidenceResult>` (§5.2). No dependency changes and no substitute PDA code.
2. **Owned snapshots.** Every caller value is read once, validated and copied into owned values
   (strings, numbers, decoded `Buffer`s) before the first `await`, and only those copies are used
   afterward. Caller objects are never frozen or mutated. The context passes owned
   `structuredClone` copies of token-level evidence to the accepted context, which reads its
   evidence after an internal `await`. Evidence that cannot be copied refuses
   `EVIDENCE_NOT_COPYABLE`. Regression tests mutate caller input after the call returns.
3. **LP timing.** §4.2 step 2 applies the §6.2 rules directly to the LP batch's own
   `dispatchedAtMs` and `completedAtMs` (`RETRIEVAL_TIMES_INVALID`, `FUTURE_DATED_EVIDENCE`,
   `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`, in that order). The
   `retrievedAtMs` equality rule (`RETRIEVAL_TIME_MISMATCH`) belongs to token-level evidence only.
   A missing LP time is `RETRIEVAL_TIMES_INVALID`.
4. **Honest unavailable metadata.** Binding fields are `null` unless validated (`poolAddress`,
   `candidateMint`, `decisionTimeMs`, `minimumContextSlot`; `lpMint` until the pool state is read).
   `provenance` is `null` until timing, transport and the context slot are all established.
   `facts` is present only once both supplies, the LP mint and its authorities are established;
   `issued` is `null` below the baseline and `burned` is `null` when there is no burn share
   (below baseline or inconsistent). See §5.1.
5. **L1 accepted; LS03 obsolete.** No caller-controlled approval switch exists. `POLICY_PENDING` is
   removed from the status union, so the result is `QUALIFIED`, `BELOW_THRESHOLD` or `REFUSED`.
   LS03 is replaced by a test that the module has no such switch and never produces
   `POLICY_PENDING` (§8).
6. **Guard 7 order.** The accepted adapter receives each account at its requested address, so a
   requested pool or vault that differs from the target or the pool's recorded vaults is refused
   first by the adapter (`POOL_STATE_REFUSED:POOL_ADDRESS_MISMATCH` or `:VAULT_ADDRESS_MISMATCH`).
   Guard 7 is then the decisive check for the LP mint position and a redundant recheck for
   positions 0-2.
7. **Codes the contract did not name.** `EVIDENCE_MISSING` (no LP evidence object);
   `INVALID_TRANSPORT_METADATA` and `INVALID_REQUEST_METADATA` (status, completeness, request id,
   or the four requested addresses not canonical base58), named as in the accepted context;
   `RESPONSE_NOT_JSON`; `ACCOUNT_STRUCTURE_INVALID:<position>` (not an object, `executable`
   missing or not boolean, `owner` not a string, `lamports` not a non-negative safe integer;
   `ACCOUNT_EXECUTABLE` is reserved for `executable: true`); `POOL_STATE_REFUSED:ADAPTER_THREW`;
   `LP_MINT_DERIVATION_FAILED`. In the context: `EVIDENCE_MISSING` for an absent component,
   `EVIDENCE_NOT_COPYABLE`, and `ACCEPTED_CONTEXT_THREW`, `ACCEPTED_CONTEXT_NOT_COPYABLE` or
   `ACCEPTED_CONTEXT_INCONSISTENT` when the accepted context fails, returns a value that cannot be
   copied, or returns a different target, `D` or any LP availability.
8. **Shared input rules.** `checkCpmmEvaluationInputs` applies §4.2 step 1 for both modules, so the
   context and the evaluator cannot disagree about a valid target, `D` or slot floor.
9. **Recheck.** `findCpmmLpEvidenceExpiredAt` returns `["LP"]` or `[]`; refused results
   contribute nothing and a non-genuine value is always expired.
   `findCpmmPaperSecurityEvidenceExpiredAt` combines it with the accepted
   `findPaperSecurityEvidenceExpiredAt` on the accepted context the result was built from.
10. **Owned, immutable results (review fix for `4a3698f`).** The accepted context freezes only
    its top-level result; its nested provenance, evaluations and metrics stay mutable. The
    context now copies the accepted result (`structuredClone`) and deep-freezes the copy before
    any use, and deep-freezes every result it returns. The later recheck reads only that owned,
    frozen copy, so no returned value can change it. Every object reachable from a returned
    result is frozen. Original timestamps are kept and no component is removed from the recheck.
    Caller input is never frozen, and the accepted module is unchanged.
11. **Acceptance.** Independent review accepted Stage 4a through `6916c4857b7b5738c2fd4b718e83fda2a37372c2`. The
    reviewer reran the original provenance-mutation reproduction and its controls, all `181`
    Stage 4a tests, the backend typecheck, focused lint and formatting, and the pin check
    (`PIN_OK`). Broader local runs reached the reviewer's command cap, so integration requires
    exact-SHA CI. Acceptance changes no behavior: the modules stay unwired, `PAPER_SIMULATION`
    only, and every qualification and admission flag stays `false`.

**Purpose**: the smallest next implementation slice for the remaining CPMM LP and security work
(roadmap Stage 4, assessment §8.38.17 item 5 table). It produces **pure, offline, unwired**
evaluators over caller-supplied evidence. Sealing, runtime retrieval, combined qualification and
strategy integration are later slices (§10).

**Reviewed inputs**: the Stage 4 roadmap row ("Verifies protocol-correct LP burn/lock (>= 90%);
audits Token-2022 extensions or enforces canonical SPL Token restriction"); the accepted CPMM
pool-state adapter contract (§8.38.17 items 1-3, pinned upstream commit
`b3187ae53a1b95a201f855a59024a12ca8f5b51a`); the accepted PAPER security context
(`PaperCandidateSecurityContext.ts`, fixed 15 s decision-time policy) and loader (§8.33); the
paper-flow policy contract (§11 leaves "Security and LP checks (Stage 4)" outside it); capture
`cpmm-active-window-04` (§8.38.50).

## 1. What exists and what is missing

| Need                         | Exists (reviewed)                                                                                                                                                                                      | Missing for CPMM                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Pool and vault facts         | `RaydiumCpmmPoolStateAdapter.ts`: 637-byte `PoolState`, two vaults, bump 253, equal slots, canonical SPL Token only (Token-2022 refused), `lpMint` and `lpSupply` exposed, no burn claim               | Nothing; reused unchanged                                                                       |
| LP mint facts                | None for CPMM. Acquisition fetches the pool and two vaults only (capture 04 `accounts.json`: `POOL`, `VAULT0`, `VAULT1`)                                                                               | The LP mint account at the same context slot, with strict guards (§4.2)                         |
| LP derivation                | AMM v4 only (`LpScreeningBridge.ts`, `RAYDIUM_AMM_V4_LP_RESERVE_VS_SUPPLY`). Its `protocolLp` input has no counterpart among the reviewed CPMM `PoolState` fields, so it is not reused                 | The CPMM holder-burn method decided in §3                                                       |
| Mint parsing                 | `parseSolanaRpcMintAccountResponse`. Its base64 path checks only a minimum length, treats any nonzero option tag or initialization byte as set, and decodes noncanonical base64 (reproduced by review) | Guards in the new module before the parser is called (§4.2). The accepted parser is not changed |
| Mint and freeze authority    | `evaluateAuthorityEvidence` through the accepted context's jsonParsed envelope checks; only an explicitly observed null is `DISABLED`                                                                  | Completion-time and causality checks the accepted evidence types cannot carry (§6.2)            |
| Token program                | Pool-state adapter refuses Token-2022; the mint parser accepts both programs                                                                                                                           | A CPMM-level check that the mint account's program is canonical SPL Token                       |
| RugCheck, bundler proxy      | Accepted mint-level validators inside the accepted context                                                                                                                                             | Nothing new; whether they are required stays open (§9 T3)                                       |
| Freshness                    | `PAPER_SECURITY_CONTEXT_POLICY`: `maxEvidenceAgeMs: 15_000`, LP clock skew `0`; ages use the dispatch time (`retrievedAtMs`)                                                                           | Completion at or before `D` for every component (§6.2)                                          |
| Public `burnPercent` figures | Raydium API values recorded only as public-source claims (§8.38.40)                                                                                                                                    | Never an input                                                                                  |

## 2. Scope of this slice

New files only:

- `backend/src/candidate-scanner/RaydiumCpmmLpEvidence.ts` and its test (§4, §5).
- `backend/src/candidate-scanner/CpmmPaperSecurityContext.ts` and its test (§6).

Plus guarded test-selection entries and a separate pin commit adding the four exact paths to
`ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`. No accepted module is modified. `@solana/web3.js`
(already a backend dependency, installed `3.1.1`) is used only for the pure
`await PublicKey.findProgramAddress(...)` derivation in §3.4 (§0 item 1); no dependency is added.

Out of this slice: sealing, requests and profiles, combined qualification, strategy thresholds and
admission (§10); Token-2022 extension audits; LP locks; anything that reads `data/`.

## 3. Decisions from the pinned upstream source (`b3187ae`)

Files read at commit `b3187ae53a1b95a201f855a59024a12ca8f5b51a` of
`raydium-io/raydium-cp-swap` (SHA-256 of the raw files as fetched for this revision):

| File (`programs/cp-swap/src/`)               | SHA-256                                                            |
| -------------------------------------------- | ------------------------------------------------------------------ |
| `lib.rs`                                     | `d4151c3959d5b066d459e02f8ffcb45c842944231d68aaff659909c232639f7b` |
| `states/pool.rs`                             | `e2a836869400bf3cbe3aa52e664235620f82a5c701edd4ced75789f6d7d124ad` |
| `instructions/initialize.rs`                 | `d198b84c00331774218b43533979443b256089a160f76a4fa9a5e45a51cace20` |
| `instructions/initialize_with_permission.rs` | `c70e2df7310661de52fdcd35d09b0d4f6e621fa94e865a5b4627f2e3edc03b04` |
| `instructions/deposit.rs`                    | `c48da84808719e7d6ce94114118ddc1012908aac0fdf6a022a9b4dee397e992f` |
| `instructions/withdraw.rs`                   | `1a8e40f32bb6abd979a6a758b36fed035df99c4fa818d5a7a2a1d3b83d3cd59f` |

All other instruction files at that commit (`swap_base_input`, `swap_base_output`, both
`collect_creator_fee` variants and the twelve `admin/` files) were also read: none references
`lp_supply`, `lp_mint`, `token_mint_to`, `token_burn` or an authority change.

### 3.1 Source facts

| Fact                                                                                                                                                     | Reference (`b3187ae`)                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Both pool-creation entry points exist: `initialize` and `initialize_with_permission`                                                                     | `lib.rs:266`, `lib.rs:285`                                                                              |
| LP mint is created by `init` with seeds `["pool_lp_mint", pool_state]`, `mint::decimals = 9`, `mint::authority = authority`, no `mint::freeze_authority` | `initialize.rs:65-78`, `initialize_with_permission.rs:68-81`, `POOL_LP_MINT_SEED` at `states/pool.rs:8` |
| The LP mint's token program is `Program<'info, Token>` (canonical SPL Token), in both paths                                                              | `initialize.rs:151`, `initialize_with_permission.rs:164`                                                |
| `authority` is the PDA of `AUTH_SEED = "vault_and_lp_mint_auth_seed"` (`GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL`, bump 253)                         | `lib.rs:82`, `initialize.rs:28-37`; address and bump as already reviewed in §8.38.17                    |
| Initial liquidity is `isqrt(vault_0 * vault_1)`; `lock_lp_amount = 100`; the creator is minted `liquidity - 100` (fails if below 100)                    | `initialize.rs:294-316`, `initialize_with_permission.rs:307-329`                                        |
| `PoolState.lp_supply` is set to the full `liquidity`, including the 100 unminted units                                                                   | `initialize.rs:344-346`, `initialize_with_permission.rs:357-359`, `states/pool.rs:135-166`              |
| `deposit` adds `lp_token_amount` to `lp_supply` and mints the same amount                                                                                | `deposit.rs:192-199`                                                                                    |
| `withdraw` subtracts `lp_token_amount` from `lp_supply` and burns the same amount through the program                                                    | `withdraw.rs:178-185`                                                                                   |
| `PoolState::update_lp_supply` exists but has no caller in the program                                                                                    | `states/pool.rs:256-275`                                                                                |
| `PoolState` fields `lp_mint`, `lp_mint_decimals`, `lp_supply`                                                                                            | `states/pool.rs:79`, `:100`, `:106`                                                                     |

### 3.2 Invariant

Only `initialize`, `initialize_with_permission`, `deposit` and `withdraw` change `lp_supply` or the
LP mint supply, and the last two change both by the same amount. A holder burn (an SPL Token
`Burn` or `BurnChecked` by an LP holder, outside the program) lowers the mint supply and leaves
`lp_supply` unchanged. So, for any pool created by this source:

```text
lp_supply - 100 - lpMintSupply = cumulative holder burns  (>= 0)
```

The 100 units are an **unminted baseline**: never issued to anyone, so neither a holder burn nor
holder supply. Program withdrawals are redemptions, not burns.

### 3.3 L1 decided: method `CPMM_HOLDER_BURN_ONLY_V1`

With `poolLpSupply` (u64 at `PoolState` offset 333) and `lpMintSupply` (u64 at mint offset 36)
from the **same** response, as `bigint`:

```text
INITIAL_UNMINTED_LP = 100n
issued = poolLpSupply - INITIAL_UNMINTED_LP   // LP issued to holders and not redeemed
burned = issued - lpMintSupply                // cumulative holder burns
QUALIFIED       iff issued > 0n and 100n * burned >= 90n * issued
BELOW_THRESHOLD iff issued > 0n and 100n * burned <  90n * issued
```

Refusals (impossible or uninformative states, never qualified):

- `poolLpSupply < 100n`: `LP_SUPPLY_BELOW_BASELINE` (impossible under §3.2);
- `lpMintSupply > issued`: `LP_SUPPLY_INCONSISTENT` (impossible under §3.2);
- `issued === 0n`: `LP_NO_ISSUED_SUPPLY` (no holder LP outstanding; no burn share exists).

The baseline is excluded from both numerator and denominator. Counting it as burned would be
favourable and has no source basis; it is not holder supply either. Only supply destroyed by a
holder burn counts. LP transferred to a burn-style address, an incinerator, or a lock program
(§9 L2) is outstanding supply and is **not** counted. The 90% is the reviewed roadmap threshold,
applied with exact integers and no rounding.

| Example | `poolLpSupply` | `lpMintSupply` | `issued`   | `burned`   | Result                                          |
| ------- | -------------- | -------------- | ---------- | ---------- | ----------------------------------------------- |
| E1      | 1,000,100      | 100,000        | 1,000,000  | 900,000    | `QUALIFIED` (exactly 90%)                       |
| E2      | 1,000,100      | 100,001        | 1,000,000  | 899,999    | `BELOW_THRESHOLD`                               |
| E3      | 1,000,100      | 1,000,000      | 1,000,000  | 0          | `BELOW_THRESHOLD` (baseline alone never counts) |
| E4      | 1,000,100      | 0              | 1,000,000  | 1,000,000  | `QUALIFIED` (100%)                              |
| E5      | 100            | 0              | 0          | -          | `LP_NO_ISSUED_SUPPLY`                           |
| E6      | 99             | 0              | -          | -          | `LP_SUPPLY_BELOW_BASELINE`                      |
| E7      | 1,000,100      | 1,000,001      | 1,000,000  | -          | `LP_SUPPLY_INCONSISTENT`                        |
| E8      | 2^64 - 1       | 0              | 2^64 - 101 | 2^64 - 101 | `QUALIFIED` (bigint, no overflow)               |

Review accepted this method, so the `POLICY_PENDING` fallback is not implemented (§0 item 5). No
other interpretation may be substituted.

### 3.4 L3 decided: expected LP mint

| Field            | Expected                                                                                                                        | Refusal                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Address          | `pool.lp_mint`, and equal to the canonical PDA of `["pool_lp_mint", pool]` under `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C` | `LP_MINT_ADDRESS_NOT_CANONICAL`                  |
| Owner program    | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`                                                                                   | `LP_MINT_PROGRAM_UNSUPPORTED`                    |
| Mint authority   | `Some(GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL)`                                                                            | `LP_MINT_AUTHORITY_UNEXPECTED`                   |
| Freeze authority | `None`                                                                                                                          | `LP_MINT_FREEZE_AUTHORITY_PRESENT`               |
| Decimals         | `9`, and equal to `pool.lp_mint_decimals`                                                                                       | `LP_DECIMALS_UNEXPECTED`, `LP_DECIMALS_MISMATCH` |
| Initialized      | byte `1`                                                                                                                        | §4.2                                             |

L4: the source pin stays `b3187ae`. Correspondence of the deployed program to this source is an
unverified external dependency, stated in every result. L2 (locks not counted) and T1 (canonical
SPL Token restriction, no Token-2022 extension audit) are unchanged.

## 4. `RaydiumCpmmLpEvidence.ts`: input and guards

### 4.1 Raw input (caller-supplied, never fetched)

```ts
interface CpmmLpRawEvidence {
  requestedAddresses: readonly [string, string, string, string]; // pool, vault0, vault1, lpMint
  expectedRequestId: number | string;
  dispatchedAtMs: number; // request initiation, recorded by the caller
  completedAtMs: number; // response completion, recorded by the caller
  httpStatus: number;
  bodyComplete: boolean;
  response: unknown; // parsed JSON-RPC getMultipleAccounts body, encoding "base64"
}

interface CpmmLpEvaluationParams {
  executionContext: "PAPER_SIMULATION";
  target: { poolAddress: string; candidateMint: string };
  decisionTimeMs: number; // the active-window D
  minimumContextSlot: number; // §9 F2
  evidence: CpmmLpRawEvidence;
}
```

One response supplies all four accounts at one provider context slot: provider-relative slot
consistency, not an atomic read and not cluster-tip freshness.

### 4.2 Guards, in order (first failure wins; every failure refuses; nothing is defaulted)

1. **Context and target**: `PAPER_SIMULATION` (`EXECUTION_CONTEXT_PROHIBITED`); canonical
   base58 pool and mint, mint not WSOL (`INVALID_TARGET`); `decisionTimeMs` and
   `minimumContextSlot` positive safe integers (`INVALID_DECISION_TIME`, `INVALID_MINIMUM_SLOT`).
2. **Timing** (§6.2 rules 2 and 4-6, applied directly to the LP batch's own `dispatchedAtMs` and
   `completedAtMs`; there is no `retrievedAtMs` here): `RETRIEVAL_TIMES_INVALID`,
   `FUTURE_DATED_EVIDENCE`, `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`.
3. **Response envelope**: 2xx (`REQUEST_NOT_OK`), `bodyComplete` (`RESPONSE_INCOMPLETE`),
   JSON-RPC `"2.0"`, exact `id`, no `error` member, `result` present (`JSON_RPC_*`),
   `result.context.slot` a non-negative safe integer (`CONTEXT_SLOT_INVALID`), `result.value` an
   array of exactly four (`ACCOUNT_SET_INVALID`), no null entry (`ACCOUNT_NOT_FOUND:<position>`).
4. **Slot floor**: `context.slot >= minimumContextSlot` (`CONTEXT_SLOT_BELOW_MINIMUM`).
5. **Per-account envelope** (all four): a plain object; `executable === false` exactly
   (`ACCOUNT_EXECUTABLE:<position>`); `owner` a string; `lamports` a non-negative safe integer;
   `data` exactly `[string, "base64"]` (`ACCOUNT_DATA_ENCODING_INVALID:<position>`); the string is
   **canonical** base64: only `[A-Za-z0-9+/]`, length a multiple of 4, at most two trailing `=`,
   and re-encoding the decoded bytes reproduces the string exactly
   (`ACCOUNT_DATA_NONCANONICAL:<position>`); decoded length exactly 637, 165, 165 and **82**
   (`ACCOUNT_LENGTH_INVALID:<position>`); `space`, when present, equals the decoded length
   (`ACCOUNT_SPACE_MISMATCH:<position>`).
6. **Pool state**: positions 0-2 go to the accepted `RaydiumCpmmPoolStateAdapter`, each with the
   response context slot. Any refusal passes through as `POOL_STATE_REFUSED:<adapter code>`
   (including Token-2022 and bump refusals).
7. **Requested identities**: position 0 equals `target.poolAddress`; positions 1-3 equal the
   pool's recorded `token_0_vault`, `token_1_vault` and `lp_mint`
   (`REQUESTED_ACCOUNT_MISMATCH`). Nothing is derived from the caller's target. Pool and vault
   mismatches are refused earlier by the adapter in step 6 (§0 item 6).
8. **LP mint layout guards** on the 82 decoded bytes, before the accepted parser:
   - owner `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` (`LP_MINT_PROGRAM_UNSUPPORTED`);
   - bytes `0..4` (mint authority) and `46..50` (freeze authority) each exactly `00 00 00 00`
     (None) or `01 00 00 00` (Some) (`LP_MINT_COPTION_TAG_INVALID:MINT_AUTHORITY` or
     `:FREEZE_AUTHORITY`). A None option's 32-byte body is ignored, as the SPL Token program's
     own `unpack_coption_key` does;
   - byte `45` exactly `1` (`LP_MINT_UNINITIALIZED` for `0`, `LP_MINT_INITIALIZED_FLAG_INVALID`
     for any other value).
9. **Accepted parser**: `parseSolanaRpcMintAccountResponse(..., "BASE64_LAYOUT")` on a
   single-account envelope rebuilt from the same response (`LP_MINT_PARSE_FAILED:<category>`).
   Its supply, decimals and both authorities must equal the guard's own reading of the same bytes
   (`LP_MINT_PARSER_DISAGREEMENT`).
10. **Expected LP mint** (§3.4).
11. **Supply facts and method** (§3.3).

## 5. `RaydiumCpmmLpEvidence.ts`: output and binding

### 5.1 Result (frozen)

```ts
interface CpmmLpEvidenceResult {
  status: "QUALIFIED" | "BELOW_THRESHOLD" | "REFUSED"; // POLICY_PENDING removed (§0 item 5)
  code: string | null; // refusal code, else null
  binding: {
    poolAddress: string | null; // null when the supplied value was invalid (§0 item 4)
    candidateMint: string | null;
    lpMint: string | null; // null only when refused before the pool state was read
    decisionTimeMs: number | null;
    minimumContextSlot: number | null;
    method: "CPMM_HOLDER_BURN_ONLY_V1";
    policy: "CPMM_LP_EVIDENCE_POLICY_V1"; // 90/100 threshold, 15,000 ms, skew 0
    upstreamCommit: "b3187ae53a1b95a201f855a59024a12ca8f5b51a";
  };
  facts: {
    poolLpSupply: string; // base-10
    lpMintSupply: string;
    initialUnmintedLp: "100";
    issued: string | null; // null below the baseline
    burned: string | null; // null below the baseline or when inconsistent
    lpMintDecimals: number;
    lpMintAuthority: string;
    lpMintFreezeAuthority: null;
  } | null;
  provenance: {
    contextSlot: number;
    requestId: number | string;
    dispatchedAtMs: number;
    completedAtMs: number;
    retrievalAgeMs: number;
    httpStatus: number;
  } | null;
  providerAssumptions: readonly string[];
  unresolvedUncertainties: readonly string[]; // includes deployed-bytecode correspondence
  evidenceBoundary: { strategyGateAdmitted: false };
}
```

`BELOW_THRESHOLD` is an observed result, distinct from every refusal (the AMM bridge's `0` versus
`null` distinction, kept).

### 5.2 Exports

- `evaluateRaydiumCpmmLpEvidence(params: CpmmLpEvaluationParams): Promise<CpmmLpEvidenceResult>`
  (asynchronous only for the SDK PDA derivation, §0 item 1).
- `checkCpmmEvaluationInputs(...)`: §4.2 step 1, shared with the context (§0 item 8).
- `isGenuineCpmmLpResult(value: unknown): boolean`: true only for objects this module created
  (module-private `WeakSet` of the frozen results). Copies, spreads, parsed JSON and hand-built
  objects are not genuine.
- `checkCpmmLpResultBinding(result, expected: { target, decisionTimeMs, minimumContextSlot }):
readonly string[]`: empty only when the result is genuine and every binding field equals the
  expected value, including `method`, `policy` and `upstreamCommit`. Codes:
  `LP_RESULT_NOT_GENUINE`, `LP_BINDING_MISMATCH:<field>`.

### 5.3 Freshness recheck

`findCpmmLpEvidenceExpiredAt(result, finalTimeMs)`: monotonic, no extension, no skew, the same
rule as the accepted `findPaperSecurityEvidenceExpiredAt`.

### 5.4 Binding rule

An LP result is meaningful only for its own `binding`. The context (§6.1) never accepts a result:
it evaluates raw evidence itself. `checkCpmmLpResultBinding` exists so later slices (sealing,
combined qualification) can hold a genuine in-process result to the same binding without
re-trusting an object.

## 6. `CpmmPaperSecurityContext.ts`

### 6.1 Input

```ts
interface CpmmComponentTiming {
  dispatchedAtMs: number; // must equal the accepted evidence's retrievedAtMs
  completedAtMs: number;
}

interface CpmmPaperSecurityParams {
  executionContext: "PAPER_SIMULATION";
  target: { poolAddress: string; candidateMint: string };
  decisionTimeMs: number;
  minimumContextSlot: number;
  evidence: {
    lp?: CpmmLpRawEvidence | null; // raw only; evaluated here at this target and D
    mintAccount?: { evidence: PaperMintAccountEvidence; timing: CpmmComponentTiming } | null;
    rugCheck?: { evidence: PaperProviderResponseEvidence; timing: CpmmComponentTiming } | null;
    bundler?: { evidence: PaperProviderResponseEvidence; timing: CpmmComponentTiming } | null;
  };
}
```

- LP: the context calls `evaluateRaydiumCpmmLpEvidence` with its own `target`, `decisionTimeMs`
  and `minimumContextSlot`, then runs `checkCpmmLpResultBinding` on the result (defence in
  depth). An `lp` value that looks like a result (has `status`, `binding` or `facts`) refuses
  `LP_RESULT_NOT_ACCEPTED`; any AMM LP evidence shape refuses `AMM_LP_EVIDENCE_SUPPLIED`.
- Token-level parts: the accepted `evaluatePaperCandidateSecurityContext` with `poolId` = the CPMM
  pool, `mintAddress` = the candidate, the same `decisionTimeMs`, **no `lp`**, and only the
  components that passed §6.2. Its `lp` field must be unavailable and is discarded. No validation
  is reimplemented.

### 6.2 Timing and causality (every component)

The accepted evidence types carry `retrievedAtMs` (dispatch) but no completion time, and the
accepted context accepts otherwise valid evidence whose real completion was after `D`. The wrapper
therefore requires a `timing` object per component and applies, in order:

1. `timing` absent, or `completedAtMs` absent: `COMPLETION_TIME_MISSING`;
2. either time not a positive safe integer, or `completedAtMs < dispatchedAtMs`:
   `RETRIEVAL_TIMES_INVALID`;
3. `dispatchedAtMs !== evidence.retrievedAtMs`: `RETRIEVAL_TIME_MISMATCH`;
4. `dispatchedAtMs > D`: `FUTURE_DATED_EVIDENCE`;
5. `completedAtMs > D`: `COMPLETED_AFTER_DECISION`;
6. `D - dispatchedAtMs > 15_000`: `STALE_RETRIEVAL_EVIDENCE`.

A component that fails is withheld from the accepted context (passed as absent) and reported with
the wrapper's code; it is never reported as available. No timestamp is inferred from any other
field (HTTP headers, slots, block times, neighbouring requests). Real times come from the session
ledger in the sealing slice; here the caller supplies them.

### 6.3 Output and aggregate scope

Per-component results (`lp`, `mintAuthority`, `freezeAuthority`, `tokenProgram`, `rugCheck`,
`bundler`), each with its status, code and provenance including `completedAtMs`; and:

```ts
aggregate: {
  scope: "LP_AND_MINT_AUTHORITIES_ONLY";
  lpAndAuthoritiesSatisfied: boolean; // LP QUALIFIED, mint SPL Token, both authorities DISABLED, all fresh and causal at D
  rugCheckRequirement: "UNDECIDED";
  bundlerRequirement: "UNDECIDED";
  securityRequirementsComplete: false; // literal false in this slice
  outstanding: readonly[("RUGCHECK_REQUIREMENT_UNDECIDED", "BUNDLER_REQUIREMENT_UNDECIDED")];
}
```

`lpAndAuthoritiesSatisfied: true` means only what its name says. No field in this slice states
that all security requirements are met. RugCheck and bundler results are reported but neither
counted nor thresholded (Gate 11 thresholds are strategy integration, §10 Z). The mint account's
`tokenProgram` must be canonical SPL Token (`UNSUPPORTED_TOKEN_PROGRAM`). Every non-certification
flag is `false`. No AMM marker (`paperQuietStreamQualified`, `paperActiveWindowQualified`,
`isPaperQualified`) is set or read.

### 6.4 Exports

- `evaluateCpmmPaperSecurityContext(params: CpmmPaperSecurityParams):
Promise<CpmmPaperSecurityResult>`: top-level `status` is `EVALUATED` or the §4.2 step 1 code;
  when not evaluated, every component is `NOT_EVALUATED` and nothing is called.
- `findCpmmPaperSecurityEvidenceExpiredAt(ctx, finalTimeMs)`: per-component later recheck (§0
  item 9); a value this module did not create is expired in every component.

## 7. Freshness and timing summary (inherited, not new)

- Age `D - dispatchedAtMs` within `0..15,000` ms, skew `0` (`PAPER_SECURITY_CONTEXT_POLICY`).
- Completion at or before `D` for every component, mirroring the reconciliation's
  completion-after-decision refusal.
- Capture 04: its acquisition snapshot was dispatched at `21:36:02.811Z`, 73,187 ms before `D`
  (`21:37:15.998Z`). Acquisition-time evidence would be stale, so LP and security evidence must be
  retrieved close to `D` (§10 S4c). This is an observation, not a new threshold.

## 8. Tests (synthetic only; no `data/`, network, sockets, timers, files or environment)

Fixtures: pool via `AuthoritativeCpmmFixtures` with `authBump: 253`; vaults; an 82-byte SPL mint
built from literal offsets in the test (independent of parser constants); the LP mint address
from the real PDA derivation.

| Id   | Case                                                                                                                                                                                                                                                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LS01 | Genuine batch: all facts, provenance and binding present; result frozen and genuine                                                                                                                                                                                                                                                                      |
| LS02 | Examples E1-E8 exactly (boundary, one unit below, baseline alone, 100%, issued 0, below baseline, inconsistent, u64 maximum)                                                                                                                                                                                                                             |
| LS03 | **Obsolete** (L1 accepted, §0 item 5): replaced by a check that no caller-controlled approval switch exists and `POLICY_PENDING` is never produced                                                                                                                                                                                                       |
| LS04 | COption tag `2`, `01 00 00 01`, `00 00 00 01` for each authority: `LP_MINT_COPTION_TAG_INVALID:*`; None with a nonzero body still None                                                                                                                                                                                                                   |
| LS05 | Initialization byte `0`: `LP_MINT_UNINITIALIZED`; `2` and `255`: `LP_MINT_INITIALIZED_FLAG_INVALID`                                                                                                                                                                                                                                                      |
| LS06 | LP mint 81, 83 and 165 decoded bytes: `ACCOUNT_LENGTH_INVALID:3`; pool 636/638 and vault 164/166 likewise                                                                                                                                                                                                                                                |
| LS07 | Noncanonical base64: missing padding, extra padding, whitespace, URL-safe alphabet, non-zero trailing bits: `ACCOUNT_DATA_NONCANONICAL`                                                                                                                                                                                                                  |
| LS08 | Envelope: `executable: true` or missing; encoding `base58` or `jsonParsed`; `data` not a 2-tuple; `space` mismatch; negative lamports                                                                                                                                                                                                                    |
| LS09 | Mutations the accepted parser alone accepts (COption `2`, init `2`, 83 bytes, noncanonical base64) are each refused by the guard before the parser runs (spy proves the parser is not called)                                                                                                                                                            |
| LS10 | Parser disagreement (parser stubbed to return a different supply): `LP_MINT_PARSER_DISAGREEMENT`                                                                                                                                                                                                                                                         |
| LS11 | Expected LP mint: Token-2022 owner; authority `None` or another key; freeze `Some`; decimals 6; decimals 9 with pool `lp_mint_decimals` 6; non-PDA address equal to `pool.lp_mint`                                                                                                                                                                       |
| LS12 | Requested pool, vault or LP mint differs from the pool's recorded value                                                                                                                                                                                                                                                                                  |
| LS13 | Pool-state refusals pass through: Token-2022 candidate, bump 254, WSOL decimals, vault mismatch                                                                                                                                                                                                                                                          |
| LS14 | Response envelope: non-2xx, incomplete, version, id, `error` member, missing `result`, bad slot, three or five accounts, null account                                                                                                                                                                                                                    |
| LS15 | Slot floor: equal accepted; one below refused                                                                                                                                                                                                                                                                                                            |
| LS16 | Timing: age 0 and 15,000 accepted; 15,001 stale; dispatch after `D`; completion after `D`; completion before dispatch; non-integer times                                                                                                                                                                                                                 |
| LS17 | Context and target: not `PAPER_SIMULATION`; WSOL or non-canonical target; invalid `D` or slot floor                                                                                                                                                                                                                                                      |
| LS18 | Genuineness: hand-built `QUALIFIED` object, spread copy, `JSON.parse(JSON.stringify(result))`: `isGenuineCpmmLpResult` false, `checkCpmmLpResultBinding` returns `LP_RESULT_NOT_GENUINE`                                                                                                                                                                 |
| LS19 | Binding: genuine result checked against another pool, another mint, another `D`, another slot floor: `LP_BINDING_MISMATCH:<field>` for each                                                                                                                                                                                                              |
| LS20 | Inputs not mutated; no favourable default for any missing field; static test: no `fetch`, socket, `fs`, environment or timer use; no `RaydiumAmmV4*`, `LpScreeningBridge`, `RaydiumAmmLpAccounting` import; no `burnPercent` input                                                                                                                       |
| SC01 | Genuine composition: raw LP plus jsonParsed mint (both authorities null), RugCheck and bundler, all causal and fresh: `lpAndAuthoritiesSatisfied: true`, `securityRequirementsComplete: false`                                                                                                                                                           |
| SC02 | Mint authority present; freeze authority present: that check fails, nothing else changes                                                                                                                                                                                                                                                                 |
| SC03 | Mint account program Token-2022: `UNSUPPORTED_TOKEN_PROGRAM` although the accepted parser accepts it                                                                                                                                                                                                                                                     |
| SC04 | Token-level evidence for another mint: accepted `REQUEST_IDENTITY_MISMATCH` passes through                                                                                                                                                                                                                                                               |
| SC05 | Per component (mint, RugCheck, bundler): timing missing; completion missing; completion after `D` with an otherwise valid body (the case the accepted context accepts); dispatch not equal to `retrievedAtMs`; completion before dispatch. Each gets its wrapper code; the component is never available; the accepted context is called without it (spy) |
| SC06 | One component stale: only that component unavailable; `lpAndAuthoritiesSatisfied` false when it is LP or mint                                                                                                                                                                                                                                            |
| SC07 | `lp` given a genuine `QUALIFIED` result object, a hand-built `QUALIFIED` object, or a genuine result for another target or `D`: `LP_RESULT_NOT_ACCEPTED`; never satisfied                                                                                                                                                                                |
| SC08 | `lp` given raw evidence for another pool: refused through LS12 inside the context; AMM LP evidence: `AMM_LP_EVIDENCE_SUPPLIED`                                                                                                                                                                                                                           |
| SC09 | RugCheck and bundler absent or failing: `lpAndAuthoritiesSatisfied` unchanged; `securityRequirementsComplete` still `false`; `outstanding` unchanged                                                                                                                                                                                                     |
| SC10 | Type-level and runtime check: no result field other than `lpAndAuthoritiesSatisfied` can be `true` in the aggregate; no field named `*Complete` is ever `true`                                                                                                                                                                                           |
| SC11 | Later recheck: monotonic expiry per component, identical to the accepted helper for token-level parts                                                                                                                                                                                                                                                    |
| SC12 | Every non-certification flag `false`; no AMM marker; static test that AMM code arrives only transitively through `PaperCandidateSecurityContext`                                                                                                                                                                                                         |

Targeted reversions cover each guard in §4.2, the boundary in E1/E2, the baseline exclusion (E3),
each impossible state, each timing rule in §6.2, the genuineness and binding checks, and the
literal `securityRequirementsComplete: false`.

## 9. Decisions

| Id     | Decision                                                 | Status in revision 2                                                                                    |
| ------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **L1** | CPMM LP metric                                           | **Accepted**: `CPMM_HOLDER_BURN_ONLY_V1` (§3.3); no `POLICY_PENDING` fallback                           |
| **L2** | LP locks                                                 | Not counted (unchanged)                                                                                 |
| **L3** | Expected LP mint address, program, authorities, decimals | **Accepted** from source (§3.4)                                                                         |
| **L4** | Source pin                                               | `b3187ae` (unchanged); deployed-bytecode correspondence unverified                                      |
| **T1** | Token-2022                                               | Canonical SPL Token restriction (unchanged); no extension audit                                         |
| **T2** | Mint authority evidence form                             | The accepted jsonParsed `getAccountInfo`, plus a `timing` object (§6.2)                                 |
| **T3** | RugCheck and bundler required for CPMM                   | **Open**. Reported, not counted; `securityRequirementsComplete` is literal `false` until decided (§6.3) |
| **F1** | Freshness anchor                                         | `D`, 15,000 ms, skew `0`, completion at or before `D` for every component                               |
| **F2** | Slot floor                                               | Caller-supplied here; the retrieval slice chooses between the acquisition slot and the cutoff slot      |

The reviewed AMM v4 fixed-target pilot ran with "the accepted RugCheck options" (§8.23 "Fixed
Target and Pass/Fail Criteria"). That is a precedent for T3, not a decision for CPMM.

## 10. Later slices

- **S4b, sealing**: a security evidence bundle (requests, responses, session-ledger completion
  times, manifest, credential-free binding verification, re-derivation through §4-§6), linked
  from the active-window result as a new source role.
- **S4c, retrieval**: requests inside the run, placed so every component completes before `D` and
  is at most 15,000 ms old at `D`. Needs a new profile (V2: 30 HTTP attempts, 8 reserved, 22 for
  transactions, `SOLANA_RPC` pacing 2,500 ms), lane allocations, and credentials for any provider
  lane. Separate limits review.
- **Q, combined CPMM paper qualification**: paper-flow eligibility and the decided security
  requirements at the same `D`, for the same pool, mint and epoch. Eligibility stays computed
  after sealing, as of `D`, with `D`'s provenance limits stated.
- **Z, strategy integration and final wiring review**: `CandidateFlowResult` conversion, Gate 11
  thresholds, buy gates, parser admission (`"CPMM"` stays refused in
  `DexScreenerSingleCandidateMarketParser.ts`), coordinator and runner wiring.

Capture `cpmm-active-window-04` cannot be qualified retroactively: it has no LP mint account, no
mint-account evidence, and its only pool snapshot is 73 s older than `D`.
