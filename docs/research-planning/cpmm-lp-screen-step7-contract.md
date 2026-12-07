# CPMM Bounded LP Screen (Step 7, Contract Revision 4, For Review)

**Status**: implemented offline as a local candidate for review
([`cpmm-lp-screen-step7-implementation-record.md`](cpmm-lp-screen-step7-implementation-record.md)).
Independent review accepted the shared `PaperRequestSession` deadline guard (§4.4, Appendix A). It
is implemented at `67f91e5`, and its exact blob is recorded in the paper-pilot runner pin. This
text was reconciled with the implementation (§0). Nothing is wired, requested, approved or
authorized. No live run, packet or approval exists. Accepted modules, limits, profiles, policies
and thresholds are unchanged. Every qualification and admission
flag stays `false`, and PAPER_SIMULATION remains the only mode. This contract serves screen 1 of
[`cpmm-target-selection-step7-proposal.md`](cpmm-target-selection-step7-proposal.md).

## 0. Revisions

**Implementation reconciliation** (after the review of the implementation; revision 4 rules are
unchanged except where listed):

| Topic                     | Text now                                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared-session guard      | Accepted by review and implemented at `67f91e5`. Pins refreshed in `09377b0`. Exact blob recorded in the runner pin (Appendix A)                    |
| Discovery timing          | The discovery entry must have completed at or before the batch dispatch (§6.2, `LEDGER:DISCOVERY_NOT_COMPLETE_BEFORE_BATCH`)                        |
| Unrebuildable discovery   | A redacted or withheld discovery body is classified as limited only after the outcome agrees with the ledger and the recorded derivation (§7.3)     |
| Declared requests         | `plan.json`'s `requests` must equal the canonical request plan for its path, target and acquisition (§7.1 step 2, `PLAN:REQUESTS`)                  |
| Dependency flag           | The verifier decides the `--acquisition-dir` usage rule (exit `1`) right after the plan step, before the ledger (§7.2)                              |
| Dispatch refused          | A request the session refuses for a reason other than the deadline is `NO_BATCH:DISPATCH_REFUSED:<code>` (§8.1)                                     |
| `notEvaluatedReason`      | A late `S` takes precedence over `EVALUATOR_REFUSED:<code>` (§5.2)                                                                                  |
| Run directory and dry run | A dry run also requires the existing root and never creates it. `--live` sets up configuration and signal handlers before the single `mkdir` (§6.1) |
| Recorded batch inputs     | `screen.json`'s `batchInputs` are those of a dispatched batch, otherwise `null` (§6.4)                                                              |
| Pins                      | Kept in `cpmm-lp-screen-components.ts`; `requestSession`, `poolAccountResponse` and `poolParser` are pinned as well (§6.4)                          |

**Revision 4** answers the review of revision 3 (`b17f389`):

| Topic                    | Decision                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overflow                 | `PARTIAL_OVERFLOW` requires **exactly** `16,384` original retained bytes and **more than** `16,384` observed bytes. A shorter prefix is an evidence contradiction (§6.3, §7.5). This matches the shared reader, which keeps filling the prefix to the cap before it reports overflow                                                          |
| Discovery classification | Discovery transport and HTTP classification come **before** the rebuild, in a fixed order: no status, then a non-`200` status, then an incomplete body, then the rebuild. A complete HTTP `500` discovery is `NO_BATCH:DISCOVERY_HTTP:500` even when its body would rebuild (§4.2, §7.3)                                                      |
| Deadline crossing        | A dispatch whose own timestamp reaches the deadline must not happen: `0` fetches and `0` ledger entries. The unmodified shared session does not guarantee this; an offline reproduction recorded a dispatch at exactly the deadline with `1` fetch. The narrow session change in Appendix A is proposed for review and **not applied** (§4.4) |
| Implementation           | Waits for the review of Appendix A. Nothing else in this contract needs a change outside the new script                                                                                                                                                                                                                                       |

**Revision 3** answered the review of revision 2 (`7731899`):

| Topic                               | Decision                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T0`                                | The session's actual open time, `openedAtMs` from `PaperRequestSession.getStatus()` after `open()`. The deadline is the session's own `deadlineMs`, `T0 + 25,000` (§4.4)                                                                                                                                                                                |
| Late `S`                            | A definitive `PASS` or `FAIL` needs `S < T0 + 25,000`. A later `S` is recorded and recomputed, but the result is `NOT_EVALUATED` (`SCREEN_INSTANT_AFTER_DEADLINE`) (§5.1)                                                                                                                                                                               |
| Cancellation                        | A cancellation recorded before `S` wins even if the batch has settled. `S` is then never taken (§5.1, §8.1); this resolves revision 2's open question 1                                                                                                                                                                                                 |
| Run IDs                             | The tool enforces the run-ID format and exclusive, non-recursive directory creation. Numbering in sequence is left to the operator packet (§6.1); this resolves revision 2's open question 2                                                                                                                                                            |
| Verification order                  | Discovery inputs are rebuilt before the exact batch request is checked (§7.1)                                                                                                                                                                                                                                                                           |
| Provider refusals vs contradictions | A faithfully recorded malformed or refusing provider response is a **provider refusal** (exit `3`, reproduced). Only recorded evidence that disagrees with itself, its ledger, its request rules or its recomputation is an **evidence contradiction** (exit `4`). Response content, including its JSON-RPC `id`, is never a binding check (§7.4, §7.6) |
| Byte accounting                     | Observed bytes, retained bytes, stored bytes and their digests are defined for `COMPLETE`, `PARTIAL_OVERFLOW` and `NOT_READ` (§6.3, §7.5)                                                                                                                                                                                                               |
| Unchanged                           | The `90%` threshold; the budget of one request (retained path) or two (discovery path)                                                                                                                                                                                                                                                                  |

**Revision 2** (`7731899`) made the retained-path acquisition an explicit, digest-matched
verification dependency. It rebuilt discovery-path batch inputs from the retained discovery
response and bound each exchange to the ledger before recomputation. It required a fully
reproduced `PASS` before activity screening, defined the deadline and screen instant, and
specified the ledgers, exchange files and exit-code precedence. It accepted the older acquisition
slot as a lower bound, kept candidate-mint authorities in the V4 capture and ranking offline, and
kept the output root and run IDs.

## 1. Purpose

The screen establishes, for one fixed candidate pool and before any V4 packet is drafted, whether
its LP passes the existing holder-burn requirement. It uses the same evidence and the same
evaluator as an active-window run, with the fewest requests, for one pool per run. A pass is
evidence for target selection only. It is not qualification and is not carried into a capture.
Only a capture's own check at its own `D` counts.

## 2. Reused, unchanged

| Need                     | Accepted source                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LP evaluation            | `evaluateRaydiumCpmmLpEvidence` (`RaydiumCpmmLpEvidence.ts`, Stage 4a): `CPMM_HOLDER_BURN_ONLY_V1`, `CPMM_LP_EVIDENCE_POLICY_V1` (`90/100`, `15,000 ms`, skew `0`, decimals `9`), pinned source `b3187ae`; locks are not counted (L2) |
| Batch form               | The Stage 4c `LP_BATCH`: `getMultipleAccounts([pool, vault0, vault1, lpMint])`, `commitment: "confirmed"`, `encoding: "base64"`, `minContextSlot`                                                                                     |
| Retained vault addresses | `verifyCpmmPoolAcquisitionForBinding` (`cpmm-pool-acquisition-evidence.ts`): integrity `VERIFIED`, computed `ACQUIRED_REPRODUCED`, original bytes for `POOL`, `VAULT0`, `VAULT1`, the context slot and the manifest SHA-256           |
| Discovery read           | The acquisition's `CPMM_POOL_VAULT_DISCOVERY` form, `getMultipleAccounts([pool])`, checked with `validateCpmmPoolAccountResponse` and parsed with `parseRaydiumCpmmAccount`                                                           |
| Transport and ledger     | `PaperRequestSession` (its `open()`, `getStatus()`, ledger entries and `PaperRequestExchangeEvidence` with `bodyState`, `body` and `observedBodyBytes`), lane `SOLANA_RPC`, owner `SECURITY`                                          |
| Credential handling      | `evidence-credential-sanitizer.ts`, with the Stage 4b rule for account data: each account's base64 data is decoded and scanned as well as the JSON body                                                                               |
| CLI and bundle shape     | `cpmm-pool-activity-check.ts`: inert `--help` and dry run; `--live` loads configuration only after argument, dependency and output checks; exclusive sealing; credential-free `--verify`                                              |

New files: `backend/src/scripts/cpmm-lp-screen.ts` and its test. No accepted module changes, except
the one shared-session guard proposed in Appendix A, which is not applied.

## 3. Inputs

- `--pool <address>`: a canonical base58 pool address. There is no pool discovery and no
  substitution.
- `--mint <address>`: the candidate mint, which must not be WSOL. Both the evaluator's target check
  and the pool-state adapter need it.
- Exactly one vault source:
  - `--acquisition-dir <dir>`: a sealed acquisition under `data/research/cpmm-acquisitions/`
    (**retained path**). It is verified for binding before configuration is loaded (§4.1).
  - Neither flag: the **discovery path** (§4.2).
- `--out-dir <dir>`: a new run directory directly inside `data/research/cpmm-lp-screens/` (§6.1).
- `--live`: selects the acquiring mode. It is not operator approval and does not record one.
- `--verify <dir> [--acquisition-dir <dir>]`: verifies a sealed screen offline, with no
  configuration or credentials (§7).

The operator never types the LP mint. It is the canonical PDA (`pool_lp_mint`, pool) of the CPMM
program. On the discovery path the tool also reads it from the pool state and requires the two to
be equal. The evaluator checks it again at the batch's slot.

## 4. Requests

### 4.1 Retained path: one request

Before configuration is loaded, `verifyCpmmPoolAcquisitionForBinding(--acquisition-dir)` must
return integrity `VERIFIED`, computed `ACQUIRED_REPRODUCED` and a non-null context whose target
equals `--pool` and `--mint`. Otherwise the run is refused with `0` requests and no out-dir. The
plan records:

- the acquisition's path relative to `data/research`;
- its manifest SHA-256;
- its context slot `A`;
- its `VAULT0` and `VAULT1` addresses.

| #   | Purpose                | Request                                                                     |
| --- | ---------------------- | --------------------------------------------------------------------------- |
| 1   | `CPMM_LP_SCREEN_BATCH` | `getMultipleAccounts([pool, VAULT0, VAULT1, lpMint])`, `minContextSlot = A` |

**Lower bound**: the acquisition slot `A` is accepted as the `minContextSlot` floor even when it is
days old. It only rejects a response older than the evidence that supplied the addresses.
Freshness comes from the screen instant (§5.1).

### 4.2 Discovery path: two requests

| #   | Purpose                    | Request                                                                                                    |
| --- | -------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | `CPMM_LP_SCREEN_DISCOVERY` | `getMultipleAccounts([pool])`, `confirmed`, `base64`, no `minContextSlot`                                  |
| 2   | `CPMM_LP_SCREEN_BATCH`     | `getMultipleAccounts([pool, token0Vault, token1Vault, lpMint])`, `minContextSlot` = discovery context slot |

The batch inputs come only from the discovery response. Both `--live` and `--verify` derive them
with one function, `reconstructBatchInputs(discoveryBytes, sentJsonRpcId, pool, mint)`, applied to
the retained bytes exactly as received. It succeeds only when all of these hold:

- the response passes `validateCpmmPoolAccountResponse`;
- it passes `parseRaydiumCpmmAccount` (owner the CPMM program, `637` bytes);
- its `lpMint` equals the PDA;
- its two mints are the candidate and WSOL.

On success it returns `token0Vault`, `token1Vault`, `lpMint` and the context slot. On failure it
returns one deterministic code, the run stops before request 2 with `DISCOVERY_REFUSED:<code>`,
and no batch is sent.

**Transport and HTTP classification come first.** The settled discovery entry is classified in this
order, and the first rule that applies ends the run before request 2 with `0` batch requests. The
rebuild is reached only when none applies:

| Order | Condition on the discovery entry                                                                          | Outcome                                                          |
| ----- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1     | `httpStatus` `null` (no response headers: network error, timeout, abort)                                  | `NO_BATCH:DISCOVERY_TRANSPORT:<error>`                           |
| 2     | `httpStatus` not `200` (including `429` and a complete `500`)                                             | `NO_BATCH:DISCOVERY_HTTP:<status>`                               |
| 3     | `200` but `bodyComplete` `false` or `error` non-null (overflow, declared size, a timeout during the body) | `NO_BATCH:DISCOVERY_BODY_INCOMPLETE:<error>`                     |
| 4     | `200`, complete, no error                                                                                 | `reconstructBatchInputs` (success or `DISCOVERY_REFUSED:<code>`) |

A body that arrived with a non-`200` status is retained as evidence but is never parsed or
rebuilt, so a provider error page cannot supply batch inputs.

### 4.3 Limits

| Limit                                                   | Value                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| HTTP requests                                           | `1` (retained) or `2` (discovery), never more                      |
| Lanes                                                   | `SOLANA_RPC` only; `RUGCHECK`, `SOLANA_TRACKER`, `DEXSCREENER` `0` |
| `getTransaction`, `getSignaturesForAddress`, WebSockets | `0`                                                                |
| Retries, redirects, pagination, follow-ups              | `0`                                                                |
| Per-request timeout                                     | `10,000 ms`                                                        |
| Pacing, discovery path                                  | Batch dispatch at least `2,500 ms` after discovery dispatch        |
| Session lifetime                                        | `25,000 ms` from `open()` (§4.4)                                   |
| Response cap (`maxResponseBytes`)                       | `16,384` decoded bytes per response                                |

The activity page (screen 2) is not part of this tool. It is a separate request through
`cpmm-pool-activity-check.ts`, with its own approval.

### 4.4 Deadline anchor

The tool opens the request session once, after all of these:

- argument checks;
- the retained-path dependency check;
- run-directory creation (§6.1);
- configuration loading.

The session is opened before any dispatch, with `lifetimeMs = 25,000`. `T0` is the session's
recorded `openedAtMs` and the deadline is its recorded `deadlineMs`. The tool reads both from
`getStatus()` immediately after `open()` and copies them into `screen.json`. It never takes a
separate clock reading for them. The verifier requires `deadlineMs = T0 + 25,000`. The deadline
works as follows:

- The session's own lifetime stop enforces it, and pacing waits count toward it.
- A request whose dispatch would happen at or after the deadline is not dispatched
  (`NO_BATCH:DEADLINE_BEFORE_DISPATCH` for the batch). It leaves **no fetch, no ledger entry and
  no exchange**. This includes the case where the clock is still before the deadline at the
  session's final admission check but reaches it when the dispatch timestamp is read.
- **The shared session does not yet guarantee that case.** In `PaperRequestSession.dispatch` the
  final admission check (`refusalOf`) and the dispatch timestamp (`now`) are separate clock
  reads, and nothing rechecks `now` against the deadline. An offline reproduction against the
  unmodified session, with an injected clock reading `deadline - 1` at the final check and
  `deadline` at the timestamp, gave `dispatched: true`, `1` fetch and a ledger entry with
  `dispatchedAtMs = deadlineMs`. The script cannot close this from outside, because no hook runs
  after the timestamp is read. Appendix A proposes a narrow session change; implementation waits
  for its review.
- A request in flight at the deadline is aborted by the session. It settles with the session's
  error, `bodyComplete` `false` and an incomplete body (`NOT_READ` or `PARTIAL_OVERFLOW`).
- Every recorded `dispatchedAtMs` satisfies `T0 <= dispatchedAtMs < T0 + 25,000`.

## 5. Evaluation

### 5.1 Screen instant, deadline and cancellation

The screen instant `S` is one reading of the injected clock. It is taken after the session reports
the batch entry settled (completed, failed or aborted) and before evaluation, and it is recorded in
`screen.json`. It is the evaluator's `decisionTimeMs` and is never replaced by `completedAtMs` or
any other recorded time.

The step that takes `S` first checks whether a cancellation was recorded. The signal handler sets
`cancelRequestedAtMs`, and both run on the same event loop. If a cancellation was recorded, `S` is
**not** taken, the outcome is `CANCELLED:<phase>`, and no evaluation happens, even if the batch
settled with a complete body. A signal after `S` does not change the outcome.

The evaluator then applies its own rules at `S`:

- completion at or before `S` (`COMPLETED_AFTER_DECISION`);
- dispatch age `S - dispatchedAtMs <= 15,000 ms` (`STALE_RETRIEVAL_EVIDENCE`);
- no clock skew (`FUTURE_DATED_EVIDENCE`).

**A definitive result also needs `S < T0 + 25,000`.** When `S` is at or after the deadline, the
evaluation is still run and its result recorded and recomputed, but `screenResult` is
`NOT_EVALUATED` with reason `SCREEN_INSTANT_AFTER_DEADLINE`, and the run exits `3`. A process stall
after completion can therefore refuse a screen; it can never pass one.

### 5.2 Inputs and result

The evaluator receives:

- `PAPER_SIMULATION`;
- the target `{ poolAddress, candidateMint }`;
- `decisionTimeMs = S`;
- the floor that was sent (§4);
- the batch's `jsonRpcId`, `dispatchedAtMs`, `completedAtMs`, `httpStatus` and `bodyComplete`;
- the response parsed from the retained bytes. When the bytes do not parse, the evaluator gets the
  unparsed value and refuses it with its own code (`RESPONSE_NOT_JSON` and the like).

The recorded `screen` section keeps the evaluator's `status`, `code`, `binding`, `facts` and
`provenance` unchanged, and adds:

| Field                    | Rule                                                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screenResult`           | `PASS` for `QUALIFIED` and `FAIL` for `BELOW_THRESHOLD`, both only with `S < T0 + 25,000`. Otherwise `NOT_EVALUATED`, for any `REFUSED` code, a late `S` or no batch |
| `notEvaluatedReason`     | `null`, `EVALUATOR_REFUSED:<code>`, `SCREEN_INSTANT_AFTER_DEADLINE`, or the outcome (§8.1). A late `S` takes precedence over `EVALUATOR_REFUSED:<code>`              |
| `burnedShare`            | `{ burned, issued }` as decimal strings from `facts`, or `null`                                                                                                      |
| `burnedShareBasisPoints` | `floor(10,000 * burned / issued)`, exact bigint, or `null`; for display only                                                                                         |
| `marginBasisPoints`      | `burnedShareBasisPoints - 9,000` for `PASS`, otherwise `null`                                                                                                        |

Pass and fail come only from the evaluator's exact comparison `100 * burned >= 90 * issued`. The
`90%` threshold is unchanged.

### 5.3 Gate to screen 2 and ranking

A candidate goes on to activity screening only with a **fully reproduced `PASS`**:

- `--verify` exits `0`;
- recomputation is `REPRODUCED`;
- the recorded and recomputed `screenResult` are both `PASS`.

**Ranking stays offline.** It is a review step over fully reproduced `PASS` bundles only, with no
request and no CLI mode. Bundles are ordered by the exact fraction `burned / issued`, compared by
cross-multiplication, highest first. Ties go to the earlier `S`. Ranking orders candidates and
never changes a result.

**Candidate-mint authorities stay in the V4 capture.** The screen does not read the candidate mint
account.

## 6. Evidence bundle

### 6.1 Run IDs and the run directory

`runId` must match `^cpmm-lp-screen-[0-9]{2}$`; the tool refuses any other value (exit `1`).
`--out-dir` must resolve to `data/research/cpmm-lp-screens/<runId>`, directly inside the root. The
tool creates the run directory with one exclusive, non-recursive `mkdir` and enforces the following:

- the root must already exist and be a real directory, not a symlink, as must each of its
  ancestors;
- an existing run directory, or any entry already at that path, refuses the run (exit `1`);
- files are created inside the run directory with exclusive create only.

A dry run checks the run ID, the path and the existing root in the same way, and never creates
the root or the run directory. `--live` loads configuration and installs its signal handlers before
the single `mkdir`, so a configuration failure leaves nothing behind.

**Numbering in sequence is left to the operator packet.** The tool checks only the format and that
the directory does not exist. It does not scan for the next number.

### 6.2 Ledger (`ledger.json`)

The session ledger, in `seq` order. Allowed ledgers by `purpose`:

| Path      | Allowed ledgers                                                                           |
| --------- | ----------------------------------------------------------------------------------------- |
| Retained  | `[]` or `[CPMM_LP_SCREEN_BATCH]`                                                          |
| Discovery | `[]`, `[CPMM_LP_SCREEN_DISCOVERY]`, or `[CPMM_LP_SCREEN_DISCOVERY, CPMM_LP_SCREEN_BATCH]` |

Each entry must satisfy all of these:

- `seq` is `1..n` without gaps.
- `lane` is `SOLANA_RPC`, `owner` is `SECURITY`, and `requestedIdentity` equals `--pool`.
- `jsonRpcId` is a positive safe integer, distinct and increasing. It is the id the tool sent.
- `T0 <= dispatchedAtMs < T0 + 25,000`.
- `completedAtMs` is either `null` (with `bodyComplete` `false` and a non-null `error`) or
  `>= dispatchedAtMs`.
- `httpStatus` is an integer in `100..599` or `null`.
- `bodyComplete` is a boolean, and `error` is `null` or a session code.

On the discovery path the batch also needs all of these:

- it was dispatched at least `2,500 ms` after the discovery dispatch;
- the discovery entry has a `completedAtMs` that is at or before the batch's `dispatchedAtMs`.
  Otherwise the ledger fails with `LEDGER:DISCOVERY_NOT_COMPLETE_BEFORE_BATCH` (exit `4`);
- the discovery entry settled `COMPLETE` with `httpStatus` `200` and `error` `null`, and the
  rebuild succeeded.

No other lane, owner or purpose may appear.

### 6.3 Exchange files and byte accounting

There is one exchange file per ledger entry and none otherwise: `exchanges/discovery.json` and
`exchanges/lp-batch.json`. A missing, extra or unmatched file is an integrity failure. Each file
holds:

| Field                                                                    | Content                                                                                                        |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `seq`, `purpose`, `jsonRpcId`                                            | Copied from the ledger entry                                                                                   |
| `httpStatus`, `bodyComplete`, `error`, `completedAtMs`                   | Copied from the ledger entry                                                                                   |
| `request.body`, `request.sha256`                                         | The exact JSON-RPC body sent, and its SHA-256                                                                  |
| `response.bodyState`                                                     | The session's `COMPLETE`, `PARTIAL_OVERFLOW` or `NOT_READ`                                                     |
| `response.maxResponseBytes`                                              | `16,384`                                                                                                       |
| `response.observedBytes`                                                 | The session's `observedBodyBytes`: decoded bytes seen while reading, or `null`                                 |
| `response.retainedBytes`, `response.retainedSha256`                      | Length and SHA-256 of the bytes the session retained (`body`), exactly as received                             |
| `response.state`                                                         | `ORIGINAL`, `REDACTED`, `WITHHELD` or `NOT_CAPTURED`                                                           |
| `response.storedBase64`, `response.storedBytes`, `response.storedSha256` | The stored bytes (base64, so malformed or non-UTF-8 provider bytes are kept exactly), their length and SHA-256 |

The required values for each body state:

| `bodyState`        | Ledger `bodyComplete` | `observedBytes`                 | `retainedBytes`, `retainedSha256`                                            | Allowed `state` and stored bytes                                                                                                    |
| ------------------ | --------------------- | ------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `COMPLETE`         | `true`                | `= retainedBytes`, `<= 16,384`  | `0..16,384`, digest of the whole body                                        | `ORIGINAL`: stored = retained (`storedSha256 = retainedSha256`). `REDACTED`: sanitized bytes, own digest. `WITHHELD`: stored `null` |
| `PARTIAL_OVERFLOW` | `false`               | `> 16,384`                      | **exactly `16,384`**, digest of the retained prefix only (never of the body) | As for `COMPLETE`, applied to the prefix; for `ORIGINAL` the stored prefix is exactly `16,384` bytes                                |
| `NOT_READ`         | `false`               | `null` or `>= 0`, informational | `0` and `null`                                                               | `NOT_CAPTURED`, stored `null`                                                                                                       |

No URL, header or credential is recorded. The sanitizer runs on the retained bytes before storage,
including decoded account data.

`retainedBytes` and `retainedSha256` always describe the **original** bytes the session retained,
before sanitizing. For an overflow they are the shared reader's prefix, which is filled to the cap
before overflow is reported: with a `16,384`-byte cap the session retains exactly `16,384` bytes
and observes at least `16,385` (offline reproduction: `16,385` and `40,000` observed, `16,384`
retained in both).

### 6.4 Other files

| File                     | Content                                                                                                                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plan.json`              | Run ID, inputs, path (`RETAINED` or `DISCOVERY`), the acquisition dependency (retained: relative path, manifest SHA-256, slot `A`, vault addresses), the declared `requests` (the canonical request plan), limits, component pins, plan digest                     |
| `screen.json`            | Outcome (§8.1); `T0`, `deadlineMs`, `cancelRequestedAtMs` (or `null`), `S` (or `null`) and the seal start time; the discovery derivation; `batchInputs` (a dispatched batch's inputs, otherwise `null`); the `screen` section (§5.2); flags and non-certifications |
| `evidence-manifest.json` | Kind `CPMM_LP_SCREEN_MANIFEST`, version `1`, the SHA-256 and size of every other file                                                                                                                                                                              |

Component pins (in `cpmm-lp-screen-components.ts`, so pinning the screen does not change the
pinned file): `lpEvidence`, `poolStateAdapter`, `mintParser`, `acquisitionEvidence`, `sanitizer`,
`requestSession`, `poolAccountResponse`, `poolParser` and the screen itself.

## 7. Verification (`--verify`, credential-free)

### 7.1 Order

The verifier runs these steps in order, and the first failure decides the result:

1. Integrity: manifest, sizes, digests and the file set (§6.3, §6.4).
2. Plan: shape, digest and run-ID format, and the declared `requests` equal the canonical
   request plan for the plan's path, target, LP mint and acquisition (`PLAN:REQUESTS`). The
   dependency flag (§7.2, exit `1`) is decided here, as soon as the path is known.
3. Ledger validity (§6.2) and `deadlineMs = T0 + 25,000`.
4. Byte accounting for every exchange (§7.5).
5. Batch inputs:
   - retained path: the explicit acquisition dependency (§7.2);
   - discovery path: bind the discovery exchange's request (§7.4), then **rebuild the inputs
     from its retained response** (§7.3).
6. Batch binding (§7.4), including the **exact batch request** against the inputs from step 5.
7. Recomputation (§7.6).

### 7.2 Retained path: explicit acquisition dependency

`--verify <dir> --acquisition-dir <acq>` is required when the plan's path is `RETAINED`.

- Without `--acquisition-dir` the verifier exits `1` with `ACQUISITION_DEPENDENCY_REQUIRED`. It
  never locates the acquisition from the plan. This usage rule is decided right after the plan
  step (§7.1), before the ledger.
- It calls `verifyCpmmPoolAcquisitionForBinding(acq)` and requires integrity `VERIFIED`, computed
  `ACQUIRED_REPRODUCED` and a non-null context. Otherwise it exits `4` with
  `ACQUISITION_NOT_VERIFIED`.
- The returned `manifestSha256` must equal the plan's. Otherwise it exits `4` with
  `ACQUISITION_DIGEST_MISMATCH`.
- The acquisition's target, slot `A`, `VAULT0` and `VAULT1` must equal the plan's. Otherwise it
  exits `4` with `ACQUISITION_BINDING_MISMATCH`.
- The batch inputs are `[pool, VAULT0, VAULT1, PDA(pool)]` with `minContextSlot = A`.

For a `DISCOVERY` plan, `--acquisition-dir` is refused with exit `1`.

### 7.3 Discovery path: inputs rebuilt first

The discovery exchange's request must first pass §7.4, so that the request sent and its id are
known. The verifier then applies `reconstructBatchInputs` to the retained response bytes, with the
ledger's `jsonRpcId`, `--pool` and `--mint`:

| Discovery state                                                                                              | Rebuild result | Recorded outcome must be                                                                                                                                                                                                                                                                                                                                                                                                     | Otherwise                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMPLETE`, `ORIGINAL`                                                                                       | Inputs         | A batch, or `NO_BATCH:DEADLINE_BEFORE_DISPATCH`, or `CANCELLED:*`                                                                                                                                                                                                                                                                                                                                                            | `4` (`DISCOVERY_OUTCOME_CONTRADICTED`)                                                                                                              |
| `COMPLETE`, `ORIGINAL`                                                                                       | Refusal code   | `DISCOVERY_REFUSED:<same code>` with no batch: a provider refusal                                                                                                                                                                                                                                                                                                                                                            | `4` (`DISCOVERY_OUTCOME_CONTRADICTED` or `BATCH_WITHOUT_VALID_DISCOVERY`)                                                                           |
| `COMPLETE`, `REDACTED` or `WITHHELD`                                                                         | Not possible   | With a batch entry: `EVALUATED`, `CANCELLED:DURING_BATCH` or `CANCELLED:AFTER_BATCH_SETTLED`. Without: `NO_BATCH:DEADLINE_BEFORE_DISPATCH`, `NO_BATCH:DISPATCH_REFUSED:<code>`, `DISCOVERY_REFUSED:<code>`, `CANCELLED:DURING_DISCOVERY` or `CANCELLED:BETWEEN_REQUESTS`. The recorded derivation must be unclassified, with a refusal code equal to the outcome's, and with inputs for a batch or a pre-dispatch `NO_BATCH` | `4` (`DISCOVERY_OUTCOME_CONTRADICTED`, `BATCH_WITHOUT_VALID_DISCOVERY` or `MISMATCH:DISCOVERY`); only a consistent bundle is `2` (evidence limited) |
| Classified by §4.2 rules 1 to 3 (no status, non-`200`, incomplete or erroring body), whatever the body holds | Not applied    | `NO_BATCH:DISCOVERY_<rule>:<detail>` exactly as §4.2 gives it (or `CANCELLED:*`), with no batch entry: a provider refusal or transport failure                                                                                                                                                                                                                                                                               | `4` (`DISCOVERY_OUTCOME_CONTRADICTED`)                                                                                                              |

The verifier applies the §4.2 classification to the bound ledger entry **before** looking at the
body, exactly as the live run did; only rule 4 reaches the rebuild. Only after this step is the
batch request checked, against the rebuilt inputs.

When the body is `REDACTED` or `WITHHELD`, the verifier cannot rebuild, so a recorded successful
rebuild (`rebuild.ok = true`) must still carry exactly the four inputs, well formed: `vault0` and
`vault1` canonical base58 addresses, `lpMint` equal to the plan's (itself `PDA(pool_lp_mint, pool)`)
and `contextSlot` a positive safe integer. Anything else is exit `4`
(`DISCOVERY_REBUILD_INPUTS_INVALID:<INPUTS|VAULT0|VAULT1|LP_MINT|CONTEXT_SLOT>`); a well-formed
bundle stays `2` and never admits activity screening.

When such a bundle also has a batch entry, the batch was built from those recorded inputs. The
recorded `batchInputs` must equal `{ requestedAddresses: [pool, vault0, vault1, lpMint],
minContextSlot: contextSlot }` exactly (`DISCOVERY_REBUILD_INPUTS_MISMATCH:BATCH_INPUTS`, exit `4`),
and the batch request must be exactly `lpScreenBatchRequestBody` for those inputs with the ledger's
`jsonRpcId` (`EXCHANGE_BINDING_FAILED:<seq>:REQUEST`, exit `4`). The recorded inputs serve these
consistency checks only: evaluation still requires inputs rebuilt independently from the original
discovery bytes, so a consistent evaluated bundle stays `2` (`BATCH_INPUTS_NOT_REBUILT`) and a
consistent cancelled bundle keeps its `CANCELLED:*` outcome (exit `6`).

Conversely, with no batch entry in the ledger, `screen.json`'s `batchInputs` must be explicitly
`null` (a missing key is refused too), whether or not the discovery could be rebuilt, was classified
or was sent at all: anything else is `MISMATCH:BATCH_INPUTS` (exit `4`).

### 7.4 Request binding (evidence contradictions only)

For each exchange and its ledger entry, all of the following must hold:

1. `seq`, `purpose`, `jsonRpcId`, `httpStatus`, `bodyComplete`, `error` and `completedAtMs` equal
   the ledger entry.
2. `request.sha256` is the SHA-256 of `request.body`.
3. `request.body` is byte-equal to the canonical builder's output for the expected inputs, with
   the entry's `jsonRpcId` and floor. For discovery the expected input is `[pool]`; for the batch
   it is the inputs from §7.2 or §7.3.

A failure here is `EXCHANGE_BINDING_FAILED:<seq>:<check>`, exit `4`. **The response's content is
not a binding check.** Its JSON-RPC `id`, `jsonrpc` version, error object, result shape and
account data are provider output. They are judged only by the rebuild (§7.3) or the evaluator
(§7.6), where a faithful malformed response becomes a provider refusal.

### 7.5 Byte accounting checks

For each exchange, by `bodyState` (§6.3):

- `COMPLETE`: `observedBytes = retainedBytes <= 16,384`. For `ORIGINAL`, decoding
  `storedBase64` gives exactly `retainedBytes` bytes, and its SHA-256 equals `retainedSha256`
  and `storedSha256`. For `REDACTED`, the stored bytes match `storedBytes` and `storedSha256`; the
  original digest cannot be checked offline (evidence limited).
- `PARTIAL_OVERFLOW`: `retainedBytes = 16,384` exactly and `observedBytes > 16,384`. For
  `ORIGINAL`, decoding `storedBase64` gives exactly `16,384` bytes whose SHA-256 equals
  `retainedSha256` and `storedSha256`. A shorter prefix (`BYTE_ACCOUNTING_FAILED:<seq>:OVERFLOW_PREFIX_LENGTH`)
  is a contradiction even when every digest matches it. A prefix is never treated as a body.
- `NOT_READ`: `retainedBytes = 0`, `retainedSha256`, `storedBase64` and `storedSha256` are all
  `null`, and the state is `NOT_CAPTURED`.

Any other combination is `BYTE_ACCOUNTING_FAILED:<seq>:<check>`, exit `4`.

### 7.6 Recomputation and the two failure classes

The verifier checks `T0 <= dispatchedAtMs <= S <= sealStartMs` and `completedAtMs <= S` when
`completedAtMs` is not `null`. A cancelled run must have `S` `null` and
`cancelRequestedAtMs <= sealStartMs`. The verifier then re-runs the evaluator on the bound batch
with the recorded `S`, the floor, the ledger's timing and status, and the retained bytes as parsed
in §5.2. It applies the late-`S` rule and compares the whole `screen` section, giving `REPRODUCED`
or `MISMATCH`.

| Class                      | Examples                                                                                                                                                                                                                                                                                                                                          | Exit                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **Provider refusal**       | Faithfully recorded, bound and accounted responses that refuse or are malformed: non-JSON or non-UTF-8 bytes, a JSON-RPC error, a mismatched response `id`, a wrong account set, a missing or wrongly owned account, a context slot below the floor, HTTP `429` or `5xx`, overflow, a timeout. They reproduce as `REFUSED` or `DISCOVERY_REFUSED` | `3` (reproduced, no screen result) |
| **Evidence contradiction** | Integrity, plan, ledger, dependency, request-binding or byte-accounting failures; a discovery outcome the rebuild does not reproduce; a batch without a valid discovery; times out of order; any recomputation `MISMATCH`                                                                                                                         | `4`                                |

A provider refusal is never reported as a contradiction, and a contradiction is never softened
into a refusal.

## 8. Outcomes and exit codes

### 8.1 Recorded outcomes

| Outcome                    | When                                                                                                                                                                                                                                                                                        | Ledger and exchanges                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `EVALUATED`                | A batch was dispatched and settled, no cancellation was recorded before `S`, `S` was taken and the evaluator ran                                                                                                                                                                            | Full ledger for the path; one file per entry                    |
| `DISCOVERY_REFUSED:<code>` | Discovery settled `COMPLETE`, `200`, but the rebuild refused                                                                                                                                                                                                                                | `[DISCOVERY]`; `discovery.json`                                 |
| `NO_BATCH:<reason>`        | No batch was sent: `DEADLINE_BEFORE_DISPATCH`, `DISPATCH_REFUSED:<session code>` (the session refused the request for a reason other than the deadline), or the first §4.2 rule that applied: `DISCOVERY_TRANSPORT:<error>`, `DISCOVERY_HTTP:<status>`, `DISCOVERY_BODY_INCOMPLETE:<error>` | `[]` or `[DISCOVERY]`; matching files                           |
| `CANCELLED:<phase>`        | A cancellation was recorded before `S`: `BEFORE_DISPATCH`, `DURING_DISCOVERY`, `BETWEEN_REQUESTS`, `DURING_BATCH` or `AFTER_BATCH_SETTLED`                                                                                                                                                  | Whatever was dispatched, settled by the session; matching files |

Once the run directory exists, every outcome is sealed and then verified, including partial and
cancelled runs.

### 8.2 Exit codes

| Code | Meaning                                                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------- |
| `0`  | A definitive `PASS` or `FAIL` (`S` before the deadline), recorded and reproduced                                           |
| `1`  | Invalid arguments, run-ID format, an existing run directory, or a missing or misplaced dependency flag                     |
| `2`  | Evidence limited: recorded but not recomputable (redacted or withheld bodies)                                              |
| `3`  | No screen result: a provider refusal, `NO_BATCH`, `DISCOVERY_REFUSED`, an evaluator refusal, or a late `S`, all reproduced |
| `4`  | Evidence contradiction (§7.6)                                                                                              |
| `5`  | Seal failed                                                                                                                |
| `6`  | Cancelled before `S`                                                                                                       |
| `7`  | Signal cleanup failed                                                                                                      |

**`--live` precedence**: the first rule that applies decides the exit code.

1. `1` (before any request).
2. `5` if sealing failed.
3. `4` for an evidence contradiction in the post-seal verification.
4. `6` for `CANCELLED:*`.
5. `2` if evidence is limited.
6. `3` for no screen result.
7. `0`.

After that, a signal-cleanup failure turns `0`, `2` or `3` into `7` and never overrides `4` to `6`.

**`--verify` precedence**: `1`, then `4`, then `6`, then `2`, then `3`, then `0`.

Limited evidence ranks above "no screen result" because a redacted body cannot show whether a
refusal is faithful. A cleanly verified partial or cancelled run exits `3` or `6`, never `0`.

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

- One provider context slot, not an atomic or cluster-tip read.
- A deposit after `S` lowers the share.
- The evaluator's unresolved uncertainties carry over unchanged: bytecode correspondence to
  `b3187ae`, locks not counted, SPL Token only.

## 10. Acceptance cases (offline, synthetic credentials, injected or blocked fetch, injected clock and timers)

| ID   | Case                                                                                                                                                                                                                                                      | Expected                                                                                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LS01 | Import, `--help`, dry run on both paths                                                                                                                                                                                                                   | Nothing loaded, opened, sent or written; dry run prints the plan digest                                                                                                                                                                                                                          |
| LS02 | Retained path, synthetic acquisition, share `>= 90%`                                                                                                                                                                                                      | Exactly `1` request with `minContextSlot = A`; `PASS`; `--verify --acquisition-dir` exit `0`, `REPRODUCED`                                                                                                                                                                                       |
| LS03 | Retained path, acquisition slot `A` days older than the batch slot                                                                                                                                                                                        | Accepted as the floor; result decided at `S`                                                                                                                                                                                                                                                     |
| LS04 | Retained bundle verified without `--acquisition-dir`; discovery bundle verified with it                                                                                                                                                                   | Exit `1`                                                                                                                                                                                                                                                                                         |
| LS05 | Retained bundle verified with another valid acquisition, or one re-sealed after a byte change                                                                                                                                                             | `ACQUISITION_DIGEST_MISMATCH`, exit `4`                                                                                                                                                                                                                                                          |
| LS06 | Same digest, but the plan's slot or a vault edited and resealed                                                                                                                                                                                           | `ACQUISITION_BINDING_MISMATCH`, exit `4`                                                                                                                                                                                                                                                         |
| LS07 | Retained run with an acquisition for another pool or mint, or one failing integrity                                                                                                                                                                       | Refused before configuration loads; `0` requests; no run directory                                                                                                                                                                                                                               |
| LS08 | Discovery path, normal                                                                                                                                                                                                                                    | `2` requests, batch `>= 2,500 ms` after discovery; batch body byte-equal to the rebuild                                                                                                                                                                                                          |
| LS09 | Discovery bundle whose batch request names other vaults, LP mint or floor, resealed                                                                                                                                                                       | Rebuild runs first, then `EXCHANGE_BINDING_FAILED:2:REQUEST`, exit `4`                                                                                                                                                                                                                           |
| LS10 | Discovery bundle whose stored discovery response is edited so the rebuild yields other vaults, with the batch left unchanged, resealed                                                                                                                    | Rebuild yields the edited inputs; batch request then fails binding, exit `4`, never a refusal                                                                                                                                                                                                    |
| LS11 | Discovery with a non-PDA `lpMint`, wrong mints, wrong owner or length                                                                                                                                                                                     | `DISCOVERY_REFUSED:<code>`, no batch; verify reproduces the code, exit `3`                                                                                                                                                                                                                       |
| LS12 | Discovery response echoes the synthetic credential                                                                                                                                                                                                        | Batch built from the bytes as received; stored discovery `REDACTED` or `WITHHELD`; verify exit `2`; no fragment written                                                                                                                                                                          |
| LS13 | Bundle with a batch but a discovery response the rebuild refuses                                                                                                                                                                                          | `BATCH_WITHOUT_VALID_DISCOVERY`, exit `4`                                                                                                                                                                                                                                                        |
| LS14 | **Faithful malformed batch responses**: non-JSON; non-UTF-8 bytes; JSON-RPC error; response `id` not the sent id; three accounts; a `null` account; wrong owner; slot below the floor; HTTP `429`; HTTP `500` with an HTML body                           | Stored exactly (`storedBase64`); bound; evaluator refusal (`RESPONSE_NOT_JSON`, `JSON_RPC_ERROR`, `JSON_RPC_ID_MISMATCH`, `ACCOUNT_SET_INVALID`, `ACCOUNT_NOT_FOUND:*`, `CONTEXT_SLOT_BELOW_MINIMUM`, `REQUEST_NOT_OK` and so on); `--live` and `--verify` exit `3`, `REPRODUCED`; **never `4`** |
| LS15 | Faithful malformed discovery responses: non-JSON; JSON-RPC error; `null` account                                                                                                                                                                          | `DISCOVERY_REFUSED:<code>`, no batch, exit `3`; never `4`                                                                                                                                                                                                                                        |
| LS16 | The same malformed responses with a stored byte changed and the manifest resealed; or a recorded refusal code edited                                                                                                                                      | Byte accounting failure or recomputation `MISMATCH`, exit `4`                                                                                                                                                                                                                                    |
| LS17 | Exchange `jsonRpcId`, status, `bodyComplete` or `completedAtMs` differs from the ledger; request body edited with a matching digest                                                                                                                       | `EXCHANGE_BINDING_FAILED:<seq>:<check>`, exit `4`, before recomputation                                                                                                                                                                                                                          |
| LS18 | **Genuine overflow**: batch bodies of `16,385` and `40,000` bytes from the fake transport through the real session                                                                                                                                        | `PARTIAL_OVERFLOW`; `retainedBytes` exactly `16,384`; `observedBytes` `16,385` and `40,000`; `retainedSha256` is the prefix digest; `RESPONSE_INCOMPLETE`; `--live` and `--verify` exit `3`, `REPRODUCED`                                                                                        |
| LS19 | **Short prefix**: a genuine overflow bundle whose stored prefix is cut to `16,383` bytes with `retainedBytes`, both digests and the manifest updated to match; also `observedBytes` set to `16,384`, and `bodyState` changed to `COMPLETE`, each resealed | `BYTE_ACCOUNTING_FAILED` (`OVERFLOW_PREFIX_LENGTH` for the cut prefix), `--verify` exit `4`, before recomputation                                                                                                                                                                                |
| LS20 | Exactly `16,384` bytes                                                                                                                                                                                                                                    | `COMPLETE`, `observedBytes = retainedBytes = 16,384`, evaluated                                                                                                                                                                                                                                  |
| LS21 | `NOT_READ` from a timeout and from an abort at the deadline; and a tampered `NOT_READ` exchange carrying stored bytes or a non-zero `retainedBytes`                                                                                                       | `NOT_CAPTURED`, `retainedBytes` `0`, digests `null`, exit `3`; tampered: exit `4`                                                                                                                                                                                                                |
| LS22 | Ledger with a gap in `seq`, a third entry, another lane, owner or purpose, out-of-order purposes, or a dispatch before `T0`; `deadlineMs` not `T0 + 25,000`                                                                                               | Exit `4`                                                                                                                                                                                                                                                                                         |
| LS23 | `T0` equals the session's `openedAtMs`: a fake session whose `open()` time differs from a clock reading taken just before it                                                                                                                              | Recorded `T0` and `deadlineMs` are the session's values                                                                                                                                                                                                                                          |
| LS24 | **Late `S`**: batch completes at `T0 + 24,990`, `S` at `T0 + 25,000`; and at `T0 + 26,000` with dispatch age still `<= 15,000`                                                                                                                            | Evaluator result recorded; `screenResult` `NOT_EVALUATED`, `SCREEN_INSTANT_AFTER_DEADLINE`; exit `3`; verify `REPRODUCED`, exit `3`                                                                                                                                                              |
| LS25 | Late `S` with a `QUALIFIED` evaluation, edited to `PASS` and resealed                                                                                                                                                                                     | Recomputation `MISMATCH`, exit `4`                                                                                                                                                                                                                                                               |
| LS26 | `S` just before the deadline (`T0 + 24,999`)                                                                                                                                                                                                              | Definitive `PASS` or `FAIL`, exit `0`                                                                                                                                                                                                                                                            |
| LS27 | Clock stalls `5,001 ms` between a `10,000 ms` completion and `S` (before the deadline)                                                                                                                                                                    | `STALE_RETRIEVAL_EVIDENCE`, `NOT_EVALUATED`, exit `3`; `S` never replaced by `completedAtMs`                                                                                                                                                                                                     |
| LS28 | **Cancellation after the batch settled, before `S`**                                                                                                                                                                                                      | `CANCELLED:AFTER_BATCH_SETTLED`; `S` `null`; no evaluation; sealed; `--live` and `--verify` exit `6`                                                                                                                                                                                             |
| LS29 | Signals before dispatch, during discovery, between requests and during the batch; and after `S`                                                                                                                                                           | `CANCELLED:<phase>`, exit `6`; after `S` the outcome stands; a cleanup failure turns `0`, `2` or `3` into `7` only                                                                                                                                                                               |
| LS30 | Run IDs: `cpmm-lp-screen-7`, `cpmm-lp-screen-007`, `CPMM-lp-screen-07`, a path outside the root, a nested path                                                                                                                                            | Exit `1`, no directory created                                                                                                                                                                                                                                                                   |
| LS31 | Existing run directory; an existing file at that path; the root as a symlink; a missing root                                                                                                                                                              | Exit `1`; nothing created; no recursive creation                                                                                                                                                                                                                                                 |
| LS32 | Run ID `cpmm-lp-screen-09` when `-03` is the latest existing                                                                                                                                                                                              | Accepted: the tool does not enforce sequence                                                                                                                                                                                                                                                     |
| LS33 | Share `0%`; exactly `90%`; one unit below                                                                                                                                                                                                                 | `FAIL`, `PASS`, `FAIL`; basis points never decide                                                                                                                                                                                                                                                |
| LS34 | Gate: reproduced `PASS`; `PASS` with a redacted batch; `PASS` with a tampered body; late-`S` `QUALIFIED`                                                                                                                                                  | Admitted; not admitted (exit `2`); not admitted (exit `4`); not admitted (exit `3`)                                                                                                                                                                                                              |
| LS35 | Budget: retained run and discovery run under a fetch that counts calls                                                                                                                                                                                    | Exactly `1` and at most `2` calls, all `SOLANA_RPC`; no candidate-mint request                                                                                                                                                                                                                   |
| LS36 | Precedence: seal failure in a cancelled run; a cancelled run with tampered evidence; limited evidence with a cleanup failure; redacted malformed batch                                                                                                    | `5`; `4`; `7`; `2`                                                                                                                                                                                                                                                                               |
| LS37 | Ranking over reproduced `PASS` bundles with equal basis points but different fractions, plus a tie                                                                                                                                                        | Ordered by exact fraction, tie by earlier `S`; no request; results unchanged                                                                                                                                                                                                                     |
| LS38 | Static check                                                                                                                                                                                                                                              | Only `SOLANA_RPC`; no `fetch` outside the injected one; no write outside the run directory                                                                                                                                                                                                       |
| LS39 | **Complete HTTP `500` discovery**: `500` with a complete body, once as an HTML page and once as a valid pool `getMultipleAccounts` body that would rebuild                                                                                                | `NO_BATCH:DISCOVERY_HTTP:500` in both; `0` batch requests and `1` ledger entry; the body is retained but never rebuilt; `--live` and `--verify` exit `3`, `REPRODUCED`                                                                                                                           |
| LS40 | Discovery classification order: no status with a timeout; `429`; `200` with overflow; `200` with a declared size above the cap; `200` complete but not rebuildable                                                                                        | `DISCOVERY_TRANSPORT:REQUEST_TIMED_OUT`; `DISCOVERY_HTTP:429`; `DISCOVERY_BODY_INCOMPLETE:RESPONSE_TOO_LARGE` (twice); `DISCOVERY_REFUSED:<code>`; `0` batch requests each; exit `3`                                                                                                             |
| LS41 | A `500` discovery bundle whose outcome is edited to a batch run (batch entry and file added) or to `DISCOVERY_REFUSED`, resealed                                                                                                                          | `DISCOVERY_OUTCOME_CONTRADICTED`, exit `4`                                                                                                                                                                                                                                                       |
| LS42 | **Deadline crossing**: injected clock reads `deadline - 1` at the session's final admission check and `deadline` at the dispatch timestamp, for the retained batch and for each discovery-path request                                                    | `0` fetches, `0` new ledger entries, `LIFETIME_EXPIRED` and a stopped session; outcome `NO_BATCH:DEADLINE_BEFORE_DISPATCH` (or no discovery entry), exit `3`. Requires Appendix A                                                                                                                |
| LS43 | Dispatch timestamp at `deadline - 1`                                                                                                                                                                                                                      | Dispatched normally; `dispatchedAtMs = deadline - 1`                                                                                                                                                                                                                                             |
| LV1  | Discovery bundle whose discovery `completedAtMs` is moved after the batch dispatch, or set to `null` with a timeout: `LEDGER:DISCOVERY_NOT_COMPLETE_BEFORE_BATCH`. Completion exactly at the batch dispatch still verifies                                |
| LV2  | Redacted discovery bundles: coherent no-batch outcomes stay `2`. A classified or refusal outcome over a recorded rebuild, a batch with a no-batch or refusal outcome, or a recorded classification is exit `4`                                            |
| LV3  | Plan `requests` edited and resealed (keys, a dropped, reordered or extra request, commitment, method, a declared discovery floor, a retained floor, vault or LP mint, or the acquisition alone): `PLAN:REQUESTS`                                          |
| LV4  | Redacted discovery bundles (`EVALUATED` and `NO_BATCH:DEADLINE_BEFORE_DISPATCH`) whose recorded rebuild inputs are missing, keyed wrongly or malformed: `DISCOVERY_REBUILD_INPUTS_INVALID:<FIELD>`, exit `4`. Well-formed inputs stay `2`, gate closed    |
| LV5  | Redacted discovery with a sent batch (evaluated or cancelled): rebuild inputs whose vault or slot differ from `batchInputs`, or records that differ from the batch request (vault, slot, id), are exit `4`. Consistent bundles stay `2` or `6`            |
| LV6  | No-batch bundles (redacted, classified, rebuilt or no discovery; limited, no-result or cancelled) with populated, other or missing `batchInputs`: `MISMATCH:BATCH_INPUTS`, exit `4`. Untampered bundles keep exit `2`, `3` or `6`                         |

**Local review check (not in CI)**: evaluate capture 05's retained LP batch body
(`cpmm-active-window-05-security/exchanges/lp-batch.json`) offline with its own recorded inputs,
taking `S` as its recorded `D`. It must give `BELOW_THRESHOLD`, `burned` `0` and `FAIL`, and the
sealed evidence must not be modified.

## 11. Open questions

None. Review accepted the shared-session change in Appendix A, which is implemented at `67f91e5`.

Revision 2's two questions are resolved in §0. Nothing in this contract authorizes a request.
Each screen run needs its own operator packet and explicit approval, after the implementation has
been reviewed.

## Appendix A. Shared-session change (accepted by review, implemented at `67f91e5`)

**Status**: implemented as proposed below. The guard sits right after the dispatch timestamp
read and before budget accounting.

- `67f91e5` adds the guard and `PaperRequestSession.test.ts`, which holds the five proposed tests.
  Those are: a crossing on the first dispatch, a timestamp past the deadline, a crossing after an
  earlier dispatch (fetch count, ledger and budget unchanged), and the `deadline - 1` controls
  with and without an earlier dispatch.
- `09377b0` refreshes the `session` / `requestSession` pins (`bebe191` → `67f91e5`).
- Review accepted the exact blob `4a54ca656f814117dc3e996cd0368b9b0ee405db` (mode `100644`). It is
  recorded in the paper-pilot runner pin's reviewed-modification map (`REVIEWED_TREE_MODIFICATIONS`).
  The file stays under the runner pin. Handoff test H-17 accepts only that version and refuses
  any other, including the pre-guard blob `1e3fb473…`.
- The V1 to V4 and observation plan digests changed with the pin refresh. The AW05 digests stay
  historical facts of that run (implementation record §4).

The text below is the reviewed proposal, kept as reviewed.

**Problem**: `PaperRequestSession.dispatch` (`backend/src/candidate-scanner/PaperRequestSession.ts`,
last changed in `bebe191`) checks the deadline in `refusalOf` and then reads the clock again for
the dispatch timestamp:

```ts
// Immediate pre-dispatch recheck: stop, deadline, cancellation and ceilings.
const late = this.refusalOf(req);
if (late) return this.refuse(late);
const now = this.clockFn();
// The only place a dispatch is counted.
if (!this.budget.recordActualDispatch(now, lane)) return this.refuse("BUDGET_MANAGER_DENIED");
```

If the clock reaches `deadlineMs` between the two reads, the request is counted, entered in the
ledger with `dispatchedAtMs = deadlineMs` and fetched. The offline reproduction (injected clock and
timers, counting fake fetch, unmodified session) recorded exactly that: `openedAtMs` `1,000,000`,
`deadlineMs` `1,025,000`, `dispatched: true`, `1` fetch, ledger `dispatchedAtMs` `[1,025,000]`.

**Proposed change** (one guard, no other behavior change):

```ts
const now = this.clockFn();
// The dispatch timestamp itself must precede the deadline: the clock may reach it after the recheck.
if (this.deadlineMs !== null && now >= this.deadlineMs) return this.refuse("LIFETIME_EXPIRED");
// The only place a dispatch is counted.
if (!this.budget.recordActualDispatch(now, lane)) return this.refuse("BUDGET_MANAGER_DENIED");
```

`LIFETIME_EXPIRED` is already a terminal refusal, so the session stops exactly as if the earlier
check had seen the deadline: no budget count, no ledger entry, no fetch, no exchange observer call.

**Proposed session tests**: the crossing above gives `dispatched: false`, `LIFETIME_EXPIRED`, `0`
fetches, `getLedgerLength() = 0`, `httpAttempts` `0` and stop reason `LIFETIME_EXPIRED`; a
timestamp at `deadline - 1` still dispatches; the existing session suite passes unchanged.

**Reach**: the guard changes behavior only when the clock crosses the deadline inside one
synchronous step, which with a real clock is at most a millisecond-scale window. The session is
shared by the active-window composition and observation runs, the activity check, the retrospective
transaction tool, the AMM v4 precheck, watch and retrospective tools, the rolling flow provider and
the single-candidate coordinator. Sealed evidence is not re-run by verification, so historical
bundles are unaffected.

**Pins** (as proposed; done in `09377b0`): the session was pinned as `session` / `requestSession` `bebe191` (CL12, in
`cpmm-active-window.ts` and `cpmm-pool-observation.ts`). The change would need a pin refresh in a
following commit, which changes the V1 to V4 dry-run and live plan digests, as earlier pin refreshes
did. The AW05 plan digests recorded in the assessment stay historical facts of that run.
