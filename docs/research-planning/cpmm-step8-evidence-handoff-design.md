# Step 8 CPMM Evidence Handoff and Acceptance-Test Matrix (Revision 9, For Review)

**Status**: design review, with an offline first-pass implementation in progress (revision 9,
Option C). Nothing here is approved for strategy use, wired or authorized beyond that. The handoff is
report-only (H6).

**Review (2026-12-08):** the operator accepted the §3.3 LP extraction design (path P1) to carry
forward as report-only. This implements and wires nothing, and adopts no decision: D1–D8 stay open,
including D8 (path P2) and the market-input decisions D2–D4.

**Revision 2:**

- §3.3 now specifies the typed path to the exact recomputed LP `burned` and `issued` amounts from the same verified security bundle.
- D8 is added.
- Matrix rows HL1–HL8 are added.
- The market-input decisions (D2–D4) are carried forward for review unchanged (§4).

**Revision 3 (2026-12-09):**

- §3.5 now lists each market input a qualifying V4 bundle still lacks, with its consumer, today's source and what the bundle holds instead. Findings F1–F8 come from reading the code and the retained `cpmm-public-counts-01` bodies offline.
- §3.6 adds the evidence rules MB1–MB8 that would bind a market input to `D`.
- §3.7 records that the default buy gates would reject a band pool. This is a finding only; no change is proposed. (Its wording about the two activity limits is corrected in revision 4.)
- D2–D4 are annotated, and D9–D13 are added. All stay open, with their defaults.
- Matrix rows HM1–HM10 are added.
- The handoff stays report-only. Implementation stays gated on a reviewed qualifying capture (§7).

**Revision 4 (2026-12-09):**

- **§3.7 separates two limits** that revision 3 conflated:
  - the public screen's over-budget line, `8` swaps per `300 s` from indexer counts;
  - V4's ceiling of `22` transaction retrievals across the `300 s` observation.

  The `15`-sell finding is kept and stated against each. With `FLOW_ABSORPTION_GATE`, a pool passing both gates needs at least `33` swaps per five minutes, above the `22` retrievals. The maturity finding is kept unchanged. D13's wording follows.

- **D10: missing developer-disposal evidence refuses the strategy handoff** (`REFUSED: MISSING_MAX_SINGLE_DISPOSAL`, as MB8 requires). The report's `DEV_DISPOSAL_GATE: NOT_EVALUABLE` is a diagnostic result only, not a gate outcome or a pass.
  - The `SQ` fixture now supplies a synthetic disposal value, so HQ1 stays `ACCEPTED`.
  - New row HQ16a covers the refusal.
- **Unchanged:** every threshold, and the report-only scope.

**Revision 5 (2026-12-09):**

- §3.7 names its two unmeasured assumptions: A1 (time window: the provider five-minute rate is assumed to hold over V4's `300 s` observation) and A2 (swap to transaction: about one retrieved transaction per counted swap).
- D13 now states both, and its default requires the report to state them beside any comparison with V4's `22` retrievals, never as a measurement.
- **Unchanged:** the report-only scope, the refusal for missing developer-disposal evidence (D10), and every threshold.

**Revision 6 (2026-12-09):**

- **§3.8 fixes the refusal order.** Seven stages are checked in a fixed order, each with its codes in a fixed order. The first failure is the primary reason, and every failure in the refusing stage is listed. Stages after a refusing stage are `NOT_CHECKED` (D14).
- **§3.8 defines the report** (`CPMM_PAPER_EVIDENCE_HANDOFF_REPORT`, version 1), written for every bundle, accepted or refused.
  - Its gate diagnostics (`WOULD_PASS`, `WOULD_FAIL`, `NOT_EVALUABLE`) are report-only and use only values whose own checks passed, in a stage that ran (D15).
  - It states A1 and A2 beside any comparison with V4's retrievals (D13).
- **Matrix:** rows HP1–HP7 test the order and the report. They resolve the two-code rows HR4, HQ9 and HM7.
- **Unchanged:** every threshold, the report-only scope (H6), and the refusal for missing developer-disposal evidence (D10). It is still listed whenever the market stage runs.

**Revision 7 (2026-12-09):** an offline evidence-source review, [`cpmm-step8-evidence-source-review.md`](cpmm-step8-evidence-source-review.md), now answers the open source questions of §3.5 and §3.6 field by field, from sealed bundles, retained bodies and the accepted parsers.

- **Its main findings:**
  - The specification defines `DEV_DISPOSAL_GATE` per transaction over three minutes, naming no wallet.
  - No retained source proves a developer role. The on-chain pool creator and RugCheck's `creator` disagree for STEADY, and a shared platform key appears across at least five tokens.
  - DexScreener omits quiet five-minute fields, and two providers disagree `1 s` apart.
  - Most market inputs are reproducible from evidence V4 already seals, or from retrievals within its ceiling.
- **New decisions:** D16–D21 are added to §4, each defaulting to refusal or to no derived value. D2–D4 and D9–D12 are annotated by the review only.
- **Unchanged:** D10's refusal stays until D16 and D17 are decided. Every threshold and the report-only scope are unchanged.

**Revision 8 (2026-12-09):** §3.9 proposes sources and coverage for review. Nothing is adopted.

- **From the sealed LP batch and mint account:** approximate spot and two-sided effective depth in SOL. FDV and activation age go in their own report fields.
- **From the sealed RugCheck report, with the mint matched:**
  - the symbol from `tokenMeta.symbol`;
  - the exact-pool WSOL price, kept as an indicative SOL/USD rate with an unknown provider as-of time.
- **Disposal:** the largest per-transaction sum of successful sells into exactly `P`, across all wallets, over `[cutoff − 180 s, cutoff)`.
  - Wallet labels are diagnostic only.
  - The gap from the cutoff to `D` is disclosed.
  - AW05's unretrieved start-boundary transaction is kept as a refusal test (HD1).
- **Five-minute counts and volume:** the listing and retrieval coverage needed over `[cutoff − 300 s, cutoff)`, within the `22` retrievals (§3.9.4). A proposed V5 profile delta is in §3.9.6.
- **Left open:** momentum and the one-hour change, until both price endpoints can be verified on the same basis.
- **Decisions:** D22 and D23 are added, and the §4 revision 8 table maps each proposal to its decision.
- **Matrix:** rows HS1–HS5, HD1–HD8 and HC1–HC7 are added.
- **Unchanged:**
  - the inputs left unavailable: market cap, creation age and every USD-dependent input;
  - every threshold and every refusal default, including D10's;
  - the report-only scope.

**Review (2026-12-09): revision 8's report-only source and measurement rules are accepted.**

- **What is accepted:** §3.9.1–§3.9.5, as report fields only:
  - the sealed SOL fields: `approxSpotPriceSol`, `effectiveDepthSol`, `fdvSol` and `activationAgeMs`;
  - the mint-matched RugCheck rules: the reported symbol, and `indicativeSolUsd` with an unknown as-of time;
  - the disposal measure: its window, its gap disclosure and its diagnostic labels;
  - the listing and coverage statuses;
  - D23's treatment of the pending policies;
  - momentum and the one-hour change left open.
- **What stays as it was: every strategy-input refusal.**
  - Inputs keep refusing as `MISSING_<FIELD>`. This includes `spotPriceSol`, `symbol`, `buys5m` and `sells5m`, whose sources D3, D20 and D21 proposed, and every USD input.
  - D10's refusal stands.
  - The reported symbol appears in the report as `reportedSymbol`, never as the strategy's `symbol`.
- **What stays open:**
  - D22's adoption of V5 for capture, and the V5 profile in code. The V5 design itself was accepted at contract revision 5 (2026-12-09);
  - D4 and D9.
- **V5 timing.** §3.9.6's timing is revised by the V5 contract, [`cpmm-v5-history-retrieval-step8-contract.md`](cpmm-v5-history-retrieval-step8-contract.md):
  - The `SOLANA_RPC` lane is serialized through response completion. An injected `7 s` history response held a tracker request for `6,900 ms` (lab C1). So the one-pacing-interval bound is removed.
  - The contract specifies:
    - the history close at the enumeration's start;
    - how attempts are charged;
    - the verifier's per-signature dispositions;
    - a window-membership rule;
    - test rows V5-T1–V5-T57 (revision 5.2; revision 5 is accepted for design).
  - **Contract revision 2 (2026-12-09)** follows two cases the operator reproduced with an injected clock:
    - **The window end is now checked at the dispatch timestamp,** before charging. A request had passed its early check and dispatched at the excluded boundary.
    - **The claim of no enumeration effect is withdrawn.** History that ended before `E` delayed the enumeration through tracker work held behind it. The delay is bounded by one hold length and recorded, with its possible effect on the cutoff, `W`, `D` and Q.
    - **Waits** are labelled `TOTAL_WAIT` unless a history-only delay is established from sealed evidence.
    - **Never-dispatched reasons** are tiered: verified, consistency-checked or recorded only.
    - **Profile binding:** version `5` manifests are bound to the V5 profile at the top level, even with zero history dispatches.
  - **Contract revision 3 (2026-12-09)** follows the operator's paired late-callback run and a review of `H`:
    - **The delay bound is qualified.** Late timeout and close callbacks gave `6,200 ms` of enumeration delay with a `5,000 ms` configured timeout (lab C8: `6,261`–`6,262 ms`). The configured bound holds only with on-time callbacks; revision 3 bounded the delay by one observed hold, from sealed ledger times (made conditional in revision 4).
    - **Observed waits and estimates of history's contribution are reported apart.** Estimates are labelled `ESTABLISHED`, `ESTIMATE_UPPER_BOUND` or `NOT_ESTABLISHED`.
    - **`H` is a budget of charged history dispatches** in both the scheduler and the verifier, not a rank prefix. The cap applies only after checking for usable or pending tracker evidence.
    - **The history constants are inside the V5 limits object,** so the profile digest covers them. The verifier takes every constant from the frozen profile.
    - **Proposed:** the history close runs in the step that submits the enumeration's first request.
  - **Contract revision 4 (2026-12-09)** follows the operator's paired late-pacing run. History completed in `100 ms` (observed hold `2,500 ms`), but the tracker's pacing callback ran late and the enumeration shifted `4,000 ms` (lab C9: `3,940`–`3,943 ms`).
    - **The unconditional one-observed-hold bound is removed.** History creates waits that V4 does not have, and a late callback on one adds its lateness. A bound is now given only when every dispatch in the chain is within a `50 ms` schedule tolerance.
    - **Actual waits stay in the observed report,** with dispatch slack. History's contribution is `NOT_ESTABLISHED` where the evidence cannot isolate it; the held portion is given as an `ESTABLISHED_LOWER_BOUND`.
    - **The verifier follows the scheduler's distinction between pending tracker evidence and a completed failure.** Both orders of a tracker failure are tested.
      - A pending skip depends on a host-recorded skip time. It is at most `CONSISTENT`, never `VERIFIED`.
      - Statuses depend only on sealed facts and `VERIFIED` classifications.
    - The charged-dispatch budget and the frozen profile binding are kept.
  - **Contract revision 5 (2026-12-09)** follows the operator's paired shared-pause run. A shared `30 ms` host pause gave V5 zero dispatch slack and `2,450 ms` of lane wait, against `30 ms` in V4: a paired difference of `2,420 ms`, below revision 4's `2,450 ms` lower bound (lab C10: `2,415`–`2,425 ms` against an overlap of `2,441`–`2,442 ms`).
    - **The timing report is narrowed to observations:** waits, holds, overlap with holds, and dispatch slack. Causal attribution is `NOT_ESTABLISHED` in the first version. Paired differences stay lab results.
    - **Tracker-idle-first selection is adopted for the design.** If the tracker reserves the signature during history's pacing wait, history yields and checks again after the tracker settles. A successful tracker retrieval is then covered, and a failed one stays eligible within the dispatch window and the charged-dispatch budget. Run-time pending skips no longer exist.
    - The frozen profile binding is kept, with the selection rule inside `limits.history`.
  - **Revision 5 accepted for design (2026-12-09).** The operator kept observed-only timing, tracker-idle-first selection, the charged-dispatch budget and the frozen V5 profile binding. This is design acceptance only: implementation, a new packet and any live request remain separate decisions.
  - **Contract revision 5.1 (2026-12-09), before implementation review.** It adds clarifications and test rows and changes no accepted rule.
    - **Close cases (V5-T51).** A tracker retrieval still pending at the close is `HISTORY_TRACKER_RESERVED`. A failure settled before the close that history could not retrieve is `HISTORY_NOT_REACHED` or `HISTORY_CAP`, by the charged-dispatch count.
    - **Budget spent (V5-T52).** After the `H`-th dispatch, history makes no lane entry, pacing wait or yield. `HISTORY_CAP` is verified without any recorded attempt.
    - **Duplicates (V5-T53).** When history completes by `D` and the tracker after `D`, history's copy covers the five-minute and disposal windows. `W` uses tracker evidence only.
  - **V5 implementation plan (2026-12-09, for implementation review only):** the [implementation plan](cpmm-v5-implementation-plan.md).
    - It names the entry points for the dispatch-time guard, the history scheduler, the sealed evidence and the verifier, and steps S0–S9 mapped to V5-T1–V5-T53 and to V4 byte-identity regressions V4-R1–V4-R7.
    - **Recommended D22 defaults:** a `5,000 ms` history timeout; a `20,000 ms` drain margin; no return of unused budget; and S1 admitting version `4` only until V5 is adopted, a V5 packet has run and its verification has been reviewed.
    - **IR-1 proposes sealing history exchanges in a separate retrieval bundle,** which would amend contract §9.
    - Coding, packet preparation and live requests stay separate decisions.
  - **Contract revision 5.2 (2026-12-09)** records the operator's decisions.
    - **Parameters:** a `5,000 ms` history timeout; a `20,000 ms` dispatch margin as its own constant; no return of unused slots; S1 admitting version `4` only.
    - **Evidence:** a separate `RETRIEVAL` bundle, recorded as a result-manifest role. The V5 result verifier binds its entries one-for-one to the verified observation session ledger. The observation link schema is unchanged.
    - **New rows:** V5-T54–V5-T57 for missing, extra, altered and zero-dispatch evidence. V5-T38 is moved inside the exclusive window, and V5-T43 tests the timeout independently of the dispatch cutoff.
  - **The V5 offline foundation (2026-12-09), on the isolated branch `v5-offline-foundation`, uncommitted.**
    - **S0:** V4 goldens captured at `9cc5078` (the session, composition runs V1–V4, and the sealed results `cpmm-active-window-01`–`05` read only).
    - **S1:** the opt-in dispatch window in `PaperRequestSession`, judged at the dispatch timestamp before charging, with no extra clock read.
    - **V4 gate after S1 holds:** the S0 goldens are reproduced, no existing assertion was modified, and the full suite fails only on the same worktree-environment failures as at `9cc5078`, plus two timeouts that pass alone (plan §10).
    - A commit would need the session pins refreshed, and a new independent review of the pilot handoff's reviewed-blob exception (plan §11). V5 live mode stays disabled.
- **V4 stays the path for the first qualifying capture.**

**Revision 9 (2026-12-11): Option C, the offline handoff implemented before the first capture.**

- **Order.** §7 now puts the offline implementation and its review before the first qualifying V4
  capture. Nothing from the implementation reaches strategy, and strategy wiring still follows a
  reviewed capture.
- **S1 contract corrected** (§3.8). Missing required evidence, a mismatched binding and a failed
  security-role check refuse at S1, so the report never labels such a binding verified. An
  unreadable or digest-mismatched manifest is an integrity failure. `MANIFEST_VERSION_UNSUPPORTED`
  is used only when the version is established. A complete credential-free verification (AW05)
  still passes S1 and refuses at S2 with `QUALIFICATION_STATUS`.
- **Code table** (§3.8.1): every code of the seven stages, with its trigger, including the
  field-to-code names of `MISSING_<FIELD>` and four new codes (`EVIDENCE_INTEGRITY_FAILED`,
  `EVIDENCE_MISSING`, `EVIDENCE_BINDING_MISMATCH`, `SECURITY_CHECK_FAILED`) plus a fail-closed
  `EVIDENCE_NOT_VERIFIED` at S1, and `FLOW_WINDOW_MISMATCH` and `CONTRADICTED_FLOW_OUTCOME` at S4.
- **HQ16 aligned with MB8**: a missing `momentum5mBps` refuses at S7 with `MISSING_MOMENTUM5M`. No
  strategy-side refusal is needed, and nothing reaches strategy.
- **First-pass scope** (§5.1): what slices A–H cover, and the rows deferred.
- **Unchanged:** every threshold, every refusal default (D10's included), D1–D23, the report-only
  scope, the live-search pause, and V4 as the path for the first qualifying capture.

**Revision 9 fix-up (2026-12-11, after the review of slices A–E).** Four refusals tightened, each
with a regression on the synthetic fixtures:

- **S1:** a V4 manifest that records the security role needs the role check itself `VERIFIED`. A
  missing, unrecognised or unconverted check gives `SECURITY_CHECK_FAILED`, so `binding.verified`
  stays `false`.
- **S2:** a `QUALIFIED` projection counts only when the result verifier itself returned `VERIFIED`;
  any other status gives `QUALIFICATION_STATUS`. Intact credential-free AW05 still refuses at S2
  with `QUALIFICATION_STATUS` alone.
- **S6:** a new code, `LP_BELOW_THRESHOLD`: an exact burn below `90%` refuses even when the claim,
  the bundle's scoped result and the projection all agree it is below. The verified amounts are
  still reported. Exactly `90%` passes.
- **S7 (MB5):** a read whose HTTP status is outside `200`–`299`, or whose completion precedes its
  dispatch, gives `MARKET_EVIDENCE_MISSING`, and none of its values is admitted.
- **HQ13 and HQ14** now state the implemented stage order.

**For the next review** (slices F and H):

- **Gate 0 stops the gate diagnostics.** A blacklisted symbol (gate 0 would fail) or an unresolved
  symbol (none admitted at S7) stops the diagnostics downstream: gates 1–12 are reported
  `NOT_EVALUABLE`, as the strategy computes no gate after gate 0.
- **HL8 checks the LP arithmetic on its own.** It runs `verifyCpmmSecurityEvidenceForBinding` and the
  §3.3 exact re-check directly on the AW05 security bundle. The handoff itself refuses early (at S2,
  HR5) and reports S6 `NOT_CHECKED` (D14), so its report carries no LP amounts.

This document contains:

- no code or wiring;
- no strategy threshold or buy-gate configuration;
- no parser admission;
- no coordinator or runner change;
- no capture, credential load or request.

**Strategy wiring follows a reviewed V4 evidence capture.** That means a separately approved V4
packet, a live capture under it, and a review of its verified result, as the T3 contract §12
requires. No capture has reached `QUALIFIED`. Every qualification and admission flag stays literal
`false`, and Q's open question O4 stays open.

It builds on:

- Q ([`cpmm-combined-qualification-step7-q-contract.md`](cpmm-combined-qualification-step7-q-contract.md)):
  - rows 1–16;
  - the projection;
  - `provenance`;
  - the flags.
- T3 ([`cpmm-t3-provider-requirements-step7-contract.md`](cpmm-t3-provider-requirements-step7-contract.md)):
  - the `gate11Inputs` report (§3.3);
  - thresholds kept in strategy integration (T3-3);
  - the strategy gate (§12).
- The paper-flow policy (`backend/src/scripts/cpmm-paper-flow-policy.ts`, `CPMM_ACTIVE_WINDOW_FLOW_V1`) and its `counts` (`SWAP_EVENTS`).
- The paper-strategy entry points:
  - `CandidateFlowResult` and `evaluateCandidateDecisionPoints` (`CandidateFlowProvider.ts`);
  - `validateAndSnapshotCandidateFlowResult`;
  - the AMM adapter `PaperReconciledCandidateFlowAdapter.ts` (`allowActiveWindowQualification`);
  - `AdvancedMarketContext` and `BuyGateTriggerService.evaluateCandidate`: gate 9 `SHORT_HORIZON_FLOW_GATE` and gate 11 `BUNDLER_CONCENTRATION_GATE`.
- The checklist in assessment §8.38.73 §6, which this design does not change.

## 1. Handoff principles

| Id     | Rule                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **H1** | **Verified values only.** Every handed-over value comes from the credentialed offline verification (`--verify --security-dir` with the analysis secrets loaded locally): the Q projection, the recomputed paper-flow result and `gate11Inputs`. Never from sealed claims, the runtime lifecycle, the decision-state file or CLI text. A credential-free verification stops at Q row 2 and hands over nothing. |
| **H2** | **As of `D`.** The bundle is evaluated once, at its verified `D`, in `PAPER_SIMULATION` or `BACKTEST` only. The conversion time equals `D`. The `15,000 ms` evidence-age limit is measured from the verified cutoff retrieval to `D`, never to the wall clock. A bundle is never refreshed, re-timed or reused for a later decision.                                                                          |
| **H3** | **One bundle, one decision.** One target, one window `W`, one `D`, one epoch. There is no aggregation across bundles and no merging with another source's flow.                                                                                                                                                                                                                                               |
| **H4** | **Fail closed, no defaults.** A missing, `null`, unrecognized or out-of-range value refuses the whole handoff. Nothing is substituted: no zero counts, no default momentum, no default holders. A refusal hands over no partial inputs.                                                                                                                                                                       |
| **H5** | **Units explicit.** Counts are `SWAP_EVENTS` over `W` (`60 s`, on-chain block time). Concentrations are fractions in `[0, 1]`, the unit gate 11 compares, which `CpmmPaperSecurityContext` already validates. LP burn is the exact ratio `burned / issued`. Every time is labelled on-chain or host.                                                                                                          |
| **H6** | **Report-only until review.** The handoff produces inputs and a report. Gate 11 thresholds and buy gates stay in Z. `QUALIFIED` is not a gate 11 pass, and no order, wallet change or admission follows from a handoff.                                                                                                                                                                                       |

## 2. The handoff record (proposed `CPMM_PAPER_EVIDENCE_HANDOFF`, version 1)

| Section  | Field                                                                                                                               | Source (verified)                                                              | Rule                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Binding  | `runId`, result manifest SHA-256, security manifest SHA-256                                                                         | the verified result and security roles                                         | both `VERIFIED`; manifest version `4`                                                                                                |
| Binding  | `target.poolAddress`, `target.candidateMint`                                                                                        | `projection.result.target`                                                     | equals `projection.security.plan.target` (Q §5.1)                                                                                    |
| Time     | `decisionTimeMs` (`D`, host)                                                                                                        | `projection.result.decisionTimeMs`                                             | equals `security.plan.decisionTimeMs` and `gate11Inputs.decisionTimeMs`                                                              |
| Time     | `window.startMs`, `window.endMs` (on-chain)                                                                                         | `paperFlow.windowStartMs`, `windowEndMs`                                       | `endMs − startMs = 60,000`; `endMs` is the cutoff block time                                                                         |
| Time     | `cutoff.slot`, `cutoff.retrievedAtMs`, `cutoffAgeMs`                                                                                | `projection.result.enumeration.cutoff`                                         | `0 <= D − retrievedAtMs <= 15,000`                                                                                                   |
| Time     | `epoch`                                                                                                                             | `paperFlow.validatedEpoch`                                                     | one epoch                                                                                                                            |
| Flow     | `buys`, `sells`, `flowRatio`, `unit`                                                                                                | the recomputed `counts`                                                        | non-negative integers; `buys + sells >= 1`; `flowRatio = cpmmPaperFlowRatio(buys, sells)`; `unit = SWAP_EVENTS`                      |
| Flow     | `outcome`, `paperOnlyFlowEligible`, `paperFlowEligibleAsOfDecision`                                                                 | the projection                                                                 | `DECIDED_PAPER_FLOW_ELIGIBLE`, `true`, `true`                                                                                        |
| Flow     | `qualificationReason`, `providerAssumptions`, `uncertainties`                                                                       | paper-flow `reason` and `CPMM_PAPER_FLOW_UNCERTAINTIES`                        | carried verbatim                                                                                                                     |
| Security | LP: `poolLpSupply`, `lpMintSupply`, `initialUnmintedLp`, `issued`, `burned` (exact base-10 strings), `bps`, `policy`, `contextSlot` | the recomputed LP facts of the same verified bundle, by the typed path in §3.3 | bound and re-checked as §3.3; `100 * burned >= 90 * issued`; context slot `>=` cutoff slot                                           |
| Security | Authorities: mint, freeze, token program                                                                                            | the scoped authority parts                                                     | both disabled; SPL Token                                                                                                             |
| Security | `rugScore`, `hasDangerRisk`, `top10HolderPct`, `holdersCount`, `bundlerPct`                                                         | `gate11Inputs` (recomputed at `D`)                                             | present only on `QUALIFIED`; types and ranges as §3.2                                                                                |
| Security | `bundlerProvenance`, `bundlerMetric`, `requireVerifiedHolders`                                                                      | `gate11Inputs`                                                                 | `PROVIDER_REPORTED_UNVERIFIED`, `INITIAL_LAUNCH_ALLOCATION_PROXY`, `true`                                                            |
| Status   | `qualification.status`, `reasons`                                                                                                   | Q report                                                                       | `QUALIFIED`, empty                                                                                                                   |
| Status   | `provenance`                                                                                                                        | Q report                                                                       | `VERIFIED_AFTER_CAPTURE`, `NOT_AVAILABLE`, `false` (carried, not upgraded)                                                           |
| Status   | `flags`                                                                                                                             | Q report                                                                       | every flag literal `false`                                                                                                           |
| Carried  | limitations                                                                                                                         | Q, T3, §8.38.73 §6                                                             | `D` is a supplied assertion; `bundlerPct` is provider-reported; deployed-program correspondence is unverified; locks are not counted |

## 3. Mapping to the proposed paper-strategy inputs

### 3.1 Flow → `CandidateFlowResult`

A new CPMM adapter, modelled on `PaperReconciledCandidateFlowAdapter` and opted in the same way as
`allowActiveWindowQualification`, would produce this. It is not implemented.

| Handoff field          | `CandidateFlowResult` field                                | Conversion                                                                                                                                                                                                                                                                                 | Refuse when                                                                                 |
| ---------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `target.poolAddress`   | `poolAddress`                                              | exact                                                                                                                                                                                                                                                                                      | differs from the strategy's `candidate.poolId` (`IDENTITY_MISMATCH`)                        |
| `target.candidateMint` | `tokenMint`                                                | exact                                                                                                                                                                                                                                                                                      | differs from `candidate.mintAddress`                                                        |
| `buys`                 | `recentBuys60s`                                            | as is; `W` is exactly `60 s`                                                                                                                                                                                                                                                               | not a safe non-negative integer                                                             |
| `sells`                | `recentSells60s`                                           | as is                                                                                                                                                                                                                                                                                      | as above                                                                                    |
| eligible outcome       | `flowCoverage: "SUFFICIENT"`, `isCoverageSufficient: true` | only for an accepted handoff                                                                                                                                                                                                                                                               | otherwise there is no result; the handoff is refused                                        |
| `D`                    | `evaluationTimestampMs`                                    | as is                                                                                                                                                                                                                                                                                      | conversion time ≠ `D` (H2)                                                                  |
| `window`               | `windowStartMs`, `windowEndMs`                             | as is (on-chain)                                                                                                                                                                                                                                                                           | span ≠ `60,000`                                                                             |
| `epoch`                | `connectionEpoch`                                          | as is                                                                                                                                                                                                                                                                                      | —                                                                                           |
| (D1)                   | `isPaperQualified`, `paperQualificationContext`            | **`false` and absent** until D1 is decided. If D1 allows it: `executionContext`, `qualificationKind: "ACTIVE_WINDOW"`, `validatedEpoch`, `originalEvaluationTimestampMs = D`, `researchWindowSpan`, `cutoffAgeMs`, `qualificationReason`, `providerAssumptions`, `unresolvedUncertainties` | marker and context disagree (`validateAndSnapshotCandidateFlowResult` already refuses this) |
| `flowRatio`            | none (cross-check only)                                    | must equal `cpmmPaperFlowRatio(buys, sells)`, the same convention as the AMM adapter's `expectedFlowRatio`                                                                                                                                                                                 | it differs                                                                                  |

### 3.2 Security → `rugMetrics`, then `AdvancedMarketContext` (gate 11)

| Handoff field                        | Strategy input                  | Range and type                                                          | Gate 11 use (thresholds stay in Z)              |
| ------------------------------------ | ------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------- |
| `rugScore`                           | `rugMetrics.rugScore`           | finite, `>= 0`                                                          | compared with `maxRugScore`                     |
| `hasDangerRisk`                      | `rugMetrics.hasDangerRisk`      | boolean                                                                 | `rejectDangerRisks`                             |
| `top10HolderPct`                     | `rugMetrics.top10HolderPct`     | fraction `[0, 1]`; a percentage such as `22` is refused, never rescaled | compared with `maxTop10HolderPct`               |
| `holdersCount`                       | `rugMetrics.holdersCount`       | safe non-negative integer                                               | the holder floors                               |
| `bundlerPct`                         | `rugMetrics.bundlerPct`         | fraction `[0, 1]`                                                       | the bundler ceiling (`0.5` for micro-caps)      |
| `requireVerifiedHolders`             | `params.requireVerifiedHolders` | `true`                                                                  | selects the verified-holders branch             |
| `bundlerProvenance`, `bundlerMetric` | carried in the report           | fixed labels                                                            | none; they qualify how `bundlerPct` may be read |

### 3.3 LP amounts: the typed path from the same verified security bundle

**Why a path is needed.** `verifyCpmmActiveWindowResultWithSecurity` holds the full typed Stage 4b
verification of the linked bundle internally (`capture.bound`, from
`verifyCpmmSecurityEvidenceForBinding`). It exposes only part of it:

- `security.stage4b.recomputation` is `plain({ status, findings })`, typed `unknown`;
- the Q projection's LP part has `status`, `code`, `ok` and `basis`, but no amounts.

So the exact `burned` and `issued` cannot be read, typed, from the result verification today. They
must not be taken from the sealed claim (`sealedClaims` is the runtime record, not the
recomputation), from the CLI text or from a public estimate.

**Path P1 (no code change; the handoff's rule).** For the security directory the result
verification used:

```ts
const bound = await verifyCpmmSecurityEvidenceForBinding(securityDir); // cpmm-security-evidence.ts
const v: CpmmSecurityVerification = bound.verification;
const claim: CpmmSecurityRuntimeClaim | null = v.recomputation.recomputed; // recomputed from sealed bytes
const facts = claim?.lp.facts; // { poolLpSupply, lpMintSupply, initialUnmintedLp, issued, burned, lpMintDecimals, ... } | null
```

`CpmmSecurityRuntimeClaim` is the union of the schema 1 and 2 claims. Schema 2 extends schema 1, so
`lp.facts` has the same type in both: `issued` and `burned` are `string | null` (exact base-10),
as `RaydiumCpmmLpEvidence.ts` computes them.

**Binding to the same bundle.** All of the following must hold, else `REFUSED: LP_BINDING_MISMATCH`:

1. **Manifest**: `bound.manifestSha256` equals `qualification.projection.security.readManifestSha256` and `recordedManifestSha256`. The manifest lists every file digest, so an equal digest means the same verified content.
2. **Integrity**: `v.integrity.status === "VERIFIED"`.
3. **LP component**: `v.recomputation.components.LP_BATCH` has `status === "REPRODUCED"` and `basis === "FULL"`, and `v.recomputation.status` is not `MISMATCH`.
4. **Target and time**: `claim.target` equals `projection.result.target`; `claim.decisionTimeMs === D`; `claim.minimumContextSlot` equals the enumeration cutoff slot (the same floor Q already checks as `SLOT_FLOOR_MISMATCH`).
5. **LP outcome**: `claim.lp.status` and `claim.lp.code` equal `projection.security.scoped.parts.LP.status` and `.code`. `claim.lp.satisfied` equals `parts.LP.ok`, and `parts.LP.basis` is `FULL`. `claim.lp.provenance.contextSlot` equals `projection.security.scoped.contextSlots.lp`.
6. **Scoped result**: `v.scoped` equals `projection.security.scoped` on the fields both carry.

**Exact re-check** (`BigInt`, no floats), else `REFUSED: LP_ARITHMETIC`:

- every string is a canonical non-negative decimal (`/^(0|[1-9]\d*)$/`);
- `issued = poolLpSupply − initialUnmintedLp`, with `initialUnmintedLp = 100`;
- `burned = issued − lpMintSupply`;
- `issued > 0`;
- `100 * burned >= 90 * issued` exactly when `claim.lp.satisfied` is `true`.

**Policy** (revision 9 fix-up), else `REFUSED: LP_BELOW_THRESHOLD`: `100 * burned >= 90 * issued`.
A burn below `90%` refuses even when every source agrees it is below; the verified amounts are still
reported, never handed over. Exactly `90%` passes.

**Handed over**:

- the five strings unchanged;
- `bps = floor(10000 * burned / issued)`;
- `candidate.lpBurnPct` as `bps / 100`, with two decimals and `metricProvenance` `SEALED_LP_BATCH_AT_D`.

No current buy gate reads `lpBurnPct`; it is carried so that strategy and reports use the verified
value, not a public burn estimate. The amounts are report-only (H6).

**Checked offline (2026-12-08, design check, not the HL8 test).** P1 was run once, read-only, on the
sealed capture 05 bundle `data/research/cpmm-security/cpmm-active-window-05-security`:

- `.env` loading, `fetch` and WebSocket were blocked;
- the AW05 inventory digest `3e3538b3…` matched before and after.

Results:

- manifest `ee981000…2d46`, integrity `VERIFIED`;
- recomputation `REPRODUCED`, with `LP_BATCH` `REPRODUCED`/`FULL`;
- `decisionTimeMs` `1796546142667`, `minimumContextSlot` `478116284`;
- `lp.status` `BELOW_THRESHOLD`, `satisfied: false`, LP context slot `478116321`, both equal to `v.scoped`;
- facts: `poolLpSupply` `3209492104328`, `initialUnmintedLp` `100`, `issued` `3209492104228`, `lpMintSupply` `3209492104228`, `burned` `0`.

The `BigInt` re-check reproduced `issued` and `burned`, gave `bps` `0`, and found the rule `false`,
consistent with `satisfied: false` and the §8.38.59 record.

**Path P2 (proposed alternative, needs a reviewed code change; D8).** Add an optional typed field to
`CpmmActiveWindowSecurityCheck`, for example `lpAmounts`. The result verifier would fill it from
`capture.bound.verification.recomputation.recomputed.lp.facts` only when rules 2 and 3 above hold,
and leave it `null` otherwise. That gives the amounts from the same call that produced Q, with no
second read. It would be additive and unsealed, and changes no status, row or flag. Until D8 is
decided, P1 is the rule.

### 3.4 Authorities

**Mint and freeze authorities**: no strategy input. They are prerequisites of `QUALIFIED` (Q row 14) and are recorded in the handoff only.

### 3.5 Market inputs a qualifying V4 bundle still lacks

**What a qualifying bundle supplies.** A `QUALIFIED` V4 bundle supplies:

- the 60-second flow (§3.1);
- the gate 11 inputs (§3.2);
- the LP amounts (§3.3);
- the authorities (§3.4).

**What it lacks.** It supplies none of the market inputs below.

**Where they come from today.** One DexScreener token-pairs read per decision, through
`DexScreenerSingleCandidateMarketParser`, which rejects the `CPMM` label.

**The CPMM parser.** `DexScreenerCpmmCandidateMarketParser` (§8.38.17) exists and is tested
offline. It has no caller outside its tests and is not admitted (D6).

**What the code and the retained evidence show** (read offline on 2026-12-09; nothing changed):

| Id     | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                         | Where                                                                                                                        |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **F1** | `evaluateCandidateDecisionPoints` builds `AdvancedMarketContext` without `maxSingleDisposalUsd`, and no caller outside the tests sets it. `DEV_DISPOSAL_GATE` therefore compares `0` and always passes, on every current path                                                                                                                                                                                                                   | `CandidateFlowProvider.ts:887–901`, `BuyGateTriggerService.ts:347`                                                           |
| **F2** | `momentum1mBps` is `round(momentum5mBps / 5)`: a five-minute change scaled down, not a one-minute change. A missing value becomes `0` (D4)                                                                                                                                                                                                                                                                                                      | `CandidateFlowProvider.ts:892–893`                                                                                           |
| **F3** | A missing `priceChange1hPct` becomes `0`, which passes `ESTABLISHED_MACRO_TREND_GATE` (floor `−15%`). That is the substitution H4 forbids for momentum                                                                                                                                                                                                                                                                                          | `CandidateFlowProvider.ts:899`, `BuyGateTriggerService.ts:439–449`                                                           |
| **F4** | The AMM coordinator fixes liquidity, market cap, five-minute volume and five-minute counts at intake, and reuses them at every later decision. Only the age is recomputed at the decision time. Spot is read again before each decision. The security evidence is checked for expiry at the decision time (`findPaperSecurityEvidenceExpiredAt`); the spot read has no age limit                                                                | `PaperSingleCandidateCoordinator.ts:809–827, 907`; `paper-trading-daemon.ts` (`retrieveAndEvaluatePaperDaemonEntry`)         |
| **F5** | The V4 security bundle's LP batch already runs `adaptRaydiumCpmmPoolState` on the sealed pool account and both vaults, at the batch's one context slot. The adapter computes the effective reserves net of protocol, fund and creator fees, `spotPriceSolApprox`, `swapActivationTimeSec` and `poolStatus`. None of these is exposed: `CpmmLpFacts` carries only the LP amounts                                                                 | `RaydiumCpmmLpEvidence.ts:551–578`, `RaydiumCpmmPoolStateAdapter.ts:465–534`                                                 |
| **F6** | The sealed mint-account response is parsed by `parseSolanaRpcMintAccountResponse`, which reads `supply` and `decimals` when present. The security path uses that response only for the authorities                                                                                                                                                                                                                                              | `SolanaRpcMintAccountParser.ts:145–151`                                                                                      |
| **F7** | Each counted swap event carries exact `tokenAmount` and `solAmount` strings, labelled "audit only". They cover `W` (`60 s`) and nothing more                                                                                                                                                                                                                                                                                                    | `cpmm-paper-flow-policy.ts:74–76`                                                                                            |
| **F8** | **The two retained DexScreener CPMM bodies** of `cpmm-public-counts-01` (SDEX and FLOAT, hashes unchanged) **omit `volume.m5` and `priceChange.m5`**. Both pools had `0` swaps in m5. The CPMM parser refuses a pair without `volume.m5` (`M5_VOLUME_UNAVAILABLE`), and without `priceChange.m5` it leaves momentum `UNAVAILABLE`. Each body also carries `priceNative` (SOL per token) and `priceUsd`, so the same body implies a SOL/USD rate | `.tmp/public-counts-01/bodies/01-dexscreener.json`, `03-dexscreener.json`; `DexScreenerCpmmCandidateMarketParser.ts:310–325` |

**Each missing input:**

| Input                                                 | Used by                                                                                                                                                                                                | Today's source                                                                                             | What a qualifying V4 bundle holds                                                                | Still lacking                                                                                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `liquidityUsd` (in `candidate` and in `baseSpotInfo`) | `MIN_LIQUIDITY_GATE` (`$20,000`); the live-liquidity floor (`$20,000`, `$30,000` or `$50,000`); the established and viral classifications; the denominator of `lmcRatio` and of the dev-disposal share | DexScreener `liquidity.usd`: both sides of the pool, in USD                                                | both effective reserves at the LP batch slot (F5, not exposed)                                   | the USD conversion (D11); the two-sided convention; exposure of the adapter result (D3)                                                                           |
| `marketCapUsd`, `lmcRatio`                            | `DEPTH_BALANCE_GATE` (`15%`–`55%`; `3%` minimum when established); the viral classification (`$150,000`)                                                                                               | DexScreener `marketCap`. The CPMM parser never substitutes FDV                                             | mint supply (F6) times the reserve price (F5): a fully diluted value in SOL                      | a supply basis, since supply × price is FDV, not market cap; USD for `marketCapUsd`. `lmcRatio` is unit-free, so SOL values would serve once the basis is decided |
| `assetAgeSeconds`                                     | `MATURITY_WINDOW_GATE`; the established and viral classifications                                                                                                                                      | DexScreener `pairCreatedAt`, aged to the decision time                                                     | the pool's on-chain `open_time` (`swapActivationTimeSec`) at the LP batch slot (F5, not exposed) | which time defines age (D12). Provider creation time and on-chain activation time can differ                                                                      |
| `volume5mUsd`, `buys5m`, `sells5m`, `buyToSellRatio`  | `FLOW_ABSORPTION_GATE`, `WASH_TRADING_CEILING_GATE`, `SELL_CONGESTION_CEILING_GATE`, `VOLUME_SURGE_GATE`, `MIN_SELLS_GATE`; the viral classification; the maturity extension                           | DexScreener `txns.m5` and `volume.m5`: a provider rolling five minutes. Absent when the pool is quiet (F8) | buys and sells over `W` (`60 s`, on-chain), with exact SOL amounts (F7)                          | a `300 s` window; USD volume                                                                                                                                      |
| `symbol`                                              | the symbol blacklist                                                                                                                                                                                   | DexScreener `baseToken.symbol`                                                                             | none parsed                                                                                      | any source                                                                                                                                                        |
| `spotPriceSol`                                        | arms the retest (its peak price). If it is missing or not positive, the evaluation ends with `NO_ACTIVE_DEX_PAIR`                                                                                      | DexScreener `priceNative`                                                                                  | `spotPriceSolApprox` from the effective reserves at the LP batch slot (F5, not exposed)          | exposure, and D3                                                                                                                                                  |
| `spotPriceUsd`                                        | the retest's USD peak (recorded only)                                                                                                                                                                  | DexScreener `priceUsd`                                                                                     | none                                                                                             | the USD conversion (D11)                                                                                                                                          |
| `momentum5mBps`, which becomes `momentum1mBps`        | gate 9 (at least `−500` bps)                                                                                                                                                                           | DexScreener `priceChange.m5` × `100`, scaled by `1/5` (F2)                                                 | one reserve price at one slot, and the swap prices within `W`                                    | a second, bound price point (D4)                                                                                                                                  |
| `priceChange1hPct`                                    | `ESTABLISHED_MACRO_TREND_GATE`, on the established branch only                                                                                                                                         | DexScreener `priceChange.h1`, with `0` when it is missing (F3)                                             | nothing that spans an hour                                                                       | any source (D9)                                                                                                                                                   |
| `maxSingleDisposalUsd`                                | `DEV_DISPOSAL_GATE`                                                                                                                                                                                    | none, on any path (F1)                                                                                     | the SELL amounts over `W`, without attribution to any wallet                                     | a definition of the developer wallet and the window (D10)                                                                                                         |
| SOL/USD rate                                          | every USD value above                                                                                                                                                                                  | implicit in DexScreener's USD fields                                                                       | none                                                                                             | D11                                                                                                                                                               |

### 3.6 Evidence needed to bind a market input to `D`

**When a market input is usable.** Only when every rule below holds. A failure refuses the whole
handoff with the named code, and nothing is handed over (H4).

**Where the rules come from.** They copy the binding the security components already meet:

- T3 §7.2: complete in the capture ledger by `D`;
- `PAPER_SECURITY_CONTEXT_POLICY.maxEvidenceAgeMs`: `15,000 ms`;
- the LP batch's context-slot floor.

They are proposed, not adopted. D2 decides whether any market source is used at all.

| Id      | Rule                                                                                                                                                                                                                                                                                                                                                                                              | Refusal                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **MB1** | **Source.** Each input has one named source: either a provider read (a DexScreener token-pairs response, parsed by the CPMM parser), or an account read inside the sealed security bundle. Two sources are never mixed for one input, and neither is a fallback for the other                                                                                                                     | `MARKET_SOURCE_UNDECIDED`                                              |
| **MB2** | **Pool identity.** For a provider read: the pair address equals `P` and the base mint equals `M`; the quote is WSOL; chain `solana`, dex `raydium`, label `CPMM`; exactly one matching pair. These are the CPMM parser's existing checks. For an account read: the pool account is `P`, the vaults are the pool's recorded vaults, and the mint account is `M`                                    | `MARKET_IDENTITY_MISMATCH`                                             |
| **MB3** | **Retrieval time.** Dispatched at or before `D`; complete in the capture ledger at `D`; and `D − dispatchedAtMs <= 15,000 ms`. A read that completes after `D` is never used, even if it was dispatched before `D`                                                                                                                                                                                | `MARKET_FUTURE_DATED`, `MARKET_COMPLETED_AFTER_D`, `MARKET_STALE_AT_D` |
| **MB4** | **Slot.** For account reads: every account used together comes from one response at one context slot, at or above the cutoff slot (as the LP batch does). A provider read has no slot, and its rolling windows end at an unknown provider time. Its record carries `PROVIDER_WINDOW_END_UNKNOWN`, and the retrieval time is its only bound                                                        | `MARKET_SLOT_MISMATCH`                                                 |
| **MB5** | **Retained evidence.** The request (the URL or the JSON-RPC body), its ledger entry (dispatch, completion at or after dispatch, an HTTP status in `200`–`299`, `bodyComplete`) and the complete response body are retained, with the body's SHA-256 in a sealed manifest. That is either the V4 manifest (D2 (a)), or a separately sealed manifest that the handoff references by digest (D2 (b)) | `MARKET_EVIDENCE_MISSING`                                              |
| **MB6** | **Offline recomputation.** At `--verify`, each value is recomputed from the retained body by an accepted parser: the CPMM parser, the pool-state adapter or the mint parser. Never from a sealed claim, CLI text or a runtime record (H1)                                                                                                                                                         | `MARKET_NOT_RECOMPUTED`                                                |
| **MB7** | **Units and labels.** Every value carries its unit (USD, SOL or `SWAP_EVENTS`), its window (provider `m5` or `h1`, or on-chain `W`) and a label: `OBSERVED` or `DERIVED`, the candidate schema's `metricProvenance` values. Approximate numbers keep their `Approx` label, and a derived value names its inputs                                                                                   | `MARKET_UNIT_UNLABELLED`                                               |
| **MB8** | **Presence.** A field the gates need refuses if it is absent, `null`, not finite or out of range. Nothing is substituted: no `0` and no default, including for momentum (D4), the one-hour change (D9) and dev disposal (D10)                                                                                                                                                                     | `MISSING_<FIELD>`                                                      |

**What each kind of source could supply.** These are D2's options. None is adopted.

| Input                         | Provider read bound to `D` (D2 (a) or (b))                    | From the same security bundle (no new request)                 |
| ----------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| liquidity                     | `liquidity.usd`                                               | both effective reserves, in SOL at the reserve price (D3, D11) |
| market cap, `lmcRatio`        | `marketCap`                                                   | FDV in SOL, from supply × reserve price (needs a supply basis) |
| age                           | `pairCreatedAt`                                               | `open_time` (D12)                                              |
| five-minute volume and counts | `volume.m5`, `txns.m5` (absent when quiet, F8)                | none: `W` is `60 s`                                            |
| symbol                        | `baseToken.symbol`                                            | none                                                           |
| spot price                    | `priceNative`, `priceUsd`                                     | `spotPriceSolApprox` (D3)                                      |
| momentum, one-hour change     | `priceChange.m5`, `priceChange.h1` (absent when quiet, F8)    | none                                                           |
| SOL/USD                       | implied by `priceUsd / priceNative`, from the same body (D11) | none                                                           |
| dev disposal                  | none                                                          | none                                                           |

**Costs of each option:**

- **D2 (a): one public GET inside the V4 run.** It is dispatched within `15 s` before `D` and sealed in the V4 manifest. It changes the V4 profile and budget, and it needs the CPMM parser admitted for exactly the bundle's pool (D6).
- **D2 (b): a separately sealed read.** It must also be dispatched within `15 s` before a `D` that only the V4 run fixes. So it needs the same coordination as (a), plus a second manifest.
- **The bundle-only column.** It needs no request. It does need two things:
  - the adapter result exposed on the verified LP path, like P2;
  - D3, D11 and D12 decided.

  Even then it cannot supply the five-minute counts, the one-hour change or the symbol.

### 3.7 What the default buy gates would do with a band pool (a finding; no change proposed)

Suppose every market input were bound. The default thresholds (`BUY_GATE_DEFAULTS`, unchanged,
T3-3) would still reject the pools the CPMM search is built to find.

**Two different limits.** Revision 3 conflated them; they are not the same measure:

| Limit                                                                                        | What it counts                                                                                             | Where it applies                                                                                                                                          |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The public screen's over-budget line**: `8` swaps per `300 s`                              | indexer-attributed buys plus sells, from public counts (the higher of two sources), on any of m5, h1 or h6 | the triage of `lp-refresh-01` to `-03` and the `cpmm-public-counts-01` check. A pool above it is `NOT_A_FIT` before any V4 packet is proposed             |
| **V4's retrieval ceiling**: `22` transaction retrievals across the whole `300 s` observation | every pool transaction the capture must retrieve: swaps, failed transactions and other records             | the V4 capture (V4 limits `ac8d7f1f…1ae4`: `SOLANA_RPC` `32` attempts, of which `10` are reserved, including `2` for security, and `22` are transactions) |

**`MIN_SELLS_GATE`** needs `sells5m >= 15`. Against each limit:

- **The public screen:** `15` sells in five minutes is above the `8`-swap line on its own. A pool that passes the screen fails this gate, and a pool that passes this gate fails the screen.
- **V4:** the comparison rests on two assumptions, neither measured:
  - **A1, time window.** The gates read the provider's five-minute counts. That window ends at an unknown provider time (MB4) and is not the V4 capture's `300 s` observation. The comparison assumes the same rate in both.
  - **A2, swap to transaction.** About one retrieved transaction per counted swap. Failed transactions and other pool records add retrievals that no swap count includes. A transaction that holds several counted swaps would need fewer. No comparable-coverage pair exists, so no ratio is claimed either way (assessment §8.38.72).

  Under A1 and A2:
  - `15` sells alone would use `15` of the `22` retrievals. That leaves `7` for every buy, failed transaction and other record.
  - `FLOW_ABSORPTION_GATE`, in the same five-minute counts, needs buys of at least `1.5×` sells by default, or `1.15×` at its most relaxed (`volume5mUsd >= $35,000`). So a pool passing both gates has at least `15 + 18 = 33` swaps, and at least `38` at the default ratio. Both are above the `22` retrievals.

**`VOLUME_SURGE_GATE`** needs `volume5mUsd >= $2,500`. A pool at the public screen's `8`-swap line
would need an average of at least `$312.50` per swap.

**`MATURITY_WINDOW_GATE`.** It passes only these ages:

- `300`–`900 s` by default;
- up to `2,700 s` with high liquidity and volume;
- any age for established or viral runners, but those classifications require at most `7,200 s`.

So any pool older than `7,200 s` fails it. The two pools read in `cpmm-public-counts-01` were far
older. By DexScreener `pairCreatedAt` at the read:

- SDEX: `23.7` days (`2,048,654 s`);
- FLOAT: `41.1` days (`3,554,471 s`).

**`DEPTH_BALANCE_GATE`.** In the same bodies, SDEX's liquidity-to-market-cap ratio was `1.1%`,
below `15%`, and below even the established minimum of `3%`. FLOAT's was `15.65%`.

**What follows.** Today a real bundle is refused before any gate runs, because no developer-disposal
evidence exists (D10, `REFUSED: MISSING_MAX_SINGLE_DISPOSAL`). Had those reads been bound to a
decision with every input present, both pools would be `BUY_GATE_REJECTED`, and the first failing
gate would be `MATURITY_WINDOW_GATE`. This changes nothing in the handoff,
which stays report-only (H6), or in any rule. It is recorded so that the review of D5 and D13
knows a gate pass is not expected from this search.

### 3.8 Refusal order and the handoff report (revision 6; proposed; nothing adopted)

**Why.** Some matrix rows name two codes without saying which one a bundle with both problems reports:

- HR4: `MANIFEST_VERSION_UNSUPPORTED` / `SECURITY_ABSENT`;
- HQ9: `IDENTITY_MISMATCH` / `GATE11_BINDING_MISMATCH`;
- HM7: `MARKET_EVIDENCE_MISSING` / `MARKET_NOT_RECOMPUTED`.

H6 promises a report, but its contents appear only piecemeal (HQ1, HM10, D10, D13). Without a fixed
order, two implementations could report different reasons for the same bundle, and HQ17
(determinism) could not hold.

**The order.** A handoff checks seven stages in this order:

- Within a stage, every check runs, and every failure is listed in the order shown.
- If a stage refuses, the later stages are not run. Each is reported `NOT_CHECKED` (D14), because its inputs come from a bundle whose evidence, status or identity has already failed.
- The first failure listed is `refusal.primary`.
- A handoff is `ACCEPTED` only when all seven stages pass.

| Stage                    | Checks                                                                                                                                                                                                                                                 | Codes, in order                                                                                                                                                                                                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 Evidence**          | manifest version `4`, established from the digest-bound manifest; the security bundle present; the result and security evidence present, intact and bound, and the security role `VERIFIED` (revision 9: §3.8.1); paper or backtest context only       | `MANIFEST_VERSION_UNSUPPORTED`, `SECURITY_ABSENT`, `EVIDENCE_INTEGRITY_FAILED`, `EVIDENCE_MISSING`, `EVIDENCE_BINDING_MISMATCH`, `SECURITY_CHECK_FAILED`, `EVIDENCE_NOT_VERIFIED`, `PAPER_ONLY`                                                                                                                                               |
| **S2 Qualification**     | Q status `QUALIFIED` with no reasons, and the result verifier's own status `VERIFIED` (a credential-free verification gives `NOT_EVALUABLE` and stops here, H1); `gate11Inputs` only with `QUALIFIED`; every flag `false`; provenance labels unchanged | `QUALIFICATION_STATUS`, `CONTRADICTED_GATE11_INPUTS`, `CONTRADICTED_FLAGS`, `PROVENANCE_MISMATCH`                                                                                                                                                                                                                                             |
| **S3 Identity and time** | target equals the candidate's pool and mint; `gate11Inputs` bound to `M` and `D`; cutoff age at most `15,000 ms`; conversion at `D`                                                                                                                    | `IDENTITY_MISMATCH`, `GATE11_BINDING_MISMATCH`, `STALE_AT_D`, `NOT_AS_OF_D`                                                                                                                                                                                                                                                                   |
| **S4 Flow**              | §2 flow fields present and exact; the window `60 s` at `D`; an eligible outcome; not an empty eligible window; ratio consistent                                                                                                                        | `MISSING_<FIELD>` (in §2 field order), `FLOW_WINDOW_MISMATCH`, `CONTRADICTED_FLOW_OUTCOME`, `CONTRADICTED_EMPTY_WINDOW`, `FLOW_RATIO_MISMATCH`                                                                                                                                                                                                |
| **S5 Security values**   | §2 and §3.2 security fields present, typed and in range                                                                                                                                                                                                | `MISSING_<FIELD>` (in §2 field order), `UNIT_OUT_OF_RANGE`                                                                                                                                                                                                                                                                                    |
| **S6 LP**                | the §3.3 binding, the exact re-check, then the `90%` policy                                                                                                                                                                                            | `LP_BINDING_MISMATCH`, `LP_ARITHMETIC`, `LP_BELOW_THRESHOLD`                                                                                                                                                                                                                                                                                  |
| **S7 Market inputs**     | MB1–MB8 in their order, then presence of every input the gates need (§3.5 order)                                                                                                                                                                       | `MARKET_SOURCE_UNDECIDED`, `MARKET_IDENTITY_MISMATCH`, `MARKET_FUTURE_DATED`, `MARKET_COMPLETED_AFTER_D`, `MARKET_STALE_AT_D`, `MARKET_SLOT_MISMATCH`, `MARKET_EVIDENCE_MISSING`, `MARKET_NOT_RECOMPUTED`, `MARKET_UNIT_UNLABELLED`, then `MISSING_<FIELD>`, including `MISSING_PRICE_CHANGE_1H` (D9) and `MISSING_MAX_SINGLE_DISPOSAL` (D10) |

**What this means today.** Until D2 is decided, a real bundle that reaches S7 refuses there with
primary `MARKET_SOURCE_UNDECIDED`. `MISSING_MAX_SINGLE_DISPOSAL` is still listed in
`refusal.all`, so D10's refusal stays visible. A bundle that refuses earlier never reaches S7, and
its report says so.

**The report** (proposed `CPMM_PAPER_EVIDENCE_HANDOFF_REPORT`, version 1). One report is written per
bundle, whether the handoff is accepted or refused.

| Section         | Fields                                                                                                                                                                                                                                                                                                                                                                                                                          | Rule                                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Binding         | `runId`, result and security manifest SHA-256, `target`, `D`                                                                                                                                                                                                                                                                                                                                                                    | copied from the bundle. Labelled `verified: true` only when S1 passed                                                                                                                                                                                                              |
| Outcome         | `handoff` (`ACCEPTED` or `REFUSED`); `refusal.primary`; `refusal.all` (ordered); `stages` (S1–S7, each `PASSED`, `REFUSED` or `NOT_CHECKED`)                                                                                                                                                                                                                                                                                    | as the order above                                                                                                                                                                                                                                                                 |
| Strategy inputs | the §3 mapping (`CandidateFlowResult`, `rugMetrics`, the market context)                                                                                                                                                                                                                                                                                                                                                        | only when `ACCEPTED`. Absent when `REFUSED`, never null-filled (H4)                                                                                                                                                                                                                |
| Diagnostics     | one entry per buy gate, gate 0 (the symbol blacklist) first: `WOULD_PASS`, `WOULD_FAIL` (with the first failing requirement), `NOT_EVALUABLE` (with a reason) or, for the macro-trend gate only, `NOT_APPLICABLE`; a summary (`BUY_GATE_REJECTED`, `BUY_GATE_WOULD_PASS` or `NOT_EVALUABLE`, and the first failing gate when every gate before it would pass); §3.7's comparison with V4's `22` retrievals, marked not measured | computed only from values whose own checks passed, in a stage that ran (D15). A value that failed a check, was missing, or sits in a `NOT_CHECKED` stage makes every gate that reads it `NOT_EVALUABLE`. Report-only: never an input, never a gate outcome, never a pass (H6, D10) |
| Assumptions     | A1 and A2 (§3.7), verbatim                                                                                                                                                                                                                                                                                                                                                                                                      | present whenever the report compares counts with V4's `22` retrievals (D13). Never presented as measured                                                                                                                                                                           |
| Flags           | `strategyGateAdmitted: false`, `isPaperQualified: false` (D1), `orderPlaced: false`, `walletChanged: false`                                                                                                                                                                                                                                                                                                                     | literal                                                                                                                                                                                                                                                                            |
| Limitations     | the §2 "Carried" row                                                                                                                                                                                                                                                                                                                                                                                                            | verbatim                                                                                                                                                                                                                                                                           |

**`NOT_EVALUABLE` reasons:**

- `INPUT_MISSING:<field>`, for example `INPUT_MISSING:maxSingleDisposalUsd`;
- `INPUT_REFUSED:<code>`, when the input failed its stage;
- `STAGE_NOT_CHECKED:<stage>`, when the input's stage was not run;
- `GATE_0_WOULD_FAIL` or `GATE_0_NOT_EVALUABLE` (slice F), for gates 1–12 when gate 0 (the symbol
  blacklist) would fail or cannot be evaluated: the strategy computes no gate after gate 0.

**`NOT_APPLICABLE`** (slice F) is given only to the macro-trend gate, and only when every input of the
established branch (liquidity, age, market cap, five-minute volume, ratio and holders) passed its own
check and the branch is inactive. A branch input that did not pass makes the gate `NOT_EVALUABLE`,
and so does a missing one-hour change on the branch; neither is ever a pass.

**Determinism.** The report has no wall-clock field. Every time in it is `D`-based or on-chain
(H2), so two runs over one bundle with one code version are byte-identical (HQ17).

#### 3.8.1 Codes and triggers (revision 9)

Each stage's codes come from one frozen, ordered list in the implementation, and a test checks that
list against this table. A code is listed at most once in a stage. Every check in a refusing stage
runs (D14). "Missing" means absent, `null`, of the wrong type or not finite; nothing is substituted
(H4).

**S1 facts.** S1 uses only facts that exist without credentials:

| Fact                                | Source                                                                                                                                                                                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The established manifest            | The handoff reads `result-manifest.json` itself. Its SHA-256 must equal the verifier's `manifestSha256`; only then are `kind`, `version`, `runId` and the `security` role parsed. The version is established only when all of that holds |
| The result's status and codes       | `verifyCpmmActiveWindowResultWithSecurity`. Its source checks (presence, digests, integrity, linkage) and the security role check run without credentials                                                                                |
| The security role                   | the security check (`status`, `findings`) and the Q projection's `security` (`role`, `integrity`, `recordedManifestSha256`, `readManifestSha256`)                                                                                        |
| The version the verifier recognised | `projection.result.manifestVersion`, for versions `3`–`5`                                                                                                                                                                                |

**S1 codes:**

| Code                           | Fires when                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MANIFEST_VERSION_UNSUPPORTED` | the version is established and is not `4`. An unestablished version never gives this code                                                                                                                                                                                                                                                                                                                   |
| `SECURITY_ABSENT`              | the established manifest records no security role (versions `1`–`2`) or records it `ABSENT`, or the security check reports `ABSENT`                                                                                                                                                                                                                                                                         |
| `EVIDENCE_INTEGRITY_FAILED`    | the manifest is unreadable, does not hash to the verifier's digest, or does not parse with its kind and an integer version; the result status is `INTEGRITY_FAILED`; any `ROLE_INTEGRITY_FAILED:*`, `SOURCE_INTEGRITY_FAILED:*` or `SOURCE_DIGEST_MISMATCH:*` code; the security role is `INVALID` or its bundle's integrity `FAILED`; the established version differs from the one the verifier recognised |
| `EVIDENCE_MISSING`             | any `SOURCE_MISSING:<role>` code (`SOURCE_MISSING:SECURITY` included), or the security check reports `SOURCE_MISSING`                                                                                                                                                                                                                                                                                       |
| `EVIDENCE_BINDING_MISMATCH`    | any `SOURCE_BINDING_MISMATCH:*`, `SOURCE_LINKAGE_MISMATCH`, `SOURCE_WINDOW_SEMANTICS_MISMATCH`, `SOURCE_ROLE_UNEXPECTED:*`, `ROLE_ABSENCE_CONTRADICTED:*`, `ROLE_TABLE_INCONSISTENT` or `HISTORY_EVIDENCE_IN_V4_BUNDLE` code, or a security digest recorded in the result that differs from the one read                                                                                                    |
| `SECURITY_CHECK_FAILED`        | the security role check reports `FAILED`, whatever its findings; or the established V4 manifest records the security role and the check is missing or reports anything but `VERIFIED` (`ABSENT` and `SOURCE_MISSING` have their own codes above)                                                                                                                                                            |
| `EVIDENCE_NOT_VERIFIED`        | fail-closed: the status is `SOURCE_FAILED`, or a `SOURCE_*` or `ROLE_*` code is present (for example `ROLE_REPLAY_MISMATCH:*`), and none of the four codes above fired; or the status is `SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION` or one the handoff does not recognise                                                                                                                                  |
| `PAPER_ONLY`                   | the execution context is not `PAPER_SIMULATION` or `BACKTEST`                                                                                                                                                                                                                                                                                                                                               |

The statuses `VERIFIED`, `ANALYSIS_UNAVAILABLE`, `DECISION_STATE_INCONSISTENT`,
`CLAIMS_INCONSISTENT` and `RECOMPUTATION_MISMATCH` raise no S1 code by themselves: Q judges them at
S2. `binding.verified` is `true` only when S1 passed.

**The cases kept apart** (AW05 is V4, `DECIDED_REFUSED`; the independent reviewer reproduced the
verifier results of the second and third rows):

| Bundle                                                            | Verifier result                                                                                                                             | S1                                                                              | S2                     | S3–S7         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------- | ------------- |
| AW05, complete, without credentials                               | `ANALYSIS_UNAVAILABLE`, `[ANALYSIS_CREDENTIALS_NOT_SUPPLIED]`                                                                               | `PASSED`                                                                        | `QUALIFICATION_STATUS` | `NOT_CHECKED` |
| AW05 without its enumeration directory                            | `SOURCE_FAILED`, `SOURCE_MISSING:ENUMERATION`, security `FAILED`                                                                            | `[EVIDENCE_MISSING, SECURITY_CHECK_FAILED]`                                     | `NOT_CHECKED`          | `NOT_CHECKED` |
| AW05 with a different enumeration bundle (runs 01, 03 or 04)      | `SOURCE_FAILED`, `ROLE_INTEGRITY_FAILED:ENUMERATION`, `SOURCE_BINDING_MISMATCH:ENUMERATION`, `SOURCE_LINKAGE_MISMATCH`; security `VERIFIED` | `[EVIDENCE_INTEGRITY_FAILED, EVIDENCE_BINDING_MISMATCH]` (corrected in slice H) | `NOT_CHECKED`          | `NOT_CHECKED` |
| AW05 with its enumeration directory named but absent              | `SOURCE_FAILED`, `ROLE_INTEGRITY_FAILED:ENUMERATION`, `SOURCE_LINKAGE_MISMATCH`, `SOURCE_MISSING:ENUMERATION`; security `VERIFIED`          | `[EVIDENCE_INTEGRITY_FAILED, EVIDENCE_MISSING, EVIDENCE_BINDING_MISMATCH]`      | `NOT_CHECKED`          | `NOT_CHECKED` |
| A manifest that is unreadable, or does not hash to the verifier's | `INTEGRITY_FAILED`                                                                                                                          | `[EVIDENCE_INTEGRITY_FAILED]`, no version code                                  | `NOT_CHECKED`          | `NOT_CHECKED` |

**Corrected in slice H (2026-12-11), for review.** Run on the retained bundles, the verifier
reports `ROLE_INTEGRITY_FAILED:ENUMERATION` and `SOURCE_LINKAGE_MISMATCH` beside
`SOURCE_BINDING_MISMATCH:ENUMERATION` for each other run's enumeration, so by the S1 code table above
`EVIDENCE_INTEGRITY_FAILED` comes first. The row read "`EVIDENCE_BINDING_MISMATCH` first" before;
the S1 rule is unchanged. "Without its enumeration directory" is the role not supplied at all, and
reproduces as written. A directory named but absent is a third case, also kept apart.

**S2 Qualification:**

| Code                         | Fires when                                                                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUALIFICATION_STATUS`       | Q is absent, its status is not `QUALIFIED`, or its reasons are not empty; or Q is `QUALIFIED` but the result verifier's own status is not `VERIFIED`                                                           |
| `CONTRADICTED_GATE11_INPUTS` | `gate11Inputs` is present without `QUALIFIED`, or absent with it                                                                                                                                               |
| `CONTRADICTED_FLAGS`         | any Q flag, any paper-flow non-certification, or `gate11Inputs.thresholdsApplied` or `strategyGateAdmitted` is not literal `false`, or a Q flag is missing                                                     |
| `PROVENANCE_MISMATCH`        | Q's `provenance` is not exactly `VERIFIED_AFTER_CAPTURE`, `NOT_AVAILABLE`, `false`; or `gate11Inputs`' `source`, `bundlerProvenance`, `bundlerMetric` or `requireVerifiedHolders` differs from its fixed label |

**S3 Identity and time:**

| Code                      | Fires when                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `IDENTITY_MISMATCH`       | the target is missing; the security plan's target differs from it; the candidate's pool or mint differs from it          |
| `GATE11_BINDING_MISMATCH` | `gate11Inputs.candidateMint` is not `M`, or `gate11Inputs.decisionTimeMs` is not `D`                                     |
| `STALE_AT_D`              | the cutoff is missing, or `D − cutoff.retrievedAtMs` is outside `[0, 15,000]`                                            |
| `NOT_AS_OF_D`             | `D` is missing; the conversion time is not `D`; the security plan's or the recomputed section's decision time is not `D` |

**S4 Flow.** `MISSING_<FIELD>` in §2 order: `MISSING_WINDOW_START`, `MISSING_WINDOW_END`,
`MISSING_EPOCH`, `MISSING_BUYS`, `MISSING_SELLS`, `MISSING_FLOW_RATIO`, `MISSING_UNIT`,
`MISSING_OUTCOME`, `MISSING_PAPER_ONLY_FLOW_ELIGIBLE`, `MISSING_PAPER_FLOW_ELIGIBLE_AS_OF_DECISION`,
`MISSING_QUALIFICATION_REASON`, `MISSING_PROVIDER_ASSUMPTIONS`, `MISSING_UNCERTAINTIES`. Then:

| Code                        | Fires when                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLOW_WINDOW_MISMATCH`      | `window.endMs − window.startMs` is not `60,000`, or the paper flow's decision time is not `D`                                                                             |
| `CONTRADICTED_FLOW_OUTCOME` | the outcome is not `DECIDED_PAPER_FLOW_ELIGIBLE`, the flow status is not `PAPER_FLOW_ELIGIBLE`, either eligibility marker is not `true`, or the unit is not `SWAP_EVENTS` |
| `CONTRADICTED_EMPTY_WINDOW` | an eligible window with `buys + sells = 0`                                                                                                                                |
| `FLOW_RATIO_MISMATCH`       | `flowRatio` is not `cpmmPaperFlowRatio(buys, sells)`                                                                                                                      |

**S5 Security values.** `MISSING_<FIELD>` in §2 order: `MISSING_MINT_AUTHORITY_DISABLED`,
`MISSING_FREEZE_AUTHORITY_DISABLED`, `MISSING_SPL_TOKEN_PROGRAM` (each when the scoped part is absent
or does not pass on a `FULL` basis), then `MISSING_RUG_SCORE`, `MISSING_HAS_DANGER_RISK`,
`MISSING_TOP10_HOLDER_PCT`, `MISSING_HOLDERS_COUNT` (also when not an integer) and
`MISSING_BUNDLER_PCT`. Then `UNIT_OUT_OF_RANGE`: `rugScore` or `holdersCount` below `0`, or
`top10HolderPct` or `bundlerPct` outside `[0, 1]`. A percentage such as `22` is refused, never
rescaled.

**S6 LP.** `LP_BINDING_MISMATCH`: the P1 read is absent, or any §3.3 binding rule fails, or the
recomputed claim or its LP facts are absent. `LP_ARITHMETIC`: any §3.3 re-check fails.
`LP_BELOW_THRESHOLD`: the re-check holds and `100 * burned < 90 * issued`, whatever the sources
agree on; the amounts are reported.

**S7 Market inputs.** MB1–MB7, then `MISSING_<FIELD>` in §3.5 order:

| Field                  | Code                          | Unit            | Window              |
| ---------------------- | ----------------------------- | --------------- | ------------------- |
| `liquidityUsd`         | `MISSING_LIQUIDITY`           | `USD`           | `AT_READ`           |
| `marketCapUsd`         | `MISSING_MARKET_CAP`          | `USD`           | `AT_READ`           |
| `lmcRatio`             | `MISSING_LMC_RATIO`           | `RATIO`         | `AT_READ`           |
| `assetAgeSeconds`      | `MISSING_ASSET_AGE`           | `SECONDS`       | `AT_D`              |
| `volume5mUsd`          | `MISSING_VOLUME5M`            | `USD`           | `m5`                |
| `buys5m`               | `MISSING_BUYS5M`              | `TXNS`          | `m5`                |
| `sells5m`              | `MISSING_SELLS5M`             | `TXNS`          | `m5`                |
| `buyToSellRatio`       | `MISSING_BUY_TO_SELL_RATIO`   | `RATIO`         | `m5`                |
| `symbol`               | `MISSING_SYMBOL`              | `TEXT`          | `NONE`              |
| `momentum5mBps`        | `MISSING_MOMENTUM5M`          | `BPS`           | `m5`                |
| `priceChange1hPct`     | `MISSING_PRICE_CHANGE_1H`     | `PERCENT`       | `h1`                |
| `maxSingleDisposalUsd` | `MISSING_MAX_SINGLE_DISPOSAL` | `USD`           | `CUTOFF_MINUS_180S` |
| `spotPriceSol`         | none (not a gate input)       | `SOL_PER_TOKEN` | `AT_READ`           |
| `spotPriceUsd`         | none (not a gate input)       | `USD_PER_TOKEN` | `AT_READ`           |

- **Presence and range (MB8).** Counts and the age must be non-negative integers, the market cap
  above `0`, other numbers finite and not negative (momentum and the one-hour change may be
  negative), and the symbol a non-empty string. `spotPriceSol`, `spotPriceUsd` and the SOL/USD rate
  are not in the list: they feed only the retest (D7) and USD conversion (D11).
- **The one-hour change (D9).** `MISSING_PRICE_CHANGE_1H` is listed unless the established branch
  is shown not to apply. That needs every input of the branch (`liquidityUsd`, `assetAgeSeconds`,
  `marketCapUsd`, `volume5mUsd`, `buyToSellRatio`, and `holdersCount` from S5) to have passed its own
  check, and the branch predicate to be false. Otherwise the code is listed.
- **MB1, `MARKET_SOURCE_UNDECIDED`:** the handoff's evidence is a real bundle (D2 undecided: no
  market source is admitted for one); a value's source is not exactly one provider read, one account
  read, or, for synthetic evidence only (D2 (c)), a `SYNTHETIC` value; or provider and account
  reads are combined in one handoff (D2 and D3 undecided, HM8).
- **MB2, `MARKET_IDENTITY_MISMATCH`:** the CPMM parser refuses a provider read for an identity
  reason (`POOL_NOT_FOUND`, `AMBIGUOUS_POOL`, `CHAIN_NOT_SOLANA`, `DEX_NOT_RAYDIUM`,
  `DEX_LABEL_NOT_CPMM`, `UNSUPPORTED_RAYDIUM_POOL_TYPE`, `UNSUPPORTED_ORIENTATION`,
  `BASE_MINT_MISMATCH`, `QUOTE_NOT_WSOL`, `POOL_STATE_BINDING_MISMATCH`), always against `P` and `M`;
  or an account read's pool or mint account is not `P` or `M`.
- **MB3:** `MARKET_FUTURE_DATED` when dispatched after `D`; `MARKET_COMPLETED_AFTER_D` when not
  complete in the capture ledger at `D`, or completed after it; `MARKET_STALE_AT_D` when
  `D − dispatchedAtMs > 15,000`.
- **MB4, `MARKET_SLOT_MISMATCH`:** an account read's accounts at more than one context slot, account
  reads at different slots, or a slot below the cutoff slot. A provider read is recorded as
  `PROVIDER_WINDOW_END_UNKNOWN`.
- **MB5, `MARKET_EVIDENCE_MISSING`:** a value names a read that was not supplied, or a read lacks its
  request, its ledger entry (dispatch, completion, HTTP status, `bodyComplete: true`), its complete
  body or the body's sealed SHA-256; or its HTTP status is outside `200`–`299`, or its completion
  precedes its dispatch. No value from such a read is admitted.
- **MB6, `MARKET_NOT_RECOMPUTED`:** the body does not hash to its sealed digest; the parser refuses
  for a reason that is neither identity nor an unavailable field; a supplied value differs from the
  one recomputed from its source (`DERIVED` values from their named inputs: `lmcRatio` as liquidity
  over market cap, `assetAgeSeconds` as `floor((D − pairCreatedAt) / 1,000)`, `buyToSellRatio` as
  `buys5m / sells5m`, or `buys5m` when `sells5m` is `0`); or the value comes from an account read,
  which the first pass cannot recompute (F5 is not exposed).
- **MB7, `MARKET_UNIT_UNLABELLED`:** a value without the unit and window above, without the label
  `OBSERVED` or `DERIVED` (for a read) or `SYNTHETIC` (for a synthetic value), or a `DERIVED` value
  without its named inputs.
- **A read the parser refuses** is reported once: identity reasons by MB2, an unavailable field by
  that field's `MISSING_<FIELD>`, anything else by MB6. The parser stops at its first unavailable
  field (symbol, prices, liquidity, market cap, creation time, `m5` counts, `m5` volume), so a body
  missing several lists only the first. No value from a refused read is used, and the values it
  sourced are not listed again.
- **Report fields at S7** (§3.9.2, accepted as report-only): `reportedSymbol` and
  `indicativeSolUsd`, from a supplied RugCheck report whose `mint` is `M`. They never fill the
  `symbol` input or convert a USD input. When S7 does not run they are `NOT_CHECKED`.

### 3.9 Sealed market fields, the disposal measure and extended-window coverage (revision 8; report-only rules accepted 2026-12-09; V5 open)

**Status:**

- **Accepted (2026-12-09)** as report-only source and measurement rules: §3.9.1–§3.9.5.
- **Still proposals:** the strategy-input sources (D3, D20, D21), which keep refusing.
- **V5 retrieval rules** (§3.9.4 "Retrieval", §3.9.6, D22): the [V5 contract](cpmm-v5-history-retrieval-step8-contract.md) revises their timing. Its design was accepted at revision 5 (2026-12-09). Adopting V5 for capture stays open.
- Nothing here is implemented or authorized, and no request is made.
- Every default in §4 stands until its decision is made. Until then the field is not derived, and a real bundle that reaches S7 refuses there as today: primary `MARKET_SOURCE_UNDECIDED`, with `MISSING_MAX_SINGLE_DISPOSAL` listed (D10).
- The handoff stays report-only (H6), and no threshold changes.
- The evidence behind each choice is in the [evidence-source review](cpmm-step8-evidence-source-review.md).

**Two kinds of output:**

- **Strategy inputs** are the existing §3.5 fields the gates read. Revision 8 proposes a source for four of them: `spotPriceSol`, `symbol`, `buys5m` and `sells5m` (and so `buyToSellRatio`). Each stays undecided until its decision.
- **Report fields** are new, each with its own name, unit and label. They are measurements written in the §3.8 report, at S7. When S7 does not run, each is `NOT_CHECKED` (D14). They never fill a strategy input and never count as a gate pass.

**Inputs that stay unavailable** (not derived; `MISSING_<FIELD>` at S7 as today):

| Input                                                 | Why                                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `liquidityUsd`                                        | USD (D11). Its SOL counterpart is the report field `effectiveDepthSol`                   |
| `marketCapUsd`, `lmcRatio`                            | the market-cap basis is undecided (D19). FDV is recorded as `fdvSol`                     |
| `assetAgeSeconds`                                     | the creation age is undecided (D12). The activation age is recorded as `activationAgeMs` |
| `spotPriceUsd`, `volume5mUsd`, `maxSingleDisposalUsd` | USD (D11)                                                                                |
| `momentum5mBps`, `priceChange1hPct`                   | §3.9.5 (D4, D9)                                                                          |

The indicative SOL/USD rate (§3.9.2) never fills or converts any of them.

#### 3.9.1 From the sealed LP batch and mint account

| Field                | Kind                                                          | Computation                                                                                                 | Unit and label                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approxSpotPriceSol` | report field. Also the proposed source of `spotPriceSol` (D3) | the adapter's `spotPriceSolApprox`: effective WSOL over effective token, at the LP batch's one context slot | SOL per token; `DERIVED`, `APPROX`. A marginal price from reserves, not an execution price                                                                          |
| `effectiveDepthSol`  | report field                                                  | `2 ×` the effective WSOL reserve (vault minus accrued protocol, fund and creator fees), exact               | lamports (exact string); `DERIVED`; convention `TWO_SIDED_EFFECTIVE_AT_RESERVE_PRICE` (D18)                                                                         |
| `fdvSol`             | report field                                                  | `floor(supply × effective WSOL ÷ effective token)`, in exact integers                                       | lamports; `DERIVED`, `FLOOR`; basis `FULLY_DILUTED` (D19). **Two slots, labelled:** supply at the mint account's slot, price at the LP batch's                      |
| `activationAgeMs`    | report field                                                  | `D − open_time × 1,000`                                                                                     | ms; `DERIVED`. **Mixed basis, labelled:** `D` is host time and `open_time` is on-chain. `open_time` is the pool's swap-activation time, not its creation time (D12) |

**Binding.** Both reads already meet MB3 and MB4 as the security bundle binds them:

- dispatched within `15 s` before `D` and complete by `D`;
- each at one context slot at or above the cutoff slot.

**The one exception is `fdvSol`,** which combines two responses (AW05: LP batch slot `478,116,321`,
mint slot `478,116,332`). MB4's one-slot rule is written for gate inputs, and `fdvSol` is not one, so
it is labelled two-slot instead of refused. With the mint authority `null`, the supply cannot rise
between the slots.

**Exposure.** The verified security path computes the adapter result but does not expose it (F5).
These fields need either the P2-like exposure or P1's second bound read (§3.3, D8). They are
recomputed from the sealed bytes at `--verify` (MB6).

**AW05 (STEADY), from its sealed batch** (measurement only; the handoff refuses at S2, HR5):

| Field                | Value                                                                     |
| -------------------- | ------------------------------------------------------------------------- |
| `approxSpotPriceSol` | `6.455948020474638e-7`                                                    |
| `effectiveDepthSol`  | `431,031,922,548` lamports (`431.031922548` SOL)                          |
| `fdvSol`             | `594,438,720,399` lamports (supply `920,761,317,337,961` at decimals `6`) |
| `activationAgeMs`    | `721,862,667` (`open_time` `1,795,824,280`)                               |

#### 3.9.2 From the sealed RugCheck report

**Binding.** The report is already in V4's security bundle, with its dispatch and completion in the
ledger (AW05: dispatched `D − 5,027 ms`, completed `D − 4,339 ms`). **The mint must match:**
`report.mint` must equal `M` exactly. Otherwise neither field below is derived.

| Field                                                                       | Rule                                                                                                                                                                                                                                                          | Label                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `symbol`: proposed source (D20); recorded in the report as `reportedSymbol` | `tokenMeta.symbol`: a non-empty string, used verbatim. Never `verification.symbol` (STEADY's is `steady`) and never `fileMeta.symbol`                                                                                                                         | `PROVIDER_REPORTED`: the provider's copy of the on-chain metadata                      |
| `indicativeSolUsd`: report field only (D11)                                 | the single `markets[]` entry with `pubkey` equal to `P` and `marketType` `raydium_cpmm`, whose `lp.baseMint` and `lp.quoteMint` are WSOL and `M` in either order. Take the WSOL side's price: `lp.basePrice` when `lp.baseMint` is WSOL, else `lp.quotePrice` | `PROVIDER_REPORTED`, `AS_OF_UNKNOWN`, `INDICATIVE`. It never converts a strategy input |
| `providerPoolSnapshotMatchesSealedVaults`: diagnostic                       | that entry's `lp.base` and `lp.quote` against the sealed raw vaults at the LP batch slot, at the vault decimals                                                                                                                                               | `true` or `false`. A match in a quiet pool does not establish RugCheck's as-of time    |

**When each is absent:**

- **`indicativeSolUsd`** is absent when there is no entry for `P`, more than one, no WSOL side, or a price that is not finite and positive. That is not a refusal, because it is not an input.
- **A missing or empty `tokenMeta.symbol`** gives `MISSING_SYMBOL` (S7).

**AW05:** `report.mint` equals `M`; `symbol` `STEADY`; `indicativeSolUsd` `59.18108866041338`. The
snapshot matches the sealed vaults exactly: `215.576956588` WSOL and `333,989,780.193372` STEADY.

#### 3.9.3 The disposal measure

**Definition.** Take each successful transaction in the window and add up its `SELL` events at
exactly `P`: the decoder's `TradeEvent` with `poolId` equal to `P` and `tokenMint` equal to `M`. The
measure is the largest such per-transaction sum, across all wallets. A transaction's value is the sum
of the decoder's exact `solAmount` over those events, which for a sell is the WSOL paid out of `P`.

**Window.** `[cutoffBlockTime − 180,000 ms, cutoffBlockTime)` in on-chain block time, half-open:

- a transaction at exactly `cutoff − 180 s` is inside;
- one at the cutoff is outside, as for `W`.

**Counted:**

- `SELL` events at `P` in successful transactions;
- routed sells through `P`. The accepted decoder already resolves them: AW04's `dd8q56pX…` is a Jupiter route, verified as one sell of `563,119,545` lamports.

**Not counted:**

- buys: a transaction's `BUY` events at `P` are ignored, not netted;
- sells into other pools of `M`;
- transfers, liquidity changes and fee collections.

**Report fields:**

- `maxSingleTransactionSellLamports`, with its signature;
- `maxSingleTransactionSellShareOfDepth`: an exact ratio to `effectiveDepthSol`, also in floor basis points. The gate itself divides by `liquidityUsd`, which stays unavailable;
- `disposalCoverage`: its status and reason;
- the diagnostic labels of each counted transaction.

**The gate input stays unavailable.** `maxSingleDisposalUsd` is in USD (D11). So `REFUSED:
MISSING_MAX_SINGLE_DISPOSAL` stays the default (D10) even when the measure is complete. The
measurement is reported, never handed over.

**Wallet labels (diagnostic only):**

- **Owners:** the wallets whose `M` balance fell in the transaction, from its own token-balance records.
- **Role labels:**
  - `POOL_CREATOR`: the sealed pool account's `pool_creator`;
  - `PROVIDER_CREATOR`: RugCheck's `creator`, with the mint matched;
  - `PROVIDER_INSIDER`: RugCheck's `topHolders[].insider`;
  - `PROVIDER_BUNDLER`: Solana Tracker's `wallets`.

Labels never change the measure, its coverage or its status.

**The gap from the cutoff to `D` is disclosed:**

- **`cutoffToDecisionGapMs`** is the verified `timing.onChainCutoffAgeMs`: AW03 `5,521`, AW04 `5,998` and AW05 `10,667` ms. It is labelled `NOT_COVERED` and mixed basis.
- **Tracker-retrieved transactions** with a block time at or after the cutoff and complete by `D` are listed by signature as in the gap, each once, and never counted. A signature whose retrieved copies disagree is not listed in the gap; the measure names it in `retrievalConflictSignatures` (duplicate-retrieval fix-up).
- **A transaction known only after `D`** is never used (H2).

**Statuses:**

- **`MEASURED`** or **`MEASURED_ZERO`**: every coverage condition of §3.9.4 holds for this window.
- **Otherwise unavailable**, with the first reason in this fixed order:
  1. `DISPOSAL_SCOPE_UNDECIDED`: the measurement scope is not accepted. Since the 2026-12-09 acceptance it is, so the report field no longer stops here. `maxSingleDisposalUsd` still refuses (D10)
  2. `DISPOSAL_LISTING_CONFLICT` (G–H fix-up): the joined listing holds two different records for one signature (block time, error or subscription side). Any such signature refuses, wherever it falls: the listing itself is inconsistent
  3. `DISPOSAL_RETRIEVAL_CONFLICT` (duplicate-retrieval fix-up): two retrieved copies of one signature disagree in a field the measures read (block time, completion time, decode status, events or owners), and the signature is listed in this window or a copy's block time falls in it. No copy is chosen, whatever the input order; a conflict outside the window, or in the gap, does not refuse it
  4. `DISPOSAL_WINDOW_NOT_LISTED`
     - proposed next, with the V5 contract (§7): `DISPOSAL_WINDOW_MEMBERSHIP_UNKNOWN`
  5. `POLICY_PENDING_FAILED_TRANSACTION`
  6. `DISPOSAL_RETRIEVAL_CAP`
  7. `DISPOSAL_RETRIEVAL_INCOMPLETE`
  8. `DISPOSAL_RETRIEVAL_AFTER_D`
  9. `DISPOSAL_DECODE_UNRESOLVED`
  10. `POLICY_PENDING_NO_TARGET`

**The kept refusal test** (AW05, sealed V4 evidence, read only; HD1):

- The listing is the enumeration page, whose newest record is the anchor `3ykVANkp…`.
- The disposal window holds exactly one listed signature: `3ykVANkp…`, at block time `1,796,545,952`, which is exactly `cutoff − 180 s`.
- It was never retrieved: it is pre-subscription (`tAck − 115.5 s`), and V4 retrieves only notified signatures. So under the accepted rules the result is unavailable with `DISPOSAL_RETRIEVAL_INCOMPLETE`.
- This is a measurement-level test. The AW05 handoff itself refuses at S2 first, so its report shows S7 `NOT_CHECKED`.
- It stays a refusal test under any later profile, because a sealed bundle is never rewritten.

#### 3.9.4 Five-minute counts and volume: coverage within the `22` retrievals

**Window.** `[cutoff − 300,000 ms, cutoff)`, on-chain and half-open. It contains the disposal window
and `W`.

**Report fields:**

- `buys5mOnChain` and `sells5mOnChain`: `SWAP_EVENTS` at `P`;
- `volume5mSol`: lamports, the sum of `solAmount` over the `BUY` and `SELL` events at `P`;
- `countsCoverage`: its status and reason.

These are the proposed source of `buys5m` and `sells5m` (and so of `buyToSellRatio`), pending D21.
`volume5mUsd` stays unavailable.

**Why V4 cannot cover it.**

- In AW03–AW05 the cutoff came `64.1`–`64.6 s` after the subscription acknowledgement (`tAck`), so the window starts about `235 s` before the subscription.
- V4 retrieves only notified signatures (the tracker), and a pre-subscription transaction is never notified.
- AW05's window lists `3` pre-subscription signatures, and none was retrieved.

**Listing (no change to any request).**

- **The source:** the enumeration's pages, from the cutoff down to the anchor, joined at the anchor to the bootstrap page. The anchor is the bootstrap page's newest record (`CpmmWitnessedHistory.ts:544`), so the two form one continuous listing. Each signature counts once: the anchor, on both pages, is one record, and so is any identical repeat. Two different records for one signature make both windows unavailable (`DISPOSAL_LISTING_CONFLICT`, `COUNTS_LISTING_CONFLICT`); no record is chosen between them.
- **When the window counts as listed:** the bootstrap page's oldest record is older than the window start, or the page is short (fewer than `20` records, so the end of history).
- **The gap:** a transaction between the bootstrap request and `tAck` appears only in the enumeration (AW05's bootstrap was dispatched `537 ms` before `tAck`). If it falls in the window, it was neither in the history set nor notified, so it is unretrieved.

**Retrieval (new; V5; design accepted at contract revision 5, adoption open under D22).** The [V5 contract](cpmm-v5-history-retrieval-step8-contract.md) revises
this table's timing, reservation and uniqueness rules. Where they differ, the contract's rules apply:

| Rule                     | Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **History set**          | the bootstrap page's records with `err` null, newest first, down to the first record whose known block time is earlier than the bootstrap page's completion `− 240,000 ms` (contract §3). The enumeration starts no earlier than `tAck + 65 s`, and the observed cutoffs came `64.1`–`64.6 s` after `tAck`, so the window starts after about `tAck − 236 s`. Larger block-time skew shows up as an unretrieved listed signature, so the field is unavailable, never wrong                                                                                                                                                         |
| **Reservation**          | fixed when the bootstrap page anchors, before the subscription: `H = min(8, size of the history set)`, and the tracker's capacity is `22 − H` (`14` to `22`) for the epoch. `H` limits charged history dispatches; it is not a fixed rank prefix. History selects only while the tracker is idle. A signature with usable tracker evidence is skipped without using budget, and a completed tracker failure stays eligible within the window and budget. The cap applies only after the evidence check (contract §3, §4.2). Unused budget is not returned. Transaction retrievals stay at `22` or fewer in total (D22)            |
| **Dispatch**             | `getTransaction` by signature, newest first, at most one at a time, only while the tracker is idle, within `[tAck, E − historyRequestTimeoutMs)` where `E` is the enumeration's planned start. Both bounds are checked against the dispatch timestamp before charging (contract §4). **The lane is serialized through response completion**, so a history request already dispatched holds any tracker request that arrives behind it, up to `max(historyRequestTimeoutMs, 2,500 ms)` when callbacks run on time, and longer when they run late (contract §5.2). The revision 8 claim of a one-pacing-interval bound is withdrawn |
| **Completion**           | at the enumeration's start, a queued history request is withdrawn (not charged) and an in-flight one is aborted (charged) (contract §6). A completion after `D` is never used                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Tracker independence** | the tracker keeps V4's behaviour and its own reservation set. History waits while the tracker is busy, then skips a signature the tracker retrieved successfully and retrieves one whose tracker retrieval failed. A signature history retrieved first and the tracker later is retrieved twice, and `W` uses the tracker's copy (contract §5). The first-pass measures carry no copy provenance and make no such choice: identical copies count once, and copies that disagree refuse (`*_RETRIEVAL_CONFLICT`). Choosing the tracker's copy stays with V5 (HC5)                                                                  |
| **Classification**       | the accepted CPMM decoder. A listed record with a non-null `err` is not retrieved: it invokes the pending failed-transaction policy. `NO_MATCHING_SWAPS`, or a decoded transaction with no swap at `P` and `M`, invokes the pending no-target policy. A transaction with swaps at `P` and `M` is measured on those swaps only; its other swaps are ignored. Either makes every field whose window contains it unavailable (D23). Neither is skipped or counted as zero                                                                                                                                                            |

**Statuses:**

- **`MEASURED`:** the window is listed, every listed successful signature in it was retrieved and complete by `D`, each decodes, and no pending policy is invoked.
- **Otherwise unavailable**, with the first reason in this fixed order:
  1. `COUNTS_SCOPE_UNDECIDED`: the measurement scope is not accepted. Since the 2026-12-09 acceptance it is, so the report fields no longer stop here. The strategy inputs `buys5m` and `sells5m` still refuse (D21)
  2. `COUNTS_LISTING_CONFLICT` (G–H fix-up): the joined listing holds two different records for one signature (block time, error or subscription side). Any such signature refuses, wherever it falls: the listing itself is inconsistent
  3. `COUNTS_RETRIEVAL_CONFLICT` (duplicate-retrieval fix-up): two retrieved copies of one signature disagree in a field the measures read (block time, completion time, decode status, events or owners), and the signature is listed in this window or a copy's block time falls in it. No copy is chosen, whatever the input order; a conflict outside the window, or in the gap, does not refuse it
  4. `COUNTS_WINDOW_NOT_LISTED`
     - proposed next, with the V5 contract (§7): `COUNTS_WINDOW_MEMBERSHIP_UNKNOWN`
  5. `POLICY_PENDING_FAILED_TRANSACTION`
  6. `COUNTS_RETRIEVAL_CAP`: a listed in-window history signature beyond the `H` reserved
  7. `COUNTS_RETRIEVAL_INCOMPLETE`
  8. `COUNTS_RETRIEVAL_AFTER_D`
  9. `COUNTS_DECODE_UNRESOLVED`
  10. `POLICY_PENDING_NO_TARGET`

There is never a provider fallback (MB1) and never a zero substitute (H4). The disposal window
uses the same rules, and its status is decided on its own: a disposal window can be `MEASURED` while
the counts window is not.

**What it covers at the gate lines** (these rates rest on A2 and on a uniform rate across the
window, like A1; nothing here is measured):

- **A quiet pool fits.** A pool at the public screen's `8`-swaps-per-`300 s` line has about `6` transactions in the pre-subscription part (about `235 s`), within the `8` history slots. It has about `8` over the `300 s` observation, within the tracker's `14`.
- **A gate-passing pool usually does not.** A pool passing `MIN_SELLS_GATE` (`15` sells in five minutes) has at least `15` transactions in the window, about `12` of them before the subscription. That is more than `8`, so its counts would usually be unavailable (`COUNTS_RETRIEVAL_CAP`). This matches §3.7: counts that would pass the gates do not fit within `22` retrievals.

**Replay against the sealed runs** (computed offline from their sealed pages and exchanges; what the
proposal would have needed):

| Run                           | History set (`err` null)                        | `H`; tracker capacity | Tracker under V4                            | Counts window                                                                                                                                                                                          | Disposal window                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------- | --------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AW03 (cutoff `tAck + 64.6 s`) | `19` (bootstrap full: `20` records, `1` failed) | `8`; `14`             | `14` used (`3` complete by `D`, `11` after) | **`COUNTS_WINDOW_NOT_LISTED`.** The joined listing reaches only `cutoff − 275.6 s` (the bootstrap's oldest record, at `tAck − 211 s`), short of `cutoff − 300 s`. It also lists `1` failed transaction | `8` listed: `5` pre-subscription, all within the `8` history slots, and `3` tracked and complete by `D`. Coverable if all `8` decode with no pending policy invoked |
| AW04 (cutoff `tAck + 64.1 s`) | `0`                                             | `0`; `22`             | `3` used (`1` complete by `D`)              | **`MEASURED`:** `1` listed, `dd8q56pX…` (`cutoff − 3 s`, in `W`, complete at `D − 7,703 ms`). `0` buys, `1` sell, `volume5mSol` `563,119,545` lamports                                                 | the same transaction: `563,119,545` lamports. There is no share of depth, because AW04 has no LP batch                                                              |
| AW05 (cutoff `tAck + 64.5 s`) | `3`                                             | `3`; `19`             | `2` used (both complete after `D`)          | `3` listed, all pre-subscription. All `3` would be history retrievals under the proposal. Under V4 none was retrieved: `COUNTS_RETRIEVAL_INCOMPLETE` (HC1)                                             | `1` listed (`3ykVANkp…`). A history retrieval under the proposal; unretrieved under V4 (HD1)                                                                        |

#### 3.9.5 Momentum and one-hour change: left open

Both stay `MISSING` (D4, D9) until both price endpoints can be verified on the same basis. **The
same basis** means one reserve convention at both ends (effective, net of protocol, fund and creator
fees, or raw vault), each from sealed evidence at a known slot.

| Endpoint                                         | What sealed evidence gives                                                                                                                                                                                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| At `D`                                           | the LP batch gives both effective and raw reserves at one slot                                                                                                                                                                                  |
| Earlier (`cutoff − 300 s` or `cutoff − 3,600 s`) | **raw vaults only:** a sealed transaction's post-balances give raw vaults. The fee fields needed for effective reserves are in the pool account, which no transaction carries, and the standard RPC offers no read of an account at a past slot |

**Why a raw-vault ratio is not proposed.** It is the only same-basis option today, but raw vaults
include accrued fees, which move without any trade:

- AW03's `2DTfnph9…` (fee collections and a locker withdrawal) moved `0.056435684` SOL out of the WSOL vault with no swap;
- FLOAT's sealed batch shows `5.99%` of the WSOL vault as accrued fees.

No retrieval is budgeted for either input.

#### 3.9.6 Profile and budget changes (V5; design accepted at contract revision 5; adoption open under D22; only the offline S0 goldens and S1 session guard implemented, uncommitted)

**V4 stays the path for the first qualifying capture.** The
[V5 contract](cpmm-v5-history-retrieval-step8-contract.md) supersedes this section's timing and
reservation rows. It adds the history request timeout, the dispatch window, the close at the
enumeration's start, the charging rules, the verifier's dispositions, the indirect-effect records, the
top-level profile binding and test rows V5-T1–V5-T57 (revision 5.2. Revision 5, accepted for design on 2026-12-09: an observations-only
timing report with causal attribution `NOT_ESTABLISHED`, tracker-idle-first selection, `H` as a dispatch budget, history constants
inside the profile digest).

| Item                                        | V4 (limits `ac8d7f1f…1ae4`)                                                                         | Proposed V5                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP attempts                               | `34`                                                                                                | `34` (unchanged)                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `SOLANA_RPC` attempts                       | `32`                                                                                                | `32` (unchanged)                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Reserved                                    | `8`: acquisition `2`, bootstrap `1`, enumeration up to `5` (getSlot, getBlockTime, up to `3` pages) | unchanged. The enumeration still stops at the anchor                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Security                                    | `2`: the LP batch and the mint account                                                              | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Transaction retrievals                      | `22`, all tracker (`maxTrackedSignatures`)                                                          | **`22` in total:** up to `H` charged history dispatches (`H = min(8, history set)`, fixed when the bootstrap page anchors; a budget, not a rank prefix) and a tracker capacity of `22 − H` (`14` to `22`)                                                                                                                                                                                                                                                                      |
| History retrieval                           | none                                                                                                | **new.** `getTransaction` for bootstrap-listed signatures, dispatched within `[tAck, E − historyRequestTimeoutMs)` (`historyRequestTimeoutMs` `5,000` proposed), and closed at the enumeration's start `E` (contract §2–§6)                                                                                                                                                                                                                                                    |
| `RUGCHECK`, `SOLANA_TRACKER`, `DEXSCREENER` | `1`, `1`, `0`                                                                                       | unchanged. No new provider lane                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Pacing; outstanding; queue                  | `2,500 ms`; `4`; `8`                                                                                | unchanged. At most `1` history request at a time, started only while the tracker is idle. A dispatched history request holds the serialized lane until it completes or times out (contract §5)                                                                                                                                                                                                                                                                                 |
| Decision timing                             | `maxDecisionAgeMs` `15,000`; nothing queued for security dispatches after `D`                       | unchanged. History closes at `E` and is never part of readiness. It can still delay the enumeration's first request through tracker work it held, through a late timeout or close callback, or through a late callback on a wait it created. No bound holds. The report records observed waits, holds, overlap and slack, and attributes nothing in the first version. The delay can shift the cutoff, `W` and `D`, and is recorded, not corrected (contract §5.2, §5.3, §8.3) |
| Session lifetime                            | `365,000 ms`                                                                                        | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**What else changes, each needing its own review and test:**

1. **The run:** a new exchange purpose for history retrievals (proposed name `CPMM_HISTORY_GET_TRANSACTION`). It gets ledger entries and sealed bodies like the tracker's, and the `H` reservation fixed when the bootstrap page anchors. The tracker keeps its own reservation set (contract §5).
2. **Sealed evidence:** the new exchanges are listed in the observation manifest. Result bundles that carry them need a new manifest version (`5`), which S1 would have to accept separately.
3. **Verification:** the extended-window listing (enumeration joined to bootstrap), coverage and decoding are recomputed at `--verify` from sealed bytes only (MB6). That gives the statuses and reasons of §3.9.3 and §3.9.4.
4. **The result path:** it exposes the adapter result (P2-like) and the mint supply, and parses RugCheck's `tokenMeta.symbol` and `markets[]` entry for `P`.
5. **The decoder:** `TradeEvent` gains the owner fields used for diagnostic labels, and events are grouped by signature. The measures themselves use only `side`, `poolId`, `tokenMint`, `solAmount` and the signature.
6. **The handoff report:** the report fields above, and the inputs that stay unavailable.

**What the profile change could cost:**

- **Fewer tracker slots.** The tracker's capacity falls from `22` to as low as `14`. AW03 used exactly `14`. A busier pool would reach `TRACKING_CAPACITY_REACHED` sooner, which the ledger records as unresolved (`ADAPTER_CAPACITY_REFUSED`). So V5 can refuse a run that V4 would not. D22 weighs this.
- **Lane hold.** The lane is serialized through response completion. A tracker request that arrives just after a history dispatch waits for it: up to `max(historyRequestTimeoutMs, 2,500 ms)` when callbacks run on time. Late timeout or close callbacks lengthen it (lab C8: `6,303`–`6,314 ms` with `5,000 ms` configured). The lab measured `6,900 ms` behind an injected `7,008 ms` response, and `4,902 ms` with a `5,000 ms` history timeout. That hold also shortens the burst the owner queue can absorb before its `20,000 ms` wait limit (contract §5).
- **Indirect enumeration delay.** History that ends before `E` can still hold tracker work that crosses `E`, so the enumeration starts later than under V4. In a paired lab run it started `1,403 ms` later; in the operator's reproduction, `3,999 ms` later. The cutoff, `W`, `D` and Q may then differ from a V4 run's. With late timeout and close callbacks the delay exceeded the configured `5,000 ms`: `6,200 ms` in the operator's run, and `6,261`–`6,262 ms` in lab C8. With a `100 ms` history response and a late pacing callback it exceeded the `2,500 ms` observed hold: `4,000 ms` in the operator's run, and `3,940`–`3,943 ms` in lab C9. A shared host pause can also make the paired difference smaller than the hold overlap (lab C10). The contract reports observations only; history's contribution is `NOT_ESTABLISHED` in the first version.

**Unchanged:** every threshold, the `90%` holder-burn requirement, the activity criteria, the
failed-transaction, no-target and quiet-window refusals (D23 keeps them for the new windows), D10's
refusal, and every other budget. **Nothing is approved:** no packet, profile, implementation or live
request.

## 4. Decisions needed (listed for review; none adopted)

| Id            | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Default until decided                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** (Q O4) | May a `QUALIFIED` V4 bundle set `isPaperQualified: true` with an `ACTIVE_WINDOW` context?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | No: `isPaperQualified` is `false`, and the bundle is report-only in Z                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **D2**        | Where do the market inputs in §3.5 come from, and how are they bound to `D`? Options: (a) a sealed public market read inside the V4 run, which is a budget and profile change; (b) a separately sealed public read bound to `D` within a stated tolerance; (c) synthetic inputs, for offline tests only. Revision 3: (a) and (b) would both have to meet MB1–MB8 (§3.6). (b) still needs a read dispatched within `15 s` before the V4 run's `D`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | (c) only. Every such input is labelled `SYNTHETIC` in tests and never used with a real bundle                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **D3**        | May `spotPriceSol` be derived from the sealed LP batch (vault balances net of accrued protocol, fund and creator fees) rather than a public price? Revision 3: the LP path already computes this inside the same verified batch (F5), so deriving it needs no request. It does need the adapter result exposed, as P2 would expose the LP facts. The value is a marginal price from reserves, approximate, and not an execution price                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Not derived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **D4**        | `evaluateCandidateDecisionPoints` turns a missing `momentum5mBps` into `momentum1mBps: 0`. Under H4 a missing momentum must refuse or be labelled unavailable, not become `0`. Revision 3 adds two points. The value it does compute is a scaled five-minute change, not a one-minute change (F2). And DexScreener omitted `priceChange.m5` on both retained quiet CPMM pools (F8), so a quiet band pool would usually refuse here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Refuse when momentum is missing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **D5**        | Gate 11 thresholds: `BUY_GATE_DEFAULTS` unchanged (`maxRugScore 700`, `maxTop10HolderPct 0.30`, holder floors, bundler `0.85`/`0.5`), or CPMM-specific values?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Thresholds are not applied by the handoff (T3-3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **D6**        | Parser admission: the market parser rejects `CPMM`. A reviewed path would admit exactly the bundle's pool, never CPMM in general                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | No admission                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **D7**        | The retest gate needs data after `D`, which a one-shot bundle does not have                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Not evaluated from a V4 bundle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **D8**        | Expose the recomputed LP facts on the result verification (§3.3 P2), or keep the second bound read (P1)?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | P1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **D9**        | A missing `priceChange1hPct` becomes `0` (F3) and passes the macro-trend gate. Refuse instead, when the established branch applies?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Refuse when it is missing and the established branch applies. Never `0`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **D10**       | `maxSingleDisposalUsd` is never supplied on any path (F1), so `DEV_DISPOSAL_GATE` passes on `0`. What should the handoff do when developer-disposal evidence is missing?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | **Refuse the strategy handoff**: `REFUSED: MISSING_MAX_SINGLE_DISPOSAL` (MB8, H4). Nothing reaches the strategy, so no gate runs on a substitute value. Separately, the report records **`DEV_DISPOSAL_GATE: NOT_EVALUABLE` as a diagnostic result**, saying why the value is missing and that today's pass on `0` would be vacuous. `NOT_EVALUABLE` is not a gate outcome, never counts as a pass and does not change the refusal. Until a developer-wallet definition and a source are decided, every real bundle is refused here |
| **D11**       | USD conversion. Options: the rate implied by `priceUsd / priceNative` from the same bound CPMM pair body (F8); a separate SOL/USD source bound to `D` under MB1–MB8; or no USD values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | No USD value is derived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **D12**       | Age basis: DexScreener `pairCreatedAt` (today's basis), or the pool's on-chain `open_time` from the LP batch (F5)?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Not derived. With a provider read, `pairCreatedAt`, labelled provider-reported; `open_time` is carried in the report only                                                                                                                                                                                                                                                                                                                                                                                                           |
| **D13**       | The default buy gates outside gate 11 (`MIN_SELLS_GATE`, `VOLUME_SURGE_GATE`, `MATURITY_WINDOW_GATE`, `DEPTH_BALANCE_GATE`) reject pools that pass the public screen's `8`-swap line, and they reject the old pools the search has found (§3.7). With `FLOW_ABSORPTION_GATE`, a pool passing `MIN_SELLS_GATE` needs at least `33` swaps per five minutes, more than V4's `22` transaction retrievals cover. That last comparison holds only under §3.7's two unmeasured assumptions. **A1, time window:** the provider's five-minute counts, whose window end is unknown (MB4), hold at the same rate over V4's `300 s` observation, which is a different interval. **A2, swap to transaction:** about one retrieved transaction per counted swap. Failed transactions and other records would add retrievals, and several swaps in one transaction would need fewer. No ratio is claimed. Keep the gates as they are for a CPMM handoff report? | Unchanged. The report records the expected gate results. It states A1 and A2 beside any comparison with V4's retrievals, and never presents that comparison as measured. No change is proposed. The handoff stays report-only (H6), and missing developer-disposal evidence still refuses it (D10, `REFUSED: MISSING_MAX_SINGLE_DISPOSAL`)                                                                                                                                                                                          |
| **D14**       | When a stage refuses (§3.8), should the later stages still run?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | No. Later stages are `NOT_CHECKED`: their inputs come from a bundle that has already failed evidence, status or identity checks, and listing their problems would mix checked and unchecked findings                                                                                                                                                                                                                                                                                                                                |
| **D15**       | Should a refused handoff's report carry gate diagnostics?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Yes, report-only, and only from values whose own checks passed, in a stage that ran. Any gate that reads a missing, refused or unchecked value is `NOT_EVALUABLE`, with a reason. Diagnostics never change the outcome, never reach the strategy and never count as a pass                                                                                                                                                                                                                                                          |
| **D16**       | What is `maxSingleDisposalUsd`? (a) the largest single successful sell into `P` by any wallet, an upper bound on any developer's single sell there; (b) only sells by an attributed wallet set (review §2.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Refuse (D10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **D17**       | The disposal window and its anchor (review §2.5; the specification says the last `3` minutes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Refuse (D10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **D18**       | The depth convention shared by liquidity and the disposal ratio (review §3.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | No value is derived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **D19**       | The market-cap basis: FDV (supply × reserve price), which is what both providers report for the retained pools, or another basis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | No value is derived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **D20**       | The symbol source (RugCheck `tokenMeta.symbol` in the sealed report, or a reviewed on-chain metadata read)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | No value is derived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **D21**       | Five-minute counts and volume, chain-derived over `[cutoff − 300 s, cutoff)` and refused when the window's transactions exceed the retrievals left, or from a provider read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | No value is derived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **D22**       | The retrieval split (§3.9.4, §3.9.6): up to `8` history retrievals fixed when the bootstrap page anchors, with the tracker's capacity reduced to `22 − H`, inside an unchanged `22`. It trades tracker capacity (as low as `14`) and a lane hold of up to `max(historyRequestTimeoutMs, 2,500 ms)` with on-time callbacks, and longer with late ones, for coverage of the window's pre-subscription part. The V5 design was accepted at contract revision 5 (2026-12-09). The open sub-items are in the V5 contract §11: adoption for capture; the history timeout; an earlier history end; whether unused budget returns; S1 acceptance of manifest version `5`; the membership status; hold overruns; any later causal attribution                                                                                                                                                                                                             | V4 unchanged: `22` tracker slots, no history retrieval. V4 stays the path for the first qualifying capture                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **D23**       | The pending failed-transaction and no-target policies inside the extended windows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Kept: invoking either makes every field whose window contains it unavailable, never zero. The policies themselves stay pending (§8.38.73)                                                                                                                                                                                                                                                                                                                                                                                           |

**Revision 8 proposals against each decision** (§3.9). **Review (2026-12-09):** the report-only rules are accepted, and every strategy-input default above stands:

| Decision | Revision 8 proposes                                                                                                                             | Status                                                                                                                  | Still unavailable                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| D3       | `spotPriceSol` from the adapter's `spotPriceSolApprox` (`approxSpotPriceSol`, `DERIVED`, `APPROX`)                                              | accepted as the report field `approxSpotPriceSol`. The `spotPriceSol` input keeps its default (not derived)             | `spotPriceSol` (input), `spotPriceUsd` (D11)          |
| D4, D9   | left open until both price endpoints are verified on the same basis (§3.9.5)                                                                    | open                                                                                                                    | `momentum5mBps`, `priceChange1hPct`                   |
| D11      | RugCheck's exact-pool WSOL price as `indicativeSolUsd`: a report field only, `AS_OF_UNKNOWN`, never a conversion                                | accepted (report only)                                                                                                  | every USD input                                       |
| D12      | `activationAgeMs` as its own report field, labelled mixed-basis and activation, not creation                                                    | accepted (report only). `assetAgeSeconds` keeps its default                                                             | `assetAgeSeconds`                                     |
| D16      | (a), with the sum per transaction: the largest per-transaction sum of successful `SELL` events at `P`, any wallet. Wallet labels are diagnostic | accepted as the report measurement. The gate input keeps D10's refusal                                                  | `maxSingleDisposalUsd` (D11), so D10's refusal stands |
| D17      | `[cutoff − 180 s, cutoff)`, on-chain and half-open, with the gap to `D` disclosed as `NOT_COVERED`                                              | accepted (report measurement)                                                                                           | —                                                     |
| D18      | `TWO_SIDED_EFFECTIVE_AT_RESERVE_PRICE`, in SOL (`effectiveDepthSol`)                                                                            | accepted (report field)                                                                                                 | `liquidityUsd`                                        |
| D19      | `fdvSol`, recorded as FDV in its own field                                                                                                      | accepted (report field). `marketCapUsd` keeps its default                                                               | `marketCapUsd`, `lmcRatio`                            |
| D20      | RugCheck `tokenMeta.symbol`, with the mint matched                                                                                              | accepted as the report field `reportedSymbol`. The `symbol` input keeps its default (`MISSING_SYMBOL`)                  | `symbol` (input)                                      |
| D21      | chain-derived, under §3.9.4's listing and retrieval coverage, with no provider fallback                                                         | accepted as the report fields' rule (listing, coverage, statuses). The `buys5m` and `sells5m` inputs keep their default | `buys5m`, `sells5m` (inputs), `volume5mUsd`           |
| D22, D23 | as in the table above                                                                                                                           | D23 accepted (report measurement). D22: the V5 design accepted (contract revision 5); adoption open                     | —                                                     |

**Carried forward for review:**

- **D2–D4:** D2 (market-input source and binding to `D`), D3 (spot price) and D4 (missing momentum) keep their defaults. Revision 3 only annotates them.
- **D9–D13:** new, each with its default. Revision 4 changes D10's default to a refused handoff, with `NOT_EVALUABLE` kept as a diagnostic result only, and corrects D13's wording. Revision 5 carries §3.7's assumptions A1 and A2 into D13. Neither changes a threshold.
- **D14–D15:** new in revision 6, each with its default (§3.8).
- **D16–D21:** new in revision 7, each with its default. The evidence-source review gives a recommendation for each and annotates D2–D4 and D9–D12. Nothing is adopted.
- **D22–D23:** new in revision 8, each with its default. Revision 8 proposes an answer for D3, D11, D12 and D16–D23 and leaves D4 and D9 open. Nothing is adopted.
- **Until they are decided:** market inputs exist only as `SYNTHETIC` test fixtures, and no handoff output is used with them outside tests.

## 5. Acceptance-test matrix (proposed; offline; first pass in implementation, §5.1)

**Synthetic qualifying case `SQ`** (constructed fixtures, verified-result objects injected, no
credentials):

- **Target**: pool `P`, mint `M`; `D`; `W = [c − 60,000, c)`; cutoff retrieved `4,000 ms` before `D`; epoch `1`.
- **Flow**: `3` buys and `1` sell from `4` corroborated `INGESTED` swaps, `flowRatio` `3`.
- **LP**: `9,500` bps holder burn.
- **Authorities**: mint and freeze `null`, SPL Token.
- **RugCheck**: `rugScore` `120`, `hasDangerRisk` `false`, `top10HolderPct` `0.22`, `holdersCount` `480`.
- **Bundler**: `bundlerPct` `0.04`.
- **Q**: status `QUALIFIED`, `gate11Inputs` present, all flags `false`.
- **Market**: inputs that pass the non-V4 gates are supplied as `SYNTHETIC` (D2 (c)) with an explicit momentum of `0`.
- **Dev disposal**: `maxSingleDisposalUsd` is supplied as `SYNTHETIC` (D2 (c)), within `5%` of the synthetic liquidity (for example `$500` against `$20,000`, as the existing gate tests use). It is a fixture value only: no real bundle has one (D10).

| Id        | Case                                                | Input                                                                                                                                                                                                                                                                                                                                                                                             | Expected handoff                                                                                                                                                | Expected strategy input or outcome                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HQ1**   | Synthetic qualifying                                | `SQ`                                                                                                                                                                                                                                                                                                                                                                                              | `ACCEPTED`; record as §2                                                                                                                                        | `CandidateFlowResult`: `3`/`1`, `SUFFICIENT`, `evaluationTimestampMs = D`, window, epoch `1`, `isPaperQualified: false` (D1). `rugMetrics` as `SQ`; `requireVerifiedHolders: true`; `lpBurnPct` `95.00`. Gate 9 passes (`3 >= 1`). Gate 11 passes under the defaults. `DEV_DISPOSAL_GATE` passes on the synthetic value. Report: `WOULD_PASS_GATES_9_AND_11`, `strategyGateAdmitted: false`, no order, wallet unchanged |
| **HQ2**   | Sell-heavy window                                   | `SQ` with `1` buy, `3` sells                                                                                                                                                                                                                                                                                                                                                                      | `ACCEPTED`                                                                                                                                                      | Gate 9 `SHORT_HORIZON_FLOW_GATE_FAILED` (shows the counts are not swapped)                                                                                                                                                                                                                                                                                                                                              |
| **HQ3**   | Concentration above default                         | `SQ` with `top10HolderPct` `0.31`                                                                                                                                                                                                                                                                                                                                                                 | `ACCEPTED`                                                                                                                                                      | Gate 11 `TOP_10_CONCENTRATION_FAILED`                                                                                                                                                                                                                                                                                                                                                                                   |
| **HQ4**   | Percentage instead of fraction                      | `top10HolderPct` `22` or `bundlerPct` `4.4`                                                                                                                                                                                                                                                                                                                                                       | `REFUSED: UNIT_OUT_OF_RANGE`                                                                                                                                    | nothing handed over                                                                                                                                                                                                                                                                                                                                                                                                     |
| **HQ5**   | Empty "eligible" window                             | eligible outcome with `0`/`0`                                                                                                                                                                                                                                                                                                                                                                     | `REFUSED: CONTRADICTED_EMPTY_WINDOW`                                                                                                                            | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ6**   | Stale at `D`                                        | cutoff retrieved `15,001 ms` before `D`                                                                                                                                                                                                                                                                                                                                                           | `REFUSED: STALE_AT_D`                                                                                                                                           | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ7**   | Converted after `D`                                 | conversion time `D + 1` ms, or wall clock                                                                                                                                                                                                                                                                                                                                                         | `REFUSED: NOT_AS_OF_D`                                                                                                                                          | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ8**   | Production context                                  | `executionContext: "PRODUCTION"`                                                                                                                                                                                                                                                                                                                                                                  | `REFUSED: PAPER_ONLY`                                                                                                                                           | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ9**   | Identity                                            | `candidate.poolId ≠ P`; `gate11Inputs.candidateMint ≠ M`; `gate11Inputs.decisionTimeMs ≠ D`                                                                                                                                                                                                                                                                                                       | `REFUSED: IDENTITY_MISMATCH` / `GATE11_BINDING_MISMATCH`                                                                                                        | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ10**  | Ratio inconsistent                                  | `flowRatio` `2.5` with `3`/`1`                                                                                                                                                                                                                                                                                                                                                                    | `REFUSED: FLOW_RATIO_MISMATCH`                                                                                                                                  | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ11**  | A flag set                                          | any flag `true`, or `strategyGateAdmitted: true`                                                                                                                                                                                                                                                                                                                                                  | `REFUSED: CONTRADICTED_FLAGS`                                                                                                                                   | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ12**  | Provenance relabelled                               | `bundlerProvenance` other than `PROVIDER_REPORTED_UNVERIFIED`                                                                                                                                                                                                                                                                                                                                     | `REFUSED: PROVENANCE_MISMATCH`                                                                                                                                  | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ13**  | Not qualified                                       | a V4 Q `REQUIREMENTS_UNDECIDED`, `NOT_QUALIFIED`, `CONTRADICTED` or `NOT_EVALUABLE` (no `gate11Inputs`); reasons not empty; Q absent; Q `QUALIFIED` while the verifier returned `ANALYSIS_UNAVAILABLE`, `DECISION_STATE_INCONSISTENT`, `CLAIMS_INCONSISTENT` or `RECOMPUTATION_MISMATCH`. A V3 result never reaches S2: its established version refuses at S1 with `MANIFEST_VERSION_UNSUPPORTED` | S1 passes; `REFUSED: QUALIFICATION_STATUS`                                                                                                                      | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ14**  | `gate11Inputs` without `QUALIFIED`, and the reverse | status `REQUIREMENTS_UNDECIDED` with `gate11Inputs` present; `QUALIFIED` without them                                                                                                                                                                                                                                                                                                             | `REFUSED` at S2: `[QUALIFICATION_STATUS, CONTRADICTED_GATE11_INPUTS]`, primary `QUALIFICATION_STATUS`; `QUALIFIED` without them: `[CONTRADICTED_GATE11_INPUTS]` | nothing                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **HQ15**  | Missing value                                       | any §2 field `null` or absent (for example `holdersCount`)                                                                                                                                                                                                                                                                                                                                        | `REFUSED: MISSING_<FIELD>`                                                                                                                                      | nothing; never a default                                                                                                                                                                                                                                                                                                                                                                                                |
| **HQ16**  | Missing momentum (D4)                               | `SQ` with `momentum5mBps` absent                                                                                                                                                                                                                                                                                                                                                                  | `REFUSED: MISSING_MOMENTUM5M` (revision 9: S1–S6 pass, S7 refuses)                                                                                              | nothing handed over; never `0`. Gate 9 is `NOT_EVALUABLE` (`INPUT_MISSING:momentum5mBps`). Revision 9 replaces "`ACCEPTED`, then `REFUSED_MOMENTUM_UNAVAILABLE`", which needed a strategy-side refusal                                                                                                                                                                                                                  |
| **HQ16a** | Missing developer-disposal evidence (D10)           | `SQ` with `maxSingleDisposalUsd` absent, `null` or not finite; also any real bundle today (F1)                                                                                                                                                                                                                                                                                                    | `REFUSED: MISSING_MAX_SINGLE_DISPOSAL`                                                                                                                          | nothing handed over; no gate runs and nothing is evaluated on `0`. The report carries the diagnostic `DEV_DISPOSAL_GATE: NOT_EVALUABLE` (reason: no developer-disposal evidence), which is not a gate outcome and not a pass                                                                                                                                                                                            |
| **HQ17**  | Determinism                                         | `SQ` twice                                                                                                                                                                                                                                                                                                                                                                                        | byte-identical records                                                                                                                                          | identical inputs                                                                                                                                                                                                                                                                                                                                                                                                        |

**LP path cases** (§3.3; synthetic security-verification objects injected, plus the sealed capture 05 bundle read credential-free):

| Id      | Case                                                                                                                                                   | Expected                                                                                                                                                                                                                                                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HL1** | `SQ` with LP facts `poolLpSupply` `1,000,000,100`, `initialUnmintedLp` `100`, `lpMintSupply` `50,000,000`                                              | `issued` `1,000,000,000`, `burned` `950,000,000`, `bps` `9,500`, `lpBurnPct` `95.00`; the strings are handed over unchanged                                                                                                                                                                                                                                |
| **HL2** | Security verification read from a different bundle (manifest digest differs from `readManifestSha256`)                                                 | `REFUSED: LP_BINDING_MISMATCH`                                                                                                                                                                                                                                                                                                                             |
| **HL3** | `LP_BATCH` `LIMITED_BY_REDACTION`, `MISSING_EVIDENCE`, or basis `METADATA`                                                                             | `REFUSED: LP_BINDING_MISMATCH`; no amounts                                                                                                                                                                                                                                                                                                                 |
| **HL4** | `claim.decisionTimeMs ≠ D`, target differs, or LP context slot differs from the projection                                                             | `REFUSED: LP_BINDING_MISMATCH`                                                                                                                                                                                                                                                                                                                             |
| **HL5** | `burned` inconsistent with `issued − lpMintSupply`; a non-canonical string (`"01"`, `"1e9"`, `"-5"`); `issued` `0`                                     | `REFUSED: LP_ARITHMETIC`                                                                                                                                                                                                                                                                                                                                   |
| **HL6** | `satisfied: true` with `100 * burned < 90 * issued` (and the reverse)                                                                                  | `REFUSED: LP_ARITHMETIC`                                                                                                                                                                                                                                                                                                                                   |
| **HL7** | Amounts above `2^53` (for example `poolLpSupply` `18,446,744,073,709,551,615`)                                                                         | exact `BigInt` result; no rounding                                                                                                                                                                                                                                                                                                                         |
| **HL8** | `cpmm-active-window-05` security bundle (`ee981000…`) read with `verifyCpmmSecurityEvidenceForBinding`, and the §3.3 exact re-check run on it directly | integrity `VERIFIED`; recomputed `issued` `3,209,492,104,228`, `burned` `0`, `bps` `0`, `satisfied: false`, matching the §8.38.59 record. This checks the arithmetic on its own: the handoff refuses earlier (S2, HR5), reports S6 `NOT_CHECKED` (D14) and carries no LP amounts; a qualified bundle with this burn would refuse with `LP_BELOW_THRESHOLD` |

**Market binding cases** (§3.5–§3.7). These are synthetic and offline. Each provider body is a
constructed fixture, parsed by the CPMM parser against a synthetic pool state for `P` and `M`.
They test the MB rules; they adopt no D2 option:

| Id       | Case                                                                                                                                   | Expected                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HM1**  | `SQ` with a provider body dispatched `4,000 ms` before `D` and complete `3,500 ms` before `D`, with every field present                | values recomputed from the body; labels `OBSERVED` and `PROVIDER_WINDOW_END_UNKNOWN`; units and windows recorded (MB7)                                        |
| **HM2**  | dispatched `15,001 ms` before `D`                                                                                                      | `REFUSED: MARKET_STALE_AT_D`                                                                                                                                  |
| **HM3**  | dispatched before `D` but completed at `D + 1`, or still pending in the capture ledger at `D`                                          | `REFUSED: MARKET_COMPLETED_AFTER_D`                                                                                                                           |
| **HM4**  | pair address ≠ `P`; label not `CPMM`; reversed orientation; two matching pairs                                                         | `REFUSED: MARKET_IDENTITY_MISMATCH`                                                                                                                           |
| **HM5**  | a body without `volume.m5` (the shape of F8)                                                                                           | `REFUSED: MISSING_VOLUME5M`. Never `0`                                                                                                                        |
| **HM6**  | `priceChange.h1` absent, on the established branch                                                                                     | `REFUSED: MISSING_PRICE_CHANGE_1H` (D9). Never `0`                                                                                                            |
| **HM7**  | a value supplied as a claim with no retained body, or a body whose SHA-256 differs from the manifest                                   | `REFUSED: MARKET_EVIDENCE_MISSING` / `MARKET_NOT_RECOMPUTED`                                                                                                  |
| **HM8**  | liquidity from the provider and spot price from the reserves in one handoff, without D2 and D3 deciding both                           | `REFUSED: MARKET_SOURCE_UNDECIDED`                                                                                                                            |
| **HM9**  | account inputs from two context slots, or from a slot below the cutoff slot                                                            | `REFUSED: MARKET_SLOT_MISMATCH`                                                                                                                               |
| **HM10** | default thresholds with `SQ`'s market inputs set to a band pool: (i) age `2,048,654 s`, `sells5m` `3`; (ii) age `600 s`, `sells5m` `3` | (i) `BUY_GATE_REJECTED`, first failing gate `MATURITY_WINDOW_GATE`; (ii) `MIN_SELLS_GATE` fails. The report records both (D13); `strategyGateAdmitted: false` |

**Refusal order and report cases** (§3.8; synthetic, built from `SQ`):

| Id      | Case                                                                                         | Expected                                                                                                                                                                                                                                                                            |
| ------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HP1** | a version `1` manifest that also lacks every market input                                    | `REFUSED`; primary `MANIFEST_VERSION_UNSUPPORTED`; S1 `REFUSED`, S2–S7 `NOT_CHECKED`; no market code is listed                                                                                                                                                                      |
| **HP2** | HR4's shape: version `2`, no security bundle                                                 | primary `MANIFEST_VERSION_UNSUPPORTED`; `refusal.all` `[MANIFEST_VERSION_UNSUPPORTED, SECURITY_ABSENT]` (one stage)                                                                                                                                                                 |
| **HP3** | `candidate.poolId ≠ P`, `gate11Inputs.decisionTimeMs ≠ D`, and `maxSingleDisposalUsd` absent | primary `IDENTITY_MISMATCH`; `refusal.all` `[IDENTITY_MISMATCH, GATE11_BINDING_MISMATCH]`; S4–S7 `NOT_CHECKED`, so `MISSING_MAX_SINGLE_DISPOSAL` is not listed. Every diagnostic is `NOT_EVALUABLE`: gate 0 with `STAGE_NOT_CHECKED:S7`, gates 1–12 with `GATE_0_NOT_EVALUABLE`     |
| **HP4** | `SQ` with only `maxSingleDisposalUsd` absent (HQ16a)                                         | `REFUSED`; primary `MISSING_MAX_SINGLE_DISPOSAL`; S1–S6 `PASSED`, S7 `REFUSED`; no strategy inputs. Diagnostics: gate 9 (its flow and momentum values passed their own checks) and gate 11 `WOULD_PASS`; `DEV_DISPOSAL_GATE` `NOT_EVALUABLE` (`INPUT_MISSING:maxSingleDisposalUsd`) |
| **HP5** | a provider body dispatched `15,001 ms` before `D` that also lacks `volume.m5`                | primary `MARKET_STALE_AT_D`; `refusal.all` `[MARKET_STALE_AT_D, MISSING_VOLUME5M]`                                                                                                                                                                                                  |
| **HP6** | HP3's and HP4's bundles, each reported twice                                                 | byte-identical reports; no wall-clock field                                                                                                                                                                                                                                         |
| **HP7** | HM10's band-pool case                                                                        | wherever the report includes §3.7's comparison with V4's `22` retrievals, it states A1 and A2 beside it, never as a measurement. Diagnostics: (i) `MATURITY_WINDOW_GATE` `WOULD_FAIL`, (ii) `MIN_SELLS_GATE` `WOULD_FAIL`; `strategyGateAdmitted: false`                            |

**Revision 8 cases** (§3.9). "Measurement-level" means the §3.9 field and coverage functions are
applied directly to sealed evidence, read only. The handoff for those bundles still refuses as HR3–HR5
say, with S7 `NOT_CHECKED`. "Scope set" means the measurement scope accepted on 2026-12-09 (D16,
D17 and D21 as report rules). The strategy inputs in every row still refuse.

_Sealed market fields_ (§3.9.1–§3.9.2):

| Id      | Case                                                                                                                         | Expected                                                                                                                                                                                                                                                     |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **HS1** | AW05 security bundle (`ee981000…`), measurement-level                                                                        | `approxSpotPriceSol` `6.455948020474638e-7` (`DERIVED`, `APPROX`); `effectiveDepthSol` `431,031,922,548` lamports; `fdvSol` `594,438,720,399` lamports (`FLOOR`, two-slot); `activationAgeMs` `721,862,667` (mixed basis). Recomputed from sealed bytes only |
| **HS2** | AW05 RugCheck report, measurement-level                                                                                      | `report.mint` equals `M`; `symbol` `STEADY` (`tokenMeta`, `PROVIDER_REPORTED`); `indicativeSolUsd` `59.18108866041338` (`AS_OF_UNKNOWN`); `providerPoolSnapshotMatchesSealedVaults` `true`                                                                   |
| **HS3** | `SQ` with `symbol` sourced from the RugCheck report (D20 set), and the report's `mint ≠ M` or `tokenMeta.symbol` empty       | neither field derived from a mismatched report; `REFUSED`, with `MISSING_SYMBOL` listed at S7                                                                                                                                                                |
| **HS4** | the `markets[]` entry for `P` absent, duplicated, of another `marketType`, without a WSOL side, or with a non-positive price | `indicativeSolUsd` absent. No refusal from that alone; every USD input still `MISSING_<FIELD>`                                                                                                                                                               |
| **HS5** | `SQ` with `indicativeSolUsd` present and every USD input absent                                                              | `REFUSED`; `refusal.all` lists the USD inputs' `MISSING_<FIELD>` codes and `MISSING_MAX_SINGLE_DISPOSAL`. A test asserts that the rate filled and converted nothing                                                                                          |

_Disposal measure_ (§3.9.3; synthetic unless named):

| Id      | Case                                                                                                                                                                                                       | Expected                                                                                                                                                                                                                                                   |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HD1** | **Kept refusal test.** AW05, measurement-level, scope set                                                                                                                                                  | `DISPOSAL_RETRIEVAL_INCOMPLETE`: `3ykVANkp…` at exactly `cutoff − 180 s` is listed and was never retrieved. No measure                                                                                                                                     |
| **HD2** | Boundaries: sells at `cutoff − 180 s`, `cutoff − 181 s`, `cutoff − 1 s` and `cutoff`                                                                                                                       | the first and third count; the second and fourth do not                                                                                                                                                                                                    |
| **HD3** | One transaction with two `SELL` events at `P`, a `BUY` at `P`, and a `SELL` into another pool of `M`                                                                                                       | the measure is the two sells at `P`, summed. The buy is not netted, and the other pool is ignored                                                                                                                                                          |
| **HD4** | A complete window, all successful, with no sells at `P`                                                                                                                                                    | `MEASURED_ZERO`. The handoff is still `REFUSED`, with `MISSING_MAX_SINGLE_DISPOSAL` listed (D10). Diagnostic `DEV_DISPOSAL_GATE: NOT_EVALUABLE` (`INPUT_MISSING:maxSingleDisposalUsd`)                                                                     |
| **HD5** | HD3's window with its largest seller labelled `POOL_CREATOR`, then unlabelled                                                                                                                              | identical measure, coverage and status; only the labels differ                                                                                                                                                                                             |
| **HD6** | Coverage failures, singly and together: a listed failed transaction; `9` in-window history signatures; an unretrieved listed signature; a completion at `D + 1`; an unresolved decode; `NO_MATCHING_SWAPS` | in order: `POLICY_PENDING_FAILED_TRANSACTION`, `DISPOSAL_RETRIEVAL_CAP`, `DISPOSAL_RETRIEVAL_INCOMPLETE`, `DISPOSAL_RETRIEVAL_AFTER_D`, `DISPOSAL_DECODE_UNRESOLVED`, `POLICY_PENDING_NO_TARGET`. Together, the first is the reason. Never `MEASURED_ZERO` |
| **HD7** | A tracker-retrieved sell at `cutoff + 2 s`, complete before `D`, larger than any sell in the window                                                                                                        | listed in the gap and not counted. `cutoffToDecisionGapMs` equals `timing.onChainCutoffAgeMs`                                                                                                                                                              |
| **HD8** | AW04, measurement-level, scope set                                                                                                                                                                         | `MEASURED`: `563,119,545` lamports from `dd8q56pX…` (a Jupiter route). No share of depth (no LP batch). The handoff refuses at S1 (HR4)                                                                                                                    |

_Five-minute counts and the V5 retrieval split_ (§3.9.4, §3.9.6):

| Id      | Case                                                                                                                   | Expected                                                                                                                                                                                                                                                                   |
| ------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HC1** | AW05, measurement-level, scope set                                                                                     | `COUNTS_RETRIEVAL_INCOMPLETE`: `3` listed pre-subscription signatures, none retrieved under V4                                                                                                                                                                             |
| **HC2** | AW04, measurement-level, scope set                                                                                     | `MEASURED`: `0` buys, `1` sell, `volume5mSol` `563,119,545` lamports                                                                                                                                                                                                       |
| **HC3** | AW03, measurement-level, scope set                                                                                     | `COUNTS_WINDOW_NOT_LISTED`: the joined listing reaches only `cutoff − 275.6 s`                                                                                                                                                                                             |
| **HC4** | `9` listed successful pre-subscription signatures in the counts window, the oldest outside the disposal window         | counts `COUNTS_RETRIEVAL_CAP`; the disposal window can still be `MEASURED`                                                                                                                                                                                                 |
| **HC5** | V5 accounting, synthetic: a history set of `12`, then `20` notified signatures                                         | `H` `8`; the tracker refuses the 15th notification with `TRACKING_CAPACITY_REACHED`. Transaction retrievals total `22` or fewer. Superseded in detail by the V5 contract's V5-T11 and V5-T14: a signature history retrieved first and the tracker later is retrieved twice |
| **HC6** | Chain counts unavailable, with a provider body carrying `txns.m5`                                                      | `buys5m` and `sells5m` stay `MISSING` (MB1): no fallback                                                                                                                                                                                                                   |
| **HC7** | Momentum and the one-hour change: an effective endpoint at `D` with a raw-vault endpoint earlier, or one endpoint only | not derived; `momentum5mBps` and `priceChange1hPct` stay `MISSING` (D4, D9)                                                                                                                                                                                                |

**Sealed refusal cases** (real bundles, read only; result manifests pinned; credential-free only, so no credential is loaded):

| Id      | Bundle                                                                  | Recorded outcome                                                                                   | Expected handoff                                                                                                                                                                                                                                                      |
| ------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HR1** | `cpmm-active-window-01` (CYBERLEEK, manifest version `1`, `3e1e757e…`)  | `DECIDED_REFUSED`, `QUIET_WINDOW_POLICY_PENDING`                                                   | `REFUSED: MANIFEST_VERSION_UNSUPPORTED` (Q row 1)                                                                                                                                                                                                                     |
| **HR2** | `cpmm-active-window-02` (STEADY, version `1`, `e68ef212…`)              | `OBSERVATION_ENDED_BEFORE_DECISION`                                                                | `REFUSED: MANIFEST_VERSION_UNSUPPORTED`; no decision                                                                                                                                                                                                                  |
| **HR3** | `cpmm-active-window-03` (version `1`, `131bf549…`)                      | `REFUSED`, `RECONCILIATION_NOT_ACTIVE` (`COLLECTION_NOT_CLEAN`, `LATE_RECORD`, `POSITION_UNKNOWN`) | `REFUSED: MANIFEST_VERSION_UNSUPPORTED`                                                                                                                                                                                                                               |
| **HR4** | `cpmm-active-window-04` (STEADY, version `2`, `93f8ce69…`)              | flow `PAPER_FLOW_ELIGIBLE`, `0` buys, `1` sell, but no security bundle                             | `REFUSED: MANIFEST_VERSION_UNSUPPORTED` / `SECURITY_ABSENT`. A test asserts that no `CandidateFlowResult` carrying `0`/`1` is produced: eligible flow alone never reaches strategy                                                                                    |
| **HR5** | `cpmm-active-window-05` (STEADY, V4, `4de90c83…`, security `ee981000…`) | quiet window refused; LP `0%` (`BELOW_THRESHOLD`)                                                  | Credential-free: Q `NOT_EVALUABLE` (`ANALYSIS_UNAVAILABLE`), so `REFUSED: QUALIFICATION_STATUS`, `gate11Inputs` `null`. The credentialed result (`NOT_QUALIFIED` for both reasons) is a documented expectation, not a test, until a local credential load is approved |

**Cross-cutting**:

- **HX1**: the handoff code makes no network request and reads no credentials or `.env` (static scan and a blocked `fetch`).
- **HX2**: the wallet (`7f2c2353…ed9`) and every sealed manifest are unchanged after the suite runs.
- **HX3**: no handoff output contains a `true` admission or qualification flag.

### 5.1 First-pass scope (revision 9)

The first pass is offline, credential-free and local. It is built in slices, one commit each, and
each commit passes the pilot handoff's pin check:

| Slice | Content                                                                                        | Rows                                                     |
| ----- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| A     | this revision: §7, the S1 contract, the code table, HQ16, this scope                           | —                                                        |
| B     | the stage table, the refusal engine, the report and its canonical JSON                         | HP1–HP3, HP6 (order only); table and code-table drift    |
| C     | S1–S5 from the verifier outputs, with the S1 sources of §3.8.1                                 | HQ1–HQ15, HQ17; the S1 distinctions; version `5` refused |
| D     | S6, the LP path P1                                                                             | HL1–HL7                                                  |
| E     | S7, the market binding and presence                                                            | HM1–HM9, HQ16, HQ16a, HS3–HS5; a real bundle at S7       |
| F     | gate diagnostics, A1/A2 and limitations                                                        | HM10, HP4, HP5, HP7                                      |
| G     | the §3.9 measurements as pure functions                                                        | HD2–HD7, HC4, HC6, HC7                                   |
| H     | the credential-free CLI and loader, the sealed-bundle tests, HX1–HX3 and the guarded V4 golden | HL8, HR1–HR5                                             |

- **Deferred** (each its own later approval): HS1 and HS2 (F5 exposure); HD1, HD8, HC1–HC3 (a reader
  for the bootstrap page's records); HC5 (V5 integration). The credentialed results of HR5, HD8 and
  HC2 stay documented expectations until a local credential load is approved.
- **For slice F:** a blacklisted or unresolved symbol stops the gate diagnostics downstream (gates
  1–12 `NOT_EVALUABLE`). **For slice H:** HL8 checks the LP arithmetic separately from the handoff,
  which refuses early.
- **From slice H**, the credential-free CLI (`cpmm-paper-evidence-handoff.ts`) loads one sealed
  result read-only: `--result-dir`, `--pool`, `--mint`, `--out`, and optionally `--context` and
  `--project-root`. It has no `--analysis-credentials` flag (an unknown flag is a usage error),
  loads no configuration, makes no request, and writes only `--out`: a new file (`wx`) outside
  `data/research` and every evidence directory read. Only an actual `..` segment leaves a directory:
  `data/research/..review/` is inside `data/research` (G–H fix-up). It exits `0` whenever a report is written. The
  loader supplies no market evidence and no RugCheck report (`rugCheckReport` null), and converts
  as of the verified `D`. HL8 runs the binding read and the exact re-check on their own; the sealed
  suite hashes the wallet and every `data/research` manifest before and after (HX2). The V4-R4
  golden runs in the guarded selection (O10), skipped there unless
  `V4_SEALED_RESULTS_PROJECT_ROOT` is set.
- **From slice G**, the §3.9 measurements exist as pure functions over synthetic inputs, in lamports,
  apart from the handoff: the core does not import them, and no measure becomes a strategy input
  (D10, D11, D21). They model the history set as the listed successful pre-subscription signatures,
  newest first, up to `H`; the V5 contract's 240-second floor and tracker accounting stay with V5
  (HC5). The deferred rows and the credentialed expectations stay as explicit `todo` entries, with
  a test that this section still states each expected value. G–H fix-up: the joined listing counts
  each signature once and refuses conflicting records (`*_LISTING_CONFLICT`), and a decoded
  transaction with no swap at `P` and `M` is `POLICY_PENDING_NO_TARGET`. Duplicate-retrieval fix-up:
  retrievals count each signature once as well, independent of input order; copies that disagree
  refuse every window they fall in (`*_RETRIEVAL_CONFLICT`), are never counted or listed in the gap,
  and are named in `retrievalConflictSignatures`. The tracker-versus-history choice stays with V5.
- **From slice F**, every report carries the diagnostics, A1 and A2. Strategy inputs appear only on
  `ACCEPTED`, and only synthetic evidence can be accepted: a real bundle refuses at S7 with
  `MARKET_SOURCE_UNDECIDED` until D2 is decided, and its diagnostics are all `NOT_EVALUABLE`.

## 6. What stays out

The following stay out of this design:

- Gate 11 threshold values and the buy-gate configuration (D5);
- parser admission (D6);
- coordinator, runner and daemon wiring;
- retest (D7);
- any market-data source (D2), and the market-input decisions D3, D4 and D9–D13;
- the V5 profile and its history retrievals (§3.9.6, D22): the design is accepted (contract revision 5), but implementation, a packet and adoption are not;
- exposing the pool-state adapter result on the verified LP path (F5);
- any capture or request;
- any store, consumer or display of the §3.8 report beyond writing it;
- any change to the quiet-window, no-target or failed-transaction policies (the refusal is kept, §8.38.73);
- the `90%` holder-burn requirement, the activity criteria and the request budgets.

## 7. Order

Revision 9 (Option C) puts the offline implementation before the first capture:

1. Review this design, the evidence-source review and the V5 contract, and decide D1–D23, or leave them at their defaults. **Done for revision 8's report-only rules (2026-12-09).** The V5 design was accepted at contract revision 5 (2026-12-09). D22's adoption and the V5 profile in code stay open. Any V5 profile needs its reviewed contract and its own packet before any use, and V4 stays the path for the first qualifying capture.
2. Implement the handoff and the matrix offline (§5.1). One local commit per slice; a push, a pull request and a merge are separate approvals.
3. An independent review of the implementation.
4. A reviewed V4 evidence capture: a separately approved packet on a pool with a plausible fit (the live-search pause is lifted separately), a live capture, a review of its credentialed verification, and then the handoff run on it and its report reviewed.
5. A separate decision on strategy wiring, only after step 4.
