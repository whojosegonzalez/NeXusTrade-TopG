/**
 * Step 8 CPMM paper evidence handoff: the credential-free CLI and loader (slice H, O7).
 *
 * Reads one sealed active-window result read-only, verifies it with the existing verifiers without
 * credentials (`verifyCpmmActiveWindowResultWithSecurity`, then `verifyCpmmSecurityEvidenceForBinding`
 * on the same security directory, §3.3 P1), builds the report, and writes it to a new file outside
 * `data/research` and outside every evidence directory it read. It loads no configuration and no
 * credential, makes no request, and has no `--analysis-credentials` flag: an unknown flag is a usage
 * error. It exits `0` whenever a report is written, whatever the handoff outcome; the outcome is in
 * the report, never in the exit code.
 *
 * First-pass limits: the loader supplies no market evidence (S7 would refuse a sealed bundle with
 * `MARKET_SOURCE_UNDECIDED` until D2 is decided) and no RugCheck report (`rugCheckReport` null, so
 * the §3.9.2 report fields are not filled from a sealed bundle). The conversion is as of the
 * verified `D` (H2).
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { findWorkspaceRoot } from "../paper/CanonicalPaths.js";
import { verifyCpmmActiveWindowResultWithSecurity } from "./cpmm-active-window-result-evidence.js";
import {
  buildCpmmPaperEvidenceHandoffReport,
  canonicalCpmmHandoffJson,
  type CpmmPaperEvidenceHandoffInput,
  type CpmmPaperEvidenceHandoffReport,
} from "./cpmm-paper-evidence-handoff-core.js";
import { verifyCpmmSecurityEvidenceForBinding } from "./cpmm-security-evidence.js";

export const CPMM_PAPER_EVIDENCE_HANDOFF_CLI_USAGE = [
  "Usage: cpmm-paper-evidence-handoff --result-dir <dir> --pool <address> --mint <address> --out <file>",
  "                                   [--context PAPER_SIMULATION|BACKTEST] [--project-root <dir>]",
  "  --result-dir <dir>   A sealed active-window result, read only (relative to the project root).",
  "  --pool <address>     The candidate pool the inputs would be converted for.",
  "  --mint <address>     The candidate mint the inputs would be converted for.",
  "  --out <file>         A new file for the report: it must not exist, and must be outside",
  "                       data/research and every evidence directory read.",
  "  --context <value>    The execution context (default PAPER_SIMULATION; only PAPER_SIMULATION",
  "                       and BACKTEST can be accepted).",
  "  --project-root <dir> Where the manifest's relative directories resolve (default: the workspace).",
  "No configuration or credential is loaded, no request is made, and nothing but --out is written.",
  "Exit codes: 0 a report was written (accepted or refused: read the report), 1 usage error or no report.",
].join("\n");

const SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface CpmmHandoffLoadOptions {
  readonly projectRoot: string;
  readonly resultDir: string;
  readonly candidate: { readonly poolId: string; readonly mintAddress: string };
  readonly executionContext: string;
  /**
   * In place of a directory the manifest names, by lower-case role (`enumeration`, …, or
   * `security`); `null` supplies no directory for that role. Used by the sealed tests to present a
   * missing or another run's source.
   */
  readonly sourceOverrides?: Readonly<Record<string, string | null>>;
}

export interface CpmmHandoffLoaded {
  readonly input: CpmmPaperEvidenceHandoffInput;
  /** Every directory the verifiers were pointed at (the result, its sources, its security bundle). */
  readonly evidenceDirs: readonly string[];
}

const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** A manifest-relative directory under the project root, or `null` when it is not a plain path. */
function underRoot(root: string, relativeDir: unknown): string | null {
  if (typeof relativeDir !== "string") return null;
  const segments = relativeDir.split("/");
  return segments.every((s) => SEGMENT.test(s)) ? path.join(root, ...segments) : null;
}

/**
 * Reads the manifest text once (S1 binds it to the verifier's digest) and points the verifiers at
 * the directories it names; the verifiers check every binding. Never throws for evidence problems:
 * they become the report's refusals.
 */
export async function loadCpmmPaperEvidenceHandoffInput(
  o: CpmmHandoffLoadOptions,
): Promise<CpmmHandoffLoaded> {
  const root = path.resolve(o.projectRoot);
  const resultDir = path.resolve(root, o.resultDir);
  let text: string | null = null;
  try {
    text = readFileSync(path.join(resultDir, "result-manifest.json"), "utf8");
  } catch {
    text = null;
  }
  let manifest: Record<string, unknown> | null = null;
  try {
    manifest = text === null ? null : record(JSON.parse(text));
  } catch {
    manifest = null;
  }
  const sources: Record<string, string> = {};
  const listed = Array.isArray(manifest?.sources) ? manifest.sources : [];
  for (const s of listed) {
    const r = record(s);
    const dir = r?.status === "PRESENT" ? underRoot(root, r.relativeDir) : null;
    if (r !== null && typeof r.role === "string" && dir !== null)
      sources[r.role.toLowerCase()] = dir;
  }
  const sec = record(manifest?.security);
  let securityDir =
    sec?.status === "PRESENT" ? (underRoot(root, sec.relativeDir) ?? undefined) : undefined;
  for (const [role, dir] of Object.entries(o.sourceOverrides ?? {})) {
    if (role === "security") securityDir = dir === null ? undefined : path.resolve(root, dir);
    else if (dir === null) delete sources[role];
    else sources[role] = path.resolve(root, dir);
  }
  const verification = await verifyCpmmActiveWindowResultWithSecurity(resultDir, {
    sources,
    ...(securityDir === undefined ? {} : { securityDir }),
  });
  const bound =
    securityDir === undefined ? null : await verifyCpmmSecurityEvidenceForBinding(securityDir);
  const decisionTimeMs = verification.qualification?.projection?.result.decisionTimeMs ?? null;
  return {
    input: {
      evidenceOrigin: "SEALED_BUNDLE",
      resultManifestText: text,
      verification,
      lpBinding:
        bound === null
          ? null
          : { manifestSha256: bound.manifestSha256, verification: bound.verification },
      market: null,
      rugCheckReport: null,
      conversion: {
        executionContext: o.executionContext,
        conversionTimeMs: typeof decisionTimeMs === "number" ? decisionTimeMs : null,
        candidate: { poolId: o.candidate.poolId, mintAddress: o.candidate.mintAddress },
      },
    },
    evidenceDirs: [
      resultDir,
      ...Object.values(sources),
      ...(securityDir === undefined ? [] : [securityDir]),
    ],
  };
}

/** The real path of a directory, or its resolved path when it does not exist. */
function real(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}
const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
/** Only an actual `..` segment leaves `parent`: a name such as `..review` is inside it. */
function inside(child: string, parent: string): boolean {
  const rel = path.relative(fold(parent), fold(child));
  if (rel === "") return true;
  return rel.split(/[\\/]/)[0] !== ".." && !path.isAbsolute(rel);
}

/**
 * O7: the report path must be a new file in an existing directory, outside `data/research` and
 * outside every evidence directory read. Returns the refusal, or `null` when the path may be used.
 */
export function cpmmHandoffOutPathRefusal(
  out: string,
  projectRoot: string,
  evidenceDirs: readonly string[],
): string | null {
  const resolved = path.resolve(out);
  const parent = real(path.dirname(resolved));
  const target = path.join(parent, path.basename(resolved));
  const research = real(path.join(path.resolve(projectRoot), "data", "research"));
  if (inside(target, research)) return "OUT_INSIDE_DATA_RESEARCH";
  if (evidenceDirs.some((d) => inside(target, real(d)))) return "OUT_INSIDE_EVIDENCE";
  return null;
}

export interface CpmmHandoffCliDeps {
  readonly projectRoot?: string;
  readonly log?: (line: string) => void;
  /** Tests only: the loader's directory overrides. */
  readonly sourceOverrides?: Readonly<Record<string, string | null>>;
}

export interface CpmmHandoffCliResult {
  readonly exitCode: 0 | 1;
  readonly report: CpmmPaperEvidenceHandoffReport | null;
  readonly outPath: string | null;
}

export async function runCpmmPaperEvidenceHandoffCli(
  argv: readonly string[],
  deps: CpmmHandoffCliDeps = {},
): Promise<CpmmHandoffCliResult> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const fail = (message: string): CpmmHandoffCliResult => {
    log(`[HANDOFF] ${message}`);
    log(CPMM_PAPER_EVIDENCE_HANDOFF_CLI_USAGE);
    return { exitCode: 1, report: null, outPath: null };
  };
  let values: Record<string, string | undefined>;
  try {
    values = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        "result-dir": { type: "string" },
        pool: { type: "string" },
        mint: { type: "string" },
        out: { type: "string" },
        context: { type: "string" },
        "project-root": { type: "string" },
      },
    }).values as Record<string, string | undefined>;
  } catch (err) {
    return fail(`[USAGE] ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const k of ["result-dir", "pool", "mint", "out"] as const) {
    if (values[k] === undefined || values[k] === "") return fail(`[USAGE] --${k} is required`);
  }
  const context = values.context ?? "PAPER_SIMULATION";
  if (context === "") return fail("[USAGE] --context must not be empty");
  const projectRoot = path.resolve(
    values["project-root"] ?? deps.projectRoot ?? findWorkspaceRoot(),
  );
  const outPath = path.resolve(values.out!);
  // Refuse a report path inside data/research before any evidence is read.
  const early = cpmmHandoffOutPathRefusal(outPath, projectRoot, []);
  if (early !== null) return fail(`[OUT_REFUSED] ${early}`);
  const loaded = await loadCpmmPaperEvidenceHandoffInput({
    projectRoot,
    resultDir: values["result-dir"]!,
    candidate: { poolId: values.pool!, mintAddress: values.mint! },
    executionContext: context,
    ...(deps.sourceOverrides === undefined ? {} : { sourceOverrides: deps.sourceOverrides }),
  });
  const refusal = cpmmHandoffOutPathRefusal(outPath, projectRoot, loaded.evidenceDirs);
  if (refusal !== null) return fail(`[OUT_REFUSED] ${refusal}`);
  const report = buildCpmmPaperEvidenceHandoffReport(loaded.input);
  try {
    writeFileSync(outPath, `${canonicalCpmmHandoffJson(report)}\n`, { flag: "wx" });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "WRITE_FAILED";
    return fail(`[OUT_REFUSED] ${code === "EEXIST" ? "OUT_EXISTS" : `OUT_NOT_WRITTEN:${code}`}`);
  }
  const refusalText =
    report.outcome.refusal === null ? "" : ` (${report.outcome.refusal.all.join(", ")})`;
  log(`[HANDOFF] ${report.outcome.handoff}${refusalText}; report written to ${outPath}`);
  log("[HANDOFF] Read-only: no configuration or credential loaded; no request; report-only.");
  return { exitCode: 0, report, outPath };
}

if (process.argv[1]?.endsWith("cpmm-paper-evidence-handoff.ts")) {
  runCpmmPaperEvidenceHandoffCli(process.argv.slice(2)).then(
    (r) => {
      process.exitCode = r.exitCode;
    },
    (err: unknown) => {
      console.log(
        `[HANDOFF] [UNEXPECTED_ERROR] ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    },
  );
}
