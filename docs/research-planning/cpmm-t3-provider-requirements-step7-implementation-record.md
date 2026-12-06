# Step 7 CPMM T3 Provider Requirements: Implementation Record (V4, Offline)

Implements revision 3 of `cpmm-t3-provider-requirements-step7-contract.md` on top of `bdee313`.
Offline only:

- synthetic credentials and an injected `fetchFn`;
- no live capture, provider request, socket, `.env` read or operator packet;
- `PAPER_SIMULATION` only, with every qualification and admission flag `false`.

This record fixes what §13 left to implementation and lists every place the implementation departs
from, or adds to, the contract's text.

## 1. §13 resolutions

### 1.1 `completedAtCapture` placement (§13 item 1)

- **Provider components (Stage 4a timing input).** `CpmmComponentTiming` gains an optional
  `completedAtCapture?: boolean` (`CpmmPaperSecurityContext.ts`).
- **LP batch.** The LP batch has no per-component timing object, so its flag is
  `CpmmPaperSecurityEvidence.lpCompletedAtCapture?: boolean`.
- **Who sets it.** Stage 4b sets both from the sealed capture ledger (`schema.captureLedger`).
  An entry counts as complete at capture when it has `completedAtMs <= D`.
- **When it applies.** Only under the recognized V4 policy is a value other than `true`
  `COMPLETED_AFTER_DECISION`. Without a policy (V3), the field is ignored and the output is
  byte-identical to before.

### 1.2 Key length bound (§13 item 2)

- **Constant.** `CPMM_PROVIDER_CREDENTIAL_MAX_CHARS = 256`
  (`cpmm-active-window-composition.ts`).
- **Accepted key.** 6 to 256 characters of printable ASCII with no whitespace
  (`/^[\x21-\x7E]+$/`). The lower bound is the shared secret minimum `CPMM_MIN_SECRET_CHARS = 6`
  (`RaydiumCpmmTransactionSourceAdapter.ts`). It is the same bound the run applies to every secret
  (`SECRETS_INVALID`) and the sanitizer's derivation applies to supplied secrets. Review fix
  (§7.1): `62c0702` accepted 1 to 5 characters at setup, which the run would then refuse.
- **Refusal.** Anything else is `PROVIDER_CREDENTIAL_INVALID`. The refusal comes before any
  session is opened or any dispatch is made, and the value is never echoed.

### 1.3 Error-code spellings (§13 item 3)

**Stage 4b and verify:**

- `CAPTURE_LEDGER_MISMATCH:<seq>`
- `CAPTURE_LEDGER_TRANSITION:<seq>`
- `CAPTURE_LEDGER_INVALID`
- `CAPTURE_LEDGER_UNAVAILABLE`, `CAPTURE_LEDGER_UNREADABLE`
- `SECURITY_POLICY_UNRECOGNIZED`
- `SECURITY_SCHEMA_VERSION_MISMATCH`
- `SECURITY_PROFILE_INVALID`
- `PROVIDER_LANE_OWNER:<seq>`
- the `SEAL_REFUSED:` prefix

**Composition setup refusals (§4.2):**

- `PROFILE_V4_REQUIRES_SECURITY_RETRIEVAL`
- `PROVIDER_CREDENTIAL_REQUIRES_PROFILE_V4`
- `PROFILE_V4_REQUIRES_PROVIDER_CREDENTIAL`
- `PROVIDER_CREDENTIAL_INVALID`
- `PROVIDER_ORIGIN_MISMATCH`
- `REQUIREMENT_POLICY_UNRECOGNIZED`
- `PROFILE_INSUFFICIENT:PROVIDER_LANES`

**Runner:**

- `LIMITS_INVALID:PROVIDER_LANES_NOT_REVIEWED`: the opt-in was given with non-reviewed values.
- `LIMITS_INVALID:OTHER_LANES_ENABLED`: the existing refusal, unchanged.

**Stage 4a requirement codes:**

- `REQUIRED_FIELD_MISSING:RUGCHECK:<field>`
- `REQUIRED_FIELD_MISSING:BUNDLER:bundlerPct`
- `REQUIRED_COMPONENT_UNAVAILABLE:<RUGCHECK|BUNDLER>`

RugCheck fields are listed in policy field order: `rugScore`, `hasDangerRisk`, `top10HolderPct`,
`holdersCount`.

**CLI:** `[MISSING_CONFIGURATION] SOLANA_TRACKER_API_KEY is required for --profile v4 --live`.

**Q (V4) reasons added beyond §2.4/§2.5's text:**

- `TARGET_MISMATCH:RUGCHECK_REQUEST`, `TARGET_MISMATCH:BUNDLER_REQUEST`.
- `MISSING_REQUIRED_EVIDENCE:<C>:NOT_PROJECTED`: a component is absent from the projection.
- `MISSING_REQUIRED_EVIDENCE:SCOPE:GATE11_INPUTS_INCOMPLETE`: a defensive guard; no genuine
  bundle reaches it.
- `EVIDENCE_UNUSABLE:SCOPE:UNCLASSIFIED:<code>`: a requirement code outside the recognized
  forms.

### 1.4 O4

Unchanged from Q.

## 2. Shared runner: the reviewed provider lanes

- **The opt-in.** `cpmm-pool-observation-run.ts` gains `CPMM_RUN_REVIEWED_PROVIDER_LANES`, which
  pins:
  - the configuration id `CPMM_T3_V4_REVIEWED_PROVIDER_LANES`;
  - `RUGCHECK` at 1 attempt, 5,000 ms and 4 MiB;
  - `SOLANA_TRACKER` at 1 attempt, 5,000 ms and 1 MiB;
  - `DEXSCREENER` at 0;
  - `additionalHttpAttempts` at 2.

  A run admits non-RPC lanes only when its composition names that id (`providerLanes`), and only
  with exactly those values.

- **Who uses it.** Only the V4 composition path sets the id.
- **The legacy refusal.** Ordinary observation runs and V1 to V3 compositions keep
  `LIMITS_INVALID:OTHER_LANES_ENABLED`. An unknown id is `OPTIONS_INVALID:COMPOSITION`.
- **Regressions.** Real-runner tests in `cpmm-pool-observation-run.test.ts`:
  - T3-RUN1: V4 acceptance.
  - T3-RUN2: the legacy refusal, with no composition and with a composition without the opt-in.
  - T3-RUN3: every non-reviewed variant is refused.

## 3. §14 coverage

| Id                                         | Where                                                               |
| ------------------------------------------ | ------------------------------------------------------------------- |
| P01, P02, O01, O02/R01, R02/R03            | composition `T3: V4 provider requirements in the composition (§14)` |
| Q01, Q02/Q03                               | composition, and Stage 4a (`CpmmPaperSecurityContext.test.ts`)      |
| Q04 (every §2.4 code; Q17 for both unions) | result-evidence `T3: version 4 classifier` and Q17                  |
| S01/S06, S02/S03, S04/S05                  | composition (real `PaperRequestSession` and connection owner)       |
| D01/T02, D02/D03/D04                       | composition; Stage 4a and 4b (D01/D02, D04 at seal)                 |
| L01, T01                                   | composition                                                         |
| B01, B03, B04                              | composition; B03 also at Stage 4b                                   |
| B02                                        | Stage 4b only (see §4.6); schema 1 still refuses with `FILE_LIMIT`  |
| V01, V02, V04                              | composition                                                         |
| V03                                        | Stage 4a and Stage 4b                                               |
| C01                                        | composition; an origin-only case (§4.9)                             |
| H01                                        | composition; Stage 4b schema 1 unchanged; legacy replay (§5)        |
| CLI                                        | `cpmm-active-window.test.ts` `T3 CLI: --profile v4` (4 tests)       |

The same-millisecond orderings follow the timer order: at an equal time, the timer registered
first runs first.

- **S02:** stop, then the poll.
- **S03:** the poll, then the stop.
- **D01:** the provider completes, then capture.
- **D02:** capture, then the provider completes.

Provider stops are exercised both before capture (S01, S02, S05) and after it (S03, S04, S05).

## 4. Deviations and clarifications

1. **Row 10 for withheld provider bodies (V4 only).** A RugCheck or bundler response that Stage 4b
   withholds is classed row 10, `MISSING_REQUIRED_EVIDENCE:<C>:BODY_WITHHELD`. This covers
   `PARTIAL_OVERFLOW`, `WITHHELD_STORAGE_LIMIT`, `WITHHELD_SCAN_INCONCLUSIVE` and
   `WITHHELD_SANITIZER`. The contract names row 10 for these cases in T3-B01 to B03; the classifier
   tests `response === "WITHHELD"` for the provider components in addition to
   `basis === "PARTIAL"`. V3 row 10 is unchanged.
2. **Codes not listed in §2.4 are classed `UNUSABLE`.** These are `INVALID_RETRIEVAL_TIME`,
   `EVIDENCE_NOT_COPYABLE` and `ACCEPTED_CONTEXT_THREW` / `INCONSISTENT` / `NOT_COPYABLE`. The
   provider prefixes `PARSE_FAILED:` and `ADAPTER_REJECTED:` are also `UNUSABLE`
   (`CPMM_QUALIFICATION_PROVIDER_CODE_PREFIXES`). Q17 checks that the tables equal the producers'
   unions.
3. **The fallback reasons in §1.3** are additions that §2.5 does not spell out.
4. **Test seams.** The composition accepts two seams that only tests set:
   - `providerRequestUrl(component, url)` for T3-O01;
   - `secondProviderDispatch(component)` for T3-R03. A refused second dispatch is recorded as
     `SECOND_DISPATCH_REFUSED:<error>`.
5. **The CLI reads the key from `SOLANA_TRACKER_API_KEY`.** It is read through the existing
   configuration loader, for `--profile v4 --live` only. A missing or empty value is refused before
   anything is reached. The Gate 11 line format is:

   ```
   [VERIFY] Gate 11 inputs: rugScore <n>; hasDangerRisk <b>; top10HolderPct <n>; holdersCount <n>; bundlerPct <n> (<provenance>, <metric>); D <ms>; recomputed from sealed evidence; no threshold applied; not admitted
   ```

   It is printed on `QUALIFIED` only. The v4 plan names the provider origins by their constants
   (`CPMM_RUGCHECK_ORIGIN`, `CPMM_SOLANA_TRACKER_ORIGIN`) and prints no URL, so CL13 ("no
   credential, URL or host in any line") holds for v4.

6. **B02 is tested at Stage 4b only.** No body under 4 MiB rendered over 8 MiB is driven through
   the composition, so the storage withholding is exercised directly on the sealer.
   `WITHHELD_STORAGE_LIMIT` exists only for provider components in security evidence schema 2.
   A schema 1 bundle keeps the Stage 4b rule, so the same B02 body refuses the seal with
   `SEAL_REFUSED:FILE_LIMIT`. The verifier refuses `WITHHELD_STORAGE_LIMIT` in schema 1, or on an
   RPC component, with `EXCHANGE_HANDLING_INVALID`. Review fix (§7.2).
7. **Existing assertions changed.** Each is a consequence of the contract:
   - `cpmm-security-evidence.test.ts` SV02: a schema 1 manifest relabelled `evidenceSchemaVersion`
     2 now fails `SECURITY_POLICY_UNRECOGNIZED`, because schema 2 is recognized and carries no
     policy. Schema 3 is `MANIFEST_INVALID`. The bundle still fails.
   - `cpmm-security-evidence.test.ts` SV17b: assertions added for the V4 projection; nothing V3
     removed.
   - `CpmmPaperSecurityContext.test.ts` SC10: the type-level test now names
     `CpmmPaperSecurityUndecidedAggregate`, which is the literal `false`. The policy aggregate is
     `boolean`.
   - `cpmm-active-window.test.ts` P01 and Stage C (V2 help and dry run): `--profile v4` is now
     accepted, so the rejection case uses `--profile v5`. CL03 expects the new message, "--profile
     must be v1, v2, v3 or v4".
8. **Provider dispatch time.** Providers dispatch at the enumeration decision, alongside LP and
   mint, before RPC pacing (§4.1). In the composition harness that is `R + 2,500 ms`. T3-R01
   asserts the order and `d >= R` rather than a fixed offset.
9. **Sanitizer interaction (T3-C01).** A provider body that contains the first 8 characters of a
   configured secret (case-insensitive) is `WITHHELD_SANITIZER`, and therefore row 10. This is the
   existing Stage 4b rule, unchanged by T3. Echoed keys are redacted or withheld; the key appears in
   no file, ledger or CLI output.

   **Origin-only echoes (observed).** The configured RPC URL is a whole-URL secret, and its first 8
   characters are `https://`. So any provider body that holds any `https://` URL is withheld whole,
   whether that URL is a reviewed origin or unrelated. Both providers are then row 10
   (`MISSING_REQUIRED_EVIDENCE:<C>:BODY_WITHHELD`), and Q is `NOT_QUALIFIED` with `gate11Inputs`
   `null`. A bare host (`api.rugcheck.xyz`) and an `http://` URL are retained. The origin-only C01
   case pins this.

   This is a limitation for live capture, not a contract change. Real RugCheck reports commonly
   carry https links (token metadata URIs, images, market links). Under this rule they would be
   withheld, and a V4 run could not reach `QUALIFIED`. Measure it before any live capture, or
   decide it in a separate contract revision. It is not changed here, because the sanitizer is
   shared with V1 to V3 evidence.

## 5. Legacy replay

**Tools.** Captures `cpmm-active-window-01` to `-04` were verified read-only with the CLI
`--verify`, with every present source directory and without `--analysis-credentials`. They ran
twice: once in a detached worktree at `bdee313`, and once in the implementation working tree.

**Result:**

- All four reports are byte-identical, stdout and stderr, with exit 2 (evidence limited, as
  before).
- No report contains `gate11Inputs`.
- `data/research` is unchanged.

**V3 coverage.** None of the four is V3. V3 Q output is covered by the existing synthetic Q suite,
which passes unchanged.

## 6. Pins

The latest-change pins in `cpmm-active-window.ts` are refreshed in a separate commit after each
implementation commit. CL12 and the pin check run after that refresh.

## 7. Review fixes (after `fdf4656`)

1. **Key minimum.** The Solana Tracker key uses the shared six-character minimum
   (`CPMM_MIN_SECRET_CHARS`). T3-P02 tests the boundaries:
   - five characters are `PROVIDER_CREDENTIAL_INVALID` at setup, with nothing opened or
     dispatched;
   - six characters complete the run (`DECIDED_PAPER_FLOW_ELIGIBLE`), with the key sent once, on
     the bundlers request only.
2. **Storage withholding scope.** `WITHHELD_STORAGE_LIMIT` is limited to security evidence schema
   2 at seal and at verify. T3-B02 seals the same body as schema 1 and gets
   `SEAL_REFUSED:FILE_LIMIT` with nothing written. `T3-B02 (verify)` shows that a schema 1 bundle,
   or an RPC component carrying that handling, fails `EXCHANGE_HANDLING_INVALID`.
3. **Cutoff-slot reasons.** Q row 12 (`EVIDENCE_BEFORE_CUTOFF:<C>`) and the slot code classes
   apply only to `LP_BATCH` and `MINT_ACCOUNT`. Before the fix, a provider component read the mint
   slot, so a stale mint slot also produced `EVIDENCE_BEFORE_CUTOFF:RUGCHECK` and `:BUNDLER`. The
   regression `T3 row 12` shows:
   - a stale mint slot gives exactly `EVIDENCE_BEFORE_CUTOFF:MINT_ACCOUNT`;
   - a stale LP slot gives exactly `EVIDENCE_BEFORE_CUTOFF:LP_BATCH`;
   - both stale give one reason each.

   This test fails on the classifier at `fdf4656`.

4. **Origin-only C01.** See §4.9.
