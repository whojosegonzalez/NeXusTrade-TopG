/**
 * V5 `RETRIEVAL` bundle (contract §9, IR-1): sealing once with exclusive writes, credential
 * redaction, and the verifier-side read (R4: manifest digest, file digests, nothing unlisted,
 * confined paths). Offline and synthetic; temporary project roots only.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { CpmmHistoryCapturedExchange } from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";
import type { PaperRequestLedgerEntry } from "../candidate-scanner/PaperRequestSession.js";
import {
  CPMM_HISTORY_RETRIEVAL_FILES,
  CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS,
  readCpmmHistoryRetrievalBundle,
  sealCpmmHistoryRetrievalEvidence,
} from "./cpmm-history-retrieval-evidence.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const root = () => {
  const r = mkdtempSync(path.join(os.tmpdir(), "v5-retrieval-"));
  roots.push(r);
  return r;
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const KEY = "SYNTHKEY0123456789abcdef";
const URL = `https://rpc.synthetic.invalid/?api-key=${KEY}`;

function exchange(
  seq: number,
  body: string | null,
  extra: Partial<CpmmHistoryCapturedExchange> = {},
) {
  const entry = {
    seq,
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: "CPMM_HISTORY_GET_TRANSACTION",
    requestedIdentity: `SIG${seq}`,
    jsonRpcId: seq + 10,
    dispatchedAtMs: 1_000 + seq,
    completedAtMs: 1_300 + seq,
    httpStatus: 200,
    bodyComplete: true,
    error: null,
    // A field outside the eleven is not copied.
    extraneous: "x",
  } as unknown as PaperRequestLedgerEntry;
  return {
    entry,
    requestBody: `{"jsonrpc":"2.0","id":${seq + 10},"method":"getTransaction","params":["SIG${seq}"]}`,
    bodyState: "COMPLETE",
    body: body === null ? null : Buffer.from(body),
    ...extra,
  } as CpmmHistoryCapturedExchange;
}

function seal(
  projectRoot: string,
  exchanges: CpmmHistoryCapturedExchange[],
  bundleId = "run-1-retrieval",
) {
  return sealCpmmHistoryRetrievalEvidence({
    projectRoot,
    bundleId,
    runId: "run-1",
    schedulerRecord: { kind: "CPMM_HISTORY_SCHEDULER_RECORD", version: 1, H: exchanges.length },
    exchanges,
    credentials: { urls: [URL], additional: [] },
  });
}

describe("V5 RETRIEVAL bundle: sealing", () => {
  it("seals the scheduler record and one file per exchange; the read returns them in index order", () => {
    const r = root();
    const s = seal(r, [
      exchange(4, '{"jsonrpc":"2.0","id":14,"result":null}'),
      exchange(9, null, { bodyState: "NOT_READ" }),
    ]);
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(s.outDir).toBe(path.join(r, ...CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS, "run-1-retrieval"));
    const manifestText = readFileSync(
      path.join(s.outDir, CPMM_HISTORY_RETRIEVAL_FILES.manifest),
      "utf8",
    );
    expect(sha(manifestText)).toBe(s.manifestSha256);
    const read = readCpmmHistoryRetrievalBundle(s.outDir, s.manifestSha256);
    expect(read.status).toBe("READ");
    if (read.status !== "READ") return;
    expect(read.schedulerSha256).toBe(s.schedulerSha256);
    expect(read.scheduler).toMatchObject({ kind: "CPMM_HISTORY_SCHEDULER_RECORD", H: 2 });
    expect(read.exchanges.map((x) => x.seq)).toEqual([4, 9]);
    expect(read.exchanges[0]!.body).toEqual({
      state: "ORIGINAL",
      text: '{"jsonrpc":"2.0","id":14,"result":null}',
    });
    expect(read.exchanges[0]!.requestBody).toContain('"id":14');
    expect(read.exchanges[1]!.body).toBeNull();
    expect(Object.keys(read.exchanges[0]!.entry).sort()).toEqual([
      "bodyComplete",
      "completedAtMs",
      "dispatchedAtMs",
      "error",
      "httpStatus",
      "jsonRpcId",
      "lane",
      "owner",
      "purpose",
      "requestedIdentity",
      "seq",
    ]);
  });

  it("an empty bundle (no history dispatches) is sealed and read", () => {
    const s = seal(root(), []);
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const read = readCpmmHistoryRetrievalBundle(s.outDir, s.manifestSha256);
    expect(read).toMatchObject({ status: "READ", exchanges: [] });
  });

  it("redacts a configured credential; the redacted body is not usable content", () => {
    const s = seal(root(), [exchange(1, `{"jsonrpc":"2.0","id":11,"error":{"message":"${URL}"}}`)]);
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const files = [
      CPMM_HISTORY_RETRIEVAL_FILES.manifest,
      CPMM_HISTORY_RETRIEVAL_FILES.scheduler,
      "exchanges/000001.json",
    ];
    for (const f of files)
      expect(readFileSync(path.join(s.outDir, ...f.split("/")), "utf8")).not.toContain(KEY);
    const read = readCpmmHistoryRetrievalBundle(s.outDir, s.manifestSha256);
    expect(read.status === "READ" && read.exchanges[0]!.body).toEqual({ state: "REDACTED" });
  });

  it("refuses an existing output, an invalid bundle id, a relative root and a repeated sequence number", () => {
    const r = root();
    expect(seal(r, []).ok).toBe(true);
    expect(seal(r, [])).toMatchObject({ ok: false, code: "OUTPUT_EXISTS" });
    expect(seal(r, [], "../escape")).toMatchObject({ ok: false, code: "BUNDLE_ID_INVALID" });
    expect(seal("relative/root", [])).toMatchObject({ ok: false, code: "PROJECT_ROOT_INVALID" });
    expect(seal(r, [exchange(2, null), exchange(2, null)], "dup")).toMatchObject({
      ok: false,
      code: "EXCHANGE_SEQ_INVALID",
    });
  });
});

describe("V5 RETRIEVAL bundle: reading (R4)", () => {
  const sealed = () => {
    const s = seal(root(), [exchange(3, '{"jsonrpc":"2.0","id":13,"result":null}')]);
    if (!s.ok) throw new Error("seal");
    return s;
  };

  it("missing directory or manifest is MISSING; a different manifest digest is DIGEST_MISMATCH", () => {
    const s = sealed();
    expect(readCpmmHistoryRetrievalBundle(path.join(s.outDir, "nope"), s.manifestSha256)).toEqual({
      status: "MISSING",
    });
    expect(readCpmmHistoryRetrievalBundle("relative", s.manifestSha256)).toEqual({
      status: "MISSING",
    });
    expect(readCpmmHistoryRetrievalBundle(s.outDir, "0".repeat(64))).toEqual({
      status: "DIGEST_MISMATCH",
      detail: "MANIFEST",
    });
  });

  it("an altered exchange file or an unlisted file is DIGEST_MISMATCH", () => {
    const a = sealed();
    const p = path.join(a.outDir, "exchanges", "000003.json");
    writeFileSync(p, readFileSync(p, "utf8").replace('"seq": 3', '"seq": 3 '));
    expect(readCpmmHistoryRetrievalBundle(a.outDir, a.manifestSha256)).toEqual({
      status: "DIGEST_MISMATCH",
      detail: "FILE:exchanges/000003.json",
    });
    const b = sealed();
    writeFileSync(path.join(b.outDir, "exchanges", "000099.json"), "{}");
    expect(readCpmmHistoryRetrievalBundle(b.outDir, b.manifestSha256)).toEqual({
      status: "DIGEST_MISMATCH",
      detail: "UNLISTED_FILE",
    });
  });

  it("a manifest listing a path outside the sealed shapes is refused before anything is read", () => {
    const s = sealed();
    const mp = path.join(s.outDir, CPMM_HISTORY_RETRIEVAL_FILES.manifest);
    const m = JSON.parse(readFileSync(mp, "utf8")) as { files: { path: string }[] };
    m.files[0]!.path = "../../outside.json";
    const text = `${JSON.stringify(m, null, 2)}\n`;
    rmSync(mp);
    writeFileSync(mp, text);
    expect(readCpmmHistoryRetrievalBundle(s.outDir, sha(text))).toEqual({
      status: "DIGEST_MISMATCH",
      detail: "FILES",
    });
  });
});
