# Step 7 CPMM Combined Paper Qualification Contract (Q, Revision 3, Implemented Offline, For Review)

**Status**: implemented offline from `a45bda656af6cffc75235b0368997271160e5608`, for independent
review; not pushed, not approved and not authorized for any live use. The implementation adds Q to
the asynchronous result verification and the `--verify` report only. No live run, capture,
operator packet, credential load, profile, wallet or historical-evidence change is part of it.
Every existing qualification and admission flag stays literal `false`. T3 stays open and
`REQUIREMENTS_UNDECIDED` is the best reachable status. Capture `cpmm-active-window-04` is not
qualified retroactively.

**Revision 3** is the implementation record (§13). It corrects revision 2 where the
implementation found it wrong, and records the reach of every case through the integrated
verifiers:

1. §5.3 and Q07(d) are corrected: the Stage 4a mint envelope check
   (`PaperCandidateSecurityContext.ts`, `checkMintAccountEnvelope`) refuses a response without a
   non-negative safe-integer `result.context.slot` as `CONTEXT_SLOT_INVALID`, so a mint slot is
   never `null` beside available parts. A missing or invalid mint slot is that code on all three
   mint parts, classified as missing usable slot evidence; Q never infers a missing slot from a
   `null` slot or provenance alone.
2. §6.4 classifies the authority statuses explicitly: `ACTIVE` is a requirement failure, `OMITTED`
   is missing evidence and `MALFORMED` is unusable evidence. The table now lists every code the
   Stage 4a sources emit, including the LP account, pool-state, LP-mint layout and supply codes
   and the prefixed codes, and Q17 derives that set from the sources.
3. Row 14 is excluded per component: a requirement code is reported only when its component is
   reproduced and has no row 8 to 13 reason, at component or part level (§6.2).
4. Q05, Q06, Q07(a) reach row 5 through resealed bundles; Q08 and Q16 stop upstream in row 3
   (§10, §13).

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
for manifest versions `1` and `2` (alongside `security: null`) and for a manifest whose kind and
version are not recognized; for a recognized version `3` manifest it is the frozen report of §7,
computed from the projection of §4 in the same call. That includes a version `3` manifest whose
result files fail integrity before the documents are read (a missing or corrupt
`runtime-lifecycle.json`, decision state or verified section): the core verifier stops there, no
security bundle is read, `security` stays `null`, and Q reports row 3 (`NOT_EVALUABLE`,
`RESULT_NOT_VERIFIED:INTEGRITY_FAILED` and the integrity codes) with a projection whose `security`
is `null` (revision 3 correction; before it, this case returned `qualification: null`). Q never reads a file itself,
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
   - mint: the mint code `CONTEXT_SLOT_INVALID`. Stage 4a's mint envelope check
     (`checkMintAccountEnvelope`) requires `result.context.slot` to be a non-negative safe integer
     before the accepted parser runs, and otherwise makes all three mint parts `UNAVAILABLE` with
     that code. (Revision 2 wrongly said the mint parser accepts a missing slot.)
   - Q never infers a missing slot from a `null` `contextSlots` value or `null` provenance alone. A
     slot that is `null` because the component's body is unavailable (`basis` `PARTIAL`, parts
     `null`) or because the component is absent is reported once, as that reason (§6).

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
| 4   | Role `PRESENT` and a field the rows below need is `null` on a `VERIFIED` result (`target`, `decisionTimeMs`, `enumeration`, `plan`, `components`, `scoped`)                                                                           | `NOT_EVALUABLE`          | `VERIFICATION`       | `PROJECTION_INCOMPLETE:<field>`                                                                                                        | No            |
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
list) is `NOT_QUALIFIED`, class `EVIDENCE_MISSING`, with every applicable
`MISSING_REQUIRED_EVIDENCE:SCOPE:NOT_ESTABLISHED`, `...:SCOPE:CONTEXT_UNAVAILABLE` or
`...:SCOPE:NOT_SATISFIED`. Q never falls through to a pass.

Implementation notes (revision 3):

- Row 4 applies to a `PRESENT` role only. A verified absent role (row 7) has no plan, components or
  scoped result, and needs none.
- Row 8 reports an absent component once: its parts' missing-class codes (`EVIDENCE_MISSING`) are
  not repeated.
- Row 9 reports both the owned entry's facts and the late or transport part code when both apply
  (for example `NOT_COMPLETE_BY_D` and `COMPLETED_AFTER_DECISION`).
- For the mint component, a code carried by all three parts because the account is unavailable is
  reported once under `MINT_ACCOUNT`; a code of one available part is reported under that part
  (`MINT_AUTHORITY`, `FREEZE_AUTHORITY` or `TOKEN_PROGRAM`).
- A requirement code on a `METADATA` basis is not established: it is reported as
  `MISSING_REQUIRED_EVIDENCE:<component>:METADATA`.
- `qualification` is `null` for versions 1 and 2 and for an unrecognized manifest; row 1 remains
  as a guard. A recognized version 3 manifest always gets a report, including when its result files
  fail integrity and `security` is `null` (§3).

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
  not "LP below threshold". The exclusion is per component and includes part-level reasons: an
  enabled mint authority beside an omitted freeze authority reports only the omission.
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

One exported, closed table (`CPMM_QUALIFICATION_CODE_CLASSES`, with
`CPMM_QUALIFICATION_LP_CODE_PREFIXES` for LP codes that carry a detail after a colon) maps every
code a part can carry to one class. Q17 derives the expected code set from the Stage 4a sources
and fails if the table and that set differ. A code outside the table is
`EVIDENCE_UNUSABLE:<part>:UNCLASSIFIED:<code>`, never a pass and never a requirement failure; a
part that is not `ok` with no code and a status other than `BELOW_THRESHOLD` is
`EVIDENCE_UNUSABLE:<part>:UNCLASSIFIED:<status>`.

| Class (row)                             | LP codes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Mint parts (`MINT_AUTHORITY`, `FREEZE_AUTHORITY`, `TOKEN_PROGRAM`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing (row 8 when absent, else row 9) | `EVIDENCE_MISSING`, `NOT_EVALUATED`, `LP_MINT_DERIVATION_FAILED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `EVIDENCE_MISSING`, `NOT_EVALUATED`; **`MINT_AUTHORITY_OMITTED`, `FREEZE_AUTHORITY_OMITTED`** (the field is absent from the parsed account); `MINT_AUTHORITY_UNAVAILABLE`, `FREEZE_AUTHORITY_UNAVAILABLE`                                                                                                                                                                                                                                                                                                                                                                                   |
| Late or transport (row 9)               | `COMPLETED_AFTER_DECISION`, `STALE_RETRIEVAL_EVIDENCE`, `RETRIEVAL_TIMES_INVALID`, `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE`, `INVALID_TRANSPORT_METADATA`, `INVALID_REQUEST_METADATA`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | The same, and `COMPLETION_TIME_MISSING`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Slot (row 12)                           | `CONTEXT_SLOT_INVALID` (missing slot evidence), `CONTEXT_SLOT_BELOW_MINIMUM` (before the cutoff)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `CONTEXT_SLOT_INVALID` (missing slot evidence, from the envelope check); a present slot below `C` by value (§5.3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Unusable (row 13)                       | Envelope: `RESPONSE_NOT_JSON`, `JSON_RPC_VERSION_INVALID`, `JSON_RPC_ID_MISSING`, `JSON_RPC_ID_MISMATCH`, `JSON_RPC_ERROR`, `JSON_RPC_CONTRADICTORY_ERROR_AND_RESULT`, `JSON_RPC_RESULT_MISSING`, `FUTURE_DATED_EVIDENCE`; accounts: `REQUESTED_ACCOUNT_MISMATCH`, `ACCOUNT_SET_INVALID`; inputs: `EXECUTION_CONTEXT_PROHIBITED`, `INVALID_TARGET`, `INVALID_DECISION_TIME`, `INVALID_MINIMUM_SLOT`, `LP_RESULT_NOT_ACCEPTED`, `AMM_LP_EVIDENCE_SUPPLIED`, `LP_RESULT_NOT_GENUINE`; LP mint layout and supply: `LP_MINT_PROGRAM_UNSUPPORTED`, `LP_MINT_UNINITIALIZED`, `LP_MINT_INITIALIZED_FLAG_INVALID`, `LP_MINT_PARSER_DISAGREEMENT`, `LP_SUPPLY_BELOW_BASELINE`, `LP_SUPPLY_INCONSISTENT`, `LP_NO_ISSUED_SUPPLY`; prefixed: `ACCOUNT_NOT_FOUND:`, `ACCOUNT_STRUCTURE_INVALID:`, `ACCOUNT_EXECUTABLE:`, `ACCOUNT_DATA_ENCODING_INVALID:`, `ACCOUNT_DATA_NONCANONICAL:`, `ACCOUNT_LENGTH_INVALID:`, `ACCOUNT_SPACE_MISMATCH:`, `POOL_STATE_REFUSED:`, `LP_MINT_COPTION_TAG_INVALID:`, `LP_MINT_PARSE_FAILED:`, `LP_BINDING_MISMATCH:` | Envelope: the same eight envelope codes; account: `MINT_ACCOUNT_NOT_FOUND`, `MINT_ACCOUNT_EXECUTABLE`, `MINT_ACCOUNT_STRUCTURE_INVALID`, `SOLANA_RPC_INVALID_RESPONSE`, `SOLANA_RPC_NOT_FOUND`, `SOLANA_RPC_PARSE_FAILED`, `SOLANA_RPC_UNSUPPORTED_OWNER`, `RAW_PARSED_INFO_UNAVAILABLE`; identity and timing: `REQUEST_IDENTITY_MISMATCH`, `INVALID_RETRIEVAL_TIME`, `RETRIEVAL_TIME_MISMATCH`, `EVIDENCE_NOT_COPYABLE`; context: `ACCEPTED_CONTEXT_THREW`, `ACCEPTED_CONTEXT_INCONSISTENT`, `ACCEPTED_CONTEXT_NOT_COPYABLE`; **`MINT_AUTHORITY_MALFORMED`, `FREEZE_AUTHORITY_MALFORMED`** |
| Requirement failed (row 14)             | Status `BELOW_THRESHOLD`; `LP_DECIMALS_MISMATCH`, `LP_DECIMALS_UNEXPECTED`, `LP_MINT_ADDRESS_NOT_CANONICAL`, `LP_MINT_AUTHORITY_UNEXPECTED`, `LP_MINT_FREEZE_AUTHORITY_PRESENT`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | **`MINT_AUTHORITY_ACTIVE`, `FREEZE_AUTHORITY_ACTIVE`** (an established, enabled authority); `UNSUPPORTED_TOKEN_PROGRAM`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

`FUTURE_DATED_EVIDENCE` and the request-identity codes are evidence that disagrees with its own
request, inside one bundle; they are unusable evidence (row 13), not cross-bundle contradictions,
which only row 5 reports. The LP supply codes (`LP_SUPPLY_BELOW_BASELINE`, `LP_SUPPLY_INCONSISTENT`,
`LP_NO_ISSUED_SUPPLY`) are classified as unusable rather than as requirement failures: they say the
LP fraction cannot be established from the evidence, not that an established fraction is too low
(that is `BELOW_THRESHOLD`). This is a conservative choice recorded for review.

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

## 9. Affected files and pins (as implemented)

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

| Id  | Case                                                                                                                                                                                                                          | Expected                                                                                                                                                                                | Reach and result (revision 3)                                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q01 | Genuine V3 run, flow eligible, LP and authorities satisfied                                                                                                                                                                   | Row 15 `REQUIREMENTS_UNDECIDED`; flags `false`; no other output changed                                                                                                                 | Run. Confirmed: `REQUIREMENTS_UNDECIDED`, `T3_OPEN`; the projection's target, `D`, cutoff, plan and slots equal the run's                                                                                                                                                                                                                           |
| Q02 | V1 and V2 results, and historical captures 01-04                                                                                                                                                                              | `qualification: null` in the verifier; CLI output byte-identical for V1/V2                                                                                                              | Run. Confirmed: the async verifier equals the sync result plus `security: null, qualification: null`; the CLI report and lines for V1 carry no Q section; captures 01-04 re-verified identical (§13)                                                                                                                                                |
| Q03 | V3 result verified without analysis credentials, eligible sealed outcome                                                                                                                                                      | Row 2 `ANALYSIS_UNAVAILABLE`                                                                                                                                                            | Run. Confirmed (verifier and CLI, exit code 2 unchanged)                                                                                                                                                                                                                                                                                            |
| Q04 | Each Stage 4c role failure (profile, lanes, ceilings, entry types, digest, ledger agreement), and a missing `--security-dir`                                                                                                  | Row 3 `NOT_EVALUABLE`, never `CONTRADICTED` or `NOT_QUALIFIED`                                                                                                                          | Tamper and reseal. Confirmed for a missing directory, profile limits, profile label, a role digest and a disabled lane                                                                                                                                                                                                                              |
| Q05 | Plan target with another pool, then another mint, runtime claims resealed to match; and the same without resealing the claims                                                                                                 | Row 5 `TARGET_MISMATCH:POOL`, `...:MINT`; without the claims, row 3                                                                                                                     | Reseal. Confirmed: integrity `VERIFIED`, recomputation `REPRODUCED`, result `VERIFIED`, Q `CONTRADICTED` with exactly `TARGET_MISMATCH:POOL` or `...:MINT` (revision 2's expected part identity codes do not arise: Stage 4b regenerates the bodies from their own keys). Without the claims: `SECURITY_ROLE:STAGE4B_RECOMPUTATION_MISMATCH`, row 3 |
| Q06 | Plan `decisionTimeMs` one millisecond earlier, then later, with runtime claims resealed to match                                                                                                                              | Row 5 `DECISION_TIME_MISMATCH`                                                                                                                                                          | Reseal. Confirmed for both: Stage 4b reproduces at the shifted `D`; Q reports only `DECISION_TIME_MISMATCH`                                                                                                                                                                                                                                         |
| Q07 | (a) Plan floor one slot lower, LP request body resealed to match; (b) mint context slot below the cutoff; (c) LP response below the requested floor; (d) mint response without `context.slot`; (e) LP response without a slot | (a) row 5 `SLOT_FLOOR_MISMATCH`; (b), (c) row 12 `EVIDENCE_BEFORE_CUTOFF:*`; (d), (e) row 12 `MISSING_REQUIRED_EVIDENCE:*:CONTEXT_SLOT`                                                 | (a) Reseal of plan, LP request body and claims. Confirmed; the plan floor alone stops upstream (`BUILDER_REFUSED:REQUEST_STRUCTURE_INVALID:LP_BATCH`, row 3). (b)-(e) Run. Confirmed; (d) arises from Stage 4a's mint envelope check (`CONTEXT_SLOT_INVALID` on all three mint parts), not from a `null` slot                                       |
| Q08 | Owned entry dispatched before the enumeration decided, or after `D`                                                                                                                                                           | Fixture: row 5 `SECURITY_DISPATCH_OUTSIDE_DECISION:*`. Integrated: row 3                                                                                                                | Blocked, confirmed: moving the mint entry's `dispatchedAtMs` by -60 s or +60 s (ledger and exchange) gives `LEDGER_DISPATCH_MISMATCH`, `STAGE4B_TRANSPORT_CONTRADICTED` and `STAGE4B_RECOMPUTATION_MISMATCH`, row 3                                                                                                                                 |
| Q09 | Flow refused: quiet window, and `STALE_DATA` with `D > F` and fresh security (Stage 4c S06/S09)                                                                                                                               | Row 6, with security reasons beside it when present                                                                                                                                     | Run. Confirmed for both; S06/S09 reports the LP timeout beside the refusal and no requirement failure                                                                                                                                                                                                                                               |
| Q10 | Verified absent role: unresolved call (W02), missing observer evidence (E03), seal refusal (E04)                                                                                                                              | Row 7                                                                                                                                                                                   | Run. Confirmed for all three                                                                                                                                                                                                                                                                                                                        |
| Q11 | Mint declined at `D` (S07); mint completed after `D` (S04); LP timed out (S08); oversized response (`bodyComplete` `false`)                                                                                                   | Rows 8 and 9; never row 14                                                                                                                                                              | Run. Confirmed for all four; the oversized response is `ERROR:RESPONSE_TOO_LARGE`, `BODY_NOT_READ` and `RESPONSE_INCOMPLETE`. `NOT_REQUESTED` is fixture-only                                                                                                                                                                                       |
| Q12 | A response the sanitizer withholds (it echoes the synthetic credential), so the component's basis is `PARTIAL`, the scoped result `NOT_ESTABLISHED` and the context `null`                                                    | Row 10 `BODY_WITHHELD`, classified without the context                                                                                                                                  | Run. Confirmed (the retention response is `REDACTED`, recomputation `LIMITED_BY_REDACTION`)                                                                                                                                                                                                                                                         |
| Q13 | Established negatives: mint authority enabled, freeze authority enabled, Token-2022 owner, LP decimals mismatch; omitted and malformed authorities; and an LP failure beside an incomplete mint component                     | Row 14 for `ACTIVE`, Token-2022 and LP decimals; row 9 for `OMITTED`; row 13 for `MALFORMED`; the LP failure reported with the context `null`                                           | Run. Confirmed. A Token-2022 owner needs the matching `spl-token-2022` program label; with `spl-token` it is `MINT_ACCOUNT_STRUCTURE_INVALID` (row 13)                                                                                                                                                                                              |
| Q14 | Precedence: a `D` mismatch on a refused-flow run reports only row 5; a refused flow with a declined mint reports rows 6 and 8 with `primaryClass` `FLOW_NOT_ELIGIBLE`                                                         | As stated                                                                                                                                                                               | Reseal; Run. Confirmed                                                                                                                                                                                                                                                                                                                              |
| Q15 | Q is read-only and computed on verification: trees byte-identical before and after, no file written, report and projection deeply frozen, two verifications equal, status and codes unchanged with and without Q              | As stated                                                                                                                                                                               | Run. Confirmed; every non-Q field equals the composition's own after-seal verification, and the classifier re-run on the projection gives the same report                                                                                                                                                                                           |
| Q16 | Owned timing undetermined (a pending predecessor on `SOLANA_RPC`)                                                                                                                                                             | Fixture: row 11. Integrated: row 3                                                                                                                                                      | Blocked, confirmed: a predecessor resealed as pending fails the role, row 3                                                                                                                                                                                                                                                                         |
| Q17 | The code table equals the Stage 4a code set; an unlisted code is `UNCLASSIFIED` in row 13                                                                                                                                     | As stated                                                                                                                                                                               | Fixture. Confirmed: the LP literal and prefixed codes and the mint union members are scanned from the Stage 4a sources                                                                                                                                                                                                                              |
| Q18 | A genuine V3 result with `runtime-lifecycle.json` missing, or the decision state corrupted; and V1/V2 results with a missing file                                                                                             | V3: row 3 `NOT_EVALUABLE` with `RESULT_NOT_VERIFIED:INTEGRITY_FAILED` and the existing code; status, codes and `security: null` unchanged; no bundle read. V1/V2: `qualification: null` | Run and damage. Confirmed through the verifier and the CLI (exit code `4` unchanged, no security section); a control shows that a bundle read would have failed the role                                                                                                                                                                            |

## 11. Open questions

- **O4**: may `QUALIFIED`, once reachable, set `qualificationEligible`, or does that stay in Z?
  Until decided, every flag stays `false` and Q only reports.
- **O5**: T3 itself: whether RugCheck and bundler are required for CPMM, with which providers,
  lanes, credentials and freshness rules. Not decided here; a decision would add rows between 14
  and 15 and make row 16 reachable.
- **O6** (resolved in revision 3): a plan edit with resealed runtime claims still reproduces in
  Stage 4b for the target and `D`, so Q05 and Q06 reach row 5; a floor edit also needs the LP
  request body resealed (Q07(a)).
- **O7** (new, for review): the LP supply codes are classified as unusable evidence, not as
  requirement failures (§6.4).

## 12. Not covered

- No change to flow eligibility, the paper-flow policy, Stage 4a's evaluation, Stage 4b's sealing or
  Stage 4c's retrieval, ledger agreement or role checks.
- No slot coherence between components, or between security and flow.
- No live run, capture or operator packet. A V3 capture needs its own operator packet and approval;
  capture 04 cannot be qualified (no LP mint account, no mint-account evidence, and a pool snapshot
  73 s older than `D`).
- Strategy integration, Gate 11 thresholds, buy gates, parser admission and wiring stay in Z.

## 13. Implementation record (revision 3, for review)

Implemented offline on local commits from `a45bda656af6cffc75235b0368997271160e5608`; the
implementation commit is followed by a separate commit refreshing the `resultEvidence` and
`securityEvidence` CL12 pins. Nothing is pushed.

- **Stage 4b** (`cpmm-security-evidence.ts`): `verifyCpmmSecurityEvidenceForBinding` returns an
  additive `plan` (`target`, `decisionTimeMs`, `minimumContextSlot`), non-null whenever integrity
  is `VERIFIED` and `null` otherwise, recorded as Stage 4b contract §17.
- **Result verifier** (`cpmm-active-window-result-evidence.ts`): the core verifier's capture now
  also keeps the decision state and verified section it already read, and the security check keeps
  the binding verifier's return. `verifyCpmmActiveWindowResultWithSecurity` builds the projection
  of §4 from that one pass, classifies it with the exported pure
  `classifyCpmmCombinedQualification`, and returns the deep-frozen report as the additive
  `qualification` field. A throwing build or classifier gives `NOT_EVALUABLE` `Q_THREW`. `status`,
  `codes`, `manifestSha256`, `outcome`, `recomputed` and `security` are computed exactly as before.
  Versions 1 and 2 return `security: null, qualification: null`; the synchronous verifier is
  unchanged.
- **CLI** (`cpmm-active-window.ts`): the `--verify` report gains a `qualification` section
  (`status`, `primaryClass`, `reasons`) and a `[VERIFY] Qualification:` line only when the
  verification has a non-null `qualification`. Exit codes are unchanged.
- **Not changed**: the composition source, Stage 4a sources, profiles, the observation, V1/V2
  behavior, historical captures, the wallet and every flag.
- **Tests**: integrated Q01-Q16 in `cpmm-active-window-composition.test.ts` (17 tests, through real
  runs and resealed bundles), classifier fixtures for every row and Q17 in
  `cpmm-active-window-result-evidence.test.ts` (13 tests), the additive `plan` in
  `cpmm-security-evidence.test.ts` (SV17b), and the CLI section in `cpmm-active-window.test.ts`
  (QCL01, plus CL05 for version 1). The test harness gained scripted LP context slots and pool LP
  decimals, and the scripted mint response now receives the request (for its JSON-RPC id).
- **Reach** (§10): Q05, Q06 and Q07(a) reach row 5 through consistent reseals; Q08 and Q16 stop
  upstream in row 3 and are covered as row 5 and row 11 fixtures. Every other case is reached by a
  real run.
- **Integrity-failed V3 results** (review of `b8f3ba9`): the core verifier now records a
  recognized manifest version before reading the other files, so a V3 result whose files fail
  integrity gets a row 3 report instead of `qualification: null`, without reading the security
  bundle (Q18). O7 is unchanged: the LP supply codes stay unusable evidence.
- **Observed in the CLI harness**: its V3 LP batch answers with a JSON-RPC error, so its
  qualification is `NOT_QUALIFIED` with `EVIDENCE_UNUSABLE:LP_BATCH:JSON_RPC_ERROR`; the
  composition harness, with a valid LP batch, reaches `REQUIREMENTS_UNDECIDED`.
