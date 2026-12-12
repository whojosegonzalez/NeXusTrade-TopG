/**
 * Step 8 CPMM paper evidence handoff, the pure core: stage table, refusal engine and canonical
 * report text (design docs/research-planning/cpmm-step8-evidence-handoff-design.md, revision 9,
 * §3.8 and §3.8.1). Synthetic and offline: no credential, request, configuration or write.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { WatchlistCandidateItem } from "@nexustrade/shared";
import {
  BUY_GATE_DEFAULTS,
  BuyGateTriggerService,
} from "../candidate-scanner/BuyGateTriggerService.js";
import { WSOL_MINT_ADDRESS } from "../candidate-scanner/DexScreenerCpmmCandidateMarketParser.js";
import { CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS } from "./cpmm-active-window-result-evidence.js";
import { CPMM_PAPER_FLOW_UNCERTAINTIES } from "./cpmm-paper-flow-policy.js";
import {
  CPMM_HANDOFF_FLAGS,
  CPMM_HANDOFF_FLOW_FIELD_CODES,
  CPMM_HANDOFF_MIN_ESTABLISHED_HOLDERS,
  CPMM_HANDOFF_LIMITATIONS,
  CPMM_HANDOFF_MARKET_FIELDS,
  CPMM_HANDOFF_SECURITY_FIELD_CODES,
  CPMM_HANDOFF_STAGES,
  buildCpmmPaperEvidenceHandoffReport,
  canonicalCpmmHandoffJson,
  cpmmHandoffEstablishedBranch,
  establishCpmmHandoffManifest,
  runCpmmHandoffStages,
  type CpmmHandoffMarketField,
  type CpmmHandoffStageCheck,
  type CpmmHandoffStageId,
  type CpmmPaperEvidenceHandoffReport,
} from "./cpmm-paper-evidence-handoff-core.js";
import {
  SQ,
  SQ_MARKET,
  asInput,
  aw05CredentialFree,
  legacyVersion,
  sha256,
  sq,
  sqMarket,
  sqPair,
  sqProviderMarket,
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
      S6: ["LP_BINDING_MISMATCH", "LP_ARITHMETIC", "LP_BELOW_THRESHOLD"],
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
  it("HQ1: SQ passes all seven stages; the binding is verified and copied from the bundle", () => {
    const r = build(sq());
    expect(stageStatuses(r)).toEqual([
      "S1:PASSED",
      "S2:PASSED",
      "S3:PASSED",
      "S4:PASSED",
      "S5:PASSED",
      "S6:PASSED",
      "S7:PASSED",
    ]);
    expect(r.outcome.handoff).toBe("ACCEPTED");
    expect(r.outcome.refusal).toBeNull();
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

  it("HL6: the 90% rule disagreeing with `satisfied`, either way, gives LP_ARITHMETIC; agreeing below 90% gives LP_BELOW_THRESHOLD", () => {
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
    // Just below 90% and not satisfied: the sources agree, and the policy refuses; 8,999 bps.
    const under = build(
      lpEdit((d) => {
        setLp(d, "1000000100", "100000001");
        markBelowThreshold(d);
      }),
    );
    expect(under.outcome.stages[5]).toMatchObject({
      status: "REFUSED",
      codes: ["LP_BELOW_THRESHOLD"],
    });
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

// ---------------------------------------------------------------------------------------------
// Slice E: S7, market inputs (synthetic; HM1–HM9, HQ16, HQ16a, HS3–HS5, the real-bundle case)
// ---------------------------------------------------------------------------------------------

const values = (d: SqDraft): Doc => d.market!.values;
const withMarket = (f: (d: SqDraft, values: Doc) => void, market?: Doc): SqDraft => {
  const d = sq();
  if (market !== undefined) d.market = market;
  f(d, values(d));
  return d;
};
const provider = (pair: Doc = sqPair()): SqDraft => withMarket(() => {}, sqProviderMarket(pair));
const read0 = (d: SqDraft): Doc => d.market!.providerReads[0];
/** Replaces the provider read's body and keeps its sealed digest in step. */
function setBody(d: SqDraft, body: string): void {
  read0(d).body = body;
  read0(d).sealedBodySha256 = sha256(body);
}
const MISSING_ALL = CPMM_HANDOFF_MARKET_FIELDS.flatMap((f) => (f.code === null ? [] : [f.code]));

describe("Step 8 handoff, slice E: HQ1 accepted, with the record and the strategy inputs", () => {
  it("HQ1: SQ is ACCEPTED; the record, strategy inputs and report fields are as §2 and §3", () => {
    const r = build(sq());
    expect(r.outcome).toEqual({
      handoff: "ACCEPTED",
      refusal: null,
      stages: CPMM_HANDOFF_STAGES.map((s) => ({
        stage: s.id,
        name: s.name,
        status: "PASSED",
        codes: [],
      })),
    });
    const text = sq().resultManifestText!;
    expect(r.record).toEqual({
      kind: "CPMM_PAPER_EVIDENCE_HANDOFF",
      version: 1,
      binding: {
        runId: "sq-run",
        resultManifestSha256: sha256(text),
        securityManifestSha256: SQ.SECURITY_MANIFEST_SHA256,
        target: { poolAddress: SQ.P, candidateMint: SQ.M },
      },
      time: {
        decisionTimeMs: SQ.D,
        window: { startMs: SQ.C - 60_000, endMs: SQ.C },
        cutoff: { slot: SQ.CUTOFF_SLOT, retrievedAtMs: SQ.CUTOFF_RETRIEVED_AT_MS },
        cutoffAgeMs: 4_000,
        epoch: 1,
      },
      flow: {
        buys: 3,
        sells: 1,
        flowRatio: 3,
        unit: "SWAP_EVENTS",
        outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
        paperOnlyFlowEligible: true,
        paperFlowEligibleAsOfDecision: true,
        qualificationReason: "ACTIVE_WINDOW_RESOLVED_TARGET_SWAPS",
        providerAssumptions: ["SQ synthetic provider assumption"],
        uncertainties: ["SQ synthetic slice uncertainty", ...CPMM_PAPER_FLOW_UNCERTAINTIES],
      },
      security: {
        lp: {
          poolLpSupply: "1000000100",
          lpMintSupply: "50000000",
          initialUnmintedLp: "100",
          issued: "1000000000",
          burned: "950000000",
          bps: 9500,
          lpBurnPct: 95,
          lpBurnPctText: "95.00",
          metricProvenance: "SEALED_LP_BATCH_AT_D",
          policy: "100 * burned >= 90 * issued",
          contextSlot: SQ.LP_CONTEXT_SLOT,
        },
        authorities: {
          mintAuthorityDisabled: true,
          freezeAuthorityDisabled: true,
          splTokenProgram: true,
        },
        rugScore: 120,
        hasDangerRisk: false,
        top10HolderPct: 0.22,
        holdersCount: 480,
        bundlerPct: 0.04,
        bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED",
        bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY",
        requireVerifiedHolders: true,
      },
      status: {
        qualification: { status: "QUALIFIED", reasons: [] },
        provenance: {
          eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
          answerAtDecisionTime: "NOT_AVAILABLE",
          decisionTimeProvenanceEstablishedAfterSealing: false,
        },
        flags: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
      },
      limitations: CPMM_HANDOFF_LIMITATIONS,
    });
    expect(r.strategyInputs!.candidateFlowResult).toEqual({
      poolAddress: SQ.P,
      tokenMint: SQ.M,
      recentBuys60s: 3,
      recentSells60s: 1,
      flowCoverage: "SUFFICIENT",
      isCoverageSufficient: true,
      evaluationTimestampMs: SQ.D,
      windowStartMs: SQ.C - 60_000,
      windowEndMs: SQ.C,
      connectionEpoch: 1,
      isPaperQualified: false,
    });
    expect(r.strategyInputs!.rugMetrics).toEqual({
      rugScore: 120,
      hasDangerRisk: false,
      top10HolderPct: 0.22,
      holdersCount: 480,
      bundlerPct: 0.04,
    });
    expect(r.strategyInputs!.requireVerifiedHolders).toBe(true);
    expect(r.strategyInputs!.lpBurnPct).toEqual({
      value: 95,
      text: "95.00",
      metricProvenance: "SEALED_LP_BATCH_AT_D",
    });
    expect(
      Object.fromEntries(Object.entries(r.strategyInputs!.market).map(([f, v]) => [f, v!.value])),
    ).toEqual(SQ_MARKET);
    for (const [field, v] of Object.entries(r.strategyInputs!.market)) {
      const s = CPMM_HANDOFF_MARKET_FIELDS.find((f) => f.field === field)!;
      expect(v, field).toEqual({
        value: SQ_MARKET[field as keyof typeof SQ_MARKET],
        unit: s.unit,
        window: s.window,
        label: "SYNTHETIC",
        source: "SYNTHETIC",
      });
    }
    expect(r.market).toEqual({
      status: "PASSED",
      values: r.strategyInputs!.market,
      reads: [],
      priceChange1hNotRequired: true,
    });
    expect(r.reportFields).toEqual({
      status: "CHECKED",
      reportSupplied: true,
      mintMatches: true,
      reportedSymbol: { value: "SQTOKEN", label: "PROVIDER_REPORTED" },
      indicativeSolUsd: {
        value: 150.25,
        labels: ["PROVIDER_REPORTED", "AS_OF_UNKNOWN", "INDICATIVE"],
      },
    });
    expect(r.flags).toEqual({
      strategyGateAdmitted: false,
      isPaperQualified: false,
      orderPlaced: false,
      walletChanged: false,
    });
  });

  it("a refused handoff carries no record and no strategy inputs: absent, not null-filled (H4)", () => {
    const d = withMarket((_, v) => delete v.momentum5mBps);
    const r = build(d);
    expect(r.outcome.handoff).toBe("REFUSED");
    expect("record" in r).toBe(false);
    expect("strategyInputs" in r).toBe(false);
    expect(canonicalCpmmHandoffJson(r)).not.toMatch(/"(record|strategyInputs)"/);
  });

  it("the core never calls a buy gate (H6): it does not import the strategy's gate service", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./cpmm-paper-evidence-handoff-core.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/BuyGateTriggerService|evaluateCandidate\(/);
  });
});

describe("Step 8 handoff, slice E: S7 missing inputs and the real bundle", () => {
  it("HQ16: SQ without momentum5mBps refuses at S7 with MISSING_MOMENTUM5M, never 0", () => {
    for (const replace of [undefined, null, Number.NaN, "0"]) {
      const d = withMarket((_, v) => {
        if (replace === undefined) delete v.momentum5mBps;
        else v.momentum5mBps.value = replace;
      });
      expect(refusal(d, "S7"), String(replace)).toEqual(["MISSING_MOMENTUM5M"]);
      expect(build(d).market!.values.momentum5mBps, String(replace)).toBeUndefined();
    }
  });

  it("HQ16a: SQ without a finite disposal value refuses with MISSING_MAX_SINGLE_DISPOSAL; nothing is evaluated on 0", () => {
    for (const replace of [undefined, null, Number.NaN, Infinity, -1]) {
      const d = withMarket((_, v) => {
        if (replace === undefined) delete v.maxSingleDisposalUsd;
        else v.maxSingleDisposalUsd.value = replace;
      });
      expect(refusal(d, "S7"), String(replace)).toEqual(["MISSING_MAX_SINGLE_DISPOSAL"]);
      expect(build(d).market!.values.maxSingleDisposalUsd).toBeUndefined();
    }
  });

  it("the real-bundle case: a sealed bundle reaching S7 refuses with MARKET_SOURCE_UNDECIDED, then every MISSING code ending with the disposal", () => {
    for (const market of [null, sqMarket()]) {
      const d = sq();
      d.evidenceOrigin = "SEALED_BUNDLE";
      d.market = market;
      const r = build(d);
      expect(refusal(d, "S7")).toEqual(["MARKET_SOURCE_UNDECIDED", ...MISSING_ALL]);
      expect(r.outcome.refusal!.primary).toBe("MARKET_SOURCE_UNDECIDED");
      expect(r.outcome.refusal!.all.at(-1)).toBe("MISSING_MAX_SINGLE_DISPOSAL");
      // No market source is admitted for a real bundle, whatever was supplied.
      expect(r.market!.values).toEqual({});
    }
  });

  it("S7 not checked: no market section, report fields NOT_CHECKED, no market code", () => {
    for (const d of [aw05CredentialFree(), legacyVersion(1)]) {
      const r = build(d);
      expect(r.market).toBeNull();
      expect(r.reportFields).toEqual({ status: "NOT_CHECKED" });
      expect(r.outcome.refusal!.all.some((c) => c.startsWith("MARKET_"))).toBe(false);
      expect(r.outcome.refusal!.all).not.toContain("MISSING_MAX_SINGLE_DISPOSAL");
    }
  });

  it("MB8: counts and the age must be integers, the market cap positive, the symbol non-empty; momentum and the 1h change may be negative", () => {
    const cases: Array<[CpmmHandoffMarketField, unknown, string]> = [
      ["buys5m", 1.5, "MISSING_BUYS5M"],
      ["sells5m", -1, "MISSING_SELLS5M"],
      ["assetAgeSeconds", 600.5, "MISSING_ASSET_AGE"],
      ["marketCapUsd", 0, "MISSING_MARKET_CAP"],
      ["liquidityUsd", -1, "MISSING_LIQUIDITY"],
      ["lmcRatio", "0.4", "MISSING_LMC_RATIO"],
      ["volume5mUsd", Infinity, "MISSING_VOLUME5M"],
      ["buyToSellRatio", -2, "MISSING_BUY_TO_SELL_RATIO"],
      ["symbol", "   ", "MISSING_SYMBOL"],
    ];
    for (const [field, value, code] of cases) {
      const d = withMarket((_, v) => (v[field].value = value));
      expect(refusal(d, "S7"), field).toEqual([code]);
    }
    const negative = withMarket((_, v) => {
      v.momentum5mBps.value = -50;
      v.priceChange1hPct.value = -20;
    });
    expect(build(negative).outcome.handoff).toBe("ACCEPTED");
  });

  it("MB1: a value whose source is not exactly one read or a synthetic value gives MARKET_SOURCE_UNDECIDED", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      ["unknown kind", (v) => (v.liquidityUsd.source = { kind: "PROVIDER" })],
      ["no source", (v) => delete v.liquidityUsd.source],
      ["read without id", (v) => (v.liquidityUsd.source = { kind: "PROVIDER_READ" })],
      [
        "synthetic with a read",
        (v) => (v.liquidityUsd.source = { kind: "SYNTHETIC", readId: "x" }),
      ],
    ];
    for (const [label, f] of cases) {
      const all = refusal(
        withMarket((_, v) => f(v)),
        "S7",
      );
      expect(all[0], label).toBe("MARKET_SOURCE_UNDECIDED");
    }
  });

  it("MB7: a value without its unit, window or label, or a derived value without its inputs, gives MARKET_UNIT_UNLABELLED", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      ["unit", (v) => (v.liquidityUsd.unit = "SOL")],
      ["window", (v) => (v.volume5mUsd.window = "h1")],
      ["label", (v) => (v.symbol.label = "OBSERVED")],
      ["no label", (v) => delete v.marketCapUsd.label],
    ];
    for (const [label, f] of cases) {
      expect(
        refusal(
          withMarket((_, v) => f(v)),
          "S7",
        ),
        label,
      ).toEqual(["MARKET_UNIT_UNLABELLED"]);
    }
    const noInputs = provider();
    delete values(noInputs).lmcRatio.derivedFrom;
    expect(refusal(noInputs, "S7")).toEqual(["MARKET_UNIT_UNLABELLED"]);
    const observedDerived = provider();
    values(observedDerived).buyToSellRatio.label = "OBSERVED";
    expect(refusal(observedDerived, "S7")).toEqual(["MARKET_UNIT_UNLABELLED"]);
  });
});

describe("Step 8 handoff, slice E: S7 provider reads (HM1–HM8)", () => {
  it("HM1: a provider body read 4,000 ms before D: values recomputed, labelled, with units, windows and an unknown window end", () => {
    const d = provider();
    const r = build(d);
    expect(r.outcome.handoff).toBe("ACCEPTED");
    expect(r.market!.reads).toEqual([
      {
        readId: "dexscreener-1",
        kind: "PROVIDER_READ",
        dispatchedAtMs: SQ.D - 4_000,
        completedAtMs: SQ.D - 3_500,
        windowEnd: "PROVIDER_WINDOW_END_UNKNOWN",
        contextSlots: null,
        parse: "OK",
      },
    ]);
    const v = r.market!.values;
    expect(v.liquidityUsd).toEqual({
      value: 20_000,
      unit: "USD",
      window: "AT_READ",
      label: "OBSERVED",
      source: "PROVIDER_READ",
      readId: "dexscreener-1",
    });
    expect(v.buyToSellRatio).toEqual({
      value: 2,
      unit: "RATIO",
      window: "m5",
      label: "DERIVED",
      source: "PROVIDER_READ",
      readId: "dexscreener-1",
      derivedFrom: ["buys5m", "sells5m"],
    });
    expect(v.assetAgeSeconds!.value).toBe(600);
    expect(v.momentum5mBps!.value).toBe(50);
    expect(v.spotPriceSol!.value).toBe(0.00005);
    expect(v.maxSingleDisposalUsd!.source).toBe("SYNTHETIC");
    // HQ17 with a provider read: the same bundle twice gives the same bytes.
    expect(canonicalCpmmHandoffJson(r)).toBe(canonicalCpmmHandoffJson(build(provider())));
    for (const spec of CPMM_HANDOFF_MARKET_FIELDS) {
      expect(v[spec.field], spec.field).toMatchObject({ unit: spec.unit, window: spec.window });
    }
  });

  it("HM2: a read dispatched 15,001 ms before D gives MARKET_STALE_AT_D; 15,000 ms passes", () => {
    const stale = provider();
    read0(stale).ledger.dispatchedAtMs = SQ.D - 15_001;
    expect(refusal(stale, "S7")).toEqual(["MARKET_STALE_AT_D"]);
    const edge = provider();
    read0(edge).ledger.dispatchedAtMs = SQ.D - 15_000;
    expect(build(edge).outcome.handoff).toBe("ACCEPTED");
  });

  it("HM3: completed after D, or still pending at D, gives MARKET_COMPLETED_AFTER_D; dispatched after D is future-dated", () => {
    const late = provider();
    read0(late).ledger.completedAtMs = SQ.D + 1;
    expect(refusal(late, "S7")).toEqual(["MARKET_COMPLETED_AFTER_D"]);
    const pending = provider();
    Object.assign(read0(pending).ledger, {
      completedAtMs: null,
      httpStatus: null,
      bodyComplete: false,
    });
    read0(pending).body = null;
    expect(refusal(pending, "S7")).toEqual(["MARKET_COMPLETED_AFTER_D", "MARKET_EVIDENCE_MISSING"]);
    const future = provider();
    Object.assign(read0(future).ledger, { dispatchedAtMs: SQ.D + 1, completedAtMs: SQ.D + 2 });
    expect(refusal(future, "S7")).toEqual(["MARKET_FUTURE_DATED", "MARKET_COMPLETED_AFTER_D"]);
  });

  it("HM4: a body for another pair, not CPMM, reversed, ambiguous, or a pool state for another pool gives MARKET_IDENTITY_MISMATCH once", () => {
    const pairs: Array<[string, Doc[]]> = [
      ["another pair", [{ ...sqPair(), pairAddress: OTHER }]],
      ["not CPMM", [{ ...sqPair(), labels: ["CLMM"] }]],
      [
        "reversed",
        [
          {
            ...sqPair(),
            baseToken: sqPair().quoteToken,
            quoteToken: sqPair().baseToken,
          },
        ],
      ],
      ["two matching pairs", [sqPair(), sqPair()]],
    ];
    for (const [label, list] of pairs) {
      const d = provider();
      setBody(d, JSON.stringify({ pairs: list }));
      expect(refusal(d, "S7"), label).toEqual(["MARKET_IDENTITY_MISMATCH"]);
      expect(build(d).market!.values.liquidityUsd, label).toBeUndefined();
    }
    const otherPool = provider();
    read0(otherPool).poolState.poolAddress = OTHER;
    expect(refusal(otherPool, "S7")).toEqual(["MARKET_IDENTITY_MISMATCH"]);
    expect(build(otherPool).market!.reads[0]!.parse).toBe("POOL_STATE_BINDING_MISMATCH");
  });

  it("HM5: a body without volume.m5 gives MISSING_VOLUME5M once, never 0; without txns.m5, MISSING_BUYS5M", () => {
    const noVolume = sqPair();
    delete noVolume.volume;
    const d = provider(noVolume);
    expect(refusal(d, "S7")).toEqual(["MISSING_VOLUME5M"]);
    expect(build(d).market!.values.volume5mUsd).toBeUndefined();
    expect(build(d).market!.reads[0]!.parse).toBe("M5_VOLUME_UNAVAILABLE");
    const noTxns = sqPair();
    delete noTxns.txns;
    expect(refusal(provider(noTxns), "S7")).toEqual(["MISSING_BUYS5M"]);
  });

  it("HP5: a stale body that also lacks volume.m5 gives [MARKET_STALE_AT_D, MISSING_VOLUME5M]", () => {
    const noVolume = sqPair();
    delete noVolume.volume;
    const d = provider(noVolume);
    read0(d).ledger.dispatchedAtMs = SQ.D - 15_001;
    const r = build(d);
    expect(r.outcome.refusal).toEqual({
      primary: "MARKET_STALE_AT_D",
      all: ["MARKET_STALE_AT_D", "MISSING_VOLUME5M"],
    });
  });

  it("a parser refusal that is neither identity nor an unavailable field is MARKET_NOT_RECOMPUTED", () => {
    const cases: Array<[string, (d: SqDraft) => void]> = [
      ["not JSON", (d) => setBody(d, "{")],
      ["no pairs", (d) => setBody(d, JSON.stringify({ pairs: [] }))],
      [
        "price invalid",
        (d) => setBody(d, JSON.stringify({ pairs: [{ ...sqPair(), priceUsd: "0" }] })),
      ],
      ["no pool state", (d) => (read0(d).poolState = null)],
    ];
    for (const [label, f] of cases) {
      const d = provider();
      f(d);
      expect(refusal(d, "S7"), label).toEqual(["MARKET_NOT_RECOMPUTED"]);
    }
  });

  it("HM6: the one-hour change absent on the established branch gives MISSING_PRICE_CHANGE_1H, never 0; off the branch it is not required", () => {
    // Off the branch (SQ: $20,000 liquidity): excused, and recorded as excused.
    const off = withMarket((_, v) => delete v.priceChange1hPct);
    expect(build(off).outcome.handoff).toBe("ACCEPTED");
    expect(build(off).market!.priceChange1hNotRequired).toBe(true);
    // On the established branch ($60,000, 2,000 s, 480 holders): listed.
    const on = withMarket((_, v) => {
      delete v.priceChange1hPct;
      v.liquidityUsd.value = 60_000;
      v.lmcRatio.value = 1.2;
      v.assetAgeSeconds.value = 2_000;
    });
    expect(refusal(on, "S7")).toEqual(["MISSING_PRICE_CHANGE_1H"]);
    // Branch undecidable (liquidity missing): listed.
    const unknown = withMarket((_, v) => {
      delete v.priceChange1hPct;
      delete v.liquidityUsd;
    });
    expect(refusal(unknown, "S7")).toEqual(["MISSING_LIQUIDITY", "MISSING_PRICE_CHANGE_1H"]);
    // A provider body without priceChange.h1, on the branch.
    const pair: Doc = { ...sqPair(), liquidity: { usd: 60_000 }, pairCreatedAt: SQ.D - 2_000_000 };
    delete pair.priceChange.h1;
    const fromBody = provider(pair);
    delete values(fromBody).priceChange1hPct;
    expect(refusal(fromBody, "S7")).toEqual(["MISSING_PRICE_CHANGE_1H"]);
    // Claimed from a body that lacks it: not recomputed.
    const claimed = provider(pair);
    values(claimed).priceChange1hPct.value = 2;
    expect(refusal(claimed, "S7")).toEqual(["MARKET_NOT_RECOMPUTED"]);
  });

  it("HM7: a value naming no retained read or body is MARKET_EVIDENCE_MISSING; a body off its digest, or a value off its body, is MARKET_NOT_RECOMPUTED", () => {
    const noRead = provider();
    values(noRead).liquidityUsd.source.readId = "never-read";
    expect(refusal(noRead, "S7")).toEqual(["MARKET_EVIDENCE_MISSING"]);
    const noBody = provider();
    read0(noBody).body = null;
    expect(refusal(noBody, "S7")).toEqual(["MARKET_EVIDENCE_MISSING"]);
    const noDigest = provider();
    read0(noDigest).sealedBodySha256 = null;
    expect(refusal(noDigest, "S7")).toEqual(["MARKET_EVIDENCE_MISSING"]);
    const noRequest = provider();
    read0(noRequest).request = null;
    expect(refusal(noRequest, "S7")).toEqual(["MARKET_EVIDENCE_MISSING"]);
    const incomplete = provider();
    read0(incomplete).ledger.bodyComplete = false;
    expect(refusal(incomplete, "S7")).toEqual(["MARKET_EVIDENCE_MISSING"]);
    const offDigest = provider();
    read0(offDigest).body = `${read0(offDigest).body} `;
    expect(refusal(offDigest, "S7")).toEqual(["MARKET_NOT_RECOMPUTED"]);
    const offBody = provider();
    values(offBody).liquidityUsd.value = 20_001;
    expect(refusal(offBody, "S7")).toEqual(["MARKET_NOT_RECOMPUTED"]);
    const disposal = provider();
    values(disposal).maxSingleDisposalUsd = {
      ...values(disposal).liquidityUsd,
      value: 500,
      window: "CUTOFF_MINUS_180S",
    };
    expect(refusal(disposal, "S7")).toEqual(["MARKET_NOT_RECOMPUTED"]);
  });
});

describe("Step 8 handoff, slice E: S7 account reads (HM8, HM9; F5)", () => {
  const accountRead = (readId: string, slots: number[], pool: string = SQ.P): Doc => {
    const body = JSON.stringify({ synthetic: readId });
    return {
      readId,
      request: { method: "getMultipleAccounts" },
      ledger: {
        dispatchedAtMs: SQ.D - 2_000,
        completedAtMs: SQ.D - 1_900,
        httpStatus: 200,
        bodyComplete: true,
      },
      body,
      sealedBodySha256: sha256(body),
      accounts: slots.map((contextSlot, i) => ({
        role: i === 0 ? "POOL" : "VAULT",
        address: i === 0 ? pool : `Vault${i}`,
        contextSlot,
      })),
    };
  };
  const fromAccount = (readId: string): Doc => ({
    value: 0.00005,
    unit: "SOL_PER_TOKEN",
    window: "AT_READ",
    label: "OBSERVED",
    source: { kind: "ACCOUNT_READ", readId },
  });
  const accountMarket = (reads: Doc[], spotFrom = "reserves-1"): SqDraft =>
    withMarket((d, v) => {
      v.spotPriceSol = fromAccount(spotFrom);
      d.market!.accountReads = reads;
    });

  it("F5: a value from an account read cannot be recomputed in the first pass", () => {
    const d = accountMarket([accountRead("reserves-1", [SQ.CUTOFF_SLOT + 5, SQ.CUTOFF_SLOT + 5])]);
    expect(refusal(d, "S7")).toEqual(["MARKET_NOT_RECOMPUTED"]);
    expect(build(d).market!.reads[0]).toMatchObject({
      kind: "ACCOUNT_READ",
      contextSlots: [SQ.CUTOFF_SLOT + 5],
      windowEnd: null,
    });
  });

  it("HM8: liquidity from the provider and the spot price from the reserves in one handoff gives MARKET_SOURCE_UNDECIDED first", () => {
    const d = provider();
    values(d).spotPriceSol = fromAccount("reserves-1");
    d.market!.accountReads = [accountRead("reserves-1", [SQ.CUTOFF_SLOT + 5])];
    const all = refusal(d, "S7");
    expect(all[0]).toBe("MARKET_SOURCE_UNDECIDED");
    expect(all).toEqual(["MARKET_SOURCE_UNDECIDED", "MARKET_NOT_RECOMPUTED"]);
  });

  it("HM9: accounts at two context slots, reads at different slots, or a slot below the cutoff gives MARKET_SLOT_MISMATCH", () => {
    const twoSlots = accountMarket([
      accountRead("reserves-1", [SQ.CUTOFF_SLOT + 5, SQ.CUTOFF_SLOT + 6]),
    ]);
    expect(refusal(twoSlots, "S7")).toEqual(["MARKET_SLOT_MISMATCH", "MARKET_NOT_RECOMPUTED"]);
    const below = accountMarket([accountRead("reserves-1", [SQ.CUTOFF_SLOT - 1])]);
    expect(refusal(below, "S7")).toEqual(["MARKET_SLOT_MISMATCH", "MARKET_NOT_RECOMPUTED"]);
    const apart = withMarket((d, v) => {
      v.spotPriceSol = fromAccount("reserves-1");
      v.spotPriceUsd = { ...fromAccount("reserves-2"), unit: "USD_PER_TOKEN" };
      d.market!.accountReads = [
        accountRead("reserves-1", [SQ.CUTOFF_SLOT + 5]),
        accountRead("reserves-2", [SQ.CUTOFF_SLOT + 7]),
      ];
    });
    expect(refusal(apart, "S7")).toEqual(["MARKET_SLOT_MISMATCH", "MARKET_NOT_RECOMPUTED"]);
  });

  it("MB2: an account read of another pool is MARKET_IDENTITY_MISMATCH", () => {
    const d = accountMarket([accountRead("reserves-1", [SQ.CUTOFF_SLOT + 5], OTHER)]);
    expect(refusal(d, "S7")).toEqual(["MARKET_IDENTITY_MISMATCH", "MARKET_NOT_RECOMPUTED"]);
  });
});

describe("Step 8 handoff, slice E: the RugCheck report fields (§3.9.2; HS3–HS5)", () => {
  it("HS3: a report for another mint, or with an empty symbol, derives neither field; the symbol input is never filled from it", () => {
    for (const edit of [
      (rep: Doc) => (rep.mint = OTHER),
      (rep: Doc) => (rep.tokenMeta.symbol = ""),
      (rep: Doc) => delete rep.tokenMeta,
    ]) {
      const d = withMarket((d, v) => {
        delete v.symbol;
        edit(d.rugCheckReport!);
      });
      expect(refusal(d, "S7")).toEqual(["MISSING_SYMBOL"]);
      expect(build(d).reportFields).toMatchObject({ status: "CHECKED", reportedSymbol: null });
    }
    const otherMint = withMarket((d) => (d.rugCheckReport!.mint = OTHER));
    expect(build(otherMint).reportFields).toMatchObject({
      mintMatches: false,
      reportedSymbol: null,
      indicativeSolUsd: null,
    });
    // A matched report is recorded, and still never fills the input.
    const matched = withMarket((_, v) => delete v.symbol);
    expect(refusal(matched, "S7")).toEqual(["MISSING_SYMBOL"]);
    expect(build(matched).reportFields).toMatchObject({
      reportedSymbol: { value: "SQTOKEN", label: "PROVIDER_REPORTED" },
    });
    expect(build(matched).market!.values.symbol).toBeUndefined();
  });

  it("HS4: no single CPMM entry for P with a WSOL side and a positive price gives no indicative rate, and no refusal from that alone", () => {
    const entry = (rep: Doc) => rep.markets[0];
    const cases: Array<[string, (rep: Doc) => void]> = [
      ["absent", (rep) => (rep.markets = [])],
      ["duplicated", (rep) => rep.markets.push(structuredClone(entry(rep)))],
      ["another type", (rep) => (entry(rep).marketType = "raydium")],
      ["another pool", (rep) => (entry(rep).pubkey = OTHER)],
      ["no WSOL side", (rep) => (entry(rep).lp.quoteMint = OTHER)],
      ["price 0", (rep) => (entry(rep).lp.quotePrice = 0)],
      ["price text", (rep) => (entry(rep).lp.quotePrice = "150.25")],
      ["no markets", (rep) => delete rep.markets],
    ];
    for (const [label, f] of cases) {
      const d = withMarket((d) => f(d.rugCheckReport!));
      const r = build(d);
      expect(r.outcome.handoff, label).toBe("ACCEPTED");
      expect(r.reportFields, label).toMatchObject({ mintMatches: true, indicativeSolUsd: null });
    }
    // WSOL as the base side: its base price is the rate.
    const reversed = withMarket((d) => {
      d.rugCheckReport!.markets[0].lp = {
        baseMint: WSOL_MINT_ADDRESS,
        quoteMint: SQ.M,
        basePrice: 151.5,
        quotePrice: 0.0075,
      };
    });
    expect(build(reversed).reportFields).toMatchObject({ indicativeSolUsd: { value: 151.5 } });
    // No report at all.
    const none = withMarket((d) => (d.rugCheckReport = null));
    expect(build(none).reportFields).toEqual({
      status: "CHECKED",
      reportSupplied: false,
      mintMatches: false,
      reportedSymbol: null,
      indicativeSolUsd: null,
    });
  });

  it("HS5: the indicative rate fills and converts nothing: every USD input absent is listed", () => {
    const d = withMarket((_, v) => {
      delete v.liquidityUsd;
      delete v.marketCapUsd;
      delete v.volume5mUsd;
      delete v.maxSingleDisposalUsd;
    });
    const r = build(d);
    expect(refusal(d, "S7")).toEqual([
      "MISSING_LIQUIDITY",
      "MISSING_MARKET_CAP",
      "MISSING_VOLUME5M",
      "MISSING_MAX_SINGLE_DISPOSAL",
    ]);
    expect(r.reportFields).toMatchObject({ indicativeSolUsd: { value: 150.25 } });
    const admitted = r.market!.values;
    for (const f of ["liquidityUsd", "marketCapUsd", "volume5mUsd", "maxSingleDisposalUsd"]) {
      expect(admitted[f as CpmmHandoffMarketField], f).toBeUndefined();
    }
  });
});

describe("Step 8 handoff, slice E: the one-hour rule's established branch matches the strategy", () => {
  it("parity: ESTABLISHED_MACRO_TREND_GATE is present exactly when the handoff's branch predicate holds", () => {
    const service = new BuyGateTriggerService();
    let present = 0;
    let checked = 0;
    for (const liquidityUsd of [29_999, 30_000, 49_999, 50_000])
      for (const assetAgeSeconds of [899, 900, 1_799, 1_800, 3_600, 3_601, 7_200, 7_201])
        for (const marketCapUsd of [149_999, 150_000])
          for (const volume5mUsd of [14_999, 15_000])
            for (const buyToSellRatio of [1.49, 1.5])
              for (const holdersCount of [249, 250, 999, 1_000]) {
                const item: WatchlistCandidateItem = {
                  poolId: SQ.P,
                  mintAddress: SQ.M,
                  symbol: "SQTOKEN",
                  liquidityUsd,
                  marketCapUsd,
                  lmcRatio: liquidityUsd / marketCapUsd,
                  lpBurnPct: 95,
                  assetAgeSeconds,
                  volume5mUsd,
                  buys5m: 30,
                  sells5m: 15,
                  buyToSellRatio,
                  status: "WATCHING",
                  discoveredAt: "2027-01-15T08:00:00.000Z",
                  lastEvaluatedAt: "2027-01-15T08:00:00.000Z",
                };
                const gates = service.evaluateCandidate(item, {
                  holdersCount,
                  requireVerifiedHolders: true,
                }).gates;
                const macro = gates.some((g) => g.name === "ESTABLISHED_MACRO_TREND_GATE");
                const branch = cpmmHandoffEstablishedBranch({
                  liquidityUsd,
                  assetAgeSeconds,
                  marketCapUsd,
                  volume5mUsd,
                  buyToSellRatio,
                  holdersCount,
                  minEstablishedHolders: CPMM_HANDOFF_MIN_ESTABLISHED_HOLDERS,
                });
                expect(macro, JSON.stringify(item)).toBe(branch);
                if (macro) present += 1;
                checked += 1;
              }
    // The grid reaches both branches and both answers.
    expect(checked).toBe(1_024);
    expect(present).toBeGreaterThan(0);
    expect(present).toBeLessThan(checked);
    expect(CPMM_HANDOFF_MIN_ESTABLISHED_HOLDERS).toBe(BUY_GATE_DEFAULTS.minEstablishedHolders);
  });
});

describe("Step 8 handoff, slice E: the §2 LP context-slot rule", () => {
  it("an LP context slot below the cutoff slot gives LP_BINDING_MISMATCH", () => {
    const d = sq();
    const slot = SQ.CUTOFF_SLOT - 1;
    lpClaim(d).lp.provenance.contextSlot = slot;
    lpBound(d).verification.scoped.slots.lpContextSlot = slot;
    sec(d.verification!).scoped.contextSlots.lp = slot;
    expect(refusal(d, "S6")).toEqual(["LP_BINDING_MISMATCH"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Fix-up after the A–E review: S1 security role, S2 verifier status, S6 policy, S7 ledger
// ---------------------------------------------------------------------------------------------

describe("Step 8 handoff, A–E fix-up: S1 requires a VERIFIED security role for a V4 bundle that records one", () => {
  it("a missing, null, status-less, unconverted or unknown security check refuses at S1 and leaves binding.verified false", () => {
    const cases: Array<[string, (v: Doc) => void]> = [
      ["no security check", (v) => delete v.security],
      ["null security check", (v) => (v.security = null)],
      ["no status", (v) => delete v.security.status],
      [
        "unconverted async status",
        (v) => (v.security.status = "SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION"),
      ],
      ["unknown status", (v) => (v.security.status = "PENDING")],
    ];
    for (const [label, f] of cases) {
      const d = edit((_, v) => f(v));
      // `refusal` also asserts S2–S7 NOT_CHECKED and `binding.verified` false.
      expect(refusal(d, "S1"), label).toEqual(["SECURITY_CHECK_FAILED"]);
      const r = build(d);
      expect(r.binding.verified, label).toBe(false);
      expect("record" in r, label).toBe(false);
    }
  });

  it("VERIFIED passes; FAILED, ABSENT and SOURCE_MISSING keep their own codes; intact AW05 still passes S1", () => {
    expect(build(sq()).binding.verified).toBe(true);
    const failed = edit((_, v) => (v.security.status = "FAILED"));
    expect(refusal(failed, "S1")).toEqual(["SECURITY_CHECK_FAILED"]);
    const absent = edit((_, v) => (v.security.status = "ABSENT"));
    expect(refusal(absent, "S1")).toEqual(["SECURITY_ABSENT"]);
    const missing = edit((_, v) => (v.security.status = "SOURCE_MISSING"));
    expect(refusal(missing, "S1")).toEqual(["EVIDENCE_MISSING"]);
    const aw05 = build(aw05CredentialFree());
    expect(aw05.outcome.stages[0]!.status).toBe("PASSED");
    expect(aw05.binding.verified).toBe(true);
  });
});

describe("Step 8 handoff, A–E fix-up: S2 counts QUALIFIED only when the result verifier returned VERIFIED", () => {
  it("a QUALIFIED projection with any other pass-through verifier status refuses at S2 with QUALIFICATION_STATUS", () => {
    for (const status of [
      "ANALYSIS_UNAVAILABLE",
      "DECISION_STATE_INCONSISTENT",
      "CLAIMS_INCONSISTENT",
      "RECOMPUTATION_MISMATCH",
    ]) {
      const d = edit((_, v) => (v.status = status));
      expect(q(d.verification!).status, status).toBe("QUALIFIED");
      // `refusal` asserts S1 PASSED, S3–S7 NOT_CHECKED and `binding.verified` true.
      expect(refusal(d, "S2"), status).toEqual(["QUALIFICATION_STATUS"]);
    }
  });

  it("intact credential-free AW05 keeps its S2 refusal exactly", () => {
    const r = build(aw05CredentialFree());
    expect(r.outcome.refusal).toEqual({
      primary: "QUALIFICATION_STATUS",
      all: ["QUALIFICATION_STATUS"],
    });
    expect(stageStatuses(r)).toEqual([
      "S1:PASSED",
      "S2:REFUSED",
      "S3:NOT_CHECKED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
  });
});

describe("Step 8 handoff, A–E fix-up: S6 refuses an exact burn below 90% whatever the sources agree", () => {
  /** Below 90%, with the claim, the bundle's scoped result and the projection all agreeing. */
  const agreeBelow = (poolLpSupply: string, lpMintSupply: string): SqDraft =>
    lpEdit((d) => {
      setLp(d, poolLpSupply, lpMintSupply);
      markBelowThreshold(d);
      lpBound(d).verification.scoped.lpAndAuthoritiesSatisfied = false;
      sec(d.verification!).scoped.lpAndAuthoritiesSatisfied = false;
    });

  it("an otherwise QUALIFIED handoff at 89.99% refuses with LP_BELOW_THRESHOLD; the verified amounts are reported, nothing is handed over", () => {
    const d = agreeBelow("1000000100", "100000001");
    expect(q(d.verification!).status).toBe("QUALIFIED");
    expect(refusal(d, "S6")).toEqual(["LP_BELOW_THRESHOLD"]);
    const r = build(d);
    expect(r.lp).toEqual({
      status: "REFUSED",
      securityManifestSha256: SQ.SECURITY_MANIFEST_SHA256,
      amounts: {
        poolLpSupply: "1000000100",
        lpMintSupply: "100000001",
        initialUnmintedLp: "100",
        issued: "1000000000",
        burned: "899999999",
        bps: 8999,
        lpBurnPct: 89.99,
        lpBurnPctText: "89.99",
        metricProvenance: "SEALED_LP_BATCH_AT_D",
      },
    });
    expect("record" in r).toBe(false);
    expect("strategyInputs" in r).toBe(false);
    expect(r.market).toBeNull();
  });

  it("a 0% burn (every issued LP token still held) refuses the same way", () => {
    const d = agreeBelow("1000000100", "1000000000");
    expect(refusal(d, "S6")).toEqual(["LP_BELOW_THRESHOLD"]);
    expect(build(d).lp!.amounts).toMatchObject({ burned: "0", bps: 0, lpBurnPctText: "0.00" });
  });

  it("exactly 90% still passes S6 and the handoff is ACCEPTED", () => {
    const r = build(lpEdit((d) => setLp(d, "1000000100", "100000000")));
    expect(r.outcome.handoff).toBe("ACCEPTED");
    expect(r.lp).toMatchObject({
      status: "PASSED",
      amounts: { bps: 9000, lpBurnPctText: "90.00" },
    });
    expect(r.record!.security.lp).toMatchObject({ bps: 9000, lpBurnPct: 90 });
  });
});

describe("Step 8 handoff, A–E fix-up: S7 refuses provider evidence with an unsuccessful status or completion before dispatch", () => {
  const providerFields = (): CpmmHandoffMarketField[] =>
    (Object.keys(values(provider())) as CpmmHandoffMarketField[]).filter(
      (f) => values(provider())[f].source.kind === "PROVIDER_READ",
    );

  it("HTTP 404, 500, 302, 199 or 300, or completion 1 ms before dispatch, gives MARKET_EVIDENCE_MISSING and admits none of the read's values", () => {
    const fields = providerFields();
    expect(fields).toHaveLength(13);
    const cases: Array<[string, (ledger: Doc) => void]> = [
      ...[404, 500, 302, 199, 300].map((status): [string, (ledger: Doc) => void] => [
        `HTTP ${status}`,
        (ledger) => (ledger.httpStatus = status),
      ]),
      ["completed before dispatch", (ledger) => (ledger.completedAtMs = ledger.dispatchedAtMs - 1)],
    ];
    for (const [label, f] of cases) {
      const d = provider();
      f(read0(d).ledger);
      expect(refusal(d, "S7"), label).toEqual(["MARKET_EVIDENCE_MISSING"]);
      const r = build(d);
      for (const field of fields) {
        expect(r.market!.values[field], `${label}: ${field}`).toBeUndefined();
      }
      // The synthetic disposal is not from the read, and is still admitted.
      expect(r.market!.values.maxSingleDisposalUsd!.source, label).toBe("SYNTHETIC");
      expect(r.market!.reads[0]!.parse, label).toBe("NOT_PARSED");
    }
  });

  it("HTTP 200 and 299, and completion at the dispatch instant, still pass", () => {
    for (const status of [200, 299]) {
      const d = provider();
      read0(d).ledger.httpStatus = status;
      expect(build(d).outcome.handoff, String(status)).toBe("ACCEPTED");
    }
    const instant = provider();
    read0(instant).ledger.completedAtMs = read0(instant).ledger.dispatchedAtMs;
    expect(build(instant).outcome.handoff).toBe("ACCEPTED");
  });
});
