/**
 * S0: verification goldens for the sealed active-window results (V4-R4; V5 offline foundation).
 *
 * Read only. The sealed results live outside the repository (`data/research` is not tracked), so
 * the test reads them from the checkout named by V4_SEALED_RESULTS_PROJECT_ROOT and is skipped
 * when that variable is unset. It runs the same credential-free verification `--verify` runs
 * without `--analysis-credentials`: no configuration, credential, request or write. The golden
 * keeps no research content: per result, the verifier's status, codes and outcome, and the
 * SHA-256 of its whole output with the project root normalized.
 *
 * Set V5_S0_WRITE_GOLDENS=1 to (re)write the golden; otherwise the golden is compared.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { verifyCpmmActiveWindowResultWithSecurity } from "./cpmm-active-window-result-evidence.js";

const GOLDEN = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "__goldens__",
  "v4-s0-sealed-results.json",
);
const ROOT = process.env.V4_SEALED_RESULTS_PROJECT_ROOT ?? "";
const RESULTS = ["01", "02", "03", "04", "05"].map((n) => `cpmm-active-window-${n}`);

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const normalize = (text: string, root: string) => {
  let t = text;
  for (const form of [root.split("\\").join("\\\\"), root, root.split("\\").join("/")]) {
    t = t.split(form).join("<ROOT>");
  }
  return t;
};
const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x.toString()}n` : x));

async function verifySealed(root: string, runId: string) {
  const resultDir = path.join(root, "data", "research", "cpmm-active-window-results", runId);
  const manifest = JSON.parse(readFileSync(path.join(resultDir, "result-manifest.json"), "utf8"));
  const sources: Record<string, string> = {};
  for (const s of manifest.sources as { role: string; status: string; relativeDir?: string }[]) {
    if (s.status === "PRESENT" && typeof s.relativeDir === "string") {
      sources[s.role.toLowerCase()] = path.join(root, ...s.relativeDir.split("/"));
    }
  }
  const sec = manifest.security as { status?: string; relativeDir?: string } | undefined;
  const securityDir =
    sec?.status === "PRESENT" && typeof sec.relativeDir === "string"
      ? path.join(root, ...sec.relativeDir.split("/"))
      : undefined;
  const v = await verifyCpmmActiveWindowResultWithSecurity(resultDir, {
    sources,
    ...(securityDir === undefined ? {} : { securityDir }),
  });
  return {
    manifestVersion: manifest.version as number,
    status: v.status,
    codes: [...v.codes],
    outcome: v.outcome,
    sha256: sha(normalize(json(v), path.resolve(root))),
  };
}

describe.skipIf(ROOT === "")(
  "S0: sealed active-window results verify as at 9cc5078 (V4-R4)",
  () => {
    it("cpmm-active-window-01 to 05 reproduce the golden, read only", async () => {
      const actual: Record<string, unknown> = {};
      for (const id of RESULTS) actual[id] = await verifySealed(ROOT, id);
      if (process.env.V5_S0_WRITE_GOLDENS === "1") {
        writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, { flag: "wx" });
      }
      expect(existsSync(GOLDEN)).toBe(true);
      expect(actual).toEqual(JSON.parse(readFileSync(GOLDEN, "utf8")));
    }, 300_000);
  },
);
