/**
 * V5 history verification (contract §8, §9, revision 5.3) over synthetic inputs: the binding
 * checks, R1–R5, the dispositions (R3: complete HTTP errors, RPC errors and null results keep their
 * own; a transaction result's signature is checked), conformance, tiers, the observed timing
 * report, attribution and the sealed bootstrap page. Offline; no session, no network.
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
  input: { -readonly [K in keyof CpmmHistoryRetrievalVerificationInput]: Doc | null } & {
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
const run = (w: World) =>
  verifyCpmmHistoryRetrieval(w.input as unknown as CpmmHistoryRetrievalVerificationInput);
/** Rewrites an exchange in both L and B (a genuine exchange of another shape). */
function both(w: World, i: number, entry: Partial<Doc>, body?: Doc | null) {
  Object.assign(w.L[i]!, entry);
  w.B[i]!.entry = { ...w.L[i]! };
  if (body !== undefined) w.B[i]!.body = body;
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
    expect(c.findings).toEqual(["TRACKER_CAPACITY_EXCEEDED"]);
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
    const w = world(3, { dispatched: 2 });
    // Rank 2 was skipped as covered; ranks 1 and 3 were retrieved.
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
    w.input.observationLedger!.entries.push({
      seq: 5,
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose: CPMM_TX_PURPOSE,
      requestedIdentity: sig(2),
      jsonRpcId: 5,
      dispatchedAtMs: T_ACK - 1_000,
      completedAtMs: T_ACK - 700,
      httpStatus: 200,
      bodyComplete: true,
      error: null,
    });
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

  it("a reserved close classification is supported by an enqueue transition and no end before the close", () => {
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
    const v = run(w);
    expect(v.classifications[0]!.tier).not.toBe("UNSUPPORTED");
    expect(v.findings).toEqual([]);
    w.input.decisionState!.ownerQueue.transitionPrefixAsOfDecision = [];
    expect(run(w).findings).toContain("HISTORY_CLAIM_UNSUPPORTED:HISTORY_TRACKER_RESERVED:3");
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
