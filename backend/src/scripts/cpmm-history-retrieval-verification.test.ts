/**
 * V5 history verification (contract §8, §9, revision 5.3) over synthetic inputs: the binding
 * checks, R1–R5, the dispositions (R3: complete HTTP errors, RPC errors and null results keep their
 * own; a transaction result's signature is checked), conformance, tiers, the observed timing
 * report, attribution, the sealed bootstrap page and (revision 5.3a) the sealed tracker evidence:
 * a tracker copy is judged from its sealed response, and check 8 counts reservations as well as
 * dispatches. Offline; no session, no network.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import {
  CPMM_HISTORY_RETRIEVAL_PURPOSE,
  cpmmHistoryRetrievalSet,
  type CpmmHistoryPageRecord,
} from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";
import {
  CPMM_TX_PURPOSE,
  cpmmGetTransactionRequestBody,
} from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import {
  pageResponse,
  syntheticSignature,
} from "../candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.js";
import {
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5 as V5,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL as LABEL,
} from "./cpmm-active-window-composition.js";
import { cpmmActiveWindowProfileSha256 } from "./cpmm-active-window-result-evidence.js";
import {
  CPMM_HISTORY_TRANSACTION_VERSION,
  cpmmHistoryCanonicalJson,
  readCpmmSealedBootstrapPage,
  readCpmmSealedTrackerEvidence,
  verifyCpmmHistoryRetrieval,
  type CpmmHistoryRetrievalVerificationInput,
} from "./cpmm-history-retrieval-verification.js";

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;

const T_ACK = 1_794_829_500_000;
const E = T_ACK + 65_000;
const END = E - V5.history.dispatchEndBeforeEnumerationMs;
const D = E + 8_000;
const BOOT_AT = T_ACK - 2_000;
const S_SCHED = "a".repeat(64);
const sig = (n: number) => syntheticSignature(500 + n);
const tx = (s: string | null, id: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    result: { slot: 1, transaction: { signatures: s === null ? [] : [s] } },
  });

function records(n: number): CpmmHistoryPageRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    signature: sig(i + 1),
    slot: 1_000 - i,
    blockTime: Math.floor(BOOT_AT / 1000) - 5 - i,
    err: null,
  }));
}

/** The input, loosely typed and mutable so each case can damage it. */
interface World {
  input: {
    -readonly [K in Exclude<
      keyof CpmmHistoryRetrievalVerificationInput,
      "trackerEvidence"
    >]: Doc | null;
  } & {
    /** Absent: genuine sealed tracker evidence for the ledger's tracker entries (see `run`). */
    trackerEvidence?: Doc | null;
    manifest: Doc;
    lifecycle: Doc;
    decisionState: Doc | null;
    observationLedger: { entries: Doc[] } | null;
    bundle: Doc | null;
  };
  L: Doc[];
  B: Doc[];
  scheduler: Doc;
  ledger: Doc[];
}

/** A genuine synthetic V5 history: `n` eligible signatures, each retrieved in turn. */
function world(n = 4, o: { dispatched?: number } = {}): World {
  const set = cpmmHistoryRetrievalSet(records(n), BOOT_AT, V5.history);
  const count = o.dispatched ?? set.H;
  const L: Doc[] = set.eligible.slice(0, count).map((e, i) => ({
    seq: 10 + i,
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: CPMM_HISTORY_RETRIEVAL_PURPOSE,
    requestedIdentity: e.signature,
    jsonRpcId: 100 + i,
    dispatchedAtMs: T_ACK + i * 2_500,
    completedAtMs: T_ACK + i * 2_500 + 300,
    httpStatus: 200,
    bodyComplete: true,
    error: null,
  }));
  const B = L.map((e) => ({
    seq: e.seq,
    entry: { ...e },
    requestBody: cpmmGetTransactionRequestBody(
      e.requestedIdentity,
      e.jsonRpcId,
      CPMM_HISTORY_TRANSACTION_VERSION,
    ),
    bodyState: "COMPLETE",
    body: { state: "ORIGINAL", text: tx(e.requestedIdentity, e.jsonRpcId) },
  }));
  const enumeration = {
    seq: 50,
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: "CPMM_HISTORY_CUTOFF_SLOT",
    requestedIdentity: "cutoff",
    jsonRpcId: 900,
    dispatchedAtMs: E + 10,
    completedAtMs: E + 200,
    httpStatus: 200,
    bodyComplete: true,
    error: null,
  };
  const ledger = [...L, enumeration];
  const scheduler: Doc = {
    kind: "CPMM_HISTORY_SCHEDULER_RECORD",
    version: 1,
    limits: { ...V5.history },
    H: set.H,
    trackerCapacity: 22 - set.H,
    eligible: set.eligible.map((e) => ({ ...e })),
    tAckMs: T_ACK,
    attempts: L.map((e, i) => ({
      n: i + 1,
      kind: "DISPATCHED",
      atMs: e.dispatchedAtMs,
      rank: i + 1,
      signature: e.requestedIdentity,
      reason: null,
      seq: e.seq,
    })),
    classifications: [] as Doc[],
  };
  const input = {
    frozenLimits: V5 as never,
    frozenLabel: LABEL,
    manifest: {
      version: 5,
      profile: {
        label: LABEL,
        profileSha256: cpmmActiveWindowProfileSha256(V5),
        schedulerRecordSha256: S_SCHED,
      },
      retrieval: { role: "RETRIEVAL", status: "PRESENT", schedulerRecordSha256: S_SCHED },
      security: { status: "ABSENT" },
    },
    lifecycle: {
      profile: { label: LABEL, limits: JSON.parse(JSON.stringify(V5)) as Doc },
      phases: { acknowledgedAtMs: T_ACK },
    },
    decisionState: {
      decisionTimeMs: D,
      collectorEpoch: { acknowledgedAtMs: T_ACK },
      ownerQueue: {
        transitionPrefixAsOfDecision: [] as Doc[],
        transitionsTruncatedAtDecision: false,
      },
      enumeration: { cutoff: { blockTimeSec: Math.floor((E - 2_000) / 1000) } },
    },
    observationLedger: { entries: ledger },
    bootstrapPage: { seq: 1, completedAtMs: BOOT_AT, set },
    bundle: {
      status: "READ",
      manifestSha256: "b".repeat(64),
      scheduler,
      schedulerSha256: S_SCHED,
      exchanges: B,
    },
  } as unknown as World["input"];
  return { input, L, B, scheduler, ledger };
}
/**
 * Genuine sealed tracker evidence for every tracker entry in the ledger: a transaction naming the
 * requested signature, and a reserved resolution-ledger record per signature. A case that sets
 * `trackerEvidence` itself (including null) replaces it.
 */
function genuineTracker(w: World): Doc {
  const tracker = (w.input.observationLedger?.entries ?? []).filter(
    (e) => e.purpose === CPMM_TX_PURPOSE,
  );
  return {
    responses: new Map(
      tracker.map((e) => [
        e.seq,
        { state: "ORIGINAL", text: tx(e.requestedIdentity, e.jsonRpcId) },
      ]),
    ),
    ledgerRecords: [...new Set(tracker.map((e) => e.requestedIdentity as string))].map((s) => ({
      signature: s,
      factKind: "RESOLVED_SWAPS",
    })),
  };
}
const run = (w: World) =>
  verifyCpmmHistoryRetrieval({
    ...w.input,
    trackerEvidence:
      w.input.trackerEvidence === undefined ? genuineTracker(w) : w.input.trackerEvidence,
  } as unknown as CpmmHistoryRetrievalVerificationInput);
/** Rewrites an exchange in both L and B (a genuine exchange of another shape). */
function both(w: World, i: number, entry: Partial<Doc>, body?: Doc | null) {
  Object.assign(w.L[i]!, entry);
  w.B[i]!.entry = { ...w.L[i]! };
  if (body !== undefined) w.B[i]!.body = body;
}
/** A tracker exchange in the verified ledger: complete, HTTP 200, no error. */
function trackerEntry(seq: number, signature: string, dispatchedAtMs: number): Doc {
  return {
    seq,
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: CPMM_TX_PURPOSE,
    requestedIdentity: signature,
    jsonRpcId: seq,
    dispatchedAtMs,
    completedAtMs: dispatchedAtMs + 300,
    httpStatus: 200,
    bodyComplete: true,
    error: null,
  };
}
/**
 * H 3, ranks 1 and 3 retrieved; rank 2 skipped at run time as covered by the tracker's copy
 * (seq 5, completed before the skip).
 */
function coveredWorld(): World {
  const w = world(3, { dispatched: 2 });
  w.L[1]!.requestedIdentity = sig(3);
  both(w, 1, {}, { state: "ORIGINAL", text: tx(sig(3), 101) });
  w.B[1]!.requestBody = cpmmGetTransactionRequestBody(
    sig(3),
    101,
    CPMM_HISTORY_TRANSACTION_VERSION,
  );
  w.scheduler.classifications = [
    {
      rank: 2,
      signature: sig(2),
      classification: "HISTORY_COVERED",
      atMs: T_ACK + 2_000,
      phase: "RUN",
    },
  ];
  w.input.observationLedger!.entries.push(trackerEntry(5, sig(2), T_ACK - 1_000));
  return w;
}
/** Complete HTTP 200 tracker bodies that are not a transaction naming the requested signature. */
const NOT_USABLE: readonly [string, (id: number) => string][] = [
  ["a null result", (id) => JSON.stringify({ jsonrpc: "2.0", id, result: null })],
  [
    "an RPC error",
    (id) => JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32_000, message: "x" } }),
  ],
  ["another signature", (id) => tx(sig(9), id)],
];
/** The world's genuine sealed tracker evidence with one response replaced. */
function withResponse(w: World, seq: number, response: Doc): Doc {
  const ev = genuineTracker(w);
  (ev.responses as Map<number, Doc>).set(seq, response);
  w.input.trackerEvidence = ev;
  return ev;
}

describe("V5 history verification: genuine, unavailable and zero-entry inputs", () => {
  it("a genuine history is AVAILABLE and bound; every retrieval is RETRIEVED; attribution NOT_ESTABLISHED", () => {
    const v = run(world());
    expect(v.findings).toEqual([]);
    expect(v.coverage).toBe("AVAILABLE");
    expect(v.ledgerBinding).toEqual({ status: "BOUND", historyEntries: 4, bundleEntries: 4 });
    expect(v.derived).toMatchObject({
      H: 4,
      trackerCapacity: 18,
      tAckMs: T_ACK,
      enumerationAtMs: E,
      historyDispatchEndMs: END,
      decisionTimeMs: D,
      configuredHoldBoundMs: 5_000,
      transitions: "COMPLETE",
    });
    expect(v.dispositions.map((d) => d.disposition)).toEqual(Array(4).fill("RETRIEVED"));
    expect(Object.values(v.attribution)).toEqual(Array(6).fill("NOT_ESTABLISHED"));
    expect(Object.isFrozen(v) && Object.isFrozen(v.dispositions[0])).toBe(true);
    // The profile digest the verifier recomputes is the composition's.
    expect(sha(cpmmHistoryCanonicalJson(V5))).toBe(cpmmActiveWindowProfileSha256(V5));
  });

  it("revision 5.3: an unavailable verified ledger is UNAVAILABLE coverage, never a ledger finding", () => {
    const w = world();
    w.input.observationLedger = null;
    const v = run(w);
    expect(v.coverage).toBe("UNAVAILABLE");
    expect(v.unavailable).toEqual(["RETRIEVAL_LEDGER_UNAVAILABLE"]);
    expect(v.findings).toEqual([]);
    expect(v.ledgerBinding).toEqual({
      status: "UNAVAILABLE",
      historyEntries: null,
      bundleEntries: null,
    });
    expect(v.dispositions).toEqual([]);
  });

  it("revision 5.3 (separate regression): a verified ledger with zero history entries is AVAILABLE", () => {
    // H 0: every page record failed.
    const none = world(0);
    const v0 = run(none);
    expect(v0.coverage).toBe("AVAILABLE");
    expect(v0.ledgerBinding).toEqual({ status: "BOUND", historyEntries: 0, bundleEntries: 0 });
    expect(v0.derived.H).toBe(0);
    // H 3, all yielded until the close (V5-T30 (ii)): zero entries, still bound and AVAILABLE.
    const yielded = world(3, { dispatched: 0 });
    yielded.input.observationLedger!.entries.push({
      seq: 5,
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose: CPMM_TX_PURPOSE,
      requestedIdentity: "tracked",
      jsonRpcId: 7,
      dispatchedAtMs: T_ACK - 10,
      completedAtMs: END + 1,
      httpStatus: 200,
      bodyComplete: true,
      error: null,
    });
    yielded.scheduler.attempts = [
      {
        n: 1,
        kind: "YIELD",
        atMs: T_ACK,
        rank: 1,
        signature: sig(1),
        reason: "HISTORY_YIELDED",
        seq: null,
      },
    ];
    yielded.scheduler.classifications = [1, 2, 3].map((rank) => ({
      rank,
      signature: sig(rank),
      classification: "HISTORY_NOT_REACHED",
      atMs: E,
      phase: "CLOSE",
    }));
    const v3 = run(yielded);
    expect(v3.coverage).toBe("AVAILABLE");
    expect(v3.findings).toEqual([]);
    expect(v3.ledgerBinding).toEqual({ status: "BOUND", historyEntries: 0, bundleEntries: 0 });
    expect(v3.attempts[0]).toMatchObject({ kind: "YIELD", tier: "CONSISTENT" });
  });

  it("no decision state or no sealed bootstrap page: UNAVAILABLE, with the reason", () => {
    const a = world();
    a.input.decisionState = null;
    expect(run(a)).toMatchObject({
      coverage: "UNAVAILABLE",
      unavailable: ["DECISION_NOT_CAPTURED"],
    });
    const b = world();
    (b.input as Doc).bootstrapPage = null;
    expect(run(b).unavailable).toContain("HISTORY_SET_UNAVAILABLE");
    // No acknowledgement time anywhere: the window cannot be judged; unavailable, not refused.
    const c = world();
    c.input.decisionState = null;
    delete (c.input.lifecycle as Doc).phases;
    expect(run(c)).toMatchObject({
      coverage: "UNAVAILABLE",
      unavailable: ["DECISION_NOT_CAPTURED", "HISTORY_WINDOW_UNBOUNDED"],
      findings: [],
    });
  });

  it("never throws on malformed input", () => {
    const w = world();
    (w.input.observationLedger as Doc).entries = null;
    const v = run(w);
    expect(v.findings).toContain("HISTORY_VERIFIER_THREW");
    // Fail closed: a verifier failure refuses history coverage.
    expect(v.coverage).toBe("REFUSED");
  });
});

describe("V5 history verification: R3 and the dispositions (revision 5.3)", () => {
  it("complete HTTP errors, RPC errors and null results keep their own dispositions; no ledger finding", () => {
    const w = world();
    both(w, 0, { httpStatus: 503 }, { state: "ORIGINAL", text: "busy" });
    both(
      w,
      1,
      {},
      { state: "ORIGINAL", text: '{"jsonrpc":"2.0","id":101,"error":{"code":-32000}}' },
    );
    both(w, 2, {}, { state: "ORIGINAL", text: '{"jsonrpc":"2.0","id":102,"result":null}' });
    const v = run(w);
    expect(v.findings).toEqual([]);
    expect(v.coverage).toBe("AVAILABLE");
    expect(v.dispositions.map((d) => d.disposition)).toEqual([
      "HTTP_ERROR",
      "RPC_ERROR",
      "NOT_FOUND",
      "RETRIEVED",
    ]);
  });

  it("a transaction result's signature is checked: another or no signature is an altered pair", () => {
    const w = world();
    both(w, 1, {}, { state: "ORIGINAL", text: tx(sig(1), 101) });
    both(w, 2, {}, { state: "ORIGINAL", text: tx(null, 102) });
    const v = run(w);
    expect(v.findings).toEqual([
      "RETRIEVAL_LEDGER_ENTRY_ALTERED:11:responseIdentity",
      "RETRIEVAL_LEDGER_ENTRY_ALTERED:12:responseIdentity",
    ]);
    expect(v.coverage).toBe("REFUSED");
    expect(v.dispositions.map((d) => d.disposition)).toEqual([
      "RETRIEVED",
      "EVIDENCE_INVALID",
      "EVIDENCE_INVALID",
      "RETRIEVED",
    ]);
  });

  it("dispositions in order: timed out, aborted at the close, in flight at D, completed after D, evidence invalid", () => {
    const w = world(8);
    both(
      w,
      0,
      {
        error: "REQUEST_TIMED_OUT",
        completedAtMs: w.L[0]!.dispatchedAtMs + 5_000,
        bodyComplete: false,
      },
      null,
    );
    both(w, 1, { error: "REQUEST_ABORTED", bodyComplete: false }, null);
    both(w, 2, { completedAtMs: null, httpStatus: null, bodyComplete: false }, null);
    both(w, 3, { completedAtMs: D + 1 });
    both(w, 4, {}, { state: "REDACTED" });
    both(w, 5, { bodyComplete: false }, { state: "ORIGINAL", text: "{" });
    both(w, 6, {}, { state: "ORIGINAL", text: "not json" });
    const v = run(w);
    expect(v.dispositions.map((d) => d.disposition)).toEqual([
      "TIMED_OUT",
      "ABORTED_AT_CLOSE",
      "IN_FLIGHT_AT_D",
      "COMPLETED_AFTER_D",
      "EVIDENCE_INVALID",
      "EVIDENCE_INVALID",
      "EVIDENCE_INVALID",
      "RETRIEVED",
    ]);
    // Completing after D needs a hold far past the bound: recorded only.
    expect(v.findings).toEqual(["HISTORY_HOLD_OVERRUN:13:60501"]);
    expect(v.coverage).toBe("AVAILABLE");
  });

  it("DUPLICATE_OF_TRACKED records which copy was used; RETRIEVED_IN_W marks a block time in W", () => {
    const w = world();
    w.input.observationLedger!.entries.push({
      seq: 70,
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose: CPMM_TX_PURPOSE,
      requestedIdentity: sig(1),
      jsonRpcId: 70,
      dispatchedAtMs: T_ACK + 20_000,
      completedAtMs: T_ACK + 20_300,
      httpStatus: 200,
      bodyComplete: true,
      error: null,
    });
    const cutoff = Math.floor(BOOT_AT / 1000) - 5 - 1 + 30;
    w.input.decisionState!.enumeration.cutoff.blockTimeSec = cutoff;
    const v = run(w);
    expect(v.dispositions[0]!.annotations).toEqual([
      { annotation: "DUPLICATE_OF_TRACKED", trackerCopy: "USABLE_BY_D", copyUsed: "TRACKER" },
      { annotation: "RETRIEVED_IN_W" },
    ]);
    expect(v.dispositions[3]!.annotations).toEqual([{ annotation: "RETRIEVED_IN_W" }]);
  });
});

describe("V5 history verification: binding checks and conformance", () => {
  it("the profile binding comes from the frozen constant only", () => {
    const cases: [(w: World) => void, string][] = [
      [
        (w) => (w.input.lifecycle.profile.label = "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4"),
        "PROFILE_LABEL",
      ],
      [(w) => (w.input.manifest.profile.label = "X"), "PROFILE_LABEL"],
      [(w) => (w.input.lifecycle.profile.limits.history.maxDispatches = 7), "PROFILE_LIMITS"],
      [
        (w) => (w.input.manifest.profile.profileSha256 = "0".repeat(64)),
        "PROFILE_BINDING_MISMATCH",
      ],
      [
        (w) =>
          (w.input.manifest.security = {
            status: "PRESENT",
            profileLabel: "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4",
            profileSha256: w.input.manifest.profile.profileSha256,
          }),
        "PROFILE_BINDING_MISMATCH",
      ],
      [(w) => (w.scheduler.limits.requestTimeoutMs = 6_000), "HISTORY_CONSTANTS_MISMATCH"],
      [(w) => (w.scheduler.tAckMs = T_ACK + 1), "HISTORY_CONSTANTS_MISMATCH"],
      [(w) => (w.scheduler.H = 3), "HISTORY_SET_MISMATCH"],
      [(w) => w.scheduler.eligible.reverse(), "HISTORY_SET_MISMATCH"],
      [
        (w) => (w.input.manifest.profile.schedulerRecordSha256 = "c".repeat(64)),
        "HISTORY_SCHEDULER_EVIDENCE_MISSING",
      ],
    ];
    for (const [edit, finding] of cases) {
      const w = world();
      edit(w);
      const v = run(w);
      expect(v.findings, finding).toContain(finding);
      expect(v.coverage, finding).toBe("REFUSED");
    }
  });

  it("R1, R2, R4: missing, extra and unreadable bundle entries", () => {
    const a = world();
    a.input.bundle!.exchanges = a.B.slice(1);
    expect(run(a).findings).toEqual(["RETRIEVAL_LEDGER_ENTRY_MISSING:10"]);
    const b = world();
    b.input.bundle!.exchanges = [...b.B, { ...b.B[0]!, seq: 99 }, b.B[1]];
    expect(run(b).findings).toEqual([
      "RETRIEVAL_LEDGER_ENTRY_EXTRA:11",
      "RETRIEVAL_LEDGER_ENTRY_EXTRA:99",
    ]);
    const c = world();
    c.input.bundle = { status: "MISSING" };
    expect(run(c).findings).toEqual([
      "HISTORY_SCHEDULER_EVIDENCE_MISSING",
      "RETRIEVAL_BUNDLE_MISSING",
    ]);
    const d = world();
    d.input.bundle = { status: "DIGEST_MISMATCH", detail: "MANIFEST" };
    expect(run(d).findings).toContain("RETRIEVAL_BUNDLE_DIGEST_MISMATCH");
    const e = world();
    e.input.bundle!.exchanges[2].entry.httpStatus = 500;
    e.input.bundle!.exchanges[3].requestBody = null;
    expect(run(e).findings).toEqual([
      "RETRIEVAL_LEDGER_ENTRY_ALTERED:12:httpStatus",
      "RETRIEVAL_LEDGER_ENTRY_ALTERED:13:requestBody",
    ]);
  });

  it("conformance: the window, the budget, the timeout, the tracker capacity", () => {
    const early = world();
    both(early, 0, { dispatchedAtMs: T_ACK - 1 });
    expect(run(early).findings).toContain("HISTORY_DISPATCH_OUTSIDE_WINDOW:10");
    const late = world();
    both(late, 3, { dispatchedAtMs: END, completedAtMs: END + 300 });
    expect(run(late).findings).toContain("HISTORY_DISPATCH_OUTSIDE_WINDOW:13");
    const over = world(2);
    over.input.bootstrapPage = {
      seq: 1,
      completedAtMs: BOOT_AT,
      set: cpmmHistoryRetrievalSet(records(1), BOOT_AT, V5.history),
    };
    over.scheduler.H = 1;
    over.scheduler.trackerCapacity = 21;
    over.scheduler.eligible = over.scheduler.eligible.slice(0, 1);
    expect(run(over).findings).toContain("HISTORY_BUDGET_EXCEEDED");
    const timeout = world();
    both(
      timeout,
      0,
      { error: "REQUEST_TIMED_OUT", completedAtMs: T_ACK + 4_000, bodyComplete: false },
      null,
    );
    expect(run(timeout).findings).toEqual(["HISTORY_TIMEOUT_INCONSISTENT:10"]);
    const capacity = world();
    for (let i = 0; i < 19; i++) {
      capacity.input.observationLedger!.entries.push({
        seq: 200 + i,
        lane: "SOLANA_RPC",
        owner: "FLOW",
        purpose: CPMM_TX_PURPOSE,
        requestedIdentity: `T${i}`,
        jsonRpcId: 200 + i,
        dispatchedAtMs: T_ACK + 12_000 + i * 2_500,
        completedAtMs: T_ACK + 12_000 + i * 2_500 + 100,
        httpStatus: 200,
        bodyComplete: true,
        error: null,
      });
    }
    const c = run(capacity);
    expect(c.findings).toEqual([
      "TRACKER_CAPACITY_EXCEEDED:DISPATCHES",
      "TRACKER_CAPACITY_EXCEEDED:RESERVATIONS",
    ]);
    expect(c.coverage).toBe("REFUSED");
  });

  it("recorded-only findings: a dispatch while the tracker is busy (with and without transitions), an order not supported, a hold overrun", () => {
    const busy = world();
    busy.input.observationLedger!.entries.push({
      seq: 60,
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose: CPMM_TX_PURPOSE,
      requestedIdentity: "tracked",
      jsonRpcId: 60,
      dispatchedAtMs: T_ACK + 2_400,
      completedAtMs: T_ACK + 2_600,
      httpStatus: 200,
      bodyComplete: true,
      error: null,
    });
    const b = run(busy);
    expect(b.findings).toEqual(["HISTORY_DISPATCH_WHILE_TRACKER_BUSY:11"]);
    expect(b.coverage).toBe("AVAILABLE");
    busy.input.decisionState!.ownerQueue.transitionsTruncatedAtDecision = true;
    expect(run(busy).findings).toEqual(["HISTORY_DISPATCH_WHILE_TRACKER_BUSY:11:LEDGER_ONLY"]);
    const order = world();
    const [x, y] = [order.L[0]!, order.L[1]!];
    [x.requestedIdentity, y.requestedIdentity] = [y.requestedIdentity, x.requestedIdentity];
    for (const i of [0, 1]) {
      both(
        order,
        i,
        {},
        {
          state: "ORIGINAL",
          text: tx(order.L[i]!.requestedIdentity as string, order.L[i]!.jsonRpcId as number),
        },
      );
      order.B[i]!.requestBody = cpmmGetTransactionRequestBody(
        order.L[i]!.requestedIdentity as string,
        order.L[i]!.jsonRpcId as number,
        CPMM_HISTORY_TRANSACTION_VERSION,
      );
    }
    expect(run(order).findings).toContain("HISTORY_ORDER_UNSUPPORTED:11");
    const overrun = world();
    both(overrun, 0, { completedAtMs: T_ACK + 7_000 });
    const o = run(overrun);
    expect(o.findings).toEqual(["HISTORY_HOLD_OVERRUN:10:2000"]);
    expect(o.coverage).toBe("AVAILABLE");
  });
});

describe("V5 history verification: tiers and the attempt log", () => {
  it("close classifications: CAP after the H-th dispatch is VERIFIED; a NOT_REACHED claim after the budget is UNSUPPORTED", () => {
    const w = world(10);
    expect(w.L).toHaveLength(8);
    w.scheduler.classifications = [9, 10].map((rank) => ({
      rank,
      signature: sig(rank),
      classification: "HISTORY_CAP",
      atMs: E,
      phase: "CLOSE",
    }));
    const v = run(w);
    expect(v.classifications.map((c) => c.tier)).toEqual(["VERIFIED", "VERIFIED"]);
    expect(v.findings).toEqual([]);
    w.scheduler.classifications[0].classification = "HISTORY_NOT_REACHED";
    const u = run(w);
    expect(u.classifications[0]!.tier).toBe("UNSUPPORTED");
    expect(u.findings).toEqual(["HISTORY_CLAIM_UNSUPPORTED:HISTORY_NOT_REACHED:9"]);
  });

  it("a run-time covered skip needs usable tracker evidence before it; a run-time reserved skip is never supported", () => {
    const w = coveredWorld();
    const v = run(w);
    expect(v.findings).toEqual([]);
    expect(v.classifications[0]).toMatchObject({
      classification: "HISTORY_COVERED",
      tier: "VERIFIED",
    });
    // Without the tracker's evidence the covered claim is unsupported, and so is the order.
    const ledger = w.input.observationLedger!.entries;
    ledger.splice(
      ledger.findIndex((e) => e.seq === 5),
      1,
    );
    const u = run(w);
    expect(u.findings).toEqual([
      "HISTORY_CLAIM_UNSUPPORTED:HISTORY_COVERED:2",
      "HISTORY_ORDER_UNSUPPORTED:RANK_2",
    ]);
    w.scheduler.classifications[0].classification = "HISTORY_TRACKER_RESERVED";
    expect(run(w).findings).toContain("HISTORY_CLAIM_UNSUPPORTED:HISTORY_TRACKER_RESERVED:2");
  });

  it("revision 5.3c: a reserved close classification needs a resolution record written before the close; queued owner work has none", () => {
    const w = world(3, { dispatched: 2 });
    w.scheduler.classifications = [
      {
        rank: 3,
        signature: sig(3),
        classification: "HISTORY_TRACKER_RESERVED",
        atMs: E,
        phase: "CLOSE",
      },
    ];
    w.input.decisionState!.ownerQueue.transitionPrefixAsOfDecision = [
      {
        seq: 1,
        kind: "ENQUEUED",
        atMs: T_ACK + 9_000,
        signature: sig(3),
        receivedAtMs: T_ACK + 9_000,
      },
      {
        seq: 2,
        kind: "DEQUEUED_ACCOUNT_START",
        atMs: E + 1_000,
        signature: sig(3),
        receivedAtMs: T_ACK + 9_000,
      },
    ];
    // Queued before the close and dequeued after it: the account call that writes the record, and
    // so the scheduler's PENDING record, comes after the close.
    const queued = run(w);
    expect(queued.classifications[0]!.tier).toBe("UNSUPPORTED");
    expect(queued.findings).toEqual(["HISTORY_CLAIM_UNSUPPORTED:HISTORY_TRACKER_RESERVED:3"]);
    w.input.decisionState!.ownerQueue.transitionPrefixAsOfDecision = [];
    expect(run(w).findings).toContain("HISTORY_CLAIM_UNSUPPORTED:HISTORY_TRACKER_RESERVED:3");
    // Dequeued before the close, its exchange still in flight after the bracket: written, pending.
    w.input.decisionState!.ownerQueue.transitionPrefixAsOfDecision = [
      {
        seq: 1,
        kind: "ENQUEUED",
        atMs: T_ACK + 9_000,
        signature: sig(3),
        receivedAtMs: T_ACK + 9_000,
      },
      {
        seq: 2,
        kind: "DEQUEUED_ACCOUNT_START",
        atMs: T_ACK + 9_500,
        signature: sig(3),
        receivedAtMs: T_ACK + 9_000,
      },
    ];
    const entries = w.input.observationLedger!.entries;
    entries.push({ ...trackerEntry(40, sig(3), T_ACK + 9_600), completedAtMs: D + 1_000 });
    entries.sort((a, b) => (a.seq as number) - (b.seq as number));
    const v = run(w);
    expect(v.classifications[0]!.tier).toBe("CONSISTENT");
    expect(v.findings).toEqual([]);
  });

  it("attempts: a yield needs the tracker busy; any attempt after the budget is unsupported", () => {
    const w = world(2);
    // A yield at a time the tracker was idle (n 2), then an entry after the H-th dispatch (n 4).
    w.scheduler.attempts.splice(1, 0, {
      n: 2,
      kind: "YIELD",
      atMs: T_ACK + 1_000,
      rank: 2,
      signature: sig(2),
      reason: "HISTORY_YIELDED",
      seq: null,
    });
    w.scheduler.attempts[2].n = 3;
    w.scheduler.attempts.push({
      n: 4,
      kind: "ENTER",
      atMs: T_ACK + 9_000,
      rank: 2,
      signature: sig(2),
      reason: null,
      seq: null,
    });
    const v = run(w);
    expect(v.findings).toEqual([
      "HISTORY_ATTEMPT_AFTER_BUDGET",
      "HISTORY_CLAIM_UNSUPPORTED:YIELD:2",
    ]);
    expect(v.attempts.map((a) => a.tier)).toEqual([
      "RECORDED_ONLY",
      "UNSUPPORTED",
      "RECORDED_ONLY",
      "UNSUPPORTED",
    ]);
  });

  /**
   * world(2) (history at T_ACK and T_ACK + 2,500) with one tracker notification between: its
   * owner transitions (relative times; `kinds` in order) and its HTTP exchange, plus a yield
   * logged at `yieldAt` (n 2).
   */
  const ownerWorld = (o: {
    transitions: [string, number][];
    exchange?: [number, number];
    yieldAt: number;
  }) => {
    const w = world(2);
    if (o.exchange !== undefined) {
      const e = trackerEntry(5, "tracked", T_ACK + o.exchange[0]);
      e.completedAtMs = T_ACK + o.exchange[1];
      w.input.observationLedger!.entries.push(e);
      w.input.observationLedger!.entries.sort((a, b) => a.seq - b.seq);
    }
    w.input.decisionState!.ownerQueue.transitionPrefixAsOfDecision = o.transitions.map(
      ([kind, at], i) => ({
        seq: i + 1,
        kind,
        atMs: T_ACK + at,
        frameSequence: 1,
        notificationSequence: 1,
        signature: "tracked",
        receivedAtMs: T_ACK + 590,
      }),
    );
    w.scheduler.attempts.splice(1, 0, {
      n: 2,
      kind: "YIELD",
      atMs: T_ACK + o.yieldAt,
      rank: 2,
      signature: sig(2),
      reason: "HISTORY_YIELDED",
      seq: null,
    });
    w.scheduler.attempts[2].n = 3;
    return w;
  };
  const yieldOf = (w: World) => {
    const v = run(w);
    return { tier: v.attempts.find((a) => a.kind === "YIELD")!.tier, findings: v.findings };
  };

  it("a yield in the same millisecond as the tracker's zero-latency exchange and settlement is RECORDED_ONLY: the order is not recorded", () => {
    // The owner started at +600; the exchange and the settlement both at +1,250, as the yield.
    const tie = ownerWorld({
      transitions: [
        ["DIRECT_ACCOUNT_START", 600],
        ["ACCOUNT_SETTLED", 1_250],
      ],
      exchange: [1_250, 1_250],
      yieldAt: 1_250,
    });
    expect(yieldOf(tie)).toEqual({ tier: "RECORDED_ONLY", findings: [] });
    // The owner starting in the yield's millisecond is just as ambiguous.
    const start = ownerWorld({
      transitions: [
        ["DIRECT_ACCOUNT_START", 1_250],
        ["ACCOUNT_SETTLED", 1_400],
      ],
      exchange: [1_300, 1_350],
      yieldAt: 1_250,
    });
    expect(yieldOf(start)).toEqual({ tier: "RECORDED_ONLY", findings: [] });
  });

  it("a yield after the tracker's HTTP response but before the owner settles is CONSISTENT; queued work is busy too", () => {
    // HTTP completion at +900 stays the exchange's completion; the owner settles at +1,400.
    const gap = ownerWorld({
      transitions: [
        ["DIRECT_ACCOUNT_START", 600],
        ["ACCOUNT_SETTLED", 1_400],
      ],
      exchange: [700, 900],
      yieldAt: 1_100,
    });
    expect(yieldOf(gap)).toEqual({ tier: "CONSISTENT", findings: [] });
    expect(run(gap).timing.tracker).toMatchObject([{ seq: 5, laneWaitMs: 100 }]);
    // Queued, not yet started: the owner's queue is not idle either.
    const queued = ownerWorld({
      transitions: [
        ["ENQUEUED", 600],
        ["DEQUEUED_ACCOUNT_START", 1_200],
        ["ACCOUNT_SETTLED", 1_350],
      ],
      exchange: [1_250, 1_300],
      yieldAt: 900,
    });
    expect(yieldOf(queued)).toEqual({ tier: "CONSISTENT", findings: [] });
    // With the transitions truncated, only the ledger is left: idleness cannot be shown.
    gap.input.decisionState!.ownerQueue.transitionsTruncatedAtDecision = true;
    expect(yieldOf(gap)).toEqual({ tier: "RECORDED_ONLY", findings: [] });
  });

  it("a yield while the tracker is provably idle is UNSUPPORTED; a history dispatch before the owner settles is a busy dispatch", () => {
    const idle = ownerWorld({
      transitions: [
        ["DIRECT_ACCOUNT_START", 600],
        ["ACCOUNT_SETTLED", 1_000],
      ],
      exchange: [700, 900],
      yieldAt: 1_500,
    });
    expect(yieldOf(idle)).toEqual({
      tier: "UNSUPPORTED",
      findings: ["HISTORY_CLAIM_UNSUPPORTED:YIELD:2"],
    });
    // Queued work abandoned before the yield leaves the owner idle.
    const abandoned = ownerWorld({
      transitions: [
        ["ENQUEUED", 600],
        ["ABANDONED", 800],
      ],
      yieldAt: 1_000,
    });
    expect(yieldOf(abandoned)).toEqual({
      tier: "UNSUPPORTED",
      findings: ["HISTORY_CLAIM_UNSUPPORTED:YIELD:2"],
    });
    // History dispatching at +2,500 while the owner still settles (until +2,600) is busy; at
    // the settlement's own millisecond it is ambiguous, not a finding.
    const late = ownerWorld({
      transitions: [
        ["DIRECT_ACCOUNT_START", 600],
        ["ACCOUNT_SETTLED", 2_600],
      ],
      exchange: [700, 900],
      yieldAt: 1_100,
    });
    expect(run(late).findings).toEqual(["HISTORY_DISPATCH_WHILE_TRACKER_BUSY:11"]);
    const atEdge = ownerWorld({
      transitions: [
        ["DIRECT_ACCOUNT_START", 600],
        ["ACCOUNT_SETTLED", 2_500],
      ],
      exchange: [700, 900],
      yieldAt: 1_100,
    });
    expect(run(atEdge).findings).toEqual([]);
  });
});

describe("V5 history verification: close-time reservations (revision 5.3c)", () => {
  type Transition = readonly [kind: string, atRelE: number | null, extra?: Doc];
  interface CloseCase {
    /** H spent (H 8, rank 9, the bracket `[E, E + 10]`) or left (H 3, 2 charged, rank 3). */
    readonly spent: boolean;
    readonly cls: string;
    /** Notification 1's owner transitions, relative to `E`; a settlement is `RECORDED`. */
    readonly transitions: readonly Transition[];
    /** The tracker's failed exchange (an RPC error), relative to `E`; null: never completed. */
    readonly exchange?: readonly [number, number | null];
    readonly truncated?: boolean;
    /** The recorded close time; `E` unless given (null: missing). */
    readonly atMs?: number | null;
  }
  function closeWorld(o: CloseCase): { w: World; rank: number } {
    const w = o.spent ? world(10) : world(3, { dispatched: 2 });
    const rank = o.spent ? 9 : 3;
    const s = sig(rank);
    if (o.exchange !== undefined) {
      const [from, to] = o.exchange;
      const e = trackerEntry(40, s, E + from);
      if (to === null)
        Object.assign(e, { completedAtMs: null, httpStatus: null, bodyComplete: false });
      else e.completedAtMs = E + to;
      const entries = w.input.observationLedger!.entries;
      entries.push(e);
      entries.sort((a, b) => (a.seq as number) - (b.seq as number));
      withResponse(w, 40, { state: "ORIGINAL", text: NOT_USABLE[1]![1](40) });
    }
    w.scheduler.classifications = [
      {
        rank,
        signature: s,
        classification: o.cls,
        atMs: o.atMs === undefined ? E : o.atMs,
        phase: "CLOSE",
      },
    ];
    const q = w.input.decisionState!.ownerQueue;
    q.transitionPrefixAsOfDecision = o.transitions.map(([kind, at, extra], i) => ({
      seq: i + 1,
      kind,
      atMs: at === null ? null : E + at,
      frameSequence: 1,
      notificationSequence: 1,
      signature: s,
      receivedAtMs: E - 5_000,
      ...(kind === "ACCOUNT_SETTLED" ? { outcome: "RECORDED", disposition: "UNRESOLVED" } : {}),
      ...extra,
    }));
    q.transitionsTruncatedAtDecision = o.truncated === true;
    return { w, rank };
  }
  const judge = (o: CloseCase) => {
    const { w, rank } = closeWorld(o);
    const v = run(w);
    return { tier: v.classifications.find((c) => c.rank === rank)!.tier, findings: v.findings };
  };
  const unsupported = (cls: string, spent: boolean) => [
    `HISTORY_CLAIM_UNSUPPORTED:${cls}:${spent ? 9 : 3}`,
  ];
  /** Which claim the scheduler makes without a pending record. */
  const unreserved = (spent: boolean) => (spent ? "HISTORY_CAP" : "HISTORY_NOT_REACHED");
  // The account call at E − 3,000; the failed exchange from E − 2,900 to E − 2,700.
  const START: Transition = ["DIRECT_ACCOUNT_START", -3_000];
  const FAILED = [-2_900, -2_700] as const;

  it("a failed response that completed before the close, its resolution still pending: RESERVED is RECORDED_ONLY, never UNSUPPORTED, and CAP or NOT_REACHED is not VERIFIED", () => {
    for (const spent of [true, false]) {
      // The owner settles the notification after the close: the record turned final somewhere
      // between the exchange's end and the settlement, which the sealed evidence does not time.
      const gap: Omit<CloseCase, "cls"> = {
        spent,
        transitions: [START, ["ACCOUNT_SETTLED", 5_000]],
        exchange: FAILED,
      };
      expect(judge({ ...gap, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
        tier: "RECORDED_ONLY",
        findings: [],
      });
      expect(judge({ ...gap, cls: unreserved(spent) })).toEqual({
        tier: "RECORDED_ONLY",
        findings: [],
      });
    }
  });

  it("an exchange still in flight shows the record pending: RESERVED VERIFIED (budget spent) or CONSISTENT (left); CAP and NOT_REACHED UNSUPPORTED", () => {
    const inFlight = {
      transitions: [START, ["ACCOUNT_SETTLED", 9_000]],
      exchange: [-2_900, 8_800],
    } as const;
    expect(judge({ ...inFlight, spent: true, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
      tier: "VERIFIED",
      findings: [],
    });
    expect(judge({ ...inFlight, spent: false, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
      tier: "CONSISTENT",
      findings: [],
    });
    for (const spent of [true, false]) {
      expect(judge({ ...inFlight, spent, cls: unreserved(spent) })).toEqual({
        tier: "UNSUPPORTED",
        findings: unsupported(unreserved(spent), spent),
      });
    }
    // An exchange that never completed, with no settlement, keeps the record pending as well.
    expect(
      judge({
        spent: true,
        cls: "HISTORY_TRACKER_RESERVED",
        transitions: [START],
        exchange: [-2_900, null],
      }),
    ).toEqual({ tier: "VERIFIED", findings: [] });
  });

  it("a failure finalized before the close: CAP VERIFIED, NOT_REACHED CONSISTENT, RESERVED UNSUPPORTED", () => {
    const finalized = {
      transitions: [START, ["ACCOUNT_SETTLED", -2_600]],
      exchange: FAILED,
    } as const;
    expect(judge({ ...finalized, spent: true, cls: "HISTORY_CAP" })).toEqual({
      tier: "VERIFIED",
      findings: [],
    });
    // Budget left: the bracket starts at the last history dispatch, before the record was written.
    expect(judge({ ...finalized, spent: false, cls: "HISTORY_NOT_REACHED" })).toEqual({
      tier: "CONSISTENT",
      findings: [],
    });
    for (const spent of [true, false]) {
      expect(judge({ ...finalized, spent, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
        tier: "UNSUPPORTED",
        findings: unsupported("HISTORY_TRACKER_RESERVED", spent),
      });
    }
    // An account call the ledger refused wrote no record at all.
    const refused = {
      spent: true,
      transitions: [
        START,
        ["ACCOUNT_SETTLED", -2_990, { outcome: "CAPACITY_REFUSED", disposition: null }],
      ],
    } as const;
    expect(judge({ ...refused, cls: "HISTORY_CAP" })).toEqual({ tier: "VERIFIED", findings: [] });
    expect(judge({ ...refused, cls: "HISTORY_TRACKER_RESERVED" }).tier).toBe("UNSUPPORTED");
  });

  it("queued owner work is not a pending record; the account call at the dequeue writes one", () => {
    const queued = {
      spent: true,
      transitions: [
        ["ENQUEUED", -3_000],
        ["DEQUEUED_ACCOUNT_START", 1_000],
        ["ACCOUNT_SETTLED", 1_500],
      ],
      exchange: [1_100, 1_400],
    } as const;
    expect(judge({ ...queued, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
      tier: "UNSUPPORTED",
      findings: unsupported("HISTORY_TRACKER_RESERVED", true),
    });
    expect(judge({ ...queued, cls: "HISTORY_CAP" })).toEqual({ tier: "VERIFIED", findings: [] });
    const dequeued = {
      spent: true,
      transitions: [
        ["ENQUEUED", -3_000],
        ["DEQUEUED_ACCOUNT_START", -2_000],
        ["ACCOUNT_SETTLED", 9_000],
      ],
      exchange: [-1_900, 8_800],
    } as const;
    expect(judge({ ...dequeued, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
      tier: "VERIFIED",
      findings: [],
    });
  });

  it("ties: a settlement, an exchange's end or the account call in the close's millisecond leaves the order unresolved: RECORDED_ONLY", () => {
    const ties: Omit<CloseCase, "cls">[] = [
      { spent: true, transitions: [START, ["ACCOUNT_SETTLED", 0]], exchange: FAILED },
      { spent: true, transitions: [START, ["ACCOUNT_SETTLED", 5_000]], exchange: [-2_900, 0] },
      {
        spent: true,
        transitions: [
          ["DIRECT_ACCOUNT_START", 0],
          ["ACCOUNT_SETTLED", 9_000],
        ],
        exchange: [1, 8_800],
      },
    ];
    for (const t of ties) {
      for (const cls of ["HISTORY_TRACKER_RESERVED", "HISTORY_CAP"]) {
        expect(judge({ ...t, cls })).toEqual({ tier: "RECORDED_ONLY", findings: [] });
      }
    }
    // One millisecond after the close, the exchange's end orders it: the record was pending.
    expect(
      judge({
        spent: true,
        cls: "HISTORY_TRACKER_RESERVED",
        transitions: [START, ["ACCOUNT_SETTLED", 5_000]],
        exchange: [-2_900, 1],
      }).tier,
    ).toBe("CONSISTENT");
  });

  it("missing evidence: truncated transitions, a settlement without a time or outcome, or no close time leave it RECORDED_ONLY; the ledger alone still shows an exchange in flight", () => {
    const missing: Omit<CloseCase, "cls">[] = [
      // Truncated after the account call: the settlement is not in the prefix.
      { spent: true, transitions: [START], exchange: FAILED, truncated: true },
      // Truncated before it: the ledger alone, the exchange ended before the close.
      { spent: true, transitions: [], exchange: FAILED, truncated: true },
      { spent: true, transitions: [START, ["ACCOUNT_SETTLED", null]], exchange: FAILED },
      {
        spent: true,
        transitions: [START, ["ACCOUNT_SETTLED", -2_600, { outcome: undefined }]],
        exchange: FAILED,
      },
      // A truncated prefix without the signature: no record is shown, none is ruled out.
      { spent: true, transitions: [], truncated: true },
      // A duplicate call after the close: the record was written by a call not shown.
      {
        spent: true,
        transitions: [
          ["DIRECT_ACCOUNT_START", 1_000],
          ["ACCOUNT_SETTLED", 1_010, { outcome: "DUPLICATE", disposition: null }],
        ],
      },
    ];
    for (const m of missing) {
      for (const cls of ["HISTORY_TRACKER_RESERVED", "HISTORY_CAP"]) {
        expect(judge({ ...m, cls })).toEqual({ tier: "RECORDED_ONLY", findings: [] });
      }
    }
    expect(
      judge({
        spent: true,
        cls: "HISTORY_TRACKER_RESERVED",
        transitions: [],
        exchange: [-2_900, 8_800],
        truncated: true,
      }),
    ).toEqual({ tier: "VERIFIED", findings: [] });
    // Budget left, finalized inside the bracket: the recorded close time decides, and it is missing.
    expect(
      judge({
        spent: false,
        cls: "HISTORY_NOT_REACHED",
        transitions: [START, ["ACCOUNT_SETTLED", -2_600]],
        exchange: FAILED,
        atMs: null,
      }),
    ).toEqual({ tier: "RECORDED_ONLY", findings: [] });
  });

  it("complete transitions with no record beside a tracker exchange leave pending unknown (RECORDED_ONLY); truncated transitions keep the ledger fallback", () => {
    // The tracker's exchange for the signature is in flight across the whole bracket.
    const IN_FLIGHT = [-2_900, 8_800] as const;
    const noRecord: Omit<CloseCase, "cls">[] = [
      // No owner transition for the signature at all.
      { spent: true, transitions: [], exchange: IN_FLIGHT },
      // Only a call the ledger refused, which wrote no record.
      {
        spent: true,
        transitions: [
          START,
          ["ACCOUNT_SETTLED", -2_990, { outcome: "CAPACITY_REFUSED", disposition: null }],
        ],
        exchange: IN_FLIGHT,
      },
    ];
    for (const c of noRecord) {
      for (const cls of ["HISTORY_TRACKER_RESERVED", "HISTORY_CAP"]) {
        expect(judge({ ...c, cls })).toEqual({ tier: "RECORDED_ONLY", findings: [] });
      }
    }
    // Budget left, too: neither the reserved nor the not-reached claim is decided.
    for (const cls of ["HISTORY_TRACKER_RESERVED", "HISTORY_NOT_REACHED"]) {
      expect(judge({ spent: false, cls, transitions: [], exchange: IN_FLIGHT })).toEqual({
        tier: "RECORDED_ONLY",
        findings: [],
      });
    }
    // The control: the same ledger with the transitions truncated. The call may lie beyond the
    // prefix, so the exchange in flight shows the record pending.
    const truncated = { spent: true, transitions: [], exchange: IN_FLIGHT, truncated: true };
    expect(judge({ ...truncated, cls: "HISTORY_TRACKER_RESERVED" })).toEqual({
      tier: "VERIFIED",
      findings: [],
    });
    expect(judge({ ...truncated, cls: "HISTORY_CAP" })).toEqual({
      tier: "UNSUPPORTED",
      findings: ["HISTORY_CLAIM_UNSUPPORTED:HISTORY_CAP:9"],
    });
    // And complete transitions with no record and no exchange still rule the record out.
    expect(judge({ spent: true, cls: "HISTORY_CAP", transitions: [] })).toEqual({
      tier: "VERIFIED",
      findings: [],
    });
  });
});

describe("V5 history verification: the observed timing report", () => {
  it("history holds, the tracker's waits and the enumeration start, all observations; two items not reported", () => {
    const w = world(2);
    both(
      w,
      1,
      {
        error: "REQUEST_TIMED_OUT",
        completedAtMs: w.L[1]!.dispatchedAtMs + 5_400,
        bodyComplete: false,
      },
      null,
    );
    w.input.observationLedger!.entries.push({
      seq: 30,
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose: CPMM_TX_PURPOSE,
      requestedIdentity: "tracked",
      jsonRpcId: 30,
      dispatchedAtMs: T_ACK + 8_000,
      completedAtMs: T_ACK + 8_200,
      httpStatus: 200,
      bodyComplete: true,
      error: null,
    });
    w.input.observationLedger!.entries.sort((a, b) => a.seq - b.seq);
    w.input.decisionState!.ownerQueue.transitionPrefixAsOfDecision = [
      {
        seq: 1,
        kind: "DIRECT_ACCOUNT_START",
        atMs: T_ACK + 3_000,
        signature: "tracked",
        receivedAtMs: T_ACK + 2_990,
      },
    ];
    const t = run(w).timing as Doc;
    expect(t.provenance).toBe("OBSERVED");
    expect(t.configuredHoldBoundMs).toEqual({ value: 5_000, provenance: "PROFILE_VALUE" });
    expect(t.history).toEqual([
      {
        seq: 10,
        observedHoldMs: 2_500,
        holdEndedBy: "RESPONSE",
        timeoutCallbackLatenessMs: null,
        releaseAfterEMs: null,
      },
      {
        seq: 11,
        observedHoldMs: 5_400,
        holdEndedBy: "TIMEOUT",
        timeoutCallbackLatenessMs: 400,
        releaseAfterEMs: null,
      },
    ]);
    expect(t.tracker).toEqual([
      expect.objectContaining({
        seq: 30,
        notificationToDispatchMs: 5_010,
        laneWaitMs: 5_000,
        holdOverlapMs: 2_500 + 0 + 2_400,
        label: "TOTAL_WAIT",
      }),
    ]);
    expect(t.enumeration).toMatchObject({ seq: 50, enumerationStartWaitMs: 10, holdOverlapMs: 0 });
    expect(t.trackerCapacityRefusals).toBe("NOT_REPORTED_IN_THIS_VERSION");
    expect(t.queueWaitTimeoutOverlapMs).toBe("NOT_REPORTED_IN_THIS_VERSION");
  });
});

describe("V5 history verification: sealed tracker evidence (revision 5.3a)", () => {
  /** world() with a tracker copy of rank 1's signature: complete, HTTP 200, before D. */
  const duplicate = () => {
    const w = world();
    w.input.observationLedger!.entries.push(trackerEntry(70, sig(1), T_ACK + 20_000));
    return w;
  };
  const copyOf = (w: World) => run(w).dispositions[0]!;

  it("a complete HTTP 200 tracker response with a null result, an RPC error or another signature is not a usable copy: the valid history copy wins", () => {
    expect(copyOf(duplicate())).toMatchObject({
      disposition: "RETRIEVED",
      annotations: [
        { annotation: "DUPLICATE_OF_TRACKED", trackerCopy: "USABLE_BY_D", copyUsed: "TRACKER" },
      ],
    });
    for (const [label, body] of NOT_USABLE) {
      const w = duplicate();
      withResponse(w, 70, { state: "ORIGINAL", text: body(70) });
      const v = run(w);
      expect(v.findings, label).toEqual([]);
      expect(v.coverage, label).toBe("AVAILABLE");
      expect(v.dispositions[0], label).toMatchObject({
        disposition: "RETRIEVED",
        annotations: [
          { annotation: "DUPLICATE_OF_TRACKED", trackerCopy: "FAILED", copyUsed: "HISTORY" },
        ],
      });
    }
    // A sealed body that cannot be read is not evidence of a usable copy either.
    for (const response of [{ state: "REDACTED" }, { state: "UNAVAILABLE" }]) {
      const w = duplicate();
      withResponse(w, 70, response);
      expect(copyOf(w).annotations).toEqual([
        { annotation: "DUPLICATE_OF_TRACKED", trackerCopy: "UNVERIFIED", copyUsed: "HISTORY" },
      ]);
    }
    const missing = duplicate();
    (withResponse(missing, 70, {}).responses as Map<number, Doc>).delete(70);
    expect(copyOf(missing).annotations).toEqual([
      { annotation: "DUPLICATE_OF_TRACKED", trackerCopy: "UNVERIFIED", copyUsed: "HISTORY" },
    ]);
  });

  it("HISTORY_COVERED is VERIFIED only by a sealed transaction naming the signature; a body that cannot be read leaves it recorded only", () => {
    for (const [label, body] of NOT_USABLE) {
      const w = coveredWorld();
      withResponse(w, 5, { state: "ORIGINAL", text: body(5) });
      const v = run(w);
      expect(v.classifications[0], label).toMatchObject({ tier: "UNSUPPORTED" });
      expect(v.findings, label).toEqual([
        "HISTORY_CLAIM_UNSUPPORTED:HISTORY_COVERED:2",
        "HISTORY_ORDER_UNSUPPORTED:RANK_2",
      ]);
    }
    const redacted = coveredWorld();
    withResponse(redacted, 5, { state: "REDACTED" });
    const r = run(redacted);
    expect(r.classifications[0]).toMatchObject({ tier: "RECORDED_ONLY" });
    expect(r.findings).toEqual([]);
    const none = coveredWorld();
    none.input.trackerEvidence = null;
    expect(run(none).classifications[0]).toMatchObject({ tier: "RECORDED_ONLY" });
  });

  /** H 4 (capacity 18): two tracker dispatches after the history, within the budget. */
  const reserving = (extra: { signature: string; factKind: string | null }[]) => {
    const w = world();
    const entries = w.input.observationLedger!.entries;
    entries.push(trackerEntry(200, "T0", T_ACK + 12_000), trackerEntry(201, "T1", T_ACK + 14_500));
    const ev = genuineTracker(w);
    ev.ledgerRecords = [...(ev.ledgerRecords as Doc[]), ...extra];
    w.input.trackerEvidence = ev;
    return w;
  };
  const facts = (n: number, factKind: string | null, prefix = "R") =>
    Array.from({ length: n }, (_, i) => ({ signature: `${prefix}${i}`, factKind }));

  it("check 8 counts the tracker's reservations as well as its dispatches against 22 − H", () => {
    // Two dispatches, 19 reservations (17 refused after the reservation): over 18.
    const over = run(reserving(facts(17, "REQUEST_REFUSED")));
    expect(over.findings).toEqual(["TRACKER_CAPACITY_EXCEEDED:RESERVATIONS"]);
    expect(over.coverage).toBe("REFUSED");
    expect(over.derived).toMatchObject({
      trackerCapacity: 18,
      trackerDispatches: 2,
      trackerReservations: { evidence: "VERIFIED", count: 19, lowerBound: 19, upperBound: 19 },
    });
    // Exactly at the capacity, with every fact given before a reservation left out.
    const at = run(
      reserving([
        ...facts(16, "REQUEST_REFUSED"),
        { signature: "X1", factKind: "TRACKING_CAPACITY_REACHED" },
        { signature: "X2", factKind: "INVALID_GATE" },
        { signature: "X3", factKind: "INVALID_NOTIFICATION" },
        { signature: "X4", factKind: "DUPLICATE_NOTIFICATION" },
      ]),
    );
    expect(at.findings).toEqual([]);
    expect(at.coverage).toBe("AVAILABLE");
    expect(at.derived.trackerReservations).toEqual({
      evidence: "VERIFIED",
      count: 18,
      lowerBound: 18,
      upperBound: 18,
    });
    // A dispatch with no reserving record: the records are incomplete, not a count of zero.
    const w = reserving([]);
    (w.input.trackerEvidence!.ledgerRecords as Doc[]).length = 0;
    expect(run(w).derived.trackerReservations).toEqual({
      evidence: "TRUNCATED",
      count: null,
      lowerBound: 2,
      upperBound: 2,
    });
  });

  it("truncated reservation evidence is never a verified count: a possible excess is unavailable, an established one refuses", () => {
    // 16 known reservations and 3 unknown facts: between 16 and 19, so it may exceed 18.
    const maybe = run(reserving([...facts(14, "REQUEST_REFUSED"), ...facts(3, null, "U")]));
    expect(maybe.findings).toEqual([]);
    expect(maybe.coverage).toBe("UNAVAILABLE");
    expect(maybe.unavailable).toEqual(["TRACKER_RESERVATIONS_TRUNCATED"]);
    expect(maybe.derived.trackerReservations).toEqual({
      evidence: "TRUNCATED",
      count: null,
      lowerBound: 16,
      upperBound: 19,
    });
    // Unknown facts that cannot reach the capacity: still no count, but nothing unavailable.
    const within = run(reserving(facts(1, null, "U")));
    expect(within.coverage).toBe("AVAILABLE");
    expect(within.derived.trackerReservations).toEqual({
      evidence: "TRUNCATED",
      count: null,
      lowerBound: 2,
      upperBound: 3,
    });
    // Known reservations alone over the capacity: an established excess, whatever is unknown.
    const excess = run(reserving([...facts(17, "REQUEST_REFUSED"), ...facts(1, null, "U")]));
    expect(excess.findings).toEqual(["TRACKER_CAPACITY_EXCEEDED:RESERVATIONS"]);
    expect(excess.coverage).toBe("REFUSED");
    expect(excess.derived.trackerReservations).toMatchObject({
      evidence: "TRUNCATED",
      count: null,
    });
    // No resolution-ledger records: only the dispatched signatures bound it from below.
    const unread = reserving([]);
    unread.input.trackerEvidence!.ledgerRecords = null;
    const u = run(unread);
    expect(u.coverage).toBe("UNAVAILABLE");
    expect(u.unavailable).toEqual(["TRACKER_RESERVATIONS_UNAVAILABLE"]);
    expect(u.derived.trackerReservations).toEqual({
      evidence: "UNAVAILABLE",
      count: null,
      lowerBound: 2,
      upperBound: null,
    });
  });
});

describe("V5 sealed bootstrap page", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const bundle = (o: { redacted?: boolean; path?: string } = {}) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "v5-bootstrap-"));
    dirs.push(dir);
    const text = pageResponse(41, records(3));
    const doc = {
      kind: "CPMM_HISTORY_EXCHANGE",
      seq: 1,
      requestKind: "BOOTSTRAP_PAGE",
      entry: { seq: 3, jsonRpcId: 41, completedAtMs: BOOT_AT },
      body: {
        originalSha256: sha(text),
        storedEncoding: "utf8",
        stored: text,
        payloadRedacted: o.redacted === true,
        payloadOmitted: null,
        withheldReason: null,
      },
    };
    const docText = `${JSON.stringify(doc)}\n`;
    const rel = o.path ?? "exchanges/000001.json";
    mkdirSync(path.join(dir, "exchanges"));
    writeFileSync(path.join(dir, "exchanges", "000001.json"), docText);
    const manifest = `${JSON.stringify({ files: [{ path: rel, bytes: docText.length, sha256: sha(docText) }] })}\n`;
    writeFileSync(path.join(dir, "history-manifest.json"), manifest);
    return { dir, digest: sha(manifest) };
  };

  it("reads the page through the manifest digest and gives the history set", () => {
    const b = bundle();
    const p = readCpmmSealedBootstrapPage(b.dir, b.digest, V5.history);
    expect(p).toMatchObject({ seq: 3, completedAtMs: BOOT_AT });
    expect(p!.set.H).toBe(3);
    expect(p!.set.eligible.map((e) => e.signature)).toEqual([sig(1), sig(2), sig(3)]);
  });

  it("refuses a wrong digest, a redacted body, a relative directory and a path outside the sealed shape", () => {
    const b = bundle();
    expect(readCpmmSealedBootstrapPage(b.dir, "0".repeat(64), V5.history)).toBeNull();
    const r = bundle({ redacted: true });
    expect(readCpmmSealedBootstrapPage(r.dir, r.digest, V5.history)).toBeNull();
    expect(readCpmmSealedBootstrapPage("relative", b.digest, V5.history)).toBeNull();
    const t = bundle({ path: "exchanges/../../outside.json" });
    expect(readCpmmSealedBootstrapPage(t.dir, t.digest, V5.history)).toBeNull();
  });
});

describe("V5 sealed tracker evidence (observation bundle reader)", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const payload = (text: string, o: { redacted?: boolean; base64?: boolean } = {}) => ({
    originalSha256: sha(text),
    storedEncoding: o.base64 === true ? "base64" : "utf8",
    stored: o.base64 === true ? Buffer.from(text).toString("base64") : text,
    payloadRedacted: o.redacted === true,
    payloadOmitted: null,
    withheldReason: null,
  });
  const exchange = (seq: number, purpose: string, body: Doc | null, bodyState = "COMPLETE") => ({
    kind: "CPMM_OBSERVATION_EXCHANGE",
    entry: { seq, purpose, jsonRpcId: seq },
    bodyState,
    body,
  });
  const observation = (o: { ledgerStatus?: string; tamper?: string; extra?: Doc[] } = {}) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "v5-observation-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, "exchanges"));
    const files: Doc[] = [];
    const put = (rel: string, doc: unknown) => {
      const text = `${JSON.stringify(doc)}\n`;
      writeFileSync(path.join(dir, ...rel.split("/")), text);
      files.push({ path: rel, bytes: text.length, sha256: sha(text) });
    };
    put("exchanges/000003.json", exchange(3, CPMM_TX_PURPOSE, payload(tx(sig(1), 3))));
    put(
      "exchanges/000004.json",
      exchange(4, CPMM_TX_PURPOSE, payload(tx(sig(2), 4), { base64: true })),
    );
    put("exchanges/000005.json", exchange(5, CPMM_TX_PURPOSE, payload("x", { redacted: true })));
    put("exchanges/000006.json", exchange(6, CPMM_TX_PURPOSE, null, "NOT_READ"));
    put("exchanges/000007.json", exchange(7, "CPMM_POOL_ACCOUNT", payload("{}")));
    put(
      "exchanges/000008.json",
      exchange(8, CPMM_TX_PURPOSE, {
        ...payload(tx(sig(3), 8)),
        originalSha256: sha("another body"),
      }),
    );
    put("ledger.json", {
      records:
        o.ledgerStatus === undefined
          ? {
              status: "READ",
              value: [
                { signature: sig(1), factKind: "RESOLVED_SWAPS", disposition: "RESOLVED" },
                { signature: sig(2), factKind: null, disposition: "PENDING" },
              ],
            }
          : { status: o.ledgerStatus },
      epochs: { status: "READ", value: [] },
    });
    for (const e of o.extra ?? []) put(e.path as string, e.doc);
    if (o.tamper !== undefined) writeFileSync(path.join(dir, ...o.tamper.split("/")), "{}\n");
    const manifest = `${JSON.stringify({ files })}\n`;
    writeFileSync(path.join(dir, "cpmm-observation-manifest.json"), manifest);
    return { dir, digest: sha(manifest) };
  };

  it("reads tracker bodies by seq and the resolution-ledger facts through the manifest digest", () => {
    const b = observation();
    const ev = readCpmmSealedTrackerEvidence(b.dir, b.digest)!;
    expect([...ev.responses.keys()]).toEqual([3, 4, 5, 6, 8]);
    expect(ev.responses.get(3)).toEqual({ state: "ORIGINAL", text: tx(sig(1), 3) });
    expect(ev.responses.get(4)).toEqual({ state: "ORIGINAL", text: tx(sig(2), 4) });
    expect(ev.responses.get(5)).toEqual({ state: "REDACTED" });
    expect(ev.responses.get(6)).toEqual({ state: "UNAVAILABLE" });
    // Stored bytes that are not the original's: not read as the response.
    expect(ev.responses.get(8)).toEqual({ state: "UNAVAILABLE" });
    expect(ev.ledgerRecords).toEqual([
      { signature: sig(1), factKind: "RESOLVED_SWAPS" },
      { signature: sig(2), factKind: null },
    ]);
    // Records the recorder did not supply are not read as an empty list.
    const n = observation({ ledgerStatus: "NOT_SUPPLIED" });
    expect(readCpmmSealedTrackerEvidence(n.dir, n.digest)!.ledgerRecords).toBeNull();
  });

  it("refuses a wrong digest, an altered listed file, a relative directory and a repeated seq", () => {
    const b = observation();
    expect(readCpmmSealedTrackerEvidence(b.dir, "0".repeat(64))).toBeNull();
    expect(readCpmmSealedTrackerEvidence("relative", b.digest)).toBeNull();
    const t = observation({ tamper: "exchanges/000003.json" });
    expect(readCpmmSealedTrackerEvidence(t.dir, t.digest)).toBeNull();
    const l = observation({ tamper: "ledger.json" });
    expect(readCpmmSealedTrackerEvidence(l.dir, l.digest)).toBeNull();
    const r = observation({
      extra: [
        {
          path: "exchanges/000009.json",
          doc: exchange(3, CPMM_TX_PURPOSE, payload(tx(sig(3), 3))),
        },
      ],
    });
    expect(readCpmmSealedTrackerEvidence(r.dir, r.digest)).toBeNull();
    // A listed path outside the sealed shape is never read.
    const o = observation({ extra: [{ path: "exchanges/index.json", doc: { exchanges: [] } }] });
    expect(readCpmmSealedTrackerEvidence(o.dir, o.digest)).not.toBeNull();
  });
});

describe("History stays out of the one-minute reconciliation (plan §6, static)", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const HISTORY_MODULES = [
    path.resolve(HERE, "../candidate-scanner/CpmmHistoryRetrievalScheduler.ts"),
    path.resolve(HERE, "cpmm-history-retrieval-evidence.ts"),
    path.resolve(HERE, "cpmm-history-retrieval-verification.ts"),
  ];
  /** Every source file reachable from `roots` through relative imports and re-exports. */
  const closure = (roots: readonly string[]) => {
    const seen = new Set<string>();
    const unresolved: string[] = [];
    const todo = [...roots];
    while (todo.length > 0) {
      const file = todo.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)) {
        const spec = m[1]!;
        if (spec.endsWith(".json")) continue;
        const target = path.resolve(path.dirname(file), spec.replace(/\.js$/, ".ts"));
        if (existsSync(target)) todo.push(target);
        else unresolved.push(`${path.basename(file)} -> ${spec}`);
      }
    }
    return { files: seen, unresolved };
  };

  it("the reconciliation, the flow policy and the window placement reach no history module", () => {
    for (const m of HISTORY_MODULES) expect(existsSync(m), m).toBe(true);
    const { files, unresolved } = closure([
      path.resolve(HERE, "cpmm-window-reconciliation.ts"),
      path.resolve(HERE, "cpmm-paper-flow-policy.ts"),
      path.resolve(HERE, "../candidate-scanner/CpmmWindowPlacement.ts"),
    ]);
    expect(unresolved).toEqual([]);
    // The traversal reaches the observation evidence reader the reconciliation uses.
    expect(files.has(path.resolve(HERE, "cpmm-pool-observation-evidence.ts"))).toBe(true);
    for (const m of HISTORY_MODULES) expect(files.has(m), m).toBe(false);
  });

  it("the scheduler reaches neither the resolution ledger nor the reconciliation", () => {
    const { files, unresolved } = closure([HISTORY_MODULES[0]!]);
    expect(unresolved).toEqual([]);
    for (const banned of [
      "../candidate-scanner/CpmmResolutionAccountingLedger.ts",
      "cpmm-window-reconciliation.ts",
      "cpmm-paper-flow-policy.ts",
    ]) {
      expect(files.has(path.resolve(HERE, banned)), banned).toBe(false);
    }
  });
});
