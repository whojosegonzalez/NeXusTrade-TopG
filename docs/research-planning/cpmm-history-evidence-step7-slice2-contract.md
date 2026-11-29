# CPMM Witnessed History Evidence: Step 7 Slice 2 Contract (Sealing, Verification and Observation Linkage)

**Status**: Contract for independent review. Review accepted its architectural direction: one bundle per operation, minimal non-payload ledger fields for unrelated requests, and schema 4 with a separate `history-links.json`. **Stage 0 is accepted** after independent review at `cfa8683faf37c3da8657f458a5ee914652afdc61` (§9; the reviewer independently passed the 52 guarded history tests and the real pin check); stages A and B are not implemented. It builds on the accepted slice 1 (`CpmmWitnessedHistory.ts`, accepted offline at `e96966d2429fc5f19bf2f9a9c19d3ccb7d6c9807`; [slice 1 contract](cpmm-witnessed-history-step7-contract.md) §12–§13). It authorizes no further implementation, request, operator command, credential load or live run. All qualification flags remain `false`, and CPMM stays excluded from admission.

## 0. Scope and stages

Slice 2 makes the history operations durable and independently checkable. It has three reviewable stages. Each is a separate commit series with its own review, and no stage depends on a later one.

| Stage                          | What it does                                                                                                                                                                   | Files                                                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Collector metadata** (§9) | Minimal additive fields on the slice 1 result, plus two exports. Requests, limits, outcomes, failure precedence and retention unchanged. Accepted at `cfa8683`.                | `CpmmWitnessedHistory.ts` and its test (allowed additions by path; no pin change).                                                                                                              |
| **A. History bundle**          | A separate sealer and verifier for one history operation's evidence (bootstrap or enumeration). Unwired: nothing calls it from a run.                                          | New `backend/src/scripts/cpmm-history-evidence.ts` and `.test.ts`; exact runner-pin additions for both in a separate commit; the test added by name to `scripts/vitest.cpmm-scripts.config.ts`. |
| **B. Observation linkage**     | A new observation evidence schema (4) that links history bundles by manifest digest, and its verification. Schemas 1–3 and every historical bundle keep their exact behaviour. | `backend/src/scripts/cpmm-pool-observation-evidence.ts` and its test (allowed additions by path; no pin change).                                                                                |

**Not in slice 2**: wiring into `cpmm-pool-observation-run.ts` or any CLI, operator script or packet; profile, budget or limit changes; the CPMM reconciliation evaluator (slice 3); qualification or admission promotion; any provider request or live execution. Wallet, captures and operator scripts are untouched. No accepted component changes beyond the stage 0 additions and the stage B schema extension: `PaperRequestSession`, the recorder, the fan-out, the acquisition and its evidence, the activity check, the retrospective tool, the sanitizer, the ledger, the adapter and the decoder stay as they are.

## 1. Bundle model

- **One bundle per operation.** A bootstrap and an enumeration are sealed as separate bundles, each with its own manifest. A bootstrap bundle is sealed as soon as the bootstrap decides, so its evidence survives even if the later run fails. An enumeration bundle with a `BOOTSTRAP_PAGE` anchor depends on that bootstrap bundle.
- **Location**: `<projectRoot>/data/research/cpmm-history/<bundleId>/`, where `bundleId` matches the established run-id pattern (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, not all dots). A path is used only to write and to read; it is never persisted in any bundle.
- **Dependencies point one way, by digest only**:

  ```
  acquisition bundle  <-  bootstrap bundle  <-  enumeration bundle  <-  observation bundle (schema 4)
          ^-------------------------------------------------------------------'
  ```

  - A history bundle records the acquisition manifest digest and, for a `BOOTSTRAP_PAGE` anchor, the bootstrap manifest digest.
  - An observation bundle (stage B) records the history manifest digests. History bundles never reference an observation, so there is no cycle and each bundle can be sealed before the next.
  - Verification takes every dependency **directory** as an explicit option. Nothing is resolved from a stored path, the environment or a default location.

## 2. Exact retained material (stage A)

Every file is JSON (`JSON.stringify(value, null, 2)` plus a newline), carries `kind` and `version`, and is listed in the manifest except the manifest itself.

| File                    | Kind                          | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `history-plan.json`     | `CPMM_HISTORY_PLAN`           | `bundleId`; `operation` (`BOOTSTRAP` or `ENUMERATION`); the binding `{ poolAddress, candidateMint }`; the operation inputs **exactly as the collector returned them** in `result.inputs` (§9 item 1), `null` values kept and never filled in: binding, `acquisitionContextSlot`, anchor claim with `anchorStatus`, effective absolute `deadlineMs`, `deadlineSupplied`, `signalSupplied`; `CPMM_HISTORY_LIMITS` verbatim; the session `SOLANA_RPC` lane limits and session ceilings (`lifetimeMs`, `maxHttpAttempts`, `requestTimeoutMs`) as plain numbers; owner, lane and the four purpose labels; the fixed endpoint label `SOLANA_RPC_URL (redacted)`; component versions (commit identifiers); dependency digests `{ acquisitionManifestSha256, bootstrapManifestSha256 \| null }`. |
| `operation.json`        | `CPMM_HISTORY_OPERATION`      | The collector result's recorded claims: `outcome`, `failures` (in order), `usable`, `startedAtMs`, `decidedAtMs`, and `sessionOpenAtDecision` (the collector's single sample at the decision, §9 item 4); separately, under `callerObservations`, `stopReasonAfterDecision`: what the sealer's caller read from the session **after** the decision (or `null`), a later fact that never replaces or reinterprets the collector's sample; the recorded `bootstrap` analysis or `evidence` exactly as returned (including `providerAssumptions`, `unresolvedUncertainties` and `nonCertifications`). Kept apart from anything verification computes.                                                                                                                                       |
| `requests.json`         | `CPMM_HISTORY_REQUESTS`       | `result.requests` exactly (§9 item 2): per owned slot in creation order `kind`, `jsonRpcId`, `createdAtMs`, `timeoutMs`, `maxResponseBytes`, `dispatchedSeq`, `disposition` (`CLAIMED`, `UNCLAIMED`, `DECLINED` or `PENDING`), `detail` and `stickyRefusal`. Also the claimed index `[{ seq, path }]` and `unclaimedDispatches` exactly as recorded.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `session-ledger.json`   | `CPMM_HISTORY_SESSION_LEDGER` | Derived only from `result.ledger` (§9 item 3), never from another session read: `startLength`, `endLength`; owned entries (a `dispatchedSeq` in `result.requests`) with exactly the ledger fields; unrelated entries projected to the minimal non-payload fields `{ seq, lane, owner, purpose, dispatchedAtMs, completedAtMs }` (no identity, JSON-RPC id, status, error, URL or body); and counts by lane, owner and purpose computed from the same snapshot. For an enumeration with a `BOOTSTRAP_PAGE` anchor, also the bootstrap's own ledger entry, taken from the bootstrap **result's** ledger snapshot.                                                                                                                                                                          |
| `exchanges/<seq6>.json` | `CPMM_HISTORY_EXCHANGE`       | One per claimed exchange, `seq` zero-padded to six digits: `kind`, the frozen `entry`, `requestBody` and `body` as sealed payloads (§3), `bodyState`, `observedBodyBytes`, `maxResponseBytes`. Response headers are not retained (the analyzers do not read them).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `report.json`           | `CPMM_HISTORY_REPORT`         | File digests (path, bytes, SHA-256) of every file above, the payload summary `{ stored, redacted, withheld, omitted }`, `credentialsRecorded: false`, `endpointUrlsRecorded: false`, the non-certification flags (all `false`), and `reanalysis: { status: "NOT_EVALUATED_AT_SEALING" }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `history-manifest.json` | `CPMM_HISTORY_MANIFEST`       | Written **last**: `kind`, `version`, `bundleId`, `operation`, `evidenceSchemaVersion: 1`, component versions, dependency digests, and the sorted file list `[{ path, bytes, sha256 }]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**Never persisted**: endpoint URLs, credentials, request or response headers, filesystem paths, environment values, raw exception text.

**Interrupted operations** are sealed like any other decided result: a cancelled, deadline-expired, session-stopped or `CLEANUP_UNSETTLED` operation produces a bundle whose `operation.json` carries its failures, with every claimed exchange and every unclaimed or declined request listed. A process that dies before the collector decides leaves **no** bundle; stage B then reports the history as missing. Slice 2 adds no write-ahead record.

## 3. Sealing rules (stage A)

- **Helpers**: the accepted `deriveEvidenceSecrets`, `sanitizeEvidenceBytes` and `EVIDENCE_SANITIZER_LIMITS` from `evidence-credential-sanitizer.ts`, used exactly as the observation and retrospective sealers use them. The observation sealer's private payload, rendering and safe-input helpers (`payloadSealer`, `copyPlain`, `exactRecord`, `scanRendered`) are **ported** into the new module with a provenance note, not imported, so no accepted module changes in stage A.
- **Order**: validate every input, sanitize every payload, render every file and residue-scan every rendered file **before** any write. Any refusal happens with no directory created.
- **Payload states** (the observation sealer's `SealedPayload` shape, unchanged): `ORIGINAL` (stored, not redacted), `REDACTED` (stored with markers; `redactions > 0`), `WITHHELD` (not stored; `withheldReason`), or `OMITTED` (not stored; size or form). A `PARTIAL_OVERFLOW` body is sanitized with `partial: true`. Request bodies and complete JSON bodies use `{ partial: false, parseJson: true }`.
- **Residue scan**: every rendered file, including the report and manifest, is rescanned with the sanitizer; any residue refuses the seal (`SEAL_REFUSED:RESIDUAL_CREDENTIAL:<file>`).
- **Writes**: the parent directory is created if needed, the bundle directory itself only exclusively (`mkdirSync` without `recursive`; an existing directory is `OUTPUT_DIRECTORY_EXISTS`); every file with flag `wx`; the manifest last; the first write failure stops everything with no retry and reports the files already written (no manifest among them).
- **Bounds** before reading or allocating from any input: at most 6 exchange files, each sealed file at most `EVIDENCE_SANITIZER_LIMITS.maxPayloadBytes`, plain-data node and depth budgets as in the observation sealer.
- **Input checks before sealing**: the result is a frozen collector result of the stated operation with non-null `inputs` and `ledger` (a usage refusal sent nothing and is never sealed: `SEAL_REFUSED:USAGE_REFUSAL`); `ledger.endLength` equals `startLength` plus the entry count; every claimed exchange's `seq` appears exactly once in `ledger.entries` with identical `LEDGER_FIELDS`; the plan is built from `result.inputs`, never from caller-supplied values; and the acquisition dependency verifies (§5). Any mismatch refuses the seal with a fixed code. Sealing never repairs, reorders or drops evidence.

## 4. Verification results (stage A)

`verifyCpmmHistoryEvidence(dir, options)` reads only the bundle directory and the dependency directories passed in `options`. It returns four separate results, and never derives one from another's recorded claim.

1. **`integrity`** `{ ok, problems }`: directory safety (no symbolic link, no unlisted entry, depth and entry bounds), manifest bounds and shape, every listed file present with matching size and SHA-256, file kinds and versions, exact key sets, payload consistency (stored digest and size, base64 canonical form). Failure here stops every later result at `NOT_EVALUATED`.
2. **`dependencies`** `{ acquisition, bootstrap }`, each `BOUND`, `MISSING_DEPENDENCY` (directory not supplied or unreadable), `DIGEST_MISMATCH`, `DEPENDENCY_INVALID` (its own verifier fails) or `NOT_APPLICABLE` (bootstrap, for a `LEDGER_RECORD` anchor or a bootstrap bundle). See §5.
3. **`reanalysis`** `{ status, findings }`, status `REPRODUCED`, `MISMATCH`, `LIMITED_BY_REDACTION`, `NO_RECORDED_ANALYSIS`, `MISSING_EVIDENCE` or `NOT_EVALUATED`. See §6 and §10.
4. **`usability`** `{ usable, reasons }`: `usable` is true only for an **enumeration** whose integrity is ok, every applicable dependency is `BOUND`, reanalysis is `REPRODUCED`, the recorded failures are empty, and the **reproduced** evidence is usable. Never read from the recorded `usable`. A bootstrap bundle is never `usable`; its separate `bootstrapAnchor` result is defined in §10.

Plus `sealedClaims` (what `operation.json` and `report.json` say, quoted apart), `manifestSha256` (of the exact bytes read) and the literal flags `isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`, `notificationCompletenessEstablished`, `quietWindowEstablished`, `qualificationEligible`, `replayableCaptureEstablished` and `admissionEligible`, all `false` in every outcome.

## 5. Dependency binding (stage A)

- **Acquisition** (required for both operations): the plan's `acquisitionManifestSha256` must equal the SHA-256 of the manifest bytes read from the supplied `acquisitionDir`, and `verifyCpmmPoolAcquisitionForBinding(acquisitionDir)` must return `VERIFIED` and `ACQUIRED_REPRODUCED` with a context. Its target must equal the binding, and every reproduced account's slot (which acquisition verification already requires to equal the sealed report's `contextSlot`) must equal the plan's `acquisitionContextSlot`. The slice 1 supplied assertion thus becomes a bound fact here. At sealing the same check runs first; a failure refuses the seal (`SEAL_REFUSED:ACQUISITION_BINDING:<code>`).
- **Bootstrap** (enumeration with a `BOOTSTRAP_PAGE` anchor only): the plan's `bootstrapManifestSha256` must equal the digest of the supplied `bootstrapDir`'s manifest; that bundle must itself verify with integrity ok, acquisition `BOUND` to the **same** acquisition digest, and a `bootstrapAnchor` result of `ESTABLISHED` (§10) whose claim equals the enumeration's anchor field for field (`signature`, `slot`, `blockTimeSec`, `bootstrapSeq`). The bootstrap's ledger entry recorded in the enumeration bundle must equal the bootstrap bundle's entry for that `seq` field for field, and every enumeration `seq` and `jsonRpcId` must be greater than the bootstrap's. These show consistency with one session; they do not prove session identity (§10, §11).
- **`LEDGER_RECORD` anchors** remain a supplied assertion in stage A (`dependencies.bootstrap: NOT_APPLICABLE`). Stage B checks them against the linked observation's ledger (§7).

## 6. Offline re-analysis (stage A)

Re-analysis uses the accepted slice 1 analyzers on reconstructed `CpmmHistoryExchange` values. It never calls a session, fetch, clock or timer.

- **Reconstruction**: an exchange can be reconstructed only when both its request body and its response body (when one was read) are `ORIGINAL`. A `REDACTED`, `WITHHELD` or `OMITTED` payload makes that exchange unavailable: reanalysis is `LIMITED_BY_REDACTION` and cannot reach `REPRODUCED` (B11). A `PARTIAL_OVERFLOW` body is reconstructed from its stored prefix only when that prefix is `ORIGINAL`.
- **Byte accounting and chronology**: every retained exchange, not only the analysed prefix, passes the exported `cpmmHistoryExchangeIntegrity(exchange, previous)` (§9 item 4) in seq order. A failure is `MISMATCH:EXCHANGE_<seq>:<code>`.
- **Sequence ownership and request records**: claimed seqs are unique and increasing; each appears exactly once in the ledger snapshot with identical `LEDGER_FIELDS`; `CLAIMED` and `UNCLAIMED` records carry a `dispatchedSeq`, and every `UNCLAIMED` record matches its `unclaimedDispatches` entry, with `NOT_SETTLED` only when that seq is absent from the snapshot or its `completedAtMs` is `null`; `DECLINED` and `PENDING` records carry no seq, and no owned ledger entry carries their `jsonRpcId`; a `stickyRefusal` never turns `PENDING` into `DECLINED`; `jsonRpcId`s are unique and increasing in creation order and `createdAtMs` is non-decreasing and at or before the slot's dispatch; each `timeoutMs` equals `min(requestTimeoutMs, max(1, deadlineMs − createdAtMs))` against the recorded inputs and each `maxResponseBytes` equals `cpmmHistoryResponseCap(kind)`; owned entries carry owner `FLOW`, lane `SOLANA_RPC` and the purpose of their kind.
- **Analysis**: the bootstrap is re-run with `analyzeCpmmBootstrap(binding, exchange)`; the enumeration with `analyzeCpmmEnumeration({ binding, anchor, acquisitionContextSlot, exchanges })` over exactly the recorded `evidence.exchangeSeqs` prefix. The result must equal the recorded analysis field for field (outcome, cutoff outcome and detail, cutoff, anchor witness, every classified record, time order, null-time count, request and page counts). Re-analysis must also agree with the recorded result's step: the prefix must be what the analyzer requests next at each step (no exchange the analyzer would not have asked for).
- **Status precedence**: `MISMATCH` (any finding from available material) over `LIMITED_BY_REDACTION` over `NO_RECORDED_ANALYSIS` over `REPRODUCED`; `MISSING_EVIDENCE` when a listed exchange file or required payload is absent. Every finding is listed whatever the status (§10).
- **Recorded failures** are not re-derived (they depend on clocks, signals and session state at run time); they are reported under `sealedClaims` and block usability.
- **Window rules** (optional): `options.windows` (owner input, `[{ windowStartMs, windowEndMs }]`) are evaluated with `evaluateCpmmHistoryWindow` against the **reproduced** evidence only, and returned per window (`COVERED` with members, `WINDOW_NOT_COVERED`, `AMBIGUOUS_TIMESTAMP`, `TIME_ORDER_CONTRADICTION` or `EVIDENCE_NOT_USABLE`). They reconcile nothing.

## 7. Observation linkage (stage B)

- **New schema 4** in `CPMM_EVIDENCE_SCHEMA_POLICIES`: acquisition-bound, v1-capable (as schema 3), plus history links. Schemas 1, 2 and 3 are unchanged: their files, sealing paths, verification and outcomes stay byte-for-byte as now, and every historical bundle verifies exactly as before (tested against synthetic schema 1–3 bundles and, optionally and skipped when absent, the local sealed captures).
- **What schema 4 adds**: one new file, `history-links.json` (kind `CPMM_OBSERVATION_HISTORY_LINKS`), listed in the manifest, containing `[{ role: "BOOTSTRAP" | "ENUMERATION", manifestSha256 }]` (at most one of each). No path is stored. The sealer input gains optional `historyDirs: { bootstrap?, enumeration? }`; each directory is verified with stage A's verifier before any write, and only its manifest digest is persisted.
- **Seal-time refusal** (`SEAL_REFUSED:HISTORY_LINK:<code>`): a linked history bundle that fails integrity, binds a different acquisition digest than the observation, or names a different pool binding.
- **Verification**: `verifyCpmmObservationEvidence(dir, { ..., historyDirs })` adds a separate `historyLinkage` result, only for schema 4 and only after observation integrity passes; it never changes observation integrity, retention or rederivation. Per role: `LINKED`, `NO_OVERLAP`, `MISSING_DEPENDENCY`, `DIGEST_MISMATCH`, `DEPENDENCY_INVALID` or `CONTRADICTED`, with fixed-code findings and the literal `sessionIdentityEstablished: false`:
  - the history bundle's acquisition digest equals the observation's;
  - every history `seq` that falls inside the observation's session-ledger window appears there exactly once with identical `LEDGER_FIELDS`, and the observation's other-exchange counts for each `CPMM_HISTORY_*` purpose equal the number of such seqs; seqs outside the window are reported as `OUTSIDE_OBSERVATION_WINDOW`, not as a contradiction, and a link with no seq inside the window is `NO_OVERLAP` (§10);
  - for a `LEDGER_RECORD` anchor, the observation ledger record at `ledgerSequence` exists with the same signature and `verifiedSlot`, and the same `verifiedBlockTimeSec` when the claim carries one; otherwise `CONTRADICTED:LEDGER_ANCHOR`.
- **Usability** stays per bundle: a linked history's usability is the stage A result; linkage only says whether the bundles belong together. Nothing in stage B reconciles, promotes or qualifies.

## 8. Result separation

| Result            | Computed from                                                      | Can be true while another is false   |
| ----------------- | ------------------------------------------------------------------ | ------------------------------------ |
| `integrity`       | bundle bytes only                                                  | yes                                  |
| `dependencies`    | supplied dependency directories and their verifiers                | yes                                  |
| `reanalysis`      | reconstructed original bytes and the slice 1 analyzers             | yes                                  |
| `usability`       | the three above plus recorded failures                             | no: requires all                     |
| `historyLinkage`  | observation and supplied history bundles (stage B)                 | yes                                  |
| `bootstrapAnchor` | a bootstrap bundle's integrity, acquisition binding and reanalysis | yes (it never makes anything usable) |

All qualification flags remain literal `false` in every combination.

## 9. Stage 0: collector metadata (accepted)

Stage 0 adds four result fields and two exports to `CpmmWitnessedHistory.ts`. It changes no request, body, limit, outcome, failure, failure order, retention rule or qualification flag; the 42 slice 1 tests pass unchanged. Every new value is a frozen object built by the collector; no caller-owned object is frozen, retained or re-read.

1. **`inputs`** (`CpmmHistoryOperationInputs`, `null` for usage refusals, which consumed nothing). A field is `null` when the value was not established, not consumed or not applicable; no effective value is filled in.
   - `binding`: the collector's own copy when validated at construction, otherwise `null`.
   - `acquisitionContextSlot`: enumeration only, the constructor value when a safe non-negative integer; `null` for a bootstrap.
   - `anchor` and `anchorStatus` (`NOT_APPLICABLE`, `NOT_CONSUMED`, `VALID` or `INVALID`). The enumeration body takes **one** copy of the supplied claim when it starts (known fields only, each read once, primitive values only) and uses that copy for the bootstrap-settlement check, every analysis step and `evidence.anchor.claim`. `anchor` is that copy when valid, otherwise `null`. A caller changing its claim object later changes nothing the operation consumed. This also removes slice 1's freezing of the caller's claim through the returned evidence.
   - `deadlineMs`: the effective absolute deadline, `null` after a start clock failure or `OPTIONS_INVALID`. The supplied deadline is read once, so the value checked is the value used and recorded. Also `deadlineSupplied` and `signalSupplied`.
2. **`requests`** (`CpmmHistoryRequestRecord[]`, creation order; empty for usage refusals). Each record has `kind`, `jsonRpcId`, `createdAtMs` (the guarded clock reading already used to construct the request), `timeoutMs` and `maxResponseBytes` (the values dispatched), `dispatchedSeq`, `disposition`, `detail` and `stickyRefusal`.
   - `CLAIMED`: dispatched, with a claimed exchange.
   - `UNCLAIMED`: dispatched, without one; `detail` equals the `unclaimedDispatches` reason.
   - `DECLINED`: never dispatched, and the session's dispatch promise was **observed** to settle before the decision. `detail` is the session's refusal code, `DISPATCH_EXCEPTION` when it rejected or threw, or `DISPATCH_NOT_RECORDED` when it reported a dispatch that never reached the dispatch record (a session contract violation).
   - `PENDING`: never dispatched, and no settlement observed before the decision.
   - `stickyRefusal` is the owned refusal the collector set while the request was queued. It shows the collector told the session to decline, not that the session did: a queued request behind another owner's in-flight work stays `PENDING` with its sticky refusal. Settlements after the decision are ignored, and the returned records are frozen copies.
3. **`ledger`** (`CpmmHistoryLedgerSnapshot`, `null` for usage refusals): `{ startLength, endLength, entries }`. The decision boundary reads the session ledger **once**, projects every entry to exactly the ledger fields into a frozen snapshot, and runs the final cross-check over that snapshot. `endLength` is `startLength + entries.length`; the session is not read again. Later unrelated dispatches or completions (an in-flight entry that later completes) leave the snapshot unchanged. Unrelated entries are kept in full here; stage A projects them to minimal non-payload fields and derives counts from this same snapshot (§2).
4. **`sessionOpenAtDecision`** (`boolean | null`): the single session-state sample already taken at the decision boundary after the final clock read (slice 1 step 5), returned as sampled. `null` when the operation sent nothing and the state was not sampled. No extra state or clock read is made. A caller's later `getStopReason()` is a separate, later fact, labelled apart in `operation.json` (§2).
5. **Exports, unchanged**: `cpmmHistoryExchangeIntegrity` (the analyzer's accounting and chronology check) and `cpmmHistoryResponseCap` (the per-kind response cap).

**Same-session bootstrap entry**: not needed from the session at sealing; the bootstrap result's own `ledger` snapshot holds it (§2, §5).

**Tests** (`CpmmWitnessedHistory.test.ts`, synthetic, offline guard):

- S01: success for both operations: every field, ID and sequence; one ledger-length read, one ledger read and one state read per operation; caller objects never frozen; later unrelated work changes neither result.
- S02: unrelated entries inside the window, kept with exactly the ledger fields; no URL anywhere in the result.
- S03: `OPTIONS_INVALID`, start clock failure, refused binding and cancellation before the start record only what they established.
- S04: invalid claims (bad field, unknown source, object-valued field, non-record) are `INVALID`, copied, never frozen or retained.
- S05: a caller changing its claim mid-operation changes nothing.
- S06: session stop with an observed session decline, a deadline in flight (bounded `timeoutMs`), an unsettled dispatch whose late settlement changes nothing.
- S07: queued cancellation and deadline behind unrelated work are `PENDING` with their sticky refusal; the session's later decline and the unrelated completion leave the result unchanged.
- S08: a decline observed during the pacing wait is `DECLINED` with the session's code.
- S09: usage refusals carry no metadata and consume no JSON-RPC id.
- S10: the two exports behave exactly as the analyzer's own checks.

Sixteen targeted reversions were each caught, among them: an uncopied, re-read or reference-copied claim; a sticky refusal counted as a decline; an unrecorded decline; requests read from live slots; a second ledger or state read; unprojected entries; a fabricated deadline; a reported refused binding or invalid claim; and a fresh clock read for `createdAtMs`.

## 10. Clarifications before stages A and B

1. **Bootstrap anchor versus enumeration usability.** A bootstrap establishes at most an anchor claim, never history coverage, so its result and bundle are never `usable`. Stage A gives a bootstrap bundle a separate `bootstrapAnchor` result:
   - `ESTABLISHED` only when integrity is ok, the acquisition is `BOUND`, reanalysis is `REPRODUCED` with outcome `BOOTSTRAP_ANCHOR`, and there are no recorded failures;
   - otherwise `NOT_ESTABLISHED` with reasons, or `NOT_EVALUATED` after an integrity failure.

   An enumeration with a `BOOTSTRAP_PAGE` anchor requires `ESTABLISHED` (§5). Only an enumeration can be `usable`, and only on its own reproduced evidence. An `ESTABLISHED` bootstrap anchor never makes an enumeration usable.

2. **Replay states for interrupted operations with no recorded analysis.** When `operation.json` records no analysis (`bootstrap` or `evidence` is `null`), reanalysis is `NO_RECORDED_ANALYSIS`, never `REPRODUCED`. This covers cancellation, deadline expiry, session stop, `CLEANUP_UNSETTLED` or `COLLECTOR_EXCEPTION` before any analysis, and preflight refusals. Verification still checks everything that exists:
   - the integrity of every retained exchange, through the exported check;
   - sequence ownership and request records (§6) against the ledger snapshot;
   - for an enumeration, that the retained exchanges are a prefix the analyzer would have requested, with the analyzer's next step reported as information only (`replayedStep: NEXT <kind>` or `FINAL <outcome>`).

   A contradiction in that material is `MISMATCH`. A recorded analysis followed by a recorded failure (for example a stop after the final page) is still reproduced and compared, so it can be `REPRODUCED`, but the failure blocks usability. Retained exchanges beyond `evidence.exchangeSeqs` are allowed only when a failure is recorded, and they pass the integrity check in seq order.

3. **Known contradictions stay visible despite redaction.** Redaction limits what can be reproduced; it never hides what the available material contradicts. Checks that need no withheld bytes always run and report findings:
   - integrity, ledger and sequence ownership, request records and timestamps;
   - accounting fields that the sealed payload records (the stored size and digest of the original);
   - every exchange whose payloads are `ORIGINAL`.

   Any such finding makes the status `MISMATCH`, even when other payloads are redacted (precedence in §6). `LIMITED_BY_REDACTION` means no contradiction was found in the available material and at least one needed payload was not `ORIGINAL`. Findings are listed in either case.

4. **Outside-window and no-overlap links establish no session identity.** In stage B, a history `seq` outside the observation's ledger window is `OUTSIDE_OBSERVATION_WINDOW`, neither a contradiction nor a confirmation. A link is `NO_OVERLAP`, not `LINKED`, when no history seq falls inside the window. Then only the digest, the acquisition and the binding agree, and no ledger evidence connects the bundles. `LINKED` requires at least one overlapping seq, with every overlapping seq matching. Neither `LINKED` nor `NO_OVERLAP` establishes that the bundles came from one session; `sessionIdentityEstablished` is literal `false` in every outcome.

## 11. Limitations (explicit)

- **Provider-relative** throughout: re-analysis reproduces what the stored bytes say, not on-chain truth or index completeness (slice 1 §13 and §8.38.31 §5 unchanged).
- **Supplied evidence offline**: a sealed bundle shows internally consistent bytes, timestamps and ledger entries; it cannot prove they were what a provider sent or that two bundles came from one session.
- **Redaction limits replay**: any redacted, withheld, omitted or partial-unoriginal payload makes re-analysis `LIMITED_BY_REDACTION`, never `REPRODUCED`.
- **No write-ahead**: a crash before the decision leaves no history bundle.
- **Direct analyzer calls**: the pure `analyzeCpmmEnumeration` still returns evidence that references (and freezes) the anchor claim it is given. The collector passes its own copy, and stage A re-analysis passes reconstructed copies, so neither path freezes a caller-owned object.
- **Not wired**: no run, CLI or operator path seals or links history in slice 2.

## 12. Synthetic tests (planned; portable, offline guard, no `data/` input)

**Stage A** (`cpmm-history-evidence.test.ts`, built on the accepted synthetic fixture and synthetic acquisition bundles sealed into temporary directories):

- **E01** Happy enumeration and bootstrap: sealed, verified, every result positive, exact file set and manifest-last order (writer spy).
- **E02** Exclusive writes: an existing directory refuses; an injected write failure leaves no manifest and reports the written files; no retry.
- **E03** Tampering, one case each: a changed byte in any file, a changed manifest digest, an unlisted file, a missing file, a symbolic link, a reordered exchange, a renumbered `seq`, an edited `LEDGER_FIELDS` value, an edited recorded outcome (integrity passes, reanalysis `MISMATCH` or usability false as applicable).
- **E04** Missing or wrong dependencies: no `acquisitionDir`, a different acquisition bundle, a failing acquisition bundle, no `bootstrapDir`, a bootstrap bundle with a different claim, seq or acquisition digest.
- **E05** Interrupted operations: cancellation, deadline, session stop and `CLEANUP_UNSETTLED` results seal with retained claimed exchanges and explicit `UNCLAIMED`, `DECLINED` and `PENDING` requests; with no recorded analysis, reanalysis is `NO_RECORDED_ANALYSIS`; never usable; a bootstrap is never usable and its `bootstrapAnchor` is `ESTABLISHED` only on the stated conditions.
- **E06** Redaction: a credential in a page, cutoff or request body is redacted or withheld; the bundle seals, re-analysis is `LIMITED_BY_REDACTION`, never `REPRODUCED` or usable; a contradiction in the unredacted material (ledger, request records, recorded sizes, an `ORIGINAL` exchange) is still `MISMATCH`; a residual credential in any rendered file refuses the seal.
- **E07** Re-analysis catches what the slice 1 analyzer catches: byte accounting, chronology, pacing, sequence ownership, request mismatch, an extra exchange the analyzer would not have requested.
- **E08** Windows: covered, not covered, ambiguous and contradiction cases over reproduced evidence only.
- **E09** Flags literal `false`; no URL, header, path or credential in any file; importing is inert.

**Stage B** (`cpmm-pool-observation-evidence.test.ts`):

- **L01** Schemas 1–3 unchanged: existing tests untouched and passing; a schema 1–3 bundle never reads `historyDirs`.
- **L02** Schema 4 links by digest: linked, missing directory, digest mismatch, invalid history, different acquisition, contradicting ledger entry, wrong other-exchange counts, seqs outside the window, a link with no overlap (`NO_OVERLAP`, never `LINKED`), `sessionIdentityEstablished` always `false`, `LEDGER_RECORD` anchor confirmed and contradicted.
- **L03** Seal-time refusals write nothing.

Validation as established: regressions shown failing before each fix, targeted mutations and reversions, TypeScript, ESLint, Prettier, the affected suites under the offline guard, full grouped verification, and the real pin check.

## 13. Runner-pin impact

- Stage 0 and stage B modify files already allowed by exact path as additions since the reviewed runner (`CpmmWitnessedHistory.ts`, `cpmm-pool-observation-evidence.ts` and their tests): no pin change.
- Stage A adds `backend/src/scripts/cpmm-history-evidence.ts` and `.test.ts`: two exact-path additions with near-miss refusal tests, in their own commit. `REVIEWED_RUNNER_COMMIT` and every reviewed blob entry are preserved.
- `scripts/vitest.cpmm-scripts.config.ts` gains the new test by name (outside the pinned surface).

## 14. Review outcomes and open questions

Resolved by review: one bundle per operation (§1); unrelated ledger entries kept as minimal non-payload fields (§2); schema 4 with a separate `history-links.json` (§7).

Resolved by the stage 0 review (accepted at `cfa8683faf37c3da8657f458a5ee914652afdc61`): the stage 0 field shapes as implemented (§9), including `requests[].disposition` with `detail` and `stickyRefusal` and `inputs.anchorStatus`; the unrelated-entry projection (§2); and the `bootstrapAnchor`, `NO_RECORDED_ANALYSIS` and `NO_OVERLAP` result names and rules (§10).
