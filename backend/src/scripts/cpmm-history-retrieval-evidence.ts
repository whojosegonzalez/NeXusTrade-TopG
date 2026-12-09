/**
 * V5 `RETRIEVAL` bundle (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md
 * §9, implementation choice IR-1): per history dispatch, the request body, a copy of the session's
 * ledger entry and the response body as read, each with its SHA-256; the scheduler record
 * `history-scheduler.json`; and a bundle manifest. Sealed once, with exclusive writes.
 *
 * The bundle is the result manifest's `retrieval` role. It is not an observation-linked role, and
 * nothing here is read by the one-minute reconciliation or the flow policy.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { PaperRequestLedgerEntry } from "../candidate-scanner/PaperRequestSession.js";
import type { CpmmHistoryCapturedExchange } from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";
import {
  deriveEvidenceSecrets,
  sanitizeEvidenceBytes,
  type EvidenceSanitizeScope,
} from "./evidence-credential-sanitizer.js";

export const CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS: readonly string[] = Object.freeze([
  "data",
  "research",
  "cpmm-history-retrieval-evidence",
]);
export const CPMM_HISTORY_RETRIEVAL_FILES = Object.freeze({
  manifest: "retrieval-manifest.json",
  scheduler: "history-scheduler.json",
} as const);
const EXCHANGE_DIR = "exchanges";
const exchangePath = (seq: number): string =>
  `${EXCHANGE_DIR}/${String(seq).padStart(6, "0")}.json`;
const MAX_FILE_BYTES = 8_388_608;
const LISTED_PATH = /^(history-scheduler\.json|exchanges\/[0-9]{6}\.json)$/;
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const TEXT_SCOPE: EvidenceSanitizeScope = Object.freeze({ partial: false, parseJson: true });
const PARTIAL_SCOPE: EvidenceSanitizeScope = Object.freeze({ partial: true, parseJson: true });

export const CPMM_HISTORY_RETRIEVAL_LEDGER_FIELDS = Object.freeze([
  "seq",
  "lane",
  "owner",
  "purpose",
  "requestedIdentity",
  "jsonRpcId",
  "dispatchedAtMs",
  "completedAtMs",
  "httpStatus",
  "bodyComplete",
  "error",
] as const);

const sha256 = (b: string | Uint8Array): string => createHash("sha256").update(b).digest("hex");
const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const posix = (p: string): string => p.split(path.sep).join("/");

/** The sealed form of one payload (a subset of the history sealer's shape). */
export interface CpmmRetrievalPayload {
  readonly originalBytes: number;
  readonly originalSha256: string;
  readonly storedEncoding: "utf8" | "base64" | null;
  readonly stored: string | null;
  readonly storedSha256: string | null;
  readonly payloadRedacted: boolean;
  readonly redactions: number;
  readonly withheldReason: string | null;
}

function sealPayload(
  bytes: Uint8Array,
  secrets: readonly string[],
  scope: EvidenceSanitizeScope,
): CpmmRetrievalPayload {
  const r = sanitizeEvidenceBytes(bytes, secrets, scope);
  if (r.status === "WITHHELD") {
    return {
      originalBytes: r.originalBytes,
      originalSha256: r.originalSha256,
      storedEncoding: null,
      stored: null,
      storedSha256: null,
      payloadRedacted: false,
      redactions: 0,
      withheldReason: r.reason,
    };
  }
  return {
    originalBytes: r.originalBytes,
    originalSha256: r.originalSha256,
    storedEncoding: r.encoding,
    stored: r.stored,
    storedSha256: r.storedSha256,
    payloadRedacted: r.redacted,
    redactions: r.redactions,
    withheldReason: null,
  };
}

const ledgerCopy = (e: PaperRequestLedgerEntry): PaperRequestLedgerEntry =>
  Object.fromEntries(
    CPMM_HISTORY_RETRIEVAL_LEDGER_FIELDS.map((f) => [f, e[f]]),
  ) as unknown as PaperRequestLedgerEntry;

export interface SealCpmmHistoryRetrievalInput {
  readonly projectRoot: string;
  readonly bundleId: string;
  readonly runId: string;
  /** The scheduler's record (plain data). */
  readonly schedulerRecord: Readonly<Record<string, unknown>>;
  readonly exchanges: readonly CpmmHistoryCapturedExchange[];
  readonly credentials: {
    readonly urls: readonly string[];
    readonly additional: readonly string[];
  };
}

export type SealCpmmHistoryRetrievalResult =
  | {
      readonly ok: true;
      readonly outDir: string;
      readonly manifestSha256: string;
      readonly schedulerSha256: string;
    }
  | { readonly ok: false; readonly code: string; readonly outDir: string | null };

/** Seals the bundle once (exclusive writes, never overwritten). Never throws. */
export function sealCpmmHistoryRetrievalEvidence(
  input: SealCpmmHistoryRetrievalInput,
): SealCpmmHistoryRetrievalResult {
  let outDir: string | null = null;
  try {
    if (typeof input.projectRoot !== "string" || !path.isAbsolute(input.projectRoot)) {
      return { ok: false, code: "PROJECT_ROOT_INVALID", outDir: null };
    }
    if (typeof input.bundleId !== "string" || !BUNDLE_ID.test(input.bundleId)) {
      return { ok: false, code: "BUNDLE_ID_INVALID", outDir: null };
    }
    const projectRoot = path.resolve(input.projectRoot);
    const parent = path.join(projectRoot, ...CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS);
    let walk = projectRoot;
    for (const segment of [...CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS, input.bundleId]) {
      walk = path.join(walk, segment);
      let st: ReturnType<typeof lstatSync> | null = null;
      try {
        st = lstatSync(walk);
      } catch {
        st = null;
      }
      if (st === null) break;
      if (st.isSymbolicLink()) return { ok: false, code: "OUTPUT_PATH_LINK", outDir: null };
      if (!st.isDirectory()) return { ok: false, code: "OUTPUT_PATH_INVALID", outDir: null };
    }
    outDir = path.join(parent, input.bundleId);
    if (existsSync(outDir)) return { ok: false, code: "OUTPUT_EXISTS", outDir };
    const secrets = deriveEvidenceSecrets(input.credentials.urls, input.credentials.additional);
    const files = new Map<string, string>();
    files.set(CPMM_HISTORY_RETRIEVAL_FILES.scheduler, json(input.schedulerRecord));
    const seqs: number[] = [];
    for (const x of input.exchanges) {
      const seq = x.entry.seq;
      if (!Number.isSafeInteger(seq) || seq <= 0 || seqs.includes(seq)) {
        return { ok: false, code: "EXCHANGE_SEQ_INVALID", outDir: null };
      }
      seqs.push(seq);
      files.set(
        exchangePath(seq),
        json({
          kind: "CPMM_HISTORY_RETRIEVAL_EXCHANGE",
          version: 1,
          seq,
          entry: ledgerCopy(x.entry),
          requestBody:
            x.requestBody === null
              ? null
              : sealPayload(Buffer.from(x.requestBody, "utf8"), secrets, TEXT_SCOPE),
          bodyState: x.bodyState,
          body:
            x.body === null
              ? null
              : sealPayload(
                  x.body,
                  secrets,
                  x.bodyState === "PARTIAL_OVERFLOW" ? PARTIAL_SCOPE : TEXT_SCOPE,
                ),
        }),
      );
    }
    for (const [p, text] of files) {
      if (secrets.some((s) => text.includes(s))) {
        return { ok: false, code: `RESIDUAL_CREDENTIAL:${p}`, outDir: null };
      }
    }
    const manifest = json({
      kind: "CPMM_HISTORY_RETRIEVAL_BUNDLE",
      version: 1,
      bundleId: input.bundleId,
      runId: input.runId,
      exchanges: seqs.map((seq) => ({ seq, path: exchangePath(seq) })),
      files: [...files].map(([p, text]) => ({
        path: p,
        bytes: Buffer.byteLength(text, "utf8"),
        sha256: sha256(text),
      })),
    });
    if (secrets.some((s) => manifest.includes(s))) {
      return { ok: false, code: "RESIDUAL_CREDENTIAL:MANIFEST", outDir: null };
    }
    mkdirSync(parent, { recursive: true });
    mkdirSync(outDir);
    if (seqs.length > 0) mkdirSync(path.join(outDir, EXCHANGE_DIR));
    for (const [p, text] of files) {
      writeFileSync(path.join(outDir, ...p.split("/")), text, { encoding: "utf8", flag: "wx" });
    }
    writeFileSync(path.join(outDir, CPMM_HISTORY_RETRIEVAL_FILES.manifest), manifest, {
      encoding: "utf8",
      flag: "wx",
    });
    return {
      ok: true,
      outDir,
      manifestSha256: sha256(manifest),
      schedulerSha256: sha256(files.get(CPMM_HISTORY_RETRIEVAL_FILES.scheduler)!),
    };
  } catch {
    return { ok: false, code: "WRITE_FAILED", outDir };
  }
}

// ---------------------------------------------------------------------------------------------
// Reading (verifier side): bounded, confined, link-refusing, digest-checked
// ---------------------------------------------------------------------------------------------

export interface CpmmRetrievalBundleExchange {
  readonly seq: number;
  /** The bundle's copy of the ledger entry (never used for timing or budget decisions). */
  readonly entry: Readonly<Record<string, unknown>>;
  /** The original request body when stored unredacted; null otherwise. */
  readonly requestBody: string | null;
  readonly bodyState: unknown;
  /** ORIGINAL with its text, REDACTED or WITHHELD (content not usable), or null (none read). */
  readonly body:
    | { readonly state: "ORIGINAL"; readonly text: string }
    | {
        readonly state: "REDACTED" | "WITHHELD" | "INVALID";
      }
    | null;
}

export type CpmmRetrievalBundleRead =
  | {
      readonly status: "READ";
      readonly manifestSha256: string;
      readonly scheduler: Readonly<Record<string, unknown>> | null;
      readonly schedulerSha256: string | null;
      readonly exchanges: readonly CpmmRetrievalBundleExchange[];
    }
  | { readonly status: "MISSING" }
  | { readonly status: "DIGEST_MISMATCH"; readonly detail: string };

function readBounded(dir: string, rel: string): string | null {
  try {
    const p = path.join(dir, ...rel.split("/"));
    const st = lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink > 1 || st.size > MAX_FILE_BYTES)
      return null;
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function payloadText(p: unknown): CpmmRetrievalBundleExchange["body"] {
  if (p === null) return null;
  if (!isRec(p)) return { state: "INVALID" };
  if (p.withheldReason !== null) return { state: "WITHHELD" };
  if (p.payloadRedacted !== false) return { state: "REDACTED" };
  if (typeof p.stored !== "string") return { state: "INVALID" };
  const bytes =
    p.storedEncoding === "base64"
      ? Buffer.from(p.stored, "base64")
      : p.storedEncoding === "utf8"
        ? Buffer.from(p.stored, "utf8")
        : null;
  if (bytes === null || sha256(bytes) !== p.storedSha256 || sha256(bytes) !== p.originalSha256) {
    return { state: "INVALID" };
  }
  return { state: "ORIGINAL", text: bytes.toString("utf8") };
}

/**
 * R4: the bundle exists, its manifest digest equals `expectedManifestSha256`, every listed file
 * exists with its digest, and nothing else is present. Read-only; never throws.
 */
export function readCpmmHistoryRetrievalBundle(
  dir: unknown,
  expectedManifestSha256: unknown,
): CpmmRetrievalBundleRead {
  try {
    if (typeof dir !== "string" || !path.isAbsolute(dir)) return { status: "MISSING" };
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(dir);
    } catch {
      return { status: "MISSING" };
    }
    if (!st.isDirectory() || st.isSymbolicLink()) return { status: "MISSING" };
    const manifestText = readBounded(dir, CPMM_HISTORY_RETRIEVAL_FILES.manifest);
    if (manifestText === null) return { status: "MISSING" };
    const manifestSha256 = sha256(manifestText);
    if (manifestSha256 !== expectedManifestSha256) {
      return { status: "DIGEST_MISMATCH", detail: "MANIFEST" };
    }
    const m = JSON.parse(manifestText) as unknown;
    if (!isRec(m) || m.kind !== "CPMM_HISTORY_RETRIEVAL_BUNDLE" || m.version !== 1) {
      return { status: "DIGEST_MISMATCH", detail: "MANIFEST_KIND" };
    }
    const listed = Array.isArray(m.files) ? m.files : [];
    const texts = new Map<string, string>();
    for (const f of listed) {
      // Confined: only the sealed shapes, so no listed path can leave the bundle directory.
      if (!isRec(f) || typeof f.path !== "string" || !LISTED_PATH.test(f.path)) {
        return { status: "DIGEST_MISMATCH", detail: "FILES" };
      }
      const text = readBounded(dir, f.path);
      if (text === null || sha256(text) !== f.sha256 || Buffer.byteLength(text) !== f.bytes) {
        return { status: "DIGEST_MISMATCH", detail: `FILE:${f.path}` };
      }
      texts.set(f.path, text);
    }
    // Nothing unlisted: depth one plus the exchange directory.
    const present: string[] = [];
    for (const name of readdirSync(dir)) {
      if (name === CPMM_HISTORY_RETRIEVAL_FILES.manifest) continue;
      if (name === EXCHANGE_DIR && lstatSync(path.join(dir, name)).isDirectory()) {
        for (const x of readdirSync(path.join(dir, name))) present.push(`${EXCHANGE_DIR}/${x}`);
      } else present.push(name);
    }
    if (present.some((p) => !texts.has(posix(p)))) {
      return { status: "DIGEST_MISMATCH", detail: "UNLISTED_FILE" };
    }
    const schedulerText = texts.get(CPMM_HISTORY_RETRIEVAL_FILES.scheduler) ?? null;
    let scheduler: Record<string, unknown> | null = null;
    if (schedulerText !== null) {
      const parsed = JSON.parse(schedulerText) as unknown;
      scheduler = isRec(parsed) ? parsed : null;
    }
    const exchanges: CpmmRetrievalBundleExchange[] = [];
    const index = Array.isArray(m.exchanges) ? m.exchanges : [];
    for (const x of index) {
      if (!isRec(x) || typeof x.path !== "string" || !texts.has(x.path)) {
        return { status: "DIGEST_MISMATCH", detail: "EXCHANGE_INDEX" };
      }
      const doc = JSON.parse(texts.get(x.path)!) as unknown;
      if (
        !isRec(doc) ||
        doc.kind !== "CPMM_HISTORY_RETRIEVAL_EXCHANGE" ||
        doc.seq !== x.seq ||
        !isRec(doc.entry)
      ) {
        return { status: "DIGEST_MISMATCH", detail: `EXCHANGE:${String(x.seq)}` };
      }
      const request = payloadText(doc.requestBody);
      exchanges.push({
        seq: doc.seq as number,
        entry: doc.entry,
        requestBody: request !== null && request.state === "ORIGINAL" ? request.text : null,
        bodyState: doc.bodyState,
        body: payloadText(doc.body),
      });
    }
    return {
      status: "READ",
      manifestSha256,
      scheduler,
      schedulerSha256: schedulerText === null ? null : sha256(schedulerText),
      exchanges,
    };
  } catch {
    return { status: "DIGEST_MISMATCH", detail: "UNREADABLE" };
  }
}
