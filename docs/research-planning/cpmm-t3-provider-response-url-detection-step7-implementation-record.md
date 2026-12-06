# Step 7 CPMM T3 Revision 4: Implementation Record (Endpoint-Specific URL Detection, Offline)

Implements [`cpmm-t3-provider-response-url-detection-step7-contract.md`](cpmm-t3-provider-response-url-detection-step7-contract.md)
(revision 4, draft at `788214c`) on top of `788214c`. Offline only:

- synthetic credentials and an injected `fetchFn`;
- no live capture, provider request, socket, `.env` read or operator packet;
- `PAPER_SIMULATION` only, with every qualification and admission flag `false`.

O1 to O3 keep today's behaviour: no bare-host form, no re-scan at verify, and the redacted-body
reason stays `MISSING_REQUIRED_EVIDENCE:<C>:BODY_WITHHELD`.

## 1. What changed

| Area                                                      | Change                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sanitizer (`evidence-credential-sanitizer.ts`)            | New optional fourth argument `endpointDetection?: { configuredUrls }` of `sanitizeEvidenceBytes`. Each listed URL must be one of the secrets; any other shape throws the usual input error. Without it, derivation, redaction and detection are the same code path as before                                                                           |
| Security evidence (`cpmm-security-evidence.ts`)           | Schema `3`: `CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1`, `responseDetectionPolicy` in the seal input and `security-plan.json`, `DETECTION_POLICY_UNRECOGNIZED`. The policy's forms are used for `RUGCHECK` and `BUNDLER` response handling and for the rendered-file check of their two exchange files only. Everything else uses the legacy forms |
| Schema 2 content in schema 3                              | Capture-ledger binding, claim recomputation and `WITHHELD_STORAGE_LIMIT` apply to schemas `2` and `3` (`hasT3Policy`)                                                                                                                                                                                                                                  |
| Binding projection                                        | `CpmmSecuritySchemaProjection.responseDetectionPolicyId` (`null` for schemas `1` and `2`)                                                                                                                                                                                                                                                              |
| Composition (`cpmm-active-window-composition.ts`)         | V4 passes the detection policy, so it seals schema `3` only                                                                                                                                                                                                                                                                                            |
| Result evidence (`cpmm-active-window-result-evidence.ts`) | Manifest `4` pairs with schema `2` or `3`; the capture-ledger check runs for both. Q row 10 now names `REDACTED` beside `WITHHELD` for a V4 provider component (§6), with the same reason spelling. `CpmmActiveWindowSecurityCheck.responseDetectionPolicyId` is set for schema `3` only                                                               |
| CLI (`cpmm-active-window.ts`)                             | For a schema `3` role only: the line `[VERIFY] Provider response detection: <id> (security evidence schema 3; redaction unchanged)` and `security.responseDetectionPolicy` in the JSON report. The V4 help and dry-run plan text say schema `3`                                                                                                        |

## 2. Acceptance coverage

| Id      | Where                                                                                                                                                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A01–A05 | `cpmm-active-window.test.ts`, "T3 revision 4 A01-A05, A10" (real V4 CLI and verifiers). A02 to A04 are retained and `QUALIFIED` with `gate11Inputs` equal to A01's; A05 is `REDACTED` and blocks                               |
| A06     | The same describe (`RPC_ORIGIN_ECHO`, Q level) and `cpmm-security-evidence.test.ts` "A06/A07" (literal, upper-case, `/`-escaped, percent-encoded, key)                                                                         |
| A07     | `cpmm-security-evidence.test.ts` "A06/A07": the configured `wss://` origin and another path on the RPC host                                                                                                                    |
| A08     | "A08/A05 (Stage 4b)": the whole RPC URL, its key value and the provider key are `REDACTED`, basis `PARTIAL`                                                                                                                    |
| A09     | "A09": base64 of a link retained in schema 3 (withheld in schema 2); base64 of the RPC origin `WITHHELD_BASE64_STRING_CREDENTIAL`                                                                                              |
| A10     | The CLI rehearsal (`rugLinkFiles`, `trackerLinkFiles`, `linkPrinted`) and "A02-A04/A10/A13 (Stage 4b)"                                                                                                                         |
| A11     | "A11": a mint `info.uri` link is `WITHHELD_SANITIZER` in schemas 2 and 3 alike                                                                                                                                                 |
| A12     | "A12/A17 (sanitizer)": a short authority falls back to the URL's first 8 characters; an unparseable URL keeps its legacy prefix; a URL under 8 characters is its own needle                                                    |
| A13     | "A02-A04/A10/A13 (Stage 4b)": schema 3 retains; the same bodies sealed as schema 2 are withheld; neither is `RESIDUAL_CREDENTIAL`                                                                                              |
| A14     | "A14": seal-time and resealed verify-time tampers; a policy added to schema 1 and schema 2 bundles                                                                                                                             |
| A15     | Stage 4b "A15" (relabelled schemas) and composition "A15 (T3 revision 4)" (manifest `4` with schema `2` and `3` verify; manifest `3` with schema `3` and manifest `4` with schema `1` give `SECURITY_SCHEMA_VERSION_MISMATCH`) |
| A16     | In-suite at Stage 4b (schema 2 link bodies withheld and verified). Q level by replay (§3)                                                                                                                                      |
| A17     | The sanitizer suite file is unchanged and passes. Default-path checks in "A12/A17"; cross-version corpus comparison (§3)                                                                                                       |
| A18     | T3-H01 and the V1–V3 suites unchanged; captures 01 to 04 replayed (§3)                                                                                                                                                         |
| A19     | Separate pin-refresh commit, then CL12 and the pin-only check                                                                                                                                                                  |

Additional regressions:

- **Schema 3 capture ledger.** "T3R4-D03 (Stage 4b)" (an edited schema 3 capture ledger no
  longer reproduces) and composition T3-D02/D03/D04, which now runs on schema 3 and also repeats
  the D03 tamper on the bundle downgraded to schema 2. Both give `CAPTURE_LEDGER_MISMATCH:<seq>`.
- **Storage withholding.** "T3R4-B02": `WITHHELD_STORAGE_LIMIT` under schema 3.
- **Q reasons.** Composition "T3R4-Q" asserts the exact reason lists under schema 3 for an unread
  body (`BODY_NOT_READ`, `ERROR:RESPONSE_TOO_LARGE`, `RESPONSE_INCOMPLETE`), a redacted body and an
  endpoint-echo withheld body (`BODY_WITHHELD` each). The same test run at `788214c` with schema
  `2` gives the same lists.

## 3. Checks outside the suite

All run against a detached worktree at `788214c` with linked dependencies, then removed.

1. **Captures 01 to 04.** `--verify` of each capture under `788214c` and under this revision: exit
   `2` each (no analysis credentials, as before), byte-identical output.
2. **Schema 2 rehearsal baseline (A16).** The five rehearsal variants were run at `788214c`, their
   roots kept in a scratch folder, and re-verified by both trees with the CLI test's synthetic
   environment. Exit `0` each; Q as at `a4457fc` (`QUALIFIED` for no links; `BODY_WITHHELD` for each
   link body and for the key echo); output byte-identical.
3. **Default sanitizer path (A17).** 102 cases (17 texts, 3 scopes, 2 byte encodings, with https
   links, endpoint echoes, keys and escapes) through both trees' `sanitizeEvidenceBytes` without the
   detection input: 0 differences. Derivation output is identical.

## 4. Deviations and clarifications

1. **Test expectations that recorded schema 2 behaviour.** Three existing tests changed with the
   rule, not around it:
   - composition `T3-C01 (origin only)` recorded that an echoed reviewed provider origin was
     withheld by the `https://` prefix. Under schema 3 those origins, the bare host and an
     unrelated link are retained and Q qualifies; the configured RPC endpoint echo is still
     withheld and blocks;
   - `T3-Q01` asserts schema `3` and the projected policy id;
   - `SV02` used manifest `evidenceSchemaVersion` `3` as the unrecognized value. `3` is now
     recognized (a schema 1 plan relabelled `3` is `SECURITY_POLICY_UNRECOGNIZED`, like `2`), and
     `4` takes its place as `MANIFEST_INVALID`.
2. **Row 10 for `REDACTED`.** At `788214c` a redacted provider body already reached row 10 through
   the `PARTIAL` recomputation basis. The explicit `REDACTED` clause states §6 directly; no reason
   list changed (§2, "Q reasons").
3. **Where the sanitizer-level tests live.** A12 and A17's in-suite checks are in
   `cpmm-security-evidence.test.ts`, so that `evidence-credential-sanitizer.test.ts` stays unchanged
   as A17 requires.
4. **A15 cross-pairings.** No sealer produces manifest `3` with schema `3` or manifest `4` with
   schema `1`. The test links a V3 result to the V4 bundle and the V4 result to the V3 bundle.
5. **V4 plan digest.** The V4 dry-run plan line now names the detection policy and schema `3`, so
   the V4 plan digest changes. V1 to V3 plans are unchanged.
6. **Display.** The policy line is printed after the security role line; it is not a Q input.

## 5. Review fixes (after `5211def`)

1. **A configured URL with another secret role keeps the legacy rule.** The sanitizer now records
   each derived value's roles. The new `deriveEvidenceEndpointDetection(urls, additional)` lists a
   configured URL only when its value is not also a supplied additional secret and is not derived
   from any configured URL as a user name, password, query value or path segment (raw or decoded).
   The schema 3 sealer passes that list instead of every configured URL, so an overlapping value
   keeps its first-8-character detection (and is still redacted wherever it appears).
   `deriveEvidenceSecrets` and the default `sanitizeEvidenceBytes` path are unchanged.
   - `T3R4-OVERLAP` (Stage 4b): the helper's lists; an ordinary link is retained with the RPC URL
     as endpoint only, and withheld (`WITHHELD_SANITIZER`) when the RPC URL is also supplied as an
     additional secret or derived from another configured URL's query value or path segment.
   - `T3R4-OVERLAP (Q)` (composition): with the RPC URL also supplied as a secret, the link body is
     withheld and Q is `NOT_QUALIFIED` (`MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD`); with the
     endpoint role alone the same body is retained and Q qualifies. The CLI rehearsal A02 to A04
     (endpoint role only) still qualify.
2. **`DETECTION_POLICY_UNRECOGNIZED` in the security role.** The active-window security role now
   names `DETECTION_POLICY_UNRECOGNIZED` from the Stage 4b integrity problems, as it does
   `SECURITY_POLICY_UNRECOGNIZED`. `T3R4-V` verifies whole results rebound to a resealed bundle
   with an altered policy id, and to one relabelled schema `2` that still carries the policy: the
   role is `FAILED` with `DETECTION_POLICY_UNRECOGNIZED` and `STAGE4B_INTEGRITY_FAILED`, and Q is
   `NOT_EVALUABLE`.
3. **Compatibility re-checked.** Captures 01 to 04 and the five schema 2 rehearsal bundles verify
   with output byte-identical to `788214c`. The default sanitizer corpus (102 cases) and derivation
   for five overlapping input sets are identical to `788214c`.
