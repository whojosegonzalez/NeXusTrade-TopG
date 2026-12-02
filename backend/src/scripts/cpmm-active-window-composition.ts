/**
 * Step 7: one bounded, active-only CPMM observation composing acquisition, witnessed history,
 * reconciliation and the paper-only flow policy (contract
 * docs/research-planning/cpmm-active-window-composition-step7-contract.md). Offline and unwired: no
 * CLI, environment, credential file, default endpoint or provider. Every endpoint, fetch, WebSocket
 * constructor, clock, timer and signal is injected and passed to the accepted run core unchanged.
 *
 * The runtime decision fixes D (one guarded clock read while the epoch is open) and captures a
 * decision-state snapshot; it makes no eligibility claim. Eligibility exists only as a fact
 * verified after capture, by the accepted evaluators at exactly D, after every bundle is sealed.
 * Nothing is retried, rerun, backfilled, extended or resealed. All qualification and admission
 * flags stay literal false, and there are no entries, orders or positions.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { types as utilTypes } from "node:util";
import type { CpmmOwnerQueueTransition } from "../candidate-scanner/CpmmPoolConnectionOwner.js";
import {
  CpmmWitnessedHistoryCollector,
  type CpmmHistoryOperationResult,
} from "../candidate-scanner/CpmmWitnessedHistory.js";
import type {
  PaperRequestSession,
  PaperRequestSessionTimers,
} from "../candidate-scanner/PaperRequestSession.js";
import { CPMM_WINDOW_SCOPED_FAILURES } from "../candidate-scanner/CpmmWindowPlacement.js";
import {
  CPMM_HISTORY_COMPONENT_VERSION_KEYS,
  CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS,
  sealCpmmHistoryEvidence,
} from "./cpmm-history-evidence.js";
import { CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS } from "./cpmm-pool-observation.js";
import {
  runCpmmPoolObservation,
  type CpmmObservationRunLimits,
  type CpmmObservationRunOptions,
  type CpmmObservationRunResult,
  type CpmmRunBeforeObservationContext,
  type CpmmRunDuringObservationContext,
  type CpmmRunHistoryDirs,
} from "./cpmm-pool-observation-run.js";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS,
  computeCpmmActiveWindowVerification,
  cpmmActiveWindowContradicts,
  cpmmActiveWindowDecidedOutcome,
  cpmmActiveWindowRelativeDir,
  sealCpmmActiveWindowResult,
  verifyCpmmActiveWindowResult,
  type CpmmActiveWindowAbsenceReason,
  type CpmmActiveWindowHistoryRole,
  type CpmmActiveWindowOutcome,
  type CpmmActiveWindowResultVerification,
  type CpmmActiveWindowSourceRole,
  type CpmmActiveWindowVerifiedSection,
  type SealCpmmActiveWindowResult,
} from "./cpmm-active-window-result-evidence.js";

// ---------------------------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------------------------

/** Contract §3 and §11 (K3, K4): fixed, not configurable. */
export const CPMM_ACTIVE_WINDOW_CONSTANTS = Object.freeze({
  windowMs: 60_000,
  warmUpMarginMs: 5_000,
  postDecisionMarginMs: 10_000,
  decisionPollMs: 100,
  maxDecisionAgeMs: 15_000,
  enumerationMs: 30_000,
  /** The bootstrap hook bound (10,000 ms deadline plus 5,000 ms cleanup). */
  bootstrapHookMs: 15_000,
  /** The composition's own bounded post-run wait for an unsettled history operation (§8.3). */
  postRunSettleMs: 5_000,
  /** Acquisition 2, bootstrap 1, enumeration at most 5. */
  reservedAttempts: 8,
});

const deepFreeze = <T>(v: T): T => {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1" as const;
/**
 * Contract §5.3, retained for offline planning only; not approved for live use. The extended
 * observation profile with exactly two changes: a 365,000 ms session lifetime (the bootstrap hook
 * bound added) and 22 tracked signatures (30 − (2 + 1 + 5)). The existing profiles are unchanged.
 */
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1: CpmmObservationRunLimits = deepFreeze(
  (() => {
    const p = clone(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS) as {
      session: { lifetimeMs: number };
      adapter: { maxTrackedSignatures: number };
    };
    p.session.lifetimeMs = 365_000;
    p.adapter.maxTrackedSignatures = 22;
    return p as unknown as CpmmObservationRunLimits;
  })(),
);

export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2" as const;
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2: CpmmObservationRunLimits = deepFreeze({
  ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
  owner: { ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1.owner, maxRetainedUnprocessed: 16 },
  pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 128 },
});

/**
 * Contract §5.2: the joint relations a profile must meet; every failing code is returned (empty
 * when the profile fits). Pure; never throws.
 */
export function checkCpmmActiveWindowProfile(limits: unknown): string[] {
  try {
    const l = limits as CpmmObservationRunLimits;
    const o = l.owner;
    const s = l.session;
    const ints = [
      s.lifetimeMs,
      s.maxHttpAttempts,
      s.lanes.SOLANA_RPC.maxAttempts,
      l.acquisition.durationMs,
      o.observationMs,
      o.ackTimeoutMs,
      o.unsubscribeAckTimeoutMs,
      o.drainMs,
      o.cleanupTimeoutMs,
      l.adapter.maxTrackedSignatures,
    ];
    if (!ints.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
      return ["LIMITS_INVALID"];
    }
    const C = CPMM_ACTIVE_WINDOW_CONSTANTS;
    const ownerCeiling =
      o.observationMs + o.unsubscribeAckTimeoutMs + Math.max(o.drainMs, o.cleanupTimeoutMs);
    const codes: string[] = [];
    if (s.lifetimeMs < l.acquisition.durationMs + C.bootstrapHookMs + ownerCeiling + 5_000) {
      codes.push("PROFILE_INSUFFICIENT:LIFETIME");
    }
    if (
      o.observationMs <
      o.ackTimeoutMs +
        C.windowMs +
        C.warmUpMarginMs +
        C.enumerationMs +
        C.maxDecisionAgeMs +
        C.postDecisionMarginMs
    ) {
      codes.push("PROFILE_INSUFFICIENT:OBSERVATION");
    }
    if (
      s.maxHttpAttempts !== s.lanes.SOLANA_RPC.maxAttempts ||
      s.maxHttpAttempts < C.reservedAttempts + l.adapter.maxTrackedSignatures
    ) {
      codes.push("PROFILE_INSUFFICIENT:ALLOCATION");
    }
    return codes;
  } catch {
    return ["LIMITS_INVALID"];
  }
}

// ---------------------------------------------------------------------------------------------
// Decision-state snapshot (contract §4): captured once, provenance in process only
// ---------------------------------------------------------------------------------------------

const DECISION_STATES = new WeakSet<object>();

/** Membership only: never reads the value, never throws (contract §4.3). */
export function isCpmmActiveWindowDecisionState(value: unknown): boolean {
  return typeof value === "object" && value !== null && DECISION_STATES.has(value);
}

interface DecisionStateFields {
  readonly kind: "CPMM_ACTIVE_WINDOW_DECISION_STATE";
  readonly decisionTimeMs: number;
  readonly observationLedgerStart: number;
  readonly sessionLedgerLength: number;
  readonly sessionEntries: readonly Readonly<Record<string, unknown>>[];
  readonly ledgerRecords: readonly Readonly<Record<string, unknown>>[];
  readonly ledgerCounters: Readonly<Record<string, unknown>>;
  readonly ledgerEpoch: Readonly<Record<string, unknown>> | null;
  readonly collectorEpoch: Readonly<Record<string, unknown>>;
  readonly enumeration: Readonly<Record<string, unknown>>;
  readonly readiness: { readonly kind: "READY" | "FRESHNESS_DEADLINE"; readonly polls: number };
}

export type CpmmActiveWindowDecisionState = DecisionStateFields &
  (
    | { readonly version: 1 }
    | {
        readonly version: 2;
        readonly ownerQueue: {
          readonly outstandingAtDecision: number;
          readonly queuedAtDecision: number;
          readonly enqueuedAsOfDecision: number;
          readonly directStartsAsOfDecision: number;
          readonly dequeuedAsOfDecision: number;
          readonly lastTransitionSeqAsOfDecision: number;
          readonly transitionsTruncatedAtDecision: boolean;
          readonly transitionPrefixAsOfDecision: readonly CpmmOwnerQueueTransition[];
        };
      }
  );

// ---------------------------------------------------------------------------------------------
// Options and result
// ---------------------------------------------------------------------------------------------

export interface CpmmActiveWindowCompositionOptions extends Omit<
  CpmmObservationRunOptions,
  "composition"
> {
  /** The history bundles' component versions (`CPMM_HISTORY_COMPONENT_VERSION_KEYS`). */
  readonly historyComponentVersions: Readonly<Record<string, string>>;
  /**
   * Tests only, default absent (as slice 3's loader seams): runs at the start of the
   * `beforeObservationSeal` hook, so a test can make the hook throw (contract C24, C30).
   */
  readonly testSeams?: { readonly beforeObservationSeal?: () => void };
}

export interface CpmmActiveWindowCompositionResult {
  readonly kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT";
  readonly version: 1;
  readonly outcome: CpmmActiveWindowOutcome;
  readonly firstFailure: { readonly phase: string; readonly code: string } | null;
  /** The accepted run's frozen result, unchanged; null for SETUP_REFUSED before the run. */
  readonly run: CpmmObservationRunResult | null;
  readonly sources: readonly CpmmActiveWindowSourceRole[];
  readonly linkedHistoryRoles: readonly CpmmActiveWindowHistoryRole[];
  readonly decision: {
    readonly captured: boolean;
    readonly decisionTimeMs: number | null;
    /** The genuine in-process snapshot (contract §4.3), or null. */
    readonly state: CpmmActiveWindowDecisionState | null;
  };
  readonly verifiedAfterCapture: CpmmActiveWindowVerifiedSection | null;
  /** Every reason eligibility is blocked (verified refusals plus RUN_NOT_SUCCEEDED), sorted. */
  readonly refusals: readonly string[];
  readonly resultBundle: {
    readonly seal: SealCpmmActiveWindowResult;
    readonly verification: CpmmActiveWindowResultVerification | null;
  } | null;
  readonly paperOnlyFlowEligible: boolean;
  readonly counts: unknown;
  readonly nonCertifications: typeof CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS;
}

// ---------------------------------------------------------------------------------------------
// The composition
// ---------------------------------------------------------------------------------------------

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const COMMIT = /^[0-9a-f]{7,40}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,51}$/;

interface Operation {
  /** The hook reached the point of calling it. */
  attempted: boolean;
  called: boolean;
  promise: Promise<CpmmHistoryOperationResult> | null;
  result: CpmmHistoryOperationResult | null;
  seal: { ok: true; dir: string; sha: string } | { ok: false; code: string } | null;
}
const operation = (): Operation => ({
  attempted: false,
  called: false,
  promise: null,
  result: null,
  seal: null,
});
const isUsageRefusal = (r: CpmmHistoryOperationResult): boolean =>
  r.inputs === null && r.ledger === null;

/** Own data properties only; no getter or proxy is touched. Null for anything else. */
function ownData(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || utilTypes.isProxy(value)) return null;
  const out: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return null;
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !("value" in d)) return null;
    out[key] = d.value as unknown;
  }
  return out;
}

/** Waits `ms` through injected timers; false when the signal aborted first (timer cleared). */
function sleep(
  timers: PaperRequestSessionTimers,
  ms: number,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let handle: unknown = null;
    const onAbort = (): void => {
      try {
        timers.clearTimeout(handle);
      } catch {
        // The timer's own failure cannot extend anything: the wait has already ended.
      }
      resolve(false);
    };
    try {
      handle = timers.setTimeout(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve(true);
        },
        Math.max(0, ms),
      );
    } catch {
      resolve(false);
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * One composition run (contract §3). Resolves with a frozen result; never rejects for a component
 * or provider failure. A setup refusal constructs nothing and writes nothing.
 */
export async function runCpmmActiveWindowComposition(
  options: CpmmActiveWindowCompositionOptions,
): Promise<CpmmActiveWindowCompositionResult> {
  const C = CPMM_ACTIVE_WINDOW_CONSTANTS;
  const setup = (code: string): CpmmActiveWindowCompositionResult =>
    deepFreezeResult({
      kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT",
      version: 1,
      outcome: "SETUP_REFUSED",
      firstFailure: { phase: "SETUP", code },
      run: null,
      sources: [],
      linkedHistoryRoles: [],
      decision: { captured: false, decisionTimeMs: null, state: null },
      verifiedAfterCapture: null,
      refusals: [code],
      resultBundle: null,
      paperOnlyFlowEligible: false,
      counts: null,
      nonCertifications: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
    });

  // 0. Setup: nothing is constructed or written before these pass.
  const o = ownData(options);
  if (o === null) return setup("OPTIONS_INVALID");
  const { historyComponentVersions, testSeams, ...runFields } = o;
  const versions = ownData(historyComponentVersions);
  if (
    versions === null ||
    Object.keys(versions).length !== CPMM_HISTORY_COMPONENT_VERSION_KEYS.length ||
    !CPMM_HISTORY_COMPONENT_VERSION_KEYS.every(
      (k) => typeof versions[k] === "string" && COMMIT.test(versions[k] as string),
    )
  ) {
    return setup("HISTORY_COMPONENT_VERSIONS_INVALID");
  }
  const seams = testSeams === undefined ? null : ownData(testSeams);
  if (testSeams !== undefined && seams === null) return setup("TEST_SEAMS_INVALID");
  const sealSeam = seams?.beforeObservationSeal;
  if (sealSeam !== undefined && typeof sealSeam !== "function") return setup("TEST_SEAMS_INVALID");
  if ("composition" in runFields) return setup("OPTIONS_INVALID");
  const windowSemantics = (runFields as unknown as CpmmObservationRunOptions).windowSemantics;
  if (windowSemantics !== undefined && windowSemantics !== CPMM_WINDOW_SCOPED_FAILURES)
    return setup("OPTIONS_INVALID:WINDOW_SEMANTICS");
  const profileCodes = checkCpmmActiveWindowProfile(runFields.limits);
  if (profileCodes.length > 0) return setup(profileCodes.join(","));
  const projectRoot = runFields.projectRoot;
  const runId = runFields.runId;
  if (typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) {
    return setup("PROJECT_ROOT_INVALID");
  }
  if (typeof runId !== "string" || !RUN_ID.test(runId)) return setup("RUN_ID_INVALID");
  const endpoints = ownData(runFields.endpoints);
  const target = ownData(runFields.target);
  const secretList = Array.isArray(runFields.secrets)
    ? [...(runFields.secrets as unknown[])]
    : null;
  if (
    endpoints === null ||
    target === null ||
    typeof endpoints.rpcUrl !== "string" ||
    typeof endpoints.streamUrl !== "string" ||
    secretList === null ||
    !secretList.every((s) => typeof s === "string")
  ) {
    return setup("OPTIONS_INVALID");
  }
  const rpcUrl = endpoints.rpcUrl;
  const streamUrl = endpoints.streamUrl;
  const secrets = secretList as string[];
  const limits = runFields.limits as CpmmObservationRunLimits;
  const bootstrapId = `${runId}-bootstrap`;
  const enumerationId = `${runId}-enumeration`;
  for (const [name, dir] of [
    ["BOOTSTRAP", path.join(projectRoot, ...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, bootstrapId)],
    ["ENUMERATION", path.join(projectRoot, ...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, enumerationId)],
    ["RESULT", path.join(projectRoot, ...CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS, runId)],
  ] as const) {
    if (existsSync(dir)) return setup(`OUTPUT_EXISTS:${name}`);
  }
  const signal = runFields.signal as AbortSignal | undefined;
  const credentials = { urls: [rpcUrl, streamUrl], additional: [...secrets] };
  const analysisSecrets = [rpcUrl, ...secrets];

  // Composition state. The capture latch closes when the during hook settles or is aborted.
  const st = {
    session: null as PaperRequestSession | null,
    collector: null as CpmmWitnessedHistoryCollector | null,
    acquisitionDir: null as string | null,
    bootstrap: operation(),
    enumeration: operation(),
    anchored: false,
    captureOpen: true,
    snapshot: null as CpmmActiveWindowDecisionState | null,
    captureRefusal: null as string | null,
    duringEnd: null as string | null,
    tAckMs: null as number | null,
    enumerationStartMs: null as number | null,
    linked: [] as CpmmActiveWindowHistoryRole[],
    sealHookReturned: false,
  };

  const track = (op: Operation, p: Promise<CpmmHistoryOperationResult>): void => {
    op.called = true;
    op.promise = p;
    p.then(
      (r) => {
        op.result = r;
      },
      () => undefined,
    );
  };

  const sessionLimits = {
    lifetimeMs: limits.session.lifetimeMs,
    maxHttpAttempts: limits.session.maxHttpAttempts,
    requestTimeoutMs: limits.session.requestTimeoutMs,
    solanaRpc: { ...limits.session.lanes.SOLANA_RPC },
  };
  /** Seals a settled, started operation exactly once (§7.2). */
  const sealOperation = (role: CpmmActiveWindowHistoryRole, stopReason: string | null): void => {
    const op = role === "BOOTSTRAP" ? st.bootstrap : st.enumeration;
    const r = op.result;
    if (op.seal !== null || r === null || isUsageRefusal(r) || st.acquisitionDir === null) return;
    const b = st.bootstrap;
    const needsBootstrap = role === "ENUMERATION" && r.inputs?.anchor?.source === "BOOTSTRAP_PAGE";
    const sealed = sealCpmmHistoryEvidence({
      projectRoot,
      bundleId: role === "BOOTSTRAP" ? bootstrapId : enumerationId,
      operation: role,
      result: r,
      acquisitionDir: st.acquisitionDir,
      sessionLimits,
      componentVersions: { ...(versions as Record<string, string>) },
      stopReasonAfterDecision: stopReason,
      credentials: { urls: [...credentials.urls], additional: [...credentials.additional] },
      ...(needsBootstrap && b.seal?.ok === true && b.result !== null
        ? { bootstrap: { dir: b.seal.dir, result: b.result } }
        : {}),
    });
    op.seal = sealed.ok
      ? { ok: true, dir: sealed.outDir, sha: sealed.manifestSha256 }
      : { ok: false, code: `${sealed.status}:${sealed.code}` };
  };

  // --- the hooks ---------------------------------------------------------------------------

  const beforeObservation = async (
    ctx: CpmmRunBeforeObservationContext,
  ): Promise<"OBSERVE" | "STOP"> => {
    st.session = ctx.session;
    st.acquisitionDir = ctx.acquisition.outDir;
    st.bootstrap.attempted = true;
    const collector = new CpmmWitnessedHistoryCollector({
      session: ctx.session,
      rpcUrl,
      binding: {
        poolAddress: String(target.poolAddress),
        candidateMint: String(target.candidateMint),
      },
      pool: ctx.acquisition.adapted,
      acquisitionContextSlot: ctx.acquisition.poolAccountSlot,
      timers: ctx.timers,
    });
    st.collector = collector;
    // Registered before the first history dispatch; the collector claims only its own seqs.
    ctx.registerExchangeObserver(collector.onExchangeComplete);
    const p = collector.bootstrap({ signal: ctx.signal });
    track(st.bootstrap, p);
    const r = await p;
    const a = r.bootstrap?.anchor ?? null;
    st.anchored =
      r.failures.length === 0 &&
      r.bootstrap?.outcome === "BOOTSTRAP_ANCHOR" &&
      a !== null &&
      a.source === "BOOTSTRAP_PAGE";
    return st.anchored ? "OBSERVE" : "STOP";
  };

  const capture = (
    ctx: CpmmRunDuringObservationContext,
    er: CpmmHistoryOperationResult,
    kind: "READY" | "FRESHNESS_DEADLINE",
    polls: number,
  ): void => {
    if (!st.captureOpen || ctx.signal.aborted) {
      st.captureRefusal = "HOOK_SETTLED";
      return;
    }
    // One guarded clock read, then the snapshot synchronously: no await in between.
    const D = ctx.session.now();
    if (ctx.clockFailed() || !isInt(D) || D <= 0) {
      st.captureRefusal = "CLOCK_FAILURE";
      return;
    }
    if (!st.captureOpen || ctx.signal.aborted) {
      st.captureRefusal = "HOOK_SETTLED";
      return;
    }
    const report = ctx.collector.epochReport(ctx.epoch);
    if (report === null || report.state !== "OPEN" || report.subscription !== "ACKNOWLEDGED") {
      st.captureRefusal = "EPOCH_NOT_OPEN";
      return;
    }
    const ownerAtD = ctx.ownerStatus();
    if (ownerAtD.settled || ownerAtD.intakeStopped || ownerAtD.terminalCause !== null) {
      st.captureRefusal = "EPOCH_NOT_OPEN";
      return;
    }
    const length = ctx.session.getLedgerLength();
    const entries = ctx.session.getLedgerSince(ctx.observationLedgerStart);
    const records = ctx.ledger
      .records()
      .filter((r) => r.epoch === ctx.epoch)
      .map((r) => ({
        signature: r.signature,
        epoch: r.epoch,
        hostReceivedAtMs: r.hostReceivedAtMs,
        disposition: r.disposition,
        ingestionStatus: r.ingestion.status,
        verifiedSlot: r.verifiedSlot,
        verifiedBlockTimeSec: r.verifiedBlockTimeSec,
      }));
    const epochEntry = ctx.ledger.epochs().find((e) => e.epoch === ctx.epoch) ?? null;
    const cutoff = er.evidence?.cutoff ?? null;
    const anchor = er.inputs?.anchor ?? null;
    const pending =
      ownerAtD.queued > 0 ||
      ownerAtD.activeOutstanding > 0 ||
      records.some((r) => r.disposition === "PENDING");
    const state: CpmmActiveWindowDecisionState = deepFreeze(
      clone({
        kind: "CPMM_ACTIVE_WINDOW_DECISION_STATE" as const,
        ...(ownerAtD.queueEnabled
          ? {
              version: 2 as const,
              ownerQueue: {
                outstandingAtDecision: ownerAtD.activeOutstanding,
                queuedAtDecision: ownerAtD.queued,
                enqueuedAsOfDecision: ownerAtD.enqueued,
                directStartsAsOfDecision: ownerAtD.directStarts,
                dequeuedAsOfDecision: ownerAtD.dequeued,
                lastTransitionSeqAsOfDecision: ownerAtD.transitionsObserved,
                transitionsTruncatedAtDecision: ownerAtD.transitionsTruncated,
                transitionPrefixAsOfDecision: ownerAtD.transitionPrefix,
              },
            }
          : { version: 1 as const }),
        decisionTimeMs: D,
        observationLedgerStart: ctx.observationLedgerStart,
        sessionLedgerLength: length,
        sessionEntries: entries.map((e) => ({ ...e })),
        ledgerRecords: records,
        ledgerCounters: { ...ctx.ledger.counters() },
        ledgerEpoch: epochEntry === null ? null : { ...epochEntry },
        collectorEpoch: {
          subscription: report.subscription,
          acknowledgedAtMs: report.acknowledgedAtMs,
          state: report.state,
          closedAtMs: report.closedAtMs,
        },
        enumeration: {
          decidedAtMs: er.decidedAtMs,
          usable: er.usable,
          outcome: er.outcome,
          cutoff:
            cutoff === null
              ? null
              : {
                  slot: cutoff.slot,
                  blockTimeSec: cutoff.blockTimeSec,
                  retrievedAtMs: cutoff.retrievedAtMs,
                },
          anchorSeq:
            anchor !== null && anchor.source === "BOOTSTRAP_PAGE" ? anchor.bootstrapSeq : null,
        },
        readiness: { kind: pending ? ("FRESHNESS_DEADLINE" as const) : kind, polls },
      }),
    );
    DECISION_STATES.add(state);
    st.snapshot = state;
  };

  const duringObservation = async (ctx: CpmmRunDuringObservationContext): Promise<void> => {
    const { signal, timers, session } = ctx;
    const end = (reason: string): void => {
      st.duringEnd ??= reason;
    };
    try {
      // Phase 4: the acknowledgement, then sufficient observation history.
      for (;;) {
        if (signal.aborted) return end("SIGNAL_ABORTED");
        const r = ctx.collector.epochReport(ctx.epoch);
        if (r !== null && r.subscription === "ACKNOWLEDGED" && isInt(r.acknowledgedAtMs)) {
          st.tAckMs = r.acknowledgedAtMs;
          break;
        }
        if (
          r !== null &&
          (r.state === "CLOSED" ||
            r.subscription === "REJECTED" ||
            r.subscription === "MALFORMED_RESPONSE")
        ) {
          return end("SUBSCRIPTION_NOT_ACKNOWLEDGED");
        }
        if (!(await sleep(timers, C.decisionPollMs, signal))) return end("SIGNAL_ABORTED");
      }
      const E = st.tAckMs + C.windowMs + C.warmUpMarginMs;
      const latest =
        ctx.nominalEndMs - C.postDecisionMarginMs - C.maxDecisionAgeMs - C.enumerationMs;
      if (E > latest) return end("INSUFFICIENT_OBSERVATION_REMAINING");
      const wait = E - session.now();
      if (wait > 0 && !(await sleep(timers, wait, signal))) return end("SIGNAL_ABORTED");
      if (signal.aborted) return end("SIGNAL_ABORTED");
      // Phase 5: one enumeration, anchored on the bootstrap page.
      const anchor = st.bootstrap.result?.bootstrap?.anchor;
      if (st.collector === null || anchor === null || anchor === undefined) return end("NO_ANCHOR");
      const startedAt = session.now();
      st.enumerationStartMs = startedAt;
      st.enumeration.attempted = true;
      const p = st.collector.enumerate({
        anchor,
        deadlineMs: Math.min(
          startedAt + C.enumerationMs,
          ctx.nominalEndMs - C.postDecisionMarginMs,
        ),
        signal,
      });
      track(st.enumeration, p);
      const er = await p;
      const cutoff = er.evidence?.cutoff ?? null;
      if (!er.usable || cutoff === null) return end("ENUMERATION_NOT_USABLE");
      // Phase 6: readiness, bounded by the freshness deadline; never extended.
      const freshness = cutoff.retrievedAtMs + C.maxDecisionAgeMs;
      let polls = 0;
      for (;;) {
        if (signal.aborted || !st.captureOpen) return end("SIGNAL_ABORTED");
        polls++;
        const t = session.now();
        const owner = ctx.ownerStatus();
        const ready =
          owner.activeOutstanding === 0 &&
          owner.queued === 0 &&
          !ctx.ledger.records().some((r) => r.epoch === ctx.epoch && r.disposition === "PENDING");
        if (ready || t >= freshness) {
          capture(ctx, er, ready ? "READY" : "FRESHNESS_DEADLINE", polls);
          return;
        }
        if (!(await sleep(timers, Math.min(C.decisionPollMs, freshness - t), signal))) {
          return end("SIGNAL_ABORTED");
        }
      }
    } finally {
      // Late completion can never capture: the latch closes when this hook settles.
      st.captureOpen = false;
    }
  };

  const beforeObservationSeal = (ctx: {
    readonly sessionStopReason: string | null;
  }): CpmmRunHistoryDirs | null => {
    if (typeof sealSeam === "function") (sealSeam as () => void)();
    sealOperation("BOOTSTRAP", ctx.sessionStopReason);
    sealOperation("ENUMERATION", ctx.sessionStopReason);
    const dirs: { bootstrap?: string; enumeration?: string } = {};
    const linked: CpmmActiveWindowHistoryRole[] = [];
    if (st.bootstrap.seal?.ok === true) {
      dirs.bootstrap = st.bootstrap.seal.dir;
      linked.push("BOOTSTRAP");
    }
    if (st.enumeration.seal?.ok === true) {
      dirs.enumeration = st.enumeration.seal.dir;
      linked.push("ENUMERATION");
    }
    st.linked = linked;
    st.sealHookReturned = true;
    return linked.length === 0 ? null : dirs;
  };

  // 1–8. The accepted run core, with the bounded composition hooks.
  const run = await runCpmmPoolObservation({
    ...(runFields as unknown as CpmmObservationRunOptions),
    composition: { beforeObservation, duringObservation, beforeObservationSeal },
  });
  st.captureOpen = false;
  if (run.firstFailure?.stage === "SETUP") return setup(run.firstFailure.code);
  const timers = runFields.timers as PaperRequestSessionTimers;

  // The bounded post-run wait for started operations that have not settled (§8.3).
  for (const op of [st.bootstrap, st.enumeration]) {
    if (op.promise === null || op.result !== null) continue;
    const controller = new AbortController();
    const settled = await Promise.race([
      op.promise.then(
        () => true,
        () => true,
      ),
      sleep(timers, C.postRunSettleMs, controller.signal).then(() => false),
    ]);
    controller.abort();
    if (settled) await Promise.resolve();
  }
  // Started operations the run never sealed (no observation seal reached): sealed now, once.
  const stopReason = st.session === null ? null : st.session.getStopReason();
  sealOperation("BOOTSTRAP", stopReason);
  sealOperation("ENUMERATION", stopReason);

  // The source-role table (§7.2).
  const rel = (dir: string): string => cpmmActiveWindowRelativeDir(projectRoot, dir);
  const historyRole = (
    role: CpmmActiveWindowHistoryRole,
    op: Operation,
  ): CpmmActiveWindowSourceRole => {
    if (op.seal?.ok === true) {
      return {
        role,
        status: "PRESENT",
        relativeDir: rel(op.seal.dir),
        manifestSha256: op.seal.sha,
      };
    }
    let reason: CpmmActiveWindowAbsenceReason;
    if (op.seal !== null) reason = "SEAL_FAILED";
    else if (!op.attempted) reason = "NOT_REACHED";
    else if (!op.called || (op.result !== null && isUsageRefusal(op.result))) {
      reason = "OPERATION_NOT_STARTED";
    } else reason = "NOT_PRODUCED";
    return { role, status: "ABSENT", reason };
  };
  const aSeal = run.acquisitionEvidence.seal;
  const oSeal = run.observationEvidence.seal;
  const sources: CpmmActiveWindowSourceRole[] = [
    aSeal === null
      ? { role: "ACQUISITION", status: "ABSENT", reason: "NOT_REACHED" }
      : aSeal.ok
        ? {
            role: "ACQUISITION",
            status: "PRESENT",
            relativeDir: rel(aSeal.outDir),
            manifestSha256: aSeal.manifestSha256,
          }
        : { role: "ACQUISITION", status: "ABSENT", reason: "SEAL_FAILED" },
    historyRole("BOOTSTRAP", st.bootstrap),
    historyRole("ENUMERATION", st.enumeration),
    oSeal === null
      ? {
          role: "OBSERVATION",
          status: "ABSENT",
          reason: run.observation.started ? "NOT_PRODUCED" : "NOT_REACHED",
        }
      : oSeal.ok
        ? {
            role: "OBSERVATION",
            status: "PRESENT",
            relativeDir: rel(oSeal.outDir),
            manifestSha256: oSeal.manifestSha256,
          }
        : { role: "OBSERVATION", status: "ABSENT", reason: "SEAL_FAILED" },
  ];
  // The observation links exactly the roles the seal hook returned, and only when it was sealed
  // with them (a throwing hook leaves a valid, unlinked schema 3 bundle).
  const observationLinked = oSeal !== null && oSeal.ok && st.sealHookReturned;
  const linkedHistoryRoles: CpmmActiveWindowHistoryRole[] = observationLinked ? [...st.linked] : [];

  // Verification after capture (§7.3, §7.4), from the sealed sources only.
  const dirs: Partial<Record<(typeof sources)[number]["role"], string>> = {};
  if (aSeal?.ok) dirs.ACQUISITION = aSeal.outDir;
  if (st.bootstrap.seal?.ok) dirs.BOOTSTRAP = st.bootstrap.seal.dir;
  if (st.enumeration.seal?.ok) dirs.ENUMERATION = st.enumeration.seal.dir;
  if (oSeal?.ok) dirs.OBSERVATION = oSeal.outDir;
  const { section, sourceCodes } = computeCpmmActiveWindowVerification({
    ...(windowSemantics === undefined ? {} : { windowSemantics }),
    roles: sources,
    linkedHistoryRoles,
    dirs,
    decisionState: st.snapshot,
    analysisSecrets,
  });

  // The terminal outcome (§6.4).
  const runFailure = run.firstFailure?.code ?? null;
  const ownerCompleted = run.observation.report?.terminal.cause === "OBSERVATION_COMPLETED";
  let outcome: CpmmActiveWindowOutcome;
  let firstFailure: { phase: string; code: string } | null;
  const cancelled = signal !== undefined && signal.aborted;
  if (st.snapshot === null && cancelled) {
    outcome = "CANCELLED_BEFORE_DECISION";
    firstFailure = { phase: "CANCELLATION", code: runFailure ?? "CANCELLED" };
  } else if (
    run.acquisition?.outcome !== "ACQUIRED" ||
    run.acquisitionEvidence.verification?.computed !== "ACQUIRED_REPRODUCED"
  ) {
    outcome = "ACQUISITION_NOT_REPRODUCED";
    firstFailure = { phase: "ACQUISITION", code: runFailure ?? "ACQUISITION_NOT_REPRODUCED" };
  } else if (!st.anchored) {
    outcome = "BOOTSTRAP_NOT_ANCHORED";
    const b = st.bootstrap.result;
    firstFailure = {
      phase: "BOOTSTRAP",
      code: b === null ? (runFailure ?? "BOOTSTRAP_NOT_SETTLED") : b.outcome,
    };
  } else if (st.snapshot === null) {
    const er = st.enumeration.result;
    if (st.captureRefusal === "CLOCK_FAILURE") {
      // The decision read itself failed (§3 phase 6).
      outcome = "DECISION_NOT_CAPTURED";
      firstFailure = { phase: "DECISION", code: "CLOCK_FAILURE" };
    } else if (!run.observation.started || !ownerCompleted) {
      outcome = "OBSERVATION_ENDED_BEFORE_DECISION";
      firstFailure = {
        phase: "OBSERVATION",
        code: runFailure ?? st.duringEnd ?? "OBSERVATION_ENDED",
      };
    } else if (st.enumeration.called && (er === null || !er.usable)) {
      outcome = "ENUMERATION_NOT_USABLE";
      firstFailure = {
        phase: "ENUMERATION",
        code: er === null ? "ENUMERATION_NOT_SETTLED" : er.outcome,
      };
    } else {
      outcome = "DECISION_NOT_CAPTURED";
      firstFailure = {
        phase: "DECISION",
        code: st.captureRefusal ?? st.duringEnd ?? runFailure ?? "DECISION_NOT_CAPTURED",
      };
    }
  } else {
    outcome = cpmmActiveWindowDecidedOutcome(section, run.status === "SUCCEEDED");
    firstFailure =
      outcome === "DECIDED_PAPER_FLOW_ELIGIBLE"
        ? null
        : {
            phase: "VERIFICATION",
            code:
              run.status !== "SUCCEEDED" ? "RUN_NOT_SUCCEEDED" : (section.refusals[0] ?? "REFUSED"),
          };
  }
  const sealFailure = sources.find((s) => s.status === "ABSENT" && s.reason === "SEAL_FAILED");
  if (sealFailure !== undefined) {
    outcome = "EVIDENCE_NOT_SEALED";
    firstFailure = { phase: "SEALING", code: `SEAL_FAILED:${sealFailure.role}` };
  } else if (cpmmActiveWindowContradicts(section) || sourceCodes.length > 0) {
    outcome = "EVIDENCE_NOT_VERIFIED";
    firstFailure = { phase: "VERIFICATION", code: sourceCodes[0] ?? "EVIDENCE_CONTRADICTED" };
  }
  const refusals = new Set(section.refusals);
  if (run.status !== "SUCCEEDED") refusals.add("RUN_NOT_SUCCEEDED");
  const eligible = outcome === "DECIDED_PAPER_FLOW_ELIGIBLE";
  if (eligible && refusals.size > 0) outcome = "DECIDED_REFUSED";
  const paperOnlyFlowEligible = outcome === "DECIDED_PAPER_FLOW_ELIGIBLE";

  // Runtime observations only (no eligibility or count field).
  const D = st.snapshot?.decisionTimeMs ?? null;
  const attempts: Record<string, { beforeDecision: number; afterDecision: number }> = {};
  for (const e of st.session === null ? [] : st.session.getLedgerSince(0)) {
    const a = (attempts[e.purpose] ??= { beforeDecision: 0, afterDecision: 0 });
    if (D !== null && e.dispatchedAtMs > D) a.afterDecision++;
    else a.beforeDecision++;
  }
  const opSummary = (op: Operation) => ({
    attempted: op.attempted,
    called: op.called,
    settled: op.result !== null,
    usageRefusal: op.result !== null && isUsageRefusal(op.result),
    outcome: op.result?.outcome ?? null,
    failures: op.result === null ? [] : [...op.result.failures],
    requests:
      op.result === null ? 0 : op.result.requests.filter((q) => q.dispatchedSeq !== null).length,
    seal: op.seal === null ? null : op.seal.ok ? "SEALED" : op.seal.code,
  });
  const lifecycle = {
    runId,
    outcome,
    firstFailure,
    profile: {
      label:
        st.snapshot?.version === 2 || (limits.pendingQueue?.maxQueuedResolutions ?? 0) > 0
          ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL
          : PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_LABEL,
      limits: clone(limits),
    },
    run: {
      status: run.status,
      firstFailure: run.firstFailure,
      clockFailure: run.clockFailure,
      finalizationCancelled: run.finalizationCancelled,
      cleanupFailures: [...run.cleanupFailures],
      sessionStopReason: run.session.stopReason,
      httpAttempts: run.session.httpAttempts,
      acquisitionWindow: run.session.acquisitionWindow,
      observationWindow: run.session.observationWindow,
      ownerTerminal: run.observation.report?.terminal ?? null,
    },
    phases: {
      acknowledgedAtMs: st.tAckMs,
      enumerationStartedAtMs: st.enumerationStartMs,
      decisionTimeMs: D,
      duringEnd: st.duringEnd,
      captureRefusal: st.captureRefusal,
    },
    operations: { bootstrap: opSummary(st.bootstrap), enumeration: opSummary(st.enumeration) },
    attemptsByPurpose: attempts,
    sources: clone(sources),
    linkedHistoryRoles,
  };
  const seal = sealCpmmActiveWindowResult({
    ...(windowSemantics === undefined ? {} : { windowSemantics }),
    projectRoot,
    runId,
    outcome: outcome as Exclude<CpmmActiveWindowOutcome, "SETUP_REFUSED">,
    firstFailure,
    roles: sources,
    linkedHistoryRoles,
    lifecycle: clone(lifecycle),
    decisionState: st.snapshot,
    verified: section,
    paperOnlyFlowEligible,
    counts: paperOnlyFlowEligible ? section.counts : null,
    componentVersions: {
      ...(runFields.componentVersions as Record<string, string>),
      ...(versions as Record<string, string>),
    },
    credentials,
  });
  let verification: CpmmActiveWindowResultVerification | null = null;
  if (seal.ok) {
    verification = verifyCpmmActiveWindowResult(seal.outDir, {
      sources: {
        ...(dirs.ACQUISITION === undefined ? {} : { acquisition: dirs.ACQUISITION }),
        ...(dirs.BOOTSTRAP === undefined ? {} : { bootstrap: dirs.BOOTSTRAP }),
        ...(dirs.ENUMERATION === undefined ? {} : { enumeration: dirs.ENUMERATION }),
        ...(dirs.OBSERVATION === undefined ? {} : { observation: dirs.OBSERVATION }),
      },
      analysisSecrets,
    });
  }
  let finalOutcome = outcome;
  if (!seal.ok) finalOutcome = "EVIDENCE_NOT_SEALED";
  else if (verification !== null && verification.status !== "VERIFIED") {
    finalOutcome = "EVIDENCE_NOT_VERIFIED";
  }
  const finalEligible = finalOutcome === "DECIDED_PAPER_FLOW_ELIGIBLE";
  return deepFreezeResult({
    kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT",
    version: 1,
    outcome: finalOutcome,
    firstFailure:
      finalOutcome === outcome
        ? firstFailure
        : {
            phase: "RESULT",
            code: seal.ok ? `RESULT_${verification!.status}` : `RESULT_SEAL:${seal.code}`,
          },
    run,
    sources,
    linkedHistoryRoles,
    decision: { captured: st.snapshot !== null, decisionTimeMs: D, state: st.snapshot },
    verifiedAfterCapture: section,
    refusals: [...refusals].sort(),
    resultBundle: { seal, verification },
    paperOnlyFlowEligible: finalEligible,
    counts: finalEligible ? section.counts : null,
    nonCertifications: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  });
}

function deepFreezeResult(r: CpmmActiveWindowCompositionResult): CpmmActiveWindowCompositionResult {
  // The run's own result is already frozen; everything else is plain data built here.
  return deepFreeze(r);
}
