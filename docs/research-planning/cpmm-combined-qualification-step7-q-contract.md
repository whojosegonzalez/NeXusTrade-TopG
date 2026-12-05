# Step 7 CPMM Combined Paper Qualification Contract (Q, Revision 1, Design Only, For Review)

**Status**: design only, for independent review. Nothing is implemented, wired, approved or
authorized. No source file, test, pin, profile, CLI flag, live run, capture, operator packet,
credential load, wallet or historical-evidence change is part of this revision. Every existing
qualification and admission flag stays literal `false`. Capture `cpmm-active-window-04` is not
qualified retroactively.

It builds on, all integrated on `main`:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  the scoped CPMM security evaluation at a supplied `D`, with T3 (RugCheck and bundler required
  for CPMM) open and `securityRequirementsComplete` literal `false`.
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  the sealed security bundle. Its target, `decisionTimeMs`, `minimumContextSlot` and
  `sessionLanes` are recorded as supplied inputs (`SUPPLIED_TARGET`, `SUPPLIED_DECISION_TIME`,
  `SUPPLIED_SLOT_FLOOR`, `SUPPLIED_SESSION_LIMITS`), and §5.1 assigns their binding to Q.
- Stage 4c ([`cpmm-security-retrieval-budget-step7-stage4c-contract.md`](cpmm-security-retrieval-budget-step7-stage4c-contract.md)):
  profile V3, the `SECURITY` role of a version `3` result, and its asynchronous verification
  (profile, lanes, ceilings, typed security entries, ledger agreement). §9.4 leaves to Q the
  binding of target, `D` and floor across bundles, and any combined eligibility.
- The active-window composition and its result evidence
  ([`cpmm-active-window-composition-step7-contract.md`](cpmm-active-window-composition-step7-contract.md)):
  the runtime decision `D`, the decision state, `paperOnlyFlowEligible` computed after sealing as
  of `D`, and the paper-flow policy.

**Purpose**: define when one verified V3 active-window result can be reported as qualified for
CPMM paper simulation: paper-flow eligibility and the decided security requirements, at the same
`D`, for the same pool and candidate mint, from the same session, with security evidence no older
than the enumeration cutoff slot. Q is a read-only verification over sealed evidence. It adds no
request, retrieval, profile or runtime behavior. Strategy integration and admission stay in Z.

## 0. Decisions in brief

| Id      | Decision (D: decided by an earlier review; P: proposed here)                                                                                                                     |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Q1**  | D. Q is evaluated only on a version `3` result whose asynchronous verification is `VERIFIED` with analysis credentials and a `PRESENT`, `VERIFIED` `SECURITY` role (§2).         |
| **Q2**  | P. Shared target: the bundle's supplied target equals the pool and candidate mint the result's verified reconciliation binds across acquisition, history and observation (§3).   |
| **Q3**  | P. Decision time: the bundle's supplied `decisionTimeMs` equals the result's captured `D`, exactly; no tolerance, no later time (§4).                                            |
| **Q4**  | P. Cutoff slot: the bundle's supplied floor equals the decision state's enumeration cutoff slot (Stage 4c C4), and both recorded context slots are at or above it (§5).          |
| **Q5**  | D. Same session: Stage 4c's ledger agreement is a precondition; Q adds that both security entries were dispatched after the enumeration decided and at or before `D` (§6).       |
| **Q6**  | P. Missing required evidence is never a pass: it gives `NOT_QUALIFIED` with a `MISSING_REQUIRED_EVIDENCE:*` reason, kept apart from failed requirements and contradictions (§7). |
| **Q7**  | D. Q never combines a stale flow with fresh security: a flow that is not eligible at `D` (including `STALE_DATA` when `D > F`) is never qualified (Stage 4c S09).                |
| **Q8**  | P. While T3 is open the best status is `REQUIREMENTS_UNDECIDED`, never `QUALIFIED`; Q's code path for `QUALIFIED` exists but is unreachable until T3 is decided (§7.3).          |
| **Q9**  | P. Q produces a report, not a new bundle, and changes no existing flag, outcome, verification status or sealed file (§8).                                                        |
| **Q10** | P. Eligibility stays computed after sealing, as of `D`; Q states `D`'s provenance limits rather than strengthening them (§4.2).                                                  |

## 1. What exists and what is missing

| Need                                    | Exists                                                                                                       | Missing (Q)                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Flow eligibility at `D`                 | `paperOnlyFlowEligible`, outcome `DECIDED_PAPER_FLOW_ELIGIBLE`, the recomputed verified section              | Nothing new; Q reads it                                              |
| Security scope at `D`                   | Stage 4b scoped result (`lpAndAuthoritiesSatisfied`, per-part codes, `basis`, `slots`)                       | Nothing new; Q reads it                                              |
| Profile, lanes, ceilings, ledger tie    | Stage 4c asynchronous verification of the `SECURITY` role                                                    | Nothing new; Q requires it                                           |
| Target, `D` and floor across bundles    | Supplied values in the Stage 4b plan; authoritative values in the result's reconciliation and decision state | The equality checks (§3-§5)                                          |
| Security dispatched inside the decision | Ledger times in the Stage 4b bundle; enumeration `decidedAtMs` in the decision state                         | The interval check (§6)                                              |
| One combined answer with reasons        | None                                                                                                         | The status, reasons and handling of missing evidence (§7, §8)        |
| RugCheck and bundler requirements       | Reported, not counted; T3 open                                                                               | Nothing here: T3 stays open, so Q reports the requirements undecided |

## 2. Preconditions (Q1)

Q evaluates only when all of these hold; otherwise it returns `NOT_EVALUABLE` with the first
failing precondition as its reason and evaluates nothing else.

1. The result manifest is version `3`. Versions `1` and `2` are `NOT_EVALUABLE:PROFILE_NOT_V3`;
   they carry no security role, and Q never reads a security bundle for them.
2. `verifyCpmmActiveWindowResultWithSecurity` returns `VERIFIED` with valid analysis credentials.
   Without credentials the flow's transaction analysis is unavailable, so the result is
   `NOT_EVALUABLE:ANALYSIS_UNAVAILABLE`, never qualified from the sealed claims alone.
3. The `SECURITY` role is `PRESENT` and its check is `VERIFIED` (profile, lanes, ceilings, typed
   entries and ledger agreement all hold). A role recorded `ABSENT` is not a precondition failure:
   it is missing required evidence (§7.1) and gives `NOT_QUALIFIED`.
4. The Stage 4b binding verification reports integrity `VERIFIED`, no transport contradiction, a
   recomputation that is not `MISMATCH`, and a non-null binding context (scoped `ESTABLISHED`).

A role-level failure stays a verification failure and is reported as such (`NOT_EVALUABLE`); Q
never turns an unverified bundle into a qualification refusal that could be mistaken for a
judgement on the token.

## 3. Shared target (Q2)

The authoritative target is the pool and candidate mint that the result's verified reconciliation
binds (`pool: { poolAddress, candidateMint }`): acquired through the acquisition bundle, whose
re-adapted pool state confirms the candidate mint, and checked against both history bundles and the
observation. Q compares the Stage 4b plan's supplied target with it:

- `target.poolAddress` must equal the reconciliation's `poolAddress`: else
  `TARGET_MISMATCH:POOL`.
- `target.candidateMint` must equal the reconciliation's `candidateMint`: else
  `TARGET_MISMATCH:MINT`.
- The LP batch's requested keys must be the pool, the two vaults in the pool state's order and the
  LP mint derived from the pool (Stage 4b already binds LP `requestedIdentity` to the request's
  pool); the mint-account request's identity must be the candidate mint. A different identity is
  `TARGET_MISMATCH:LP_REQUEST` or `TARGET_MISMATCH:MINT_REQUEST`.
- A reconciliation without a bound pool (`pool: null`) cannot be compared:
  `NOT_EVALUABLE:TARGET_UNBOUND`.

Strings are compared exactly (base58, case-sensitive). No normalization, alias or lookup is
applied. A target mismatch is a contradiction, not missing evidence (§7.2).

## 4. Decision time (Q3, Q10)

### 4.1 The binding

The authoritative `D` is the decision state's `decisionTimeMs`, the single guarded clock read the
composition captured and the result verifier has checked against the collector epoch, the
enumeration and the ledger records. Q requires the Stage 4b plan's supplied `decisionTimeMs` to
equal it exactly; otherwise `DECISION_TIME_MISMATCH`. There is no tolerance. A later time, such
as the seal time, the settle-wait end or the time of verification, is never a decision time.

Because Stage 4b evaluates every component against its own supplied `D`, equality also means that
the scoped result's freshness and causality codes (`COMPLETED_AFTER_DECISION`,
`FUTURE_DATED_EVIDENCE`, `STALE_RETRIEVAL_EVIDENCE`) were decided at the flow's `D`. Q never
re-evaluates Stage 4a at another time.

### 4.2 Provenance limits stated, not strengthened

`D` is a runtime reading recorded in the sealed result; eligibility is computed after sealing, as of
`D` (`eligibilityBasis: VERIFIED_AFTER_CAPTURE`, `answerAtDecisionTime: NOT_AVAILABLE`,
`decisionTimeProvenanceEstablishedAfterSealing: false`). Q copies those labels into its report
unchanged. A `QUALIFIED` or `REQUIREMENTS_UNDECIDED` status means "the sealed evidence, verified
after the run, supports this as of the recorded `D`". It does not mean an answer existed at `D`,
and it does not establish the host clock.

### 4.3 Freshness is not re-derived

Flow freshness (`F = cutoff.retrievedAtMs + 15,000`) and per-component security freshness
(`D - dispatchedAtMs <= 15,000`) stay with their owners. Q only requires both answers to hold at
the same `D`. When `D > F` the flow is `STALE_DATA` and not eligible, so Q stops at the flow
(§7.2) even when a security dispatch in `(F, D]` is fresh by itself (Q7).

## 5. Cutoff slot (Q4)

The authoritative cutoff slot is the decision state's `enumeration.cutoff.slot`, which the result
verifier binds to the enumeration bundle's sealed cutoff. Stage 4c chose it as the security slot
floor (C4).

1. The Stage 4b plan's supplied `minimumContextSlot` must equal it: else `SLOT_FLOOR_MISMATCH`.
2. The LP batch's recorded `lpContextSlot` must be at least the floor. The request asked for
   `minContextSlot` equal to the floor, so a lower recorded slot is a contradiction:
   `SLOT_BELOW_FLOOR:LP`.
3. The mint account's recorded `mintContextSlot` must be at least the floor:
   `SLOT_BELOW_FLOOR:MINT`. The current mint request carries no `minContextSlot` (Stage 4b decided
   not to add one), so this is the only guard against a mint read from a node behind the
   window. It is proposed here, not decided (open question O1).
4. A missing context slot on a component that is otherwise present is missing required evidence:
   `MISSING_REQUIRED_EVIDENCE:LP_CONTEXT_SLOT` or `...:MINT_CONTEXT_SLOT`.

Q makes no slot-coherence claim between the two components (`slotCoherence: NOT_CLAIMED` stays),
and none between the security slots and the flow's verified transaction slots.

## 6. Same session and inside the decision (Q5)

Stage 4c's ledger agreement already establishes that the Stage 4b ledger is the same session as the
observation, up to the observation's verified interval. Q adds one interval check from the bundle's
ledger: each owned security entry must satisfy

`enumeration.decidedAtMs <= dispatchedAtMs <= D`

else `SECURITY_DISPATCH_OUTSIDE_DECISION:<component>`. The lower bound holds by construction
(Stage 4c C1); Q checks it so a resealed or reordered bundle cannot qualify. The upper bound
repeats Stage 4a's `FUTURE_DATED_EVIDENCE` rule on the ledger record itself.

## 7. Missing required evidence and eligibility (Q6-Q8)

### 7.1 Required evidence

For the current scope (`LP_AND_MINT_AUTHORITIES_ONLY`), the required evidence is:

| Required item             | Missing when                                                                                   | Reason                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `SECURITY` role           | Recorded `ABSENT` (any Stage 4c reason)                                                        | `MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:<reason>`          |
| LP batch exchange         | Stage 4b retention `ABSENT` (`DECLINED` or `NOT_REQUESTED`)                                    | `MISSING_REQUIRED_EVIDENCE:LP_BATCH:<reason>`               |
| Mint-account exchange     | Stage 4b retention `ABSENT` (`DECLINED` or `NOT_REQUESTED`)                                    | `MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:<reason>`           |
| A complete answer by `D`  | Part code `COMPLETED_AFTER_DECISION`, a timeout or abort, or no completion time                | `MISSING_REQUIRED_EVIDENCE:<part>:NOT_COMPLETE_BY_D`        |
| A full basis              | Part `basis` other than `FULL` (a withheld or partial body limits a body-dependent conclusion) | `MISSING_REQUIRED_EVIDENCE:<part>:LIMITED_BASIS`            |
| Context slots             | §5 item 4                                                                                      | `MISSING_REQUIRED_EVIDENCE:<component>_CONTEXT_SLOT`        |
| RugCheck and bundler (T3) | Not applicable while T3 is open: neither is requested in V3, and neither is counted            | Reported as `REQUIREMENT_UNDECIDED:RUGCHECK`, `...:BUNDLER` |

`<part>` is `LP`, `MINT_AUTHORITY`, `FREEZE_AUTHORITY` or `TOKEN_PROGRAM`.

### 7.2 Order and kinds of reasons

Q evaluates in this order and reports every reason found at the first level that has any:

1. **Preconditions** (§2): `NOT_EVALUABLE:*`. Nothing else is evaluated.
2. **Contradictions**: `TARGET_MISMATCH:*`, `DECISION_TIME_MISMATCH`, `SLOT_FLOOR_MISMATCH`,
   `SLOT_BELOW_FLOOR:*`, `SECURITY_DISPATCH_OUTSIDE_DECISION:*`. The bundles disagree about what
   was decided; nothing is judged about the token.
3. **Flow**: if the result is not `DECIDED_PAPER_FLOW_ELIGIBLE` with `paperOnlyFlowEligible: true`,
   the reason is `FLOW_NOT_ELIGIBLE` plus the result's own refusal codes, copied unchanged.
4. **Missing required evidence** (§7.1).
5. **Failed requirements**: a present, complete, full-basis part that fails
   (`REQUIREMENT_FAILED:<part>:<code>`, for example `REQUIREMENT_FAILED:LP:LP_DECIMALS_MISMATCH`
   or a mint authority that is not disabled).

Missing evidence and failed requirements are both `NOT_QUALIFIED`, but they are never merged: a
missing mint account is not reported as "mint authority enabled", and an absent role is not
reported as a failed scope. Nothing missing is inferred, repaired, re-fetched or borrowed from
another run, an earlier capture or a later read.

### 7.3 Status

| Status                   | When                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `NOT_EVALUABLE`          | A precondition fails (§2)                                                                                  |
| `NOT_QUALIFIED`          | Any contradiction, flow refusal, missing required evidence or failed requirement                           |
| `REQUIREMENTS_UNDECIDED` | Everything above holds and `lpAndAuthoritiesSatisfied` is `true`, but T3 is open (the only reachable best) |
| `QUALIFIED`              | As above with every decided requirement met; unreachable until T3 is decided and this contract revised     |

`REQUIREMENTS_UNDECIDED` is not a pass. It says the flow and the scoped security parts agree at the
same `D` for the same target, and that RugCheck and bundler requirements are still undecided. When
T3 is decided, a revision of Q will state whether each provider is required, which lane and profile
retrieve it, and how its absence counts (it would then join §7.1).

## 8. Output (Q9)

A frozen report, computed on each verification and never sealed in this revision:

```ts
interface CpmmCombinedQualification {
  readonly kind: "CPMM_COMBINED_PAPER_QUALIFICATION";
  readonly version: 1;
  readonly status: "NOT_EVALUABLE" | "NOT_QUALIFIED" | "REQUIREMENTS_UNDECIDED" | "QUALIFIED";
  readonly reasons: readonly string[]; // sorted, from the first level that has any (§7.2)
  readonly binding: {
    readonly resultManifestSha256: string | null;
    readonly securityManifestSha256: string | null;
    readonly target: { readonly poolAddress: string; readonly candidateMint: string } | null;
    readonly decisionTimeMs: number | null;
    readonly cutoffSlot: number | null;
    readonly contextSlots: { readonly lp: number | null; readonly mint: number | null };
  };
  readonly flow: { readonly outcome: string | null; readonly paperOnlyFlowEligible: boolean };
  readonly security: {
    readonly scope: "LP_AND_MINT_AUTHORITIES_ONLY";
    readonly lpAndAuthoritiesSatisfied: boolean;
    readonly outstanding: readonly string[];
  } | null;
  readonly provenance: {
    readonly eligibilityBasis: "VERIFIED_AFTER_CAPTURE";
    readonly answerAtDecisionTime: "NOT_AVAILABLE";
    readonly decisionTimeProvenanceEstablishedAfterSealing: false;
  };
  readonly flags: typeof CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS; // every flag literal false
}
```

Q changes no existing output. The result's outcome, `paperOnlyFlowEligible`, verification status,
role checks and every non-certification flag (`qualificationEligible`, `admissionEligible`,
`strategyAdmissionEligible` and the rest) are unchanged, and stay `false`. Whether a later revision
seals the report, and whether `QUALIFIED` may ever set `qualificationEligible`, are open (O3, O4).
Admission and strategy wiring stay in Z.

## 9. Proposed placement

- A new read-only module (`cpmm-combined-qualification.ts`, proposed) exporting
  `qualifyCpmmActiveWindowResult(resultDir, { sources, securityDir, analysisSecrets })`. It calls
  the existing asynchronous result verifier and the Stage 4b binding verifier, reads nothing else,
  writes nothing, never throws, and never reads the environment or a credential file.
- A CLI report section behind an explicit flag on `--verify` (proposed `--qualify`), V3 only, with
  exit codes unchanged for the existing verification and a separate field for Q's status.
- New component pins only for the new module, refreshed in a separate commit after implementation.

## 10. Tests (synthetic, offline guard; proposed)

| Id  | Case                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q01 | Genuine V3 run, flow eligible, LP and authorities satisfied: `REQUIREMENTS_UNDECIDED`, reasons `REQUIREMENT_UNDECIDED:BUNDLER`, `...:RUGCHECK`; flags `false` |
| Q02 | V1 and V2 results: `NOT_EVALUABLE:PROFILE_NOT_V3`; no security bundle read (spy); historical captures 01-04 unchanged                                         |
| Q03 | No analysis credentials: `NOT_EVALUABLE:ANALYSIS_UNAVAILABLE`, even with an eligible sealed outcome                                                           |
| Q04 | Security role failing (each Stage 4c finding class): `NOT_EVALUABLE`, never `NOT_QUALIFIED`                                                                   |
| Q05 | Resealed bundle with another pool, then another mint, rebound to the result: `TARGET_MISMATCH:POOL`, `TARGET_MISMATCH:MINT`                                   |
| Q06 | Resealed bundle with `decisionTimeMs` one millisecond earlier and later: `DECISION_TIME_MISMATCH`                                                             |
| Q07 | Resealed floor one slot lower and higher: `SLOT_FLOOR_MISMATCH`; a recorded LP or mint context slot below the floor: `SLOT_BELOW_FLOOR:*`                     |
| Q08 | A security entry dispatched before the enumeration decided, or after `D`, in a resealed bundle: `SECURITY_DISPATCH_OUTSIDE_DECISION:*`                        |
| Q09 | Flow refused (quiet window, `STALE_DATA` with `D > F` as in Stage 4c S09): `NOT_QUALIFIED`, `FLOW_NOT_ELIGIBLE` and the result's codes, security fresh        |
| Q10 | Role `ABSENT` (W02, E03, E04 forms): `MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:<reason>`                                                                       |
| Q11 | Mint `DECLINED` (S07), LP `NOT_REQUESTED`, mint `COMPLETED_AFTER_DECISION` (S04), LP timeout (S08): each `MISSING_REQUIRED_EVIDENCE:*`, not a failure         |
| Q12 | A withheld body limiting a part's basis: `MISSING_REQUIRED_EVIDENCE:<part>:LIMITED_BASIS`                                                                     |
| Q13 | LP decimals mismatch, mint authority enabled, freeze authority enabled, Token-2022: `REQUIREMENT_FAILED:*`, never missing evidence                            |
| Q14 | Precedence: a target mismatch together with a flow refusal reports the contradiction only (§7.2)                                                              |
| Q15 | Q is read-only: the result and bundle trees are byte-identical before and after; no output is written; the report is deeply frozen                            |

## 11. Open questions

- **O1**: require `mintContextSlot >= cutoff slot` (§5 item 3)? Proposed yes. The alternative is
  to add `minContextSlot` to the mint request in a new profile, which changes Stage 4b's accepted
  request form.
- **O2**: should a missing context slot count as missing evidence (proposed) or as a contradiction?
- **O3**: seal Q's report as its own bundle, or keep it computed on verification (proposed)?
- **O4**: may `QUALIFIED`, once reachable, set `qualificationEligible`, or does that stay in Z?
- **O5**: T3 itself: whether RugCheck and bundler are required for CPMM, with which providers,
  lanes, credentials and freshness rules. Not decided here.

## 12. Not covered

- No change to flow eligibility, the paper-flow policy, Stage 4a's evaluation, Stage 4b's sealing
  or Stage 4c's retrieval.
- No slot coherence between components, or between security and flow.
- No live run, capture or operator packet. A V3 capture needs its own operator packet and
  approval; capture 04 cannot be qualified (no LP mint account, no mint-account evidence, and a
  pool snapshot 73 s older than `D`).
- Strategy integration, Gate 11 thresholds, buy gates, parser admission and wiring stay in Z.
