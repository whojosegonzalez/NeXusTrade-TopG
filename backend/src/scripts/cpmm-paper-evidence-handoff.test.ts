/**
 * Step 8 CPMM paper evidence handoff, slice H: the credential-free CLI (O7), HX1 and HX3, on
 * temporary folders only. The sealed-bundle cases are in `…-sealed.test.ts`.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CPMM_HANDOFF_FLAGS,
  buildCpmmPaperEvidenceHandoffReport,
  canonicalCpmmHandoffJson,
} from "./cpmm-paper-evidence-handoff-core.js";
import {
  CPMM_PAPER_EVIDENCE_HANDOFF_CLI_USAGE,
  cpmmHandoffOutPathRefusal,
  runCpmmPaperEvidenceHandoffCli,
} from "./cpmm-paper-evidence-handoff.js";
import {
  SQ,
  aw05CredentialFree,
  asInput,
  legacyVersion,
  sq,
} from "./cpmm-paper-evidence-handoff.test-support.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HANDOFF_SOURCES = [
  "cpmm-paper-evidence-handoff.ts",
  "cpmm-paper-evidence-handoff-core.ts",
  "cpmm-paper-evidence-handoff-gates.ts",
  "cpmm-paper-evidence-handoff-measurements.ts",
];
const FLAG_TRUE = /"(strategyGateAdmitted|isPaperQualified|orderPlaced|walletChanged)":true/;

let root = "";
let outside = "";
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "step8-handoff-cli-"));
  mkdirSync(path.join(root, "data", "research", "cpmm-active-window-results", "none"), {
    recursive: true,
  });
  mkdirSync(path.join(root, "evidence", "result-x"), { recursive: true });
  outside = path.join(root, "reports");
  mkdirSync(outside);
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const quiet = () => {
  const lines: string[] = [];
  return { lines, log: (l: string) => lines.push(l) };
};
const args = (out: string, extra: string[] = []) => [
  "--result-dir",
  "data/research/cpmm-active-window-results/none",
  "--pool",
  SQ.P,
  "--mint",
  SQ.M,
  "--out",
  out,
  ...extra,
];

describe("Step 8 handoff, slice H: the CLI's usage", () => {
  it("unknown flags, --analysis-credentials included, positionals and missing flags are usage errors", async () => {
    const cases: string[][] = [
      [],
      ["--analysis-credentials"],
      [...args(path.join(outside, "a.json")), "--analysis-credentials"],
      [...args(path.join(outside, "b.json")), "--config", "x"],
      [...args(path.join(outside, "c.json")), "positional"],
      ["--pool", SQ.P, "--mint", SQ.M, "--out", path.join(outside, "d.json")],
      [...args(path.join(outside, "e.json")), "--context", ""],
    ];
    for (const argv of cases) {
      const q = quiet();
      const r = await runCpmmPaperEvidenceHandoffCli(argv, { projectRoot: root, log: q.log });
      expect(r, argv.join(" ")).toEqual({ exitCode: 1, report: null, outPath: null });
      expect(q.lines[0], argv.join(" ")).toMatch(/^\[HANDOFF\] \[USAGE\]/);
      expect(q.lines.at(-1)).toBe(CPMM_PAPER_EVIDENCE_HANDOFF_CLI_USAGE);
    }
    for (const f of ["a", "b", "c", "d", "e"]) {
      expect(existsSync(path.join(outside, `${f}.json`))).toBe(false);
    }
    expect(CPMM_PAPER_EVIDENCE_HANDOFF_CLI_USAGE).not.toMatch(
      /--analysis-credentials|--config|--env/,
    );
  });
});

describe("Step 8 handoff, slice H: the report path (O7)", () => {
  it("refuses a path inside data/research before reading any evidence", async () => {
    const out = path.join(root, "data", "research", "report.json");
    const q = quiet();
    const r = await runCpmmPaperEvidenceHandoffCli(args(out), { projectRoot: root, log: q.log });
    expect(r.exitCode).toBe(1);
    expect(q.lines[0]).toBe("[HANDOFF] [OUT_REFUSED] OUT_INSIDE_DATA_RESEARCH");
    expect(existsSync(out)).toBe(false);
  });

  it("refuses a path inside an evidence directory read, and an existing file (left unchanged)", async () => {
    const inEvidence = path.join(root, "evidence", "result-x", "report.json");
    const q = quiet();
    const r = await runCpmmPaperEvidenceHandoffCli(
      ["--result-dir", "evidence/result-x", "--pool", SQ.P, "--mint", SQ.M, "--out", inEvidence],
      { projectRoot: root, log: q.log },
    );
    expect(r.exitCode).toBe(1);
    expect(q.lines[0]).toBe("[HANDOFF] [OUT_REFUSED] OUT_INSIDE_EVIDENCE");
    expect(existsSync(inEvidence)).toBe(false);

    const existing = path.join(outside, "existing.json");
    writeFileSync(existing, "keep\n");
    const q2 = quiet();
    const r2 = await runCpmmPaperEvidenceHandoffCli(args(existing), {
      projectRoot: root,
      log: q2.log,
    });
    expect(r2.exitCode).toBe(1);
    expect(q2.lines[0]).toBe("[HANDOFF] [OUT_REFUSED] OUT_EXISTS");
    expect(readFileSync(existing, "utf8")).toBe("keep\n");
  });

  it("the path rule compares resolved paths, in any case on Windows", () => {
    const research = path.join(root, "data", "research");
    expect(cpmmHandoffOutPathRefusal(path.join(research, "x", "..", "y.json"), root, [])).toBe(
      "OUT_INSIDE_DATA_RESEARCH",
    );
    expect(
      cpmmHandoffOutPathRefusal(path.join(root, "data", "research-notes.json"), root, []),
    ).toBeNull();
    expect(cpmmHandoffOutPathRefusal(path.join(outside, "r.json"), root, [])).toBeNull();
    if (process.platform === "win32") {
      expect(
        cpmmHandoffOutPathRefusal(path.join(root, "DATA", "Research", "y.json"), root, []),
      ).toBe("OUT_INSIDE_DATA_RESEARCH");
    }
  });
});

describe("Step 8 handoff, G–H fix-up: only an actual `..` segment leaves a directory", () => {
  it("data/research/..review is inside data/research: refused, and no file is created", async () => {
    const dir = path.join(root, "data", "research", "..review");
    mkdirSync(dir, { recursive: true });
    const out = path.join(dir, "report.json");
    const q = quiet();
    const r = await runCpmmPaperEvidenceHandoffCli(args(out), { projectRoot: root, log: q.log });
    expect(r).toEqual({ exitCode: 1, report: null, outPath: null });
    expect(q.lines[0]).toBe("[HANDOFF] [OUT_REFUSED] OUT_INSIDE_DATA_RESEARCH");
    expect(existsSync(out)).toBe(false);
    expect(cpmmHandoffOutPathRefusal(out, root, [])).toBe("OUT_INSIDE_DATA_RESEARCH");
  });

  it("the same rule for an evidence directory read: result-x/..notes is inside result-x", async () => {
    const dir = path.join(root, "evidence", "result-x", "..notes");
    mkdirSync(dir, { recursive: true });
    const out = path.join(dir, "report.json");
    const q = quiet();
    const r = await runCpmmPaperEvidenceHandoffCli(
      ["--result-dir", "evidence/result-x", "--pool", SQ.P, "--mint", SQ.M, "--out", out],
      { projectRoot: root, log: q.log },
    );
    expect(r.exitCode).toBe(1);
    expect(q.lines[0]).toBe("[HANDOFF] [OUT_REFUSED] OUT_INSIDE_EVIDENCE");
    expect(existsSync(out)).toBe(false);
    expect(cpmmHandoffOutPathRefusal(out, root, [path.join(root, "evidence", "result-x")])).toBe(
      "OUT_INSIDE_EVIDENCE",
    );
  });

  it("a real `..` still leaves: data/research/../x.json is outside data/research", () => {
    const research = path.join(root, "data", "research");
    expect(
      cpmmHandoffOutPathRefusal(`${research}${path.sep}..${path.sep}x.json`, root, []),
    ).toBeNull();
    expect(
      cpmmHandoffOutPathRefusal(
        `${research}${path.sep}..${path.sep}research${path.sep}x.json`,
        root,
        [],
      ),
    ).toBe("OUT_INSIDE_DATA_RESEARCH");
  });

  it("a valid path whose segment starts with two dots is written once, exclusively", async () => {
    const dir = path.join(outside, "..notes");
    mkdirSync(dir, { recursive: true });
    const out = path.join(dir, "report.json");
    const r = await runCpmmPaperEvidenceHandoffCli(args(out), {
      projectRoot: root,
      log: quiet().log,
    });
    expect(r.exitCode).toBe(0);
    const text = readFileSync(out, "utf8");
    const q = quiet();
    const again = await runCpmmPaperEvidenceHandoffCli(args(out), {
      projectRoot: root,
      log: q.log,
    });
    expect(again.exitCode).toBe(1);
    expect(q.lines[0]).toBe("[HANDOFF] [OUT_REFUSED] OUT_EXISTS");
    expect(readFileSync(out, "utf8")).toBe(text);
  });
});

describe("Step 8 handoff, slice H: a report is written whatever the outcome (exit 0)", () => {
  it("an unreadable result refuses at S1; the report is canonical JSON, and no request is made (HX1)", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("HX1: no request");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const out = path.join(outside, "unreadable.json");
    const q = quiet();
    const r = await runCpmmPaperEvidenceHandoffCli(args(out), { projectRoot: root, log: q.log });
    vi.unstubAllGlobals();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(0);
    expect(r.outPath).toBe(out);
    expect(r.report!.outcome.handoff).toBe("REFUSED");
    expect(r.report!.outcome.stages[0]!.status).toBe("REFUSED");
    expect(r.report!.binding.evidenceOrigin).toBe("SEALED_BUNDLE");
    const text = readFileSync(out, "utf8");
    expect(text).toBe(`${canonicalCpmmHandoffJson(r.report)}\n`);
    expect(q.lines[0]).toMatch(/^\[HANDOFF\] REFUSED \(.+\); report written to /);
    // HP6 at the CLI: the same evidence gives the same bytes, with no clock field.
    const again = path.join(outside, "unreadable-again.json");
    await runCpmmPaperEvidenceHandoffCli(args(again), { projectRoot: root, log: quiet().log });
    expect(readFileSync(again, "utf8")).toBe(text);
    expect(text).not.toMatch(/"(generatedAt|createdAt|now|timestamp)"/);
    expect(text).not.toMatch(FLAG_TRUE);
  });

  it("the entry sets process.exitCode and never calls process.exit", () => {
    const code = readFileSync(path.join(HERE, "cpmm-paper-evidence-handoff.ts"), "utf8");
    expect(code).toMatch(/process\.exitCode = r\.exitCode;/);
    expect(code).not.toMatch(/process\.exit\(/);
  });
});

describe("Step 8 handoff, slice H: HX1 and HX3", () => {
  it("HX1: the handoff code imports no network module and reads no configuration or credential", () => {
    for (const file of HANDOFF_SOURCES) {
      const text = readFileSync(path.join(HERE, file), "utf8");
      const code = text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      expect(code, file).not.toMatch(/\bfetch\s*\(/);
      expect(code, file).not.toMatch(/from\s+"(node:)?(http|https|http2|net|tls|dgram|dns)"/);
      expect(code, file).not.toMatch(/from\s+"(ws|undici|axios|node-fetch|dotenv)(\/[^"]*)?"/);
      expect(code, file).not.toMatch(
        /process\.env|loadEnvFile|dotenv|\.env\b|loadDaemonEnvironment/,
      );
      expect(code, file).not.toMatch(/analysis-credentials|analysisSecrets|WebSocket/);
    }
  });

  it("HX3: the flags are literal false, and no report carries a true admission or qualification flag", () => {
    expect(Object.values(CPMM_HANDOFF_FLAGS)).toEqual([false, false, false, false]);
    for (const d of [sq(), aw05CredentialFree(), legacyVersion(1), legacyVersion(2)]) {
      const report = buildCpmmPaperEvidenceHandoffReport(asInput(d));
      expect(canonicalCpmmHandoffJson(report)).not.toMatch(FLAG_TRUE);
      expect(report.flags).toEqual({
        strategyGateAdmitted: false,
        isPaperQualified: false,
        orderPlaced: false,
        walletChanged: false,
      });
    }
    // Even an accepted synthetic handoff admits nothing: inputs are handed over, never a decision.
    expect(buildCpmmPaperEvidenceHandoffReport(asInput(sq())).outcome.handoff).toBe("ACCEPTED");
  });
});
