/**
 * Step 7 composition (docs/research-planning/cpmm-active-window-composition-step7-contract.md §4.4
 * and §7): the derived result bundle's sealer and read-only verifier, and the shared computation of
 * the facts verified after capture. Not wired: no CLI, environment, credential file or provider.
 *
 * The result bundle binds the source bundles by manifest digest and keeps runtime observations
 * (`runtime-lifecycle.json`, `runtime-decision-state.json`) apart from facts verified after capture
 * (`verified-after-capture.json`). The verified section reads only sealed, digest-bound source
 * documents plus the captured decision time, whose consistency it checks. Consistency is never
 * provenance: a decision time moved inside its consistent interval cannot be detected (§2.3).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { types as utilTypes } from "node:util";
import {
  CPMM_WINDOW_SCOPED_FAILURES,
  type CpmmWindowSemantics,
} from "../candidate-scanner/CpmmWindowPlacement.js";
import {
  PAPER_REQUEST_LANES,
  type PaperRequestLane,
} from "../candidate-scanner/PaperRequestSession.js";
import { verifyCpmmPoolAcquisitionEvidence } from "./cpmm-pool-acquisition-evidence.js";
import { verifyCpmmHistoryEvidence } from "./cpmm-history-evidence.js";
import {
  CPMM_EVIDENCE_FILES,
  CPMM_EVIDENCE_FALSE_FLAGS,
  readCpmmObservationTransactionEvents,
  verifyCpmmObservationEvidence,
  type CpmmObservationSessionLedger,
} from "./cpmm-pool-observation-evidence.js";
import {
  CPMM_SECURITY_PURPOSES,
  checkCpmmCaptureLedgerTransition,
  projectCpmmSecurityCaptureEntry,
  verifyCpmmSecurityEvidenceForBinding,
  type CpmmSecurityCaptureEntry,
  type CpmmSecurityComponentStatus,
  type CpmmSecurityLedgerProjection,
} from "./cpmm-security-evidence.js";
import {
  evaluateCpmmWindowReconciliation,
  loadCpmmWindowReconciliationEvidence,
} from "./cpmm-window-reconciliation.js";
import { evaluateCpmmPaperActiveWindowFlow } from "./cpmm-paper-flow-policy.js";
import { deriveEvidenceSecrets, sanitizeEvidenceBytes } from "./evidence-credential-sanitizer.js";
import { readCpmmHistoryRetrievalBundle } from "./cpmm-history-retrieval-evidence.js";
import {
  readCpmmSealedBootstrapPage,
  readCpmmSealedTrackerEvidence,
  verifyCpmmHistoryRetrieval,
  type CpmmHistoryRetrievalVerification,
} from "./cpmm-history-retrieval-verification.js";
import {
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL,
  isCpmmActiveWindowDecisionState,
} from "./cpmm-active-window-composition.js";

// ---------------------------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------------------------

export const CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS: readonly string[] = Object.freeze([
  "data",
  "research",
  "cpmm-active-window-results",
]);
export const CPMM_ACTIVE_WINDOW_RESULT_FILES = Object.freeze({
  manifest: "result-manifest.json",
  lifecycle: "runtime-lifecycle.json",
  decisionState: "runtime-decision-state.json",
  verified: "verified-after-capture.json",
} as const);
const CONTENT_FILES = [
  CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle,
  CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState,
  CPMM_ACTIVE_WINDOW_RESULT_FILES.verified,
] as const;
const MAX_FILE_BYTES = 8_388_608;

export const CPMM_ACTIVE_WINDOW_ROLES = Object.freeze([
  "ACQUISITION",
  "BOOTSTRAP",
  "ENUMERATION",
  "OBSERVATION",
] as const);
export type CpmmActiveWindowRole = (typeof CPMM_ACTIVE_WINDOW_ROLES)[number];
export type CpmmActiveWindowHistoryRole = "BOOTSTRAP" | "ENUMERATION";
export type CpmmActiveWindowAbsenceReason =
  | "NOT_REACHED"
  | "OPERATION_NOT_STARTED"
  | "NOT_PRODUCED"
  | "SEAL_FAILED";
export type CpmmActiveWindowSourceRole =
  | {
      readonly role: CpmmActiveWindowRole;
      readonly status: "PRESENT";
      /** Relative to the project root, with forward slashes. */
      readonly relativeDir: string;
      readonly manifestSha256: string;
    }
  | {
      readonly role: CpmmActiveWindowRole;
      readonly status: "ABSENT";
      readonly reason: CpmmActiveWindowAbsenceReason;
    };

/**
 * Stage 4c §9.1: the security role of a version 3 result (V3 profile only). It is kept apart from
 * the four source roles, so the role table of §7.2 is unchanged.
 */
export type CpmmActiveWindowSecurityRole =
  | {
      readonly role: "SECURITY";
      readonly status: "PRESENT";
      /** Relative to the project root, with forward slashes. */
      readonly relativeDir: string;
      readonly manifestSha256: string;
      readonly bundleId: string;
      readonly profileLabel: string;
      readonly profileSha256: string;
      readonly sessionLanesSha256: string;
    }
  | { readonly role: "SECURITY"; readonly status: "ABSENT"; readonly reason: string };
/**
 * V5 (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md §9): the
 * `RETRIEVAL` role of a version 5 result. Kept apart from the four source roles and from the
 * observation's linked roles.
 */
export type CpmmActiveWindowRetrievalRole =
  | {
      readonly role: "RETRIEVAL";
      readonly status: "PRESENT";
      readonly relativeDir: string;
      readonly manifestSha256: string;
      readonly bundleId: string;
      readonly schedulerRecordSha256: string;
    }
  | { readonly role: "RETRIEVAL"; readonly status: "ABSENT"; readonly reason: string };
/** V5: the top-level profile binding of a version 5 result manifest (contract §9). */
export interface CpmmActiveWindowProfileBinding {
  readonly label: string;
  readonly profileSha256: string;
  readonly schedulerRecordSha256: string | null;
}
const RETRIEVAL_ABSENCE =
  /^(NOT_REACHED|BOOTSTRAP_PAGE_UNREADABLE|SEAL_REFUSED:[A-Za-z0-9_:./-]{1,200})$/;
const SECURITY_ABSENCE =
  /^(RUN_STOPPED_BEFORE_SECURITY|DECISION_NOT_CAPTURED|(SECURITY_CALL_UNRESOLVED|OBSERVER_EVIDENCE_MISSING|OBSERVER_EVIDENCE_MISMATCH):(LP_BATCH|MINT_ACCOUNT|RUGCHECK|BUNDLER)|SEAL_REFUSED:[A-Za-z0-9_:./-]{1,200})$/;

export type CpmmActiveWindowOutcome =
  | "SETUP_REFUSED"
  | "CANCELLED_BEFORE_DECISION"
  | "ACQUISITION_NOT_REPRODUCED"
  | "BOOTSTRAP_NOT_ANCHORED"
  | "OBSERVATION_ENDED_BEFORE_DECISION"
  | "ENUMERATION_NOT_USABLE"
  | "DECISION_NOT_CAPTURED"
  | "EVIDENCE_NOT_SEALED"
  | "EVIDENCE_NOT_VERIFIED"
  | "DECIDED_REFUSED"
  | "DECIDED_PAPER_FLOW_ELIGIBLE";

/** Every certification the composition does not make: literal false in every outcome. */
export const CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS = Object.freeze({
  ...CPMM_EVIDENCE_FALSE_FLAGS,
  isCryptographicCompletenessEstablished: false,
  isProductionCompletenessEstablished: false,
  activeWindowEstablished: false,
  sessionIdentityEstablished: false,
  strategyAdmissionEligible: false,
  decisionTimeProvenanceEstablishedAfterSealing: false,
} as const);

type Allowed = readonly ("PRESENT" | CpmmActiveWindowAbsenceReason)[];
const ALL: Allowed = [
  "PRESENT",
  "NOT_REACHED",
  "OPERATION_NOT_STARTED",
  "NOT_PRODUCED",
  "SEAL_FAILED",
];
const P: Allowed = ["PRESENT"];
/** Contract §7.2: the role presence each sealed outcome allows. */
const ROLE_TABLE: Readonly<
  Record<
    Exclude<CpmmActiveWindowOutcome, "SETUP_REFUSED">,
    Readonly<Record<CpmmActiveWindowRole, Allowed>>
  >
> = Object.freeze({
  ACQUISITION_NOT_REPRODUCED: {
    ACQUISITION: ["PRESENT", "SEAL_FAILED"],
    BOOTSTRAP: ["NOT_REACHED"],
    ENUMERATION: ["NOT_REACHED"],
    OBSERVATION: ["NOT_REACHED"],
  },
  BOOTSTRAP_NOT_ANCHORED: {
    ACQUISITION: P,
    BOOTSTRAP: ["PRESENT", "OPERATION_NOT_STARTED", "NOT_PRODUCED", "SEAL_FAILED"],
    ENUMERATION: ["NOT_REACHED"],
    OBSERVATION: ["NOT_REACHED"],
  },
  CANCELLED_BEFORE_DECISION: {
    ACQUISITION: ["PRESENT", "SEAL_FAILED"],
    BOOTSTRAP: ALL,
    ENUMERATION: ALL,
    OBSERVATION: ["PRESENT", "NOT_REACHED", "NOT_PRODUCED", "SEAL_FAILED"],
  },
  OBSERVATION_ENDED_BEFORE_DECISION: {
    ACQUISITION: P,
    BOOTSTRAP: P,
    ENUMERATION: ["PRESENT", "NOT_REACHED", "OPERATION_NOT_STARTED", "NOT_PRODUCED"],
    OBSERVATION: ["PRESENT", "NOT_REACHED", "NOT_PRODUCED", "SEAL_FAILED"],
  },
  ENUMERATION_NOT_USABLE: {
    ACQUISITION: P,
    BOOTSTRAP: P,
    ENUMERATION: ["PRESENT", "OPERATION_NOT_STARTED"],
    OBSERVATION: ["PRESENT", "NOT_PRODUCED", "SEAL_FAILED"],
  },
  DECISION_NOT_CAPTURED: {
    ACQUISITION: P,
    BOOTSTRAP: P,
    ENUMERATION: P,
    OBSERVATION: ["PRESENT", "NOT_PRODUCED", "SEAL_FAILED"],
  },
  EVIDENCE_NOT_SEALED: { ACQUISITION: ALL, BOOTSTRAP: ALL, ENUMERATION: ALL, OBSERVATION: ALL },
  EVIDENCE_NOT_VERIFIED: { ACQUISITION: ALL, BOOTSTRAP: ALL, ENUMERATION: ALL, OBSERVATION: ALL },
  DECIDED_REFUSED: { ACQUISITION: P, BOOTSTRAP: P, ENUMERATION: P, OBSERVATION: P },
  DECIDED_PAPER_FLOW_ELIGIBLE: { ACQUISITION: P, BOOTSTRAP: P, ENUMERATION: P, OBSERVATION: P },
});

/**
 * Contract §7.2 and §7.5: whether a role table fits its outcome. Returns fixed codes (empty when
 * consistent). Pure; never throws.
 */
export function checkCpmmActiveWindowRoleTable(
  outcome: unknown,
  roles: unknown,
  linkedHistoryRoles: unknown,
): string[] {
  const codes = new Set<string>();
  try {
    const table = ROLE_TABLE[outcome as keyof typeof ROLE_TABLE];
    if (typeof outcome !== "string" || table === undefined) return ["ROLE_TABLE_INCONSISTENT"];
    if (!Array.isArray(roles) || roles.length !== 4) return ["ROLE_TABLE_INCONSISTENT"];
    const byRole = new Map<string, Record<string, unknown>>();
    for (const r of roles as unknown[]) {
      if (!isRec(r) || typeof r.role !== "string" || byRole.has(r.role)) {
        return ["ROLE_TABLE_INCONSISTENT"];
      }
      byRole.set(r.role, r);
    }
    for (const role of CPMM_ACTIVE_WINDOW_ROLES) {
      const r = byRole.get(role);
      if (r === undefined) return ["ROLE_TABLE_INCONSISTENT"];
      const state = r.status === "PRESENT" ? "PRESENT" : r.status === "ABSENT" ? r.reason : null;
      if (typeof state !== "string" || !table[role].includes(state as never)) {
        codes.add("ROLE_TABLE_INCONSISTENT");
      }
    }
    const linked = Array.isArray(linkedHistoryRoles)
      ? [...(linkedHistoryRoles as unknown[])]
      : null;
    if (linked === null || !linked.every((x) => x === "BOOTSTRAP" || x === "ENUMERATION")) {
      codes.add("ROLE_TABLE_INCONSISTENT");
    } else {
      for (const x of linked) {
        if (byRole.get(x as string)?.status !== "PRESENT") codes.add("ROLE_TABLE_INCONSISTENT");
      }
      if (new Set(linked).size !== linked.length) codes.add("ROLE_TABLE_INCONSISTENT");
      if (outcome === "DECIDED_PAPER_FLOW_ELIGIBLE" && linked.length !== 2) {
        codes.add("ROLE_TABLE_INCONSISTENT");
      }
      if (outcome === "DECIDED_REFUSED" && linked.length === 1) {
        codes.add("ROLE_TABLE_INCONSISTENT");
      }
      if (linked.length > 0 && byRole.get("OBSERVATION")?.status !== "PRESENT") {
        codes.add("ROLE_TABLE_INCONSISTENT");
      }
    }
    if (
      outcome === "EVIDENCE_NOT_SEALED" &&
      ![...byRole.values()].some((r) => r.status === "ABSENT" && r.reason === "SEAL_FAILED")
    ) {
      codes.add("ROLE_TABLE_INCONSISTENT");
    }
  } catch {
    return ["ROLE_TABLE_INCONSISTENT"];
  }
  return [...codes].sort();
}

// ---------------------------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------------------------

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !utilTypes.isProxy(v);
const own = (v: unknown, k: string): unknown =>
  isRec(v) && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined;
const get = (v: unknown, ...keys: string[]): unknown => {
  let cur = v;
  for (const k of keys) cur = own(cur, k);
  return cur;
};
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const arr = (v: unknown): unknown[] =>
  Array.isArray(v) && !utilTypes.isProxy(v) ? (v as unknown[]) : [];
const sha256 = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");
/** JSON with the key order as built; bigint is never present in these documents. */
const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const plain = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const posix = (p: string): string => p.split(path.sep).join("/");

// ---------------------------------------------------------------------------------------------
// Document schemas and cross-document claims (review of 2414c8f)
// ---------------------------------------------------------------------------------------------

/** The run identifier rule of the run core; a single path component, never a traversal. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MANIFEST_KEYS = [
  "kind",
  "version",
  "runId",
  "outcome",
  "firstFailure",
  "paperOnlyFlowEligible",
  "counts",
  "sources",
  "linkedHistoryRoles",
  "componentVersions",
  "nonCertifications",
  "files",
] as const;
/** The lifecycle keys the composition supplies (the sealer adds kind, version and provenance). */
export const CPMM_ACTIVE_WINDOW_LIFECYCLE_KEYS = Object.freeze([
  "runId",
  "outcome",
  "firstFailure",
  "profile",
  "run",
  "phases",
  "operations",
  "attemptsByPurpose",
  "sources",
  "linkedHistoryRoles",
] as const);
const LIFECYCLE_DOC_KEYS = ["kind", "version", "provenance", ...CPMM_ACTIVE_WINDOW_LIFECYCLE_KEYS];
const PHASE_KEYS = [
  "acknowledgedAtMs",
  "enumerationStartedAtMs",
  "decisionTimeMs",
  "duringEnd",
  "captureRefusal",
] as const;
const DECISION_DOC_KEYS = ["kind", "version", "provenance", "state"] as const;
const STATE_KEYS = [
  "kind",
  "version",
  "decisionTimeMs",
  "observationLedgerStart",
  "sessionLedgerLength",
  "sessionEntries",
  "ledgerRecords",
  "ledgerCounters",
  "ledgerEpoch",
  "collectorEpoch",
  "enumeration",
  "readiness",
] as const;
const OWNER_QUEUE_STATE_KEYS = [
  "outstandingAtDecision",
  "queuedAtDecision",
  "enqueuedAsOfDecision",
  "directStartsAsOfDecision",
  "dequeuedAsOfDecision",
  "lastTransitionSeqAsOfDecision",
  "transitionsTruncatedAtDecision",
  "transitionPrefixAsOfDecision",
] as const;

function queueStateShape(q: unknown): boolean {
  return (
    exactKeys(q, OWNER_QUEUE_STATE_KEYS) &&
    OWNER_QUEUE_STATE_KEYS.slice(0, 6).every((k) => {
      const value = q[k];
      return isInt(value) && value >= 0;
    }) &&
    typeof q.transitionsTruncatedAtDecision === "boolean" &&
    Array.isArray(q.transitionPrefixAsOfDecision)
  );
}
const VERIFIED_KEYS = [
  "kind",
  "version",
  "roles",
  "linkage",
  "decisionTimeMs",
  "notEvaluated",
  "reconciliation",
  "paperFlow",
  "decisionStateChecks",
  "refusals",
  "paperFlowEligibleAsOfDecision",
  "counts",
] as const;
const OUTCOMES: readonly string[] = [
  "CANCELLED_BEFORE_DECISION",
  "ACQUISITION_NOT_REPRODUCED",
  "BOOTSTRAP_NOT_ANCHORED",
  "OBSERVATION_ENDED_BEFORE_DECISION",
  "ENUMERATION_NOT_USABLE",
  "DECISION_NOT_CAPTURED",
  "EVIDENCE_NOT_SEALED",
  "EVIDENCE_NOT_VERIFIED",
  "DECIDED_REFUSED",
  "DECIDED_PAPER_FLOW_ELIGIBLE",
];
const REASONS: readonly string[] = [
  "NOT_REACHED",
  "OPERATION_NOT_STARTED",
  "NOT_PRODUCED",
  "SEAL_FAILED",
];

/** Exactly these own keys, no others (order is not significant). */
const exactKeys = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  isRec(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
/** Canonical JSON (sorted keys) for structural equality of plain documents. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    isRec(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);
const intOrNull = (v: unknown): boolean => v === null || isInt(v);

function countsValid(c: unknown): boolean {
  if (c === null) return true;
  return (
    exactKeys(c, ["buys", "sells", "flowRatio", "unit"]) &&
    isInt(c.buys) &&
    c.buys >= 0 &&
    isInt(c.sells) &&
    c.sells >= 0 &&
    typeof c.flowRatio === "number" &&
    Number.isFinite(c.flowRatio) &&
    c.unit === "SWAP_EVENTS"
  );
}

function securityRoleValid(r: unknown): boolean {
  if (!isRec(r) || r.role !== "SECURITY") return false;
  if (r.status === "PRESENT") {
    return (
      exactKeys(r, [
        "role",
        "status",
        "relativeDir",
        "manifestSha256",
        "bundleId",
        "profileLabel",
        "profileSha256",
        "sessionLanesSha256",
      ]) &&
      typeof r.relativeDir === "string" &&
      r.relativeDir.split("/").every((x) => /^[a-zA-Z0-9_-]+$/.test(x)) &&
      typeof r.bundleId === "string" &&
      typeof r.profileLabel === "string" &&
      [r.manifestSha256, r.profileSha256, r.sessionLanesSha256].every(
        (x) => typeof x === "string" && SHA256.test(x),
      )
    );
  }
  return (
    exactKeys(r, ["role", "status", "reason"]) &&
    r.status === "ABSENT" &&
    typeof r.reason === "string" &&
    SECURITY_ABSENCE.test(r.reason)
  );
}

function retrievalRoleValid(r: unknown): boolean {
  if (!isRec(r) || r.role !== "RETRIEVAL") return false;
  if (r.status === "PRESENT") {
    return (
      exactKeys(r, [
        "role",
        "status",
        "relativeDir",
        "manifestSha256",
        "bundleId",
        "schedulerRecordSha256",
      ]) &&
      typeof r.relativeDir === "string" &&
      r.relativeDir.split("/").every((x) => /^[a-zA-Z0-9_-]+$/.test(x)) &&
      typeof r.bundleId === "string" &&
      [r.manifestSha256, r.schedulerRecordSha256].every(
        (x) => typeof x === "string" && SHA256.test(x),
      )
    );
  }
  return (
    exactKeys(r, ["role", "status", "reason"]) &&
    r.status === "ABSENT" &&
    typeof r.reason === "string" &&
    RETRIEVAL_ABSENCE.test(r.reason)
  );
}

function profileBindingValid(p: unknown): boolean {
  return (
    exactKeys(p, ["label", "profileSha256", "schedulerRecordSha256"]) &&
    typeof p.label === "string" &&
    typeof p.profileSha256 === "string" &&
    SHA256.test(p.profileSha256) &&
    (p.schedulerRecordSha256 === null ||
      (typeof p.schedulerRecordSha256 === "string" && SHA256.test(p.schedulerRecordSha256)))
  );
}

/** V5: a version 3 decision state's history counters (records only), or null. */
function historyCountersShape(h: unknown): boolean {
  if (h === null) return true;
  return (
    exactKeys(h, [
      "H",
      "dispatched",
      "complete",
      "inFlight",
      "skipped",
      "yielded",
      "refusedByReason",
    ]) &&
    ["H", "dispatched", "complete", "inFlight", "skipped", "yielded"].every((k) => isInt(h[k])) &&
    isRec(h.refusedByReason)
  );
}

function sourceRoleValid(r: unknown): boolean {
  if (!isRec(r) || !CPMM_ACTIVE_WINDOW_ROLES.includes(r.role as never)) return false;
  if (r.status === "PRESENT") {
    return (
      exactKeys(r, ["role", "status", "relativeDir", "manifestSha256"]) &&
      typeof r.relativeDir === "string" &&
      typeof r.manifestSha256 === "string" &&
      SHA256.test(r.manifestSha256)
    );
  }
  return (
    exactKeys(r, ["role", "status", "reason"]) &&
    r.status === "ABSENT" &&
    REASONS.includes(r.reason as string)
  );
}

/**
 * The schemas of the four documents and the claims they must share (review of 2414c8f). Pure;
 * never throws. `schema` codes mean a document is not a valid result document; `claims` codes
 * mean valid documents disagree with each other. Recomputation is checked separately.
 */
export function checkCpmmActiveWindowDocuments(docs: {
  readonly manifest: unknown;
  readonly lifecycle: unknown;
  readonly decisionState: unknown;
  readonly verified: unknown;
}): { readonly schema: readonly string[]; readonly claims: readonly string[] } {
  const schema = new Set<string>();
  const claims = new Set<string>();
  try {
    const m = docs.manifest;
    const bad = (file: string, field: string) => schema.add(`SCHEMA_INVALID:${file}:${field}`);
    // The manifest.
    // T3: version 4 (V4 profile) has exactly the version 3 keys.
    // V5: version 5 has the version 4 keys plus the profile binding and the retrieval role.
    const v5 = own(m, "version") === 5;
    const v3 = own(m, "version") === 3 || own(m, "version") === 4 || v5;
    const scoped = own(m, "version") === 2 || v3;
    if (
      !exactKeys(
        m,
        v5
          ? [...MANIFEST_KEYS, "windowSemantics", "security", "profile", "retrieval"]
          : v3
            ? [...MANIFEST_KEYS, "windowSemantics", "security"]
            : scoped
              ? [...MANIFEST_KEYS, "windowSemantics"]
              : MANIFEST_KEYS,
      )
    )
      bad("MANIFEST", "keys");
    if (v3 && !securityRoleValid(own(m, "security"))) bad("MANIFEST", "security");
    if (v5 && !retrievalRoleValid(own(m, "retrieval"))) bad("MANIFEST", "retrieval");
    if (v5 && !profileBindingValid(own(m, "profile"))) bad("MANIFEST", "profile");
    if (
      own(m, "kind") !== "CPMM_ACTIVE_WINDOW_RESULT" ||
      (scoped ? own(m, "windowSemantics") !== CPMM_WINDOW_SCOPED_FAILURES : own(m, "version") !== 1)
    )
      bad("MANIFEST", "kind");
    const runId = own(m, "runId");
    if (typeof runId !== "string" || !RUN_ID.test(runId)) bad("MANIFEST", "runId");
    if (!OUTCOMES.includes(own(m, "outcome") as string)) bad("MANIFEST", "outcome");
    const ff = own(m, "firstFailure");
    if (
      !(
        ff === null ||
        (exactKeys(ff, ["phase", "code"]) &&
          typeof ff.phase === "string" &&
          typeof ff.code === "string")
      )
    ) {
      bad("MANIFEST", "firstFailure");
    }
    if (typeof own(m, "paperOnlyFlowEligible") !== "boolean")
      bad("MANIFEST", "paperOnlyFlowEligible");
    if (!countsValid(own(m, "counts"))) bad("MANIFEST", "counts");
    const sources = own(m, "sources");
    if (!Array.isArray(sources) || sources.length !== 4 || !sources.every(sourceRoleValid))
      bad("MANIFEST", "sources");
    const linked = own(m, "linkedHistoryRoles");
    if (!Array.isArray(linked) || !linked.every((x) => x === "BOOTSTRAP" || x === "ENUMERATION")) {
      bad("MANIFEST", "linkedHistoryRoles");
    }
    const versions = own(m, "componentVersions");
    if (!isRec(versions) || !Object.values(versions).every((x) => typeof x === "string")) {
      bad("MANIFEST", "componentVersions");
    }
    const nc = own(m, "nonCertifications");
    const ncKeys = Object.keys(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS);
    if (!exactKeys(nc, ncKeys) || !ncKeys.every((k) => nc[k] === false))
      bad("MANIFEST", "nonCertifications");

    // The runtime lifecycle.
    const l = docs.lifecycle;
    if (
      !exactKeys(
        l,
        v5
          ? [...LIFECYCLE_DOC_KEYS, "security", "history"]
          : v3
            ? [...LIFECYCLE_DOC_KEYS, "security"]
            : LIFECYCLE_DOC_KEYS,
      )
    )
      bad("LIFECYCLE", "keys");
    if (v3 && !isRec(own(l, "security"))) bad("LIFECYCLE", "security");
    if (v5 && !isRec(own(l, "history"))) bad("LIFECYCLE", "history");
    if (
      own(l, "kind") !== "CPMM_ACTIVE_WINDOW_RUNTIME_LIFECYCLE" ||
      own(l, "version") !== 1 ||
      own(l, "provenance") !== "RUNTIME_OBSERVATION"
    ) {
      bad("LIFECYCLE", "kind");
    }
    const run = own(l, "run");
    if (!isRec(run) || (run.status !== "SUCCEEDED" && run.status !== "FAILED"))
      bad("LIFECYCLE", "run");
    const phases = own(l, "phases");
    if (!exactKeys(phases, PHASE_KEYS) || !intOrNull(phases.decisionTimeMs))
      bad("LIFECYCLE", "phases");
    for (const k of ["profile", "operations", "attemptsByPurpose"])
      if (!isRec(own(l, k))) bad("LIFECYCLE", k);

    // The runtime decision state.
    const d = docs.decisionState;
    if (!exactKeys(d, DECISION_DOC_KEYS)) bad("DECISION_STATE", "keys");
    if (own(d, "kind") !== "CPMM_ACTIVE_WINDOW_RUNTIME_DECISION_STATE" || own(d, "version") !== 1) {
      bad("DECISION_STATE", "kind");
    }
    if (own(d, "provenance") !== "RUNTIME_OBSERVATION") bad("DECISION_STATE", "provenance");
    const state = own(d, "state");
    if (
      state !== null &&
      !(
        (v5
          ? own(state, "version") === 3 &&
            exactKeys(state, [...STATE_KEYS, "ownerQueue", "history"]) &&
            queueStateShape(state.ownerQueue) &&
            historyCountersShape(state.history)
          : own(state, "version") === 1
            ? exactKeys(state, STATE_KEYS)
            : own(state, "version") === 2 &&
              exactKeys(state, [...STATE_KEYS, "ownerQueue"]) &&
              queueStateShape(state.ownerQueue)) &&
        own(state, "kind") === "CPMM_ACTIVE_WINDOW_DECISION_STATE" &&
        isInt(own(state, "decisionTimeMs")) &&
        (own(state, "decisionTimeMs") as number) > 0
      )
    ) {
      bad("DECISION_STATE", "state");
    }

    // The section verified after capture.
    const v = docs.verified;
    if (!exactKeys(v, VERIFIED_KEYS)) bad("VERIFIED", "keys");
    if (own(v, "kind") !== "CPMM_ACTIVE_WINDOW_VERIFIED_AFTER_CAPTURE" || own(v, "version") !== 1) {
      bad("VERIFIED", "kind");
    }
    if (typeof own(v, "paperFlowEligibleAsOfDecision") !== "boolean")
      bad("VERIFIED", "paperFlowEligibleAsOfDecision");
    if (!countsValid(own(v, "counts"))) bad("VERIFIED", "counts");
    if (!intOrNull(own(v, "decisionTimeMs"))) bad("VERIFIED", "decisionTimeMs");
    if (schema.size > 0) return { schema: [...schema].sort(), claims: [] };

    // Cross-document claims.
    const claim = (what: string) => claims.add(`CLAIM_MISMATCH:${what}`);
    const D = state === null ? null : (state as Record<string, unknown>).decisionTimeMs;
    if (get(l, "phases", "decisionTimeMs") !== D || own(v, "decisionTimeMs") !== D)
      claim("DECISION_TIME");
    if (own(l, "runId") !== runId) claim("RUN_ID");
    if (v3 && !same(get(l, "security", "role"), own(m, "security"))) claim("SECURITY_ROLE");
    if (v5 && !same(get(l, "history", "role"), own(m, "retrieval"))) claim("RETRIEVAL_ROLE");
    if (own(l, "outcome") !== own(m, "outcome")) claim("OUTCOME");
    if (!same(own(l, "firstFailure"), ff)) claim("FIRST_FAILURE");
    if (!same(own(l, "sources"), sources)) claim("SOURCES");
    if (
      !same(own(l, "linkedHistoryRoles"), linked) ||
      !same(get(v, "linkage", "linkedHistoryRoles"), linked)
    ) {
      claim("LINKED_HISTORY_ROLES");
    }
    const eligible = own(m, "outcome") === "DECIDED_PAPER_FLOW_ELIGIBLE";
    if (own(m, "paperOnlyFlowEligible") !== eligible) claim("ELIGIBILITY");
    const vEligible = own(v, "paperFlowEligibleAsOfDecision") === true;
    if (eligible) {
      if (!vEligible || own(m, "counts") === null || !same(own(m, "counts"), own(v, "counts")))
        claim("COUNTS");
    } else if (own(m, "counts") !== null) claim("COUNTS");
    if (!vEligible && own(v, "counts") !== null) claim("COUNTS");
    if (vEligible && own(v, "counts") === null) claim("COUNTS");
  } catch {
    schema.add("SCHEMA_INVALID:UNREADABLE");
  }
  return { schema: [...schema].sort(), claims: [...claims].sort() };
}

// ---------------------------------------------------------------------------------------------
// Role classifications (contract §7.4, revision 2)
// ---------------------------------------------------------------------------------------------

export type CpmmActiveWindowIntegrity = "VERIFIED" | "FAILED" | "NOT_EVALUATED";
export type CpmmActiveWindowReplay =
  | "REPRODUCED"
  | "LIMITED"
  | "UNAVAILABLE"
  | "MISMATCH"
  | "NOT_EVALUATED";
export type CpmmActiveWindowRecordedClass = "RECORDED_ONLY" | "REPLAYABLE" | "RUNTIME_ONLY";

export interface CpmmActiveWindowRoleCheck {
  readonly role: CpmmActiveWindowRole;
  readonly integrity: CpmmActiveWindowIntegrity;
  readonly replay: CpmmActiveWindowReplay;
  readonly recorded: {
    readonly outcome: unknown;
    readonly code: unknown;
    readonly class: CpmmActiveWindowRecordedClass;
  };
  /** Fixed codes: why integrity or replay is not VERIFIED / REPRODUCED. */
  readonly findings: readonly string[];
}

/** Lifecycle failures that no verifier re-derives (deadline, cancellation, clock, session stop). */
const RECORDED_ONLY_FAILURE =
  /(CANCELLED|DEADLINE|CLOCK|SESSION_STOPPED|SESSION_REFUSED|TIMEOUT|ABANDONED)/;

interface RoleVerification {
  readonly check: CpmmActiveWindowRoleCheck;
  /** Source codes (§7.5) that depend on what was supplied. */
  readonly sourceCodes: readonly string[];
  readonly linkage: readonly { role: string; status: string }[] | null;
  readonly queueEvidence?: boolean;
  /** Observation only: the verifier's session-ledger projection from the same read. */
  readonly sessionLedger?: CpmmObservationSessionLedger | null;
}

function absentCheck(role: CpmmActiveWindowRole, findings: string[] = []): RoleVerification {
  return {
    check: {
      role,
      integrity: "NOT_EVALUATED",
      replay: "NOT_EVALUATED",
      recorded: { outcome: null, code: null, class: "RUNTIME_ONLY" },
      findings,
    },
    sourceCodes: [],
    linkage: null,
  };
}

function sourceState(
  role: CpmmActiveWindowRole,
  dir: string | undefined,
  expectedSha: string,
  actualSha: unknown,
): string | null {
  if (dir === undefined || !existsSync(dir)) return `SOURCE_MISSING:${role}`;
  if (actualSha === null || actualSha === undefined) return `SOURCE_MISSING:${role}`;
  if (actualSha !== expectedSha) return `SOURCE_BINDING_MISMATCH:${role}`;
  return null;
}

function verifyAcquisitionRole(entry: PresentRole, dir: string | undefined): RoleVerification {
  if (dir === undefined)
    return { ...absentCheck("ACQUISITION"), sourceCodes: ["SOURCE_MISSING:ACQUISITION"] };
  const v = verifyCpmmPoolAcquisitionEvidence(dir);
  const findings: string[] = [];
  const src = sourceState("ACQUISITION", dir, entry.manifestSha256, v.manifestSha256);
  const integrity: CpmmActiveWindowIntegrity =
    v.integrity === "VERIFIED" && src === null ? "VERIFIED" : "FAILED";
  if (v.integrity !== "VERIFIED") findings.push(`INTEGRITY:${v.integrityCode ?? "FAILED"}`);
  const recordedCode = v.recorded?.code ?? null;
  const derived = v.derivedCode;
  let replay: CpmmActiveWindowReplay;
  if (integrity !== "VERIFIED") replay = "NOT_EVALUATED";
  else if (v.computed === "MISMATCH") replay = "MISMATCH";
  else if (v.computed === "ACQUIRED_REPRODUCED") replay = "REPRODUCED";
  else if (v.computed === "ACQUIRED_LIMITED" || v.computed === "ACQUIRED_CONTEXT_REFUSED")
    replay = "LIMITED";
  else if (v.computed === "NOT_EVALUATED") replay = "NOT_EVALUATED";
  else replay = derived !== undefined && derived === recordedCode ? "REPRODUCED" : "UNAVAILABLE";
  if (replay !== "REPRODUCED") findings.push(`REPLAY:${v.computed}`);
  const replayable = v.recorded?.outcome === "ACQUIRED" || derived !== undefined;
  return {
    check: {
      role: "ACQUISITION",
      integrity,
      replay,
      recorded: {
        outcome: v.recorded?.outcome ?? null,
        code: recordedCode,
        class: replayable ? "REPLAYABLE" : "RECORDED_ONLY",
      },
      findings,
    },
    sourceCodes:
      src === null
        ? v.integrity === "VERIFIED"
          ? []
          : ["SOURCE_INTEGRITY_FAILED:ACQUISITION"]
        : [src],
    linkage: null,
  };
}

function verifyHistoryRole(
  role: CpmmActiveWindowHistoryRole,
  entry: PresentRole,
  dir: string | undefined,
  deps: { acquisitionDir: string | undefined; bootstrapDir?: string | undefined },
): RoleVerification {
  if (dir === undefined) return { ...absentCheck(role), sourceCodes: [`SOURCE_MISSING:${role}`] };
  if (
    deps.acquisitionDir === undefined ||
    (role === "ENUMERATION" && deps.bootstrapDir === undefined)
  ) {
    return absentCheck(role, [
      `DEPENDENCY_ABSENT:${deps.acquisitionDir === undefined ? "ACQUISITION" : "BOOTSTRAP"}`,
    ]);
  }
  const v = verifyCpmmHistoryEvidence(dir, {
    acquisitionDir: deps.acquisitionDir,
    ...(role === "ENUMERATION" ? { bootstrapDir: deps.bootstrapDir! } : {}),
  });
  const findings: string[] = [];
  const src = sourceState(role, dir, entry.manifestSha256, v.manifestSha256);
  const depOk =
    v.dependencies !== null &&
    v.dependencies.acquisition.status === "BOUND" &&
    (role === "BOOTSTRAP" || v.dependencies.bootstrap.status === "BOUND");
  const opOk = v.operation === role;
  const integrity: CpmmActiveWindowIntegrity =
    v.integrity.ok && depOk && opOk && src === null ? "VERIFIED" : "FAILED";
  if (!v.integrity.ok) findings.push("INTEGRITY_FAILED");
  if (!depOk) findings.push("DEPENDENCY_NOT_BOUND");
  if (!opOk) findings.push("OPERATION_MISMATCH");
  const status = v.reanalysis.status;
  const replay: CpmmActiveWindowReplay =
    integrity !== "VERIFIED"
      ? "NOT_EVALUATED"
      : status === "REPRODUCED"
        ? "REPRODUCED"
        : status === "MISMATCH"
          ? "MISMATCH"
          : status === "NO_RECORDED_ANALYSIS"
            ? "UNAVAILABLE"
            : status === "NOT_EVALUATED"
              ? "NOT_EVALUATED"
              : "LIMITED";
  if (replay !== "REPRODUCED") findings.push(`REPLAY:${status}`);
  const failures = arr(v.sealedClaims?.failures).filter((f): f is string => typeof f === "string");
  const recordedOnly = failures.some((f) => RECORDED_ONLY_FAILURE.test(f));
  return {
    check: {
      role,
      integrity,
      replay,
      recorded: {
        outcome: plain(v.sealedClaims?.outcome ?? null),
        code: failures.length === 0 ? null : failures[0],
        class: recordedOnly ? "RECORDED_ONLY" : "REPLAYABLE",
      },
      findings,
    },
    sourceCodes: src === null ? (v.integrity.ok ? [] : [`SOURCE_INTEGRITY_FAILED:${role}`]) : [src],
    linkage: null,
  };
}

function verifyObservationRole(
  entry: PresentRole,
  dir: string | undefined,
  acquisitionDir: string | undefined,
  historyDirs: { bootstrap?: string; enumeration?: string } | null,
  linked: readonly CpmmActiveWindowHistoryRole[],
  analysisSecrets: readonly string[],
  windowSemantics: CpmmWindowSemantics | undefined,
): RoleVerification {
  if (dir === undefined) {
    return { ...absentCheck("OBSERVATION"), sourceCodes: ["SOURCE_MISSING:OBSERVATION"] };
  }
  if (acquisitionDir === undefined || historyDirs === null) {
    const missing = absentCheck("OBSERVATION", ["DEPENDENCY_ABSENT"]);
    const header = boundObservationManifest(dir, entry.manifestSha256);
    if (header !== null && own(header, "windowSemantics") !== windowSemantics)
      return { ...missing, sourceCodes: ["SOURCE_WINDOW_SEMANTICS_MISMATCH"] };
    return missing;
  }
  const v = verifyCpmmObservationEvidence(dir, {
    acquisitionDir,
    ...(linked.length === 0 ? {} : { historyDirs }),
    ...(analysisSecrets.length === 0 ? {} : { analysisSecrets: [...analysisSecrets] }),
    exposeSessionLedger: true,
  });
  const findings: string[] = [];
  const src = sourceState("OBSERVATION", dir, entry.manifestSha256, v.manifestSha256);
  const bindingOk = v.acquisitionBinding?.status === "REPRODUCED";
  const linkage = v.historyLinkage?.roles.map((r) => ({ role: r.role, status: r.status })) ?? [];
  const linkedActual = linkage.map((l) => l.role).sort();
  const linkageMatches =
    JSON.stringify(linkedActual) === JSON.stringify([...linked].sort()) &&
    linkage.every((l) => l.status === "LINKED" || l.status === "NO_OVERLAP");
  const integrity: CpmmActiveWindowIntegrity =
    v.integrity.ok && bindingOk && src === null ? "VERIFIED" : "FAILED";
  if (!v.integrity.ok) findings.push("INTEGRITY_FAILED");
  if (!bindingOk) findings.push(`ACQUISITION_BINDING:${v.acquisitionBinding?.status ?? "MISSING"}`);
  const r = v.rederivation;
  const analysis = r.components?.transactionAnalysis.analysis;
  const worst = r.implementedComponents;
  const replay: CpmmActiveWindowReplay =
    integrity !== "VERIFIED"
      ? "NOT_EVALUATED"
      : worst === "MISMATCH"
        ? "MISMATCH"
        : analysis !== "AVAILABLE"
          ? "UNAVAILABLE"
          : worst === "REPRODUCED"
            ? "REPRODUCED"
            : "LIMITED";
  if (replay !== "REPRODUCED")
    findings.push(`REPLAY:${worst ?? "NOT_ATTEMPTED"}:${analysis ?? "NONE"}`);
  const outcome = plain(v.sealedClaims?.runOutcome ?? null);
  const completed =
    get(outcome, "terminal", "cause") === "OBSERVATION_COMPLETED" &&
    get(outcome, "connectionRunClean") === true;
  const sourceCodes: string[] = [];
  if (src !== null) sourceCodes.push(src);
  else if (!v.integrity.ok) sourceCodes.push("SOURCE_INTEGRITY_FAILED:OBSERVATION");
  if (!linkageMatches) sourceCodes.push("SOURCE_LINKAGE_MISMATCH");
  if (v.windowSemantics !== windowSemantics) sourceCodes.push("SOURCE_WINDOW_SEMANTICS_MISMATCH");
  return {
    check: {
      role: "OBSERVATION",
      integrity,
      replay,
      recorded: {
        outcome,
        code: get(outcome, "terminal", "code") ?? null,
        class: completed ? "REPLAYABLE" : "RECORDED_ONLY",
      },
      findings,
    },
    sourceCodes,
    linkage,
    queueEvidence: r.components?.ownerQueue !== undefined,
    sessionLedger: v.sessionLedger ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Decision-state consistency (contract §4.4)
// ---------------------------------------------------------------------------------------------

export interface CpmmDecisionStateChecks {
  readonly status: "CONSISTENT" | "INCONSISTENT";
  /** Evidence contradictions or insufficient proof, sorted. */
  readonly failures: readonly string[];
  /** Information only: the interval the sealed evidence constrains the decision time to. */
  readonly consistentDecisionInterval: {
    readonly lowerMs: number;
    readonly upperMs: number | null;
  };
  /** V2 only, when the recorded cut establishes a reason not to grant eligibility. */
  readonly eligibilityBlockers?: readonly string[];
}

const DISPATCH_FIELDS = [
  "seq",
  "lane",
  "owner",
  "purpose",
  "requestedIdentity",
  "jsonRpcId",
  "dispatchedAtMs",
] as const;
const COMPLETION_FIELDS = ["completedAtMs", "httpStatus", "bodyComplete", "error"] as const;

/** Stage 5 verifies the complete FIFO history; here we verify the claimed cut through it. */
function checkDecisionQueue(
  state: unknown,
  obs: unknown,
  D: number,
  fail: Set<string>,
  block: Set<string>,
  lower: (t: unknown) => void,
  upper: (t: unknown) => void,
): ReadonlySet<unknown> {
  const laterStarts = new Set<unknown>();
  const q = own(state, "ownerQueue");
  const sealed = own(obs, "ownerQueue");
  const proof = get(obs, "verification", "rederivation", "components", "ownerQueue");
  if (own(state, "version") !== 2 && own(state, "version") !== 3) {
    if (proof !== undefined || sealed !== undefined)
      fail.add("DECISION_STATE_INCONSISTENT:QUEUE_STATE_VERSION");
    return laterStarts;
  }
  if (!queueStateShape(q)) {
    fail.add("DECISION_STATE_INCONSISTENT:QUEUE_FRONTIER");
    return laterStarts;
  }
  const prefix = arr(own(q, "transitionPrefixAsOfDecision"));
  const last = own(q, "lastTransitionSeqAsOfDecision") as number;
  const transitions = own(sealed, "transitions");
  if (
    own(q, "transitionsTruncatedAtDecision") !== false ||
    (isRec(sealed) && (sealed.transitionsComplete !== true || sealed.frontierComplete !== true))
  )
    fail.add("DECISION_STATE_INCONSISTENT:QUEUE_TRANSITION_TRUNCATED");
  const proofAvailable =
    get(obs, "verification", "integrity", "ok") === true &&
    own(proof, "status") === "STRUCTURALLY_CONSISTENT" &&
    own(proof, "queueProofAvailable") === true &&
    own(proof, "frontierComplete") === true;
  if (!proofAvailable || !Array.isArray(transitions))
    fail.add("DECISION_STATE_INCONSISTENT:QUEUE_PROOF_UNAVAILABLE");
  if (
    prefix.length !== last ||
    prefix.some((t, i) => own(t, "seq") !== i + 1) ||
    (Array.isArray(transitions) &&
      (last > transitions.length || !same(prefix, transitions.slice(0, last))))
  )
    fail.add("DECISION_STATE_INCONSISTENT:QUEUE_FRONTIER");

  const queued = new Set<unknown>();
  const active = new Set<unknown>();
  const started = new Set<unknown>();
  let enqueued = 0,
    directStarts = 0,
    dequeued = 0;
  for (const t of prefix) {
    const at = own(t, "atMs");
    if (!isInt(at) || at > D) fail.add("DECISION_STATE_INCONSISTENT:QUEUE_TRANSITION_TIME");
    lower(at);
    const id = own(t, "notificationSequence");
    switch (own(t, "kind")) {
      case "ENQUEUED":
        queued.add(id);
        enqueued++;
        break;
      case "DEQUEUED_ACCOUNT_START":
        queued.delete(id);
        active.add(id);
        started.add(own(t, "signature"));
        dequeued++;
        break;
      case "DIRECT_ACCOUNT_START":
        active.add(id);
        started.add(own(t, "signature"));
        directStarts++;
        break;
      case "ACCOUNT_SETTLED":
      case "ACCOUNT_THREW":
      case "ACCOUNT_REJECTED":
        active.delete(id);
        break;
      case "ABANDONED":
        queued.delete(id);
        break;
    }
  }
  if (
    active.size !== own(q, "outstandingAtDecision") ||
    queued.size !== own(q, "queuedAtDecision") ||
    enqueued !== own(q, "enqueuedAsOfDecision") ||
    directStarts !== own(q, "directStartsAsOfDecision") ||
    dequeued !== own(q, "dequeuedAsOfDecision")
  )
    fail.add("DECISION_STATE_INCONSISTENT:QUEUE_FRONTIER");

  if (Array.isArray(transitions)) {
    for (const t of transitions.slice(last)) {
      const at = own(t, "atMs");
      if (!isInt(at) || at < D) fail.add("DECISION_STATE_INCONSISTENT:QUEUE_TRANSITION_TIME");
      upper(at);
      const kind = own(t, "kind");
      const id = own(t, "notificationSequence");
      if (kind === "ACCOUNT_SETTLED" && (active.has(id) || queued.has(id)))
        block.add("COMPLETED_AFTER_DECISION");
      if (
        proofAvailable &&
        (kind === "DIRECT_ACCOUNT_START" || kind === "DEQUEUED_ACCOUNT_START")
      ) {
        const sig = own(t, "signature");
        if (!started.has(sig)) laterStarts.add(sig);
      }
    }
  }
  const pending =
    active.size > 0 ||
    queued.size > 0 ||
    own(q, "outstandingAtDecision") !== 0 ||
    own(q, "queuedAtDecision") !== 0 ||
    arr(own(state, "ledgerRecords")).some((r) => own(r, "disposition") === "PENDING");
  if (pending) block.add("OWNER_NOT_QUIESCENT");
  const readiness = get(state, "readiness", "kind");
  if (
    (readiness !== "READY" && readiness !== "FRESHNESS_DEADLINE") ||
    (pending && readiness === "READY")
  )
    fail.add("DECISION_STATE_INCONSISTENT:QUEUE_READINESS");
  return laterStarts;
}

/**
 * §4.4 over a plain decision state and the digest-bound loaded evidence. Pure; never throws.
 * `matched` is slice 3's matched list at the state's decision time; `window` its window.
 */
export function checkCpmmActiveWindowDecisionState(
  state: unknown,
  loaded: unknown,
  matched: readonly string[],
): CpmmDecisionStateChecks {
  const fail = new Set<string>();
  const block = new Set<string>();
  let lowerMs = 0;
  let upperMs: number | null = null;
  const lower = (t: unknown) => {
    if (isInt(t)) lowerMs = Math.max(lowerMs, t);
  };
  const upper = (t: unknown) => {
    if (isInt(t)) upperMs = upperMs === null ? t : Math.min(upperMs, t);
  };
  try {
    const D = own(state, "decisionTimeMs");
    if (!isInt(D) || D <= 0) {
      return {
        status: "INCONSISTENT",
        failures: ["DECISION_STATE_INCONSISTENT:DECISION_TIME"],
        consistentDecisionInterval: { lowerMs: 0, upperMs: null },
      };
    }
    const obs = own(loaded, "observation");
    const epoch = own(obs, "epoch");
    const laterStarts = checkDecisionQueue(state, obs, D, fail, block, lower, upper);
    // 2-4. The session window.
    const sealed = arr(own(obs, "sessionWindow")).filter(isRec);
    const W0 = own(state, "observationLedgerStart");
    const L = own(state, "sessionLedgerLength");
    const entries = arr(own(state, "sessionEntries")).filter(isRec);
    const sealedStart = sealed.length === 0 ? null : (own(sealed[0], "seq") as number) - 1;
    const sealedEnd = sealedStart === null ? null : sealedStart + sealed.length;
    if (
      !isInt(W0) ||
      !isInt(L) ||
      (sealedStart !== null && W0 !== sealedStart) ||
      L < W0 ||
      (sealedEnd !== null && L > sealedEnd) ||
      (sealedEnd === null && L !== W0) ||
      entries.length !== L - W0 ||
      entries.some((e, i) => own(e, "seq") !== W0 + 1 + i) ||
      sealed.some((e, i) => own(e, "seq") !== (sealedStart ?? 0) + 1 + i)
    ) {
      fail.add("DECISION_STATE_INCONSISTENT:SESSION_PREFIX");
    }
    const bySeq = new Map<number, Record<string, unknown>>();
    for (const e of sealed) if (isInt(own(e, "seq"))) bySeq.set(own(e, "seq") as number, e);
    for (const e of entries) {
      const s = bySeq.get(own(e, "seq") as number);
      if (s === undefined || DISPATCH_FIELDS.some((k) => own(e, k) !== own(s, k))) {
        fail.add("DECISION_STATE_INCONSISTENT:SESSION_PREFIX");
        continue;
      }
      const dispatched = own(e, "dispatchedAtMs");
      if (!isInt(dispatched) || dispatched > D)
        fail.add("DECISION_STATE_INCONSISTENT:SESSION_BRACKET");
      lower(dispatched);
      const done = own(e, "completedAtMs");
      if (done !== null) {
        if (COMPLETION_FIELDS.some((k) => own(e, k) !== own(s, k)) || !isInt(done) || done > D) {
          fail.add("DECISION_STATE_INCONSISTENT:SESSION_COMPLETION");
        }
        lower(done);
      } else {
        const sd = own(s, "completedAtMs");
        if (sd !== null && (!isInt(sd) || sd < D)) {
          fail.add("DECISION_STATE_INCONSISTENT:SESSION_COMPLETION");
        }
        upper(sd);
      }
    }
    if (isInt(L)) {
      for (const s of sealed) {
        const seq = own(s, "seq");
        if (!isInt(seq) || seq <= L) continue;
        const dispatched = own(s, "dispatchedAtMs");
        if (!isInt(dispatched) || dispatched < D) {
          fail.add("DECISION_STATE_INCONSISTENT:SESSION_BRACKET");
        }
        if (seq === L + 1) upper(dispatched);
        const sd = own(s, "completedAtMs");
        if (sd !== null && (!isInt(sd) || sd < D)) {
          fail.add("DECISION_STATE_INCONSISTENT:SESSION_COMPLETION");
        }
      }
    }
    // 5. The ledger frontier.
    const records = arr(get(obs, "ledger", "records")).filter(
      (r) => isRec(r) && own(r, "epoch") === epoch,
    ) as Record<string, unknown>[];
    const snap = arr(own(state, "ledgerRecords")).filter(isRec);
    const sealedBySig = new Map(records.map((r) => [own(r, "signature"), r]));
    const snapSigs = new Set(snap.map((r) => own(r, "signature")));
    for (const r of snap) {
      const s = sealedBySig.get(own(r, "signature"));
      if (
        s === undefined ||
        own(s, "epoch") !== own(r, "epoch") ||
        own(s, "hostReceivedAtMs") !== own(r, "hostReceivedAtMs") ||
        !isInt(own(r, "hostReceivedAtMs")) ||
        (own(r, "hostReceivedAtMs") as number) > D ||
        laterStarts.has(own(r, "signature"))
      ) {
        fail.add("DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER");
      }
      lower(own(r, "hostReceivedAtMs"));
    }
    const window = own(loaded, "window");
    const startMs = own(window, "startMs");
    const endMs = own(window, "endMs");
    for (const s of records) {
      if (snapSigs.has(own(s, "signature"))) continue;
      // Queued notifications retain their original receipt time, not their later handoff time.
      if (laterStarts.has(own(s, "signature"))) continue;
      const t = own(s, "hostReceivedAtMs");
      if (!isInt(t) || t < D) fail.add("DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER");
      else if (t === D) {
        const v = own(s, "verifiedBlockTimeSec");
        const unknown = !isInt(v) || !isInt(own(s, "verifiedSlot"));
        const inWindow =
          isInt(v) && isInt(startMs) && isInt(endMs) && v * 1000 >= startMs && v * 1000 < endMs;
        if (unknown || inWindow) fail.add("RECORD_NOT_IN_DECISION_STATE");
      }
      upper(t);
    }
    // 6. The collector epoch.
    const report = own(obs, "epochReport");
    const c = own(state, "collectorEpoch");
    const closed = own(report, "closedAtMs");
    if (
      own(c, "subscription") !== "ACKNOWLEDGED" ||
      own(c, "state") !== "OPEN" ||
      own(c, "acknowledgedAtMs") !== own(report, "acknowledgedAtMs") ||
      !isInt(own(c, "acknowledgedAtMs")) ||
      (own(c, "acknowledgedAtMs") as number) > D ||
      (closed !== null && (!isInt(closed) || closed < D))
    ) {
      fail.add("DECISION_STATE_INCONSISTENT:COLLECTOR_EPOCH");
    }
    lower(own(c, "acknowledgedAtMs"));
    upper(closed);
    // 7. The enumeration.
    const hist = own(loaded, "history");
    const evidence = own(hist, "evidence");
    const en = own(state, "enumeration");
    const cutoff = own(evidence, "cutoff");
    const decided = own(hist, "decidedAtMs");
    if (
      own(en, "decidedAtMs") !== decided ||
      !isInt(decided) ||
      decided > D ||
      get(en, "cutoff", "slot") !== own(cutoff, "slot") ||
      get(en, "cutoff", "blockTimeSec") !== own(cutoff, "blockTimeSec") ||
      get(en, "cutoff", "retrievedAtMs") !== own(cutoff, "retrievedAtMs") ||
      own(en, "anchorSeq") !== get(evidence, "anchor", "claim", "bootstrapSeq")
    ) {
      fail.add("DECISION_STATE_INCONSISTENT:ENUMERATION");
    }
    lower(decided);
    // 8. Ingestion observed at the decision.
    const snapBySig = new Map(snap.map((r) => [own(r, "signature"), r]));
    for (const sig of matched) {
      const r = snapBySig.get(sig);
      if (own(r, "disposition") !== "INGESTED" || own(r, "ingestionStatus") !== "COMPLETE") {
        fail.add("INGESTION_NOT_OBSERVED_AT_DECISION");
      }
    }
    if (D < lowerMs || (upperMs !== null && D > upperMs)) {
      fail.add("DECISION_OUTSIDE_CONSISTENT_INTERVAL");
    }
  } catch {
    fail.add("DECISION_STATE_INCONSISTENT:UNREADABLE");
  }
  return {
    status: fail.size === 0 ? "CONSISTENT" : "INCONSISTENT",
    failures: [...fail].sort(),
    consistentDecisionInterval: { lowerMs, upperMs },
    ...(block.size > 0 ? { eligibilityBlockers: [...block].sort() } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Verification after capture (shared by the composition and the verifier)
// ---------------------------------------------------------------------------------------------

type PresentRole = Extract<CpmmActiveWindowSourceRole, { status: "PRESENT" }>;

export interface CpmmActiveWindowVerifiedSection {
  readonly kind: "CPMM_ACTIVE_WINDOW_VERIFIED_AFTER_CAPTURE";
  readonly version: 1;
  readonly roles: readonly CpmmActiveWindowRoleCheck[];
  readonly linkage: {
    readonly linkedHistoryRoles: readonly CpmmActiveWindowHistoryRole[];
    readonly observation: readonly { role: string; status: string }[] | null;
  };
  readonly decisionTimeMs: number | null;
  /** Null with `notEvaluated` set when a source, a link or the decision is missing. */
  readonly notEvaluated: string | null;
  readonly reconciliation: unknown;
  readonly paperFlow: unknown;
  readonly decisionStateChecks: CpmmDecisionStateChecks | null;
  /** Every reason eligibility is blocked, sorted (empty only when eligible). */
  readonly refusals: readonly string[];
  readonly paperFlowEligibleAsOfDecision: boolean;
  readonly counts: unknown;
}

export interface CpmmActiveWindowVerificationInput {
  readonly windowSemantics?: CpmmWindowSemantics;
  readonly roles: readonly CpmmActiveWindowSourceRole[];
  readonly linkedHistoryRoles: readonly CpmmActiveWindowHistoryRole[];
  /** Absolute directories for the PRESENT roles (absent ones are never read). */
  readonly dirs: Readonly<Partial<Record<CpmmActiveWindowRole, string>>>;
  /** The plain decision state, or null when none was captured. */
  readonly decisionState: unknown;
  readonly analysisSecrets: readonly string[];
}

/**
 * Computes the facts verified after capture: each present role verified with exactly its own
 * dependencies (§7.3), the three classifications (§7.4), and, when all four roles are present
 * and linked and a decision was captured, slice 3 at D, the helper, the policy at D and §4.4.
 * Never throws; `sourceCodes` lists the §7.5 problems with what was supplied.
 */
export function computeCpmmActiveWindowVerification(input: CpmmActiveWindowVerificationInput): {
  readonly section: CpmmActiveWindowVerifiedSection;
  readonly sourceCodes: readonly string[];
  /** Stage 4c §10.1: the observation verifier's projection from its own read (never sealed). */
  readonly observationSessionLedger: CpmmObservationSessionLedger | null;
} {
  let observationSessionLedger: CpmmObservationSessionLedger | null = null;
  const sourceCodes: string[] = [];
  const present = new Map<CpmmActiveWindowRole, PresentRole>();
  for (const r of input.roles) if (r.status === "PRESENT") present.set(r.role, r);
  const dir = (role: CpmmActiveWindowRole): string | undefined =>
    present.has(role) ? input.dirs[role] : undefined;
  const linked = [...input.linkedHistoryRoles];
  const checks: CpmmActiveWindowRoleCheck[] = [];
  let observationLinkage: { role: string; status: string }[] | null = null;
  let queueEvidence = false;
  const acquisitionDir = dir("ACQUISITION");
  const bootstrapDir = dir("BOOTSTRAP");
  const enumerationDir = dir("ENUMERATION");
  for (const role of CPMM_ACTIVE_WINDOW_ROLES) {
    const entry = present.get(role);
    let rv: RoleVerification;
    try {
      if (entry === undefined) rv = absentCheck(role);
      else if (role === "ACQUISITION") rv = verifyAcquisitionRole(entry, acquisitionDir);
      else if (role === "BOOTSTRAP")
        rv = verifyHistoryRole(role, entry, bootstrapDir, { acquisitionDir });
      else if (role === "ENUMERATION")
        rv = verifyHistoryRole(role, entry, enumerationDir, { acquisitionDir, bootstrapDir });
      else {
        const historyDirs: { bootstrap?: string; enumeration?: string } = {};
        let missing = false;
        for (const h of linked) {
          const d = h === "BOOTSTRAP" ? bootstrapDir : enumerationDir;
          if (d === undefined) missing = true;
          else historyDirs[h === "BOOTSTRAP" ? "bootstrap" : "enumeration"] = d;
        }
        rv = verifyObservationRole(
          entry,
          dir("OBSERVATION"),
          acquisitionDir,
          missing ? null : historyDirs,
          linked,
          input.analysisSecrets,
          input.windowSemantics,
        );
        observationLinkage = rv.linkage === null ? null : [...rv.linkage];
        queueEvidence = rv.queueEvidence === true;
        observationSessionLedger = rv.sessionLedger ?? null;
      }
    } catch {
      rv = {
        ...absentCheck(role, ["VERIFIER_THREW"]),
        sourceCodes: [`SOURCE_INTEGRITY_FAILED:${role}`],
      };
    }
    checks.push(rv.check);
    sourceCodes.push(...rv.sourceCodes);
  }

  const refusals = new Set<string>();
  for (const c of checks) {
    if (c.integrity === "FAILED") refusals.add(`ROLE_INTEGRITY_FAILED:${c.role}`);
    if (c.replay === "MISMATCH") refusals.add(`ROLE_REPLAY_MISMATCH:${c.role}`);
    if (!present.has(c.role)) refusals.add(`SOURCE_ABSENT:${c.role}`);
    else if (c.integrity === "VERIFIED" && c.replay !== "REPRODUCED") {
      refusals.add(`ROLE_REPLAY_NOT_REPRODUCED:${c.role}`);
    }
  }
  for (const code of sourceCodes) refusals.add(code);

  const D = own(input.decisionState, "decisionTimeMs");
  let notEvaluated: string | null = null;
  if (present.size !== 4) notEvaluated = "SOURCE_ABSENT";
  else if (linked.length !== 2) notEvaluated = "OBSERVATION_NOT_LINKED";
  else if (input.decisionState === null || input.decisionState === undefined) {
    notEvaluated = "DECISION_NOT_CAPTURED";
  } else if (!isInt(D) || D <= 0) notEvaluated = "DECISION_TIME_INVALID";
  else if (checks.some((c) => c.integrity !== "VERIFIED")) notEvaluated = "SOURCE_NOT_VERIFIED";
  else if (sourceCodes.includes("SOURCE_WINDOW_SEMANTICS_MISMATCH"))
    notEvaluated = "SOURCE_WINDOW_SEMANTICS_MISMATCH";
  else if (input.analysisSecrets.length === 0) notEvaluated = "ANALYSIS_CREDENTIALS_NOT_SUPPLIED";

  let reconciliation: unknown = null;
  let paperFlow: unknown = null;
  let stateChecks: CpmmDecisionStateChecks | null = null;
  let eligible = false;
  let counts: unknown = null;
  const recordDecisionChecks = (checks: CpmmDecisionStateChecks): void => {
    for (const f of checks.failures) refusals.add(f);
    for (const b of checks.eligibilityBlockers ?? []) refusals.add(b);
  };
  const checkQueueWithoutAnalysis =
    notEvaluated === "ANALYSIS_CREDENTIALS_NOT_SUPPLIED" &&
    (queueEvidence ||
      own(input.decisionState, "version") === 2 ||
      own(input.decisionState, "version") === 3);
  if (notEvaluated === null || checkQueueWithoutAnalysis) {
    try {
      const historyDirs = { bootstrap: bootstrapDir!, enumeration: enumerationDir! };
      const loaded = loadCpmmWindowReconciliationEvidence({
        observationDir: dir("OBSERVATION")!,
        acquisitionDir: acquisitionDir!,
        historyDirs,
        analysisSecrets: [...input.analysisSecrets],
      });
      const selectorMismatch =
        loaded.observation.verification?.windowSemantics !== input.windowSemantics;
      const digestMismatch =
        (input.windowSemantics !== undefined ||
          queueEvidence ||
          own(input.decisionState, "version") === 2 ||
          own(input.decisionState, "version") === 3) &&
        loaded.observation.verification?.manifestSha256 !==
          present.get("OBSERVATION")?.manifestSha256;
      if (digestMismatch) {
        sourceCodes.push("SOURCE_DIGEST_MISMATCH:OBSERVATION");
        refusals.add("SOURCE_DIGEST_MISMATCH:OBSERVATION");
      }
      if (selectorMismatch) {
        sourceCodes.push("SOURCE_WINDOW_SEMANTICS_MISMATCH");
        refusals.add("SOURCE_WINDOW_SEMANTICS_MISMATCH");
      }
      if (selectorMismatch || (digestMismatch && input.windowSemantics !== undefined)) {
        notEvaluated = "SOURCE_NOT_VERIFIED";
      } else if (checkQueueWithoutAnalysis) {
        stateChecks = checkCpmmActiveWindowDecisionState(input.decisionState, loaded, []);
        recordDecisionChecks(stateChecks);
      } else {
        const rec = evaluateCpmmWindowReconciliation(loaded, { decisionTimeMs: D as number });
        const events = readCpmmObservationTransactionEvents(dir("OBSERVATION")!, {
          acquisitionDir: acquisitionDir!,
          historyDirs,
          analysisSecrets: [...input.analysisSecrets],
        });
        const flow = evaluateCpmmPaperActiveWindowFlow(loaded, {
          decisionTimeMs: D as number,
          cpmmPaperFlowPolicy: { enabled: true, executionContext: "PAPER_SIMULATION" },
          transactionEvents: events,
        });
        reconciliation = plain(rec);
        paperFlow = plain(flow);
        const matched = arr(get(rec, "comparison", "matched")).filter(
          (s): s is string => typeof s === "string",
        );
        stateChecks = checkCpmmActiveWindowDecisionState(input.decisionState, loaded, matched);
        for (const r of flow.refusals) refusals.add(r);
        recordDecisionChecks(stateChecks);
        if (flow.status !== "PAPER_FLOW_ELIGIBLE") refusals.add("PAPER_FLOW_REFUSED");
        eligible = refusals.size === 0 && flow.markers.paperOnlyFlowEligible === true;
        counts = eligible ? plain(flow.counts) : null;
      }
    } catch {
      notEvaluated = "EVALUATION_THREW";
    }
  }
  if (notEvaluated !== null) refusals.add(`NOT_EVALUATED:${notEvaluated}`);
  const section: CpmmActiveWindowVerifiedSection = {
    kind: "CPMM_ACTIVE_WINDOW_VERIFIED_AFTER_CAPTURE",
    version: 1,
    roles: checks,
    linkage: { linkedHistoryRoles: linked, observation: observationLinkage },
    decisionTimeMs: isInt(D) ? D : null,
    notEvaluated,
    reconciliation,
    paperFlow,
    decisionStateChecks: stateChecks,
    refusals: [...refusals].sort(),
    paperFlowEligibleAsOfDecision: eligible && refusals.size === 0,
    counts,
  };
  return {
    section: plain(section) as CpmmActiveWindowVerifiedSection,
    sourceCodes: [...new Set(sourceCodes)].sort(),
    observationSessionLedger,
  };
}

/** Whether a verified section contradicts its evidence (§7.4: only integrity or replay mismatch). */
export function cpmmActiveWindowContradicts(section: CpmmActiveWindowVerifiedSection): boolean {
  return section.roles.some((r) => r.integrity === "FAILED" || r.replay === "MISMATCH");
}

/**
 * The decided outcome the verified section supports: eligible only with a successful run, both
 * links and an eligible section; otherwise refused. Pure.
 */
export function cpmmActiveWindowDecidedOutcome(
  section: CpmmActiveWindowVerifiedSection,
  runSucceeded: boolean,
): "DECIDED_REFUSED" | "DECIDED_PAPER_FLOW_ELIGIBLE" {
  return runSucceeded &&
    section.paperFlowEligibleAsOfDecision &&
    section.linkage.linkedHistoryRoles.length === 2
    ? "DECIDED_PAPER_FLOW_ELIGIBLE"
    : "DECIDED_REFUSED";
}

// ---------------------------------------------------------------------------------------------
// Sealer
// ---------------------------------------------------------------------------------------------

export interface SealCpmmActiveWindowResultInput {
  readonly windowSemantics?: CpmmWindowSemantics;
  readonly projectRoot: string;
  readonly runId: string;
  readonly outcome: Exclude<CpmmActiveWindowOutcome, "SETUP_REFUSED">;
  readonly firstFailure: { readonly phase: string; readonly code: string } | null;
  readonly roles: readonly CpmmActiveWindowSourceRole[];
  readonly linkedHistoryRoles: readonly CpmmActiveWindowHistoryRole[];
  /** Plain runtime observations (no eligibility or count field). */
  readonly lifecycle: Readonly<Record<string, unknown>>;
  /** The genuine in-process snapshot (§4.3), or null when none was captured. */
  readonly decisionState: unknown;
  readonly verified: CpmmActiveWindowVerifiedSection;
  readonly paperOnlyFlowEligible: boolean;
  readonly counts: unknown;
  readonly componentVersions: Readonly<Record<string, string>>;
  readonly credentials: {
    readonly urls: readonly string[];
    readonly additional: readonly string[];
  };
  /**
   * Stage 4c (V3 only): the security role. Requires `windowSemantics`; the manifest is then
   * version 3 and the lifecycle must carry a `security` record whose `role` equals it.
   */
  readonly security?: CpmmActiveWindowSecurityRole;
  /** T3: the V4 profile; requires `security`. The manifest is then version 4. */
  readonly securityProfile?: "V4" | "V5";
  /** V5: the retrieval role; required with `securityProfile` V5 (manifest version 5). */
  readonly retrieval?: CpmmActiveWindowRetrievalRole;
  /** V5: the top-level profile binding; required with `securityProfile` V5. */
  readonly profileBinding?: CpmmActiveWindowProfileBinding;
}

export type SealCpmmActiveWindowResult =
  | { readonly ok: true; readonly outDir: string; readonly manifestSha256: string }
  | { readonly ok: false; readonly code: string; readonly outDir: string | null };

const TEXT_SCOPE = Object.freeze({ partial: false, parseJson: true });

function residue(content: string, file: string, secrets: readonly string[]): string | null {
  for (const s of secrets) if (content.includes(s)) return `RESIDUAL_CREDENTIAL:${file}`;
  try {
    const r = sanitizeEvidenceBytes(Buffer.from(content, "utf8"), secrets, TEXT_SCOPE);
    if (r.status === "WITHHELD") return `RESIDUAL_CREDENTIAL:${file}`;
    if (r.redacted) return `RESIDUAL_CREDENTIAL:${file}`;
  } catch {
    return `RESIDUAL_CREDENTIAL:${file}`;
  }
  return null;
}

/**
 * Seals the result bundle once (exclusive writes, never overwritten). The decision state must be
 * the composition's genuine snapshot (§4.3) or null. Never throws.
 */
export function sealCpmmActiveWindowResult(
  input: SealCpmmActiveWindowResultInput,
): SealCpmmActiveWindowResult {
  let outDir: string | null = null;
  try {
    if (input.decisionState !== null && !isCpmmActiveWindowDecisionState(input.decisionState)) {
      return { ok: false, code: "DECISION_STATE_PROVENANCE_UNVERIFIED", outDir: null };
    }
    if (typeof input.projectRoot !== "string" || !path.isAbsolute(input.projectRoot)) {
      return { ok: false, code: "PROJECT_ROOT_INVALID", outDir: null };
    }
    // Confinement before anything is created: one plain path component under the fixed root.
    if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) {
      return { ok: false, code: "RUN_ID_INVALID", outDir: null };
    }
    const projectRoot = path.resolve(input.projectRoot);
    const parent = path.join(projectRoot, ...CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS);
    const candidate = path.join(parent, input.runId);
    const rel = path.relative(projectRoot, candidate);
    if (
      path.dirname(candidate) !== parent ||
      rel.startsWith("..") ||
      path.isAbsolute(rel) ||
      posix(rel) !== [...CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS, input.runId].join("/")
    ) {
      return { ok: false, code: "OUTPUT_PATH_INVALID", outDir: null };
    }
    // No existing component below the project root may be a link (it could lead outside).
    let walk = projectRoot;
    for (const segment of [...CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS, input.runId]) {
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
    outDir = candidate;
    if (existsSync(outDir)) return { ok: false, code: "OUTPUT_EXISTS", outDir };
    const secrets = deriveEvidenceSecrets(input.credentials.urls, input.credentials.additional);
    const content: Record<string, string> = {
      [CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle]: json({
        kind: "CPMM_ACTIVE_WINDOW_RUNTIME_LIFECYCLE",
        version: 1,
        provenance: "RUNTIME_OBSERVATION",
        ...input.lifecycle,
      }),
      [CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState]: json({
        kind: "CPMM_ACTIVE_WINDOW_RUNTIME_DECISION_STATE",
        version: 1,
        provenance: "RUNTIME_OBSERVATION",
        state: input.decisionState === null ? null : plain(input.decisionState),
      }),
      [CPMM_ACTIVE_WINDOW_RESULT_FILES.verified]: json(input.verified),
    };
    for (const f of CONTENT_FILES) {
      const r = residue(content[f]!, f, secrets);
      if (r !== null) return { ok: false, code: r, outDir: null };
    }
    if (input.security !== undefined && input.windowSemantics === undefined) {
      return { ok: false, code: "SECURITY_REQUIRES_WINDOW_SEMANTICS", outDir: null };
    }
    if (
      input.securityProfile !== undefined &&
      ((input.securityProfile !== "V4" && input.securityProfile !== "V5") ||
        input.security === undefined)
    ) {
      return { ok: false, code: "SECURITY_PROFILE_INVALID", outDir: null };
    }
    const v5 = input.securityProfile === "V5";
    if (v5 !== (input.retrieval !== undefined) || v5 !== (input.profileBinding !== undefined)) {
      return { ok: false, code: "SECURITY_PROFILE_INVALID", outDir: null };
    }
    const manifest = json({
      kind: "CPMM_ACTIVE_WINDOW_RESULT",
      version:
        input.security !== undefined
          ? input.securityProfile === "V5"
            ? 5
            : input.securityProfile === "V4"
              ? 4
              : 3
          : input.windowSemantics === undefined
            ? 1
            : 2,
      ...(input.windowSemantics === undefined ? {} : { windowSemantics: input.windowSemantics }),
      ...(input.security === undefined ? {} : { security: input.security }),
      ...(v5 ? { profile: input.profileBinding, retrieval: input.retrieval } : {}),
      runId: input.runId,
      outcome: input.outcome,
      firstFailure: input.firstFailure,
      paperOnlyFlowEligible: input.paperOnlyFlowEligible,
      counts: input.paperOnlyFlowEligible ? plain(input.counts) : null,
      sources: input.roles,
      linkedHistoryRoles: input.linkedHistoryRoles,
      componentVersions: input.componentVersions,
      nonCertifications: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
      files: CONTENT_FILES.map((f) => ({
        path: f,
        bytes: Buffer.byteLength(content[f]!, "utf8"),
        sha256: sha256(content[f]!),
      })),
    });
    const r = residue(manifest, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, secrets);
    if (r !== null) return { ok: false, code: r, outDir: null };
    // The same schema and claim checks the verifier applies, before anything is written.
    const checked = checkCpmmActiveWindowDocuments({
      manifest: JSON.parse(manifest),
      lifecycle: JSON.parse(content[CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle]!),
      decisionState: JSON.parse(content[CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState]!),
      verified: JSON.parse(content[CPMM_ACTIVE_WINDOW_RESULT_FILES.verified]!),
    });
    const refusal = checked.schema[0] ?? checked.claims[0];
    if (refusal !== undefined) return { ok: false, code: refusal, outDir: null };
    const observation = input.roles.find((s) => s.role === "OBSERVATION");
    if (observation?.status === "PRESENT") {
      const segments = observation.relativeDir.split("/");
      if (segments.some((s) => !/^[a-zA-Z0-9_-]+$/.test(s)))
        return { ok: false, code: "OBSERVATION_SOURCE_PATH_INVALID", outDir: null };
      let dir = projectRoot;
      for (const segment of segments) {
        dir = path.join(dir, segment);
        const st = lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink())
          return { ok: false, code: "OBSERVATION_SOURCE_PATH_INVALID", outDir: null };
      }
      const header = boundObservationManifest(dir, observation.manifestSha256);
      if (header === null || own(header, "windowSemantics") !== input.windowSemantics)
        return { ok: false, code: "SOURCE_WINDOW_SEMANTICS_MISMATCH", outDir: null };
    }
    mkdirSync(parent, { recursive: true });
    mkdirSync(outDir);
    for (const f of CONTENT_FILES) {
      writeFileSync(path.join(outDir, f), content[f]!, { encoding: "utf8", flag: "wx" });
    }
    writeFileSync(path.join(outDir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest), manifest, {
      encoding: "utf8",
      flag: "wx",
    });
    return { ok: true, outDir, manifestSha256: sha256(manifest) };
  } catch {
    return { ok: false, code: "WRITE_FAILED", outDir };
  }
}

// ---------------------------------------------------------------------------------------------
// Verifier
// ---------------------------------------------------------------------------------------------

export type CpmmActiveWindowResultStatus =
  | "VERIFIED"
  | "INTEGRITY_FAILED"
  | "SOURCE_FAILED"
  | "DECISION_STATE_INCONSISTENT"
  /** Valid documents that disagree with each other or with the recomputation (2414c8f review). */
  | "CLAIMS_INCONSISTENT"
  | "RECOMPUTATION_MISMATCH"
  | "ANALYSIS_UNAVAILABLE"
  /**
   * Stage 4c §9.2: a version 3 manifest whose other roles all verify. Only the asynchronous
   * `verifyCpmmActiveWindowResultWithSecurity` can verify its security role; never `VERIFIED`.
   */
  | "SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION";

export interface CpmmActiveWindowResultVerification {
  readonly status: CpmmActiveWindowResultStatus;
  /** Every fixed code found, sorted. */
  readonly codes: readonly string[];
  readonly manifestSha256: string | null;
  readonly outcome: unknown;
  /** The recomputed section (null when integrity failed or analysis was unavailable). */
  readonly recomputed: CpmmActiveWindowVerifiedSection | null;
}

export interface CpmmActiveWindowResultVerifyOptions {
  readonly sources: Readonly<{
    acquisition?: string;
    bootstrap?: string;
    enumeration?: string;
    observation?: string;
  }>;
  readonly analysisSecrets?: readonly string[];
}

const SOURCE_KEY: Readonly<
  Record<CpmmActiveWindowRole, "acquisition" | "bootstrap" | "enumeration" | "observation">
> = {
  ACQUISITION: "acquisition",
  BOOTSTRAP: "bootstrap",
  ENUMERATION: "enumeration",
  OBSERVATION: "observation",
};

/** A bounded, confined, link-refusing read of one regular file directly in `dir`. */
function readBounded(dir: string, file: string): string | null {
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
    const p = path.join(dir, file);
    const fst = lstatSync(p);
    if (!fst.isFile() || fst.isSymbolicLink() || fst.nlink > 1 || fst.size > MAX_FILE_BYTES) {
      return null;
    }
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function boundObservationManifest(dir: string, digest: string): Record<string, unknown> | null {
  const text = readBounded(dir, CPMM_EVIDENCE_FILES.manifest);
  if (text === null || sha256(text) !== digest) return null;
  try {
    const manifest: unknown = JSON.parse(text);
    return isRec(manifest) ? manifest : null;
  } catch {
    return null;
  }
}

/** The observation's sealed session window, read through its manifest digest (§7.5). */
function observationWindowPurposes(observationDir: string): string[] | null {
  const m = readBounded(observationDir, "cpmm-observation-manifest.json");
  const s = readBounded(observationDir, "session-ledger.json");
  if (m === null || s === null) return null;
  try {
    const entry = arr(own(JSON.parse(m), "files")).find(
      (e) => own(e, "path") === "session-ledger.json",
    );
    if (own(entry, "sha256") !== sha256(s)) return null;
    const win = own(JSON.parse(s), "window");
    if (own(win, "status") !== "READ") return null;
    return arr(own(win, "value")).map((e) => String(own(e, "purpose")));
  } catch {
    return null;
  }
}

/**
 * Read-only verification of a sealed result bundle against explicitly supplied source
 * directories. Writes nothing, reads only the supplied directories, never throws.
 */
export function verifyCpmmActiveWindowResult(
  resultDir: string,
  options: CpmmActiveWindowResultVerifyOptions,
): CpmmActiveWindowResultVerification {
  return verifyResultCore(resultDir, options, null);
}

/** What the asynchronous verifier takes from the one synchronous pass (never re-read). */
interface CoreCapture {
  /** The manifest's version, once its kind and version are recognized (before any other file). */
  manifestVersion?: 1 | 2 | 3 | 4 | 5;
  manifest?: unknown;
  lifecycle?: unknown;
  observationSessionLedger?: CpmmObservationSessionLedger | null;
  /** Q §4: the decision state and the verified section of this same call. */
  decisionState?: unknown;
  section?: CpmmActiveWindowVerifiedSection;
  /** Q §4: the Stage 4b binding verification awaited by the security check, when one was read. */
  bound?: CpmmSecurityBinding;
}

function verifyResultCore(
  resultDir: string,
  options: CpmmActiveWindowResultVerifyOptions,
  capture: CoreCapture | null,
): CpmmActiveWindowResultVerification {
  const codes = new Set<string>();
  const done = (
    status: CpmmActiveWindowResultStatus,
    manifestSha256: string | null,
    outcome: unknown,
    recomputed: CpmmActiveWindowVerifiedSection | null,
  ): CpmmActiveWindowResultVerification =>
    Object.freeze({
      status,
      codes: Object.freeze([...codes].sort()),
      manifestSha256,
      outcome,
      recomputed,
    });
  try {
    if (typeof resultDir !== "string" || !path.isAbsolute(resultDir)) {
      codes.add("RESULT_DIRECTORY_INVALID");
      return done("INTEGRITY_FAILED", null, null, null);
    }
    const manifestText = readBounded(resultDir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest);
    if (manifestText === null) {
      codes.add("MANIFEST_UNREADABLE");
      return done("INTEGRITY_FAILED", null, null, null);
    }
    const manifestSha256 = sha256(manifestText);
    let manifest: unknown;
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      codes.add("MANIFEST_INVALID");
      return done("INTEGRITY_FAILED", manifestSha256, null, null);
    }
    const outcome = own(manifest, "outcome");
    const version = own(manifest, "version");
    if (
      own(manifest, "kind") !== "CPMM_ACTIVE_WINDOW_RESULT" ||
      (version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5)
    ) {
      codes.add("MANIFEST_INVALID");
      return done("INTEGRITY_FAILED", manifestSha256, outcome, null);
    }
    if (capture !== null) capture.manifestVersion = version;
    const files = arr(own(manifest, "files"));
    const docs: Record<string, unknown> = {};
    if (files.length !== CONTENT_FILES.length) codes.add("MANIFEST_FILES_INVALID");
    for (const f of CONTENT_FILES) {
      const entry = files.find((e) => own(e, "path") === f);
      const text = readBounded(resultDir, f);
      if (entry === undefined || text === null) {
        codes.add(`FILE_UNREADABLE:${f}`);
        continue;
      }
      if (
        own(entry, "sha256") !== sha256(text) ||
        own(entry, "bytes") !== Buffer.byteLength(text)
      ) {
        codes.add(`FILE_DIGEST_MISMATCH:${f}`);
        continue;
      }
      try {
        docs[f] = JSON.parse(text);
      } catch {
        codes.add(`FILE_INVALID:${f}`);
      }
    }
    if (codes.size > 0) return done("INTEGRITY_FAILED", manifestSha256, outcome, null);
    // Every document's schema, then the claims they share (review of 2414c8f).
    const documents = checkCpmmActiveWindowDocuments({
      manifest,
      lifecycle: docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle],
      decisionState: docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState],
      verified: docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.verified],
    });
    for (const c of documents.schema) codes.add(c);
    if (codes.size > 0) return done("INTEGRITY_FAILED", manifestSha256, outcome, null);
    for (const c of documents.claims) codes.add(c);

    // The role table against the outcome (§7.2), and what was supplied (§7.5).
    const roles = arr(own(manifest, "sources")) as CpmmActiveWindowSourceRole[];
    const linked = arr(own(manifest, "linkedHistoryRoles")) as CpmmActiveWindowHistoryRole[];
    for (const c of checkCpmmActiveWindowRoleTable(outcome, roles, linked)) codes.add(c);
    const sources = isRec(options) ? own(options, "sources") : undefined;
    const dirs: Partial<Record<CpmmActiveWindowRole, string>> = {};
    for (const r of roles) {
      if (!isRec(r) || !CPMM_ACTIVE_WINDOW_ROLES.includes(r.role)) continue;
      const supplied = own(sources, SOURCE_KEY[r.role]);
      if (r.status === "ABSENT") {
        if (supplied !== undefined) codes.add(`SOURCE_ROLE_UNEXPECTED:${r.role}`);
        continue;
      }
      if (typeof supplied !== "string" || !path.isAbsolute(supplied)) {
        codes.add(`SOURCE_MISSING:${r.role}`);
        continue;
      }
      dirs[r.role] = supplied;
    }
    const enumeration = roles.find((r) => isRec(r) && r.role === "ENUMERATION");
    const obs = dirs.OBSERVATION;
    if (
      enumeration?.status === "ABSENT" &&
      (enumeration.reason === "NOT_REACHED" || enumeration.reason === "OPERATION_NOT_STARTED") &&
      obs !== undefined
    ) {
      const purposes = observationWindowPurposes(obs);
      if (
        purposes !== null &&
        purposes.some(
          (p) =>
            p === "CPMM_HISTORY_CUTOFF_SLOT" ||
            p === "CPMM_HISTORY_CUTOFF_BLOCK_TIME" ||
            p === "CPMM_HISTORY_PAGE",
        )
      ) {
        codes.add("ROLE_ABSENCE_CONTRADICTED:ENUMERATION");
      }
    }

    const secrets = arr(own(options, "analysisSecrets")).filter(
      (s): s is string => typeof s === "string",
    );
    const decisionDoc = docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState];
    const state = own(decisionDoc, "state") ?? null;
    // Every source check that needs no credentials runs either way: existence, digests,
    // integrity, dependencies and linkage. Only the transaction analysis needs credentials.
    const { section, sourceCodes, observationSessionLedger } = computeCpmmActiveWindowVerification({
      roles,
      linkedHistoryRoles: linked,
      dirs,
      decisionState: state,
      analysisSecrets: secrets,
      ...(version === 2 || version === 3 || version === 4 || version === 5
        ? { windowSemantics: CPMM_WINDOW_SCOPED_FAILURES }
        : {}),
    });
    if (capture !== null) {
      capture.manifest = manifest;
      capture.lifecycle = docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle];
      capture.observationSessionLedger = observationSessionLedger;
      capture.decisionState = state;
      capture.section = section;
    }
    for (const c of sourceCodes) codes.add(c);
    for (const c of section.roles) {
      if (c.integrity === "FAILED") codes.add(`ROLE_INTEGRITY_FAILED:${c.role}`);
      if (c.replay === "MISMATCH") codes.add(`ROLE_REPLAY_MISMATCH:${c.role}`);
    }
    const sourceProblem = (): boolean =>
      [...codes].some((c) => c.startsWith("SOURCE_") || c.startsWith("ROLE_"));
    const claimProblem = (): boolean =>
      [...codes].some((c) => c.startsWith("CLAIM_") || c === "OUTCOME_INCONSISTENT");
    const sealed = docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.verified];
    const lifecycle = docs[CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle];
    const runSucceeded = get(lifecycle, "run", "status") === "SUCCEEDED";
    const observation = section.roles.find((r) => r.role === "OBSERVATION");
    if (
      (version === 2 || version === 3 || version === 4 || version === 5) &&
      runSucceeded &&
      observation?.integrity === "VERIFIED" &&
      observation.recorded.class !== "REPLAYABLE"
    ) {
      codes.add("CLAIM_MISMATCH:OBSERVATION_RUN_CLEANLINESS");
    }
    // V2's bound decision evidence can disprove eligibility even without transaction analysis.
    if (
      (section.decisionStateChecks?.eligibilityBlockers?.length ?? 0) > 0 &&
      (outcome === "DECIDED_PAPER_FLOW_ELIGIBLE" ||
        own(manifest, "paperOnlyFlowEligible") === true ||
        own(sealed, "paperFlowEligibleAsOfDecision") === true)
    ) {
      codes.add("OUTCOME_INCONSISTENT");
    }
    if (secrets.length === 0) {
      codes.add("ANALYSIS_CREDENTIALS_NOT_SUPPLIED");
      const decisionFailures = section.decisionStateChecks?.failures ?? [];
      for (const f of decisionFailures) codes.add(f);
      return done(
        sourceProblem()
          ? "SOURCE_FAILED"
          : decisionFailures.length > 0
            ? "DECISION_STATE_INCONSISTENT"
            : claimProblem()
              ? "CLAIMS_INCONSISTENT"
              : "ANALYSIS_UNAVAILABLE",
        manifestSha256,
        outcome,
        null,
      );
    }
    if (JSON.stringify(sealed) !== JSON.stringify(section)) codes.add("RECOMPUTATION_MISMATCH");
    // Eligible counts must equal the recomputation exactly.
    if (
      outcome === "DECIDED_PAPER_FLOW_ELIGIBLE" &&
      !same(own(manifest, "counts"), section.counts)
    ) {
      codes.add("CLAIM_MISMATCH:COUNTS");
    }
    // The decided outcomes must follow from the recomputed section and the recorded run status.
    if (outcome === "DECIDED_PAPER_FLOW_ELIGIBLE" || outcome === "DECIDED_REFUSED") {
      if (state === null) codes.add("ROLE_TABLE_INCONSISTENT");
      if (cpmmActiveWindowContradicts(section)) codes.add("OUTCOME_INCONSISTENT");
      else if (cpmmActiveWindowDecidedOutcome(section, runSucceeded) !== outcome) {
        codes.add("OUTCOME_INCONSISTENT");
      }
    }
    if (own(manifest, "paperOnlyFlowEligible") !== (outcome === "DECIDED_PAPER_FLOW_ELIGIBLE")) {
      codes.add("OUTCOME_INCONSISTENT");
    }
    const all = [...codes];
    const status: CpmmActiveWindowResultStatus = sourceProblem()
      ? "SOURCE_FAILED"
      : section.decisionStateChecks?.status === "INCONSISTENT"
        ? "DECISION_STATE_INCONSISTENT"
        : claimProblem()
          ? "CLAIMS_INCONSISTENT"
          : all.length > 0
            ? "RECOMPUTATION_MISMATCH"
            : version === 3 || version === 4 || version === 5
              ? "SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION"
              : "VERIFIED";
    if (section.decisionStateChecks?.status === "INCONSISTENT") {
      for (const f of section.decisionStateChecks.failures) codes.add(f);
    }
    return done(status, manifestSha256, outcome, section);
  } catch {
    codes.add("VERIFIER_THREW");
    return done("INTEGRITY_FAILED", null, null, null);
  }
}

// ---------------------------------------------------------------------------------------------
// Stage 4c: the enforced profile, ledger agreement and the asynchronous security verifier
// ---------------------------------------------------------------------------------------------

/** Sorted-key JSON of plain data (arrays keep their order); the profile and lane digests' basis. */
function canonicalJson(v: unknown): string {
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

/** Stage 4c §6: SHA-256 of the canonical JSON of the complete enforced limits object. */
export function cpmmActiveWindowProfileSha256(limits: unknown): string {
  return sha256(canonicalJson(limits));
}

/** The per-lane `{ pacingMs, maxResponseBytes }` record the run passes to the Stage 4b sealer. */
export function cpmmActiveWindowSessionLanes(
  limits: unknown,
): Record<PaperRequestLane, { pacingMs: number; maxResponseBytes: number }> | null {
  const out: Partial<Record<PaperRequestLane, { pacingMs: number; maxResponseBytes: number }>> = {};
  for (const lane of PAPER_REQUEST_LANES) {
    const l = get(limits, "session", "lanes", lane);
    const pacingMs = own(l, "pacingMs");
    const maxResponseBytes = own(l, "maxResponseBytes");
    if (!isInt(pacingMs) || !isInt(maxResponseBytes)) return null;
    out[lane] = { pacingMs, maxResponseBytes };
  }
  return out as Record<PaperRequestLane, { pacingMs: number; maxResponseBytes: number }>;
}

/** Stage 4c §6: SHA-256 of the canonical JSON of the lanes record. */
export function cpmmActiveWindowSessionLanesSha256(lanes: unknown): string {
  return sha256(canonicalJson(lanes));
}

export interface CpmmSecurityLedgerAgreement {
  readonly status: "AGREES" | "CONTRADICTED" | "UNAVAILABLE";
  /** Fixed codes, sorted (empty only when the ledgers agree). */
  readonly findings: readonly string[];
  /** Rows of the observation interval compared. */
  readonly compared: number;
  /** Rows pending in the observation snapshot and settled in the security snapshot. */
  readonly pendingTransitions: number;
  /** `T_obs`: the greatest time the observation window records (a lower bound on its read). */
  readonly observationReadLowerBoundMs: number | null;
}

/**
 * Stage 4c §10.2-§10.3: the observation's verified session-ledger interval against the Stage 4b
 * bundle's verified whole-session ledger. Pure; never throws.
 *
 * - Coverage: the Stage 4b ledger runs from `seq` 1 without a gap and ends exactly where the
 *   observation interval ends.
 * - Every `seq` of the interval is on both sides; dispatch fields (`lane`, `owner`, `purpose`,
 *   `dispatchedAtMs`, and for an owned entry `requestedIdentity` and `jsonRpcId`) agree.
 * - A row completed in the observation keeps every completion field both sides carry.
 * - A row pending in the observation must have the session's pending form (`completedAtMs` null,
 *   `bodyComplete` false, `error` null; `httpStatus` null or the status already received from the
 *   headers). In Stage 4b it is still pending (unrelated rows only) or completed at or after both
 *   its dispatch and `T_obs`; an owned row keeps a status the observation already recorded.
 */
export function checkCpmmSecurityLedgerAgreement(
  observation: CpmmObservationSessionLedger | null,
  security: CpmmSecurityLedgerProjection | null,
): CpmmSecurityLedgerAgreement {
  const unavailable = (side: string): CpmmSecurityLedgerAgreement => ({
    status: "UNAVAILABLE",
    findings: [`LEDGER_AGREEMENT_UNAVAILABLE:${side}`],
    compared: 0,
    pendingTransitions: 0,
    observationReadLowerBoundMs: null,
  });
  if (observation === null) return unavailable("OBSERVATION");
  if (security === null) return unavailable("SECURITY");
  const findings = new Set<string>();
  let compared = 0;
  let pendingTransitions = 0;
  let tObs: number | null = null;
  try {
    const sec = security.entries;
    if (sec.length !== security.endLength || sec.some((e, i) => e.seq !== i + 1)) {
      findings.add("SECURITY_LEDGER_COVERAGE:NOT_CONTIGUOUS");
    }
    if (security.endLength !== observation.endLength) {
      findings.add("SECURITY_LEDGER_COVERAGE:END_LENGTH");
    }
    const obsBySeq = new Map(observation.entries.map((e) => [e.seq, e]));
    const secBySeq = new Map(sec.map((e) => [e.seq, e]));
    for (const e of observation.entries) {
      for (const t of [e.dispatchedAtMs, e.completedAtMs]) {
        if (isInt(t)) tObs = tObs === null ? t : Math.max(tObs, t);
      }
    }
    for (let seq = observation.start + 1; seq <= observation.endLength; seq++) {
      const o = obsBySeq.get(seq);
      const x = secBySeq.get(seq);
      if (o === undefined) findings.add(`LEDGER_ROW_MISSING:OBSERVATION:${seq}`);
      if (x === undefined) findings.add(`LEDGER_ROW_MISSING:SECURITY:${seq}`);
      if (o === undefined || x === undefined) continue;
      compared++;
      const owned = x.ownership === "OWNED";
      const ox = o as unknown as Record<string, unknown>;
      const xx = x as unknown as Record<string, unknown>;
      const dispatch = ["lane", "owner", "purpose", "dispatchedAtMs"];
      if (owned) dispatch.push("requestedIdentity", "jsonRpcId");
      for (const f of dispatch) {
        if (ox[f] !== xx[f]) findings.add(`LEDGER_DISPATCH_MISMATCH:${seq}:${f}`);
      }
      if (o.completedAtMs !== null) {
        const completion = ["completedAtMs"];
        if (owned) completion.push("httpStatus", "bodyComplete", "error");
        for (const f of completion) {
          if (ox[f] !== xx[f]) findings.add(`LEDGER_COMPLETION_MISMATCH:${seq}:${f}`);
        }
        continue;
      }
      if (
        o.bodyComplete !== false ||
        o.error !== null ||
        !(o.httpStatus === null || isInt(o.httpStatus))
      ) {
        findings.add(`LEDGER_TRANSITION_INVALID:${seq}:FORM`);
      }
      if (x.completedAtMs === null) {
        if (owned) findings.add(`LEDGER_TRANSITION_INVALID:${seq}:OWNED_PENDING`);
        continue;
      }
      if (
        !isInt(x.completedAtMs) ||
        x.completedAtMs < o.dispatchedAtMs ||
        (tObs !== null && x.completedAtMs < tObs)
      ) {
        findings.add(`LEDGER_TRANSITION_INVALID:${seq}:BEFORE_OBSERVATION_READ`);
      }
      if (owned && o.httpStatus !== null && xx.httpStatus !== o.httpStatus) {
        findings.add(`LEDGER_TRANSITION_INVALID:${seq}:STATUS_CHANGED`);
      }
      pendingTransitions++;
    }
    for (const x of sec) {
      if (x.ownership !== "OWNED") continue;
      if (x.seq <= observation.start || x.seq > observation.endLength) {
        findings.add(`LEDGER_OWNED_OUTSIDE_INTERVAL:${x.seq}`);
      }
      if (x.owner !== "SECURITY") findings.add(`LEDGER_DISPATCH_MISMATCH:${x.seq}:ownership`);
    }
  } catch {
    findings.add("LEDGER_AGREEMENT_UNREADABLE");
  }
  return {
    status: findings.size === 0 ? "AGREES" : "CONTRADICTED",
    findings: [...findings].sort(),
    compared,
    pendingTransitions,
    observationReadLowerBoundMs: tObs,
  };
}

export interface CpmmActiveWindowSecurityCheck {
  /** ABSENT: the manifest records the role absent (with its reason in `findings`). */
  readonly status: "VERIFIED" | "FAILED" | "ABSENT" | "SOURCE_MISSING";
  readonly findings: readonly string[];
  /** The Stage 4b verification, reported beside the other roles; never combined with flow. */
  readonly stage4b: {
    readonly integrity: unknown;
    readonly retention: unknown;
    readonly transport: unknown;
    readonly recomputation: unknown;
    readonly scoped: unknown;
  } | null;
  readonly ledgerAgreement: CpmmSecurityLedgerAgreement | null;
  /** T3 revision 4: the provider-response detection policy of a schema 3 bundle; absent otherwise. */
  readonly responseDetectionPolicyId?: string;
}

export interface CpmmActiveWindowResultSecurityVerification extends CpmmActiveWindowResultVerification {
  /** Null for manifest versions 1 and 2 (and when the manifest could not be read). */
  readonly security: CpmmActiveWindowSecurityCheck | null;
  /** Q: null for versions 1 and 2 (and an unrecognized manifest); computed on verification, never sealed. */
  readonly qualification: CpmmCombinedQualification | null;
  /**
   * V5 only (version 5 manifests): the history verification. Report-only: it never changes the
   * status, the codes, the recomputed section or Q. Absent for versions 1 to 4.
   */
  readonly history?: CpmmHistoryRetrievalVerification | null;
}

export interface CpmmActiveWindowResultSecurityVerifyOptions extends CpmmActiveWindowResultVerifyOptions {
  /** Absolute path to the Stage 4b bundle a version 3 result links. */
  readonly securityDir?: string;
  /** V5: absolute path to the `RETRIEVAL` bundle a version 5 result records. */
  readonly retrievalDir?: string;
}

/**
 * Stage 4c §9.2-§10: the synchronous checks, then the security role, awaiting the Stage 4b
 * verifier. Versions 1 and 2 return exactly the synchronous result (`security` null). Read-only;
 * never throws.
 */
export async function verifyCpmmActiveWindowResultWithSecurity(
  resultDir: string,
  options: CpmmActiveWindowResultSecurityVerifyOptions,
): Promise<CpmmActiveWindowResultSecurityVerification> {
  const capture: CoreCapture = {};
  const base = verifyResultCore(resultDir, options, capture);
  const freeze = (
    v: CpmmActiveWindowResultSecurityVerification,
  ): CpmmActiveWindowResultSecurityVerification => Object.freeze(v);
  if (
    capture.manifestVersion !== 3 &&
    capture.manifestVersion !== 4 &&
    capture.manifestVersion !== 5
  ) {
    return freeze({ ...base, security: null, qualification: null });
  }
  const v5 = capture.manifestVersion === 5;
  // A recognized version 3 (or 4) manifest whose result files failed integrity before the
  // documents were read: no security bundle is read (security stays null); Q reports the failure.
  if (own(capture.manifest, "version") !== capture.manifestVersion) {
    let qualification: CpmmCombinedQualification;
    try {
      qualification = classifyCpmmQualificationForProfile(
        buildCpmmQualificationProjection(base, base.recomputed, capture, null),
      );
    } catch {
      qualification = qualificationThrew();
    }
    return freeze({ ...base, security: null, qualification, ...(v5 ? { history: null } : {}) });
  }
  const codes = new Set(base.codes);
  // Contract §9 check 7: a version 3 or 4 result carries no history exchange or retrieval bundle.
  const historyInV4 =
    !v5 &&
    (own(options, "retrievalDir") !== undefined ||
      (capture.observationSessionLedger?.entries ?? []).some(
        (e) => e.purpose === "CPMM_HISTORY_GET_TRANSACTION",
      ));
  if (historyInV4) codes.add("HISTORY_EVIDENCE_IN_V4_BUNDLE");
  let check: CpmmActiveWindowSecurityCheck;
  try {
    check = await checkSecurityRole(capture, own(options, "securityDir"));
  } catch {
    check = {
      status: "FAILED",
      findings: ["VERIFIER_THREW"],
      stage4b: null,
      ledgerAgreement: null,
    };
  }
  if (check.status === "SOURCE_MISSING") codes.add("SOURCE_MISSING:SECURITY");
  if (check.status === "FAILED") {
    for (const f of check.findings) codes.add(`SECURITY_ROLE:${f}`);
  }
  const failed = check.status === "FAILED" || check.status === "SOURCE_MISSING";
  const status: CpmmActiveWindowResultStatus =
    base.status === "INTEGRITY_FAILED"
      ? base.status
      : failed || historyInV4
        ? "SOURCE_FAILED"
        : base.status === "SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION"
          ? "VERIFIED"
          : base.status;
  const sortedCodes = Object.freeze([...codes].sort());
  // Q: computed from this same pass, additive; it changes nothing above.
  let qualification: CpmmCombinedQualification;
  try {
    qualification = classifyCpmmQualificationForProfile(
      buildCpmmQualificationProjection(
        { status, codes: sortedCodes, manifestSha256: base.manifestSha256, outcome: base.outcome },
        base.recomputed,
        capture,
        check,
      ),
    );
  } catch {
    qualification = qualificationThrew();
  }
  // V5: the history verification, beside everything above and changing none of it.
  let history: CpmmHistoryRetrievalVerification | null = null;
  if (v5) {
    try {
      history = checkHistoryRole(capture, options);
    } catch {
      history = null;
    }
  }
  return freeze({
    status,
    codes: sortedCodes,
    manifestSha256: base.manifestSha256,
    outcome: base.outcome,
    recomputed: base.recomputed,
    security: check,
    qualification,
    ...(v5 ? { history } : {}),
  });
}

/** V5: the inputs of the history verification, read through the digests the result records. */
function checkHistoryRole(
  capture: CoreCapture,
  options: CpmmActiveWindowResultSecurityVerifyOptions,
): CpmmHistoryRetrievalVerification {
  const manifest = capture.manifest;
  const role = own(manifest, "retrieval");
  const roles = arr(own(manifest, "sources"));
  const bootstrap = roles.find((r) => own(r, "role") === "BOOTSTRAP");
  const observation = roles.find((r) => own(r, "role") === "OBSERVATION");
  const bootstrapVerified =
    capture.section?.roles.find((r) => r.role === "BOOTSTRAP")?.integrity === "VERIFIED";
  const observationVerified =
    capture.section?.roles.find((r) => r.role === "OBSERVATION")?.integrity === "VERIFIED";
  const history = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5.history;
  const retrievalDir = own(options, "retrievalDir");
  return verifyCpmmHistoryRetrieval({
    frozenLimits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5 as unknown as Readonly<
      Record<string, unknown>
    > & { readonly history: typeof history },
    frozenLabel: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL,
    manifest,
    lifecycle: capture.lifecycle,
    decisionState: capture.decisionState ?? null,
    observationLedger: observationVerified ? (capture.observationSessionLedger ?? null) : null,
    bootstrapPage:
      bootstrapVerified && own(bootstrap, "status") === "PRESENT"
        ? readCpmmSealedBootstrapPage(
            get(options, "sources", "bootstrap"),
            own(bootstrap, "manifestSha256"),
            history,
          )
        : null,
    // The tracker's sealed responses and resolution-ledger records, read only from a verified
    // observation through the manifest digest the result records.
    trackerEvidence:
      observationVerified && own(observation, "status") === "PRESENT"
        ? readCpmmSealedTrackerEvidence(
            get(options, "sources", "observation"),
            own(observation, "manifestSha256"),
          )
        : null,
    bundle:
      own(role, "status") === "PRESENT" && retrievalDir !== undefined
        ? readCpmmHistoryRetrievalBundle(retrievalDir, own(role, "manifestSha256"))
        : own(role, "status") === "PRESENT"
          ? { status: "MISSING" }
          : null,
  });
}

/** T3 (V4): the security purposes and the one lane each may use. */
const V4_SECURITY_PURPOSE_LANES: ReadonlyMap<string, string> = new Map([
  [CPMM_SECURITY_PURPOSES.LP_BATCH, "SOLANA_RPC"],
  [CPMM_SECURITY_PURPOSES.MINT_ACCOUNT, "SOLANA_RPC"],
  [CPMM_SECURITY_PURPOSES.RUGCHECK, "RUGCHECK"],
  [CPMM_SECURITY_PURPOSES.BUNDLER, "SOLANA_TRACKER"],
]);

/**
 * T3 §7.2 verification 2 and 3: `CAPTURE_LEDGER_MISMATCH:<seq>` when the sealed capture ledger and
 * the decision state's `SECURITY` entries differ (either side missing a seq, or any field), and
 * `CAPTURE_LEDGER_TRANSITION:<seq>` when a final sealed entry is neither equal to its capture
 * entry nor a legitimate transition from pending. A `SECURITY` entry dispatched before `D` that
 * the capture ledger lacks is a mismatch.
 */
function captureLedgerFindings(decisionState: unknown, bound: CpmmSecurityBinding): string[] {
  const findings = new Set<string>();
  try {
    const sealed = bound.schema?.captureLedger ?? null;
    const D = bound.plan?.decisionTimeMs;
    const entries = own(decisionState, "sessionEntries");
    if (sealed === null || !isInt(D) || !Array.isArray(entries))
      return ["CAPTURE_LEDGER_UNAVAILABLE"];
    const atD = new Map<number, CpmmSecurityCaptureEntry>();
    for (const e of entries) {
      if (own(e, "owner") !== "SECURITY") continue;
      const projected = projectCpmmSecurityCaptureEntry(e as CpmmSecurityCaptureEntry);
      atD.set(projected.seq, projected);
    }
    const sealedBySeq = new Map(sealed.map((e) => [e.seq, e]));
    for (const seq of new Set([...atD.keys(), ...sealedBySeq.keys()])) {
      const a = atD.get(seq);
      const b = sealedBySeq.get(seq);
      if (a === undefined || b === undefined || canonicalJson(a) !== canonicalJson(b)) {
        findings.add(`CAPTURE_LEDGER_MISMATCH:${seq}`);
      }
    }
    const finals = new Map((bound.ledger?.entries ?? []).map((e) => [e.seq, e]));
    for (const capture of sealed) {
      const final = finals.get(capture.seq);
      if (
        final === undefined ||
        checkCpmmCaptureLedgerTransition(
          capture,
          final as unknown as CpmmSecurityCaptureEntry,
          D,
        ) !== null
      ) {
        findings.add(`CAPTURE_LEDGER_TRANSITION:${capture.seq}`);
      }
    }
    for (const final of finals.values()) {
      if (final.owner === "SECURITY" && final.dispatchedAtMs < D && !sealedBySeq.has(final.seq)) {
        findings.add(`CAPTURE_LEDGER_MISMATCH:${final.seq}`);
      }
    }
  } catch {
    findings.add("CAPTURE_LEDGER_UNREADABLE");
  }
  return [...findings].sort();
}

/** The only security purposes a V3 run dispatches (Stage 4c §4). */
const V3_SECURITY_PURPOSES: ReadonlySet<string> = new Set([
  CPMM_SECURITY_PURPOSES.LP_BATCH,
  CPMM_SECURITY_PURPOSES.MINT_ACCOUNT,
]);

async function checkSecurityRole(
  capture: CoreCapture,
  securityDir: unknown,
): Promise<CpmmActiveWindowSecurityCheck> {
  const role = own(capture.manifest, "security");
  if (!securityRoleValid(role)) {
    return { status: "FAILED", findings: ["ROLE_INVALID"], stage4b: null, ledgerAgreement: null };
  }
  const r = role as CpmmActiveWindowSecurityRole;
  // The enforced profile, for every version 3 result whatever the role's status: the explicit
  // label and the complete frozen V3 limits (Stage 4c §6). T3: version 4 binds V4 the same way.
  // V5: version 5 inherits every V4 check, bound to the frozen V5 label and limits.
  const v5 = capture.manifestVersion === 5;
  const v4 = capture.manifestVersion === 4 || v5;
  const profile = own(capture.lifecycle, "profile");
  const limits = own(profile, "limits");
  const label = v5
    ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL
    : v4
      ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL
      : PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL;
  const profileFindings: string[] = [];
  if (own(profile, "label") !== label) profileFindings.push("PROFILE_LABEL");
  if (
    canonicalJson(limits) !==
    canonicalJson(
      v5
        ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5
        : v4
          ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4
          : PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
    )
  ) {
    profileFindings.push("PROFILE_LIMITS");
  }
  if (r.status === "ABSENT") {
    const failed = [
      ...profileFindings,
      ...(securityDir === undefined ? [] : ["SOURCE_ROLE_UNEXPECTED"]),
    ].sort();
    return failed.length === 0
      ? { status: "ABSENT", findings: [r.reason], stage4b: null, ledgerAgreement: null }
      : { status: "FAILED", findings: failed, stage4b: null, ledgerAgreement: null };
  }
  if (typeof securityDir !== "string" || !path.isAbsolute(securityDir)) {
    return { status: "SOURCE_MISSING", findings: [], stage4b: null, ledgerAgreement: null };
  }
  const findings = new Set<string>(profileFindings);
  const bound = await verifyCpmmSecurityEvidenceForBinding(securityDir);
  capture.bound = bound;
  const v = bound.verification;
  const stage4b = {
    integrity: plain(v.integrity),
    retention: plain(v.retention),
    transport: plain(v.transport),
    recomputation: plain({ status: v.recomputation.status, findings: v.recomputation.findings }),
    scoped: plain(v.scoped),
  };
  // 1-2. The bundle bytes read, and their integrity.
  if (bound.manifestSha256 !== r.manifestSha256) findings.add("SOURCE_BINDING_MISMATCH");
  if (v.integrity.status !== "VERIFIED") findings.add("STAGE4B_INTEGRITY_FAILED");
  // T3 §11: the recognized policy, and the pairing manifest 4 with schema 2 (or schema 3, T3
  // revision 4), manifest 3 with 1.
  if (v.integrity.problems.includes("SECURITY_POLICY_UNRECOGNIZED")) {
    findings.add("SECURITY_POLICY_UNRECOGNIZED");
  }
  // T3 revision 4 §3.1: an unrecognized or misplaced detection policy is named the same way.
  if (v.integrity.problems.includes("DETECTION_POLICY_UNRECOGNIZED")) {
    findings.add("DETECTION_POLICY_UNRECOGNIZED");
  }
  if (
    bound.schema !== null &&
    (v4
      ? bound.schema.evidenceSchemaVersion !== 2 && bound.schema.evidenceSchemaVersion !== 3
      : bound.schema.evidenceSchemaVersion !== 1)
  ) {
    findings.add("SECURITY_SCHEMA_VERSION_MISMATCH");
  }
  if (v.transport.contradictions.length > 0) findings.add("STAGE4B_TRANSPORT_CONTRADICTED");
  if (v.recomputation.status === "MISMATCH") findings.add("STAGE4B_RECOMPUTATION_MISMATCH");
  // 3. The role's own profile record: its label and the digest of the recorded limits (the label
  // and limits themselves were checked above).
  if (r.profileLabel !== label) findings.add("PROFILE_LABEL");
  if (cpmmActiveWindowProfileSha256(limits) !== r.profileSha256) findings.add("PROFILE_DIGEST");
  // 4. The bundle's lanes against the profile.
  const lanes = cpmmActiveWindowSessionLanes(limits);
  if (lanes === null || canonicalJson(bound.sessionLanes) !== canonicalJson(lanes)) {
    findings.add("SESSION_LANES_MISMATCH");
  }
  if (cpmmActiveWindowSessionLanesSha256(bound.sessionLanes) !== r.sessionLanesSha256) {
    findings.add("SESSION_LANES_DIGEST");
  }
  // 5. Attempt ceilings against the bundle's ledger.
  const ledger = bound.ledger;
  if (ledger !== null) {
    const maxHttp = get(limits, "session", "maxHttpAttempts");
    if (!isInt(maxHttp) || ledger.entries.length > maxHttp) findings.add("CEILING:TOTAL");
    for (const lane of PAPER_REQUEST_LANES) {
      const ceiling = get(limits, "session", "lanes", lane, "maxAttempts");
      const used = ledger.entries.filter((e) => e.lane === lane).length;
      if (!isInt(ceiling) || used > ceiling) findings.add(`CEILING:${lane}`);
      if (ceiling === 0 && used > 0) findings.add(`DISABLED_LANE:${lane}`);
    }
    // Every SECURITY entry is an LP batch or a mint-account request on SOLANA_RPC, at most one
    // of each (V3 makes no other security request). T3 (V4): plus at most one RugCheck report on
    // RUGCHECK and one bundlers request on SOLANA_TRACKER; nothing else uses a provider lane.
    const owned = ledger.entries.filter((e) => e.owner === "SECURITY");
    for (const e of owned) {
      const lane = v4 ? V4_SECURITY_PURPOSE_LANES.get(e.purpose) : undefined;
      if (v4 ? lane === undefined : !V3_SECURITY_PURPOSES.has(e.purpose)) {
        findings.add(`SECURITY_ENTRY_PURPOSE:${e.seq}`);
      }
      if (e.lane !== (v4 ? (lane ?? "SOLANA_RPC") : "SOLANA_RPC")) {
        findings.add(`SECURITY_ENTRY_LANE:${e.seq}`);
      }
    }
    if (owned.length > (v4 ? 4 : 2) || new Set(owned.map((e) => e.purpose)).size !== owned.length) {
      findings.add("SECURITY_ENTRIES");
    }
    if (v4) {
      for (const e of ledger.entries) {
        if ((e.lane === "RUGCHECK" || e.lane === "SOLANA_TRACKER") && e.owner !== "SECURITY") {
          findings.add(`PROVIDER_LANE_OWNER:${e.seq}`);
        }
      }
    }
  }
  // T3 §7.2 (V4): the sealed capture ledger equals the decision state's ledger at D, and every
  // final entry is equal to it or a legitimate transition from pending.
  if (v4 && bound.schema !== null && bound.schema.evidenceSchemaVersion >= 2) {
    for (const f of captureLedgerFindings(capture.decisionState, bound)) findings.add(f);
  }
  // 6. Ledger agreement with the observation's verified interval.
  const agreement = checkCpmmSecurityLedgerAgreement(
    capture.observationSessionLedger ?? null,
    ledger,
  );
  for (const f of agreement.findings) findings.add(f);
  return {
    status: findings.size === 0 ? "VERIFIED" : "FAILED",
    findings: [...findings].sort(),
    stage4b,
    ledgerAgreement: agreement,
    ...(bound.schema?.responseDetectionPolicyId == null
      ? {}
      : { responseDetectionPolicyId: bound.schema.responseDetectionPolicyId }),
  };
}

/** The project-relative, forward-slash form of a source directory. */
export function cpmmActiveWindowRelativeDir(projectRoot: string, dir: string): string {
  return posix(path.relative(projectRoot, dir));
}

// ---------------------------------------------------------------------------------------------
// Q: combined paper qualification, computed on verification (Q contract §3-§7)
// ---------------------------------------------------------------------------------------------

type CpmmSecurityBinding = Awaited<ReturnType<typeof verifyCpmmSecurityEvidenceForBinding>>;

export type CpmmQualificationPart =
  | "LP"
  | "MINT_AUTHORITY"
  | "FREEZE_AUTHORITY"
  | "TOKEN_PROGRAM"
  /** T3 (version 4 only). */
  | "RUGCHECK"
  | "BUNDLER";
export type CpmmQualificationComponent = "LP_BATCH" | "MINT_ACCOUNT" | "RUGCHECK" | "BUNDLER";

/**
 * T3 §3.3: the five Gate 11 values recomputed from the sealed evidence at `D`, on `QUALIFIED`
 * only. Report-only: nothing calls Gate 11, no threshold is applied, nothing is admitted.
 */
export interface CpmmGate11Inputs {
  readonly source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D";
  readonly decisionTimeMs: number;
  readonly candidateMint: string;
  readonly rugScore: number;
  readonly hasDangerRisk: boolean;
  readonly top10HolderPct: number;
  readonly holdersCount: number;
  readonly bundlerPct: number;
  readonly bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED";
  readonly bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY";
  readonly requireVerifiedHolders: true;
  readonly thresholdsApplied: false;
  readonly strategyGateAdmitted: false;
}

/** Q §4: the typed inputs, from the result and Stage 4b verification of the same call. */
export interface CpmmQualificationProjection {
  readonly version: 1;
  readonly result: {
    readonly manifestVersion: 1 | 2 | 3 | 4 | 5 | null;
    readonly status: CpmmActiveWindowResultStatus;
    readonly codes: readonly string[];
    readonly manifestSha256: string | null;
    readonly outcome: string | null;
    readonly paperOnlyFlowEligible: boolean | null;
    readonly paperFlowEligibleAsOfDecision: boolean | null;
    readonly refusals: readonly string[] | null;
    readonly target: { readonly poolAddress: string; readonly candidateMint: string } | null;
    readonly decisionTimeMs: number | null;
    readonly enumeration: {
      readonly decidedAtMs: number;
      readonly cutoff: { readonly slot: number; readonly retrievedAtMs: number };
    } | null;
  };
  readonly security: {
    readonly role: "PRESENT" | "ABSENT" | "INVALID";
    readonly absenceReason: string | null;
    readonly check: CpmmActiveWindowSecurityCheck["status"];
    readonly recordedManifestSha256: string | null;
    readonly readManifestSha256: string | null;
    readonly integrity: "VERIFIED" | "FAILED" | null;
    readonly plan: {
      readonly target: { readonly poolAddress: string; readonly candidateMint: string };
      readonly decisionTimeMs: number;
      readonly minimumContextSlot: number;
    } | null;
    readonly contextAvailable: boolean;
    readonly scoped: {
      readonly status: "ESTABLISHED" | "NOT_ESTABLISHED";
      readonly reasons: readonly string[];
      readonly lpAndAuthoritiesSatisfied: boolean;
      /** RUGCHECK and BUNDLER only for version 4. */
      readonly parts: Readonly<
        Record<
          Exclude<CpmmQualificationPart, "RUGCHECK" | "BUNDLER">,
          CpmmQualificationPartView | null
        > &
          Partial<Record<"RUGCHECK" | "BUNDLER", CpmmQualificationPartView | null>>
      >;
      readonly contextSlots: { readonly lp: number | null; readonly mint: number | null };
      /** T3 (version 4 only): the recomputed requirement outcome. */
      readonly securityRequirementsComplete?: boolean;
      readonly requirementCodes?: readonly string[] | null;
    } | null;
    /** T3 (version 4 only): the recomputed provider values, `null` where absent. */
    readonly providerValues?: {
      readonly rugScore: number | null;
      readonly hasDangerRisk: boolean | null;
      readonly top10HolderPct: number | null;
      readonly holdersCount: number | null;
      readonly bundlerPct: number | null;
    } | null;
    /** RUGCHECK and BUNDLER only for version 4. */
    readonly components: Readonly<
      Record<"LP_BATCH" | "MINT_ACCOUNT", CpmmQualificationComponentView> &
        Partial<Record<"RUGCHECK" | "BUNDLER", CpmmQualificationComponentView>>
    > | null;
    readonly ownedTimingUndetermined: boolean;
  } | null;
}

export interface CpmmQualificationPartView {
  readonly status: string;
  readonly code: string | null;
  readonly ok: boolean;
  readonly basis: "FULL" | "METADATA";
}

export type CpmmQualificationComponentView = {
  readonly presence: "EXCHANGE" | "ABSENT";
  readonly absentReason: "DECLINED" | "NOT_REQUESTED" | null;
  readonly response: string | null;
  readonly recomputation: CpmmSecurityComponentStatus | null;
  readonly basis: "FULL" | "METADATA" | "PARTIAL" | null;
  readonly request: {
    readonly seq: number;
    readonly requestedIdentity: string;
    readonly jsonRpcId: number | string | null;
    readonly dispatchedAtMs: number;
    readonly completedAtMs: number | null;
    readonly httpStatus: number | null;
    readonly bodyComplete: boolean;
    readonly error: string | null;
    /** T3 (version 4 only): complete in the capture ledger read at D (§7.2). */
    readonly completedAtCapture?: boolean;
  } | null;
};

export type CpmmQualificationStatus =
  | "NOT_EVALUABLE"
  | "CONTRADICTED"
  | "NOT_QUALIFIED"
  | "REQUIREMENTS_UNDECIDED"
  | "QUALIFIED";
export type CpmmQualificationClass =
  | "VERIFICATION"
  | "CROSS_BUNDLE"
  | "FLOW_NOT_ELIGIBLE"
  | "EVIDENCE_MISSING"
  | "REQUIREMENT_FAILED"
  | "T3_OPEN";

/** Q §7: the report. Every flag stays literal `false`; nothing here is sealed. */
export interface CpmmCombinedQualification {
  readonly kind: "CPMM_COMBINED_PAPER_QUALIFICATION";
  readonly version: 1;
  readonly status: CpmmQualificationStatus;
  readonly primaryClass: CpmmQualificationClass | null;
  readonly reasons: readonly string[];
  readonly projection: CpmmQualificationProjection | null;
  /** T3 §3.3 (version 4 reports only): non-null only on `QUALIFIED`. */
  readonly gate11Inputs?: CpmmGate11Inputs | null;
  readonly provenance: {
    readonly eligibilityBasis: "VERIFIED_AFTER_CAPTURE";
    readonly answerAtDecisionTime: "NOT_AVAILABLE";
    readonly decisionTimeProvenanceEstablishedAfterSealing: false;
  };
  readonly flags: typeof CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS;
}

/** Q §6.4: how a Stage 4a part code counts. */
export type CpmmQualificationCodeClass =
  | "MISSING"
  | "LATE"
  | "SLOT_MISSING"
  | "SLOT_BEFORE_CUTOFF"
  | "UNUSABLE"
  | "REQUIREMENT";

const LATE_TRANSPORT = [
  "COMPLETED_AFTER_DECISION",
  "STALE_RETRIEVAL_EVIDENCE",
  "RETRIEVAL_TIMES_INVALID",
  "REQUEST_NOT_OK",
  "RESPONSE_INCOMPLETE",
  "INVALID_TRANSPORT_METADATA",
  "INVALID_REQUEST_METADATA",
] as const;
const ENVELOPE_UNUSABLE = [
  "RESPONSE_NOT_JSON",
  "JSON_RPC_VERSION_INVALID",
  "JSON_RPC_ID_MISSING",
  "JSON_RPC_ID_MISMATCH",
  "JSON_RPC_ERROR",
  "JSON_RPC_CONTRADICTORY_ERROR_AND_RESULT",
  "JSON_RPC_RESULT_MISSING",
  "FUTURE_DATED_EVIDENCE",
] as const;
/** T3 §2.4 row 9 for both providers. */
const PROVIDER_LATE = [
  "COMPLETED_AFTER_DECISION",
  "COMPLETION_TIME_MISSING",
  "STALE_RETRIEVAL_EVIDENCE",
  "RETRIEVAL_TIMES_INVALID",
  "REQUEST_NOT_OK",
  "RESPONSE_INCOMPLETE",
] as const;
/** T3 §2.4 row 13 for both providers (the wrapper and accepted-context refusals included). */
const PROVIDER_UNUSABLE = [
  "RESPONSE_NOT_JSON",
  "FUTURE_DATED_EVIDENCE",
  "RETRIEVAL_TIME_MISMATCH",
  "REQUEST_IDENTITY_MISMATCH",
  "INVALID_RETRIEVAL_TIME",
  "EVIDENCE_NOT_COPYABLE",
  "ACCEPTED_CONTEXT_THREW",
  "ACCEPTED_CONTEXT_INCONSISTENT",
  "ACCEPTED_CONTEXT_NOT_COPYABLE",
] as const;
const classes = (
  entries: readonly (readonly [readonly string[], CpmmQualificationCodeClass])[],
): Readonly<Record<string, CpmmQualificationCodeClass>> => {
  const out: Record<string, CpmmQualificationCodeClass> = {};
  for (const [codes, c] of entries) for (const code of codes) out[code] = c;
  return Object.freeze(out);
};

/**
 * Q §6.4: the closed table of Stage 4a part codes per component. A code outside the table (and
 * outside the prefixes below) is `UNCLASSIFIED`: unusable, never a pass and never a requirement
 * failure.
 */
export const CPMM_QUALIFICATION_CODE_CLASSES = Object.freeze({
  LP_BATCH: classes([
    [["EVIDENCE_MISSING", "NOT_EVALUATED", "LP_MINT_DERIVATION_FAILED"], "MISSING"],
    [LATE_TRANSPORT, "LATE"],
    [["CONTEXT_SLOT_INVALID"], "SLOT_MISSING"],
    [["CONTEXT_SLOT_BELOW_MINIMUM"], "SLOT_BEFORE_CUTOFF"],
    [
      [
        ...ENVELOPE_UNUSABLE,
        "REQUESTED_ACCOUNT_MISMATCH",
        "ACCOUNT_SET_INVALID",
        "EXECUTION_CONTEXT_PROHIBITED",
        "INVALID_TARGET",
        "INVALID_DECISION_TIME",
        "INVALID_MINIMUM_SLOT",
        "LP_RESULT_NOT_ACCEPTED",
        "AMM_LP_EVIDENCE_SUPPLIED",
        "LP_RESULT_NOT_GENUINE",
        "LP_MINT_PROGRAM_UNSUPPORTED",
        "LP_MINT_UNINITIALIZED",
        "LP_MINT_INITIALIZED_FLAG_INVALID",
        "LP_MINT_PARSER_DISAGREEMENT",
        "LP_SUPPLY_BELOW_BASELINE",
        "LP_SUPPLY_INCONSISTENT",
        "LP_NO_ISSUED_SUPPLY",
      ],
      "UNUSABLE",
    ],
    [
      [
        "LP_DECIMALS_MISMATCH",
        "LP_DECIMALS_UNEXPECTED",
        "LP_MINT_ADDRESS_NOT_CANONICAL",
        "LP_MINT_AUTHORITY_UNEXPECTED",
        "LP_MINT_FREEZE_AUTHORITY_PRESENT",
      ],
      "REQUIREMENT",
    ],
  ]),
  MINT_ACCOUNT: classes([
    [
      [
        "EVIDENCE_MISSING",
        "NOT_EVALUATED",
        "MINT_AUTHORITY_OMITTED",
        "FREEZE_AUTHORITY_OMITTED",
        "MINT_AUTHORITY_UNAVAILABLE",
        "FREEZE_AUTHORITY_UNAVAILABLE",
      ],
      "MISSING",
    ],
    [[...LATE_TRANSPORT, "COMPLETION_TIME_MISSING"], "LATE"],
    [["CONTEXT_SLOT_INVALID"], "SLOT_MISSING"],
    [
      [
        ...ENVELOPE_UNUSABLE,
        "MINT_ACCOUNT_NOT_FOUND",
        "MINT_ACCOUNT_EXECUTABLE",
        "MINT_ACCOUNT_STRUCTURE_INVALID",
        "SOLANA_RPC_INVALID_RESPONSE",
        "SOLANA_RPC_NOT_FOUND",
        "SOLANA_RPC_PARSE_FAILED",
        "SOLANA_RPC_UNSUPPORTED_OWNER",
        "RAW_PARSED_INFO_UNAVAILABLE",
        "INVALID_RETRIEVAL_TIME",
        "REQUEST_IDENTITY_MISMATCH",
        "RETRIEVAL_TIME_MISMATCH",
        "EVIDENCE_NOT_COPYABLE",
        "ACCEPTED_CONTEXT_THREW",
        "ACCEPTED_CONTEXT_INCONSISTENT",
        "ACCEPTED_CONTEXT_NOT_COPYABLE",
        "MINT_AUTHORITY_MALFORMED",
        "FREEZE_AUTHORITY_MALFORMED",
      ],
      "UNUSABLE",
    ],
    [
      ["MINT_AUTHORITY_ACTIVE", "FREEZE_AUTHORITY_ACTIVE", "UNSUPPORTED_TOKEN_PROGRAM"],
      "REQUIREMENT",
    ],
  ]),
  // T3 §2.4: no provider code is a requirement failure.
  RUGCHECK: classes([
    [["EVIDENCE_MISSING", "NOT_EVALUATED"], "MISSING"],
    [PROVIDER_LATE, "LATE"],
    [
      [
        ...PROVIDER_UNUSABLE,
        "PAYLOAD_MINT_MISSING",
        "PAYLOAD_MINT_MISMATCH",
        "VALIDATION_REJECTED",
      ],
      "UNUSABLE",
    ],
  ]),
  BUNDLER: classes([
    [["EVIDENCE_MISSING", "NOT_EVALUATED"], "MISSING"],
    [PROVIDER_LATE, "LATE"],
    [PROVIDER_UNUSABLE, "UNUSABLE"],
  ]),
});
/** T3 §2.4: provider codes with a detail after the colon; all unusable. */
export const CPMM_QUALIFICATION_PROVIDER_CODE_PREFIXES: readonly string[] = Object.freeze([
  "PARSE_FAILED:",
  "ADAPTER_REJECTED:",
]);

/** Q §6.4: LP codes that carry a detail after the colon (an account position, a field, a parser category); all unusable. */
export const CPMM_QUALIFICATION_LP_CODE_PREFIXES: readonly string[] = Object.freeze([
  "ACCOUNT_NOT_FOUND:",
  "ACCOUNT_STRUCTURE_INVALID:",
  "ACCOUNT_EXECUTABLE:",
  "ACCOUNT_DATA_ENCODING_INVALID:",
  "ACCOUNT_DATA_NONCANONICAL:",
  "ACCOUNT_LENGTH_INVALID:",
  "ACCOUNT_SPACE_MISMATCH:",
  "POOL_STATE_REFUSED:",
  "LP_MINT_COPTION_TAG_INVALID:",
  "LP_MINT_PARSE_FAILED:",
  "LP_BINDING_MISMATCH:",
]);

/** The class of one part code; `null` when the code is outside the closed table. */
export function cpmmQualificationCodeClass(
  component: CpmmQualificationComponent,
  code: string,
): CpmmQualificationCodeClass | null {
  const table: Readonly<Record<string, CpmmQualificationCodeClass>> =
    CPMM_QUALIFICATION_CODE_CLASSES[component];
  if (Object.prototype.hasOwnProperty.call(table, code)) return table[code]!;
  if (
    component === "LP_BATCH" &&
    CPMM_QUALIFICATION_LP_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
  ) {
    return "UNUSABLE";
  }
  if (
    (component === "RUGCHECK" || component === "BUNDLER") &&
    CPMM_QUALIFICATION_PROVIDER_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
  ) {
    return "UNUSABLE";
  }
  return null;
}

const Q_PROVENANCE = Object.freeze({
  eligibilityBasis: "VERIFIED_AFTER_CAPTURE" as const,
  answerAtDecisionTime: "NOT_AVAILABLE" as const,
  decisionTimeProvenanceEstablishedAfterSealing: false as const,
});

function deepFreezeQ<T>(v: T): T {
  if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreezeQ((v as Record<string, unknown>)[k]);
  }
  return v;
}

const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const boolOrNull = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const intOrNullQ = (v: unknown): number | null => (isInt(v) ? v : null);

function targetOf(v: unknown): { poolAddress: string; candidateMint: string } | null {
  const pool = own(v, "poolAddress");
  const mint = own(v, "candidateMint");
  return typeof pool === "string" && typeof mint === "string"
    ? { poolAddress: pool, candidateMint: mint }
    : null;
}

const Q_PARTS: readonly (readonly [CpmmQualificationPart, string, "satisfied" | "passed"])[] = [
  ["LP", "lp", "satisfied"],
  ["MINT_AUTHORITY", "mintAuthority", "passed"],
  ["FREEZE_AUTHORITY", "freezeAuthority", "passed"],
  ["TOKEN_PROGRAM", "tokenProgram", "passed"],
];
const Q_COMPONENTS: readonly CpmmQualificationComponent[] = ["LP_BATCH", "MINT_ACCOUNT"];
/** T3 (version 4): the provider parts and components, after the V3 ones. */
const Q_PROVIDER_PARTS: readonly (readonly [CpmmQualificationPart, string, "available"])[] = [
  ["RUGCHECK", "rugCheck", "available"],
  ["BUNDLER", "bundler", "available"],
];
const Q_COMPONENTS_V4: readonly CpmmQualificationComponent[] = [
  "LP_BATCH",
  "MINT_ACCOUNT",
  "RUGCHECK",
  "BUNDLER",
];
const PARTS_OF: Readonly<Record<CpmmQualificationComponent, readonly CpmmQualificationPart[]>> = {
  LP_BATCH: ["LP"],
  MINT_ACCOUNT: ["MINT_AUTHORITY", "FREEZE_AUTHORITY", "TOKEN_PROGRAM"],
  RUGCHECK: ["RUGCHECK"],
  BUNDLER: ["BUNDLER"],
};

/** Q §4: the projection, from this call's return values and capture only (no read). */
function buildCpmmQualificationProjection(
  final: {
    readonly status: CpmmActiveWindowResultStatus;
    readonly codes: readonly string[];
    readonly manifestSha256: string | null;
    readonly outcome: unknown;
  },
  recomputed: CpmmActiveWindowVerifiedSection | null,
  capture: CoreCapture,
  check: CpmmActiveWindowSecurityCheck | null,
): CpmmQualificationProjection {
  const manifest = capture.manifest;
  const version = capture.manifestVersion ?? null;
  const section = capture.section ?? null;
  const consistent = section?.decisionStateChecks?.status === "CONSISTENT";
  const state = capture.decisionState;
  const en = own(state, "enumeration");
  const decidedAtMs = own(en, "decidedAtMs");
  const cutoffSlot = get(en, "cutoff", "slot");
  const cutoffAt = get(en, "cutoff", "retrievedAtMs");
  const role = own(manifest, "security");
  const roleValid = securityRoleValid(role);
  const r = roleValid ? (role as CpmmActiveWindowSecurityRole) : null;
  const bound = capture.bound ?? null;
  const v = bound?.verification ?? null;
  const scoped = v?.scoped ?? null;
  const retention = v?.retention.components ?? null;
  const recomputation = v?.recomputation.components ?? null;
  const owned = (c: CpmmQualificationComponent) =>
    bound?.ledger?.entries.find((e) => e.ownership === "OWNED" && e.component === c) ?? null;
  // T3: version 4 adds the provider parts and components, capture-ledger completion and the
  // recomputed provider values; versions 1 to 3 build exactly the projection they built before.
  // V5: the inherited V4 parts and components, unchanged.
  const v4 = version === 4 || version === 5;
  const qParts = v4 ? [...Q_PARTS, ...Q_PROVIDER_PARTS] : Q_PARTS;
  const qComponents = v4 ? Q_COMPONENTS_V4 : Q_COMPONENTS;
  const captureLedger = v4 ? (bound?.schema?.captureLedger ?? null) : null;
  const decisionAt = bound?.plan?.decisionTimeMs ?? null;
  const completedAtCapture = (seq: number): boolean => {
    const c = captureLedger?.find((e) => e.seq === seq);
    return (
      c !== undefined &&
      c.completedAtMs !== null &&
      decisionAt !== null &&
      c.completedAtMs <= decisionAt
    );
  };
  const recomputedClaim = v4 ? (v?.recomputation.recomputed ?? null) : null;
  const metric = (part: string, key: string): unknown =>
    key === "bundlerPct"
      ? own(own(recomputedClaim, part), key)
      : own(own(own(recomputedClaim, part), "metrics"), key);
  const finiteOrNull = (x: unknown): number | null =>
    typeof x === "number" && Number.isFinite(x) ? x : null;
  const projection: CpmmQualificationProjection = {
    version: 1,
    result: {
      manifestVersion:
        version === 1 || version === 2 || version === 3 || version === 4 || version === 5
          ? version
          : null,
      status: final.status,
      codes: [...final.codes],
      manifestSha256: final.manifestSha256,
      outcome: strOrNull(final.outcome),
      paperOnlyFlowEligible: boolOrNull(own(manifest, "paperOnlyFlowEligible")),
      paperFlowEligibleAsOfDecision: recomputed?.paperFlowEligibleAsOfDecision ?? null,
      refusals: recomputed === null ? null : [...recomputed.refusals],
      target: targetOf(own(section?.reconciliation, "pool")),
      decisionTimeMs: consistent ? intOrNullQ(own(state, "decisionTimeMs")) : null,
      enumeration:
        consistent && isInt(decidedAtMs) && isInt(cutoffSlot) && isInt(cutoffAt)
          ? { decidedAtMs, cutoff: { slot: cutoffSlot, retrievedAtMs: cutoffAt } }
          : null,
    },
    security:
      check === null
        ? null
        : {
            role: r === null ? "INVALID" : r.status,
            absenceReason: r?.status === "ABSENT" ? r.reason : null,
            check: check.status,
            recordedManifestSha256: r?.status === "PRESENT" ? r.manifestSha256 : null,
            readManifestSha256: bound?.manifestSha256 ?? null,
            integrity: v?.integrity.status ?? null,
            plan: bound?.plan ?? null,
            contextAvailable: bound !== null && bound.context !== null,
            scoped:
              scoped === null
                ? null
                : {
                    status: scoped.status,
                    reasons: [...scoped.reasons],
                    lpAndAuthoritiesSatisfied: scoped.lpAndAuthoritiesSatisfied,
                    parts: Object.fromEntries(
                      qParts.map(([name, key, okKey]) => {
                        const part = own(scoped, key);
                        return [
                          name,
                          isRec(part)
                            ? {
                                status: String(part.status),
                                code: strOrNull(part.code),
                                ok: part[okKey] === true,
                                basis: part.basis === "METADATA" ? "METADATA" : "FULL",
                              }
                            : null,
                        ];
                      }),
                    ) as NonNullable<
                      NonNullable<CpmmQualificationProjection["security"]>["scoped"]
                    >["parts"],
                    contextSlots: {
                      lp: scoped.slots.lpContextSlot,
                      mint: scoped.slots.mintContextSlot,
                    },
                    ...(v4
                      ? {
                          securityRequirementsComplete: scoped.securityRequirementsComplete,
                          requirementCodes:
                            scoped.requirementCodes === undefined ||
                            scoped.requirementCodes === null
                              ? null
                              : [...scoped.requirementCodes],
                        }
                      : {}),
                  },
            ...(v4
              ? {
                  providerValues:
                    recomputedClaim === null
                      ? null
                      : {
                          rugScore: finiteOrNull(metric("rugCheck", "rugScore")),
                          hasDangerRisk: boolOrNull(metric("rugCheck", "hasDangerRisk")),
                          top10HolderPct: finiteOrNull(metric("rugCheck", "top10HolderPct")),
                          holdersCount: finiteOrNull(metric("rugCheck", "holdersCount")),
                          bundlerPct: finiteOrNull(metric("bundler", "bundlerPct")),
                        },
                }
              : {}),
            components:
              retention === null
                ? null
                : (Object.fromEntries(
                    qComponents.map((c) => {
                      const kept = own(retention, c);
                      const rc = recomputation?.[c] ?? null;
                      const entry = owned(c);
                      const reason = own(kept, "reason");
                      return [
                        c,
                        {
                          presence: own(kept, "presence") === "EXCHANGE" ? "EXCHANGE" : "ABSENT",
                          absentReason:
                            reason === "DECLINED" || reason === "NOT_REQUESTED" ? reason : null,
                          response: strOrNull(own(kept, "response")),
                          recomputation: rc?.status ?? null,
                          basis: rc?.basis ?? null,
                          request:
                            entry === null || entry.ownership !== "OWNED"
                              ? null
                              : {
                                  seq: entry.seq,
                                  requestedIdentity: entry.requestedIdentity,
                                  jsonRpcId: entry.jsonRpcId,
                                  dispatchedAtMs: entry.dispatchedAtMs,
                                  completedAtMs: entry.completedAtMs,
                                  httpStatus: entry.httpStatus,
                                  bodyComplete: entry.bodyComplete,
                                  error: entry.error,
                                  ...(v4
                                    ? { completedAtCapture: completedAtCapture(entry.seq) }
                                    : {}),
                                },
                        },
                      ];
                    }),
                  ) as NonNullable<
                    NonNullable<CpmmQualificationProjection["security"]>["components"]
                  >),
            ownedTimingUndetermined:
              v?.transport.missingTiming.some((m) => m.ownedInvolved === true) ?? false,
          },
  };
  return deepFreezeQ(JSON.parse(JSON.stringify(projection)) as CpmmQualificationProjection);
}

/**
 * V5 (contract §9): Q for a version 5 result is the V4 classifier applied unchanged to the V5
 * projection, whose parts and components are the inherited V4 ones. The classifier itself keeps
 * row 1 exactly as reviewed (versions 3 and 4); this entry evaluates a version 5 projection under
 * the version 4 rules and reports the true projection (`manifestVersion` 5). Versions 1 to 4 go
 * to the classifier directly, so their reports are unchanged.
 */
export function classifyCpmmQualificationForProfile(
  p: CpmmQualificationProjection,
): CpmmCombinedQualification {
  if (p.result.manifestVersion !== 5) return classifyCpmmCombinedQualification(p);
  const asV4 = deepFreezeQ(
    JSON.parse(
      JSON.stringify({ ...p, result: { ...p.result, manifestVersion: 4 } }),
    ) as CpmmQualificationProjection,
  );
  const r = classifyCpmmCombinedQualification(asV4);
  return deepFreezeQ(
    JSON.parse(JSON.stringify({ ...r, projection: p })) as CpmmCombinedQualification,
  );
}

function qualificationReport(
  status: CpmmQualificationStatus,
  primaryClass: CpmmQualificationClass | null,
  reasons: Iterable<string>,
  projection: CpmmQualificationProjection | null,
  gate11Inputs: CpmmGate11Inputs | null = null,
): CpmmCombinedQualification {
  return deepFreezeQ({
    kind: "CPMM_COMBINED_PAPER_QUALIFICATION" as const,
    version: 1 as const,
    status,
    primaryClass,
    reasons: [...new Set(reasons)].sort(),
    projection,
    // T3 §3.3: version 4 reports carry the field, null unless QUALIFIED; versions 1-3 never do.
    ...(projection?.result.manifestVersion === 4
      ? { gate11Inputs: status === "QUALIFIED" ? gate11Inputs : null }
      : {}),
    provenance: { ...Q_PROVENANCE },
    flags: { ...CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS },
  });
}

function qualificationThrew(): CpmmCombinedQualification {
  return qualificationReport("NOT_EVALUABLE", "VERIFICATION", ["Q_THREW"], null);
}

const SCOPE_REASONS_COVERED: ReadonlySet<string> = new Set([
  "TIMING_MISSING",
  "LP_EVIDENCE_UNAVAILABLE",
  "MINT_EVIDENCE_UNAVAILABLE",
  "COMPONENT_NOT_REPRODUCED",
]);

/**
 * Q §6: the outcome and precedence table, over the projection alone. Pure; never throws on a
 * projection built by this module. Version 3: `QUALIFIED` is unreachable (row 15 is the best).
 * Version 4 (T3 §2.5): the provider components join rows 5 to 14, row 15 does not apply and
 * row 16 is `QUALIFIED` with `gate11Inputs`.
 */
export function classifyCpmmCombinedQualification(
  p: CpmmQualificationProjection,
): CpmmCombinedQualification {
  const res = p.result;
  const report = (
    status: CpmmQualificationStatus,
    cls: CpmmQualificationClass | null,
    reasons: Iterable<string>,
  ) => qualificationReport(status, cls, reasons, p);
  // Rows 1-3: verification. T3 §2.5: row 1 accepts versions 3 and 4.
  if (res.manifestVersion !== 3 && res.manifestVersion !== 4) {
    return report("NOT_EVALUABLE", "VERIFICATION", ["PROFILE_NOT_V3"]);
  }
  const v4 = res.manifestVersion === 4;
  const qComponents = v4 ? Q_COMPONENTS_V4 : Q_COMPONENTS;
  if (res.status === "ANALYSIS_UNAVAILABLE") {
    return report("NOT_EVALUABLE", "VERIFICATION", ["ANALYSIS_UNAVAILABLE"]);
  }
  if (res.status !== "VERIFIED") {
    return report("NOT_EVALUABLE", "VERIFICATION", [
      `RESULT_NOT_VERIFIED:${res.status}`,
      ...res.codes,
    ]);
  }
  const sec = p.security;
  if (sec === null)
    return report("NOT_EVALUABLE", "VERIFICATION", ["PROJECTION_INCOMPLETE:security"]);
  if (sec.role === "INVALID" || (sec.role === "PRESENT" && sec.check !== "VERIFIED")) {
    return report("NOT_EVALUABLE", "VERIFICATION", [`RESULT_NOT_VERIFIED:SECURITY_${sec.check}`]);
  }
  const D = res.decisionTimeMs;
  // Row 4: the fields the cross-bundle checks need, for a PRESENT role.
  if (sec.role === "PRESENT") {
    const missing = [
      ...(res.target === null ? ["target"] : []),
      ...(D === null ? ["decisionTimeMs"] : []),
      ...(res.enumeration === null ? ["enumeration"] : []),
      ...(sec.plan === null ? ["plan"] : []),
      ...(sec.components === null ? ["components"] : []),
      ...(sec.scoped === null ? ["scoped"] : []),
    ];
    if (missing.length > 0) {
      return report(
        "NOT_EVALUABLE",
        "VERIFICATION",
        missing.map((f) => `PROJECTION_INCOMPLETE:${f}`),
      );
    }
    // Row 5: cross-bundle contradictions.
    const target = res.target!;
    const plan = sec.plan!;
    const en = res.enumeration!;
    const components = sec.components!;
    const contradictions: string[] = [];
    if (plan.target.poolAddress !== target.poolAddress) contradictions.push("TARGET_MISMATCH:POOL");
    if (plan.target.candidateMint !== target.candidateMint) {
      contradictions.push("TARGET_MISMATCH:MINT");
    }
    const lpRequest = components.LP_BATCH.request;
    const mintRequest = components.MINT_ACCOUNT.request;
    if (lpRequest !== null && lpRequest.requestedIdentity !== target.poolAddress) {
      contradictions.push("TARGET_MISMATCH:LP_REQUEST");
    }
    if (mintRequest !== null && mintRequest.requestedIdentity !== target.candidateMint) {
      contradictions.push("TARGET_MISMATCH:MINT_REQUEST");
    }
    // T3: both provider requests name the candidate mint.
    if (v4) {
      for (const c of ["RUGCHECK", "BUNDLER"] as const) {
        const req = components[c]?.request ?? null;
        if (req !== null && req.requestedIdentity !== target.candidateMint) {
          contradictions.push(`TARGET_MISMATCH:${c}_REQUEST`);
        }
      }
    }
    if (plan.decisionTimeMs !== D) contradictions.push("DECISION_TIME_MISMATCH");
    if (plan.minimumContextSlot !== en.cutoff.slot) contradictions.push("SLOT_FLOOR_MISMATCH");
    for (const c of qComponents) {
      const req = components[c]?.request ?? null;
      if (req !== null && (req.dispatchedAtMs < en.decidedAtMs || req.dispatchedAtMs > D!)) {
        contradictions.push(`SECURITY_DISPATCH_OUTSIDE_DECISION:${c}`);
      }
    }
    if (contradictions.length > 0) return report("CONTRADICTED", "CROSS_BUNDLE", contradictions);
  }

  // Rows 6-14: every reason is collected.
  const flow: string[] = [];
  const evidence: string[] = [];
  const requirement: string[] = [];
  if (
    res.outcome !== "DECIDED_PAPER_FLOW_ELIGIBLE" ||
    res.paperOnlyFlowEligible !== true ||
    res.paperFlowEligibleAsOfDecision !== true
  ) {
    flow.push("FLOW_NOT_ELIGIBLE", ...(res.refusals ?? []));
  }
  if (sec.role === "ABSENT") {
    evidence.push(`MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:${sec.absenceReason ?? "UNKNOWN"}`);
  } else {
    const components = sec.components!;
    const scoped = sec.scoped!;
    const cutoff = res.enumeration!.cutoff.slot;
    for (const c of qComponents) {
      const comp = components[c];
      const before = evidence.length;
      if (comp === undefined) {
        evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:NOT_PROJECTED`);
        continue;
      }
      // Row 8: absent.
      if (comp.presence === "ABSENT") {
        evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:${comp.absentReason ?? "NOT_REQUESTED"}`);
      } else {
        // Row 9: late or unread, from the owned ledger entry.
        const req = comp.request;
        if (req === null) evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:NO_LEDGER_ENTRY`);
        else {
          // T3 §7.2 (version 4): completion is decided by the capture ledger read at D.
          if (
            req.completedAtMs === null ||
            req.completedAtMs > D! ||
            (v4 && req.completedAtCapture !== true)
          ) {
            evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:NOT_COMPLETE_BY_D`);
          }
          if (req.error !== null)
            evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:ERROR:${req.error}`);
          if (!req.bodyComplete) evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:BODY_NOT_READ`);
        }
        // Row 10: a body the bundle does not hold. T3 §2.4 (version 4): a withheld provider body is
        // row 10 whatever the recomputation basis (a streamed overflow is decided from metadata).
        // T3 revision 4 §6: so is a redacted provider body; only an ORIGINAL one can qualify.
        if (
          comp.basis === "PARTIAL" ||
          (v4 &&
            (c === "RUGCHECK" || c === "BUNDLER") &&
            (comp.response === "WITHHELD" || comp.response === "REDACTED"))
        ) {
          evidence.push(
            comp.response === "WITHHELD" || comp.response === "REDACTED"
              ? `MISSING_REQUIRED_EVIDENCE:${c}:BODY_WITHHELD`
              : `MISSING_REQUIRED_EVIDENCE:${c}:BODY_UNAVAILABLE`,
          );
        }
      }
      // Row 13: an unreproduced component, when nothing above explains it.
      if (evidence.length === before && comp.recomputation !== "REPRODUCED") {
        evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:${comp.recomputation ?? "NOT_EVALUATED"}`);
      }
      // Row 12: slot values (only a slot that is present; a missing one comes from its code). Only
      // the LP batch and the mint account carry a context slot; a provider has no cutoff slot.
      const slotted = c === "LP_BATCH" || c === "MINT_ACCOUNT";
      const slot = !slotted
        ? null
        : c === "LP_BATCH"
          ? scoped.contextSlots.lp
          : scoped.contextSlots.mint;
      if (slot !== null && slot < cutoff) evidence.push(`EVIDENCE_BEFORE_CUTOFF:${c}`);
      // Part codes (rows 9, 12, 13), and the candidates for row 14.
      const negatives: string[] = [];
      for (const name of PARTS_OF[c]) {
        const part = scoped.parts[name];
        if (part === null || part === undefined) continue;
        const perPart = c === "MINT_ACCOUNT" && part.status !== "UNAVAILABLE";
        const key = perPart ? name : c;
        if (part.code === null) {
          if (part.ok) continue;
          if (name === "LP" && part.status === "BELOW_THRESHOLD") {
            if (part.basis === "FULL") negatives.push("REQUIREMENT_FAILED:LP:BELOW_THRESHOLD");
            else evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:${part.basis}`);
          } else {
            evidence.push(`EVIDENCE_UNUSABLE:${key}:UNCLASSIFIED:${part.status}`);
          }
          continue;
        }
        const cls = cpmmQualificationCodeClass(c, part.code);
        // Row 8 already reports an absent component's missing evidence once.
        if (cls === "MISSING" && comp.presence === "ABSENT") continue;
        if (cls === "MISSING" || cls === "LATE") {
          evidence.push(`MISSING_REQUIRED_EVIDENCE:${key}:${part.code}`);
        } else if (cls === "SLOT_MISSING" && slotted) {
          evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:CONTEXT_SLOT`);
        } else if (cls === "SLOT_BEFORE_CUTOFF" && slotted) {
          evidence.push(`EVIDENCE_BEFORE_CUTOFF:${c}`);
        } else if (cls === "UNUSABLE") {
          evidence.push(`EVIDENCE_UNUSABLE:${key}:${part.code}`);
        } else if (cls === "REQUIREMENT") {
          if (part.basis === "FULL") negatives.push(`REQUIREMENT_FAILED:${name}:${part.code}`);
          else evidence.push(`MISSING_REQUIRED_EVIDENCE:${c}:${part.basis}`);
        } else {
          evidence.push(`EVIDENCE_UNUSABLE:${key}:UNCLASSIFIED:${part.code}`);
        }
      }
      // T3 §2.4 row 13: a provider required field that is absent (the requirement codes are only
      // present when both providers reproduced; an unavailable provider is reported by its part).
      if (v4 && (c === "RUGCHECK" || c === "BUNDLER")) {
        for (const code of scoped.requirementCodes ?? []) {
          const m = /^REQUIRED_FIELD_MISSING:(RUGCHECK|BUNDLER):(.+)$/.exec(code);
          if (m !== null && m[1] === c) {
            evidence.push(`EVIDENCE_UNUSABLE:${c}:REQUIRED_FIELD_MISSING:${m[2]}`);
          }
        }
      }
      // Row 14: an established negative, only for a reproduced component with no row 8-13 reason.
      if (evidence.length === before && comp.recomputation === "REPRODUCED") {
        requirement.push(...negatives);
      }
    }
    // Row 11.
    if (sec.ownedTimingUndetermined) evidence.push("MISSING_REQUIRED_EVIDENCE:TIMING_UNDETERMINED");
    // Row 13: scoped reasons not explained by a component.
    for (const reason of scoped.reasons) {
      if (!SCOPE_REASONS_COVERED.has(reason)) {
        evidence.push(`MISSING_REQUIRED_EVIDENCE:SCOPE:${reason}`);
      }
    }
    // Row 13 (version 4): a requirement code no component explains.
    if (v4) {
      for (const code of scoped.requirementCodes ?? []) {
        if (
          !/^REQUIRED_FIELD_MISSING:(RUGCHECK|BUNDLER):/.test(code) &&
          !/^REQUIRED_COMPONENT_UNAVAILABLE:(RUGCHECK|BUNDLER)$/.test(code)
        ) {
          evidence.push(`EVIDENCE_UNUSABLE:SCOPE:UNCLASSIFIED:${code}`);
        }
      }
    }
  }
  if (flow.length + evidence.length + requirement.length > 0) {
    const primary: CpmmQualificationClass =
      flow.length > 0
        ? "FLOW_NOT_ELIGIBLE"
        : evidence.length > 0
          ? "EVIDENCE_MISSING"
          : "REQUIREMENT_FAILED";
    return report("NOT_QUALIFIED", primary, [...flow, ...evidence, ...requirement]);
  }
  // Rows 15-16: the best outcome needs the binding context.
  const scoped = sec.scoped!;
  const allOk = (v4 ? [...Q_PARTS, ...Q_PROVIDER_PARTS] : Q_PARTS).every(
    ([name]) => scoped.parts[name]?.ok === true,
  );
  if (v4) {
    // T3 §2.5 row 16: no row 15; QUALIFIED with the recomputed Gate 11 inputs (§3.3).
    const values = sec.providerValues ?? null;
    const gate11 =
      values !== null &&
      res.target !== null &&
      D !== null &&
      values.rugScore !== null &&
      values.hasDangerRisk !== null &&
      values.top10HolderPct !== null &&
      values.holdersCount !== null &&
      values.bundlerPct !== null
        ? {
            source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D" as const,
            decisionTimeMs: D,
            candidateMint: res.target.candidateMint,
            rugScore: values.rugScore,
            hasDangerRisk: values.hasDangerRisk,
            top10HolderPct: values.top10HolderPct,
            holdersCount: values.holdersCount,
            bundlerPct: values.bundlerPct,
            bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED" as const,
            bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY" as const,
            requireVerifiedHolders: true as const,
            thresholdsApplied: false as const,
            strategyGateAdmitted: false as const,
          }
        : null;
    if (
      sec.role === "PRESENT" &&
      scoped.status === "ESTABLISHED" &&
      sec.contextAvailable &&
      scoped.lpAndAuthoritiesSatisfied &&
      scoped.securityRequirementsComplete === true &&
      allOk &&
      gate11 !== null
    ) {
      return qualificationReport("QUALIFIED", null, [], p, gate11);
    }
    return report("NOT_QUALIFIED", "EVIDENCE_MISSING", [
      ...(scoped.status !== "ESTABLISHED"
        ? ["MISSING_REQUIRED_EVIDENCE:SCOPE:NOT_ESTABLISHED"]
        : []),
      ...(sec.contextAvailable ? [] : ["MISSING_REQUIRED_EVIDENCE:SCOPE:CONTEXT_UNAVAILABLE"]),
      ...(scoped.lpAndAuthoritiesSatisfied && allOk && scoped.securityRequirementsComplete === true
        ? []
        : ["MISSING_REQUIRED_EVIDENCE:SCOPE:NOT_SATISFIED"]),
      ...(gate11 === null ? ["MISSING_REQUIRED_EVIDENCE:SCOPE:GATE11_INPUTS_INCOMPLETE"] : []),
      ...(sec.role === "PRESENT" ? [] : ["MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:NOT_PRESENT"]),
    ]);
  }
  if (
    sec.role === "PRESENT" &&
    scoped.status === "ESTABLISHED" &&
    sec.contextAvailable &&
    scoped.lpAndAuthoritiesSatisfied &&
    allOk
  ) {
    return report("REQUIREMENTS_UNDECIDED", "T3_OPEN", [
      "REQUIREMENT_UNDECIDED:BUNDLER",
      "REQUIREMENT_UNDECIDED:RUGCHECK",
    ]);
  }
  // No row applies: never a pass.
  return report("NOT_QUALIFIED", "EVIDENCE_MISSING", [
    ...(scoped.status !== "ESTABLISHED" ? ["MISSING_REQUIRED_EVIDENCE:SCOPE:NOT_ESTABLISHED"] : []),
    ...(sec.contextAvailable ? [] : ["MISSING_REQUIRED_EVIDENCE:SCOPE:CONTEXT_UNAVAILABLE"]),
    ...(scoped.lpAndAuthoritiesSatisfied && allOk
      ? []
      : ["MISSING_REQUIRED_EVIDENCE:SCOPE:NOT_SATISFIED"]),
    ...(sec.role === "PRESENT" ? [] : ["MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:NOT_PRESENT"]),
  ]);
}
