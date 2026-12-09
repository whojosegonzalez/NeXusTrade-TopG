/**
 * V5 history verification (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md
 * §8, §9, revision 5.3): the profile binding (checks 1–8), the one-for-one ledger binding (R1–R5),
 * dispositions with annotations, conformance checks, tiers over sealed brackets, the observed timing
 * report and attribution fixed at `NOT_ESTABLISHED`.
 *
 * Report-only and read-only. Every run constant comes from the frozen V5 profile passed in, never
 * from the bundle. Every timing and budget check uses the verified observation ledger's values;
 * the bundle supplies response content only for pairs that R1–R3 bound. Nothing here changes `W`,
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
import type { CpmmObservationSessionLedger } from "./cpmm-pool-observation-evidence.js";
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
const RESERVE_KINDS = new Set(["ENQUEUED", "DIRECT_ACCOUNT_START"]);
const START_KINDS = new Set(["DIRECT_ACCOUNT_START", "DEQUEUED_ACCOUNT_START"]);
const END_KINDS = new Set(["ACCOUNT_SETTLED", "ACCOUNT_THREW", "ACCOUNT_REJECTED", "ABANDONED"]);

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
  /^TRACKER_CAPACITY_EXCEEDED$/,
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

    // Check 8: the tracker's dispatches against `22 − H`.
    if (derived.trackerCapacity !== null && tracker.length > derived.trackerCapacity) {
      findings.add("TRACKER_CAPACITY_EXCEEDED");
    }

    // --- Tracker evidence by signature (ledger and, when complete, owner transitions). ---
    const trackerOf = (sig: string) => tracker.filter((e) => e.requestedIdentity === sig);
    const success = (e: LedgerEntry) =>
      e.httpStatus === 200 && e.bodyComplete && e.error === null && e.completedAtMs !== null;
    const trans = (sig: string) => transitions.filter((t) => own(t, "signature") === sig);
    const reservedAtMs = (sig: string): number | null | "UNKNOWN" => {
      if (derived.transitions === "COMPLETE") {
        const r = trans(sig).find((t) => RESERVE_KINDS.has(own(t, "kind") as string));
        return r === undefined ? null : (own(r, "atMs") as number);
      }
      const d = trackerOf(sig)[0];
      return d === undefined ? "UNKNOWN" : d.dispatchedAtMs;
    };
    const endedAtMs = (sig: string): number | null => {
      const times: number[] = [];
      for (const e of trackerOf(sig)) if (e.completedAtMs !== null) times.push(e.completedAtMs);
      if (derived.transitions !== "UNAVAILABLE") {
        for (const t of trans(sig)) {
          if (END_KINDS.has(own(t, "kind") as string) && isInt(own(t, "atMs"))) {
            times.push(own(t, "atMs") as number);
          }
        }
      }
      return times.length === 0 ? null : Math.min(...times);
    };
    const usableAt = (sig: string, t: number): boolean =>
      trackerOf(sig).some((e) => success(e) && e.completedAtMs! <= t);
    const pendingAt = (sig: string, t: number): Tri => {
      const r = reservedAtMs(sig);
      const end = endedAtMs(sig);
      if (end !== null && end <= t) return false;
      if (r === null) return false;
      if (r === "UNKNOWN") return null;
      if (r <= t) return true;
      // Truncated transitions: the reservation is bounded above by the ledger dispatch only.
      return derived.transitions === "COMPLETE" ? false : null;
    };
    const busyAt = (t: number): Tri => {
      const ledgerBusy = tracker.some(
        (e) => e.dispatchedAtMs <= t && (e.completedAtMs === null || e.completedAtMs > t),
      );
      if (ledgerBusy) return true;
      if (derived.transitions !== "COMPLETE") return null;
      const sigs = new Set(transitions.map((x) => own(x, "signature") as string));
      return [...sigs].some((s) => pendingAt(s, t) === true);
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
        const copies = trackerOf(e.requestedIdentity);
        if (copies.length > 0) {
          const usable = copies.some((c) => success(c) && (!isInt(D) || c.completedAtMs! <= D));
          const state = usable
            ? "USABLE_BY_D"
            : copies.some((c) => c.completedAtMs === null)
              ? "IN_FLIGHT_AT_D"
              : copies.some((c) => success(c) && isInt(D) && c.completedAtMs! > D)
                ? "COMPLETED_AFTER_D"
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
      if (usable) return false;
      if (pending === true) return false;
      const capOk = cls === "HISTORY_CAP" ? chargedBefore(t) >= H : chargedBefore(t) < H;
      if (!capOk) return false;
      return pending === null ? null : true;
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
