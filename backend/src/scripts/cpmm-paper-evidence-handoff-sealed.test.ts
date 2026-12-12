/**
 * Step 8 CPMM paper evidence handoff, slice H: the sealed-bundle cases (HR1–HR5, HL8, AW05 with a
 * missing or another run's enumeration, the CLI end to end) and HX2.
 *
 * Read only and credential-free. The sealed results live outside the repository (`data/research`
 * is not tracked), so the suite reads them from the checkout named by
 * V4_SEALED_RESULTS_PROJECT_ROOT and is skipped when that variable is unset, as in CI and the
 * isolated run. No configuration, credential or request; the only write is the CLI's report, to a
 * new temporary file outside `data/research`.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GEN_01_BASELINE_HASH } from "../paper/GenerationsRegistry.js";
import {
  buildCpmmPaperEvidenceHandoffReport,
  canonicalCpmmHandoffJson,
  cpmmHandoffLpExactRecheck,
  type CpmmPaperEvidenceHandoffReport,
} from "./cpmm-paper-evidence-handoff-core.js";
import {
  loadCpmmPaperEvidenceHandoffInput,
  runCpmmPaperEvidenceHandoffCli,
} from "./cpmm-paper-evidence-handoff.js";
import { verifyCpmmSecurityEvidenceForBinding } from "./cpmm-security-evidence.js";

const ROOT = process.env.V4_SEALED_RESULTS_PROJECT_ROOT ?? "";
const RESULTS = "data/research/cpmm-active-window-results";
const AW05_SECURITY = "data/research/cpmm-security/cpmm-active-window-05-security";
/** No result manifest records a target, and every sealed case refuses before S3 reads it. */
const CANDIDATE = {
  poolId: "PlaceholderPoo1111111111111111111111111111",
  mintAddress: "PlaceholderMint111111111111111111111111111",
};
const FLAG_TRUE = /"(strategyGateAdmitted|isPaperQualified|orderPlaced|walletChanged)":true/;
const LONG = 180_000;

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
function manifests(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...manifests(p));
    else if (e.isFile() && /manifest.*\.json$/i.test(e.name)) out.push(p);
  }
  return out.sort();
}
/** HX2: the wallet and every manifest under `data/research`, by path. */
function snapshot(): Record<string, string> {
  const files = [
    path.join(ROOT, ".tmp", "virtual-wallet.json"),
    ...manifests(path.join(ROOT, "data", "research")),
  ];
  return Object.fromEntries(files.map((f) => [path.relative(ROOT, f), sha256(f)]));
}

async function handoff(
  runId: string,
  sourceOverrides?: Record<string, string | null>,
): Promise<{ report: CpmmPaperEvidenceHandoffReport; codes: readonly string[]; check: unknown }> {
  const { input } = await loadCpmmPaperEvidenceHandoffInput({
    projectRoot: ROOT,
    resultDir: `${RESULTS}/${runId}`,
    candidate: CANDIDATE,
    executionContext: "PAPER_SIMULATION",
    ...(sourceOverrides === undefined ? {} : { sourceOverrides }),
  });
  const report = buildCpmmPaperEvidenceHandoffReport(input);
  expect(canonicalCpmmHandoffJson(report)).not.toMatch(FLAG_TRUE);
  return { report, codes: input.verification!.codes, check: input.verification!.security?.status };
}
const refusedAt = (r: CpmmPaperEvidenceHandoffReport, stage: number) => {
  expect(r.outcome.handoff).toBe("REFUSED");
  r.outcome.stages.forEach((s, i) =>
    expect(s.status, s.stage).toBe(i < stage ? "PASSED" : i === stage ? "REFUSED" : "NOT_CHECKED"),
  );
  // An earlier refusal leaves S7 unchecked: no disposal code, and the diagnostics say why.
  expect(r.outcome.refusal!.all).not.toContain("MISSING_MAX_SINGLE_DISPOSAL");
  expect(r.diagnostics.gates.every((g) => g.status === "NOT_EVALUABLE")).toBe(true);
  expect(r.diagnostics.gates[0]).toMatchObject({ reason: "STAGE_NOT_CHECKED:S7" });
  expect(r.diagnostics.gates.find((g) => g.gate === "DEV_DISPOSAL_GATE")).toMatchObject({
    reason: "GATE_0_NOT_EVALUABLE",
  });
  expect("strategyInputs" in r).toBe(false);
  expect("record" in r).toBe(false);
};

describe.skipIf(ROOT === "")("Step 8 handoff, slice H: sealed bundles, read only", () => {
  let before: Record<string, string> = {};
  const temp = { dir: "" };
  beforeAll(() => {
    before = snapshot();
    expect(before[path.join(".tmp", "virtual-wallet.json")]).toBe(GEN_01_BASELINE_HASH);
    expect(Object.keys(before).length).toBeGreaterThan(1);
    temp.dir = mkdtempSync(path.join(tmpdir(), "step8-handoff-sealed-"));
  }, LONG);
  afterAll(() => {
    if (temp.dir !== "") rmSync(temp.dir, { recursive: true, force: true });
    // HX2: nothing the suite read was changed, and the wallet is still the baseline.
    expect(snapshot()).toEqual(before);
  }, LONG);

  it(
    "HR1–HR3: version 1 results refuse at S1 with MANIFEST_VERSION_UNSUPPORTED first",
    async () => {
      for (const n of ["01", "02", "03"]) {
        const { report } = await handoff(`cpmm-active-window-${n}`);
        expect(report.binding.manifest, n).toEqual({ read: "ESTABLISHED", version: 1 });
        expect(report.outcome.refusal!.primary, n).toBe("MANIFEST_VERSION_UNSUPPORTED");
        expect(report.outcome.refusal!.all, n).toEqual([
          "MANIFEST_VERSION_UNSUPPORTED",
          "SECURITY_ABSENT",
        ]);
        refusedAt(report, 0);
        expect(report.binding.verified, n).toBe(false);
      }
    },
    LONG,
  );

  it(
    "HR4: AW04 (version 2, no security bundle) refuses at S1; no CandidateFlowResult is produced",
    async () => {
      const { report } = await handoff("cpmm-active-window-04");
      expect(report.binding.manifest).toEqual({ read: "ESTABLISHED", version: 2 });
      expect(report.outcome.refusal).toEqual({
        primary: "MANIFEST_VERSION_UNSUPPORTED",
        all: ["MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"],
      });
      refusedAt(report, 0);
      // Eligible flow alone never reaches the strategy: no 60-second counts are handed over.
      expect(canonicalCpmmHandoffJson(report)).not.toMatch(
        /recentBuysCount60s|recentSellsCount60s|flowCoverage/,
      );
    },
    LONG,
  );

  it(
    "HR5: intact AW05 passes S1 and refuses at S2 with QUALIFICATION_STATUS; gate11Inputs null",
    async () => {
      const { input } = await loadCpmmPaperEvidenceHandoffInput({
        projectRoot: ROOT,
        resultDir: `${RESULTS}/cpmm-active-window-05`,
        candidate: CANDIDATE,
        executionContext: "PAPER_SIMULATION",
      });
      const v = input.verification!;
      expect(v.status).toBe("ANALYSIS_UNAVAILABLE");
      expect([...v.codes]).toEqual(["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"]);
      expect(v.security!.status).toBe("VERIFIED");
      expect(v.qualification!.status).toBe("NOT_EVALUABLE");
      expect(v.qualification!.gate11Inputs).toBeNull();
      const report = buildCpmmPaperEvidenceHandoffReport(input);
      expect(report.binding.manifest).toEqual({ read: "ESTABLISHED", version: 4 });
      expect(report.binding.verified).toBe(true);
      expect(report.binding.securityManifestSha256).toMatch(/^ee981000[0-9a-f]{52}2d46$/);
      expect(report.outcome.refusal).toEqual({
        primary: "QUALIFICATION_STATUS",
        all: ["QUALIFICATION_STATUS"],
      });
      refusedAt(report, 1);
      expect(report.lp).toBeNull();
      expect(canonicalCpmmHandoffJson(report)).not.toMatch(FLAG_TRUE);
    },
    LONG,
  );

  it(
    "HL8: the AW05 security bundle and the exact re-check, run on their own",
    async () => {
      const bound = await verifyCpmmSecurityEvidenceForBinding(path.join(ROOT, AW05_SECURITY));
      const v = bound.verification as unknown as {
        integrity: { status: string };
        recomputation: {
          status: string;
          components: Record<string, { status: string; basis: string }>;
          recomputed: { lp: { facts: unknown; satisfied: unknown } };
        };
      };
      expect(bound.manifestSha256).toMatch(/^ee981000[0-9a-f]{52}2d46$/);
      expect(v.integrity.status).toBe("VERIFIED");
      expect(v.recomputation.status).toBe("REPRODUCED");
      expect(v.recomputation.components.LP_BATCH).toMatchObject({
        status: "REPRODUCED",
        basis: "FULL",
      });
      const lp = v.recomputation.recomputed.lp;
      expect(lp.satisfied).toBe(false);
      const amounts = cpmmHandoffLpExactRecheck(lp.facts, false);
      expect(amounts).toMatchObject({
        issued: "3209492104228",
        burned: "0",
        bps: 0,
        lpBurnPctText: "0.00",
        metricProvenance: "SEALED_LP_BATCH_AT_D",
      });
      // The re-check refuses a satisfied flag that contradicts the exact comparison.
      expect(cpmmHandoffLpExactRecheck(lp.facts, true)).toBeNull();
      // A qualified bundle with this burn would refuse at S6 (below 90%).
      expect(100n * BigInt(amounts!.burned) < 90n * BigInt(amounts!.issued)).toBe(true);
    },
    LONG,
  );

  it(
    "AW05 without its enumeration directory (§3.8.1's case): [EVIDENCE_MISSING, SECURITY_CHECK_FAILED]",
    async () => {
      const { report, codes, check } = await handoff("cpmm-active-window-05", {
        enumeration: null,
      });
      expect(report.binding.verifier.status).toBe("SOURCE_FAILED");
      expect([...codes]).toEqual([
        "ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
        "SECURITY_ROLE:LEDGER_AGREEMENT_UNAVAILABLE:OBSERVATION",
        "SOURCE_MISSING:ENUMERATION",
      ]);
      expect(check).toBe("FAILED");
      expect(report.outcome.refusal).toEqual({
        primary: "EVIDENCE_MISSING",
        all: ["EVIDENCE_MISSING", "SECURITY_CHECK_FAILED"],
      });
      refusedAt(report, 0);
      expect(report.binding.verified).toBe(false);
    },
    LONG,
  );

  it(
    "AW05 with its enumeration named but absent: the verifier also fails the role's integrity",
    async () => {
      const { report, codes, check } = await handoff("cpmm-active-window-05", {
        enumeration: path.join(temp.dir, "no-such-enumeration"),
      });
      expect([...codes]).toEqual([
        "ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
        "ROLE_INTEGRITY_FAILED:ENUMERATION",
        "SOURCE_LINKAGE_MISMATCH",
        "SOURCE_MISSING:ENUMERATION",
      ]);
      expect(check).toBe("VERIFIED");
      expect(report.outcome.refusal!.all).toEqual([
        "EVIDENCE_INTEGRITY_FAILED",
        "EVIDENCE_MISSING",
        "EVIDENCE_BINDING_MISMATCH",
      ]);
      refusedAt(report, 0);
      expect(report.binding.verified).toBe(false);
    },
    LONG,
  );

  it(
    "AW05 with another run's enumeration (01, 03, 04): SOURCE_BINDING_MISMATCH:ENUMERATION, after the role's integrity failure",
    async () => {
      for (const other of ["01", "03", "04"]) {
        const { report, codes, check } = await handoff("cpmm-active-window-05", {
          enumeration: `data/research/cpmm-history/cpmm-active-window-${other}-enumeration`,
        });
        expect([...codes], other).toEqual([
          "ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
          "ROLE_INTEGRITY_FAILED:ENUMERATION",
          "SOURCE_BINDING_MISMATCH:ENUMERATION",
          "SOURCE_LINKAGE_MISMATCH",
        ]);
        expect(check, other).toBe("VERIFIED");
        // By S1's code table, ROLE_INTEGRITY_FAILED:* is EVIDENCE_INTEGRITY_FAILED, which comes
        // before EVIDENCE_BINDING_MISMATCH in the stage's order.
        expect(report.outcome.refusal, other).toEqual({
          primary: "EVIDENCE_INTEGRITY_FAILED",
          all: ["EVIDENCE_INTEGRITY_FAILED", "EVIDENCE_BINDING_MISMATCH"],
        });
        refusedAt(report, 0);
        expect(report.binding.verified, other).toBe(false);
      }
    },
    LONG,
  );

  it(
    "the CLI end to end on AW05: a new report outside data/research, exit 0, the same report",
    async () => {
      const out = path.join(temp.dir, "aw05-handoff.json");
      const lines: string[] = [];
      const r = await runCpmmPaperEvidenceHandoffCli(
        [
          "--project-root",
          ROOT,
          "--result-dir",
          `${RESULTS}/cpmm-active-window-05`,
          "--pool",
          CANDIDATE.poolId,
          "--mint",
          CANDIDATE.mintAddress,
          "--out",
          out,
        ],
        { log: (l) => lines.push(l) },
      );
      expect(r.exitCode).toBe(0);
      expect(lines[0]).toBe(`[HANDOFF] REFUSED (QUALIFICATION_STATUS); report written to ${out}`);
      const { report } = await handoff("cpmm-active-window-05");
      expect(readFileSync(out, "utf8")).toBe(`${canonicalCpmmHandoffJson(report)}\n`);
    },
    LONG,
  );
});
