# Step 7 CPMM Security Evidence Sealing Contract (Stage 4b, Proposed For Review)

**Status**: design only, for independent review. Nothing is implemented, wired or authorized. It
builds on Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md),
implementation accepted through `6916c4857b7b5738c2fd4b718e83fda2a37372c2`). No request,
credential load, profile, limit, component pin, dependency, capture, operator packet, wallet or
historical-evidence change is part of this slice or of this document. Every qualification and
admission flag stays `false`. Capture `cpmm-active-window-04` is not qualified retroactively
(§11).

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
  regenerated request bodies, payload states, the decoded-base64 credential scan
  (`responseContainsOpaqueOrSensitiveAccounts`), the binding export, exclusive writes.
- History evidence (`scripts/cpmm-history-evidence.ts`, slice 2 contract §1-§8): one bundle per
  operation, owned and unrelated ledger entries, recorded claims kept apart from verification,
  separate verification results, status precedence, `LIMITED_BY_REDACTION`.
- Observation and active-window result evidence: manifest-digest linkage only, no stored paths,
  roles with absence reasons, runtime observations kept apart from facts verified after capture.
- The credential sanitizer (`scripts/evidence-credential-sanitizer.ts`), which by its own header
  does not detect credentials "transformed by other encodings (base64, hex, compression)".
- `PaperRequestSession` ledger entries (`seq`, `lane`, `owner`, `purpose`, `requestedIdentity`,
  `jsonRpcId`, `dispatchedAtMs`, `completedAtMs`, `httpStatus`, `bodyComplete`, `error`) and
  exchange evidence (`requestBody`, `bodyState`, `body`, `observedBodyBytes`,
  `maxResponseBytes`; `url` and headers are never retained).

## 0. Decisions in brief

| Id      | Decision                                                                                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **B1**  | One new module, `backend/src/scripts/cpmm-security-evidence.ts`: a synchronous sealer, an asynchronous read-only verifier, a binding export and one shared input builder. Nothing else changes (§2).         |
| **B2**  | One bundle per security evaluation, at most one exchange per component (LP batch, mint account, RugCheck, bundler), no dependencies on other bundles (§3, §9).                                               |
| **B3**  | Stage 4a inputs are built only from sealed exchanges and their ledger entries by one exported builder, used by the run (Stage 4c) and by the verifier. Callers never supply times or evaluation inputs (§5). |
| **B4**  | Target, `D` and slot floor are recorded as supplied inputs with provenance labels; Q binds them to the active window (§4).                                                                                   |
| **B5**  | The run's Stage 4a result is a recorded claim, kept apart and never used to fill anything; the verifier recomputes and compares (§6).                                                                        |
| **B6**  | Three separate verification results (integrity, retention, recomputation) plus a scoped LP and authority result derived from all three (§7).                                                                 |
| **B7**  | Decoded base64 account data is scanned for credentials; any finding withholds the whole response, never redacts inside base64 (§8).                                                                          |
| **B8**  | Any redaction, withholding or omission limits recomputation; any contradiction anywhere blocks the scoped result (§7.4).                                                                                     |
| **B9**  | `securityRequirementsComplete` stays literal `false` while T3 (RugCheck and bundler requirements) is undecided (§7.5).                                                                                       |
| **B10** | Active-window linkage, retrieval, profiles and combined qualification are out of scope (§9, §12).                                                                                                            |

## 1. What exists and what is missing

| Need                         | Exists                                                                | Missing (this slice)                                                                              |
| ---------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| LP and authority evaluation  | Stage 4a modules, pure and offline                                    | Nothing; reused unchanged                                                                         |
| Retained requests, responses | Acquisition and history sealers, each for its own requests            | A bundle for the four security exchanges, with ledger ownership and dispatch and completion times |
| Credential protection        | Sanitizer; acquisition's decoded-base64 scan (private to that module) | The same protections for the LP batch (base64), the jsonParsed mint account and provider JSON     |
| Independent re-derivation    | Acquisition and history verifiers                                     | Recomputation through Stage 4a §4-§6 from retained original bytes, compared with the run's claim  |
| Binding for later slices     | `checkCpmmLpResultBinding` (in memory only)                           | A credential-free, digest-bound export a later slice can consume                                  |
| Retrieval inside the run     | None                                                                  | Stage 4c (not here)                                                                               |

## 2. Scope

**In Stage 4b** (one implementation commit series, then a separate pin-allowance commit):

- `backend/src/scripts/cpmm-security-evidence.ts` (new) and `cpmm-security-evidence.test.ts`
  (new). Exports, all pure apart from the sealer's writes and the verifier's reads:
  - `CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS` = `["data", "research", "cpmm-security"]`,
    `CPMM_SECURITY_EVIDENCE_FILES`, `CPMM_SECURITY_PURPOSES`, `CPMM_SECURITY_EVIDENCE_LIMITS`,
    `CPMM_SECURITY_EVIDENCE_FALSE_FLAGS`.
  - `buildCpmmSecurityEvaluationInput(...)`: the shared builder (§5). Synchronous and pure.
  - `sealCpmmSecurityEvidence(input, write?)`: synchronous; validates, sanitizes, renders and
    residue-scans every file before creating the bundle directory; never evaluates (§6).
  - `verifyCpmmSecurityEvidence(dir)`: asynchronous, because Stage 4a's LP mint derivation is
    asynchronous (`PublicKey.findProgramAddress` in the installed `@solana/web3.js` `3.1.1`).
    Read-only (§7).
  - `verifyCpmmSecurityEvidenceForBinding(dir)`: asynchronous; returns the verification, the
    manifest digest of the bytes read and, only when the scoped result is established, a
    credential-free context (§9).
- Exact entries for the test in `scripts/vitest.cpmm-scripts.config.ts` (asserted in
  `scripts/verify-isolated.test.mjs`).
- Pin allowances (separate commit): the two new paths, exactly, in
  `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusals in the handoff test.
- Documentation: an implementation record in this contract, the assessment and the runbook.

**Unchanged**: both Stage 4a modules, `PaperCandidateSecurityContext.ts`, the mint parser, the
pool-state adapter, the sanitizer, `PaperRequestSession`, the acquisition, history, observation,
reconciliation and active-window result modules, every profile, limit, component pin, dependency
and operator script. Private helpers needed from accepted modules (bounded graph copy, payload
sealer, decoded-base64 scan, directory safety, residue scan) are **ported** with a provenance note,
not imported, as the history sealer did.

## 3. Bundle model and files

- **Location**: `<projectRoot>/data/research/cpmm-security/<bundleId>/`; `bundleId` matches the
  established pattern `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (not all dots, no reserved Windows
  name). A path is used only to write or read and is never persisted.
- **One bundle per evaluation** at one `D` for one pool and mint. A second evaluation is a second
  bundle; nothing is appended.
- **Components**: `LP_BATCH`, `MINT_ACCOUNT`, `RUGCHECK`, `BUNDLER`. Each is `EXCHANGE` (exactly
  one retained exchange) or `ABSENT` with a reason: `NOT_REQUESTED` (the run did not create the
  request) or `DECLINED` (the session refused it; no ledger entry). Two exchanges for one
  component refuse the seal (`SEAL_REFUSED:COMPONENT_DUPLICATED`); retries are a Stage 4c
  question (§12 Q4).
- Every file is JSON (`JSON.stringify(value, null, 2)` plus a newline) with `kind` and `version`,
  listed in the manifest except the manifest itself:

| File                         | Kind                           | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `security-plan.json`         | `CPMM_SECURITY_PLAN`           | `bundleId`; `executionContext: "PAPER_SIMULATION"`; supplied `target { poolAddress, candidateMint }`, `decisionTimeMs`, `minimumContextSlot` with provenance labels (§4); evaluator constants (§4.2); caller-supplied `componentVersions` (commit identifiers); the purpose labels; the fixed endpoint labels; the component table (§3, presence and absence reasons); `credentialsRecorded: false`; the false flags.                                                                                                         |
| `session-ledger.json`        | `CPMM_SECURITY_SESSION_LEDGER` | The contiguous ledger snapshot supplied with the exchanges: `startLength`, `endLength`; owned entries (the components' `seq`s) with every ledger field; unrelated entries projected to `{ seq, lane, owner, purpose, dispatchedAtMs, completedAtMs }` only (no identity, JSON-RPC id, status, error, URL or body); counts by lane, owner and purpose.                                                                                                                                                                         |
| `exchanges/<component>.json` | `CPMM_SECURITY_EXCHANGE`       | One per `EXCHANGE` component (`lp-batch.json`, `mint-account.json`, `rugcheck.json`, `bundler.json`): `component`, the frozen ledger `entry`, the request (JSON-RPC body as a sealed payload; for the two GET providers a fixed descriptor `{ method: "GET", endpointLabel, pathTemplate }` and no URL), `bodyState`, `observedBodyBytes`, `maxResponseBytes`, the response as a sealed payload (§8).                                                                                                                         |
| `lp-accounts.json`           | `CPMM_SECURITY_LP_ACCOUNTS`    | Per position `POOL`, `VAULT0`, `VAULT1`, `LP_MINT`, in request order: the requested address; when the LP response is retained `ORIGINAL` and its account tuple decodes canonically, `owner`, `lamports`, `executable`, the response context slot, `decodedBytes` and `decodedSha256`; otherwise `{ state: "NOT_AVAILABLE", reason }` (`RESPONSE_NOT_ORIGINAL`, `RESPONSE_NOT_READ`, `ACCOUNT_MISSING`, `ACCOUNT_NOT_DECODABLE`). An index only: no account bytes are stored twice, and it is never an input to recomputation. |
| `runtime-claims.json`        | `CPMM_SECURITY_RUNTIME_CLAIMS` | The run's Stage 4a result as a fixed projection (§6.2), or `null` with `reason: "NOT_EVALUATED_BEFORE_SEAL"`. A claim, never evidence.                                                                                                                                                                                                                                                                                                                                                                                        |
| `report.json`                | `CPMM_SECURITY_REPORT`         | File digests (path, bytes, SHA-256) of every file above; payload summary `{ original, redacted, withheld, notCaptured }`; `credentialsRecorded: false`; `endpointUrlsRecorded: false`; `headersRecorded: false`; the false flags; `recomputation: { status: "NOT_EVALUATED_AT_SEALING" }`.                                                                                                                                                                                                                                    |
| `security-manifest.json`     | `CPMM_SECURITY_MANIFEST`       | Written **last**: `kind`, `version`, `bundleId`, `evidenceSchemaVersion: 1`, evaluator constants, component versions, and the sorted file list `[{ path, bytes, sha256 }]`.                                                                                                                                                                                                                                                                                                                                                   |

**Never persisted**: endpoint URLs (including any key in a URL), request or response headers
(including `x-api-key`), filesystem paths, environment values, raw exception text, caller-supplied
credentials or anything derived from them except sanitizer markers.

**Interrupted evaluations** are sealed like any other: components the run never requested are
`ABSENT`, a request without a completion keeps `completedAtMs: null`, a body that was not read is
`NOT_CAPTURED`. A process that dies before sealing leaves no bundle. Stage 4b adds no write-ahead
record.

## 4. Binding

### 4.1 Supplied inputs (recorded, not established)

| Field                | Provenance label recorded | Established by                                                                               |
| -------------------- | ------------------------- | -------------------------------------------------------------------------------------------- |
| `target`             | `SUPPLIED_TARGET`         | Q, against the acquisition and active-window result                                          |
| `decisionTimeMs`     | `SUPPLIED_DECISION_TIME`  | Q, against the active-window result's captured `D` (whose own provenance limits stay stated) |
| `minimumContextSlot` | `SUPPLIED_SLOT_FLOOR`     | Stage 4c chooses the source (acquisition slot or cutoff slot, F2); Q checks it               |

The sealer validates the three with the Stage 4a input rules (`checkCpmmEvaluationInputs`) and
records them exactly. An invalid value refuses the seal (`SEAL_REFUSED:EVALUATION_INPUT_INVALID:
<code>`); Stage 4a would evaluate nothing, so there is nothing to seal. Stage 4b never derives
them from another bundle (§12 Q1).

### 4.2 Evaluator constants (bound, checked by the verifier)

`method: "CPMM_HOLDER_BURN_ONLY_V1"`, `lpPolicy: "CPMM_LP_EVIDENCE_POLICY_V1"`, `lpPolicyValues`
(threshold `90/100`, baseline `100`, age `15,000 ms`, skew `0`, decimals `9`, verbatim from
`CPMM_LP_EVIDENCE_POLICY`), `securityPolicy` (verbatim `PAPER_SECURITY_CONTEXT_POLICY`), `scope:
"LP_AND_MINT_AUTHORITIES_ONLY"`, `upstreamCommit: "b3187ae53a1b95a201f855a59024a12ca8f5b51a"`,
`lpMintSeed: "pool_lp_mint"`. All are copied from the Stage 4a exports at sealing, never typed in.
The verifier requires them to equal its own imports; any difference stops recomputation at
`NOT_EVALUATED` with `EVALUATOR_VERSION_UNSUPPORTED`. A bundle is never silently reinterpreted
under a later method or policy.

### 4.3 Component versions

`componentVersions` is a caller-supplied record of commit identifiers (`^[0-9a-f]{7,40}$`) for
`lpEvidence`, `securityContext`, `acceptedSecurityContext`, `mintParser`, `poolStateAdapter`,
`requestSession`, `sanitizer` and `securityEvidence`, as in the history bundle. Plan and manifest
must agree (integrity). The verifier checks format and agreement only; it cannot prove which code
ran (§11).

### 4.4 LP mint and account positions

The expected LP mint is never recorded as an input: it is the `pool_lp_mint` PDA of the pool,
which Stage 4a derives and checks itself. The LP batch request must be the canonical body (§5.2)
for keys `[poolAddress, vault0, vault1, lpMint]`; key 0 must equal the supplied pool. The vaults
and LP mint are whatever the run requested; Stage 4a's adapter and guard 7 decide whether they
match the pool state. `lp-accounts.json` records the positions so a reader can see them without
decoding, and the verifier recomputes it.

## 5. Ledger ownership, requests and the shared builder

### 5.1 Ledger ownership

- Every `EXCHANGE` component's `entry.seq` appears **exactly once** in the supplied snapshot with
  identical ledger fields; `endLength === startLength + entries.length`; seqs are contiguous and
  increasing. Otherwise `SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:<code>`.
- Owned entries carry `owner: "SECURITY"` and, by component, the accepted loader's labels
  where one exists (`PaperCandidateSecurityEvidenceLoader.ts`): `MINT_ACCOUNT` lane `SOLANA_RPC`,
  purpose `CANDIDATE_MINT_ACCOUNT`; `RUGCHECK` lane `RUGCHECK`, purpose `RUGCHECK_REPORT`;
  `BUNDLER` lane `SOLANA_TRACKER`, purpose `SOLANA_TRACKER_BUNDLERS`. The LP batch has no accepted
  label (the loader's `LP_ACQUISITION` is AMM v4), so it gets a new one: lane `SOLANA_RPC`, purpose
  `CPMM_LP_SECURITY_BATCH`. Any other combination refuses
  (`SEAL_REFUSED:OWNERSHIP_INVALID:<component>`). Ledger purposes are free strings, separate from
  the budget manager's `RequestPurpose`; Stage 4c decides budget accounting (§12 Q2).
- `requestedIdentity`: the pool address for `LP_BATCH`, the candidate mint for the other three.
  A different identity is sealed and reported by recomputation (Stage 4a refuses it), not
  repaired.
- No `SECURITY` entry with one of these four purposes may appear in the snapshot outside the
  components (`SEAL_REFUSED:UNCLAIMED_SECURITY_DISPATCH`): every security dispatch in the window
  is accounted for.

### 5.2 Requests

- `LP_BATCH`: `POST`, body exactly
  `{"jsonrpc":"2.0","id":<jsonRpcId>,"method":"getMultipleAccounts","params":[[4 keys],{"commitment":"confirmed","encoding":"base64","minContextSlot":<floor>}]}`
  regenerated from `entry.jsonRpcId`, the four keys and the plan's floor; any difference refuses
  (`SEAL_REFUSED:REQUEST_STRUCTURE_INVALID:LP_BATCH`).
- `MINT_ACCOUNT`: `POST`, the accepted loader's body exactly,
  `{"jsonrpc":"2.0","id":<jsonRpcId>,"method":"getAccountInfo","params":[<mint>,{"encoding":"jsonParsed","commitment":"confirmed"}]}`,
  regenerated the same way. It carries no slot floor, and Stage 4a does not hold the mint
  account's context slot to one (§12 Q3).
- `RUGCHECK`, `BUNDLER`: `GET`, no body. The retained descriptor is the fixed path template
  (`/v1/tokens/{mint}/report`; `/tokens/{mint}/bundlers`) and endpoint label; the URL is never an
  input to the sealer, so its host, query and any embedded key cannot be persisted. That the URL
  matched the template is a Stage 4c property, not something a bundle can show (§11).

### 5.3 Shared builder

`buildCpmmSecurityEvaluationInput({ plan, components })` turns sealed exchanges into the exact
`CpmmPaperSecurityParams` Stage 4a receives. Stage 4c calls it at run time; the verifier calls it
on reconstructed exchanges. It never reads a caller-supplied time, status or parsed body:

| Stage 4a field                             | Source                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| LP `requestedAddresses`                    | The four keys of the regenerated request body                                     |
| LP and mint `expectedRequestId`            | `entry.jsonRpcId`                                                                 |
| LP `dispatchedAtMs`, `completedAtMs`       | `entry.dispatchedAtMs`, `entry.completedAtMs`                                     |
| Token-level `timing`                       | `entry.dispatchedAtMs`, `entry.completedAtMs`                                     |
| Token-level `retrievedAtMs`                | `entry.dispatchedAtMs` (so Stage 4a's equality rule holds by construction)        |
| `requestedMint`                            | `entry.requestedIdentity`                                                         |
| `httpStatus`                               | `entry.httpStatus`                                                                |
| `bodyComplete`                             | `entry.bodyComplete && bodyState === "COMPLETE"`; a disagreement refuses the seal |
| LP and mint `response`, provider `payload` | The parsed body when complete and JSON without duplicate keys; otherwise `null`   |
| Absent component                           | Absent, so Stage 4a reports `EVIDENCE_MISSING`                                    |

A `null` completion time is passed through, so Stage 4a reports its own timing code. The builder
copies; it never freezes or mutates its input.

## 6. Sealing

### 6.1 Input

```ts
interface SealCpmmSecurityEvidenceInput {
  projectRoot: string; // absolute
  bundleId: string;
  target: { poolAddress: string; candidateMint: string };
  decisionTimeMs: number;
  minimumContextSlot: number;
  componentVersions: Record<string, string>;
  components: {
    lp: SecurityExchangeInput | { absent: "NOT_REQUESTED" | "DECLINED" };
    mintAccount: SecurityExchangeInput | { absent: "NOT_REQUESTED" | "DECLINED" };
    rugCheck: SecurityExchangeInput | { absent: "NOT_REQUESTED" | "DECLINED" };
    bundler: SecurityExchangeInput | { absent: "NOT_REQUESTED" | "DECLINED" };
  };
  ledger: { startLength: number; entries: readonly PaperRequestLedgerEntry[] };
  runtimeResult: CpmmPaperSecurityResult | null;
  credentials: { urls: readonly string[]; additional: readonly string[] };
}
// SecurityExchangeInput = Pick<PaperRequestExchangeEvidence,
//   "entry" | "requestBody" | "bodyState" | "body" | "observedBodyBytes" | "maxResponseBytes">
```

`url` and headers are not part of the input type, so they cannot reach a file. Credentials are
supplied explicitly (RPC URLs in `urls`; the Solana Tracker key and any RugCheck key in
`additional`); nothing reads the environment or a credential file.

### 6.2 Rules

- **Order**: bound the input graph (no getters, proxies, `toJSON`, foreign prototypes or shared
  buffers), copy it, validate it, sanitize every payload, render every file and residue-scan every
  rendered file, all **before** the bundle directory exists. Any refusal creates nothing.
- **No evaluation**: the sealer never calls Stage 4a and is synchronous. It seals contradictions
  (a stale component, a wrong LP mint, a refused authority) exactly as received; they are
  recomputation results, not seal refusals.
- **Seal refusals** are reserved for bundles that cannot be represented or would be unsafe:
  invalid input or bounds, invalid evaluation inputs (§4.1), ledger and ownership failures (§5.1),
  non-canonical request structure (§5.2), `bodyComplete` disagreement, a duplicated component,
  residual credentials (`SEAL_REFUSED:RESIDUAL_CREDENTIAL:<file>`), file and bundle byte limits.
- **Runtime claim projection**: `status`, `target`, `decisionTimeMs`, `minimumContextSlot`; `lp`
  `{ status, code, satisfied, bindingCodes, facts, provenance }` (facts and provenance as the
  genuine LP result reports them, bigint-free strings already); `mintAuthority`, `freezeAuthority`
  `{ status, code, passed, provenance timing }`; `tokenProgram { status, code, passed, program }`;
  `rugCheck`, `bundler` `{ status, code, available }`; `aggregate` verbatim. The projection is
  validated against a strict schema; a value that does not fit refuses
  (`SEAL_REFUSED:RUNTIME_CLAIM_INVALID`). Its genuineness cannot be proven across a process
  boundary and is not claimed (§11).
- **Writes** (as the acquisition and history sealers): safe ancestors (no symbolic link, no
  non-directory), parent directories created if needed, the bundle directory created exclusively
  (`OUTPUT_DIRECTORY_EXISTS`), every file with flag `wx` and mode `0o600`, size checked after
  writing, the manifest last; the first failure stops everything with no retry and reports the
  files already written. An injected writer receives only an already exclusively opened fd.
- **Bounds** (fixed before reading anything): four exchanges; ledger at most 4,096 entries;
  each retained body at most the sanitizer's `maxPayloadBytes`; each file at most that size; the
  bundle at most 64 MiB; the history sealer's node, depth and string budgets.

## 7. Verification

`verifyCpmmSecurityEvidence(dir)` reads only `dir`. It never writes, requests, reads the
environment or a clock, and never trusts a recorded claim to decide another result. It returns
deep-frozen values.

### 7.1 `integrity` `{ status: "VERIFIED" | "FAILED", problems }`

Directory safety (no symbolic link, no unlisted entry, entry and depth bounds); manifest bounds,
exact key set, kind, version and `evidenceSchemaVersion`; every listed file present with matching
size and SHA-256; kinds, versions and exact key sets of every file; plan and manifest agree on
constants and component versions; payload self-consistency (stored digest and size, canonical
base64 of stored bytes, state-specific fields). Failure stops every later result at
`NOT_EVALUATED`.

### 7.2 `retention` `{ status: "COMPLETE" | "LIMITED" | "NOT_EVALUATED", components, ledger }`

What the bundle retains, read from the bundle only: per component `ABSENT` with its reason, or
the request and response payload states (`ORIGINAL`, `REDACTED`, `WITHHELD`, `NOT_CAPTURED`);
owned and unrelated ledger counts. `COMPLETE` when every retained request and every read response
is `ORIGINAL`; otherwise `LIMITED`. Retention never says whether evidence is valid, only whether
it can be re-read.

### 7.3 `recomputation` `{ status, findings, components, recomputed }`

1. **Ledger and chronology** (from `session-ledger.json` and the exchange entries only): owned
   entries match the snapshot field for field; seqs contiguous; `dispatchedAtMs` non-decreasing in
   seq order; `completedAtMs` absent or at or after its dispatch; `SOLANA_RPC` dispatches in the
   snapshot at least `2,500 ms` apart (the session's pacing rule, checked as consistency);
   ownership, purpose and lane per component; no unclaimed security dispatch. Any failure is a
   `MISMATCH:LEDGER_<code>` finding.
2. **Requests**: each `ORIGINAL` JSON-RPC request equals the regenerated canonical body; a
   non-original request is compared through its recorded original digest against the regenerated
   body (consistency only; the status stays `LIMITED_BY_REDACTION` at best).
3. **Account positions**: `lp-accounts.json` equals what the verifier derives from the retained
   LP request and (when original) response.
4. **Stage 4a**: the shared builder (§5.3) on reconstructed exchanges, then
   `evaluateCpmmPaperSecurityContext` at the plan's target, `D` and slot floor. A component whose
   response is not `ORIGINAL` but was read completely is passed as absent; that component's
   result is `LIMITED_BY_REDACTION` and is not compared. A `NOT_CAPTURED` or partial body needs no
   content: the builder passes `bodyComplete: false` and Stage 4a refuses before reading it, so it
   reproduces.
5. **Claim comparison**: the recomputed projection (§6.2) is compared with
   `runtime-claims.json` field for field, per component. A difference is `MISMATCH:CLAIM_<path>`.
   A `null` claim gives `NO_RECORDED_RESULT` (the recomputed values are still returned).

Per component and overall status, with precedence: `MISMATCH` > `MISSING_EVIDENCE` (an owned
entry or exchange the claim or plan relies on is not retained) > `LIMITED_BY_REDACTION` >
`NO_RECORDED_RESULT` > `REPRODUCED`. Every finding is listed whatever the status.

### 7.4 How redaction, withholding, missing evidence and contradictions combine

| Condition                                                   | Retention     | Recomputation (that component)                          | Scoped result                                                   |
| ----------------------------------------------------------- | ------------- | ------------------------------------------------------- | --------------------------------------------------------------- |
| All read payloads `ORIGINAL`, claim equal                   | COMPLETE      | `REPRODUCED`                                            | Established (its value may be negative)                         |
| LP or mint response `REDACTED` or `WITHHELD`                | LIMITED       | `LIMITED_BY_REDACTION`                                  | Not established                                                 |
| RugCheck or bundler response `REDACTED` or `WITHHELD`       | LIMITED       | `LIMITED_BY_REDACTION` for that provider only           | Unaffected (scope excludes providers)                           |
| Body `NOT_CAPTURED` (not read)                              | COMPLETE      | Reproduces Stage 4a's transport refusal                 | Established, not satisfied, when it is the LP or mint component |
| Body partial (`PARTIAL_OVERFLOW`, withheld whole)           | LIMITED       | Reproduces Stage 4a's transport refusal without content | Not established when it is the LP or mint component             |
| Component `ABSENT`                                          | COMPLETE      | Reproduces `EVIDENCE_MISSING`                           | Established, not satisfied, if LP or mint is absent             |
| Owned entry missing, claim names a missing component        | —             | `MISSING_EVIDENCE`                                      | Not established                                                 |
| Any `MISMATCH` anywhere (ledger, request, positions, claim) | any           | `MISMATCH`                                              | Not established                                                 |
| Integrity `FAILED`                                          | NOT_EVALUATED | `NOT_EVALUATED`                                         | Not established                                                 |

Redaction never yields a positive result: a withheld LP or mint response cannot be recomputed,
so the scoped result is not established even if the claim says it was satisfied.

### 7.5 `scoped` result

```ts
{
  status: "ESTABLISHED" | "NOT_ESTABLISHED";
  reasons: readonly string[];
  scope: "LP_AND_MINT_AUTHORITIES_ONLY";
  lp: { status; code; satisfied } | null;
  mintAuthority: { status; code; passed } | null;
  freezeAuthority: { status; code; passed } | null;
  tokenProgram: { status; code; passed } | null;
  lpAndAuthoritiesSatisfied: boolean;
  rugCheckRequirement: "UNDECIDED";
  bundlerRequirement: "UNDECIDED";
  securityRequirementsComplete: false;
  outstanding: ["RUGCHECK_REQUIREMENT_UNDECIDED", "BUNDLER_REQUIREMENT_UNDECIDED"];
}
```

`ESTABLISHED` requires integrity `VERIFIED`; `LP_BATCH` and `MINT_ACCOUNT` each `ABSENT`,
`NOT_CAPTURED`, or retained with an `ORIGINAL` request and response, and each `REPRODUCED`; a
non-null claim; and no `MISMATCH` or `MISSING_EVIDENCE` finding anywhere in the bundle. Absent or
unread LP or mint evidence gives an established negative result; redacted, withheld or partial LP
or mint evidence gives none. The values come from recomputation, never from the claim. `lpAndAuthoritiesSatisfied`
is `true` only when established and the recomputed aggregate says so. RugCheck and bundler
results are reported under `recomputation.components` for information and never change the
scoped result. `securityRequirementsComplete` is literal `false` in every outcome until T3 is
decided by review; deciding it is not part of Stage 4b.

Also returned: `sealedClaims` (plan inputs, provenance labels and the runtime claim, quoted
apart), `manifestSha256` of the bytes read, and the false flags (`qualificationEligible`,
`admissionEligible`, `strategyAdmissionEligible`, `replayableCaptureEstablished`,
`decisionTimeProvenanceEstablished`, `targetProvenanceEstablished`,
`isCryptographicCompletenessEstablished`, `isProductionCompletenessEstablished`), all literal
`false`.

| Result          | Computed from                                             | Can be positive while another is not |
| --------------- | --------------------------------------------------------- | ------------------------------------ |
| `integrity`     | bundle bytes only                                         | yes                                  |
| `retention`     | payload states and ledger counts                          | yes                                  |
| `recomputation` | reconstructed original bytes, ledger, Stage 4a, the claim | yes                                  |
| `scoped`        | the three above                                           | no: requires all                     |

## 8. Credential protection

- **Inputs**: credentials only from `credentials` (§6.1), passed to the accepted
  `deriveEvidenceSecrets`; an invalid credential input refuses (`CREDENTIAL_INPUT_INVALID`).
  No URL or header is an input.
- **Requests**: JSON-RPC bodies are sanitized as JSON (`{ partial: false, parseJson: true }`);
  they contain only addresses, ids and the slot floor, so a redaction is itself a finding worth
  reading (`LIMITED_BY_REDACTION`). GET requests retain only the fixed descriptor.
- **Responses** (complete, JSON): sanitized as JSON. Duplicate JSON keys withhold the response
  (ambiguous content).
- **Decoded base64 account data**: in both RPC responses, every `[string, "base64"]` tuple and
  every `data` value, wherever it appears (also inside an error, an invalid envelope or an
  unexpected account), is decoded; a non-canonical encoding, a non-tuple `data`, or any sanitizer
  finding in the decoded bytes (`{ partial: false, parseJson: false }`, literal, case-folded and
  escaped forms) **withholds the whole response**. The same scan runs again on a redacted JSON
  result before it is stored. Bytes inside base64 are never redacted: a changed byte would change
  the account the evaluator reads. This is the acquisition sealer's rule, ported.
- **Partial bodies** (`PARTIAL_OVERFLOW`) are withheld whole; their content is never needed
  (§7.3 item 4). `NOT_READ` bodies are `NOT_CAPTURED`.
- **Residue**: every rendered file, including `lp-accounts.json`, the report and the manifest, is
  rescanned; any residue refuses the seal with nothing written.
- **Limits stated, not solved**: a credential shorter than the sanitizer's minimums, split across
  payloads, or encoded as base58, hex or compressed bytes inside account data is not detected;
  provider JSON strings that happen to be base64 are not decoded (§12 Q5).

## 9. Linkage boundaries

- A security bundle has **no dependencies** and is referenced by nothing in Stage 4b. It records
  no acquisition, history, observation or active-window digest.
- `verifyCpmmSecurityEvidenceForBinding(dir)` returns `{ verification, manifestSha256, context }`.
  `context` is non-null only when the scoped result is `ESTABLISHED`, and holds the supplied
  target, `D` and slot floor (still labelled supplied), the evaluator constants and the scoped
  result. It exports no payload, account bytes, ledger entry or claim.
- **Later, not here**: the active-window result gains a `SECURITY` source role bound by manifest
  digest (contract §10 of Stage 4a named it); that changes an accepted module and belongs with
  Stage 4c, which also produces the bundle inside a run, or with Q (§12 Q6). Q binds target, `D`
  and slot floor to the active window and decides combined eligibility.
- Stage 4a's in-memory `checkCpmmLpResultBinding` remains the run-time check; the bundle's binding
  is the recorded plan plus recomputation.

## 10. Tests (synthetic only; offline guard; no `data/`, network, environment or credential file)

Fixtures reuse Stage 4a's synthetic builders (pool, vaults, PDA LP mint, jsonParsed mint, provider
payloads) and a synthetic ledger. Bundles are written only to a per-test temporary directory.

| Id   | Requirement                                                                                                                                                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SE01 | A genuine four-component bundle seals; every file kind, version and key set; manifest written last and listing every other file with size and SHA-256                                                                               |
| SE02 | Refusals before any directory exists: invalid shapes, getters, proxies, `toJSON`, foreign prototypes, shared buffers, oversize inputs, bad `bundleId`, invalid target, `D` or slot floor                                            |
| SE03 | Ledger ownership: owned entry missing, duplicated or different; non-contiguous snapshot; wrong owner, lane or purpose; unclaimed security dispatch; unrelated entries projected to the minimal fields only                          |
| SE04 | Request structure: non-canonical LP or mint body (key order, encoding, commitment, floor, id) refused; GET descriptors fixed; no URL can be supplied                                                                                |
| SE05 | Credentials in request or response JSON (literal, escaped, case variants) redacted; residue in any rendered file refuses with nothing written                                                                                       |
| SE06 | Credential bytes inside decoded base64 data at each of the four positions, inside an error envelope and inside an unexpected account withhold the whole response; non-canonical base64 withholds; nothing inside base64 is redacted |
| SE07 | `PARTIAL_OVERFLOW` withheld; `NOT_READ` is `NOT_CAPTURED`; `bodyComplete` disagreement refused                                                                                                                                      |
| SE08 | No URL, header, `x-api-key` value, project path, environment value or exception text appears in any sealed byte                                                                                                                     |
| SE09 | Writes: existing directory, symbolic-link ancestor, injected failure at each file (no manifest, files reported, no retry), short write                                                                                              |
| SE10 | Caller input is not mutated or frozen, getters are not invoked, and mutating it after sealing changes nothing sealed                                                                                                                |
| SE11 | Absent components with each reason; a duplicated component refused; a `null` runtime claim sealed with its reason; an invalid claim projection refused                                                                              |
| SE12 | The sealer never calls Stage 4a (spy) and seals stale, misbound and refused evidence unchanged                                                                                                                                      |
| SB01 | Builder: every Stage 4a field from the table in §5.3; times only from ledger entries; `retrievedAtMs` equals dispatch; duplicate-key or incomplete body gives `null`; input not mutated                                             |
| SV01 | Genuine bundle: integrity `VERIFIED`, retention `COMPLETE`, recomputation `REPRODUCED`, scoped `ESTABLISHED` with `lpAndAuthoritiesSatisfied`, `securityRequirementsComplete` `false`, every flag `false`                           |
| SV02 | Integrity: a byte flip, size change, missing file, extra entry or symbolic link in each file; manifest key set, kind and version; plan and manifest disagreement; every later result `NOT_EVALUATED`                                |
| SV03 | Claim contradicted field by field (LP status, code, facts, binding codes; each authority; token program; aggregate) gives `MISMATCH` and scoped `NOT_ESTABLISHED`                                                                   |
| SV04 | Evaluator constants changed (re-sealed) give `EVALUATOR_VERSION_UNSUPPORTED`; component versions malformed or disagreeing fail integrity                                                                                            |
| SV05 | Genuine negative results reproduce and stay negative: below threshold, wrong LP mint, Token-2022, active authority, stale at `D`, completed after `D`, slot below floor                                                             |
| SV06 | Ledger chronology: dispatch out of order, completion before dispatch, `SOLANA_RPC` pacing below `2,500 ms`, exchange entry differing from the snapshot, each a `MISMATCH:LEDGER_*` finding                                          |
| SV07 | `lp-accounts.json` disagreeing with the retained LP request or response is `MISMATCH`                                                                                                                                               |
| SV08 | LP or mint response withheld or redacted: `LIMITED_BY_REDACTION`, scoped not established even with a satisfied claim. Provider response withheld: that provider limited, LP and authority scope still established                   |
| SV09 | Independence: the recomputed LP, authority and token-program results are identical with provider components present, absent and withheld                                                                                            |
| SV10 | Missing evidence: a claim naming a component the bundle lacks gives `MISSING_EVIDENCE`; absent components reproduce `EVIDENCE_MISSING`                                                                                              |
| SV11 | Status precedence `MISMATCH` > `MISSING_EVIDENCE` > `LIMITED_BY_REDACTION` > `NO_RECORDED_RESULT` > `REPRODUCED`, with every finding listed                                                                                         |
| SV12 | `NOT_CAPTURED` and partial bodies reproduce Stage 4a's refusals without content                                                                                                                                                     |
| SV13 | Read-only: directory listing, sizes and modification times unchanged; nothing outside `dir` read; no environment, clock or network access                                                                                           |
| SV14 | Returned verification deep-frozen; mutation attempts fail and a second verification is unchanged                                                                                                                                    |
| SV15 | Binding export: context only when scoped `ESTABLISHED`; no payload, ledger entry or claim exported; digest of the bytes read even on failure                                                                                        |
| SV16 | Runtime and verifier agree: a run-shaped flow (builder, Stage 4a, seal) followed by verification reproduces exactly                                                                                                                 |

## 11. Limitations (explicit)

- Target, `D` and slot floor are supplied and labelled so; a bundle cannot show they were the
  active window's. Q establishes that, within `D`'s own stated provenance limits.
- Ledger times are the session's local clock readings; nothing observes the wire. Consistency with
  pacing and order is checked, not authenticity.
- Component versions are recorded, not proven. Deployed CPMM bytecode correspondence to `b3187ae`
  remains unverified (Stage 4a L4). LP locks stay uncounted (L2); Token-2022 extensions stay
  unaudited (T1).
- A GET request's URL is not retained, so the bundle cannot show the provider endpoint or path
  that was used, only the fixed template Stage 4c must use.
- The runtime claim's genuineness cannot be shown across processes; only its agreement with
  recomputation is.
- Capture `cpmm-active-window-04` cannot be sealed or qualified under this contract: it retained
  no LP mint account, no mint-account evidence and no provider evidence, and its pool snapshot is
  73 s older than its `D`.

## 12. Open questions for review

1. **Q1 Acquisition binding.** Should Stage 4b require the acquisition bundle (digest-bound) to
   establish the target, or leave target, `D` and slot floor supplied until Q (proposed)?
2. **Q2 Labels.** Owner `SECURITY`, the accepted loader's three purposes and the new
   `CPMM_LP_SECURITY_BATCH` (proposed). Budget accounting, lane allocations and caps are Stage 4c.
3. **Q3 Mint slot floor.** The accepted mint request carries no `minContextSlot` and Stage 4a does
   not compare the mint account's slot with the floor, so the LP batch and the mint account can
   come from different provider slots. Proposed: record both slots (the recomputed provenance
   already holds them) and leave any floor for the mint request, with its Stage 4a check, to a
   separately reviewed change. Should Stage 4b or Q instead require the mint slot to be at or
   above the floor?
4. **Q4 Retries.** One exchange per component (proposed). A retry policy would need a rule for
   which exchange Stage 4a evaluates; deferred to Stage 4c.
5. **Q5 Provider base64.** Should canonical-base64 strings in RugCheck and bundler JSON also be
   decoded and scanned (withholding on any finding), at the cost of false withholds?
6. **Q6 Active-window role.** Add the `SECURITY` source role with Stage 4c (proposed) or with Q?
7. **T3** remains open: whether RugCheck and the bundler proxy are required for CPMM. Until it is
   decided, `securityRequirementsComplete` stays literal `false` and the scoped result is the only
   positive result this bundle can give.
