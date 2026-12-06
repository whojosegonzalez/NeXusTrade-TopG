# Step 7 CPMM T3 Contract, Revision 4: Endpoint-Specific URL Detection for V4 Provider Responses (Design Only, For Review)

**Status:** design only. This document is committed locally on top of the rehearsal baseline
`a4457fcb0ca83d23720d2ff7391d4764aaabaf3d`, whose parent is `origin/main` at
`2e22e8f4c1ddd0d9758765940697b173a7283c2b`. It is for review.

Nothing here is implemented, approved or authorized for live use. This revision makes none of
these changes:

- a sanitizer, sealer, verifier, composition, CLI or profile change;
- an operator packet, credential load, provider request, socket or capture;
- a change to the wallet or to historical evidence.

The implementation and any provider capture are separate reviews. Every qualification and admission
flag stays literal `false`.

This revision amends
[`cpmm-t3-provider-requirements-step7-contract.md`](cpmm-t3-provider-requirements-step7-contract.md)
(revision 3) in §10.3 (sanitizer row) and §11 only. Every other T3 rule is unchanged, including:

- the requirement policy;
- the capture ledger;
- the lanes and origins;
- the stops;
- Q rows 1 to 16.

## 1. Problem (observed)

### 1.1 The rehearsal

The offline rehearsal at `a4457fc` (`T3 V4 rehearsal` in `cpmm-active-window.test.ts`) ran the real
V4 CLI and verifiers with injected transports. It used five provider fixtures that are otherwise
identical.

| Fixture                         | RugCheck body         | Bundler body          | Q               | `gate11Inputs` |
| ------------------------------- | --------------------- | --------------------- | --------------- | -------------- |
| No links                        | `ORIGINAL`/`RETAINED` | `ORIGINAL`/`RETAINED` | `QUALIFIED`     | present        |
| Ordinary https link in RugCheck | `WITHHELD_SANITIZER`  | `RETAINED`            | `NOT_QUALIFIED` | `null`         |
| Ordinary https link in Tracker  | `RETAINED`            | `WITHHELD_SANITIZER`  | `NOT_QUALIFIED` | `null`         |
| Links in both                   | `WITHHELD_SANITIZER`  | `WITHHELD_SANITIZER`  | `NOT_QUALIFIED` | `null`         |
| Tracker key echoed in both      | `REDACTED`            | `REDACTED`            | `NOT_QUALIFIED` | `null`         |

In every fixture, the run, the sealed result and the security role verify, and the key appears in
no file.

### 1.2 The cause

**Detection uses each secret's first 8 characters.** The Stage 4b sanitizer
(`evidence-credential-sanitizer.ts`) withholds a payload when any secret's first 8 characters
(`detectionPrefixChars`) remain detectable after redaction. It compares them case-folded, after up
to 4 decoding rounds, in raw text and in parsed JSON.

**A configured endpoint URL is one of those secrets.** `deriveEvidenceSecrets` adds every
configured endpoint URL as a whole-URL secret. Its first 8 characters are its public scheme: for
`SOLANA_RPC_URL` that is `https://`.

**So any https link withholds a provider body.** Every provider body that holds any `https://` URL
is withheld, whatever the URL. Withheld bodies are row 10, so V4 never qualifies. Real RugCheck
reports routinely carry https links (token metadata URIs, images, market links).

**The prefix protects nothing secret.** The configured endpoint's credential material is already
protected separately by its own derived secrets. Each has its own 8-character prefix:

- user name and password;
- query values of at least 6 characters;
- path segments of at least 16 characters.

The scheme prefix carries no secret material.

## 2. Resolved rules (revision 4)

| Id        | Rule                                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T3-13** | V4 provider-response evidence is sealed under one recognized detection policy, in which a configured endpoint URL is detected by its endpoint prefix instead of its first 8 characters (§3). |
| **T3-14** | Redaction, every other secret's detection, and every other file, bundle and profile are unchanged (§3.3, §4).                                                                                |
| **T3-15** | The policy is recorded in a new security evidence schema `3`. Schemas `1` and `2` keep their meaning and verify as today (§5).                                                               |
| **T3-16** | Qualification still requires original provider evidence: a provider body that is not stored `ORIGINAL` never qualifies (§6).                                                                 |

## 3. The detection policy

### 3.1 The one recognized policy

```ts
CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1 = {
  id: "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
  scope: ["RUGCHECK", "BUNDLER"], // response bodies and their exchange files only
  configuredUrlDetection: "ENDPOINT_PREFIX",
  otherSecretDetection: "LEADING_8_CHARACTERS",
  redaction: "UNCHANGED",
};
```

A schema `3` bundle must carry exactly this value. Equality is checked as for the requirement
policy (T3 §11.2): canonical JSON, sorted keys, arrays in the listed order. Anything else fails the
role with `DETECTION_POLICY_UNRECOGNIZED`:

- a missing value;
- an unknown `id`;
- a subset or a superset;
- any changed value.

A schema `1` or `2` bundle must not carry a detection policy (`DETECTION_POLICY_UNRECOGNIZED`).

### 3.2 Endpoint prefixes for configured URLs

A configured URL is each value supplied in the sealer's `credentials.urls`: the `SOLANA_RPC_URL`
(https) and the `SOLANA_WS_URL` (wss). Under the policy, each configured URL `u` that parses as an
absolute URL with a non-empty host has two detection forms, in place of its first 8 characters:

1. **Raw endpoint prefix.** The leading characters of `u` as configured, through the end of its
   authority: `scheme ":" "//" [userinfo "@"] host [":" port]`. The path, query and fragment are
   not included.
2. **Serialized origin.** `new URL(u).origin` (scheme, lower-case host, port only when
   non-default). It is used when it is not `"null"` and differs from form 1.

Rules that apply to both forms:

- **Never shorter than today.** A form shorter than 8 characters is extended to the URL's first 8
  characters, or to the whole URL when the URL is shorter. No form is ever a shorter needle than
  the legacy prefix.
- **Unparseable URLs keep the legacy rule.** A configured URL that does not parse, or has no host,
  keeps its legacy 8-character prefix.
- **Matched like any other needle.** Both forms are matched exactly as needles are today. That
  means:
  - case-preserving and case-folded (the same fold, final sigma included);
  - in the Latin-1 byte view and the Unicode view;
  - in raw text and in every parsed JSON key and string value;
  - after up to 4 rounds of `\uXXXX`, `\xXX`, `\/` and percent decoding (still changing after 4
    rounds is inconclusive and withheld);
  - within the existing scan budgets.
- **Marker collision is still checked.** The existing marker-collision check applies to each form.

**Effect.** A provider body is withheld when it holds the configured endpoint's scheme and
authority in any detectable form. A body that holds only an unrelated https URL is not withheld by
the endpoint rule. Some cases are unchanged from today:

- A bare host without a scheme is not detected.
- A configured endpoint echoed with its scheme is still detected, so endpoint echoes keep
  blocking.

### 3.3 What does not change

- **Redaction.** Every secret is still redacted to `[REDACTED]`, the whole configured URL included.
  Redaction covers literal and `\u00XX` escaped forms, mixed, case-insensitively. Residue after
  redaction still refuses.
- **Separately derived secrets and the Tracker key.** User names, passwords, qualifying query
  values and path segments (raw and strictly decoded), and every supplied secret, including the
  Solana Tracker key, keep detection on their first 8 characters (the whole secret when shorter).
  The derivation thresholds are unchanged.
- **Inputs and limits.** Partial bodies, encodings, structural checks and limits are unchanged. A
  provider body that is not complete is still `WITHHELD_PARTIAL_BODY` before any scan, so
  trailing-fragment matching never applies to provider responses.
- **The default sanitizer path.** The sanitizer's default derivation and `sanitizeEvidenceBytes`
  stay byte-identical for every existing caller. The policy is an explicit, separately named input
  that only the schema `3` sealer passes.

## 4. Where the policy applies (scope)

### 4.1 Inside a schema `3` security bundle, for the two provider components only

The policy applies in exactly these three places. Each uses the policy's detection forms (§3.2)
for the configured URLs and the legacy forms for every other secret.

| Place                                       | Today (all bundles)                                                                                      | Schema `3`, `RUGCHECK` and `BUNDLER`                                                                                                                      |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Response handling: the sanitizer pass       | `classifyResponse` → `scrub(body, secrets, JSON_SCOPE)`                                                  | The same call with the policy's forms. `REDACTED`, `WITHHELD_SANITIZER` and residue refusal are otherwise unchanged                                       |
| Response handling: the decoded-bytes checks | `opaqueFailure` / `base64StringFailure` → `decodedClean(bytes, secrets)`, legacy forms                   | The policy's forms, so a canonical base64 string decoding to an ordinary link is not `WITHHELD_BASE64_STRING_CREDENTIAL` or `WITHHELD_DECODED_CREDENTIAL` |
| The final rendered-file check               | `render` → `residueState(data, secrets)` on every file; anything not `ORIGINAL` is `RESIDUAL_CREDENTIAL` | The policy's forms for `exchanges/rugcheck.json` and `exchanges/bundler.json` only. Every other file of the bundle keeps the legacy forms                 |

**Why the rendered-file check must follow the response check.** A retained provider body with an
ordinary link is rendered into its exchange file. Under the legacy forms the residue check would
then refuse the whole seal with `RESIDUAL_CREDENTIAL`. Applying the same policy to those two files,
and only those two, keeps the two checks consistent. The residue check is still whole-file and
still refuses on residue.

### 4.2 Outside the scope (legacy forms, unchanged)

- In a schema `3` bundle: the `LP_BATCH` and `MINT_ACCOUNT` requests and responses, and the files
  `security-plan.json`, `session-ledger.json`, `lp-accounts.json`, `runtime-claims.json`,
  `report.json` and `security-manifest.json`.
- Every schema `1` and `2` bundle.
- Every observation, history, acquisition and result bundle of every profile, including the result
  bundle's residue scan (`cpmm-active-window-result-evidence.ts`) and the observation sealer's
  whole-file scan.
- The transaction recorder, which already stores no provider body (T3 §10.4).

**Containment check.** Provider body text must not reach any out-of-scope file. The implementation
confirms this for every file a V4 run writes, and A10 pins it. If any provider text did reach
another file, that file keeps the legacy forms and its seal refuses as today. The policy is never
widened to cover such a file.

## 5. Versions and compatibility

### 5.1 Versions (amends T3 §11.1)

| Artifact          | V1 / V2   | V3         | V4 (revision 3)                                        | V4 (this revision)                                                                |
| ----------------- | --------- | ---------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Result manifest   | `1` / `2` | `3`        | `4`                                                    | `4` (unchanged format)                                                            |
| Security evidence | none      | schema `1` | schema `2`: requirement policy, claim, `captureLedger` | **schema `3`**: schema `2` plus `responseDetectionPolicy` in `security-plan.json` |
| Q                 | unchanged | unchanged  | rows 1 to 14 and 16                                    | unchanged, plus the §6 clarification                                              |

### 5.2 What the evidence records

- **`security-plan.json`** (schema `3`) gains `responseDetectionPolicy`, equal to the §3.1
  constant. The plan schema stays strict.
- **`security-manifest.json`** keeps `evidenceSchemaVersion` (`3`).
- **`componentVersions`** records the sanitizer and security-evidence pins of the sealing code, as
  today.
- **Exchange files** keep the existing `handling` values. No new handling value is added: an
  ordinary-link body is simply `ORIGINAL`/`RETAINED`.
- **The CLI verify report** displays the policy `id` for a schema `3` role. This is display only; it
  is not a qualification input, and the Q projection is unchanged.
- **Not recorded:** configured URLs, origins, hosts and endpoint prefixes. Nothing in a bundle
  names the endpoint (T3 §12 and CL13 are unchanged).

### 5.3 Pairing and dispatch

Verification dispatches on the sealed versions, never on current code.

| Result manifest   | Security schema | Verdict                                                                     |
| ----------------- | --------------- | --------------------------------------------------------------------------- |
| `3`               | `1`             | Required pairing, unchanged                                                 |
| `4`               | `2`             | Verifies as revision 3: legacy detection; a withheld link body stays row 10 |
| `4`               | `3`             | Verifies with the detection policy                                          |
| any other pairing | any             | `SECURITY_SCHEMA_VERSION_MISMATCH`                                          |

After this revision the V4 composition supplies the detection policy and seals only schema `3`.
No schema `2` bundle exists outside tests. It stays verifiable so that the rehearsal baseline and
any schema `2` bundle verify unchanged.

**The verifier cannot re-run detection.** It holds no configured URL, so detection remains a
seal-time property, exactly as for schemas `1` and `2` today. The verifier checks:

- the policy record (§3.1);
- the pairing;
- that each provider `handling` agrees with its stored state.

### 5.4 V1 to V3 compatibility

- **Sanitizer.** The default derivation and `sanitizeEvidenceBytes` are byte-identical. The
  existing sanitizer suite (`evidence-credential-sanitizer.test.ts`) passes unchanged.
- **Code paths.** V1, V2 and V3 composition, sealing and verification are unchanged, and schema
  `1` bundles never carry the policy.
- **Historical captures.** Captures `cpmm-active-window-01` to `-04` must verify with
  byte-identical CLI output before and after, as in T3-H01. V3 Q output is unchanged.
- **Pins.** New captures of every profile will record the new sanitizer pin in their
  `componentVersions`, as any sanitizer change does. Historical bundles keep the pins they
  recorded, and verification compares a bundle's plan with its manifest, not with current code.

## 6. Qualification still requires original provider evidence

Row 10 for a V4 provider component is stated on the stored state. Q can qualify only when both
`RUGCHECK` and `BUNDLER` responses are stored `ORIGINAL` (handling `RETAINED`) and reproduce in
full. Every other state is row 10:

- `REDACTED`, whatever the recomputation basis;
- `WITHHELD`, for any reason, including `WITHHELD_SANITIZER` from an endpoint echo;
- `NOT_CAPTURED`.

The reasons keep their current spellings (`MISSING_REQUIRED_EVIDENCE:<C>:BODY_WITHHELD` for
`REDACTED` and `WITHHELD`). The detection policy changes which bodies are stored `ORIGINAL`. It
never lets a redacted, withheld or recomputed-from-metadata body qualify.

## 7. Acceptance

All tests are offline: synthetic credentials, injected `fetchFn`, fake timers. There is no `.env`,
provider request, socket, `data/`, wallet or `.tmp/review-*` access.

### 7.1 The rehearsal fixtures (real V4 CLI and verifiers)

| Id  | Fixture (as at `a4457fc`)            | Required                                                                                                                                |
| --- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| A01 | No links                             | Both `ORIGINAL`/`RETAINED`; schema `3`; `QUALIFIED`; `gate11Inputs` present; Gate 11 line printed                                       |
| A02 | Ordinary https link in RugCheck only | Both retained; `QUALIFIED`; `gate11Inputs` equal to A01's                                                                               |
| A03 | Ordinary https link in Tracker only  | Both retained; `QUALIFIED`; `gate11Inputs` equal to A01's                                                                               |
| A04 | Links in both                        | Both retained; `QUALIFIED`; `gate11Inputs` equal to A01's                                                                               |
| A05 | Tracker key echoed in both (control) | Both `REDACTED`; `NOT_QUALIFIED` with both `MISSING_REQUIRED_EVIDENCE:<C>:BODY_WITHHELD`; `gate11Inputs` `null`; key in no file or line |

In each of these, the run, the sealed result and the security role verify (exit `0`), the key is
in no file or line, and every flag is `false`. The rehearsal test's expectations for A02 to A04 are
updated, and A01 and A05 stay as at `a4457fc`.

### 7.2 Endpoint and scope controls

| Id  | Case                                                                                                        | Required                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A06 | Provider body holding the configured RPC origin (no key): literal, upper-case, `/`-escaped, percent-encoded | `WITHHELD_SANITIZER`; `NOT_QUALIFIED`                                                                                                                    |
| A07 | Body holding the configured stream origin (`wss://…`); and an https link to the RPC host with another path  | `WITHHELD_SANITIZER`                                                                                                                                     |
| A08 | Body holding the whole configured RPC URL, and its api-key query value alone                                | `REDACTED` (row 10, as A05); never `ORIGINAL`                                                                                                            |
| A09 | Canonical base64 string decoding to an ordinary https link; another decoding to the RPC origin              | The first retained; the second `WITHHELD_BASE64_STRING_CREDENTIAL`                                                                                       |
| A10 | A retained link body (A04)                                                                                  | The link text appears only in `exchanges/rugcheck.json` / `exchanges/bundler.json`; result, observation and other security files pass their legacy scans |
| A11 | Schema `3` seal whose `MINT_ACCOUNT` parsed response holds an ordinary https string                         | Legacy forms: that component is withheld exactly as in schema `2` (out of scope)                                                                         |
| A12 | Configured URL that does not parse, or has an authority shorter than 8 characters                           | The legacy or extended 8-character prefix (§3.2); never a shorter needle                                                                                 |
| A13 | Rendered-file check: a schema `3` provider file with a retained link                                        | Seal succeeds; the same body sealed as schema `2` is withheld (baseline), never `RESIDUAL_CREDENTIAL`                                                    |

### 7.3 Versions and compatibility

| Id  | Case                                                                                                                         | Required                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A14 | Policy tamper: missing, unknown `id`, subset, superset, one changed value; a policy in a schema `1` or `2` bundle (resealed) | `DETECTION_POLICY_UNRECOGNIZED`; role fails                                                                                            |
| A15 | Pairing: manifest `4` with schema `2` or `3`; manifest `3` with schema `3`; manifest `4` with schema `1`                     | The first two verify; the others `SECURITY_SCHEMA_VERSION_MISMATCH`                                                                    |
| A16 | Schema `2` bundle with a link body (the rehearsal baseline)                                                                  | Verifies; withheld; Q as at `a4457fc`                                                                                                  |
| A17 | Sanitizer default path                                                                                                       | `evidence-credential-sanitizer.test.ts` unchanged and passing; the default output is byte-identical for a corpus including https links |
| A18 | V1 to V3 (T3-H01)                                                                                                            | Scripted V1/V2/V3 windows unchanged; captures 01 to 04 verify identically; V3 Q unchanged                                              |
| A19 | Pins                                                                                                                         | CL12 and the pin-only check pass after a separate pin-refresh commit                                                                   |

## 8. Risks and limitations

- **Unrelated https URLs are retained.** They are public third-party links stored as data and never
  dereferenced. A provider that echoes the configured endpoint, with its scheme, is still withheld.
- **A bare host is not detected,** as today. A credential embedded only in a subdomain, with no
  scheme in the body, was not detected before and is not detected now. A scheme-prefixed echo of
  that host is detected (§3.2).
- **The verifier cannot re-check detection** (§5.3). This is the same trust model as schemas `1`
  and `2`.
- **Real-report effects are still unmeasured.** This revision removes a known blocker. It does not
  measure how real reports fare against field completeness, the base64 scan
  (`WITHHELD_SCAN_INCONCLUSIVE`, T3 §10.3) or the `QUALIFIED` rate. Those remain for the reviewed
  V4 capture (T3 §12).

## 9. Open questions for review

- **O1. Bare-host detection.** Should a configured endpoint's host (without a scheme) become an
  additional detection form for provider bodies? It would be stricter than today and would also
  withhold bodies that mention the RPC host in plain text. This draft keeps today's behaviour.
- **O2. Re-scanning at verify.** Should `--verify --analysis-credentials`, which already loads
  `SOLANA_RPC_URL`, re-scan stored provider bodies under the recorded policy and report a finding
  on a hit? It would add a check that schemas `1` to `3` lack today. This draft leaves it out.
- **O3. Wording of the redacted-body reason.** Should a redacted provider body get its own reason
  (`BODY_REDACTED`) instead of `BODY_WITHHELD`? That would be a Q reason change. This draft keeps
  the current spelling.

## 10. Left to implementation (not rule changes)

- The sanitizer API shape for the explicit policy input. The default path must stay unchanged.
- The error-code spelling `DETECTION_POLICY_UNRECOGNIZED`, kept unless review prefers otherwise.
- The display format of the policy `id` in the CLI verify report.
