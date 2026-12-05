# Step 7 CPMM Security Evidence Sealing Contract (Stage 4b, Revision 3, Implemented, For Review)

**Status**: implemented offline, for independent review of the implementation (§15). Revision 2
(`ca9a85c843c3bf377e12c2551fe894f126d4a8b4`) was accepted for offline implementation with six
decisions, recorded below and applied in this revision. Nothing is wired into a run or
authorized: no retrieval, profile, limit or operator path uses the new module. It builds on
Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md),
implementation accepted through `6916c4857b7b5738c2fd4b718e83fda2a37372c2` and integrated on
`main` at `a8ea43e4b016f48482f34849067605a234052c9d`). No request, credential load, profile,
limit, component pin, dependency, capture, operator packet, wallet or historical-evidence change
is part of this slice or of this document. Every qualification and admission flag stays `false`.
Capture `cpmm-active-window-04` is not qualified retroactively (§13).

**Revision 2** answers the review of `c066234eaf10afddaddb8991a64aaf312cbc3983`:

1. component-aware response handling: transparent jsonParsed mint data is retained when clean
   (including Token-2022 negative controls), opaque encoded bytes keep decoded scanning and
   whole-response withholding, and no error envelope is exempted beyond one narrow numeric-only
   form (§10.1-§10.2);
2. complete transport-consistency rules (serialization and pacing across adjacent lane entries,
   unrelated ones included; LP request identity; response limits, byte counts, overflow and
   `NOT_READ` fields from original counts; missing timing reported apart), each classified for
   sealing and verification (§6.3-§6.5);
3. contradictions provable from metadata are kept when a payload is unavailable; only
   body-dependent conclusions are limited (§9.4), and the summary table is reconciled (§9.6);
4. the executable sequence and interfaces from capture to verification (§3);
5. canonical JSON encoding of BigInt-valued constants and the pinned LP mint seed literal (§5.2).

**Revision 3** applies the review decisions on revision 2 and records what the implementation
settled:

1. **T6** requires a valid, non-null completion timestamp for every observed exchange; a
   completion before dispatch is L4, sealed as received and reported at verification as
   `MISMATCH:LEDGER_L4:<seq>`, which blocks the scoped result (§6.2, §6.5; regression in §12).
2. **PARTIAL comparison** follows Stage 4a's conditional provenance shape: a legitimate
   body-dependent negative may carry `provenance: null`, which is neither invented nor treated as
   a contradiction; exposed timing (and, for LP, `requestId` and `httpStatus`) is compared with the
   ledger; unknown body-dependent facts stay limited (§9.4).
3. **N1 accepted**: the narrowly defined numeric, boolean or `null` `error.data` object is
   transparent; its keys are still sanitized and base64-scanned (§10.1).
4. **N2**: chronology stays `MISMATCH`, described as inconsistent, untrusted timing, without any
   implication that the evidence is malicious (§6.5, §13).
5. **N3**: Stage 4c must bind the session limits to the reviewed profile identifier and limits
   digest, and Q checks that binding; Stage 4b keeps labelling them supplied (§5.1, §13).
6. **T3** stays open and `securityRequirementsComplete` literal `false`; the §9.7 summary table now
   agrees with the detailed rules that allow limited optional-provider evidence.

Implementation clarifications are listed in §15.2.

**Review decisions (accepted)**: standalone bundles; the proposed purpose labels; one exchange
per component; active-window linkage deferred; the current mint request kept, with both slots
reported and no additional slot coherence claimed; T3 open and `securityRequirementsComplete`
literal `false`; a bounded, single-pass canonical-base64 scan for provider JSON (§10.3).

**Purpose**: make one CPMM security evaluation durable and independently checkable. Stage 4a
evaluates caller-supplied evidence in memory; nothing records which requests were sent, what came
back, when, or whether a later reader would reach the same LP and authority result. Stage 4b adds
the smallest sealer and read-only verifier for that evidence. Retrieval inside a run, profiles and
limits stay in Stage 4c; combined qualification stays in its later slice (Q).

**Reviewed inputs**:

- Stage 4a, accepted: `RaydiumCpmmLpEvidence.ts` (`CPMM_HOLDER_BURN_ONLY_V1`, policy
  `CPMM_LP_EVIDENCE_POLICY_V1`, upstream `b3187ae`, strict guards, PDA LP mint, genuineness and
  binding checks) and `CpmmPaperSecurityContext.ts` (per-component dispatch and completion times,
  canonical SPL Token, scope `LP_AND_MINT_AUTHORITIES_ONLY`, `securityRequirementsComplete`
  literal `false`, owned and deep-frozen results).
- Acquisition evidence (`scripts/cpmm-pool-acquisition-evidence.ts`): bounded input graph, exact
  regenerated request bodies, payload states, the decoded-base64 scan
  (`responseContainsOpaqueOrSensitiveAccounts`, which withholds any `data` value that is not a
  base64 tuple, and so would withhold a normal jsonParsed mint response), the binding export,
  exclusive writes.
- History evidence (`scripts/cpmm-history-evidence.ts`, slice 2 contract §1-§8): one bundle per
  operation, owned and unrelated ledger entries, recorded claims kept apart from verification,
  separate verification results, status precedence, `LIMITED_BY_REDACTION`.
- Observation and active-window result evidence: manifest-digest linkage only, no stored paths,
  roles with absence reasons, runtime observations kept apart from facts verified after capture.
- The credential sanitizer (`scripts/evidence-credential-sanitizer.ts`), which by its own header
  does not detect credentials "transformed by other encodings (base64, hex, compression)".
- `PaperRequestSession`: per-lane serialization (a lane's next dispatch waits until the previous
  exchange on that lane has completed and recorded `completedAtMs`) and per-lane dispatch-to-
  dispatch pacing (`SOLANA_RPC` at least `2,500 ms`); `seq` assigned at dispatch; bounded body
  reads that retain exactly `maxResponseBytes` bytes on overflow; observer evidence with
  `bodyState`, `body`, `observedBodyBytes` and `maxResponseBytes` (`url` and headers are never
  retained here).

## 0. Decisions in brief

| Id      | Decision                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **B1**  | One new module, `backend/src/scripts/cpmm-security-evidence.ts`: capture, a shared builder, a claim projection, a synchronous sealer, an asynchronous read-only verifier and a binding export. Nothing else changes (§2, §3).  |
| **B2**  | One standalone bundle per security evaluation, at most one exchange per component (LP batch, mint account, RugCheck, bundler), no dependencies on other bundles (§4, §11). Accepted.                                           |
| **B3**  | Stage 4a inputs are built only from owned raw exchanges and their ledger entries by one builder, used by the run and by the verifier on bytes reconstructed from the bundle. The run never reads a bundle (§3, §7).            |
| **B4**  | Target, `D` and slot floor are recorded as supplied inputs with provenance labels; Q binds them to the active window (§5.1).                                                                                                   |
| **B5**  | Evaluator constants are recorded in a canonical JSON form (BigInt as `{ "$bigint": "<decimal>" }`, sorted keys) and compared in that form; the LP mint seed is a documented pinned literal (§5.2).                             |
| **B6**  | The run's Stage 4a result is a recorded claim, kept apart and never used to fill anything; the verifier recomputes and compares (§8.3, §9.4).                                                                                  |
| **B7**  | Transport consistency is checked from original counts and the whole ledger from `seq` 1: response limits, byte counts, overflow prefix, `NOT_READ` fields, LP request identity, per-lane serialization and pacing (§6).        |
| **B8**  | Separate integrity, retention and recomputation results, a transport sub-result that lists contradictions and missing timing apart, and a scoped LP and authority result derived from all of them (§9).                        |
| **B9**  | When a body is unavailable, conclusions Stage 4a draws before reading a body are still established and compared; only body-dependent conclusions are limited. Any provable contradiction blocks the scoped result (§9.4).      |
| **B10** | Component-aware credential handling: transparent jsonParsed mint data retained when clean; opaque encoded bytes decoded and scanned, withholding the whole response on any finding; bounded base64-string scan for JSON (§10). |
| **B11** | `securityRequirementsComplete` stays literal `false` while T3 is undecided; both LP and mint context slots are reported with `slotCoherence: "NOT_CLAIMED"` (§9.7).                                                            |
| **B12** | Active-window linkage, retrieval, profiles and combined qualification are out of scope (§11, §14).                                                                                                                             |

## 1. What exists and what is missing

| Need                         | Exists                                                                                    | Missing (this slice)                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| LP and authority evaluation  | Stage 4a modules, pure and offline                                                        | Nothing; reused unchanged                                                                      |
| Retained requests, responses | Acquisition and history sealers, each for its own requests                                | A bundle for the four security exchanges, with ledger ownership, transport checks and timing   |
| Credential protection        | Sanitizer; acquisition's decoded-base64 scan (private, base64-only, withholds jsonParsed) | Component-aware handling for the LP batch, the jsonParsed mint account and provider JSON       |
| Independent re-derivation    | Acquisition and history verifiers                                                         | Recomputation through Stage 4a from reconstructed raw exchanges, compared with the run's claim |
| Binding for later slices     | `checkCpmmLpResultBinding` (in memory only)                                               | A credential-free, digest-bound export a later slice can consume                               |
| Retrieval inside the run     | None                                                                                      | Stage 4c (not here)                                                                            |

## 2. Scope

**In Stage 4b** (one implementation commit series, then a separate pin-allowance commit):

- `backend/src/scripts/cpmm-security-evidence.ts` (new) and `cpmm-security-evidence.test.ts`
  (new), with the interfaces in §3.
- Exact entries for the test in `scripts/vitest.cpmm-scripts.config.ts` (asserted in
  `scripts/verify-isolated.test.mjs`).
- Pin allowances (separate commit): the two new paths, exactly, in
  `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusals in the handoff test.
- Documentation: an implementation record in this contract, the assessment and the runbook.

**Unchanged**: both Stage 4a modules, `PaperCandidateSecurityContext.ts`, the mint parser, the
pool-state adapter, the sanitizer, `PaperRequestSession`, the acquisition, history, observation,
reconciliation and active-window result modules, every profile, limit, component pin, dependency
and operator script. Private helpers needed from accepted modules (bounded graph copy, payload
sealer, the decoded-base64 tuple scan, directory safety, residue scan) are **ported** with a
provenance note, not imported, as the history sealer did. The ported tuple scan is extended only
inside the new module (§10); the acquisition module keeps its own behavior.

## 3. Executable sequence and interfaces

### 3.1 Sequence

```
Stage 4c run (later slice)                        Stage 4b module (this contract)
--------------------------                        -------------------------------
PaperRequestSession.dispatch(...)
  onExchangeComplete(evidence)  ----------------> captureCpmmSecurityExchange(component, evidence)
                                                    owned raw exchange, in memory only
at D:                           ----------------> buildCpmmSecurityEvaluationInput(...)   (sync, pure)
  await evaluateCpmmPaperSecurityContext(params)    Stage 4a, unchanged
  the run uses the result (paper only)
after D:                        ----------------> sealCpmmSecurityEvidence(...)           (sync)
                                                    raw exchanges + ledger from seq 1 + runtime result
any time later, any process:    ----------------> await verifyCpmmSecurityEvidence(dir)
                                                    read -> integrity -> reconstruct raw exchanges
                                                    from retained original bytes -> same builder
                                                    -> Stage 4a -> compare with the recorded claim
```

- The run's evaluation depends only on in-memory raw exchanges. It never reads, waits for or
  depends on a sealed bundle; a seal failure never changes the runtime result (Stage 4c records
  it).
- The sealer consumes the same raw exchanges and the runtime result; it never evaluates.
- The verifier never uses runtime state. It reconstructs the same raw representation from
  retained original bytes; when every payload is `ORIGINAL`, the reconstructed raw exchanges are
  deep-equal to the captured ones (tested, §12 SV16).

### 3.2 Interfaces

```ts
type CpmmSecurityComponent = "LP_BATCH" | "MINT_ACCOUNT" | "RUGCHECK" | "BUNDLER";

/** Owned copy of one observed exchange. No URL, method or headers. */
interface CpmmSecurityRawExchange {
  readonly component: CpmmSecurityComponent;
  readonly entry: PaperRequestLedgerEntry; // copied, as completed
  readonly requestBody: string | null; // JSON-RPC body; null for the two GET providers
  readonly bodyState: "COMPLETE" | "PARTIAL_OVERFLOW" | "NOT_READ";
  readonly body: Uint8Array | null; // owned copy of the bytes the session retained
  readonly observedBodyBytes: number | null;
  readonly maxResponseBytes: number;
}
type CpmmSecurityComponentSlot =
  | CpmmSecurityRawExchange
  | { readonly absent: "NOT_REQUESTED" | "DECLINED" };
interface CpmmSecurityRawEvidence {
  readonly lp: CpmmSecurityComponentSlot;
  readonly mintAccount: CpmmSecurityComponentSlot;
  readonly rugCheck: CpmmSecurityComponentSlot;
  readonly bundler: CpmmSecurityComponentSlot;
}

/** Sync. Checks the method for the component (POST for RPC, GET for providers), then copies. */
function captureCpmmSecurityExchange(
  component: CpmmSecurityComponent,
  observed: PaperRequestExchangeEvidence,
): { ok: true; exchange: CpmmSecurityRawExchange } | { ok: false; code: string };

/** Sync, pure, deterministic. Never mutates or freezes its input. */
function buildCpmmSecurityEvaluationInput(input: {
  target: { poolAddress: string; candidateMint: string };
  decisionTimeMs: number;
  minimumContextSlot: number;
  evidence: CpmmSecurityRawEvidence;
}):
  | {
      ok: true;
      params: CpmmPaperSecurityParams; // exactly what Stage 4a receives
      preconditions: {
        lpRequestIdentity: "MATCHES" | "MISMATCH" | "NOT_APPLICABLE";
        mintRequestIdentity: "MATCHES" | "MISMATCH" | "NOT_APPLICABLE";
      };
    }
  | { ok: false; code: string };

/** Pure fixed projection of a Stage 4a result (§8.3); used by the sealer and the verifier. */
function projectCpmmSecurityRuntimeClaim(result: CpmmPaperSecurityResult): CpmmSecurityRuntimeClaim;

/** Sync; validates, sanitizes, renders and residue-scans everything before any write. */
function sealCpmmSecurityEvidence(
  input: SealCpmmSecurityEvidenceInput, // §8.1
  write?: (fd: number, data: Buffer) => void,
): SealCpmmSecurityEvidenceResult;

/** Async (Stage 4a's LP mint derivation is async in @solana/web3.js 3.1.1). Read-only. */
function verifyCpmmSecurityEvidence(dir: string): Promise<CpmmSecurityVerification>; // §9
function verifyCpmmSecurityEvidenceForBinding(dir: string): Promise<{
  verification: CpmmSecurityVerification;
  manifestSha256: string | null; // of the bytes read, even on failure
  context: CpmmSecurityBindingContext | null; // §11
}>;
```

Also exported: `CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS` (`["data", "research", "cpmm-security"]`),
`CPMM_SECURITY_EVIDENCE_FILES`, `CPMM_SECURITY_PURPOSES`, `CPMM_SECURITY_EVIDENCE_LIMITS`,
`CPMM_SECURITY_EVIDENCE_FALSE_FLAGS`, `CPMM_SECURITY_EVALUATOR_CONSTANTS` (the canonical form,
§5.2). The verifier calls the builder through a module-private variant that marks components
whose body is unavailable (§9.4); the exported builder has no such option, so the run cannot use
it.

The builder's preconditions exist because Stage 4a cannot check them: its LP input has no
`requestedIdentity`, and its mint input does not carry the request body. Stage 4c must treat a
`MISMATCH` as blocking; the verifier reports it as a contradiction (§6.3).

## 4. Bundle model and files

- **Location**: `<projectRoot>/data/research/cpmm-security/<bundleId>/`; `bundleId` matches the
  established pattern `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (not all dots, no reserved Windows
  name). A path is used only to write or read and is never persisted.
- **One standalone bundle per evaluation** at one `D` for one pool and mint. A second evaluation
  is a second bundle; nothing is appended.
- **Components**: `LP_BATCH`, `MINT_ACCOUNT`, `RUGCHECK`, `BUNDLER`. Each is `EXCHANGE` (exactly
  one retained exchange) or `ABSENT` with `NOT_REQUESTED` (the run did not create the request) or
  `DECLINED` (the session refused it; no ledger entry). Two exchanges for one component refuse the
  seal (`SEAL_REFUSED:COMPONENT_DUPLICATED`).
- **Ledger**: the session's whole ledger from `seq` 1 at sealing time, so every owned entry's
  same-lane predecessor is retained (§6.4).
- Every file is JSON (`JSON.stringify(value, null, 2)` plus a newline) with `kind` and `version`,
  listed in the manifest except the manifest itself:

| File                         | Kind                           | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `security-plan.json`         | `CPMM_SECURITY_PLAN`           | `bundleId`; `executionContext: "PAPER_SIMULATION"`; supplied `target`, `decisionTimeMs`, `minimumContextSlot` with provenance labels (§5.1); `sessionLanes` (per lane `pacingMs` and `maxResponseBytes`, labelled `SUPPLIED_SESSION_LIMITS`); the canonical evaluator constants (§5.2); caller-supplied `componentVersions`; the purpose labels; the fixed endpoint labels; the component table (presence, absence reasons); `credentialsRecorded: false`; the false flags.          |
| `session-ledger.json`        | `CPMM_SECURITY_SESSION_LEDGER` | `startLength: 0`, `endLength`; owned entries (the components' `seq`s) with every ledger field; unrelated entries projected to `{ seq, lane, owner, purpose, dispatchedAtMs, completedAtMs }` only (no identity, JSON-RPC id, status, error, URL or body); counts by lane, owner and purpose.                                                                                                                                                                                         |
| `exchanges/<component>.json` | `CPMM_SECURITY_EXCHANGE`       | One per `EXCHANGE` component (`lp-batch.json`, `mint-account.json`, `rugcheck.json`, `bundler.json`): `component`, the ledger `entry`, the request (JSON-RPC body as a sealed payload; for the two GET providers a fixed descriptor `{ method: "GET", endpointLabel, pathTemplate }` and no URL), `bodyState`, `observedBodyBytes`, `maxResponseBytes`, `overflowExcessBytes` (overflow only), the response as a sealed payload with its `responseClass` and handling outcome (§10). |
| `lp-accounts.json`           | `CPMM_SECURITY_LP_ACCOUNTS`    | Per position `POOL`, `VAULT0`, `VAULT1`, `LP_MINT`, in request order: the requested address; when the LP response is retained `ORIGINAL` and its tuple decodes canonically, `owner`, `lamports`, `executable`, the context slot, `decodedBytes` and `decodedSha256`; otherwise `{ state: "NOT_AVAILABLE", reason }`. An index only: no account bytes are stored twice, and it is never an input to recomputation.                                                                    |
| `runtime-claims.json`        | `CPMM_SECURITY_RUNTIME_CLAIMS` | `projectCpmmSecurityRuntimeClaim(runtimeResult)` (§8.3), or `null` with `reason: "NOT_EVALUATED_BEFORE_SEAL"`. A claim, never evidence.                                                                                                                                                                                                                                                                                                                                              |
| `report.json`                | `CPMM_SECURITY_REPORT`         | File digests (path, bytes, SHA-256); payload summary `{ original, redacted, withheld, notCaptured }`; `credentialsRecorded: false`; `endpointUrlsRecorded: false`; `headersRecorded: false`; the false flags; `recomputation: { status: "NOT_EVALUATED_AT_SEALING" }`.                                                                                                                                                                                                               |
| `security-manifest.json`     | `CPMM_SECURITY_MANIFEST`       | Written **last**: `kind`, `version`, `bundleId`, `evidenceSchemaVersion: 1`, the canonical evaluator constants, component versions, and the sorted file list `[{ path, bytes, sha256 }]`.                                                                                                                                                                                                                                                                                            |

**Sealed payload** (the observation sealer's shape): `state` (`ORIGINAL`, `REDACTED`, `WITHHELD`,
`NOT_CAPTURED`), `originalBytes` and `originalSha256` (always, except `NOT_CAPTURED`), and for
stored states `storedBytes`, `storedSha256`, `encoding`, `stored`. Transport checks use
`originalBytes`, never `storedBytes` (§6.2).

**Never persisted**: endpoint URLs (including any key in a URL), request or response headers
(including `x-api-key`), filesystem paths, environment values, raw exception text, caller-supplied
credentials or anything derived from them except sanitizer markers.

**Interrupted evaluations** are sealed like any other: components the run never requested are
`ABSENT`, an unread body is `NOT_CAPTURED`, an in-flight unrelated entry keeps
`completedAtMs: null`. A process that dies before sealing leaves no bundle. Stage 4b adds no
write-ahead record.

## 5. Binding

### 5.1 Supplied inputs (recorded, not established)

| Field                | Provenance label recorded | Established by                                                                               |
| -------------------- | ------------------------- | -------------------------------------------------------------------------------------------- |
| `target`             | `SUPPLIED_TARGET`         | Q, against the acquisition and active-window result                                          |
| `decisionTimeMs`     | `SUPPLIED_DECISION_TIME`  | Q, against the active-window result's captured `D` (whose own provenance limits stay stated) |
| `minimumContextSlot` | `SUPPLIED_SLOT_FLOOR`     | Stage 4c chooses the source (acquisition slot or cutoff slot, F2); Q checks it               |
| `sessionLanes`       | `SUPPLIED_SESSION_LIMITS` | Stage 4c binds them to the reviewed profile identifier and limits digest; Q checks it (N3)   |

The sealer validates target, `D` and floor with `checkCpmmEvaluationInputs` and records them
exactly; an invalid value refuses (`SEAL_REFUSED:EVALUATION_INPUT_INVALID:<code>`). `sessionLanes`
must give every lane positive safe-integer `pacingMs` and `maxResponseBytes`, with `SOLANA_RPC`
pacing at least `2,500 ms` (the session's own rule); otherwise `SEAL_REFUSED:SESSION_LIMITS_INVALID`.
Nothing is derived from another bundle (standalone, accepted).

### 5.2 Evaluator constants: canonical form

**Canonical JSON encoding** (`canonicalConstant`, module-private, applied identically at sealing
and verification):

- `bigint` becomes `{ "$bigint": "<decimal>" }`, decimal matching `^-?(0|[1-9][0-9]{0,38})$`;
- a `number` must be finite and not `-0`; it is kept as a JSON number;
- strings, booleans and `null` are kept;
- plain objects are rewritten with keys in ascending code-unit order; arrays keep their order;
- anything else (`undefined`, functions, symbols, class instances) is an error. At module load an
  error makes the module refuse every seal and verification (`EVALUATOR_CONSTANTS_INVALID`),
  which a test pins.

The recorded constants are compared with the verifier's own canonical form after both are
serialized by `JSON.stringify` of the canonical value: byte equality, so key order in the stored
file is irrelevant but every value, type and tag must match. Any difference stops recomputation
at `NOT_EVALUATED` with `EVALUATOR_VERSION_UNSUPPORTED`.

**Imported from Stage 4a** (never retyped): `CPMM_LP_METHOD`, `CPMM_LP_POLICY_ID`,
`CPMM_LP_UPSTREAM_COMMIT`, `CPMM_LP_EVIDENCE_POLICY`, `PAPER_SECURITY_CONTEXT_POLICY`,
`CPMM_PAPER_SECURITY_SCOPE`. `CPMM_LP_EVIDENCE_POLICY` holds BigInts; its canonical form is:

```json
{
  "clockSkewToleranceMs": 0,
  "executionContext": "PAPER_SIMULATION",
  "expectedLpMintDecimals": 9,
  "id": "CPMM_LP_EVIDENCE_POLICY_V1",
  "initialUnmintedLp": { "$bigint": "100" },
  "maxEvidenceAgeMs": 15000,
  "thresholdDenominator": { "$bigint": "100" },
  "thresholdNumerator": { "$bigint": "90" }
}
```

**Pinned literal** (not imported): `lpMintSeed: "pool_lp_mint"`. Stage 4a keeps `POOL_LP_MINT_SEED`
private and it is not exported; Stage 4b does not change that. The new module declares its own
`CPMM_LP_MINT_SEED_PINNED = "pool_lp_mint"` with a provenance comment (`states/pool.rs:8` at
`b3187ae53a1b95a201f855a59024a12ca8f5b51a`) and records it as
`{ "lpMintSeed": "pool_lp_mint", "lpMintSeedSource": "PINNED_LITERAL" }`. Drift is caught by a
test, not by import: an LP mint derived with the pinned literal is accepted by Stage 4a, and one
derived with any other seed is refused (§12 SV20).

### 5.3 Component versions

`componentVersions` is a caller-supplied record of commit identifiers (`^[0-9a-f]{7,40}$`) for
`lpEvidence`, `securityContext`, `acceptedSecurityContext`, `mintParser`, `poolStateAdapter`,
`requestSession`, `sanitizer` and `securityEvidence`, as in the history bundle. Plan and manifest
must agree (integrity). The verifier checks format and agreement only; it cannot prove which code
ran (§13).

### 5.4 LP mint, positions and slots

The expected LP mint is never an input: Stage 4a derives the PDA and checks request position 3
against it. Key 0 of the LP request must equal the supplied pool (Stage 4a's adapter) and the LP
entry's `requestedIdentity` (§6.3). `lp-accounts.json` records the four positions; the verifier
recomputes it.

The mint request keeps the accepted loader's form, without a slot floor (accepted). The LP
context slot and the mint account's context slot are each reported where established;
`slotCoherence` is literal `"NOT_CLAIMED"`, and nothing in Stage 4b compares the two slots or the
mint slot with the floor.

## 6. Ledger ownership, requests and transport consistency

### 6.1 Ownership and requests

- **Labels** (accepted): owner `SECURITY`; `LP_BATCH` lane `SOLANA_RPC`, purpose
  `CPMM_LP_SECURITY_BATCH`; `MINT_ACCOUNT` lane `SOLANA_RPC`, purpose `CANDIDATE_MINT_ACCOUNT`;
  `RUGCHECK` lane `RUGCHECK`, purpose `RUGCHECK_REPORT`; `BUNDLER` lane `SOLANA_TRACKER`, purpose
  `SOLANA_TRACKER_BUNDLERS` (the last three are the accepted loader's).
- **Requests**:
  - `LP_BATCH`: `POST`, body exactly
    `{"jsonrpc":"2.0","id":<jsonRpcId>,"method":"getMultipleAccounts","params":[[<4 keys>],{"commitment":"confirmed","encoding":"base64","minContextSlot":<floor>}]}`.
  - `MINT_ACCOUNT`: `POST`, the accepted loader's body exactly,
    `{"jsonrpc":"2.0","id":<jsonRpcId>,"method":"getAccountInfo","params":[<mint>,{"encoding":"jsonParsed","commitment":"confirmed"}]}`.
  - `RUGCHECK`, `BUNDLER`: `GET`, no body; descriptor with the fixed path template
    (`/v1/tokens/{mint}/report`; `/tokens/{mint}/bundlers`) and endpoint label. The URL is never
    an input, so its host, query and any embedded key cannot be persisted.

### 6.2 Exchange transport invariants

From the session's own behavior. All byte counts are original counts (`originalBytes` of the
sealed payload, the session's `observedBodyBytes`), never stored counts, so redaction markers
cannot move a check.

| Id  | Rule                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | `maxResponseBytes` is a positive safe integer and at most the recorded `sessionLanes[lane].maxResponseBytes`                                                                                                                                                                                               |
| T2  | `bodyState` is `COMPLETE`, `PARTIAL_OVERFLOW` or `NOT_READ`                                                                                                                                                                                                                                                |
| T3  | `COMPLETE`: body present; `observedBodyBytes` a safe integer equal to the body's original length and at most `maxResponseBytes`; `entry.bodyComplete === true`; `entry.httpStatus` non-null; `entry.error === null`                                                                                        |
| T4  | `PARTIAL_OVERFLOW`: body present with original length exactly `maxResponseBytes`; `observedBodyBytes > maxResponseBytes`; `overflowExcessBytes === observedBodyBytes - maxResponseBytes` (at least 1); `entry.bodyComplete === false`; `entry.error === "RESPONSE_TOO_LARGE"`; `entry.httpStatus` non-null |
| T5  | `NOT_READ`: `body === null` and `observedBodyBytes === null`; `entry.bodyComplete === false`; `entry.error` non-null                                                                                                                                                                                       |
| T6  | `entry.completedAtMs` is a valid, non-null timestamp (a positive safe integer) for every owned exchange: the session sets it before the observer runs. Its order relative to dispatch is L4, not T6 (decision 1)                                                                                           |
| T7  | `entry.httpStatus`, when non-null, is a safe integer from 100 to 599                                                                                                                                                                                                                                       |

### 6.3 Request identity

| Id  | Rule                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | `LP_BATCH`: `entry.requestedIdentity` equals key 0 of the LP request body. Stage 4a's LP input has no `requestedIdentity`, so only Stage 4b can check this |
| I2  | `MINT_ACCOUNT`: `entry.requestedIdentity` equals `params[0]` of the mint request body (Stage 4a then checks it against the candidate)                      |
| I3  | `RUGCHECK`, `BUNDLER`: `entry.requestedIdentity` is the identity Stage 4a checks (`REQUEST_IDENTITY_MISMATCH`)                                             |
| I4  | Each JSON-RPC request body equals the body regenerated from `entry.jsonRpcId`, its keys (or mint) and the plan's floor                                     |

### 6.4 Ledger chronology (every retained entry, owned and unrelated)

For each lane, adjacent entries in `seq` order (the session serializes and paces each lane):

| Id  | Rule                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Pacing: `dispatchedAtMs[n+1] - dispatchedAtMs[n] >= sessionLanes[lane].pacingMs` (and `>= 2,500` on `SOLANA_RPC` whatever was recorded)       |
| L2  | Serialization: `dispatchedAtMs[n+1] >= completedAtMs[n]`                                                                                      |
| L3  | Missing timing: `completedAtMs[n] === null` with a later entry on the same lane; L2 is undetermined for that pair, L1 is still checked        |
| L4  | Every entry: `completedAtMs` null or at or after its own dispatch                                                                             |
| L5  | Across lanes: `seq` contiguous from 1; `dispatchedAtMs` non-decreasing in `seq` order (seq is assigned at dispatch)                           |
| L6  | Owned entries match the snapshot field for field; labels as in §6.1; no `SECURITY` entry with one of the four purposes outside the components |

### 6.5 Classification

| Rule                                              | At sealing                                                   | At verification                                                              |
| ------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Types and bounds (non-integer times, sizes, seqs) | Refuse: `SEAL_REFUSED:INPUT_INVALID`                         | Integrity failure (schema)                                                   |
| T1-T7 transport invariants                        | Refuse: `SEAL_REFUSED:TRANSPORT_INVALID:<component>:<Tn>`    | Re-checked: `MISMATCH:TRANSPORT_<Tn>:<component>`                            |
| Retained response form (R1, revision 3 review)    | Holds by construction (the sealer classifies the response)   | `MISMATCH:RESPONSE_FORM:<component>`                                         |
| I4 request structure                              | Refuse: `SEAL_REFUSED:REQUEST_STRUCTURE_INVALID:<component>` | Re-checked: `MISMATCH:REQUEST_STRUCTURE:<component>`                         |
| I1, I2 request identity                           | Sealed as received                                           | `MISMATCH:REQUEST_IDENTITY:<component>`                                      |
| I3 provider identity                              | Sealed as received                                           | Stage 4a's `REQUEST_IDENTITY_MISMATCH`, reproduced (an established negative) |
| L1, L2, L4, L5 chronology                         | Sealed as received (a clock anomaly is evidence)             | `MISMATCH:LEDGER_<rule>:<seq>` (inconsistent, untrusted timing; N2)          |
| L3 missing timing                                 | Sealed as received                                           | Listed under `transport.missingTiming`; never hides an L1 or other finding   |
| L6 ownership, snapshot, labels                    | Refuse: `SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:<code>`        | Re-checked: `MISMATCH:LEDGER_OWNERSHIP:<code>`                               |

Seal refusals are reserved for values a genuine session cannot produce or a bundle cannot
represent. A completion before dispatch is representable and is exactly the anomaly the verifier
must see, so it is sealed (decision 1); a missing or invalid completion on an observed exchange is
not (T6).

**Chronology `MISMATCH` (N2, decided)**: an L1, L2, L4 or L5 finding means the recorded timing is
inconsistent with the session's own rules and cannot be trusted for freshness or causality. It
does not mean the evidence is malicious or forged; a non-monotonic local clock in a genuine run
produces it too. It blocks the scoped result because the timing it would rely on is untrusted, not
because of any inferred intent. Every seal rule is re-checked by the verifier, which never assumes the sealer ran: a
self-consistent, re-hashed bundle that breaks one is a `MISMATCH`.

## 7. Shared builder

`buildCpmmSecurityEvaluationInput` turns raw exchanges into the exact `CpmmPaperSecurityParams`
Stage 4a receives. It never reads a caller-supplied time, status or parsed body:

| Stage 4a field                             | Source                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------- |
| LP `requestedAddresses`                    | The four keys of the LP request body                                                  |
| LP and mint `expectedRequestId`            | `entry.jsonRpcId`                                                                     |
| LP `dispatchedAtMs`, `completedAtMs`       | `entry.dispatchedAtMs`, `entry.completedAtMs`                                         |
| Token-level `timing`                       | `entry.dispatchedAtMs`, `entry.completedAtMs`                                         |
| Token-level `retrievedAtMs`                | `entry.dispatchedAtMs` (Stage 4a's equality rule holds by construction)               |
| `requestedMint`                            | `entry.requestedIdentity`                                                             |
| `httpStatus`                               | `entry.httpStatus`                                                                    |
| `bodyComplete`                             | `entry.bodyComplete && bodyState === "COMPLETE"`                                      |
| LP and mint `response`, provider `payload` | The body parsed as UTF-8 JSON when complete, with no duplicate keys; otherwise `null` |
| Absent component                           | Absent, so Stage 4a reports `EVIDENCE_MISSING`                                        |

It also returns the I1 and I2 preconditions (§3.2). A structurally impossible raw exchange (for
example a JSON-RPC component without a request body) is `{ ok: false }`; the sealer would refuse
the same exchange.

## 8. Sealing

### 8.1 Input

```ts
interface SealCpmmSecurityEvidenceInput {
  projectRoot: string; // absolute
  bundleId: string;
  target: { poolAddress: string; candidateMint: string };
  decisionTimeMs: number;
  minimumContextSlot: number;
  sessionLanes: Readonly<Record<PaperRequestLane, { pacingMs: number; maxResponseBytes: number }>>;
  componentVersions: Readonly<Record<string, string>>;
  evidence: CpmmSecurityRawEvidence; // from captureCpmmSecurityExchange
  ledger: readonly PaperRequestLedgerEntry[]; // the whole session ledger from seq 1
  runtimeResult: CpmmPaperSecurityResult | null;
  credentials: { urls: readonly string[]; additional: readonly string[] };
}
```

Credentials are supplied explicitly (RPC URLs in `urls`; the Solana Tracker key and any RugCheck
key in `additional`); nothing reads the environment or a credential file.

### 8.2 Rules

- **Order**: bound the input graph (no getters, proxies, `toJSON`, foreign prototypes or shared
  buffers), copy it, validate it (§5.1, §6.5), classify and sanitize every payload (§10), render
  every file and residue-scan every rendered file, all **before** the bundle directory exists. Any
  refusal creates nothing.
- **No evaluation**: the sealer never calls Stage 4a. It seals semantic contradictions (a stale
  component, a wrong LP mint, an identity mismatch, a clock anomaly) as received.
- **Writes** (as the acquisition and history sealers): safe ancestors, parent directories created
  if needed, the bundle directory created exclusively (`OUTPUT_DIRECTORY_EXISTS`), every file with
  flag `wx` and mode `0o600`, size checked after writing, the manifest last; the first failure
  stops everything with no retry and reports the files already written.
- **Bounds** (fixed before reading anything): four exchanges; ledger at most 4,096 entries; each
  retained body at most the sanitizer's `maxPayloadBytes`; each file at most that size; the bundle
  at most 64 MiB; the history sealer's node, depth and string budgets.

### 8.3 Runtime claim projection

`projectCpmmSecurityRuntimeClaim` keeps, in canonical JSON (§5.2):

- `status`, `target`, `decisionTimeMs`, `minimumContextSlot`;
- `lp`: `status`, `code`, `satisfied`, `bindingCodes`, `facts`, and `provenance` (`contextSlot`,
  `requestId`, `dispatchedAtMs`, `completedAtMs`, `retrievalAgeMs`, `httpStatus`) or `null`;
- `mintAuthority`, `freezeAuthority`: `status`, `code`, `passed`, and timing provenance
  (`dispatchedAtMs`, `completedAtMs`, `retrievalAgeMs`) plus the accepted provenance's `slot` and
  `tokenProgram`, or `null`;
- `tokenProgram`: `status`, `code`, `passed`, `program`;
- `rugCheck`, `bundler`: `status`, `code`, `available`, and timing provenance or `null`;
- `aggregate` verbatim.

The projection is validated against a strict schema; a value that does not fit refuses
(`SEAL_REFUSED:RUNTIME_CLAIM_INVALID`). Its genuineness cannot be shown across processes and is
not claimed (§13).

## 9. Verification

`verifyCpmmSecurityEvidence(dir)` reads only `dir`. It never writes, requests, reads the
environment or a clock, and never trusts a recorded claim to decide another result. It returns
deep-frozen values.

### 9.1 `integrity` `{ status: "VERIFIED" | "FAILED", problems }`

Directory safety (no symbolic link, no unlisted entry, entry and depth bounds); manifest bounds,
exact key set, kind, version and `evidenceSchemaVersion`; every listed file present with matching
size and SHA-256; kinds, versions, exact key sets and types of every file; plan and manifest agree
on constants and component versions; payload self-consistency (stored digest and size, canonical
base64 of stored bytes, state-specific fields). Failure stops every later result at
`NOT_EVALUATED`.

### 9.2 `retention` `{ status: "COMPLETE" | "LIMITED" | "NOT_EVALUATED", components, ledger }`

What the bundle retains, read from the bundle only: per component `ABSENT` with its reason, or
the request and response states (`ORIGINAL`, `REDACTED`, `WITHHELD`, `NOT_CAPTURED`) with the
response class and handling outcome (§10); owned and unrelated ledger counts. `COMPLETE` when
every retained request and every read response is `ORIGINAL`; otherwise `LIMITED`. Retention says
only whether evidence can be re-read, never whether it is valid.

### 9.3 `transport` `{ contradictions, missingTiming }`

The §6.2-§6.4 rules evaluated on the bundle. `contradictions` lists every `MISMATCH:TRANSPORT_*`, `MISMATCH:RESPONSE_FORM:*`,
`MISMATCH:REQUEST_*` and `MISMATCH:LEDGER_*` finding; `missingTiming` lists every L3 pair
(`SERIALIZATION_UNDETERMINED:<seq>`) and marks whether an owned entry is involved (its own
completion, or the completion of its same-lane predecessor). Both lists are always complete: a
missing time never suppresses a contradiction, and a contradiction never suppresses a missing
time.

### 9.4 `recomputation` `{ status, findings, components, recomputed }`

1. **Reconstruction**: each exchange becomes a `CpmmSecurityRawExchange` from the stored entry,
   the request's original bytes and the response's original bytes (verified against
   `originalSha256`). A response that is not `ORIGINAL` marks the component's body
   **unavailable**. A request that is not `ORIGINAL` makes the whole component unavailable: it
   gets no METADATA basis, and only its ledger timing is compared (PARTIAL basis). JSON-RPC
   request bodies hold only addresses, ids and the floor, so this is not expected.
2. **Account positions**: `lp-accounts.json` equals what the verifier derives (`MISMATCH:LP_ACCOUNTS`
   otherwise).
3. **Stage 4a**: the builder (module-private variant: an unavailable body is passed as `null`,
   exactly as the builder passes a non-JSON body), then `evaluateCpmmPaperSecurityContext` at the
   plan's target, `D` and floor.
4. **Per-component basis**:
   - **FULL**: the body is available, `NOT_CAPTURED`, or the component is `ABSENT`. Every claim
     field is compared.
   - **METADATA**: the request is `ORIGINAL`, the body is unavailable, and the recomputed code is in the component's
     metadata-decided set (below). Stage 4a reaches these codes before reading any body, so the
     whole component result holds for every possible body; every claim field is compared.
   - **PARTIAL**: the body is unavailable and no metadata-decided rule applies. Only provable
     fields are compared, and only in the shape Stage 4a can legitimately produce (decision 2):
     - the claim part must have the projection's shape (`MISMATCH:CLAIM_SHAPE:<component>`
       otherwise);
     - the claim's code must not be a metadata-decided code, since metadata shows none applies
       (checked when the request is available);
     - for LP, `bindingCodes` (fixed by the plan's target and the request) must equal the
       recomputed ones;
     - **conditional provenance**: Stage 4a attaches provenance only on some paths, so a
       legitimate body-dependent negative (for example an LP response that is not JSON, a
       RugCheck or bundler payload that is not usable, or a mint response that does not parse)
       may carry `provenance: null`. A `null` provenance is accepted as it stands: it is neither
       invented nor treated as a contradiction on its own. When provenance is present, every
       exposed ledger-derived field is compared with the ledger and `D`: `dispatchedAtMs`,
       `completedAtMs`, `retrievalAgeMs` (`D - dispatchedAtMs`) and, for LP, `requestId`
       (`entry.jsonRpcId`) and `httpStatus`. A forged timing value is therefore a `MISMATCH`
       whether the claimed result is positive or negative;
     - every other field (status, `available`, `satisfied`, `passed`, metrics, facts, LP
       `contextSlot`, the mint `slot` and `tokenProgram`) depends on the body and is retained as
       `LIMITED_BY_REDACTION`, listed under the component's `limitedFields`.
5. **Metadata-decided sets** (Stage 4a contract §4.2 steps 1-3 up to `RESPONSE_INCOMPLETE`, §6.2,
   and the accepted context's retrieval and transport checks):
   - `LP_BATCH`: `EVIDENCE_MISSING`, `RETRIEVAL_TIMES_INVALID`, `FUTURE_DATED_EVIDENCE`,
     `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`, `INVALID_TRANSPORT_METADATA`,
     `INVALID_REQUEST_METADATA`, `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`;
   - `MINT_ACCOUNT` (mint authority, freeze authority and token program): the wrapper's
     `COMPLETION_TIME_MISSING`, `RETRIEVAL_TIMES_INVALID`, `RETRIEVAL_TIME_MISMATCH`,
     `FUTURE_DATED_EVIDENCE`, `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`; the accepted
     `REQUEST_IDENTITY_MISMATCH`, `INVALID_TRANSPORT_METADATA`, `INVALID_REQUEST_METADATA`,
     `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`;
   - `RUGCHECK`, `BUNDLER`: the same wrapper codes, and the accepted `REQUEST_IDENTITY_MISMATCH`,
     `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`. `RESPONSE_NOT_JSON` and everything after it depend
     on the body and are never in a set.
   - The accepted `INVALID_RETRIEVAL_TIME` is not listed (revision 3): the CPMM wrapper refuses
     any retrieval time that is not a positive safe integer first, so the accepted context never
     reaches it. The sets are exported as `CPMM_SECURITY_METADATA_DECIDED_CODES`.

   The sets are a contract with Stage 4a's rule order, and a test pins them: every code in a set
   gives an identical component result with the original body, with `null` and with two other
   bodies (§12 SV19).

6. **Claim comparison**: the recomputed projection is compared with `runtime-claims.json` field by
   field within the basis above. A difference is `MISMATCH:CLAIM_<component>.<field>`. A `null`
   claim gives `NO_RECORDED_RESULT` (the recomputed values are still returned).
7. **Preconditions**: an I1 or I2 `MISMATCH` (§6.3) is a contradiction even when Stage 4a
   qualified the evidence.

**Example (review item 3)**: valid LP and mint evidence; the RugCheck exchange completed after `D`
and its body was withheld. The recomputed RugCheck code is `COMPLETED_AFTER_DECISION`, which is
metadata-decided, so the basis is METADATA and the whole RugCheck result (`available: false`) is
established. A claim with `available: true` is `MISMATCH:CLAIM_RUGCHECK.available`, and the scoped
result is `NOT_ESTABLISHED` (§9.7). With an equal claim, RugCheck is `REPRODUCED` and the scope is
unaffected.

**Status** per component and overall, with precedence: `MISMATCH` (any recomputation finding or
any `transport.contradictions` entry) > `MISSING_EVIDENCE` (an owned entry or exchange the claim
relies on is not retained, or `transport.missingTiming` involves an owned entry) >
`LIMITED_BY_REDACTION` (a PARTIAL basis) > `NO_RECORDED_RESULT` > `REPRODUCED`. Every finding is
listed whatever the status. Each component also reports its `basis`.

### 9.5 Established negative results versus unavailable evidence

- **Established negative**: the component's result is fully determined by retained evidence and
  is a refusal or a failed check (absent component, unread body, a metadata-decided refusal,
  Token-2022, an active authority, below threshold, an identity mismatch, stale evidence). It is
  `REPRODUCED` (FULL or METADATA basis), and the scoped result can be `ESTABLISHED` with
  `lpAndAuthoritiesSatisfied: false`.
- **Unavailable**: the result depends on a body the bundle does not hold (PARTIAL basis). It is
  `LIMITED_BY_REDACTION` and never becomes negative or positive by default. For LP or mint it
  makes the scoped result `NOT_ESTABLISHED` with reason `LP_EVIDENCE_UNAVAILABLE` or
  `MINT_EVIDENCE_UNAVAILABLE`.

### 9.6 How conditions combine (reconciled)

| Condition                                                                                | Retention     | Component recomputation                        | Scoped result                                             |
| ---------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------- | --------------------------------------------------------- |
| All read payloads `ORIGINAL`, claim equal                                                | COMPLETE      | `REPRODUCED` (FULL)                            | `ESTABLISHED` (satisfied or not, as recomputed)           |
| LP or mint body unavailable, a metadata-decided refusal applies, claim equal             | LIMITED       | `REPRODUCED` (METADATA)                        | `ESTABLISHED`, not satisfied                              |
| LP or mint body unavailable, no metadata-decided refusal                                 | LIMITED       | `LIMITED_BY_REDACTION` (PARTIAL)               | `NOT_ESTABLISHED` (evidence unavailable)                  |
| RugCheck or bundler body unavailable, a metadata-decided refusal applies, claim equal    | LIMITED       | `REPRODUCED` (METADATA) for that provider      | Unaffected                                                |
| RugCheck or bundler body unavailable, no metadata-decided refusal, provable fields equal | LIMITED       | `LIMITED_BY_REDACTION` for that provider       | Unaffected: it stays `ESTABLISHED` when LP and mint allow |
| Any provable field differs, for any component including an optional provider             | any           | `MISMATCH`                                     | `NOT_ESTABLISHED`                                         |
| Body `NOT_CAPTURED`                                                                      | COMPLETE      | `REPRODUCED` (FULL), Stage 4a's refusal        | `ESTABLISHED`, not satisfied, when LP or mint             |
| Body partial (`PARTIAL_OVERFLOW`, withheld whole)                                        | LIMITED       | `REPRODUCED` (METADATA: `RESPONSE_INCOMPLETE`) | `ESTABLISHED`, not satisfied, when LP or mint             |
| Body partial stored as an `ORIGINAL` or `REDACTED` prefix (re-sealed, digests refreshed) | any           | `MISMATCH` (`RESPONSE_FORM`)                   | `NOT_ESTABLISHED`, no binding context                     |
| Component `ABSENT`                                                                       | COMPLETE      | `REPRODUCED` (FULL), `EVIDENCE_MISSING`        | `ESTABLISHED`, not satisfied, when LP or mint             |
| Transport, request, identity or ledger contradiction                                     | any           | `MISMATCH`                                     | `NOT_ESTABLISHED`                                         |
| Missing timing involving an owned entry, no contradiction                                | any           | `MISSING_EVIDENCE`                             | `NOT_ESTABLISHED` (reason `TIMING_MISSING`)               |
| Missing timing among unrelated entries only                                              | any           | Unaffected (listed under `missingTiming`)      | Unaffected                                                |
| The claim names a component the bundle lacks                                             | any           | `MISSING_EVIDENCE`                             | `NOT_ESTABLISHED`                                         |
| An owned entry missing from a re-sealed ledger (L6)                                      | any           | `MISMATCH` (`LEDGER_OWNERSHIP`)                | `NOT_ESTABLISHED`                                         |
| Integrity `FAILED` or `EVALUATOR_VERSION_UNSUPPORTED`                                    | NOT_EVALUATED | `NOT_EVALUATED`                                | `NOT_ESTABLISHED`                                         |

An optional provider may therefore be limited while the LP and authority scope stays established,
but only when nothing provable about that provider contradicts the claim.

### 9.7 `scoped` result

```ts
{
  status: "ESTABLISHED" | "NOT_ESTABLISHED";
  reasons: readonly string[];
  scope: "LP_AND_MINT_AUTHORITIES_ONLY";
  lp: { status; code; satisfied; basis: "FULL" | "METADATA" } | null;
  mintAuthority: { status; code; passed; basis } | null;
  freezeAuthority: { status; code; passed; basis } | null;
  tokenProgram: { status; code; passed; basis } | null;
  slots: { lpContextSlot: number | null; mintContextSlot: number | null; slotCoherence: "NOT_CLAIMED" };
  lpAndAuthoritiesSatisfied: boolean;
  rugCheckRequirement: "UNDECIDED";
  bundlerRequirement: "UNDECIDED";
  securityRequirementsComplete: false;
  outstanding: ["RUGCHECK_REQUIREMENT_UNDECIDED", "BUNDLER_REQUIREMENT_UNDECIDED"];
}
```

`ESTABLISHED` requires integrity `VERIFIED`, supported evaluator constants, `LP_BATCH` and
`MINT_ACCOUNT` each `REPRODUCED` (FULL or METADATA basis), a non-null claim, an empty
`transport.contradictions`, no `missingTiming` involving an owned entry, and no `MISMATCH` or
`MISSING_EVIDENCE` finding anywhere in the bundle, optional providers included. Values come from
recomputation, never from the claim. `lpAndAuthoritiesSatisfied` is `true` only when established
and the recomputed aggregate says so; by construction a METADATA basis is always a refusal, so a
positive result always has a FULL basis. RugCheck and bundler results are reported under
`recomputation.components` and affect the scoped result only through a provable contradiction.
`securityRequirementsComplete` is literal `false` in every outcome while T3 is open.

Also returned: `sealedClaims` (plan inputs, provenance labels, session limits and the runtime
claim, quoted apart), `manifestSha256` of the bytes read, and the false flags
(`qualificationEligible`, `admissionEligible`, `strategyAdmissionEligible`,
`replayableCaptureEstablished`, `decisionTimeProvenanceEstablished`, `targetProvenanceEstablished`,
`isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`), all literal
`false`.

| Result          | Computed from                                                  | Can be positive while another is not                                                                                                                                                               |
| --------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integrity`     | bundle bytes only                                              | yes                                                                                                                                                                                                |
| `retention`     | payload states and ledger counts                               | yes                                                                                                                                                                                                |
| `transport`     | entries, original counts, request bodies, recorded lane limits | yes                                                                                                                                                                                                |
| `recomputation` | reconstructed raw exchanges, Stage 4a, the claim               | yes                                                                                                                                                                                                |
| `scoped`        | all of the above                                               | no: requires integrity `VERIFIED`, no contradiction and no missing evidence, and LP and mint `REPRODUCED`; retention may be `LIMITED` and an optional provider `LIMITED_BY_REDACTION` (decision 6) |

## 10. Credential protection

Credentials come only from `credentials` (§8.1) through the accepted `deriveEvidenceSecrets`; an
invalid credential input refuses (`CREDENTIAL_INPUT_INVALID`). No URL or header is an input.
Request bodies are sanitized as JSON. Every rendered file, including `lp-accounts.json`, the
report and the manifest, is rescanned; any residue refuses the seal with nothing written.

### 10.1 Response classes

Each component's response is handled by its class. All classes first require a complete body
(partial bodies are withheld whole; unread bodies are `NOT_CAPTURED`) that parses as UTF-8 JSON
without duplicate keys (otherwise withheld: ambiguous content). Then:

| Class                     | Component             | Opaque positions (§10.2)                                                                                                                                                   | Transparent positions                                                                                                                                                                              |
| ------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RPC_BASE64_ACCOUNTS`     | `LP_BATCH`            | Every `data` value anywhere; every `[string, <encoding>]` tuple anywhere                                                                                                   | `error.data` only when numeric-only (below)                                                                                                                                                        |
| `RPC_JSON_PARSED_ACCOUNT` | `MINT_ACCOUNT`        | Every `data` value except at `result.value.data`; every `[string, <encoding>]` tuple anywhere, including inside `parsed` and `error`; a non-jsonParsed `result.value.data` | `result.value.data` when it is exactly `{ program: string, parsed: <JSON>, space: safe integer }`, any program label (`spl-token`, `spl-token-2022` or other); `error.data` only when numeric-only |
| `PROVIDER_JSON`           | `RUGCHECK`, `BUNDLER` | Every `[string, <encoding>]` tuple anywhere                                                                                                                                | Everything else                                                                                                                                                                                    |

- **Numeric-only `error.data`** (N1, accepted): a plain object whose values are all finite
  numbers, booleans or `null` (for example `{ "contextSlot": 123 }`) is transparent. Its values
  contain no string, so there is nothing to decode; its **keys** are still strings and undergo
  the JSON sanitizer and the base64-string scan (§10.3) like every other key. A `[string, label]`
  tuple at `error.data` is an opaque position: it is decoded and scanned (§10.2), withholding the
  whole response on any finding or undecodable label, and retained when clean, as in the
  acquisition sealer. Any other `error.data` shape (a string, a nested object, an array that is
  not a tuple) is opaque and withholds the whole response. No other part of an error envelope is
  exempt.
- **Transparent** means retained when clean under the JSON sanitizer (every key and string value,
  with its escaped, percent-encoded and folded forms) and the bounded base64-string scan (§10.3).
  A credential found there is redacted by the sanitizer (`REDACTED`, which limits recomputation)
  or, when only detected, withholds the whole response.
- A clean jsonParsed SPL Token mint and a clean jsonParsed Token-2022 mint with extensions are
  both retained `ORIGINAL`; Stage 4a then reproduces the accepted result or the
  `UNSUPPORTED_TOKEN_PROGRAM` negative control from retained bytes.
- The same scans run again on a redacted result before it is stored.

### 10.2 Opaque encoded bytes

- A `[string, "base64"]` tuple is decoded strictly (canonical: re-encoding must equal the input)
  and the decoded bytes are scanned with `{ partial: false, parseJson: false }`. A non-canonical
  encoding, or any result other than `ORIGINAL` (a redaction or a detection), **withholds the
  whole response**. Bytes inside base64 are never redacted: a changed byte would change the
  account the evaluator reads.
- A tuple with any other encoding label (`base58`, `base64+zstd`, `binary` or unknown) cannot be
  decoded here and withholds the whole response.
- An opaque position holding anything other than a tuple (a bare string, an object, a number)
  withholds the whole response.
- For `LP_BATCH` this is the acquisition sealer's rule, ported unchanged. For `MINT_ACCOUNT`, an
  RPC fallback to a base64 tuple at `result.value.data` is decoded and scanned like the LP batch;
  when clean it is retained, and Stage 4a refuses it as a negative result.

### 10.3 Bounded canonical-base64 string scan (all JSON responses; review decision)

- **Single pass** over every object key and string value in the parsed document (outside opaque
  tuples, which §10.2 already decodes), in document order. Decoded output is scanned once and is
  never decoded again.
- **Candidate**: length at least 8 (the shortest canonical encoding that can carry a 6-character
  secret), a multiple of 4, standard alphabet with `=` padding only at the end, and re-encoding
  equal to the input.
- **Scan**: decode and scan the bytes with `{ partial: false, parseJson: false }`. The result must
  be `ORIGINAL`.
- **Withhold the whole response** on a decoded credential finding (redaction or detection) or an
  inconclusive scan: the sanitizer's own inconclusive outcome, more than 4,096 candidates in one
  response, or more than 4 MiB of decoded bytes in one response. A string is never withheld merely
  because it looks like base64; a clean candidate (for example a base58 address that happens to be
  valid base64) is retained.
- **Not detected (stated limitations)**: base64url or unpadded base64, base64 embedded inside a
  longer string, base58, hex, percent-encoded or other binary text forms, compressed or
  double-encoded content, numbers or byte arrays, credentials split across strings or payloads,
  and secrets shorter than the sanitizer's minimums.

## 11. Linkage boundaries

- A security bundle has **no dependencies** and is referenced by nothing in Stage 4b. It records
  no acquisition, history, observation or active-window digest (standalone, accepted).
- `verifyCpmmSecurityEvidenceForBinding(dir)` returns `{ verification, manifestSha256, context }`.
  `context` is non-null only when the scoped result is `ESTABLISHED`, and holds the supplied
  target, `D` and floor (still labelled supplied), the canonical evaluator constants, the scoped
  result and both slots with `slotCoherence: "NOT_CLAIMED"`. It exports no payload, account
  bytes, ledger entry or claim.
- **Later, not here** (deferral accepted): the active-window result's `SECURITY` source role bound
  by manifest digest, the retrieval that produces raw exchanges inside a run (Stage 4c), and Q's
  binding of target, `D` and floor to the active window with combined eligibility.
- Stage 4a's in-memory `checkCpmmLpResultBinding` remains the run-time check; the bundle's binding
  is the recorded plan plus recomputation.

## 12. Tests (synthetic only; offline guard; no `data/`, network, environment or credential file)

Fixtures reuse Stage 4a's synthetic builders (pool, vaults, PDA LP mint, jsonParsed SPL Token and
Token-2022 mints, provider payloads), synthetic observer evidence and a synthetic ledger from
`seq` 1. Bundles are written only to a per-test temporary directory. "Re-sealed" means a test
helper rewrites a file and its manifest entry so integrity still passes.

| Id   | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SC01 | Capture copies entry and body, drops URL, method and headers, refuses a method that does not fit the component, and leaves the observer's object unchanged and unfrozen                                                                                                                                                                                                                                                                                                                                                                                                         |
| SB01 | Builder: every Stage 4a field from §7; times only from entries; `retrievedAtMs` equals dispatch; duplicate-key, non-JSON or incomplete body gives `null`; input not mutated                                                                                                                                                                                                                                                                                                                                                                                                     |
| SB02 | Builder preconditions: LP `requestedIdentity` different from key 0 and mint `requestedIdentity` different from `params[0]` give `MISMATCH`; Stage 4a alone still qualifies the LP case                                                                                                                                                                                                                                                                                                                                                                                          |
| SE01 | A genuine four-component bundle seals; every file kind, version and key set; manifest last; ledger from `seq` 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| SE02 | Refusals before any directory exists: invalid shapes, getters, proxies, `toJSON`, foreign prototypes, shared buffers, oversize inputs, bad `bundleId`, invalid target, `D`, floor or `sessionLanes`; a ledger not starting at `seq` 1                                                                                                                                                                                                                                                                                                                                           |
| SE03 | Ownership: owned entry missing, duplicated or different; wrong owner, lane or purpose; unclaimed security dispatch; unrelated entries projected to the minimal fields                                                                                                                                                                                                                                                                                                                                                                                                           |
| SE04 | Request structure: non-canonical LP or mint body (key order, encoding, commitment, floor, id) refused; GET descriptors fixed; no URL can be supplied                                                                                                                                                                                                                                                                                                                                                                                                                            |
| SE05 | Transport refusals T1-T7, each alone: zero, negative, fractional and unsafe response limits; a limit above the lane's; `COMPLETE` with mismatched observed count; overflow prefix one byte short or long; zero excess; `NOT_READ` with a body or a count; missing error; `bodyComplete` disagreement; a missing (`null`) or invalid completion time (T6). Completion before dispatch is not refused (SE07, decision 1)                                                                                                                                                          |
| SE06 | Original counts: a redacted `COMPLETE` body whose stored bytes are longer than the original passes T3; a check that used stored counts would fail                                                                                                                                                                                                                                                                                                                                                                                                                               |
| SE07 | Identity and chronology contradictions (I1, I2, L1, L2, L4, L5) and missing timing (L3) are sealed, not refused; a completion before dispatch survives sealing unchanged and verifies as `MISMATCH:LEDGER_L4` with the scope blocked (decision 1 regression)                                                                                                                                                                                                                                                                                                                    |
| SE08 | Credentials in request or response JSON (literal, escaped, case variants) redacted; residue in any rendered file refuses with nothing written; no URL, header, `x-api-key` value, path, environment value or exception text in any sealed byte                                                                                                                                                                                                                                                                                                                                  |
| SE09 | LP opaque bytes: credential bytes inside decoded base64 at each of the four positions, inside an error envelope and inside an unexpected account withhold the whole response; non-canonical base64 withholds; nothing inside base64 is redacted. Post-redaction rescan: an allowed synthetic credential equal to the encoding label `base64` leaves a clean mint fallback tuple intact for the first pass, but its redaction turns `result.value.data` into a non-tuple, which the rescan withholds (`WITHHELD_OPAQUE_SHAPE`); without that credential the response is retained |
| SE10 | Mint transparent: a clean jsonParsed SPL Token mint and a clean jsonParsed Token-2022 mint with extensions are retained `ORIGINAL`; a credential in a parsed string is redacted (or withheld when only detected)                                                                                                                                                                                                                                                                                                                                                                |
| SE11 | Mint opaque: a clean base64 fallback at `result.value.data` is retained; the same with credential bytes is withheld; a base64 tuple inside `parsed` with credential bytes is withheld; `base58` and `base64+zstd` tuples withhold; a bare-string `data` withholds; a `data` key elsewhere withholds                                                                                                                                                                                                                                                                             |
| SE12 | Error envelopes: numeric, boolean or `null` `error.data` retained for both RPC components, with its keys still sanitized and base64-scanned (N1); `error.data` holding a string, nested object or array withholds; a tuple there is decoded (withheld on credential bytes or an undecodable label, retained when clean); no other part of an error envelope is exempt                                                                                                                                                                                                           |
| SE13 | Base64-string scan: a credential inside a canonical-base64 provider string withholds; clean random base64 strings and base64-valid base58 addresses are retained; 4,097 candidates or more than 4 MiB decoded withholds (inconclusive); decoded output is not decoded again                                                                                                                                                                                                                                                                                                     |
| SE14 | Stated limitations pinned: a credential in base64url, unpadded base64, hex or base58 inside provider JSON is not detected and the response is retained (documented, not a pass)                                                                                                                                                                                                                                                                                                                                                                                                 |
| SE15 | Writes: existing directory, symbolic-link ancestor, injected failure at each file (no manifest, files reported, no retry), short write                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SE16 | Caller input is not mutated or frozen, getters are not invoked, mutating it after sealing changes nothing; the sealer never calls Stage 4a (spy); stale, misbound and refused evidence is sealed unchanged                                                                                                                                                                                                                                                                                                                                                                      |
| SE17 | Absent components with each reason; a duplicated component refused; a `null` runtime claim sealed with its reason; an invalid claim projection refused                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SV01 | Genuine bundle: integrity `VERIFIED`, retention `COMPLETE`, empty transport lists, recomputation `REPRODUCED` (FULL), scoped `ESTABLISHED` with `lpAndAuthoritiesSatisfied`, `securityRequirementsComplete` `false`, every flag `false`                                                                                                                                                                                                                                                                                                                                         |
| SV02 | Integrity: a byte flip, size change, missing file, extra entry or symbolic link in each file; manifest key set, kind and version; plan and manifest disagreement; every later result `NOT_EVALUATED`                                                                                                                                                                                                                                                                                                                                                                            |
| SV03 | Claim contradicted field by field (LP status, code, facts, binding codes, provenance; each authority; token program; providers; aggregate) gives `MISMATCH` and scoped `NOT_ESTABLISHED`                                                                                                                                                                                                                                                                                                                                                                                        |
| SV04 | Genuine negative results reproduce and stay established negatives: below threshold, wrong LP mint, Token-2022, active authority, stale at `D`, completed after `D`, slot below floor, absent LP, unread mint body                                                                                                                                                                                                                                                                                                                                                               |
| SV05 | Each re-sealed T1-T7 and I4 violation is `MISMATCH:TRANSPORT_*` or `MISMATCH:REQUEST_STRUCTURE`, checked with original counts                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| SV06 | Chronology across adjacent lane entries including unrelated ones: an unrelated `SOLANA_RPC` entry between the LP batch and the mint request violating pacing or serialization; violations on `RUGCHECK` and `SOLANA_TRACKER` lanes with their recorded pacing; completion before dispatch; seq gaps and dispatch order                                                                                                                                                                                                                                                          |
| SV07 | Missing timing: an unrelated predecessor with `completedAtMs: null` followed by an owned same-lane entry gives `missingTiming` (owned) and `MISSING_EVIDENCE`; with a pacing contradiction in the same bundle both are listed and the status is `MISMATCH`; missing timing among unrelated entries only is listed and changes nothing                                                                                                                                                                                                                                           |
| SV08 | LP identity: `requestedIdentity` different from key 0 is `MISMATCH:REQUEST_IDENTITY:LP_BATCH` and scoped `NOT_ESTABLISHED` although Stage 4a qualified; the mint equivalent likewise                                                                                                                                                                                                                                                                                                                                                                                            |
| SV09 | Review example: RugCheck completed after `D`, body withheld, LP and mint valid; a claim with `available: true` is `MISMATCH` and blocks the scope; an equal claim gives RugCheck `REPRODUCED` (METADATA) and scope `ESTABLISHED`                                                                                                                                                                                                                                                                                                                                                |
| SV10 | Provider PARTIAL basis: RugCheck body withheld with fresh, causal metadata; an equal claim leaves RugCheck `LIMITED_BY_REDACTION` and the scope `ESTABLISHED`; a claim with a different dispatch time, age or a metadata-decided code is `MISMATCH`. Conditional provenance (decision 2): honest RugCheck, bundler and mint negatives with `provenance: null` stay limited, not contradictory; the same negatives with forged exposed timing are `MISMATCH`                                                                                                                     |
| SV11 | LP or mint body withheld: with a metadata-decided refusal (stale, completed after `D`, non-2xx) the result is an established negative; with fresh metadata the result is unavailable (`LIMITED_BY_REDACTION`, scope `NOT_ESTABLISHED`) even with a satisfied claim; forged LP `bindingCodes`, `requestId`, `httpStatus` or `completedAtMs`, or a metadata-decided code, is `MISMATCH`                                                                                                                                                                                           |
| SV12 | Partial and unread bodies: `PARTIAL_OVERFLOW` (withheld) reproduces `RESPONSE_INCOMPLETE` on METADATA basis and binds; `NOT_CAPTURED` reproduces on FULL basis; both are established negatives for LP or mint. With the faithful withheld overflow as control, the same bundle re-sealed with its prefix stored `ORIGINAL` or `REDACTED` (digests and payload counts refreshed) is `MISMATCH:RESPONSE_FORM`, `NOT_ESTABLISHED` and returns no binding context; a partial-body handling on a complete body is the converse contradiction                                         |
| SV13 | Missing evidence: a claim naming a component the bundle lacks gives `MISSING_EVIDENCE`; absent components reproduce `EVIDENCE_MISSING` as established negatives                                                                                                                                                                                                                                                                                                                                                                                                                 |
| SV14 | Status precedence `MISMATCH` > `MISSING_EVIDENCE` > `LIMITED_BY_REDACTION` > `NO_RECORDED_RESULT` > `REPRODUCED`, with every finding and both transport lists complete                                                                                                                                                                                                                                                                                                                                                                                                          |
| SV15 | Read-only: directory listing, sizes and modification times unchanged; nothing outside `dir` read; no environment, clock or network access; returned values deep-frozen and a second verification unchanged                                                                                                                                                                                                                                                                                                                                                                      |
| SV16 | Sequence: capture, builder, Stage 4a, seal, verify reproduces exactly; reconstructed raw exchanges deep-equal the captured ones; the runtime path performs no file-system read (spy) and its result is unchanged by a seal failure                                                                                                                                                                                                                                                                                                                                              |
| SV17 | Binding export: context only when scoped `ESTABLISHED`; no payload, ledger entry or claim exported; digest of the bytes read even on failure                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| SV18 | Retention versus validity: a withheld provider body makes retention `LIMITED` while the scope is `ESTABLISHED`; an established negative LP has retention `COMPLETE`                                                                                                                                                                                                                                                                                                                                                                                                             |
| SV19 | Metadata-decided sets: for each code in each set, Stage 4a gives an identical component result with the original body, `null` and two other bodies; one body-dependent code (`RESPONSE_NOT_JSON`) is shown not to be body-independent                                                                                                                                                                                                                                                                                                                                           |
| SV20 | Constants: the stored policy uses `{ "$bigint": ... }` tags and sorted keys; re-sealed key reordering still verifies; a tag replaced by a number, a changed value or a changed pinned seed is `EVALUATOR_VERSION_UNSUPPORTED`; an LP mint derived with the pinned literal is accepted by Stage 4a and one derived with another seed refused                                                                                                                                                                                                                                     |
| SV21 | Slots: different LP and mint context slots are both reported with `slotCoherence: "NOT_CLAIMED"` and change no status                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## 13. Limitations (explicit)

- Target, `D`, slot floor and session lane limits are supplied and labelled so; a bundle cannot
  show they were the active window's or the reviewed profile's. Stage 4c must bind the session
  limits to the reviewed profile identifier and limits digest, and Q must check that binding (N3);
  Q also binds target, `D` and floor to the active window.
- Ledger times are the session's local clock readings; nothing observes the wire. A
  non-monotonic clock in a genuine run shows up as a chronology `MISMATCH`: inconsistent,
  untrusted timing, not evidence of tampering (N2).
- The metadata-decided sets depend on Stage 4a's rule order; SV19 pins it, and a change to Stage
  4a would need this contract revised.
- Component versions are recorded, not proven. Deployed CPMM bytecode correspondence to `b3187ae`
  remains unverified (Stage 4a L4). LP locks stay uncounted (L2); Token-2022 extensions stay
  unaudited (T1).
- A GET request's URL is not retained, so the bundle cannot show the provider endpoint or path
  used, only the fixed template Stage 4c must use.
- The runtime claim's genuineness cannot be shown across processes; only its agreement with
  recomputation is.
- Credential encodings listed in §10.3 are not detected. `error.data` other than the
  numeric/boolean/`null` object or a clean base64 tuple is withheld, which makes some genuine RPC
  error responses unavailable rather than established negatives.
- Under a PARTIAL basis, a claim's `null` provenance cannot be checked against anything: whether
  Stage 4a would have attached provenance depends on the withheld body (decision 2). Only exposed
  timing is compared.
- No slot coherence between the LP batch and the mint account is claimed.
- Capture `cpmm-active-window-04` cannot be sealed or qualified under this contract: it retained
  no LP mint account, no mint-account evidence and no provider evidence, and its pool snapshot is
  73 s older than its `D`.

## 14. Review decisions

**Decided by review of revision 1**: Q1 standalone bundles, no acquisition dependency; Q2 the
purpose labels in §6.1; Q3 the current mint request, both slots reported, no added slot coherence;
Q4 one exchange per component; Q5 the bounded, single-pass provider base64 scan (§10.3); Q6
active-window linkage deferred.

**Decided by review of revision 2** (applied in revision 3):

1. **T6 and L4**: T6 requires a valid, non-null completion timestamp for an observed exchange;
   completion before dispatch is L4, preserved at sealing and reported as `MISMATCH` at
   verification, blocking the scoped result.
2. **PARTIAL comparison** respects Stage 4a's conditional provenance shape (§9.4).
3. **N1** the numeric/boolean/`null` `error.data` object is transparent; its keys are still
   sanitized and base64-scanned (§10.1).
4. **N2** chronology remains `MISMATCH`, described as inconsistent or untrusted timing without
   implying malicious evidence (§6.5).
5. **N3** Stage 4c binds session limits to the reviewed profile identifier and limits digest; Q
   checks that binding. Stage 4b labels them supplied (§5.1, §13).
6. **T3** remains open: whether RugCheck and the bundler proxy are required for CPMM. Until it is
   decided, `securityRequirementsComplete` stays literal `false`, and the scoped LP and authority
   result is the only positive result this bundle can give. Optional providers may be limited
   while that result stays established, but never contradicted (§9.6, §9.7).

No question is open for Stage 4b itself. T3 belongs to the security requirements, not to this
slice.

## 15. Implementation record (revision 3, for review)

### 15.1 What exists

- `backend/src/scripts/cpmm-security-evidence.ts` (new): `captureCpmmSecurityExchange`,
  `buildCpmmSecurityEvaluationInput`, `projectCpmmSecurityRuntimeClaim`,
  `sealCpmmSecurityEvidence` (synchronous), `verifyCpmmSecurityEvidence` and
  `verifyCpmmSecurityEvidenceForBinding` (asynchronous, read-only), and the constants in §3.2.
  It imports Stage 4a, the sanitizer and `PaperRequestSession` types unchanged; the bounded graph
  copy, payload sealer, decoded-base64 tuple scan, directory safety and residue scan are ported
  with provenance notes.
- `backend/src/scripts/cpmm-security-evidence.test.ts` (new): the §12 matrix with synthetic
  fixtures only, in a per-run temporary directory, under the guarded CPMM selection (exact entry in
  `scripts/vitest.cpmm-scripts.config.ts`, asserted in `scripts/verify-isolated.test.mjs`).
- Pin allowances (separate commit): the two exact paths in
  `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusals in the handoff test.
- Unchanged: both Stage 4a modules, every accepted runtime module, component version, profile,
  limit, dependency, historical evidence, wallet and operator script.

### 15.2 Clarifications settled by the implementation

1. **Additional exports**: `reconstructCpmmSecurityRawEvidence(dir)` (synchronous, read-only:
   the raw evidence a verifier reconstructs, with `bodyUnavailable` and `requestUnavailable`, or
   `null` when integrity fails; used by SV16 and never by a run), `CPMM_LP_MINT_SEED_PINNED` and
   `CPMM_SECURITY_METADATA_DECIDED_CODES`.
2. **Metadata-decided sets** exclude the accepted `INVALID_RETRIEVAL_TIME`, which the CPMM wrapper
   makes unreachable (§9.4 item 5).
3. **Ledger snapshot**: duplicate `seq` values (`LEDGER_SNAPSHOT_INVALID:SEQ_DUPLICATED`), two
   exchanges for one component and two `SECURITY` dispatches with one component's purpose
   (`COMPONENT_DUPLICATED`) refuse the seal. The sealed ledger marks each entry
   `ownership: "OWNED"` (with its `component`) or `"UNRELATED"`; the verifier re-checks the marker
   against the plan (L6), so an owned entry removed from a re-sealed ledger is
   `MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_MISSING:<component>`, not `MISSING_EVIDENCE` (§9.6).
4. **Entry error text**: `entry.error` must be `null` or a code matching `^[A-Z][A-Z0-9_]{0,63}$`;
   free text (which could carry exception detail) refuses as `INPUT_INVALID`.
5. **Fixed request descriptors**: JSON-RPC components record `{ kind: "JSON_RPC", method: "POST",
endpointLabel: "SOLANA_RPC", body }`; RugCheck records `{ method: "GET", endpointLabel:
"RUGCHECK_API", pathTemplate: "/v1/tokens/{mint}/report" }` and the bundler `{ method: "GET",
endpointLabel: "SOLANA_TRACKER_API", pathTemplate: "/tokens/{mint}/bundlers" }`. The verifier
   requires exactly these.
6. **Handling outcomes** recorded per response: `RETAINED`, `REDACTED`, `NOT_CAPTURED`,
   `WITHHELD_PARTIAL_BODY`, `WITHHELD_NOT_JSON`, `WITHHELD_OPAQUE_ENCODING`,
   `WITHHELD_OPAQUE_SHAPE`, `WITHHELD_DECODED_CREDENTIAL`, `WITHHELD_BASE64_STRING_CREDENTIAL`,
   `WITHHELD_SCAN_INCONCLUSIVE`, `WITHHELD_SANITIZER`.
7. **Tuple recognition**: an array of exactly two strings whose second is one of `base64`,
   `base58`, `base64+zstd`, `binary`, `jsonParsed` is an encoded tuple; only canonical `base64` is
   decoded, every other label withholds. A clean tuple at an opaque position, `error.data`
   included, is retained (§10.1); SE12 pins both outcomes.
8. **Canonical base64 check** is a linear character scan plus re-encoding equality, not a regular
   expression: a regular expression over a multi-megabyte string exhausted the stack and turned
   an inconclusive scan into a sanitizer failure. SE13 pins the 4 MiB boundary.
9. **Reading**: bundle files must parse as JSON with the exact key sets and match their manifest
   digests; they need not be byte-identical to the sealer's rendering (a re-sealed reordering
   verifies, SV20).
10. **T6 at sealing** checks only that the completion time is a positive safe integer; order
    against dispatch is L4 at verification (decision 1). **PARTIAL** comparison is as in §9.4
    (decision 2): `MISMATCH:CLAIM_SHAPE:<component>` for a claim part that does not fit the
    projection, a metadata-decided code when the request is available, LP `bindingCodes`, and
    every exposed provenance field against the ledger; other fields are listed under
    `limitedFields`.
11. **Retained response form (R1, added after review of `096768d`)**: the sealer withholds every
    partial body whole (`WITHHELD`, `WITHHELD_PARTIAL_BODY`) and records every unread body as
    `NOT_CAPTURED`, so the verifier requires exactly that: a `PARTIAL_OVERFLOW` exchange whose
    response is stored (`ORIGINAL` or `REDACTED` prefix), a `WITHHELD_PARTIAL_BODY` handling on a
    complete body, or a `NOT_READ` exchange with a captured response is
    `MISMATCH:RESPONSE_FORM:<component>` in `transport.contradictions`, whatever the digests say.
    Before this rule a re-sealed overflow prefix verified: Stage 4a receives `null` for any partial
    body, so recomputation reproduced `RESPONSE_INCOMPLETE` and the binding export returned a
    context.

### 15.3 Verification

**Current candidate** (review fix after `096768d`): module SHA-256
`5c74f5b373258772f4a8ec5b9b140861bd79541fadbd1ee92bc47161ebd48cb7`. Run offline with `TEMP`,
`TMP` and `TMPDIR` set to `.tmp/isolated`, no environment file, credential, socket or provider
request.

| Check                                                                                                                                   | Result                                                                                                                                                                                                                   | Exit |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| New suite `cpmm-security-evidence.test.ts` (guarded CPMM config)                                                                        | 1 file, 51 tests passed                                                                                                                                                                                                  | 0    |
| Full guarded CPMM selection (`scripts/vitest.cpmm-scripts.config.ts`)                                                                   | 16 files, 691 tests passed; 1 file reported failed only because the unchanged `cpmm-pool-observation-evidence.test.ts` `afterAll` cleanup (`rmSync` of its temporary directory, line 211) exceeded the 10 s hook timeout | 1    |
| Standalone `cpmm-pool-observation-evidence.test.ts`, default hook timeout                                                               | 107 tests passed, cleanup within the limit on this run                                                                                                                                                                   | 0    |
| Standalone `cpmm-pool-observation-evidence.test.ts`, `--hookTimeout 120000`                                                             | 107 tests passed                                                                                                                                                                                                         | 0    |
| `node --test scripts/verify-isolated.test.mjs`                                                                                          | 6 tests passed                                                                                                                                                                                                           | 0    |
| `paper-pilot-handoff.test.ts` alone, with the pin allowances (corrected label)                                                          | 16 tests passed                                                                                                                                                                                                          | 0    |
| Whole handoff/watch selection (`scripts/vitest.handoff-watch.config.ts`: handoff plus `fresh-amm-v4-watch.test.ts`), rerun on `e911753` | 2 files, 27 tests passed                                                                                                                                                                                                 | 0    |
| Backend `tsc -p tsconfig.json --noEmit`                                                                                                 | clean                                                                                                                                                                                                                    | 0    |
| ESLint on the changed source files                                                                                                      | clean                                                                                                                                                                                                                    | 0    |
| Prettier `--check` on the changed files                                                                                                 | clean                                                                                                                                                                                                                    | 0    |
| `git diff --check`                                                                                                                      | clean                                                                                                                                                                                                                    | 0    |
| `node scripts/check-secrets.mjs`                                                                                                        | passed                                                                                                                                                                                                                   | 0    |

**Handoff count correction** (integration docs pass): earlier records labelled the `16` tests as the handoff/watch selection; that number is `paper-pilot-handoff.test.ts` alone. The whole selection is `2` files and `27` tests (`16` plus `11` in `fresh-amm-v4-watch.test.ts`), all passing.

The observation suite and its module are byte-identical to `ca9a85c`. Its cleanup hook is timing
dependent on this machine: on the `096768d` candidate the standalone run also exceeded 10 s
(107 passed, exit `1`) and passed with `--hookTimeout 120000` (exit `0`). It is not a Stage 4b
effect. Invariants: `.tmp/virtual-wallet.json` unchanged (`7f2c2353...`),
`.tmp/aw04-packet/attempt.started` preserved, nothing under `data/research/` or `.tmp/review-*`
created or modified, no `data/research/cpmm-security/` directory exists.

**Commits** (local, on `codex/step7-cpmm-stage4b-security-sealing-contract`, not pushed):

- Implementation: `a3bad12d50abba88b04ce5b33eee26256e38dc23` (module SHA-256 `35b3d1bb...`, tests,
  the two guarded selection entries, contract revision 3, assessment §8.38.55, runbook §37).
- Pin allowances (separate): `94c902a71f0b6221443f07ded600a1b88cf3e593` (the two exact paths in
  `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER` and the near-miss refusals). Pin check:
  `{"decision":"PIN_OK","refusals":[]}`, exit `0`.
- Record: `096768d4efab7ab76fbdaed1d906830fa5014e16` (documentation only; pin check `PIN_OK`).
- Review fix: the commit after `096768d` (module, test, this section; SHA in the handoff, pin
  check repeated on it). It adds R1 (§15.2 item 11), the SV12 overflow-prefix regression and the
  SE09 post-redaction regression, and corrects this record.

**Targeted mutations** on the current candidate: 77, each applied alone to the module, the new
suite run, the original restored and its hash verified after every batch.

| Batch      | Area                                                               | Mutations | Result on `5c74f5b3...`           | First result (on `35b3d1bb...`) |
| ---------- | ------------------------------------------------------------------ | --------- | --------------------------------- | ------------------------------- |
| C, B, R, T | capture, builder, request regeneration, T1-T7                      | 20        | 20 killed                         | 18 killed; B02, T06 survived    |
| L, O       | L1-L5 chronology, ledger ownership                                 | 14        | 14 killed                         | 14 killed                       |
| K          | opaque tuples, `error.data`, base64-string scan, residue, LP index | 14        | 14 killed                         | 14 killed                       |
| V, W       | bases, PARTIAL comparison, precedence, constants, binding, writes  | 25        | 25 killed                         | 24 killed; V23 survived         |
| E          | predicted equivalent or redundant                                  | 3         | E01, E03 killed; E02 equivalent   | all 3 survived                  |
| F          | retained response form (R1, new)                                   | 1         | killed                            | not applicable                  |
| **Total**  |                                                                    | **77**    | **76 killed, 1 equivalent (E02)** | 70 killed, 6 survived (of 76)   |

**Correction**: the previous record listed the C, B, R, T batch as 18 mutations with 16 killed. It
has 20 mutations, of which 18 were killed on the first run. The previous total of 76 was right.

- **B02** (builder `bodyComplete` ignoring `bodyState`): supported behavior, a raw exchange the
  builder receives directly. Regression: SB01 `bodyComplete requires both the entry flag and a
COMPLETE body state`. Killed.
- **T06** (overflow excess not compared with `observed - max`): the sealer computes the excess, so
  only a re-sealed bundle can disagree. Regression in SV05: a genuine overflow bundle verifies with
  no contradiction, and the same bundle with `overflowExcessBytes + 1` is
  `MISMATCH:TRANSPORT_T4:RUGCHECK`. Killed.
- **V23** (scoped LP status taken from the claim): §9.7 requires recomputed values. Regression in
  SV03: for every contradicted claim, the scoped LP, authority, token-program parts and both slots
  equal the recomputed (genuine) values. Killed.
- **E03** (`wx` replaced by `w`): exclusive directory creation hides it in a single process.
  Regression in SE15: a manifest planted in the new bundle directory during the first write makes
  the seal fail at the manifest, and the planted file is not overwritten. Killed.
- **E01** (no rescan of the redacted document): **reclassified from equivalent to killed**. The
  previous record argued that a `[REDACTED]` marker cannot create a tuple or a candidate; that is
  true, but a redaction can **destroy** one. An allowed synthetic credential equal to the encoding
  label `base64` leaves a clean mint fallback tuple through the first pass, and its redaction turns
  `result.value.data` into `[<bytes>, "[REDACTED]"]`, which is no longer a tuple. Only the rescan
  sees that and withholds the response (`WITHHELD_OPAQUE_SHAPE`); without it the altered response
  was stored `REDACTED`. Regression in SE09, with a control retained `ORIGINAL` without that
  credential. The LP batch cannot carry this case: its fixed response-class label
  `RPC_BASE64_ACCOUNTS` contains the same word, so the rendered-file residue scan refuses the seal
  first (`RESIDUAL_CREDENTIAL`).
- **E02** (no alphabet loop in `decodeCanonicalBase64`): equivalent. `Buffer.from(text, "base64")`
  skips characters outside the alphabet and accepts base64url characters, but the enclosing
  re-encoding equality (K11, killed) then cannot hold, so the same inputs are refused. The loop
  only rejects early.
- **F01** (R1 removed): a re-sealed overflow prefix verifies again and binds. Regression in SV12
  (`a stored overflow prefix is a contradiction; the faithful withheld overflow binds`). Killed.

### 15.4 Remaining limitations and next review step

- All §13 limitations stand. The module is unwired: no run produces raw exchanges yet (Stage 4c),
  no bundle has been sealed from real evidence, and capture 04 is not qualified retroactively.
- E02 is the only surviving targeted mutation and is equivalent (§15.3).
- A credential equal to a fixed label the bundle itself writes (for example `base64` with an LP
  exchange) refuses the whole seal through the residue scan rather than withholding one response;
  this fails closed.
- The broader guarded selection exits `1` on this machine solely because of the unchanged
  observation suite's timing-dependent cleanup hook (§15.3); CI on Windows and Ubuntu is the
  authority.
- **Next review step**: independent review of the implementation commit and the separate
  pin-allowance commit (exact SHAs in the handoff), including the §12 matrix, the decision 1 and
  decision 2 regressions and the mutation record. After acceptance and exact-SHA CI on Windows and
  Ubuntu, the next slice is the Stage 4c retrieval and limits contract (design only), which must
  bind session limits to the reviewed profile identifier and limits digest (N3).

## 16. Amendment for Stage 4c: additive ledger projection (for review)

Recorded here as the Stage 4c contract proposed (its §16 question 3), so Stage 4b stays the
authority for what its verifier returns.

- `verifyCpmmSecurityEvidenceForBinding(dir)` returns two more fields beside `verification`,
  `manifestSha256` and `context`:
  - `ledger`: `{ endLength, entries }` projected from the same `readAndVerify` bundle the call
    already read; nothing is read again. Each entry has exactly the stored fields: `ownership`,
    `seq`, `lane`, `owner`, `purpose`, `dispatchedAtMs`, `completedAtMs`, and for an `OWNED` entry
    also `component`, `requestedIdentity`, `jsonRpcId`, `httpStatus`, `bodyComplete`, `error`.
  - `sessionLanes`: a copy of the plan's supplied `{ pacingMs, maxResponseBytes }` per lane.
- Both are non-null whenever integrity is `VERIFIED`, whatever the scoped status, so negative and
  unavailable bundles can still be checked against the observation; both are `null` otherwise.
  `context` keeps its existing rule.
- Additive only: the bundle format, the sealer, every existing field, status, code and finding,
  and `verifyCpmmSecurityEvidence(dir)` are unchanged. No Stage 4b test changed; the full Stage 4b
  suite passes with the amendment.
- The only consumer is the Stage 4c ledger agreement and profile binding
  (`cpmm-security-retrieval-budget-step7-stage4c-contract.md` §9.3 and §10).

## 17. Amendment for Q: additive plan projection (for review)

Recorded here as the Q contract (`cpmm-combined-qualification-step7-q-contract.md` §9) proposed,
so Stage 4b stays the authority for what its verifier returns.

- `verifyCpmmSecurityEvidenceForBinding(dir)` returns one more field, `plan`:
  `{ target: { poolAddress, candidateMint }, decisionTimeMs, minimumContextSlot }`, copied from
  the plan the call already read and verified; nothing is read again.
- `plan` is non-null whenever integrity is `VERIFIED`, whatever the scoped status, like `ledger`
  and `sessionLanes`, and `null` otherwise. `context` keeps its rule; when both are present the
  values agree.
- Additive only: the bundle format, the sealer, every existing field, status, code and finding,
  and `verifyCpmmSecurityEvidence(dir)` are unchanged. Test SV17b covers the field; no existing
  Stage 4b test changed.
- The only consumer is Q's projection (`result-evidence`), which compares the plan with the
  result's target, `D` and cutoff slot.
