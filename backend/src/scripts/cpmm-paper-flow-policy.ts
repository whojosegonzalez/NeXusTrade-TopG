/**
 * CPMM paper-only active-window flow policy (Step 7; docs/research-planning/
 * cpmm-paper-flow-policy-step7-contract.md). Isolated and unwired.
 *
 * Pure: no file, clock, network, timer, environment or tracker access. Under the explicit
 * `cpmmPaperFlowPolicy` opt-in (PAPER_SIMULATION or BACKTEST only), a nonempty window that the
 * accepted slice 3 evaluator reconciles, with every history signature matched to a successfully
 * resolved target-pool swap, may yield paper-only buy and sell counts. Counts come only from the
 * decoded swap events of the observation verifier's own analysis, obtained through the accepted
 * helper and accepted only with that helper's unforgeable provenance. Ledger ingestion totals are
 * consistency checks and the recorded runtime claim, never counts.
 *
 * Quiet windows, no-target outcomes and failed transactions stay policy-pending and refuse. The only
 * positive marker is `paperOnlyFlowEligible`; completeness, session identity, qualification,
 * admission, production and strategy markers are literal `false` in every outcome. No threshold or
 * strategy decision is defined. No AMM v4 module is imported.
 *
 * Importing this module is inert.
 */
import { types as utilTypes } from "node:util";

import { WSOL_MINT } from "../candidate-scanner/RaydiumCpmmSwapDecoder.js";
import { isCpmmObservationTransactionEventsResult } from "./cpmm-pool-observation-evidence.js";
import {
  evaluateCpmmWindowReconciliation,
  type CpmmWindowReconciliationResult,
} from "./cpmm-window-reconciliation.js";

export const CPMM_PAPER_FLOW_POLICY = "CPMM_ACTIVE_WINDOW_FLOW_V1" as const;

export type CpmmPaperExecutionContext = "PAPER_SIMULATION" | "BACKTEST";

export interface CpmmPaperFlowOptions {
  /** HOST milliseconds; a supplied assertion, passed unchanged to the slice 3 evaluation. */
  readonly decisionTimeMs: number;
  /** The CPMM-specific opt-in (deliberately not the AMM `paperActiveWindowPolicy`). */
  readonly cpmmPaperFlowPolicy: {
    readonly enabled: boolean;
    readonly executionContext: CpmmPaperExecutionContext;
  };
  /** The result of `readCpmmObservationTransactionEvents` for the same observation. */
  readonly transactionEvents: unknown;
}

/** Literal false in every outcome. */
export const CPMM_PAPER_FLOW_NON_CERTIFICATIONS = Object.freeze({
  isCryptographicCompletenessEstablished: false,
  isProductionCompletenessEstablished: false,
  notificationCompletenessEstablished: false,
  quietWindowEstablished: false,
  sessionIdentityEstablished: false,
  qualificationEligible: false,
  admissionEligible: false,
  strategyAdmissionEligible: false,
  productionFlowEligible: false,
  replayableCaptureEstablished: false,
} as const);

/** Contract §6 limitation and the decoded-event provenance note, added to slice 3's lists. */
export const CPMM_PAPER_FLOW_UNCERTAINTIES: readonly string[] = Object.freeze([
  "Tracker acceptance is the recorded runtime claim; per-event acceptance is not sealed",
  "A bound HTTP completion time shows when the response was available, not when the tracker ingested its events",
  "Counted events are the accepted decoder's analysis of sealed provider responses: provider content, never on-chain truth",
]);

export interface CpmmPaperFlowEvent {
  readonly eventId: string;
  readonly signature: string;
  readonly side: "BUY" | "SELL";
  readonly slot: number;
  readonly blockTimeSec: number;
  readonly outerInstructionIndex: number;
  readonly swapIndex: number;
  /** Exact base-10 integer strings: candidate-token base units and WSOL lamports (audit only). */
  readonly tokenAmount: string;
  readonly solAmount: string;
}

export interface CpmmPaperFlowResult {
  readonly status: "PAPER_FLOW_ELIGIBLE" | "REFUSED";
  readonly refusals: readonly string[];
  readonly reconciliation: {
    readonly status: string;
    readonly blocking: readonly string[];
    readonly window: CpmmWindowReconciliationResult["window"];
    readonly timing: CpmmWindowReconciliationResult["timing"];
    readonly matched: readonly string[];
  } | null;
  readonly counts: {
    readonly buys: number;
    readonly sells: number;
    readonly flowRatio: number;
    readonly unit: "SWAP_EVENTS";
  } | null;
  readonly events: readonly CpmmPaperFlowEvent[];
  readonly perSignature: readonly {
    readonly signature: string;
    readonly seq: number | null;
    readonly eventCount: number;
    readonly ingestionTotal: number | null;
    readonly ingestionAccepted: number | null;
  }[];
  readonly paperFlow: {
    readonly policy: typeof CPMM_PAPER_FLOW_POLICY;
    readonly executionContext: CpmmPaperExecutionContext;
    readonly validatedEpoch: number;
    readonly windowStartMs: number;
    readonly windowEndMs: number;
    readonly timeBasis: "ON_CHAIN";
    readonly decisionTimeMs: number;
    readonly decisionAgeMs: number;
    readonly reason: string;
  } | null;
  readonly providerAssumptions: readonly string[];
  readonly unresolvedUncertainties: readonly string[];
  readonly markers: { readonly paperOnlyFlowEligible: boolean };
  readonly nonCertifications: typeof CPMM_PAPER_FLOW_NON_CERTIFICATIONS;
}

// ---------------------------------------------------------------------------------------------
// Helpers (own data properties only; proxies refused before any operation that could throw)
// ---------------------------------------------------------------------------------------------

function own(v: unknown, key: string): unknown {
  if (typeof v !== "object" || v === null || utilTypes.isProxy(v)) return undefined;
  const d = Object.getOwnPropertyDescriptor(v, key);
  return d !== undefined && "value" in d ? d.value : undefined;
}
function arr(v: unknown): unknown[] | null {
  if (typeof v !== "object" || v === null || utilTypes.isProxy(v) || !Array.isArray(v)) return null;
  const out: unknown[] = [];
  for (let i = 0; i < v.length; i++) out.push(own(v, String(i)));
  return out;
}
const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === "string";
const DECIMAL = /^(0|[1-9][0-9]{0,39})$/;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const k of Object.getOwnPropertyNames(value)) {
      deepFreeze((value as Record<string, unknown>)[k]);
    }
  }
  return value;
}

/** The established AMM convention (PaperReconciledCandidateFlowAdapter.expectedFlowRatio). */
export function cpmmPaperFlowRatio(buys: number, sells: number): number {
  return sells === 0 ? (buys > 0 ? buys : 1.0) : Number((buys / sells).toFixed(2));
}

function result(
  refusals: Set<string>,
  reconciliation: CpmmWindowReconciliationResult | null,
  extra: Partial<
    Pick<CpmmPaperFlowResult, "counts" | "events" | "perSignature" | "paperFlow">
  > = {},
): CpmmPaperFlowResult {
  const eligible = refusals.size === 0 && extra.counts != null && extra.paperFlow != null;
  return deepFreeze({
    status: eligible ? "PAPER_FLOW_ELIGIBLE" : "REFUSED",
    refusals: [...refusals].sort(),
    reconciliation:
      reconciliation === null
        ? null
        : {
            status: reconciliation.status,
            blocking: [...reconciliation.blocking],
            window: reconciliation.window,
            timing: reconciliation.timing,
            matched: [...(reconciliation.comparison?.matched ?? [])],
          },
    counts: eligible ? extra.counts! : null,
    events: eligible ? [...extra.events!] : [],
    perSignature: [...(extra.perSignature ?? [])],
    paperFlow: eligible ? extra.paperFlow! : null,
    providerAssumptions: [...(reconciliation?.providerAssumptions ?? [])],
    unresolvedUncertainties: [
      ...(reconciliation?.unresolvedUncertainties ?? []),
      ...CPMM_PAPER_FLOW_UNCERTAINTIES,
    ],
    markers: { paperOnlyFlowEligible: eligible },
    nonCertifications: CPMM_PAPER_FLOW_NON_CERTIFICATIONS,
  });
}

// ---------------------------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------------------------

/** Pure; never throws. Refuses unless every contract requirement holds. */
export function evaluateCpmmPaperActiveWindowFlow(
  loaded: unknown,
  options: unknown,
): CpmmPaperFlowResult {
  try {
    return evaluate(loaded, options);
  } catch {
    return result(new Set(["INVALID_INPUT"]), null);
  }
}

function evaluate(loaded: unknown, options: unknown): CpmmPaperFlowResult {
  const refusals = new Set<string>();
  const refuse = (code: string) => refusals.add(code);

  // --- Opt-in, snapshotted before anything else ----------------------------------------------
  if (typeof options !== "object" || options === null || utilTypes.isProxy(options)) {
    return result(new Set(["INVALID_INPUT"]), null);
  }
  const policy = own(options, "cpmmPaperFlowPolicy");
  const enabled = own(policy, "enabled");
  const context = own(policy, "executionContext");
  if (enabled !== true) refuse("POLICY_NOT_OPTED_IN");
  const executionContext: CpmmPaperExecutionContext | null =
    context === "PAPER_SIMULATION" || context === "BACKTEST" ? context : null;
  if (executionContext === null) refuse("EXECUTION_CONTEXT_NOT_PAPER");
  const decisionTimeMs = own(options, "decisionTimeMs");
  const eventsResult = own(options, "transactionEvents");

  // --- Reconciliation, recomputed (a supplied result is never used) --------------------------
  const rec = evaluateCpmmWindowReconciliation(loaded, { decisionTimeMs });
  if (rec.status === "INVALID_INPUT") refuse("INVALID_INPUT");
  if (rec.blocking.includes("INPUT_PROVENANCE_UNVERIFIED")) refuse("INPUT_PROVENANCE_UNVERIFIED");
  if (rec.status === "QUIET_WINDOW_POLICY_PENDING") refuse("QUIET_WINDOW_POLICY_PENDING");
  else if (rec.status !== "RECONCILED_ACTIVE_WINDOW_POLICY_PENDING" || rec.blocking.length > 0) {
    refuse("RECONCILIATION_NOT_ACTIVE");
  }
  for (const code of ["POLICY_PENDING_NO_TARGET_SWAP", "POLICY_PENDING_FAILED_TRANSACTION"]) {
    if (rec.blocking.includes(code)) refuse(code);
  }

  // --- Event provenance: only the helper's own result is ever read ---------------------------
  const genuineEvents = isCpmmObservationTransactionEventsResult(eventsResult);
  if (!genuineEvents) refuse("EVENTS_PROVENANCE_UNVERIFIED");
  const observation = own(loaded, "observation");
  const loadedDigest = own(own(observation, "verification"), "manifestSha256");
  let entries: unknown[] | null = null;
  if (genuineEvents) {
    const eventsDigest = own(own(eventsResult, "verification"), "manifestSha256");
    if (!isStr(eventsDigest) || eventsDigest !== loadedDigest) refuse("EVENTS_DIGEST_MISMATCH");
    entries = arr(own(eventsResult, "transactionEvents"));
    if (entries === null) refuse("EVENTS_UNAVAILABLE");
  }

  // --- Window composition and per-signature evidence -----------------------------------------
  const comparison = rec.comparison;
  const W = rec.window;
  const D = rec.timing.decisionTimeMs;
  const perSignature: {
    signature: string;
    seq: number | null;
    eventCount: number;
    ingestionTotal: number | null;
    ingestionAccepted: number | null;
  }[] = [];
  const counted: CpmmPaperFlowEvent[] = [];
  if (comparison !== null && W !== null && D !== null) {
    const same = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
    if (
      // An empty window is the quiet case, refused as QUIET_WINDOW_POLICY_PENDING above.
      (comparison.historyWindow.length === 0 && rec.status !== "QUIET_WINDOW_POLICY_PENDING") ||
      !same(comparison.historyWindow, comparison.matched) ||
      !same(comparison.ledgerInWindow, comparison.matched)
    ) {
      refuse("WINDOW_NOT_FULLY_MATCHED");
    }
    const binding = own(observation, "binding");
    const poolAddress = own(binding, "poolAddress");
    const candidateMint = own(binding, "candidateMint");
    if (!isStr(poolAddress) || !isStr(candidateMint) || candidateMint === WSOL_MINT) {
      refuse("ORIENTATION_UNSUPPORTED");
    }
    const epoch = own(observation, "epoch");
    const records = arr(own(own(observation, "ledger"), "records")) ?? [];
    const historyRecords = arr(own(own(own(loaded, "history"), "evidence"), "records")) ?? [];
    const recordOf = (s: string) => records.find((r) => own(r, "signature") === s);
    const historyOf = (s: string) => historyRecords.find((r) => own(r, "signature") === s);
    const collected: CpmmPaperFlowEntry[] = [];

    for (const s of comparison.matched) {
      const r = recordOf(s);
      const h = historyOf(s);
      const ingestion = own(r, "ingestion");
      const seq = rec.timing.transactionCompletions.find((t) => t.signature === s)?.seq ?? null;
      const row = {
        signature: s,
        seq,
        eventCount: 0,
        ingestionTotal: isInt(own(ingestion, "total")) ? (own(ingestion, "total") as number) : null,
        ingestionAccepted: isInt(own(ingestion, "accepted"))
          ? (own(ingestion, "accepted") as number)
          : null,
      };
      perSignature.push(row);

      // The ledger fact: a successfully resolved target-pool swap of this epoch only.
      const factKind = own(r, "factKind");
      if (factKind === "RESOLVED_NO_TARGET_SWAP") refuse("POLICY_PENDING_NO_TARGET_SWAP");
      else if (factKind === "RECORDED_FAILED_TRANSACTION") {
        refuse("POLICY_PENDING_FAILED_TRANSACTION");
      } else if (
        r === undefined ||
        own(r, "epoch") !== epoch ||
        own(r, "disposition") !== "INGESTED" ||
        factKind !== "RESOLVED_SWAPS" ||
        own(r, "policyPending") !== null
      ) {
        refuse("FACT_NOT_RESOLVED_SWAPS");
      }
      if (own(h, "err") !== null) refuse("POLICY_PENDING_FAILED_TRANSACTION");

      // The helper's entry for this signature, from the exchange slice 3 bound.
      if (entries === null) continue;
      const mine = entries.filter((x) => own(x, "signature") === s);
      const atSeq = entries.filter((x) => own(x, "seq") === seq);
      if (mine.length === 0 && atSeq.length === 0) {
        refuse("EVENTS_UNAVAILABLE");
        continue;
      }
      if (
        seq === null ||
        mine.length !== 1 ||
        atSeq.length !== 1 ||
        own(mine[0], "seq") !== seq ||
        mine[0] !== atSeq[0]
      ) {
        refuse("EVENTS_BINDING_MISMATCH");
        continue;
      }
      const events = arr(own(mine[0], "events"));
      if (events === null || events.length === 0) {
        refuse("EVENTS_UNAVAILABLE");
        continue;
      }
      row.eventCount = events.length;

      // Ingestion accounting: consistency only, never a source of counts.
      if (
        own(ingestion, "status") !== "COMPLETE" ||
        row.ingestionTotal === null ||
        row.ingestionTotal !== row.ingestionAccepted ||
        own(ingestion, "rejected") !== 0 ||
        own(ingestion, "unattempted") !== 0 ||
        own(ingestion, "indeterminate") !== 0 ||
        row.ingestionTotal !== events.length
      ) {
        refuse("INGESTION_ACCOUNTING_MISMATCH");
      }

      collected.push({
        signature: s,
        events,
        historySlot: own(h, "slot"),
        historyBlockTime: own(h, "blockTime"),
        verifiedSlot: own(r, "verifiedSlot"),
        verifiedBlockTimeSec: own(r, "verifiedBlockTimeSec"),
        hostReceivedAtMs: own(r, "hostReceivedAtMs"),
      });
    }
    const c = collectCpmmPaperFlowEvents(collected, { poolAddress, candidateMint, window: W, D });
    for (const code of c.refusals) refuse(code);
    counted.push(...c.events);
  }

  if (refusals.size > 0 || W === null || D === null || executionContext === null) {
    return result(refusals, rec, { perSignature });
  }
  const buys = counted.filter((e) => e.side === "BUY").length;
  const sells = counted.length - buys;
  const flowRatio = cpmmPaperFlowRatio(buys, sells);
  const epoch = own(observation, "epoch") as number;
  return result(refusals, rec, {
    counts: { buys, sells, flowRatio, unit: "SWAP_EVENTS" },
    events: [...counted].sort((a, b) => (a.eventId < b.eventId ? -1 : 1)),
    perSignature,
    paperFlow: {
      policy: CPMM_PAPER_FLOW_POLICY,
      executionContext,
      validatedEpoch: epoch,
      windowStartMs: W.startMs,
      windowEndMs: W.endMs,
      timeBasis: "ON_CHAIN",
      decisionTimeMs: D,
      decisionAgeMs: rec.timing.decisionAgeMs!,
      reason: `PAPER_ONLY_FLOW_ELIGIBLE: ${buys} buys, ${sells} sells from ${counted.length} corroborated target-pool swap events in ${comparison!.matched.length} reconciled transactions under declared provider-relative assumptions`,
    },
  });
}

/** One matched transaction's helper events with the facts they must agree with. */
export interface CpmmPaperFlowEntry {
  readonly signature: string;
  readonly events: readonly unknown[];
  /** The verified history record's slot and block time. */
  readonly historySlot: unknown;
  readonly historyBlockTime: unknown;
  /** The ledger first record's verified slot, block time and receipt. */
  readonly verifiedSlot: unknown;
  readonly verifiedBlockTimeSec: unknown;
  readonly hostReceivedAtMs: unknown;
}

export interface CpmmPaperFlowEventContext {
  readonly poolAddress: unknown;
  readonly candidateMint: unknown;
  readonly window: { readonly startMs: number; readonly endMs: number };
  readonly D: number;
}

/**
 * Pure (contract §5): validates every event field by field and refuses duplicate canonical keys
 * across the window (P3). Any refusal means no count. The evaluator applies it to genuine helper
 * output only; it is exported so each rule can be tested directly, since genuine decoder output
 * never carries a malformed or duplicated event. Never throws.
 */
export function collectCpmmPaperFlowEvents(
  entries: readonly CpmmPaperFlowEntry[],
  context: CpmmPaperFlowEventContext,
): { readonly events: readonly CpmmPaperFlowEvent[]; readonly refusals: readonly string[] } {
  const refusals = new Set<string>();
  const events: CpmmPaperFlowEvent[] = [];
  try {
    const keys = new Set<string>();
    for (const entry of arr(entries) ?? []) {
      for (const e of arr(own(entry, "events")) ?? []) {
        const ok = checkEvent(e, entry as CpmmPaperFlowEntry, context, (c) => refusals.add(c));
        if (ok === null) continue;
        if (keys.has(ok.eventId)) {
          refusals.add("EVENT_DUPLICATED");
          continue;
        }
        keys.add(ok.eventId);
        events.push(ok);
      }
    }
  } catch {
    refusals.add("INVALID_INPUT");
  }
  return deepFreeze({ events: refusals.size === 0 ? events : [], refusals: [...refusals].sort() });
}

/** Contract §5: every field checked; a refused event refuses the window. */
function checkEvent(
  e: unknown,
  entry: CpmmPaperFlowEntry,
  c: CpmmPaperFlowEventContext,
  refuse: (code: string) => void,
): CpmmPaperFlowEvent | null {
  let ok = true;
  const bad = (field: string) => {
    refuse(`EVENT_INVALID:${field}`);
    ok = false;
  };
  const s = own(entry, "signature");
  const signature = own(e, "signature");
  const outer = own(e, "outerInstructionIndex");
  const swapIndex = own(e, "swapIndex");
  const eventId = own(e, "eventId");
  const slot = own(e, "slot");
  const blockTimeSec = own(e, "blockTimeSec");
  const ts = own(e, "eventTimestampMs");
  const receipt = own(e, "receiptTimestampMs");
  const side = own(e, "side");
  const tokenAmount = own(e, "tokenAmount");
  const solAmount = own(e, "solAmount");
  const W = own(c, "window");
  const startMs = own(W, "startMs");
  const endMs = own(W, "endMs");
  const D = own(c, "D");
  if (!isStr(s) || signature !== s) bad("signature");
  if (!isInt(outer)) bad("outerInstructionIndex");
  if (!isInt(swapIndex)) bad("swapIndex");
  if (eventId !== `${String(s)}:${String(outer)}:${String(swapIndex)}`) bad("eventId");
  if (!isStr(own(c, "poolAddress")) || own(e, "poolId") !== own(c, "poolAddress")) bad("poolId");
  if (!isStr(own(c, "candidateMint")) || own(e, "tokenMint") !== own(c, "candidateMint")) {
    bad("tokenMint");
  }
  if (!isInt(slot) || slot !== own(entry, "historySlot") || slot !== own(entry, "verifiedSlot")) {
    bad("slot");
  }
  if (
    !isInt(blockTimeSec) ||
    blockTimeSec !== own(entry, "historyBlockTime") ||
    blockTimeSec !== own(entry, "verifiedBlockTimeSec")
  ) {
    bad("blockTimeSec");
  }
  if (
    !isInt(ts) ||
    !isInt(blockTimeSec) ||
    !isInt(startMs) ||
    !isInt(endMs) ||
    ts !== blockTimeSec * 1000 ||
    ts < startMs ||
    ts >= endMs
  ) {
    bad("eventTimestampMs");
  }
  if (own(e, "timestampProvenance") !== "ON_CHAIN_BLOCK_TIME") bad("timestampProvenance");
  if (!isInt(receipt) || !isInt(D) || receipt !== own(entry, "hostReceivedAtMs") || receipt > D) {
    bad("receiptTimestampMs");
  }
  if (side !== "BUY" && side !== "SELL") bad("side");
  if (!isStr(tokenAmount) || !DECIMAL.test(tokenAmount)) bad("tokenAmount");
  if (!isStr(solAmount) || !DECIMAL.test(solAmount)) bad("solAmount");
  if (!ok) return null;
  return {
    eventId: eventId as string,
    signature: s as string,
    side: side as "BUY" | "SELL",
    slot: slot as number,
    blockTimeSec: blockTimeSec as number,
    outerInstructionIndex: outer as number,
    swapIndex: swapIndex as number,
    tokenAmount: tokenAmount as string,
    solAmount: solAmount as string,
  };
}
