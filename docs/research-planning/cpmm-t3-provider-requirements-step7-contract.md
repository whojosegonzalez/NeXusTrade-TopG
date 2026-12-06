# Step 7 CPMM T3 Provider Requirements Contract (Revision 2, Design Only, For Review)

**Status**: design only, committed locally from `aba6ec480ef445f4d034753f43943b146ec19718` for
review. Nothing here is implemented, approved or authorized for live use. No code, profile,
operator packet, credential load, provider request, socket, capture, wallet or historical-evidence
change is part of it. The V4 implementation and any provider capture are separate reviews. Every
qualification and admission flag stays literal `false` (Q's O4 is unchanged). V1, V2 and V3
results keep their current verification output, and capture `cpmm-active-window-04` is not
qualified retroactively.

**Revision 2** records the review decisions on revision 1 (§0, `D` rows) and adds what revision 1
left out:

1. The required RugCheck fields: all four, with the finding that the accepted validator's
   `AVAILABLE` guarantees only two of them (§2.1).
2. How verification exposes the recomputed Gate 11 inputs (§3).
3. How V4 enables the two lanes (§4.2), how a shared-session `429` or redirect stop surfaces (§5),
   and how late or missing evidence is reported (§6).
4. Freshness at the recorded `D`, including timer overshoot (§7).
5. HTTP response limits, security-bundle storage and the transaction recorder, accounted
   separately (§8). This corrects revision 1, which assumed the transaction recorder's exchange
   bounds had to grow: that recorder never stores provider bodies (§8.4).
6. Remaining decisions (§13) and proposed offline acceptance tests (§14).

It builds on:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  `CpmmPaperSecurityContext.ts`, whose aggregate has `rugCheckRequirement: "UNDECIDED"`,
  `bundlerRequirement: "UNDECIDED"` and a literal `false` `securityRequirementsComplete` (§6.3), and
  T3 open (§9).
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  `cpmm-security-evidence.ts`, which already defines the `RUGCHECK` and `BUNDLER` components
  (purposes `RUGCHECK_REPORT` and `SOLANA_TRACKER_BUNDLERS`, class `PROVIDER_JSON`,
  `exchanges/rugcheck.json` and `exchanges/bundler.json`).
- Stage 4c ([`cpmm-security-retrieval-budget-step7-stage4c-contract.md`](cpmm-security-retrieval-budget-step7-stage4c-contract.md)):
  profile V3, the `D` boundary (§3), the settle wait and evaluation at the recorded `D` (§8) and
  failure handling (§11).
- Q ([`cpmm-combined-qualification-step7-q-contract.md`](cpmm-combined-qualification-step7-q-contract.md)):
  rows 1 to 16, row 15 (`REQUIREMENTS_UNDECIDED`) as the best reachable status, open question O5.
- The accepted validators in `PaperCandidateSecurityContext.ts`, `BuyGateTriggerService.ts`
  (`validateRugCheckReportPayload`, Gate 11) and `PaperSolanaTrackerBundlerAdapter.ts`, and the
  shared `PaperRequestSession.ts`.

## 0. Decisions in brief

`D`: decided by review. `P`: proposed here.

| Id        | Decision                                                                                                                                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T3-1**  | D. V4 paper qualification requires both RugCheck and Solana Tracker bundler evidence (§1).                                                                                                                                                         |
| **T3-2**  | D. RugCheck evidence must carry all four Gate 11 fields (`rugScore`, `hasDangerRisk`, `top10HolderPct`, `holdersCount`); bundler evidence must carry the provider-reported `bundlerPct` (§2).                                                      |
| **T3-3**  | D. Gate 11 thresholds stay in strategy integration (Z). Q requires evidence, never threshold results (§2.3).                                                                                                                                       |
| **T3-4**  | D. V1 to V3 behavior and verification are preserved; the requirement applies only to V4 (§11).                                                                                                                                                     |
| **T3-5**  | D. One attempt per provider, dispatched only after a usable cutoff, in parallel with the LP checks, no retries; the 32 `SOLANA_RPC` attempts are unchanged (§4).                                                                                   |
| **T3-6**  | P. Verification exposes the recomputed values as `gate11Inputs` in the Q report, only for `QUALIFIED` results, taken from the verifier's recomputation, never from the runtime claim (§3).                                                         |
| **T3-7**  | P. V4 enables the lanes through the profile alone (`RUGCHECK` and `SOLANA_TRACKER` exactly `1` attempt each, session `34`), checked at setup and at verification (§4.2).                                                                           |
| **T3-8**  | P. Provider requests keep the shared session's stop rules. A stop at or before `D` is recorded in a V4 decision-state field and blocks qualification (`SESSION_STOPPED_BY_D:<reason>`); a stop after `D` leaves the decision and is reported (§5). |
| **T3-9**  | P. Late and missing provider evidence uses the existing Q rows 8 to 13 with component-specific reasons; nothing late or missing can pass (§6).                                                                                                     |
| **T3-10** | P. Freshness is evaluated only at the recorded `D`; overshoot past `F` makes the flow `STALE_DATA`, and Q never combines it with fresh provider evidence (§7).                                                                                     |
| **T3-11** | P. A provider response that cannot be stored becomes a per-component `WITHHELD_STORAGE_LIMIT`, never a whole-seal refusal; the transaction recorder is unchanged (§8).                                                                             |
| **T3-12** | P. Versioning: result manifest version `4`, Stage 4b `evidenceSchemaVersion: 2` (claim with metrics and the policy), V4 decision state with the stop field; every V1 to V3 path is untouched (§11).                                                |

## 1. Why both providers

Gate 11 (`BuyGateTriggerService`, "RugCheck Security & Holder Concentration Gate") on its final,
security-qualified path (`requireVerifiedHolders: true`) fails closed unless all five inputs are
present and valid:

| Gate 11 input    | Only accepted source                                                           | Fail-closed reason if absent                     |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------------------------------ |
| `holdersCount`   | RugCheck report (`totalHolders`)                                               | `REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN` |
| `rugScore`       | RugCheck report (`score`)                                                      | `REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN` |
| `hasDangerRisk`  | RugCheck report (`risks[].level`)                                              | `REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN` |
| `top10HolderPct` | RugCheck report (`topHolders[0..9].pct`)                                       | `TOP_10_CONCENTRATION_UNKNOWN`                   |
| `bundlerPct`     | Solana Tracker bundlers (`initialPercentage`, via `adaptPaperBundlerSnapshot`) | `BUNDLER_CONCENTRATION_UNKNOWN`                  |

RugCheck never supplies bundler concentration, and Solana Tracker supplies nothing else Gate 11
reads. Requiring both makes a V4 `QUALIFIED` result carry exactly the evidence Gate 11's final path
needs, sealed at the same `D`, so Z needs no second evidence decision. It matches the AMM v4 pilot,
which required "LP, mint/freeze authorities, RugCheck and bundler evidence no older than 15 s" for
each decision.

## 2. What is required

### 2.1 RugCheck: all four fields

**Finding**: the accepted RugCheck path returns `AVAILABLE` whenever
`validateRugCheckReportPayload` accepts the payload. That validator requires a finite,
non-negative `score` and a well-formed `risks` array, so `rugScore` and `hasDangerRisk` are always
present on `AVAILABLE`. It leaves `holdersCount` undefined when `totalHolders` is not a
non-negative safe integer, and `top10HolderPct` undefined when `topHolders` is absent, empty, has
an invalid entry or sums above 100. `AVAILABLE` alone therefore does not meet T3-2.

V4 requires, on top of the accepted status `AVAILABLE` (unchanged, not reimplemented):

| Field            | Required form             | Missing or invalid                               |
| ---------------- | ------------------------- | ------------------------------------------------ |
| `rugScore`       | finite number `>= 0`      | `REQUIRED_FIELD_MISSING:RUGCHECK:rugScore`       |
| `hasDangerRisk`  | boolean                   | `REQUIRED_FIELD_MISSING:RUGCHECK:hasDangerRisk`  |
| `top10HolderPct` | finite number in `[0, 1]` | `REQUIRED_FIELD_MISSING:RUGCHECK:top10HolderPct` |
| `holdersCount`   | non-negative safe integer | `REQUIRED_FIELD_MISSING:RUGCHECK:holdersCount`   |

Each missing field is its own code; all are reported. The forms are the ones Gate 11's final path
already checks (`isValidConcentration`, `isSafeNonNegativeInteger`, finite non-negative score,
boolean danger flag), so a field V4 accepts is a field Gate 11 accepts.

### 2.2 Bundler: provider-reported `bundlerPct`

V4 requires the accepted status `QUALIFIED_PAPER_PROXY`, whose `bundlerPct` is the adapter's
normalized `initialPercentage` in `[0, 1]` (the adapter's type guarantees a number on that status).
V4 rechecks the form (`REQUIRED_FIELD_MISSING:BUNDLER:bundlerPct` otherwise, which a genuine
`QUALIFIED_PAPER_PROXY` cannot produce). Its provenance stays `PROVIDER_REPORTED_UNVERIFIED`.
`currentHoldingPct` is recorded but is never a requirement and never a Gate 11 input.

### 2.3 Where the requirement is evaluated, and what it is not

- A named policy constant, `CPMM_SECURITY_REQUIREMENT_POLICY_V1 = { rugCheck: "REQUIRED",
bundler: "REQUIRED", rugCheckFields: [the four], bundlerFields: ["bundlerPct"] }`, is passed
  to Stage 4a by the V4 composition and sealed in the V4 bundle.
- Stage 4a, given the policy, computes `requirementCodes` (the §2.1 and §2.2 codes plus any
  component that is not available) and `securityRequirementsComplete = lpAndAuthoritiesSatisfied
&& requirementCodes is empty`. Without a policy it returns today's aggregate byte for byte.
- Q requires evidence only: present, completed by `D`, at most `15,000 ms` old at `D`, body read
  and stored, recomputation `REPRODUCED`, the accepted success status and the required fields.
- Q does **not** apply `maxRugScore` (700), `rejectDangerRisks`, `maxTop10HolderPct` (0.30), the
  holder floors or the bundler ceilings (0.50 micro-cap, 0.85 established); the cohort
  (`isEstablished`) is not known to Q at all. A `QUALIFIED` V4 result can still be rejected by
  Gate 11 in Z.

### 2.4 Classification in Q

Rows 8 to 13 already handle components generically; with `RUGCHECK` and `BUNDLER` in the V4 plan
they apply unchanged. The V4 code-table entries, consistent with Q §6.4:

| Stage 4a code (RugCheck or bundler)                                                                                                                   | Q class                     | Row |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --- |
| Component `ABSENT` (`NOT_REQUESTED`, `DECLINED`), `EVIDENCE_MISSING`                                                                                  | `MISSING_REQUIRED_EVIDENCE` | 8   |
| `COMPLETED_AFTER_DECISION`, `COMPLETION_TIME_MISSING`, `STALE_RETRIEVAL_EVIDENCE`, `RETRIEVAL_TIMES_INVALID`, `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE` | `MISSING_REQUIRED_EVIDENCE` | 9   |
| Body `WITHHELD` (including `WITHHELD_STORAGE_LIMIT`, §8.3)                                                                                            | `MISSING_REQUIRED_EVIDENCE` | 10  |
| `RESPONSE_NOT_JSON`, `FUTURE_DATED_EVIDENCE`, `RETRIEVAL_TIME_MISMATCH`, `REQUEST_IDENTITY_MISMATCH`                                                  | `EVIDENCE_UNUSABLE`         | 13  |
| `PAYLOAD_MINT_MISSING`, `PAYLOAD_MINT_MISMATCH`, `VALIDATION_REJECTED`, `PARSE_FAILED:*`, `ADAPTER_REJECTED:*`                                        | `EVIDENCE_UNUSABLE`         | 13  |
| `REQUIRED_FIELD_MISSING:*`                                                                                                                            | `EVIDENCE_UNUSABLE`         | 13  |
| `AVAILABLE` with all four fields; `QUALIFIED_PAPER_PROXY` with `bundlerPct`                                                                           | usable                      | 16  |

No provider code is `REQUIREMENT_FAILED` (row 14): a rejected, unparseable or incomplete response
is unusable evidence, not a measured negative. Following O7, an unlisted code is `UNCLASSIFIED` in
row 13, and Q17's scan is extended to the two provider status unions and the new codes.

### 2.5 Rows

- Row 1 accepts manifest versions `3` and `4`. Row 15 (`REQUIREMENTS_UNDECIDED`) applies only to
  version `3`, whose bundles carry no policy.
- For version `4`, row 15 does not apply; row 16 (`QUALIFIED`) applies when no row 1 to 14 does,
  every part is `ok`, `lpAndAuthoritiesSatisfied` and `securityRequirementsComplete` are `true`,
  and scoped status is `ESTABLISHED`.
- One cumulative row is added among rows 6 to 14: **session stopped by `D`** (§5), class
  `EVIDENCE_MISSING`, reason `SESSION_STOPPED_BY_D:<stop reason>`.

## 3. Exposing the recomputed values for Gate 11

### 3.1 The sealed claim (Stage 4b `evidenceSchemaVersion: 2`)

Today's runtime claim records each provider part as `{ status, code, available, provenance }` with
timing only; it carries no metrics and no `bundlerPct`, so a verifier cannot expose them. V4's
claim schema (version 2, used only in V4 bundles) adds:

- `rugCheck.metrics`: `{ rugScore, hasDangerRisk, top10HolderPct, holdersCount }`, each the value
  or `null` when absent (`null` means absent; no field is defaulted);
- `bundler.bundlerPct` and `bundler.currentHoldingPct` (`null` when absent);
- `aggregate.policy` (the §2.3 constant, by value), `aggregate.requirementCodes` and the computed
  `securityRequirementsComplete`.

The verifier recomputes Stage 4a from the sealed bytes at the sealed `D` and floor, as today, and
compares every new field (`sameJson`); any difference is a `MISMATCH` finding, which Q already
maps to row 5 (`CONTRADICTED`) or row 3. Version 1 bundles keep today's schema and comparison.

### 3.2 The scoped result

The V4 scoped result adds `rugCheck` and `bundler` parts in the form the LP and authority parts
already use (`status`, `code`, `basis`, `available`), each `null` when its basis is not `FULL`, and
replaces the literal requirement fields with the recomputed policy values. Values come only from
`recomputation.recomputed`, never from `sealedClaims`.

### 3.3 The Q report's `gate11Inputs`

The Q report gains one field, `gate11Inputs`:

- `null` unless the status is `QUALIFIED`. A result that is not qualified exposes no strategy
  input, so Z cannot take inputs from a run that failed any evidence check.
- When present:

```ts
gate11Inputs: {
  source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D";
  decisionTimeMs: number; // the verified D
  candidateMint: string; // the verified target
  rugScore: number;
  hasDangerRisk: boolean;
  top10HolderPct: number;
  holdersCount: number;
  bundlerPct: number;
  bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED";
  bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY";
  requireVerifiedHolders: true; // the Gate 11 path these inputs are for
  thresholdsApplied: false;
  strategyGateAdmitted: false;
}
```

- The five value names are Gate 11's `marketContext` keys, so Z maps them without translation.
  `currentHoldingPct` is deliberately absent.
- The CLI prints the same values in the `qualification` section and on a `[VERIFY] Gate 11
inputs:` line for `QUALIFIED` results only. Exit codes are unchanged.
- Nothing in Q, the verifier or the CLI calls Gate 11.

## 4. Retrieval

### 4.1 Dispatch (T3-5)

- In the during-observation hook, right after the enumeration returns a usable cutoff, the V4
  helper calls `session.dispatch` four times without awaiting: the LP batch and the mint account
  (`SOLANA_RPC`, as V3), the RugCheck report (`RUGCHECK`) and the bundlers request
  (`SOLANA_TRACKER`), all owner `SECURITY`, before the first readiness poll.
- The lanes are separate chains in the shared session, so both provider calls dispatch at once,
  in parallel with the LP checks; neither waits for the `2,500 ms` RPC pacing or for LP results.
  No `SOLANA_RPC` attempt is used by a provider call.
- Each lane allows one attempt, so a provider call is never queued behind another on its lane
  and never retried. A failure is final for the run.
- Dispatch is unconditional once the cutoff is usable, so the plan and the request count do not
  depend on outcomes. An unusable enumeration dispatches nothing (`ABSENT`, `NOT_REQUESTED`).
- Requests: `GET {rugCheckBase}/v1/tokens/{mint}/report` with `Accept: application/json`;
  `GET {solanaTrackerBase}/tokens/{mint}/bundlers` with `Accept` and `x-api-key`. Stage 4b stores
  only the fixed descriptors (`method`, `endpointLabel`, `pathTemplate`), never a URL or header.
- Readiness waits for all four tracked calls to settle, still bounded by `F`, which is never
  extended. The capture aborts the security queue at `D` as today; a provider call cannot be
  queued at `D`, so this changes only the RPC calls.

### 4.2 How V4 enables the two lanes (T3-7)

| Check                           | V4 rule                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile values                  | §9.1: `RUGCHECK` and `SOLANA_TRACKER` exactly `1` attempt each; `DEXSCREENER` `0`; `session.maxHttpAttempts = SOLANA_RPC (32) + 1 + 1 = 34`                                                                               |
| Profile relations               | `checkCpmmActiveWindowProfile` for V4: the V3 relations for `SOLANA_RPC` (`reservedAttempts = 10`, `32 >= 10 + 22`) plus the sum relation above and the exact provider values                                             |
| Setup refusals                  | `PROVIDERS_REQUIRE_PROFILE_V4` (provider options with V1 to V3), `PROFILE_V4_REQUIRES_PROVIDER_ENDPOINTS` (missing base URL or key), `PROVIDER_ENDPOINT_INVALID` (not `https`, has query, userinfo or fragment)           |
| V1 to V3                        | Unchanged: provider lanes disabled; a V3 run never reads provider options                                                                                                                                                 |
| Verification of the bundle (V4) | The V3 ledger checks extended: `RUGCHECK_REPORT` only on `RUGCHECK`, `SOLANA_TRACKER_BUNDLERS` only on `SOLANA_TRACKER`, owner `SECURITY`, at most one each; any other owner or purpose on a provider lane fails the role |
| Verification of the profile     | The recorded label `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4` and the complete limits, checked for every version `4` result as V3 does today (`PROFILE_LABEL`, `PROFILE_LIMITS`)                                     |
| Ledger agreement (Stage 4c C10) | Covers the provider entries like the RPC ones                                                                                                                                                                             |

## 5. Shared-session `429` and redirect stops (T3-8)

### 5.1 What the accepted session does (unchanged)

`PaperRequestSession` stops the whole session on the first HTTP `429` on any lane (recognized from
the status before any body read, error `HTTP_429_RECEIVED`) and on any redirect (`redirect:
"manual"`; a `3xx`, opaque redirect or redirected response, error `HTTP_REDIRECT_REJECTED`). The
stop:

- records the error and `httpStatus` on the provider's own ledger entry, with its real
  `completedAtMs`;
- aborts every in-flight request on every lane (`REQUEST_ABORTED`) and refuses every later one
  (`REQUEST_SESSION_STOPPED`, no ledger entry);
- notifies the connection owner, which terminates `SESSION_STOPPED`; when the owner settles, the
  run core aborts the during-observation hook.

V4 keeps this rule. A provider `429` or redirect means the run's request assumptions are void, so
it is not isolated from the flow. The alternative, a separate provider session, is listed in §13.

### 5.2 How it surfaces

The stop races the capture: after the stop, the readiness poll can find nothing outstanding and
capture before the run core aborts the hook. V4 makes the outcome explicit in both orders by
reading `session.getStopReason()` inside the synchronous capture, immediately after the clock read
that sets `D`, into a new V4 decision-state field `sessionStopReasonAtDecision`.

| When the stop happens                   | Decision                                         | Result and evidence                                                                                                                     | Q                                                                                                              |
| --------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Before `D`; the hook is aborted first   | No capture (`DECISION_NOT_CAPTURED`)             | `sessionStopReason` in the result (existing); the provider entry sealed with its error; the security role as Stage 4c §8 and §11 define | As any run without a captured decision today (no eligible flow, row 6, or row 3), plus row 9 for each provider |
| Before `D`; capture wins the race       | Captured; `sessionStopReasonAtDecision` non-null | As above, and the field in the decision state                                                                                           | New row: `SESSION_STOPPED_BY_D:<reason>`, cumulative with rows 6 to 14                                         |
| After `D` (the `429` arrives after `D`) | Unchanged; `sessionStopReasonAtDecision` `null`  | `sessionStopReason` in the result; the provider entry completed after `D`; RPC calls still in flight are aborted                        | Row 9 (`COMPLETED_AFTER_DECISION` or `...:ERROR:HTTP_429_RECEIVED`) for each affected component                |

In every case the reason for the provider component is
`MISSING_REQUIRED_EVIDENCE:<RUGCHECK|BUNDLER>:ERROR:<HTTP_429_RECEIVED|HTTP_REDIRECT_REJECTED>`,
and a component refused by the stopped session is
`MISSING_REQUIRED_EVIDENCE:<component>:DECLINED`. A stop can never produce a pass. The CLI prints
the stop reason in the run section and in the `qualification` reasons.

## 6. Late and missing evidence (T3-9)

| Event                                         | Recorded (ledger, bundle)                                              | Stage 4a at the recorded `D`                                  | Q reason (row)                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Enumeration unusable                          | No provider dispatch; `ABSENT`, `NOT_REQUESTED`                        | `EVIDENCE_MISSING`                                            | As any uncaptured decision today; `...:<component>:NOT_REQUESTED` (8) if reached |
| Refused by a stopped session or a ceiling     | No ledger entry; `ABSENT`, `DECLINED` with the refusal code            | `EVIDENCE_MISSING`                                            | `...:<component>:DECLINED` (8)                                                   |
| In flight at `D`, completes later             | Entry with real `completedAtMs > D`                                    | `COMPLETED_AFTER_DECISION`                                    | `...:<component>:NOT_COMPLETE_BY_D` (9)                                          |
| Timeout (`10,000 ms`), network error, abort   | Entry with `error`; body `NOT_READ`                                    | `REQUEST_NOT_OK` / `RESPONSE_INCOMPLETE`                      | `...:<component>:ERROR:<error>` (9)                                              |
| `429` or redirect                             | Entry with `error`, status kept; session stopped (§5)                  | `REQUEST_NOT_OK`                                              | `...:ERROR:HTTP_429_RECEIVED` or `...:ERROR:HTTP_REDIRECT_REJECTED` (9)          |
| Other non-2xx status                          | Entry and body retained                                                | `REQUEST_NOT_OK`                                              | `...:<component>:REQUEST_NOT_OK` (9)                                             |
| Declared or streamed size over the lane limit | `RESPONSE_TOO_LARGE`; `NOT_READ` or `PARTIAL_OVERFLOW`, withheld whole | `RESPONSE_INCOMPLETE`                                         | `...:<component>:BODY_NOT_READ` (9) or `...:BODY_WITHHELD` (10)                  |
| Body not storable (§8.3)                      | Payload `WITHHELD` with its reason                                     | Not recomputable from storage                                 | `...:<component>:BODY_WITHHELD` (10)                                             |
| Unindexed mint, invalid payload               | Body retained                                                          | `VALIDATION_REJECTED`, `PARSE_FAILED:*`, `ADAPTER_REJECTED:*` | `EVIDENCE_UNUSABLE:<part>:<code>` (13)                                           |
| A required field absent                       | Body retained                                                          | `AVAILABLE`, `requirementCodes` set                           | `EVIDENCE_UNUSABLE:RUGCHECK:REQUIRED_FIELD_MISSING:<field>` (13)                 |
| Dispatched but no observer evidence           | No evaluation, no seal (Stage 4c §8.3)                                 | Not evaluated                                                 | Row 3 or row 7 as today                                                          |

Every listed event leaves the flow result and the other components' evidence unchanged, except a
session stop (§5), which ends the run's other requests too.

## 7. Freshness at the recorded `D`, including timer overshoot (T3-10)

- Stage 4a evaluates every component at **the recorded `D`** (Stage 4c §8.2), never at a later
  finalization time, and the verifier recomputes at the sealed `D`.
- Provider calls are dispatched after the enumeration returned, so `d >= R` (the cutoff's
  retrieval time). Without overshoot, `D <= F = R + 15,000`, so `D - d <= 15,000` by construction
  and Stage 4a's freshness check (inclusive) passes; it is still checked.
- **Overshoot**: the run has no timer at `F`; a late poll can capture `D > F`. Then the flow
  decision age `D - R > 15,000` and the reconciliation reports `STALE_DATA` (row 6). A provider
  dispatched at `d` can still be fresh by itself (`D - d <= 15,000` when `d >= D - 15,000`) or stale
  (`STALE_RETRIEVAL_EVIDENCE`); either way Q never combines a stale flow with fresh security
  evidence, so the run cannot qualify.
- A provider completing in `(F, D]` is accepted by Stage 4a as completed by `D`; it matters only
  if the flow is also fresh, which overshoot rules out.
- Cancellation at `D` does not affect provider calls (never queued). One in flight at `D` keeps
  its real completion time (row 9), within the request timeout, the `2,000 ms` settle wait or the
  session stop at the observation snapshot, as for the RPC calls today.

## 8. Limits and storage, accounted separately (T3-11)

### 8.1 HTTP layer (session lanes)

| Lane             | `maxResponseBytes`                                                           | Timeout     | Over the limit                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `RUGCHECK`       | `4,194,304` (accepted AMM v4 option; reports over 1 MiB were observed there) | `10,000 ms` | Declared `content-length` over the limit: `RESPONSE_TOO_LARGE`, body `NOT_READ`; streamed overflow: `PARTIAL_OVERFLOW`, withheld whole |
| `SOLANA_TRACKER` | `1,048,576`                                                                  | `10,000 ms` | The same                                                                                                                               |
| `SOLANA_RPC`     | `262,144` (unchanged)                                                        | `10,000 ms` | Unchanged                                                                                                                              |

### 8.2 Composition capture

`captureCpmmSecurityExchange` copies the body up to Stage 4b's `maxBodyBytes` (`8 MiB`, the
sanitizer's payload limit), which admits both provider limits. No change.

### 8.3 Security-bundle storage (Stage 4b)

A complete provider body is parsed and scanned before storage; each outcome is per component:

| Check                                 | Limit                               | Outcome today                                  |
| ------------------------------------- | ----------------------------------- | ---------------------------------------------- |
| UTF-8 JSON, no duplicate keys         | `500,000` nodes, depth `64`         | `WITHHELD_NOT_JSON`                            |
| Base64-string scan                    | `4,096` candidates, `4 MiB` decoded | `WITHHELD_SCAN_INCONCLUSIVE`                   |
| Sanitizer                             | Credential residue                  | `REDACTED` or `WITHHELD_SANITIZER`             |
| Rendered `exchanges/<component>.json` | `maxFileBytes` `8 MiB`              | `FILE_LIMIT`: **the whole seal is refused**    |
| All files                             | `maxBundleBytes` `64 MiB`           | `BUNDLE_BYTE_LIMIT`: the whole seal is refused |

Two consequences for V4:

1. **Seal refusal must not depend on a provider body.** The stored payload is a UTF-8 string inside
   a JSON file, so JSON escaping can roughly double a body (every `"` becomes `\"`). A 4 MiB
   RugCheck body can therefore render above `8 MiB` and refuse the whole seal, which would lose the
   LP and mint evidence too (role `ABSENT`). V4 adds a pre-render check in Stage 4b: a provider
   response whose rendered exchange file would exceed `maxFileBytes` is stored `WITHHELD` with
   reason `WITHHELD_STORAGE_LIMIT`, `originalBytes` and `originalSha256` kept. Only that component
   is affected (row 10). The worst-case bundle (LP `256 KiB` and mint `256 KiB` bodies, two
   provider files at `8 MiB` each, metadata) stays under `64 MiB`.
2. **Large RugCheck reports may be withheld by the scan.** Base58 addresses of 44 characters (a
   subset of the base64 alphabet, length a multiple of 4) decode as canonical base64, so a report with more than `4,096` such strings (or
   `4 MiB` decoded) is `WITHHELD_SCAN_INCONCLUSIVE`. How often real reports reach this is not
   measured; it is an availability risk (§10), not a correctness one.

### 8.4 Transaction recorder (unchanged)

The observation recorder stores bodies only for transaction-purpose exchanges
(`CPMM_TX_PURPOSE`); every other exchange, including both provider calls, is counted by
`lane|owner|purpose` (at most `64` keys). The adapter's evidence recorder ignores other purposes
too. So the provider calls add two counted keys and no stored bytes: `recorder.maxExchangeRecords`
(`32`), `maxExchangeBodyBytes` (`8,388,608`), `maxPayloadBytesPerRecord` (`262,144`) and
`evidenceRecorder.maxPendingEvidence` stay as in V3. Revision 1's proposal to raise them is
withdrawn.

## 9. Request budget

### 9.1 Profile V4 (only these change from V3)

| Limit                                      | V3                            | V4                                                  |
| ------------------------------------------ | ----------------------------- | --------------------------------------------------- |
| `session.maxHttpAttempts`                  | `32`                          | **`34`**                                            |
| `SOLANA_RPC` attempts / pacing / bytes     | `32` / `2,500 ms` / `262,144` | unchanged (8 reserved, 2 security, 22 transactions) |
| `RUGCHECK` attempts / pacing / bytes       | `0` / `1` / `1` (disabled)    | **`1` / `5,000 ms` / `4,194,304`**                  |
| `SOLANA_TRACKER` attempts / pacing / bytes | `0` / `1` / `1` (disabled)    | **`1` / `5,000 ms` / `1,048,576`**                  |
| `DEXSCREENER`                              | disabled                      | disabled                                            |
| Everything else                            | V3                            | V3                                                  |

The pacing values are inert at one attempt; they are the accepted defaults for those lanes.

### 9.2 External cost per run

| Provider       | Requests per V4 run                              | Credential | Documented quota                     |
| -------------- | ------------------------------------------------ | ---------- | ------------------------------------ |
| Solana RPC     | at most `32` (as V3)                             | RPC URLs   | as today                             |
| RugCheck       | exactly `1` after a usable cutoff, otherwise `0` | none       | none documented; no SLA              |
| Solana Tracker | exactly `1` after a usable cutoff, otherwise `0` | API key    | 2,500 per month, 3 per second (Free) |

At one request per run, quota is not the constraint; quota durability, coverage of new mints and
storage (§8.3) are.

## 10. Evidence availability

Every failure fails closed to `NOT_QUALIFIED`; none can produce a pass.

| Risk                                | What is known                                                                                 | Q effect                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------- |
| RugCheck not indexed for a new mint | Not measured for CPMM                                                                         | Row 13 or row 9                   |
| RugCheck fields missing             | `holdersCount` and `top10HolderPct` are optional in the accepted validator (§2.1)             | Row 13 (`REQUIRED_FIELD_MISSING`) |
| RugCheck body size or scan          | Over 1 MiB observed on AMM v4; scan and storage limits (§8.3)                                 | Row 9 or row 10                   |
| RugCheck latency                    | 855 ms and 1,023 ms measured on AMM v4; no SLA                                                | Row 9 if not complete by `D`      |
| A `429` or redirect from either     | Stops the whole session (§5)                                                                  | Row 6, new stop row, or row 9     |
| Solana Tracker coverage             | One reference capture (HTTP 200, 179 ms); detection method and new-launch coverage unverified | Row 13 or row 9                   |
| Solana Tracker key or quota         | Free plan quota; a missing key sends no header and is expected to be refused (not verified)   | Row 9 or row 13                   |

No V4 run exists, so the combined `QUALIFIED` rate is unknown and should be measured by a reviewed
V4 capture series before Z relies on it.

## 11. Versioning and compatibility (T3-4, T3-12)

| Artifact           | V1 / V2               | V3                                          | V4 (new)                                                          |
| ------------------ | --------------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| Result manifest    | `1` / `2`             | `3` with `SECURITY` role                    | `4` with `SECURITY` role                                          |
| Decision state     | unchanged             | unchanged                                   | adds `sessionStopReasonAtDecision`                                |
| Stage 4b bundle    | none                  | `evidenceSchemaVersion: 1`, no policy       | `evidenceSchemaVersion: 2`, policy, claim with metrics            |
| Stage 4a aggregate | none                  | literal `UNDECIDED`, `false`                | policy values, computed `securityRequirementsComplete`            |
| Q                  | `qualification: null` | rows 1 to 15; best `REQUIREMENTS_UNDECIDED` | rows 1 to 14, the stop row, row 16; `gate11Inputs` on `QUALIFIED` |

- Verification reads the version and the policy from the sealed evidence, never from current code.
  Every V1 to V3 code path keeps its inputs and outputs; the historical captures must verify with
  identical output.
- Flags stay literal `false` in every version.

## 12. Credentials and endpoints

- RugCheck: public base URL, no key; a reviewed endpoint constant.
- Solana Tracker: base URL and the `x-api-key` header. The key is passed to the sealer in
  `credentials.additional` and both base URLs in `credentials.urls`, so any echo is redacted or
  withholds the body; neither is recorded. Stage 4c C7 ("V3 loads no new credential") stays true for
  V3 and is superseded for V4 only.
- Development stays offline: tests inject fakes; no real key, `.env` read, provider request or
  socket. Loading the key belongs to a future reviewed V4 operator packet.

## 13. Remaining decisions (for review)

1. **Session isolation**: keep providers in the shared session, where a provider `429` stops the
   flow too (proposed, §5), or give providers a separate session with its own ceiling?
2. **Stop at or before `D`**: the new decision-state field and Q row (proposed), or treat any
   non-null `sessionStopReason` in the result as blocking without a decision-state change?
3. **Storage**: per-component `WITHHELD_STORAGE_LIMIT` (proposed), or lower the RugCheck lane limit
   until a worst-case rendered file fits `8 MiB`?
4. **RugCheck HTTP limit**: `4,194,304` (proposed, the accepted AMM v4 option) or `1,048,576`?
5. **`gate11Inputs` scope**: only on `QUALIFIED` (proposed), or on every V4 result with usable
   provider evidence, marked as not qualified?
6. **Manifest version**: `4` (proposed) or `3` distinguished by profile label and bundle schema?
7. **Measurement gate**: should Z wait for a reviewed V4 capture series that measures provider
   availability, the scan outcome on real reports and the `QUALIFIED` rate?
8. Unchanged from Q: O4 (whether `QUALIFIED` may ever set a flag).

## 14. Proposed offline acceptance tests

Synthetic only, offline guard, injected fetch, fake timers; no network, environment, `.env`,
`data/`, wallet or `.tmp/review-*` access. Real `PaperRequestSession` where a test names the
session.

| Id     | Case                                                                                                       | Expected                                                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-P01 | V4 profile values and relations; V1 to V3 profiles unchanged                                               | `34` = `32 + 1 + 1`; providers exactly `1`; DexScreener `0`; V3 deep-equal to today                                                                                 |
| T3-P02 | Setup: provider options with V3; V4 without endpoints or key; invalid endpoint                             | `PROVIDERS_REQUIRE_PROFILE_V4`, `PROFILE_V4_REQUIRES_PROVIDER_ENDPOINTS`, `PROVIDER_ENDPOINT_INVALID`; nothing dispatched                                           |
| T3-R01 | Usable cutoff: dispatch order and lanes                                                                    | Four `SECURITY` dispatches before the first poll; both provider dispatches at `d >= R`, not delayed by RPC pacing; `SOLANA_RPC` count equals V3 for the same script |
| T3-R02 | Unusable enumeration                                                                                       | No provider dispatch; both `ABSENT`, `NOT_REQUESTED`; ledger has no provider entry                                                                                  |
| T3-R03 | Second provider attempt attempted by a test seam                                                           | Refused `RUGCHECK_ATTEMPT_CEILING_REACHED` / `SOLANA_TRACKER_ATTEMPT_CEILING_REACHED`; no retry anywhere                                                            |
| T3-Q01 | Genuine V4 run, flow eligible, LP and authorities satisfied, both providers usable with all fields         | `QUALIFIED`; `gate11Inputs` equals the scripted values; `thresholdsApplied` and `strategyGateAdmitted` `false`; flags `false`                                       |
| T3-Q02 | As Q01 with each RugCheck field missing in turn (holders, top-10)                                          | `NOT_QUALIFIED`, `EVIDENCE_UNUSABLE:RUGCHECK:REQUIRED_FIELD_MISSING:<field>`; `gate11Inputs` `null`                                                                 |
| T3-Q03 | Gate 11-failing values (score 900, danger risk, top-10 0.9, bundler 0.95)                                  | Still `QUALIFIED`; values exposed unchanged (thresholds in Z)                                                                                                       |
| T3-Q04 | Every provider status in §2.4, one fixture each                                                            | The listed row and reason; Q17's scan covers both unions and the new codes                                                                                          |
| T3-S01 | `429` from RugCheck before `D`, hook aborted first                                                         | No decision; result `sessionStopReason` `HTTP_429_RECEIVED`; provider entry sealed with the error; Q as for any uncaptured decision, plus row 9 reasons             |
| T3-S02 | `429` before `D`, capture wins the race (scripted ordering)                                                | `sessionStopReasonAtDecision` `HTTP_429_RECEIVED`; Q `SESSION_STOPPED_BY_D:HTTP_429_RECEIVED`; RPC calls in flight `REQUEST_ABORTED`                                |
| T3-S03 | `429` from Solana Tracker after `D`                                                                        | Decision unchanged; field `null`; `COMPLETED_AFTER_DECISION` or `ERROR:HTTP_429_RECEIVED` for the bundler; not qualified                                            |
| T3-S04 | Redirect (`302`, opaque redirect, `redirected` response) from each provider                                | As S01 to S03 with `HTTP_REDIRECT_REJECTED`; the redirect is never followed                                                                                         |
| T3-L01 | Provider in flight at `D`, completes after `D`; timeout; network error                                     | `NOT_COMPLETE_BY_D` or `ERROR:<error>` (row 9); other components unchanged                                                                                          |
| T3-T01 | Timer overshoot (`D = F + 400 ms`) with providers complete by `D`                                          | Flow `STALE_DATA` (row 6); providers evaluated at the recorded `D`; never `QUALIFIED`                                                                               |
| T3-T02 | `D = F` exactly; provider completion at exactly `D`                                                        | Accepted (inclusive); `QUALIFIED` when everything else holds                                                                                                        |
| T3-B01 | RugCheck declared `content-length` over `4 MiB`; streamed overflow                                         | `NOT_READ` (row 9) and `PARTIAL_OVERFLOW` withheld whole (row 10)                                                                                                   |
| T3-B02 | Complete RugCheck body whose rendered file would exceed `8 MiB` (quote-dense, under `4 MiB`)               | `WITHHELD_STORAGE_LIMIT` for RugCheck only; seal succeeds; LP and mint verified; row 10                                                                             |
| T3-B03 | RugCheck report with more than `4,096` 44-character address strings                                        | `WITHHELD_SCAN_INCONCLUSIVE`; row 10; seal succeeds                                                                                                                 |
| T3-B04 | Transaction recorder with both provider exchanges                                                          | Two counted keys, no stored bodies; recorder limits equal V3                                                                                                        |
| T3-V01 | Claim tamper: change one metric or `bundlerPct` in `runtime-claims.json` and reseal                        | Recomputation `MISMATCH`; Q `CONTRADICTED` or row 3; `gate11Inputs` `null`                                                                                          |
| T3-V02 | Ledger tamper: provider purpose on the wrong lane, a second provider entry, a provider lane used by `FLOW` | The role fails; result not verified                                                                                                                                 |
| T3-V03 | Policy tamper: remove the policy from a V4 bundle; add one to a V3 bundle                                  | V4 fails verification; V3 fails (a V3 bundle never carries a policy)                                                                                                |
| T3-C01 | Credential echo: the key or a base URL inside a provider body                                              | `REDACTED` or withheld; residue scan clean; the key never appears in any file, ledger or CLI output                                                                 |
| T3-H01 | V1 to V3 compatibility                                                                                     | Scripted V1/V2/V3 windows byte-identical before and after; historical captures 01 to 04 verify with identical output; V3 Q output unchanged (row 15 at best)        |
| T3-CLI | CLI: `--profile v4` plan; `[VERIFY] Gate 11 inputs:` only on `QUALIFIED`; exit codes                       | Plan shows the four lanes and `34`; exit codes as V3; no line for non-qualified results                                                                             |

## 15. Limitations

- Provider availability, field completeness and the scan outcome on real CPMM reports are
  unmeasured; T3 makes them qualification dependencies.
- The bundler value is a provider-reported launch-allocation proxy, not current holdings, and its
  detection method is unverified.
- RugCheck has no documented quota or SLA.
- `QUALIFIED` will not mean Gate 11 passes; thresholds and the cohort stay in Z.
- One attempt per provider means no recovery from a transient failure inside a run.
- A provider `429` or redirect ends the whole run's requests, including flow retrievals still in
  flight.
