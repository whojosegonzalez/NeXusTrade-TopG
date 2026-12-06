# Step 7 CPMM T3 Provider Requirements Contract (Revision 3, Design Only, For Review)

**Status**: design only, committed locally on top of `85969402fc68b28d0237e404937daca464792e16`
for review. Nothing here is implemented, approved or authorized for live use. No code, profile,
operator packet, credential load, provider request, socket, capture, wallet or historical-evidence
change is part of it. The V4 implementation and any provider capture are separate reviews. Every
existing qualification and admission flag stays literal `false` (Q's O4 is unchanged). V1, V2 and
V3 verification is preserved, and capture `cpmm-active-window-04` is not qualified retroactively.

**Revision 3** records the review of revision 2. Every rule in §0 is now resolved; §13 lists only
what implementation must still settle. The changes:

1. **Stops** (§5): the decision-state stop field and the `SESSION_STOPPED_BY_D` row are withdrawn.
   The real composition path shows they are not needed: a session stop terminates the connection
   owner synchronously, so a later capture is always refused (`EPOCH_NOT_OPEN`). A stop at or
   before capture therefore never coexists with a captured decision, and a stop after capture
   fails the run through the existing run failure. Provider `429` and redirect outcomes use the
   existing run failure and the recorded stop reason; without a decision the security role stays
   `ABSENT` and only retained-evidence diagnostics are reported.
2. **Completion at `D`** (§7, new): completion is bound to the ledger captured at `D` and
   cross-checked against the final sealed ledger, with tests for completion before and after
   capture in the same millisecond.
3. **Lanes and origins** (§4.2, §4.3): how the V4 composition enables the two lanes, and how
   setup pins the reviewed Solana Tracker origin before the key is attached. Caller-supplied
   provider base URLs (revision 2) are removed.
4. **Versions and policy** (§11): result manifest `4`, security evidence schema `2`, and exactly one
   recognized T3 policy.
5. **Strategy gate** (§12): a reviewed V4 evidence capture is required before strategy wiring
   relies on qualification.

It builds on:

- Stage 4a ([`cpmm-lp-security-evidence-step7-contract.md`](cpmm-lp-security-evidence-step7-contract.md)):
  `CpmmPaperSecurityContext.ts`, with `rugCheckRequirement: "UNDECIDED"`,
  `bundlerRequirement: "UNDECIDED"` and a literal `false` `securityRequirementsComplete` (§6.3).
- Stage 4b ([`cpmm-security-evidence-sealing-step7-stage4b-contract.md`](cpmm-security-evidence-sealing-step7-stage4b-contract.md)):
  `cpmm-security-evidence.ts`, which already defines the `RUGCHECK` and `BUNDLER` components
  (purposes `RUGCHECK_REPORT`, `SOLANA_TRACKER_BUNDLERS`, class `PROVIDER_JSON`).
- Stage 4c ([`cpmm-security-retrieval-budget-step7-stage4c-contract.md`](cpmm-security-retrieval-budget-step7-stage4c-contract.md)):
  profile V3, the `D` boundary (§3), evaluation at the recorded `D` (§8), ledger agreement (§10)
  and failure handling (§11).
- Q ([`cpmm-combined-qualification-step7-q-contract.md`](cpmm-combined-qualification-step7-q-contract.md)):
  rows 1 to 16 and open question O5.
- The accepted `PaperRequestSession.ts`, `CpmmPoolConnectionOwner.ts`, `PaperCandidateSecurityContext.ts`,
  `BuyGateTriggerService.ts` (Gate 11) and `PaperSolanaTrackerBundlerAdapter.ts`.

## 0. Resolved rules

| Id        | Rule                                                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T3-1**  | V4 paper qualification requires both RugCheck and Solana Tracker bundler evidence (§1).                                                                                                                                               |
| **T3-2**  | RugCheck evidence must carry all four Gate 11 fields; bundler evidence must carry the provider-reported `bundlerPct` (§2).                                                                                                            |
| **T3-3**  | Gate 11 thresholds stay in strategy integration (Z); Q requires evidence only (§2.3).                                                                                                                                                 |
| **T3-4**  | One shared session; `32` `SOLANA_RPC` attempts unchanged; one attempt per provider after a usable cutoff, in parallel with the LP checks; no retries (§4.1, §9).                                                                      |
| **T3-5**  | The V4 composition enables the two lanes only through the exact V4 profile, and only with a valid Solana Tracker credential (§4.2).                                                                                                   |
| **T3-6**  | Provider origins are fixed reviewed constants; setup checks the Solana Tracker origin before the key is attached, and the key goes only to that origin (§4.3).                                                                        |
| **T3-7**  | Provider `429` and redirect outcomes use the existing run failure and recorded stop reason; no new stop field. Without a captured decision the security role stays `ABSENT` and only retained-evidence diagnostics are reported (§5). |
| **T3-8**  | Completion by `D` is decided by the ledger captured at `D`, and the final sealed ledger must agree with it (§7).                                                                                                                      |
| **T3-9**  | Freshness is evaluated only at the recorded `D`; overshoot past `F` makes the flow `STALE_DATA`, which never qualifies (§8).                                                                                                          |
| **T3-10** | RugCheck HTTP ceiling `4,194,304` bytes; a provider body that cannot be stored is withheld for that component only (`WITHHELD_STORAGE_LIMIT`); the transaction recorder is unchanged (§10).                                           |
| **T3-11** | Result manifest `4`, security evidence schema `2`, exactly one recognized policy; V1 to V3 verification unchanged (§11).                                                                                                              |
| **T3-12** | `gate11Inputs` only on `QUALIFIED`; existing flags stay `false`; strategy wiring waits for a reviewed V4 evidence capture (§3.3, §12).                                                                                                |

## 1. Why both providers

Gate 11 (`BuyGateTriggerService`) on its final, security-qualified path
(`requireVerifiedHolders: true`) fails closed unless all five inputs are present and valid:

| Gate 11 input    | Only accepted source                                                           | Fail-closed reason if absent                     |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------------------------------ |
| `holdersCount`   | RugCheck report (`totalHolders`)                                               | `REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN` |
| `rugScore`       | RugCheck report (`score`)                                                      | `REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN` |
| `hasDangerRisk`  | RugCheck report (`risks[].level`)                                              | `REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN` |
| `top10HolderPct` | RugCheck report (`topHolders[0..9].pct`)                                       | `TOP_10_CONCENTRATION_UNKNOWN`                   |
| `bundlerPct`     | Solana Tracker bundlers (`initialPercentage`, via `adaptPaperBundlerSnapshot`) | `BUNDLER_CONCENTRATION_UNKNOWN`                  |

RugCheck never supplies bundler concentration, and Solana Tracker supplies nothing else Gate 11
reads, so requiring both makes a V4 `QUALIFIED` result carry exactly the evidence Gate 11 needs,
sealed at one `D`. It matches the AMM v4 pilot, which required "LP, mint/freeze authorities,
RugCheck and bundler evidence no older than 15 s" for each decision.

## 2. What is required

### 2.1 RugCheck: all four fields

The accepted path returns `AVAILABLE` whenever `validateRugCheckReportPayload` accepts the payload.
That validator always yields `rugScore` (finite, `>= 0`) and `hasDangerRisk` (boolean), but leaves
`holdersCount` undefined when `totalHolders` is not a non-negative safe integer, and
`top10HolderPct` undefined when `topHolders` is absent, empty, has an invalid entry or sums above 100. `AVAILABLE` alone therefore does not meet T3-2. V4 requires, on top of `AVAILABLE`
(unchanged, not reimplemented):

| Field            | Required form             | Missing or invalid                               |
| ---------------- | ------------------------- | ------------------------------------------------ |
| `rugScore`       | finite number `>= 0`      | `REQUIRED_FIELD_MISSING:RUGCHECK:rugScore`       |
| `hasDangerRisk`  | boolean                   | `REQUIRED_FIELD_MISSING:RUGCHECK:hasDangerRisk`  |
| `top10HolderPct` | finite number in `[0, 1]` | `REQUIRED_FIELD_MISSING:RUGCHECK:top10HolderPct` |
| `holdersCount`   | non-negative safe integer | `REQUIRED_FIELD_MISSING:RUGCHECK:holdersCount`   |

Every missing field is reported. The forms are the ones Gate 11's final path checks, so a field V4
accepts is a field Gate 11 accepts.

### 2.2 Bundler: provider-reported `bundlerPct`

V4 requires the accepted status `QUALIFIED_PAPER_PROXY`, whose `bundlerPct` is the adapter's
normalized `initialPercentage` in `[0, 1]`, and rechecks the form
(`REQUIRED_FIELD_MISSING:BUNDLER:bundlerPct` otherwise). Provenance stays
`PROVIDER_REPORTED_UNVERIFIED`. `currentHoldingPct` is recorded but is never a requirement or a
Gate 11 input.

### 2.3 Where the requirement is evaluated

- The policy (§11.2) is passed to Stage 4a by the V4 composition and sealed in the V4 bundle.
- Stage 4a, given the policy, adds `requirementCodes` (the §2.1 and §2.2 codes, and every required
  component that is not available) and computes
  `securityRequirementsComplete = lpAndAuthoritiesSatisfied && requirementCodes.length === 0`.
  Without a policy it returns today's aggregate byte for byte.
- Q requires evidence only: present, completed by `D` per §7, at most `15,000 ms` old at `D`, body
  read and stored, recomputation `REPRODUCED`, the accepted success status and the required
  fields. Q does **not** apply `maxRugScore`, `rejectDangerRisks`, `maxTop10HolderPct`, holder
  floors or bundler ceilings, and does not know the cohort. A `QUALIFIED` result can still fail
  Gate 11 in Z.

### 2.4 Classification in Q (V4)

| Stage 4a code (RugCheck or bundler)                                                                                                                                                      | Q class                     | Row |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --- |
| Component `ABSENT` (`NOT_REQUESTED`, `DECLINED`), `EVIDENCE_MISSING`                                                                                                                     | `MISSING_REQUIRED_EVIDENCE` | 8   |
| `COMPLETED_AFTER_DECISION` (including pending at capture, §7), `COMPLETION_TIME_MISSING`, `STALE_RETRIEVAL_EVIDENCE`, `RETRIEVAL_TIMES_INVALID`, `REQUEST_NOT_OK`, `RESPONSE_INCOMPLETE` | `MISSING_REQUIRED_EVIDENCE` | 9   |
| Body `WITHHELD` (including `WITHHELD_STORAGE_LIMIT`)                                                                                                                                     | `MISSING_REQUIRED_EVIDENCE` | 10  |
| `RESPONSE_NOT_JSON`, `FUTURE_DATED_EVIDENCE`, `RETRIEVAL_TIME_MISMATCH`, `REQUEST_IDENTITY_MISMATCH`                                                                                     | `EVIDENCE_UNUSABLE`         | 13  |
| `PAYLOAD_MINT_MISSING`, `PAYLOAD_MINT_MISMATCH`, `VALIDATION_REJECTED`, `PARSE_FAILED:*`, `ADAPTER_REJECTED:*`, `REQUIRED_FIELD_MISSING:*`                                               | `EVIDENCE_UNUSABLE`         | 13  |
| `AVAILABLE` with all four fields; `QUALIFIED_PAPER_PROXY` with `bundlerPct`                                                                                                              | usable                      | 16  |

No provider code is `REQUIREMENT_FAILED` (row 14). An unlisted code is `UNCLASSIFIED` in row 13,
and Q17's scan extends to both provider status unions and the new codes.

### 2.5 Rows

- Row 1 accepts manifest versions `3` and `4`.
- Version `3`: rows 1 to 15 exactly as today; `REQUIREMENTS_UNDECIDED` stays the best status.
- Version `4`: row 15 does not apply. Row 16 (`QUALIFIED`) applies when no row 1 to 14 does,
  every part is `ok`, scoped status is `ESTABLISHED`, and `lpAndAuthoritiesSatisfied` and
  `securityRequirementsComplete` are both `true`.
- No row is added. Session stops reach Q through the existing rows (§5).

## 3. Exposing the recomputed values for Gate 11

### 3.1 Claim (security evidence schema `2`)

Today's claim records each provider part as `{ status, code, available, provenance }` with timing
only, so a verifier cannot expose metrics. Schema `2` adds:

- `rugCheck.metrics`: `{ rugScore, hasDangerRisk, top10HolderPct, holdersCount }`, each the value
  or `null` when absent (no default);
- `bundler.bundlerPct` and `bundler.currentHoldingPct` (`null` when absent);
- `aggregate.policy`, `aggregate.requirementCodes` and the computed
  `securityRequirementsComplete`.

The verifier recomputes Stage 4a from the sealed bytes, the sealed `D`, floor and capture ledger
(§7.2), and compares every field (`sameJson`); a difference is a `MISMATCH`, which Q maps to
row 3 or row 5.

### 3.2 Scoped result

The V4 scoped result adds `rugCheck` and `bundler` parts in the form of the LP and authority parts
(`status`, `code`, `basis`, `available`), `null` unless the basis is `FULL`, and reports the
recomputed policy values in place of the literal `UNDECIDED` fields. Values come only from
`recomputation.recomputed`, never from `sealedClaims`.

### 3.3 The Q report's `gate11Inputs`

`null` unless the status is `QUALIFIED`. Otherwise:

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
  requireVerifiedHolders: true;
  thresholdsApplied: false;
  strategyGateAdmitted: false;
}
```

The five value names are Gate 11's `marketContext` keys. `currentHoldingPct` is absent. The CLI
prints them in the `qualification` section and on a `[VERIFY] Gate 11 inputs:` line for
`QUALIFIED` results only; exit codes are unchanged. Nothing calls Gate 11, and the existing flags
(`qualificationEligible`, `paperQuietStreamQualified`, `paperActiveWindowQualified`,
`isPaperQualified` and the false-flag sets of each verifier) stay literal `false`.

## 4. Retrieval

### 4.1 Dispatch

- Right after the enumeration returns a usable cutoff and before the first readiness poll, the V4
  helper calls `session.dispatch` four times without awaiting: the LP batch and the mint account
  (`SOLANA_RPC`, as V3), the RugCheck report (`RUGCHECK`) and the bundlers request
  (`SOLANA_TRACKER`), all owner `SECURITY`.
- Each lane is its own chain in the shared session, so both provider calls dispatch at once, in
  parallel with the LP checks; neither waits for the `2,500 ms` RPC pacing or for LP results. No
  `SOLANA_RPC` attempt is used by a provider call.
- One attempt per provider lane: never queued behind another call on its lane, never retried. A
  second dispatch would be refused `RUGCHECK_ATTEMPT_CEILING_REACHED` or
  `SOLANA_TRACKER_ATTEMPT_CEILING_REACHED`.
- An unusable enumeration dispatches nothing (`ABSENT`, `NOT_REQUESTED`).
- Readiness waits for all four tracked calls to settle, still bounded by `F`, never extended.

### 4.2 How the V4 composition enables the two lanes

The run core passes `limits.session` to the shared `PaperRequestSession`; a lane with
`maxAttempts: 0` refuses every dispatch. V4 enables the two lanes only through those limits, and
the composition only accepts them together with everything they need:

| Step                     | V4 rule                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile recognition      | `isV4Limits`: `cpmmActiveWindowProfileSha256(limits)` equals that of `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4`, exactly as V3 is recognized today                                                                                                                                                                                                               |
| Profile relations        | `checkCpmmActiveWindowProfile` for V4: the V3 `SOLANA_RPC` relations (`reservedAttempts = 10`, `32 >= 10 + 22`), `RUGCHECK` and `SOLANA_TRACKER` exactly `1`, `DEXSCREENER` `0`, `maxHttpAttempts = 32 + 1 + 1 = 34`                                                                                                                                                  |
| Setup refusals           | The existing `SECURITY_REQUIRES_PROFILE_V3` keeps its code and now admits V4 limits too, so V1/V2 refusals are unchanged; new: `PROFILE_V4_REQUIRES_SECURITY_RETRIEVAL`; `PROVIDER_CREDENTIAL_REQUIRES_PROFILE_V4` (a provider credential with V1 to V3); `PROFILE_V4_REQUIRES_PROVIDER_CREDENTIAL`; `PROVIDER_CREDENTIAL_INVALID`; `PROVIDER_ORIGIN_MISMATCH` (§4.3) |
| Enabled state            | `providersEnabled = isV4Limits` after every check passes; the helper dispatches provider calls only when it is `true`                                                                                                                                                                                                                                                 |
| V1 to V3                 | Unchanged: provider lanes `0`; a V3 run takes no provider credential and builds no provider request                                                                                                                                                                                                                                                                   |
| Bundle verification (V4) | `RUGCHECK_REPORT` only on `RUGCHECK`, `SOLANA_TRACKER_BUNDLERS` only on `SOLANA_TRACKER`, owner `SECURITY`, at most one each; any other owner or purpose on a provider lane fails the role                                                                                                                                                                            |
| Profile verification     | The recorded label `PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4` and complete limits, for every version `4` result (`PROFILE_LABEL`, `PROFILE_LIMITS`)                                                                                                                                                                                                              |

### 4.3 Origins and the Solana Tracker key

- **Fixed origins.** `CPMM_RUGCHECK_ORIGIN = "https://api.rugcheck.xyz"` and
  `CPMM_SOLANA_TRACKER_ORIGIN = "https://data.solanatracker.io"`, the origins already reviewed in
  the repository (`SOLANA_TRACKER_DATA_API_BASE_URL` in the bundler capture tool, which allows no
  production override). They are defined in the composition, not imported from the capture tool,
  which imports the environment loader; a test checks they are equal. No caller-supplied base URL
  exists in V4 (revision 2's endpoint options are removed); tests inject `fetchFn`, never a URL.
- **Setup order**, before any session is opened:
  1. Recognize the V4 profile (§4.2).
  2. Build both request URLs from the constants with `new URL(path, origin)` for the fixed paths
     `/v1/tokens/{mint}/report` and `/tokens/{mint}/bundlers`, the mint being the validated target.
  3. Check each URL: `protocol === "https:"`, `origin` equal to its constant, no username,
     password, search or hash, and the path equal to the template with the mint. Any failure:
     `PROVIDER_ORIGIN_MISMATCH`, no request.
  4. Only then accept the Solana Tracker key from the composition's credential input: a string of
     printable ASCII without whitespace, length bounded, otherwise `PROVIDER_CREDENTIAL_INVALID`.
     The key is added to `credentials.additional` (so the sealers and residue scans redact it)
     before any request is made.
  5. Build the bundlers request headers `{ Accept: "application/json", "x-api-key": key }` once,
     for the checked URL only. The RugCheck request carries no key.
- **Containment.** The key is attached only to the `SOLANA_TRACKER` lane's single request to the
  checked URL. The session never follows redirects (`redirect: "manual"`), so the key cannot be
  forwarded. URLs and headers are never recorded in the ledger, the observation evidence or the
  security bundle.

## 5. Provider `429` and redirect outcomes

### 5.1 The real composition path

- `PaperRequestSession` stops on the first HTTP `429` on any lane (from the status, before any
  body read: `HTTP_429_RECEIVED`) and on any redirect (`HTTP_REDIRECT_REJECTED`). The provider's
  own ledger entry keeps the error, `httpStatus` and real `completedAtMs`; in-flight requests on
  every lane are aborted (`REQUEST_ABORTED`) and later ones are refused
  (`REQUEST_SESSION_STOPPED`). `stopReason` and `stoppedAtMs` are recorded.
- `session.stop()` calls its stop listeners synchronously. The connection owner's listener runs
  `advance()`, which reads the stop reason and terminates the owner with `SESSION_STOPPED`
  synchronously.
- The capture refuses with `EPOCH_NOT_OPEN` when the owner's readiness snapshot shows `settled`,
  `intakeStopped` or a non-null `terminalCause`, checked in the same synchronous block as the
  clock read that sets `D`.
- Provider calls are dispatched after the enumeration, which starts at `E = tAck + 65,000 ms` and
  has a `30,000 ms` deadline, so roughly `65` to `95 s` into a `300 s` observation; they settle
  within the `10,000 ms` request timeout, so a provider `429` or redirect always arrives while the owner is
  still observing. A terminal owner cause other than `OBSERVATION_COMPLETED` fails the run
  (`firstFailure` `{ stage: "OBSERVATION", code: "SESSION_STOPPED" }`).

So a stop and a captured decision coexist only when the stop came after the capture. A
decision-state stop field would always be `null` on a captured decision and is not added.

### 5.2 How the outcomes surface

| When the stop happens                                         | Run and result (existing fields)                                                                                                                                                                                                                  | Security role                                                                | Q                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Before capture (including the same millisecond, stop first)   | No decision. `run.status` `FAILED`, `run.firstFailure` `OBSERVATION`/`SESSION_STOPPED`, `run.sessionStopReason`, `run.ownerTerminal`; outcome `DECISION_NOT_CAPTURED` (`EPOCH_NOT_OPEN` or the hook's end) or `OBSERVATION_ENDED_BEFORE_DECISION` | `ABSENT`, `DECISION_NOT_CAPTURED`: no Stage 4a evaluation, no bundle         | As for any result without a captured decision today; no provider reason, because no provider evidence is sealed            |
| After capture (including the same millisecond, capture first) | Decision kept. `run.status` `FAILED`, so the outcome is `DECIDED_REFUSED` with `firstFailure` `VERIFICATION`/`RUN_NOT_SUCCEEDED`; `run.sessionStopReason` recorded                                                                                | Evaluated at `D` and sealed as V3 does; the provider entry carries its error | Row 6 (flow not eligible), plus row 9 for each affected component (`...:ERROR:HTTP_429_RECEIVED`, `...:NOT_COMPLETE_BY_D`) |

**Diagnostics without a decision** are limited to what the retained evidence supports: the
result's recorded run fields (`status`, `firstFailure`, `sessionStopReason`, `ownerTerminal`,
`phases.captureRefusal`, `attemptsByPurpose`) and, when the observation evidence is sealed, its
session-ledger window, which retains the provider entry's `lane`, `purpose`, `dispatchedAtMs`,
`completedAtMs`, `httpStatus` and `error`. No Stage 4a code, provider body, metric or Q component
reason is produced or inferred. The CLI prints these recorded fields only.

## 6. Late and missing evidence

| Event                                          | Recorded                                                              | Stage 4a at the recorded `D`                                  | Q reason (row)                                                   |
| ---------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| Enumeration unusable                           | No provider dispatch; no decision                                     | Not evaluated                                                 | As for any uncaptured decision today                             |
| Refused by a ceiling                           | No ledger entry; `ABSENT`, `DECLINED`                                 | `EVIDENCE_MISSING`                                            | `...:<component>:DECLINED` (8)                                   |
| Pending in the capture ledger, completes later | Capture entry pending; final entry with real `completedAtMs` (`>= D`) | `COMPLETED_AFTER_DECISION` (§7)                               | `...:<component>:NOT_COMPLETE_BY_D` (9)                          |
| Timeout (`10,000 ms`), network error, abort    | Entry with `error`; body `NOT_READ`                                   | `REQUEST_NOT_OK` / `RESPONSE_INCOMPLETE`                      | `...:<component>:ERROR:<error>` (9)                              |
| `429` or redirect                              | §5                                                                    | §5                                                            | §5                                                               |
| Other non-2xx status                           | Entry and body retained                                               | `REQUEST_NOT_OK`                                              | `...:<component>:REQUEST_NOT_OK` (9)                             |
| Declared or streamed size over the lane limit  | `RESPONSE_TOO_LARGE`; `NOT_READ` or `PARTIAL_OVERFLOW` withheld whole | `RESPONSE_INCOMPLETE`                                         | `...:BODY_NOT_READ` (9) or `...:BODY_WITHHELD` (10)              |
| Body not storable (§10.3)                      | Payload `WITHHELD` with its reason                                    | Not recomputable from storage                                 | `...:<component>:BODY_WITHHELD` (10)                             |
| Unindexed mint, invalid payload                | Body retained                                                         | `VALIDATION_REJECTED`, `PARSE_FAILED:*`, `ADAPTER_REJECTED:*` | `EVIDENCE_UNUSABLE:<part>:<code>` (13)                           |
| A required field absent                        | Body retained                                                         | `AVAILABLE`, `requirementCodes` set                           | `EVIDENCE_UNUSABLE:RUGCHECK:REQUIRED_FIELD_MISSING:<field>` (13) |
| Dispatched but no observer evidence            | No evaluation, no seal (Stage 4c §8.3)                                | Not evaluated                                                 | Row 7 as today                                                   |

Nothing late or missing can pass.

## 7. Completion bound to the ledger captured at `D`

### 7.1 Why

The capture reads `D` and then the session ledger (`getLedgerSince`) in one synchronous block, and
seals that ledger in the decision state (`sessionEntries`). A request whose response finishes in a
later task of the same millisecond gets `completedAtMs === D` in the final ledger although it was
pending when the decision was taken. Judging completion from the final ledger alone would accept
it as complete by `D` (Stage 4a's check is inclusive); the capture ledger shows it was not.

### 7.2 Rule (V4, every `SECURITY` entry)

- **Complete by `D`** means: the entry is in the capture ledger with `completedAtMs` non-null and
  `<= D`. An entry pending in the capture ledger is **not** complete by `D`, whatever its final
  `completedAtMs`.
- **Runtime**: the V4 composition passes Stage 4a each component's timing with a
  `completedAtCapture` boolean from the capture ledger. Stage 4a (V4 policy only) reports
  `COMPLETED_AFTER_DECISION` when it is `false`. Without a policy, Stage 4a ignores the field and
  behaves as today.
- **Sealing**: schema `2` seals `captureLedger`, the capture-ledger entries for the `SECURITY`
  purposes (`seq`, `lane`, `owner`, `purpose`, `requestedIdentity`, `dispatchedAtMs`,
  `completedAtMs`, `httpStatus`, `bodyComplete`, `error`), copied from the decision state.
- **Verification** (three-way):
  1. Stage 4b recomputes `completedAtCapture` from the sealed `captureLedger` and compares the
     claim.
  2. The result verifier checks that the sealed `captureLedger` equals the decision state's
     `sessionEntries` for those `seq` values, field for field (`CAPTURE_LEDGER_MISMATCH:<seq>`
     fails the role).
  3. Each final sealed ledger entry must equal its capture entry, or be a legitimate transition
     from pending: `completedAtMs` set and `>= D`, with `httpStatus`, `bodyComplete` and `error`
     filled (Stage 4c §10.3). An entry complete at capture that differs later, a final
     `completedAtMs < D` for an entry pending at capture fails the role
     (`CAPTURE_LEDGER_TRANSITION:<seq>`). A `SECURITY` entry dispatched after `D` stays Q row 5
     (`SECURITY_DISPATCH_OUTSIDE_DECISION`), as today.
- LP and mint get the same rule in V4. V3 keeps its current behavior; the same-millisecond case is
  a documented V3 limitation, not changed.

### 7.3 Same-millisecond cases (tests T3-D01 and T3-D02)

| Order inside millisecond `t`                                | Capture ledger      | Final ledger        | Result                                                                         |
| ----------------------------------------------------------- | ------------------- | ------------------- | ------------------------------------------------------------------------------ |
| Provider completes, then the poll captures with `D = t`     | `completedAtMs = t` | `completedAtMs = t` | Complete by `D` (inclusive); usable                                            |
| The poll captures with `D = t`, then the provider completes | pending             | `completedAtMs = t` | `COMPLETED_AFTER_DECISION`; row 9; legitimate transition, so the role verifies |

## 8. Freshness at the recorded `D`, including timer overshoot

- Every component is evaluated at the recorded `D` (Stage 4c §8.2), never at a later finalization
  time; the verifier recomputes at the sealed `D`.
- Provider dispatch is at `d >= R` (the cutoff's retrieval time). Without overshoot
  `D <= F = R + 15,000`, so `D - d <= 15,000` by construction; Stage 4a still checks it.
- **Overshoot**: the run has no timer at `F`; a late poll can capture `D > F`. The flow is then
  `STALE_DATA` (row 6). A provider can still be fresh by itself or be `STALE_RETRIEVAL_EVIDENCE`;
  either way Q never combines a stale flow with fresh security evidence.
- Cancellation at `D` does not touch provider calls (never queued). One in flight at `D` is
  pending in the capture ledger (§7) and settles within the request timeout, the `2,000 ms` settle
  wait or the session stop at the observation snapshot.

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

Pacing is inert at one attempt; the values are the accepted defaults for those lanes.

### 9.2 External cost per run

| Provider       | Requests per V4 run                              | Credential | Documented quota                     |
| -------------- | ------------------------------------------------ | ---------- | ------------------------------------ |
| Solana RPC     | at most `32` (as V3)                             | RPC URLs   | as today                             |
| RugCheck       | exactly `1` after a usable cutoff, otherwise `0` | none       | none documented; no SLA              |
| Solana Tracker | exactly `1` after a usable cutoff, otherwise `0` | API key    | 2,500 per month, 3 per second (Free) |

## 10. Limits and storage, accounted separately

### 10.1 HTTP layer (session lanes)

| Lane             | `maxResponseBytes`                                             | Over the limit                                                                                                          |
| ---------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `RUGCHECK`       | `4,194,304` (kept; reports over 1 MiB were observed on AMM v4) | Declared `content-length` over: `RESPONSE_TOO_LARGE`, `NOT_READ`; streamed overflow: `PARTIAL_OVERFLOW`, withheld whole |
| `SOLANA_TRACKER` | `1,048,576`                                                    | The same                                                                                                                |
| `SOLANA_RPC`     | `262,144` (unchanged)                                          | Unchanged                                                                                                               |

Request timeout `10,000 ms` on every lane, unchanged.

### 10.2 Composition capture

`captureCpmmSecurityExchange` copies bodies up to Stage 4b's `maxBodyBytes` (`8 MiB`), which admits
both provider ceilings. No change.

### 10.3 Security-bundle storage (Stage 4b)

| Check                                 | Limit                               | Outcome                                                  |
| ------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| UTF-8 JSON, no duplicate keys         | `500,000` nodes, depth `64`         | `WITHHELD_NOT_JSON`                                      |
| Base64-string scan                    | `4,096` candidates, `4 MiB` decoded | `WITHHELD_SCAN_INCONCLUSIVE`                             |
| Sanitizer                             | credential residue                  | `REDACTED` or `WITHHELD_SANITIZER`                       |
| Rendered `exchanges/<component>.json` | `maxFileBytes` `8 MiB`              | Today `FILE_LIMIT` refuses the whole seal; V4: see below |
| All files                             | `maxBundleBytes` `64 MiB`           | `BUNDLE_BYTE_LIMIT` refuses the whole seal               |

- **Per-component withholding (kept).** The stored payload is a UTF-8 string inside a JSON file,
  so escaping can roughly double a body. V4 adds a pre-render check: a provider response whose
  rendered exchange file would exceed `maxFileBytes` is stored `WITHHELD` with
  `WITHHELD_STORAGE_LIMIT`, keeping `originalBytes` and `originalSha256`. Only that component is
  affected (row 10); LP and mint evidence are sealed. The worst-case V4 bundle (two `256 KiB` RPC
  bodies, two provider files at `8 MiB`, metadata) stays under `64 MiB`.
- **Scan risk.** Base58 addresses of 44 characters (base64 alphabet, length a multiple of 4)
  decode as canonical base64, so a report with more than `4,096` of them is
  `WITHHELD_SCAN_INCONCLUSIVE` (row 10). How often real reports reach this is not measured.

### 10.4 Transaction recorder (unchanged)

The observation recorder stores bodies only for transaction-purpose exchanges
(`CPMM_TX_PURPOSE`); every other exchange, including both provider calls, is counted by
`lane|owner|purpose` (at most `64` keys). The adapter's evidence recorder ignores other purposes
too. The provider calls add two counted keys and no stored bytes, so `recorder` and
`evidenceRecorder` limits stay as in V3.

## 11. Versions and the recognized policy

### 11.1 Versions

| Artifact          | V1 / V2               | V3                                          | V4                                                                         |
| ----------------- | --------------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| Result manifest   | `1` / `2`             | `3`, `SECURITY` role                        | **`4`**, `SECURITY` role; profile V4                                       |
| Decision state    | unchanged             | unchanged                                   | unchanged (no stop field, §5)                                              |
| Security evidence | none                  | schema `1`, no policy                       | **schema `2`**: the policy, claim with metrics, `captureLedger`            |
| Stage 4a          | none                  | literal `UNDECIDED`, `false`                | policy values, `requirementCodes`, computed `securityRequirementsComplete` |
| Q                 | `qualification: null` | rows 1 to 15; best `REQUIREMENTS_UNDECIDED` | rows 1 to 14 and 16; `gate11Inputs` on `QUALIFIED`                         |

Verification dispatches on the sealed versions, never on current code. A version `4` result must
link a schema `2` bundle and a version `3` result a schema `1` bundle; any other pairing fails the
role (`SECURITY_SCHEMA_VERSION_MISMATCH`). V1 to V3 code paths keep their inputs and outputs, and
the historical captures verify with identical output.

### 11.2 The one recognized policy

```ts
CPMM_T3_REQUIREMENT_POLICY_V1 = {
  id: "CPMM_T3_REQUIREMENT_POLICY_V1",
  rugCheck: "REQUIRED",
  bundler: "REQUIRED",
  rugCheckFields: ["holdersCount", "hasDangerRisk", "rugScore", "top10HolderPct"],
  bundlerFields: ["bundlerPct"],
  thresholds: "STRATEGY_INTEGRATION",
};
```

A schema `2` bundle must carry exactly this value: its canonical JSON (sorted keys, arrays in the
listed order) must equal the constant's. A missing policy, an unknown `id`, a subset, a superset or
any changed value fails the role (`SECURITY_POLICY_UNRECOGNIZED`). A schema `1` bundle must not
carry a policy.

## 12. Credentials, flags and the strategy gate

- RugCheck needs no key. The Solana Tracker key is handled as §4.3; neither key nor URL is
  recorded. Stage 4c C7 ("V3 loads no new credential") stays true for V3.
- Development stays offline: tests inject `fetchFn` and fakes; no real key, `.env` read, provider
  request or socket.
- Existing flags stay literal `false` in every version (§3.3); Q's O4 is unchanged.
- **Strategy gate**: strategy wiring (Z) must not rely on V4 `QUALIFIED` or read `gate11Inputs`
  until a reviewed V4 evidence capture exists: a V4 operator packet approved on its own, a live
  capture under it, and a review of its verified result, including provider availability, field
  completeness, the scan outcome on real reports and the observed `QUALIFIED` rate. Until then
  `gate11Inputs` is report-only.

## 13. Left to implementation (not rule changes)

1. The exact field name and placement of `completedAtCapture` in Stage 4a's timing input.
2. The key's length bound for `PROVIDER_CREDENTIAL_INVALID`.
3. The error-code spellings introduced here (`CAPTURE_LEDGER_MISMATCH`, `CAPTURE_LEDGER_TRANSITION`,
   `SECURITY_POLICY_UNRECOGNIZED`, `SECURITY_SCHEMA_VERSION_MISMATCH`, the setup refusals), to be
   fixed in the implementation contract.
4. Unchanged from Q: O4.

## 14. Proposed offline acceptance tests

Synthetic only, offline guard, injected `fetchFn`, fake timers; no network, environment, `.env`,
`data/`, wallet or `.tmp/review-*` access. A real `PaperRequestSession` and connection owner
wherever a case involves stops or capture ordering.

| Id     | Case                                                                                                              | Expected                                                                                                                                                                                                                                                 |
| ------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-P01 | V4 profile values and relations; V1 to V3 profiles unchanged                                                      | `34 = 32 + 1 + 1`; providers exactly `1`; DexScreener `0`; V3 deep-equal to today                                                                                                                                                                        |
| T3-P02 | Setup refusals: provider credential with V3; V4 without a credential; invalid credential; V4 without security     | The §4.2 codes; nothing dispatched; no session opened                                                                                                                                                                                                    |
| T3-O01 | Origins equal the reviewed constants; a test seam that alters an origin, protocol, path, search or userinfo       | `PROVIDER_ORIGIN_MISMATCH` before the key is read; no request                                                                                                                                                                                            |
| T3-O02 | Header placement                                                                                                  | `x-api-key` only on the single `SOLANA_TRACKER` request to the checked URL; none on RugCheck or RPC; the key in `credentials.additional` before the first dispatch                                                                                       |
| T3-R01 | Usable cutoff: dispatch order and lanes                                                                           | Four `SECURITY` dispatches before the first poll; providers at `d >= R`, not delayed by RPC pacing; `SOLANA_RPC` count equals V3 for the same script                                                                                                     |
| T3-R02 | Unusable enumeration                                                                                              | No provider dispatch or ledger entry                                                                                                                                                                                                                     |
| T3-R03 | Second provider dispatch through a test seam                                                                      | `<LANE>_ATTEMPT_CEILING_REACHED`; no retry anywhere                                                                                                                                                                                                      |
| T3-Q01 | Genuine V4 run, flow eligible, LP and authorities satisfied, both providers usable with all fields                | `QUALIFIED`; `gate11Inputs` equals the scripted values; flags `false`                                                                                                                                                                                    |
| T3-Q02 | As Q01 with `holdersCount`, then `top10HolderPct` missing                                                         | `NOT_QUALIFIED`, `EVIDENCE_UNUSABLE:RUGCHECK:REQUIRED_FIELD_MISSING:<field>`; `gate11Inputs` `null`                                                                                                                                                      |
| T3-Q03 | Gate 11-failing values (score 900, danger, top-10 0.9, bundler 0.95)                                              | Still `QUALIFIED`; values exposed unchanged                                                                                                                                                                                                              |
| T3-Q04 | Every provider status in §2.4, one fixture each                                                                   | The listed row and reason; Q17 covers both unions and the new codes                                                                                                                                                                                      |
| T3-S01 | RugCheck `429` before capture                                                                                     | Owner `SESSION_STOPPED`; capture refused `EPOCH_NOT_OPEN` or hook ended; `run.firstFailure` `OBSERVATION`/`SESSION_STOPPED`; `sessionStopReason` `HTTP_429_RECEIVED`; role `ABSENT` `DECISION_NOT_CAPTURED`; no bundle; Q as for any uncaptured decision |
| T3-S02 | `429` in the same millisecond as `D`: stop first, then the poll                                                   | As S01: capture refused; no decision                                                                                                                                                                                                                     |
| T3-S03 | `429` in the same millisecond as `D`: capture first, then the stop                                                | Decision kept; outcome `DECIDED_REFUSED` (`RUN_NOT_SUCCEEDED`); bundle sealed; provider pending at capture; Q row 6 and row 9                                                                                                                            |
| T3-S04 | Solana Tracker `429` after `D`                                                                                    | As S03 with `completedAtMs > D`                                                                                                                                                                                                                          |
| T3-S05 | Redirect (`302`, opaque redirect, `redirected` response) from each provider, before and after capture             | As S01 and S03 with `HTTP_REDIRECT_REJECTED`; never followed; the key never sent elsewhere                                                                                                                                                               |
| T3-S06 | Diagnostics without a decision                                                                                    | Only the recorded run fields and the sealed observation session-ledger entry; no Stage 4a code, metric or Q provider reason                                                                                                                              |
| T3-D01 | Provider completes, then capture, same millisecond                                                                | Capture ledger `completedAtMs = D`; complete by `D`; usable                                                                                                                                                                                              |
| T3-D02 | Capture, then provider completes, same millisecond                                                                | Capture ledger pending; final `completedAtMs = D`; `COMPLETED_AFTER_DECISION`; row 9; role verifies (legitimate transition)                                                                                                                              |
| T3-D03 | Tamper: sealed `captureLedger` edited to show D02's entry complete, resealed                                      | `CAPTURE_LEDGER_MISMATCH`; role fails                                                                                                                                                                                                                    |
| T3-D04 | Tamper: final ledger entry complete at capture altered; final `completedAtMs < D` for an entry pending at capture | `CAPTURE_LEDGER_TRANSITION`; role fails                                                                                                                                                                                                                  |
| T3-L01 | Provider timeout and network error                                                                                | `...:ERROR:<error>` (row 9); other components unchanged                                                                                                                                                                                                  |
| T3-T01 | Overshoot `D = F + 400 ms`, providers complete by `D`                                                             | Flow `STALE_DATA` (row 6); providers evaluated at the recorded `D`; never `QUALIFIED`                                                                                                                                                                    |
| T3-T02 | `D = F` exactly, provider completion at `D` before capture                                                        | Accepted; `QUALIFIED` when everything else holds                                                                                                                                                                                                         |
| T3-B01 | RugCheck declared size over `4 MiB`; streamed overflow                                                            | `NOT_READ` (row 9); `PARTIAL_OVERFLOW` withheld whole (row 10)                                                                                                                                                                                           |
| T3-B02 | Complete quote-dense RugCheck body under `4 MiB` whose rendered file exceeds `8 MiB`                              | `WITHHELD_STORAGE_LIMIT` for RugCheck only; seal succeeds; LP and mint verified; row 10                                                                                                                                                                  |
| T3-B03 | RugCheck report with more than `4,096` 44-character address strings                                               | `WITHHELD_SCAN_INCONCLUSIVE`; row 10; seal succeeds                                                                                                                                                                                                      |
| T3-B04 | Transaction recorder with both provider exchanges                                                                 | Two counted keys, no stored bodies; recorder limits equal V3                                                                                                                                                                                             |
| T3-V01 | Claim tamper: one metric or `bundlerPct` changed and resealed                                                     | `MISMATCH`; Q row 3 or 5; `gate11Inputs` `null`                                                                                                                                                                                                          |
| T3-V02 | Ledger tamper: provider purpose on the wrong lane, a second provider entry, a provider lane used by `FLOW`        | Role fails                                                                                                                                                                                                                                               |
| T3-V03 | Policy: missing, unknown `id`, subset, superset, one changed value; a policy in a schema `1` bundle               | `SECURITY_POLICY_UNRECOGNIZED`; role fails                                                                                                                                                                                                               |
| T3-V04 | Version pairing: manifest `4` with schema `1`; manifest `3` with schema `2`                                       | `SECURITY_SCHEMA_VERSION_MISMATCH`; role fails                                                                                                                                                                                                           |
| T3-C01 | Key or origin echoed inside a provider body                                                                       | `REDACTED` or withheld; residue scan clean; the key in no file, ledger or CLI output                                                                                                                                                                     |
| T3-H01 | V1 to V3 compatibility                                                                                            | Scripted V1/V2/V3 windows byte-identical before and after; captures 01 to 04 verify identically; V3 Q output unchanged                                                                                                                                   |
| T3-CLI | `--profile v4` plan; `[VERIFY] Gate 11 inputs:` only on `QUALIFIED`; no-decision diagnostics                      | Plan shows the four lanes and `34`; exit codes as V3; the line absent for other statuses; stop diagnostics from recorded fields only                                                                                                                     |

## 15. Limitations

- Provider availability, field completeness and the scan outcome on real CPMM reports are
  unmeasured; T3 makes them qualification dependencies (hence the strategy gate, §12).
- The bundler value is a provider-reported launch-allocation proxy, not current holdings.
- RugCheck has no documented quota or SLA.
- `QUALIFIED` does not mean Gate 11 passes; thresholds and the cohort stay in Z.
- One attempt per provider means no recovery from a transient failure inside a run.
- A provider `429` or redirect stops the shared session and fails the run, including flow
  retrievals still in flight.
- The same-millisecond completion case stays as it is for V3 results.
