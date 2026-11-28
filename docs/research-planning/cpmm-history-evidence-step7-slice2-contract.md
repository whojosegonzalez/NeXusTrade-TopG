# CPMM Witnessed History Evidence: Step 7 Slice 2 Contract (Sealing, Verification and Observation Linkage)

**Status**: Contract for independent review, before any implementation. It builds on the accepted slice 1 (`CpmmWitnessedHistory.ts`, accepted offline at `e96966d2429fc5f19bf2f9a9c19d3ccb7d6c9807`; [slice 1 contract](cpmm-witnessed-history-step7-contract.md) §12–§13). It authorizes no implementation, request, operator command, credential load or live run. All qualification flags remain `false`, and CPMM stays excluded from admission.

## 0. Scope and stages

Slice 2 makes the history operations durable and independently checkable. It has three reviewable stages. Each is a separate commit series with its own review, and no stage depends on a later one.

| Stage                          | What it does                                                                                                                                                                   | Files                                                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Collector metadata** (§9) | Minimal additive fields on the slice 1 result, plus one export. No behaviour change.                                                                                           | `CpmmWitnessedHistory.ts` and its test (allowed additions by path; no pin change).                                                                                                              |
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

| File                    | Kind                          | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `history-plan.json`     | `CPMM_HISTORY_PLAN`           | `bundleId`; `operation` (`BOOTSTRAP` or `ENUMERATION`); the binding `{ poolAddress, candidateMint }`; the operation inputs echoed by the collector (§9 item 1): anchor claim (enumeration only), `acquisitionContextSlot`, effective absolute `deadlineMs`, whether a caller signal was supplied; `CPMM_HISTORY_LIMITS` verbatim; the session `SOLANA_RPC` lane limits and session ceilings (`lifetimeMs`, `maxHttpAttempts`, `requestTimeoutMs`) as plain numbers; owner, lane and the four purpose labels; the fixed endpoint label `SOLANA_RPC_URL (redacted)`; component versions (commit identifiers); dependency digests `{ acquisitionManifestSha256, bootstrapManifestSha256 \| null }`. |
| `operation.json`        | `CPMM_HISTORY_OPERATION`      | The collector result's recorded claims: `outcome`, `failures` (in order), `usable`, `startedAtMs`, `decidedAtMs`; the session stop reason read by the sealer's caller after the decision (or `null`); the recorded `bootstrap` analysis or `evidence` exactly as returned (including `providerAssumptions`, `unresolvedUncertainties` and `nonCertifications`). Kept apart from anything verification computes.                                                                                                                                                                                                                                                                                  |
| `requests.json`         | `CPMM_HISTORY_REQUESTS`       | Every owned request slot in creation order (§9 item 2): `kind`, `jsonRpcId`, `timeoutMs`, `maxResponseBytes`, `dispatchedSeq` (or `null`), and `disposition` (`CLAIMED`, `UNCLAIMED:<reason>` or `DECLINED:<code>` for a queued request the session declined). Also the claimed index `[{ seq, path }]` and `unclaimedDispatches` exactly as recorded.                                                                                                                                                                                                                                                                                                                                           |
| `session-ledger.json`   | `CPMM_HISTORY_SESSION_LEDGER` | The session ledger window the collector read (§9 item 3): `startLength`, `endLength`, every entry in it with exactly the `LEDGER_FIELDS` (owned and unrelated: unrelated entries carry only lane, owner, purpose, seq and timing fields, never URLs or bodies), and counts by lane, owner and purpose. For an enumeration with a `BOOTSTRAP_PAGE` anchor, also the bootstrap's own ledger entry as read from the same live session at sealing.                                                                                                                                                                                                                                                   |
| `exchanges/<seq6>.json` | `CPMM_HISTORY_EXCHANGE`       | One per claimed exchange, `seq` zero-padded to six digits: `kind`, the frozen `entry`, `requestBody` and `body` as sealed payloads (§3), `bodyState`, `observedBodyBytes`, `maxResponseBytes`. Response headers are not retained (the analyzers do not read them).                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `report.json`           | `CPMM_HISTORY_REPORT`         | File digests (path, bytes, SHA-256) of every file above, the payload summary `{ stored, redacted, withheld, omitted }`, `credentialsRecorded: false`, `endpointUrlsRecorded: false`, the non-certification flags (all `false`), and `reanalysis: { status: "NOT_EVALUATED_AT_SEALING" }`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `history-manifest.json` | `CPMM_HISTORY_MANIFEST`       | Written **last**: `kind`, `version`, `bundleId`, `operation`, `evidenceSchemaVersion: 1`, component versions, dependency digests, and the sorted file list `[{ path, bytes, sha256 }]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**Never persisted**: endpoint URLs, credentials, request or response headers, filesystem paths, environment values, raw exception text.

**Interrupted operations** are sealed like any other decided result: a cancelled, deadline-expired, session-stopped or `CLEANUP_UNSETTLED` operation produces a bundle whose `operation.json` carries its failures, with every claimed exchange and every unclaimed or declined request listed. A process that dies before the collector decides leaves **no** bundle; stage B then reports the history as missing. Slice 2 adds no write-ahead record.

## 3. Sealing rules (stage A)

- **Helpers**: the accepted `deriveEvidenceSecrets`, `sanitizeEvidenceBytes` and `EVIDENCE_SANITIZER_LIMITS` from `evidence-credential-sanitizer.ts`, used exactly as the observation and retrospective sealers use them. The observation sealer's private payload, rendering and safe-input helpers (`payloadSealer`, `copyPlain`, `exactRecord`, `scanRendered`) are **ported** into the new module with a provenance note, not imported, so no accepted module changes in stage A.
- **Order**: validate every input, sanitize every payload, render every file and residue-scan every rendered file **before** any write. Any refusal happens with no directory created.
- **Payload states** (the observation sealer's `SealedPayload` shape, unchanged): `ORIGINAL` (stored, not redacted), `REDACTED` (stored with markers; `redactions > 0`), `WITHHELD` (not stored; `withheldReason`), or `OMITTED` (not stored; size or form). A `PARTIAL_OVERFLOW` body is sanitized with `partial: true`. Request bodies and complete JSON bodies use `{ partial: false, parseJson: true }`.
- **Residue scan**: every rendered file, including the report and manifest, is rescanned with the sanitizer; any residue refuses the seal (`SEAL_REFUSED:RESIDUAL_CREDENTIAL:<file>`).
- **Writes**: the parent directory is created if needed, the bundle directory itself only exclusively (`mkdirSync` without `recursive`; an existing directory is `OUTPUT_DIRECTORY_EXISTS`); every file with flag `wx`; the manifest last; the first write failure stops everything with no retry and reports the files already written (no manifest among them).
- **Bounds** before reading or allocating from any input: at most 6 exchange files, each sealed file at most `EVIDENCE_SANITIZER_LIMITS.maxPayloadBytes`, plain-data node and depth budgets as in the observation sealer.
- **Input checks before sealing**: the result is a frozen collector result of the stated operation; every claimed exchange's `seq` appears exactly once in the supplied ledger window with identical `LEDGER_FIELDS`; the plan inputs equal the inputs the result echoes (§9 item 1); and the acquisition dependency verifies (§5). Any mismatch refuses the seal with a fixed code. Sealing never repairs, reorders or drops evidence.

## 4. Verification results (stage A)

`verifyCpmmHistoryEvidence(dir, options)` reads only the bundle directory and the dependency directories passed in `options`. It returns four separate results, and never derives one from another's recorded claim.

1. **`integrity`** `{ ok, problems }`: directory safety (no symbolic link, no unlisted entry, depth and entry bounds), manifest bounds and shape, every listed file present with matching size and SHA-256, file kinds and versions, exact key sets, payload consistency (stored digest and size, base64 canonical form). Failure here stops every later result at `NOT_EVALUATED`.
2. **`dependencies`** `{ acquisition, bootstrap }`, each `BOUND`, `MISSING_DEPENDENCY` (directory not supplied or unreadable), `DIGEST_MISMATCH`, `DEPENDENCY_INVALID` (its own verifier fails) or `NOT_APPLICABLE` (bootstrap, for a `LEDGER_RECORD` anchor or a bootstrap bundle). See §5.
3. **`reanalysis`** `{ status, findings }`, status `REPRODUCED`, `MISMATCH`, `LIMITED_BY_REDACTION`, `MISSING_EVIDENCE` or `NOT_EVALUATED`. See §6.
4. **`usability`** `{ usable, reasons }`: `usable` is true only when integrity is ok, every applicable dependency is `BOUND`, reanalysis is `REPRODUCED`, the recorded failures are empty, and the **reproduced** evidence is usable. Never read from the recorded `usable`.

Plus `sealedClaims` (what `operation.json` and `report.json` say, quoted apart), `manifestSha256` (of the exact bytes read) and the literal flags `isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`, `notificationCompletenessEstablished`, `quietWindowEstablished`, `qualificationEligible`, `replayableCaptureEstablished` and `admissionEligible`, all `false` in every outcome.

## 5. Dependency binding (stage A)

- **Acquisition** (required for both operations): the plan's `acquisitionManifestSha256` must equal the SHA-256 of the manifest bytes read from the supplied `acquisitionDir`, and `verifyCpmmPoolAcquisitionForBinding(acquisitionDir)` must return `VERIFIED` and `ACQUIRED_REPRODUCED` with a context. Its target must equal the binding, and every reproduced account's slot (which acquisition verification already requires to equal the sealed report's `contextSlot`) must equal the plan's `acquisitionContextSlot`. The slice 1 supplied assertion thus becomes a bound fact here. At sealing the same check runs first; a failure refuses the seal (`SEAL_REFUSED:ACQUISITION_BINDING:<code>`).
- **Bootstrap** (enumeration with a `BOOTSTRAP_PAGE` anchor only): the plan's `bootstrapManifestSha256` must equal the digest of the supplied `bootstrapDir`'s manifest; that bundle must itself verify with integrity ok, acquisition `BOUND` to the **same** acquisition digest, reanalysis `REPRODUCED`, no recorded failures, and a reproduced `BOOTSTRAP_ANCHOR` whose claim equals the enumeration's anchor field for field (`signature`, `slot`, `blockTimeSec`, `bootstrapSeq`). The bootstrap's ledger entry recorded in the enumeration bundle must equal the bootstrap bundle's entry for that `seq` field for field, and every enumeration `seq` and `jsonRpcId` must be greater than the bootstrap's. These show consistency with one session; they do not prove session identity (§10).
- **`LEDGER_RECORD` anchors** remain a supplied assertion in stage A (`dependencies.bootstrap: NOT_APPLICABLE`). Stage B checks them against the linked observation's ledger (§7).

## 6. Offline re-analysis (stage A)

Re-analysis uses the accepted slice 1 analyzers on reconstructed `CpmmHistoryExchange` values. It never calls a session, fetch, clock or timer.

- **Reconstruction**: an exchange can be reconstructed only when both its request body and its response body (when one was read) are `ORIGINAL`. A `REDACTED`, `WITHHELD` or `OMITTED` payload makes that exchange unavailable: reanalysis is `LIMITED_BY_REDACTION` and cannot reach `REPRODUCED` (B11). A `PARTIAL_OVERFLOW` body is reconstructed from its stored prefix only when that prefix is `ORIGINAL`.
- **Byte accounting and chronology**: every retained exchange, not only the analysed prefix, passes the exported `cpmmHistoryExchangeIntegrity(exchange, previous)` (§9 item 4) in seq order. A failure is `MISMATCH:EXCHANGE_<seq>:<code>`.
- **Sequence ownership**: claimed seqs are unique and increasing; each appears exactly once in the ledger window with identical `LEDGER_FIELDS`; every request with `dispatchedSeq` is either claimed or listed unclaimed with a reason consistent with that ledger entry (`NOT_SETTLED` only when its `completedAtMs` is `null` or it is absent); declined requests have no ledger entry; `jsonRpcId`s are unique and increasing in request order; owned entries carry owner `FLOW`, lane `SOLANA_RPC` and the purpose of their kind.
- **Analysis**: the bootstrap is re-run with `analyzeCpmmBootstrap(binding, exchange)`; the enumeration with `analyzeCpmmEnumeration({ binding, anchor, acquisitionContextSlot, exchanges })` over exactly the recorded `evidence.exchangeSeqs` prefix. The result must equal the recorded analysis field for field (outcome, cutoff outcome and detail, cutoff, anchor witness, every classified record, time order, null-time count, request and page counts). Re-analysis must also agree with the recorded result's step: the prefix must be what the analyzer requests next at each step (no exchange the analyzer would not have asked for).
- **Recorded failures** are not re-derived (they depend on clocks, signals and session state at run time); they are reported under `sealedClaims` and block usability.
- **Window rules** (optional): `options.windows` (owner input, `[{ windowStartMs, windowEndMs }]`) are evaluated with `evaluateCpmmHistoryWindow` against the **reproduced** evidence only, and returned per window (`COVERED` with members, `WINDOW_NOT_COVERED`, `AMBIGUOUS_TIMESTAMP`, `TIME_ORDER_CONTRADICTION` or `EVIDENCE_NOT_USABLE`). They reconcile nothing.

## 7. Observation linkage (stage B)

- **New schema 4** in `CPMM_EVIDENCE_SCHEMA_POLICIES`: acquisition-bound, v1-capable (as schema 3), plus history links. Schemas 1, 2 and 3 are unchanged: their files, sealing paths, verification and outcomes stay byte-for-byte as now, and every historical bundle verifies exactly as before (tested against synthetic schema 1–3 bundles and, optionally and skipped when absent, the local sealed captures).
- **What schema 4 adds**: one new file, `history-links.json` (kind `CPMM_OBSERVATION_HISTORY_LINKS`), listed in the manifest, containing `[{ role: "BOOTSTRAP" | "ENUMERATION", manifestSha256 }]` (at most one of each). No path is stored. The sealer input gains optional `historyDirs: { bootstrap?, enumeration? }`; each directory is verified with stage A's verifier before any write, and only its manifest digest is persisted.
- **Seal-time refusal** (`SEAL_REFUSED:HISTORY_LINK:<code>`): a linked history bundle that fails integrity, binds a different acquisition digest than the observation, or names a different pool binding.
- **Verification**: `verifyCpmmObservationEvidence(dir, { ..., historyDirs })` adds a separate `historyLinkage` result, only for schema 4 and only after observation integrity passes; it never changes observation integrity, retention or rederivation. Per role: `LINKED`, `MISSING_DEPENDENCY`, `DIGEST_MISMATCH`, `DEPENDENCY_INVALID` or `CONTRADICTED`, with fixed-code findings:
  - the history bundle's acquisition digest equals the observation's;
  - every history `seq` that falls inside the observation's session-ledger window appears there exactly once with identical `LEDGER_FIELDS`, and the observation's other-exchange counts for each `CPMM_HISTORY_*` purpose equal the number of such seqs; seqs outside the window are reported as `OUTSIDE_OBSERVATION_WINDOW`, not as a contradiction;
  - for a `LEDGER_RECORD` anchor, the observation ledger record at `ledgerSequence` exists with the same signature and `verifiedSlot`, and the same `verifiedBlockTimeSec` when the claim carries one; otherwise `CONTRADICTED:LEDGER_ANCHOR`.
- **Usability** stays per bundle: a linked history's usability is the stage A result; linkage only says whether the bundles belong together. Nothing in stage B reconciles, promotes or qualifies.

## 8. Result separation

| Result           | Computed from                                          | Can be true while another is false |
| ---------------- | ------------------------------------------------------ | ---------------------------------- |
| `integrity`      | bundle bytes only                                      | yes                                |
| `dependencies`   | supplied dependency directories and their verifiers    | yes                                |
| `reanalysis`     | reconstructed original bytes and the slice 1 analyzers | yes                                |
| `usability`      | the three above plus recorded failures                 | no: requires all                   |
| `historyLinkage` | observation and supplied history bundles (stage B)     | yes                                |

All qualification flags remain literal `false` in every combination.

## 9. Missing collector metadata and hooks (stage 0, proposed only)

The slice 1 result is close to sufficient. These are the exact gaps, each with the smallest additive change. None changes a request, limit, decision rule or outcome.

1. **Operation inputs are not echoed.** The result has no `deadlineMs`, no anchor claim when `evidence` is `null` (for example after a cancellation before analysis), and no `acquisitionContextSlot` or binding. The sealer could take them from its caller, but then nothing shows the collector used them. **Change**: add a frozen `inputs: { binding, acquisitionContextSlot, anchor: CpmmAnchorClaim | null, deadlineMs: number | null, signalSupplied: boolean }` to every result (usage refusals: `deadlineMs: null`).
2. **Declined and per-request facts are not retained.** A queued request declined by its sticky refusal consumed a `jsonRpcId` but appears nowhere, and no request records its `timeoutMs`. **Change**: add `requests: readonly { kind, jsonRpcId, timeoutMs, maxResponseBytes, dispatchedSeq: number | null, disposition }[]` in creation order, built from the owned slots at the decision boundary (reads only).
3. **The ledger window is not identified.** The collector reads `getLedgerSince(ledgerStart)` at the decision but returns neither bound, so a sealer cannot prove it sealed the same window. **Change**: add `ledgerWindow: { startLength: number, endLength: number }` from the values the collector already reads.
4. **Integrity checks are private.** Verification must apply the same accounting and chronology rules to retained exchanges the analyzer never consumed. **Change**: export the existing `exchangeIntegrity` as `cpmmHistoryExchangeIntegrity` unchanged (and `capFor` as `cpmmHistoryResponseCap`).
5. **Session stop reason**: not needed in the result; the sealer's caller reads `session.getStopReason()` after the decision and records it as a caller fact (§2).
6. **Same-session bootstrap entry**: not needed in the collector; the sealer's caller reads it from the live session ledger at sealing (§2, §5).

Stage 0 tests: each new field for success, every failure class and usage refusals; frozen; no change to any existing assertion; targeted reversions.

## 10. Limitations (explicit)

- **Provider-relative** throughout: re-analysis reproduces what the stored bytes say, not on-chain truth or index completeness (slice 1 §13 and §8.38.31 §5 unchanged).
- **Supplied evidence offline**: a sealed bundle shows internally consistent bytes, timestamps and ledger entries; it cannot prove they were what a provider sent or that two bundles came from one session.
- **Redaction limits replay**: any redacted, withheld, omitted or partial-unoriginal payload makes re-analysis `LIMITED_BY_REDACTION`, never `REPRODUCED`.
- **No write-ahead**: a crash before the decision leaves no history bundle.
- **Not wired**: no run, CLI or operator path seals or links history in slice 2.

## 11. Synthetic tests (planned; portable, offline guard, no `data/` input)

**Stage A** (`cpmm-history-evidence.test.ts`, built on the accepted synthetic fixture and synthetic acquisition bundles sealed into temporary directories):

- **E01** Happy enumeration and bootstrap: sealed, verified, every result positive, exact file set and manifest-last order (writer spy).
- **E02** Exclusive writes: an existing directory refuses; an injected write failure leaves no manifest and reports the written files; no retry.
- **E03** Tampering, one case each: a changed byte in any file, a changed manifest digest, an unlisted file, a missing file, a symbolic link, a reordered exchange, a renumbered `seq`, an edited `LEDGER_FIELDS` value, an edited recorded outcome (integrity passes, reanalysis `MISMATCH` or usability false as applicable).
- **E04** Missing or wrong dependencies: no `acquisitionDir`, a different acquisition bundle, a failing acquisition bundle, no `bootstrapDir`, a bootstrap bundle with a different claim, seq or acquisition digest.
- **E05** Interrupted operations: cancellation, deadline, session stop and `CLEANUP_UNSETTLED` results seal with retained claimed exchanges and explicit unclaimed and declined requests; never usable.
- **E06** Redaction: a credential in a page, cutoff or request body is redacted or withheld; the bundle seals, re-analysis is `LIMITED_BY_REDACTION`, never `REPRODUCED` or usable; a residual credential in any rendered file refuses the seal.
- **E07** Re-analysis catches what the slice 1 analyzer catches: byte accounting, chronology, pacing, sequence ownership, request mismatch, an extra exchange the analyzer would not have requested.
- **E08** Windows: covered, not covered, ambiguous and contradiction cases over reproduced evidence only.
- **E09** Flags literal `false`; no URL, header, path or credential in any file; importing is inert.

**Stage B** (`cpmm-pool-observation-evidence.test.ts`):

- **L01** Schemas 1–3 unchanged: existing tests untouched and passing; a schema 1–3 bundle never reads `historyDirs`.
- **L02** Schema 4 links by digest: linked, missing directory, digest mismatch, invalid history, different acquisition, contradicting ledger entry, wrong other-exchange counts, seqs outside the window, `LEDGER_RECORD` anchor confirmed and contradicted.
- **L03** Seal-time refusals write nothing.

Validation as established: regressions shown failing before each fix, targeted mutations and reversions, TypeScript, ESLint, Prettier, the affected suites under the offline guard, full grouped verification, and the real pin check.

## 12. Runner-pin impact

- Stage 0 and stage B modify files already allowed by exact path as additions since the reviewed runner (`CpmmWitnessedHistory.ts`, `cpmm-pool-observation-evidence.ts` and their tests): no pin change.
- Stage A adds `backend/src/scripts/cpmm-history-evidence.ts` and `.test.ts`: two exact-path additions with near-miss refusal tests, in their own commit. `REVIEWED_RUNNER_COMMIT` and every reviewed blob entry are preserved.
- `scripts/vitest.cpmm-scripts.config.ts` gains the new test by name (outside the pinned surface).

## 13. Review questions

1. One bundle per operation, with the bootstrap sealed on its own (§1), or one bundle for both operations?
2. Unrelated session-ledger entries in `session-ledger.json` (§2): retain their non-sensitive fields as proposed, or only counts?
3. Stage 0 field names and shapes (§9), in particular `requests[].disposition`.
4. Schema 4 as a new file `history-links.json` (§7) rather than new fields in an existing file.
