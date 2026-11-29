/**
 * CPMM witnessed-history evidence (Step 7 slice 2, stage A): offline sealing and verification of
 * ONE history operation (a bootstrap or an enumeration). Unwired: nothing calls it from a run.
 * Contract: docs/research-planning/cpmm-history-evidence-step7-slice2-contract.md §1–§6, §8, §10.
 *
 * - **Sealing** (`sealCpmmHistoryEvidence`) consumes the collector's frozen result directly: its
 *   recorded inputs, request records and ledger snapshot are copied as returned and never filled
 *   in, re-read from a session or repaired. Acquisition-derived dependency facts (the verified
 *   target and context slot, the manifest digest) are computed from the supplied acquisition
 *   directory and recorded apart from the collector's inputs. Every input is validated, every
 *   payload sanitized, every file rendered and residue-scanned before the bundle directory
 *   exists; then the directory is created exclusively, every file written exclusively, and the
 *   manifest written last. Nothing is retried.
 * - **Verification** (`verifyCpmmHistoryEvidence`) is read-only and reads only the bundle
 *   directory and the dependency directories passed explicitly. It returns separate results:
 *   integrity, dependencies, reanalysis, usability and (bootstrap bundles) the bootstrap anchor;
 *   none is derived from another's recorded claim.
 *
 * Provenance: the safe-input helpers (`plainRecord`, `own`, `exactRecord`, `copyPlain`,
 * `copyBytes`), the payload sealer, `payloadProblem`, `scanRendered` and the bounded directory
 * reads are ported from `cpmm-pool-observation-evidence.ts` (accepted at e96966d) and adapted to
 * this bundle's files, so no accepted module changes in stage A.
 *
 * Importing this module is inert: it reads no environment, configuration, clock or network, has
 * no CLI, and starts nothing. File-system access happens only inside the exported functions.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { types as utilTypes } from "node:util";

import {
  CPMM_HISTORY_LANE,
  CPMM_HISTORY_LIMITS,
  CPMM_HISTORY_NON_CERTIFICATIONS,
  CPMM_MIN_CONTEXT_SLOT_NOT_REACHED,
  CPMM_HISTORY_OWNER,
  CPMM_HISTORY_PURPOSES,
  analyzeCpmmBootstrap,
  analyzeCpmmEnumeration,
  cpmmBootstrapPageBody,
  cpmmCutoffBlockTimeBody,
  cpmmCutoffSlotBody,
  cpmmHistoryExchangeIntegrity,
  cpmmHistoryPageBody,
  cpmmHistoryResponseCap,
  evaluateCpmmHistoryWindow,
  type CpmmAnchorClaim,
  type CpmmEnumerationNext,
  type CpmmHistoryExchange,
  type CpmmHistoryOperationResult,
  type CpmmHistoryRequestKind,
  type CpmmHistoryWindowResult,
  type CpmmWitnessedHistoryEvidence,
} from "../candidate-scanner/CpmmWitnessedHistory.js";
import type { PaperRequestLedgerEntry } from "../candidate-scanner/PaperRequestSession.js";
import { analyzePoolActivityResponse } from "./cpmm-pool-activity-check.js";
import { verifyCpmmPoolAcquisitionForBinding } from "./cpmm-pool-acquisition-evidence.js";
import {
  EVIDENCE_SANITIZER_LIMITS,
  deriveEvidenceSecrets,
  sanitizeEvidenceBytes,
  type EvidenceSanitizeScope,
} from "./evidence-credential-sanitizer.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

export const CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS: readonly string[] = Object.freeze([
  "data",
  "research",
  "cpmm-history",
]);

export const CPMM_HISTORY_EVIDENCE_FILES = Object.freeze({
  plan: "history-plan.json",
  operation: "operation.json",
  requests: "requests.json",
  sessionLedger: "session-ledger.json",
  report: "report.json",
  manifest: "history-manifest.json",
});

const FILE_KINDS: Readonly<Record<string, string>> = Object.freeze({
  [CPMM_HISTORY_EVIDENCE_FILES.plan]: "CPMM_HISTORY_PLAN",
  [CPMM_HISTORY_EVIDENCE_FILES.operation]: "CPMM_HISTORY_OPERATION",
  [CPMM_HISTORY_EVIDENCE_FILES.requests]: "CPMM_HISTORY_REQUESTS",
  [CPMM_HISTORY_EVIDENCE_FILES.sessionLedger]: "CPMM_HISTORY_SESSION_LEDGER",
  [CPMM_HISTORY_EVIDENCE_FILES.report]: "CPMM_HISTORY_REPORT",
});
const EXCHANGE_FILE_KIND = "CPMM_HISTORY_EXCHANGE";
export const CPMM_HISTORY_MANIFEST_KIND = "CPMM_HISTORY_MANIFEST" as const;
const FILE_VERSION = 1 as const;
export const CPMM_HISTORY_EVIDENCE_SCHEMA_VERSION = 1 as const;

/** The files every bundle lists (the manifest excluded); exchange files are added per seq. */
const REQUIRED_FILES: readonly string[] = Object.freeze([
  CPMM_HISTORY_EVIDENCE_FILES.plan,
  CPMM_HISTORY_EVIDENCE_FILES.operation,
  CPMM_HISTORY_EVIDENCE_FILES.requests,
  CPMM_HISTORY_EVIDENCE_FILES.sessionLedger,
  CPMM_HISTORY_EVIDENCE_FILES.report,
]);

export const CPMM_HISTORY_COMPONENT_VERSION_KEYS: readonly string[] = Object.freeze([
  "historyCollector",
  "requestSession",
  "acquisitionEvidence",
  "sanitizer",
  "historyEvidence",
]);

/** The fixed endpoint label recorded in place of any URL. */
export const CPMM_HISTORY_ENDPOINT_LABEL = "SOLANA_RPC_URL (redacted)" as const;

/** Literal false in every outcome; nothing here certifies, qualifies or admits. */
export const CPMM_HISTORY_EVIDENCE_FALSE_FLAGS = Object.freeze({
  isCryptographicCompletenessEstablished: false,
  isProductionCompletenessEstablished: false,
  notificationCompletenessEstablished: false,
  quietWindowEstablished: false,
  qualificationEligible: false,
  replayableCaptureEstablished: false,
  admissionEligible: false,
} as const);

/** Fixed bounds established before any untrusted value is read or allocated from. */
export const CPMM_HISTORY_EVIDENCE_LIMITS = Object.freeze({
  /** The collector's instance ceiling: one bundle never holds more owned exchanges. */
  maxExchanges: CPMM_HISTORY_LIMITS.instanceMaxRequests,
  maxRequests: CPMM_HISTORY_LIMITS.instanceMaxRequests,
  /** Ledger entries in one snapshot (owned and unrelated). */
  maxLedgerEntries: 4096,
  maxManifestBytes: 256 * 1024,
  /** A sealed file is never larger than one sanitizer payload (its residue scan is whole-file). */
  maxFileBytes: EVIDENCE_SANITIZER_LIMITS.maxPayloadBytes,
  maxTotalBytes: 64 * 1024 * 1024,
  maxWalkEntries: 64,
  maxDocumentDepth: 40,
  maxInputNodes: 400_000,
  maxInputDepth: 32,
  maxStringChars: 256 * 1024,
  /** A retained body is never larger than the largest per-kind response cap. */
  maxBodyBytes: CPMM_HISTORY_LIMITS.pageMaxResponseBytes,
  maxWindows: 32,
});
const L = CPMM_HISTORY_EVIDENCE_LIMITS;

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}(?::[A-Za-z0-9_-]{1,64}){0,3}$/;
const LABEL = /^[A-Za-z0-9_.:-]{1,64}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const EXCHANGE_FILE = /^exchanges\/(\d{6})\.json$/;
const ERRNO = /^E[A-Z0-9]{1,30}$/;

const OMISSIONS: ReadonlySet<string> = new Set([
  "BYTE_ALLOWANCE",
  "OVERSIZE_NOT_HASHED",
  "NOT_BYTES",
]);
const WITHHELD_REASONS: ReadonlySet<string> = new Set([
  "CREDENTIAL_MATERIAL_DETECTED",
  "CREDENTIAL_SCAN_INCONCLUSIVE",
  "SCAN_BUDGET_EXHAUSTED",
  "OUTPUT_LIMIT_EXCEEDED",
]);
const JSON_INSPECTIONS: ReadonlySet<string> = new Set([
  "INSPECTED",
  "NOT_REQUESTED",
  "NOT_APPLICABLE_PARTIAL",
  "NOT_UTF8",
  "NOT_JSON",
  "SKIPPED_RAW_DETECTED",
]);

const REQUEST_KINDS = Object.keys(CPMM_HISTORY_PURPOSES) as CpmmHistoryRequestKind[];
const isRequestKind = (v: unknown): v is CpmmHistoryRequestKind =>
  typeof v === "string" && (REQUEST_KINDS as string[]).includes(v);
const DISPOSITIONS: readonly string[] = ["CLAIMED", "UNCLAIMED", "DECLINED", "PENDING"];
const ANCHOR_STATUSES: readonly string[] = ["NOT_APPLICABLE", "NOT_CONSUMED", "VALID", "INVALID"];
const BODY_STATES: readonly string[] = ["COMPLETE", "PARTIAL_OVERFLOW", "NOT_READ"];

const LEDGER_FIELDS = [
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
] as const;
/** The minimal non-payload fields kept for an unrelated ledger entry (§2). */
const UNRELATED_FIELDS = [
  "seq",
  "lane",
  "owner",
  "purpose",
  "dispatchedAtMs",
  "completedAtMs",
] as const;
const RESULT_KEYS = [
  "operation",
  "outcome",
  "failures",
  "exchanges",
  "unclaimedDispatches",
  "bootstrap",
  "evidence",
  "usable",
  "startedAtMs",
  "decidedAtMs",
  "inputs",
  "requests",
  "ledger",
  "sessionOpenAtDecision",
  "nonCertifications",
];
const INPUT_KEYS = [
  "binding",
  "acquisitionContextSlot",
  "anchor",
  "anchorStatus",
  "deadlineMs",
  "deadlineSupplied",
  "signalSupplied",
];
const REQUEST_KEYS = [
  "kind",
  "jsonRpcId",
  "createdAtMs",
  "timeoutMs",
  "maxResponseBytes",
  "dispatchedSeq",
  "disposition",
  "detail",
  "stickyRefusal",
];
const UNCLAIMED_KEYS = ["kind", "seq", "jsonRpcId", "dispatchedAtMs", "reason"];
const EXCHANGE_KEYS = [
  "kind",
  "entry",
  "requestBody",
  "bodyState",
  "body",
  "observedBodyBytes",
  "maxResponseBytes",
];
const BOOTSTRAP_ANALYSIS_KEYS = ["outcome", "detail", "anchor", "completedAtMs"];
const EVIDENCE_KEYS = [
  "outcome",
  "cutoffOutcome",
  "detail",
  "cutoff",
  "anchor",
  "records",
  "timeOrder",
  "nullTimeBetween",
  "exchangeSeqs",
  "requestCount",
  "pagesQueried",
  "usable",
  "providerAssumptions",
  "unresolvedUncertainties",
  "nonCertifications",
];
const BOOTSTRAP_CLAIM_KEYS = ["source", "signature", "slot", "blockTimeSec", "bootstrapSeq"];
const LEDGER_CLAIM_KEYS = ["source", "signature", "slot", "blockTimeSec", "ledgerSequence"];
const SESSION_LIMIT_KEYS = ["lifetimeMs", "maxHttpAttempts", "requestTimeoutMs", "solanaRpc"];
const LANE_LIMIT_KEYS = ["maxAttempts", "pacingMs", "maxResponseBytes"];
/** Owned refusal codes the collector may make sticky (CpmmWitnessedHistory OWNED_REFUSAL). */
const STICKY_REFUSALS: readonly string[] = [
  "CPMM_HISTORY_OPERATOR_CANCELLED",
  "CPMM_HISTORY_DEADLINE_EXPIRED",
];

const exchangePath = (seq: number): string => `exchanges/${String(seq).padStart(6, "0")}.json`;
const sha256 = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------------------------------------
// Safe input reading (ported; own data properties only; no getter, proxy trap or coercion)
// ---------------------------------------------------------------------------------------------

const isProxy = utilTypes.isProxy;
const isUint8Array = utilTypes.isUint8Array;
const getOwnDesc = Object.getOwnPropertyDescriptor;
const getProto = Object.getPrototypeOf;
const reflectOwnKeys = Reflect.ownKeys;
const reflectApply = Reflect.apply;
const typedArrayProto = getProto(Uint8Array.prototype) as object;
function typedArrayGetter(name: string): (this: unknown) => unknown {
  const d = getOwnDesc(typedArrayProto, name);
  if (!d || typeof d.get !== "function") throw new Error("[CPMM_HISTORY_EVIDENCE_INIT] intrinsics");
  return d.get as (this: unknown) => unknown;
}
const taByteLength = typedArrayGetter("byteLength");
const taByteOffset = typedArrayGetter("byteOffset");
const taBuffer = typedArrayGetter("buffer");

type SealStatus =
  | "SEAL_INPUT_INVALID"
  | "SEAL_REFUSED"
  | "OUTPUT_DIRECTORY_UNAVAILABLE"
  | "ARTIFACT_WRITE_FAILED";

/** A fixed-code sealing failure (never carries caller text or a raw exception). */
class SealFailure {
  constructor(
    public readonly status: SealStatus,
    public readonly code: string,
  ) {}
}
function invalid(code: string): never {
  throw new SealFailure("SEAL_INPUT_INVALID", code);
}
function refused(code: string): never {
  throw new SealFailure("SEAL_REFUSED", code);
}

function plainRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || isProxy(v) || Array.isArray(v)) return null;
  const proto = getProto(v) as unknown;
  return proto === Object.prototype || proto === null ? (v as Record<string, unknown>) : null;
}

/** An own data property of a plain record; an accessor is invalid input. */
function own(o: Record<string, unknown>, key: string, code: string): unknown {
  const d = getOwnDesc(o, key);
  if (d === undefined) return undefined;
  if (!("value" in d)) invalid(`${code}_ACCESSOR`);
  return d.value;
}

function exactRecord(
  v: unknown,
  keys: readonly string[],
  code: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  const o = plainRecord(v);
  if (o === null) invalid(`${code}_NOT_PLAIN_OBJECT`);
  const present = reflectOwnKeys(o);
  for (const k of present) {
    if (typeof k !== "string" || (!keys.includes(k) && !optional.includes(k))) {
      invalid(`${code}_UNEXPECTED_KEY`);
    }
  }
  for (const k of keys) if (!present.includes(k)) invalid(`${code}_MISSING_KEY`);
  const out: Record<string, unknown> = {};
  for (const k of [...keys, ...optional]) out[k] = own(o, k, code);
  return out;
}

/**
 * Plain JSON data only, copied: primitives, arrays and plain objects through own data
 * properties. Non-finite numbers, bigints and other values are refused (the collector's results
 * hold none); object properties holding `undefined` are omitted.
 */
function copyPlain(v: unknown, budget: { nodes: number }, depth: number): unknown {
  if (--budget.nodes < 0) invalid("INPUT_TOO_LARGE");
  if (depth > L.maxInputDepth) invalid("INPUT_TOO_DEEP");
  switch (typeof v) {
    case "string":
      if (v.length > L.maxStringChars) invalid("INPUT_STRING_TOO_LONG");
      return v;
    case "boolean":
      return v;
    case "number":
      if (!Number.isFinite(v)) invalid("INPUT_NUMBER_NOT_FINITE");
      return Object.is(v, -0) ? 0 : v;
    case "object": {
      if (v === null) return null;
      if (isProxy(v)) invalid("INPUT_PROXY");
      if (Array.isArray(v)) {
        const len = getOwnDesc(v, "length")!.value as number;
        const out: unknown[] = [];
        for (let i = 0; i < len; i++) {
          const d = getOwnDesc(v, String(i));
          if (d === undefined || !("value" in d) || d.value === undefined) {
            invalid("INPUT_ARRAY_ELEMENT_INVALID");
          }
          out.push(copyPlain(d.value, budget, depth + 1));
        }
        return out;
      }
      const o = plainRecord(v);
      if (o === null) invalid("INPUT_NOT_PLAIN_DATA");
      const out: Record<string, unknown> = {};
      for (const k of reflectOwnKeys(o)) {
        if (typeof k !== "string") invalid("INPUT_SYMBOL_KEY");
        const d = getOwnDesc(o, k)!;
        if (!("value" in d)) invalid("INPUT_ACCESSOR");
        if (!d.enumerable || d.value === undefined) continue;
        Object.defineProperty(out, k, {
          value: copyPlain(d.value, budget, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    default:
      return invalid("INPUT_UNSUPPORTED_VALUE");
  }
}

function copyBytes(v: unknown, maxBytes: number, code: string): Buffer {
  if (typeof v !== "object" || v === null || isProxy(v) || !isUint8Array(v)) invalid(code);
  const length = reflectApply(taByteLength, v, []) as number;
  if (length > maxBytes) invalid(`${code}_TOO_LARGE`);
  const buffer = reflectApply(taBuffer, v, []) as ArrayBufferLike;
  const offset = reflectApply(taByteOffset, v, []) as number;
  return Buffer.from(new Uint8Array(buffer, offset, length));
}

/** Strict, canonical base64 only. */
function strictBase64(s: unknown): Buffer | null {
  if (typeof s !== "string" || s.length % 4 !== 0 || !BASE64.test(s)) return null;
  const b = Buffer.from(s, "base64");
  return b.toString("base64") === s ? b : null;
}

const isValidUtf8 = (b: Buffer): boolean => {
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
    return true;
  } catch {
    return false;
  }
};
const isWellFormedText = (s: string): boolean => Buffer.from(s, "utf8").toString("utf8") === s;

// ---------------------------------------------------------------------------------------------
// Shared value rules (applied to copied inputs at sealing and to parsed files at verification)
// ---------------------------------------------------------------------------------------------

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const get = (v: unknown, ...keys: string[]): unknown => {
  let cur = v;
  for (const k of keys) {
    if (!isRec(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
};
const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isPositiveInt = (v: unknown): v is number => isInt(v) && v >= 1;
const intOrNull = (v: unknown): boolean => v === null || isInt(v);
const codeOrNull = (v: unknown): boolean => v === null || (typeof v === "string" && CODE.test(v));
const sameKeys = (o: unknown, keys: readonly string[]): boolean =>
  isRec(o) && Object.keys(o).sort().join(",") === [...keys].sort().join(",");
const safeName = (rel: string): string =>
  /^[A-Za-z0-9._/-]{1,128}$/.test(rel) && !rel.includes("..") ? rel : "<unsafe-name>";

/** Canonical JSON with sorted keys, for comparisons. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isRec(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
/** A JSON copy (what the sealed files hold): `undefined` properties disappear. */
const copyJson = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

function validBinding(v: unknown): boolean {
  return (
    sameKeys(v, ["poolAddress", "candidateMint"]) &&
    typeof get(v, "poolAddress") === "string" &&
    BASE58.test(get(v, "poolAddress") as string) &&
    typeof get(v, "candidateMint") === "string" &&
    BASE58.test(get(v, "candidateMint") as string)
  );
}

/** Shape only (the analyzer decides validity): the collector records only valid claims here. */
function validClaimShape(v: unknown): boolean {
  if (!isRec(v)) return false;
  const keys = v.source === "BOOTSTRAP_PAGE" ? BOOTSTRAP_CLAIM_KEYS : LEDGER_CLAIM_KEYS;
  if (v.source !== "BOOTSTRAP_PAGE" && v.source !== "LEDGER_RECORD") return false;
  return (
    sameKeys(v, keys) &&
    typeof v.signature === "string" &&
    v.signature.length <= 128 &&
    isInt(v.slot) &&
    intOrNull(v.blockTimeSec) &&
    isInt(v.source === "BOOTSTRAP_PAGE" ? v.bootstrapSeq : v.ledgerSequence)
  );
}

function validInputs(v: unknown, operation: unknown): boolean {
  if (!sameKeys(v, INPUT_KEYS)) return false;
  const i = v as Record<string, unknown>;
  if (
    !(i.binding === null || validBinding(i.binding)) ||
    !intOrNull(i.acquisitionContextSlot) ||
    !(i.anchor === null || validClaimShape(i.anchor)) ||
    typeof i.anchorStatus !== "string" ||
    !ANCHOR_STATUSES.includes(i.anchorStatus) ||
    !intOrNull(i.deadlineMs) ||
    typeof i.deadlineSupplied !== "boolean" ||
    typeof i.signalSupplied !== "boolean"
  ) {
    return false;
  }
  if (operation === "BOOTSTRAP") {
    return (
      i.anchorStatus === "NOT_APPLICABLE" && i.anchor === null && i.acquisitionContextSlot === null
    );
  }
  if (operation !== "ENUMERATION" || i.anchorStatus === "NOT_APPLICABLE") return false;
  return (i.anchor !== null) === (i.anchorStatus === "VALID");
}

function validLedgerEntry(v: unknown): v is PaperRequestLedgerEntry {
  if (!sameKeys(v, LEDGER_FIELDS)) return false;
  const e = v as Record<string, unknown>;
  return (
    isPositiveInt(e.seq) &&
    typeof e.lane === "string" &&
    LABEL.test(e.lane) &&
    typeof e.owner === "string" &&
    LABEL.test(e.owner) &&
    typeof e.purpose === "string" &&
    LABEL.test(e.purpose) &&
    typeof e.requestedIdentity === "string" &&
    e.requestedIdentity.length <= 128 &&
    (e.jsonRpcId === null ||
      isInt(e.jsonRpcId) ||
      (typeof e.jsonRpcId === "string" && e.jsonRpcId.length <= 64)) &&
    isInt(e.dispatchedAtMs) &&
    intOrNull(e.completedAtMs) &&
    intOrNull(e.httpStatus) &&
    typeof e.bodyComplete === "boolean" &&
    (e.error === null || (typeof e.error === "string" && e.error.length <= 256))
  );
}

function validUnrelated(v: unknown): boolean {
  if (!sameKeys(v, UNRELATED_FIELDS)) return false;
  const e = v as Record<string, unknown>;
  return (
    isPositiveInt(e.seq) &&
    typeof e.lane === "string" &&
    LABEL.test(e.lane) &&
    typeof e.owner === "string" &&
    LABEL.test(e.owner) &&
    typeof e.purpose === "string" &&
    LABEL.test(e.purpose) &&
    isInt(e.dispatchedAtMs) &&
    intOrNull(e.completedAtMs)
  );
}

function validRequest(v: unknown): boolean {
  if (!sameKeys(v, REQUEST_KEYS)) return false;
  const r = v as Record<string, unknown>;
  return (
    isRequestKind(r.kind) &&
    isInt(r.jsonRpcId) &&
    isInt(r.createdAtMs) &&
    isPositiveInt(r.timeoutMs) &&
    isPositiveInt(r.maxResponseBytes) &&
    (r.dispatchedSeq === null || isPositiveInt(r.dispatchedSeq)) &&
    typeof r.disposition === "string" &&
    DISPOSITIONS.includes(r.disposition) &&
    codeOrNull(r.detail) &&
    codeOrNull(r.stickyRefusal)
  );
}

function validUnclaimed(v: unknown): boolean {
  if (!sameKeys(v, UNCLAIMED_KEYS)) return false;
  const u = v as Record<string, unknown>;
  return (
    isRequestKind(u.kind) &&
    isPositiveInt(u.seq) &&
    isInt(u.jsonRpcId) &&
    isInt(u.dispatchedAtMs) &&
    typeof u.reason === "string" &&
    CODE.test(u.reason)
  );
}

const validFailures = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= 64 &&
  v.every((f) => typeof f === "string" && CODE.test(f)) &&
  new Set(v).size === v.length;

const validNonCertifications = (v: unknown): boolean => same(v, CPMM_HISTORY_NON_CERTIFICATIONS);

/** The recorded analysis: null, or a record with exactly the analyzer's keys. */
const validBootstrapAnalysis = (v: unknown): boolean =>
  v === null ||
  (sameKeys(v, BOOTSTRAP_ANALYSIS_KEYS) &&
    typeof get(v, "outcome") === "string" &&
    (get(v, "anchor") === null || validClaimShape(get(v, "anchor"))));
const validEvidence = (v: unknown): boolean =>
  v === null ||
  (sameKeys(v, EVIDENCE_KEYS) &&
    typeof get(v, "outcome") === "string" &&
    Array.isArray(get(v, "exchangeSeqs")) &&
    (get(v, "exchangeSeqs") as unknown[]).every(isPositiveInt) &&
    Array.isArray(get(v, "records")) &&
    isRec(get(v, "anchor")) &&
    validNonCertifications(get(v, "nonCertifications")));

function validSessionLimits(v: unknown): boolean {
  return (
    sameKeys(v, SESSION_LIMIT_KEYS) &&
    isPositiveInt(get(v, "lifetimeMs")) &&
    isPositiveInt(get(v, "maxHttpAttempts")) &&
    isPositiveInt(get(v, "requestTimeoutMs")) &&
    sameKeys(get(v, "solanaRpc"), LANE_LIMIT_KEYS) &&
    LANE_LIMIT_KEYS.every((k) => isInt(get(v, "solanaRpc", k)))
  );
}

const FIXED_LABELS = Object.freeze({
  owner: CPMM_HISTORY_OWNER,
  lane: CPMM_HISTORY_LANE,
  purposes: CPMM_HISTORY_PURPOSES,
  endpoint: CPMM_HISTORY_ENDPOINT_LABEL,
});

// ---------------------------------------------------------------------------------------------
// Sealing
// ---------------------------------------------------------------------------------------------

export interface CpmmHistorySessionLimitsInput {
  readonly lifetimeMs: number;
  readonly maxHttpAttempts: number;
  readonly requestTimeoutMs: number;
  readonly solanaRpc: {
    readonly maxAttempts: number;
    readonly pacingMs: number;
    readonly maxResponseBytes: number;
  };
}

export interface SealCpmmHistoryInput {
  /** Absolute; the bundle is `<projectRoot>/data/research/cpmm-history/<bundleId>`. */
  readonly projectRoot: string;
  readonly bundleId: string;
  /** The operation the result must be (a bootstrap result never seals as an enumeration). */
  readonly operation: "BOOTSTRAP" | "ENUMERATION";
  /** The collector's frozen result, consumed as returned. */
  readonly result: CpmmHistoryOperationResult;
  /** Absolute path of the sealed acquisition bundle (required). Only its digest is persisted. */
  readonly acquisitionDir: string;
  /**
   * Enumeration with a BOOTSTRAP_PAGE anchor only: the sealed bootstrap bundle and the bootstrap
   * result whose ledger snapshot supplies the bootstrap's own ledger entry.
   */
  readonly bootstrap?: {
    readonly dir: string;
    readonly result: CpmmHistoryOperationResult;
  };
  /** The session configuration the run used (recorded as supplied configuration). */
  readonly sessionLimits: CpmmHistorySessionLimitsInput;
  readonly componentVersions: Readonly<Record<string, string>>;
  /** What the caller read from the session after the decision; never replaces the collector's sample. */
  readonly stopReasonAfterDecision: string | null;
  /** Endpoint URLs and extra secrets for redaction; never persisted. */
  readonly credentials: {
    readonly urls: readonly string[];
    readonly additional: readonly string[];
  };
  /** Tests only: replaces the exclusive file write (same arguments as `writeFileSync`). */
  readonly writeEvidenceFile?: (
    absolutePath: string,
    content: string,
    options: { readonly encoding: "utf8"; readonly flag: "wx" },
  ) => void;
}

export interface CpmmHistoryManifestEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface CpmmHistoryPayloadSummary {
  readonly stored: number;
  readonly redacted: number;
  readonly withheld: number;
  readonly omitted: number;
}

export type SealCpmmHistoryResult =
  | {
      readonly ok: true;
      readonly status: "SEALED";
      readonly outDir: string;
      readonly manifestSha256: string;
      readonly files: readonly CpmmHistoryManifestEntry[];
      readonly payloads: CpmmHistoryPayloadSummary;
      readonly reanalysis: "NOT_EVALUATED_AT_SEALING";
    }
  | {
      readonly ok: false;
      readonly status: SealStatus;
      /** A fixed code; never caller text or a raw exception. */
      readonly code: string;
      readonly outDir: string | null;
      readonly failedFile: string | null;
      /** Relative paths of files created before the failure (no manifest among them). */
      readonly filesWritten: readonly string[];
      readonly directoriesCreated: readonly string[];
    };

/** The sealed form of one payload (the observation sealer's shape, unchanged). */
interface SealedPayload {
  originalBytes: number | null;
  originalSha256: string | null;
  storedEncoding: "utf8" | "base64" | null;
  stored: string | null;
  storedBytes: number | null;
  storedSha256: string | null;
  payloadRedacted: boolean;
  redactions: number;
  partialFragmentRedacted: boolean;
  jsonInspection: string | null;
  payloadOmitted: string | null;
  withheldReason: string | null;
}

const SEALED_PAYLOAD_KEYS = [
  "originalBytes",
  "originalSha256",
  "storedEncoding",
  "stored",
  "storedBytes",
  "storedSha256",
  "payloadRedacted",
  "redactions",
  "partialFragmentRedacted",
  "jsonInspection",
  "payloadOmitted",
  "withheldReason",
];

interface PayloadSealer {
  sealBytes(bytes: Buffer, scope: EvidenceSanitizeScope): SealedPayload;
  readonly summary: { stored: number; redacted: number; withheld: number; omitted: number };
}

function sanitizeOrRefuse(
  bytes: Buffer,
  secrets: readonly string[],
  scope: EvidenceSanitizeScope,
): ReturnType<typeof sanitizeEvidenceBytes> {
  try {
    return sanitizeEvidenceBytes(bytes, secrets, scope);
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    const code = /^\[SEAL_REFUSED\] ([A-Z_]{1,64})$/.exec(m);
    if (code) refused(code[1]!);
    return invalid("SANITIZER_INPUT_REFUSED");
  }
}

function payloadSealer(secrets: readonly string[]): PayloadSealer {
  const summary = { stored: 0, redacted: 0, withheld: 0, omitted: 0 };
  const sealBytes = (bytes: Buffer, scope: EvidenceSanitizeScope): SealedPayload => {
    const r = sanitizeOrRefuse(bytes, secrets, scope);
    if (r.status === "WITHHELD") {
      summary.withheld++;
      return {
        originalBytes: r.originalBytes,
        originalSha256: r.originalSha256,
        storedEncoding: null,
        stored: null,
        storedBytes: null,
        storedSha256: null,
        payloadRedacted: false,
        redactions: 0,
        partialFragmentRedacted: false,
        jsonInspection: r.jsonInspection,
        payloadOmitted: null,
        withheldReason: r.reason,
      };
    }
    summary.stored++;
    if (r.redacted) summary.redacted++;
    return {
      originalBytes: r.originalBytes,
      originalSha256: r.originalSha256,
      storedEncoding: r.encoding,
      stored: r.stored,
      storedBytes: r.storedBytes,
      storedSha256: r.storedSha256,
      payloadRedacted: r.redacted,
      redactions: r.redactions,
      partialFragmentRedacted: r.partialFragmentRedacted,
      jsonInspection: r.jsonInspection,
      payloadOmitted: null,
      withheldReason: null,
    };
  };
  return { sealBytes, summary };
}

const TEXT_SCOPE: EvidenceSanitizeScope = Object.freeze({ partial: false, parseJson: true });
const PARTIAL_SCOPE: EvidenceSanitizeScope = Object.freeze({ partial: true, parseJson: true });

function readComponentVersions(v: unknown): Record<string, string> {
  const o = exactRecord(v, CPMM_HISTORY_COMPONENT_VERSION_KEYS, "COMPONENT_VERSIONS");
  const out: Record<string, string> = {};
  for (const k of CPMM_HISTORY_COMPONENT_VERSION_KEYS) {
    if (typeof o[k] !== "string" || !COMMIT.test(o[k] as string)) {
      invalid("COMPONENT_VERSIONS_INVALID");
    }
    out[k] = o[k] as string;
  }
  return out;
}

function readSecrets(v: unknown): readonly string[] {
  const c = exactRecord(v, ["urls", "additional"], "CREDENTIALS");
  let secrets: readonly string[];
  try {
    secrets = deriveEvidenceSecrets(c.urls as string[], c.additional as string[]);
  } catch {
    return invalid("CREDENTIALS_INVALID");
  }
  if (secrets.length === 0) invalid("CREDENTIALS_EMPTY");
  return secrets;
}

interface RenderedFile {
  readonly path: string;
  readonly content: string;
}

/** Whole-file residue scan with the accepted sanitizer: anything detectable refuses the seal. */
function scanRendered(file: RenderedFile, secrets: readonly string[]): void {
  const bytes = Buffer.from(file.content, "utf8");
  if (bytes.length > L.maxFileBytes) refused(`RENDERED_FILE_TOO_LARGE:${file.path}`);
  for (const s of secrets) {
    if (file.content.includes(s)) refused(`RESIDUAL_CREDENTIAL:${file.path}`);
  }
  let r: ReturnType<typeof sanitizeEvidenceBytes>;
  try {
    r = sanitizeEvidenceBytes(bytes, secrets, TEXT_SCOPE);
  } catch {
    return refused(`RESIDUAL_CREDENTIAL:${file.path}`);
  }
  if (r.status === "WITHHELD") {
    refused(
      r.reason === "CREDENTIAL_MATERIAL_DETECTED"
        ? `RESIDUAL_CREDENTIAL:${file.path}`
        : `RESIDUE_SCAN_INCONCLUSIVE:${file.path}`,
    );
  }
  if (r.redacted) refused(`RESIDUAL_CREDENTIAL:${file.path}`);
}

const render = (rel: string, value: unknown): RenderedFile => ({
  path: rel,
  content: `${JSON.stringify(value, null, 2)}\n`,
});

/** One owned exchange copied from the result (the body is a private copy). */
interface CopiedExchange {
  readonly kind: CpmmHistoryRequestKind;
  readonly entry: PaperRequestLedgerEntry;
  readonly requestBody: string;
  readonly bodyState: "COMPLETE" | "PARTIAL_OVERFLOW" | "NOT_READ";
  readonly body: Buffer | null;
  readonly observedBodyBytes: number | null;
  readonly maxResponseBytes: number;
}

/** The collector result as consumed: every field copied as returned, nothing filled in. */
interface CopiedResult {
  readonly operation: "BOOTSTRAP" | "ENUMERATION";
  readonly outcome: string;
  readonly failures: string[];
  readonly usable: boolean;
  readonly startedAtMs: number | null;
  readonly decidedAtMs: number | null;
  readonly sessionOpenAtDecision: boolean | null;
  readonly inputs: Record<string, unknown>;
  readonly requests: Record<string, unknown>[];
  readonly unclaimedDispatches: Record<string, unknown>[];
  readonly ledger: { startLength: number; endLength: number; entries: PaperRequestLedgerEntry[] };
  readonly bootstrap: unknown;
  readonly evidence: unknown;
  readonly exchanges: CopiedExchange[];
}

function readExchange(v: unknown): CopiedExchange {
  const x = exactRecord(v, EXCHANGE_KEYS, "RESULT_EXCHANGE");
  const entry = copyPlain(x.entry, { nodes: 64 }, 0);
  if (!isRequestKind(x.kind) || !validLedgerEntry(entry)) invalid("RESULT_EXCHANGE_INVALID");
  if (typeof x.requestBody !== "string" || x.requestBody.length > L.maxStringChars) {
    invalid("RESULT_EXCHANGE_INVALID");
  }
  if (typeof x.bodyState !== "string" || !BODY_STATES.includes(x.bodyState)) {
    invalid("RESULT_EXCHANGE_INVALID");
  }
  const body = x.body === null ? null : copyBytes(x.body, L.maxBodyBytes, "RESULT_EXCHANGE_BODY");
  if ((body === null) !== (x.bodyState === "NOT_READ")) invalid("RESULT_EXCHANGE_INVALID");
  if (!intOrNull(x.observedBodyBytes) || !isPositiveInt(x.maxResponseBytes)) {
    invalid("RESULT_EXCHANGE_INVALID");
  }
  return {
    kind: x.kind,
    entry,
    requestBody: x.requestBody,
    bodyState: x.bodyState as CopiedExchange["bodyState"],
    body,
    observedBodyBytes: x.observedBodyBytes as number | null,
    maxResponseBytes: x.maxResponseBytes as number,
  };
}

/**
 * The collector's frozen result, copied through own data properties. A usage refusal (no inputs,
 * no ledger) sent nothing and is never sealed.
 */
function readResult(v: unknown, operation: string, code: string): CopiedResult {
  const r = exactRecord(v, RESULT_KEYS, code);
  if (r.inputs === null || r.ledger === null) refused("USAGE_REFUSAL");
  const frozen = (o: unknown): boolean =>
    typeof o === "object" && o !== null && !isProxy(o) && Object.isFrozen(o);
  if (!frozen(v) || !frozen(r.inputs) || !frozen(r.ledger) || !frozen(r.requests)) {
    invalid(`${code}_NOT_FROZEN`);
  }
  if (r.operation !== operation) invalid(`${code}_OPERATION_MISMATCH`);
  const budget = { nodes: L.maxInputNodes };
  const inputs = copyPlain(r.inputs, budget, 0);
  if (!validInputs(inputs, operation)) invalid(`${code}_INPUTS_INVALID`);
  const ledger = exactRecord(r.ledger, ["startLength", "endLength", "entries"], `${code}_LEDGER`);
  if (!Array.isArray(ledger.entries) || ledger.entries.length > L.maxLedgerEntries) {
    invalid(`${code}_LEDGER_INVALID`);
  }
  const entries = copyPlain(ledger.entries, budget, 0) as unknown[];
  if (!isInt(ledger.startLength) || !isInt(ledger.endLength) || !entries.every(validLedgerEntry)) {
    invalid(`${code}_LEDGER_INVALID`);
  }
  const requests = copyPlain(r.requests, budget, 0);
  const unclaimed = copyPlain(r.unclaimedDispatches, budget, 0);
  if (
    !Array.isArray(requests) ||
    requests.length > L.maxRequests ||
    !requests.every(validRequest) ||
    !Array.isArray(unclaimed) ||
    unclaimed.length > L.maxRequests ||
    !unclaimed.every(validUnclaimed)
  ) {
    invalid(`${code}_REQUESTS_INVALID`);
  }
  const failures = copyPlain(r.failures, budget, 0);
  if (
    !validFailures(failures) ||
    typeof r.outcome !== "string" ||
    !CODE.test(r.outcome) ||
    typeof r.usable !== "boolean" ||
    !intOrNull(r.startedAtMs) ||
    !intOrNull(r.decidedAtMs) ||
    !(r.sessionOpenAtDecision === null || typeof r.sessionOpenAtDecision === "boolean") ||
    !validNonCertifications(copyPlain(r.nonCertifications, budget, 0))
  ) {
    invalid(`${code}_FIELDS_INVALID`);
  }
  const bootstrap = copyPlain(r.bootstrap, budget, 0);
  const evidence = copyPlain(r.evidence, budget, 0);
  if (
    !validBootstrapAnalysis(bootstrap) ||
    !validEvidence(evidence) ||
    (operation === "BOOTSTRAP" ? evidence !== null : bootstrap !== null)
  ) {
    invalid(`${code}_ANALYSIS_INVALID`);
  }
  if (!Array.isArray(r.exchanges) || r.exchanges.length > L.maxExchanges) {
    invalid(`${code}_EXCHANGES_INVALID`);
  }
  const exchanges = (r.exchanges as unknown[]).map(readExchange);
  return {
    operation: operation as CopiedResult["operation"],
    outcome: r.outcome as string,
    failures,
    usable: r.usable as boolean,
    startedAtMs: r.startedAtMs as number | null,
    decidedAtMs: r.decidedAtMs as number | null,
    sessionOpenAtDecision: r.sessionOpenAtDecision as boolean | null,
    inputs: inputs as Record<string, unknown>,
    requests: requests as Record<string, unknown>[],
    unclaimedDispatches: unclaimed as Record<string, unknown>[],
    ledger: {
      startLength: ledger.startLength as number,
      endLength: ledger.endLength as number,
      entries: entries as PaperRequestLedgerEntry[],
    },
    bootstrap,
    evidence,
    exchanges,
  };
}

/** §3: the snapshot bounds and every claimed exchange's ledger entry, checked before sealing. */
function checkClaimedAgainstSnapshot(r: CopiedResult): void {
  if (r.ledger.endLength !== r.ledger.startLength + r.ledger.entries.length) {
    refused("LEDGER_BOUNDS_INCONSISTENT");
  }
  let previous = 0;
  for (const x of r.exchanges) {
    const seq = x.entry.seq;
    if (seq <= previous || seq > 999_999) refused("EXCHANGE_SEQUENCE_INVALID");
    previous = seq;
    const matches = r.ledger.entries.filter((e) => e.seq === seq);
    if (matches.length !== 1 || LEDGER_FIELDS.some((k) => matches[0]![k] !== x.entry[k])) {
      refused(`LEDGER_EXCHANGE_MISMATCH:${seq}`);
    }
    const claimed = r.requests.filter(
      (q) => q.disposition === "CLAIMED" && q.dispatchedSeq === seq,
    );
    if (claimed.length !== 1 || claimed[0]!.kind !== x.kind) {
      refused(`REQUEST_RECORD_MISMATCH:${seq}`);
    }
  }
  if (r.requests.filter((q) => q.disposition === "CLAIMED").length !== r.exchanges.length) {
    refused("REQUEST_RECORD_MISMATCH");
  }
}

/** The acquisition-derived facts: the verified target and context slot, by manifest digest. */
interface AcquisitionFacts {
  readonly manifestSha256: string;
  readonly binding: { poolAddress: string; candidateMint: string };
  readonly contextSlot: number;
}

type AcquisitionRead =
  | { readonly facts: AcquisitionFacts }
  | {
      readonly status: "MISSING_DEPENDENCY" | "DEPENDENCY_INVALID";
      readonly code: string;
      readonly manifestSha256: string | null;
    };

/** Reads the acquisition dependency once; never resolves a path from anywhere but the argument. */
function readAcquisition(directory: unknown): AcquisitionRead {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) {
    return {
      status: "MISSING_DEPENDENCY",
      code: "ACQUISITION_DIRECTORY_NOT_SUPPLIED",
      manifestSha256: null,
    };
  }
  let read: ReturnType<typeof verifyCpmmPoolAcquisitionForBinding>;
  try {
    read = verifyCpmmPoolAcquisitionForBinding(directory);
  } catch {
    return { status: "MISSING_DEPENDENCY", code: "ACQUISITION_UNREADABLE", manifestSha256: null };
  }
  const manifestSha256 = typeof read.manifestSha256 === "string" ? read.manifestSha256 : null;
  const v = read.verification;
  if (manifestSha256 === null) {
    return {
      status: "MISSING_DEPENDENCY",
      code: "ACQUISITION_MANIFEST_UNAVAILABLE",
      manifestSha256,
    };
  }
  if (v.integrity !== "VERIFIED") {
    return {
      status: "DEPENDENCY_INVALID",
      code: `ACQUISITION_INTEGRITY:${v.integrityCode ?? "FAILED"}`,
      manifestSha256,
    };
  }
  if (v.computed !== "ACQUIRED_REPRODUCED" || read.context === null) {
    return { status: "DEPENDENCY_INVALID", code: `ACQUISITION_${v.computed}`, manifestSha256 };
  }
  const slots = new Set(read.context.accounts.map((a) => a.slot));
  const [slot] = [...slots];
  const target = read.context.target;
  if (slots.size !== 1 || !isInt(slot) || !validBinding(copyJson(target))) {
    return { status: "DEPENDENCY_INVALID", code: "ACQUISITION_CONTEXT_INVALID", manifestSha256 };
  }
  return {
    facts: {
      manifestSha256,
      binding: { poolAddress: target.poolAddress, candidateMint: target.candidateMint },
      contextSlot: slot,
    },
  };
}

/** The bootstrap dependency applies only to an enumeration whose consumed claim is a bootstrap's. */
const bootstrapApplies = (operation: unknown, inputs: unknown): boolean =>
  operation === "ENUMERATION" && get(inputs, "anchor", "source") === "BOOTSTRAP_PAGE";

/** Validates inputs (including the dependencies) and renders every file before any write. */
function prepare(input: unknown): {
  outDir: string;
  files: RenderedFile[];
  manifest: RenderedFile;
  entries: CpmmHistoryManifestEntry[];
  payloads: CpmmHistoryPayloadSummary;
  writer: NonNullable<SealCpmmHistoryInput["writeEvidenceFile"]>;
} {
  const i = exactRecord(
    input,
    [
      "projectRoot",
      "bundleId",
      "operation",
      "result",
      "acquisitionDir",
      "sessionLimits",
      "componentVersions",
      "stopReasonAfterDecision",
      "credentials",
    ],
    "INPUT",
    ["bootstrap", "writeEvidenceFile"],
  );
  if (typeof i.projectRoot !== "string" || !path.isAbsolute(i.projectRoot)) {
    invalid("PROJECT_ROOT_INVALID");
  }
  if (typeof i.bundleId !== "string" || !BUNDLE_ID.test(i.bundleId) || /^\.+$/.test(i.bundleId)) {
    invalid("BUNDLE_ID_INVALID");
  }
  if (i.operation !== "BOOTSTRAP" && i.operation !== "ENUMERATION") invalid("OPERATION_INVALID");
  const writer =
    i.writeEvidenceFile === undefined
      ? (writeFileSync as NonNullable<SealCpmmHistoryInput["writeEvidenceFile"]>)
      : typeof i.writeEvidenceFile === "function"
        ? (i.writeEvidenceFile as NonNullable<SealCpmmHistoryInput["writeEvidenceFile"]>)
        : invalid("WRITER_INVALID");
  const secrets = readSecrets(i.credentials);
  const versions = readComponentVersions(i.componentVersions);
  const sessionLimits = copyPlain(i.sessionLimits, { nodes: 32 }, 0);
  if (!validSessionLimits(sessionLimits)) invalid("SESSION_LIMITS_INVALID");
  if (!codeOrNull(i.stopReasonAfterDecision)) invalid("STOP_REASON_INVALID");
  if (typeof i.acquisitionDir !== "string" || !path.isAbsolute(i.acquisitionDir)) {
    invalid("ACQUISITION_DIRECTORY_INVALID");
  }

  // 1. The collector's result, consumed as returned.
  const result = readResult(i.result, i.operation, "RESULT");
  checkClaimedAgainstSnapshot(result);

  // 2. The acquisition dependency first: its derived facts are kept apart from the inputs.
  const acquisition = readAcquisition(i.acquisitionDir);
  if (!("facts" in acquisition)) refused(`ACQUISITION_BINDING:${acquisition.code}`);
  const facts = acquisition.facts;
  const inputBinding = result.inputs.binding;
  if (inputBinding !== null && !same(inputBinding, facts.binding)) {
    refused("ACQUISITION_BINDING:INPUT_BINDING_MISMATCH");
  }
  const inputSlot = result.inputs.acquisitionContextSlot;
  if (i.operation === "ENUMERATION" && inputSlot !== null && inputSlot !== facts.contextSlot) {
    refused("ACQUISITION_BINDING:INPUT_ACQUISITION_SLOT_MISMATCH");
  }

  // 3. The bootstrap dependency, only for an enumeration that consumed a bootstrap's claim.
  let bootstrapManifestSha256: string | null = null;
  let bootstrapEntry: PaperRequestLedgerEntry | null = null;
  const applies = bootstrapApplies(i.operation, result.inputs);
  if (applies !== (i.bootstrap !== undefined)) {
    invalid(applies ? "BOOTSTRAP_DEPENDENCY_REQUIRED" : "BOOTSTRAP_DEPENDENCY_NOT_APPLICABLE");
  }
  if (applies) {
    const b = exactRecord(i.bootstrap, ["dir", "result"], "BOOTSTRAP");
    if (typeof b.dir !== "string" || !path.isAbsolute(b.dir))
      invalid("BOOTSTRAP_DIRECTORY_INVALID");
    const bootstrapResult = readResult(b.result, "BOOTSTRAP", "BOOTSTRAP_RESULT");
    const seq = get(result.inputs, "anchor", "bootstrapSeq");
    const ownEntries = bootstrapResult.ledger.entries.filter((e) => e.seq === seq);
    if (ownEntries.length !== 1) refused("BOOTSTRAP_BINDING:ENTRY_NOT_IN_BOOTSTRAP_RESULT");
    bootstrapEntry = { ...ownEntries[0]! };
    const dependency = inspect(b.dir, { acquisitionDir: i.acquisitionDir });
    if (!dependency.result.integrity.ok || dependency.docs === null) {
      refused("BOOTSTRAP_BINDING:INTEGRITY");
    }
    if (dependency.result.operation !== "BOOTSTRAP") refused("BOOTSTRAP_BINDING:NOT_A_BOOTSTRAP");
    const acq = dependency.result.dependencies?.acquisition;
    if (acq?.status !== "BOUND" || acq.manifestSha256 !== facts.manifestSha256) {
      refused("BOOTSTRAP_BINDING:ACQUISITION");
    }
    const recorded = ownedEntry(dependency.docs, seq);
    if (recorded === null || !same(recorded, bootstrapEntry)) {
      refused("BOOTSTRAP_BINDING:LEDGER_ENTRY");
    }
    bootstrapManifestSha256 = dependency.result.manifestSha256;
  }

  // 4. Payloads, sanitized once; exchanges by session sequence.
  const sealer = payloadSealer(secrets);
  const exchangeFiles = result.exchanges.map((x) =>
    render(exchangePath(x.entry.seq), {
      kind: EXCHANGE_FILE_KIND,
      version: FILE_VERSION,
      seq: x.entry.seq,
      requestKind: x.kind,
      entry: x.entry,
      requestBody: sealer.sealBytes(Buffer.from(x.requestBody, "utf8"), TEXT_SCOPE),
      bodyState: x.bodyState,
      body:
        x.body === null
          ? null
          : sealer.sealBytes(
              x.body,
              x.bodyState === "PARTIAL_OVERFLOW" ? PARTIAL_SCOPE : TEXT_SCOPE,
            ),
      observedBodyBytes: x.observedBodyBytes,
      maxResponseBytes: x.maxResponseBytes,
    }),
  );

  // 5. The ledger, derived only from the result's snapshot.
  const ownedSeqs = new Set(result.requests.map((q) => q.dispatchedSeq).filter(isPositiveInt));
  const owned = result.ledger.entries.filter((e) => ownedSeqs.has(e.seq));
  const unrelated = result.ledger.entries
    .filter((e) => !ownedSeqs.has(e.seq))
    .map((e) => Object.fromEntries(UNRELATED_FIELDS.map((k) => [k, e[k]])));
  const dependencies = {
    acquisitionManifestSha256: facts.manifestSha256,
    bootstrapManifestSha256,
  };

  const files: RenderedFile[] = [
    render(CPMM_HISTORY_EVIDENCE_FILES.plan, {
      kind: FILE_KINDS[CPMM_HISTORY_EVIDENCE_FILES.plan],
      version: FILE_VERSION,
      bundleId: i.bundleId,
      operation: i.operation,
      acquisitionDerived: { binding: facts.binding, contextSlot: facts.contextSlot },
      inputs: result.inputs,
      limits: CPMM_HISTORY_LIMITS,
      sessionLimits,
      labels: FIXED_LABELS,
      componentVersions: versions,
      dependencies,
    }),
    render(CPMM_HISTORY_EVIDENCE_FILES.operation, {
      kind: FILE_KINDS[CPMM_HISTORY_EVIDENCE_FILES.operation],
      version: FILE_VERSION,
      operation: i.operation,
      outcome: result.outcome,
      failures: result.failures,
      usable: result.usable,
      startedAtMs: result.startedAtMs,
      decidedAtMs: result.decidedAtMs,
      sessionOpenAtDecision: result.sessionOpenAtDecision,
      callerObservations: { stopReasonAfterDecision: i.stopReasonAfterDecision },
      bootstrap: result.bootstrap,
      evidence: result.evidence,
      nonCertifications: CPMM_HISTORY_NON_CERTIFICATIONS,
    }),
    render(CPMM_HISTORY_EVIDENCE_FILES.requests, {
      kind: FILE_KINDS[CPMM_HISTORY_EVIDENCE_FILES.requests],
      version: FILE_VERSION,
      requests: result.requests,
      claimed: result.exchanges.map((x) => ({ seq: x.entry.seq, path: exchangePath(x.entry.seq) })),
      unclaimedDispatches: result.unclaimedDispatches,
    }),
    render(CPMM_HISTORY_EVIDENCE_FILES.sessionLedger, {
      kind: FILE_KINDS[CPMM_HISTORY_EVIDENCE_FILES.sessionLedger],
      version: FILE_VERSION,
      startLength: result.ledger.startLength,
      endLength: result.ledger.endLength,
      owned,
      unrelated,
      countsByLaneOwnerPurpose: countsOf(result.ledger.entries),
      bootstrapEntry,
    }),
    ...exchangeFiles,
  ];
  for (const f of files) scanRendered(f, secrets);
  const digest = (f: RenderedFile): CpmmHistoryManifestEntry => ({
    path: f.path,
    bytes: Buffer.byteLength(f.content, "utf8"),
    sha256: sha256(f.content),
  });
  const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
  const report = render(CPMM_HISTORY_EVIDENCE_FILES.report, {
    kind: FILE_KINDS[CPMM_HISTORY_EVIDENCE_FILES.report],
    version: FILE_VERSION,
    bundleId: i.bundleId,
    operation: i.operation,
    files: files.map(digest).sort(byPath),
    payloads: { ...sealer.summary },
    credentialsRecorded: false,
    endpointUrlsRecorded: false,
    nonCertifications: CPMM_HISTORY_EVIDENCE_FALSE_FLAGS,
    reanalysis: { status: "NOT_EVALUATED_AT_SEALING" },
  });
  scanRendered(report, secrets);
  files.push(report);
  const entries = files.map(digest).sort(byPath);
  const manifest = render(CPMM_HISTORY_EVIDENCE_FILES.manifest, {
    kind: CPMM_HISTORY_MANIFEST_KIND,
    version: FILE_VERSION,
    bundleId: i.bundleId,
    operation: i.operation,
    evidenceSchemaVersion: CPMM_HISTORY_EVIDENCE_SCHEMA_VERSION,
    componentVersions: versions,
    dependencies,
    files: entries,
  });
  scanRendered(manifest, secrets);
  return {
    outDir: path.join(i.projectRoot, ...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, i.bundleId),
    files,
    manifest,
    entries,
    payloads: { ...sealer.summary },
    writer,
  };
}

const countsOf = (entries: readonly object[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const e of entries as readonly Record<string, unknown>[]) {
    const key = `${String(e.lane)}|${String(e.owner)}|${String(e.purpose)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

/**
 * Seals one decided history operation. Every refusal happens before the bundle directory exists;
 * a write failure afterwards leaves no manifest, reports the files already created, and is never
 * retried.
 */
export function sealCpmmHistoryEvidence(input: SealCpmmHistoryInput): SealCpmmHistoryResult {
  const failure = (
    status: SealStatus,
    code: string,
    extra: {
      outDir?: string | null;
      failedFile?: string | null;
      filesWritten?: string[];
      directoriesCreated?: string[];
    } = {},
  ): SealCpmmHistoryResult =>
    Object.freeze({
      ok: false as const,
      status,
      code,
      outDir: extra.outDir ?? null,
      failedFile: extra.failedFile ?? null,
      filesWritten: Object.freeze([...(extra.filesWritten ?? [])]),
      directoriesCreated: Object.freeze([...(extra.directoriesCreated ?? [])]),
    });
  const errno = (e: unknown): string => {
    const c =
      e !== null && typeof e === "object" && !isProxy(e) ? getOwnDesc(e, "code") : undefined;
    const v = c !== undefined && "value" in c ? (c.value as unknown) : undefined;
    return typeof v === "string" && ERRNO.test(v) ? v : "UNKNOWN";
  };

  // 1. Validate, sanitize, render and scan everything before any write.
  let prepared: ReturnType<typeof prepare>;
  try {
    prepared = prepare(input);
  } catch (e) {
    if (e instanceof SealFailure) return failure(e.status, e.code);
    return failure("SEAL_INPUT_INVALID", "INPUT_UNREADABLE");
  }
  const { outDir, files, manifest, entries, payloads, writer } = prepared;

  // 2. A new directory only: an existing one is refused, never reused.
  try {
    mkdirSync(path.dirname(outDir), { recursive: true });
    mkdirSync(outDir);
  } catch (e) {
    const code = errno(e);
    return failure(
      "OUTPUT_DIRECTORY_UNAVAILABLE",
      code === "EEXIST" ? "OUTPUT_DIRECTORY_EXISTS" : `OUTPUT_DIRECTORY_FAILED:${code}`,
      { outDir },
    );
  }

  // 3. Exclusive writes, the manifest last; the first failure stops everything (no retry).
  const filesWritten: string[] = [];
  const directoriesCreated: string[] = [];
  for (const f of [...files, manifest]) {
    try {
      const dir = path.posix.dirname(f.path);
      if (dir !== "." && !directoriesCreated.includes(dir)) {
        mkdirSync(path.join(outDir, ...dir.split("/")));
        directoriesCreated.push(dir);
      }
      writer(path.join(outDir, ...f.path.split("/")), f.content, { encoding: "utf8", flag: "wx" });
    } catch (e) {
      return failure("ARTIFACT_WRITE_FAILED", `ARTIFACT_WRITE_FAILED:${errno(e)}`, {
        outDir,
        failedFile: f.path,
        filesWritten,
        directoriesCreated,
      });
    }
    filesWritten.push(f.path);
  }
  return Object.freeze({
    ok: true as const,
    status: "SEALED" as const,
    outDir,
    manifestSha256: sha256(manifest.content),
    files: Object.freeze(entries.map((e) => Object.freeze({ ...e }))),
    payloads: Object.freeze({ ...payloads }),
    reanalysis: "NOT_EVALUATED_AT_SEALING" as const,
  });
}

// ---------------------------------------------------------------------------------------------
// Verification: results
// ---------------------------------------------------------------------------------------------

export type CpmmHistoryDependencyStatus =
  | "BOUND"
  | "MISSING_DEPENDENCY"
  | "DIGEST_MISMATCH"
  | "DEPENDENCY_INVALID"
  /** The dependency verified, but the bundle contradicts it (binding, slot, claim or entry). */
  | "BINDING_MISMATCH"
  | "NOT_APPLICABLE"
  | "NOT_EVALUATED";

/** How a recorded collector input compares with the acquisition-derived fact. */
export type CpmmHistoryInputConsistency =
  | "MATCHES"
  | "MISMATCH"
  /** The collector recorded no value (not established, refused or invalid): nothing to compare. */
  | "INPUT_UNAVAILABLE"
  | "NOT_APPLICABLE"
  | "NOT_EVALUATED";

export interface CpmmHistoryAcquisitionDependency {
  readonly status: CpmmHistoryDependencyStatus;
  readonly findings: readonly string[];
  /** Of the manifest bytes read from the supplied directory (null when none was read). */
  readonly manifestSha256: string | null;
  /** Recomputed from the supplied acquisition bundle; never taken from the history bundle. */
  readonly derived: {
    readonly binding: { readonly poolAddress: string; readonly candidateMint: string };
    readonly contextSlot: number;
  } | null;
  readonly inputConsistency: {
    readonly binding: CpmmHistoryInputConsistency;
    /** Enumeration only; a bootstrap consumed no slot. */
    readonly acquisitionContextSlot: CpmmHistoryInputConsistency;
  };
}

export interface CpmmHistoryBootstrapDependency {
  readonly status: CpmmHistoryDependencyStatus;
  readonly findings: readonly string[];
  readonly manifestSha256: string | null;
}

export type CpmmHistoryReanalysisStatus =
  | "REPRODUCED"
  | "MISMATCH"
  | "MISSING_EVIDENCE"
  | "LIMITED_BY_REDACTION"
  | "NO_RECORDED_ANALYSIS"
  | "NOT_EVALUATED";

export interface CpmmHistoryWindowEvaluation {
  readonly windowStartMs: unknown;
  readonly windowEndMs: unknown;
  readonly result: CpmmHistoryWindowResult;
}

export interface CpmmHistoryEvidenceVerification {
  /** Of the exact manifest bytes read (null when none were read). */
  readonly manifestSha256: string | null;
  readonly operation: "BOOTSTRAP" | "ENUMERATION" | null;
  readonly integrity: { readonly ok: boolean; readonly problems: readonly string[] };
  readonly dependencies: {
    readonly acquisition: CpmmHistoryAcquisitionDependency;
    readonly bootstrap: CpmmHistoryBootstrapDependency;
  } | null;
  readonly reanalysis: {
    readonly status: CpmmHistoryReanalysisStatus;
    readonly findings: readonly string[];
    /** Information only: the analyzer's next step after the retained exchanges. */
    readonly replayedStep: string | null;
  };
  readonly usability: { readonly usable: boolean; readonly reasons: readonly string[] };
  /** Bootstrap bundles only; it never makes anything usable (§10 item 1). */
  readonly bootstrapAnchor: {
    readonly status: "ESTABLISHED" | "NOT_ESTABLISHED" | "NOT_EVALUATED" | "NOT_APPLICABLE";
    readonly reasons: readonly string[];
    /** The REPRODUCED claim, only when ESTABLISHED. */
    readonly claim: CpmmAnchorClaim | null;
  };
  /** Owner windows over the reproduced evidence only (null when none were requested). */
  readonly windows: readonly CpmmHistoryWindowEvaluation[] | null;
  /** What the bundle's own files say, quoted apart from everything computed. */
  readonly sealedClaims: {
    readonly outcome: unknown;
    readonly failures: unknown;
    readonly usable: unknown;
    readonly sessionOpenAtDecision: unknown;
    readonly stopReasonAfterDecision: unknown;
    readonly reportReanalysis: unknown;
  } | null;
  readonly flags: typeof CPMM_HISTORY_EVIDENCE_FALSE_FLAGS;
}

export interface CpmmHistoryEvidenceVerificationOptions {
  /** Absolute path of the acquisition bundle this history depends on. */
  readonly acquisitionDir?: string;
  /** Absolute path of the bootstrap bundle (enumeration with a BOOTSTRAP_PAGE anchor only). */
  readonly bootstrapDir?: string;
  /** Owner windows in on-chain milliseconds (start inclusive, end exclusive). */
  readonly windows?: readonly { readonly windowStartMs: number; readonly windowEndMs: number }[];
}

// ---------------------------------------------------------------------------------------------
// Verification: bounded reads (ported)
// ---------------------------------------------------------------------------------------------

/** Every component of `rel` under `dir` must be a real directory, and the last a regular file. */
function lstatConfined(dir: string, rel: string): { size: number } | string {
  const parts = rel.split("/");
  let cur = dir;
  for (const [i, part] of parts.entries()) {
    cur = path.join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      return `MISSING_FILE:${rel}`;
    }
    if (st.isSymbolicLink()) return `LINK_REJECTED:${rel}`;
    if (i < parts.length - 1) {
      if (!st.isDirectory()) return `NOT_A_DIRECTORY:${rel}`;
    } else {
      if (!st.isFile()) return `NOT_REGULAR_FILE:${rel}`;
      if (st.nlink > 1) return `LINK_REJECTED:${rel}`;
      return { size: st.size };
    }
  }
  return `MISSING_FILE:${rel}`;
}

/** Files at depth one (and in `exchanges/`), bounded; links and special files are problems. */
function walk(dir: string, problems: string[]): string[] {
  const files: string[] = [];
  let seen = 0;
  const visit = (abs: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      problems.push(`DIRECTORY_UNREADABLE:${safeName(rel || ".")}`);
      return;
    }
    for (const name of names) {
      if (++seen > L.maxWalkEntries) {
        problems.push("TOO_MANY_ENTRIES");
        return;
      }
      const childRel = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(path.join(abs, name));
      } catch {
        problems.push(`UNREADABLE_ENTRY:${safeName(childRel)}`);
        continue;
      }
      if (st.isSymbolicLink()) problems.push(`LINK_REJECTED:${safeName(childRel)}`);
      else if (st.isDirectory()) {
        if (childRel !== "exchanges") problems.push(`UNLISTED_DIRECTORY:${safeName(childRel)}`);
        else visit(path.join(abs, name), childRel);
      } else if (st.isFile()) files.push(childRel);
      else problems.push(`NOT_REGULAR_FILE:${safeName(childRel)}`);
    }
  };
  visit(dir, "");
  return files;
}

/** Reads a confined regular file only after its size is known to be within `limit`. */
function readBounded(dir: string, rel: string, limit: number): Buffer | string {
  const st = lstatConfined(dir, rel);
  if (typeof st === "string") return st;
  if (st.size > limit) return `FILE_TOO_LARGE:${rel}`;
  let b: Buffer;
  try {
    b = readFileSync(path.join(dir, ...rel.split("/")));
  } catch {
    return `FILE_UNREADABLE:${rel}`;
  }
  return b.length === st.size ? b : `FILE_CHANGED_DURING_READ:${rel}`;
}

function parseStrict(b: Buffer): unknown {
  if (!isValidUtf8(b)) return undefined;
  try {
    return JSON.parse(b.toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Iterative (no recursion): true when no array or object nests deeper than `max`. */
function depthWithin(root: unknown, max: number): boolean {
  const work: { v: unknown; d: number }[] = [{ v: root, d: 0 }];
  while (work.length > 0) {
    const { v, d } = work.pop()!;
    if (typeof v !== "object" || v === null) continue;
    if (d >= max) return false;
    for (const x of Array.isArray(v) ? v : Object.values(v)) work.push({ v: x, d: d + 1 });
  }
  return true;
}

/** One sealed payload: exactly one state, strict decoding and consistent digests (ported). */
function payloadProblem(p: unknown): string | null {
  if (!sameKeys(p, SEALED_PAYLOAD_KEYS)) return "PAYLOAD_MALFORMED";
  const o = p as Record<string, unknown>;
  const nullStored =
    o.storedEncoding === null &&
    o.stored === null &&
    o.storedBytes === null &&
    o.storedSha256 === null &&
    o.payloadRedacted === false &&
    o.redactions === 0 &&
    o.partialFragmentRedacted === false;
  const hexOrNull = (v: unknown) => v === null || (typeof v === "string" && HEX64.test(v));
  if (!hexOrNull(o.originalSha256) || !(o.originalBytes === null || isInt(o.originalBytes))) {
    return "PAYLOAD_MALFORMED";
  }
  if (
    o.jsonInspection !== null &&
    !(typeof o.jsonInspection === "string" && JSON_INSPECTIONS.has(o.jsonInspection))
  ) {
    return "PAYLOAD_MALFORMED";
  }
  if (o.payloadOmitted !== null) {
    if (typeof o.payloadOmitted !== "string" || !OMISSIONS.has(o.payloadOmitted)) {
      return "PAYLOAD_MALFORMED";
    }
    if (!nullStored || o.withheldReason !== null || o.jsonInspection !== null) {
      return "PAYLOAD_STATE_INCONSISTENT";
    }
    const hashed = o.originalSha256 !== null;
    if (o.payloadOmitted === "BYTE_ALLOWANCE" && (!hashed || o.originalBytes === null)) {
      return "PAYLOAD_STATE_INCONSISTENT";
    }
    if (o.payloadOmitted !== "BYTE_ALLOWANCE" && hashed) return "PAYLOAD_STATE_INCONSISTENT";
    if (o.payloadOmitted === "NOT_BYTES" && o.originalBytes !== null) {
      return "PAYLOAD_STATE_INCONSISTENT";
    }
    return null;
  }
  if (o.originalBytes === null || o.originalSha256 === null) return "PAYLOAD_STATE_INCONSISTENT";
  if (o.withheldReason !== null) {
    if (typeof o.withheldReason !== "string" || !WITHHELD_REASONS.has(o.withheldReason)) {
      return "PAYLOAD_MALFORMED";
    }
    return nullStored ? null : "PAYLOAD_STATE_INCONSISTENT";
  }
  if (
    (o.storedEncoding !== "utf8" && o.storedEncoding !== "base64") ||
    typeof o.stored !== "string" ||
    !isInt(o.storedBytes) ||
    !hexOrNull(o.storedSha256) ||
    o.storedSha256 === null ||
    typeof o.payloadRedacted !== "boolean" ||
    !isInt(o.redactions) ||
    typeof o.partialFragmentRedacted !== "boolean"
  ) {
    return "PAYLOAD_MALFORMED";
  }
  let decoded: Buffer | null;
  if (o.storedEncoding === "base64") {
    decoded = strictBase64(o.stored);
    if (decoded === null) return "PAYLOAD_ENCODING_INVALID";
    // Canonical choice: base64 only for bytes that are not valid UTF-8.
    if (isValidUtf8(decoded)) return "PAYLOAD_ENCODING_INVALID";
  } else {
    if (!isWellFormedText(o.stored)) return "PAYLOAD_ENCODING_INVALID";
    decoded = Buffer.from(o.stored, "utf8");
  }
  if (decoded.length !== o.storedBytes) return "PAYLOAD_SIZE_MISMATCH";
  if (sha256(decoded) !== o.storedSha256) return "PAYLOAD_DIGEST_MISMATCH";
  if (o.payloadRedacted) {
    if (o.storedSha256 === o.originalSha256) return "PAYLOAD_REDACTION_INCONSISTENT";
    if (o.redactions === 0 && !o.partialFragmentRedacted) return "PAYLOAD_REDACTION_INCONSISTENT";
  } else if (
    o.storedBytes !== o.originalBytes ||
    o.storedSha256 !== o.originalSha256 ||
    o.redactions !== 0 ||
    o.partialFragmentRedacted
  ) {
    return "PAYLOAD_REDACTION_INCONSISTENT";
  }
  return null;
}

type PayloadState = "ORIGINAL" | "REDACTED" | "WITHHELD" | "OMITTED";
const payloadState = (p: Record<string, unknown>): PayloadState =>
  p.payloadOmitted !== null
    ? "OMITTED"
    : p.withheldReason !== null
      ? "WITHHELD"
      : p.payloadRedacted
        ? "REDACTED"
        : "ORIGINAL";
/** The exact original bytes of an ORIGINAL payload (integrity has checked its encoding). */
const originalBytesOf = (p: Record<string, unknown>): Buffer =>
  p.storedEncoding === "base64" ? strictBase64(p.stored)! : Buffer.from(p.stored as string, "utf8");

// ---------------------------------------------------------------------------------------------
// Verification: integrity (bundle bytes only)
// ---------------------------------------------------------------------------------------------

type Docs = Map<string, Record<string, unknown>>;

const PLAN_KEYS = [
  "kind",
  "version",
  "bundleId",
  "operation",
  "acquisitionDerived",
  "inputs",
  "limits",
  "sessionLimits",
  "labels",
  "componentVersions",
  "dependencies",
];
const OPERATION_KEYS = [
  "kind",
  "version",
  "operation",
  "outcome",
  "failures",
  "usable",
  "startedAtMs",
  "decidedAtMs",
  "sessionOpenAtDecision",
  "callerObservations",
  "bootstrap",
  "evidence",
  "nonCertifications",
];
const REQUESTS_FILE_KEYS = ["kind", "version", "requests", "claimed", "unclaimedDispatches"];
const LEDGER_FILE_KEYS = [
  "kind",
  "version",
  "startLength",
  "endLength",
  "owned",
  "unrelated",
  "countsByLaneOwnerPurpose",
  "bootstrapEntry",
];
const EXCHANGE_FILE_KEYS = [
  "kind",
  "version",
  "seq",
  "requestKind",
  "entry",
  "requestBody",
  "bodyState",
  "body",
  "observedBodyBytes",
  "maxResponseBytes",
];
const REPORT_KEYS = [
  "kind",
  "version",
  "bundleId",
  "operation",
  "files",
  "payloads",
  "credentialsRecorded",
  "endpointUrlsRecorded",
  "nonCertifications",
  "reanalysis",
];
const MANIFEST_KEYS = [
  "kind",
  "version",
  "bundleId",
  "operation",
  "evidenceSchemaVersion",
  "componentVersions",
  "dependencies",
  "files",
];

const validDependencies = (v: unknown): boolean =>
  sameKeys(v, ["acquisitionManifestSha256", "bootstrapManifestSha256"]) &&
  typeof get(v, "acquisitionManifestSha256") === "string" &&
  HEX64.test(get(v, "acquisitionManifestSha256") as string) &&
  (get(v, "bootstrapManifestSha256") === null ||
    (typeof get(v, "bootstrapManifestSha256") === "string" &&
      HEX64.test(get(v, "bootstrapManifestSha256") as string)));
const validVersions = (v: unknown): boolean =>
  sameKeys(v, CPMM_HISTORY_COMPONENT_VERSION_KEYS) &&
  Object.values(v as object).every((x) => typeof x === "string" && COMMIT.test(x));

/** The documents' exact shapes and their cross-file agreements; problems are fixed codes. */
function checkDocuments(
  docs: Docs,
  listed: Map<string, unknown>,
  manifest: Record<string, unknown>,
  problems: string[],
): void {
  const F = CPMM_HISTORY_EVIDENCE_FILES;
  const plan = docs.get(F.plan)!;
  const op = docs.get(F.operation)!;
  const req = docs.get(F.requests)!;
  const led = docs.get(F.sessionLedger)!;
  const report = docs.get(F.report)!;
  const kindOk = (doc: Record<string, unknown>, file: string, kind: string, keys: string[]) => {
    if (!sameKeys(doc, keys)) problems.push(`FILE_SCHEMA_INVALID:${file}`);
    else if (doc.kind !== kind) problems.push(`FILE_KIND_INVALID:${file}`);
    else if (doc.version !== FILE_VERSION) problems.push(`FILE_VERSION_UNSUPPORTED:${file}`);
  };
  kindOk(plan, F.plan, FILE_KINDS[F.plan]!, PLAN_KEYS);
  kindOk(op, F.operation, FILE_KINDS[F.operation]!, OPERATION_KEYS);
  kindOk(req, F.requests, FILE_KINDS[F.requests]!, REQUESTS_FILE_KEYS);
  kindOk(led, F.sessionLedger, FILE_KINDS[F.sessionLedger]!, LEDGER_FILE_KEYS);
  kindOk(report, F.report, FILE_KINDS[F.report]!, REPORT_KEYS);
  if (problems.length > 0) return;

  // Plan: bundle identity, recorded inputs, fixed limits and labels, versions and dependencies.
  const operation = plan.operation;
  if (manifest.bundleId !== plan.bundleId || report.bundleId !== plan.bundleId) {
    problems.push("BUNDLE_ID_INCONSISTENT");
  }
  if (
    manifest.operation !== operation ||
    op.operation !== operation ||
    report.operation !== operation
  ) {
    problems.push("OPERATION_INCONSISTENT");
  }
  if (!same(plan.componentVersions, manifest.componentVersions)) {
    problems.push("COMPONENT_VERSIONS_INCONSISTENT");
  }
  if (!validDependencies(plan.dependencies) || !same(plan.dependencies, manifest.dependencies)) {
    problems.push("DEPENDENCIES_INCONSISTENT");
  }
  if (
    !sameKeys(plan.acquisitionDerived, ["binding", "contextSlot"]) ||
    !validBinding(get(plan, "acquisitionDerived", "binding")) ||
    !isInt(get(plan, "acquisitionDerived", "contextSlot"))
  ) {
    problems.push("PLAN_ACQUISITION_DERIVED_INVALID");
  }
  if (!validInputs(plan.inputs, operation)) problems.push("PLAN_INPUTS_INVALID");
  if (!same(plan.limits, CPMM_HISTORY_LIMITS)) problems.push("PLAN_LIMITS_INVALID");
  if (!validSessionLimits(plan.sessionLimits)) problems.push("PLAN_SESSION_LIMITS_INVALID");
  if (!same(plan.labels, FIXED_LABELS)) problems.push("PLAN_LABELS_INVALID");
  const applies = bootstrapApplies(operation, plan.inputs);
  if ((get(plan, "dependencies", "bootstrapManifestSha256") !== null) !== applies) {
    problems.push("BOOTSTRAP_DEPENDENCY_INCONSISTENT");
  }

  // Operation: the recorded claims' shapes only (their consistency is reanalysis).
  if (
    !validFailures(op.failures) ||
    typeof op.outcome !== "string" ||
    !CODE.test(op.outcome) ||
    typeof op.usable !== "boolean" ||
    !intOrNull(op.startedAtMs) ||
    !intOrNull(op.decidedAtMs) ||
    !(op.sessionOpenAtDecision === null || typeof op.sessionOpenAtDecision === "boolean") ||
    !sameKeys(op.callerObservations, ["stopReasonAfterDecision"]) ||
    !codeOrNull(get(op, "callerObservations", "stopReasonAfterDecision")) ||
    !validNonCertifications(op.nonCertifications) ||
    !validBootstrapAnalysis(op.bootstrap) ||
    !validEvidence(op.evidence) ||
    (operation === "BOOTSTRAP" ? op.evidence !== null : op.bootstrap !== null)
  ) {
    problems.push("OPERATION_FILE_INVALID");
  }

  // Requests and the claimed index.
  const requests = req.requests;
  const unclaimed = req.unclaimedDispatches;
  if (
    !Array.isArray(requests) ||
    requests.length > L.maxRequests ||
    !requests.every(validRequest) ||
    !Array.isArray(unclaimed) ||
    unclaimed.length > L.maxRequests ||
    !unclaimed.every(validUnclaimed)
  ) {
    problems.push("REQUESTS_FILE_INVALID");
  }
  const exchangeFiles = [...listed.keys()].filter((p) => EXCHANGE_FILE.test(p)).sort();
  const claimed = req.claimed;
  const expectedIndex = exchangeFiles.map((p) => ({
    seq: Number(EXCHANGE_FILE.exec(p)![1]),
    path: p,
  }));
  if (!Array.isArray(claimed) || !same(claimed, expectedIndex)) {
    problems.push("CLAIMED_INDEX_INCONSISTENT");
  }

  // Ledger: bounds, entry shapes, unique seqs and the recorded counts.
  const owned = led.owned;
  const unrelated = led.unrelated;
  if (
    !isInt(led.startLength) ||
    !isInt(led.endLength) ||
    !Array.isArray(owned) ||
    !Array.isArray(unrelated) ||
    owned.length + unrelated.length > L.maxLedgerEntries ||
    !owned.every(validLedgerEntry) ||
    !unrelated.every(validUnrelated) ||
    !(led.bootstrapEntry === null || validLedgerEntry(led.bootstrapEntry)) ||
    !isRec(led.countsByLaneOwnerPurpose)
  ) {
    problems.push("SESSION_LEDGER_FILE_INVALID");
  } else {
    if ((led.bootstrapEntry !== null) !== applies) problems.push("BOOTSTRAP_ENTRY_INCONSISTENT");
    if (!same(led.countsByLaneOwnerPurpose, countsOf([...owned, ...unrelated]))) {
      problems.push("LEDGER_COUNTS_INCONSISTENT");
    }
  }

  // Exchange files: shape, filename seq, payload states.
  const recount = { stored: 0, redacted: 0, withheld: 0, omitted: 0 };
  for (const p of exchangeFiles) {
    const x = docs.get(p)!;
    if (!sameKeys(x, EXCHANGE_FILE_KEYS)) {
      problems.push(`FILE_SCHEMA_INVALID:${p}`);
      continue;
    }
    if (x.kind !== EXCHANGE_FILE_KIND) problems.push(`FILE_KIND_INVALID:${p}`);
    if (x.version !== FILE_VERSION) problems.push(`FILE_VERSION_UNSUPPORTED:${p}`);
    const seq = Number(EXCHANGE_FILE.exec(p)![1]);
    if (
      x.seq !== seq ||
      !isRequestKind(x.requestKind) ||
      !validLedgerEntry(x.entry) ||
      x.entry.seq !== seq ||
      typeof x.bodyState !== "string" ||
      !BODY_STATES.includes(x.bodyState) ||
      (x.body === null) !== (x.bodyState === "NOT_READ") ||
      !intOrNull(x.observedBodyBytes) ||
      !isPositiveInt(x.maxResponseBytes)
    ) {
      problems.push(`EXCHANGE_FILE_INVALID:${p}`);
      continue;
    }
    for (const [name, payload] of [
      ["REQUEST", x.requestBody],
      ["BODY", x.body],
    ] as const) {
      if (payload === null && name === "BODY") continue;
      const problem = payloadProblem(payload);
      if (problem) {
        problems.push(`${problem}:${p}:${name}`);
        continue;
      }
      const state = payloadState(payload as Record<string, unknown>);
      if (state === "OMITTED") recount.omitted++;
      else if (state === "WITHHELD") recount.withheld++;
      else {
        recount.stored++;
        if (state === "REDACTED") recount.redacted++;
      }
    }
  }

  // Report: every other file's digest, the payload summary, literal false flags.
  const digests = [...listed.entries()]
    .filter(([p]) => p !== F.report)
    .map(([p, e]) => ({ path: p, ...(e as { bytes: number; sha256: string }) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  if (!same(report.files, digests)) problems.push("REPORT_FILES_INCONSISTENT");
  if (!same(report.payloads, recount)) problems.push("REPORT_PAYLOADS_INCONSISTENT");
  if (
    report.credentialsRecorded !== false ||
    report.endpointUrlsRecorded !== false ||
    !same(report.nonCertifications, CPMM_HISTORY_EVIDENCE_FALSE_FLAGS) ||
    !same(report.reanalysis, { status: "NOT_EVALUATED_AT_SEALING" })
  ) {
    problems.push("REPORT_FLAGS_INVALID");
  }
}

/** The bundle's own ledger entry for `seq` among its owned entries, or null. */
function ownedEntry(docs: Docs, seq: unknown): Record<string, unknown> | null {
  const owned = get(docs.get(CPMM_HISTORY_EVIDENCE_FILES.sessionLedger), "owned");
  if (!Array.isArray(owned)) return null;
  const matches = owned.filter((e) => get(e, "seq") === seq);
  return matches.length === 1 && isRec(matches[0]) ? matches[0] : null;
}

// ---------------------------------------------------------------------------------------------
// Verification: reanalysis (reconstructed original bytes and the slice 1 analyzers only)
// ---------------------------------------------------------------------------------------------

const STATUS_RANK: Readonly<Record<Exclude<CpmmHistoryReanalysisStatus, "NOT_EVALUATED">, number>> =
  {
    REPRODUCED: 0,
    NO_RECORDED_ANALYSIS: 1,
    LIMITED_BY_REDACTION: 2,
    MISSING_EVIDENCE: 3,
    MISMATCH: 4,
  };
type FindingStatus = "MISMATCH" | "MISSING_EVIDENCE" | "LIMITED_BY_REDACTION";

class Findings {
  public status: Exclude<CpmmHistoryReanalysisStatus, "NOT_EVALUATED"> = "REPRODUCED";
  public readonly list: string[] = [];
  public add(status: FindingStatus | "NO_RECORDED_ANALYSIS", code: string): void {
    const finding = `${status}:${code}`;
    if (!this.list.includes(finding)) this.list.push(finding);
    if (STATUS_RANK[status] > STATUS_RANK[this.status]) this.status = status;
  }
}

/** One retained exchange: the analyzer's view when its bytes are original, else unavailable. */
interface RetainedExchange {
  readonly seq: number;
  readonly kind: CpmmHistoryRequestKind;
  readonly entry: PaperRequestLedgerEntry;
  readonly request: Record<string, unknown>;
  /** Null when no body was read (NOT_READ). */
  readonly body: Record<string, unknown> | null;
  readonly bodyState: CpmmHistoryExchange["bodyState"];
  readonly observedBodyBytes: number | null;
  readonly maxResponseBytes: number;
  /** Reconstructed from ORIGINAL payloads only; null otherwise. */
  readonly exchange: CpmmHistoryExchange | null;
  /** Why it could not be reconstructed (fixed code), or null. */
  readonly unavailable: string | null;
}

function retainedExchanges(docs: Docs): RetainedExchange[] {
  const out: RetainedExchange[] = [];
  for (const p of [...docs.keys()].filter((k) => EXCHANGE_FILE.test(k)).sort()) {
    const x = docs.get(p)!;
    const request = x.requestBody as Record<string, unknown>;
    const body = x.body as Record<string, unknown> | null;
    const requestState = payloadState(request);
    const bodyState = body === null ? null : payloadState(body);
    const seq = x.seq as number;
    const unavailable =
      requestState !== "ORIGINAL"
        ? `EXCHANGE_${seq}_REQUEST_${requestState}`
        : bodyState !== null && bodyState !== "ORIGINAL"
          ? `EXCHANGE_${seq}_BODY_${bodyState}`
          : null;
    const entry = { ...(x.entry as unknown as PaperRequestLedgerEntry) };
    out.push({
      seq,
      kind: x.requestKind as CpmmHistoryRequestKind,
      entry,
      request,
      body,
      bodyState: x.bodyState as CpmmHistoryExchange["bodyState"],
      observedBodyBytes: x.observedBodyBytes as number | null,
      maxResponseBytes: x.maxResponseBytes as number,
      exchange:
        unavailable === null
          ? {
              kind: x.requestKind as CpmmHistoryRequestKind,
              entry,
              requestBody: originalBytesOf(request).toString("utf8"),
              bodyState: x.bodyState as CpmmHistoryExchange["bodyState"],
              body: body === null ? null : originalBytesOf(body),
              observedBodyBytes: x.observedBodyBytes as number | null,
              maxResponseBytes: x.maxResponseBytes as number,
            }
          : null,
      unavailable,
    });
  }
  return out;
}

/**
 * The accounting and chronology view of an exchange, available even when a payload is not
 * original: a stored or withheld payload records its original size, which is all the exported
 * check reads of a body (never its content). An omitted body with no recorded size cannot be
 * checked (null).
 */
function accountingView(x: RetainedExchange): CpmmHistoryExchange | null {
  if (x.exchange !== null) return x.exchange;
  let body: Buffer | null = null;
  if (x.body !== null) {
    const size = x.body.originalBytes;
    if (!isInt(size)) return null;
    // Bounded: a size above the cap fails the check either way (one byte over is enough).
    body = Buffer.alloc(Math.min(size, x.maxResponseBytes + 1));
  }
  return {
    kind: x.kind,
    entry: x.entry,
    requestBody: "",
    bodyState: x.bodyState,
    body,
    observedBodyBytes: x.observedBodyBytes,
    maxResponseBytes: x.maxResponseBytes,
  };
}

/** The body the analyzer's next step would send with `id`. */
function expectedBody(next: CpmmEnumerationNext, poolAddress: string, id: number): string {
  if (next.kind === "CUTOFF_SLOT") return cpmmCutoffSlotBody(id);
  if (next.kind === "CUTOFF_BLOCK_TIME") return cpmmCutoffBlockTimeBody(next.slot, id);
  return cpmmHistoryPageBody(poolAddress, id, next.minContextSlot, next.before);
}

/** Request bytes against what the analyzer would send: exact when original, else by digest. */
function requestDiffers(x: RetainedExchange, expected: string): boolean {
  if (x.exchange !== null) return x.exchange.requestBody !== expected;
  const recorded = x.request.originalSha256;
  return typeof recorded === "string" && recorded !== sha256(expected);
}

/**
 * For contradiction checks only: an exchange whose request payload is not original but whose
 * recorded original digest equals the body the analyzer would send, with an original response.
 * The replay may continue through it; the status stays LIMITED_BY_REDACTION at best.
 */
function provenExchange(x: RetainedExchange, expected: string): CpmmHistoryExchange | null {
  if (x.request.originalSha256 !== sha256(expected)) return null;
  if (x.body !== null && payloadState(x.body) !== "ORIGINAL") return null;
  return {
    kind: x.kind,
    entry: x.entry,
    requestBody: expected,
    bodyState: x.bodyState,
    body: x.body === null ? null : originalBytesOf(x.body),
    observedBodyBytes: x.observedBodyBytes,
    maxResponseBytes: x.maxResponseBytes,
  };
}

interface Reanalysis {
  readonly status: Exclude<CpmmHistoryReanalysisStatus, "NOT_EVALUATED">;
  readonly findings: string[];
  readonly replayedStep: string | null;
  /** The reproduced analysis, only when REPRODUCED. */
  readonly bootstrap: ReturnType<typeof analyzeCpmmBootstrap> | null;
  readonly evidence: CpmmWitnessedHistoryEvidence | null;
}

function reanalyze(docs: Docs): Reanalysis {
  const F = CPMM_HISTORY_EVIDENCE_FILES;
  const plan = docs.get(F.plan)!;
  const op = docs.get(F.operation)!;
  const req = docs.get(F.requests)!;
  const led = docs.get(F.sessionLedger)!;
  const f = new Findings();
  const operation = plan.operation as "BOOTSTRAP" | "ENUMERATION";
  const inputs = plan.inputs as Record<string, unknown>;
  const binding = inputs.binding as { poolAddress: string; candidateMint: string } | null;
  const deadlineMs = inputs.deadlineMs as number | null;
  const failures = op.failures as string[];
  const requests = req.requests as Record<string, unknown>[];
  const unclaimed = req.unclaimedDispatches as Record<string, unknown>[];
  const owned = led.owned as unknown as PaperRequestLedgerEntry[];
  const unrelated = led.unrelated as Record<string, unknown>[];
  const startLength = led.startLength as number;
  const endLength = led.endLength as number;
  const retained = retainedExchanges(docs);
  const startedAtMs = op.startedAtMs as number | null;
  const decidedAtMs = op.decidedAtMs as number | null;

  // 1. The ledger snapshot: contiguous seqs (the session numbers entries by position), each once.
  const allSeqs = [...owned.map((e) => e.seq), ...unrelated.map((e) => e.seq as number)].sort(
    (a, b) => a - b,
  );
  if (endLength !== startLength + allSeqs.length) f.add("MISMATCH", "LEDGER_BOUNDS");
  if (allSeqs.some((s, i) => s !== startLength + 1 + i)) f.add("MISMATCH", "LEDGER_SEQUENCE");

  // 2. Every retained exchange passes the exported integrity check, in seq order.
  let previous: CpmmHistoryExchange | null = null;
  for (const x of retained) {
    const view = accountingView(x);
    if (view === null) {
      f.add("MISSING_EVIDENCE", `EXCHANGE_${x.seq}:BODY_SIZE_UNRECORDED`);
      previous = null;
      continue;
    }
    const code = cpmmHistoryExchangeIntegrity(view, previous);
    if (code) f.add("MISMATCH", `EXCHANGE_${x.seq}:${code}`);
    previous = code ? null : view;
  }

  // 3. Sequence ownership and request records against the snapshot.
  const ownedBySeq = new Map<number, PaperRequestLedgerEntry[]>();
  for (const e of owned) ownedBySeq.set(e.seq, [...(ownedBySeq.get(e.seq) ?? []), e]);
  const dispatchedSeqs = requests.map((r) => r.dispatchedSeq).filter(isPositiveInt);
  if (new Set(dispatchedSeqs).size !== dispatchedSeqs.length) {
    f.add("MISMATCH", "REQUEST_DISPATCHED_SEQ_DUPLICATED");
  }
  for (const e of owned) {
    if (!dispatchedSeqs.includes(e.seq)) f.add("MISMATCH", `LEDGER_OWNED_UNREQUESTED:${e.seq}`);
  }
  let seqBefore = 0;
  for (const x of retained) {
    if (x.seq <= seqBefore) f.add("MISMATCH", "CLAIMED_SEQUENCE_NOT_INCREASING");
    seqBefore = x.seq;
    const matches = ownedBySeq.get(x.seq) ?? [];
    if (matches.length !== 1) f.add("MISMATCH", `LEDGER_ENTRY_COUNT:${x.seq}`);
    else if (LEDGER_FIELDS.some((k) => matches[0]![k] !== x.entry[k])) {
      f.add("MISMATCH", `LEDGER_FIELDS:${x.seq}`);
    }
  }
  const maxRequests =
    operation === "BOOTSTRAP"
      ? CPMM_HISTORY_LIMITS.bootstrapMaxRequests
      : CPMM_HISTORY_LIMITS.enumerationMaxRequests;
  if (requests.length > maxRequests) f.add("MISMATCH", "REQUEST_COUNT");
  const unclaimedSeen = new Set<number>();
  let lastId = -1;
  let lastCreated = -1;
  for (const [n, r] of requests.entries()) {
    const at = `REQUEST_${n + 1}`;
    const kind = r.kind as CpmmHistoryRequestKind;
    const id = r.jsonRpcId as number;
    const created = r.createdAtMs as number;
    const seq = r.dispatchedSeq as number | null;
    if (id <= lastId) f.add("MISMATCH", `${at}:JSON_RPC_ID_ORDER`);
    if (created < lastCreated) f.add("MISMATCH", `${at}:CREATED_ORDER`);
    lastId = id;
    lastCreated = created;
    if (startedAtMs !== null && created < startedAtMs)
      f.add("MISMATCH", `${at}:CREATED_BEFORE_START`);
    if (decidedAtMs !== null && created > decidedAtMs)
      f.add("MISMATCH", `${at}:CREATED_AFTER_DECISION`);
    if (r.maxResponseBytes !== cpmmHistoryResponseCap(kind))
      f.add("MISMATCH", `${at}:RESPONSE_CAP`);
    if (deadlineMs === null) f.add("MISMATCH", `${at}:NO_ESTABLISHED_DEADLINE`);
    else {
      const timeout = Math.min(
        CPMM_HISTORY_LIMITS.requestTimeoutMs,
        Math.max(1, deadlineMs - created),
      );
      if (r.timeoutMs !== timeout) f.add("MISMATCH", `${at}:TIMEOUT`);
    }
    if (operation === "BOOTSTRAP" && kind !== "BOOTSTRAP_PAGE") f.add("MISMATCH", `${at}:KIND`);
    if (operation === "ENUMERATION" && kind === "BOOTSTRAP_PAGE") f.add("MISMATCH", `${at}:KIND`);
    if (r.stickyRefusal !== null && !STICKY_REFUSALS.includes(r.stickyRefusal as string)) {
      f.add("MISMATCH", `${at}:STICKY_REFUSAL`);
    }
    const disposition = r.disposition as string;
    if (disposition === "DECLINED" || disposition === "PENDING") {
      if (seq !== null) f.add("MISMATCH", `${at}:${disposition}_WITH_SEQ`);
      // A sticky refusal alone never makes a request DECLINED: a decline records what was observed.
      if ((r.detail === null) !== (disposition === "PENDING")) f.add("MISMATCH", `${at}:DETAIL`);
      if (owned.some((e) => e.jsonRpcId === id))
        f.add("MISMATCH", `${at}:${disposition}_IN_LEDGER`);
      continue;
    }
    if (seq === null) {
      f.add("MISMATCH", `${at}:${disposition}_WITHOUT_SEQ`);
      continue;
    }
    const entries = ownedBySeq.get(seq) ?? [];
    const entry = entries.length === 1 ? entries[0]! : null;
    if (entry !== null) {
      if (
        entry.owner !== CPMM_HISTORY_OWNER ||
        entry.lane !== CPMM_HISTORY_LANE ||
        entry.purpose !== CPMM_HISTORY_PURPOSES[kind] ||
        entry.jsonRpcId !== id ||
        (binding !== null && entry.requestedIdentity !== binding.poolAddress)
      ) {
        f.add("MISMATCH", `${at}:LEDGER_ENTRY_FIELDS`);
      }
      if (created > entry.dispatchedAtMs) f.add("MISMATCH", `${at}:CREATED_AFTER_DISPATCH`);
      if (
        decidedAtMs !== null &&
        entry.completedAtMs !== null &&
        entry.completedAtMs > decidedAtMs
      ) {
        f.add("MISMATCH", `${at}:COMPLETED_AFTER_DECISION`);
      }
    }
    if (disposition === "CLAIMED") {
      const x = retained.find((e) => e.seq === seq);
      if (r.detail !== null) f.add("MISMATCH", `${at}:DETAIL`);
      if (!x) f.add("MISSING_EVIDENCE", `${at}:CLAIMED_EXCHANGE_NOT_RETAINED`);
      else if (
        x.kind !== kind ||
        x.maxResponseBytes !== r.maxResponseBytes ||
        x.entry.jsonRpcId !== id
      ) {
        f.add("MISMATCH", `${at}:CLAIMED_EXCHANGE`);
      }
      if (entry === null) f.add("MISMATCH", `${at}:CLAIMED_NOT_IN_LEDGER`);
      continue;
    }
    // UNCLAIMED: exactly one matching unclaimed dispatch, with a reason the snapshot supports.
    const u = unclaimed.filter((d) => d.seq === seq);
    unclaimedSeen.add(seq);
    if (retained.some((e) => e.seq === seq)) f.add("MISMATCH", `${at}:UNCLAIMED_BUT_RETAINED`);
    if (
      u.length !== 1 ||
      u[0]!.kind !== kind ||
      u[0]!.jsonRpcId !== id ||
      u[0]!.reason !== r.detail ||
      (entry !== null && u[0]!.dispatchedAtMs !== entry.dispatchedAtMs)
    ) {
      f.add("MISMATCH", `${at}:UNCLAIMED_RECORD`);
    }
    const settled = entry !== null && entry.completedAtMs !== null;
    if (r.detail === "NOT_SETTLED" && settled) f.add("MISMATCH", `${at}:NOT_SETTLED_BUT_COMPLETED`);
    if (r.detail === "EVIDENCE_NOT_CLAIMED" && !settled) {
      f.add("MISMATCH", `${at}:NOT_CLAIMED_BUT_UNSETTLED`);
    }
    if (entry === null && r.detail !== "NOT_SETTLED")
      f.add("MISMATCH", `${at}:UNCLAIMED_NOT_IN_LEDGER`);
  }
  for (const d of unclaimed) {
    if (!unclaimedSeen.has(d.seq as number)) f.add("MISMATCH", "UNCLAIMED_WITHOUT_REQUEST");
  }
  for (const x of retained) {
    if (!requests.some((r) => r.disposition === "CLAIMED" && r.dispatchedSeq === x.seq)) {
      f.add("MISMATCH", `EXCHANGE_${x.seq}:NO_CLAIMED_REQUEST`);
    }
  }

  // 4. The recorded claims agree with each other (never re-derived from clocks or signals).
  const recordedAnalysis = operation === "BOOTSTRAP" ? op.bootstrap : op.evidence;
  const recordedOutcome = failures[0] ?? get(recordedAnalysis, "outcome") ?? "NOT_COMPLETED";
  if (op.outcome !== recordedOutcome) f.add("MISMATCH", "RECORDED_OUTCOME");
  const recordedUsable =
    operation === "ENUMERATION" && failures.length === 0 && get(op.evidence, "usable") === true;
  if (op.usable !== recordedUsable) f.add("MISMATCH", "RECORDED_USABLE");
  if (failures.length === 0) {
    if (op.sessionOpenAtDecision !== true) f.add("MISMATCH", "RECORDED_SESSION_STATE");
    if (recordedAnalysis === null) f.add("MISMATCH", "RECORDED_ANALYSIS_MISSING");
    if (deadlineMs !== null && decidedAtMs !== null && decidedAtMs >= deadlineMs) {
      f.add("MISMATCH", "RECORDED_DECISION_AFTER_DEADLINE");
    }
  }

  // 4b. The collector's timing rules: a time is null only after a clock failure, the effective
  //     deadline only after a clock failure or invalid options (and then nothing was sent), and an
  //     established deadline lies after the start and within the operation's limit.
  const limitMs =
    operation === "BOOTSTRAP"
      ? CPMM_HISTORY_LIMITS.bootstrapDeadlineMs
      : CPMM_HISTORY_LIMITS.enumerationDeadlineMs;
  const unsampled = op.sessionOpenAtDecision === null;
  if (startedAtMs === null) {
    if (
      failures[0] !== "CLOCK_FAILURE" ||
      deadlineMs !== null ||
      requests.length > 0 ||
      !unsampled
    ) {
      f.add("MISMATCH", "TIMING_START_MISSING");
    }
  } else if (deadlineMs === null) {
    if (!failures.includes("OPTIONS_INVALID") || requests.length > 0 || !unsampled) {
      f.add("MISMATCH", "TIMING_DEADLINE_MISSING");
    }
  } else {
    if (deadlineMs <= startedAtMs || deadlineMs > startedAtMs + limitMs) {
      f.add("MISMATCH", "TIMING_DEADLINE_OUT_OF_BOUNDS");
    }
    if (inputs.deadlineSupplied === false && deadlineMs !== startedAtMs + limitMs) {
      f.add("MISMATCH", "TIMING_DEFAULT_DEADLINE");
    }
  }
  if (decidedAtMs === null) {
    if (!failures.includes("CLOCK_FAILURE")) f.add("MISMATCH", "TIMING_DECISION_MISSING");
  } else if (startedAtMs !== null && decidedAtMs < startedAtMs) {
    f.add("MISMATCH", "TIMING_DECISION_BEFORE_START");
  }
  if (requests.length > 0 && unsampled) f.add("MISMATCH", "TIMING_SESSION_STATE_UNSAMPLED");

  // 5. The analysis itself, over reconstructed original bytes only.
  let replayedStep: string | null = null;
  let bootstrap: ReturnType<typeof analyzeCpmmBootstrap> | null = null;
  let evidence: CpmmWitnessedHistoryEvidence | null = null;
  if (recordedAnalysis === null) f.add("NO_RECORDED_ANALYSIS", "NO_RECORDED_ANALYSIS");
  if (binding === null) {
    if (recordedAnalysis !== null) f.add("MISMATCH", "ANALYSIS_WITHOUT_BINDING");
    if (retained.length > 0) f.add("MISMATCH", "EXCHANGES_WITHOUT_BINDING");
    if (requests.length > 0) f.add("MISMATCH", "REQUESTS_WITHOUT_BINDING");
  } else if (operation === "BOOTSTRAP") {
    if (retained.length > CPMM_HISTORY_LIMITS.bootstrapMaxRequests) {
      f.add("MISMATCH", "BOOTSTRAP_EXCHANGE_COUNT");
    }
    const x = retained[0];
    if (x !== undefined) {
      const id = x.entry.jsonRpcId;
      if (!isInt(id) || requestDiffers(x, cpmmBootstrapPageBody(binding.poolAddress, id))) {
        f.add("MISMATCH", `EXCHANGE_${x.seq}:REQUEST_NOT_REQUESTED`);
      }
    }
    if (x === undefined) {
      if (recordedAnalysis !== null) f.add("MISSING_EVIDENCE", "BOOTSTRAP_EXCHANGE_NOT_RETAINED");
      replayedStep = "NEXT BOOTSTRAP_PAGE";
    } else {
      if (x.exchange === null) f.add("LIMITED_BY_REDACTION", x.unavailable!);
      const id = x.entry.jsonRpcId;
      const usableExchange =
        x.exchange ??
        (isInt(id) ? provenExchange(x, cpmmBootstrapPageBody(binding.poolAddress, id)) : null);
      if (usableExchange !== null) {
        const reproduced = analyzeCpmmBootstrap(binding, usableExchange);
        replayedStep = `FINAL ${reproduced.outcome}`;
        if (recordedAnalysis !== null) {
          compareAnalysis(f, copyJson(reproduced), recordedAnalysis, BOOTSTRAP_ANALYSIS_KEYS);
          bootstrap = reproduced;
        }
      }
    }
  } else {
    const r = replayEnumeration(f, inputs, op.evidence, retained, requests, binding);
    replayedStep = r.replayedStep;
    evidence = r.evidence;
  }
  // 6. Independent checks, which a non-original payload elsewhere never blocks.
  if (binding !== null) {
    independentChecks(f, operation, binding, requests, retained, recordedAnalysis);
  }
  const status = f.status;
  return {
    status,
    findings: f.list,
    replayedStep,
    bootstrap: status === "REPRODUCED" ? bootstrap : null,
    evidence: status === "REPRODUCED" ? evidence : null,
  };
}

/** Field-for-field comparison of the reproduced analysis with the recorded one. */
function compareAnalysis(
  f: Findings,
  reproduced: unknown,
  recorded: unknown,
  keys: readonly string[],
) {
  for (const k of keys) {
    if (!same(get(reproduced, k), get(recorded, k))) f.add("MISMATCH", `ANALYSIS_FIELD:${k}`);
  }
}

function replayEnumeration(
  f: Findings,
  inputs: Record<string, unknown>,
  recorded: unknown,
  retained: RetainedExchange[],
  requests: Record<string, unknown>[],
  binding: { poolAddress: string; candidateMint: string },
): { replayedStep: string | null; evidence: CpmmWitnessedHistoryEvidence | null } {
  if (inputs.anchorStatus === "NOT_CONSUMED") {
    if (recorded !== null) f.add("MISMATCH", "ANALYSIS_WITHOUT_CONSUMED_ANCHOR");
    if (requests.length > 0) f.add("MISMATCH", "REQUESTS_WITHOUT_CONSUMED_ANCHOR");
    return { replayedStep: null, evidence: null };
  }
  // The claim the analyzer consumed: the recorded valid copy, or (INVALID) the evidence's own copy
  // of the invalid claim, which reproduces the analyzer's refusal. A fresh copy either way.
  const anchor = copyJson(
    inputs.anchorStatus === "VALID" ? inputs.anchor : get(recorded, "anchor", "claim"),
  ) as CpmmAnchorClaim;
  // A missing slot is passed as an invalid value, so the analyzer's own refusal is reproduced; it
  // is never replaced by an acquisition-derived or default value.
  const slot = isInt(inputs.acquisitionContextSlot) ? inputs.acquisitionContextSlot : Number.NaN;
  const analyze = (xs: CpmmHistoryExchange[]) =>
    analyzeCpmmEnumeration({ binding, anchor, acquisitionContextSlot: slot, exchanges: xs });

  // The collector records an analysis only at the analyzer's final step, after every returned
  // exchange was consumed: the recorded seqs are exactly the retained ones, in order.
  if (recorded !== null) {
    const seqs = get(recorded, "exchangeSeqs") as number[];
    if (seqs.some((s) => !retained.some((x) => x.seq === s))) {
      f.add("MISSING_EVIDENCE", "ANALYSIS_EXCHANGE_NOT_RETAINED");
    }
    for (const x of retained) {
      if (!seqs.includes(x.seq)) f.add("MISMATCH", `EXCHANGE_${x.seq}:BEYOND_ANALYSIS`);
    }
    const inOrder = retained.filter((x) => seqs.includes(x.seq)).map((x) => x.seq);
    if (inOrder.some((s, i) => s !== seqs[i])) f.add("MISMATCH", "ANALYSIS_EXCHANGE_ORDER");
  }

  // Every request record, in creation order, against the analyzer's progression: the collector
  // creates a request only for the analyzer's next step, and only after the previous request
  // returned its exchange. Records without an exchange (UNCLAIMED, DECLINED, PENDING) end it.
  const bySeq = new Map(retained.map((x) => [x.seq, x] as const));
  const available: CpmmHistoryExchange[] = [];
  let blocked = false; // the next step is unknown (redaction) or already contradicted
  let ended = false; // a request returned no exchange: nothing may follow it
  for (const [n, r] of requests.entries()) {
    const at = `REQUEST_${n + 1}`;
    if (ended) {
      f.add("MISMATCH", `${at}:AFTER_UNRETURNED_REQUEST`);
      continue;
    }
    if (r.disposition !== "CLAIMED") ended = true;
    if (blocked) continue;
    const step = analyze(available);
    if (step.status === "FINAL") {
      f.add("MISMATCH", `${at}:NOT_REQUESTED`);
      blocked = true;
      continue;
    }
    if (r.kind !== step.next.kind) {
      f.add("MISMATCH", `${at}:KIND_NOT_REQUESTED`);
      blocked = true;
      continue;
    }
    if (ended) continue;
    const x = bySeq.get(r.dispatchedSeq as number);
    if (x === undefined) {
      blocked = true; // reported with the request records
      continue;
    }
    const id = x.entry.jsonRpcId;
    const expected = isInt(id) ? expectedBody(step.next, binding.poolAddress, id) : null;
    if (expected === null || requestDiffers(x, expected)) {
      f.add("MISMATCH", `EXCHANGE_${x.seq}:REQUEST_NOT_REQUESTED`);
      blocked = true;
      continue;
    }
    if (x.exchange === null) {
      f.add("LIMITED_BY_REDACTION", x.unavailable!);
      // A digest-proven request with an original response still lets later steps be checked.
      const proven = provenExchange(x, expected);
      if (proven === null) blocked = true;
      else available.push(proven);
      continue;
    }
    available.push(x.exchange);
  }
  if (blocked) return { replayedStep: null, evidence: null };

  const step = analyze(available);
  const replayedStep =
    step.status === "FINAL" ? `FINAL ${step.evidence.outcome}` : `NEXT ${step.next.kind}`;
  if (recorded === null) return { replayedStep, evidence: null };
  if (step.status !== "FINAL") {
    f.add("MISMATCH", "ANALYSIS_NOT_FINAL");
    return { replayedStep, evidence: null };
  }
  compareAnalysis(f, copyJson(step.evidence), recorded, EVIDENCE_KEYS);
  return { replayedStep, evidence: step.evidence };
}

// ---------------------------------------------------------------------------------------------
// Verification: independent checks of each retained original response
// ---------------------------------------------------------------------------------------------

/**
 * Ported unchanged from CpmmWitnessedHistory.ts (`parseScalarResponse`, private there): a strict
 * JSON-RPC 2.0 envelope with a scalar result, exactly {jsonrpc,id,result} or an error.
 */
function parseScalarResponse(
  body: Buffer,
  id: number,
):
  | { readonly kind: "RESULT"; readonly value: unknown }
  | { readonly kind: "RPC_ERROR"; readonly code: number }
  | { readonly kind: "MALFORMED"; readonly reason: string } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return { kind: "MALFORMED", reason: "INVALID_UTF8" };
  }
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return { kind: "MALFORMED", reason: "NOT_JSON" };
  }
  if (!isRec(m)) return { kind: "MALFORMED", reason: "NOT_AN_OBJECT" };
  if (m.jsonrpc !== "2.0") return { kind: "MALFORMED", reason: "NOT_JSON_RPC_2_0" };
  if (m.id !== id) return { kind: "MALFORMED", reason: "RESPONSE_ID_MISMATCH" };
  const keys = Object.keys(m).sort().join(",");
  if (keys === "error,id,jsonrpc") {
    const e = m.error;
    if (!isRec(e) || typeof e.code !== "number" || !Number.isSafeInteger(e.code)) {
      return { kind: "MALFORMED", reason: "ERROR_INVALID" };
    }
    return { kind: "RPC_ERROR", code: e.code };
  }
  if (keys !== "id,jsonrpc,result") return { kind: "MALFORMED", reason: "RESPONSE_SHAPE_INVALID" };
  return { kind: "RESULT", value: m.result };
}

/** What the analyzer's own per-exchange checks say about one original response, in its order. */
interface ResponseView {
  /** `OK`, or the fixed code the analyzer would stop with (`RPC_ERROR:<code>`, `MALFORMED:<reason>`). */
  readonly cls: string;
  readonly scalar?: unknown;
  readonly records?: readonly Record<string, unknown>[];
}

/** Null when the response is not original (it cannot be checked by content). */
function responseView(x: RetainedExchange): ResponseView | null {
  if (x.body !== null && payloadState(x.body) !== "ORIGINAL") return null;
  const body = x.body === null ? null : originalBytesOf(x.body);
  const view: CpmmHistoryExchange = {
    kind: x.kind,
    entry: x.entry,
    requestBody: "",
    bodyState: x.bodyState,
    body,
    observedBodyBytes: x.observedBodyBytes,
    maxResponseBytes: x.maxResponseBytes,
  };
  const integrity = cpmmHistoryExchangeIntegrity(view, null);
  if (integrity) return { cls: integrity };
  const e = x.entry;
  if (x.bodyState === "PARTIAL_OVERFLOW") return { cls: "RESPONSE_LIMIT_EXCEEDED" };
  if (e.httpStatus !== null && e.httpStatus !== 200) return { cls: "HTTP_ERROR" };
  if (x.bodyState !== "COMPLETE" || body === null || e.error !== null || !e.bodyComplete) {
    return { cls: "TRANSPORT_ERROR" };
  }
  const id = e.jsonRpcId;
  if (!isInt(id)) return { cls: "REQUEST_ID_INVALID" };
  if (x.kind === "PAGE" || x.kind === "BOOTSTRAP_PAGE") {
    const a = analyzePoolActivityResponse(body, id);
    if (a.kind === "RPC_ERROR") return { cls: `RPC_ERROR:${a.code}` };
    if (a.kind === "MALFORMED") return { cls: `MALFORMED:${a.reason}` };
    return {
      cls: "OK",
      records: a.page.records.map((r) => ({
        signature: r.signature,
        slot: r.slot,
        blockTime: r.blockTime,
        succeeded: r.succeeded,
        err: copyJson(r.err),
        position: r.position,
      })),
    };
  }
  const parsed = parseScalarResponse(body, id);
  if (parsed.kind === "RPC_ERROR") return { cls: `RPC_ERROR:${parsed.code}` };
  if (parsed.kind === "MALFORMED") return { cls: `MALFORMED:${parsed.reason}` };
  return { cls: "OK", scalar: parsed.value };
}

/** Outcomes the analyzer reaches only after parsing the final page successfully. */
const PARSED_PAGE_OUTCOMES: ReadonlySet<unknown> = new Set([
  "ANCHOR_WITNESSED",
  "ANCHOR_NOT_FOUND",
  "MAX_PAGES_EXHAUSTED",
  "BOUNDARY_VIOLATION",
  "DUPLICATE_ACROSS_PAGES",
  "ANCHOR_IDENTITY_MISMATCH",
  "ANCHOR_TIME_UNKNOWN",
]);
const TRANSPORT_OUTCOMES: ReadonlySet<unknown> = new Set([
  "HTTP_ERROR",
  "RESPONSE_LIMIT_EXCEEDED",
  "TRANSPORT_ERROR",
]);
const SCALAR_MALFORMED_REASONS: ReadonlySet<unknown> = new Set([
  "INVALID_UTF8",
  "NOT_JSON",
  "NOT_AN_OBJECT",
  "NOT_JSON_RPC_2_0",
  "RESPONSE_ID_MISMATCH",
  "ERROR_INVALID",
  "RESPONSE_SHAPE_INVALID",
]);

/** The response class a recorded failure outcome implies for the exchange it ended on, or null. */
function impliedClass(
  kind: CpmmHistoryRequestKind,
  outcome: unknown,
  detail: unknown,
): string | null {
  const page = kind === "PAGE";
  if (page && PARSED_PAGE_OUTCOMES.has(outcome)) return "OK";
  if (page && outcome === "CONTEXT_SLOT_NOT_REACHED") {
    return `RPC_ERROR:${CPMM_MIN_CONTEXT_SLOT_NOT_REACHED}`;
  }
  if (page && outcome === "RPC_ERROR") return typeof detail === "string" ? detail : null;
  if (page && outcome === "MALFORMED_PAGE") return `MALFORMED:${String(detail)}`;
  if (page && TRANSPORT_OUTCOMES.has(outcome)) return outcome as string;
  if (!page && outcome === "CUTOFF_FAILED") {
    if (typeof detail === "string" && detail.startsWith("RPC_ERROR:")) return detail;
    if (TRANSPORT_OUTCOMES.has(detail)) return detail as string;
    if (SCALAR_MALFORMED_REASONS.has(detail)) return `MALFORMED:${String(detail)}`;
  }
  return null;
}

/**
 * Enumeration checks that need no sequential replay, so a non-original payload earlier never
 * hides them: a response followed by a later request must be one the analyzer continues past, and
 * every original response must agree with what the recorded analysis claims about it (cutoff
 * values, page request cursors and records, the final outcome). Codes match the replay's, so a
 * contradiction found both ways is listed once. (A bootstrap's replay always reaches its single
 * exchange, and a cutoff-slot request depends on nothing earlier, so the replay covers both.)
 */
function independentChecks(
  f: Findings,
  operation: "BOOTSTRAP" | "ENUMERATION",
  binding: { poolAddress: string; candidateMint: string },
  requests: Record<string, unknown>[],
  retained: RetainedExchange[],
  recorded: unknown,
): void {
  const bySeq = new Map(retained.map((x) => [x.seq, x] as const));
  const views = new Map<number, ResponseView | null>();
  const viewOf = (x: RetainedExchange) => {
    if (!views.has(x.seq)) views.set(x.seq, responseView(x));
    return views.get(x.seq)!;
  };
  for (const [n, r] of requests.entries()) {
    if (r.disposition !== "CLAIMED") continue;
    const x = bySeq.get(r.dispatchedSeq as number);
    if (x === undefined) continue;
    const v = viewOf(x);
    if (v !== null && n < requests.length - 1 && v.cls !== "OK") {
      f.add("MISMATCH", `EXCHANGE_${x.seq}:RESPONSE_ENDS_ANALYSIS:${v.cls}`);
    }
  }
  if (recorded === null || !isRec(recorded)) return;

  if (operation === "BOOTSTRAP") return; // the bootstrap replay always reaches its one exchange

  const seqs = Array.isArray(recorded.exchangeSeqs) ? (recorded.exchangeSeqs as number[]) : [];
  const consumed = seqs.map((s) => bySeq.get(s)).filter((x): x is RetainedExchange => !!x);
  // The exchange the recorded analysis ended on, against the outcome it records.
  const last = consumed.at(-1);
  if (last !== undefined && seqs.length === consumed.length) {
    const v = viewOf(last);
    const implied = impliedClass(last.kind, recorded.outcome, recorded.detail);
    if (v !== null && implied !== null && v.cls !== implied) {
      f.add("MISMATCH", `EXCHANGE_${last.seq}:RECORDED_OUTCOME_CONTRADICTED`);
    }
  }
  // A bound cutoff: both exchanges against the recorded values.
  const cutoff = recorded.cutoff;
  if (!isRec(cutoff) || !isInt(cutoff.slot)) return;
  const slotX = bySeq.get(cutoff.getSlotSeq as number);
  const slotView = slotX === undefined ? null : viewOf(slotX);
  if (slotX !== undefined && slotView !== null) {
    if (slotView.cls !== "OK" || slotView.scalar !== cutoff.slot) {
      f.add("MISMATCH", `EXCHANGE_${slotX.seq}:RECORDED_CUTOFF_SLOT`);
    }
  }
  const timeX = bySeq.get(cutoff.getBlockTimeSeq as number);
  if (timeX !== undefined) {
    const id = timeX.entry.jsonRpcId;
    if (!isInt(id) || requestDiffers(timeX, cpmmCutoffBlockTimeBody(cutoff.slot, id))) {
      f.add("MISMATCH", `EXCHANGE_${timeX.seq}:REQUEST_NOT_REQUESTED`);
    }
    const timeView = viewOf(timeX);
    if (
      timeView !== null &&
      (timeView.cls !== "OK" ||
        timeView.scalar !== cutoff.blockTimeSec ||
        get(cutoff, "blockTimePayload", "id") !== id ||
        cutoff.retrievedAtMs !== timeX.entry.completedAtMs)
    ) {
      f.add("MISMATCH", `EXCHANGE_${timeX.seq}:RECORDED_CUTOFF_TIME`);
    }
  }
  // Pages: each request body from the recorded cursor, each original page against its records.
  const recordedRecords = Array.isArray(recorded.records)
    ? (recorded.records as Record<string, unknown>[])
    : [];
  const pageRecords = (k: number) =>
    recordedRecords
      .filter((r) => r.page === k)
      .map((r) => ({
        signature: r.signature,
        slot: r.slot,
        blockTime: r.blockTime,
        succeeded: r.succeeded,
        err: r.err,
        position: r.position,
      }));
  const pages = consumed.filter((x) => x.kind === "PAGE");
  for (const [i, x] of pages.entries()) {
    const k = i + 1;
    const before = k === 1 ? undefined : (pageRecords(k - 1).at(-1)?.signature as string);
    const id = x.entry.jsonRpcId;
    if (
      !isInt(id) ||
      requestDiffers(x, cpmmHistoryPageBody(binding.poolAddress, id, cutoff.slot, before))
    ) {
      f.add("MISMATCH", `EXCHANGE_${x.seq}:REQUEST_NOT_REQUESTED`);
    }
    const v = viewOf(x);
    if (v === null || v.cls !== "OK" || v.records === undefined) continue;
    const claimed = pageRecords(k);
    const final = i === pages.length - 1;
    const parsed = final ? v.records.slice(0, claimed.length) : v.records;
    if (!same(parsed, claimed)) f.add("MISMATCH", `EXCHANGE_${x.seq}:RECORDED_PAGE_RECORDS`);
  }
}

// ---------------------------------------------------------------------------------------------
// Verification: dependencies
// ---------------------------------------------------------------------------------------------

function checkAcquisition(
  plan: Record<string, unknown>,
  options: Record<string, unknown> | null,
): CpmmHistoryAcquisitionDependency {
  const operation = plan.operation;
  const notApplicableSlot = operation === "BOOTSTRAP" ? "NOT_APPLICABLE" : "NOT_EVALUATED";
  const read = readAcquisition(options === null ? undefined : options.acquisitionDir);
  if (!("facts" in read)) {
    const digestMismatch =
      read.manifestSha256 !== null &&
      read.manifestSha256 !== get(plan, "dependencies", "acquisitionManifestSha256");
    return {
      status: digestMismatch ? "DIGEST_MISMATCH" : read.status,
      findings: [digestMismatch ? "ACQUISITION_MANIFEST_DIGEST" : read.code],
      manifestSha256: read.manifestSha256,
      derived: null,
      inputConsistency: { binding: "NOT_EVALUATED", acquisitionContextSlot: notApplicableSlot },
    };
  }
  const facts = read.facts;
  const findings: string[] = [];
  let status: CpmmHistoryDependencyStatus = "BOUND";
  if (facts.manifestSha256 !== get(plan, "dependencies", "acquisitionManifestSha256")) {
    status = "DIGEST_MISMATCH";
    findings.push("ACQUISITION_MANIFEST_DIGEST");
  }
  const derived = { binding: facts.binding, contextSlot: facts.contextSlot };
  if (status === "BOUND" && !same(plan.acquisitionDerived, derived)) {
    status = "BINDING_MISMATCH";
    findings.push("ACQUISITION_DERIVED_FACTS");
  }
  const inputs = plan.inputs as Record<string, unknown>;
  const compare = (value: unknown, fact: unknown): CpmmHistoryInputConsistency =>
    value === null ? "INPUT_UNAVAILABLE" : same(value, fact) ? "MATCHES" : "MISMATCH";
  const inputConsistency = {
    binding: compare(inputs.binding, facts.binding),
    acquisitionContextSlot:
      operation === "BOOTSTRAP"
        ? ("NOT_APPLICABLE" as const)
        : compare(inputs.acquisitionContextSlot, facts.contextSlot),
  };
  if (inputConsistency.binding === "MISMATCH") findings.push("INPUT_BINDING_MISMATCH");
  if (inputConsistency.acquisitionContextSlot === "MISMATCH") {
    findings.push("INPUT_ACQUISITION_SLOT_MISMATCH");
  }
  if (status === "BOUND" && findings.length > 0) status = "BINDING_MISMATCH";
  return { status, findings, manifestSha256: facts.manifestSha256, derived, inputConsistency };
}

function checkBootstrap(
  docs: Docs,
  options: Record<string, unknown> | null,
  acquisitionDir: unknown,
): CpmmHistoryBootstrapDependency {
  const plan = docs.get(CPMM_HISTORY_EVIDENCE_FILES.plan)!;
  if (!bootstrapApplies(plan.operation, plan.inputs)) {
    return { status: "NOT_APPLICABLE", findings: [], manifestSha256: null };
  }
  const dir = options === null ? undefined : options.bootstrapDir;
  if (typeof dir !== "string" || !path.isAbsolute(dir)) {
    return {
      status: "MISSING_DEPENDENCY",
      findings: ["BOOTSTRAP_DIRECTORY_NOT_SUPPLIED"],
      manifestSha256: null,
    };
  }
  // The dependency is verified with the same acquisition directory and no further dependency.
  const dependency = inspect(dir, {
    ...(typeof acquisitionDir === "string" ? { acquisitionDir } : {}),
  });
  const v = dependency.result;
  const manifestSha256 = v.manifestSha256;
  if (manifestSha256 === null) {
    return {
      status: "MISSING_DEPENDENCY",
      findings: ["BOOTSTRAP_MANIFEST_UNAVAILABLE"],
      manifestSha256,
    };
  }
  if (manifestSha256 !== get(plan, "dependencies", "bootstrapManifestSha256")) {
    return { status: "DIGEST_MISMATCH", findings: ["BOOTSTRAP_MANIFEST_DIGEST"], manifestSha256 };
  }
  const invalidFindings: string[] = [];
  if (!v.integrity.ok || dependency.docs === null) invalidFindings.push("BOOTSTRAP_INTEGRITY");
  else {
    if (v.operation !== "BOOTSTRAP") invalidFindings.push("BOOTSTRAP_NOT_A_BOOTSTRAP");
    if (v.dependencies?.acquisition.status !== "BOUND")
      invalidFindings.push("BOOTSTRAP_ACQUISITION_NOT_BOUND");
    if (
      get(
        dependency.docs.get(CPMM_HISTORY_EVIDENCE_FILES.plan),
        "dependencies",
        "acquisitionManifestSha256",
      ) !== get(plan, "dependencies", "acquisitionManifestSha256")
    ) {
      invalidFindings.push("BOOTSTRAP_ACQUISITION_DIGEST");
    }
    if (v.bootstrapAnchor.status !== "ESTABLISHED")
      invalidFindings.push("BOOTSTRAP_ANCHOR_NOT_ESTABLISHED");
  }
  if (invalidFindings.length > 0) {
    return { status: "DEPENDENCY_INVALID", findings: invalidFindings, manifestSha256 };
  }
  // Consistency with one session (never proof of it, §11): the claim, the entry and the order.
  const findings: string[] = [];
  const anchor = get(plan, "inputs", "anchor") as Record<string, unknown>;
  const claim = v.bootstrapAnchor.claim as unknown as Record<string, unknown>;
  for (const k of ["signature", "slot", "blockTimeSec", "bootstrapSeq"]) {
    if (!same(anchor[k], claim[k])) findings.push(`BOOTSTRAP_CLAIM:${k}`);
  }
  const recordedEntry = get(docs.get(CPMM_HISTORY_EVIDENCE_FILES.sessionLedger), "bootstrapEntry");
  const theirs = ownedEntry(dependency.docs!, anchor.bootstrapSeq);
  if (theirs === null || !same(theirs, recordedEntry)) findings.push("BOOTSTRAP_LEDGER_ENTRY");
  const bootstrapId = get(theirs, "jsonRpcId");
  const bootstrapSeq = get(theirs, "seq");
  const req = docs.get(CPMM_HISTORY_EVIDENCE_FILES.requests)!;
  for (const r of req.requests as Record<string, unknown>[]) {
    if (!isInt(bootstrapId) || !((r.jsonRpcId as number) > bootstrapId)) {
      findings.push("BOOTSTRAP_ORDER:JSON_RPC_ID");
    }
    if (
      r.dispatchedSeq !== null &&
      !(isInt(bootstrapSeq) && (r.dispatchedSeq as number) > bootstrapSeq)
    ) {
      findings.push("BOOTSTRAP_ORDER:SEQ");
    }
  }
  const unique = [...new Set(findings)];
  return {
    status: unique.length === 0 ? "BOUND" : "BINDING_MISMATCH",
    findings: unique,
    manifestSha256,
  };
}

// ---------------------------------------------------------------------------------------------
// Verification: entry point
// ---------------------------------------------------------------------------------------------

function deepFreezeOwn<T>(v: T): T {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v) && !ArrayBuffer.isView(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreezeOwn((v as Record<string, unknown>)[k]);
  }
  return v;
}

function readOptions(options: unknown): Record<string, unknown> | null {
  if (options === undefined) return null;
  const o = plainRecord(options);
  if (o === null) return null;
  const out: Record<string, unknown> = {};
  for (const k of ["acquisitionDir", "bootstrapDir", "windows"]) {
    const d = getOwnDesc(o, k);
    if (d !== undefined && "value" in d) out[k] = d.value;
  }
  return out;
}

const NOT_EVALUATED_REANALYSIS = {
  status: "NOT_EVALUATED" as const,
  findings: [],
  replayedStep: null,
};

/**
 * Integrity, then (only when it holds) dependencies, reanalysis, usability and the bootstrap
 * anchor; the parsed documents are returned for a dependent bundle's own checks.
 */
function inspect(
  dir: string,
  rawOptions: unknown,
): { result: CpmmHistoryEvidenceVerification; docs: Docs | null } {
  const options = readOptions(rawOptions);
  const problems: string[] = [];
  let manifestSha256: string | null = null;
  let operation: CpmmHistoryEvidenceVerification["operation"] = null;
  const integrityFailure = () => ({
    result: deepFreezeOwn<CpmmHistoryEvidenceVerification>({
      manifestSha256,
      operation,
      integrity: { ok: false, problems: [...problems] },
      dependencies: null,
      reanalysis: { ...NOT_EVALUATED_REANALYSIS, findings: [] },
      usability: { usable: false, reasons: ["INTEGRITY_FAILED"] },
      bootstrapAnchor: { status: "NOT_EVALUATED", reasons: ["INTEGRITY_FAILED"], claim: null },
      windows: null,
      sealedClaims: null,
      flags: CPMM_HISTORY_EVIDENCE_FALSE_FLAGS,
    }),
    docs: null,
  });

  // 1. The directory and the manifest (size checked before reading).
  if (typeof dir !== "string" || !path.isAbsolute(dir)) {
    problems.push("BUNDLE_DIRECTORY_INVALID");
    return integrityFailure();
  }
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) problems.push("BUNDLE_DIRECTORY_INVALID");
  } catch {
    problems.push("BUNDLE_DIRECTORY_MISSING");
  }
  if (problems.length > 0) return integrityFailure();
  const manifestBytes = readBounded(dir, CPMM_HISTORY_EVIDENCE_FILES.manifest, L.maxManifestBytes);
  if (typeof manifestBytes === "string") {
    problems.push(
      manifestBytes.startsWith("MISSING_FILE")
        ? "MANIFEST_MISSING"
        : manifestBytes.startsWith("FILE_TOO_LARGE")
          ? "MANIFEST_TOO_LARGE"
          : `MANIFEST_${manifestBytes.split(":")[0]}`,
    );
    return integrityFailure();
  }
  manifestSha256 = sha256(manifestBytes);
  const parsed = parseStrict(manifestBytes);
  if (!sameKeys(parsed, MANIFEST_KEYS) || !depthWithin(parsed, 8)) {
    problems.push("MANIFEST_SCHEMA_INVALID");
    return integrityFailure();
  }
  const m = parsed as Record<string, unknown>;
  if (m.kind !== CPMM_HISTORY_MANIFEST_KIND) problems.push("MANIFEST_KIND_INVALID");
  if (m.version !== FILE_VERSION) problems.push("MANIFEST_VERSION_UNSUPPORTED");
  if (m.evidenceSchemaVersion !== CPMM_HISTORY_EVIDENCE_SCHEMA_VERSION) {
    problems.push("EVIDENCE_SCHEMA_VERSION_UNSUPPORTED");
  }
  if (typeof m.bundleId !== "string" || !BUNDLE_ID.test(m.bundleId) || /^\.+$/.test(m.bundleId)) {
    problems.push("MANIFEST_BUNDLE_ID_INVALID");
  }
  if (m.operation !== "BOOTSTRAP" && m.operation !== "ENUMERATION") {
    problems.push("MANIFEST_OPERATION_INVALID");
  }
  if (!validVersions(m.componentVersions)) problems.push("MANIFEST_COMPONENT_VERSIONS_INVALID");
  if (!validDependencies(m.dependencies)) problems.push("MANIFEST_DEPENDENCIES_INVALID");
  const maxListed = REQUIRED_FILES.length + L.maxExchanges;
  if (!Array.isArray(m.files) || m.files.length > maxListed) {
    problems.push("MANIFEST_FILES_INVALID");
    return integrityFailure();
  }
  if (problems.length > 0) return integrityFailure();
  operation = m.operation as "BOOTSTRAP" | "ENUMERATION";

  // 2. Entries: schema, confined unique sorted paths, bounded sizes, required files.
  const listed = new Map<string, { bytes: number; sha256: string }>();
  let total = 0;
  let previous = "";
  for (const e of m.files as unknown[]) {
    if (
      !sameKeys(e, ["path", "bytes", "sha256"]) ||
      typeof get(e, "path") !== "string" ||
      !isInt(get(e, "bytes")) ||
      typeof get(e, "sha256") !== "string" ||
      !HEX64.test(get(e, "sha256") as string)
    ) {
      problems.push("MANIFEST_ENTRY_MALFORMED");
      continue;
    }
    const p = get(e, "path") as string;
    const bytes = get(e, "bytes") as number;
    if (!REQUIRED_FILES.includes(p) && !EXCHANGE_FILE.test(p)) {
      problems.push(
        path.win32.isAbsolute(p) || path.posix.isAbsolute(p) || p.split(/[\\/]/).includes("..")
          ? "MANIFEST_PATH_NOT_CONFINED"
          : `MANIFEST_PATH_UNKNOWN:${safeName(p)}`,
      );
      continue;
    }
    if (listed.has(p)) {
      problems.push(`MANIFEST_PATH_DUPLICATE:${p}`);
      continue;
    }
    if (p <= previous) problems.push("MANIFEST_NOT_SORTED");
    previous = p;
    if (bytes > L.maxFileBytes) problems.push(`MANIFEST_FILE_TOO_LARGE:${p}`);
    total += bytes;
    listed.set(p, { bytes, sha256: get(e, "sha256") as string });
  }
  if (total > L.maxTotalBytes) problems.push("MANIFEST_TOTAL_TOO_LARGE");
  for (const f of REQUIRED_FILES) {
    if (!listed.has(f)) problems.push(`REQUIRED_FILE_NOT_LISTED:${f}`);
  }
  if ([...listed.keys()].filter((p) => EXCHANGE_FILE.test(p)).length > L.maxExchanges) {
    problems.push("MANIFEST_TOO_MANY_EXCHANGES");
  }
  if (problems.length > 0) return integrityFailure();

  // 3. The directory tree: no link, special file, unknown directory or unlisted file.
  for (const f of walk(dir, problems)) {
    if (f !== CPMM_HISTORY_EVIDENCE_FILES.manifest && !listed.has(f)) {
      problems.push(`UNLISTED_FILE:${safeName(f)}`);
    }
  }
  if (problems.length > 0) return integrityFailure();

  // 4. Every listed file: confined regular file, size, digest, strict UTF-8 JSON, bounded depth.
  const docs: Docs = new Map();
  for (const [p, entry] of listed) {
    const b = readBounded(dir, p, Math.min(entry.bytes, L.maxFileBytes));
    if (typeof b === "string") {
      problems.push(b.startsWith("FILE_TOO_LARGE") ? `SIZE_MISMATCH:${p}` : b);
      continue;
    }
    if (b.length !== entry.bytes) problems.push(`SIZE_MISMATCH:${p}`);
    else if (sha256(b) !== entry.sha256) problems.push(`HASH_MISMATCH:${p}`);
    else {
      const doc = parseStrict(b);
      if (!isRec(doc)) problems.push(`FILE_NOT_JSON:${p}`);
      else if (!depthWithin(doc, L.maxDocumentDepth)) problems.push(`FILE_TOO_DEEP:${p}`);
      else docs.set(p, doc);
    }
  }
  if (problems.length > 0) return integrityFailure();
  try {
    checkDocuments(docs, listed, m, problems);
  } catch {
    problems.push("EVIDENCE_STRUCTURE_INVALID");
  }
  if (problems.length > 0) return integrityFailure();

  // 5. Separate results over the same parsed, bounded documents; nothing escapes as an exception.
  try {
    const plan = docs.get(CPMM_HISTORY_EVIDENCE_FILES.plan)!;
    const op = docs.get(CPMM_HISTORY_EVIDENCE_FILES.operation)!;
    const report = docs.get(CPMM_HISTORY_EVIDENCE_FILES.report)!;
    const acquisition = checkAcquisition(plan, options);
    const bootstrapDependency = checkBootstrap(docs, options, options?.acquisitionDir);
    const reanalysis = reanalyze(docs);
    const failures = op.failures as string[];

    // Usability: an enumeration only, on its own reproduced evidence, never a recorded flag.
    const reasons: string[] = [];
    if (operation !== "ENUMERATION") reasons.push("NOT_AN_ENUMERATION");
    if (acquisition.status !== "BOUND") reasons.push(`ACQUISITION_${acquisition.status}`);
    if (acquisition.inputConsistency.binding !== "MATCHES") {
      reasons.push(`INPUT_BINDING_${acquisition.inputConsistency.binding}`);
    }
    if (
      operation === "ENUMERATION" &&
      acquisition.inputConsistency.acquisitionContextSlot !== "MATCHES"
    ) {
      reasons.push(`INPUT_ACQUISITION_SLOT_${acquisition.inputConsistency.acquisitionContextSlot}`);
    }
    if (bootstrapDependency.status !== "BOUND" && bootstrapDependency.status !== "NOT_APPLICABLE") {
      reasons.push(`BOOTSTRAP_${bootstrapDependency.status}`);
    }
    if (reanalysis.status !== "REPRODUCED") reasons.push(`REANALYSIS_${reanalysis.status}`);
    const timingUnavailable =
      op.startedAtMs === null ||
      op.decidedAtMs === null ||
      get(plan, "inputs", "deadlineMs") === null;
    if (timingUnavailable) reasons.push("TIMING_UNAVAILABLE");
    if (failures.length > 0) reasons.push("RECORDED_FAILURES");
    if (op.sessionOpenAtDecision !== true) reasons.push("SESSION_NOT_OPEN_AT_DECISION");
    if (operation === "ENUMERATION" && reanalysis.evidence?.usable !== true) {
      reasons.push("REPRODUCED_EVIDENCE_NOT_USABLE");
    }
    const usable = reasons.length === 0;

    // The bootstrap anchor (bootstrap bundles only), from integrity, acquisition and reanalysis.
    const anchorReasons: string[] = [];
    if (acquisition.status !== "BOUND") anchorReasons.push(`ACQUISITION_${acquisition.status}`);
    if (acquisition.inputConsistency.binding !== "MATCHES") {
      anchorReasons.push(`INPUT_BINDING_${acquisition.inputConsistency.binding}`);
    }
    if (reanalysis.status !== "REPRODUCED") anchorReasons.push(`REANALYSIS_${reanalysis.status}`);
    if (reanalysis.bootstrap !== null && reanalysis.bootstrap.outcome !== "BOOTSTRAP_ANCHOR") {
      anchorReasons.push(`BOOTSTRAP_OUTCOME_${reanalysis.bootstrap.outcome}`);
    }
    if (timingUnavailable) anchorReasons.push("TIMING_UNAVAILABLE");
    if (failures.length > 0) anchorReasons.push("RECORDED_FAILURES");
    if (op.sessionOpenAtDecision !== true) anchorReasons.push("SESSION_NOT_OPEN_AT_DECISION");
    const establishedClaim =
      operation === "BOOTSTRAP" &&
      anchorReasons.length === 0 &&
      reanalysis.bootstrap?.outcome === "BOOTSTRAP_ANCHOR"
        ? reanalysis.bootstrap.anchor
        : null;
    const bootstrapAnchor =
      operation !== "BOOTSTRAP"
        ? { status: "NOT_APPLICABLE" as const, reasons: [], claim: null }
        : establishedClaim !== null
          ? {
              status: "ESTABLISHED" as const,
              reasons: [],
              claim: copyJson(establishedClaim) as CpmmAnchorClaim,
            }
          : {
              status: "NOT_ESTABLISHED" as const,
              reasons:
                anchorReasons.length > 0 ? anchorReasons : ["BOOTSTRAP_ANCHOR_NOT_REPRODUCED"],
              claim: null,
            };

    return {
      result: deepFreezeOwn<CpmmHistoryEvidenceVerification>({
        manifestSha256,
        operation,
        integrity: { ok: true, problems: [] },
        dependencies: { acquisition, bootstrap: bootstrapDependency },
        reanalysis: {
          status: reanalysis.status,
          findings: [...reanalysis.findings],
          replayedStep: reanalysis.replayedStep,
        },
        usability: { usable, reasons },
        bootstrapAnchor,
        windows: evaluateWindows(options?.windows, usable ? reanalysis.evidence : null),
        sealedClaims: {
          outcome: copyJson(op.outcome),
          failures: copyJson(op.failures),
          usable: copyJson(op.usable),
          sessionOpenAtDecision: copyJson(op.sessionOpenAtDecision),
          stopReasonAfterDecision: copyJson(
            get(op, "callerObservations", "stopReasonAfterDecision"),
          ),
          reportReanalysis: copyJson(report.reanalysis),
        },
        flags: CPMM_HISTORY_EVIDENCE_FALSE_FLAGS,
      }),
      docs,
    };
  } catch {
    problems.push("EVIDENCE_STRUCTURE_INVALID");
    return integrityFailure();
  }
}

/** Owner windows over the reproduced, usable evidence only; they reconcile nothing. */
function evaluateWindows(
  windows: unknown,
  evidence: CpmmWitnessedHistoryEvidence | null,
): CpmmHistoryWindowEvaluation[] | null {
  if (windows === undefined) return null;
  if (!Array.isArray(windows) || isProxy(windows) || windows.length > L.maxWindows) {
    return [{ windowStartMs: null, windowEndMs: null, result: { status: "WINDOW_INVALID" } }];
  }
  return windows.map((w: unknown) => {
    const start = isRec(w) && !isProxy(w) ? getOwnDesc(w, "windowStartMs")?.value : undefined;
    const end = isRec(w) && !isProxy(w) ? getOwnDesc(w, "windowEndMs")?.value : undefined;
    const startMs = typeof start === "number" ? start : null;
    const endMs = typeof end === "number" ? end : null;
    const result: CpmmHistoryWindowResult =
      evidence === null
        ? { status: "EVIDENCE_NOT_USABLE" }
        : startMs === null || endMs === null
          ? { status: "WINDOW_INVALID" }
          : (copyJson(
              evaluateCpmmHistoryWindow(evidence, { startMs, endMs }),
            ) as CpmmHistoryWindowResult);
    return { windowStartMs: startMs, windowEndMs: endMs, result };
  });
}

/**
 * Verifies one history bundle. Reads only `dir` and the dependency directories in `options`;
 * nothing is resolved from a stored path, the environment or a default location.
 */
export function verifyCpmmHistoryEvidence(
  dir: string,
  options?: CpmmHistoryEvidenceVerificationOptions,
): CpmmHistoryEvidenceVerification {
  return inspect(dir, options).result;
}

/** The history fields observation linkage (stage B) needs, from the same verified documents. */
export interface CpmmHistoryLinkageFields {
  readonly operation: "BOOTSTRAP" | "ENUMERATION";
  /** Of the exact manifest bytes this inspection read and verified. */
  readonly manifestSha256: string;
  readonly acquisitionManifestSha256: string;
  /** The acquisition-derived binding recorded in the plan (integrity-checked, §5). */
  readonly binding: { readonly poolAddress: string; readonly candidateMint: string };
  /** The collector's recorded binding input, or null when it recorded none. */
  readonly inputBinding: { readonly poolAddress: string; readonly candidateMint: string } | null;
  /** The bundle's owned ledger entries with exactly the ledger fields (never `bootstrapEntry`). */
  readonly owned: readonly PaperRequestLedgerEntry[];
  /** The collector's recorded claim (`inputs.anchor`) and its status. */
  readonly anchor: CpmmAnchorClaim | null;
  readonly anchorStatus: "NOT_APPLICABLE" | "NOT_CONSUMED" | "VALID" | "INVALID";
}

/**
 * Read-only: one inspection of a history bundle, returning its verification and, only when
 * integrity holds, frozen copies of the linkage fields from the same parsed and verified documents
 * (nothing is read again). Reads only `dir` and the dependency directories in `options`.
 */
export function readCpmmHistoryEvidenceForLinkage(
  dir: string,
  options?: CpmmHistoryEvidenceVerificationOptions,
): {
  readonly verification: CpmmHistoryEvidenceVerification;
  readonly linkage: CpmmHistoryLinkageFields | null;
} {
  const { result, docs } = inspect(dir, options);
  if (docs === null || !result.integrity.ok || result.manifestSha256 === null) {
    return Object.freeze({ verification: result, linkage: null });
  }
  const plan = docs.get(CPMM_HISTORY_EVIDENCE_FILES.plan)!;
  const ledger = docs.get(CPMM_HISTORY_EVIDENCE_FILES.sessionLedger)!;
  const linkage = deepFreezeOwn({
    operation: plan.operation as CpmmHistoryLinkageFields["operation"],
    manifestSha256: result.manifestSha256,
    acquisitionManifestSha256: get(plan, "dependencies", "acquisitionManifestSha256") as string,
    binding: copyJson(
      get(plan, "acquisitionDerived", "binding"),
    ) as CpmmHistoryLinkageFields["binding"],
    inputBinding: copyJson(
      get(plan, "inputs", "binding"),
    ) as CpmmHistoryLinkageFields["inputBinding"],
    owned: copyJson(ledger.owned) as PaperRequestLedgerEntry[],
    anchor: copyJson(get(plan, "inputs", "anchor")) as CpmmAnchorClaim | null,
    anchorStatus: get(plan, "inputs", "anchorStatus") as CpmmHistoryLinkageFields["anchorStatus"],
  });
  return Object.freeze({ verification: result, linkage });
}
