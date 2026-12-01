/**
 * Step 7: pure-rule tests of the CPMM active-window result evidence (contract
 * docs/research-planning/cpmm-active-window-composition-step7-contract.md §4.4 and §7), RE01–RE08.
 *
 * The genuine end-to-end bundles are exercised in `cpmm-active-window-composition.test.ts`; here
 * every rule is checked directly on small synthetic inputs: the role table for every outcome, each
 * decision-state consistency check at its boundary, the sealer's refusals and the verifier's
 * integrity checks. Offline guard only: temporary directories, no request, no credential file.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  CPMM_ACTIVE_WINDOW_RESULT_FILES,
  checkCpmmActiveWindowDecisionState,
  checkCpmmActiveWindowRoleTable,
  computeCpmmActiveWindowVerification,
  cpmmActiveWindowDecidedOutcome,
  sealCpmmActiveWindowResult,
  verifyCpmmActiveWindowResult,
  type CpmmActiveWindowSourceRole,
  type CpmmActiveWindowVerifiedSection,
} from "./cpmm-active-window-result-evidence.js";

const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-active-window-result-test-"));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
let n = 0;
const root = () => path.join(TMP, `r${++n}`);

const P = (role: CpmmActiveWindowSourceRole["role"]): CpmmActiveWindowSourceRole => ({
  role,
  status: "PRESENT",
  relativeDir: `x/${role}`,
  manifestSha256: "a".repeat(64),
});
const A = (
  role: CpmmActiveWindowSourceRole["role"],
  reason: "NOT_REACHED" | "OPERATION_NOT_STARTED" | "NOT_PRODUCED" | "SEAL_FAILED",
): CpmmActiveWindowSourceRole => ({ role, status: "ABSENT", reason });
const ALL4 = [P("ACQUISITION"), P("BOOTSTRAP"), P("ENUMERATION"), P("OBSERVATION")];
const NONE4 = (): CpmmActiveWindowSourceRole[] => [
  A("ACQUISITION", "SEAL_FAILED"),
  A("BOOTSTRAP", "NOT_REACHED"),
  A("ENUMERATION", "NOT_REACHED"),
  A("OBSERVATION", "NOT_REACHED"),
];
/** A schema-valid runtime lifecycle whose copies agree with the manifest the sealer writes. */
const lifecycleFor = (runId: string, outcome: string, firstFailure: unknown, note?: string) => ({
  runId,
  outcome,
  firstFailure,
  profile: note === undefined ? {} : { note },
  run: { status: "FAILED" },
  phases: {
    acknowledgedAtMs: null,
    enumerationStartedAtMs: null,
    decisionTimeMs: null,
    duringEnd: null,
    captureRefusal: null,
  },
  operations: {},
  attemptsByPurpose: {},
  sources: NONE4(),
  linkedHistoryRoles: [],
});
const BOTH = ["BOOTSTRAP", "ENUMERATION"] as const;

// --- a synthetic decision state and loaded evidence at their boundaries ----------------------

const D = 1_000_000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;
const entry = (seq: number, dispatched: number, completed: number | null): Doc => ({
  seq,
  lane: "SOLANA_RPC",
  owner: "FLOW",
  purpose: "P",
  requestedIdentity: "I",
  jsonRpcId: seq,
  dispatchedAtMs: dispatched,
  completedAtMs: completed,
  httpStatus: completed === null ? null : 200,
  bodyComplete: completed !== null,
  error: null,
});
/** W0 = 4; seqs 5..7 captured (L = 7), 8 dispatched after D. */
const sealed = (): Doc[] => [
  entry(5, D - 3_000, D - 2_900),
  entry(6, D - 2_000, D - 1_900),
  entry(7, D - 100, D + 500),
  entry(8, D + 1_000, D + 1_100),
];
const state = (): Doc => ({
  decisionTimeMs: D,
  observationLedgerStart: 4,
  sessionLedgerLength: 7,
  sessionEntries: [
    entry(5, D - 3_000, D - 2_900),
    entry(6, D - 2_000, D - 1_900),
    entry(7, D - 100, null),
  ],
  ledgerRecords: [
    {
      signature: "S1",
      epoch: 1,
      hostReceivedAtMs: D - 5_000,
      disposition: "INGESTED",
      ingestionStatus: "COMPLETE",
      verifiedSlot: 10,
      verifiedBlockTimeSec: 900,
    },
  ],
  collectorEpoch: {
    subscription: "ACKNOWLEDGED",
    acknowledgedAtMs: D - 90_000,
    state: "OPEN",
    closedAtMs: null,
  },
  enumeration: {
    decidedAtMs: D - 1_900,
    cutoff: { slot: 20, blockTimeSec: 990, retrievedAtMs: D - 2_900 },
    anchorSeq: 3,
  },
});
const loaded = (): Doc => ({
  observation: {
    epoch: 1,
    sessionWindow: sealed(),
    epochReport: { acknowledgedAtMs: D - 90_000, closedAtMs: D + 60_000 },
    ledger: {
      records: [
        {
          signature: "S1",
          epoch: 1,
          hostReceivedAtMs: D - 5_000,
          verifiedSlot: 10,
          verifiedBlockTimeSec: 900,
        },
        {
          signature: "S2",
          epoch: 1,
          hostReceivedAtMs: D + 2_000,
          verifiedSlot: 30,
          verifiedBlockTimeSec: 1_000,
        },
      ],
    },
  },
  history: {
    decidedAtMs: D - 1_900,
    evidence: {
      cutoff: { slot: 20, blockTimeSec: 990, retrievedAtMs: D - 2_900 },
      anchor: { claim: { bootstrapSeq: 3 } },
    },
  },
  window: { startMs: 930_000, endMs: 990_000 },
});
const check = (s: Doc, l: Doc = loaded()) => checkCpmmActiveWindowDecisionState(s, l, ["S1"]);

it("Stage C: a complete frontier without confirmed schema 5 queue proof never verifies", () => {
  const decision = {
    ...state(),
    version: 2,
    readiness: { kind: "READY", polls: 1 },
    ownerQueue: {
      outstandingAtDecision: 0,
      queuedAtDecision: 0,
      enqueuedAsOfDecision: 0,
      directStartsAsOfDecision: 0,
      dequeuedAsOfDecision: 0,
      lastTransitionSeqAsOfDecision: 0,
      transitionsTruncatedAtDecision: false,
      transitionPrefixAsOfDecision: [],
    },
  };
  for (const [status, queueProofAvailable] of [
    ["STRUCTURALLY_CONSISTENT", false],
    ["MISMATCH", true],
    ["MISSING_EVIDENCE", true],
    ["STRUCTURALLY_CONSISTENT", true],
  ] as const) {
    const l = loaded();
    l.observation.ownerQueue = {
      frontierComplete: true,
      transitionsComplete: true,
      transitions: [],
    };
    l.observation.verification = {
      integrity: { ok: true },
      rederivation: {
        components: { ownerQueue: { status, queueProofAvailable, frontierComplete: true } },
      },
    };
    if (status === "STRUCTURALLY_CONSISTENT" && queueProofAvailable) {
      expect(check(decision, l).status).toBe("CONSISTENT");
      expect(check(decision, l)).not.toHaveProperty("eligibilityBlockers");
      for (const kind of ["READY", "FRESHNESS_DEADLINE"]) {
        const pending = {
          ...decision,
          readiness: { kind, polls: 1 },
          ledgerRecords: [{ ...state().ledgerRecords[0], disposition: "PENDING" }],
        };
        expect(checkCpmmActiveWindowDecisionState(pending, l, [])).toMatchObject({
          status: kind === "READY" ? "INCONSISTENT" : "CONSISTENT",
          failures: kind === "READY" ? ["DECISION_STATE_INCONSISTENT:QUEUE_READINESS"] : [],
          eligibilityBlockers: ["OWNER_NOT_QUIESCENT"],
        });
      }
    } else {
      expect(check(decision, l).failures).toContain(
        "DECISION_STATE_INCONSISTENT:QUEUE_PROOF_UNAVAILABLE",
      );
    }
  }
});

it("keeps the serialized V1 decision check unchanged", () => {
  expect(Object.keys(check(state()))).toEqual(["status", "failures", "consistentDecisionInterval"]);
});

describe("Step 7 CPMM active-window result evidence (RE01–RE08)", () => {
  it("RE01: the role table admits exactly the presence each outcome allows (§7.2)", () => {
    const ok = (
      outcome: string,
      roles: CpmmActiveWindowSourceRole[],
      linked: readonly string[] = [],
    ) => checkCpmmActiveWindowRoleTable(outcome, roles, linked);
    expect(ok("DECIDED_PAPER_FLOW_ELIGIBLE", ALL4, BOTH)).toEqual([]);
    expect(ok("DECIDED_PAPER_FLOW_ELIGIBLE", ALL4, [])).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    expect(ok("DECIDED_REFUSED", ALL4, BOTH)).toEqual([]);
    expect(ok("DECIDED_REFUSED", ALL4, [])).toEqual([]);
    expect(ok("DECIDED_REFUSED", ALL4, ["ENUMERATION"])).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    const boot = [
      P("ACQUISITION"),
      P("BOOTSTRAP"),
      A("ENUMERATION", "NOT_REACHED"),
      A("OBSERVATION", "NOT_REACHED"),
    ];
    expect(ok("BOOTSTRAP_NOT_ANCHORED", boot)).toEqual([]);
    expect(ok("DECIDED_REFUSED", boot)).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    const notStarted = [
      P("ACQUISITION"),
      A("BOOTSTRAP", "OPERATION_NOT_STARTED"),
      A("ENUMERATION", "NOT_REACHED"),
      A("OBSERVATION", "NOT_REACHED"),
    ];
    expect(ok("BOOTSTRAP_NOT_ANCHORED", notStarted)).toEqual([]);
    const acq = [
      A("ACQUISITION", "SEAL_FAILED"),
      A("BOOTSTRAP", "NOT_REACHED"),
      A("ENUMERATION", "NOT_REACHED"),
      A("OBSERVATION", "NOT_REACHED"),
    ];
    expect(ok("ACQUISITION_NOT_REPRODUCED", acq)).toEqual([]);
    expect(ok("EVIDENCE_NOT_SEALED", acq)).toEqual([]);
    expect(ok("EVIDENCE_NOT_SEALED", ALL4)).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    const ended = [
      P("ACQUISITION"),
      P("BOOTSTRAP"),
      A("ENUMERATION", "NOT_REACHED"),
      A("OBSERVATION", "NOT_REACHED"),
    ];
    expect(ok("OBSERVATION_ENDED_BEFORE_DECISION", ended)).toEqual([]);
    expect(ok("ENUMERATION_NOT_USABLE", ended)).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    // A link to a role that is not present, an unknown outcome and a malformed table.
    expect(
      ok(
        "DECIDED_REFUSED",
        [...ALL4.slice(0, 2), A("ENUMERATION", "SEAL_FAILED"), P("OBSERVATION")],
        BOTH,
      ),
    ).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    expect(ok("SETUP_REFUSED", ALL4)).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    expect(ok("DECIDED_REFUSED", ALL4.slice(0, 3))).toEqual(["ROLE_TABLE_INCONSISTENT"]);
    expect(ok("DECIDED_REFUSED", [...ALL4.slice(0, 3), P("ACQUISITION")])).toEqual([
      "ROLE_TABLE_INCONSISTENT",
    ]);
  });

  it("RE02: the genuine-shaped synthetic state is consistent, and its interval is reported", () => {
    const c = check(state());
    expect(c.status).toBe("CONSISTENT");
    expect(c.failures).toEqual([]);
    // Lower: seq 7 dispatched at D − 100 is the latest captured instant; upper: seq 8 at D + 500
    // is the in-flight completion (earlier than the next dispatch and the next receipt).
    expect(c.consistentDecisionInterval).toEqual({ lowerMs: D - 100, upperMs: D + 500 });
  });

  it("RE03: SESSION_PREFIX and SESSION_BRACKET at the 1-based boundary seq ≤ L", () => {
    const at = (edit: (s: Doc) => void, l?: (x: Doc) => void) => {
      const s = state();
      edit(s);
      const x = loaded();
      l?.(x);
      return check(s, x).failures;
    };
    expect(at((s) => (s.sessionLedgerLength = 8))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(at((s) => (s.sessionLedgerLength = 6))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(at((s) => s.sessionEntries.pop())).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(at((s) => s.sessionEntries.push({ ...s.sessionEntries[2] }))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(at((s) => (s.observationLedgerStart = 3))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(at((s) => (s.sessionEntries[1].purpose = "OTHER"))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    // A captured entry (seq ≤ L) dispatched after D, and a later one (seq > L) before D.
    expect(at((s) => (s.decisionTimeMs = D - 150))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_BRACKET",
    );
    expect(
      at(
        () => undefined,
        (x) => (x.observation.sessionWindow[3].dispatchedAtMs = D - 1),
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:SESSION_BRACKET");
    // Exactly at D on either side is consistent.
    expect(
      at(
        () => undefined,
        (x) => (x.observation.sessionWindow[3].dispatchedAtMs = D),
      ),
    ).toEqual([]);
    expect(
      at(
        (s) => (s.decisionTimeMs = D - 100),
        (x) => (x.observation.sessionWindow[2].completedAtMs = D + 500),
      ),
    ).not.toContain("DECISION_STATE_INCONSISTENT:SESSION_BRACKET");
  });

  it("RE04: SESSION_COMPLETION for captured, in-flight and later entries", () => {
    const at = (edit: (s: Doc) => void, l?: (x: Doc) => void) => {
      const s = state();
      edit(s);
      const x = loaded();
      l?.(x);
      return check(s, x).failures;
    };
    expect(at((s) => (s.sessionEntries[0].httpStatus = 500))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_COMPLETION",
    );
    expect(at((s) => (s.sessionEntries[0].completedAtMs = D - 2_800))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_COMPLETION",
    );
    // An entry seen in flight whose sealed completion precedes D.
    expect(
      at(
        () => undefined,
        (x) => (x.observation.sessionWindow[2].completedAtMs = D - 1),
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:SESSION_COMPLETION");
    // Completion exactly at D for an in-flight entry is consistent; a later entry completed before D is not.
    expect(
      at(
        () => undefined,
        (x) => (x.observation.sessionWindow[2].completedAtMs = D),
      ),
    ).toEqual([]);
    expect(
      at(
        () => undefined,
        (x) => {
          x.observation.sessionWindow[3].dispatchedAtMs = D;
          x.observation.sessionWindow[3].completedAtMs = D - 1;
        },
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:SESSION_COMPLETION");
  });

  it("RE05: LEDGER_FRONTIER, RECORD_NOT_IN_DECISION_STATE and ingestion at the decision", () => {
    const at = (edit: (s: Doc) => void, l?: (x: Doc) => void) => {
      const s = state();
      edit(s);
      const x = loaded();
      l?.(x);
      return check(s, x).failures;
    };
    expect(at((s) => (s.ledgerRecords[0].hostReceivedAtMs = D - 4_000))).toContain(
      "DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER",
    );
    // A sealed record received before D but missing from the snapshot.
    expect(
      at(
        () => undefined,
        (x) => (x.observation.ledger.records[1].hostReceivedAtMs = D - 1),
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER");
    // Received exactly at D, missing, placed IN: not known at the decision. Placed after the
    // window (OUT), it is not a finding.
    expect(
      at(
        () => undefined,
        (x) => {
          x.observation.ledger.records[1].hostReceivedAtMs = D;
          x.observation.ledger.records[1].verifiedBlockTimeSec = 950;
        },
      ),
    ).toContain("RECORD_NOT_IN_DECISION_STATE");
    expect(
      at(
        () => undefined,
        (x) => (x.observation.ledger.records[1].hostReceivedAtMs = D),
      ),
    ).toEqual([]);
    expect(
      at(
        () => undefined,
        (x) => {
          x.observation.ledger.records[1].hostReceivedAtMs = D;
          x.observation.ledger.records[1].verifiedBlockTimeSec = null;
        },
      ),
    ).toContain("RECORD_NOT_IN_DECISION_STATE");
    expect(at((s) => (s.ledgerRecords[0].disposition = "PENDING"))).toContain(
      "INGESTION_NOT_OBSERVED_AT_DECISION",
    );
    expect(at((s) => (s.ledgerRecords[0].ingestionStatus = "PARTIAL"))).toContain(
      "INGESTION_NOT_OBSERVED_AT_DECISION",
    );
  });

  it("RE06: COLLECTOR_EPOCH, ENUMERATION, the interval and malformed input", () => {
    const at = (edit: (s: Doc) => void, l?: (x: Doc) => void) => {
      const s = state();
      edit(s);
      const x = loaded();
      l?.(x);
      return check(s, x).failures;
    };
    expect(
      at(
        () => undefined,
        (x) => (x.observation.epochReport.closedAtMs = D - 1),
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:COLLECTOR_EPOCH");
    expect(
      at(
        () => undefined,
        (x) => (x.observation.epochReport.closedAtMs = D),
      ),
    ).toEqual([]);
    expect(at((s) => (s.collectorEpoch.state = "CLOSED"))).toContain(
      "DECISION_STATE_INCONSISTENT:COLLECTOR_EPOCH",
    );
    expect(at((s) => (s.collectorEpoch.acknowledgedAtMs = D - 80_000))).toContain(
      "DECISION_STATE_INCONSISTENT:COLLECTOR_EPOCH",
    );
    expect(
      at(
        () => undefined,
        (x) => (x.history.decidedAtMs = D + 1),
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:ENUMERATION");
    // Agreeing on a decision after D is still refused: the history was not decided at D.
    expect(
      at(
        (s) => (s.enumeration.decidedAtMs = D + 1),
        (x) => (x.history.decidedAtMs = D + 1),
      ),
    ).toContain("DECISION_STATE_INCONSISTENT:ENUMERATION");
    expect(at((s) => (s.enumeration.anchorSeq = 2))).toContain(
      "DECISION_STATE_INCONSISTENT:ENUMERATION",
    );
    expect(at((s) => (s.enumeration.cutoff.retrievedAtMs += 1))).toContain(
      "DECISION_STATE_INCONSISTENT:ENUMERATION",
    );
    expect(at((s) => (s.decisionTimeMs = D + 600))).toContain(
      "DECISION_OUTSIDE_CONSISTENT_INTERVAL",
    );
    expect(check({ ...state(), decisionTimeMs: -1 }).failures).toEqual([
      "DECISION_STATE_INCONSISTENT:DECISION_TIME",
    ]);
    expect(check(null as unknown as Doc).status).toBe("INCONSISTENT");
    expect(check(state(), null as unknown as Doc).status).toBe("INCONSISTENT");
  });

  it("RE07: the sealer refuses foreign decision states, residual credentials and existing output", () => {
    const section = computeCpmmActiveWindowVerification({
      roles: [
        A("ACQUISITION", "SEAL_FAILED"),
        A("BOOTSTRAP", "NOT_REACHED"),
        A("ENUMERATION", "NOT_REACHED"),
        A("OBSERVATION", "NOT_REACHED"),
      ],
      linkedHistoryRoles: [],
      dirs: {},
      decisionState: null,
      analysisSecrets: ["synthetic-secret"],
    }).section;
    expect(section.paperFlowEligibleAsOfDecision).toBe(false);
    expect(section.refusals).toContain("NOT_EVALUATED:SOURCE_ABSENT");
    expect(cpmmActiveWindowDecidedOutcome(section, true)).toBe("DECIDED_REFUSED");
    const secret = ["synthetic", "residue", "credential", "42"].join("-");
    const input = (over: Doc = {}) => ({
      projectRoot: root(),
      runId: "re",
      outcome: "ACQUISITION_NOT_REPRODUCED" as const,
      firstFailure: { phase: "ACQUISITION", code: "X" },
      roles: [
        A("ACQUISITION", "SEAL_FAILED"),
        A("BOOTSTRAP", "NOT_REACHED"),
        A("ENUMERATION", "NOT_REACHED"),
        A("OBSERVATION", "NOT_REACHED"),
      ],
      linkedHistoryRoles: [] as const,
      lifecycle: lifecycleFor("re", "ACQUISITION_NOT_REPRODUCED", {
        phase: "ACQUISITION",
        code: "X",
      }),
      decisionState: null,
      verified: section,
      paperOnlyFlowEligible: false,
      counts: null,
      componentVersions: {},
      credentials: { urls: [`https://h.test/?k=${secret}`], additional: [secret] },
      ...over,
    });
    expect(sealCpmmActiveWindowResult(input({ decisionState: { decisionTimeMs: 1 } }))).toEqual({
      ok: false,
      code: "DECISION_STATE_PROVENANCE_UNVERIFIED",
      outDir: null,
    });
    const leaky = input({
      lifecycle: lifecycleFor(
        "re",
        "ACQUISITION_NOT_REPRODUCED",
        { phase: "ACQUISITION", code: "X" },
        secret,
      ),
    });
    expect(sealCpmmActiveWindowResult(leaky)).toMatchObject({
      ok: false,
      code: `RESIDUAL_CREDENTIAL:${CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle}`,
    });
    expect(readdirSync(TMP).includes(path.basename(leaky.projectRoot))).toBe(false);
    const disagreeing = input({
      lifecycle: lifecycleFor("re", "DECIDED_REFUSED", { phase: "ACQUISITION", code: "X" }),
    });
    expect(sealCpmmActiveWindowResult(disagreeing)).toEqual({
      ok: false,
      code: "CLAIM_MISMATCH:OUTCOME",
      outDir: null,
    });
    const counted = input({ counts: { buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" } });
    expect(sealCpmmActiveWindowResult({ ...counted, paperOnlyFlowEligible: true })).toMatchObject({
      ok: false,
    });
    const schemaless = input({ lifecycle: { note: "missing every field" } });
    expect(sealCpmmActiveWindowResult(schemaless)).toMatchObject({
      ok: false,
      code: expect.stringMatching(/^SCHEMA_INVALID:LIFECYCLE:/),
    });
    for (const x of [disagreeing, counted, schemaless]) {
      expect(readdirSync(TMP).includes(path.basename(x.projectRoot))).toBe(false);
    }
    const good = input();
    const sealed = sealCpmmActiveWindowResult(good);
    expect(sealed.ok).toBe(true);
    expect(sealCpmmActiveWindowResult({ ...good })).toMatchObject({
      ok: false,
      code: "OUTPUT_EXISTS",
    });
    const m = JSON.parse(
      readFileSync(
        path.join((sealed as { outDir: string }).outDir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest),
        "utf8",
      ),
    ) as Doc;
    expect(m.nonCertifications).toEqual(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS);
    for (const v of Object.values(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS)) expect(v).toBe(false);
    expect(m.counts).toBeNull();
  });

  it("RE08: the verifier checks the bundle's own integrity before anything else, and never throws", () => {
    const section: CpmmActiveWindowVerifiedSection = computeCpmmActiveWindowVerification({
      roles: [
        A("ACQUISITION", "SEAL_FAILED"),
        A("BOOTSTRAP", "NOT_REACHED"),
        A("ENUMERATION", "NOT_REACHED"),
        A("OBSERVATION", "NOT_REACHED"),
      ],
      linkedHistoryRoles: [],
      dirs: {},
      decisionState: null,
      analysisSecrets: ["synthetic-secret"],
    }).section;
    const sealed = sealCpmmActiveWindowResult({
      projectRoot: root(),
      runId: "re",
      outcome: "EVIDENCE_NOT_SEALED",
      firstFailure: { phase: "SEALING", code: "SEAL_FAILED:ACQUISITION" },
      roles: [
        A("ACQUISITION", "SEAL_FAILED"),
        A("BOOTSTRAP", "NOT_REACHED"),
        A("ENUMERATION", "NOT_REACHED"),
        A("OBSERVATION", "NOT_REACHED"),
      ],
      linkedHistoryRoles: [],
      lifecycle: lifecycleFor("re", "EVIDENCE_NOT_SEALED", {
        phase: "SEALING",
        code: "SEAL_FAILED:ACQUISITION",
      }),
      decisionState: null,
      verified: section,
      paperOnlyFlowEligible: false,
      counts: null,
      componentVersions: {},
      credentials: { urls: ["https://h.test/"], additional: ["synthetic-secret"] },
    });
    if (!sealed.ok) throw new Error(sealed.code);
    const dir = sealed.outDir;
    const v = (d = dir, o: Doc = { sources: {}, analysisSecrets: ["synthetic-secret"] }) =>
      verifyCpmmActiveWindowResult(d, o as never);
    expect(v().status).toBe("VERIFIED");
    expect(v(dir, { sources: {} }).status).toBe("ANALYSIS_UNAVAILABLE");
    expect(
      v(dir, {
        sources: { observation: path.join(TMP, "x") },
        analysisSecrets: ["synthetic-secret"],
      }).codes,
    ).toContain("SOURCE_ROLE_UNEXPECTED:OBSERVATION");
    const lifecycle = path.join(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle);
    const original = readFileSync(lifecycle, "utf8");
    writeFileSync(lifecycle, original.replace('"FAILED"', '"SUCCEEDED"'));
    expect(v()).toMatchObject({
      status: "INTEGRITY_FAILED",
      codes: [`FILE_DIGEST_MISMATCH:${CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle}`],
    });
    writeFileSync(lifecycle, original);
    expect(v().status).toBe("VERIFIED");
    expect(v(path.join(TMP, "missing")).codes).toEqual(["MANIFEST_UNREADABLE"]);
    expect(v("relative/path").codes).toEqual(["RESULT_DIRECTORY_INVALID"]);
    expect(v(dir, null as unknown as Doc).status).toBe("ANALYSIS_UNAVAILABLE");
  });

  it("RE09: the sealer confines its output before any filesystem change (review of 2414c8f)", () => {
    const section = computeCpmmActiveWindowVerification({
      roles: [
        A("ACQUISITION", "SEAL_FAILED"),
        A("BOOTSTRAP", "NOT_REACHED"),
        A("ENUMERATION", "NOT_REACHED"),
        A("OBSERVATION", "NOT_REACHED"),
      ],
      linkedHistoryRoles: [],
      dirs: {},
      decisionState: null,
      analysisSecrets: ["synthetic-secret"],
    }).section;
    const base = path.join(TMP, "confine");
    mkdirSync(base);
    const projectRoot = path.join(base, "project");
    mkdirSync(projectRoot);
    const input = (runId: string, over: Doc = {}) => ({
      projectRoot,
      runId,
      outcome: "EVIDENCE_NOT_SEALED" as const,
      firstFailure: { phase: "SEALING", code: "SEAL_FAILED:ACQUISITION" },
      roles: [
        A("ACQUISITION", "SEAL_FAILED"),
        A("BOOTSTRAP", "NOT_REACHED"),
        A("ENUMERATION", "NOT_REACHED"),
        A("OBSERVATION", "NOT_REACHED"),
      ],
      linkedHistoryRoles: [] as const,
      lifecycle: lifecycleFor(runId, "EVIDENCE_NOT_SEALED", {
        phase: "SEALING",
        code: "SEAL_FAILED:ACQUISITION",
      }),
      decisionState: null,
      verified: section,
      paperOnlyFlowEligible: false,
      counts: null,
      componentVersions: {},
      credentials: { urls: ["https://h.test/"], additional: ["synthetic-secret"] },
      ...over,
    });
    const tree = (d: string): string[] => {
      const out: string[] = [];
      const walk = (x: string, rel: string): void => {
        for (const name of readdirSync(x).sort()) {
          out.push(`${rel}${name}`);
          if (lstatSync(path.join(x, name)).isDirectory())
            walk(path.join(x, name), `${rel}${name}/`);
        }
      };
      walk(d, "");
      return out;
    };
    const before = tree(base);
    for (const runId of [
      "../../../../escaped-review",
      "../escaped",
      "..",
      ".",
      "",
      "a/b",
      "a\\b",
      path.join(base, "absolute"),
      "/absolute",
      "C:\\absolute",
      "x".repeat(65),
      "-leading-dash",
      "with space",
    ]) {
      const sealed = sealCpmmActiveWindowResult(input(runId));
      expect(sealed, runId).toEqual({ ok: false, code: "RUN_ID_INVALID", outDir: null });
    }
    expect(sealCpmmActiveWindowResult(input(7 as unknown as string))).toMatchObject({
      ok: false,
      code: "RUN_ID_INVALID",
    });
    expect(sealCpmmActiveWindowResult(input("valid", { projectRoot: "relative" }))).toMatchObject({
      ok: false,
      code: "PROJECT_ROOT_INVALID",
    });
    expect(tree(base)).toEqual(before);
    expect(
      existsSync(
        path.resolve(
          projectRoot,
          "data/research/cpmm-active-window-results",
          "../../../../escaped-review",
        ),
      ),
    ).toBe(false);
    // A linked path component inside the project is refused before anything is created.
    const outside = path.join(base, "outside");
    mkdirSync(outside);
    const linkedRoot = path.join(base, "linked");
    mkdirSync(linkedRoot);
    symlinkSync(outside, path.join(linkedRoot, "data"), "junction");
    const linkedBefore = tree(base);
    expect(
      sealCpmmActiveWindowResult(input("valid-id", { projectRoot: linkedRoot })),
    ).toMatchObject({
      ok: false,
      code: "OUTPUT_PATH_LINK",
    });
    expect(tree(base)).toEqual(linkedBefore);
    expect(readdirSync(outside)).toEqual([]);
    // Control: a valid run ID writes exactly the bundle under the project root.
    const ok = sealCpmmActiveWindowResult(input("valid-id_1"));
    expect(ok.ok).toBe(true);
    const outDir = (ok as { outDir: string }).outDir;
    expect(outDir).toBe(
      path.join(projectRoot, "data", "research", "cpmm-active-window-results", "valid-id_1"),
    );
    expect(readdirSync(outDir).sort()).toEqual(
      Object.values(CPMM_ACTIVE_WINDOW_RESULT_FILES).sort(),
    );
  });
});
