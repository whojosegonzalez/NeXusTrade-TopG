/**
 * Step 8 CPMM paper evidence handoff, the pure core: stage table, refusal engine and canonical
 * report text (design docs/research-planning/cpmm-step8-evidence-handoff-design.md, revision 9,
 * §3.8 and §3.8.1). Synthetic and offline: no credential, request, configuration or write.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CPMM_HANDOFF_FLAGS,
  CPMM_HANDOFF_FLOW_FIELD_CODES,
  CPMM_HANDOFF_LIMITATIONS,
  CPMM_HANDOFF_MARKET_FIELDS,
  CPMM_HANDOFF_SECURITY_FIELD_CODES,
  CPMM_HANDOFF_STAGES,
  buildCpmmPaperEvidenceHandoffReport,
  canonicalCpmmHandoffJson,
  establishCpmmHandoffManifest,
  runCpmmHandoffStages,
  type CpmmHandoffStageCheck,
  type CpmmHandoffStageId,
  type CpmmPaperEvidenceHandoffReport,
} from "./cpmm-paper-evidence-handoff-core.js";
import {
  SQ,
  asInput,
  aw05CredentialFree,
  legacyVersion,
  sha256,
  sq,
  withManifest,
  type Doc,
  type SqDraft,
} from "./cpmm-paper-evidence-handoff.test-support.js";

const DESIGN = readFileSync(
  fileURLToPath(
    new URL(
      "../../../docs/research-planning/cpmm-step8-evidence-handoff-design.md",
      import.meta.url,
    ),
  ),
  "utf8",
);
const section = (from: string, to: string): string => {
  const start = DESIGN.indexOf(from);
  const end = DESIGN.indexOf(to, start + 1);
  expect(start, from).toBeGreaterThanOrEqual(0);
  expect(end, to).toBeGreaterThan(start);
  return DESIGN.slice(start, end);
};
const CODE_TABLE = section("#### 3.8.1 Codes and triggers", "### 3.9 ");

const passing = (): Record<CpmmHandoffStageId, CpmmHandoffStageCheck> => ({
  S1: () => [],
  S2: () => [],
  S3: () => [],
  S4: () => [],
  S5: () => [],
  S6: () => [],
  S7: () => [],
});
const statuses = (o: ReturnType<typeof runCpmmHandoffStages>) =>
  o.stages.map((s) => `${s.stage}:${s.status}`);

describe("Step 8 handoff core: the stage table (§3.8, §3.8.1)", () => {
  it("the seven stages and their codes, in order, are exactly the revision 9 table", () => {
    expect(CPMM_HANDOFF_STAGES.map((s) => [s.id, s.name])).toEqual([
      ["S1", "EVIDENCE"],
      ["S2", "QUALIFICATION"],
      ["S3", "IDENTITY_AND_TIME"],
      ["S4", "FLOW"],
      ["S5", "SECURITY_VALUES"],
      ["S6", "LP"],
      ["S7", "MARKET_INPUTS"],
    ]);
    expect(Object.fromEntries(CPMM_HANDOFF_STAGES.map((s) => [s.id, s.codes]))).toEqual({
      S1: [
        "MANIFEST_VERSION_UNSUPPORTED",
        "SECURITY_ABSENT",
        "EVIDENCE_INTEGRITY_FAILED",
        "EVIDENCE_MISSING",
        "EVIDENCE_BINDING_MISMATCH",
        "SECURITY_CHECK_FAILED",
        "EVIDENCE_NOT_VERIFIED",
        "PAPER_ONLY",
      ],
      S2: [
        "QUALIFICATION_STATUS",
        "CONTRADICTED_GATE11_INPUTS",
        "CONTRADICTED_FLAGS",
        "PROVENANCE_MISMATCH",
      ],
      S3: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH", "STALE_AT_D", "NOT_AS_OF_D"],
      S4: [
        "MISSING_WINDOW_START",
        "MISSING_WINDOW_END",
        "MISSING_EPOCH",
        "MISSING_BUYS",
        "MISSING_SELLS",
        "MISSING_FLOW_RATIO",
        "MISSING_UNIT",
        "MISSING_OUTCOME",
        "MISSING_PAPER_ONLY_FLOW_ELIGIBLE",
        "MISSING_PAPER_FLOW_ELIGIBLE_AS_OF_DECISION",
        "MISSING_QUALIFICATION_REASON",
        "MISSING_PROVIDER_ASSUMPTIONS",
        "MISSING_UNCERTAINTIES",
        "FLOW_WINDOW_MISMATCH",
        "CONTRADICTED_FLOW_OUTCOME",
        "CONTRADICTED_EMPTY_WINDOW",
        "FLOW_RATIO_MISMATCH",
      ],
      S5: [
        "MISSING_MINT_AUTHORITY_DISABLED",
        "MISSING_FREEZE_AUTHORITY_DISABLED",
        "MISSING_SPL_TOKEN_PROGRAM",
        "MISSING_RUG_SCORE",
        "MISSING_HAS_DANGER_RISK",
        "MISSING_TOP10_HOLDER_PCT",
        "MISSING_HOLDERS_COUNT",
        "MISSING_BUNDLER_PCT",
        "UNIT_OUT_OF_RANGE",
      ],
      S6: ["LP_BINDING_MISMATCH", "LP_ARITHMETIC"],
      S7: [
        "MARKET_SOURCE_UNDECIDED",
        "MARKET_IDENTITY_MISMATCH",
        "MARKET_FUTURE_DATED",
        "MARKET_COMPLETED_AFTER_D",
        "MARKET_STALE_AT_D",
        "MARKET_SLOT_MISMATCH",
        "MARKET_EVIDENCE_MISSING",
        "MARKET_NOT_RECOMPUTED",
        "MARKET_UNIT_UNLABELLED",
        "MISSING_LIQUIDITY",
        "MISSING_MARKET_CAP",
        "MISSING_LMC_RATIO",
        "MISSING_ASSET_AGE",
        "MISSING_VOLUME5M",
        "MISSING_BUYS5M",
        "MISSING_SELLS5M",
        "MISSING_BUY_TO_SELL_RATIO",
        "MISSING_SYMBOL",
        "MISSING_MOMENTUM5M",
        "MISSING_PRICE_CHANGE_1H",
        "MISSING_MAX_SINGLE_DISPOSAL",
      ],
    });
    // A code belongs to exactly one stage.
    const all = CPMM_HANDOFF_STAGES.flatMap((s) => s.codes);
    expect(new Set(all).size).toBe(all.length);
    expect(Object.isFrozen(CPMM_HANDOFF_STAGES)).toBe(true);
    expect(Object.isFrozen(CPMM_HANDOFF_STAGES[0]!.codes)).toBe(true);
  });

  it("the design's §3.8 and §3.8.1 name every code, in the table's order (drift check)", () => {
    // The §3.8 stage table lists each stage's codes in order (S4, S5 and S7 by MISSING_<FIELD>).
    const stageTable = section("| Stage ", "**What this means today.**");
    const rowCodes = (label: string): string[] => {
      const row = stageTable.split("\n").find((l) => l.startsWith(`| **${label}**`));
      expect(row, label).toBeDefined();
      const last = row!.split("|").at(-2)!;
      return [...last.matchAll(/`([A-Z0-9_<>]+)`/g)].map((m) => m[1]!);
    };
    expect(rowCodes("S1 Evidence")).toEqual(CPMM_HANDOFF_STAGES[0]!.codes);
    expect(rowCodes("S2 Qualification")).toEqual(CPMM_HANDOFF_STAGES[1]!.codes);
    expect(rowCodes("S3 Identity and time")).toEqual(CPMM_HANDOFF_STAGES[2]!.codes);
    expect(rowCodes("S4 Flow")).toEqual([
      "MISSING_<FIELD>",
      ...CPMM_HANDOFF_STAGES[3]!.codes.filter((c) => !c.startsWith("MISSING_")),
    ]);
    expect(rowCodes("S6 LP")).toEqual(CPMM_HANDOFF_STAGES[5]!.codes);
    // §3.8.1 names every code, and the field codes in their order.
    for (const code of CPMM_HANDOFF_STAGES.flatMap((s) => s.codes)) {
      expect(CODE_TABLE, code).toContain(`\`${code}\``);
    }
    const positions = (codes: readonly string[]) =>
      codes.map((c) => CODE_TABLE.indexOf(`\`${c}\``));
    // S7's field table comes before its MB rules in §3.8.1, so each group is checked on its own.
    const groups = CPMM_HANDOFF_STAGES.flatMap((s) =>
      s.id === "S7"
        ? [
            s.codes.filter((c) => c.startsWith("MARKET_")),
            s.codes.filter((c) => c.startsWith("MISSING_")),
          ]
        : [s.codes],
    );
    for (const codes of groups) {
      const p = positions(codes);
      expect(
        [...p].sort((a, b) => a - b),
        codes.join(),
      ).toEqual(p);
    }
  });

  it("the S7 market fields carry the §3.8.1 codes, units and windows (MB7, MB8)", () => {
    for (const f of CPMM_HANDOFF_MARKET_FIELDS) {
      const row = CODE_TABLE.split("\n").find((l) => l.startsWith(`| \`${f.field}\``));
      expect(row, f.field).toBeDefined();
      const cells = row!
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim());
      expect(cells, f.field).toEqual([
        `\`${f.field}\``,
        f.code === null ? "none (not a gate input)" : `\`${f.code}\``,
        `\`${f.unit}\``,
        `\`${f.window}\``,
      ]);
    }
    expect(CPMM_HANDOFF_MARKET_FIELDS.map((f) => f.field)).toEqual([
      "liquidityUsd",
      "marketCapUsd",
      "lmcRatio",
      "assetAgeSeconds",
      "volume5mUsd",
      "buys5m",
      "sells5m",
      "buyToSellRatio",
      "symbol",
      "momentum5mBps",
      "priceChange1hPct",
      "maxSingleDisposalUsd",
      "spotPriceSol",
      "spotPriceUsd",
    ]);
  });

  it("flags are literal false and frozen; the limitations are the §2 Carried row verbatim", () => {
    expect(CPMM_HANDOFF_FLAGS).toEqual({
      strategyGateAdmitted: false,
      isPaperQualified: false,
      orderPlaced: false,
      walletChanged: false,
    });
    expect(Object.isFrozen(CPMM_HANDOFF_FLAGS)).toBe(true);
    const carried = DESIGN.split("\n").find((l) => l.startsWith("| Carried "));
    expect(carried).toBeDefined();
    const rule = carried!.split("|").at(-2)!.trim();
    expect(rule.split("; ")).toEqual(CPMM_HANDOFF_LIMITATIONS);
  });
});

describe("Step 8 handoff core: the refusal engine (§3.8, D14)", () => {
  it("all seven passing stages are ACCEPTED with no refusal", () => {
    const o = runCpmmHandoffStages(passing());
    expect(o.handoff).toBe("ACCEPTED");
    expect(o.refusal).toBeNull();
    expect(statuses(o)).toEqual([
      "S1:PASSED",
      "S2:PASSED",
      "S3:PASSED",
      "S4:PASSED",
      "S5:PASSED",
      "S6:PASSED",
      "S7:PASSED",
    ]);
  });

  it("HP1 (order): S1 refuses; S2–S7 are NOT_CHECKED and their checks never run, so no market code is listed", () => {
    const later = vi.fn(() => ["MISSING_LIQUIDITY", "MISSING_MAX_SINGLE_DISPOSAL"]);
    const o = runCpmmHandoffStages({
      ...passing(),
      S1: () => ["MANIFEST_VERSION_UNSUPPORTED"],
      S7: later,
    });
    expect(o.handoff).toBe("REFUSED");
    expect(o.refusal).toEqual({
      primary: "MANIFEST_VERSION_UNSUPPORTED",
      all: ["MANIFEST_VERSION_UNSUPPORTED"],
    });
    expect(statuses(o)).toEqual([
      "S1:REFUSED",
      "S2:NOT_CHECKED",
      "S3:NOT_CHECKED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(later).not.toHaveBeenCalled();
    expect(o.stages.slice(1).every((s) => s.codes.length === 0)).toBe(true);
  });

  it("HP2 (order): codes are put in the stage's order whatever order the checks found them in", () => {
    const o = runCpmmHandoffStages({
      ...passing(),
      S1: () => ["SECURITY_ABSENT", "MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"],
    });
    expect(o.refusal).toEqual({
      primary: "MANIFEST_VERSION_UNSUPPORTED",
      all: ["MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"],
    });
    expect(o.stages[0]!.codes).toEqual(["MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"]);
  });

  it("HP3 (order): an S3 refusal lists both identity codes; S4–S7 are NOT_CHECKED, so the disposal code is not listed", () => {
    const s7 = vi.fn(() => ["MISSING_MAX_SINGLE_DISPOSAL"]);
    const o = runCpmmHandoffStages({
      ...passing(),
      S3: () => ["GATE11_BINDING_MISMATCH", "IDENTITY_MISMATCH"],
      S7: s7,
    });
    expect(o.refusal).toEqual({
      primary: "IDENTITY_MISMATCH",
      all: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH"],
    });
    expect(statuses(o)).toEqual([
      "S1:PASSED",
      "S2:PASSED",
      "S3:REFUSED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(o.refusal!.all).not.toContain("MISSING_MAX_SINGLE_DISPOSAL");
    expect(s7).not.toHaveBeenCalled();
  });

  it("a code that does not belong to its stage is a programming error and throws", () => {
    expect(() =>
      runCpmmHandoffStages({ ...passing(), S2: () => ["MANIFEST_VERSION_UNSUPPORTED"] }),
    ).toThrow("HANDOFF_STAGE_CODE_UNKNOWN:S2:MANIFEST_VERSION_UNSUPPORTED");
    expect(() =>
      runCpmmHandoffStages({ ...passing(), S7: () => ["MISSING_SPOT_PRICE_SOL"] }),
    ).toThrow("HANDOFF_STAGE_CODE_UNKNOWN:S7:MISSING_SPOT_PRICE_SOL");
  });

  it("the outcome is deeply frozen", () => {
    const o = runCpmmHandoffStages({ ...passing(), S7: () => ["MISSING_MAX_SINGLE_DISPOSAL"] });
    expect(Object.isFrozen(o)).toBe(true);
    expect(Object.isFrozen(o.stages[6])).toBe(true);
    expect(Object.isFrozen(o.refusal!.all)).toBe(true);
  });
});

describe("Step 8 handoff core: the canonical report text (HQ17, HP6)", () => {
  it("HP6 (order): HP3's and HP4's outcomes, each produced twice, give byte-identical text with no clock field", () => {
    const hp3 = () =>
      runCpmmHandoffStages({
        ...passing(),
        S3: () => ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH"],
      });
    const hp4 = () =>
      runCpmmHandoffStages({ ...passing(), S7: () => ["MISSING_MAX_SINGLE_DISPOSAL"] });
    for (const make of [hp3, hp4]) {
      const a = canonicalCpmmHandoffJson(make());
      const b = canonicalCpmmHandoffJson(make());
      expect(a).toBe(b);
      expect(a).not.toMatch(/"(generatedAt|createdAt|timestamp|now|wallClock)[A-Za-z]*"/i);
    }
  });

  it("keys are sorted at every depth, with two-space indentation and a final newline", () => {
    expect(canonicalCpmmHandoffJson({ b: 1, a: { d: [3, { f: 1, e: 2 }], c: null } })).toBe(
      '{\n  "a": {\n    "c": null,\n    "d": [\n      3,\n      {\n        "e": 2,\n        "f": 1\n      }\n    ]\n  },\n  "b": 1\n}\n',
    );
    expect(canonicalCpmmHandoffJson({ x: -0 })).toBe('{\n  "x": 0\n}\n');
  });

  it("values JSON would drop or rewrite silently are refused", () => {
    expect(() => canonicalCpmmHandoffJson({ a: Number.NaN })).toThrow(
      "HANDOFF_JSON_NON_FINITE:$.a",
    );
    expect(() => canonicalCpmmHandoffJson({ a: [Infinity] })).toThrow(
      "HANDOFF_JSON_NON_FINITE:$.a[0]",
    );
    expect(() => canonicalCpmmHandoffJson({ a: undefined })).toThrow(
      "HANDOFF_JSON_UNSUPPORTED:$.a:undefined",
    );
    expect(() => canonicalCpmmHandoffJson({ a: 1n })).toThrow(
      "HANDOFF_JSON_UNSUPPORTED:$.a:bigint",
    );
    expect(() => canonicalCpmmHandoffJson({ a: () => 1 })).toThrow(
      "HANDOFF_JSON_UNSUPPORTED:$.a:function",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Slice C: S1–S5 on verified-result shapes (synthetic; §3.8.1, §5 HQ1–HQ15, HQ17)
// ---------------------------------------------------------------------------------------------

const build = (d: SqDraft): CpmmPaperEvidenceHandoffReport =>
  buildCpmmPaperEvidenceHandoffReport(asInput(d));
const stageStatuses = (r: CpmmPaperEvidenceHandoffReport) =>
  r.outcome.stages.map((s) => `${s.stage}:${s.status}`);
const refusedAt = (r: CpmmPaperEvidenceHandoffReport) =>
  r.outcome.stages.find((s) => s.status === "REFUSED")?.stage ?? null;
/** The refusal of a case expected to refuse at `stage`, with every earlier stage passed. */
function refusal(d: SqDraft, stage: CpmmHandoffStageId): readonly string[] {
  const r = build(d);
  expect(refusedAt(r)).toBe(stage);
  const ids = CPMM_HANDOFF_STAGES.map((s) => s.id);
  const at = ids.indexOf(stage);
  expect(r.outcome.stages.slice(0, at).every((s) => s.status === "PASSED")).toBe(true);
  expect(r.outcome.stages.slice(at + 1).every((s) => s.status === "NOT_CHECKED")).toBe(true);
  expect(r.binding.verified).toBe(at > 0);
  return r.outcome.refusal!.all;
}
const edit = (f: (d: SqDraft, v: Doc) => void): SqDraft => {
  const d = sq();
  f(d, d.verification!);
  return d;
};
const q = (v: Doc): Doc => v.qualification;
const result = (v: Doc): Doc => v.qualification.projection.result;
const sec = (v: Doc): Doc => v.qualification.projection.security;
const flow = (v: Doc): Doc => v.recomputed.paperFlow;
const OTHER = "Other111111111111111111111111111111111111";

describe("Step 8 handoff, slice C: HQ1 and the report's binding", () => {
  it("HQ1 (to S6): SQ passes S1–S6; S7 refuses until the market inputs are supplied (slice E)", () => {
    const r = build(sq());
    expect(stageStatuses(r)).toEqual([
      "S1:PASSED",
      "S2:PASSED",
      "S3:PASSED",
      "S4:PASSED",
      "S5:PASSED",
      "S6:PASSED",
      "S7:REFUSED",
    ]);
    // Synthetic evidence has no MB1 refusal; every gate input is missing (MB8).
    const missing = CPMM_HANDOFF_MARKET_FIELDS.flatMap((f) => (f.code === null ? [] : [f.code]));
    expect(r.outcome.refusal).toEqual({ primary: "MISSING_LIQUIDITY", all: missing });
    const text = sq().resultManifestText!;
    expect(r.binding).toEqual({
      verified: true,
      evidenceOrigin: "SYNTHETIC",
      runId: "sq-run",
      resultManifestSha256: sha256(text),
      securityManifestSha256: SQ.SECURITY_MANIFEST_SHA256,
      target: { poolAddress: SQ.P, candidateMint: SQ.M },
      decisionTimeMs: SQ.D,
      manifest: { read: "ESTABLISHED", version: 4 },
      verifier: { status: "VERIFIED", codes: [], securityCheck: "VERIFIED", securityFindings: [] },
    });
    expect(r.flags).toEqual(CPMM_HANDOFF_FLAGS);
    expect(r.limitations).toEqual(CPMM_HANDOFF_LIMITATIONS);
    expect(Object.isFrozen(r)).toBe(true);
  });

  it("HQ17: SQ twice gives byte-identical text, with no clock field, and the input is not changed", () => {
    const d = sq();
    const before = JSON.stringify(d);
    const a = canonicalCpmmHandoffJson(build(d));
    expect(JSON.stringify(d)).toBe(before);
    expect(canonicalCpmmHandoffJson(build(sq()))).toBe(a);
    expect(a).not.toMatch(/"(generatedAt|createdAt|timestamp|now|wallClock)[A-Za-z]*"/i);
  });

  it("only own data properties are read: a getter is never invoked and counts as missing", () => {
    const d = sq();
    const getter = vi.fn(() => "VERIFIED");
    Object.defineProperty(d.verification!, "status", { get: getter, enumerable: true });
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_NOT_VERIFIED"]);
    expect(getter).not.toHaveBeenCalled();
  });
});

describe("Step 8 handoff, slice C: S1 Evidence (the corrected contract, §3.8.1)", () => {
  it("AW05 credential-free and intact: S1 PASSED, S2 [QUALIFICATION_STATUS], S3–S7 NOT_CHECKED, no market code", () => {
    const r = build(aw05CredentialFree());
    expect(stageStatuses(r)).toEqual([
      "S1:PASSED",
      "S2:REFUSED",
      "S3:NOT_CHECKED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(r.outcome.refusal).toEqual({
      primary: "QUALIFICATION_STATUS",
      all: ["QUALIFICATION_STATUS"],
    });
    expect(r.binding.verified).toBe(true);
    expect(r.binding.manifest).toEqual({ read: "ESTABLISHED", version: 4 });
    expect(r.binding.verifier.status).toBe("ANALYSIS_UNAVAILABLE");
    // No target or D without credentials: the projection's target needs the reconciliation.
    expect(r.binding.target).toBeNull();
    expect(r.binding.decisionTimeMs).toBeNull();
    expect(r.outcome.stages[6]!.codes).toEqual([]);
  });

  it("AW05 without its enumeration: SOURCE_FAILED, SOURCE_MISSING:ENUMERATION, security FAILED gives [EVIDENCE_MISSING, SECURITY_CHECK_FAILED]", () => {
    const d = aw05CredentialFree();
    const v = d.verification!;
    v.status = "SOURCE_FAILED";
    // The security finding is illustrative: S1 refuses on FAILED whatever the findings are.
    v.codes = [
      "ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
      "SECURITY_ROLE:CAPTURE_LEDGER_UNREADABLE",
      "SOURCE_MISSING:ENUMERATION",
    ];
    v.security = {
      status: "FAILED",
      findings: ["CAPTURE_LEDGER_UNREADABLE"],
      stage4b: null,
      ledgerAgreement: null,
    };
    result(v).status = "SOURCE_FAILED";
    sec(v).check = "FAILED";
    const r = build(d);
    expect(r.outcome.refusal).toEqual({
      primary: "EVIDENCE_MISSING",
      all: ["EVIDENCE_MISSING", "SECURITY_CHECK_FAILED"],
    });
    expect(stageStatuses(r).slice(1)).toEqual([
      "S2:NOT_CHECKED",
      "S3:NOT_CHECKED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(r.binding.verified).toBe(false);
    expect(r.binding.verifier.securityCheck).toBe("FAILED");
  });

  it("AW05 with a different enumeration bundle: SOURCE_BINDING_MISMATCH:ENUMERATION gives EVIDENCE_BINDING_MISMATCH first", () => {
    for (const securityFailed of [false, true]) {
      const d = aw05CredentialFree();
      const v = d.verification!;
      v.status = "SOURCE_FAILED";
      v.codes = ["ANALYSIS_CREDENTIALS_NOT_SUPPLIED", "SOURCE_BINDING_MISMATCH:ENUMERATION"];
      if (securityFailed) {
        v.security.status = "FAILED";
        v.security.findings = ["CAPTURE_LEDGER_UNREADABLE"];
      }
      const all = refusal(d, "S1");
      expect(all[0]).toBe("EVIDENCE_BINDING_MISMATCH");
      expect(all).toEqual(
        securityFailed
          ? ["EVIDENCE_BINDING_MISMATCH", "SECURITY_CHECK_FAILED"]
          : ["EVIDENCE_BINDING_MISMATCH"],
      );
    }
  });

  it("an unreadable manifest is an integrity failure with no version code", () => {
    // The verifier could not read it either: INTEGRITY_FAILED, no digest, no security or Q.
    const d = sq();
    d.resultManifestText = null;
    d.verification = {
      status: "INTEGRITY_FAILED",
      codes: [],
      manifestSha256: null,
      outcome: null,
      recomputed: null,
      security: null,
      qualification: null,
    };
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
    expect(build(d).binding.manifest).toEqual({ read: "UNREADABLE", version: null });
    // The handoff could not read a manifest the verifier did read: the same refusal.
    const race = sq();
    race.resultManifestText = null;
    expect(refusal(race, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
  });

  it("a manifest that does not hash to the verifier's digest never establishes its version (even version 5)", () => {
    for (const version of [5, 4, 2]) {
      const d = sq();
      const other = JSON.parse(d.resultManifestText!) as Doc;
      other.version = version;
      // Version 4 is SQ's own: one added byte is enough to break the digest.
      d.resultManifestText = `${JSON.stringify(other)}${version === 4 ? " " : ""}`;
      expect(refusal(d, "S1"), String(version)).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
      expect(build(d).binding.manifest).toEqual({ read: "DIGEST_MISMATCH", version: null });
    }
    // A verifier digest that is not a SHA-256 is not a match either.
    const bad = sq();
    bad.verification!.manifestSha256 = "not-a-digest";
    expect(refusal(bad, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
  });

  it("text that hashes but is not a result manifest with an integer version is an integrity failure, never a version code", () => {
    const cases: Array<[string, string]> = [
      ["not JSON", "{"],
      ["wrong kind", JSON.stringify({ kind: "OTHER", version: 5 })],
      ["version text", JSON.stringify({ kind: "CPMM_ACTIVE_WINDOW_RESULT", version: "5" })],
      ["version fractional", JSON.stringify({ kind: "CPMM_ACTIVE_WINDOW_RESULT", version: 4.5 })],
    ];
    for (const [label, text] of cases) {
      const d = sq();
      d.resultManifestText = text;
      d.verification!.manifestSha256 = sha256(text);
      expect(establishCpmmHandoffManifest(text, sha256(text)).read, label).toBe("INVALID");
      expect(refusal(d, "S1"), label).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
    }
  });

  it("an established version 5 gives MANIFEST_VERSION_UNSUPPORTED only; version 3 the same", () => {
    for (const version of [5, 3]) {
      const d = withManifest(sq(), (m) => {
        m.version = version;
      });
      result(d.verification!).manifestVersion = version;
      expect(refusal(d, "S1"), String(version)).toEqual(["MANIFEST_VERSION_UNSUPPORTED"]);
      expect(build(d).binding.manifest).toEqual({ read: "ESTABLISHED", version });
    }
  });

  it("HP1 and HP2: versions 1 and 2 give [MANIFEST_VERSION_UNSUPPORTED, SECURITY_ABSENT]; S2–S7 are NOT_CHECKED", () => {
    for (const version of [1, 2] as const) {
      const r = build(legacyVersion(version));
      expect(r.outcome.refusal).toEqual({
        primary: "MANIFEST_VERSION_UNSUPPORTED",
        all: ["MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"],
      });
      expect(r.outcome.stages.slice(1).every((s) => s.status === "NOT_CHECKED")).toBe(true);
      expect(r.outcome.refusal!.all.some((c) => c.startsWith("MISSING_"))).toBe(false);
    }
  });

  it("an established version that differs from the one the verifier recognised is an integrity failure", () => {
    const d = sq();
    result(d.verification!).manifestVersion = 3;
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
  });

  it("the security role recorded ABSENT, or the check reporting ABSENT, gives SECURITY_ABSENT", () => {
    const d = withManifest(sq(), (m) => {
      m.security = { role: "SECURITY", status: "ABSENT", reason: "NOT_REQUESTED" };
    });
    d.verification!.security = {
      status: "ABSENT",
      findings: ["NOT_REQUESTED"],
      stage4b: null,
      ledgerAgreement: null,
    };
    expect(refusal(d, "S1")).toEqual(["SECURITY_ABSENT"]);
    const checkOnly = edit((_, v) => {
      v.security.status = "ABSENT";
    });
    expect(refusal(checkOnly, "S1")).toEqual(["SECURITY_ABSENT"]);
  });

  it("a security role recorded in an unrecognised form is an integrity failure", () => {
    const d = withManifest(sq(), (m) => {
      m.security = { role: "SECURITY", status: "MAYBE" };
    });
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
    const projected = edit((_, v) => {
      sec(v).role = "INVALID";
    });
    expect(refusal(projected, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
  });

  it("a missing security bundle (SOURCE_MISSING) gives EVIDENCE_MISSING", () => {
    const d = edit((_, v) => {
      v.status = "SOURCE_FAILED";
      v.codes = ["SOURCE_MISSING:SECURITY"];
      v.security = { status: "SOURCE_MISSING", findings: [], stage4b: null, ledgerAgreement: null };
    });
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_MISSING"]);
  });

  it("a security bundle whose digest differs from the recorded one gives EVIDENCE_BINDING_MISMATCH and SECURITY_CHECK_FAILED", () => {
    const d = edit((_, v) => {
      v.status = "SOURCE_FAILED";
      v.codes = ["SECURITY_ROLE:SOURCE_BINDING_MISMATCH"];
      v.security.status = "FAILED";
      v.security.findings = ["SOURCE_BINDING_MISMATCH"];
      sec(v).readManifestSha256 = "5ec1".padEnd(64, "0");
    });
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_BINDING_MISMATCH", "SECURITY_CHECK_FAILED"]);
  });

  it("a security bundle that fails its own integrity gives EVIDENCE_INTEGRITY_FAILED and SECURITY_CHECK_FAILED", () => {
    const d = edit((_, v) => {
      v.status = "SOURCE_FAILED";
      v.codes = ["SECURITY_ROLE:STAGE4B_INTEGRITY_FAILED"];
      v.security.status = "FAILED";
      v.security.findings = ["STAGE4B_INTEGRITY_FAILED"];
      sec(v).integrity = "FAILED";
    });
    expect(refusal(d, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED", "SECURITY_CHECK_FAILED"]);
  });

  it("each named source code family maps to its S1 code", () => {
    const cases: Array<[string, string]> = [
      ["ROLE_INTEGRITY_FAILED:OBSERVATION", "EVIDENCE_INTEGRITY_FAILED"],
      ["SOURCE_INTEGRITY_FAILED:ACQUISITION", "EVIDENCE_INTEGRITY_FAILED"],
      ["SOURCE_DIGEST_MISMATCH:OBSERVATION", "EVIDENCE_INTEGRITY_FAILED"],
      ["SOURCE_MISSING:BOOTSTRAP", "EVIDENCE_MISSING"],
      ["SOURCE_BINDING_MISMATCH:OBSERVATION", "EVIDENCE_BINDING_MISMATCH"],
      ["SOURCE_LINKAGE_MISMATCH", "EVIDENCE_BINDING_MISMATCH"],
      ["SOURCE_WINDOW_SEMANTICS_MISMATCH", "EVIDENCE_BINDING_MISMATCH"],
      ["SOURCE_ROLE_UNEXPECTED:BOOTSTRAP", "EVIDENCE_BINDING_MISMATCH"],
      ["ROLE_ABSENCE_CONTRADICTED:ENUMERATION", "EVIDENCE_BINDING_MISMATCH"],
      ["ROLE_TABLE_INCONSISTENT", "EVIDENCE_BINDING_MISMATCH"],
      ["HISTORY_EVIDENCE_IN_V4_BUNDLE", "EVIDENCE_BINDING_MISMATCH"],
    ];
    for (const [code, expected] of cases) {
      const d = edit((_, v) => {
        v.status = "SOURCE_FAILED";
        v.codes = [code];
      });
      expect(refusal(d, "S1"), code).toEqual([expected]);
    }
    const integrity = edit((_, v) => {
      v.status = "INTEGRITY_FAILED";
      v.codes = ["FILE_DIGEST_MISMATCH"];
    });
    expect(refusal(integrity, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED"]);
  });

  it("fail-closed: an unnamed source or role code, SOURCE_FAILED with no cause, or an unrecognised status gives EVIDENCE_NOT_VERIFIED", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      [
        "ROLE_REPLAY_MISMATCH",
        (v) => {
          v.status = "SOURCE_FAILED";
          v.codes = ["ROLE_REPLAY_MISMATCH:OBSERVATION"];
        },
      ],
      ["an unnamed code with VERIFIED", (v) => (v.codes = ["SOURCE_SOMETHING_NEW"])],
      ["SOURCE_FAILED, no code", (v) => (v.status = "SOURCE_FAILED")],
      ["async status", (v) => (v.status = "SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION")],
      ["unknown status", (v) => (v.status = "VERIFIED_LATER")],
      ["status missing", (v) => delete v.status],
      ["codes not a list", (v) => (v.codes = "SOURCE_MISSING:ENUMERATION")],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          edit((_, v) => f(v)),
          "S1",
        ),
        label,
      ).toEqual(["EVIDENCE_NOT_VERIFIED"]);
    }
    // When a named code fired, the catch-all adds nothing.
    const named = edit((_, v) => {
      v.status = "SOURCE_FAILED";
      v.codes = ["ROLE_REPLAY_MISMATCH:OBSERVATION", "SOURCE_MISSING:BOOTSTRAP"];
    });
    expect(refusal(named, "S1")).toEqual(["EVIDENCE_MISSING"]);
    // No verification at all: no digest to bind the text to, and nothing verified.
    const none = sq();
    none.verification = null;
    expect(refusal(none, "S1")).toEqual(["EVIDENCE_INTEGRITY_FAILED", "EVIDENCE_NOT_VERIFIED"]);
  });

  it("the pass-through statuses raise no S1 code: Q judges them at S2", () => {
    for (const status of [
      "ANALYSIS_UNAVAILABLE",
      "DECISION_STATE_INCONSISTENT",
      "CLAIMS_INCONSISTENT",
      "RECOMPUTATION_MISMATCH",
    ]) {
      const d = edit((_, v) => {
        v.status = status;
        q(v).status = "NOT_EVALUABLE";
        q(v).reasons = [status];
        q(v).gate11Inputs = null;
      });
      expect(refusal(d, "S2"), status).toEqual(["QUALIFICATION_STATUS"]);
    }
  });

  it("HQ8: a context other than PAPER_SIMULATION or BACKTEST gives PAPER_ONLY; BACKTEST passes S1", () => {
    for (const context of ["PRODUCTION", "LIVE", ""]) {
      const d = sq();
      d.conversion.executionContext = context;
      expect(refusal(d, "S1"), context).toEqual(["PAPER_ONLY"]);
    }
    const backtest = sq();
    backtest.conversion.executionContext = "BACKTEST";
    expect(build(backtest).outcome.stages[0]!.status).toBe("PASSED");
  });
});

describe("Step 8 handoff, slice C: S2 Qualification", () => {
  it("HQ13: any Q status but QUALIFIED gives QUALIFICATION_STATUS", () => {
    for (const status of [
      "REQUIREMENTS_UNDECIDED",
      "NOT_QUALIFIED",
      "CONTRADICTED",
      "NOT_EVALUABLE",
    ]) {
      const d = edit((_, v) => {
        q(v).status = status;
        q(v).gate11Inputs = null;
      });
      expect(refusal(d, "S2"), status).toEqual(["QUALIFICATION_STATUS"]);
    }
    const reasons = edit((_, v) => {
      q(v).reasons = ["T3_OPEN"];
    });
    expect(refusal(reasons, "S2")).toEqual(["QUALIFICATION_STATUS"]);
    const none = edit((_, v) => {
      v.qualification = null;
    });
    expect(refusal(none, "S2")).toEqual(["QUALIFICATION_STATUS"]);
  });

  it("HQ14: gate11Inputs without QUALIFIED, or QUALIFIED without them, gives CONTRADICTED_GATE11_INPUTS", () => {
    const undecided = edit((_, v) => {
      q(v).status = "REQUIREMENTS_UNDECIDED";
    });
    expect(refusal(undecided, "S2")).toEqual([
      "QUALIFICATION_STATUS",
      "CONTRADICTED_GATE11_INPUTS",
    ]);
    const missing = edit((_, v) => {
      q(v).gate11Inputs = null;
    });
    expect(refusal(missing, "S2")).toEqual(["CONTRADICTED_GATE11_INPUTS"]);
  });

  it("HQ11: a Q flag, a paper-flow non-certification or a gate 11 admission flag set gives CONTRADICTED_FLAGS", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      ["Q flag", (v) => (q(v).flags.qualificationEligible = true)],
      ["Q flag added", (v) => (q(v).flags.extra = false)],
      ["paper-flow flag", (v) => (flow(v).nonCertifications.isPaperQualified = true)],
      ["strategyGateAdmitted", (v) => (q(v).gate11Inputs.strategyGateAdmitted = true)],
      ["thresholdsApplied", (v) => (q(v).gate11Inputs.thresholdsApplied = true)],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          edit((_, v) => f(v)),
          "S2",
        ),
        label,
      ).toEqual(["CONTRADICTED_FLAGS"]);
    }
  });

  it("HQ12: relabelled provenance gives PROVENANCE_MISMATCH", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      ["bundlerProvenance", (v) => (q(v).gate11Inputs.bundlerProvenance = "VERIFIED")],
      ["bundlerMetric", (v) => (q(v).gate11Inputs.bundlerMetric = "BUNDLER_SHARE")],
      ["source", (v) => (q(v).gate11Inputs.source = "PROVIDER")],
      ["requireVerifiedHolders", (v) => (q(v).gate11Inputs.requireVerifiedHolders = false)],
      ["eligibilityBasis", (v) => (q(v).provenance.eligibilityBasis = "AT_DECISION")],
      [
        "after sealing",
        (v) => (q(v).provenance.decisionTimeProvenanceEstablishedAfterSealing = true),
      ],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          edit((_, v) => f(v)),
          "S2",
        ),
        label,
      ).toEqual(["PROVENANCE_MISMATCH"]);
    }
  });
});

describe("Step 8 handoff, slice C: S3 Identity and time", () => {
  it("HQ9: the candidate or the security plan not P/M gives IDENTITY_MISMATCH", () => {
    const cases: Array<[string, (d: SqDraft, v: Doc) => void]> = [
      ["candidate pool", (d) => (d.conversion.candidate!.poolId = OTHER)],
      ["candidate mint", (d) => (d.conversion.candidate!.mintAddress = OTHER)],
      ["no candidate", (d) => (d.conversion.candidate = null)],
      ["plan target", (_, v) => (sec(v).plan.target.candidateMint = OTHER)],
    ];
    for (const [label, f] of cases) {
      expect(refusal(edit(f), "S3"), label).toEqual(["IDENTITY_MISMATCH"]);
    }
  });

  it("HQ9: gate11Inputs for another mint or another D gives GATE11_BINDING_MISMATCH", () => {
    const mint = edit((_, v) => {
      q(v).gate11Inputs.candidateMint = OTHER;
    });
    expect(refusal(mint, "S3")).toEqual(["GATE11_BINDING_MISMATCH"]);
    const time = edit((_, v) => {
      q(v).gate11Inputs.decisionTimeMs = SQ.D - 1;
    });
    expect(refusal(time, "S3")).toEqual(["GATE11_BINDING_MISMATCH"]);
  });

  it("HP3: both identity codes in order, S4–S7 NOT_CHECKED, so no disposal code", () => {
    const d = edit((d, v) => {
      d.conversion.candidate!.poolId = OTHER;
      q(v).gate11Inputs.decisionTimeMs = SQ.D + 1;
    });
    const r = build(d);
    expect(r.outcome.refusal).toEqual({
      primary: "IDENTITY_MISMATCH",
      all: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH"],
    });
    expect(stageStatuses(r).slice(3)).toEqual([
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(r.outcome.refusal!.all).not.toContain("MISSING_MAX_SINGLE_DISPOSAL");
  });

  it("HQ6: the cutoff retrieved more than 15,000 ms before D, after D, or not recorded gives STALE_AT_D", () => {
    const at = (retrievedAtMs: number | null) =>
      edit((_, v) => {
        if (retrievedAtMs === null) result(v).enumeration = null;
        else result(v).enumeration.cutoff.retrievedAtMs = retrievedAtMs;
      });
    expect(refusal(at(SQ.D - 15_001), "S3")).toEqual(["STALE_AT_D"]);
    expect(refusal(at(SQ.D + 1), "S3")).toEqual(["STALE_AT_D"]);
    expect(refusal(at(null), "S3")).toEqual(["STALE_AT_D"]);
    // The boundaries pass S3.
    expect(build(at(SQ.D - 15_000)).outcome.stages[2]!.status).toBe("PASSED");
    expect(build(at(SQ.D)).outcome.stages[2]!.status).toBe("PASSED");
  });

  it("HQ7: converted at another time than D, or a plan or recomputation for another D, gives NOT_AS_OF_D", () => {
    const cases: Array<[string, (d: SqDraft, v: Doc) => void]> = [
      ["D + 1", (d) => (d.conversion.conversionTimeMs = SQ.D + 1)],
      ["no conversion time", (d) => (d.conversion.conversionTimeMs = null)],
      ["plan D", (_, v) => (sec(v).plan.decisionTimeMs = SQ.D - 1)],
      ["recomputed D", (_, v) => (v.recomputed.decisionTimeMs = SQ.D - 1)],
    ];
    for (const [label, f] of cases) {
      expect(refusal(edit(f), "S3"), label).toEqual(["NOT_AS_OF_D"]);
    }
  });
});

/** Where SQ keeps each §2 flow field (S4). */
const FLOW_PATHS: Readonly<Record<string, (v: Doc) => [Doc, string]>> = {
  "window.startMs": (v) => [flow(v).paperFlow, "windowStartMs"],
  "window.endMs": (v) => [flow(v).paperFlow, "windowEndMs"],
  epoch: (v) => [flow(v).paperFlow, "validatedEpoch"],
  buys: (v) => [v.recomputed.counts, "buys"],
  sells: (v) => [v.recomputed.counts, "sells"],
  flowRatio: (v) => [v.recomputed.counts, "flowRatio"],
  unit: (v) => [v.recomputed.counts, "unit"],
  outcome: (v) => [result(v), "outcome"],
  paperOnlyFlowEligible: (v) => [result(v), "paperOnlyFlowEligible"],
  paperFlowEligibleAsOfDecision: (v) => [result(v), "paperFlowEligibleAsOfDecision"],
  qualificationReason: (v) => [flow(v).paperFlow, "reason"],
  providerAssumptions: (v) => [flow(v), "providerAssumptions"],
  uncertainties: (v) => [flow(v), "unresolvedUncertainties"],
};

/** Where SQ keeps each §2 security value (S5). */
const SECURITY_PATHS: Readonly<Record<string, (v: Doc) => [Doc, string]>> = {
  mintAuthorityDisabled: (v) => [sec(v).scoped.parts, "MINT_AUTHORITY"],
  freezeAuthorityDisabled: (v) => [sec(v).scoped.parts, "FREEZE_AUTHORITY"],
  splTokenProgram: (v) => [sec(v).scoped.parts, "TOKEN_PROGRAM"],
  rugScore: (v) => [q(v).gate11Inputs, "rugScore"],
  hasDangerRisk: (v) => [q(v).gate11Inputs, "hasDangerRisk"],
  top10HolderPct: (v) => [q(v).gate11Inputs, "top10HolderPct"],
  holdersCount: (v) => [q(v).gate11Inputs, "holdersCount"],
  bundlerPct: (v) => [q(v).gate11Inputs, "bundlerPct"],
};

describe("Step 8 handoff, slice C: S4 Flow", () => {
  it("HQ15 (flow): each §2 flow field absent, null or of the wrong type gives its own code, never a default", () => {
    expect(Object.keys(FLOW_PATHS)).toEqual(CPMM_HANDOFF_FLOW_FIELD_CODES.map(([f]) => f));
    for (const [field, code] of CPMM_HANDOFF_FLOW_FIELD_CODES) {
      // A text value is a valid unit, outcome or reason, so only the other two are wrong types there.
      const textField = field === "unit" || field === "outcome" || field === "qualificationReason";
      for (const replace of textField ? [undefined, null, 7] : [undefined, null, "7"]) {
        const d = edit((_, v) => {
          const [owner, key] = FLOW_PATHS[field]!(v);
          if (replace === undefined) delete owner[key];
          else owner[key] = replace;
        });
        expect(refusal(d, "S4"), `${field}=${String(replace)}`).toEqual([code]);
      }
    }
  });

  it("HQ5: an eligible outcome with 0 buys and 0 sells gives CONTRADICTED_EMPTY_WINDOW", () => {
    const d = edit((_, v) => {
      Object.assign(v.recomputed.counts, { buys: 0, sells: 0, flowRatio: 1 });
    });
    expect(refusal(d, "S4")).toEqual(["CONTRADICTED_EMPTY_WINDOW"]);
  });

  it("HQ10: flowRatio 2.5 with 3/1 gives FLOW_RATIO_MISMATCH; HQ2's sell-heavy window passes S4", () => {
    const d = edit((_, v) => {
      v.recomputed.counts.flowRatio = 2.5;
    });
    expect(refusal(d, "S4")).toEqual(["FLOW_RATIO_MISMATCH"]);
    // HQ2 (1/3, the policy's ratio 0.33) passes S4: the counts are carried, not judged here.
    const hq2 = edit((_, v) => {
      Object.assign(v.recomputed.counts, { buys: 1, sells: 3, flowRatio: 0.33 });
    });
    expect(build(hq2).outcome.stages[3]!.status).toBe("PASSED");
  });

  it("a window that is not sixty seconds, or a flow decided at another D, gives FLOW_WINDOW_MISMATCH", () => {
    const span = edit((_, v) => {
      flow(v).paperFlow.windowStartMs = SQ.C - 59_999;
    });
    expect(refusal(span, "S4")).toEqual(["FLOW_WINDOW_MISMATCH"]);
    const time = edit((_, v) => {
      flow(v).paperFlow.decisionTimeMs = SQ.D - 1;
    });
    expect(refusal(time, "S4")).toEqual(["FLOW_WINDOW_MISMATCH"]);
  });

  it("an outcome, status, marker or unit that contradicts eligibility gives CONTRADICTED_FLOW_OUTCOME", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      ["outcome", (v) => (result(v).outcome = "DECIDED_REFUSED")],
      ["flow status", (v) => (flow(v).status = "REFUSED")],
      ["paperOnlyFlowEligible", (v) => (result(v).paperOnlyFlowEligible = false)],
      ["as of decision", (v) => (result(v).paperFlowEligibleAsOfDecision = false)],
      ["unit", (v) => (v.recomputed.counts.unit = "SIGNATURES")],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          edit((_, v) => f(v)),
          "S4",
        ),
        label,
      ).toEqual(["CONTRADICTED_FLOW_OUTCOME"]);
    }
  });
});

describe("Step 8 handoff, slice C: S5 Security values", () => {
  it("HQ15 (security): each §2 security value missing gives its own code, never a default", () => {
    expect(Object.keys(SECURITY_PATHS)).toEqual(CPMM_HANDOFF_SECURITY_FIELD_CODES.map(([f]) => f));
    for (const [field, code] of CPMM_HANDOFF_SECURITY_FIELD_CODES) {
      for (const replace of [undefined, null]) {
        const d = edit((_, v) => {
          const [owner, key] = SECURITY_PATHS[field]!(v);
          if (replace === undefined) delete owner[key];
          else owner[key] = replace;
        });
        expect(refusal(d, "S5"), `${field}=${String(replace)}`).toEqual([code]);
      }
    }
  });

  it("an authority part that is not ok, or not on a FULL basis, is not a disabled authority", () => {
    const notOk = edit((_, v) => {
      sec(v).scoped.parts.FREEZE_AUTHORITY.ok = false;
    });
    expect(refusal(notOk, "S5")).toEqual(["MISSING_FREEZE_AUTHORITY_DISABLED"]);
    const metadata = edit((_, v) => {
      sec(v).scoped.parts.TOKEN_PROGRAM.basis = "METADATA";
    });
    expect(refusal(metadata, "S5")).toEqual(["MISSING_SPL_TOKEN_PROGRAM"]);
  });

  it("a holder count that is not an integer, or a value of the wrong type, is missing", () => {
    const fractional = edit((_, v) => {
      q(v).gate11Inputs.holdersCount = 480.5;
    });
    expect(refusal(fractional, "S5")).toEqual(["MISSING_HOLDERS_COUNT"]);
    const text = edit((_, v) => {
      q(v).gate11Inputs.rugScore = "120";
    });
    expect(refusal(text, "S5")).toEqual(["MISSING_RUG_SCORE"]);
  });

  it("HQ4: a percentage where a fraction belongs, or a negative score or count, gives UNIT_OUT_OF_RANGE", () => {
    const cases: Array<[string, (g: Doc) => void]> = [
      ["top10HolderPct 22", (g) => (g.top10HolderPct = 22)],
      ["bundlerPct 4.4", (g) => (g.bundlerPct = 4.4)],
      ["bundlerPct negative", (g) => (g.bundlerPct = -0.01)],
      ["rugScore negative", (g) => (g.rugScore = -1)],
      ["holdersCount negative", (g) => (g.holdersCount = -1)],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          edit((_, v) => f(q(v).gate11Inputs)),
          "S5",
        ),
        label,
      ).toEqual(["UNIT_OUT_OF_RANGE"]);
    }
    // HQ3's concentration above the default (0.31) is a valid fraction: S5 passes.
    const hq3 = edit((_, v) => {
      q(v).gate11Inputs.top10HolderPct = 0.31;
    });
    expect(build(hq3).outcome.stages[4]!.status).toBe("PASSED");
  });
});

// ---------------------------------------------------------------------------------------------
// Slice D: S6, the §3.3 P1 LP path (synthetic; HL1–HL7)
// ---------------------------------------------------------------------------------------------

const lpBound = (d: SqDraft): Doc => d.lpBinding!;
const lpClaim = (d: SqDraft): Doc => lpBound(d).verification.recomputation.recomputed;
const lpFacts = (d: SqDraft): Doc => lpClaim(d).lp.facts;
/** Sets the LP facts and keeps `issued` and `burned` consistent with them. */
function setLp(d: SqDraft, poolLpSupply: string, lpMintSupply: string): void {
  const issued = BigInt(poolLpSupply) - 100n;
  Object.assign(lpFacts(d), {
    poolLpSupply,
    lpMintSupply,
    initialUnmintedLp: "100",
    issued: issued.toString(),
    burned: (issued - BigInt(lpMintSupply)).toString(),
  });
}
/** Marks the LP part not satisfied in the claim, the bundle's scoped result and the projection. */
function markBelowThreshold(d: SqDraft): void {
  Object.assign(lpClaim(d).lp, { status: "BELOW_THRESHOLD", satisfied: false });
  Object.assign(lpBound(d).verification.scoped.lp, { status: "BELOW_THRESHOLD", satisfied: false });
  Object.assign(sec(d.verification!).scoped.parts.LP, { status: "BELOW_THRESHOLD", ok: false });
}
const lpEdit = (f: (d: SqDraft) => void): SqDraft => {
  const d = sq();
  f(d);
  return d;
};

describe("Step 8 handoff, slice D: S6 LP (§3.3)", () => {
  it("HL1: the amounts are re-checked exactly and handed over unchanged: 9,500 bps, lpBurnPct 95.00", () => {
    const r = build(sq());
    expect(r.outcome.stages[5]).toEqual({ stage: "S6", name: "LP", status: "PASSED", codes: [] });
    expect(r.lp).toEqual({
      status: "PASSED",
      securityManifestSha256: SQ.SECURITY_MANIFEST_SHA256,
      amounts: {
        poolLpSupply: "1000000100",
        lpMintSupply: "50000000",
        initialUnmintedLp: "100",
        issued: "1000000000",
        burned: "950000000",
        bps: 9500,
        lpBurnPct: 95,
        lpBurnPctText: "95.00",
        metricProvenance: "SEALED_LP_BATCH_AT_D",
      },
    });
  });

  it("HL2: no P1 read, or a read of another bundle, gives LP_BINDING_MISMATCH and no amounts", () => {
    const cases: Array<[string, (d: SqDraft) => void]> = [
      ["no read", (d) => (d.lpBinding = null)],
      ["another bundle", (d) => (lpBound(d).manifestSha256 = "0".repeat(64))],
      ["no digest", (d) => (lpBound(d).manifestSha256 = null)],
    ];
    for (const [label, f] of cases) {
      const d = lpEdit(f);
      expect(refusal(d, "S6"), label).toEqual(["LP_BINDING_MISMATCH"]);
      expect(build(d).lp, label).toEqual({
        status: "REFUSED",
        securityManifestSha256: d.lpBinding === null ? null : lpBound(d).manifestSha256,
        amounts: null,
      });
    }
    // A read digest that differs from the recorded one never reaches S6: S1 refuses it.
    const unrecorded = lpEdit((d) => (sec(d.verification!).readManifestSha256 = "1".repeat(64)));
    expect(refusal(unrecorded, "S1")).toEqual(["EVIDENCE_BINDING_MISMATCH"]);
  });

  it("HL3: an LP batch not reproduced on the full basis, a failed integrity, or no recomputed facts gives LP_BINDING_MISMATCH", () => {
    const cases: Array<[string, (d: SqDraft) => void]> = [
      [
        "LIMITED_BY_REDACTION",
        (d) =>
          (lpBound(d).verification.recomputation.components.LP_BATCH.status =
            "LIMITED_BY_REDACTION"),
      ],
      [
        "MISSING_EVIDENCE",
        (d) =>
          (lpBound(d).verification.recomputation.components.LP_BATCH.status = "MISSING_EVIDENCE"),
      ],
      [
        "basis METADATA",
        (d) => (lpBound(d).verification.recomputation.components.LP_BATCH.basis = "METADATA"),
      ],
      [
        "recomputation MISMATCH",
        (d) => (lpBound(d).verification.recomputation.status = "MISMATCH"),
      ],
      ["integrity FAILED", (d) => (lpBound(d).verification.integrity.status = "FAILED")],
      ["no claim", (d) => (lpBound(d).verification.recomputation.recomputed = null)],
      ["no facts", (d) => (lpClaim(d).lp.facts = null)],
      ["no components", (d) => (lpBound(d).verification.recomputation.components = null)],
    ];
    for (const [label, f] of cases) {
      const d = lpEdit(f);
      expect(refusal(d, "S6"), label).toEqual(["LP_BINDING_MISMATCH"]);
      expect(build(d).lp!.amounts, label).toBeNull();
    }
  });

  it("HL4: another D, target, slot floor, LP outcome or LP context slot gives LP_BINDING_MISMATCH", () => {
    const cases: Array<[string, (d: SqDraft) => void]> = [
      ["claim D", (d) => (lpClaim(d).decisionTimeMs = SQ.D - 1)],
      ["claim pool", (d) => (lpClaim(d).target.poolAddress = OTHER)],
      ["claim mint", (d) => (lpClaim(d).target.candidateMint = OTHER)],
      ["slot floor", (d) => (lpClaim(d).minimumContextSlot = SQ.CUTOFF_SLOT + 1)],
      ["LP context slot", (d) => (lpClaim(d).lp.provenance.contextSlot = SQ.LP_CONTEXT_SLOT + 1)],
      ["no provenance", (d) => (lpClaim(d).lp.provenance = null)],
      ["LP status", (d) => (lpClaim(d).lp.status = "BELOW_THRESHOLD")],
      ["LP code", (d) => (lpClaim(d).lp.code = "LP_CODE")],
      ["LP satisfied", (d) => (lpClaim(d).lp.satisfied = false)],
      ["projection LP basis", (d) => (sec(d.verification!).scoped.parts.LP.basis = "METADATA")],
      ["projection LP slot", (d) => (sec(d.verification!).scoped.contextSlots.lp = null)],
    ];
    for (const [label, f] of cases) {
      expect(refusal(lpEdit(f), "S6"), label).toEqual(["LP_BINDING_MISMATCH"]);
    }
  });

  it("rule 6: the bundle's scoped result differing from the projection's on a shared field gives LP_BINDING_MISMATCH", () => {
    const cases: Array<[string, (s: Doc) => void]> = [
      ["status", (s) => (s.status = "NOT_ESTABLISHED")],
      ["reasons", (s) => (s.reasons = ["SQ_REASON"])],
      ["lpAndAuthoritiesSatisfied", (s) => (s.lpAndAuthoritiesSatisfied = false)],
      ["mint authority passed", (s) => (s.mintAuthority.passed = false)],
      ["token program status", (s) => (s.tokenProgram.status = "TOKEN_2022")],
      ["bundler part", (s) => (s.bundler = null)],
      ["mint slot", (s) => (s.slots.mintContextSlot = SQ.MINT_CONTEXT_SLOT + 1)],
      ["requirements", (s) => (s.securityRequirementsComplete = false)],
      ["requirement codes", (s) => (s.requirementCodes = ["SQ_CODE"])],
    ];
    for (const [label, f] of cases) {
      const d = lpEdit((d) => f(lpBound(d).verification.scoped));
      expect(refusal(d, "S6"), label).toEqual(["LP_BINDING_MISMATCH"]);
    }
  });

  it("HL5: inconsistent or non-canonical amounts, an issued supply of 0, or another initial unminted LP gives LP_ARITHMETIC", () => {
    const cases: Array<[string, (f: Doc) => void]> = [
      ["burned inconsistent", (f) => (f.burned = "950000001")],
      ["issued inconsistent", (f) => (f.issued = "999999999")],
      ["leading zero", (f) => (f.lpMintSupply = "050000000")],
      ["exponent", (f) => (f.poolLpSupply = "1e9")],
      ["negative", (f) => (f.burned = "-5")],
      ["number, not text", (f) => (f.issued = 1_000_000_000)],
      ["issued null", (f) => (f.issued = null)],
      ["initial unminted LP", (f) => (f.initialUnmintedLp = "101")],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          lpEdit((d) => f(lpFacts(d))),
          "S6",
        ),
        label,
      ).toEqual(["LP_ARITHMETIC"]);
    }
    const zero = lpEdit((d) => setLp(d, "100", "0"));
    expect(refusal(zero, "S6")).toEqual(["LP_ARITHMETIC"]);
    // A mint supply above the issued supply gives a negative burn, which is not canonical.
    const negative = lpEdit((d) => {
      setLp(d, "1000000100", "1000000001");
      lpFacts(d).burned = "-1";
    });
    expect(refusal(negative, "S6")).toEqual(["LP_ARITHMETIC"]);
  });

  it("HL6: the 90% rule disagreeing with `satisfied`, either way, gives LP_ARITHMETIC; the boundary agrees", () => {
    // satisfied: true with 89.99999990% burned.
    const below = lpEdit((d) => setLp(d, "1000000100", "100000001"));
    expect(refusal(below, "S6")).toEqual(["LP_ARITHMETIC"]);
    // satisfied: false with 95% burned.
    const reverse = lpEdit(markBelowThreshold);
    expect(refusal(reverse, "S6")).toEqual(["LP_ARITHMETIC"]);
    // Exactly 90%: satisfied, 9,000 bps.
    const at = build(lpEdit((d) => setLp(d, "1000000100", "100000000")));
    expect(at.outcome.stages[5]!.status).toBe("PASSED");
    expect(at.lp!.amounts).toMatchObject({ bps: 9000, lpBurnPct: 90, lpBurnPctText: "90.00" });
    // Just below 90% and not satisfied: agrees, 8,999 bps.
    const under = build(
      lpEdit((d) => {
        setLp(d, "1000000100", "100000001");
        markBelowThreshold(d);
      }),
    );
    expect(under.outcome.stages[5]!.status).toBe("PASSED");
    expect(under.lp!.amounts).toMatchObject({
      bps: 8999,
      lpBurnPct: 89.99,
      lpBurnPctText: "89.99",
    });
  });

  it("HL7: amounts above 2^53 are exact BigInt results, handed over as the same strings", () => {
    const d = lpEdit((d) => setLp(d, "18446744073709551615", "1844674407370955151"));
    const r = build(d);
    expect(r.outcome.stages[5]!.status).toBe("PASSED");
    expect(r.lp!.amounts).toEqual({
      poolLpSupply: "18446744073709551615",
      lpMintSupply: "1844674407370955151",
      initialUnmintedLp: "100",
      issued: "18446744073709551515",
      burned: "16602069666338596364",
      bps: 9000,
      lpBurnPct: 90,
      lpBurnPctText: "90.00",
      metricProvenance: "SEALED_LP_BATCH_AT_D",
    });
    // The same amounts as floats would have rounded: the strings are not rebuilt from numbers.
    expect(String(Number("18446744073709551515"))).not.toBe("18446744073709551515");
    // A burn off by one unit above 2^53 is still caught.
    const off = lpEdit((d) => {
      setLp(d, "18446744073709551615", "1844674407370955151");
      lpFacts(d).burned = "16602069666338596365";
    });
    expect(refusal(off, "S6")).toEqual(["LP_ARITHMETIC"]);
  });

  it("S6 not checked: the report has no LP section", () => {
    const d = sq();
    d.conversion.executionContext = "PRODUCTION";
    expect(build(d).lp).toBeNull();
    expect(build(aw05CredentialFree()).lp).toBeNull();
  });
});
