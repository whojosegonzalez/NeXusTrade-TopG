/**
 * V5 history verification (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md
 * §8, §9, revision 5.3, 5.3a): the profile binding (checks 1–8, check 8 over the tracker's
 * dispatches and its sealed reservations), the one-for-one ledger binding (R1–R5),
 * dispositions with annotations, conformance checks, tiers over sealed brackets, the observed timing
 * report and attribution fixed at `NOT_ESTABLISHED`.
 *
 * Report-only and read-only. Every run constant comes from the frozen V5 profile passed in, never
 * from the bundle. Every timing and budget check uses the verified observation ledger's values;
 * the bundle supplies response content only for pairs that R1–R3 bound, and the observation's
 * sealed tracker responses decide whether a tracker copy is usable. Nothing here changes `W`,
 * Q, the decision or any eligibility verdict, and the one-minute reconciliation never reads it.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  CPMM_HISTORY_RETRIEVAL_PURPOSE,
  cpmmHistoryRetrievalSet,
  cpmmTransactionResponseView,
  type CpmmHistoryRetrievalLimits,
  type CpmmHistorySet,
} from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";
import {
  CPMM_TX_PURPOSE,
  cpmmGetTransactionRequestBody,
} from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import {
  CPMM_EVIDENCE_FILES,
  type CpmmObservationSessionLedger,
} from "./cpmm-pool-observation-evidence.js";
import { analyzePoolActivityResponse } from "./cpmm-pool-activity-check.js";
import { CPMM_RUN_TRANSACTION_REQUEST } from "./cpmm-pool-observation-run.js";
import {
  CPMM_HISTORY_RETRIEVAL_LEDGER_FIELDS,
  type CpmmRetrievalBundleRead,
} from "./cpmm-history-retrieval-evidence.js";

/** The verifier's only own constant: the clock rounding of the timeout check (contract §9). */
export const CPMM_HISTORY_TIMEOUT_ROUNDING_MS = 1;
/** The run's transaction request policy, which history reuses (one source, so they cannot drift). */
export const CPMM_HISTORY_TRANSACTION_VERSION =
  CPMM_RUN_TRANSACTION_REQUEST.maxSupportedTransactionVersion;
/** The lane pacing floor of a hold interval (contract §5.2). */
const HOLD_FLOOR_MS = 2_500;
const WINDOW_MS = 60_000;
const ENUMERATION_PURPOSES = new Set([
  "CPMM_HISTORY_CUTOFF_SLOT",
  "CPMM_HISTORY_CUTOFF_BLOCK_TIME",
  "CPMM_HISTORY_PAGE",
]);
const START_KINDS = new Set(["DIRECT_ACCOUNT_START", "DEQUEUED_ACCOUNT_START"]);
/** Owner work begins when a notification is queued or started directly (a dequeue continues it). */
const OWNER_WORK_START_KINDS = new Set([
  "ENQUEUED",
  "DIRECT_ACCOUNT_START",
  "DEQUEUED_ACCOUNT_START",
]);
const END_KINDS = new Set(["ACCOUNT_SETTLED", "ACCOUNT_THREW", "ACCOUNT_REJECTED", "ABANDONED"]);
/** The ends of an account call (`ABANDONED` ends queued work, which made no call). */
const ACCOUNT_END_KINDS = new Set(["ACCOUNT_SETTLED", "ACCOUNT_THREW", "ACCOUNT_REJECTED"]);

export const CPMM_HISTORY_ATTRIBUTION = Object.freeze({
  historyContributionToTrackerWaitMs: "NOT_ESTABLISHED",
  historyContributionToEnumerationStartMs: "NOT_ESTABLISHED",
  historyEffectOnCutoff: "NOT_ESTABLISHED",
  historyEffectOnTrackerCapacity: "NOT_ESTABLISHED",
  historyEffectOnQueueTimeout: "NOT_ESTABLISHED",
  historyEffectOnQualification: "NOT_ESTABLISHED",
} as const);

/** Findings that refuse every history-derived coverage (contract §8.5, §9). */
const REFUSING = [
  /^PROFILE_LABEL$/,
  /^PROFILE_LIMITS$/,
  /^PROFILE_BINDING_MISMATCH$/,
  /^HISTORY_CONSTANTS_MISMATCH$/,
  /^HISTORY_SET_MISMATCH$/,
  /^HISTORY_SCHEDULER_EVIDENCE_MISSING$/,
  /^TRACKER_CAPACITY_EXCEEDED:(DISPATCHES|RESERVATIONS)$/,
  /^RETRIEVAL_/,
  /^HISTORY_DISPATCH_OUTSIDE_WINDOW/,
  /^HISTORY_BUDGET_EXCEEDED$/,
  /^HISTORY_TIMEOUT_INCONSISTENT/,
  // A failure inside the verifier leaves nothing judged: it refuses, never reports AVAILABLE.
  /^HISTORY_VERIFIER_THREW$/,
];

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const own = (v: unknown, k: string): unknown =>
  isRec(v) && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined;
const get = (v: unknown, ...keys: string[]): unknown => keys.reduce((x, k) => own(x, k), v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const sha256 = (b: string | Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** Sorted-key JSON (arrays keep their order): the profile digest's basis. */
export function cpmmHistoryCanonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(norm)
      : isRec(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, norm(x[k])]),
          )
        : x;
  return JSON.stringify(norm(v));
}

// ---------------------------------------------------------------------------------------------
// The sealed bootstrap page (for H, recomputed from sealed bytes)
// ---------------------------------------------------------------------------------------------

export interface CpmmSealedBootstrapPage {
  readonly seq: number;
  readonly completedAtMs: number;
  readonly set: CpmmHistorySet;
}

function readFile(dir: string, rel: string): string | null {
  try {
    const p = path.join(dir, ...rel.split("/"));
    const st = lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink > 1 || st.size > 8_388_608) return null;
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/**
 * The bootstrap bundle's page, read through the manifest digest the result records, and the history
 * set the frozen limits give for it. Null when anything is missing, altered, redacted or unreadable.
 */
export function readCpmmSealedBootstrapPage(
  bootstrapDir: unknown,
  manifestSha256: unknown,
  limits: Pick<CpmmHistoryRetrievalLimits, "maxDispatches" | "selectionLookbackMs">,
): CpmmSealedBootstrapPage | null {
  try {
    if (typeof bootstrapDir !== "string" || !path.isAbsolute(bootstrapDir)) return null;
    const manifestText = readFile(bootstrapDir, "history-manifest.json");
    if (manifestText === null || sha256(manifestText) !== manifestSha256) return null;
    const files = arr(own(JSON.parse(manifestText), "files"));
    for (const f of files) {
      const p = own(f, "path");
      // Confined to the sealed exchange shape; nothing listed can leave the bundle directory.
      if (typeof p !== "string" || !/^exchanges\/[0-9]{6}\.json$/.test(p)) continue;
      const text = readFile(bootstrapDir, p);
      if (text === null || sha256(text) !== own(f, "sha256")) return null;
      const doc = JSON.parse(text) as unknown;
      if (own(doc, "requestKind") !== "BOOTSTRAP_PAGE") continue;
      const body = own(doc, "body");
      const entry = own(doc, "entry");
      if (
        !isRec(body) ||
        body.payloadOmitted !== null ||
        body.withheldReason !== null ||
        body.payloadRedacted !== false ||
        typeof body.stored !== "string"
      ) {
        return null;
      }
      const bytes =
        body.storedEncoding === "base64"
          ? Buffer.from(body.stored, "base64")
          : Buffer.from(body.stored, "utf8");
      const id = own(entry, "jsonRpcId");
      const completedAtMs = own(entry, "completedAtMs");
      const seq = own(entry, "seq");
      if (sha256(bytes) !== body.originalSha256 || !isInt(id) || !isInt(completedAtMs)) return null;
      if (!isInt(seq)) return null;
      const a = analyzePoolActivityResponse(bytes, id);
      if (a.kind !== "PAGE") return null;
      return {
        seq,
        completedAtMs,
        set: cpmmHistoryRetrievalSet(a.page.records, completedAtMs, limits),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** A sealed tracker response body, as the observation bundle holds it. */
export type CpmmSealedTrackerResponse =
  | { readonly state: "ORIGINAL"; readonly text: string }
  | { readonly state: "REDACTED" | "UNAVAILABLE" };

/** One resolution-ledger record: the signature and the adapter's verbatim fact kind. */
export interface CpmmSealedTrackerRecord {
  readonly signature: string;
  /** Null while pending or after an exception: whether the adapter reserved it is not known. */
  readonly factKind: string | null;
}

/** The observation bundle's sealed tracker evidence (contract §8.1, §8.4, §9 check 8). */
export interface CpmmSealedTrackerEvidence {
  /** Tracker (`CPMM_TX_PURPOSE`) response bodies by session `seq`. */
  readonly responses: ReadonlyMap<number, CpmmSealedTrackerResponse>;
  /** Every resolution-ledger record, or null when the ledger's records were not read. */
  readonly ledgerRecords: readonly CpmmSealedTrackerRecord[] | null;
}

/**
 * The adapter's facts given before it reserves a signature: an invalid notification or gate, a
 * signature already reserved, and the capacity refusal itself. Every other fact follows a
 * reservation (`RaydiumCpmmTransactionSourceAdapter.resolve`, steps 1–2).
 */
const NOT_RESERVED_FACTS = new Set([
  "INVALID_NOTIFICATION",
  "INVALID_GATE",
  "DUPLICATE_NOTIFICATION",
  "TRACKING_CAPACITY_REACHED",
]);

function sealedTrackerResponse(doc: unknown): CpmmSealedTrackerResponse {
  const body = own(doc, "body");
  if (own(doc, "bodyState") !== "COMPLETE" || !isRec(body)) return { state: "UNAVAILABLE" };
  if (body.payloadOmitted !== null || body.withheldReason !== null) return { state: "UNAVAILABLE" };
  if (body.payloadRedacted !== false) return { state: "REDACTED" };
  if (typeof body.stored !== "string") return { state: "UNAVAILABLE" };
  const bytes =
    body.storedEncoding === "base64"
      ? Buffer.from(body.stored, "base64")
      : Buffer.from(body.stored, "utf8");
  if (sha256(bytes) !== body.originalSha256) return { state: "UNAVAILABLE" };
  return { state: "ORIGINAL", text: bytes.toString("utf8") };
}

/**
 * The observation bundle's tracker response bodies and resolution-ledger records, read through the
 * manifest digest the result records (the observation verifier has already verified the bundle).
 * Null when the manifest or any listed file it reads is missing, altered or unreadable.
 */
export function readCpmmSealedTrackerEvidence(
  observationDir: unknown,
  manifestSha256: unknown,
): CpmmSealedTrackerEvidence | null {
  try {
    if (typeof observationDir !== "string" || !path.isAbsolute(observationDir)) return null;
    const manifestText = readFile(observationDir, CPMM_EVIDENCE_FILES.manifest);
    if (manifestText === null || sha256(manifestText) !== manifestSha256) return null;
    const responses = new Map<number, CpmmSealedTrackerResponse>();
    let ledgerRecords: CpmmSealedTrackerRecord[] | null = null;
    for (const f of arr(own(JSON.parse(manifestText), "files"))) {
      const p = own(f, "path");
      const isLedger = p === CPMM_EVIDENCE_FILES.ledger;
      // Confined to the ledger and the sealed exchange shape: nothing can leave the directory.
      if (typeof p !== "string" || (!isLedger && !/^exchanges\/[0-9]{6}\.json$/.test(p))) continue;
      const text = readFile(observationDir, p);
      if (text === null || sha256(text) !== own(f, "sha256")) return null;
      const doc = JSON.parse(text) as unknown;
      if (isLedger) {
        const section = own(doc, "records");
        const value = own(section, "value");
        if (own(section, "status") !== "READ" || !Array.isArray(value)) continue;
        const recs: CpmmSealedTrackerRecord[] = [];
        for (const r of value) {
          const signature = own(r, "signature");
          const factKind = own(r, "factKind");
          if (
            typeof signature !== "string" ||
            (factKind !== null && typeof factKind !== "string")
          ) {
            return null;
          }
          recs.push({ signature, factKind });
        }
        ledgerRecords = recs;
        continue;
      }
      const entry = own(doc, "entry");
      if (own(entry, "purpose") !== CPMM_TX_PURPOSE) continue;
      const seq = own(entry, "seq");
      if (!isInt(seq) || responses.has(seq)) return null;
      responses.set(seq, sealedTrackerResponse(doc));
    }
    return { responses, ledgerRecords };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// The verification
// ---------------------------------------------------------------------------------------------

export interface CpmmHistoryRetrievalVerificationInput {
  /** The frozen V5 profile (the complete limits) and its label. */
  readonly frozenLimits: Readonly<Record<string, unknown>> & {
    readonly history: CpmmHistoryRetrievalLimits;
  };
  readonly frozenLabel: string;
  readonly manifest: unknown;
  readonly lifecycle: unknown;
  /** The decision state (`state`), or null when none was captured. */
  readonly decisionState: unknown;
  /** The observation's verified session-ledger interval; null when it is unavailable. */
  readonly observationLedger: CpmmObservationSessionLedger | null;
  readonly bootstrapPage: CpmmSealedBootstrapPage | null;
  /** The bundle as read through the role's digest; null when the role is absent or not supplied. */
  readonly bundle: CpmmRetrievalBundleRead | null;
  /**
   * The observation's sealed tracker evidence (responses and resolution-ledger records); null when
   * it is unavailable. A tracker copy is usable only when its sealed response is a transaction
   * naming the requested signature.
   */
  readonly trackerEvidence: CpmmSealedTrackerEvidence | null;
}

export type CpmmHistoryTier = "VERIFIED" | "CONSISTENT" | "RECORDED_ONLY" | "UNSUPPORTED";
export type CpmmHistoryDisposition =
  | "RETRIEVED"
  | "TIMED_OUT"
  | "ABORTED_AT_CLOSE"
  | "IN_FLIGHT_AT_D"
  | "COMPLETED_AFTER_D"
  | "RPC_ERROR"
  | "HTTP_ERROR"
  | "NOT_FOUND"
  | "EVIDENCE_INVALID";

export interface CpmmHistoryRetrievalVerification {
  readonly kind: "CPMM_HISTORY_RETRIEVAL_VERIFICATION";
  readonly version: 1;
  /** AVAILABLE, REFUSED (any refusing finding) or UNAVAILABLE (nothing to bind or judge against). */
  readonly coverage: "AVAILABLE" | "REFUSED" | "UNAVAILABLE";
  readonly unavailable: readonly string[];
  /** Every finding, sorted. */
  readonly findings: readonly string[];
  readonly ledgerBinding: {
    readonly status: "BOUND" | "FINDINGS" | "UNAVAILABLE";
    readonly historyEntries: number | null;
    readonly bundleEntries: number | null;
  };
  readonly derived: {
    readonly H: number | null;
    readonly trackerCapacity: number | null;
    readonly tAckMs: number | null;
    readonly enumerationAtMs: number | null;
    readonly historyDispatchEndMs: number | null;
    readonly decisionTimeMs: number | null;
    readonly configuredHoldBoundMs: number;
    readonly transitions: "COMPLETE" | "TRUNCATED" | "UNAVAILABLE";
    /** The tracker's dispatches in the verified ledger (check 8). */
    readonly trackerDispatches: number | null;
    /**
     * The tracker's reservations (check 8), from the sealed resolution-ledger records:
     * `VERIFIED` (every record's adapter fact known and every dispatch reserved: `count` is exact),
     * `TRUNCATED` (a fact unknown, or a dispatch without its reserving record: only the bounds are
     * known) or `UNAVAILABLE` (no records: the lower bound is the distinct dispatched signatures).
     */
    readonly trackerReservations: {
      readonly evidence: "VERIFIED" | "TRUNCATED" | "UNAVAILABLE";
      readonly count: number | null;
      readonly lowerBound: number;
      readonly upperBound: number | null;
    } | null;
  };
  readonly dispositions: readonly Record<string, unknown>[];
  readonly classifications: readonly Record<string, unknown>[];
  readonly attempts: readonly Record<string, unknown>[];
  readonly timing: Readonly<Record<string, unknown>>;
  readonly attribution: typeof CPMM_HISTORY_ATTRIBUTION;
}

interface LedgerEntry {
  readonly seq: number;
  readonly lane: string;
  readonly owner: string;
  readonly purpose: string;
  readonly requestedIdentity: string;
  readonly jsonRpcId: number | string | null;
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number | null;
  readonly httpStatus: number | null;
  readonly bodyComplete: boolean;
  readonly error: string | null;
}

type Tri = boolean | null;

/** Read-only; never throws. */
export function verifyCpmmHistoryRetrieval(
  input: CpmmHistoryRetrievalVerificationInput,
): CpmmHistoryRetrievalVerification {
  const findings = new Set<string>();
  const unavailable = new Set<string>();
  const limits = input.frozenLimits;
  const hl = limits.history;
  const holdBound = Math.max(hl.requestTimeoutMs, HOLD_FLOOR_MS);
  const derived = {
    H: null as number | null,
    trackerCapacity: null as number | null,
    tAckMs: null as number | null,
    enumerationAtMs: null as number | null,
    historyDispatchEndMs: null as number | null,
    decisionTimeMs: null as number | null,
    configuredHoldBoundMs: holdBound,
    transitions: "UNAVAILABLE" as "COMPLETE" | "TRUNCATED" | "UNAVAILABLE",
    trackerDispatches: null as number | null,
    trackerReservations: null as CpmmHistoryRetrievalVerification["derived"]["trackerReservations"],
  };
  const ledgerBinding = {
    status: "UNAVAILABLE" as "BOUND" | "FINDINGS" | "UNAVAILABLE",
    historyEntries: null as number | null,
    bundleEntries: null as number | null,
  };
  const dispositions: Record<string, unknown>[] = [];
  const classifications: Record<string, unknown>[] = [];
  const attemptsOut: Record<string, unknown>[] = [];
  const timing: Record<string, unknown> = { provenance: "OBSERVED" };
  const finish = (): CpmmHistoryRetrievalVerification => {
    const all = [...findings].sort();
    const refused = all.some((f) => REFUSING.some((r) => r.test(f)));
    return deepFreeze({
      kind: "CPMM_HISTORY_RETRIEVAL_VERIFICATION" as const,
      version: 1 as const,
      coverage: refused ? "REFUSED" : unavailable.size > 0 ? "UNAVAILABLE" : "AVAILABLE",
      unavailable: [...unavailable].sort(),
      findings: all,
      ledgerBinding,
      derived,
      dispositions,
      classifications,
      attempts: attemptsOut,
      timing,
      attribution: CPMM_HISTORY_ATTRIBUTION,
    });
  };
  try {
    const m = input.manifest;
    const role = own(m, "retrieval");
    const top = own(m, "profile");
    const frozenSha = sha256(cpmmHistoryCanonicalJson(limits));

    // --- Checks 1–5: the profile binding, from the frozen constant only. ---
    if (
      own(top, "label") !== input.frozenLabel ||
      get(input.lifecycle, "profile", "label") !== input.frozenLabel
    ) {
      findings.add("PROFILE_LABEL");
    }
    if (
      cpmmHistoryCanonicalJson(get(input.lifecycle, "profile", "limits")) !==
      cpmmHistoryCanonicalJson(limits)
    ) {
      findings.add("PROFILE_LIMITS");
    }
    if (own(top, "profileSha256") !== frozenSha) findings.add("PROFILE_BINDING_MISMATCH");
    const security = own(m, "security");
    if (
      own(security, "status") === "PRESENT" &&
      (own(security, "profileLabel") !== own(top, "label") ||
        own(security, "profileSha256") !== own(top, "profileSha256"))
    ) {
      findings.add("PROFILE_BINDING_MISMATCH");
    }

    // --- The bundle and the scheduler record (check 6, R4). ---
    const b = input.bundle;
    const scheduler = b !== null && b.status === "READ" ? b.scheduler : null;
    const schedulerPresent =
      scheduler !== null &&
      b !== null &&
      b.status === "READ" &&
      b.schedulerSha256 !== null &&
      b.schedulerSha256 === own(top, "schedulerRecordSha256") &&
      b.schedulerSha256 === own(role, "schedulerRecordSha256");
    const echo = own(scheduler, "limits");
    if (echo !== undefined && cpmmHistoryCanonicalJson(echo) !== cpmmHistoryCanonicalJson(hl)) {
      findings.add("HISTORY_CONSTANTS_MISMATCH");
    }

    // --- Derived values: H from the sealed bootstrap page; tAck, E, the dispatch end and D. ---
    const page = input.bootstrapPage;
    const set = page?.set ?? null;
    if (set === null) unavailable.add("HISTORY_SET_UNAVAILABLE");
    else {
      derived.H = set.H;
      derived.trackerCapacity =
        (limits.adapter as { maxTrackedSignatures: number }).maxTrackedSignatures - set.H;
      if (scheduler !== null) {
        const echoedEligible = arr(own(scheduler, "eligible")).map((e) => own(e, "signature"));
        if (
          own(scheduler, "H") !== set.H ||
          own(scheduler, "trackerCapacity") !== derived.trackerCapacity ||
          cpmmHistoryCanonicalJson(echoedEligible) !==
            cpmmHistoryCanonicalJson(set.eligible.map((e) => e.signature))
        ) {
          findings.add("HISTORY_SET_MISMATCH");
        }
      }
    }
    const state = input.decisionState;
    const D = own(state, "decisionTimeMs");
    derived.decisionTimeMs = isInt(D) ? D : null;
    if (!isInt(D)) unavailable.add("DECISION_NOT_CAPTURED");
    const tAck = isInt(get(state, "collectorEpoch", "acknowledgedAtMs"))
      ? (get(state, "collectorEpoch", "acknowledgedAtMs") as number)
      : isInt(get(input.lifecycle, "phases", "acknowledgedAtMs"))
        ? (get(input.lifecycle, "phases", "acknowledgedAtMs") as number)
        : null;
    derived.tAckMs = tAck;
    if (tAck !== null) {
      derived.enumerationAtMs = tAck + WINDOW_MS + 5_000;
      derived.historyDispatchEndMs = derived.enumerationAtMs - hl.dispatchEndBeforeEnumerationMs;
      if (scheduler !== null && own(scheduler, "tAckMs") !== tAck) {
        findings.add("HISTORY_CONSTANTS_MISMATCH");
      }
    }
    const queue = own(state, "ownerQueue");
    const transitions = arr(own(queue, "transitionPrefixAsOfDecision"));
    derived.transitions = !isRec(queue)
      ? "UNAVAILABLE"
      : own(queue, "transitionsTruncatedAtDecision") === true
        ? "TRUNCATED"
        : "COMPLETE";

    // --- The verified observation ledger: L (history) and the tracker's entries. ---
    const ledger = input.observationLedger;
    if (ledger === null) {
      // Revision 5.3: an unavailable verified ledger is unavailable coverage, not a finding.
      unavailable.add("RETRIEVAL_LEDGER_UNAVAILABLE");
      if (!schedulerPresent && b !== null && b.status === "READ") {
        findings.add("HISTORY_SCHEDULER_EVIDENCE_MISSING");
      }
      return finish();
    }
    const all = ledger.entries as readonly LedgerEntry[];
    const L = all.filter((e) => e.purpose === CPMM_HISTORY_RETRIEVAL_PURPOSE);
    const tracker = all.filter((e) => e.purpose === CPMM_TX_PURPOSE);
    ledgerBinding.historyEntries = L.length;

    // R4 and check 6.
    if (b === null || b.status === "MISSING") findings.add("RETRIEVAL_BUNDLE_MISSING");
    else if (b.status === "DIGEST_MISMATCH") findings.add("RETRIEVAL_BUNDLE_DIGEST_MISMATCH");
    if (!schedulerPresent) findings.add("HISTORY_SCHEDULER_EVIDENCE_MISSING");
    const B = b !== null && b.status === "READ" ? b.exchanges : [];
    if (b !== null && b.status === "READ") ledgerBinding.bundleEntries = B.length;
    const bound = new Map<number, (typeof B)[number]>();
    if (b !== null && b.status === "READ") {
      // R1: every entry of L has exactly one entry of B.
      for (const e of L) {
        const matches = B.filter((x) => x.seq === e.seq);
        if (matches.length === 0) findings.add(`RETRIEVAL_LEDGER_ENTRY_MISSING:${e.seq}`);
      }
      // R2: every entry of B has exactly one entry of L; repeats are extra.
      const seen = new Set<number>();
      for (const x of B) {
        const inL = L.some((e) => e.seq === x.seq);
        if (!inL || seen.has(x.seq)) findings.add(`RETRIEVAL_LEDGER_ENTRY_EXTRA:${x.seq}`);
        seen.add(x.seq);
      }
      // R3: every field equal; the canonical request body; a transaction result's signature.
      for (const e of L) {
        const matches = B.filter((x) => x.seq === e.seq);
        if (matches.length !== 1) continue;
        const x = matches[0]!;
        let ok = true;
        for (const f of CPMM_HISTORY_RETRIEVAL_LEDGER_FIELDS) {
          if (own(x.entry, f) !== e[f]) {
            findings.add(`RETRIEVAL_LEDGER_ENTRY_ALTERED:${e.seq}:${f}`);
            ok = false;
          }
        }
        if (
          !isInt(e.jsonRpcId) ||
          x.requestBody !==
            cpmmGetTransactionRequestBody(
              e.requestedIdentity,
              e.jsonRpcId,
              CPMM_HISTORY_TRANSACTION_VERSION,
            )
        ) {
          findings.add(`RETRIEVAL_LEDGER_ENTRY_ALTERED:${e.seq}:requestBody`);
          ok = false;
        }
        // Revision 5.3: only a transaction result is checked for its signature. Complete HTTP
        // errors, RPC errors and null results keep their own dispositions.
        if (
          x.body !== null &&
          x.body.state === "ORIGINAL" &&
          e.httpStatus === 200 &&
          e.bodyComplete
        ) {
          const v = cpmmTransactionResponseView(x.body.text, e.jsonRpcId);
          if (v.kind === "TRANSACTION" && v.signature !== e.requestedIdentity) {
            findings.add(`RETRIEVAL_LEDGER_ENTRY_ALTERED:${e.seq}:responseIdentity`);
            ok = false;
          }
        }
        if (ok) bound.set(e.seq, x);
      }
    }
    ledgerBinding.status = [...findings].some((f) => f.startsWith("RETRIEVAL_"))
      ? "FINDINGS"
      : b !== null && b.status === "READ"
        ? "BOUND"
        : "FINDINGS";

    // Check 8: the tracker's dispatches and reservations against `22 − H`. Reservations come
    // from the sealed resolution-ledger records (the adapter's own fact for every signature it
    // was given); a dispatch needs a reservation, so distinct dispatched signatures bound them
    // from below. An excess shown by a lower bound is established; a count that is only bounded
    // and could exceed the capacity is unavailable, never reported as within it.
    const sealedTracker = input.trackerEvidence;
    const records = sealedTracker?.ledgerRecords ?? null;
    const dispatched = new Set(tracker.map((e) => e.requestedIdentity));
    const reserved = new Set(
      (records ?? [])
        .filter((r) => r.factKind !== null && !NOT_RESERVED_FACTS.has(r.factKind))
        .map((r) => r.signature),
    );
    const unknownFact = new Set(
      (records ?? []).filter((r) => r.factKind === null).map((r) => r.signature),
    );
    const lowerBound = new Set([...reserved, ...dispatched]).size;
    const upperBound =
      records === null ? null : new Set([...reserved, ...unknownFact, ...dispatched]).size;
    // Complete only when every fact is known and every dispatch has its reserving record.
    const evidence =
      records === null
        ? "UNAVAILABLE"
        : unknownFact.size === 0 && [...dispatched].every((s) => reserved.has(s))
          ? "VERIFIED"
          : "TRUNCATED";
    derived.trackerDispatches = tracker.length;
    derived.trackerReservations = {
      evidence,
      count: evidence === "VERIFIED" ? lowerBound : null,
      lowerBound,
      upperBound,
    };
    if (derived.trackerCapacity !== null) {
      const cap = derived.trackerCapacity;
      if (tracker.length > cap) findings.add("TRACKER_CAPACITY_EXCEEDED:DISPATCHES");
      if (lowerBound > cap) findings.add("TRACKER_CAPACITY_EXCEEDED:RESERVATIONS");
      else if (upperBound === null || upperBound > cap) {
        unavailable.add(`TRACKER_RESERVATIONS_${evidence}`);
      }
    }

    // --- Tracker evidence by signature (ledger, sealed responses and owner transitions). ---
    const trackerOf = (sig: string) => tracker.filter((e) => e.requestedIdentity === sig);
    const success = (e: LedgerEntry) =>
      e.httpStatus === 200 && e.bodyComplete && e.error === null && e.completedAtMs !== null;
    /**
     * Usable tracker evidence (contract §4.2), from the sealed response: a successful exchange
     * whose body is a transaction naming the requested signature. A complete HTTP 200 body with a
     * null result, an RPC error or another signature is not usable. Unknown (null) when the sealed
     * body is missing, redacted or unavailable.
     */
    const trackerUsable = (e: LedgerEntry): Tri => {
      if (!success(e)) return false;
      const r = sealedTracker?.responses.get(e.seq);
      if (r === undefined || r.state !== "ORIGINAL") return null;
      const v = cpmmTransactionResponseView(r.text, e.jsonRpcId);
      return v.kind === "TRANSACTION" && v.signature === e.requestedIdentity;
    };
    const trans = (sig: string) => transitions.filter((t) => own(t, "signature") === sig);
    /** One owner notification: its sequence, or its signature when the sequence is absent. */
    const noteKey = (x: unknown): string => {
      const n = own(x, "notificationSequence");
      return isInt(n) ? `N${n}` : `S${String(own(x, "signature"))}`;
    };
    /**
     * The signature's resolution record, as far as the owner transitions show it (contract §4.2,
     * revision 5.3c). The account call at `DIRECT_ACCOUNT_START` or `DEQUEUED_ACCOUNT_START` writes
     * the record `PENDING`; queued owner work (`ENQUEUED`, not yet dequeued) has none. The first
     * call that wrote a record is the one whose settlement is not `INVALID` or `CAPACITY_REFUSED`.
     * Its `ACCOUNT_SETTLED` with outcome `RECORDED` shows the record final by then. `NO_RECORD`
     * needs the complete transitions; a duplicate first call, a time that is not an integer, or a
     * truncated prefix without the call leaves the record `UNKNOWN`.
     */
    const recordOf = (
      sig: string,
    ):
      | { readonly state: "WRITTEN"; readonly at: number; readonly finalBy: number | null }
      | { readonly state: "NO_RECORD" | "UNKNOWN" } => {
      if (derived.transitions === "UNAVAILABLE") return { state: "UNKNOWN" };
      const calls = new Map<string, { at: unknown; end: unknown }>();
      for (const x of trans(sig)) {
        const kind = own(x, "kind") as string;
        if (START_KINDS.has(kind)) {
          if (!calls.has(noteKey(x))) calls.set(noteKey(x), { at: own(x, "atMs"), end: null });
        } else if (ACCOUNT_END_KINDS.has(kind)) {
          const c = calls.get(noteKey(x));
          if (c !== undefined && c.end === null) c.end = x;
        }
      }
      for (const c of calls.values()) {
        const settled = c.end !== null && own(c.end, "kind") === "ACCOUNT_SETTLED";
        const outcome = settled ? own(c.end, "outcome") : null;
        if (outcome === "INVALID" || outcome === "CAPACITY_REFUSED") continue;
        if (outcome === "DUPLICATE" || !isInt(c.at)) return { state: "UNKNOWN" };
        const end = settled && outcome === "RECORDED" ? own(c.end, "atMs") : null;
        return { state: "WRITTEN", at: c.at, finalBy: isInt(end) ? end : null };
      }
      return derived.transitions === "COMPLETE" ? { state: "NO_RECORD" } : { state: "UNKNOWN" };
    };
    const usableAt = (sig: string, t: number): Tri => {
      let unknown = false;
      for (const e of trackerOf(sig)) {
        if (e.completedAtMs === null || e.completedAtMs > t) continue;
        const u = trackerUsable(e);
        if (u === true) return true;
        if (u === null) unknown = true;
      }
      return unknown ? null : false;
    };
    /**
     * The scheduler's reservation test at the close (`trackerPending`): the signature's resolution
     * record is `PENDING` at `t` (contract §4.2, §8.4, revision 5.3c). The record turns final only
     * after the adapter's exchange for it has ended (the ledger's `completedAtMs`; an exchange that
     * never completed keeps it pending), and no later than the owner's `RECORDED` settlement. So:
     * - false before the account call that writes it, after that settlement, or with no record and
     *   no tracker exchange for the signature;
     * - true when it was written before `t` and an exchange for it is still in flight at `t`;
     * - null otherwise: between the exchange's end and the settlement the sealed evidence does not
     *   time the finalization, and a shared millisecond leaves the order unrecorded.
     * Complete transitions with no call that wrote a record, beside a tracker exchange for the
     * signature, disagree with the ledger: null, whatever the exchange's times. Only without the call
     * in the transitions (truncated or missing) does the ledger alone decide: the record precedes the
     * tracker's first ledger dispatch, and an exchange in flight shows it pending.
     */
    const pendingAt = (sig: string, t: number): Tri => {
      const exchanges = trackerOf(sig);
      const finalAfter = Math.max(
        ...exchanges.map((e) => e.completedAtMs ?? Number.POSITIVE_INFINITY),
        Number.NEGATIVE_INFINITY,
      );
      const r = recordOf(sig);
      if (r.state === "WRITTEN") {
        if (r.at > t || (r.finalBy !== null && r.finalBy < t)) return false;
        const open = r.finalBy === null || r.finalBy > t;
        return r.at < t && finalAfter > t && open ? true : null;
      }
      if (r.state === "NO_RECORD") return exchanges.length === 0 ? false : null;
      if (exchanges.length === 0) return null;
      // Truncated or missing transitions: the ledger alone. An exchange in flight shows the record
      // written and still pending.
      const writtenBy = Math.min(...exchanges.map((e) => e.dispatchedAtMs));
      return writtenBy < t && finalAfter > t ? true : null;
    };
    /**
     * The owner's queued and outstanding work (contract §4.1 condition 4, §8.1), from the sealed
     * owner transitions, one interval per notification: from `ENQUEUED` or `DIRECT_ACCOUNT_START`
     * until the owner settles it (`ACCOUNT_SETTLED`, `ACCOUNT_REJECTED`, `ACCOUNT_THREW`) or, while
     * queued, `ABANDONED`. The scheduler's idle test is the owner's own queued and outstanding
     * counts, so a tracker exchange's HTTP completion does not end it. An interval still open at
     * the end of the prefix lasts through it. Null when the transitions are not complete or a
     * time is not an integer.
     */
    const ownerWork = ((): { from: number; to: number | null }[] | null => {
      if (derived.transitions !== "COMPLETE") return null;
      const open = new Map<string, number>();
      const out: { from: number; to: number | null }[] = [];
      for (const x of transitions) {
        const kind = own(x, "kind") as string;
        const at = own(x, "atMs");
        if (!isInt(at)) return null;
        const key = noteKey(x);
        if (OWNER_WORK_START_KINDS.has(kind)) {
          if (!open.has(key)) open.set(key, at);
        } else if (END_KINDS.has(kind)) {
          const from = open.get(key);
          if (from !== undefined) {
            out.push({ from, to: at });
            open.delete(key);
          }
        }
      }
      for (const from of open.values()) out.push({ from, to: null });
      return out;
    })();
    /**
     * Whether the tracker was busy at `t` (the scheduler's yield and dispatch conditions): true
     * when an owner interval or a tracker exchange strictly covers `t`; null when one only starts
     * or ends at `t` (the same millisecond: the order is not recorded) or when idleness cannot be
     * shown (transitions truncated or missing); false when the tracker was provably idle.
     */
    const busyAt = (t: number): Tri => {
      let tie = false;
      const spans: { from: number; to: number | null }[] = [
        ...tracker.map((e) => ({ from: e.dispatchedAtMs, to: e.completedAtMs })),
        ...(ownerWork ?? []),
      ];
      for (const s of spans) {
        if (s.from < t && (s.to === null || s.to > t)) return true;
        if (s.from === t || s.to === t) tie = true;
      }
      if (ownerWork === null || tie) return null;
      return false;
    };

    // --- Dispositions (contract §8.1), from L's values and bound content only. ---
    const holds: { from: number; to: number }[] = [];
    const rankOf = new Map((set?.eligible ?? []).map((e) => [e.signature, e.rank]));
    const cutoffSec = get(state, "enumeration", "cutoff", "blockTimeSec");
    for (const e of L) {
      const x = bound.get(e.seq) ?? null;
      let disposition: CpmmHistoryDisposition;
      if (e.error === "REQUEST_TIMED_OUT") disposition = "TIMED_OUT";
      else if (e.error === "REQUEST_ABORTED") disposition = "ABORTED_AT_CLOSE";
      else if (e.completedAtMs === null) disposition = "IN_FLIGHT_AT_D";
      else if (isInt(D) && e.completedAtMs > D) disposition = "COMPLETED_AFTER_D";
      else if (e.httpStatus !== null && e.httpStatus !== 200) disposition = "HTTP_ERROR";
      else if (
        x === null ||
        x.body === null ||
        x.body.state !== "ORIGINAL" ||
        !e.bodyComplete ||
        e.error !== null
      ) {
        disposition = "EVIDENCE_INVALID";
      } else {
        const v = cpmmTransactionResponseView(x.body.text, e.jsonRpcId);
        disposition =
          v.kind === "RPC_ERROR"
            ? "RPC_ERROR"
            : v.kind === "NULL_RESULT"
              ? "NOT_FOUND"
              : v.kind === "TRANSACTION" && v.signature === e.requestedIdentity
                ? "RETRIEVED"
                : "EVIDENCE_INVALID";
      }
      const annotations: Record<string, unknown>[] = [];
      if (disposition === "RETRIEVED") {
        const copies = trackerOf(e.requestedIdentity).map((c) => ({ c, u: trackerUsable(c) }));
        if (copies.length > 0) {
          // The tracker's copy is judged from its sealed response (contract §5.1, §8.1): one
          // that is not a transaction naming the signature is FAILED, and history's copy is used.
          const byD = (c: LedgerEntry) => !isInt(D) || c.completedAtMs! <= D;
          const state = copies.some((x) => x.u === true && byD(x.c))
            ? "USABLE_BY_D"
            : copies.some((x) => x.c.completedAtMs === null)
              ? "IN_FLIGHT_AT_D"
              : copies.some((x) => x.u === true && isInt(D) && x.c.completedAtMs! > D)
                ? "COMPLETED_AFTER_D"
                : copies.some((x) => x.u === null)
                  ? "UNVERIFIED"
                  : "FAILED";
          annotations.push({
            annotation: "DUPLICATE_OF_TRACKED",
            trackerCopy: state,
            copyUsed: state === "USABLE_BY_D" ? "TRACKER" : "HISTORY",
          });
        }
        const listed = set?.eligible.find((s) => s.signature === e.requestedIdentity) ?? null;
        if (isInt(cutoffSec) && listed !== null && listed.blockTimeSec !== null) {
          const t = listed.blockTimeSec * 1000;
          if (cutoffSec * 1000 - WINDOW_MS <= t && t < cutoffSec * 1000) {
            annotations.push({ annotation: "RETRIEVED_IN_W" });
          }
        }
      }
      const end = e.completedAtMs;
      const holdEnd = end === null ? null : Math.max(end, e.dispatchedAtMs + HOLD_FLOOR_MS);
      if (holdEnd !== null) holds.push({ from: e.dispatchedAtMs, to: holdEnd });
      dispositions.push({
        seq: e.seq,
        rank: rankOf.get(e.requestedIdentity) ?? null,
        signature: e.requestedIdentity,
        disposition,
        annotations,
        // The five-minute and disposal windows are the handoff's (S7); not judged here.
        windowsMembership: "DEFERRED_TO_HANDOFF",
      });
    }

    // --- Conformance (contract §8.1). ---
    const end = derived.historyDispatchEndMs;
    if (tAck === null || end === null) {
      // No acknowledgement time anywhere: the window cannot be judged, so coverage is unavailable
      // (never AVAILABLE), not a refusing finding.
      if (L.length > 0) unavailable.add("HISTORY_WINDOW_UNBOUNDED");
    } else {
      for (const e of L) {
        if (!(tAck <= e.dispatchedAtMs && e.dispatchedAtMs < end)) {
          findings.add(`HISTORY_DISPATCH_OUTSIDE_WINDOW:${e.seq}`);
        }
      }
    }
    if (derived.H !== null && L.length > derived.H) findings.add("HISTORY_BUDGET_EXCEEDED");
    for (const e of L) {
      if (
        e.error === "REQUEST_TIMED_OUT" &&
        (e.completedAtMs === null ||
          e.completedAtMs - e.dispatchedAtMs <
            hl.requestTimeoutMs - CPMM_HISTORY_TIMEOUT_ROUNDING_MS)
      ) {
        findings.add(`HISTORY_TIMEOUT_INCONSISTENT:${e.seq}`);
      }
      if (busyAt(e.dispatchedAtMs) === true) {
        findings.add(
          `HISTORY_DISPATCH_WHILE_TRACKER_BUSY:${e.seq}${derived.transitions === "COMPLETE" ? "" : ":LEDGER_ONLY"}`,
        );
      }
      const h = holds.find((x) => x.from === e.dispatchedAtMs);
      if (h !== undefined && h.to - h.from > holdBound) {
        findings.add(`HISTORY_HOLD_OVERRUN:${e.seq}:${h.to - h.from - holdBound}`);
      }
    }
    const ranks = L.map((e) => rankOf.get(e.requestedIdentity) ?? null);
    if (set !== null) {
      for (let i = 0; i < ranks.length; i++) {
        const r = ranks[i] ?? null;
        if (r === null || (i > 0 && (ranks[i - 1] === null || r <= ranks[i - 1]!))) {
          findings.add(`HISTORY_ORDER_UNSUPPORTED:${L[i]!.seq}`);
        }
      }
    }

    // --- Classifications and tiers (contract §8.4). ---
    const dispatchedRanks = ranks.filter((r): r is number => r !== null);
    const dispatchTimeOfRank = new Map<number, number>();
    L.forEach((e, i) => {
      if (ranks[i] !== null) dispatchTimeOfRank.set(ranks[i]!, e.dispatchedAtMs);
    });
    const firstEnum = all.find(
      (e) => ENUMERATION_PURPOSES.has(e.purpose) && tAck !== null && e.dispatchedAtMs >= tAck,
    );
    const E = derived.enumerationAtMs;
    const lastHistory = L.length === 0 ? null : L[L.length - 1]!.dispatchedAtMs;
    const cLo = E === null ? null : Math.max(E, lastHistory ?? E);
    const cHi = firstEnum?.dispatchedAtMs ?? null;
    const H = derived.H ?? 0;
    const chargedBefore = (t: number) => L.filter((e) => e.dispatchedAtMs < t).length;
    const P = (cls: string, sig: string, t: number): Tri => {
      const usable = usableAt(sig, t);
      const pending = pendingAt(sig, t);
      if (cls === "HISTORY_COVERED") return usable;
      if (cls === "HISTORY_TRACKER_RESERVED") return pending;
      if (usable === true) return false;
      if (pending === true) return false;
      const capOk = cls === "HISTORY_CAP" ? chargedBefore(t) >= H : chargedBefore(t) < H;
      if (!capOk) return false;
      return pending === null || usable === null ? null : true;
    };
    const tier = (
      cls: string,
      sig: string,
      lo: number | null,
      hi: number | null,
      host: number | null,
    ): CpmmHistoryTier => {
      const atHost = (): CpmmHistoryTier => {
        if (host === null) return "RECORDED_ONLY";
        const p = P(cls, sig, host);
        return p === true ? "CONSISTENT" : p === false ? "UNSUPPORTED" : "RECORDED_ONLY";
      };
      if (lo === null || hi === null || hi < lo) return atHost();
      const events = new Set<number>([lo, hi]);
      const add = (t: number | null) => {
        if (t === null) return;
        for (const x of [t - 1, t, t + 1]) if (x >= lo && x <= hi) events.add(x);
      };
      for (const e of trackerOf(sig)) {
        add(e.dispatchedAtMs);
        add(e.completedAtMs);
      }
      for (const t of trans(sig)) add(isInt(own(t, "atMs")) ? (own(t, "atMs") as number) : null);
      for (const e of L) add(e.dispatchedAtMs);
      const values = [...events].map((t) => P(cls, sig, t));
      if (values.every((v) => v === true)) return "VERIFIED";
      if (values.every((v) => v === false)) return "UNSUPPORTED";
      return atHost();
    };
    for (const c of arr(own(scheduler, "classifications"))) {
      const cls = own(c, "classification") as string;
      const sig = own(c, "signature") as string;
      const rank = rankOf.get(sig) ?? null;
      const phase = own(c, "phase");
      const host = isInt(own(c, "atMs")) ? (own(c, "atMs") as number) : null;
      const earlier = dispatchedRanks.filter((r) => rank !== null && r < rank);
      const later = dispatchedRanks.filter((r) => rank !== null && r > rank);
      const prevAt =
        earlier.length === 0 ? tAck : (dispatchTimeOfRank.get(Math.max(...earlier)) ?? tAck);
      let lo: number | null;
      let hi: number | null;
      if (later.length > 0) {
        lo = prevAt;
        hi = dispatchTimeOfRank.get(Math.min(...later)) ?? null;
      } else if (phase === "CLOSE" && L.length >= H && H > 0) {
        lo = cLo;
        hi = cHi;
      } else {
        lo = lastHistory ?? tAck;
        hi = cHi;
      }
      let t: CpmmHistoryTier = rank === null ? "UNSUPPORTED" : tier(cls, sig, lo, hi, host);
      // A run-time pending skip is not permitted (contract §8.4).
      if (phase === "RUN" && cls !== "HISTORY_COVERED") t = "UNSUPPORTED";
      if (phase === "RUN" && cls === "HISTORY_TRACKER_RESERVED" && later.length > 0) {
        findings.add(`HISTORY_ORDER_UNSUPPORTED:RANK_${rank}`);
      }
      if (t === "UNSUPPORTED") findings.add(`HISTORY_CLAIM_UNSUPPORTED:${cls}:${String(rank)}`);
      classifications.push({
        rank,
        signature: sig,
        classification: cls,
        phase,
        tier: t,
        bracket: { lo, hi },
      });
    }
    // Ranked above a dispatched signature and not dispatched: needs a run-time covered skip.
    if (set !== null && dispatchedRanks.length > 0) {
      const maxRank = Math.max(...dispatchedRanks);
      for (const s of set.eligible) {
        if (s.rank >= maxRank || dispatchedRanks.includes(s.rank)) continue;
        const ok = classifications.some(
          (c) =>
            c.signature === s.signature &&
            c.phase === "RUN" &&
            c.classification === "HISTORY_COVERED" &&
            c.tier !== "UNSUPPORTED",
        );
        if (!ok) findings.add(`HISTORY_ORDER_UNSUPPORTED:RANK_${s.rank}`);
      }
    }

    // --- The attempt log (contract §8.4). ---
    const attempts = arr(own(scheduler, "attempts"));
    const budgetEnd = attempts.filter((a) => own(a, "kind") === "DISPATCHED")[H - 1];
    const budgetN = H > 0 && budgetEnd !== undefined ? (own(budgetEnd, "n") as number) : null;
    for (const a of attempts) {
      const n = own(a, "n");
      const kind = own(a, "kind");
      const reason = own(a, "reason");
      const at = isInt(own(a, "atMs")) ? (own(a, "atMs") as number) : null;
      let t: CpmmHistoryTier | null = null;
      if (budgetN !== null && isInt(n) && n > budgetN) {
        t = "UNSUPPORTED";
        findings.add("HISTORY_ATTEMPT_AFTER_BUDGET");
      } else if (kind === "YIELD") {
        const busy = at === null ? null : busyAt(at);
        t = busy === true ? "CONSISTENT" : busy === false ? "UNSUPPORTED" : "RECORDED_ONLY";
      } else if (reason === "HISTORY_CLOSED" || reason === "HISTORY_DISPATCH_WINDOW_CLOSED") {
        t =
          at !== null && ((end !== null && at >= end) || (cLo !== null && at >= cLo))
            ? "CONSISTENT"
            : "UNSUPPORTED";
      } else if (reason === "HISTORY_NOT_STARTED") {
        t = at !== null && tAck !== null && at < tAck ? "CONSISTENT" : "UNSUPPORTED";
      } else t = "RECORDED_ONLY";
      if (t === "UNSUPPORTED" && !(budgetN !== null && isInt(n) && n > budgetN)) {
        findings.add(`HISTORY_CLAIM_UNSUPPORTED:${String(kind)}:${String(n)}`);
      }
      attemptsOut.push({ n, kind, reason, atMs: at, tier: t });
    }

    // --- The timing report (contract §8.2): observations only. ---
    const overlap = (from: number, to: number) =>
      holds.reduce((s, h) => s + Math.max(0, Math.min(to, h.to) - Math.max(from, h.from)), 0);
    const pacing = get(limits, "session", "lanes", "SOLANA_RPC", "pacingMs") as number;
    const lane = all.filter((e) => e.lane === "SOLANA_RPC");
    const earliest = (e: LedgerEntry, submission: number | null) => {
      const prev = lane.filter((x) => x.seq < e.seq).at(-1);
      const terms = [
        ...(submission === null ? [] : [submission]),
        ...(prev === undefined ? [] : [prev.dispatchedAtMs + pacing]),
        ...(prev === undefined || prev.completedAtMs === null ? [] : [prev.completedAtMs]),
      ];
      return terms.length === 0 ? null : Math.max(...terms);
    };
    const trackerRows = tracker.map((e) => {
      const start = trans(e.requestedIdentity).find((t) =>
        START_KINDS.has(own(t, "kind") as string),
      );
      const startAt = start === undefined ? null : (own(start, "atMs") as number);
      const received = start === undefined ? null : (own(start, "receivedAtMs") as number);
      const ep = earliest(e, startAt);
      return {
        seq: e.seq,
        signature: e.requestedIdentity,
        notificationToDispatchMs: received === null ? null : e.dispatchedAtMs - received,
        laneWaitMs: startAt === null ? null : e.dispatchedAtMs - startAt,
        holdOverlapMs: startAt === null ? null : overlap(startAt, e.dispatchedAtMs),
        earliestPermittedDispatchMs: ep,
        dispatchSlackMs: ep === null ? null : e.dispatchedAtMs - ep,
        label: "TOTAL_WAIT",
      };
    });
    const enumRow =
      firstEnum === undefined || E === null
        ? null
        : (() => {
            const ep = earliest(firstEnum, E);
            return {
              seq: firstEnum.seq,
              enumerationStartWaitMs: firstEnum.dispatchedAtMs - E,
              holdOverlapMs: overlap(E, firstEnum.dispatchedAtMs),
              earliestPermittedDispatchMs: ep,
              dispatchSlackMs: ep === null ? null : firstEnum.dispatchedAtMs - ep,
              label: "TOTAL_WAIT",
            };
          })();
    Object.assign(timing, {
      configuredHoldBoundMs: { value: holdBound, provenance: "PROFILE_VALUE" },
      history: L.map((e) => {
        const endedBy =
          e.error === "REQUEST_TIMED_OUT"
            ? "TIMEOUT"
            : e.error === "REQUEST_ABORTED"
              ? "CLOSE"
              : "RESPONSE";
        const c = e.completedAtMs;
        return {
          seq: e.seq,
          observedHoldMs:
            c === null ? null : Math.max(c, e.dispatchedAtMs + HOLD_FLOOR_MS) - e.dispatchedAtMs,
          holdEndedBy: endedBy,
          timeoutCallbackLatenessMs:
            endedBy === "TIMEOUT" && c !== null
              ? c - (e.dispatchedAtMs + hl.requestTimeoutMs)
              : null,
          releaseAfterEMs: endedBy === "CLOSE" && c !== null && E !== null ? c - E : null,
        };
      }),
      tracker: trackerRows,
      enumeration: enumRow,
      requestsOverlappingHolds:
        trackerRows.filter((r) => (r.holdOverlapMs ?? 0) > 0).length +
        (enumRow !== null && enumRow.holdOverlapMs > 0 ? 1 : 0),
      // Not derivable from the sealed bytes this version reads (listed for review).
      trackerCapacityRefusals: "NOT_REPORTED_IN_THIS_VERSION",
      queueWaitTimeoutOverlapMs: "NOT_REPORTED_IN_THIS_VERSION",
      statement:
        "W, D and Q may differ from a V4 run's; these overlap and capacity observations are the evidence available; history's effect is not established.",
    });
    return finish();
  } catch {
    findings.add("HISTORY_VERIFIER_THREW");
    return finish();
  }
}

function deepFreeze<T>(v: T): T {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}
