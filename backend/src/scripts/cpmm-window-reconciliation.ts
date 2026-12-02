/**
 * CPMM bounded window reconciliation (Step 7 slice 3; docs/research-planning/
 * cpmm-window-reconciliation-step7-slice3-contract.md). Isolated and unwired.
 *
 * - **Loader** (`loadCpmmWindowReconciliationEvidence`): read-only. It runs the accepted
 *   observation (schema 4) and history verifiers unchanged, then reads only the sealed documents the
 *   comparison needs, each bound by digest to a manifest those verifiers checked. A change between
 *   the reads is detected (`EVIDENCE_CHANGED_AFTER_VERIFICATION`), never prevented. The bounded,
 *   confined, link-refusing reads are ported from the accepted verifiers (same limits).
 * - **Evaluator** (`evaluateCpmmWindowReconciliation`): pure. No file, clock, network, timer,
 *   environment or tracker access; the decision time is supplied. It compares, for one
 *   acquisition-bound pool, one epoch and the 60-second window ending at the verified cutoff, the
 *   covered history signature set with the observation's accounting records. Every applicable
 *   blocker is reported; none hides another.
 *
 * At best the result is a provider-relative accounting agreement pending the unreviewed CPMM
 * active-window policy. It never establishes completeness, a quiet or active window, session
 * identity, flow counts, qualification or admission: those flags are literal `false` in every
 * outcome. No accepted component is changed, and neither the AMM v4 evaluator nor its pool
 * validation is imported.
 *
 * Importing this module is inert: no CLI, no default directory, no environment read.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { types as utilTypes } from "node:util";

import { CPMM_INVALID_CODES } from "../candidate-scanner/CpmmResolutionAccountingLedger.js";
import { evaluateCpmmHistoryWindow } from "../candidate-scanner/CpmmWitnessedHistory.js";
import {
  CPMM_WINDOW_SCOPED_FAILURES,
  cpmmCorroboratedSlots,
  placeCpmmWindowRecord,
  type CpmmCorroboratedSlot,
} from "../candidate-scanner/CpmmWindowPlacement.js";
import { CPMM_TX_PURPOSE } from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import {
  CPMM_HISTORY_EVIDENCE_FILES,
  CPMM_HISTORY_EVIDENCE_LIMITS,
  verifyCpmmHistoryEvidence,
  type CpmmHistoryEvidenceVerification,
} from "./cpmm-history-evidence.js";
import {
  CPMM_EVIDENCE_FILES,
  CPMM_EVIDENCE_VERIFIER_LIMITS,
  cpmmTransactionErrorDigest,
  verifyCpmmObservationEvidence,
  type CpmmEvidenceVerification,
} from "./cpmm-pool-observation-evidence.js";

// ---------------------------------------------------------------------------------------------
// Fixed constants
// ---------------------------------------------------------------------------------------------

/** The established exact-pool window, ending exactly at the verified cutoff block time (D1). */
export const CPMM_RECONCILIATION_WINDOW_MS = 60_000;
/** The reviewed decision-age rule, measured from the verified cutoff retrieval (§6). */
export const CPMM_RECONCILIATION_MAX_DECISION_AGE_MS = 15_000;

/** Literal false in every outcome. */
export const CPMM_RECONCILIATION_NON_CERTIFICATIONS = Object.freeze({
  isCryptographicCompletenessEstablished: false,
  isProductionCompletenessEstablished: false,
  notificationCompletenessEstablished: false,
  quietWindowEstablished: false,
  activeWindowEstablished: false,
  flowCountsProduced: false,
  sessionIdentityEstablished: false,
  qualificationEligible: false,
  admissionEligible: false,
  replayableCaptureEstablished: false,
} as const);

/** Contract §10 additions to the history evidence's own assumptions. */
export const CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS: readonly string[] = Object.freeze([
  "The history window set is what the provider's address-signature index returned up to the cutoff; index lag or omission of intermediate transactions stays undetectable",
  "A reconciled window is agreement between two provider-dependent sources (the stream and the address index); any difference blocks and is never treated as a correction",
]);

/** Contract §10 additions to the history evidence's own uncertainties. */
export const CPMM_RECONCILIATION_UNCERTAINTIES: readonly string[] = Object.freeze([
  "Ledger records are verified structurally only: dispositions, ingestion counts and tracker acceptance are the recorded runtime report",
  "A bound HTTP completion time shows when a transaction response was available, not when the tracker ingested its events",
  "No tracker state is sealed, so stream gaps visible only to the tracker are not evaluated",
  "Linkage shows consistency with one session, never identity",
  "Host and on-chain clocks are compared only for warm-up and the cutoff-after-retrieval check, without a reviewed skew tolerance",
  "History err is not compared with a resolved transaction error, and null block-time inference stays deferred",
]);

export type CpmmReconciliationStatus =
  | "INVALID_INPUT"
  | "BLOCKED"
  | "QUIET_WINDOW_POLICY_PENDING"
  | "RECONCILED_ACTIVE_WINDOW_POLICY_PENDING";

type StageName = "observation" | "linkage" | "history" | "window" | "timing" | "comparison";
type StageResult =
  | { readonly status: "EVALUATED" }
  | { readonly status: "NOT_EVALUATED"; readonly reason: string };

export interface CpmmReconciliationConflict {
  readonly signature: string;
  readonly kind: "SLOT" | "BLOCK_TIME" | "LEDGER" | "FAILURE_STATUS";
}

export interface CpmmReconciliationComparison {
  /** Primary lists: every signature of H ∪ L appears in exactly one. */
  readonly matched: readonly string[];
  readonly historyOnly: readonly string[];
  readonly notifiedNotInHistory: readonly string[];
  readonly crossEpoch: readonly string[];
  readonly positionUnknown: readonly string[];
  readonly unresolved: readonly string[];
  readonly policyPending: readonly string[];
  readonly conflicted: readonly string[];
  readonly completionUnavailable: readonly string[];
  readonly completionAfterDecision: readonly string[];
  /** Covered history signatures for W (H) and ledger first records placed IN W (L). */
  readonly historyWindow: readonly string[];
  readonly ledgerInWindow: readonly string[];
  /** Every first record of the epoch with unknown position (counted in every window). */
  readonly epochPositionUnknown: readonly string[];
  readonly late: readonly string[];
  readonly lateUnknown: readonly string[];
  readonly crossEpochDuplicates: readonly string[];
  /** The ledger's referencedIngested exception: visible, non-blocking, never matched. */
  readonly referencedIngested: readonly string[];
  readonly afterCutoff: readonly string[];
  readonly conflicts: readonly CpmmReconciliationConflict[];
}

export interface CpmmWindowReconciliationResult {
  /** Scoped semantics only. Failed transactions proven after cutoff, never counted in W. */
  readonly postCutoffFailedTransactions?: readonly string[];
  readonly status: CpmmReconciliationStatus;
  readonly blocking: readonly string[];
  readonly invalidInput: readonly string[];
  readonly stages: Readonly<Record<StageName, StageResult>>;
  readonly pool: { readonly poolAddress: string; readonly candidateMint: string } | null;
  readonly epoch: number | null;
  readonly window: {
    readonly startMs: number;
    readonly endMs: number;
    readonly timeBasis: "ON_CHAIN";
    readonly cutoffSlot: number;
    readonly cutoffBlockTimeMs: number;
  } | null;
  readonly timing: {
    readonly decisionTimeMs: number | null;
    readonly decisionTimeProvenance: "SUPPLIED_ASSERTION";
    readonly timeBasis: "HOST";
    readonly cutoffRetrievedAtMs: number | null;
    readonly historyDecidedAtMs: number | null;
    readonly decisionAgeMs: number | null;
    readonly maxDecisionAgeMs: typeof CPMM_RECONCILIATION_MAX_DECISION_AGE_MS;
    readonly onChainCutoffAgeMs: number | null;
    readonly acknowledgedAtMs: number | null;
    readonly closedAtMs: number | null;
    /** Bound getTransaction completion per signature used to support a match. */
    readonly transactionCompletions: readonly {
      readonly signature: string;
      readonly seq: number | null;
      readonly completedAtMs: number | null;
    }[];
  };
  readonly comparison: CpmmReconciliationComparison | null;
  readonly linkage: {
    readonly roles: readonly {
      readonly role: string;
      readonly status: string;
      readonly ledgerAnchor: string;
    }[];
    readonly otherExchangeCounts: readonly unknown[];
    readonly sessionIdentityEstablished: false;
  } | null;
  readonly provenance: readonly { readonly input: string; readonly class: string }[];
  readonly policy: {
    readonly noTargetSwap: "UNREVIEWED";
    readonly failedTransaction: "UNREVIEWED";
    readonly quietWindow: "UNREVIEWED";
    readonly activeWindow: "UNREVIEWED";
  };
  readonly providerAssumptions: readonly string[];
  readonly unresolvedUncertainties: readonly string[];
  readonly nonCertifications: typeof CPMM_RECONCILIATION_NON_CERTIFICATIONS;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === "string";
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Own data properties only: getters, proxies and inherited values are never read. */
function own(v: unknown, key: string): unknown {
  if (typeof v !== "object" || v === null || utilTypes.isProxy(v)) return undefined;
  const d = Object.getOwnPropertyDescriptor(v, key);
  return d !== undefined && "value" in d ? d.value : undefined;
}
function get(v: unknown, ...keys: string[]): unknown {
  let cur = v;
  for (const k of keys) cur = own(cur, k);
  return cur;
}
function arr(v: unknown): unknown[] | null {
  // isProxy first: Array.isArray throws on a revoked proxy (review of cc89292).
  if (typeof v !== "object" || v === null || utilTypes.isProxy(v) || !Array.isArray(v)) return null;
  const out: unknown[] = [];
  for (let i = 0; i < v.length; i++) out.push(own(v, String(i)));
  return out;
}
const sectionValue = (doc: unknown, name: string): unknown =>
  get(doc, name, "status") === "READ" ? get(doc, name, "value") : undefined;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const k of Object.getOwnPropertyNames(value)) {
      deepFreeze((value as Record<string, unknown>)[k]);
    }
  }
  return value;
}
/** A JSON-safe copy (inputs are never retained by reference). */
const copyJson = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

// ---------------------------------------------------------------------------------------------
// Loader: bounded, confined reads (ported from the accepted verifiers, same limits)
// ---------------------------------------------------------------------------------------------

function readConfined(dir: string, rel: string, limit: number): Buffer | null {
  let cur = dir;
  const parts = rel.split("/");
  for (const [i, part] of parts.entries()) {
    cur = path.join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      return null;
    }
    if (st.isSymbolicLink()) return null;
    if (i < parts.length - 1) {
      if (!st.isDirectory()) return null;
    } else if (!st.isFile() || st.nlink > 1 || st.size > limit) {
      return null;
    }
  }
  try {
    const b = readFileSync(cur);
    return b.length > limit ? null : b;
  } catch {
    return null;
  }
}

function parseJson(b: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Reads a manifest whose exact bytes must hash to `expected`, then each requested file whose bytes
 * must hash to its manifest entry. Null when any read or digest disagrees.
 */
function readBound(
  dir: string,
  manifestRel: string,
  expected: string,
  files: readonly string[],
  limits: { readonly maxManifestBytes: number; readonly maxFileBytes: number },
): { readonly docs: ReadonlyMap<string, unknown> } | "CHANGED" | "UNREADABLE" {
  const mb = readConfined(dir, manifestRel, limits.maxManifestBytes);
  if (mb === null) return "UNREADABLE";
  if (sha256(mb) !== expected) return "CHANGED";
  const manifest = parseJson(mb);
  const entries = arr(own(manifest, "files"));
  if (entries === null) return "CHANGED";
  const docs = new Map<string, unknown>();
  for (const rel of files) {
    const entry = entries.filter((e) => own(e, "path") === rel);
    if (entry.length !== 1) return "CHANGED";
    const b = readConfined(dir, rel, limits.maxFileBytes);
    if (b === null) return "UNREADABLE";
    if (sha256(b) !== own(entry[0], "sha256")) return "CHANGED";
    const doc = parseJson(b);
    if (doc === undefined) return "CHANGED";
    docs.set(rel, doc);
  }
  return { docs };
}

export interface CpmmWindowReconciliationLoadInput {
  /** Absolute paths, supplied explicitly (never configuration or the environment). */
  readonly observationDir: string;
  readonly acquisitionDir: string;
  readonly historyDirs: { readonly bootstrap?: string; readonly enumeration: string };
  /** Passed only to the observation verifier (transaction analysis); never retained. */
  readonly analysisSecrets?: readonly string[];
}

/** Test seam only (default off): runs between the observation verification and the reads. */
export interface CpmmWindowReconciliationLoadHooks {
  readonly afterObservationVerification?: () => void;
  /** Runs between the history reads and stage A's own verification of the enumeration. */
  readonly afterHistoryRead?: () => void;
}

/** The loader's frozen result: verified results and digest-bound documents, never paths. */
export interface CpmmWindowReconciliationEvidence {
  /** Fixed codes: INPUT_INVALID, EVIDENCE_CHANGED_AFTER_VERIFICATION, HISTORY_DIGEST_MISMATCH, HISTORY_EVIDENCE_UNAVAILABLE. */
  readonly loaderFindings: readonly string[];
  readonly observation: {
    readonly verification: CpmmEvidenceVerification | null;
    readonly binding: unknown;
    readonly epoch: unknown;
    readonly epochReport: unknown;
    readonly ledger: {
      readonly records: unknown;
      readonly epochs: unknown;
      readonly counters: unknown;
    } | null;
    readonly sessionWindow: unknown;
    /** Schema 5 only, from the same manifest-bound read as the other observation documents. */
    readonly ownerQueue?: unknown;
    readonly collectorFrames?: unknown;
    readonly collectorNotifications?: unknown;
  };
  readonly history: {
    readonly linkedManifestSha256: string | null;
    readonly verification: CpmmHistoryEvidenceVerification | null;
    readonly evidence: unknown;
    readonly decidedAtMs: unknown;
    readonly binding: unknown;
  };
  readonly window: { readonly startMs: number; readonly endMs: number } | null;
}

const LOADED = new WeakSet<object>();

/**
 * The loader's input through own data properties only; null for anything malformed. Never throws:
 * proxies (revoked ones included) and getters are refused before they are touched (review of
 * cc89292), and any other exception is treated as malformed input.
 */
function parseLoadInput(input: unknown): {
  readonly observationDir: string;
  readonly acquisitionDir: string;
  readonly enumerationDir: string;
  readonly bootstrapDir: string | undefined;
  readonly secretList: string[] | undefined;
} | null {
  try {
    const absolute = (v: unknown): v is string => isStr(v) && path.isAbsolute(v);
    const observationDir = own(input, "observationDir");
    const acquisitionDir = own(input, "acquisitionDir");
    const historyDirs = own(input, "historyDirs");
    const enumerationDir = own(historyDirs, "enumeration");
    const bootstrapDir = own(historyDirs, "bootstrap");
    const secrets = own(input, "analysisSecrets");
    const secretList = secrets === undefined ? undefined : arr(secrets);
    if (
      !absolute(observationDir) ||
      !absolute(acquisitionDir) ||
      !absolute(enumerationDir) ||
      (bootstrapDir !== undefined && !absolute(bootstrapDir)) ||
      (secretList !== undefined && (secretList === null || !secretList.every(isStr)))
    ) {
      return null;
    }
    return {
      observationDir,
      acquisitionDir,
      enumerationDir,
      bootstrapDir: bootstrapDir as string | undefined,
      secretList: secretList as string[] | undefined,
    };
  } catch {
    return null;
  }
}

const windowFromEvidence = (evidence: unknown): { startMs: number; endMs: number } | null => {
  const t = get(evidence, "cutoff", "blockTimeSec");
  if (!isInt(t) || t * 1000 < CPMM_RECONCILIATION_WINDOW_MS) return null;
  return { startMs: t * 1000 - CPMM_RECONCILIATION_WINDOW_MS, endMs: t * 1000 };
};

/**
 * Read-only: verifies the observation and the linked enumeration with the accepted verifiers, and
 * reads the digest-bound documents the comparison needs. Writes nothing; reads only the supplied
 * directories (and the dependency directories the verifiers are given). Never throws.
 */
export function loadCpmmWindowReconciliationEvidence(
  input: CpmmWindowReconciliationLoadInput,
  hooks?: CpmmWindowReconciliationLoadHooks,
): CpmmWindowReconciliationEvidence {
  const findings = new Set<string>();
  const empty = (): CpmmWindowReconciliationEvidence => ({
    loaderFindings: ["INPUT_INVALID"],
    observation: {
      verification: null,
      binding: null,
      epoch: null,
      epochReport: null,
      ledger: null,
      sessionWindow: null,
    },
    history: {
      linkedManifestSha256: null,
      verification: null,
      evidence: null,
      decidedAtMs: null,
      binding: null,
    },
    window: null,
  });
  const parsed = parseLoadInput(input);
  // Malformed input: refused before any verification or file read, without exception text.
  if (parsed === null) return freezeLoaded(empty());
  const { observationDir, acquisitionDir, enumerationDir, bootstrapDir, secretList } = parsed;
  const dirs = {
    ...(bootstrapDir === undefined ? {} : { bootstrap: bootstrapDir as string }),
    enumeration: enumerationDir,
  };

  // 1. The observation, verified unchanged by the accepted verifier.
  const verification = verifyCpmmObservationEvidence(observationDir, {
    acquisitionDir,
    historyDirs: dirs,
    ...(secretList === undefined ? {} : { analysisSecrets: secretList }),
  });
  hooks?.afterObservationVerification?.();

  // 2. Observation documents, bound to the manifest the verifier checked.
  let obsDocs: ReadonlyMap<string, unknown> | null = null;
  if (verification.integrity.ok && verification.manifestSha256 !== null) {
    const r = readBound(
      observationDir,
      CPMM_EVIDENCE_FILES.manifest,
      verification.manifestSha256,
      [
        CPMM_EVIDENCE_FILES.plan,
        CPMM_EVIDENCE_FILES.collector,
        CPMM_EVIDENCE_FILES.ledger,
        CPMM_EVIDENCE_FILES.sessionLedger,
        ...(verification.rederivation.components?.ownerQueue === undefined
          ? []
          : [CPMM_EVIDENCE_FILES.ownerReport]),
      ],
      CPMM_EVIDENCE_VERIFIER_LIMITS,
    );
    if (typeof r === "string") findings.add("EVIDENCE_CHANGED_AFTER_VERIFICATION");
    else obsDocs = r.docs;
  }
  const planDoc = obsDocs?.get(CPMM_EVIDENCE_FILES.plan);
  const ledgerDoc = obsDocs?.get(CPMM_EVIDENCE_FILES.ledger);

  // 3. The enumeration's documents, bound to the digest the observation links.
  const role = (arr(verification.historyLinkage?.roles) ?? []).find(
    (x) => own(x, "role") === "ENUMERATION",
  );
  const linked = own(role, "linkedManifestSha256");
  const linkedManifestSha256 = isStr(linked) ? linked : null;
  let histDocs: ReadonlyMap<string, unknown> | null = null;
  if (linkedManifestSha256 !== null) {
    const r = readBound(
      enumerationDir,
      CPMM_HISTORY_EVIDENCE_FILES.manifest,
      linkedManifestSha256,
      [CPMM_HISTORY_EVIDENCE_FILES.plan, CPMM_HISTORY_EVIDENCE_FILES.operation],
      CPMM_HISTORY_EVIDENCE_LIMITS,
    );
    if (r === "CHANGED") findings.add("HISTORY_DIGEST_MISMATCH");
    else if (r === "UNREADABLE") findings.add("HISTORY_EVIDENCE_UNAVAILABLE");
    else histDocs = r.docs;
  } else {
    findings.add("HISTORY_EVIDENCE_UNAVAILABLE");
  }
  const op = histDocs?.get(CPMM_HISTORY_EVIDENCE_FILES.operation);
  const evidence = own(op, "evidence");
  const window = windowFromEvidence(evidence);

  hooks?.afterHistoryRead?.();

  // 4. Stage A's own verification of the enumeration, with its window evaluation of W.
  const historyVerification = verifyCpmmHistoryEvidence(enumerationDir, {
    acquisitionDir,
    ...(bootstrapDir === undefined ? {} : { bootstrapDir: bootstrapDir as string }),
    ...(window === null
      ? {}
      : { windows: [{ windowStartMs: window.startMs, windowEndMs: window.endMs }] }),
  });
  if (
    linkedManifestSha256 !== null &&
    historyVerification.manifestSha256 !== linkedManifestSha256
  ) {
    findings.add("HISTORY_DIGEST_MISMATCH");
  }

  return freezeLoaded({
    loaderFindings: [...findings].sort(),
    observation: {
      verification,
      binding: copyJson(get(planDoc, "plan", "binding")) ?? null,
      epoch: copyJson(get(planDoc, "plan", "epoch")) ?? null,
      epochReport:
        copyJson(sectionValue(obsDocs?.get(CPMM_EVIDENCE_FILES.collector), "epochReport")) ?? null,
      ledger:
        ledgerDoc === undefined
          ? null
          : {
              records: copyJson(sectionValue(ledgerDoc, "records")) ?? null,
              epochs: copyJson(sectionValue(ledgerDoc, "epochs")) ?? null,
              counters: copyJson(sectionValue(ledgerDoc, "counters")) ?? null,
            },
      sessionWindow:
        copyJson(sectionValue(obsDocs?.get(CPMM_EVIDENCE_FILES.sessionLedger), "window")) ?? null,
      ...(verification.windowSemantics !== CPMM_WINDOW_SCOPED_FAILURES
        ? {}
        : {
            collectorFrames:
              copyJson(sectionValue(obsDocs?.get(CPMM_EVIDENCE_FILES.collector), "frameRecords")) ??
              null,
            collectorNotifications:
              copyJson(
                sectionValue(obsDocs?.get(CPMM_EVIDENCE_FILES.collector), "notifications"),
              ) ?? null,
          }),
      ...(verification.rederivation.components?.ownerQueue === undefined
        ? {}
        : {
            ownerQueue:
              copyJson(
                get(
                  sectionValue(obsDocs?.get(CPMM_EVIDENCE_FILES.ownerReport), "report"),
                  "handoff",
                  "queue",
                ),
              ) ?? null,
          }),
    },
    history: {
      linkedManifestSha256,
      verification: historyVerification,
      evidence: copyJson(evidence) ?? null,
      decidedAtMs: copyJson(own(op, "decidedAtMs")) ?? null,
      binding:
        copyJson(
          get(histDocs?.get(CPMM_HISTORY_EVIDENCE_FILES.plan), "acquisitionDerived", "binding"),
        ) ?? null,
    },
    window,
  });
}

function freezeLoaded(e: CpmmWindowReconciliationEvidence): CpmmWindowReconciliationEvidence {
  const frozen = deepFreeze(e);
  LOADED.add(frozen);
  return frozen;
}

// ---------------------------------------------------------------------------------------------
// Evaluator (pure)
// ---------------------------------------------------------------------------------------------

export interface CpmmWindowReconciliationOptions {
  /** HOST milliseconds; a supplied assertion. The evaluator reads no clock. */
  readonly decisionTimeMs: number;
}

const DISPOSITION_UNRESOLVED = new Set(["PENDING", "UNRESOLVED", "INGESTION_INCOMPLETE"]);

const PROVENANCE: readonly { input: string; class: string }[] = [
  {
    input: "observation verification (integrity, retention, binding, rederivation, linkage)",
    class: "VERIFIED",
  },
  { input: "observation plan binding and epoch", class: "VERIFIED" },
  { input: "collector epoch report", class: "VERIFIED_BY_REPLAY" },
  { input: "accounting records, epochs and counters", class: "VERIFIED_STRUCTURALLY" },
  { input: "history evidence (records, cutoff, anchor)", class: "VERIFIED" },
  { input: "history decision time", class: "VERIFIED" },
  { input: "window evaluation of W", class: "VERIFIED" },
  { input: "transaction completion times", class: "VERIFIED_THROUGH_BINDING" },
  { input: "decisionTimeMs", class: "SUPPLIED_ASSERTION" },
];

/**
 * Pure: evaluates one window from the loader's frozen result. Anything not produced by the loader
 * still has every rule applied but always carries `INPUT_PROVENANCE_UNVERIFIED`. Never throws.
 */
export function evaluateCpmmWindowReconciliation(
  loaded: unknown,
  options: unknown,
): CpmmWindowReconciliationResult {
  try {
    return evaluate(loaded, options);
  } catch {
    return deepFreeze(baseResult(["OPTIONS_INVALID"], new Set(), null));
  }
}

function baseResult(
  invalidInput: string[],
  blocking: Set<string>,
  decisionTimeMs: number | null,
): CpmmWindowReconciliationResult {
  const notEvaluated = { status: "NOT_EVALUATED" as const, reason: "INVALID_INPUT" };
  return {
    status: "INVALID_INPUT",
    blocking: [...blocking].sort(),
    invalidInput: [...invalidInput].sort(),
    stages: {
      observation: notEvaluated,
      linkage: notEvaluated,
      history: notEvaluated,
      window: notEvaluated,
      timing: notEvaluated,
      comparison: notEvaluated,
    },
    pool: null,
    epoch: null,
    window: null,
    timing: {
      decisionTimeMs,
      decisionTimeProvenance: "SUPPLIED_ASSERTION",
      timeBasis: "HOST",
      cutoffRetrievedAtMs: null,
      historyDecidedAtMs: null,
      decisionAgeMs: null,
      maxDecisionAgeMs: CPMM_RECONCILIATION_MAX_DECISION_AGE_MS,
      onChainCutoffAgeMs: null,
      acknowledgedAtMs: null,
      closedAtMs: null,
      transactionCompletions: [],
    },
    comparison: null,
    linkage: null,
    provenance: PROVENANCE.map((p) => ({ ...p })),
    policy: {
      noTargetSwap: "UNREVIEWED",
      failedTransaction: "UNREVIEWED",
      quietWindow: "UNREVIEWED",
      activeWindow: "UNREVIEWED",
    },
    providerAssumptions: [...CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS],
    unresolvedUncertainties: [...CPMM_RECONCILIATION_UNCERTAINTIES],
    nonCertifications: CPMM_RECONCILIATION_NON_CERTIFICATIONS,
  };
}

function evaluate(loaded: unknown, options: unknown): CpmmWindowReconciliationResult {
  const blocking = new Set<string>();
  const invalidInput: string[] = [];
  const block = (code: string) => blocking.add(code);
  const stages: Record<StageName, StageResult> = {
    observation: { status: "EVALUATED" },
    linkage: { status: "EVALUATED" },
    history: { status: "EVALUATED" },
    window: { status: "EVALUATED" },
    timing: { status: "EVALUATED" },
    comparison: { status: "EVALUATED" },
  };
  const skip = (s: StageName, reason: string) => (stages[s] = { status: "NOT_EVALUATED", reason });

  // --- Input ---------------------------------------------------------------------------------
  const trustedLoad = typeof loaded === "object" && loaded !== null && LOADED.has(loaded);
  if (!trustedLoad) {
    block("INPUT_PROVENANCE_UNVERIFIED");
  }
  const d = own(options, "decisionTimeMs");
  const D = typeof d === "number" && Number.isSafeInteger(d) && d > 0 ? d : null;
  if (D === null) invalidInput.push("DECISION_TIME_INVALID");
  const loaderFindings = arr(own(loaded, "loaderFindings"));
  if (loaderFindings === null) invalidInput.push("OPTIONS_INVALID");
  for (const f of loaderFindings ?? []) {
    if (f === "INPUT_INVALID") invalidInput.push("OPTIONS_INVALID");
    else if (
      f === "EVIDENCE_CHANGED_AFTER_VERIFICATION" ||
      f === "HISTORY_DIGEST_MISMATCH" ||
      f === "HISTORY_EVIDENCE_UNAVAILABLE"
    ) {
      block(f);
    } else invalidInput.push("OPTIONS_INVALID");
  }
  if (invalidInput.length > 0) {
    return deepFreeze(baseResult([...new Set(invalidInput)], blocking, D));
  }

  const obs = own(loaded, "observation");
  const v = own(obs, "verification");
  const hist = own(loaded, "history");
  const hv = own(hist, "verification");
  const evidence = own(hist, "evidence");

  // --- Observation gates ---------------------------------------------------------------------
  const integrityOk = get(v, "integrity", "ok") === true;
  if (!integrityOk) {
    block("OBSERVATION_INTEGRITY_FAILED");
    skip("observation", "OBSERVATION_INTEGRITY_FAILED");
  }
  const linkage = own(v, "historyLinkage");
  if (integrityOk && linkage === undefined) block("OBSERVATION_NOT_SCHEMA_4");
  if (integrityOk) {
    if (get(v, "retention", "status") !== "COMPLETE") block("OBSERVATION_RETENTION_INCOMPLETE");
    if (
      own(v, "poolContextProvenance") !== "ACQUIRED_BOUND" ||
      own(v, "acquisitionProvenance") !== "ACQUIRED_BOUND" ||
      get(v, "acquisitionBinding", "status") !== "REPRODUCED"
    ) {
      block("OBSERVATION_ACQUISITION_NOT_BOUND");
    }
  }
  const components = get(v, "rederivation", "components");
  const collectorReproduced =
    get(components, "collector", "status") === "REPRODUCED" &&
    get(components, "collector", "epochReportCompared") === true;
  if (integrityOk && !collectorReproduced) block("OBSERVATION_COLLECTOR_NOT_REPRODUCED");
  const ledgerConsistent = get(components, "ledger", "status") === "STRUCTURALLY_CONSISTENT";
  if (integrityOk && !ledgerConsistent) block("OBSERVATION_LEDGER_NOT_CONSISTENT");
  const txAnalysis = get(components, "transactionAnalysis");
  if (
    integrityOk &&
    (get(components, "ledger", "coverage", "eventMetadata") !== true ||
      own(txAnalysis, "status") !== "REPRODUCED")
  ) {
    block("OBSERVATION_LEDGER_METADATA_NOT_CORROBORATED");
  }

  // --- History -------------------------------------------------------------------------------
  const historyUsable =
    get(hv, "integrity", "ok") === true &&
    get(hv, "usability", "usable") === true &&
    get(hv, "reanalysis", "status") === "REPRODUCED" &&
    own(hv, "operation") === "ENUMERATION";
  if (!historyUsable) block("HISTORY_NOT_USABLE");
  const evidenceOk =
    isRec(evidence) && isRec(own(evidence, "cutoff")) && isRec(own(evidence, "anchor"));
  if (!evidenceOk) {
    block("HISTORY_EVIDENCE_UNAVAILABLE");
    skip("history", "HISTORY_EVIDENCE_UNAVAILABLE");
  }
  const anchorSource = get(evidence, "anchor", "claim", "source");

  // --- Linkage (LINKED alone is never enough) ------------------------------------------------
  let linkageOut: CpmmWindowReconciliationResult["linkage"] = null;
  if (linkage === undefined || !integrityOk) {
    skip("linkage", integrityOk ? "OBSERVATION_NOT_SCHEMA_4" : "OBSERVATION_INTEGRITY_FAILED");
  } else {
    const roles = arr(own(linkage, "roles")) ?? [];
    const roleOf = (r: string) => roles.find((x) => own(x, "role") === r);
    const en = roleOf("ENUMERATION");
    const enStatus = own(en, "status");
    if (en === undefined) block("LINK_ENUMERATION_MISSING");
    else if (enStatus !== "LINKED") block(`LINK_ENUMERATION_${String(enStatus)}`);
    const bo = roleOf("BOOTSTRAP");
    const boStatus = own(bo, "status");
    if (bo === undefined) {
      if (anchorSource === "BOOTSTRAP_PAGE") block("LINK_BOOTSTRAP_MISSING");
    } else if (boStatus !== "LINKED" && boStatus !== "NO_OVERLAP") {
      block(`LINK_BOOTSTRAP_${String(boStatus)}`);
    }
    if (anchorSource === "LEDGER_RECORD") {
      const la = own(en, "ledgerAnchor");
      if (la === "CONTRADICTED") block("LINK_LEDGER_ANCHOR_CONTRADICTED");
      else if (la !== "CONFIRMED") block("LINK_LEDGER_ANCHOR_UNAVAILABLE");
    }
    const counts = arr(own(linkage, "otherExchangeCounts")) ?? [];
    for (const c of counts) {
      if (own(c, "agrees") === false) block("LINK_COUNT_DISAGREES");
      else if (own(c, "agrees") !== true) block("LINK_COUNT_UNAVAILABLE");
    }
    for (const r of roles) {
      const fs = arr(own(r, "findings")) ?? [];
      if (fs.some((f) => isStr(f) && f.startsWith("OTHER_EXCHANGE_COUNT"))) {
        block("LINK_COUNT_UNAVAILABLE");
      }
    }
    linkageOut = {
      roles: roles.map((r) => ({
        role: String(own(r, "role")),
        status: String(own(r, "status")),
        ledgerAnchor: String(own(r, "ledgerAnchor")),
      })),
      otherExchangeCounts: copyJson(counts),
      sessionIdentityEstablished: false,
    };
  }

  // --- Pool and epoch ------------------------------------------------------------------------
  const binding = own(obs, "binding");
  const poolAddress = own(binding, "poolAddress");
  const candidateMint = own(binding, "candidateMint");
  const pool = isStr(poolAddress) && isStr(candidateMint) ? { poolAddress, candidateMint } : null;
  const hb = own(hist, "binding");
  if (
    integrityOk &&
    (pool === null ||
      own(hb, "poolAddress") !== pool.poolAddress ||
      own(hb, "candidateMint") !== pool.candidateMint)
  ) {
    block("POOL_BINDING_MISMATCH");
  }
  const epochV = own(obs, "epoch");
  const E = isInt(epochV) ? epochV : null;
  const ledger = own(obs, "ledger");
  const records = arr(own(ledger, "records"));
  const epochs = arr(own(ledger, "epochs"));
  const counters = own(ledger, "counters");
  const epochAcc = epochs?.find((x) => own(x, "epoch") === E);
  if (integrityOk) {
    if (E === null) block("EPOCH_MISMATCH");
    if (epochs !== null && epochs.some((x) => own(x, "epoch") !== E)) {
      block("LEDGER_EPOCHS_UNEXPECTED");
    }
    if (epochs !== null && E !== null && epochAcc === undefined) {
      block("LEDGER_ACCOUNTING_GAP_EPOCH_NOT_RETAINED");
    }
  }

  // --- Ledger-wide accounting gaps (the ledger's own epoch-wide gap set) ---------------------
  if (integrityOk && epochAcc !== undefined) {
    for (const code of CPMM_INVALID_CODES) {
      const n = get(epochAcc, "invalid", code);
      if (!isInt(n) || n > 0) block(`LEDGER_ACCOUNTING_GAP_${code}`);
    }
    const cap = own(epochAcc, "capacityRefused");
    if (!isInt(cap) || cap > 0) block("LEDGER_ACCOUNTING_GAP_RECORD_CAPACITY");
  }
  if (integrityOk && counters !== undefined && counters !== null) {
    const gap = (k: string, code: string) => {
      const n = own(counters, k);
      if (!isInt(n) || n > 0) block(`LEDGER_ACCOUNTING_GAP_${code}`);
    };
    gap("unattributedOccurrences", "UNATTRIBUTED_OCCURRENCES");
    gap("recordCapacityRefused", "LEDGER_RECORD_CAPACITY");
    gap("epochCapacityRefused", "LEDGER_EPOCH_CAPACITY");
    gap("openEpochRefused", "OPEN_EPOCH_REFUSED");
    if (own(counters, "saturated") !== false) block("LEDGER_ACCOUNTING_GAP_COUNTER_SATURATED");
  }

  // --- Window --------------------------------------------------------------------------------
  const cutoffSlot = get(evidence, "cutoff", "slot");
  const cutoffSec = get(evidence, "cutoff", "blockTimeSec");
  const W = windowFromEvidence(evidence);
  let H: string[] | null = null;
  if (W === null || !isInt(cutoffSlot)) {
    skip("window", "CUTOFF_UNAVAILABLE");
  } else {
    let ownWindow: { status: string; signatures?: readonly string[] } = {
      status: "EVIDENCE_NOT_USABLE",
    };
    try {
      ownWindow = evaluateCpmmHistoryWindow(evidence as never, W) as typeof ownWindow;
    } catch {
      ownWindow = { status: "EVIDENCE_NOT_USABLE" };
    }
    const vw = arr(own(hv, "windows"));
    const vr = vw !== null && vw.length === 1 ? own(vw[0], "result") : undefined;
    const vs = own(vr, "status");
    // HISTORY_WINDOW_<status>, without repeating a leading WINDOW_ (WINDOW_NOT_COVERED, WINDOW_INVALID).
    if (ownWindow.status !== "COVERED") {
      block(
        `HISTORY_${ownWindow.status.startsWith("WINDOW_") ? "" : "WINDOW_"}${ownWindow.status}`,
      );
    }
    const sameSigs =
      ownWindow.status === "COVERED" &&
      vs === "COVERED" &&
      JSON.stringify(arr(own(vr, "signatures"))) === JSON.stringify(ownWindow.signatures);
    if (vs !== ownWindow.status || (ownWindow.status === "COVERED" && !sameSigs)) {
      block("HISTORY_WINDOW_DISAGREEMENT");
    }
    if (sameSigs) H = [...ownWindow.signatures!];
  }

  // --- Collection and observation timing -----------------------------------------------------
  const er = own(obs, "epochReport");
  const scoped = trustedLoad && own(v, "windowSemantics") === CPMM_WINDOW_SCOPED_FAILURES;
  const proofs = scoped ? cpmmCorroboratedSlots(v) : [];
  const ack = own(er, "acknowledgedAtMs");
  const closedAt = own(er, "closedAtMs");
  if (integrityOk && collectorReproduced) {
    if (E !== null && own(er, "epoch") !== E) block("EPOCH_MISMATCH");
    if (own(er, "subscription") !== "ACKNOWLEDGED" || !isInt(ack)) {
      block("SUBSCRIPTION_NOT_ACKNOWLEDGED");
    }
    if (own(er, scoped ? "operationalCollectionClean" : "collectionClean") !== true)
      block("COLLECTION_NOT_CLEAN");
    if (isInt(ack) && W !== null && ack > W.startMs) block("WARM_UP");
    const state = own(er, "state");
    if (state === "CLOSED" && !isInt(closedAt)) block("OBSERVATION_TIMING_UNAVAILABLE");
    else if (state !== "OPEN" && state !== "CLOSED") block("OBSERVATION_TIMING_UNAVAILABLE");
    else if (isInt(closedAt) && closedAt < D!) block("OBSERVATION_ENDED_BEFORE_DECISION");
  }
  const epochStart = own(epochAcc, "observationStartMs");
  if (integrityOk && epochAcc !== undefined) {
    if (!isInt(epochStart)) block("OBSERVATION_TIMING_UNAVAILABLE");
    else if (D! < epochStart) block("FRONTIER_BEFORE_EPOCH_START");
  }

  // --- Freshness and timing (§6) -------------------------------------------------------------
  const retrievedAt = get(evidence, "cutoff", "retrievedAtMs");
  const decidedAt = own(hist, "decidedAtMs");
  const R = isInt(retrievedAt) ? retrievedAt : null;
  const HD = isInt(decidedAt) ? decidedAt : null;
  if (R === null) block("TIMING_UNAVAILABLE_CUTOFF_RETRIEVAL");
  if (HD === null) block("TIMING_UNAVAILABLE_HISTORY_DECISION");
  if (R !== null && D! < R) block("FUTURE_DATED_EVIDENCE_CUTOFF_RETRIEVAL");
  if (HD !== null && D! < HD) block("FUTURE_DATED_EVIDENCE_HISTORY_DECISION");
  const age = R === null ? null : D! - R;
  if (age !== null && age > CPMM_RECONCILIATION_MAX_DECISION_AGE_MS) block("STALE_DATA");
  if (R !== null && isInt(cutoffSec) && cutoffSec * 1000 > R) {
    block("TIMING_CONTRADICTED_CUTOFF_AFTER_RETRIEVAL");
  }
  if (R === null && HD === null) skip("timing", "TIMING_UNAVAILABLE");

  // --- Comparison (§4, §5, §6 item 8) --------------------------------------------------------
  const completions: { signature: string; seq: number | null; completedAtMs: number | null }[] = [];
  let comparison: CpmmReconciliationComparison | null = null;
  const comparable =
    H !== null &&
    W !== null &&
    isInt(cutoffSlot) &&
    isInt(cutoffSec) &&
    E !== null &&
    records !== null &&
    integrityOk;
  // An inconsistent ledger structure blocks on its own; the readable records are still compared so
  // that no other applicable blocker is hidden.
  if (!comparable) {
    skip(
      "comparison",
      H === null ? "HISTORY_WINDOW_NOT_AVAILABLE" : "ACCOUNTING_RECORDS_NOT_AVAILABLE",
    );
  } else {
    comparison = compare({
      H: H!,
      W: W!,
      cutoffSlot: cutoffSlot as number,
      cutoffMs: (cutoffSec as number) * 1000,
      E: E!,
      D: D!,
      records: records!,
      historyRecords: arr(own(evidence, "records")) ?? [],
      txAnalysis,
      corroboratedSlots: proofs,
      scoped,
      sessionWindow: arr(own(obs, "sessionWindow")),
      block,
      completions,
    });
  }
  if (stages.comparison.status === "NOT_EVALUATED" && blocking.size === 0) {
    block("COMPARISON_NOT_EVALUATED");
  }

  const postCutoffFailedTransactions: string[] = [];
  if (scoped) {
    const notes = arr(own(obs, "collectorNotifications"));
    const frames = arr(own(obs, "collectorFrames"));
    const errorNotes = notes?.filter((n) => own(n, "notifiedTransactionError") === "PRESENT") ?? [];
    if (
      notes === null ||
      frames === null ||
      errorNotes.length !== own(er, "notificationsWithTransactionError") ||
      notes.length !== own(er, "notificationsAccepted")
    ) {
      block("POLICY_PENDING_FAILED_TRANSACTION");
    }
    for (const row of records ?? []) {
      if (
        own(row, "epoch") === E &&
        own(row, "factKind") === "RECORDED_FAILED_TRANSACTION" &&
        !errorNotes.some((n) => own(n, "signature") === own(row, "signature"))
      ) {
        block("POLICY_PENDING_FAILED_TRANSACTION");
      }
    }
    for (const n of errorNotes) {
      const sig = own(n, "signature");
      const slot = own(n, "slot");
      const occurrence = own(n, "frameSequence");
      const bound = (frames ?? []).filter((f) => own(f, "sequence") === occurrence);
      const [frame] = bound;
      const rows = records?.filter((r) => own(r, "signature") === sig);
      const row = rows?.[0];
      const h = (arr(own(evidence, "records")) ?? []).find((r) => own(r, "signature") === sig);
      const proof = proofs.find(
        (p) =>
          p.signature === sig &&
          p.slot === slot &&
          p.epoch === E &&
          p.sequence === own(row, "sequence") &&
          p.factKind === "RECORDED_FAILED_TRANSACTION",
      );
      if (
        !collectorReproduced ||
        !isStr(sig) ||
        !isInt(slot) ||
        !isInt(cutoffSlot) ||
        slot <= cutoffSlot ||
        bound.length !== 1 ||
        own(frame, "epoch") !== E ||
        own(n, "epoch") !== E ||
        own(frame, "disposition") !== "NOTIFICATION_ACCEPTED" ||
        own(frame, "blocking") !== true ||
        own(frame, "sha256") !== own(n, "frameSha256") ||
        own(frame, "receivedAtMs") !== own(n, "receivedAtMs") ||
        notes?.filter(
          (other) => own(other, "signature") === sig || own(other, "frameSequence") === occurrence,
        ).length !== 1 ||
        rows?.length !== 1 ||
        own(row, "epoch") !== E ||
        own(row, "verifiedSlot") !== slot ||
        own(row, "metadataConflict") !== false ||
        own(row, "duplicateOccurrences") !== 0 ||
        own(row, "factKind") !== "RECORDED_FAILED_TRANSACTION" ||
        own(row, "policyPending") !== "FAILED_TRANSACTION_POLICY_UNREVIEWED" ||
        own(row, "hostReceivedAtMs") !== own(n, "receivedAtMs") ||
        proof === undefined ||
        proof.transactionErrorDigest === null ||
        comparison?.historyWindow.includes(sig) ||
        !comparison?.afterCutoff.includes(sig) ||
        (h !== undefined &&
          (own(h, "slot") !== slot ||
            cpmmTransactionErrorDigest(own(h, "err")) !== proof.transactionErrorDigest))
      ) {
        block("POLICY_PENDING_FAILED_TRANSACTION");
      } else {
        postCutoffFailedTransactions.push(sig);
      }
    }
  }

  // --- Status --------------------------------------------------------------------------------
  const quiet =
    comparison !== null &&
    comparison.historyWindow.length === 0 &&
    comparison.ledgerInWindow.length === 0 &&
    comparison.epochPositionUnknown.length === 0;
  const status: CpmmReconciliationStatus =
    blocking.size > 0
      ? "BLOCKED"
      : quiet
        ? "QUIET_WINDOW_POLICY_PENDING"
        : comparison !== null &&
            comparison.historyWindow.length > 0 &&
            comparison.matched.length === comparison.historyWindow.length
          ? "RECONCILED_ACTIVE_WINDOW_POLICY_PENDING"
          : "BLOCKED";
  if (status === "BLOCKED" && blocking.size === 0) block("COMPARISON_INCOMPLETE");

  const base = baseResult([], blocking, D);
  const historyAssumptions = arr(own(evidence, "providerAssumptions"));
  const historyUncertainties = arr(own(evidence, "unresolvedUncertainties"));
  return deepFreeze({
    ...base,
    status,
    blocking: [...blocking].sort(),
    invalidInput: [],
    stages,
    pool,
    epoch: E,
    window:
      W === null || !isInt(cutoffSlot) || !isInt(cutoffSec)
        ? null
        : {
            startMs: W.startMs,
            endMs: W.endMs,
            timeBasis: "ON_CHAIN",
            cutoffSlot,
            cutoffBlockTimeMs: cutoffSec * 1000,
          },
    timing: {
      ...base.timing,
      cutoffRetrievedAtMs: R,
      historyDecidedAtMs: HD,
      decisionAgeMs: age,
      onChainCutoffAgeMs: isInt(cutoffSec) ? D! - cutoffSec * 1000 : null,
      acknowledgedAtMs: isInt(ack) ? ack : null,
      closedAtMs: isInt(closedAt) ? closedAt : null,
      transactionCompletions: completions,
    },
    comparison,
    ...(scoped ? { postCutoffFailedTransactions: postCutoffFailedTransactions.sort() } : {}),
    linkage: linkageOut,
    providerAssumptions: [
      ...(historyAssumptions ?? []).filter(isStr),
      ...CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS,
    ],
    unresolvedUncertainties: [
      ...(historyUncertainties ?? []).filter(isStr),
      ...CPMM_RECONCILIATION_UNCERTAINTIES,
    ],
  });
}

interface CompareInput {
  H: readonly string[];
  W: { startMs: number; endMs: number };
  cutoffSlot: number;
  cutoffMs: number;
  E: number;
  D: number;
  records: readonly unknown[];
  historyRecords: readonly unknown[];
  txAnalysis: unknown;
  corroboratedSlots: readonly CpmmCorroboratedSlot[];
  scoped: boolean;
  sessionWindow: unknown[] | null;
  block: (code: string) => void;
  completions: { signature: string; seq: number | null; completedAtMs: number | null }[];
}

function compare(i: CompareInput): CpmmReconciliationComparison {
  const { H, W, cutoffSlot, cutoffMs, E, D, block } = i;
  const place = (r: unknown) => {
    const slot = own(r, "verifiedSlot");
    return placeCpmmWindowRecord(
      slot,
      own(r, "verifiedBlockTimeSec"),
      { ...W, cutoffSlot, cutoffMs },
      i.corroboratedSlots.some(
        (p) =>
          p.signature === own(r, "signature") &&
          p.epoch === own(r, "epoch") &&
          p.sequence === own(r, "sequence") &&
          p.hostReceivedAtMs === own(r, "hostReceivedAtMs") &&
          p.slot === slot &&
          p.factKind === own(r, "factKind") &&
          p.factCode === own(r, "factCode"),
      ),
    );
  };
  const bySig = new Map<string, unknown>();
  for (const r of i.records) {
    const s = own(r, "signature");
    if (isStr(s)) bySig.set(s, r);
  }
  const histBySig = new Map<string, unknown>();
  for (const r of i.historyRecords) {
    const s = own(r, "signature");
    if (isStr(s) && !histBySig.has(s)) histBySig.set(s, r);
  }

  const L: string[] = [];
  const epochUnknown: string[] = [];
  const late = new Set<string>();
  const lateUnknown = new Set<string>();
  const crossDup: string[] = [];
  const referenced: string[] = [];
  const afterCutoff: string[] = [];
  const conflicts: CpmmReconciliationConflict[] = [];
  const conflict = (signature: string, kind: CpmmReconciliationConflict["kind"]) => {
    if (!conflicts.some((c) => c.signature === signature && c.kind === kind)) {
      conflicts.push({ signature, kind });
    }
  };

  for (const r of i.records) {
    const s = own(r, "signature");
    if (!isStr(s)) continue;
    const details = arr(own(r, "duplicateDetails")) ?? [];
    const dropped = own(r, "duplicateDetailsDropped");
    const droppedSome = !isInt(dropped) || dropped > 0;
    const inEpoch = details.filter((x) => own(x, "epoch") === E);
    const p = place(r);
    if (own(r, "epoch") === E) {
      // Epoch-wide: a conflicted record of this epoch blocks whatever its placement.
      if (own(r, "metadataConflict") !== false) conflict(s, "LEDGER");
      if (p === "AFTER_CUTOFF") afterCutoff.push(s);
      if (p === "AFTER_CUTOFF" || p === "OUT") continue;
      if (p === "UNKNOWN") epochUnknown.push(s);
      else L.push(s);
      const received = own(r, "hostReceivedAtMs");
      if (!isInt(received) || received > D) late.add(s);
      if (
        inEpoch.some(
          (x) => !isInt(own(x, "hostReceivedAtMs")) || (own(x, "hostReceivedAtMs") as number) > D,
        )
      ) {
        late.add(s);
      }
      if (droppedSome) lateUnknown.add(s);
    } else {
      // Another epoch's record, referenced from this epoch by a duplicate (or possibly, when
      // details were dropped).
      const isReferenced = inEpoch.length > 0;
      if (!isReferenced && !droppedSome) continue;
      if (own(r, "metadataConflict") !== false) conflict(s, "LEDGER");
      if (p === "AFTER_CUTOFF" || p === "OUT") continue;
      if (droppedSome) lateUnknown.add(s);
      if (!isReferenced) continue;
      if (
        inEpoch.some(
          (x) => !isInt(own(x, "hostReceivedAtMs")) || (own(x, "hostReceivedAtMs") as number) > D,
        )
      ) {
        late.add(s);
      }
      if (
        p === "IN" &&
        own(r, "disposition") === "INGESTED" &&
        own(r, "metadataConflict") === false
      ) {
        referenced.push(s);
      } else {
        crossDup.push(s);
      }
    }
  }

  const primary = new Map<string, string>();
  const ORDER = [
    "crossEpoch",
    "historyOnly",
    "notifiedNotInHistory",
    "positionUnknown",
    "unresolved",
    "policyPending",
    "conflicted",
    "completionUnavailable",
    "completionAfterDecision",
    "matched",
  ];
  const assign = (s: string, list: string) => {
    const cur = primary.get(s);
    if (cur === undefined || ORDER.indexOf(list) < ORDER.indexOf(cur)) primary.set(s, list);
  };
  const compareKnown = (s: string, r: unknown, h: unknown): boolean => {
    let ok = true;
    const vs = own(r, "verifiedSlot");
    const vt = own(r, "verifiedBlockTimeSec");
    const hs = own(h, "slot");
    const ht = own(h, "blockTime");
    // Known values only: a null verified value is an unknown position, never a conflict.
    if (isInt(vs) && isInt(hs) && vs !== hs) {
      conflict(s, "SLOT");
      ok = false;
    }
    if (isInt(vt) && isInt(ht) && vt !== ht) {
      conflict(s, "BLOCK_TIME");
      ok = false;
    }
    return ok;
  };

  const Hset = new Set(H);
  if (i.scoped) {
    for (const s of afterCutoff) {
      const h = histBySig.get(s);
      if (h !== undefined) compareKnown(s, bySig.get(s), h);
    }
  }
  for (const s of H) {
    const r = bySig.get(s);
    const h = histBySig.get(s);
    // History-policy blockers first, independent of the primary classification below (review of
    // cc89292): a failed history record blocks whether it is history-only, of another epoch's
    // ledger record or of this epoch's; a known contradiction with an INGESTED record is a
    // conflict whatever that record's epoch.
    const err = own(h, "err");
    const failed = err !== null && err !== undefined;
    if (failed) {
      block("POLICY_PENDING_FAILED_TRANSACTION");
      if (own(r, "disposition") === "INGESTED") conflict(s, "FAILURE_STATUS");
    }
    if (r === undefined) {
      assign(s, "historyOnly");
      continue;
    }
    if (own(r, "epoch") !== E) {
      assign(s, "crossEpoch");
      compareKnown(s, r, h);
      continue;
    }
    const known = compareKnown(s, r, h);
    const p = place(r);
    if (p === "UNKNOWN") assign(s, "positionUnknown");
    const disposition = own(r, "disposition");
    if (isStr(disposition) && DISPOSITION_UNRESOLVED.has(disposition)) assign(s, "unresolved");
    else if (disposition === "POLICY_PENDING") assign(s, "policyPending");
    else if (disposition !== "INGESTED") assign(s, "unresolved");
    if (failed) assign(s, "policyPending");
    const conflictedHere = conflicts.some((c) => c.signature === s);
    if (!known || conflictedHere) assign(s, "conflicted");
    if (disposition === "INGESTED" && p === "IN" && known && !conflictedHere && !failed) {
      const c = completionOf(s, i.txAnalysis, i.sessionWindow);
      i.completions.push({ signature: s, seq: c.seq, completedAtMs: c.completedAtMs });
      if (c.completedAtMs === null) assign(s, "completionUnavailable");
      else if (c.completedAtMs > D) assign(s, "completionAfterDecision");
      else assign(s, "matched");
    }
    // A ledger placement outside W for a signature in H always comes with a differing known
    // value (equal values would place it in W), so it is already a recorded conflict.
  }
  for (const s of L) {
    if (Hset.has(s)) continue;
    const h = histBySig.get(s);
    if (h !== undefined) compareKnown(s, bySig.get(s), h);
    assign(s, "notifiedNotInHistory");
  }
  for (const s of epochUnknown) assign(s, "positionUnknown");

  const listOf = (name: string) =>
    [...primary.entries()]
      .filter(([, l]) => l === name)
      .map(([s]) => s)
      .sort();
  const out: CpmmReconciliationComparison = {
    matched: listOf("matched"),
    historyOnly: listOf("historyOnly"),
    notifiedNotInHistory: listOf("notifiedNotInHistory"),
    crossEpoch: listOf("crossEpoch"),
    positionUnknown: listOf("positionUnknown"),
    unresolved: listOf("unresolved"),
    policyPending: listOf("policyPending"),
    conflicted: listOf("conflicted"),
    completionUnavailable: listOf("completionUnavailable"),
    completionAfterDecision: listOf("completionAfterDecision"),
    historyWindow: [...H],
    ledgerInWindow: [...L].sort(),
    epochPositionUnknown: [...epochUnknown].sort(),
    late: [...late].sort(),
    lateUnknown: [...lateUnknown].sort(),
    crossEpochDuplicates: [...crossDup].sort(),
    referencedIngested: [...referenced].sort(),
    afterCutoff: [...afterCutoff].sort(),
    conflicts: [...conflicts].sort((a, b) =>
      a.signature === b.signature ? (a.kind < b.kind ? -1 : 1) : a.signature < b.signature ? -1 : 1,
    ),
  };

  // Blocking codes: every applicable one, independently of the primary lists.
  if (out.historyOnly.length > 0) block("HISTORY_ONLY");
  if (out.notifiedNotInHistory.length > 0) block("NOTIFIED_NOT_IN_HISTORY");
  if (out.crossEpoch.length > 0) block("CROSS_EPOCH_EVIDENCE");
  if (out.epochPositionUnknown.length > 0 || out.positionUnknown.length > 0) {
    block("POSITION_UNKNOWN");
  }
  if (out.late.length > 0) block("LATE_RECORD");
  if (out.lateUnknown.length > 0) block("LATE_RECORD_UNKNOWN");
  if (out.crossEpochDuplicates.length > 0) block("CROSS_EPOCH_DUPLICATE");
  for (const c of out.conflicts) block(`METADATA_CONFLICT_${c.kind}`);
  if (out.completionUnavailable.length > 0) block("TIMING_UNAVAILABLE_TRANSACTION_COMPLETION");
  if (out.completionAfterDecision.length > 0) {
    block("FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION");
  }
  for (const s of new Set([...H, ...L])) {
    const r = bySig.get(s);
    if (r === undefined || own(r, "epoch") !== E) continue;
    const disposition = own(r, "disposition");
    if (disposition === "POLICY_PENDING") {
      const kind = own(r, "policyPending");
      if (kind === "NO_TARGET_SWAP_POLICY_UNREVIEWED") block("POLICY_PENDING_NO_TARGET_SWAP");
      else block("POLICY_PENDING_FAILED_TRANSACTION");
    } else if (disposition !== "INGESTED") {
      block("UNRESOLVED_RECORD");
    }
  }
  return out;
}

/**
 * The bound completion time of the transaction result supporting a match (§6 item 8): exactly one
 * rederived exchange for the signature with comparison MATCHED, and exactly one session-ledger
 * window entry with that seq, the transaction purpose and the signature as requested identity.
 */
function completionOf(
  signature: string,
  txAnalysis: unknown,
  sessionWindow: unknown[] | null,
): { seq: number | null; completedAtMs: number | null } {
  if (own(txAnalysis, "analysis") !== "AVAILABLE" || sessionWindow === null) {
    return { seq: null, completedAtMs: null };
  }
  const exchanges = (arr(own(txAnalysis, "exchanges")) ?? []).filter(
    (x) => own(x, "signature") === signature && own(x, "comparison") === "MATCHED",
  );
  if (exchanges.length !== 1) return { seq: null, completedAtMs: null };
  const seq = own(exchanges[0], "seq");
  if (!isInt(seq)) return { seq: null, completedAtMs: null };
  const entries = sessionWindow.filter((e) => own(e, "seq") === seq);
  if (entries.length !== 1) return { seq, completedAtMs: null };
  const e = entries[0];
  const completed = own(e, "completedAtMs");
  const dispatched = own(e, "dispatchedAtMs");
  if (
    own(e, "purpose") !== CPMM_TX_PURPOSE ||
    own(e, "requestedIdentity") !== signature ||
    !isInt(completed) ||
    !isInt(dispatched) ||
    completed < dispatched
  ) {
    return { seq, completedAtMs: null };
  }
  return { seq, completedAtMs: completed };
}
