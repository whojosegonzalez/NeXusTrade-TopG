# Step 7 CPMM Combined Paper Qualification Contract (Q, Revision 2, Design Only, For Review)

**Status**: design only, for independent review. Nothing is implemented, wired, approved or
authorized. No source file, test, pin, profile, CLI flag, live run, capture, operator packet,
credential load, wallet or historical-evidence change is part of this revision. Every existing
qualification and admission flag stays literal `false`. T3 stays open. Capture
`cpmm-active-window-04` is not qualified retroactively.

**Revision 2** answers the review of revision 1 (`10738d0dba5b23fb52b7444ffd957446dc0589a3`):

1. One outcome and precedence table (§6) covers failed verification, a verified absent security
   role, withheld bodies, late or unread exchanges, missing slots and fully established negative
   results. Cross-bundle contradictions (`CONTRADICTED`) are kept apart from a token failing a
   requirement (`REQUIREMENT_FAILED`) and from incomplete evidence.
2. A non-null Stage 4b binding context is required only for the best outcome. Every other row is
   classified from fields that exist whenever Stage 4b integrity is `VERIFIED`, so verified but
   incomplete evidence is classified even when the context is `null` (§6.3).
3. A minimal typed projection (§4) is taken from the same result and Stage 4b verification pass:
   target, `D`, enumeration timing, cutoff and context slots, request identities, evidence
   availability and manifest digests. Affected files and pins are listed (§9).
4. Decided by this revision (were open questions): the mint context slot must meet the cutoff
   (former O1); a genuinely missing context slot is missing evidence (former O2); Q is computed on
   verification and never sealed (former O3).
5. Q01-Q15 are rewritten to state which outcomes the integrated verifiers can reach and which are
   defense in depth, tested at the classifier level only (§10). Q16-Q17 are added.

It builds on, all integrated on `main` at `a0ca181d4f9ba6e88926495c79bdc74b4721ecef`:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  the scoped CPMM security evaluation at a supplied `D`, with T3 (RugCheck and bundler required
  for CPMM) open and `securityRequirementsComplete` literal `false`.
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  the sealed security bundle. Its target, `decisionTimeMs` and `minimumContextSlot` are recorded
  as supplied inputs (`SUPPLIED_TARGET`, `SUPPLIED_DECISION_TIME`, `SUPPLIED_SLOT_FLOOR`), and
  §5.1 assigns their binding to Q.
- Stage 4c ([`cpmm-security-retrieval-budget-step7-stage4c-contract.md`](cpmm-security-retrieval-budget-step7-stage4c-contract.md)):
  profile V3, the `SECURITY` role of a version `3` result, and its asynchronous verification
  (profile for every V3 result, lanes, ceilings, typed security entries, ledger agreement). §9.4
  leaves to Q the binding of target, `D` and floor across bundles, and any combined eligibility.
- The active-window composition and result evidence
  ([`cpmm-active-window-composition-step7-contract.md`](cpmm-active-window-composition-step7-contract.md)):
  the runtime decision `D`, the decision state, and flow eligibility computed after sealing as of
  `D`.

**Purpose**: define when one verified V3 active-window result can be reported as qualified for
CPMM paper simulation: flow eligibility and the decided security requirements at the same `D`, for
the same pool and candidate mint, from the same session, with security evidence no older than the
enumeration cutoff slot. Q is computed on verification, read-only, and adds no request, retrieval,
profile, runtime behavior or sealed file. Strategy integration and admission stay in Z.

## 0. Decisions in brief

| Id      | Decision (D: decided by an earlier review or this revision's brief; P: proposed here)                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Q1**  | D. Q runs inside the asynchronous result verification of a version `3` result and is never sealed; versions `1` and `2` get `NOT_EVALUABLE:PROFILE_NOT_V3` (§3).                        |
| **Q2**  | P. Q reads only a typed projection built from that one verification pass and the Stage 4b binding verification it already awaits; nothing is read twice (§4).                           |
| **Q3**  | P. One precedence table (§6): verification failures, then cross-bundle contradictions, then flow, evidence and requirement classes, then the best outcome.                              |
| **Q4**  | P. Shared target: the Stage 4b plan's target equals the pool and mint the result's verified reconciliation binds; owned request identities equal them (§5.1).                           |
| **Q5**  | P. Decision time: the plan's `decisionTimeMs` equals the decision state's `D` exactly (§5.2).                                                                                           |
| **Q6**  | D. Cutoff slot: the plan's floor equals the enumeration cutoff slot; both the LP and the mint context slot must be at or above it; a genuinely missing slot is missing evidence (§5.3). |
| **Q7**  | P. Same decision: each owned security entry is dispatched in `[enumeration.decidedAtMs, D]` (§5.4).                                                                                     |
| **Q8**  | P. Only the best outcome requires a non-null Stage 4b binding context. `REQUIREMENT_FAILED` requires a reproduced, full-basis component, not the context (§6.3).                        |
| **Q9**  | D. While T3 is open the best status is `REQUIREMENTS_UNDECIDED`; `QUALIFIED` is unreachable. Every existing flag, outcome, status and file is unchanged (§7).                           |
| **Q10** | P. Stage 4a codes are mapped to classes by one closed table; an unlisted code is never a pass or a token failure (§6.4).                                                                |

## 1. What exists and what is missing

| Need                                  | Exists (same verification pass)                                                                                                                    | Missing (Q)                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Result status, codes, digest, outcome | `verifyCpmmActiveWindowResultWithSecurity`: `status`, `codes`, `manifestSha256`, `outcome`, `recomputed`, `security`                               | Nothing new                                                                 |
| Verified target                       | `recomputed.reconciliation.pool` (`{ poolAddress, candidateMint }` or `null`)                                                                      | A typed copy in the projection                                              |
| `D`, enumeration timing and cutoff    | The decision state the core verifier reads and checks (`decisionTimeMs`, `enumeration.decidedAtMs`, `enumeration.cutoff`)                          | Exposure: today the decision state stays inside the core verifier's capture |
| Supplied target, `D`, floor           | The Stage 4b plan, exposed only inside the binding context (non-null only when the scoped result is `ESTABLISHED`)                                 | Exposure whenever integrity is `VERIFIED` (additive, §9)                    |
| Evidence availability                 | Stage 4b `retention.components`, `recomputation.components` (status, basis), `transport.missingTiming`, scoped parts and slots                     | A typed copy in the projection                                              |
| Request identities and timing         | The Stage 4b ledger projection (Stage 4c §10.1): owned entries with `requestedIdentity`, `jsonRpcId`, times, `httpStatus`, `bodyComplete`, `error` | A typed copy in the projection                                              |
| One combined answer                   | None                                                                                                                                               | The classifier, table and report (§6, §7)                                   |

## 2. Terms

- **Result side**: the result manifest, lifecycle and decision state, as verified by the core
  result verifier in the current call.
- **Bundle side**: the Stage 4b bundle named by the `SECURITY` role, as verified by
  `verifyCpmmSecurityEvidenceForBinding` in the same call.
- **Owned entry**: a Stage 4b ledger entry with `ownership: "OWNED"` (component `LP_BATCH` or
  `MINT_ACCOUNT`); Stage 4c guarantees at most one of each, on `SOLANA_RPC`.
- **Part**: one Stage 4a scoped part: `LP`, `MINT_AUTHORITY`, `FREEZE_AUTHORITY` or
  `TOKEN_PROGRAM`. The last three come from the mint-account component.

## 3. Where Q runs (Q1)

`verifyCpmmActiveWindowResultWithSecurity` gains one additive field, `qualification`. It is `null`
for manifest versions `1` and `2` (alongside `security: null`), and for version `3` it is the frozen
report of §7, computed from the projection of §4 in the same call. Q never reads a file itself,
never re-reads a bundle, never throws (a thrown classifier gives `NOT_EVALUABLE:Q_THREW`), and
never changes `status`, `codes`, `outcome`, `recomputed` or `security`.

The CLI's `--verify` report for a version `3` result adds a `qualification` section; exit codes are
unchanged and are never derived from Q. The composition's own after-seal verification of a V3 run
carries the same additive field in memory; nothing it seals changes.

## 4. The projection (Q2)

Built once, after both verifiers return, from their return values and the core verifier's capture.
Every field is a primitive, a plain record or `null`; the projection is deeply frozen.

```ts
interface CpmmQualificationProjection {
  readonly version: 1;
  readonly result: {
    readonly manifestVersion: 1 | 2 | 3 | null;
    readonly status: CpmmActiveWindowResultStatus; // the final asynchronous status
    readonly codes: readonly string[];
    readonly manifestSha256: string | null; // digest of the result manifest bytes read
    readonly outcome: string | null;
    readonly paperOnlyFlowEligible: boolean | null; // manifest
    readonly paperFlowEligibleAsOfDecision: boolean | null; // recomputed section
    readonly refusals: readonly string[] | null; // recomputed section
    readonly target: { readonly poolAddress: string; readonly candidateMint: string } | null;
    readonly decisionTimeMs: number | null; // decision state, only when its checks are CONSISTENT
    readonly enumeration: {
      readonly decidedAtMs: number;
      readonly cutoff: { readonly slot: number; readonly retrievedAtMs: number };
    } | null; // decision state, only when its checks are CONSISTENT
  };
  readonly security: {
    readonly role: "PRESENT" | "ABSENT" | "INVALID";
    readonly absenceReason: string | null; // ABSENT only
    readonly check: "VERIFIED" | "FAILED" | "ABSENT" | "SOURCE_MISSING";
    readonly recordedManifestSha256: string | null; // the role's digest
    readonly readManifestSha256: string | null; // the binding verifier's digest of bytes read
    readonly integrity: "VERIFIED" | "FAILED" | null; // null when no bundle was read
    readonly plan: {
      readonly target: { readonly poolAddress: string; readonly candidateMint: string };
      readonly decisionTimeMs: number;
      readonly minimumContextSlot: number;
    } | null; // non-null whenever integrity is VERIFIED (new, §9)
    readonly contextAvailable: boolean; // the binding context is non-null
    readonly scoped: {
      readonly status: "ESTABLISHED" | "NOT_ESTABLISHED";
      readonly reasons: readonly string[];
      readonly lpAndAuthoritiesSatisfied: boolean;
      readonly parts: Readonly<
        Record<
          "LP" | "MINT_AUTHORITY" | "FREEZE_AUTHORITY" | "TOKEN_PROGRAM",
          {
            readonly status: string;
            readonly code: string | null;
            readonly ok: boolean; // satisfied (LP) or passed (the others)
            readonly basis: "FULL" | "METADATA";
          } | null
        >
      >;
      readonly contextSlots: { readonly lp: number | null; readonly mint: number | null };
    } | null;
    readonly components: Readonly<
      Record<
        "LP_BATCH" | "MINT_ACCOUNT",
        {
          readonly presence: "EXCHANGE" | "ABSENT";
          readonly absentReason: "DECLINED" | "NOT_REQUESTED" | null;
          readonly response: "ORIGINAL" | "REDACTED" | "WITHHELD" | "NOT_CAPTURED" | null;
          readonly recomputation: CpmmSecurityComponentStatus | null;
          readonly basis: "FULL" | "METADATA" | "PARTIAL" | null;
          readonly request: {
            readonly seq: number;
            readonly requestedIdentity: string;
            readonly jsonRpcId: number | string | null;
            readonly dispatchedAtMs: number;
            readonly completedAtMs: number | null;
            readonly httpStatus: number | null;
            readonly bodyComplete: boolean;
            readonly error: string | null;
          } | null; // the owned ledger entry, or null when none
        }
      >
    > | null;
    readonly ownedTimingUndetermined: boolean; // any transport.missingTiming with ownedInvolved
  } | null; // null for manifest versions 1 and 2
}
```

Sources, all from the current call:

| Field                                     | Source                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `result.status`, `codes`, `outcome`       | The asynchronous verifier's own return                                                             |
| `result.manifestSha256`                   | The core verifier's digest of the manifest bytes read                                              |
| `result.paperOnlyFlowEligible`            | The manifest the core verifier read                                                                |
| `result.refusals`, `...AsOfDecision`      | `recomputed` (null when analysis was unavailable)                                                  |
| `result.target`                           | `recomputed.reconciliation.pool`                                                                   |
| `result.decisionTimeMs`, `enumeration`    | The decision state in the core verifier's capture, only when `decisionStateChecks` is CONSISTENT   |
| `security.role`, `absenceReason`, `check` | The manifest's `SECURITY` role and the Stage 4c check                                              |
| `security.*ManifestSha256`, `integrity`   | The role, and the binding verifier's `manifestSha256` and `verification.integrity`                 |
| `security.plan`                           | The binding verifier's new additive `plan` field (§9)                                              |
| `security.scoped`                         | `verification.scoped` (parts, reasons, slots), copied                                              |
| `security.components`                     | `verification.retention.components`, `verification.recomputation.components`, owned ledger entries |
| `security.ownedTimingUndetermined`        | `verification.transport.missingTiming`                                                             |

The cutoff's `blockTimeSec`, the enumeration's anchor, the bodies, payload bytes and any credential
are not projected. Q needs none of them.

## 5. The cross-bundle bindings

### 5.1 Shared target (Q4)

- `security.plan.target.poolAddress` must equal `result.target.poolAddress`:
  `TARGET_MISMATCH:POOL`.
- `security.plan.target.candidateMint` must equal `result.target.candidateMint`:
  `TARGET_MISMATCH:MINT`.
- The owned LP entry's `requestedIdentity` must equal the result's pool
  (`TARGET_MISMATCH:LP_REQUEST`); the owned mint entry's must equal the result's candidate mint
  (`TARGET_MISMATCH:MINT_REQUEST`).

Comparisons are exact strings. `result.target` comes from the reconciliation, which binds the
acquisition's target (whose re-adapted pool state confirms the mint) to both history bundles and the
observation.

### 5.2 Decision time (Q5)

`security.plan.decisionTimeMs` must equal `result.decisionTimeMs` exactly:
`DECISION_TIME_MISMATCH`. No tolerance; no later time (seal, settle-wait end, verification) is a
decision time. Because Stage 4b recomputes Stage 4a at its plan's `D`, equality also means every
security freshness and causality code was decided at the flow's `D`.

`D`'s provenance limits are copied into the report, never strengthened (§7): eligibility is
`VERIFIED_AFTER_CAPTURE`, the answer at decision time is `NOT_AVAILABLE`, and
`decisionTimeProvenanceEstablishedAfterSealing` stays `false`.

### 5.3 Cutoff slot (Q6)

Let `C = result.enumeration.cutoff.slot`.

1. `security.plan.minimumContextSlot` must equal `C`: `SLOT_FLOOR_MISMATCH` (a contradiction).
2. Each component's context slot must be at or above `C`. A slot below `C` is
   `EVIDENCE_BEFORE_CUTOFF:<component>`, an evidence class (not a contradiction and not a token
   failure): the evidence describes the chain before the window the flow was decided on.
   - LP: the scoped `contextSlots.lp`; or the LP code `CONTEXT_SLOT_BELOW_MINIMUM`, which Stage 4a
     returns (without a slot) when the response is below the requested floor.
   - Mint: the scoped `contextSlots.mint`. The mint request carries no `minContextSlot`, so this is
     the only guard against a mint read from a node behind the window.
3. A genuinely missing slot is missing evidence, `MISSING_REQUIRED_EVIDENCE:<component>:CONTEXT_SLOT`:
   - LP: the LP code `CONTEXT_SLOT_INVALID` (the LP verifier requires a context slot);
   - mint: a mint component with `basis` `FULL` whose parts are present but whose
     `contextSlots.mint` is `null` (the accepted mint parser treats `context.slot` as optional).
     A slot that is `null` only because the component's body is unavailable (`basis` `PARTIAL`, parts
     `null`) is reported once, as the body's reason (§6), not again as a missing slot.

Q claims no slot coherence between the two components, or with the flow's transaction slots.

### 5.4 Same decision (Q7)

Each owned entry must satisfy `result.enumeration.decidedAtMs <= dispatchedAtMs <= result.decisionTimeMs`:
`SECURITY_DISPATCH_OUTSIDE_DECISION:<component>` (a contradiction).

## 6. Outcome and precedence

### 6.1 The table

Rows are evaluated top to bottom. Rows 1 to 5 are terminal: the first that applies gives the status
and its reasons, and nothing below is evaluated. Rows 6 to 14 are all evaluated; if any applies the
status is `NOT_QUALIFIED`, `reasons` lists every reason found in rows 6 to 14, and `primaryClass` is
the class of the first row that applied. Rows 15 and 16 apply only when nothing above did.

| Row | Condition (projection fields)                                                                                                                                                                                                         | Status                   | Class                | Reasons                                                                                                                                | Needs context |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 1   | `result.manifestVersion` is not `3`                                                                                                                                                                                                   | `NOT_EVALUABLE`          | `VERIFICATION`       | `PROFILE_NOT_V3`                                                                                                                       | No            |
| 2   | `result.status` is `ANALYSIS_UNAVAILABLE`                                                                                                                                                                                             | `NOT_EVALUABLE`          | `VERIFICATION`       | `ANALYSIS_UNAVAILABLE`                                                                                                                 | No            |
| 3   | `result.status` is anything else but `VERIFIED` (integrity, sources, decision state, claims, recomputation, any `SECURITY_ROLE:*`, `SOURCE_MISSING:SECURITY`)                                                                         | `NOT_EVALUABLE`          | `VERIFICATION`       | `RESULT_NOT_VERIFIED:<status>`, then `result.codes` copied                                                                             | No            |
| 4   | A field the rows below need is `null` on a `VERIFIED` result (`target`, `decisionTimeMs`, `enumeration`; and for a `PRESENT` role, `plan` or `components`)                                                                            | `NOT_EVALUABLE`          | `VERIFICATION`       | `PROJECTION_INCOMPLETE:<field>`                                                                                                        | No            |
| 5   | Role `PRESENT` and any §5.1, §5.2, §5.3 item 1 or §5.4 check fails                                                                                                                                                                    | `CONTRADICTED`           | `CROSS_BUNDLE`       | `TARGET_MISMATCH:*`, `DECISION_TIME_MISMATCH`, `SLOT_FLOOR_MISMATCH`, `SECURITY_DISPATCH_OUTSIDE_DECISION:*`                           | No            |
| 6   | Flow not eligible: outcome not `DECIDED_PAPER_FLOW_ELIGIBLE`, or `paperOnlyFlowEligible` or `paperFlowEligibleAsOfDecision` not `true`                                                                                                | `NOT_QUALIFIED`          | `FLOW_NOT_ELIGIBLE`  | `FLOW_NOT_ELIGIBLE`, then `result.refusals` copied                                                                                     | No            |
| 7   | Verified absent role: `security.role` `ABSENT`, `check` `ABSENT`                                                                                                                                                                      | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:<absenceReason>`                                                                              | No            |
| 8   | Component `ABSENT`                                                                                                                                                                                                                    | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `MISSING_REQUIRED_EVIDENCE:<component>:DECLINED` or `...:NOT_REQUESTED`                                                                | No            |
| 9   | Late or unread exchange: owned entry with `completedAtMs` `null` or `> D`, `error` non-null, or `bodyComplete` `false`; or a part code in the late or transport rows of §6.4                                                          | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `MISSING_REQUIRED_EVIDENCE:<component>:NOT_COMPLETE_BY_D`, `...:ERROR:<error>`, `...:BODY_NOT_READ` or `...:<code>`                    | No            |
| 10  | Withheld body: `response` `WITHHELD` or `REDACTED` with `basis` `PARTIAL`                                                                                                                                                             | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `MISSING_REQUIRED_EVIDENCE:<component>:BODY_WITHHELD`                                                                                  | No            |
| 11  | Owned timing undetermined (`ownedTimingUndetermined`)                                                                                                                                                                                 | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `MISSING_REQUIRED_EVIDENCE:TIMING_UNDETERMINED`                                                                                        | No            |
| 12  | Missing or early slot (§5.3 items 2 and 3)                                                                                                                                                                                            | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `MISSING_REQUIRED_EVIDENCE:<component>:CONTEXT_SLOT`, `EVIDENCE_BEFORE_CUTOFF:<component>`                                             | No            |
| 13  | Other unusable or unreproduced evidence: a part code in the evidence-unusable row of §6.4; a component `recomputation` other than `REPRODUCED`; scoped reasons `MISSING_EVIDENCE`, `NO_RECORDED_RESULT` or `COMPONENT_NOT_REPRODUCED` | `NOT_QUALIFIED`          | `EVIDENCE_MISSING`   | `EVIDENCE_UNUSABLE:<part>:<code>`, `MISSING_REQUIRED_EVIDENCE:<component>:<recomputation>`, `MISSING_REQUIRED_EVIDENCE:SCOPE:<reason>` | No            |
| 14  | Fully established negative: a part with `basis` `FULL` whose component is `REPRODUCED`, with no row 8 to 13 reason for that component, and `ok` `false` (§6.4 requirement row)                                                        | `NOT_QUALIFIED`          | `REQUIREMENT_FAILED` | `REQUIREMENT_FAILED:<part>:<code or status>`                                                                                           | No            |
| 15  | Every part `ok`, `lpAndAuthoritiesSatisfied` `true`, scoped `ESTABLISHED`, `contextAvailable` `true`                                                                                                                                  | `REQUIREMENTS_UNDECIDED` | `T3_OPEN`            | `REQUIREMENT_UNDECIDED:BUNDLER`, `REQUIREMENT_UNDECIDED:RUGCHECK`                                                                      | **Yes**       |
| 16  | As row 15 with every decided requirement met                                                                                                                                                                                          | `QUALIFIED`              | (none)               | (none)                                                                                                                                 | Yes           |

Row 16 is unreachable while T3 is open: Stage 4b's scoped result keeps `securityRequirementsComplete`
literal `false`, and this revision decides no RugCheck or bundler requirement. Rows 15 and 16 are
the only rows that need the binding context.

A verified result that matches no row (for example scoped `NOT_ESTABLISHED` with a reason Q does not
list) is `NOT_QUALIFIED`, class `EVIDENCE_MISSING`, reason
`MISSING_REQUIRED_EVIDENCE:SCOPE:<reason>`. Q never falls through to a pass.

### 6.2 What the precedence guarantees

- **Failed verification is never a judgement.** Rows 1 to 4 stop before any cross-bundle,
  evidence or token classification. A Stage 4b integrity failure, recomputation `MISMATCH` or
  transport contradiction fails the `SECURITY` role in Stage 4c and lands in row 3.
- **Contradictions are never token failures.** Row 5 is terminal and reports only cross-bundle
  reasons; a run whose bundles disagree about the target, `D`, floor or decision window is not
  judged on the token.
- **A stale flow is never combined with fresh security.** Row 6 applies whenever the flow is not
  eligible, including `STALE_DATA` with `D > F` (Stage 4c S09), and is reported beside any security
  reason.
- **Missing evidence is never a failure, and never a pass.** For a given component, rows 8 to 13
  exclude row 14: a declined mint account is not "mint authority enabled", and a withheld LP body is
  not "LP below threshold".
- **Established negatives are reported when they are established.** Row 14 needs the component
  reproduced on a full basis, not the context, so an LP that fails a requirement is reported even
  when the mint component is incomplete and the scoped result is `NOT_ESTABLISHED`.

### 6.3 Classification without the binding context

When Stage 4b integrity is `VERIFIED` but the scoped result is `NOT_ESTABLISHED`, the binding
context is `null` while `plan`, `scoped`, `components` and the ledger projection are all present.
Rows 5 to 14 use only those, so a verified bundle with withheld bodies, missing timing or an
unreproduced component is classified (rows 9 to 13) rather than reported as unevaluable. Only rows
15 and 16 require `contextAvailable`.

### 6.4 Stage 4a codes by class (Q10)

One exported, closed table maps every code a part can carry to one class. The implementation
derives the expected code set from the Stage 4a sources and a test fails if the table and that set
differ (Q17). A code outside the table is `EVIDENCE_UNUSABLE:<part>:UNCLASSIFIED:<code>`, never a
pass and never a requirement failure.

| Class (row)                 | LP codes                                                                                                                                                                                                | Mint parts (`MINT_AUTHORITY`, `FREEZE_AUTHORITY`, `TOKEN_PROGRAM`)                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing (row 8 when absent) | `EVIDENCE_MISSING`, `LP_MINT_DERIVATION_FAILED`                                                                                                                                                         | `EVIDENCE_MISSING`                                                                                                                                                                                              |
| Late or transport (row 9)   | `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`, `RETRIEVAL_TIMES_INVALID`, `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`, `INVALID_TRANSPORT_METADATA`, `INVALID_REQUEST_METADATA`                    | `COMPLETION_TIME_MISSING`, `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`, `RETRIEVAL_TIMES_INVALID`, `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`, `INVALID_TRANSPORT_METADATA`, `INVALID_REQUEST_METADATA` |
| Slot (row 12)               | `CONTEXT_SLOT_INVALID` (missing), `CONTEXT_SLOT_BELOW_MINIMUM` (before cutoff)                                                                                                                          | (by slot value, §5.3)                                                                                                                                                                                           |
| Unusable (row 13)           | `RESPONSE_NOT_JSON`, `JSON_RPC_VERSION_INVALID`, `JSON_RPC_RESULT_MISSING`, `JSON_RPC_ID_MISSING`, `JSON_RPC_ID_MISMATCH`, `REQUESTED_ACCOUNT_MISMATCH`, `ACCOUNT_SET_INVALID`, `FUTURE_DATED_EVIDENCE` | `RETRIEVAL_TIME_MISMATCH`, `FUTURE_DATED_EVIDENCE`, `EVIDENCE_NOT_COPYABLE`, `REQUEST_IDENTITY_MISMATCH`, provider response refusals (`SOLANA_RPC_*`), `ACCEPTED_CONTEXT_*`                                     |
| Requirement failed (row 14) | Status `BELOW_THRESHOLD`; `LP_DECIMALS_MISMATCH`, `LP_DECIMALS_UNEXPECTED`, `LP_MINT_ADDRESS_NOT_CANONICAL`, `LP_MINT_AUTHORITY_UNEXPECTED`, `LP_MINT_FREEZE_AUTHORITY_PRESENT`                         | An authority that is established and not disabled; a token program that is established and not canonical SPL Token (`UNSUPPORTED_TOKEN_PROGRAM`)                                                                |

`FUTURE_DATED_EVIDENCE` and the request-identity codes are evidence that disagrees with its own
request, inside one bundle; they are unusable evidence (row 13), not cross-bundle contradictions,
which only row 5 reports. The exact mint-part codes are taken from the accepted authority and token
program results at implementation and listed in the exported table; this revision fixes the class
of each kind, not new codes.

## 7. The report

```ts
interface CpmmCombinedQualification {
  readonly kind: "CPMM_COMBINED_PAPER_QUALIFICATION";
  readonly version: 1;
  readonly status:
    | "NOT_EVALUABLE"
    | "CONTRADICTED"
    | "NOT_QUALIFIED"
    | "REQUIREMENTS_UNDECIDED"
    | "QUALIFIED";
  readonly primaryClass:
    | "VERIFICATION"
    | "CROSS_BUNDLE"
    | "FLOW_NOT_ELIGIBLE"
    | "EVIDENCE_MISSING"
    | "REQUIREMENT_FAILED"
    | "T3_OPEN"
    | null;
  readonly reasons: readonly string[]; // sorted
  readonly projection: CpmmQualificationProjection; // the exact inputs, frozen
  readonly provenance: {
    readonly eligibilityBasis: "VERIFIED_AFTER_CAPTURE";
    readonly answerAtDecisionTime: "NOT_AVAILABLE";
    readonly decisionTimeProvenanceEstablishedAfterSealing: false;
  };
  readonly flags: typeof CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS; // every flag literal false
}
```

Q changes no existing output: the result's outcome, `paperOnlyFlowEligible`, verification status
and codes, the `SECURITY` check, Stage 4b's scoped result and every non-certification flag
(`qualificationEligible`, `admissionEligible`, `strategyAdmissionEligible` and the rest) are
unchanged and stay `false`. `REQUIREMENTS_UNDECIDED` is not a pass: it says the flow and the scoped
security parts agree at the same `D` for the same target, and that the RugCheck and bundler
requirements are undecided.

## 8. What Q never does

- Read a file, environment variable or credential; dispatch a request; write or seal anything.
- Re-evaluate Stage 4a, the flow policy or the reconciliation at any time other than the recorded
  `D`, or re-derive freshness (`F` and the 15,000 ms bound stay with their owners).
- Infer, repair, re-fetch or borrow missing evidence from another run, capture or later read.
- Turn a verification failure into a judgement, a contradiction into a token failure, or missing
  evidence into either.

## 9. Affected files and pins (for the implementation; nothing changes in this revision)

| File                                                             | Change                                                                                                                                                                                                           | Pin                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `backend/src/scripts/cpmm-security-evidence.ts`                  | Additive `plan: { target, decisionTimeMs, minimumContextSlot } \| null` on `verifyCpmmSecurityEvidenceForBinding`, non-null whenever integrity is `VERIFIED` (like `ledger` and `sessionLanes`); no other change | `securityEvidence` (security map, V3 plan)    |
| `backend/src/scripts/cpmm-active-window-result-evidence.ts`      | The projection builder (from the existing capture plus the decision state), the exported pure classifier and code table, and the additive `qualification` field on the asynchronous verification                 | `resultEvidence` (composition map, all plans) |
| `backend/src/scripts/cpmm-active-window.ts`                      | The V3 `qualification` section in the `--verify` report; exit codes unchanged                                                                                                                                    | Not pinned; CL12 updated for the two pins     |
| `backend/src/scripts/cpmm-security-evidence.test.ts`             | The additive `plan` projection: present when integrity holds, `null` after tampering, every prior field unchanged                                                                                                | (tests)                                       |
| `backend/src/scripts/cpmm-active-window-result-evidence.test.ts` | Classifier fixtures for every row, the code-table exhaustiveness test                                                                                                                                            | (tests)                                       |
| `backend/src/scripts/cpmm-active-window-composition.test.ts`     | Integrated Q01-Q16 through real runs and resealed bundles                                                                                                                                                        | (tests)                                       |
| `backend/src/scripts/cpmm-active-window.test.ts`                 | The CLI section for V3, absent for V1/V2, exit codes unchanged; CL12 for the two refreshed pins                                                                                                                  | (tests)                                       |
| Stage 4b contract                                                | A short amendment recording the additive `plan` projection                                                                                                                                                       | (docs)                                        |
| This contract, the assessment, the runbook                       | Implementation record                                                                                                                                                                                            | (docs)                                        |

Not changed: `cpmm-active-window-composition.ts` (its after-seal verification gains the field
without a code change), `cpmm-pool-observation-evidence.ts`, Stage 4a sources, profiles, the
observation and V1/V2 behavior. No new source file or pin allowance is needed. The two pins are
refreshed in a separate commit after the implementation commit; the V1, V2 and V3 plan digests
change with `resultEvidence`, and the V3 plan digest also with `securityEvidence`.

## 10. Tests (synthetic, offline guard)

**Reach** says how each outcome arises through the integrated verifiers:

- **Run**: a genuine composition run with scripted synthetic responses;
- **Reseal**: a run whose Stage 4b bundle is consistently resealed and rebound (as in Stage 4c V03)
  so every Stage 4b and Stage 4c check still passes;
- **Blocked**: every forgery that reaches it is stopped earlier by an integrated verifier, so
  through the verifiers it yields row 3 (`NOT_EVALUABLE`); the row itself is tested on projection
  fixtures only, as defense in depth.

Expected reach is stated per case; any case whose stated reach the implementation cannot confirm is
reported in the implementation record, not silently changed.

| Id  | Case                                                                                                                                                                                                                          | Expected                                                                                                                                | Reach                                                                                                                                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q01 | Genuine V3 run, flow eligible, LP and authorities satisfied                                                                                                                                                                   | Row 15 `REQUIREMENTS_UNDECIDED`; flags `false`; no other output changed                                                                 | Run (Stage 4c S01)                                                                                                                                                                                |
| Q02 | V1 and V2 results, and historical captures 01-04                                                                                                                                                                              | `qualification: null` in the verifier; CLI output byte-identical for V1/V2                                                              | Run; captures verified without credentials, output identical                                                                                                                                      |
| Q03 | V3 result verified without analysis credentials, eligible sealed outcome                                                                                                                                                      | Row 2 `ANALYSIS_UNAVAILABLE`                                                                                                            | Run                                                                                                                                                                                               |
| Q04 | Each Stage 4c role failure (profile, lanes, ceilings, entry types, digest, ledger agreement), and a missing `--security-dir`                                                                                                  | Row 3 `NOT_EVALUABLE`, never `CONTRADICTED` or `NOT_QUALIFIED`                                                                          | Reseal and tamper (Stage 4c V02-V05)                                                                                                                                                              |
| Q05 | Plan target with another pool, then another mint, runtime claims resealed to match; and the same without resealing the claims                                                                                                 | Row 5 `TARGET_MISMATCH:POOL`, `...:MINT` (it precedes the parts' identity-mismatch codes); without the claims, row 3                    | Reseal: Stage 4b recomputes Stage 4a at the plan's target, so the parts carry `REQUESTED_ACCOUNT_MISMATCH` or `REQUEST_IDENTITY_MISMATCH`; unresealed claims make that a recomputation `MISMATCH` |
| Q06 | Plan `decisionTimeMs` one millisecond earlier, then later, with runtime claims resealed to match                                                                                                                              | Row 5 `DECISION_TIME_MISMATCH`                                                                                                          | Reseal (Stage 4c checks no `D`); if recomputation detects the shift, the implementation records it as blocked                                                                                     |
| Q07 | (a) Plan floor one slot lower, LP request body resealed to match; (b) mint context slot below the cutoff; (c) LP response below the requested floor; (d) mint response without `context.slot`; (e) LP response without a slot | (a) row 5 `SLOT_FLOOR_MISMATCH`; (b), (c) row 12 `EVIDENCE_BEFORE_CUTOFF:*`; (d), (e) row 12 `MISSING_REQUIRED_EVIDENCE:*:CONTEXT_SLOT` | (a) Reseal; (b)-(e) Run (scripted responses; the mint parser accepts a missing slot, the LP verifier refuses it)                                                                                  |
| Q08 | Owned entry dispatched before the enumeration decided, or after `D`                                                                                                                                                           | Fixture: row 5 `SECURITY_DISPATCH_OUTSIDE_DECISION:*`. Integrated: row 3                                                                | Blocked: ledger agreement compares `dispatchedAtMs` with the observation; nothing dispatches after `D` (Stage 4c C3)                                                                              |
| Q09 | Flow refused: quiet window, and `STALE_DATA` with `D > F` and fresh security (Stage 4c S06/S09)                                                                                                                               | Row 6, with security reasons beside it when present                                                                                     | Run                                                                                                                                                                                               |
| Q10 | Verified absent role: unresolved call (W02), missing observer evidence (E03), seal refusal (E04)                                                                                                                              | Row 7                                                                                                                                   | Run                                                                                                                                                                                               |
| Q11 | Mint declined at `D` (S07); mint completed after `D` (S04); LP timed out (S08); oversized response (`bodyComplete` `false`)                                                                                                   | Rows 8 and 9; never row 14                                                                                                              | Run; `NOT_REQUESTED` (LP derivation failure) is fixture-only, as derivation does not fail for real pool addresses                                                                                 |
| Q12 | A response the sanitizer withholds (it echoes the synthetic credential), so the component's basis is `PARTIAL`, the scoped result `NOT_ESTABLISHED` and the context `null`                                                    | Row 10 `BODY_WITHHELD`, classified without the context                                                                                  | Run                                                                                                                                                                                               |
| Q13 | Established negatives: mint authority enabled, freeze authority enabled, Token-2022 owner, LP decimals mismatch; and an LP failure beside an incomplete mint component                                                        | Row 14, including the LP failure with the context `null`                                                                                | Run                                                                                                                                                                                               |
| Q14 | Precedence: a `D` mismatch on a refused-flow run reports only row 5; a refused flow with a declined mint reports rows 6 and 8 with `primaryClass` `FLOW_NOT_ELIGIBLE`                                                         | As stated                                                                                                                               | Reseal; Run                                                                                                                                                                                       |
| Q15 | Q is read-only and computed on verification: trees byte-identical before and after, no file written, report and projection deeply frozen, two verifications equal, status and codes unchanged with and without Q              | As stated                                                                                                                               | Run                                                                                                                                                                                               |
| Q16 | Owned timing undetermined (a pending predecessor on `SOLANA_RPC`)                                                                                                                                                             | Fixture: row 11. Integrated: row 3                                                                                                      | Blocked: a genuine run's final snapshot follows the settle wait, and a resealed pending entry breaks ledger agreement                                                                             |
| Q17 | The code table equals the Stage 4a code set; an unlisted code is `UNCLASSIFIED` in row 13                                                                                                                                     | As stated                                                                                                                               | Fixture                                                                                                                                                                                           |

## 11. Open questions

- **O4**: may `QUALIFIED`, once reachable, set `qualificationEligible`, or does that stay in Z?
  Until decided, every flag stays `false` and Q only reports.
- **O5**: T3 itself: whether RugCheck and bundler are required for CPMM, with which providers,
  lanes, credentials and freshness rules. Not decided here; a decision would add rows between 14
  and 15 and make row 16 reachable.
- **O6**: Q05's and Q06's reach depends on whether a plan edit with resealed runtime claims still
  reproduces in Stage 4b (the request bodies, owned ledger entries and observation are unchanged).
  Proposed: confirm at implementation and record the result.

## 12. Not covered

- No change to flow eligibility, the paper-flow policy, Stage 4a's evaluation, Stage 4b's sealing or
  Stage 4c's retrieval, ledger agreement or role checks.
- No slot coherence between components, or between security and flow.
- No live run, capture or operator packet. A V3 capture needs its own operator packet and approval;
  capture 04 cannot be qualified (no LP mint account, no mint-account evidence, and a pool snapshot
  73 s older than `D`).
- Strategy integration, Gate 11 thresholds, buy gates, parser admission and wiring stay in Z.
