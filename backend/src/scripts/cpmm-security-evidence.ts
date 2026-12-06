/**
 * Step 7 Stage 4b: CPMM security evidence sealing and read-only verification (offline; unwired).
 *
 * Contract: `docs/research-planning/cpmm-security-evidence-sealing-step7-stage4b-contract.md`.
 * For one CPMM pool and candidate mint at a supplied decision time `D`, under `PAPER_SIMULATION`:
 *
 * - `captureCpmmSecurityExchange` copies one observed exchange (no URL, method or headers).
 * - `buildCpmmSecurityEvaluationInput` turns owned raw exchanges into the exact Stage 4a input; the
 *   run and the verifier use the same builder.
 * - `sealCpmmSecurityEvidence` (synchronous) validates, classifies, sanitizes, renders and
 *   residue-scans every file before the bundle directory exists, then writes exclusively, the
 *   manifest last. It never evaluates.
 * - `verifyCpmmSecurityEvidence` (asynchronous, read-only) checks integrity, retention and
 *   transport, reconstructs the raw exchanges from retained original bytes, recomputes through the
 *   unchanged Stage 4a context and compares the result with the recorded runtime claim.
 *
 * Boundaries: no requests, sockets, timers, clock, environment or credential-file reads. Credentials
 * come only from the seal input. Nothing writes outside `<projectRoot>/data/research/cpmm-security`.
 * `securityRequirementsComplete` stays literal `false` (T3 open); every qualification and admission
 * flag stays `false`. Target, `D`, slot floor and session lane limits are recorded as supplied.
 *
 * Ported, not imported (sources unchanged): `boundedGraph`, `hasDuplicateJsonKeys`, the payload
 * scrubber, the decoded-base64 tuple scan, `loadFile`, `safeDirectory` and `safeAncestors` from
 * `scripts/cpmm-pool-acquisition-evidence.ts`. The tuple scan is extended here only (§10).
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { types } from "node:util";
import { z } from "zod";

import {
  CPMM_PAPER_SECURITY_SCOPE,
  CPMM_T3_REQUIREMENT_POLICY_V1,
  evaluateCpmmPaperSecurityContext,
  isCpmmT3RequirementPolicy,
  type CpmmPaperSecurityParams,
  type CpmmPaperSecurityResult,
} from "../candidate-scanner/CpmmPaperSecurityContext.js";
import { PAPER_SECURITY_CONTEXT_POLICY } from "../candidate-scanner/PaperCandidateSecurityContext.js";
import {
  MIN_SOLANA_RPC_PACING_MS,
  PAPER_REQUEST_LANES,
  type PaperRequestExchangeEvidence,
  type PaperRequestLane,
  type PaperRequestLedgerEntry,
} from "../candidate-scanner/PaperRequestSession.js";
import {
  CPMM_LP_EVIDENCE_POLICY,
  CPMM_LP_METHOD,
  CPMM_LP_POLICY_ID,
  CPMM_LP_UPSTREAM_COMMIT,
  checkCpmmEvaluationInputs,
} from "../candidate-scanner/RaydiumCpmmLpEvidence.js";
import {
  EVIDENCE_SANITIZER_LIMITS,
  deriveEvidenceEndpointDetection,
  deriveEvidenceSecrets,
  type EvidenceEndpointDetection,
  sanitizeEvidenceBytes,
  type EvidenceSanitizeScope,
} from "./evidence-credential-sanitizer.js";

// ---------------------------------------------------------------------------------------------
// Fixed labels, files and bounds
// ---------------------------------------------------------------------------------------------

export type CpmmSecurityComponent = "LP_BATCH" | "MINT_ACCOUNT" | "RUGCHECK" | "BUNDLER";
const COMPONENTS = ["LP_BATCH", "MINT_ACCOUNT", "RUGCHECK", "BUNDLER"] as const;
const SLOT_KEYS = Object.freeze({
  LP_BATCH: "lp",
  MINT_ACCOUNT: "mintAccount",
  RUGCHECK: "rugCheck",
  BUNDLER: "bundler",
} as const);
const RPC_COMPONENTS: ReadonlySet<CpmmSecurityComponent> = new Set(["LP_BATCH", "MINT_ACCOUNT"]);

export const CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS = Object.freeze([
  "data",
  "research",
  "cpmm-security",
] as const);

export const CPMM_SECURITY_EVIDENCE_FILES = Object.freeze({
  plan: "security-plan.json",
  ledger: "session-ledger.json",
  lpAccounts: "lp-accounts.json",
  runtimeClaims: "runtime-claims.json",
  report: "report.json",
  manifest: "security-manifest.json",
  exchangesDirectory: "exchanges",
  exchanges: Object.freeze({
    LP_BATCH: "exchanges/lp-batch.json",
    MINT_ACCOUNT: "exchanges/mint-account.json",
    RUGCHECK: "exchanges/rugcheck.json",
    BUNDLER: "exchanges/bundler.json",
  } as const),
} as const);
const F = CPMM_SECURITY_EVIDENCE_FILES;
const FIXED_FILES = [F.plan, F.ledger, F.lpAccounts, F.runtimeClaims, F.report] as const;

/** Accepted purpose labels (owner `SECURITY`); the last three are the accepted loader's. */
export const CPMM_SECURITY_PURPOSES = Object.freeze({
  LP_BATCH: "CPMM_LP_SECURITY_BATCH",
  MINT_ACCOUNT: "CANDIDATE_MINT_ACCOUNT",
  RUGCHECK: "RUGCHECK_REPORT",
  BUNDLER: "SOLANA_TRACKER_BUNDLERS",
} as const);
const SECURITY_PURPOSE_COMPONENT = new Map<string, CpmmSecurityComponent>(
  COMPONENTS.map((c) => [CPMM_SECURITY_PURPOSES[c], c]),
);
const COMPONENT_LANES = Object.freeze({
  LP_BATCH: "SOLANA_RPC",
  MINT_ACCOUNT: "SOLANA_RPC",
  RUGCHECK: "RUGCHECK",
  BUNDLER: "SOLANA_TRACKER",
} as const satisfies Record<CpmmSecurityComponent, PaperRequestLane>);
const ENDPOINTS = Object.freeze({
  LP_BATCH: Object.freeze({ method: "POST", endpointLabel: "SOLANA_RPC" }),
  MINT_ACCOUNT: Object.freeze({ method: "POST", endpointLabel: "SOLANA_RPC" }),
  RUGCHECK: Object.freeze({
    method: "GET",
    endpointLabel: "RUGCHECK_API",
    pathTemplate: "/v1/tokens/{mint}/report",
  }),
  BUNDLER: Object.freeze({
    method: "GET",
    endpointLabel: "SOLANA_TRACKER_API",
    pathTemplate: "/tokens/{mint}/bundlers",
  }),
} as const);
const RESPONSE_CLASSES = Object.freeze({
  LP_BATCH: "RPC_BASE64_ACCOUNTS",
  MINT_ACCOUNT: "RPC_JSON_PARSED_ACCOUNT",
  RUGCHECK: "PROVIDER_JSON",
  BUNDLER: "PROVIDER_JSON",
} as const);
type ResponseClass = (typeof RESPONSE_CLASSES)[CpmmSecurityComponent];

export const CPMM_SECURITY_EVIDENCE_LIMITS = Object.freeze({
  maxExchanges: 4,
  maxLedgerEntries: 4096,
  maxBodyBytes: EVIDENCE_SANITIZER_LIMITS.maxPayloadBytes,
  maxRequestBodyChars: 64 * 1024,
  maxFileBytes: EVIDENCE_SANITIZER_LIMITS.maxPayloadBytes,
  maxManifestBytes: 64 * 1024,
  maxBundleBytes: 64 * 1024 * 1024,
  maxInputBytes: 64 * 1024 * 1024,
  maxInputNodes: 262_144,
  maxInputDepth: 32,
  maxInputStringChars: 64 * 1024,
  maxDocumentNodes: 500_000,
  maxDocumentDepth: 64,
  maxFileNodes: 262_144,
  maxFileDepth: 32,
  maxBase64Candidates: 4096,
  maxBase64DecodedBytes: 4 * 1024 * 1024,
  minBase64CandidateChars: 8,
} as const);
const LIM = CPMM_SECURITY_EVIDENCE_LIMITS;

export const CPMM_SECURITY_EVIDENCE_FALSE_FLAGS = Object.freeze({
  qualificationEligible: false,
  admissionEligible: false,
  strategyAdmissionEligible: false,
  replayableCaptureEstablished: false,
  decisionTimeProvenanceEstablished: false,
  targetProvenanceEstablished: false,
  isCryptographicCompletenessEstablished: false,
  isProductionCompletenessEstablished: false,
} as const);

const PROVENANCE_LABELS = Object.freeze({
  target: "SUPPLIED_TARGET",
  decisionTimeMs: "SUPPLIED_DECISION_TIME",
  minimumContextSlot: "SUPPLIED_SLOT_FLOOR",
  sessionLanes: "SUPPLIED_SESSION_LIMITS",
} as const);

const KINDS = Object.freeze({
  plan: "CPMM_SECURITY_PLAN",
  ledger: "CPMM_SECURITY_SESSION_LEDGER",
  exchange: "CPMM_SECURITY_EXCHANGE",
  lpAccounts: "CPMM_SECURITY_LP_ACCOUNTS",
  runtimeClaims: "CPMM_SECURITY_RUNTIME_CLAIMS",
  report: "CPMM_SECURITY_REPORT",
  manifest: "CPMM_SECURITY_MANIFEST",
} as const);
const FILE_VERSION = 1;
const EVIDENCE_SCHEMA_VERSION = 1;
/**
 * T3 (`cpmm-t3-provider-requirements-step7-contract.md` §11): schema 2 carries the recognized
 * requirement policy, a claim with the provider metrics and the capture ledger read at `D`. Schema
 * 1 bundles keep every file, field and check exactly as before.
 */
const EVIDENCE_SCHEMA_VERSION_T3 = 2;
/**
 * T3 revision 4 (`cpmm-t3-provider-response-url-detection-step7-contract.md` §5): schema 3 is
 * schema 2 (requirement policy, claim with metrics, capture ledger, storage withholding) plus the
 * recognized provider-response detection policy. Schemas 1 and 2 keep their meaning.
 */
const EVIDENCE_SCHEMA_VERSION_T3_DETECTION = 3;
export const CPMM_SECURITY_EVIDENCE_SCHEMA_VERSIONS = Object.freeze({
  WITHOUT_POLICY: EVIDENCE_SCHEMA_VERSION,
  T3_POLICY: EVIDENCE_SCHEMA_VERSION_T3,
  T3_POLICY_WITH_DETECTION: EVIDENCE_SCHEMA_VERSION_T3_DETECTION,
} as const);
type EvidenceSchemaVersion = 1 | 2 | 3;
/** Schemas 2 and 3 carry every T3 requirement-policy rule. */
const hasT3Policy = (v: EvidenceSchemaVersion): boolean =>
  v === EVIDENCE_SCHEMA_VERSION_T3 || v === EVIDENCE_SCHEMA_VERSION_T3_DETECTION;

/** T3 revision 4 §3.1: the one recognized provider-response detection policy. */
export const CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1 = Object.freeze({
  id: "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
  scope: Object.freeze(["RUGCHECK", "BUNDLER"] as const),
  configuredUrlDetection: "ENDPOINT_PREFIX",
  otherSecretDetection: "LEADING_8_CHARACTERS",
  redaction: "UNCHANGED",
} as const);
const detectionPolicySchema = z
  .object({
    id: z.literal(CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1.id),
    scope: z.tuple([z.literal("RUGCHECK"), z.literal("BUNDLER")]),
    configuredUrlDetection: z.literal("ENDPOINT_PREFIX"),
    otherSecretDetection: z.literal("LEADING_8_CHARACTERS"),
    redaction: z.literal("UNCHANGED"),
  })
  .strict();
/** Exactly the recognized detection policy (a subset, superset or changed value is not). */
export function isCpmmT3ProviderResponseDetectionPolicy(value: unknown): boolean {
  try {
    return detectionPolicySchema.safeParse(JSON.parse(JSON.stringify(value))).success;
  } catch {
    return false;
  }
}

/**
 * The secrets one scan uses: the derived list, and (schema 3 provider responses only) the explicit
 * endpoint detection for the configured URLs (revision 4 §3.2, §4.1).
 */
interface ScanSecrets {
  readonly list: readonly string[];
  readonly detection?: EvidenceEndpointDetection;
}

type ComponentVersionKey =
  | "lpEvidence"
  | "securityContext"
  | "acceptedSecurityContext"
  | "mintParser"
  | "poolStateAdapter"
  | "requestSession"
  | "sanitizer"
  | "securityEvidence";

/**
 * `POOL_LP_MINT_SEED` at `states/pool.rs:8` of raydium-cp-swap
 * `b3187ae53a1b95a201f855a59024a12ca8f5b51a`. Stage 4a keeps its own copy private; this pinned
 * literal is recorded, never used to evaluate, and its drift is caught by a test (§5.2).
 */
export const CPMM_LP_MINT_SEED_PINNED = "pool_lp_mint";

/**
 * Stage 4a codes decided before any response body is read (§9.4). Each set is a contract with Stage
 * 4a's rule order; a test pins that every code gives the same component result for any body.
 * `INVALID_RETRIEVAL_TIME` is not listed: the CPMM wrapper only passes a positive retrieval time.
 */
const WRAPPER_TIMING_CODES = [
  "EVIDENCE_MISSING",
  "COMPLETION_TIME_MISSING",
  "RETRIEVAL_TIMES_INVALID",
  "RETRIEVAL_TIME_MISMATCH",
  "FUTURE_DATED_EVIDENCE",
  "COMPLETED_AFTER_DECISION",
  "STALE_RETRIEVAL_EVIDENCE",
] as const;
export const CPMM_SECURITY_METADATA_DECIDED_CODES = Object.freeze({
  LP_BATCH: Object.freeze([
    "EVIDENCE_MISSING",
    "RETRIEVAL_TIMES_INVALID",
    "FUTURE_DATED_EVIDENCE",
    "COMPLETED_AFTER_DECISION",
    "STALE_RETRIEVAL_EVIDENCE",
    "INVALID_TRANSPORT_METADATA",
    "INVALID_REQUEST_METADATA",
    "REQUEST_NOT_OK",
    "RESPONSE_INCOMPLETE",
  ] as const),
  MINT_ACCOUNT: Object.freeze([
    ...WRAPPER_TIMING_CODES,
    "REQUEST_IDENTITY_MISMATCH",
    "INVALID_TRANSPORT_METADATA",
    "INVALID_REQUEST_METADATA",
    "REQUEST_NOT_OK",
    "RESPONSE_INCOMPLETE",
  ] as const),
  RUGCHECK: Object.freeze([
    ...WRAPPER_TIMING_CODES,
    "REQUEST_IDENTITY_MISMATCH",
    "REQUEST_NOT_OK",
    "RESPONSE_INCOMPLETE",
  ] as const),
  BUNDLER: Object.freeze([
    ...WRAPPER_TIMING_CODES,
    "REQUEST_IDENTITY_MISMATCH",
    "REQUEST_NOT_OK",
    "RESPONSE_INCOMPLETE",
  ] as const),
});
const METADATA_SETS: Readonly<Record<CpmmSecurityComponent, ReadonlySet<string>>> = {
  LP_BATCH: new Set(CPMM_SECURITY_METADATA_DECIDED_CODES.LP_BATCH),
  MINT_ACCOUNT: new Set(CPMM_SECURITY_METADATA_DECIDED_CODES.MINT_ACCOUNT),
  RUGCHECK: new Set(CPMM_SECURITY_METADATA_DECIDED_CODES.RUGCHECK),
  BUNDLER: new Set(CPMM_SECURITY_METADATA_DECIDED_CODES.BUNDLER),
};

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

class Refused extends Error {}
function reject(code: string): never {
  throw new Refused(code);
}
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const ownValue = (o: unknown, key: string): unknown =>
  o !== null && typeof o === "object" && !types.isProxy(o) && !types.isUint8Array(o)
    ? (Object.getOwnPropertyDescriptor(o, key)?.value as unknown)
    : undefined;
const getByteLength = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  "byteLength",
)!.get!;
const byteLength = (a: Uint8Array) => getByteLength.call(a) as number;
const getBackingBuffer = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  "buffer",
)!.get!;

function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  if (types.isUint8Array(value)) return value;
  seen.add(value);
  for (const inner of Object.values(value)) deepFreeze(inner, seen);
  return Object.freeze(value);
}

/** Owned byte copy of a genuine, non-shared Uint8Array (no getters or proxies invoked). */
function copyBytes(value: unknown, max: number): Buffer | null {
  if (!types.isUint8Array(value) || types.isProxy(value)) return null;
  const backing: unknown = getBackingBuffer.call(value);
  if (types.isSharedArrayBuffer(backing)) return null;
  const n = byteLength(value);
  if (n > max) return null;
  const own = Buffer.alloc(n);
  Uint8Array.prototype.set.call(own, value);
  return own;
}

/** Sorted-key JSON with BigInt tagged (§5.2); every number must be finite and not `-0`. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const inner = (value as Record<string, unknown>)[key];
      if (inner !== undefined) out[key] = sortKeys(inner);
    }
    return out;
  }
  if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
    reject("UNENCODED_NUMBER");
  }
  return value;
}
const canonicalJson = (value: unknown): string => JSON.stringify(sortKeys(value));
const sameJson = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const renderFile = (value: unknown): string => `${JSON.stringify(sortKeys(value), null, 2)}\n`;

// ---------------------------------------------------------------------------------------------
// Evaluator constants (§5.2)
// ---------------------------------------------------------------------------------------------

const BIGINT_DECIMAL = /^-?(0|[1-9][0-9]{0,38})$/;

/** Canonical JSON form of a constant; anything not representable is an error. */
function canonicalConstant(value: unknown, depth = 0): unknown {
  if (depth > 16) throw new Error("EVALUATOR_CONSTANTS_INVALID");
  if (typeof value === "bigint") {
    const decimal = value.toString();
    if (!BIGINT_DECIMAL.test(decimal)) throw new Error("EVALUATOR_CONSTANTS_INVALID");
    return { $bigint: decimal };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new Error("EVALUATOR_CONSTANTS_INVALID");
    }
    return value;
  }
  if (typeof value === "string" || typeof value === "boolean" || value === null) return value;
  if (value === undefined || typeof value !== "object" || types.isProxy(value)) {
    throw new Error("EVALUATOR_CONSTANTS_INVALID");
  }
  if (Array.isArray(value)) return value.map((v) => canonicalConstant(v, depth + 1));
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error("EVALUATOR_CONSTANTS_INVALID");
  const out: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new Error("EVALUATOR_CONSTANTS_INVALID");
  }
  for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !Object.hasOwn(d, "value")) throw new Error("EVALUATOR_CONSTANTS_INVALID");
    out[key] = canonicalConstant(d.value as unknown, depth + 1);
  }
  return out;
}

/** JSON-parsed recorded constants, normalized (sorted keys) for byte comparison. */
function normalizedJson(value: unknown): string | null {
  try {
    return canonicalJson(value);
  } catch {
    return null;
  }
}

function buildEvaluatorConstants(): Readonly<Record<string, unknown>> | null {
  try {
    const canonical = canonicalConstant({
      lpMethod: CPMM_LP_METHOD,
      lpPolicyId: CPMM_LP_POLICY_ID,
      lpUpstreamCommit: CPMM_LP_UPSTREAM_COMMIT,
      lpEvidencePolicy: CPMM_LP_EVIDENCE_POLICY,
      securityContextPolicy: PAPER_SECURITY_CONTEXT_POLICY,
      securityScope: CPMM_PAPER_SECURITY_SCOPE,
      lpMintSeed: CPMM_LP_MINT_SEED_PINNED,
      lpMintSeedSource: "PINNED_LITERAL",
    });
    return deepFreeze(canonical as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** The canonical evaluator constants, or `null` when they could not be encoded at module load. */
export const CPMM_SECURITY_EVALUATOR_CONSTANTS: Readonly<Record<string, unknown>> | null =
  buildEvaluatorConstants();
const CONSTANTS_JSON =
  CPMM_SECURITY_EVALUATOR_CONSTANTS === null
    ? null
    : canonicalJson(CPMM_SECURITY_EVALUATOR_CONSTANTS);

// ---------------------------------------------------------------------------------------------
// Bounded input graph (ported from the acquisition sealer; `undefined` leaves allowed)
// ---------------------------------------------------------------------------------------------

function boundedGraph(value: unknown, copy = false): unknown {
  let nodes = 0;
  let bytes = 0;
  const ancestors = new Set<object>();
  const charge = (n: number) => {
    bytes += n;
    if (bytes > LIM.maxInputBytes) reject("STRUCTURE_LIMIT");
  };
  const visit = (v: unknown, depth: number): unknown => {
    if (++nodes > LIM.maxInputNodes || depth > LIM.maxInputDepth) reject("STRUCTURE_LIMIT");
    if (typeof v === "string") {
      if (v.length > LIM.maxInputStringChars) reject("STRUCTURE_LIMIT");
      charge(Buffer.byteLength(v));
      return v;
    }
    if (v === null || v === undefined || typeof v === "boolean" || typeof v === "number") return v;
    if (typeof v !== "object" || types.isProxy(v) || ancestors.has(v)) {
      reject("UNSUPPORTED_STRUCTURE");
    }
    if (types.isUint8Array(v)) {
      const backing: unknown = getBackingBuffer.call(v);
      if (types.isSharedArrayBuffer(backing)) reject("UNSUPPORTED_STRUCTURE");
      const n = byteLength(v);
      if (n > LIM.maxBodyBytes) reject("STRUCTURE_LIMIT");
      charge(n);
      if (!copy) return v;
      const own = Buffer.alloc(n);
      Uint8Array.prototype.set.call(own, v);
      return own;
    }
    const array = Array.isArray(v);
    const proto: unknown = Object.getPrototypeOf(v);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      reject("UNSUPPORTED_STRUCTURE");
    }
    ancestors.add(v);
    const length = array ? ownValue(v, "length") : undefined;
    if (typeof length === "number" && length > LIM.maxInputNodes) reject("STRUCTURE_LIMIT");
    const keys = Reflect.ownKeys(v);
    if (keys.length > LIM.maxInputNodes || (array && length !== keys.length - 1)) {
      reject("STRUCTURE_LIMIT");
    }
    const out: Record<string, unknown> | unknown[] = array
      ? []
      : (Object.create(null) as Record<string, unknown>);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (array && key === "length") continue;
      if (
        typeof key !== "string" ||
        key.length > 128 ||
        ["__proto__", "constructor", "prototype", "toJSON"].includes(key) ||
        (array && key !== String(i))
      ) {
        reject("UNSUPPORTED_STRUCTURE");
      }
      charge(Buffer.byteLength(key));
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (!d || !Object.hasOwn(d, "value")) reject("UNSUPPORTED_STRUCTURE");
      const item = visit(d.value as unknown, depth + 1);
      if (copy) (out as Record<string, unknown>)[key] = item;
    }
    ancestors.delete(v);
    return copy ? out : v;
  };
  return visit(value, 0);
}

// ---------------------------------------------------------------------------------------------
// JSON documents (response bodies, request bodies and bundle files)
// ---------------------------------------------------------------------------------------------

/** JSON.parse keeps the last duplicate key; a document with duplicates is ambiguous. */
function hasDuplicateJsonKeys(text: string): boolean {
  const stack: (Set<string> | null)[] = [];
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\]]/gs;
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
    if (token === "{") stack.push(new Set());
    else if (token === "[") stack.push(null);
    else if (token === "}" || token === "]") stack.pop();
    else {
      const keys = stack.at(-1);
      if (!keys) continue;
      let i = match.index + token.length;
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (text[i] !== ":") continue;
      const key = JSON.parse(token) as string;
      if (keys.has(key)) return true;
      keys.add(key);
    }
  }
  return false;
}

function withinBounds(value: unknown, maxNodes: number, maxDepth: number): boolean {
  let nodes = 0;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (++nodes > maxNodes || depth > maxDepth) return false;
    if (v !== null && typeof v === "object") {
      for (const inner of Object.values(v)) stack.push([inner, depth + 1]);
    }
  }
  return true;
}

/** Strict UTF-8 JSON without duplicate keys, within bounds; otherwise `null`. Deterministic. */
function parseJsonBytes(
  bytes: Uint8Array,
  maxNodes: number = LIM.maxDocumentNodes,
  maxDepth: number = LIM.maxDocumentDepth,
): { readonly value: unknown } | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  try {
    if (hasDuplicateJsonKeys(text)) return null;
    const value: unknown = JSON.parse(text);
    return withinBounds(value, maxNodes, maxDepth) ? { value } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Request bodies (§6.1, I4)
// ---------------------------------------------------------------------------------------------

const lpRequestBody = (id: number | string, keys: readonly string[], floor: number): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getMultipleAccounts",
    params: [keys, { commitment: "confirmed", encoding: "base64", minContextSlot: floor }],
  });
const mintRequestBody = (id: number | string, mint: string): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getAccountInfo",
    params: [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
  });

type RequestIdentity =
  | { readonly component: "LP_BATCH"; readonly keys: readonly [string, string, string, string] }
  | { readonly component: "MINT_ACCOUNT"; readonly mint: string };

/** I4: the body must equal the body regenerated from the entry's JSON-RPC id, its keys and the floor. */
function parseRpcRequest(
  component: CpmmSecurityComponent,
  body: string | null,
  jsonRpcId: unknown,
  floor: number,
): RequestIdentity | null {
  if (body === null || body.length > LIM.maxRequestBodyChars) return null;
  if (
    !isNonNegativeSafeInteger(jsonRpcId) &&
    !(typeof jsonRpcId === "string" && jsonRpcId !== "")
  ) {
    return null;
  }
  const parsed = parseJsonBytes(Buffer.from(body, "utf8"), 64, 8);
  if (parsed === null || !isRecord(parsed.value)) return null;
  const params = parsed.value.params;
  if (!Array.isArray(params) || params.length !== 2) return null;
  const first: unknown = params[0];
  if (component === "LP_BATCH") {
    if (!Array.isArray(first) || first.length !== 4 || !first.every((k) => typeof k === "string")) {
      return null;
    }
    const keys = [...first] as [string, string, string, string];
    if (body !== lpRequestBody(jsonRpcId, keys, floor)) return null;
    return { component, keys };
  }
  if (component === "MINT_ACCOUNT") {
    if (typeof first !== "string") return null;
    if (body !== mintRequestBody(jsonRpcId, first)) return null;
    return { component, mint: first };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Capture (§3.2)
// ---------------------------------------------------------------------------------------------

/** Owned copy of one observed exchange. No URL, method or headers. */
export interface CpmmSecurityRawExchange {
  readonly component: CpmmSecurityComponent;
  readonly entry: PaperRequestLedgerEntry;
  /** JSON-RPC body; null for the two GET providers. */
  readonly requestBody: string | null;
  readonly bodyState: "COMPLETE" | "PARTIAL_OVERFLOW" | "NOT_READ";
  /** Owned copy of the bytes the session retained. */
  readonly body: Uint8Array | null;
  readonly observedBodyBytes: number | null;
  readonly maxResponseBytes: number;
}
export type CpmmSecurityComponentSlot =
  | CpmmSecurityRawExchange
  | { readonly absent: "NOT_REQUESTED" | "DECLINED" };
export interface CpmmSecurityRawEvidence {
  readonly lp: CpmmSecurityComponentSlot;
  readonly mintAccount: CpmmSecurityComponentSlot;
  readonly rugCheck: CpmmSecurityComponentSlot;
  readonly bundler: CpmmSecurityComponentSlot;
}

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

/**
 * Synchronous. Checks the method for the component (POST for RPC, GET for providers) and the
 * evidence's types, then copies the entry and body. The observer's object is read through own data
 * properties only and is never mutated or frozen.
 */
export function captureCpmmSecurityExchange(
  component: CpmmSecurityComponent,
  observed: PaperRequestExchangeEvidence,
):
  | { readonly ok: true; readonly exchange: CpmmSecurityRawExchange }
  | { readonly ok: false; readonly code: string } {
  const fail = (reason: string) => ({ ok: false as const, code: `CAPTURE_REFUSED:${reason}` });
  if (!(COMPONENTS as readonly unknown[]).includes(component)) return fail("COMPONENT_INVALID");
  const supplied: unknown = observed;
  if (!isRecord(supplied) || types.isProxy(supplied)) return fail("EVIDENCE_INVALID");
  const method = ownValue(supplied, "method");
  if (method !== ENDPOINTS[component].method) return fail("METHOD_MISMATCH");
  const entrySupplied = ownValue(supplied, "entry");
  if (!isRecord(entrySupplied) || types.isProxy(entrySupplied)) return fail("ENTRY_INVALID");
  const entry: Record<string, unknown> = {};
  for (const field of LEDGER_FIELDS) {
    const value = ownValue(entrySupplied, field);
    if (
      value !== null &&
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      return fail("ENTRY_INVALID");
    }
    entry[field] = value;
  }
  const requestBody = ownValue(supplied, "requestBody");
  if (RPC_COMPONENTS.has(component)) {
    if (typeof requestBody !== "string") return fail("REQUEST_BODY_MISSING");
    if (requestBody.length > LIM.maxRequestBodyChars) return fail("REQUEST_BODY_TOO_LARGE");
  } else if (requestBody !== null) {
    return fail("REQUEST_BODY_UNEXPECTED");
  }
  const bodyState = ownValue(supplied, "bodyState");
  if (bodyState !== "COMPLETE" && bodyState !== "PARTIAL_OVERFLOW" && bodyState !== "NOT_READ") {
    return fail("BODY_STATE_INVALID");
  }
  const bodySupplied = ownValue(supplied, "body");
  let body: Buffer | null = null;
  if (bodySupplied !== null) {
    body = copyBytes(bodySupplied, LIM.maxBodyBytes);
    if (body === null) return fail("BODY_INVALID");
  }
  const observedBodyBytes = ownValue(supplied, "observedBodyBytes");
  if (observedBodyBytes !== null && typeof observedBodyBytes !== "number") {
    return fail("OBSERVED_BYTES_INVALID");
  }
  const maxResponseBytes = ownValue(supplied, "maxResponseBytes");
  if (typeof maxResponseBytes !== "number") return fail("RESPONSE_LIMIT_INVALID");
  return {
    ok: true,
    exchange: Object.freeze({
      component,
      entry: Object.freeze(entry) as unknown as PaperRequestLedgerEntry,
      requestBody: requestBody as string | null,
      bodyState,
      body,
      observedBodyBytes,
      maxResponseBytes,
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Shared builder (§7)
// ---------------------------------------------------------------------------------------------

export interface CpmmSecurityBuilderInput {
  readonly target: { readonly poolAddress: string; readonly candidateMint: string };
  readonly decisionTimeMs: number;
  readonly minimumContextSlot: number;
  readonly evidence: CpmmSecurityRawEvidence;
  /**
   * T3 (V4 only): the requirement policy passed through to Stage 4a, and the `SECURITY` entries of
   * the ledger captured at `D`, from which each component's `completedAtCapture` is derived. Both
   * absent for V3 (today's input, unchanged).
   */
  readonly requirementPolicy?: unknown;
  readonly captureLedger?: readonly CpmmSecurityCaptureEntry[];
}

/** T3 §7.2: one capture-ledger entry as sealed (no JSON-RPC id). */
export interface CpmmSecurityCaptureEntry {
  readonly seq: number;
  readonly lane: PaperRequestLane;
  readonly owner: string;
  readonly purpose: string;
  readonly requestedIdentity: string;
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number | null;
  readonly httpStatus: number | null;
  readonly bodyComplete: boolean;
  readonly error: string | null;
}
export const CPMM_SECURITY_CAPTURE_FIELDS = Object.freeze([
  "seq",
  "lane",
  "owner",
  "purpose",
  "requestedIdentity",
  "dispatchedAtMs",
  "completedAtMs",
  "httpStatus",
  "bodyComplete",
  "error",
] as const);

/** The sealed capture-ledger form of a ledger entry: exactly the capture fields. */
export function projectCpmmSecurityCaptureEntry(
  entry: PaperRequestLedgerEntry | CpmmSecurityCaptureEntry,
): CpmmSecurityCaptureEntry {
  const record = entry as unknown as Record<string, unknown>;
  return Object.fromEntries(
    CPMM_SECURITY_CAPTURE_FIELDS.map((f) => [f, record[f]]),
  ) as unknown as CpmmSecurityCaptureEntry;
}

/** T3 §7.2: complete by `D` means complete in the capture ledger, at or before `D`. */
export function cpmmCompletedAtCapture(
  captureLedger: readonly CpmmSecurityCaptureEntry[],
  seq: unknown,
  decisionTimeMs: number,
): boolean {
  const capture = captureLedger.find((e) => e.seq === seq);
  return (
    capture !== undefined &&
    capture.completedAtMs !== null &&
    capture.completedAtMs <= decisionTimeMs
  );
}

/**
 * T3 §7.2 rule 3: a final ledger entry must equal its capture entry, or be the legitimate
 * transition of an entry pending at capture (same dispatch fields, pending form at capture,
 * completed at or after `D`, an HTTP status seen at capture unchanged). Returns the failed check,
 * or `null` when the pair is consistent.
 */
export function checkCpmmCaptureLedgerTransition(
  capture: CpmmSecurityCaptureEntry,
  final: CpmmSecurityCaptureEntry | PaperRequestLedgerEntry,
  decisionTimeMs: number,
): string | null {
  const projected = projectCpmmSecurityCaptureEntry(final);
  if (sameJson(capture, projected)) return null;
  for (const f of [
    "seq",
    "lane",
    "owner",
    "purpose",
    "requestedIdentity",
    "dispatchedAtMs",
  ] as const) {
    if (capture[f] !== projected[f]) return "DISPATCH_CHANGED";
  }
  if (capture.completedAtMs !== null) return "COMPLETED_AT_CAPTURE_CHANGED";
  if (capture.bodyComplete !== false || capture.error !== null) return "PENDING_FORM";
  if (
    projected.completedAtMs === null ||
    !Number.isSafeInteger(projected.completedAtMs) ||
    projected.completedAtMs < decisionTimeMs
  ) {
    return "COMPLETED_BEFORE_DECISION";
  }
  if (capture.httpStatus !== null && capture.httpStatus !== projected.httpStatus) {
    return "STATUS_CHANGED";
  }
  return null;
}
export type CpmmSecurityRequestIdentityCheck = "MATCHES" | "MISMATCH" | "NOT_APPLICABLE";
export type CpmmSecurityBuilderResult =
  | {
      readonly ok: true;
      readonly params: CpmmPaperSecurityParams;
      readonly preconditions: {
        readonly lpRequestIdentity: CpmmSecurityRequestIdentityCheck;
        readonly mintRequestIdentity: CpmmSecurityRequestIdentityCheck;
      };
    }
  | { readonly ok: false; readonly code: string };

const isAbsentSlot = (slot: unknown): slot is { absent: "NOT_REQUESTED" | "DECLINED" } =>
  isRecord(slot) && (slot.absent === "NOT_REQUESTED" || slot.absent === "DECLINED");

/** The body as Stage 4a receives it: parsed JSON when complete, otherwise `null`. */
function builderBody(exchange: CpmmSecurityRawExchange, unavailable: boolean): unknown {
  if (unavailable || exchange.bodyState !== "COMPLETE" || exchange.body === null) return null;
  const parsed = parseJsonBytes(exchange.body);
  return parsed === null ? null : parsed.value;
}

/** Shared by the exported builder and the verifier (which marks unavailable bodies). */
function buildEvaluationInput(
  input: CpmmSecurityBuilderInput,
  unavailable: ReadonlySet<CpmmSecurityComponent>,
  omitted: ReadonlySet<CpmmSecurityComponent> = new Set(),
): CpmmSecurityBuilderResult {
  if (!isRecord(input) || !isRecord(input.evidence) || !isRecord(input.target)) {
    return { ok: false, code: "BUILDER_INPUT_INVALID" };
  }
  const { poolAddress, candidateMint } = input.target;
  const floor = input.minimumContextSlot;
  const evidence: Record<string, unknown> = {};
  const withPolicy = input.requirementPolicy !== undefined;
  const captureLedger = withPolicy && Array.isArray(input.captureLedger) ? input.captureLedger : [];
  let lpRequestIdentity: CpmmSecurityRequestIdentityCheck = "NOT_APPLICABLE";
  let mintRequestIdentity: CpmmSecurityRequestIdentityCheck = "NOT_APPLICABLE";
  for (const component of COMPONENTS) {
    const slot: unknown = input.evidence[SLOT_KEYS[component]];
    if (isAbsentSlot(slot) || omitted.has(component)) continue;
    if (!isRecord(slot) || slot.component !== component || !isRecord(slot.entry)) {
      return { ok: false, code: `BUILDER_EXCHANGE_INVALID:${component}` };
    }
    const exchange = slot as unknown as CpmmSecurityRawExchange;
    const entry = exchange.entry;
    const completedAtCapture = withPolicy
      ? cpmmCompletedAtCapture(captureLedger, entry.seq, input.decisionTimeMs)
      : undefined;
    const timing = {
      dispatchedAtMs: entry.dispatchedAtMs,
      completedAtMs: entry.completedAtMs,
      ...(completedAtCapture === undefined ? {} : { completedAtCapture }),
    };
    const bodyComplete = entry.bodyComplete === true && exchange.bodyState === "COMPLETE";
    const body = builderBody(exchange, unavailable.has(component));
    if (component === "LP_BATCH") {
      const request = parseRpcRequest(component, exchange.requestBody, entry.jsonRpcId, floor);
      if (request === null || request.component !== "LP_BATCH") {
        return { ok: false, code: `REQUEST_STRUCTURE_INVALID:${component}` };
      }
      lpRequestIdentity = entry.requestedIdentity === request.keys[0] ? "MATCHES" : "MISMATCH";
      evidence.lp = {
        requestedAddresses: [...request.keys],
        expectedRequestId: entry.jsonRpcId,
        dispatchedAtMs: entry.dispatchedAtMs,
        completedAtMs: entry.completedAtMs,
        httpStatus: entry.httpStatus,
        bodyComplete,
        response: body,
      };
      if (completedAtCapture !== undefined) evidence.lpCompletedAtCapture = completedAtCapture;
    } else if (component === "MINT_ACCOUNT") {
      const request = parseRpcRequest(component, exchange.requestBody, entry.jsonRpcId, floor);
      if (request === null || request.component !== "MINT_ACCOUNT") {
        return { ok: false, code: `REQUEST_STRUCTURE_INVALID:${component}` };
      }
      mintRequestIdentity = entry.requestedIdentity === request.mint ? "MATCHES" : "MISMATCH";
      evidence.mintAccount = {
        evidence: {
          requestedMint: entry.requestedIdentity,
          retrievedAtMs: entry.dispatchedAtMs,
          httpStatus: entry.httpStatus,
          bodyComplete,
          expectedRequestId: entry.jsonRpcId,
          response: body,
        },
        timing,
      };
    } else {
      if (exchange.requestBody !== null) {
        return { ok: false, code: `REQUEST_STRUCTURE_INVALID:${component}` };
      }
      evidence[SLOT_KEYS[component]] = {
        evidence: {
          requestedMint: entry.requestedIdentity,
          retrievedAtMs: entry.dispatchedAtMs,
          httpStatus: entry.httpStatus,
          bodyComplete,
          payload: body,
        },
        timing,
      };
    }
  }
  return {
    ok: true,
    params: {
      executionContext: "PAPER_SIMULATION",
      target: { poolAddress, candidateMint },
      decisionTimeMs: input.decisionTimeMs,
      minimumContextSlot: floor,
      evidence: evidence as CpmmPaperSecurityParams["evidence"],
      ...(withPolicy ? { requirementPolicy: input.requirementPolicy } : {}),
    },
    preconditions: { lpRequestIdentity, mintRequestIdentity },
  };
}

/**
 * Synchronous, pure and deterministic: the exact Stage 4a input built from owned raw exchanges.
 * Times, status and bodies come only from the exchanges. Never mutates or freezes its input.
 */
export function buildCpmmSecurityEvaluationInput(
  input: CpmmSecurityBuilderInput,
): CpmmSecurityBuilderResult {
  return buildEvaluationInput(input, new Set());
}

// ---------------------------------------------------------------------------------------------
// Runtime claim projection (§8.3)
// ---------------------------------------------------------------------------------------------

const safeInt = z.number().int().safe();
const nonNegInt = safeInt.nonnegative();
const posInt = safeInt.positive();
const codeText = z.string().min(1).max(256);
const timingProvenance = z
  .object({ dispatchedAtMs: safeInt, completedAtMs: safeInt, retrievalAgeMs: safeInt })
  .strict();
const authorityClaim = z
  .object({
    status: codeText,
    code: codeText.nullable(),
    passed: z.boolean(),
    provenance: timingProvenance
      .extend({ slot: safeInt, tokenProgram: z.string().max(64) })
      .strict()
      .nullable(),
  })
  .strict();
const providerClaim = z
  .object({
    status: codeText,
    code: codeText.nullable(),
    available: z.boolean(),
    provenance: timingProvenance.nullable(),
  })
  .strict();
const claimSchema = z
  .object({
    status: codeText,
    target: z
      .object({
        poolAddress: z.string().max(64).nullable(),
        candidateMint: z.string().max(64).nullable(),
      })
      .strict(),
    decisionTimeMs: safeInt.nullable(),
    minimumContextSlot: safeInt.nullable(),
    lp: z
      .object({
        status: codeText,
        code: codeText.nullable(),
        satisfied: z.boolean(),
        bindingCodes: z.array(codeText).max(16),
        facts: z
          .object({
            poolLpSupply: z.string().max(64),
            lpMintSupply: z.string().max(64),
            initialUnmintedLp: z.string().max(64),
            issued: z.string().max(64).nullable(),
            burned: z.string().max(64).nullable(),
            lpMintDecimals: safeInt,
            lpMintAuthority: z.string().max(64),
            lpMintFreezeAuthority: z.null(),
          })
          .strict()
          .nullable(),
        provenance: z
          .object({
            contextSlot: safeInt,
            requestId: z.union([safeInt, z.string().max(128)]),
            dispatchedAtMs: safeInt,
            completedAtMs: safeInt,
            retrievalAgeMs: safeInt,
            httpStatus: safeInt,
          })
          .strict()
          .nullable(),
      })
      .strict(),
    mintAuthority: authorityClaim,
    freezeAuthority: authorityClaim,
    tokenProgram: z
      .object({
        status: codeText,
        code: codeText.nullable(),
        passed: z.boolean(),
        program: z.string().max(64).nullable(),
      })
      .strict(),
    rugCheck: providerClaim,
    bundler: providerClaim,
    aggregate: z
      .object({
        scope: codeText,
        lpAndAuthoritiesSatisfied: z.boolean(),
        rugCheckRequirement: codeText,
        bundlerRequirement: codeText,
        securityRequirementsComplete: z.boolean(),
        outstanding: z.array(codeText).max(8),
      })
      .strict(),
  })
  .strict();
/** T3 §3.1: schema 2 claim; the V3 claim above is unchanged. */
const nullableFinite = z.number().finite().nullable();
const requirementPolicySchema = z
  .object({
    id: z.literal(CPMM_T3_REQUIREMENT_POLICY_V1.id),
    rugCheck: z.literal("REQUIRED"),
    bundler: z.literal("REQUIRED"),
    rugCheckFields: z.tuple([
      z.literal("holdersCount"),
      z.literal("hasDangerRisk"),
      z.literal("rugScore"),
      z.literal("top10HolderPct"),
    ]),
    bundlerFields: z.tuple([z.literal("bundlerPct")]),
    thresholds: z.literal("STRATEGY_INTEGRATION"),
  })
  .strict();
const claimSchemaV2 = claimSchema.extend({
  rugCheck: providerClaim
    .extend({
      metrics: z
        .object({
          rugScore: nullableFinite,
          hasDangerRisk: z.boolean().nullable(),
          top10HolderPct: nullableFinite,
          holdersCount: nullableFinite,
        })
        .strict(),
    })
    .strict(),
  bundler: providerClaim
    .extend({ bundlerPct: nullableFinite, currentHoldingPct: nullableFinite })
    .strict(),
  aggregate: z
    .object({
      scope: codeText,
      lpAndAuthoritiesSatisfied: z.boolean(),
      rugCheckRequirement: z.literal("REQUIRED"),
      bundlerRequirement: z.literal("REQUIRED"),
      securityRequirementsComplete: z.boolean(),
      outstanding: z.array(codeText).max(0),
      policy: requirementPolicySchema,
      requirementCodes: z.array(codeText).max(8),
    })
    .strict(),
});
/** The schema 1 claim (V3) or, with the T3 policy, the schema 2 claim (V4). */
export type CpmmSecurityRuntimeClaim = z.infer<typeof claimSchema> | z.infer<typeof claimSchemaV2>;
export type CpmmSecurityRuntimeClaimV2 = z.infer<typeof claimSchemaV2>;
const claimSchemaFor = (version: EvidenceSchemaVersion) =>
  hasT3Policy(version) ? claimSchemaV2 : claimSchema;

/** Pure fixed projection of a Stage 4a result; used by the sealer and the verifier. */
export function projectCpmmSecurityRuntimeClaim(
  result: CpmmPaperSecurityResult,
): CpmmSecurityRuntimeClaim {
  const timing = (p: {
    dispatchedAtMs: number;
    completedAtMs: number;
    retrievalAgeMs: number;
  }) => ({
    dispatchedAtMs: p.dispatchedAtMs,
    completedAtMs: p.completedAtMs,
    retrievalAgeMs: p.retrievalAgeMs,
  });
  const authority = (part: CpmmPaperSecurityResult["mintAuthority"]) => ({
    status: part.status,
    code: part.code,
    passed: part.passed,
    provenance:
      part.provenance === null
        ? null
        : {
            ...timing(part.provenance),
            slot: part.provenance.accepted.slot,
            tokenProgram: part.provenance.accepted.tokenProgram,
          },
  });
  const provider = (
    part: CpmmPaperSecurityResult["rugCheck"] | CpmmPaperSecurityResult["bundler"],
  ) => ({
    status: part.status,
    code: part.code,
    available: part.available,
    provenance: part.provenance === null ? null : timing(part.provenance),
  });
  const lpResult = result.lp.result;
  const facts = lpResult?.facts ?? null;
  const provenance = lpResult?.provenance ?? null;
  const v1 = projectV1();
  const aggregate = result.aggregate;
  if (!("policy" in aggregate)) return v1;
  // T3 §3.1 (schema 2): the provider values and the policy outcome, `null` where absent.
  const metrics = result.rugCheck.metrics;
  const value = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
  return {
    ...v1,
    rugCheck: {
      ...provider(result.rugCheck),
      metrics: {
        rugScore: value(metrics?.rugScore),
        hasDangerRisk: value(metrics?.hasDangerRisk),
        top10HolderPct: value(metrics?.top10HolderPct),
        holdersCount: value(metrics?.holdersCount),
      },
    },
    bundler: {
      ...provider(result.bundler),
      bundlerPct: value(result.bundler.bundlerPct),
      currentHoldingPct: value(result.bundler.currentHoldingPct),
    },
    aggregate: {
      scope: aggregate.scope,
      lpAndAuthoritiesSatisfied: aggregate.lpAndAuthoritiesSatisfied,
      rugCheckRequirement: aggregate.rugCheckRequirement,
      bundlerRequirement: aggregate.bundlerRequirement,
      securityRequirementsComplete: aggregate.securityRequirementsComplete,
      outstanding: [],
      policy: {
        ...aggregate.policy,
        rugCheckFields: [...aggregate.policy.rugCheckFields],
        bundlerFields: [...aggregate.policy.bundlerFields],
      },
      requirementCodes: [...aggregate.requirementCodes],
    },
  } as unknown as CpmmSecurityRuntimeClaimV2;
  function projectV1(): z.infer<typeof claimSchema> {
    return {
      status: result.status,
      target: {
        poolAddress: result.target.poolAddress,
        candidateMint: result.target.candidateMint,
      },
      decisionTimeMs: result.decisionTimeMs,
      minimumContextSlot: result.minimumContextSlot,
      lp: {
        status: result.lp.status,
        code: result.lp.code,
        satisfied: result.lp.satisfied,
        bindingCodes: [...result.lp.bindingCodes],
        facts:
          facts === null
            ? null
            : {
                poolLpSupply: facts.poolLpSupply,
                lpMintSupply: facts.lpMintSupply,
                initialUnmintedLp: facts.initialUnmintedLp,
                issued: facts.issued,
                burned: facts.burned,
                lpMintDecimals: facts.lpMintDecimals,
                lpMintAuthority: facts.lpMintAuthority,
                lpMintFreezeAuthority: facts.lpMintFreezeAuthority,
              },
        provenance:
          provenance === null
            ? null
            : {
                contextSlot: provenance.contextSlot,
                requestId: provenance.requestId,
                dispatchedAtMs: provenance.dispatchedAtMs,
                completedAtMs: provenance.completedAtMs,
                retrievalAgeMs: provenance.retrievalAgeMs,
                httpStatus: provenance.httpStatus,
              },
      },
      mintAuthority: authority(result.mintAuthority),
      freezeAuthority: authority(result.freezeAuthority),
      tokenProgram: {
        status: result.tokenProgram.status,
        code: result.tokenProgram.code,
        passed: result.tokenProgram.passed,
        program: result.tokenProgram.program,
      },
      rugCheck: provider(result.rugCheck),
      bundler: provider(result.bundler),
      aggregate: {
        scope: result.aggregate.scope,
        lpAndAuthoritiesSatisfied: result.aggregate.lpAndAuthoritiesSatisfied,
        rugCheckRequirement: result.aggregate.rugCheckRequirement,
        bundlerRequirement: result.aggregate.bundlerRequirement,
        securityRequirementsComplete: result.aggregate.securityRequirementsComplete,
        outstanding: [...result.aggregate.outstanding],
      },
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Transport, identity and ledger rules (§6.2-§6.5)
// ---------------------------------------------------------------------------------------------

type LaneLimits = Readonly<
  Record<PaperRequestLane, { pacingMs: number; maxResponseBytes: number }>
>;
type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

interface TransportView {
  readonly component: CpmmSecurityComponent;
  readonly entry: LedgerEntry;
  readonly bodyState: string;
  /** Original length of the retained body; null when no body was retained. */
  readonly bodyBytes: number | null;
  readonly observedBodyBytes: number | null;
  readonly maxResponseBytes: number;
  readonly overflowExcessBytes: number | null;
}

/** T1-T7 on original counts, in rule order. */
function transportViolations(view: TransportView, lanes: LaneLimits): string[] {
  const out: string[] = [];
  const { entry, bodyBytes, observedBodyBytes: observed, maxResponseBytes: max } = view;
  const excess = view.overflowExcessBytes;
  const laneLimit = lanes[entry.lane]?.maxResponseBytes;
  if (!isPositiveSafeInteger(max) || typeof laneLimit !== "number" || max > laneLimit) {
    out.push("T1");
  }
  if (
    view.bodyState !== "COMPLETE" &&
    view.bodyState !== "PARTIAL_OVERFLOW" &&
    view.bodyState !== "NOT_READ"
  ) {
    out.push("T2");
  } else if (view.bodyState === "COMPLETE") {
    const ok =
      bodyBytes !== null &&
      isNonNegativeSafeInteger(observed) &&
      observed === bodyBytes &&
      isPositiveSafeInteger(max) &&
      observed <= max &&
      excess === null &&
      entry.bodyComplete === true &&
      entry.httpStatus !== null &&
      entry.error === null;
    if (!ok) out.push("T3");
  } else if (view.bodyState === "PARTIAL_OVERFLOW") {
    const ok =
      bodyBytes !== null &&
      isPositiveSafeInteger(max) &&
      bodyBytes === max &&
      isPositiveSafeInteger(observed) &&
      observed > max &&
      excess === observed - max &&
      excess >= 1 &&
      entry.bodyComplete === false &&
      entry.error === "RESPONSE_TOO_LARGE" &&
      entry.httpStatus !== null;
    if (!ok) out.push("T4");
  } else {
    const ok =
      bodyBytes === null &&
      observed === null &&
      excess === null &&
      entry.bodyComplete === false &&
      entry.error !== null;
    if (!ok) out.push("T5");
  }
  if (!isPositiveSafeInteger(entry.completedAtMs)) out.push("T6");
  if (
    entry.httpStatus !== null &&
    !(Number.isSafeInteger(entry.httpStatus) && entry.httpStatus >= 100 && entry.httpStatus <= 599)
  ) {
    out.push("T7");
  }
  return out;
}

export interface CpmmSecurityMissingTiming {
  readonly code: string;
  readonly predecessorSeq: number;
  readonly successorSeq: number;
  readonly lane: PaperRequestLane;
  /** An owned entry is the predecessor or the successor. */
  readonly ownedInvolved: boolean;
  readonly components: readonly CpmmSecurityComponent[];
}

interface ChronologyEntry {
  readonly seq: number;
  readonly lane: PaperRequestLane;
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number | null;
}

/** L1-L5 on every retained entry (owned and unrelated), in the order the ledger records them. */
function chronologyFindings(
  entries: readonly ChronologyEntry[],
  lanes: LaneLimits,
  owned: ReadonlyMap<number, CpmmSecurityComponent>,
): { contradictions: string[]; missingTiming: CpmmSecurityMissingTiming[] } {
  const contradictions: string[] = [];
  const missingTiming: CpmmSecurityMissingTiming[] = [];
  entries.forEach((e, i) => {
    if (e.seq !== i + 1) contradictions.push(`MISMATCH:LEDGER_L5:${e.seq}`);
    else if (i > 0 && e.dispatchedAtMs < entries[i - 1]!.dispatchedAtMs) {
      contradictions.push(`MISMATCH:LEDGER_L5:${e.seq}`);
    }
    if (e.completedAtMs !== null && e.completedAtMs < e.dispatchedAtMs) {
      contradictions.push(`MISMATCH:LEDGER_L4:${e.seq}`);
    }
  });
  const bySeq = [...entries].sort((a, b) => a.seq - b.seq);
  for (const lane of PAPER_REQUEST_LANES) {
    const onLane = bySeq.filter((e) => e.lane === lane);
    const pacing = Math.max(
      lanes[lane]?.pacingMs ?? 0,
      lane === "SOLANA_RPC" ? MIN_SOLANA_RPC_PACING_MS : 0,
    );
    for (let i = 1; i < onLane.length; i++) {
      const prev = onLane[i - 1]!;
      const next = onLane[i]!;
      if (next.dispatchedAtMs - prev.dispatchedAtMs < pacing) {
        contradictions.push(`MISMATCH:LEDGER_L1:${next.seq}`);
      }
      if (prev.completedAtMs === null) {
        const components = [owned.get(prev.seq), owned.get(next.seq)].filter(
          (c): c is CpmmSecurityComponent => c !== undefined,
        );
        missingTiming.push({
          code: `SERIALIZATION_UNDETERMINED:${prev.seq}`,
          predecessorSeq: prev.seq,
          successorSeq: next.seq,
          lane,
          ownedInvolved: components.length > 0,
          components,
        });
      } else if (next.dispatchedAtMs < prev.completedAtMs) {
        contradictions.push(`MISMATCH:LEDGER_L2:${next.seq}`);
      }
    }
  }
  return { contradictions, missingTiming };
}

// ---------------------------------------------------------------------------------------------
// Credential handling (§10)
// ---------------------------------------------------------------------------------------------

const ENCODING_LABELS: ReadonlySet<string> = new Set([
  "base64",
  "base58",
  "base64+zstd",
  "binary",
  "jsonParsed",
]);
const JSON_SCOPE: EvidenceSanitizeScope = { partial: false, parseJson: true };
const BINARY_SCOPE: EvidenceSanitizeScope = { partial: false, parseJson: false };

const payloadSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("NOT_CAPTURED") }).strict(),
  z
    .object({
      state: z.literal("WITHHELD"),
      originalBytes: nonNegInt.max(LIM.maxBodyBytes),
      originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z
    .object({
      state: z.enum(["ORIGINAL", "REDACTED"]),
      originalBytes: nonNegInt.max(LIM.maxBodyBytes),
      originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
      storedBytes: nonNegInt.max(2 * LIM.maxBodyBytes + 4096),
      storedSha256: z.string().regex(/^[a-f0-9]{64}$/),
      encoding: z.enum(["base64", "utf8"]),
      stored: z.string().max(4 * LIM.maxBodyBytes),
    })
    .strict(),
]);
type Payload = z.infer<typeof payloadSchema>;
type PayloadState = Payload["state"];

const withheldPayload = (data: Uint8Array): Payload => ({
  state: "WITHHELD",
  originalBytes: data.length,
  originalSha256: sha(data),
});

function scrub(data: Uint8Array, secrets: ScanSecrets, scope: EvidenceSanitizeScope): Payload {
  const result =
    secrets.detection === undefined
      ? sanitizeEvidenceBytes(data, secrets.list, scope)
      : sanitizeEvidenceBytes(data, secrets.list, scope, secrets.detection);
  if (result.status === "WITHHELD") return withheldPayload(data);
  return {
    state: result.redacted ? "REDACTED" : "ORIGINAL",
    originalBytes: result.originalBytes,
    originalSha256: result.originalSha256,
    storedBytes: result.storedBytes,
    storedSha256: result.storedSha256,
    encoding: result.encoding,
    stored: result.stored,
  };
}

export type CpmmSecurityHandling =
  | "RETAINED"
  | "REDACTED"
  | "NOT_CAPTURED"
  | "WITHHELD_PARTIAL_BODY"
  | "WITHHELD_NOT_JSON"
  | "WITHHELD_OPAQUE_ENCODING"
  | "WITHHELD_OPAQUE_SHAPE"
  | "WITHHELD_DECODED_CREDENTIAL"
  | "WITHHELD_BASE64_STRING_CREDENTIAL"
  | "WITHHELD_SCAN_INCONCLUSIVE"
  | "WITHHELD_SANITIZER"
  | "WITHHELD_STORAGE_LIMIT";
const HANDLING_VALUES = [
  "RETAINED",
  "REDACTED",
  "NOT_CAPTURED",
  "WITHHELD_PARTIAL_BODY",
  "WITHHELD_NOT_JSON",
  "WITHHELD_OPAQUE_ENCODING",
  "WITHHELD_OPAQUE_SHAPE",
  "WITHHELD_DECODED_CREDENTIAL",
  "WITHHELD_BASE64_STRING_CREDENTIAL",
  "WITHHELD_SCAN_INCONCLUSIVE",
  "WITHHELD_SANITIZER",
  "WITHHELD_STORAGE_LIMIT",
] as const;

const isTuple = (v: unknown): v is [string, string] =>
  Array.isArray(v) &&
  v.length === 2 &&
  typeof v[0] === "string" &&
  typeof v[1] === "string" &&
  ENCODING_LABELS.has(v[1]);

const isBase64Char = (c: number): boolean =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47;

/**
 * Strict canonical base64 decode, or `null`: standard alphabet, `=` padding only at the end, length
 * a multiple of 4, and re-encoding equal to the input. A linear scan (no regular expression), so a
 * multi-megabyte string cannot exhaust the stack.
 */
function decodeCanonicalBase64(text: string): Buffer | null {
  const n = text.length;
  if (n % 4 !== 0) return null;
  const pad = n > 0 && text[n - 1] === "=" ? (text[n - 2] === "=" ? 2 : 1) : 0;
  for (let i = 0; i < n - pad; i++) if (!isBase64Char(text.charCodeAt(i))) return null;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? bytes : null;
}

const decodedClean = (bytes: Uint8Array, secrets: ScanSecrets): boolean =>
  bytes.length === 0 || scrub(bytes, secrets, BINARY_SCOPE).state === "ORIGINAL";

/** Numeric-only `error.data`: a plain object whose values are finite numbers, booleans or null. */
const isNumericOnlyObject = (v: unknown): boolean =>
  isRecord(v) &&
  Object.values(v).every(
    (x) => x === null || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)),
  );

/** Transparent jsonParsed mint data: exactly `{ program, parsed, space }`. */
const isJsonParsedAccountData = (v: unknown): boolean =>
  isRecord(v) &&
  Object.keys(v).length === 3 &&
  typeof v.program === "string" &&
  "parsed" in v &&
  isNonNegativeSafeInteger(v.space);

/**
 * §10.2: opaque positions per response class. Returns a withholding reason, or null when every
 * opaque position is a canonical base64 tuple whose decoded bytes are clean.
 */
function opaqueFailure(
  responseClass: ResponseClass,
  doc: unknown,
  secrets: ScanSecrets,
): CpmmSecurityHandling | null {
  const tuple = (v: [string, string]): CpmmSecurityHandling | null => {
    if (v[1] !== "base64") return "WITHHELD_OPAQUE_ENCODING";
    const bytes = decodeCanonicalBase64(v[0]);
    if (bytes === null) return "WITHHELD_OPAQUE_ENCODING";
    return decodedClean(bytes, secrets) ? null : "WITHHELD_DECODED_CREDENTIAL";
  };
  const rpc = responseClass !== "PROVIDER_JSON";
  const walk = (v: unknown, at: readonly string[]): CpmmSecurityHandling | null => {
    if (Array.isArray(v)) {
      if (isTuple(v)) return tuple(v);
      for (const item of v) {
        const r = walk(item, [...at, "[]"]);
        if (r) return r;
      }
      return null;
    }
    if (!isRecord(v)) return null;
    for (const [key, item] of Object.entries(v)) {
      const here = [...at, key];
      if (rpc && key === "data") {
        const pathText = here.join(".");
        if (pathText === "error.data" && isNumericOnlyObject(item)) continue;
        if (
          responseClass === "RPC_JSON_PARSED_ACCOUNT" &&
          pathText === "result.value.data" &&
          isJsonParsedAccountData(item)
        ) {
          const r = walk((item as Record<string, unknown>).parsed, [...here, "parsed"]);
          if (r) return r;
          continue;
        }
        if (isTuple(item)) {
          const r = tuple(item);
          if (r) return r;
          continue;
        }
        return "WITHHELD_OPAQUE_SHAPE";
      }
      const r = walk(item, here);
      if (r) return r;
    }
    return null;
  };
  return walk(doc, []);
}

/**
 * §10.3: one pass over every key and string value outside encoded tuples. Canonical padded base64
 * strings of at least 8 characters are decoded once and scanned; decoded output is never decoded
 * again. Over 4,096 candidates or 4 MiB decoded is inconclusive.
 */
function base64StringFailure(doc: unknown, secrets: ScanSecrets): CpmmSecurityHandling | null {
  const candidates: Buffer[] = [];
  let decodedBytes = 0;
  let inconclusive = false;
  const consider = (text: string) => {
    if (inconclusive || text.length < LIM.minBase64CandidateChars) return;
    const bytes = decodeCanonicalBase64(text);
    if (bytes === null) return;
    decodedBytes += bytes.length;
    if (
      candidates.length + 1 > LIM.maxBase64Candidates ||
      decodedBytes > LIM.maxBase64DecodedBytes
    ) {
      inconclusive = true;
      return;
    }
    candidates.push(bytes);
  };
  const walk = (v: unknown) => {
    if (inconclusive) return;
    if (typeof v === "string") consider(v);
    else if (Array.isArray(v)) {
      if (isTuple(v)) return;
      for (const item of v) walk(item);
    } else if (isRecord(v)) {
      for (const [key, item] of Object.entries(v)) {
        consider(key);
        walk(item);
      }
    }
  };
  walk(doc);
  if (inconclusive) return "WITHHELD_SCAN_INCONCLUSIVE";
  for (const bytes of candidates) {
    if (!decodedClean(bytes, secrets)) return "WITHHELD_BASE64_STRING_CREDENTIAL";
  }
  return null;
}

/** §10.1-§10.3 for one response body. */
function classifyResponse(
  component: CpmmSecurityComponent,
  body: Buffer | null,
  bodyState: string,
  secrets: ScanSecrets,
): { payload: Payload; handling: CpmmSecurityHandling } {
  if (body === null) return { payload: { state: "NOT_CAPTURED" }, handling: "NOT_CAPTURED" };
  const withhold = (handling: CpmmSecurityHandling) => ({
    payload: withheldPayload(body),
    handling,
  });
  if (bodyState !== "COMPLETE") return withhold("WITHHELD_PARTIAL_BODY");
  const responseClass = RESPONSE_CLASSES[component];
  const structural = (doc: unknown): CpmmSecurityHandling | null =>
    opaqueFailure(responseClass, doc, secrets) ?? base64StringFailure(doc, secrets);
  const parsed = parseJsonBytes(body);
  if (parsed === null) return withhold("WITHHELD_NOT_JSON");
  const first = structural(parsed.value);
  if (first) return withhold(first);
  const payload = scrub(body, secrets, JSON_SCOPE);
  if (payload.state === "WITHHELD") return withhold("WITHHELD_SANITIZER");
  if (payload.state === "REDACTED") {
    const again = parseJsonBytes(Buffer.from(payload.stored, payload.encoding));
    if (again === null) return withhold("WITHHELD_NOT_JSON");
    const second = structural(again.value);
    if (second) return withhold(second);
    return { payload, handling: "REDACTED" };
  }
  return { payload, handling: "RETAINED" };
}

const handlingAgrees = (state: PayloadState, handling: CpmmSecurityHandling): boolean =>
  state === "ORIGINAL"
    ? handling === "RETAINED"
    : state === "REDACTED"
      ? handling === "REDACTED"
      : state === "NOT_CAPTURED"
        ? handling === "NOT_CAPTURED"
        : handling.startsWith("WITHHELD_");

// ---------------------------------------------------------------------------------------------
// LP account index (§4 `lp-accounts.json`)
// ---------------------------------------------------------------------------------------------

const LP_POSITIONS = ["POOL", "VAULT0", "VAULT1", "LP_MINT"] as const;

/** Derived identically at sealing and verification from ORIGINAL request and response bytes only. */
function deriveLpAccounts(
  present: boolean,
  keys: readonly string[] | null,
  response: Uint8Array | null,
): unknown {
  const base = { kind: KINDS.lpAccounts, version: FILE_VERSION };
  if (!present) return { ...base, lpComponent: "ABSENT", contextSlot: null, accounts: [] };
  if (keys === null) {
    return { ...base, lpComponent: "REQUEST_NOT_RETAINED", contextSlot: null, accounts: [] };
  }
  const unavailable = (reason: string) => ({
    ...base,
    lpComponent: "EXCHANGE",
    contextSlot: null,
    accounts: LP_POSITIONS.map((position, i) => ({
      position,
      requestedAddress: keys[i],
      state: "NOT_AVAILABLE",
      reason,
    })),
  });
  if (response === null) return unavailable("RESPONSE_NOT_RETAINED_ORIGINAL");
  const parsed = parseJsonBytes(response);
  const result = parsed !== null && isRecord(parsed.value) ? parsed.value.result : undefined;
  const value = isRecord(result) ? result.value : undefined;
  if (!Array.isArray(value) || value.length !== 4) return unavailable("RESPONSE_NOT_ACCOUNT_SET");
  const context = isRecord(result) ? result.context : undefined;
  const slot = isRecord(context) ? context.slot : undefined;
  return {
    ...base,
    lpComponent: "EXCHANGE",
    contextSlot: isNonNegativeSafeInteger(slot) ? slot : null,
    accounts: LP_POSITIONS.map((position, i) => {
      const account: unknown = value[i];
      const requestedAddress = keys[i];
      if (account === null) {
        return { position, requestedAddress, state: "NOT_AVAILABLE", reason: "ACCOUNT_NOT_FOUND" };
      }
      const data = isRecord(account) ? account.data : undefined;
      const bytes = isTuple(data) && data[1] === "base64" ? decodeCanonicalBase64(data[0]) : null;
      if (
        !isRecord(account) ||
        typeof account.owner !== "string" ||
        account.owner.length > 64 ||
        !isNonNegativeSafeInteger(account.lamports) ||
        typeof account.executable !== "boolean" ||
        bytes === null
      ) {
        return {
          position,
          requestedAddress,
          state: "NOT_AVAILABLE",
          reason: "ACCOUNT_FIELDS_INVALID",
        };
      }
      return {
        position,
        requestedAddress,
        state: "AVAILABLE",
        owner: account.owner,
        lamports: account.lamports,
        executable: account.executable,
        decodedBytes: bytes.length,
        decodedSha256: sha(bytes),
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------------------------

const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const ledgerEntrySchema = z
  .object({
    seq: posInt,
    lane: z.enum(PAPER_REQUEST_LANES),
    owner: z.enum(["FLOW", "SECURITY", "SPOT"]),
    purpose: z.string().regex(LABEL),
    requestedIdentity: z.string().min(1).max(128),
    jsonRpcId: z.union([nonNegInt, z.string().min(1).max(128), z.null()]),
    dispatchedAtMs: posInt,
    completedAtMs: posInt.nullable(),
    httpStatus: safeInt.nullable(),
    bodyComplete: z.boolean(),
    error: z.string().regex(ERROR_CODE).nullable(),
  })
  .strict();
const bundleIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
  .refine((id) => !/^\.+$/.test(id) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(id));
const rootPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (dir) =>
      path.isAbsolute(dir) &&
      !dir.includes("\0") &&
      !/^[\\/]{2}/.test(dir) &&
      (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(dir)) &&
      (process.platform !== "win32" || !/[:<>"|?*]/.test(dir.slice(2))),
  );
const laneLimitsSchema = z.object({ pacingMs: z.number(), maxResponseBytes: z.number() }).strict();
const sessionLanesSchema = z
  .object({
    SOLANA_RPC: laneLimitsSchema,
    RUGCHECK: laneLimitsSchema,
    SOLANA_TRACKER: laneLimitsSchema,
    DEXSCREENER: laneLimitsSchema,
  })
  .strict();
const commit = z.string().regex(/^[0-9a-f]{7,40}$/);
const componentVersionsSchema = z
  .object({
    lpEvidence: commit,
    securityContext: commit,
    acceptedSecurityContext: commit,
    mintParser: commit,
    poolStateAdapter: commit,
    requestSession: commit,
    sanitizer: commit,
    securityEvidence: commit,
  })
  .strict();
const bytesSchema = z.custom<Buffer>((v) => Buffer.isBuffer(v));
const rawExchangeSchema = z
  .object({
    component: z.enum(COMPONENTS),
    entry: ledgerEntrySchema,
    requestBody: z.string().max(LIM.maxRequestBodyChars).nullable(),
    // Checked by T2 (a transport refusal), not by the schema.
    bodyState: z.string().max(32),
    body: bytesSchema.nullable(),
    observedBodyBytes: z.number().nullable(),
    maxResponseBytes: z.number(),
  })
  .strict();
const absentSchema = z.object({ absent: z.enum(["NOT_REQUESTED", "DECLINED"]) }).strict();
const slotSchema = z.union([rawExchangeSchema, absentSchema]);
const sealInputSchema = z
  .object({
    projectRoot: rootPath,
    bundleId: bundleIdSchema,
    target: z
      .object({ poolAddress: z.string().max(64), candidateMint: z.string().max(64) })
      .strict(),
    decisionTimeMs: z.number(),
    minimumContextSlot: z.number(),
    sessionLanes: sessionLanesSchema,
    componentVersions: componentVersionsSchema,
    evidence: z
      .object({
        lp: slotSchema,
        mintAccount: slotSchema,
        rugCheck: slotSchema,
        bundler: slotSchema,
      })
      .strict(),
    ledger: z.array(ledgerEntrySchema).max(LIM.maxLedgerEntries),
    requirementPolicy: z.unknown().optional(),
    captureLedger: z.array(ledgerEntrySchema).max(LIM.maxLedgerEntries).optional(),
    responseDetectionPolicy: z.unknown().optional(),
    runtimeResult: z.unknown(),
    credentials: z
      .object({
        urls: z.array(z.string()).max(EVIDENCE_SANITIZER_LIMITS.maxUrls),
        additional: z.array(z.string()).max(EVIDENCE_SANITIZER_LIMITS.maxAdditional),
      })
      .strict(),
  })
  .strict();

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const fileEntry = z
  .object({ path: z.string().max(64), bytes: nonNegInt.max(LIM.maxFileBytes), sha256: hex })
  .strict();
const falseFlagsSchema = z
  .object({
    qualificationEligible: z.literal(false),
    admissionEligible: z.literal(false),
    strategyAdmissionEligible: z.literal(false),
    replayableCaptureEstablished: z.literal(false),
    decisionTimeProvenanceEstablished: z.literal(false),
    targetProvenanceEstablished: z.literal(false),
    isCryptographicCompletenessEstablished: z.literal(false),
    isProductionCompletenessEstablished: z.literal(false),
  })
  .strict();
const planLaneSchema = z.object({ pacingMs: posInt, maxResponseBytes: posInt }).strict();
const jsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(jsonValue), z.record(jsonValue)]),
);
const componentPresence = z.union([
  z.object({ presence: z.literal("EXCHANGE") }).strict(),
  z
    .object({ presence: z.literal("ABSENT"), reason: z.enum(["NOT_REQUESTED", "DECLINED"]) })
    .strict(),
]);
const planSchema = z
  .object({
    kind: z.literal(KINDS.plan),
    version: z.literal(FILE_VERSION),
    bundleId: bundleIdSchema,
    executionContext: z.literal("PAPER_SIMULATION"),
    target: z
      .object({ poolAddress: z.string().max(64), candidateMint: z.string().max(64) })
      .strict(),
    decisionTimeMs: posInt,
    minimumContextSlot: posInt,
    provenance: z
      .object({
        target: z.literal(PROVENANCE_LABELS.target),
        decisionTimeMs: z.literal(PROVENANCE_LABELS.decisionTimeMs),
        minimumContextSlot: z.literal(PROVENANCE_LABELS.minimumContextSlot),
        sessionLanes: z.literal(PROVENANCE_LABELS.sessionLanes),
      })
      .strict(),
    sessionLanes: z
      .object({
        SOLANA_RPC: planLaneSchema,
        RUGCHECK: planLaneSchema,
        SOLANA_TRACKER: planLaneSchema,
        DEXSCREENER: planLaneSchema,
      })
      .strict(),
    evaluatorConstants: jsonValue,
    componentVersions: componentVersionsSchema,
    purposes: z
      .object({
        LP_BATCH: z.literal(CPMM_SECURITY_PURPOSES.LP_BATCH),
        MINT_ACCOUNT: z.literal(CPMM_SECURITY_PURPOSES.MINT_ACCOUNT),
        RUGCHECK: z.literal(CPMM_SECURITY_PURPOSES.RUGCHECK),
        BUNDLER: z.literal(CPMM_SECURITY_PURPOSES.BUNDLER),
      })
      .strict(),
    endpoints: jsonValue,
    components: z
      .object({
        LP_BATCH: componentPresence,
        MINT_ACCOUNT: componentPresence,
        RUGCHECK: componentPresence,
        BUNDLER: componentPresence,
      })
      .strict(),
    credentialsRecorded: z.literal(false),
    flags: falseFlagsSchema,
  })
  .strict();
const captureEntrySchema = ledgerEntrySchema.omit({ jsonRpcId: true }).strict();
/** T3 §7.2 and §11.2: schema 2 plans add the policy and the capture ledger; nothing else. */
const planSchemaV2 = planSchema
  .extend({
    requirementPolicy: requirementPolicySchema,
    captureLedger: z.array(captureEntrySchema).max(LIM.maxExchanges),
  })
  .strict();
const planSchemaV3 = planSchemaV2
  .extend({ responseDetectionPolicy: detectionPolicySchema })
  .strict();
const planSchemaFor = (v: EvidenceSchemaVersion) =>
  v === EVIDENCE_SCHEMA_VERSION_T3_DETECTION
    ? planSchemaV3
    : v === EVIDENCE_SCHEMA_VERSION_T3
      ? planSchemaV2
      : planSchema;
type Plan = z.infer<typeof planSchema> & {
  readonly requirementPolicy?: z.infer<typeof requirementPolicySchema>;
  readonly captureLedger?: readonly CpmmSecurityCaptureEntry[];
  readonly responseDetectionPolicy?: z.infer<typeof detectionPolicySchema>;
};
const unrelatedEntrySchema = z
  .object({
    ownership: z.literal("UNRELATED"),
    seq: posInt,
    lane: z.enum(PAPER_REQUEST_LANES),
    owner: z.enum(["FLOW", "SECURITY", "SPOT"]),
    purpose: z.string().regex(LABEL),
    dispatchedAtMs: posInt,
    completedAtMs: posInt.nullable(),
  })
  .strict();
const ownedEntrySchema = ledgerEntrySchema
  .extend({ ownership: z.literal("OWNED"), component: z.enum(COMPONENTS) })
  .strict();
const countsSchema = z.record(nonNegInt);
const ledgerFileSchema = z
  .object({
    kind: z.literal(KINDS.ledger),
    version: z.literal(FILE_VERSION),
    startLength: z.literal(0),
    endLength: nonNegInt.max(LIM.maxLedgerEntries),
    entries: z.array(z.union([ownedEntrySchema, unrelatedEntrySchema])).max(LIM.maxLedgerEntries),
    counts: z
      .object({ byLane: countsSchema, byOwner: countsSchema, byPurpose: countsSchema })
      .strict(),
  })
  .strict();
const getRequestSchema = z
  .object({
    kind: z.literal("GET"),
    method: z.literal("GET"),
    endpointLabel: z.string().max(64),
    pathTemplate: z.string().max(64),
  })
  .strict();
const rpcRequestSchema = z
  .object({
    kind: z.literal("JSON_RPC"),
    method: z.literal("POST"),
    endpointLabel: z.string().max(64),
    body: payloadSchema,
  })
  .strict();
const exchangeFileSchema = z
  .object({
    kind: z.literal(KINDS.exchange),
    version: z.literal(FILE_VERSION),
    component: z.enum(COMPONENTS),
    entry: ledgerEntrySchema,
    request: z.union([rpcRequestSchema, getRequestSchema]),
    bodyState: z.enum(["COMPLETE", "PARTIAL_OVERFLOW", "NOT_READ"]),
    // Transport counts are re-checked by T1-T7 (MISMATCH), not by the schema.
    observedBodyBytes: z.number().finite().nullable(),
    maxResponseBytes: z.number().finite(),
    overflowExcessBytes: z.number().finite().nullable(),
    response: payloadSchema,
    responseClass: z.enum(["RPC_BASE64_ACCOUNTS", "RPC_JSON_PARSED_ACCOUNT", "PROVIDER_JSON"]),
    handling: z.enum(HANDLING_VALUES),
  })
  .strict();
type ExchangeFile = z.infer<typeof exchangeFileSchema>;
const lpAccountSchema = z.union([
  z
    .object({
      position: z.enum(LP_POSITIONS),
      requestedAddress: z.string().max(128),
      state: z.literal("AVAILABLE"),
      owner: z.string().max(64),
      lamports: nonNegInt,
      executable: z.boolean(),
      decodedBytes: nonNegInt,
      decodedSha256: hex,
    })
    .strict(),
  z
    .object({
      position: z.enum(LP_POSITIONS),
      requestedAddress: z.string().max(128),
      state: z.literal("NOT_AVAILABLE"),
      reason: z.string().max(64),
    })
    .strict(),
]);
const lpAccountsFileSchema = z
  .object({
    kind: z.literal(KINDS.lpAccounts),
    version: z.literal(FILE_VERSION),
    lpComponent: z.enum(["EXCHANGE", "ABSENT", "REQUEST_NOT_RETAINED"]),
    contextSlot: nonNegInt.nullable(),
    accounts: z.array(lpAccountSchema).max(4),
  })
  .strict();
const claimsFileSchemaFor = (version: EvidenceSchemaVersion) =>
  z.union([
    z
      .object({
        kind: z.literal(KINDS.runtimeClaims),
        version: z.literal(FILE_VERSION),
        claim: claimSchemaFor(version),
        reason: z.null(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(KINDS.runtimeClaims),
        version: z.literal(FILE_VERSION),
        claim: z.null(),
        reason: z.literal("NOT_EVALUATED_BEFORE_SEAL"),
      })
      .strict(),
  ]);
const payloadCounts = z
  .object({ original: nonNegInt, redacted: nonNegInt, withheld: nonNegInt, notCaptured: nonNegInt })
  .strict();
const reportSchema = z
  .object({
    kind: z.literal(KINDS.report),
    version: z.literal(FILE_VERSION),
    bundleId: bundleIdSchema,
    files: z.array(fileEntry).max(16),
    payloads: payloadCounts,
    credentialsRecorded: z.literal(false),
    endpointUrlsRecorded: z.literal(false),
    headersRecorded: z.literal(false),
    flags: falseFlagsSchema,
    recomputation: z.object({ status: z.literal("NOT_EVALUATED_AT_SEALING") }).strict(),
  })
  .strict();
const manifestSchema = z
  .object({
    kind: z.literal(KINDS.manifest),
    version: z.literal(FILE_VERSION),
    bundleId: bundleIdSchema,
    evidenceSchemaVersion: z.union([
      z.literal(EVIDENCE_SCHEMA_VERSION),
      z.literal(EVIDENCE_SCHEMA_VERSION_T3),
      z.literal(EVIDENCE_SCHEMA_VERSION_T3_DETECTION),
    ]),
    evaluatorConstants: jsonValue,
    componentVersions: componentVersionsSchema,
    files: z
      .array(fileEntry)
      .min(FIXED_FILES.length)
      .max(FIXED_FILES.length + 4),
  })
  .strict();

function get<T>(schema: z.ZodType<T>, value: unknown, code: string): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : reject(code);
}

function countPayloads(states: readonly PayloadState[]) {
  return {
    original: states.filter((s) => s === "ORIGINAL").length,
    redacted: states.filter((s) => s === "REDACTED").length,
    withheld: states.filter((s) => s === "WITHHELD").length,
    notCaptured: states.filter((s) => s === "NOT_CAPTURED").length,
  };
}

function ledgerCounts(entries: readonly { lane: string; owner: string; purpose: string }[]) {
  const tally = (key: "lane" | "owner" | "purpose") => {
    const out: Record<string, number> = {};
    for (const e of entries) out[e[key]] = (out[e[key]] ?? 0) + 1;
    return out;
  };
  return { byLane: tally("lane"), byOwner: tally("owner"), byPurpose: tally("purpose") };
}

// ---------------------------------------------------------------------------------------------
// Sealing (§8)
// ---------------------------------------------------------------------------------------------

export interface SealCpmmSecurityEvidenceInput {
  readonly projectRoot: string;
  readonly bundleId: string;
  readonly target: { readonly poolAddress: string; readonly candidateMint: string };
  readonly decisionTimeMs: number;
  readonly minimumContextSlot: number;
  readonly sessionLanes: Readonly<
    Record<PaperRequestLane, { readonly pacingMs: number; readonly maxResponseBytes: number }>
  >;
  readonly componentVersions: Readonly<Record<ComponentVersionKey, string>>;
  readonly evidence: CpmmSecurityRawEvidence;
  /** The whole session ledger from `seq` 1. */
  readonly ledger: readonly PaperRequestLedgerEntry[];
  /**
   * T3 (V4 only, schema 2): `CPMM_T3_REQUIREMENT_POLICY_V1` and the ledger captured at `D` (its
   * `SECURITY` entries are sealed as `captureLedger`). Both or neither.
   */
  readonly requirementPolicy?: unknown;
  readonly captureLedger?: readonly PaperRequestLedgerEntry[];
  /**
   * T3 revision 4 (V4 only, schema 3): `CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1`. Only with
   * the requirement policy and the capture ledger.
   */
  readonly responseDetectionPolicy?: unknown;
  readonly runtimeResult: CpmmPaperSecurityResult | null;
  /** Caller-supplied only; nothing reads the environment or a credential file. */
  readonly credentials: {
    readonly urls: readonly string[];
    readonly additional: readonly string[];
  };
}

export type SealCpmmSecurityEvidenceResult =
  | {
      readonly ok: true;
      readonly status: "SEALED";
      readonly outDir: string;
      readonly manifestSha256: string;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly outDir?: string;
      readonly failedFile?: string;
      readonly filesWritten?: readonly string[];
    };

interface RenderedFile {
  readonly path: string;
  readonly data: Buffer;
  readonly bytes: number;
  readonly sha256: string;
}

function residueState(data: Buffer, secrets: ScanSecrets): PayloadState {
  const check =
    secrets.detection === undefined
      ? sanitizeEvidenceBytes(data, secrets.list, JSON_SCOPE)
      : sanitizeEvidenceBytes(data, secrets.list, JSON_SCOPE, secrets.detection);
  return check.status === "WITHHELD" ? "WITHHELD" : check.redacted ? "REDACTED" : "ORIGINAL";
}

function prepareSeal(input: SealCpmmSecurityEvidenceInput) {
  if (CONSTANTS_JSON === null || CPMM_SECURITY_EVALUATOR_CONSTANTS === null) {
    reject("EVALUATOR_CONSTANTS_INVALID");
  }
  try {
    boundedGraph(input);
  } catch (e) {
    if (e instanceof Refused) reject(`INPUT_INVALID:${e.message}`);
    throw e;
  }
  const copied = boundedGraph(input, true);
  const parsed = sealInputSchema.safeParse(copied);
  if (!parsed.success) reject("INPUT_INVALID");
  const {
    projectRoot,
    bundleId,
    target,
    decisionTimeMs,
    minimumContextSlot,
    sessionLanes,
    componentVersions,
    evidence,
    ledger,
    runtimeResult,
    credentials,
    requirementPolicy,
    captureLedger: captureSupplied,
    responseDetectionPolicy,
  } = parsed.data;
  // T3 §11: schema 2 exactly when the recognized policy and a capture ledger are supplied.
  const policySupplied = "requirementPolicy" in parsed.data && requirementPolicy !== undefined;
  if (policySupplied !== (captureSupplied !== undefined)) reject("SECURITY_POLICY_UNRECOGNIZED");
  if (policySupplied && !isCpmmT3RequirementPolicy(requirementPolicy)) {
    reject("SECURITY_POLICY_UNRECOGNIZED");
  }
  // T3 revision 4 §5: schema 3 exactly when the recognized detection policy is also supplied.
  const detectionSupplied =
    "responseDetectionPolicy" in parsed.data && responseDetectionPolicy !== undefined;
  if (detectionSupplied && !policySupplied) reject("DETECTION_POLICY_UNRECOGNIZED");
  if (detectionSupplied && !isCpmmT3ProviderResponseDetectionPolicy(responseDetectionPolicy)) {
    reject("DETECTION_POLICY_UNRECOGNIZED");
  }
  const schemaVersion: EvidenceSchemaVersion = detectionSupplied
    ? EVIDENCE_SCHEMA_VERSION_T3_DETECTION
    : policySupplied
      ? EVIDENCE_SCHEMA_VERSION_T3
      : EVIDENCE_SCHEMA_VERSION;

  const inputs = checkCpmmEvaluationInputs(
    "PAPER_SIMULATION",
    target.poolAddress,
    target.candidateMint,
    decisionTimeMs,
    minimumContextSlot,
  );
  if (!inputs.ok) reject(`EVALUATION_INPUT_INVALID:${inputs.code}`);
  for (const lane of PAPER_REQUEST_LANES) {
    const limits = sessionLanes[lane];
    if (
      !isPositiveSafeInteger(limits.pacingMs) ||
      !isPositiveSafeInteger(limits.maxResponseBytes)
    ) {
      reject("SESSION_LIMITS_INVALID");
    }
  }
  if (sessionLanes.SOLANA_RPC.pacingMs < MIN_SOLANA_RPC_PACING_MS) reject("SESSION_LIMITS_INVALID");

  let derived: readonly string[];
  let endpointDetection: EvidenceEndpointDetection;
  try {
    derived = deriveEvidenceSecrets(credentials.urls, credentials.additional);
    endpointDetection = deriveEvidenceEndpointDetection(credentials.urls, credentials.additional);
  } catch {
    return reject("CREDENTIAL_INPUT_INVALID");
  }
  if (derived.length === 0) reject("CREDENTIAL_INPUT_INVALID");
  // Revision 4 §4: the legacy scan everywhere, and (schema 3 only) the endpoint detection for the
  // two provider responses and their exchange files.
  const secrets: ScanSecrets = { list: derived };
  const providerSecrets: ScanSecrets =
    schemaVersion === EVIDENCE_SCHEMA_VERSION_T3_DETECTION
      ? // A configured URL that is also an additional or derived secret keeps the legacy rule.
        { list: derived, detection: endpointDetection }
      : secrets;
  const scanFor = (component: CpmmSecurityComponent): ScanSecrets =>
    RPC_COMPONENTS.has(component) ? secrets : providerSecrets;

  // Components and ownership (L6).
  type RawExchange = z.infer<typeof rawExchangeSchema>;
  const exchanges = new Map<CpmmSecurityComponent, RawExchange>();
  const absent = new Map<CpmmSecurityComponent, "NOT_REQUESTED" | "DECLINED">();
  for (const component of COMPONENTS) {
    const slot = evidence[SLOT_KEYS[component]];
    if ("absent" in slot) {
      absent.set(component, slot.absent);
      continue;
    }
    if (slot.component !== component) reject("INPUT_INVALID:COMPONENT_SLOT_MISMATCH");
    exchanges.set(component, slot);
  }
  const ownedSeqs = new Map<number, CpmmSecurityComponent>();
  for (const [component, exchange] of exchanges) {
    if (ownedSeqs.has(exchange.entry.seq)) reject("COMPONENT_DUPLICATED");
    ownedSeqs.set(exchange.entry.seq, component);
  }
  if (ledger.length > 0 && ledger[0]!.seq !== 1) {
    reject("LEDGER_SNAPSHOT_INVALID:NOT_FROM_SEQ_1");
  }
  const ledgerBySeq = new Map<number, LedgerEntry>();
  for (const entry of ledger) {
    if (ledgerBySeq.has(entry.seq)) reject("LEDGER_SNAPSHOT_INVALID:SEQ_DUPLICATED");
    ledgerBySeq.set(entry.seq, entry);
  }
  const securityDispatches = new Map<CpmmSecurityComponent, number>();
  for (const entry of ledger) {
    const component = SECURITY_PURPOSE_COMPONENT.get(entry.purpose);
    if (entry.owner === "SECURITY" && component !== undefined) {
      securityDispatches.set(component, (securityDispatches.get(component) ?? 0) + 1);
    }
  }
  for (const component of COMPONENTS) {
    const count = securityDispatches.get(component) ?? 0;
    const exchange = exchanges.get(component);
    if (count > 1) reject("COMPONENT_DUPLICATED");
    if (exchange === undefined) {
      if (count > 0) reject("LEDGER_SNAPSHOT_INVALID:UNCLAIMED_SECURITY_DISPATCH");
      continue;
    }
    const entry = exchange.entry;
    if (entry.owner !== "SECURITY") reject("LEDGER_SNAPSHOT_INVALID:OWNER_INVALID");
    if (entry.lane !== COMPONENT_LANES[component]) reject("LEDGER_SNAPSHOT_INVALID:LANE_INVALID");
    if (entry.purpose !== CPMM_SECURITY_PURPOSES[component]) {
      reject("LEDGER_SNAPSHOT_INVALID:PURPOSE_INVALID");
    }
    const snapshot = ledgerBySeq.get(entry.seq);
    if (snapshot === undefined) reject("LEDGER_SNAPSHOT_INVALID:OWNED_ENTRY_MISSING");
    if (!sameJson(snapshot, entry)) reject("LEDGER_SNAPSHOT_INVALID:OWNED_ENTRY_DIFFERENT");
  }

  // T3 §7.2: the capture ledger's SECURITY entries, each consistent with its final entry.
  let captureLedger: CpmmSecurityCaptureEntry[] | null = null;
  if (captureSupplied !== undefined) {
    captureLedger = captureSupplied
      .filter((e) => e.owner === "SECURITY")
      .map((e) => projectCpmmSecurityCaptureEntry(e));
    if (captureLedger.length > LIM.maxExchanges) reject("CAPTURE_LEDGER_INVALID");
    const seen = new Set<number>();
    for (const capture of captureLedger) {
      if (seen.has(capture.seq)) reject("CAPTURE_LEDGER_INVALID");
      seen.add(capture.seq);
      const final = ledgerBySeq.get(capture.seq);
      if (final === undefined) reject(`CAPTURE_LEDGER_TRANSITION:${capture.seq}`);
      if (checkCpmmCaptureLedgerTransition(capture, final, decisionTimeMs) !== null) {
        reject(`CAPTURE_LEDGER_TRANSITION:${capture.seq}`);
      }
    }
  }

  // Request structure (I4), then transport (T1-T7), each before any payload is classified.
  const requests = new Map<CpmmSecurityComponent, RequestIdentity | null>();
  for (const [component, exchange] of exchanges) {
    if (RPC_COMPONENTS.has(component)) {
      const request = parseRpcRequest(
        component,
        exchange.requestBody,
        exchange.entry.jsonRpcId,
        minimumContextSlot,
      );
      if (request === null) reject(`REQUEST_STRUCTURE_INVALID:${component}`);
      requests.set(component, request);
    } else if (exchange.requestBody !== null) {
      reject(`REQUEST_STRUCTURE_INVALID:${component}`);
    }
  }
  for (const [component, exchange] of exchanges) {
    const violations = transportViolations(
      {
        component,
        entry: exchange.entry,
        bodyState: exchange.bodyState,
        bodyBytes: exchange.body === null ? null : exchange.body.length,
        observedBodyBytes: exchange.observedBodyBytes,
        maxResponseBytes: exchange.maxResponseBytes,
        overflowExcessBytes:
          exchange.bodyState === "PARTIAL_OVERFLOW" &&
          typeof exchange.observedBodyBytes === "number"
            ? exchange.observedBodyBytes - exchange.maxResponseBytes
            : null,
      },
      sessionLanes,
    );
    if (violations.length > 0) reject(`TRANSPORT_INVALID:${component}:${violations[0]}`);
  }

  // Runtime claim (§8.3).
  let claim: CpmmSecurityRuntimeClaim | null = null;
  if (runtimeResult !== null) {
    try {
      claim = get(
        claimSchemaFor(schemaVersion),
        JSON.parse(
          canonicalJson(projectCpmmSecurityRuntimeClaim(runtimeResult as CpmmPaperSecurityResult)),
        ) as unknown,
        "RUNTIME_CLAIM_INVALID",
      );
    } catch {
      reject("RUNTIME_CLAIM_INVALID");
    }
  }

  // Payloads (§10).
  const states: PayloadState[] = [];
  const exchangeDocs = new Map<CpmmSecurityComponent, ExchangeFile>();
  for (const [component, exchange] of exchanges) {
    const endpoint = ENDPOINTS[component];
    let request: ExchangeFile["request"];
    if (RPC_COMPONENTS.has(component)) {
      const body = scrub(Buffer.from(exchange.requestBody ?? "", "utf8"), secrets, JSON_SCOPE);
      states.push(body.state);
      request = { kind: "JSON_RPC", method: "POST", endpointLabel: endpoint.endpointLabel, body };
    } else {
      const descriptor = endpoint as (typeof ENDPOINTS)["RUGCHECK"];
      request = {
        kind: "GET",
        method: "GET",
        endpointLabel: descriptor.endpointLabel,
        pathTemplate: descriptor.pathTemplate,
      };
    }
    const response = classifyResponse(
      component,
      exchange.body,
      exchange.bodyState,
      scanFor(component),
    );
    const overflow =
      exchange.bodyState === "PARTIAL_OVERFLOW"
        ? (exchange.observedBodyBytes as number) - exchange.maxResponseBytes
        : null;
    const exchangeDoc = (r: { payload: Payload; handling: CpmmSecurityHandling }) =>
      get(
        exchangeFileSchema,
        {
          kind: KINDS.exchange,
          version: FILE_VERSION,
          component,
          entry: exchange.entry,
          request,
          bodyState: exchange.bodyState,
          observedBodyBytes: exchange.observedBodyBytes,
          maxResponseBytes: exchange.maxResponseBytes,
          overflowExcessBytes: overflow,
          response: r.payload,
          responseClass: RESPONSE_CLASSES[component],
          handling: r.handling,
        },
        "EXCHANGE_INVALID",
      );
    let doc = exchangeDoc(response);
    // T3 §10.3 (schemas 2 and 3): a provider body whose rendered exchange file would exceed
    // maxFileBytes is stored WITHHELD for that component only; the seal continues. A schema 1
    // bundle keeps the Stage 4b rule: the render below refuses the seal with FILE_LIMIT.
    if (
      hasT3Policy(schemaVersion) &&
      !RPC_COMPONENTS.has(component) &&
      exchange.body !== null &&
      Buffer.byteLength(renderFile(doc), "utf8") > LIM.maxFileBytes
    ) {
      doc = exchangeDoc({
        payload: withheldPayload(exchange.body),
        handling: "WITHHELD_STORAGE_LIMIT",
      });
      states.push("WITHHELD");
    } else {
      states.push(response.payload.state);
    }
    exchangeDocs.set(component, doc);
  }

  // LP account index from ORIGINAL bytes only.
  const lpDoc = exchangeDocs.get("LP_BATCH");
  const lpExchange = exchanges.get("LP_BATCH");
  const lpRequest = requests.get("LP_BATCH");
  const lpAccounts = deriveLpAccounts(
    lpDoc !== undefined,
    lpDoc?.request.kind === "JSON_RPC" &&
      lpDoc.request.body.state === "ORIGINAL" &&
      lpRequest?.component === "LP_BATCH"
      ? lpRequest.keys
      : null,
    lpDoc?.response.state === "ORIGINAL" && lpExchange?.body ? lpExchange.body : null,
  );

  const plan: Plan = get(
    planSchemaFor(schemaVersion),
    {
      kind: KINDS.plan,
      version: FILE_VERSION,
      bundleId,
      executionContext: "PAPER_SIMULATION",
      target: { poolAddress: inputs.poolAddress, candidateMint: inputs.candidateMint },
      decisionTimeMs: inputs.decisionTimeMs,
      minimumContextSlot: inputs.minimumContextSlot,
      provenance: { ...PROVENANCE_LABELS },
      sessionLanes,
      evaluatorConstants: JSON.parse(CONSTANTS_JSON!) as unknown,
      componentVersions,
      purposes: { ...CPMM_SECURITY_PURPOSES },
      endpoints: JSON.parse(JSON.stringify(ENDPOINTS)) as unknown,
      components: Object.fromEntries(
        COMPONENTS.map((c) => [
          c,
          exchanges.has(c)
            ? { presence: "EXCHANGE" }
            : { presence: "ABSENT", reason: absent.get(c) },
        ]),
      ),
      credentialsRecorded: false,
      flags: { ...CPMM_SECURITY_EVIDENCE_FALSE_FLAGS },
      ...(hasT3Policy(schemaVersion)
        ? {
            requirementPolicy: JSON.parse(JSON.stringify(CPMM_T3_REQUIREMENT_POLICY_V1)) as unknown,
            captureLedger,
          }
        : {}),
      ...(schemaVersion === EVIDENCE_SCHEMA_VERSION_T3_DETECTION
        ? {
            responseDetectionPolicy: JSON.parse(
              JSON.stringify(CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1),
            ) as unknown,
          }
        : {}),
    },
    "PLAN_INVALID",
  );
  const ledgerDoc = {
    kind: KINDS.ledger,
    version: FILE_VERSION,
    startLength: 0,
    endLength: ledger.length,
    entries: ledger.map((entry) => {
      const component = ownedSeqs.get(entry.seq);
      return component !== undefined
        ? { ...entry, ownership: "OWNED", component }
        : {
            ownership: "UNRELATED",
            seq: entry.seq,
            lane: entry.lane,
            owner: entry.owner,
            purpose: entry.purpose,
            dispatchedAtMs: entry.dispatchedAtMs,
            completedAtMs: entry.completedAtMs,
          };
    }),
    counts: ledgerCounts(ledger),
  };
  get(ledgerFileSchema, ledgerDoc, "LEDGER_INVALID");
  const claimsDoc =
    claim === null
      ? {
          kind: KINDS.runtimeClaims,
          version: FILE_VERSION,
          claim: null,
          reason: "NOT_EVALUATED_BEFORE_SEAL",
        }
      : { kind: KINDS.runtimeClaims, version: FILE_VERSION, claim, reason: null };

  // Render and residue-scan every file, including metadata and the manifest, before any write.
  let total = 0;
  // Revision 4 §4.1: the two provider exchange files of a schema 3 bundle use the endpoint
  // detection; every other file keeps the legacy scan.
  const render = (file: string, value: unknown, scan: ScanSecrets = secrets): RenderedFile => {
    const data = Buffer.from(renderFile(value), "utf8");
    if (data.length > LIM.maxFileBytes) reject("FILE_LIMIT");
    if (residueState(data, scan) !== "ORIGINAL") reject("RESIDUAL_CREDENTIAL");
    total += data.length;
    if (total > LIM.maxBundleBytes) reject("BUNDLE_BYTE_LIMIT");
    return { path: file, data, bytes: data.length, sha256: sha(data) };
  };
  const files: RenderedFile[] = [
    render(F.plan, plan),
    render(F.ledger, ledgerDoc),
    ...COMPONENTS.filter((c) => exchangeDocs.has(c)).map((c) =>
      render(F.exchanges[c], exchangeDocs.get(c), scanFor(c)),
    ),
    render(F.lpAccounts, lpAccounts),
    render(F.runtimeClaims, claimsDoc),
  ];
  const listed = (list: readonly RenderedFile[]) =>
    [...list]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map(({ path: p, bytes, sha256 }) => ({ path: p, bytes, sha256 }));
  const report = render(F.report, {
    kind: KINDS.report,
    version: FILE_VERSION,
    bundleId,
    files: listed(files),
    payloads: countPayloads(states),
    credentialsRecorded: false,
    endpointUrlsRecorded: false,
    headersRecorded: false,
    flags: { ...CPMM_SECURITY_EVIDENCE_FALSE_FLAGS },
    recomputation: { status: "NOT_EVALUATED_AT_SEALING" },
  });
  files.push(report);
  const manifest = render(F.manifest, {
    kind: KINDS.manifest,
    version: FILE_VERSION,
    bundleId,
    evidenceSchemaVersion: schemaVersion,
    evaluatorConstants: plan.evaluatorConstants,
    componentVersions,
    files: listed(files),
  });
  if (manifest.bytes > LIM.maxManifestBytes) reject("FILE_LIMIT");
  return { projectRoot, bundleId, files, manifest };
}

function isMissing(e: unknown): boolean {
  return e instanceof Error && (e as NodeJS.ErrnoException).code === "ENOENT";
}
function safeDirectory(dir: string, create = false): void {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (e) {
    if (!create || !isMissing(e)) throw e;
    mkdirSync(dir, { mode: 0o700 });
    stat = lstatSync(dir);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) reject("UNSAFE_DIRECTORY");
}
function safeAncestors(dir: string): void {
  const resolved = path.resolve(dir);
  const { root } = path.parse(resolved);
  let current = root;
  safeDirectory(current);
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    safeDirectory(current);
  }
}

/**
 * Synchronous. Validates, classifies, sanitizes, renders and residue-scans everything before the
 * bundle directory exists; then writes each file exclusively (`wx`, `0o600`), the manifest last.
 * The first failure stops everything with no retry. A test writer can inject I/O faults but only
 * receives an already exclusively created descriptor.
 */
export function sealCpmmSecurityEvidence(
  input: SealCpmmSecurityEvidenceInput,
  write: (fd: number, data: Buffer) => void = writeFileSync,
): SealCpmmSecurityEvidenceResult {
  let ready: ReturnType<typeof prepareSeal>;
  try {
    ready = prepareSeal(input);
  } catch (e) {
    return {
      ok: false,
      code:
        e instanceof Refused
          ? `SEAL_REFUSED:${e.message}`
          : "SEAL_REFUSED:SEAL_INPUT_OR_SANITIZER_FAILED",
    };
  }
  const { projectRoot, bundleId, files, manifest } = ready;
  const outDir = path.resolve(projectRoot, ...CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS, bundleId);
  const hasExchanges = files.some((f) => f.path.startsWith(`${F.exchangesDirectory}/`));
  try {
    safeAncestors(projectRoot);
    let dir = path.resolve(projectRoot);
    for (const part of CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS) {
      dir = path.join(dir, part);
      safeDirectory(dir, true);
    }
    mkdirSync(outDir, { mode: 0o700 });
    if (hasExchanges) mkdirSync(path.join(outDir, F.exchangesDirectory), { mode: 0o700 });
  } catch (e) {
    return {
      ok: false,
      code:
        e instanceof Refused
          ? e.message
          : e instanceof Error && (e as NodeJS.ErrnoException).code === "EEXIST"
            ? "OUTPUT_DIRECTORY_EXISTS"
            : "OUTPUT_UNAVAILABLE",
      outDir,
    };
  }
  const filesWritten: string[] = [];
  for (const file of [...files, manifest]) {
    try {
      const fd = openSync(path.join(outDir, ...file.path.split("/")), "wx", 0o600);
      try {
        write(fd, file.data);
        if (fstatSync(fd).size !== file.bytes) reject("SHORT_WRITE");
      } finally {
        closeSync(fd);
      }
    } catch {
      return { ok: false, code: "WRITE_FAILED", outDir, failedFile: file.path, filesWritten };
    }
    filesWritten.push(file.path);
  }
  return { ok: true, status: "SEALED", outDir, manifestSha256: manifest.sha256 };
}

// ---------------------------------------------------------------------------------------------
// Reading (§9.1)
// ---------------------------------------------------------------------------------------------

function loadFile(name: string, maxBytes: number, expectedSize?: number): Buffer {
  let prior;
  try {
    prior = lstatSync(name);
  } catch (e) {
    if (isMissing(e)) reject("FILE_MISSING");
    throw e;
  }
  if (!prior.isFile() || prior.isSymbolicLink() || prior.nlink !== 1) reject("UNSAFE_FILE");
  if (prior.size < 1 || prior.size > maxBytes) reject("FILE_LIMIT");
  if (expectedSize !== undefined && prior.size !== expectedSize) reject("FILE_SIZE_MISMATCH");
  const fd = openSync(
    name,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = fstatSync(fd);
    if (
      !current.isFile() ||
      current.nlink !== 1 ||
      current.ino !== prior.ino ||
      current.dev !== prior.dev ||
      current.size !== prior.size
    ) {
      reject("UNSAFE_FILE");
    }
    const data = Buffer.alloc(current.size);
    let offset = 0;
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset);
      if (n === 0) reject("FILE_SIZE_MISMATCH");
      offset += n;
    }
    const after = fstatSync(fd);
    if (
      after.size !== current.size ||
      after.mtimeMs !== current.mtimeMs ||
      after.ctimeMs !== current.ctimeMs
    ) {
      reject("FILE_CHANGED_DURING_READ");
    }
    return data;
  } finally {
    closeSync(fd);
  }
}

function listDirectory(dir: string, expected: ReadonlyMap<string, "FILE" | "DIRECTORY">): void {
  const remaining = new Map(expected);
  const iterator = opendirSync(dir);
  try {
    for (let entry = iterator.readSync(); entry; entry = iterator.readSync()) {
      const kind = remaining.get(entry.name);
      if (kind === undefined) reject("EXTRA_ENTRY");
      remaining.delete(entry.name);
      if (entry.isSymbolicLink()) reject("UNSAFE_FILE");
      if (kind === "FILE" ? !entry.isFile() : !entry.isDirectory()) reject("UNSAFE_FILE");
    }
  } finally {
    iterator.closeSync();
  }
  if (remaining.size > 0) reject("FILE_MISSING");
}

function fileDocument(data: Buffer): unknown {
  const parsed = parseJsonBytes(data, LIM.maxFileNodes, LIM.maxFileDepth);
  return parsed === null ? reject("DOCUMENT_INVALID") : parsed.value;
}

/** Stored bytes of a payload, checked against its stored digest; null for unstored states. */
function storedBytes(payload: Payload): Buffer | null {
  if (payload.state !== "ORIGINAL" && payload.state !== "REDACTED") return null;
  let bytes: Buffer;
  if (payload.encoding === "base64") {
    const decoded = decodeCanonicalBase64(payload.stored);
    if (decoded === null) reject("PAYLOAD_ENCODING_INVALID");
    bytes = decoded;
  } else {
    bytes = Buffer.from(payload.stored, "utf8");
    if (bytes.toString("utf8") !== payload.stored) reject("PAYLOAD_ENCODING_INVALID");
  }
  if (bytes.length !== payload.storedBytes || sha(bytes) !== payload.storedSha256) {
    reject("PAYLOAD_DIGEST_MISMATCH");
  }
  if (payload.state === "ORIGINAL") {
    if (
      payload.originalBytes !== payload.storedBytes ||
      payload.originalSha256 !== payload.storedSha256
    ) {
      reject("PAYLOAD_DIGEST_MISMATCH");
    }
  } else if (payload.originalSha256 === payload.storedSha256) {
    reject("PAYLOAD_REDACTION_INVALID");
  }
  return bytes;
}

interface LoadedBundle {
  readonly manifestSha256: string;
  readonly schemaVersion: EvidenceSchemaVersion;
  readonly plan: Plan;
  readonly ledger: z.infer<typeof ledgerFileSchema>;
  readonly exchanges: ReadonlyMap<CpmmSecurityComponent, ExchangeFile>;
  readonly lpAccounts: unknown;
  readonly claim: CpmmSecurityRuntimeClaim | null;
  readonly constantsSupported: boolean;
}

function loadBundle(dir: string, onManifest: (digest: string) => void): LoadedBundle {
  if (!rootPath.safeParse(dir).success) reject("INVALID_BUNDLE_PATH");
  const full = path.resolve(dir);
  const bundleId = path.basename(full);
  if (!bundleIdSchema.safeParse(bundleId).success) reject("INVALID_BUNDLE_PATH");
  safeAncestors(full);
  const manifestData = loadFile(path.join(full, F.manifest), LIM.maxManifestBytes);
  const manifestSha256 = sha(manifestData);
  onManifest(manifestSha256);
  const manifest = get(manifestSchema, fileDocument(manifestData), "MANIFEST_INVALID");
  if (manifest.bundleId !== bundleId) reject("MANIFEST_BUNDLE_ID_MISMATCH");
  const paths = manifest.files.map((f) => f.path);
  const allowed = new Set<string>([...FIXED_FILES, ...Object.values(F.exchanges)]);
  const sorted = [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (
    !paths.every((p) => allowed.has(p)) ||
    !sameJson(paths, sorted) ||
    new Set(paths).size !== paths.length ||
    !FIXED_FILES.every((p) => paths.includes(p))
  ) {
    reject("MANIFEST_PATHS_INVALID");
  }
  const exchangePaths = paths.filter((p) => p.startsWith(`${F.exchangesDirectory}/`));
  if (manifest.files.reduce((sum, f) => sum + f.bytes, manifestData.length) > LIM.maxBundleBytes) {
    reject("BUNDLE_BYTE_LIMIT");
  }
  const top = new Map<string, "FILE" | "DIRECTORY">([[F.manifest, "FILE"]]);
  for (const p of FIXED_FILES) top.set(p, "FILE");
  if (exchangePaths.length > 0) top.set(F.exchangesDirectory, "DIRECTORY");
  listDirectory(full, top);
  if (exchangePaths.length > 0) {
    safeDirectory(path.join(full, F.exchangesDirectory));
    listDirectory(
      path.join(full, F.exchangesDirectory),
      new Map(exchangePaths.map((p) => [p.slice(F.exchangesDirectory.length + 1), "FILE"])),
    );
  }
  const files = new Map<string, Buffer>();
  for (const file of manifest.files) {
    const data = loadFile(path.join(full, ...file.path.split("/")), LIM.maxFileBytes, file.bytes);
    if (sha(data) !== file.sha256) reject("FILE_HASH_MISMATCH");
    files.set(file.path, data);
  }
  const doc = (p: string) => fileDocument(files.get(p)!);
  const schemaVersion = manifest.evidenceSchemaVersion;
  const planDoc = doc(F.plan);
  // T3 §11.2: schema 2 carries exactly the recognized policy; schema 1 carries none.
  const policyValue = isRecord(planDoc)
    ? Object.getOwnPropertyDescriptor(planDoc, "requirementPolicy")
    : undefined;
  if (schemaVersion === EVIDENCE_SCHEMA_VERSION && policyValue !== undefined) {
    reject("SECURITY_POLICY_UNRECOGNIZED");
  }
  if (
    hasT3Policy(schemaVersion) &&
    (policyValue === undefined || !isCpmmT3RequirementPolicy(policyValue.value))
  ) {
    reject("SECURITY_POLICY_UNRECOGNIZED");
  }
  // Revision 4 §3.1: schema 3 carries exactly the recognized detection policy; 1 and 2 carry none.
  const detectionValue = isRecord(planDoc)
    ? Object.getOwnPropertyDescriptor(planDoc, "responseDetectionPolicy")
    : undefined;
  if (
    schemaVersion === EVIDENCE_SCHEMA_VERSION_T3_DETECTION
      ? detectionValue === undefined ||
        !isCpmmT3ProviderResponseDetectionPolicy(detectionValue.value)
      : detectionValue !== undefined
  ) {
    reject("DETECTION_POLICY_UNRECOGNIZED");
  }
  const plan: Plan = get(planSchemaFor(schemaVersion), planDoc, "PLAN_INVALID");
  if (plan.bundleId !== bundleId) reject("PLAN_BUNDLE_ID_MISMATCH");
  if (!sameJson(plan.evaluatorConstants, manifest.evaluatorConstants)) {
    reject("PLAN_MANIFEST_CONSTANTS_DISAGREE");
  }
  if (!sameJson(plan.componentVersions, manifest.componentVersions)) {
    reject("PLAN_MANIFEST_VERSIONS_DISAGREE");
  }
  if (!sameJson(plan.endpoints, ENDPOINTS)) reject("PLAN_ENDPOINTS_INVALID");
  const ledger = get(ledgerFileSchema, doc(F.ledger), "LEDGER_INVALID");
  if (ledger.endLength !== ledger.entries.length) reject("LEDGER_INVALID");
  if (!sameJson(ledger.counts, ledgerCounts(ledger.entries))) reject("LEDGER_COUNTS_INVALID");
  const exchanges = new Map<CpmmSecurityComponent, ExchangeFile>();
  const states: PayloadState[] = [];
  for (const component of COMPONENTS) {
    const presence = plan.components[component].presence;
    const p = F.exchanges[component];
    if ((presence === "EXCHANGE") !== paths.includes(p)) reject("COMPONENT_FILES_DISAGREE");
    if (presence !== "EXCHANGE") continue;
    const exchange = get(exchangeFileSchema, doc(p), "EXCHANGE_INVALID");
    if (exchange.component !== component) reject("EXCHANGE_COMPONENT_MISMATCH");
    if (exchange.responseClass !== RESPONSE_CLASSES[component]) reject("EXCHANGE_CLASS_MISMATCH");
    const endpoint = ENDPOINTS[component];
    if (RPC_COMPONENTS.has(component)) {
      if (
        exchange.request.kind !== "JSON_RPC" ||
        exchange.request.endpointLabel !== endpoint.endpointLabel
      ) {
        reject("EXCHANGE_REQUEST_INVALID");
      }
      if (exchange.request.body.state === "NOT_CAPTURED") reject("EXCHANGE_REQUEST_INVALID");
      storedBytes(exchange.request.body);
      states.push(exchange.request.body.state);
    } else if (!sameJson(exchange.request, { kind: "GET", ...endpoint })) {
      reject("EXCHANGE_REQUEST_INVALID");
    }
    storedBytes(exchange.response);
    if (!handlingAgrees(exchange.response.state, exchange.handling)) {
      reject("EXCHANGE_HANDLING_INVALID");
    }
    // T3 §10.3: storage withholding exists only for provider components in schema 2.
    if (
      exchange.handling === "WITHHELD_STORAGE_LIMIT" &&
      (!hasT3Policy(schemaVersion) || RPC_COMPONENTS.has(component))
    ) {
      reject("EXCHANGE_HANDLING_INVALID");
    }
    states.push(exchange.response.state);
    exchanges.set(component, exchange);
  }
  const lpAccounts = get(lpAccountsFileSchema, doc(F.lpAccounts), "LP_ACCOUNTS_INVALID");
  const claims = get(
    claimsFileSchemaFor(schemaVersion),
    doc(F.runtimeClaims),
    "RUNTIME_CLAIMS_INVALID",
  );
  const report = get(reportSchema, doc(F.report), "REPORT_INVALID");
  if (report.bundleId !== bundleId) reject("REPORT_INVALID");
  const reportFiles = manifest.files.filter((f) => f.path !== F.report);
  if (!sameJson(report.files, reportFiles)) reject("REPORT_FILES_DISAGREE");
  if (!sameJson(report.payloads, countPayloads(states))) reject("REPORT_PAYLOADS_DISAGREE");
  const recorded = normalizedJson(plan.evaluatorConstants);
  return {
    manifestSha256,
    schemaVersion,
    plan,
    ledger,
    exchanges,
    lpAccounts,
    claim: claims.claim,
    constantsSupported: CONSTANTS_JSON !== null && recorded === CONSTANTS_JSON,
  };
}

// ---------------------------------------------------------------------------------------------
// Verification (§9)
// ---------------------------------------------------------------------------------------------

export type CpmmSecurityComponentStatus =
  | "MISMATCH"
  | "MISSING_EVIDENCE"
  | "LIMITED_BY_REDACTION"
  | "NO_RECORDED_RESULT"
  | "REPRODUCED"
  | "NOT_EVALUATED";
export type CpmmSecurityBasis = "FULL" | "METADATA" | "PARTIAL";
const PRECEDENCE: readonly CpmmSecurityComponentStatus[] = [
  "MISMATCH",
  "MISSING_EVIDENCE",
  "LIMITED_BY_REDACTION",
  "NO_RECORDED_RESULT",
  "REPRODUCED",
];
const worst = (statuses: readonly CpmmSecurityComponentStatus[]): CpmmSecurityComponentStatus =>
  PRECEDENCE.find((s) => statuses.includes(s)) ?? "REPRODUCED";

export interface CpmmSecurityRecomputedComponent {
  readonly status: CpmmSecurityComponentStatus;
  readonly basis: CpmmSecurityBasis | null;
  readonly findings: readonly string[];
  /** Claim fields that depend on a body the bundle does not hold. */
  readonly limitedFields: readonly string[];
}

export interface CpmmSecurityVerification {
  readonly integrity: {
    readonly status: "VERIFIED" | "FAILED";
    readonly problems: readonly string[];
  };
  readonly retention: {
    readonly status: "COMPLETE" | "LIMITED" | "NOT_EVALUATED";
    readonly components: Readonly<Record<CpmmSecurityComponent, unknown>> | null;
    readonly ledger: { readonly owned: number; readonly unrelated: number } | null;
  };
  readonly transport: {
    readonly status: "EVALUATED" | "NOT_EVALUATED";
    readonly contradictions: readonly string[];
    readonly missingTiming: readonly CpmmSecurityMissingTiming[];
  };
  readonly recomputation: {
    readonly status: CpmmSecurityComponentStatus;
    readonly findings: readonly string[];
    readonly components: Readonly<
      Record<CpmmSecurityComponent, CpmmSecurityRecomputedComponent>
    > | null;
    readonly recomputed: CpmmSecurityRuntimeClaim | null;
  };
  readonly scoped: CpmmSecurityScopedResult;
  readonly sealedClaims: unknown;
  readonly manifestSha256: string | null;
  readonly flags: typeof CPMM_SECURITY_EVIDENCE_FALSE_FLAGS;
}

type ScopedPart<K extends string> = {
  readonly status: string;
  readonly code: string | null;
  readonly basis: "FULL" | "METADATA";
} & Readonly<Record<K, boolean>>;
export interface CpmmSecurityScopedResult {
  readonly status: "ESTABLISHED" | "NOT_ESTABLISHED";
  readonly reasons: readonly string[];
  readonly scope: typeof CPMM_PAPER_SECURITY_SCOPE;
  readonly lp: ScopedPart<"satisfied"> | null;
  readonly mintAuthority: ScopedPart<"passed"> | null;
  readonly freezeAuthority: ScopedPart<"passed"> | null;
  readonly tokenProgram: ScopedPart<"passed"> | null;
  readonly slots: {
    readonly lpContextSlot: number | null;
    readonly mintContextSlot: number | null;
    readonly slotCoherence: "NOT_CLAIMED";
  };
  readonly lpAndAuthoritiesSatisfied: boolean;
  /** Schema 1: literal `UNDECIDED` and `false`. Schema 2 (T3 §3.2): the recomputed policy values. */
  readonly rugCheckRequirement: "UNDECIDED" | "REQUIRED";
  readonly bundlerRequirement: "UNDECIDED" | "REQUIRED";
  readonly securityRequirementsComplete: boolean;
  readonly outstanding: readonly string[];
  /** Schema 2 only: provider parts (`null` unless the basis is FULL) and requirement codes. */
  readonly rugCheck?: ScopedPart<"available"> | null;
  readonly bundler?: ScopedPart<"available"> | null;
  readonly requirementCodes?: readonly string[] | null;
}

const OUTSTANDING = ["RUGCHECK_REQUIREMENT_UNDECIDED", "BUNDLER_REQUIREMENT_UNDECIDED"] as const;
function notEstablished(reasons: readonly string[]): CpmmSecurityScopedResult {
  return {
    status: "NOT_ESTABLISHED",
    reasons,
    scope: CPMM_PAPER_SECURITY_SCOPE,
    lp: null,
    mintAuthority: null,
    freezeAuthority: null,
    tokenProgram: null,
    slots: { lpContextSlot: null, mintContextSlot: null, slotCoherence: "NOT_CLAIMED" },
    lpAndAuthoritiesSatisfied: false,
    rugCheckRequirement: "UNDECIDED",
    bundlerRequirement: "UNDECIDED",
    securityRequirementsComplete: false,
    outstanding: OUTSTANDING,
  };
}

/** Reconstructed raw evidence: the same representation the run captured, from original bytes. */
export interface CpmmSecurityReconstruction {
  readonly evidence: CpmmSecurityRawEvidence;
  /** Components whose response body is not retained `ORIGINAL` (redacted or withheld). */
  readonly bodyUnavailable: readonly CpmmSecurityComponent[];
  /** JSON-RPC components whose request body is not retained `ORIGINAL`. */
  readonly requestUnavailable: readonly CpmmSecurityComponent[];
}

function reconstruct(bundle: LoadedBundle): CpmmSecurityReconstruction {
  const slots: Record<string, CpmmSecurityComponentSlot> = {};
  const bodyUnavailable: CpmmSecurityComponent[] = [];
  const requestUnavailable: CpmmSecurityComponent[] = [];
  for (const component of COMPONENTS) {
    const presence = bundle.plan.components[component];
    const exchange = bundle.exchanges.get(component);
    if (presence.presence === "ABSENT" || exchange === undefined) {
      slots[SLOT_KEYS[component]] = {
        absent: presence.presence === "ABSENT" ? presence.reason : "NOT_REQUESTED",
      };
      continue;
    }
    let requestBody: string | null = null;
    if (exchange.request.kind === "JSON_RPC") {
      if (exchange.request.body.state === "ORIGINAL") {
        requestBody = storedBytes(exchange.request.body)!.toString("utf8");
      } else {
        requestUnavailable.push(component);
      }
    }
    let body: Buffer | null = null;
    if (exchange.response.state === "ORIGINAL") body = storedBytes(exchange.response);
    else if (exchange.response.state !== "NOT_CAPTURED") bodyUnavailable.push(component);
    slots[SLOT_KEYS[component]] = {
      component,
      entry: { ...exchange.entry },
      requestBody,
      bodyState: exchange.bodyState,
      body,
      observedBodyBytes: exchange.observedBodyBytes,
      maxResponseBytes: exchange.maxResponseBytes,
    };
  }
  return {
    evidence: slots as unknown as CpmmSecurityRawEvidence,
    bodyUnavailable,
    requestUnavailable,
  };
}

/**
 * Read-only. The raw evidence a verifier reconstructs from a bundle that passes integrity; never
 * used by a run. Returns `null` when integrity fails.
 */
export function reconstructCpmmSecurityRawEvidence(dir: string): CpmmSecurityReconstruction | null {
  try {
    return reconstruct(loadBundle(dir, () => undefined));
  } catch {
    return null;
  }
}

function transportResult(bundle: LoadedBundle): {
  contradictions: string[];
  missingTiming: CpmmSecurityMissingTiming[];
} {
  const contradictions: string[] = [];
  const { plan, ledger, exchanges } = bundle;
  const owned = new Map<number, CpmmSecurityComponent>();
  for (const [component, exchange] of exchanges) {
    const violations = transportViolations(
      {
        component,
        entry: exchange.entry,
        bodyState: exchange.bodyState,
        bodyBytes:
          exchange.response.state === "NOT_CAPTURED" ? null : exchange.response.originalBytes,
        observedBodyBytes: exchange.observedBodyBytes,
        maxResponseBytes: exchange.maxResponseBytes,
        overflowExcessBytes: exchange.overflowExcessBytes,
      },
      plan.sessionLanes,
    );
    for (const rule of violations) contradictions.push(`MISMATCH:TRANSPORT_${rule}:${component}`);
    // Retained form (§6.5): the sealer withholds every partial body whole and never captures an
    // unread one, so a stored overflow prefix (ORIGINAL or REDACTED), a partial-body handling on
    // another body state, or a captured unread body is a contradiction, whatever the digests say.
    const overflowForm =
      exchange.response.state === "WITHHELD" && exchange.handling === "WITHHELD_PARTIAL_BODY";
    const notReadForm = exchange.response.state === "NOT_CAPTURED";
    if (
      (exchange.bodyState === "PARTIAL_OVERFLOW") !== overflowForm ||
      (exchange.bodyState === "NOT_READ") !== notReadForm
    ) {
      contradictions.push(`MISMATCH:RESPONSE_FORM:${component}`);
    }
    if (exchange.request.kind === "JSON_RPC" && exchange.request.body.state === "ORIGINAL") {
      const body = storedBytes(exchange.request.body)!.toString("utf8");
      const request = parseRpcRequest(
        component,
        body,
        exchange.entry.jsonRpcId,
        plan.minimumContextSlot,
      );
      if (request === null) contradictions.push(`MISMATCH:REQUEST_STRUCTURE:${component}`);
      else if (
        (request.component === "LP_BATCH" &&
          exchange.entry.requestedIdentity !== request.keys[0]) ||
        (request.component === "MINT_ACCOUNT" && exchange.entry.requestedIdentity !== request.mint)
      ) {
        contradictions.push(`MISMATCH:REQUEST_IDENTITY:${component}`);
      }
    }
    // L6: ownership and labels.
    const e = exchange.entry;
    if (e.owner !== "SECURITY")
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:OWNER_INVALID:${component}`);
    if (e.lane !== COMPONENT_LANES[component]) {
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:LANE_INVALID:${component}`);
    }
    if (e.purpose !== CPMM_SECURITY_PURPOSES[component]) {
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:PURPOSE_INVALID:${component}`);
    }
    if (owned.has(e.seq)) contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:COMPONENT_DUPLICATED`);
    owned.set(e.seq, component);
  }
  const seen = new Set<number>();
  const securityPurposes = new Map<CpmmSecurityComponent, number>();
  for (const entry of ledger.entries) {
    if (seen.has(entry.seq))
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:SEQ_DUPLICATED:${entry.seq}`);
    seen.add(entry.seq);
    const component = SECURITY_PURPOSE_COMPONENT.get(entry.purpose);
    if (entry.owner === "SECURITY" && component !== undefined) {
      securityPurposes.set(component, (securityPurposes.get(component) ?? 0) + 1);
    }
    if (entry.ownership === "OWNED") {
      const exchange = exchanges.get(entry.component);
      if (exchange === undefined || owned.get(entry.seq) !== entry.component) {
        contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_UNCLAIMED:${entry.seq}`);
      } else {
        const fields: Record<string, unknown> = { ...entry };
        delete fields.ownership;
        delete fields.component;
        if (!sameJson(fields, exchange.entry)) {
          contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_DIFFERENT:${entry.component}`);
        }
      }
    } else if (owned.has(entry.seq)) {
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_MISSING:${owned.get(entry.seq)}`);
    }
  }
  for (const [seq, component] of owned) {
    if (!seen.has(seq))
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_MISSING:${component}`);
  }
  for (const component of COMPONENTS) {
    const count = securityPurposes.get(component) ?? 0;
    if (count > 1)
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:COMPONENT_DUPLICATED:${component}`);
    else if (count === 1 && !exchanges.has(component)) {
      contradictions.push(`MISMATCH:LEDGER_OWNERSHIP:UNCLAIMED_SECURITY_DISPATCH:${component}`);
    }
  }
  const chronology = chronologyFindings(ledger.entries, plan.sessionLanes, owned);
  return {
    contradictions: [...contradictions, ...chronology.contradictions],
    missingTiming: chronology.missingTiming,
  };
}

const CLAIM_PARTS = Object.freeze({
  LP_BATCH: [["LP", "lp"]],
  MINT_ACCOUNT: [
    ["MINT_AUTHORITY", "mintAuthority"],
    ["FREEZE_AUTHORITY", "freezeAuthority"],
    ["TOKEN_PROGRAM", "tokenProgram"],
  ],
  RUGCHECK: [["RUGCHECK", "rugCheck"]],
  BUNDLER: [["BUNDLER", "bundler"]],
} as const);
type ClaimPartKey =
  | "lp"
  | "mintAuthority"
  | "freezeAuthority"
  | "tokenProgram"
  | "rugCheck"
  | "bundler";

/** Every differing field, by name. */
function compareFields(name: string, claimed: unknown, recomputed: unknown): string[] {
  const a = isRecord(claimed) ? claimed : {};
  const b = isRecord(recomputed) ? recomputed : {};
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return keys
    .filter((key) => !sameJson(a[key] ?? null, b[key] ?? null))
    .map((key) => `MISMATCH:CLAIM_${name}.${key}`);
}

/** Stage 4a's conditional shape: a positive result always carries provenance (§9.4, PARTIAL). */
function shapeFindings(name: string, key: ClaimPartKey, part: Record<string, unknown>): string[] {
  const bad = (): string[] => [`MISMATCH:CLAIM_SHAPE:${name}`];
  if (key === "lp") {
    const positive = part.status === "QUALIFIED" || part.status === "BELOW_THRESHOLD";
    if (part.satisfied === true && part.status !== "QUALIFIED") return bad();
    if (positive && (part.code !== null || part.facts === null || part.provenance === null))
      return bad();
    if (!positive && part.code === null) return bad();
    if (part.facts !== null && part.provenance === null) return bad();
    return [];
  }
  if (key === "tokenProgram") {
    if (part.passed === true && (part.code !== null || part.program === null)) return bad();
    if (part.passed !== true && part.code === null) return bad();
    return [];
  }
  if (key === "rugCheck" || key === "bundler") {
    if ((part.available === true) !== (part.provenance !== null)) return bad();
    if ((part.available === true) !== (part.code === null)) return bad();
    return [];
  }
  if (part.passed === true && (part.code !== null || part.provenance === null)) return bad();
  if (part.passed !== true && part.code === null) return bad();
  return [];
}

interface ComponentContext {
  readonly component: CpmmSecurityComponent;
  readonly basis: CpmmSecurityBasis;
  readonly requestUnavailable: boolean;
  readonly entry: LedgerEntry | null;
}

function comparePartial(
  ctx: ComponentContext,
  name: string,
  key: ClaimPartKey,
  claimed: Record<string, unknown>,
  recomputed: Record<string, unknown>,
  decisionTimeMs: number,
): { findings: string[]; limited: string[] } {
  const findings = shapeFindings(name, key, claimed);
  const limited: string[] = [];
  if (
    !ctx.requestUnavailable &&
    typeof claimed.code === "string" &&
    METADATA_SETS[ctx.component].has(claimed.code)
  ) {
    findings.push(`MISMATCH:CLAIM_${name}.code`);
  }
  if (key === "lp" && !sameJson(claimed.bindingCodes, recomputed.bindingCodes)) {
    findings.push(`MISMATCH:CLAIM_${name}.bindingCodes`);
  }
  const entry = ctx.entry!;
  const ledgerTiming: Record<string, unknown> = {
    dispatchedAtMs: entry.dispatchedAtMs,
    completedAtMs: entry.completedAtMs,
    retrievalAgeMs: decisionTimeMs - entry.dispatchedAtMs,
  };
  if (key === "lp") {
    ledgerTiming.requestId = entry.jsonRpcId;
    ledgerTiming.httpStatus = entry.httpStatus;
  }
  const provenance = claimed.provenance;
  if (isRecord(provenance)) {
    for (const [field, expected] of Object.entries(ledgerTiming)) {
      if (!sameJson(provenance[field] ?? null, expected ?? null)) {
        findings.push(`MISMATCH:CLAIM_${name}.provenance.${field}`);
      }
    }
    for (const field of Object.keys(provenance)) {
      if (!(field in ledgerTiming)) limited.push(`CLAIM_${name}.provenance.${field}`);
    }
  }
  for (const field of Object.keys(claimed)) {
    if (field === "provenance" || (key === "lp" && field === "bindingCodes")) continue;
    limited.push(`CLAIM_${name}.${field}`);
  }
  return { findings, limited };
}

async function assess(
  bundle: LoadedBundle,
): Promise<Omit<CpmmSecurityVerification, "manifestSha256" | "integrity">> {
  const { plan, exchanges, claim } = bundle;
  // Retention (§9.2).
  const retentionComponents: Record<string, unknown> = {};
  let complete = true;
  for (const component of COMPONENTS) {
    const presence = plan.components[component];
    const exchange = exchanges.get(component);
    if (presence.presence === "ABSENT" || exchange === undefined) {
      retentionComponents[component] = {
        presence: "ABSENT",
        reason: presence.presence === "ABSENT" ? presence.reason : null,
      };
      continue;
    }
    const request = exchange.request.kind === "JSON_RPC" ? exchange.request.body.state : null;
    if (request !== null && request !== "ORIGINAL") complete = false;
    if (exchange.response.state !== "ORIGINAL" && exchange.response.state !== "NOT_CAPTURED")
      complete = false;
    retentionComponents[component] = {
      presence: "EXCHANGE",
      request,
      response: exchange.response.state,
      responseClass: exchange.responseClass,
      handling: exchange.handling,
    };
  }
  const ownedCount = bundle.ledger.entries.filter((e) => e.ownership === "OWNED").length;
  const retention = {
    status: complete ? ("COMPLETE" as const) : ("LIMITED" as const),
    components: retentionComponents as Record<CpmmSecurityComponent, unknown>,
    ledger: { owned: ownedCount, unrelated: bundle.ledger.entries.length - ownedCount },
  };
  // Transport (§9.3).
  const transport = transportResult(bundle);
  const sealedClaims = {
    target: plan.target,
    decisionTimeMs: plan.decisionTimeMs,
    minimumContextSlot: plan.minimumContextSlot,
    provenance: plan.provenance,
    sessionLanes: plan.sessionLanes,
    componentVersions: plan.componentVersions,
    runtimeClaim: claim,
  };
  const base = {
    retention,
    transport: { status: "EVALUATED" as const, ...transport },
    sealedClaims,
    flags: CPMM_SECURITY_EVIDENCE_FALSE_FLAGS,
  };
  if (!bundle.constantsSupported) {
    return {
      ...base,
      recomputation: {
        status: "NOT_EVALUATED",
        findings: ["EVALUATOR_VERSION_UNSUPPORTED"],
        components: null,
        recomputed: null,
      },
      scoped: notEstablished(["EVALUATOR_VERSION_UNSUPPORTED"]),
    };
  }

  // Recomputation (§9.4).
  const reconstruction = reconstruct(bundle);
  const requestUnavailable = new Set(reconstruction.requestUnavailable);
  const t3 = hasT3Policy(bundle.schemaVersion);
  const built = buildEvaluationInput(
    {
      target: plan.target,
      decisionTimeMs: plan.decisionTimeMs,
      minimumContextSlot: plan.minimumContextSlot,
      evidence: reconstruction.evidence,
      ...(t3
        ? { requirementPolicy: plan.requirementPolicy, captureLedger: plan.captureLedger }
        : {}),
    },
    new Set(reconstruction.bodyUnavailable),
    requestUnavailable,
  );
  if (!built.ok) {
    const findings = [`MISMATCH:BUILDER_REFUSED:${built.code}`];
    return {
      ...base,
      recomputation: { status: "MISMATCH", findings, components: null, recomputed: null },
      scoped: notEstablished(["CONTRADICTION"]),
    };
  }
  const result = await evaluateCpmmPaperSecurityContext(built.params);
  const recomputed = JSON.parse(
    canonicalJson(projectCpmmSecurityRuntimeClaim(result)),
  ) as CpmmSecurityRuntimeClaim;
  const D = plan.decisionTimeMs;
  const bodyUnavailable = new Set(reconstruction.bodyUnavailable);

  const contexts = new Map<CpmmSecurityComponent, ComponentContext>();
  for (const component of COMPONENTS) {
    const exchange = exchanges.get(component);
    let basis: CpmmSecurityBasis = "FULL";
    if (exchange !== undefined) {
      const code = (recomputed[CLAIM_PARTS[component][0][1]] as { code: string | null }).code;
      if (requestUnavailable.has(component)) basis = "PARTIAL";
      else if (bodyUnavailable.has(component)) {
        basis = code !== null && METADATA_SETS[component].has(code) ? "METADATA" : "PARTIAL";
      }
    }
    contexts.set(component, {
      component,
      basis,
      requestUnavailable: requestUnavailable.has(component),
      entry: exchange?.entry ?? null,
    });
  }

  const componentFindings = new Map<CpmmSecurityComponent, string[]>(
    COMPONENTS.map((c) => [c, []]),
  );
  const componentLimited = new Map<CpmmSecurityComponent, string[]>(COMPONENTS.map((c) => [c, []]));
  const topFindings: string[] = [];
  // Account positions.
  const lpPresent = exchanges.has("LP_BATCH");
  const lpExchange = exchanges.get("LP_BATCH");
  const lpRequest =
    lpExchange?.request.kind === "JSON_RPC" && lpExchange.request.body.state === "ORIGINAL"
      ? parseRpcRequest(
          "LP_BATCH",
          storedBytes(lpExchange.request.body)!.toString("utf8"),
          lpExchange.entry.jsonRpcId,
          plan.minimumContextSlot,
        )
      : null;
  const derivedAccounts = deriveLpAccounts(
    lpPresent,
    lpRequest?.component === "LP_BATCH" ? lpRequest.keys : null,
    lpExchange?.response.state === "ORIGINAL" ? storedBytes(lpExchange.response) : null,
  );
  if (!sameJson(derivedAccounts, bundle.lpAccounts))
    componentFindings.get("LP_BATCH")!.push("MISMATCH:LP_ACCOUNTS");

  if (claim !== null) {
    for (const field of ["status", "target", "decisionTimeMs", "minimumContextSlot"] as const) {
      if (!sameJson(claim[field], recomputed[field])) {
        topFindings.push(`MISMATCH:CLAIM_${field === "status" ? "STATUS" : field}`);
      }
    }
    for (const component of COMPONENTS) {
      const ctx = contexts.get(component)!;
      for (const [name, key] of CLAIM_PARTS[component]) {
        const claimed = claim[key] as unknown as Record<string, unknown>;
        const recomputedPart = recomputed[key] as unknown as Record<string, unknown>;
        if (!exchanges.has(component)) {
          if (!sameJson(claimed, recomputedPart)) {
            componentFindings.get(component)!.push(`MISSING_EVIDENCE:CLAIM_${name}`);
          }
        } else if (ctx.basis === "PARTIAL") {
          const partial = comparePartial(ctx, name, key, claimed, recomputedPart, D);
          componentFindings.get(component)!.push(...partial.findings);
          componentLimited.get(component)!.push(...partial.limited);
        } else {
          componentFindings.get(component)!.push(...compareFields(name, claimed, recomputedPart));
        }
      }
    }
    // Aggregate: lpAndAuthoritiesSatisfied is established when LP and mint are both established,
    // or when an established LP or mint part already shows it false.
    const lpCtx = contexts.get("LP_BATCH")!;
    const mintCtx = contexts.get("MINT_ACCOUNT")!;
    const lpEstablishedNegative = lpCtx.basis !== "PARTIAL" && recomputed.lp.satisfied === false;
    const mintEstablishedNegative =
      mintCtx.basis !== "PARTIAL" &&
      !(
        recomputed.mintAuthority.passed &&
        recomputed.freezeAuthority.passed &&
        recomputed.tokenProgram.passed
      );
    const satisfiedEstablished =
      (lpCtx.basis !== "PARTIAL" && mintCtx.basis !== "PARTIAL") ||
      lpEstablishedNegative ||
      mintEstablishedNegative;
    // T3 (schema 2): requirement codes depend on both provider bodies; securityRequirementsComplete
    // also on LP and mint. Each is compared only where its inputs are established.
    const providersEstablished =
      contexts.get("RUGCHECK")!.basis !== "PARTIAL" && contexts.get("BUNDLER")!.basis !== "PARTIAL";
    const recomputedCodes = (recomputed.aggregate as { requirementCodes?: readonly string[] })
      .requirementCodes;
    const completeEstablished =
      providersEstablished &&
      (satisfiedEstablished || (recomputedCodes !== undefined && recomputedCodes.length > 0));
    for (const field of Object.keys({ ...claim.aggregate, ...recomputed.aggregate }).sort()) {
      if (field === "lpAndAuthoritiesSatisfied" && !satisfiedEstablished) continue;
      if (t3 && field === "requirementCodes" && !providersEstablished) continue;
      if (t3 && field === "securityRequirementsComplete" && !completeEstablished) continue;
      const a = (claim.aggregate as Record<string, unknown>)[field];
      const b = (recomputed.aggregate as Record<string, unknown>)[field];
      if (!sameJson(a ?? null, b ?? null)) topFindings.push(`MISMATCH:CLAIM_AGGREGATE.${field}`);
    }
  }

  // Transport contradictions and missing timing attributed to components.
  const seqComponent = new Map<number, CpmmSecurityComponent>();
  for (const [component, exchange] of exchanges) seqComponent.set(exchange.entry.seq, component);
  const ledgerPrev = new Map<number, number>();
  {
    const bySeq = [...bundle.ledger.entries].sort((a, b) => a.seq - b.seq);
    for (const lane of PAPER_REQUEST_LANES) {
      const onLane = bySeq.filter((e) => e.lane === lane);
      for (let i = 1; i < onLane.length; i++) ledgerPrev.set(onLane[i]!.seq, onLane[i - 1]!.seq);
    }
  }
  const attributed = new Map<CpmmSecurityComponent, string[]>(COMPONENTS.map((c) => [c, []]));
  for (const finding of transport.contradictions) {
    const parts = finding.split(":");
    const last = parts.at(-1)!;
    if ((COMPONENTS as readonly string[]).includes(last)) {
      attributed.get(last as CpmmSecurityComponent)!.push(finding);
      continue;
    }
    const seq = Number(last);
    if (Number.isSafeInteger(seq)) {
      const pairRule =
        finding.startsWith("MISMATCH:LEDGER_L1:") || finding.startsWith("MISMATCH:LEDGER_L2:");
      for (const s of pairRule ? [seq, ledgerPrev.get(seq)] : [seq]) {
        const c = s === undefined ? undefined : seqComponent.get(s);
        if (c !== undefined && !attributed.get(c)!.includes(finding))
          attributed.get(c)!.push(finding);
      }
    }
  }
  for (const item of transport.missingTiming) {
    for (const c of item.components)
      componentFindings.get(c)!.push(`MISSING_EVIDENCE:TIMING:${item.code}`);
  }

  const components = {} as Record<CpmmSecurityComponent, CpmmSecurityRecomputedComponent>;
  for (const component of COMPONENTS) {
    const ctx = contexts.get(component)!;
    const findings = [...attributed.get(component)!, ...componentFindings.get(component)!];
    const statuses: CpmmSecurityComponentStatus[] = [];
    if (findings.some((f) => f.startsWith("MISMATCH:"))) statuses.push("MISMATCH");
    if (findings.some((f) => f.startsWith("MISSING_EVIDENCE:"))) statuses.push("MISSING_EVIDENCE");
    if (ctx.basis === "PARTIAL") statuses.push("LIMITED_BY_REDACTION");
    if (claim === null) statuses.push("NO_RECORDED_RESULT");
    components[component] = {
      status: worst(statuses),
      basis: ctx.basis,
      findings,
      limitedFields: componentLimited.get(component)!,
    };
  }
  const allFindings = [
    ...transport.contradictions,
    ...topFindings,
    ...COMPONENTS.flatMap((c) => componentFindings.get(c)!),
  ];
  const overallStatuses: CpmmSecurityComponentStatus[] = COMPONENTS.map(
    (c) => components[c].status,
  );
  if (topFindings.length > 0 || transport.contradictions.length > 0)
    overallStatuses.push("MISMATCH");
  if (claim === null) overallStatuses.push("NO_RECORDED_RESULT");
  const recomputation = {
    status: worst(overallStatuses),
    findings: allFindings,
    components,
    recomputed,
  };

  // Scoped result (§9.7).
  const reasons: string[] = [];
  if (allFindings.some((f) => f.startsWith("MISMATCH:"))) reasons.push("CONTRADICTION");
  if (transport.missingTiming.some((m) => m.ownedInvolved)) reasons.push("TIMING_MISSING");
  if (allFindings.some((f) => f.startsWith("MISSING_EVIDENCE:CLAIM_")))
    reasons.push("MISSING_EVIDENCE");
  if (claim === null) reasons.push("NO_RECORDED_RESULT");
  if (components.LP_BATCH.basis === "PARTIAL") reasons.push("LP_EVIDENCE_UNAVAILABLE");
  if (components.MINT_ACCOUNT.basis === "PARTIAL") reasons.push("MINT_EVIDENCE_UNAVAILABLE");
  const established =
    reasons.length === 0 &&
    components.LP_BATCH.status === "REPRODUCED" &&
    components.MINT_ACCOUNT.status === "REPRODUCED";
  if (!established && reasons.length === 0) reasons.push("COMPONENT_NOT_REPRODUCED");
  const scopedBasis = (c: CpmmSecurityComponent): "FULL" | "METADATA" | null => {
    const b = components[c].basis;
    return b === "FULL" || b === "METADATA" ? b : null;
  };
  const lpBasis = scopedBasis("LP_BATCH");
  const mintBasis = scopedBasis("MINT_ACCOUNT");
  const authority = (
    part: CpmmSecurityRuntimeClaim["mintAuthority"] | CpmmSecurityRuntimeClaim["tokenProgram"],
  ) =>
    mintBasis === null
      ? null
      : { status: part.status, code: part.code, passed: part.passed, basis: mintBasis };
  const scoped: CpmmSecurityScopedResult = {
    status: established ? "ESTABLISHED" : "NOT_ESTABLISHED",
    reasons,
    scope: CPMM_PAPER_SECURITY_SCOPE,
    lp:
      lpBasis === null
        ? null
        : {
            status: recomputed.lp.status,
            code: recomputed.lp.code,
            satisfied: recomputed.lp.satisfied,
            basis: lpBasis,
          },
    mintAuthority: authority(recomputed.mintAuthority),
    freezeAuthority: authority(recomputed.freezeAuthority),
    tokenProgram: authority(recomputed.tokenProgram),
    slots: {
      lpContextSlot: lpBasis === null ? null : (recomputed.lp.provenance?.contextSlot ?? null),
      mintContextSlot:
        mintBasis === null ? null : (recomputed.mintAuthority.provenance?.slot ?? null),
      slotCoherence: "NOT_CLAIMED",
    },
    lpAndAuthoritiesSatisfied: established && recomputed.aggregate.lpAndAuthoritiesSatisfied,
    rugCheckRequirement: "UNDECIDED",
    bundlerRequirement: "UNDECIDED",
    securityRequirementsComplete: false,
    outstanding: OUTSTANDING,
  };
  if (!t3) return { ...base, recomputation, scoped };
  // T3 §3.2 (schema 2): provider parts and the recomputed policy values, never the sealed claims.
  const v2 = recomputed as CpmmSecurityRuntimeClaimV2;
  const providerPart = (
    c: "RUGCHECK" | "BUNDLER",
    part: CpmmSecurityRuntimeClaimV2["rugCheck"] | CpmmSecurityRuntimeClaimV2["bundler"],
  ) =>
    components[c].basis === "FULL"
      ? { status: part.status, code: part.code, available: part.available, basis: "FULL" as const }
      : null;
  const providersReproduced =
    components.RUGCHECK.status === "REPRODUCED" &&
    components.RUGCHECK.basis === "FULL" &&
    components.BUNDLER.status === "REPRODUCED" &&
    components.BUNDLER.basis === "FULL";
  const scopedV2: CpmmSecurityScopedResult = {
    ...scoped,
    rugCheckRequirement: v2.aggregate.rugCheckRequirement,
    bundlerRequirement: v2.aggregate.bundlerRequirement,
    securityRequirementsComplete:
      scoped.lpAndAuthoritiesSatisfied &&
      providersReproduced &&
      v2.aggregate.securityRequirementsComplete,
    outstanding: [],
    rugCheck: providerPart("RUGCHECK", v2.rugCheck),
    bundler: providerPart("BUNDLER", v2.bundler),
    requirementCodes: providersReproduced ? [...v2.aggregate.requirementCodes] : null,
  };
  return { ...base, recomputation, scoped: scopedV2 };
}

async function readAndVerify(dir: string): Promise<{
  verification: CpmmSecurityVerification;
  bundle: LoadedBundle | null;
}> {
  let manifestSha256: string | null = null;
  let bundle: LoadedBundle;
  const failed = (problem: string): CpmmSecurityVerification =>
    deepFreeze({
      integrity: { status: "FAILED", problems: [problem] },
      retention: { status: "NOT_EVALUATED", components: null, ledger: null },
      transport: { status: "NOT_EVALUATED", contradictions: [], missingTiming: [] },
      recomputation: { status: "NOT_EVALUATED", findings: [], components: null, recomputed: null },
      scoped: notEstablished(["INTEGRITY_FAILED"]),
      sealedClaims: null,
      manifestSha256,
      flags: CPMM_SECURITY_EVIDENCE_FALSE_FLAGS,
    });
  if (CONSTANTS_JSON === null)
    return { verification: failed("EVALUATOR_CONSTANTS_INVALID"), bundle: null };
  try {
    bundle = loadBundle(dir, (digest) => {
      manifestSha256 = digest;
    });
  } catch (e) {
    const problem =
      e instanceof Refused ? e.message : isMissing(e) ? "FILE_MISSING" : "BUNDLE_UNREADABLE";
    return { verification: failed(problem), bundle: null };
  }
  try {
    const assessed = await assess(bundle);
    return {
      verification: deepFreeze({
        integrity: { status: "VERIFIED", problems: [] },
        ...assessed,
        manifestSha256,
      }),
      bundle,
    };
  } catch (e) {
    return {
      verification: failed(e instanceof Refused ? e.message : "VERIFIER_FAILED"),
      bundle: null,
    };
  }
}

/** Asynchronous (Stage 4a's LP mint derivation is async) and read-only; returns frozen values. */
export async function verifyCpmmSecurityEvidence(dir: string): Promise<CpmmSecurityVerification> {
  return (await readAndVerify(dir)).verification;
}

export interface CpmmSecurityBindingContext {
  readonly target: { readonly poolAddress: string; readonly candidateMint: string };
  readonly targetSource: typeof PROVENANCE_LABELS.target;
  readonly decisionTimeMs: number;
  readonly decisionTimeSource: typeof PROVENANCE_LABELS.decisionTimeMs;
  readonly minimumContextSlot: number;
  readonly slotFloorSource: typeof PROVENANCE_LABELS.minimumContextSlot;
  readonly evaluatorConstants: unknown;
  readonly scoped: CpmmSecurityScopedResult;
}

/** One entry of the verified ledger projection (Stage 4c §10.1): exactly the stored fields. */
export type CpmmSecurityLedgerProjectionEntry =
  | {
      readonly ownership: "UNRELATED";
      readonly seq: number;
      readonly lane: PaperRequestLane;
      readonly owner: string;
      readonly purpose: string;
      readonly dispatchedAtMs: number;
      readonly completedAtMs: number | null;
    }
  | (PaperRequestLedgerEntry & {
      readonly ownership: "OWNED";
      readonly component: CpmmSecurityComponent;
    });
/**
 * The plan's supplied target, decision time and slot floor (Q §4), exactly as sealed. They stay
 * supplied values (`SUPPLIED_TARGET`, `SUPPLIED_DECISION_TIME`, `SUPPLIED_SLOT_FLOOR`); Q binds them.
 */
export interface CpmmSecurityPlanProjection {
  readonly target: { readonly poolAddress: string; readonly candidateMint: string };
  readonly decisionTimeMs: number;
  readonly minimumContextSlot: number;
}
/** The sealed whole-session ledger, from `seq` 1 (`startLength` is always 0). */
export interface CpmmSecurityLedgerProjection {
  readonly endLength: number;
  readonly entries: readonly CpmmSecurityLedgerProjectionEntry[];
}
/**
 * T3: the sealed evidence schema, and for schemas 2 and 3 the policy and capture ledger as sealed;
 * for schema 3 (revision 4) the recognized detection policy's id (display only).
 */
export interface CpmmSecuritySchemaProjection {
  readonly evidenceSchemaVersion: EvidenceSchemaVersion;
  readonly requirementPolicy: unknown;
  readonly captureLedger: readonly CpmmSecurityCaptureEntry[] | null;
  readonly responseDetectionPolicyId: string | null;
}

/**
 * Credential-free, digest-bound export for later slices (§11). `context` is non-null only when the
 * scoped result is ESTABLISHED; no payload, account bytes or claim is exported. The digest is of
 * the manifest bytes read, even on failure. Stage 4c amendment: `ledger` (the stored ledger
 * fields) and `sessionLanes` (the plan's supplied lane limits) come from the same verified read and
 * are non-null whenever integrity is VERIFIED, whatever the scoped status. Q amendment: `plan`
 * (the supplied target, decision time and slot floor, still supplied values) likewise.
 */
export async function verifyCpmmSecurityEvidenceForBinding(dir: string): Promise<{
  readonly verification: CpmmSecurityVerification;
  readonly manifestSha256: string | null;
  readonly context: CpmmSecurityBindingContext | null;
  readonly ledger: CpmmSecurityLedgerProjection | null;
  readonly plan: CpmmSecurityPlanProjection | null;
  readonly sessionLanes: Readonly<
    Record<PaperRequestLane, { readonly pacingMs: number; readonly maxResponseBytes: number }>
  > | null;
  /** T3: null when integrity fails. */
  readonly schema: CpmmSecuritySchemaProjection | null;
}> {
  const { verification, bundle } = await readAndVerify(dir);
  const verified = bundle !== null && verification.integrity.status === "VERIFIED";
  const result = {
    verification,
    manifestSha256: verification.manifestSha256,
    ledger: verified
      ? {
          endLength: bundle.ledger.endLength,
          entries: bundle.ledger.entries.map((e) => ({ ...e })),
        }
      : null,
    sessionLanes: verified
      ? (JSON.parse(JSON.stringify(bundle.plan.sessionLanes)) as typeof bundle.plan.sessionLanes)
      : null,
    plan: verified
      ? {
          target: {
            poolAddress: bundle.plan.target.poolAddress,
            candidateMint: bundle.plan.target.candidateMint,
          },
          decisionTimeMs: bundle.plan.decisionTimeMs,
          minimumContextSlot: bundle.plan.minimumContextSlot,
        }
      : null,
    schema: verified
      ? {
          evidenceSchemaVersion: bundle.schemaVersion,
          requirementPolicy:
            bundle.plan.requirementPolicy === undefined
              ? null
              : (JSON.parse(JSON.stringify(bundle.plan.requirementPolicy)) as unknown),
          captureLedger:
            bundle.plan.captureLedger === undefined
              ? null
              : bundle.plan.captureLedger.map((e) => ({ ...e })),
          responseDetectionPolicyId: bundle.plan.responseDetectionPolicy?.id ?? null,
        }
      : null,
  };
  if (bundle === null || verification.scoped.status !== "ESTABLISHED") {
    return deepFreeze({ ...result, context: null });
  }
  return deepFreeze({
    ...result,
    context: {
      target: { ...bundle.plan.target },
      targetSource: PROVENANCE_LABELS.target,
      decisionTimeMs: bundle.plan.decisionTimeMs,
      decisionTimeSource: PROVENANCE_LABELS.decisionTimeMs,
      minimumContextSlot: bundle.plan.minimumContextSlot,
      slotFloorSource: PROVENANCE_LABELS.minimumContextSlot,
      evaluatorConstants: bundle.plan.evaluatorConstants,
      scoped: verification.scoped,
    },
  });
}
