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
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PaperRequestSession,
  type PaperRequestLedgerEntry,
  type PaperRequestSessionTimers,
} from "../candidate-scanner/PaperRequestSession.js";
import {
  CPMM_SECURITY_PURPOSES,
  captureCpmmSecurityExchange,
  sealCpmmSecurityEvidence,
  verifyCpmmSecurityEvidenceForBinding,
  type CpmmSecurityComponent,
  type CpmmSecurityLedgerProjection,
  type CpmmSecurityRawExchange,
} from "./cpmm-security-evidence.js";
import type { CpmmObservationSessionLedger } from "./cpmm-pool-observation-evidence.js";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  CPMM_ACTIVE_WINDOW_RESULT_FILES,
  checkCpmmActiveWindowDecisionState,
  checkCpmmActiveWindowRoleTable,
  computeCpmmActiveWindowVerification,
  cpmmActiveWindowDecidedOutcome,
  sealCpmmActiveWindowResult,
  verifyCpmmActiveWindowResult,
  checkCpmmSecurityLedgerAgreement,
  CPMM_QUALIFICATION_CODE_CLASSES,
  CPMM_QUALIFICATION_LP_CODE_PREFIXES,
  CPMM_QUALIFICATION_PROVIDER_CODE_PREFIXES,
  classifyCpmmCombinedQualification,
  cpmmQualificationCodeClass,
  type CpmmQualificationProjection,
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

// ---------------------------------------------------------------------------------------------
// Stage 4c §10: ledger agreement (L03-L09), from a genuine pair sealed from one real session
// ---------------------------------------------------------------------------------------------

describe("Stage 4c ledger agreement (L03-L09) from one synthetic session", () => {
  const POOL = "AS5MV3ear4NZPMWXbCsEz3AdbCaXEnq4ChdaWsvLgkcM";
  const MINT = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
  const KEY = ["synthetic", "ledger", "key", "0123456789"].join("-");
  const URL_ = `https://rpc.example.test/?api-key=${KEY}`;
  const T = 1_800_000_000_000;
  const lane = { maxAttempts: 8, pacingMs: 2_500, maxResponseBytes: 65_536 };
  const off = { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 };
  const LANES = {
    SOLANA_RPC: { pacingMs: lane.pacingMs, maxResponseBytes: lane.maxResponseBytes },
    RUGCHECK: { pacingMs: 1, maxResponseBytes: 1 },
    SOLANA_TRACKER: { pacingMs: 1, maxResponseBytes: 1 },
    DEXSCREENER: { pacingMs: 1, maxResponseBytes: 1 },
  };
  const VERSIONS = {
    lpEvidence: "1111111",
    securityContext: "2222222",
    acceptedSecurityContext: "3333333",
    mintParser: "4444444",
    poolStateAdapter: "5555555",
    requestSession: "6666666",
    sanitizer: "7777777",
    securityEvidence: "8888888",
  };
  const keys = [POOL, "VAULT0", "VAULT1", "LPMINT"].map((k, i) =>
    i === 0 ? k : `${k}${"1".repeat(44 - k.length)}`,
  );
  const FLOOR = 300_000_000;

  /**
   * One real session: a FLOW request before the observation interval, a FLOW request inside it,
   * the LP batch (complete) and the mint account, whose headers arrive (HTTP 200) while its body
   * is still pending when the observation snapshot is read. The session stop then aborts it.
   */
  async function genuinePair() {
    const clock = { now: T };
    const queue: { at: number; fn: () => void; id: number }[] = [];
    let ids = 0;
    const timers: PaperRequestSessionTimers = {
      setTimeout: (fn, ms) => {
        const id = ++ids;
        queue.push({ at: clock.now + ms, fn, id });
        return id;
      },
      clearTimeout: (h) => {
        const i = queue.findIndex((q) => q.id === h);
        if (i >= 0) queue.splice(i, 1);
      },
    };
    const flush = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    const advance = async (ms: number) => {
      const end = clock.now + ms;
      for (;;) {
        await flush();
        queue.sort((a, b) => a.at - b.at);
        const next = queue[0];
        if (next === undefined || next.at > end) break;
        queue.shift();
        clock.now = Math.max(clock.now, next.at);
        next.fn();
      }
      clock.now = end;
      await flush();
    };
    const captured = new Map<number, CpmmSecurityRawExchange>();
    const component = new Map<string, CpmmSecurityComponent>([
      [CPMM_SECURITY_PURPOSES.LP_BATCH, "LP_BATCH"],
      [CPMM_SECURITY_PURPOSES.MINT_ACCOUNT, "MINT_ACCOUNT"],
    ]);
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id: number; method: string };
      if (body.method === "getAccountInfo") {
        // [SYNTHETIC] headers now; the body never finishes before the stop.
        return new Response(new ReadableStream({ start() {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: { context: { slot: FLOOR + 1 }, value: [] },
      });
    }) as unknown as typeof fetch;
    const session = new PaperRequestSession({
      executionContext: "PAPER_SIMULATION",
      fetchFn,
      clock: () => clock.now,
      timers,
      limits: {
        lifetimeMs: 600_000,
        maxHttpAttempts: 8,
        requestTimeoutMs: 10_000,
        lanes: { SOLANA_RPC: lane, RUGCHECK: off, SOLANA_TRACKER: off, DEXSCREENER: off },
      },
      onExchangeComplete: (e) => {
        const c = component.get(e.entry.purpose);
        if (e.entry.owner !== "SECURITY" || c === undefined) return;
        const r = captureCpmmSecurityExchange(c, e);
        if (r.ok) captured.set(e.entry.seq, r.exchange);
      },
    });
    session.open();
    const flow = (purpose: string) => {
      const id = session.nextJsonRpcId();
      return session.dispatch({
        lane: "SOLANA_RPC",
        owner: "FLOW",
        purpose,
        requestedIdentity: POOL,
        url: URL_,
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "getSlot", params: [] }),
        jsonRpcId: id,
      });
    };
    void flow("BEFORE_INTERVAL");
    await advance(2_600);
    const start = session.getLedgerLength();
    void flow("IN_INTERVAL");
    await advance(2_600);
    const lpId = session.nextJsonRpcId();
    void session.dispatch({
      lane: "SOLANA_RPC",
      owner: "SECURITY",
      purpose: CPMM_SECURITY_PURPOSES.LP_BATCH,
      requestedIdentity: POOL,
      url: URL_,
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: lpId,
        method: "getMultipleAccounts",
        params: [keys, { commitment: "confirmed", encoding: "base64", minContextSlot: FLOOR }],
      }),
      jsonRpcId: lpId,
    });
    await advance(2_600);
    const mintId = session.nextJsonRpcId();
    const mintCall = session.dispatch({
      lane: "SOLANA_RPC",
      owner: "SECURITY",
      purpose: CPMM_SECURITY_PURPOSES.MINT_ACCOUNT,
      requestedIdentity: MINT,
      url: URL_,
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: mintId,
        method: "getAccountInfo",
        params: [MINT, { encoding: "jsonParsed", commitment: "confirmed" }],
      }),
      jsonRpcId: mintId,
    });
    await advance(2_600);
    const decisionTimeMs = clock.now;
    // The observation snapshot (as the recorder reads it), before the stop.
    const observation: CpmmObservationSessionLedger = JSON.parse(
      JSON.stringify({
        start,
        endLength: session.getLedgerLength(),
        entries: session.getLedgerSince(start),
      }),
    );
    await advance(50);
    session.stop();
    await mintCall;
    await flush();
    const ledger = JSON.parse(
      JSON.stringify(session.getLedgerSince(0)),
    ) as PaperRequestLedgerEntry[];
    const slot = (seq: number) => captured.get(seq)!;
    const projectRoot = root();
    mkdirSync(projectRoot, { recursive: true });
    const sealed = sealCpmmSecurityEvidence({
      projectRoot,
      bundleId: "ledger-pair",
      target: { poolAddress: POOL, candidateMint: MINT },
      decisionTimeMs,
      minimumContextSlot: FLOOR,
      sessionLanes: LANES,
      componentVersions: VERSIONS,
      evidence: {
        lp: slot(start + 2),
        mintAccount: slot(start + 3),
        rugCheck: { absent: "NOT_REQUESTED" },
        bundler: { absent: "NOT_REQUESTED" },
      },
      ledger,
      runtimeResult: null,
      credentials: { urls: [URL_], additional: [KEY] },
    });
    if (!sealed.ok) throw new Error(`seal refused: ${sealed.code}`);
    const bound = await verifyCpmmSecurityEvidenceForBinding(sealed.outDir);
    return { observation, security: bound.ledger!, ledger, bound, start, mintSeq: start + 3 };
  }

  type Pair = Awaited<ReturnType<typeof genuinePair>>;
  let pair: Pair;
  const clone = <V>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
  const agree = (
    o: CpmmObservationSessionLedger | null = pair.observation,
    x: CpmmSecurityLedgerProjection | null = pair.security,
  ) => checkCpmmSecurityLedgerAgreement(o, x);
  const editX = (seq: number, edit: (e: Doc) => void) => {
    const x = clone(pair.security) as unknown as { endLength: number; entries: Doc[] };
    edit(x.entries.find((e) => e.seq === seq)!);
    return x as unknown as CpmmSecurityLedgerProjection;
  };
  const editO = (seq: number, edit: (e: Doc) => void) => {
    const o = clone(pair.observation) as unknown as { entries: Doc[] };
    edit(o.entries.find((e) => e.seq === seq)!);
    return o as unknown as CpmmObservationSessionLedger;
  };

  beforeAll(async () => {
    pair = await genuinePair();
  });

  it("L07 (corrected §10.3): a response whose body is still pending at the observation snapshot carries its HTTP status; the stop completes it with that status", () => {
    const { observation, security, bound, mintSeq } = pair;
    expect(bound.verification.integrity.status).toBe("VERIFIED");
    const pending = observation.entries.find((e) => e.seq === mintSeq)!;
    expect(pending).toMatchObject({
      owner: "SECURITY",
      completedAtMs: null,
      httpStatus: 200,
      bodyComplete: false,
      error: null,
    });
    const settled = security.entries.find((e) => e.seq === mintSeq) as Doc;
    expect(settled).toMatchObject({
      ownership: "OWNED",
      httpStatus: 200,
      bodyComplete: false,
      error: "REQUEST_ABORTED",
    });
    expect(settled.completedAtMs).toBeGreaterThan(pending.dispatchedAtMs);
    const genuine = agree();
    expect(genuine).toMatchObject({ status: "AGREES", findings: [], pendingTransitions: 1 });
    expect(genuine.compared).toBe(observation.endLength - observation.start);
    // A status first recorded after the observation snapshot is also allowed.
    expect(agree(editO(mintSeq, (e) => (e.httpStatus = null))).status).toBe("AGREES");
    // An UNRELATED entry pending in both snapshots passes.
    const inInterval = pair.start + 1;
    const o = editO(inInterval, (e) => {
      e.completedAtMs = null;
      e.httpStatus = null;
      e.bodyComplete = false;
    });
    const bothPending = agree(
      o,
      editX(inInterval, (e) => (e.completedAtMs = null)),
    );
    expect(bothPending, JSON.stringify(bothPending.findings)).toMatchObject({
      status: "AGREES",
      pendingTransitions: 1,
    });
  });

  it("L08: a changed status, a non-pending form, a completion before the observation read, an OWNED entry still pending, or completed-then-pending each fail", () => {
    const { mintSeq } = pair;
    const finding = (o: CpmmObservationSessionLedger, x: CpmmSecurityLedgerProjection) =>
      agree(o, x).findings;
    expect(
      finding(
        pair.observation,
        editX(mintSeq, (e) => (e.httpStatus = 500)),
      ),
    ).toContain(`LEDGER_TRANSITION_INVALID:${mintSeq}:STATUS_CHANGED`);
    expect(
      finding(
        editO(mintSeq, (e) => (e.error = "NETWORK_ERROR")),
        pair.security,
      ),
    ).toContain(`LEDGER_TRANSITION_INVALID:${mintSeq}:FORM`);
    expect(
      finding(
        editO(mintSeq, (e) => (e.bodyComplete = true)),
        pair.security,
      ),
    ).toContain(`LEDGER_TRANSITION_INVALID:${mintSeq}:FORM`);
    expect(
      finding(
        editO(mintSeq, (e) => (e.httpStatus = "200")),
        pair.security,
      ),
    ).toContain(`LEDGER_TRANSITION_INVALID:${mintSeq}:FORM`);
    // T_obs is the mint dispatch (the latest time the window records): an LP batch shown pending
    // there cannot have completed before it.
    const lpPending = editO(mintSeq - 1, (e) => {
      e.completedAtMs = null;
      e.httpStatus = null;
      e.bodyComplete = false;
    });
    expect(finding(lpPending, pair.security)).toContain(
      `LEDGER_TRANSITION_INVALID:${mintSeq - 1}:BEFORE_OBSERVATION_READ`,
    );
    const pendingAt = pair.observation.entries.find((e) => e.seq === mintSeq)!.dispatchedAtMs;
    expect(
      finding(
        pair.observation,
        editX(mintSeq, (e) => (e.completedAtMs = pendingAt - 1)),
      ),
    ).toContain(`LEDGER_TRANSITION_INVALID:${mintSeq}:BEFORE_OBSERVATION_READ`);
    expect(
      finding(
        pair.observation,
        editX(mintSeq, (e) => (e.completedAtMs = null)),
      ),
    ).toContain(`LEDGER_TRANSITION_INVALID:${mintSeq}:OWNED_PENDING`);
    const lpSeq = mintSeq - 1;
    expect(
      finding(
        pair.observation,
        editX(lpSeq, (e) => (e.completedAtMs = null)),
      ),
    ).toContain(`LEDGER_COMPLETION_MISMATCH:${lpSeq}:completedAtMs`);
  });

  it("L03/L04: coverage (one shorter, one longer) and a row missing on either side", () => {
    const x = clone(pair.security) as unknown as { endLength: number; entries: Doc[] };
    const shorter = { endLength: x.endLength - 1, entries: x.entries.slice(0, -1) };
    expect(agree(pair.observation, shorter as never).findings).toContain(
      "SECURITY_LEDGER_COVERAGE:END_LENGTH",
    );
    const extra = { ...x.entries.at(-1)!, seq: x.endLength + 1, ownership: "UNRELATED" };
    const longer = { endLength: x.endLength + 1, entries: [...x.entries, extra] };
    expect(agree(pair.observation, longer as never).findings).toContain(
      "SECURITY_LEDGER_COVERAGE:END_LENGTH",
    );
    const gap = {
      endLength: x.endLength,
      entries: x.entries.filter((e) => e.seq !== pair.start + 1),
    };
    expect(agree(pair.observation, gap as never).findings).toEqual(
      expect.arrayContaining([
        "SECURITY_LEDGER_COVERAGE:NOT_CONTIGUOUS",
        `LEDGER_ROW_MISSING:SECURITY:${pair.start + 1}`,
      ]),
    );
    const o = clone(pair.observation) as unknown as { entries: Doc[] };
    o.entries = o.entries.filter((e) => e.seq !== pair.start + 1);
    expect(agree(o as never).findings).toContain(
      `LEDGER_ROW_MISSING:OBSERVATION:${pair.start + 1}`,
    );
    expect(agree(null).findings).toEqual(["LEDGER_AGREEMENT_UNAVAILABLE:OBSERVATION"]);
    expect(agree(pair.observation, null).findings).toEqual([
      "LEDGER_AGREEMENT_UNAVAILABLE:SECURITY",
    ]);
  });

  it("L05/L06: each dispatch field and each completion field changed alone is a contradiction", () => {
    const lpSeq = pair.mintSeq - 1;
    const unrelated = pair.start + 1;
    for (const [seq, field, value] of [
      [unrelated, "lane", "RUGCHECK"],
      [unrelated, "owner", "SPOT"],
      [unrelated, "purpose", "OTHER"],
      [unrelated, "dispatchedAtMs", 1],
      [lpSeq, "requestedIdentity", "X"],
      [lpSeq, "jsonRpcId", 999],
    ] as const) {
      expect(
        agree(
          pair.observation,
          editX(seq, (e) => (e[field] = value)),
        ).findings,
        field,
      ).toContain(`LEDGER_DISPATCH_MISMATCH:${seq}:${field}`);
    }
    for (const [seq, field, value] of [
      [unrelated, "completedAtMs", 1],
      [lpSeq, "httpStatus", 500],
      [lpSeq, "bodyComplete", false],
      [lpSeq, "error", "NETWORK_ERROR"],
    ] as const) {
      expect(
        agree(
          pair.observation,
          editX(seq, (e) => (e[field] = value)),
        ).findings,
        field,
      ).toContain(`LEDGER_COMPLETION_MISMATCH:${seq}:${field}`);
    }
    // A6: an OWNED entry outside the interval, or not owned by SECURITY.
    const before = pair.start;
    expect(
      agree(
        pair.observation,
        editX(before, (e) => (e.ownership = "OWNED")),
      ).findings,
    ).toContain(`LEDGER_OWNED_OUTSIDE_INTERVAL:${before}`);
    expect(
      agree(
        pair.observation,
        editX(lpSeq, (e) => (e.owner = "FLOW")),
      ).findings,
    ).toContain(`LEDGER_DISPATCH_MISMATCH:${lpSeq}:ownership`);
  });
});

// ---------------------------------------------------------------------------------------------
// Q: the classifier over projection fixtures (every row), and the code table (Q17)
// ---------------------------------------------------------------------------------------------

describe("Q: combined qualification classifier (rows 1-16) and code table (Q17)", () => {
  const POOL = "POOL1111111111111111111111111111111111111111";
  const MINT = "MINT1111111111111111111111111111111111111111";
  const D = 1_000_000;
  const DECIDED = 990_000;
  const CUT = 5_000;
  type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
  type Fixture = Mutable<CpmmQualificationProjection>;
  const request = (seq: number, identity: string) => ({
    seq,
    requestedIdentity: identity,
    jsonRpcId: seq,
    dispatchedAtMs: DECIDED + 1_000 * seq,
    completedAtMs: DECIDED + 1_000 * seq + 100,
    httpStatus: 200,
    bodyComplete: true,
    error: null as string | null,
  });
  const part = (status: string, ok = true) => ({
    status,
    code: null as string | null,
    ok,
    basis: "FULL" as "FULL" | "METADATA",
  });
  /** A genuine-shaped projection: verified, eligible, every part ok, the context available. */
  const base = (): Fixture => ({
    version: 1,
    result: {
      manifestVersion: 3,
      status: "VERIFIED",
      codes: [],
      manifestSha256: "a".repeat(64),
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
      paperOnlyFlowEligible: true,
      paperFlowEligibleAsOfDecision: true,
      refusals: [],
      target: { poolAddress: POOL, candidateMint: MINT },
      decisionTimeMs: D,
      enumeration: { decidedAtMs: DECIDED, cutoff: { slot: CUT, retrievedAtMs: DECIDED - 500 } },
    },
    security: {
      role: "PRESENT",
      absenceReason: null,
      check: "VERIFIED",
      recordedManifestSha256: "b".repeat(64),
      readManifestSha256: "b".repeat(64),
      integrity: "VERIFIED",
      plan: {
        target: { poolAddress: POOL, candidateMint: MINT },
        decisionTimeMs: D,
        minimumContextSlot: CUT,
      },
      contextAvailable: true,
      scoped: {
        status: "ESTABLISHED",
        reasons: [],
        lpAndAuthoritiesSatisfied: true,
        parts: {
          LP: part("QUALIFIED"),
          MINT_AUTHORITY: part("DISABLED"),
          FREEZE_AUTHORITY: part("DISABLED"),
          TOKEN_PROGRAM: part("SPL_TOKEN"),
        },
        contextSlots: { lp: CUT + 10, mint: CUT + 20 },
      },
      components: {
        LP_BATCH: {
          presence: "EXCHANGE",
          absentReason: null,
          response: "ORIGINAL",
          recomputation: "REPRODUCED",
          basis: "FULL",
          request: request(1, POOL),
        },
        MINT_ACCOUNT: {
          presence: "EXCHANGE",
          absentReason: null,
          response: "ORIGINAL",
          recomputation: "REPRODUCED",
          basis: "FULL",
          request: request(2, MINT),
        },
      },
      ownedTimingUndetermined: false,
    },
  });
  const sec = (p: Fixture) => p.security!;
  const scoped = (p: Fixture) => p.security!.scoped!;
  const comps = (p: Fixture) => p.security!.components!;
  const seen: string[] = [];
  const run = (edit: (p: Fixture) => void = () => undefined) => {
    const p = base();
    edit(p);
    const out = classifyCpmmCombinedQualification(p as CpmmQualificationProjection);
    seen.push(out.status);
    return out;
  };
  const brief = (edit?: (p: Fixture) => void) => {
    const out = run(edit);
    return { status: out.status, primaryClass: out.primaryClass, reasons: [...out.reasons] };
  };
  const failPart = (
    p: Fixture,
    name: "LP" | "MINT_AUTHORITY" | "FREEZE_AUTHORITY" | "TOKEN_PROGRAM",
    status: string,
    code: string | null,
    basis: "FULL" | "METADATA" = "FULL",
  ) => {
    scoped(p).parts[name] = { status, code, ok: false, basis };
    scoped(p).lpAndAuthoritiesSatisfied = false;
  };

  it("row 15: the genuine shape is REQUIREMENTS_UNDECIDED; report frozen, flags false, provenance copied", () => {
    const out = run();
    expect(out).toMatchObject({
      kind: "CPMM_COMBINED_PAPER_QUALIFICATION",
      version: 1,
      status: "REQUIREMENTS_UNDECIDED",
      primaryClass: "T3_OPEN",
      reasons: ["REQUIREMENT_UNDECIDED:BUNDLER", "REQUIREMENT_UNDECIDED:RUGCHECK"],
      provenance: {
        eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
        answerAtDecisionTime: "NOT_AVAILABLE",
        decisionTimeProvenanceEstablishedAfterSealing: false,
      },
    });
    expect(out.flags).toEqual(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS);
    expect(Object.values(out.flags).every((v) => v === false)).toBe(true);
    expect(Object.isFrozen(out) && Object.isFrozen(out.reasons) && Object.isFrozen(out.flags)).toBe(
      true,
    );
    // Rows 15 and 16 alone need the context: without it the best outcome is withheld.
    expect(brief((p) => (sec(p).contextAvailable = false))).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["MISSING_REQUIRED_EVIDENCE:SCOPE:CONTEXT_UNAVAILABLE"],
    });
  });

  it("rows 1-3: verification failures are NOT_EVALUABLE and never judged", () => {
    expect(brief((p) => (p.result.manifestVersion = 2))).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["PROFILE_NOT_V3"],
    });
    expect(brief((p) => (p.result.status = "ANALYSIS_UNAVAILABLE"))).toMatchObject({
      reasons: ["ANALYSIS_UNAVAILABLE"],
    });
    expect(
      brief((p) => {
        p.result.status = "SOURCE_FAILED";
        p.result.codes = ["SECURITY_ROLE:PROFILE_LIMITS"];
        p.result.target = null;
        sec(p).plan!.decisionTimeMs = D + 1;
      }),
    ).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["RESULT_NOT_VERIFIED:SOURCE_FAILED", "SECURITY_ROLE:PROFILE_LIMITS"],
    });
  });

  it("row 4: a PRESENT role without the fields the checks need is PROJECTION_INCOMPLETE; an ABSENT role is not", () => {
    expect(
      brief((p) => {
        p.result.target = null;
        sec(p).plan = null;
      }),
    ).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["PROJECTION_INCOMPLETE:plan", "PROJECTION_INCOMPLETE:target"],
    });
    for (const f of ["decisionTimeMs", "enumeration"] as const) {
      expect(brief((p) => (p.result[f] = null)).reasons).toEqual([`PROJECTION_INCOMPLETE:${f}`]);
    }
    expect(brief((p) => (sec(p).components = null)).reasons).toEqual([
      "PROJECTION_INCOMPLETE:components",
    ]);
    expect(brief((p) => (sec(p).scoped = null)).reasons).toEqual(["PROJECTION_INCOMPLETE:scoped"]);
  });

  it("row 5: cross-bundle contradictions are terminal and never token failures", () => {
    const contra = (edit: (p: Fixture) => void) => {
      const out = brief((p) => {
        edit(p);
        // A refused flow and a failing token below row 5 are not reported.
        p.result.outcome = "DECIDED_REFUSED";
        failPart(p, "MINT_AUTHORITY", "ACTIVE", "MINT_AUTHORITY_ACTIVE");
      });
      expect(out.status).toBe("CONTRADICTED");
      expect(out.primaryClass).toBe("CROSS_BUNDLE");
      return out.reasons;
    };
    expect(contra((p) => (sec(p).plan!.target.poolAddress = MINT))).toEqual([
      "TARGET_MISMATCH:POOL",
    ]);
    expect(contra((p) => (sec(p).plan!.target.candidateMint = POOL))).toEqual([
      "TARGET_MISMATCH:MINT",
    ]);
    expect(contra((p) => (comps(p).LP_BATCH.request!.requestedIdentity = MINT))).toEqual([
      "TARGET_MISMATCH:LP_REQUEST",
    ]);
    expect(contra((p) => (comps(p).MINT_ACCOUNT.request!.requestedIdentity = POOL))).toEqual([
      "TARGET_MISMATCH:MINT_REQUEST",
    ]);
    expect(contra((p) => (sec(p).plan!.decisionTimeMs = D - 1))).toEqual([
      "DECISION_TIME_MISMATCH",
    ]);
    expect(contra((p) => (sec(p).plan!.minimumContextSlot = CUT - 1))).toEqual([
      "SLOT_FLOOR_MISMATCH",
    ]);
    // Q08 (fixture): dispatched before the enumeration decided, or after D.
    expect(contra((p) => (comps(p).LP_BATCH.request!.dispatchedAtMs = DECIDED - 1))).toEqual([
      "SECURITY_DISPATCH_OUTSIDE_DECISION:LP_BATCH",
    ]);
    expect(contra((p) => (comps(p).MINT_ACCOUNT.request!.dispatchedAtMs = D + 1))).toEqual([
      "SECURITY_DISPATCH_OUTSIDE_DECISION:MINT_ACCOUNT",
    ]);
    // The boundaries are inclusive.
    expect(
      brief((p) => {
        comps(p).LP_BATCH.request!.dispatchedAtMs = DECIDED;
        comps(p).MINT_ACCOUNT.request!.dispatchedAtMs = D;
        comps(p).MINT_ACCOUNT.request!.completedAtMs = D;
      }).status,
    ).toBe("REQUIREMENTS_UNDECIDED");
  });

  it("row 6: a flow that is not eligible is FLOW_NOT_ELIGIBLE first, with every other reason beside it", () => {
    for (const edit of [
      (p: Fixture) => (p.result.outcome = "DECIDED_REFUSED"),
      (p: Fixture) => (p.result.paperOnlyFlowEligible = false),
      (p: Fixture) => (p.result.paperFlowEligibleAsOfDecision = false),
    ]) {
      expect(brief(edit)).toEqual({
        status: "NOT_QUALIFIED",
        primaryClass: "FLOW_NOT_ELIGIBLE",
        reasons: ["FLOW_NOT_ELIGIBLE"],
      });
    }
    expect(
      brief((p) => {
        p.result.outcome = "DECIDED_REFUSED";
        p.result.refusals = ["STALE_DATA"];
        comps(p).MINT_ACCOUNT = {
          ...comps(p).MINT_ACCOUNT,
          presence: "ABSENT",
          absentReason: "DECLINED",
          response: null,
          request: null,
        };
      }),
    ).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "FLOW_NOT_ELIGIBLE",
      reasons: [
        "FLOW_NOT_ELIGIBLE",
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:DECLINED",
        "STALE_DATA",
      ],
    });
  });

  it("row 7: a verified absent role is missing evidence, classified without plan, components or scoped", () => {
    expect(
      brief((p) => {
        sec(p).role = "ABSENT";
        sec(p).check = "ABSENT";
        sec(p).absenceReason = "SECURITY_CALL_UNRESOLVED:MINT_ACCOUNT";
        sec(p).plan = null;
        sec(p).components = null;
        sec(p).scoped = null;
        sec(p).contextAvailable = false;
      }),
    ).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:SECURITY_CALL_UNRESOLVED:MINT_ACCOUNT"],
    });
  });

  it("rows 8-10: absent, late, unread and withheld components are missing evidence, never row 14", () => {
    const absent = (reason: "DECLINED" | "NOT_REQUESTED") => (p: Fixture) => {
      comps(p).MINT_ACCOUNT = {
        ...comps(p).MINT_ACCOUNT,
        presence: "ABSENT",
        absentReason: reason,
        response: null,
        request: null,
      };
      for (const n of ["MINT_AUTHORITY", "FREEZE_AUTHORITY", "TOKEN_PROGRAM"] as const) {
        failPart(p, n, "UNAVAILABLE", "EVIDENCE_MISSING");
      }
    };
    expect(brief(absent("DECLINED")).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:DECLINED",
    ]);
    expect(brief(absent("NOT_REQUESTED")).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:NOT_REQUESTED",
    ]);
    // Row 9, from the owned entry, beside a requirement code that must not be reported.
    const late = brief((p) => {
      const r = comps(p).MINT_ACCOUNT.request!;
      r.completedAtMs = D + 1;
      r.error = "REQUEST_TIMED_OUT";
      r.bodyComplete = false;
      failPart(p, "MINT_AUTHORITY", "ACTIVE", "MINT_AUTHORITY_ACTIVE");
    });
    expect(late).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: [
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:BODY_NOT_READ",
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:ERROR:REQUEST_TIMED_OUT",
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:NOT_COMPLETE_BY_D",
      ],
    });
    expect(brief((p) => (comps(p).LP_BATCH.request!.completedAtMs = null)).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:NOT_COMPLETE_BY_D",
    ]);
    expect(brief((p) => failPart(p, "LP", "REFUSED", "STALE_RETRIEVAL_EVIDENCE")).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:STALE_RETRIEVAL_EVIDENCE",
    ]);
    // Row 10.
    for (const [response, reason] of [
      ["WITHHELD", "BODY_WITHHELD"],
      ["REDACTED", "BODY_WITHHELD"],
      ["NOT_CAPTURED", "BODY_UNAVAILABLE"],
    ] as const) {
      expect(
        brief((p) => {
          comps(p).LP_BATCH.response = response;
          comps(p).LP_BATCH.basis = "PARTIAL";
          comps(p).LP_BATCH.recomputation = "LIMITED_BY_REDACTION";
          scoped(p).parts.LP = null;
          scoped(p).contextSlots.lp = null;
          scoped(p).status = "NOT_ESTABLISHED";
          scoped(p).reasons = ["LP_EVIDENCE_UNAVAILABLE"];
          sec(p).contextAvailable = false;
        }).reasons,
      ).toEqual([`MISSING_REQUIRED_EVIDENCE:LP_BATCH:${reason}`]);
    }
  });

  it("row 11: owned timing undetermined is missing evidence (Q16 fixture)", () => {
    expect(
      brief((p) => {
        sec(p).ownedTimingUndetermined = true;
        scoped(p).status = "NOT_ESTABLISHED";
        scoped(p).reasons = ["TIMING_MISSING"];
        sec(p).contextAvailable = false;
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:TIMING_UNDETERMINED"]);
  });

  it("row 12: the cutoff slot: before the cutoff and genuinely missing; never inferred from a null slot alone", () => {
    expect(brief((p) => (scoped(p).contextSlots.mint = CUT - 1)).reasons).toEqual([
      "EVIDENCE_BEFORE_CUTOFF:MINT_ACCOUNT",
    ]);
    expect(brief((p) => (scoped(p).contextSlots.mint = CUT)).status).toBe("REQUIREMENTS_UNDECIDED");
    expect(
      brief((p) => {
        scoped(p).contextSlots.lp = CUT - 1;
        failPart(p, "LP", "REFUSED", "CONTEXT_SLOT_BELOW_MINIMUM");
      }).reasons,
    ).toEqual(["EVIDENCE_BEFORE_CUTOFF:LP_BATCH"]);
    expect(
      brief((p) => {
        scoped(p).contextSlots.lp = null;
        failPart(p, "LP", "REFUSED", "CONTEXT_SLOT_INVALID");
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:LP_BATCH:CONTEXT_SLOT"]);
    // A mint response without a slot: Stage 4a's envelope check gives CONTEXT_SLOT_INVALID.
    expect(
      brief((p) => {
        scoped(p).contextSlots.mint = null;
        for (const n of ["MINT_AUTHORITY", "FREEZE_AUTHORITY", "TOKEN_PROGRAM"] as const) {
          failPart(p, n, "UNAVAILABLE", "CONTEXT_SLOT_INVALID");
        }
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:CONTEXT_SLOT"]);
    // A null slot with every part available is not by itself a missing slot.
    expect(brief((p) => (scoped(p).contextSlots.mint = null)).status).toBe(
      "REQUIREMENTS_UNDECIDED",
    );
  });

  it("row 13: unusable, unclassified and unreproduced evidence", () => {
    expect(
      brief((p) => {
        for (const n of ["MINT_AUTHORITY", "FREEZE_AUTHORITY", "TOKEN_PROGRAM"] as const) {
          failPart(p, n, "UNAVAILABLE", "JSON_RPC_ERROR");
        }
      }).reasons,
    ).toEqual(["EVIDENCE_UNUSABLE:MINT_ACCOUNT:JSON_RPC_ERROR"]);
    expect(
      brief((p) => failPart(p, "LP", "REFUSED", "LP_BINDING_MISMATCH:target")).reasons,
    ).toEqual(["EVIDENCE_UNUSABLE:LP_BATCH:LP_BINDING_MISMATCH:target"]);
    expect(brief((p) => failPart(p, "LP", "REFUSED", "ACCOUNT_NOT_FOUND:3")).reasons).toEqual([
      "EVIDENCE_UNUSABLE:LP_BATCH:ACCOUNT_NOT_FOUND:3",
    ]);
    expect(brief((p) => failPart(p, "LP", "REFUSED", "SOMETHING_NEW")).reasons).toEqual([
      "EVIDENCE_UNUSABLE:LP_BATCH:UNCLASSIFIED:SOMETHING_NEW",
    ]);
    expect(brief((p) => failPart(p, "TOKEN_PROGRAM", "ODD", null)).reasons).toEqual([
      "EVIDENCE_UNUSABLE:TOKEN_PROGRAM:UNCLASSIFIED:ODD",
    ]);
    expect(brief((p) => (comps(p).LP_BATCH.recomputation = "NO_RECORDED_RESULT")).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:NO_RECORDED_RESULT",
    ]);
    expect(
      brief((p) => {
        scoped(p).status = "NOT_ESTABLISHED";
        scoped(p).reasons = ["MISSING_EVIDENCE", "TIMING_MISSING"];
        sec(p).contextAvailable = false;
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:SCOPE:MISSING_EVIDENCE"]);
  });

  it("row 14 and §6.4: ACTIVE is a requirement failure, OMITTED missing evidence, MALFORMED unusable", () => {
    expect(brief((p) => failPart(p, "MINT_AUTHORITY", "ACTIVE", "MINT_AUTHORITY_ACTIVE"))).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "REQUIREMENT_FAILED",
      reasons: ["REQUIREMENT_FAILED:MINT_AUTHORITY:MINT_AUTHORITY_ACTIVE"],
    });
    expect(
      brief((p) => failPart(p, "FREEZE_AUTHORITY", "OMITTED", "FREEZE_AUTHORITY_OMITTED")),
    ).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["MISSING_REQUIRED_EVIDENCE:FREEZE_AUTHORITY:FREEZE_AUTHORITY_OMITTED"],
    });
    expect(
      brief((p) => failPart(p, "FREEZE_AUTHORITY", "MALFORMED", "FREEZE_AUTHORITY_MALFORMED")),
    ).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["EVIDENCE_UNUSABLE:FREEZE_AUTHORITY:FREEZE_AUTHORITY_MALFORMED"],
    });
    // A sibling part's missing evidence suppresses the component's negatives (rows 8-13 exclude 14).
    expect(
      brief((p) => {
        failPart(p, "MINT_AUTHORITY", "ACTIVE", "MINT_AUTHORITY_ACTIVE");
        failPart(p, "FREEZE_AUTHORITY", "OMITTED", "FREEZE_AUTHORITY_OMITTED");
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:FREEZE_AUTHORITY:FREEZE_AUTHORITY_OMITTED"]);
    // LP below threshold, a token program, and a negative on a metadata basis (not established).
    expect(brief((p) => failPart(p, "LP", "BELOW_THRESHOLD", null)).reasons).toEqual([
      "REQUIREMENT_FAILED:LP:BELOW_THRESHOLD",
    ]);
    expect(
      brief((p) => failPart(p, "TOKEN_PROGRAM", "UNSUPPORTED", "UNSUPPORTED_TOKEN_PROGRAM"))
        .reasons,
    ).toEqual(["REQUIREMENT_FAILED:TOKEN_PROGRAM:UNSUPPORTED_TOKEN_PROGRAM"]);
    expect(
      brief((p) => failPart(p, "LP", "REFUSED", "LP_DECIMALS_MISMATCH", "METADATA")).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:LP_BATCH:METADATA"]);
    // An LP failure beside an incomplete mint component, the context null.
    expect(
      brief((p) => {
        failPart(p, "LP", "REFUSED", "LP_DECIMALS_MISMATCH");
        comps(p).MINT_ACCOUNT.request!.completedAtMs = D + 5;
        scoped(p).status = "NOT_ESTABLISHED";
        scoped(p).reasons = ["COMPONENT_NOT_REPRODUCED"];
        sec(p).contextAvailable = false;
      }),
    ).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: [
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:NOT_COMPLETE_BY_D",
        "REQUIREMENT_FAILED:LP:LP_DECIMALS_MISMATCH",
      ],
    });
  });

  it("row 16: QUALIFIED is never produced", () => {
    expect(seen.length).toBeGreaterThan(30);
    expect(seen).not.toContain("QUALIFIED");
  });

  it("Q17: the code table equals the Stage 4a code set derived from the sources", () => {
    const src = (rel: string) =>
      readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ...rel.split("/")),
        "utf8",
      );
    const union = (text: string, name: string): string[] => {
      const m = new RegExp(`type ${name} =([^;]*);`).exec(text);
      if (m === null) throw new Error(`union ${name} not found`);
      return [...m[1]!.matchAll(/"([A-Z0-9_]+)"/g)].map((x) => x[1]!);
    };
    const lpText = src("candidate-scanner/RaydiumCpmmLpEvidence.ts");
    const ctxText = src("candidate-scanner/CpmmPaperSecurityContext.ts");
    const mintText = src("candidate-scanner/PaperCandidateSecurityContext.ts");
    const parserText = src("providers/solana-rpc/SolanaRpcMintAccountParser.ts");
    const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((x) => x[1]!);

    // LP: every literal refusal, and every templated refusal by its prefix.
    const lpExact = new Set([
      ...all(lpText, /(?:refuse|fail)\(\s*"([A-Z0-9_]+)"/g),
      ...all(lpText, /withFacts\("REFUSED", "([A-Z0-9_]+)"\)/g),
      ...all(lpText, /\? null : "([A-Z0-9_]+)"/g),
      ...all(lpText, /refuse\(\s*[^()]*?\? "([A-Z0-9_]+)" : "[A-Z0-9_]+"/g),
      ...all(lpText, /refuse\(\s*[^()]*?\? "[A-Z0-9_]+" : "([A-Z0-9_]+)"/g),
      ...all(lpText, /Object\.freeze\(\["([A-Z0-9_]+)"\]\)/g),
      ...union(lpText, "CpmmEvaluationInputCode"),
      ...union(ctxText, "LpInputClass").filter((c) => c !== "RAW"),
      "NOT_EVALUATED",
    ]);
    const lpPrefixes = new Set([
      ...all(lpText, /(?:refuse|fail)\(\s*`([A-Z0-9_]+:)\$\{/g),
      ...all(lpText, /return `([A-Z0-9_]+:)\$\{/g),
      ...all(lpText, /(?:refuse|fail)\(\s*"([A-Z0-9_]+:)[A-Z0-9_]+"/g),
      ...all(lpText, /push\(`([A-Z0-9_]+:)\$\{/g),
    ]);
    expect(lpExact.size).toBeGreaterThan(35);
    expect([...lpExact].sort()).toEqual(
      Object.keys(CPMM_QUALIFICATION_CODE_CLASSES.LP_BATCH).sort(),
    );
    expect([...lpPrefixes].sort()).toEqual([...CPMM_QUALIFICATION_LP_CODE_PREFIXES].sort());

    // Mint parts: the unavailable reasons, then the authority and token-program codes.
    const authority = /readonly status: ("DISABLED"[^;]*);/.exec(ctxText);
    expect(authority).not.toBeNull();
    const statuses = all(authority![1]!, /"([A-Z]+)"/g).filter((x) => x !== "DISABLED");
    const mintExpected = new Set([
      ...union(ctxText, "CpmmComponentTimingCode"),
      ...union(ctxText, "CpmmContextFailureCode"),
      ...union(mintText, "PaperTokenEvidenceUnavailableReason"),
      ...union(mintText, "PaperMintAccountEnvelopeFailure"),
      ...union(parserText, "SolanaRpcMintParseFailureCategory"),
      ...all(mintText, /unavailable\("([A-Z0-9_]+)"\)/g),
      ...["MINT", "FREEZE"].flatMap((k) => statuses.map((st) => `${k}_AUTHORITY_${st}`)),
      ...all(ctxText, /splToken \? null : "([A-Z0-9_]+)"/g),
    ]);
    expect(mintExpected).toContain("RAW_PARSED_INFO_UNAVAILABLE");
    expect(mintExpected).toContain("UNSUPPORTED_TOKEN_PROGRAM");
    expect(mintExpected).toContain("CONTEXT_SLOT_INVALID");
    expect([...mintExpected].sort()).toEqual(
      Object.keys(CPMM_QUALIFICATION_CODE_CLASSES.MINT_ACCOUNT).sort(),
    );

    // T3 §2.4: both provider status unions, the timing and context codes; no provider code is a
    // requirement failure, and the templated bundler codes are unusable by prefix.
    const rugStatus = /export interface PaperRugCheckResult \{\s*readonly status:([^;]*);/.exec(
      mintText,
    );
    const bundlerStatus = /export interface PaperBundlerResult \{\s*readonly status:([^;]*);/.exec(
      mintText,
    );
    expect(rugStatus).not.toBeNull();
    expect(bundlerStatus).not.toBeNull();
    const literals = (text: string) => all(text, /"([A-Z0-9_]+)"/g);
    const unavailable = union(mintText, "PaperTokenEvidenceUnavailableReason");
    const shared = [
      ...union(ctxText, "CpmmComponentTimingCode"),
      ...union(ctxText, "CpmmContextFailureCode"),
      ...unavailable,
    ];
    const rugExpected = new Set([
      ...shared,
      ...literals(rugStatus![1]!).filter((x) => x !== "AVAILABLE"),
    ]);
    const bundlerExpected = new Set([
      ...shared,
      ...literals(bundlerStatus![1]!).filter(
        (x) =>
          x !== "QUALIFIED_PAPER_PROXY" &&
          x !== "FUTURE_DATED_EVIDENCE" &&
          x !== "STALE_RETRIEVAL_EVIDENCE",
      ),
    ]);
    expect(rugExpected).toContain("VALIDATION_REJECTED");
    expect([...rugExpected].sort()).toEqual(
      Object.keys(CPMM_QUALIFICATION_CODE_CLASSES.RUGCHECK).sort(),
    );
    expect([...bundlerExpected].sort()).toEqual(
      Object.keys(CPMM_QUALIFICATION_CODE_CLASSES.BUNDLER).sort(),
    );
    expect(all(bundlerStatus![1]!, /`([A-Z_]+:)\$\{/g).sort()).toEqual(
      [...CPMM_QUALIFICATION_PROVIDER_CODE_PREFIXES].sort(),
    );
    for (const c of ["RUGCHECK", "BUNDLER"] as const) {
      expect(Object.values(CPMM_QUALIFICATION_CODE_CLASSES[c])).not.toContain("REQUIREMENT");
      expect(cpmmQualificationCodeClass(c, "COMPLETED_AFTER_DECISION")).toBe("LATE");
      expect(cpmmQualificationCodeClass(c, "EVIDENCE_MISSING")).toBe("MISSING");
      expect(cpmmQualificationCodeClass(c, "RESPONSE_NOT_JSON")).toBe("UNUSABLE");
      expect(cpmmQualificationCodeClass(c, "PARSE_FAILED:X")).toBe("UNUSABLE");
      expect(cpmmQualificationCodeClass(c, "ADAPTER_REJECTED:X")).toBe("UNUSABLE");
      expect(cpmmQualificationCodeClass(c, "NOT_A_CODE")).toBeNull();
    }
    expect(cpmmQualificationCodeClass("MINT_ACCOUNT", "PARSE_FAILED:X")).toBeNull();

    // The classes the review fixed.
    expect(cpmmQualificationCodeClass("MINT_ACCOUNT", "MINT_AUTHORITY_ACTIVE")).toBe("REQUIREMENT");
    expect(cpmmQualificationCodeClass("MINT_ACCOUNT", "FREEZE_AUTHORITY_OMITTED")).toBe("MISSING");
    expect(cpmmQualificationCodeClass("MINT_ACCOUNT", "FREEZE_AUTHORITY_MALFORMED")).toBe(
      "UNUSABLE",
    );
    expect(cpmmQualificationCodeClass("MINT_ACCOUNT", "CONTEXT_SLOT_INVALID")).toBe("SLOT_MISSING");
    expect(cpmmQualificationCodeClass("LP_BATCH", "CONTEXT_SLOT_INVALID")).toBe("SLOT_MISSING");
    expect(cpmmQualificationCodeClass("LP_BATCH", "CONTEXT_SLOT_BELOW_MINIMUM")).toBe(
      "SLOT_BEFORE_CUTOFF",
    );
    expect(cpmmQualificationCodeClass("LP_BATCH", "LP_BINDING_MISMATCH:target")).toBe("UNUSABLE");
    expect(cpmmQualificationCodeClass("MINT_ACCOUNT", "LP_BINDING_MISMATCH:target")).toBeNull();
    expect(cpmmQualificationCodeClass("LP_BATCH", "NOT_A_CODE")).toBeNull();
    expect(Object.isFrozen(CPMM_QUALIFICATION_CODE_CLASSES.LP_BATCH)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// T3 (V4): the classifier over version 4 projection fixtures (§2.4, §2.5, §3.3; T3-Q01-Q04)
// ---------------------------------------------------------------------------------------------

describe("T3: version 4 classifier (rows 1-14 and 16, gate11Inputs, provider codes)", () => {
  const POOL = "POOL1111111111111111111111111111111111111111";
  const MINT = "MINT1111111111111111111111111111111111111111";
  const D = 1_000_000;
  const DECIDED = 990_000;
  const CUT = 5_000;
  type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
  type Fixture = Mutable<CpmmQualificationProjection>;
  const request = (seq: number, identity: string) => ({
    seq,
    requestedIdentity: identity,
    jsonRpcId: seq <= 2 ? seq : null,
    dispatchedAtMs: DECIDED + 1_000 * seq,
    completedAtMs: DECIDED + 1_000 * seq + 100,
    httpStatus: 200,
    bodyComplete: true,
    error: null as string | null,
    completedAtCapture: true,
  });
  const part = (status: string, ok = true) => ({
    status,
    code: null as string | null,
    ok,
    basis: "FULL" as "FULL" | "METADATA",
  });
  const exchange = (seq: number, identity: string) => ({
    presence: "EXCHANGE" as "EXCHANGE" | "ABSENT",
    absentReason: null as "DECLINED" | "NOT_REQUESTED" | null,
    response: "ORIGINAL" as string | null,
    recomputation: "REPRODUCED" as string | null,
    basis: "FULL" as "FULL" | "METADATA" | "PARTIAL" | null,
    request: request(seq, identity) as ReturnType<typeof request> | null,
  });
  const VALUES = {
    rugScore: 150,
    hasDangerRisk: false,
    top10HolderPct: 0.09,
    holdersCount: 450,
    bundlerPct: 0.02,
  };
  /** A genuine-shaped version 4 projection: every part ok, requirements complete. */
  const base = (): Fixture =>
    ({
      version: 1,
      result: {
        manifestVersion: 4,
        status: "VERIFIED",
        codes: [],
        manifestSha256: "a".repeat(64),
        outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
        paperOnlyFlowEligible: true,
        paperFlowEligibleAsOfDecision: true,
        refusals: [],
        target: { poolAddress: POOL, candidateMint: MINT },
        decisionTimeMs: D,
        enumeration: { decidedAtMs: DECIDED, cutoff: { slot: CUT, retrievedAtMs: DECIDED - 500 } },
      },
      security: {
        role: "PRESENT",
        absenceReason: null,
        check: "VERIFIED",
        recordedManifestSha256: "b".repeat(64),
        readManifestSha256: "b".repeat(64),
        integrity: "VERIFIED",
        plan: {
          target: { poolAddress: POOL, candidateMint: MINT },
          decisionTimeMs: D,
          minimumContextSlot: CUT,
        },
        contextAvailable: true,
        scoped: {
          status: "ESTABLISHED",
          reasons: [],
          lpAndAuthoritiesSatisfied: true,
          parts: {
            LP: part("QUALIFIED"),
            MINT_AUTHORITY: part("DISABLED"),
            FREEZE_AUTHORITY: part("DISABLED"),
            TOKEN_PROGRAM: part("SPL_TOKEN"),
            RUGCHECK: part("AVAILABLE"),
            BUNDLER: part("QUALIFIED_PAPER_PROXY"),
          },
          contextSlots: { lp: CUT + 10, mint: CUT + 20 },
          securityRequirementsComplete: true,
          requirementCodes: [],
        },
        providerValues: { ...VALUES },
        components: {
          LP_BATCH: exchange(1, POOL),
          MINT_ACCOUNT: exchange(2, MINT),
          RUGCHECK: exchange(3, MINT),
          BUNDLER: exchange(4, MINT),
        },
        ownedTimingUndetermined: false,
      },
    }) as unknown as Fixture;
  const scoped = (p: Fixture) => p.security!.scoped!;
  type Comp = ReturnType<typeof exchange>;
  const comps = (p: Fixture) =>
    p.security!.components! as unknown as Record<
      "LP_BATCH" | "MINT_ACCOUNT" | "RUGCHECK" | "BUNDLER",
      Comp
    >;
  const run = (edit: (p: Fixture) => void = () => undefined) => {
    const p = base();
    edit(p);
    return classifyCpmmCombinedQualification(p as CpmmQualificationProjection);
  };
  const brief = (edit?: (p: Fixture) => void) => {
    const out = run(edit);
    return { status: out.status, primaryClass: out.primaryClass, reasons: [...out.reasons] };
  };
  const failProvider = (p: Fixture, c: "RUGCHECK" | "BUNDLER", code: string) => {
    (scoped(p).parts as Record<string, unknown>)[c] = {
      status: code,
      code,
      ok: false,
      basis: "FULL",
    };
    scoped(p).securityRequirementsComplete = false;
    scoped(p).requirementCodes = [`REQUIRED_COMPONENT_UNAVAILABLE:${c}`];
  };

  it("T3-Q01 row 16: QUALIFIED with the exact gate11Inputs; flags false; no reason", () => {
    const out = run();
    expect(out.status).toBe("QUALIFIED");
    expect(out.primaryClass).toBeNull();
    expect(out.reasons).toEqual([]);
    expect(out.gate11Inputs).toEqual({
      source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D",
      decisionTimeMs: D,
      candidateMint: MINT,
      ...VALUES,
      bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED",
      bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY",
      requireVerifiedHolders: true,
      thresholdsApplied: false,
      strategyGateAdmitted: false,
    });
    expect(Object.keys(out.gate11Inputs!)).not.toContain("currentHoldingPct");
    expect(out.flags).toEqual(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS);
    expect(Object.values(out.flags).every((f) => f === false)).toBe(true);
    expect(Object.isFrozen(out.gate11Inputs)).toBe(true);
  });

  it("T3 row 12: cutoff-slot reasons come only from the LP batch and the mint account", () => {
    // A stale mint slot is the mint account's reason alone; neither provider inherits it.
    const staleMint = run((p) => (scoped(p).contextSlots.mint = CUT - 1));
    expect(staleMint.status).toBe("NOT_QUALIFIED");
    expect(staleMint.reasons).toEqual(["EVIDENCE_BEFORE_CUTOFF:MINT_ACCOUNT"]);
    expect(staleMint.reasons.some((r) => /RUGCHECK|BUNDLER/.test(r))).toBe(false);
    expect(staleMint.gate11Inputs).toBeNull();
    expect(brief((p) => (scoped(p).contextSlots.lp = CUT - 1)).reasons).toEqual([
      "EVIDENCE_BEFORE_CUTOFF:LP_BATCH",
    ]);
    // Both slots stale: one reason each, still none for a provider.
    expect(
      brief((p) => {
        scoped(p).contextSlots.lp = CUT - 1;
        scoped(p).contextSlots.mint = CUT - 1;
      }).reasons,
    ).toEqual(["EVIDENCE_BEFORE_CUTOFF:LP_BATCH", "EVIDENCE_BEFORE_CUTOFF:MINT_ACCOUNT"]);
  });

  it("T3-Q03: Gate 11-failing values are still QUALIFIED and exposed unchanged (no threshold)", () => {
    const failing = {
      rugScore: 900,
      hasDangerRisk: true,
      top10HolderPct: 0.9,
      holdersCount: 3,
      bundlerPct: 0.95,
    };
    const out = run((p) => (p.security!.providerValues = { ...failing }));
    expect(out.status).toBe("QUALIFIED");
    expect(out.gate11Inputs).toMatchObject({ ...failing, thresholdsApplied: false });
  });

  it("§2.5: row 1 accepts 3 and 4; row 15 never applies to version 4; gate11Inputs only on version 4", () => {
    expect(brief((p) => ((p.result as { manifestVersion: unknown }).manifestVersion = 5))).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["PROFILE_NOT_V3"],
    });
    // Version 3 with the same shape stays REQUIREMENTS_UNDECIDED and carries no gate11Inputs key.
    const v3 = run((p) => (p.result.manifestVersion = 3));
    expect(v3.status).toBe("REQUIREMENTS_UNDECIDED");
    expect("gate11Inputs" in v3).toBe(false);
    // A version 4 result that is not QUALIFIED carries gate11Inputs: null.
    const notQ = run((p) => (p.result.paperOnlyFlowEligible = false));
    expect(notQ.status).toBe("NOT_QUALIFIED");
    expect(notQ.gate11Inputs).toBeNull();
    const notEval = run((p) => ((p.result as { status: unknown }).status = "MISMATCH"));
    expect(notEval.status).toBe("NOT_EVALUABLE");
    expect(notEval.gate11Inputs).toBeNull();
    // Requirements not complete with nothing else explaining it: never QUALIFIED.
    expect(brief((p) => (scoped(p).securityRequirementsComplete = false))).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["MISSING_REQUIRED_EVIDENCE:SCOPE:NOT_SATISFIED"],
    });
    expect(brief((p) => (p.security!.providerValues!.bundlerPct = null)).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:SCOPE:GATE11_INPUTS_INCOMPLETE",
    ]);
  });

  it("row 5: provider request identities and dispatch times are cross-checked", () => {
    expect(brief((p) => (comps(p).RUGCHECK.request!.requestedIdentity = POOL))).toEqual({
      status: "CONTRADICTED",
      primaryClass: "CROSS_BUNDLE",
      reasons: ["TARGET_MISMATCH:RUGCHECK_REQUEST"],
    });
    expect(brief((p) => (comps(p).BUNDLER.request!.dispatchedAtMs = D + 1)).reasons).toEqual([
      "SECURITY_DISPATCH_OUTSIDE_DECISION:BUNDLER",
    ]);
  });

  it("row 9 (§7.2): pending in the capture ledger is NOT_COMPLETE_BY_D, even with completedAtMs = D", () => {
    for (const c of ["LP_BATCH", "MINT_ACCOUNT", "RUGCHECK", "BUNDLER"] as const) {
      const out = brief((p) => {
        comps(p)[c].request!.completedAtMs = D;
        comps(p)[c].request!.completedAtCapture = false;
      });
      expect(out.status).toBe("NOT_QUALIFIED");
      expect(out.reasons).toEqual([`MISSING_REQUIRED_EVIDENCE:${c}:NOT_COMPLETE_BY_D`]);
    }
    // Complete in the capture ledger at D: usable.
    expect(run((p) => (comps(p).BUNDLER.request!.completedAtMs = D)).status).toBe("QUALIFIED");
  });

  it("T3-Q04: every provider code in §2.4 has its row and reason; none is REQUIREMENT_FAILED", () => {
    const expected: Record<string, (c: string, code: string) => string> = {
      MISSING: (c, code) => `MISSING_REQUIRED_EVIDENCE:${c}:${code}`,
      LATE: (c, code) => `MISSING_REQUIRED_EVIDENCE:${c}:${code}`,
      UNUSABLE: (c, code) => `EVIDENCE_UNUSABLE:${c}:${code}`,
    };
    for (const c of ["RUGCHECK", "BUNDLER"] as const) {
      const codes = [
        ...Object.keys(CPMM_QUALIFICATION_CODE_CLASSES[c]),
        "PARSE_FAILED:SYNTHETIC",
        "ADAPTER_REJECTED:SYNTHETIC",
      ];
      for (const code of codes) {
        const cls = cpmmQualificationCodeClass(c, code)!;
        const out = brief((p) => failProvider(p, c, code));
        expect(out.status, `${c} ${code}`).toBe("NOT_QUALIFIED");
        expect(out.reasons, `${c} ${code}`).toEqual([expected[cls]!(c, code)]);
        expect(out.reasons.some((x) => x.startsWith("REQUIREMENT_FAILED"))).toBe(false);
      }
      expect(brief((p) => failProvider(p, c, "SYNTHETIC_NEW_CODE")).reasons).toEqual([
        `EVIDENCE_UNUSABLE:${c}:UNCLASSIFIED:SYNTHETIC_NEW_CODE`,
      ]);
    }
  });

  it("rows 8, 10 and 13: absent, withheld and a missing required field", () => {
    expect(
      brief((p) => {
        Object.assign(comps(p).BUNDLER, {
          presence: "ABSENT",
          absentReason: "DECLINED",
          response: null,
          recomputation: "NOT_EVALUATED",
          basis: "PARTIAL",
          request: null,
        });
        failProvider(p, "BUNDLER", "EVIDENCE_MISSING");
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:BUNDLER:DECLINED"]);
    expect(
      brief((p) => {
        Object.assign(comps(p).RUGCHECK, {
          response: "WITHHELD",
          recomputation: "NOT_EVALUATED",
          basis: "PARTIAL",
        });
        (scoped(p).parts as Record<string, unknown>).RUGCHECK = null;
        scoped(p).securityRequirementsComplete = false;
        scoped(p).requirementCodes = null;
      }).reasons,
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD"]);
    // A streamed overflow: withheld whole, decided from metadata; rows 9 and 10 both apply.
    expect(
      brief((p) => {
        Object.assign(comps(p).RUGCHECK, { response: "WITHHELD", basis: "METADATA" });
        Object.assign(comps(p).RUGCHECK.request!, {
          bodyComplete: false,
          error: "RESPONSE_TOO_LARGE",
        });
        failProvider(p, "RUGCHECK", "RESPONSE_INCOMPLETE");
      }).reasons,
    ).toEqual([
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_NOT_READ",
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD",
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:ERROR:RESPONSE_TOO_LARGE",
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:RESPONSE_INCOMPLETE",
    ]);
    // Version 3 keeps its row 10 condition (a PARTIAL basis only).
    expect(
      brief((p) => {
        p.result.manifestVersion = 3;
        Object.assign(comps(p).MINT_ACCOUNT, { response: "WITHHELD", basis: "METADATA" });
      }).reasons,
    ).not.toContain("MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:BODY_WITHHELD");
    for (const field of ["holdersCount", "top10HolderPct"]) {
      const out = run((p) => {
        scoped(p).securityRequirementsComplete = false;
        scoped(p).requirementCodes = [`REQUIRED_FIELD_MISSING:RUGCHECK:${field}`];
        (p.security!.providerValues as Record<string, unknown>)[field] = null;
      });
      expect(out.status).toBe("NOT_QUALIFIED");
      expect(out.primaryClass).toBe("EVIDENCE_MISSING");
      expect(out.reasons).toEqual([`EVIDENCE_UNUSABLE:RUGCHECK:REQUIRED_FIELD_MISSING:${field}`]);
      expect(out.gate11Inputs).toBeNull();
    }
    expect(
      brief((p) => {
        scoped(p).securityRequirementsComplete = false;
        scoped(p).requirementCodes = ["SYNTHETIC_UNKNOWN_REQUIREMENT"];
      }).reasons,
    ).toEqual(["EVIDENCE_UNUSABLE:SCOPE:UNCLASSIFIED:SYNTHETIC_UNKNOWN_REQUIREMENT"]);
  });

  it("§5.2: a stop after capture is row 6 plus row 9 for the provider", () => {
    const out = brief((p) => {
      p.result.outcome = "DECIDED_REFUSED";
      p.result.paperOnlyFlowEligible = false;
      p.result.paperFlowEligibleAsOfDecision = false;
      p.result.refusals = ["RUN_NOT_SUCCEEDED"];
      const req = comps(p).RUGCHECK.request!;
      req.completedAtMs = D;
      req.completedAtCapture = false;
      req.error = "HTTP_429_RECEIVED";
      req.httpStatus = 429;
      req.bodyComplete = false;
      failProvider(p, "RUGCHECK", "COMPLETED_AFTER_DECISION");
    });
    expect(out.primaryClass).toBe("FLOW_NOT_ELIGIBLE");
    expect(out.reasons).toEqual(
      [
        "FLOW_NOT_ELIGIBLE",
        "RUN_NOT_SUCCEEDED",
        "MISSING_REQUIRED_EVIDENCE:RUGCHECK:NOT_COMPLETE_BY_D",
        "MISSING_REQUIRED_EVIDENCE:RUGCHECK:ERROR:HTTP_429_RECEIVED",
        "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_NOT_READ",
        "MISSING_REQUIRED_EVIDENCE:RUGCHECK:COMPLETED_AFTER_DECISION",
      ].sort(),
    );
  });
});
