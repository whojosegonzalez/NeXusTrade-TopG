# CPMM Bounded LP Screen (Step 7, Contract Revision 2, For Review)

**Status**: design only, for review. Nothing is implemented, wired, requested, approved or
authorized. No live run, packet or approval exists. Accepted modules, limits, profiles, policies,
thresholds and pins are unchanged. Every qualification and admission flag stays `false`, and
PAPER_SIMULATION remains the only mode. This contract serves screen 1 of
[`cpmm-target-selection-step7-proposal.md`](cpmm-target-selection-step7-proposal.md).

## 0. Revision 2

This revision answers the review of revision 1:

| Topic                    | Decision                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retained-path dependency | `--verify` takes the acquisition explicitly (`--acquisition-dir`) and requires its manifest SHA-256 to equal the one in the plan (§7.2)                                               |
| Discovery path           | The verifier rebuilds the batch inputs from the retained discovery response and requires the sent batch to match them byte for byte (§7.3)                                            |
| Binding                  | In both paths, each exchange's exact request and response are bound to its ledger entry before anything is recomputed (§7.4)                                                          |
| Activity gate            | Only a fully reproduced `PASS` admits a candidate to screen 2 (§5.3)                                                                                                                  |
| Deadline                 | `25,000 ms` from a defined run anchor `T0` (§4.4)                                                                                                                                     |
| Freshness                | Enforced at the actual screen instant `S`, read after the batch settles, never replaced by a completion time (§5.1)                                                                   |
| Ledger and exchanges     | Valid ledger entries (§6.2) and exchange files (§6.3) are specified, including partial and cancelled runs                                                                             |
| Exit codes               | Precedence for partial and cancelled runs is specified (§8)                                                                                                                           |
| Revision 1 questions     | The older acquisition slot is accepted as a lower bound (§4.1). Candidate-mint authorities stay in the V4 capture. Ranking stays offline. The output root and run IDs are kept (§6.1) |

## 1. Purpose

The screen establishes, for one fixed candidate pool and before any V4 packet is drafted, whether
its LP passes the existing holder-burn requirement. It uses the same evidence and the same
evaluator as an active-window run, with the fewest requests. It handles one pool per run. A pass
is evidence for target selection only: it is not qualification and is not carried into a capture.
Only a capture's own check at its own `D` counts.

## 2. Reused, unchanged

| Need                     | Accepted source                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LP evaluation            | `evaluateRaydiumCpmmLpEvidence` (`RaydiumCpmmLpEvidence.ts`, Stage 4a): `CPMM_HOLDER_BURN_ONLY_V1`, `CPMM_LP_EVIDENCE_POLICY_V1` (`90/100`, `15,000 ms`, skew `0`, decimals `9`), pinned source `b3187ae`; locks are not counted (L2) |
| Batch form               | The Stage 4c `LP_BATCH`: `getMultipleAccounts([pool, vault0, vault1, lpMint])`, `commitment: "confirmed"`, `encoding: "base64"`, `minContextSlot`                                                                                     |
| Retained vault addresses | `verifyCpmmPoolAcquisitionForBinding` (`cpmm-pool-acquisition-evidence.ts`): integrity `VERIFIED`, computed `ACQUIRED_REPRODUCED`, original bytes for `POOL`, `VAULT0`, `VAULT1`, the context slot and the manifest SHA-256           |
| Discovery read           | The acquisition's `CPMM_POOL_VAULT_DISCOVERY` form, `getMultipleAccounts([pool])`, checked with `validateCpmmPoolAccountResponse` and parsed with `parseRaydiumCpmmAccount`                                                           |
| Transport and ledger     | `PaperRequestSession` and its `PaperRequestLedgerEntry`, lane `SOLANA_RPC`, owner `SECURITY`                                                                                                                                          |
| Credential handling      | `evidence-credential-sanitizer.ts`, with the Stage 4b rule for account data: each account's base64 data is decoded and scanned as well as the JSON body                                                                               |
| CLI and bundle shape     | `cpmm-pool-activity-check.ts`: inert `--help` and dry run; `--live` loads configuration only after argument, dependency and exclusive-output checks; exclusive-create sealing; credential-free `--verify`                             |

New files: `backend/src/scripts/cpmm-lp-screen.ts` and its test. No accepted module changes.

## 3. Inputs

- `--pool <address>`: a canonical base58 pool address. No pool discovery, no substitution.
- `--mint <address>`: the candidate mint, not WSOL. Both the evaluator's target check and the
  pool-state adapter need it.
- Vault source, exactly one of:
  - `--acquisition-dir <dir>`: a sealed acquisition under `data/research/cpmm-acquisitions/`
    (**retained path**). It is verified for binding before configuration is loaded (§4.1).
  - neither flag: the **discovery path** (§4.2).
- `--out-dir <dir>`: a new run directory directly inside `data/research/cpmm-lp-screens/` (§6.1).
- `--live` selects the acquiring mode. It is not operator approval and does not record one.
- `--verify <dir> [--acquisition-dir <dir>]`: reads a sealed screen offline, with no configuration
  or credentials (§7).

The operator never types the LP mint. It is the canonical PDA (`pool_lp_mint`, pool) of the CPMM
program. The discovery path also reads it from the pool state and requires the two to be equal.
The evaluator checks it again at the batch's slot.

## 4. Requests

### 4.1 Retained path: one request

Before configuration is loaded, `verifyCpmmPoolAcquisitionForBinding(--acquisition-dir)` must
return integrity `VERIFIED`, computed `ACQUIRED_REPRODUCED` and a non-null context whose target
equals `--pool` and `--mint`. Otherwise the run is refused with `0` requests. The plan records the
acquisition's path relative to `data/research`, its manifest SHA-256, its context slot `A`, and its
`VAULT0` and `VAULT1` addresses.

| #   | Purpose                | Request                                                                     |
| --- | ---------------------- | --------------------------------------------------------------------------- |
| 1   | `CPMM_LP_SCREEN_BATCH` | `getMultipleAccounts([pool, VAULT0, VAULT1, lpMint])`, `minContextSlot = A` |

**Lower bound**: the acquisition slot `A` is accepted as the `minContextSlot` floor, even when it is
days old. It only rejects a response older than the evidence that supplied the addresses. It does
not make the screen fresh: freshness comes from the screen instant (§5.1).

### 4.2 Discovery path: two requests

| #   | Purpose                    | Request                                                                                                    |
| --- | -------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | `CPMM_LP_SCREEN_DISCOVERY` | `getMultipleAccounts([pool])`, `confirmed`, `base64`, no `minContextSlot`                                  |
| 2   | `CPMM_LP_SCREEN_BATCH`     | `getMultipleAccounts([pool, token0Vault, token1Vault, lpMint])`, `minContextSlot` = discovery context slot |

The batch inputs come only from the discovery response, by one function used by both `--live` and
`--verify`: `reconstructBatchInputs(discoveryBytes, jsonRpcId, pool, mint)`. The response must pass
`validateCpmmPoolAccountResponse` and `parseRaydiumCpmmAccount` (owner the CPMM program, `637`
bytes), its `lpMint` must equal the PDA, and its two mints must be the candidate and WSOL. The
function returns `token0Vault`, `token1Vault`, `lpMint` and the context slot. On any failure the
run stops before request 2 with `DISCOVERY_REFUSED:<code>`, and no batch is sent.

### 4.3 Limits

| Limit                                                   | Value                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| HTTP requests                                           | `1` (retained) or `2` (discovery), never more                      |
| Lanes                                                   | `SOLANA_RPC` only; `RUGCHECK`, `SOLANA_TRACKER`, `DEXSCREENER` `0` |
| `getTransaction`, `getSignaturesForAddress`, WebSockets | `0`                                                                |
| Retries, redirects, pagination, follow-ups              | `0`                                                                |
| Per-request timeout                                     | `10,000 ms`                                                        |
| Pacing, discovery path                                  | batch dispatch at least `2,500 ms` after discovery dispatch        |
| Run deadline                                            | `T0 + 25,000 ms` (§4.4)                                            |
| Decoded response cap                                    | `16,384` bytes per response                                        |

The activity page (screen 2) is not part of this tool. It is a separate request through
`cpmm-pool-activity-check.ts`, with its own approval.

### 4.4 Deadline anchor

`T0` is one reading of the injected clock, taken when the request session is created. That is
after argument checks, the retained-path dependency check, exclusive creation of the out-dir and
configuration loading, and before any dispatch. The session deadline is `T0 + 25,000 ms`, and
`T0` is recorded in `screen.json`. Pacing waits count toward the deadline.

- A request whose dispatch would happen at or after the deadline is not dispatched
  (`NO_BATCH:DEADLINE_BEFORE_DISPATCH` for the batch). It leaves no ledger entry and no exchange.
- A request in flight at the deadline is aborted by the session. Its entry settles with the
  session's error and an incomplete body.
- Every recorded `dispatchedAtMs` is `>= T0` and `< T0 + 25,000`. An entry aborted at the
  deadline carries the session's error and `bodyComplete` `false`; it is never a completed body.

## 5. Evaluation

### 5.1 Screen instant and freshness

The screen instant `S` is one reading of the injected clock. It is taken after the session reports
the batch entry settled (completed, failed or aborted) and before evaluation, and recorded in
`screen.json`. `S` is the evaluator's `decisionTimeMs`. It is never set equal to `completedAtMs`
or any other recorded time. The evaluator's rules then apply at `S` as written:

- completion at or before `S` (`COMPLETED_AFTER_DECISION` otherwise);
- dispatch age `S - dispatchedAtMs <= 15,000 ms` (`STALE_RETRIEVAL_EVIDENCE` otherwise), with no
  skew (`FUTURE_DATED_EVIDENCE`).

A process stall between completion and `S` therefore refuses the screen; it does not pass it. No
`S` is taken when no batch was dispatched.

### 5.2 Inputs and result

The evaluator receives:

- `PAPER_SIMULATION`;
- the target `{ poolAddress, candidateMint }`;
- `decisionTimeMs = S`;
- `minimumContextSlot`, the floor that was sent (§4);
- the batch's `jsonRpcId`, `dispatchedAtMs`, `completedAtMs`, `httpStatus`, `bodyComplete` and
  parsed body.

Every dispatched and settled batch is evaluated. Transport failures arrive as the evaluator's own
refusal codes. The recorded `screen` section keeps the evaluator's `status`, `code`, `binding`,
`facts` and `provenance` unchanged, and adds:

| Field                    | Rule                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `screenResult`           | `PASS` for `QUALIFIED`; `FAIL` for `BELOW_THRESHOLD`; `NOT_EVALUATED` for any `REFUSED` code or when no batch ran |
| `burnedShare`            | `{ burned, issued }` as decimal strings from `facts`, or `null`                                                   |
| `burnedShareBasisPoints` | `floor(10,000 * burned / issued)`, exact bigint, or `null`; for display only                                      |
| `marginBasisPoints`      | `burnedShareBasisPoints - 9,000` for `PASS`, otherwise `null`                                                     |

Pass and fail come only from the evaluator's exact comparison `100 * burned >= 90 * issued`.

### 5.3 Gate to screen 2 and ranking

A candidate goes on to activity screening only with a **fully reproduced `PASS`**:

- `--verify` exits `0`;
- recomputation is `REPRODUCED` with every exchange bound (§7.4);
- the recorded and recomputed `screenResult` are both `PASS`.

A `PASS` that was redacted, withheld, unbound or not reproduced (exit `2` or `4`) does not admit
the candidate.

**Ranking stays offline.** It is a review step over fully reproduced `PASS` bundles only, with no
request and no CLI mode. Bundles are ordered by the exact fraction `burned / issued`, compared by
cross-multiplication, highest first. Ties go to the earlier `S`. Ranking orders candidates and
never changes a result.

**Candidate-mint authorities stay in the V4 capture.** The screen does not read the candidate mint
account. Mint and freeze authority are established only by the capture, at its `D`.

## 6. Evidence bundle

### 6.1 Root and run IDs

The out-dir is `data/research/cpmm-lp-screens/<runId>/`, with `runId` matching
`^cpmm-lp-screen-[0-9]{2}$`. Run IDs are numbered in sequence and never reused. The directory is
created exclusively, and an existing directory refuses the run.

### 6.2 Ledger (`ledger.json`)

The session ledger, in `seq` order. Valid entries:

| Path      | Allowed ledgers (by `purpose`)                                                            |
| --------- | ----------------------------------------------------------------------------------------- |
| Retained  | `[]` (nothing dispatched) or `[CPMM_LP_SCREEN_BATCH]`                                     |
| Discovery | `[]`, `[CPMM_LP_SCREEN_DISCOVERY]`, or `[CPMM_LP_SCREEN_DISCOVERY, CPMM_LP_SCREEN_BATCH]` |

Each entry must satisfy all of the following:

- `seq` runs `1..n` without gaps.
- `lane` `SOLANA_RPC`, `owner` `SECURITY`, `requestedIdentity` equals `--pool`.
- `jsonRpcId` is a positive safe integer, distinct and increasing.
- `T0 <= dispatchedAtMs < T0 + 25,000`.
- `completedAtMs` is either `null` with `bodyComplete` `false` and a non-null `error`, or
  `>= dispatchedAtMs`.
- `httpStatus` is an integer in `100..599` or `null`, and `bodyComplete` is a boolean.
- `error` is `null` or a session code.
- On the discovery path, the batch is dispatched at least `2,500 ms` after the discovery dispatch
  and after the discovery entry settled with `httpStatus` `200`, `bodyComplete` `true` and
  `error` `null`.

No other lane, owner or purpose may appear.

### 6.3 Exchange files

There is one file per ledger entry and none otherwise: `exchanges/discovery.json` for the discovery
entry and `exchanges/lp-batch.json` for the batch entry. A missing, extra or unmatched file is an
integrity failure. Each file holds:

| Field                                                  | Content                                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `seq`, `purpose`, `jsonRpcId`                          | Copied from the ledger entry                                                                                                             |
| `httpStatus`, `bodyComplete`, `error`, `completedAtMs` | Copied from the ledger entry                                                                                                             |
| `request.body`, `request.sha256`                       | The exact JSON-RPC body sent, and its SHA-256                                                                                            |
| `response.bodyState`                                   | `COMPLETE`, `PARTIAL_OVERFLOW` or `NOT_READ` (the session's value)                                                                       |
| `response.observedBytes`, `response.originalSha256`    | Length and SHA-256 of the bytes received (`null` when `NOT_READ`)                                                                        |
| `response.state`, `response.stored`                    | `ORIGINAL` (stored bytes equal the received bytes), `REDACTED`, `WITHHELD` or `NOT_CAPTURED` (`NOT_READ`), and the stored text or `null` |

No URL, header or credential is recorded.

### 6.4 Other files

| File                     | Content                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan.json`              | Inputs, path (`RETAINED` or `DISCOVERY`), the acquisition dependency (retained: relative path, manifest SHA-256, slot `A`, vault addresses), limits, component pins, plan digest |
| `screen.json`            | Outcome (§8.1), `T0`, `S` (or `null`), the seal start time, the `screen` section (§5.2), flags and non-certifications                                                            |
| `evidence-manifest.json` | Kind `CPMM_LP_SCREEN_MANIFEST`, version `1`, the SHA-256 and size of every other file                                                                                            |

Component pins: `lpEvidence`, `poolStateAdapter`, `mintParser`, `acquisitionEvidence`,
`sanitizer` and the screen itself.

## 7. Verification (`--verify`, credential-free)

### 7.1 Order

The verifier runs these steps in order and stops at the first failure:

1. Integrity: manifest, sizes, digests and file set (§6.3, §6.4).
2. Plan shape and digest.
3. The dependency (§7.2), for the retained path only.
4. Ledger validity (§6.2).
5. Binding of each exchange (§7.4).
6. Batch inputs (§7.2 or §7.3).
7. Recomputation (§7.5).

### 7.2 Retained path: explicit acquisition dependency

`--verify <dir> --acquisition-dir <acq>` is required when the plan's path is `RETAINED`.

- Without `--acquisition-dir` the verifier refuses with `ACQUISITION_DEPENDENCY_REQUIRED` (exit `1`).
  It never locates the acquisition from the plan by itself.
- The verifier calls `verifyCpmmPoolAcquisitionForBinding(acq)`. It requires integrity `VERIFIED`,
  computed `ACQUIRED_REPRODUCED` and a non-null context; otherwise `ACQUISITION_NOT_VERIFIED`
  (exit `4`).
- The returned `manifestSha256` must equal the plan's; otherwise `ACQUISITION_DIGEST_MISMATCH`
  (exit `4`).
- The acquisition's target, slot `A`, `VAULT0` and `VAULT1` must equal the plan's; otherwise
  `ACQUISITION_BINDING_MISMATCH` (exit `4`).
- The batch inputs are `[pool, VAULT0, VAULT1, PDA(pool)]` with `minContextSlot = A`.

For a `DISCOVERY` plan, `--acquisition-dir` is refused (exit `1`).

### 7.3 Discovery path: inputs rebuilt from the retained response

The discovery exchange must be bound (§7.4) and its response `ORIGINAL`. The verifier calls
`reconstructBatchInputs` (§4.2) on the stored bytes, with the ledger's `jsonRpcId`, `--pool` and
`--mint`. That gives the batch inputs and the floor.

- If the discovery response is `REDACTED` or `WITHHELD`, the inputs cannot be rebuilt (exit `2`).
- If the rebuild refuses but the run sent a batch, that is `BATCH_WITHOUT_VALID_DISCOVERY` (exit `4`).
- If the run recorded `DISCOVERY_REFUSED:<code>`, the rebuild must refuse with the same code
  (exit `3` when it does, `4` when it does not).

### 7.4 Binding before recomputation (both paths)

For each exchange file and its ledger entry, all of the following must hold before anything is
recomputed:

1. `seq`, `purpose`, `jsonRpcId`, `httpStatus`, `bodyComplete`, `error` and `completedAtMs` equal
   the ledger entry.
2. `request.sha256` is the SHA-256 of `request.body`. `request.body` is byte-equal to the canonical
   builder's output for the expected inputs: for discovery, `[pool]`; for the batch, the inputs from
   §7.2 or §7.3, with the entry's `jsonRpcId` and floor.
3. `response.bodyState` is `COMPLETE` exactly when the ledger's `bodyComplete` is `true`.
4. For an `ORIGINAL` response, the stored bytes' SHA-256 equals `response.originalSha256`, and their
   length equals `response.observedBytes`.
5. For an `ORIGINAL` response, the parsed JSON-RPC `id` equals the ledger's `jsonRpcId`.

A failure of 1 to 5 is `EXCHANGE_BINDING_FAILED:<seq>:<check>` (exit `4`). A `REDACTED` or
`WITHHELD` response passes 1 to 3, and recomputation is then unavailable (exit `2`).

### 7.5 Recomputation

The verifier re-runs `evaluateRaydiumCpmmLpEvidence` on the bound batch. It uses the recorded `S`,
the floor from §7.2 or §7.3, the ledger's timing and status, and the parsed stored body. It first
checks `T0 <= dispatchedAtMs <= S <= sealStartMs`, and `completedAtMs <= S` when `completedAtMs`
is not `null` (a `null` completion reaches the evaluator as `RETRIEVAL_TIMES_INVALID`). It then compares the whole recorded `screen`
section with the recomputed one: `REPRODUCED` or `MISMATCH`. No transaction analysis is involved,
so the credential-free verifier reproduces the whole result whenever the bodies are `ORIGINAL`.

## 8. Outcomes and exit codes

### 8.1 Recorded outcomes

| Outcome                    | When                                                                                                                                                                  | Ledger, exchanges                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `EVALUATED`                | A batch was dispatched and settled; `S` taken; evaluator result recorded                                                                                              | Full ledger for the path; one file per entry                    |
| `DISCOVERY_REFUSED:<code>` | Discovery settled but its response failed the rebuild                                                                                                                 | `[DISCOVERY]`; `discovery.json`                                 |
| `NO_BATCH:<reason>`        | No batch was sent: deadline before dispatch, or a discovery transport failure (`DISCOVERY_TRANSPORT:<error>`, `DISCOVERY_HTTP:<status>`, `DISCOVERY_BODY_INCOMPLETE`) | `[]` or `[DISCOVERY]`; matching files                           |
| `CANCELLED:<phase>`        | A signal arrived before `S` (`BEFORE_DISPATCH`, `DURING_DISCOVERY`, `BETWEEN_REQUESTS`, `DURING_BATCH`)                                                               | Whatever was dispatched, settled by the session; matching files |

A signal after `S` does not change the outcome; only the cleanup result is recorded. Once the out-dir
exists, every outcome is sealed and then verified, including partial and cancelled runs.

### 8.2 Exit codes

| Code | Meaning                                                                          |
| ---- | -------------------------------------------------------------------------------- |
| `0`  | A definitive `PASS` or `FAIL`, recorded and reproduced                           |
| `1`  | Invalid arguments or a missing or misplaced dependency flag                      |
| `2`  | Evidence limited: recorded but not recomputable (redacted or withheld bodies)    |
| `3`  | No screen result: `NO_BATCH`, `DISCOVERY_REFUSED`, or `EVALUATED` with `REFUSED` |
| `4`  | Integrity, dependency, ledger, binding or recomputation failure                  |
| `5`  | Seal failed                                                                      |
| `6`  | Cancelled before `S`                                                             |
| `7`  | Signal cleanup failed                                                            |

**`--live` precedence**: the first rule that applies decides the exit code.

1. `1` (before any request).
2. `5` if sealing failed.
3. `4` if the post-seal verification failed in steps 1 to 6, or recomputation is `MISMATCH`.
4. `6` for `CANCELLED:*`.
5. `3` for `NO_BATCH`, `DISCOVERY_REFUSED`, or `EVALUATED` with `REFUSED`.
6. `2` if evidence is limited.
7. `0`.

After that, a signal-cleanup failure turns `0` or `2` into `7` and never overrides `3` to `6`.

**`--verify` precedence**: `1`, then `4`, then `6`, then `3`, then `2`, then `0`, with the same
meanings. A sealed partial or cancelled run that verifies cleanly therefore exits `6` or `3`, never
`0`.

`PASS` and `FAIL` are results, not exit codes. A pool that fails the screen exits `0`, and only a
`PASS` with exit `0` passes the gate in §5.3.

## 9. Non-certifications (all literal `false`)

- `lpQualifiedAtDecisionEstablished`
- `lockedLpCounted`
- `currentActivityEstablished`
- `authorityRequirementsEstablished` (the candidate mint account is not read)
- `providerRequirementsEstablished`
- `qualificationEligible`
- `admissionEligible`
- `strategyAdmissionEligible`
- `replayableCaptureEstablished`

Every result also states these limitations:

- The batch is one provider context slot, not an atomic or cluster-tip read.
- A deposit after `S` lowers the share.
- The evaluator's unresolved uncertainties carry over unchanged: bytecode correspondence to
  `b3187ae`, locks not counted, SPL Token only.

## 10. Acceptance cases (offline, synthetic credentials, injected or blocked fetch, injected clock)

| ID   | Case                                                                                                                                                                         | Expected                                                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LS01 | Import, `--help`, dry run on both paths                                                                                                                                      | Nothing loaded, opened, sent or written; dry run prints the plan digest                                                                                   |
| LS02 | Retained path, synthetic acquisition, share `>= 90%`                                                                                                                         | Exactly `1` request with `minContextSlot = A`; `PASS`; `--verify --acquisition-dir` exit `0`, `REPRODUCED`                                                |
| LS03 | Retained path, acquisition slot `A` days older than the batch slot                                                                                                           | Accepted as the floor; batch slot `>= A`; `PASS` or `FAIL` decided at `S`                                                                                 |
| LS04 | Retained bundle verified without `--acquisition-dir`; discovery bundle verified with it                                                                                      | Exit `1` (`ACQUISITION_DEPENDENCY_REQUIRED`; flag refused)                                                                                                |
| LS05 | Retained bundle verified with another valid acquisition; with an acquisition whose manifest was re-sealed after a byte change                                                | `ACQUISITION_DIGEST_MISMATCH` exit `4` in both                                                                                                            |
| LS06 | Acquisition with the same digest but the plan's slot or vault edited, plan resealed                                                                                          | `ACQUISITION_BINDING_MISMATCH` exit `4`                                                                                                                   |
| LS07 | Retained run with an acquisition for another pool or mint, or one failing integrity                                                                                          | Refused before configuration loads; `0` requests; no out-dir created                                                                                      |
| LS08 | Discovery path, normal                                                                                                                                                       | `2` requests, batch `>= 2,500 ms` after discovery; batch body byte-equal to the rebuild from the stored discovery                                         |
| LS09 | Discovery bundle whose batch request names other vaults, another LP mint or another floor, resealed                                                                          | `EXCHANGE_BINDING_FAILED:2:REQUEST` exit `4`                                                                                                              |
| LS10 | Discovery response with a non-PDA `lpMint`, wrong mints, wrong owner or length                                                                                               | `DISCOVERY_REFUSED:<code>`, no batch, exit `3`; verifier's rebuild refuses identically                                                                    |
| LS11 | Discovery response echoes the synthetic credential                                                                                                                           | The batch is built from the bytes as received; the stored discovery is `REDACTED` or `WITHHELD`; `--verify` cannot rebuild, exit `2`; no fragment written |
| LS12 | Bundle with a batch but a discovery response that the rebuild refuses                                                                                                        | `BATCH_WITHOUT_VALID_DISCOVERY` exit `4`                                                                                                                  |
| LS13 | Exchange `jsonRpcId`, status, `bodyComplete` or `completedAtMs` differs from the ledger; request body edited with matching digest; stored body edited; response `id` differs | `EXCHANGE_BINDING_FAILED:<seq>:<check>` exit `4`, before any recomputation                                                                                |
| LS14 | Ledger with a gap in `seq`, a third entry, another lane, owner or purpose, out-of-order purposes, or dispatch before `T0`                                                    | Ledger invalid, exit `4`                                                                                                                                  |
| LS15 | Missing, extra or unmatched exchange file                                                                                                                                    | Integrity failure, exit `4`                                                                                                                               |
| LS16 | Clock stalls `5,001 ms` between a `10,000 ms` completion and `S`                                                                                                             | `STALE_RETRIEVAL_EVIDENCE`, `NOT_EVALUATED`, exit `3`; `S` is never replaced by `completedAtMs`                                                           |
| LS17 | `S` recorded before `completedAtMs`, or after the seal start, resealed                                                                                                       | Exit `4`                                                                                                                                                  |
| LS18 | Deadline: pacing pushes the batch dispatch to `T0 + 25,000`; and a batch in flight at the deadline                                                                           | `NO_BATCH:DEADLINE_BEFORE_DISPATCH` with ledger `[DISCOVERY]`, exit `3`; aborted batch settles incomplete, `EVALUATED` with a refusal, exit `3`           |
| LS19 | Signals: before dispatch; during discovery; between requests; during batch; after `S`                                                                                        | `CANCELLED:<phase>`, sealed, `--live` and `--verify` exit `6`; after `S` the outcome stands; cleanup failure turns `0`/`2` into `7` only                  |
| LS20 | Share `0%`; exactly `90%`; one unit below                                                                                                                                    | `FAIL`, `PASS`, `FAIL`; basis points never decide                                                                                                         |
| LS21 | Gate to screen 2: reproduced `PASS`; `PASS` with a redacted batch; `PASS` with a tampered body                                                                               | Admitted; not admitted (exit `2`); not admitted (exit `4`)                                                                                                |
| LS22 | Ranking procedure over three reproduced `PASS` bundles with equal basis points but different fractions, and one tie                                                          | Ordered by exact fraction, tie by earlier `S`; no request; results unchanged                                                                              |
| LS23 | Static check                                                                                                                                                                 | Only `SOLANA_RPC`; no candidate-mint request; no `fetch` outside the injected one; no write outside the out-dir                                           |
| LS24 | Precedence: seal failure with a cancelled run; cancelled run with tampered evidence; limited evidence with a cleanup failure                                                 | `5`; `4`; `7`                                                                                                                                             |

**Local review check (not in CI)**: evaluate capture 05's retained LP batch body
(`cpmm-active-window-05-security/exchanges/lp-batch.json`) offline with its own recorded inputs.
It must give `BELOW_THRESHOLD`, `burned` `0` and `FAIL`, and must not modify the sealed evidence.

## 11. Open questions

1. Should `CANCELLED:*` keep exit `6` even when the batch settled before the signal but `S` was not
   yet taken, or should `S` be taken first?
2. Should the sequence of run IDs be checked against existing directories by the tool, or left to
   the operator packet?

Nothing in this contract authorizes a request. Each screen run needs its own operator packet and
explicit approval, after the implementation has been reviewed.
