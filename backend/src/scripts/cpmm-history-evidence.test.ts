/**
 * CPMM witnessed-history evidence (Step 7 slice 2, stage A): synthetic, portable tests under the
 * offline guard. Every history result here is produced by the real collector over a real
 * PaperRequestSession with a scripted transport; every acquisition dependency is sealed by the
 * accepted acquisition sealer from the authoritative fixture. Nothing reads data/, the network or
 * an environment file; every bundle lives in a temporary directory.
 */
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import { CpmmPoolAccountAcquisition } from "../candidate-scanner/CpmmPoolAccountAcquisition.js";
import {
  CPMM_HISTORY_LIMITS,
  CPMM_HISTORY_PURPOSES,
  CpmmWitnessedHistoryCollector,
  cpmmBootstrapPageBody,
  cpmmCutoffBlockTimeBody,
  cpmmCutoffSlotBody,
  cpmmHistoryPageBody,
  type CpmmAnchorClaim,
  type CpmmHistoryOperationResult,
} from "../candidate-scanner/CpmmWitnessedHistory.js";
import {
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestExchangeEvidence,
} from "../candidate-scanner/PaperRequestSession.js";
import {
  CANONICAL_CPMM_AUTH_BUMP,
  adaptRaydiumCpmmPoolState,
} from "../candidate-scanner/RaydiumCpmmPoolStateAdapter.js";
import {
  RAYDIUM_CPMM_AUTHORITY,
  RAYDIUM_CPMM_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "../candidate-scanner/RaydiumCpmmSwapDecoder.js";
import {
  errorResponse,
  pageResponse,
  scalarResponse,
  syntheticSignature,
  type SyntheticHistoryRecord,
} from "../candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.js";
import { sealCpmmPoolAcquisitionEvidence } from "./cpmm-pool-acquisition-evidence.js";
import {
  CPMM_HISTORY_COMPONENT_VERSION_KEYS,
  CPMM_HISTORY_EVIDENCE_FALSE_FLAGS,
  CPMM_HISTORY_EVIDENCE_FILES,
  sealCpmmHistoryEvidence,
  verifyCpmmHistoryEvidence,
  type CpmmHistoryEvidenceVerification,
  type SealCpmmHistoryInput,
} from "./cpmm-history-evidence.js";

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const SECRET = "h1st0rySecr3tKey9876";
const HOST = "rpc.history.example.test";
const RPC_URL = `https://${HOST}/?api-key=${SECRET}`;
const CREDENTIALS = { urls: [RPC_URL], additional: [SECRET] };
const FOREIGN_URL = "https://foreign.history.example.test/other";
const VERSIONS = Object.fromEntries(
  CPMM_HISTORY_COMPONENT_VERSION_KEYS.map((k, i) => [k, `${i + 1}`.repeat(7)]),
);
const SESSION_LIMITS = {
  lifetimeMs: 600_000,
  maxHttpAttempts: 12,
  requestTimeoutMs: 20_000,
  solanaRpc: { maxAttempts: 12, pacingMs: 2_500, maxResponseBytes: 65_536 },
};
const F = CPMM_HISTORY_EVIDENCE_FILES;

const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-history-evidence-test-"));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
let dirCounter = 0;
const freshRoot = () => {
  const d = path.join(TMP, `root-${++dirCounter}`);
  mkdirSync(d);
  return d;
};
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

const CANDIDATE = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const ACQ_SLOT = 300_000_000;
function poolFixture() {
  const vault = (mint: string, raw: bigint) =>
    createAuthoritativeCpmmSplVaultBuffer({
      mintBase58: mint,
      ownerBase58: RAYDIUM_CPMM_AUTHORITY,
      rawAmount: raw,
      state: 1,
    });
  const poolAccount = {
    address: FIXTURE_CPMM_POOL_ADDRESS,
    data: createAuthoritativeRaydiumCpmmBuffer({
      authBump: CANONICAL_CPMM_AUTH_BUMP,
      token0MintBase58: CANDIDATE,
      token1MintBase58: WSOL_MINT,
      mint0Decimals: 6,
      mint1Decimals: 9,
      status: 0,
      creatorFeeOn: 0,
      enableCreatorFee: false,
    }),
    ownerProgramId: RAYDIUM_CPMM_PROGRAM_ID,
    slot: ACQ_SLOT,
  };
  const vault0Account = {
    address: FIXTURE_CPMM_TOKEN_0_VAULT,
    data: vault(CANDIDATE, 10_000_000_000n),
    ownerProgramId: SPL_TOKEN_PROGRAM_ID,
    slot: ACQ_SLOT,
  };
  const vault1Account = {
    address: FIXTURE_CPMM_TOKEN_1_VAULT,
    data: vault(WSOL_MINT, 50_000_000_000n),
    ownerProgramId: SPL_TOKEN_PROGRAM_ID,
    slot: ACQ_SLOT,
  };
  const target = { poolAddress: FIXTURE_CPMM_POOL_ADDRESS, candidateMint: CANDIDATE };
  const r = adaptRaydiumCpmmPoolState({ target, poolAccount, vault0Account, vault1Account });
  if (!r.ok) throw new Error(`fixture refused: ${r.refusalCode}`);
  return { target, poolAccount, vault0Account, vault1Account, adapted: r };
}
const FIXTURE = poolFixture();
const POOL = FIXTURE.adapted;
const BINDING = FIXTURE.target;
const POOL_ADDRESS = BINDING.poolAddress;

/** The accepted acquisition, sealed by the accepted sealer from the same fixture. */
async function sealAcquisition(mode: "success" | "failed" = "success", runId = "acquisition") {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(500_000);
  const acquirer = new CpmmPoolAccountAcquisition();
  const limits = {
    pacingMs: 2500,
    timeoutMs: 1000,
    maxResponseBytes: 4096,
    deadlineMs: Date.now() + 8000,
  };
  const accounts = [FIXTURE.poolAccount, FIXTURE.vault0Account, FIXTURE.vault1Account];
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    clock: () => Date.now(),
    timers: { setTimeout, clearTimeout },
    limits: {
      lifetimeMs: 10_000,
      maxHttpAttempts: 2,
      requestTimeoutMs: limits.timeoutMs,
      lanes: {
        SOLANA_RPC: {
          pacingMs: limits.pacingMs,
          maxResponseBytes: limits.maxResponseBytes,
          maxAttempts: 2,
        },
        RUGCHECK: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        DEXSCREENER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
      },
    },
    fetchFn: async (_url, init) => {
      if (mode === "failed") return new Response(null, { status: 500 });
      const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [string[]] };
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          context: { slot: ACQ_SLOT, apiVersion: "2.0.0" },
          value: params[0].map((address) => {
            const a = accounts.find((entry) => entry.address === address)!;
            return {
              data: [a.data.toString("base64"), "base64"],
              owner: a.ownerProgramId,
              lamports: 1,
              executable: false,
              rentEpoch: 0,
              space: a.data.length,
            };
          }),
        },
      });
    },
    onExchangeComplete: (e) => acquirer.onExchangeComplete(e),
  });
  try {
    session.open();
    const pending = acquirer.acquire({
      session,
      target: FIXTURE.target,
      url: RPC_URL,
      deadlineMs: limits.deadlineMs,
      timeoutMs: limits.timeoutMs,
      maxResponseBytes: limits.maxResponseBytes,
      timers: { setTimeout, clearTimeout },
    });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await pending;
    const sealed = sealCpmmPoolAcquisitionEvidence({
      projectRoot: freshRoot(),
      runId,
      target: FIXTURE.target,
      limits,
      ledger: session.getLedgerSince(0),
      result,
      credentials: CREDENTIALS,
    });
    if (!sealed.ok) throw new Error(`acquisition fixture seal failed: ${sealed.code}`);
    return sealed.outDir;
  } finally {
    session.stop("TEST_DONE");
    vi.useRealTimers();
  }
}

// History script: cutoff slot and time; the anchor 10 minutes before the cutoff.
const S_C = ACQ_SLOT + 1_000;
const T_C = 1_800_000_000;
const ANCHOR_SLOT = ACQ_SLOT + 900;
const ANCHOR_T = T_C - 600;
const SIG = (n: number) => syntheticSignature(n);
const ANCHOR_SIG = SIG(900);
const rec = (seed: number, slot: number, blockTime: number | null): SyntheticHistoryRecord => ({
  signature: SIG(seed),
  slot,
  blockTime,
});
const anchorRec = (): SyntheticHistoryRecord => ({
  signature: ANCHOR_SIG,
  slot: ANCHOR_SLOT,
  blockTime: ANCHOR_T,
});
const MIXED_PAGE: SyntheticHistoryRecord[] = [
  rec(1005, S_C + 5, T_C + 5), // AFTER_CUTOFF
  rec(1000, S_C, T_C), // BETWEEN at the cutoff slot
  rec(950, ACQ_SLOT + 950, T_C - 200), // BETWEEN
  rec(920, ACQ_SLOT + 920, T_C - 400), // BETWEEN
  anchorRec(),
  rec(850, ACQ_SLOT + 850, T_C - 700), // OLDER_THAN_ANCHOR
];
const LEDGER_ANCHOR: CpmmAnchorClaim = {
  source: "LEDGER_RECORD",
  signature: ANCHOR_SIG,
  slot: ANCHOR_SLOT,
  blockTimeSec: ANCHOR_T,
  ledgerSequence: 7,
};

interface Script {
  cutoffSlot: number;
  cutoffTime: unknown;
  bootstrap: SyntheticHistoryRecord[];
  pages: SyntheticHistoryRecord[][];
  /** Replaces a response body by request method (for redaction cases). */
  override?: (method: string, id: number, body: string) => string | null;
}
const DEFAULT_SCRIPT: Script = {
  cutoffSlot: S_C,
  cutoffTime: T_C,
  bootstrap: [anchorRec(), rec(850, ACQ_SLOT + 850, T_C - 700)],
  pages: [MIXED_PAGE],
};

/** A strict scripted RPC for the fixture pool: unexpected bodies fail the test. */
function responder(script: Script) {
  let pageIndex = 0;
  return (body: string): string => {
    const req = JSON.parse(body) as { id: number; method: string };
    const id = req.id;
    const reply = (text: string) => script.override?.(req.method, id, text) ?? text;
    if (req.method === "getSlot") {
      if (body !== cpmmCutoffSlotBody(id)) throw new Error("UNEXPECTED_BODY");
      return reply(scalarResponse(id, script.cutoffSlot));
    }
    if (req.method === "getBlockTime") {
      if (body !== cpmmCutoffBlockTimeBody(script.cutoffSlot, id))
        throw new Error("UNEXPECTED_BODY");
      return reply(scalarResponse(id, script.cutoffTime));
    }
    if (body === cpmmBootstrapPageBody(POOL_ADDRESS, id))
      return reply(pageResponse(id, script.bootstrap));
    const before = pageIndex === 0 ? undefined : script.pages[pageIndex - 1]!.at(-1)!.signature;
    if (body !== cpmmHistoryPageBody(POOL_ADDRESS, id, script.cutoffSlot, before)) {
      throw new Error("UNEXPECTED_BODY");
    }
    const page = script.pages[pageIndex++];
    if (!page) throw new Error("UNSCRIPTED_PAGE");
    return reply(pageResponse(id, page));
  };
}

interface HarnessConfig {
  script?: Script;
  respond?: (body: string, signal: AbortSignal) => Response | Promise<Response>;
  foreign?: () => Response | Promise<Response>;
  observe?: (
    e: PaperRequestExchangeEvidence,
    forward: (e: PaperRequestExchangeEvidence) => void,
  ) => void;
  SessionClass?: typeof PaperRequestSession;
  pool?: unknown;
  binding?: { poolAddress: string; candidateMint: string };
  acquisitionContextSlot?: number;
  clock?: () => number;
}
const sessions: PaperRequestSession[] = [];

/** One real session and collector for the fixture pool (fake timers active). */
function harness(config: HarnessConfig = {}) {
  const respond = responder(config.script ?? DEFAULT_SCRIPT);
  const unexpected: string[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    if (url === FOREIGN_URL) return config.foreign?.() ?? new Response("{}");
    if (url !== RPC_URL) {
      unexpected.push("URL");
      throw new Error("UNEXPECTED_URL");
    }
    const body = String(init!.body);
    if (config.respond) return config.respond(body, init!.signal!);
    try {
      return new Response(respond(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (err) {
      unexpected.push((err as Error).message);
      throw err;
    }
  });
  const SessionClass = config.SessionClass ?? PaperRequestSession;
  const session = new SessionClass({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    clock: config.clock ?? Date.now,
    timers: { setTimeout, clearTimeout },
    limits: {
      lifetimeMs: SESSION_LIMITS.lifetimeMs,
      maxHttpAttempts: SESSION_LIMITS.maxHttpAttempts,
      requestTimeoutMs: SESSION_LIMITS.requestTimeoutMs,
      lanes: {
        SOLANA_RPC: SESSION_LIMITS.solanaRpc,
        RUGCHECK: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        DEXSCREENER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
      },
    },
    onExchangeComplete: (e) =>
      config.observe
        ? config.observe(e, collector.onExchangeComplete)
        : collector.onExchangeComplete(e),
  });
  sessions.push(session);
  session.open();
  const collector = new CpmmWitnessedHistoryCollector({
    session,
    rpcUrl: RPC_URL,
    binding: config.binding ?? BINDING,
    pool: (config.pool ?? POOL) as typeof POOL,
    acquisitionContextSlot: config.acquisitionContextSlot ?? ACQ_SLOT,
    timers: { setTimeout, clearTimeout },
  });
  const settle = async <T>(p: Promise<T>, ms = 120_000): Promise<T> => {
    await vi.advanceTimersByTimeAsync(ms);
    return p;
  };
  const foreign = (purpose = "OTHER_OWNER_SLOW") =>
    session.dispatch({
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose,
      requestedIdentity: POOL_ADDRESS,
      method: "GET",
      url: FOREIGN_URL,
    });
  return { session, collector, settle, foreign, unexpected };
}

let ACQ_DIR = "";
let OTHER_ACQ_DIR = "";
let FAILED_ACQ_DIR = "";
beforeAll(async () => {
  ACQ_DIR = await sealAcquisition("success", "acquisition");
  OTHER_ACQ_DIR = await sealAcquisition("success", "acquisition-other");
  FAILED_ACQ_DIR = await sealAcquisition("failed", "acquisition-failed");
});
beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop("TEST_CLEANUP");
  vi.useRealTimers();
});

const sealInput = (
  operation: "BOOTSTRAP" | "ENUMERATION",
  result: CpmmHistoryOperationResult,
  extra: Partial<SealCpmmHistoryInput> = {},
): SealCpmmHistoryInput => ({
  projectRoot: freshRoot(),
  bundleId: operation === "BOOTSTRAP" ? "bootstrap-1" : "enumeration-1",
  operation,
  result,
  acquisitionDir: ACQ_DIR,
  sessionLimits: SESSION_LIMITS,
  componentVersions: VERSIONS,
  stopReasonAfterDecision: null,
  credentials: CREDENTIALS,
  ...extra,
});
function seal(input: SealCpmmHistoryInput): string {
  const r = sealCpmmHistoryEvidence(input);
  if (!r.ok) throw new Error(`seal failed: ${r.status} ${r.code}`);
  return r.outDir;
}

/** A genuine bootstrap, then a genuine enumeration anchored on it, both sealed. */
async function bootstrapAndEnumerate(config: HarnessConfig = {}) {
  const h = harness(config);
  const b = await h.settle(h.collector.bootstrap());
  const bootstrapDir = seal(sealInput("BOOTSTRAP", b));
  const anchor = b.bootstrap!.anchor!;
  const e = await h.settle(h.collector.enumerate({ anchor }));
  const input = sealInput("ENUMERATION", e, { bootstrap: { dir: bootstrapDir, result: b } });
  return { h, b, e, bootstrapDir, input, enumerationDir: seal(input) };
}
const verifyEnumeration = (dir: string, extra: Record<string, unknown> = {}) =>
  verifyCpmmHistoryEvidence(dir, { acquisitionDir: ACQ_DIR, ...extra });

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)).split(path.sep).join("/"))
    .sort();
const copyOf = (dir: string): string => {
  const d = path.join(TMP, `copy-${++dirCounter}`);
  cpSync(dir, d, { recursive: true });
  return d;
};
const readDoc = (dir: string, rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path.join(dir, ...rel.split("/")), "utf8")) as Record<string, unknown>;
const renderDoc = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/**
 * A consistent rewrite: the edited file, the report's digest list and the manifest all agree, so
 * integrity holds and only the semantic checks can catch the edit.
 */
function rewrite(
  dir: string,
  edits: Record<string, (doc: Record<string, unknown>) => void>,
  remove: string[] = [],
) {
  for (const [rel, edit] of Object.entries(edits)) {
    const file = path.join(dir, ...rel.split("/"));
    const doc = existsSync(file) ? readDoc(dir, rel) : {};
    edit(doc);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, renderDoc(doc));
  }
  for (const rel of remove) unlinkSync(path.join(dir, ...rel.split("/")));
  const entryOf = (rel: string) => {
    const b = readFileSync(path.join(dir, ...rel.split("/")));
    return { path: rel, bytes: b.length, sha256: sha(b) };
  };
  const others = listFiles(dir).filter((p) => p !== F.manifest && p !== F.report);
  const report = readDoc(dir, F.report);
  report.files = others.map(entryOf);
  writeFileSync(path.join(dir, F.report), renderDoc(report));
  const manifest = readDoc(dir, F.manifest);
  manifest.files = [...others, F.report].sort().map(entryOf);
  writeFileSync(path.join(dir, F.manifest), renderDoc(manifest));
}

const expectFlagsFalse = (v: CpmmHistoryEvidenceVerification) => {
  expect(v.flags).toEqual(CPMM_HISTORY_EVIDENCE_FALSE_FLAGS);
  expect(Object.values(v.flags).every((x) => x === false)).toBe(true);
};
const verifications: CpmmHistoryEvidenceVerification[] = [];
const track = (v: CpmmHistoryEvidenceVerification) => {
  verifications.push(v);
  expectFlagsFalse(v);
  return v;
};
const sealedDirs: string[] = [];

// ---------------------------------------------------------------------------------------------
// E01: happy bootstrap and enumeration
// ---------------------------------------------------------------------------------------------

describe("stage A: CPMM history bundle sealer and offline verifier", () => {
  it("E01: a genuine bootstrap and enumeration seal and verify with every result positive", async () => {
    const writes: string[] = [];
    const flags: string[] = [];
    const h = harness();
    const b = await h.settle(h.collector.bootstrap());
    expect(b.outcome).toBe("BOOTSTRAP_ANCHOR");
    const bootstrapSealed = sealCpmmHistoryEvidence(
      sealInput("BOOTSTRAP", b, {
        writeEvidenceFile: (p, c, o) => {
          writes.push(path.basename(p));
          flags.push(o.flag);
          writeFileSync(p, c, o);
        },
      }),
    );
    if (!bootstrapSealed.ok) throw new Error(bootstrapSealed.code);
    const bootstrapDir = bootstrapSealed.outDir;
    sealedDirs.push(bootstrapDir);
    expect(
      path.relative(
        path.dirname(path.dirname(path.dirname(path.dirname(bootstrapDir)))),
        bootstrapDir,
      ),
    ).toBe(path.join("data", "research", "cpmm-history", "bootstrap-1"));
    expect(writes).toEqual([
      F.plan,
      F.operation,
      F.requests,
      F.sessionLedger,
      `${String(b.exchanges[0]!.entry.seq).padStart(6, "0")}.json`,
      F.report,
      F.manifest,
    ]);
    expect(new Set(flags)).toEqual(new Set(["wx"]));
    expect(listFiles(bootstrapDir)).toEqual(
      [
        F.manifest,
        F.operation,
        F.plan,
        F.report,
        F.requests,
        F.sessionLedger,
        "exchanges/000001.json",
      ].sort(),
    );
    expect(bootstrapSealed.manifestSha256).toBe(
      sha(readFileSync(path.join(bootstrapDir, F.manifest))),
    );
    expect(bootstrapSealed.payloads).toEqual({ stored: 2, redacted: 0, withheld: 0, omitted: 0 });

    const bv = track(verifyCpmmHistoryEvidence(bootstrapDir, { acquisitionDir: ACQ_DIR }));
    expect(bv).toMatchObject({
      manifestSha256: bootstrapSealed.manifestSha256,
      operation: "BOOTSTRAP",
      integrity: { ok: true, problems: [] },
      dependencies: {
        acquisition: {
          status: "BOUND",
          findings: [],
          derived: { binding: BINDING, contextSlot: ACQ_SLOT },
          inputConsistency: { binding: "MATCHES", acquisitionContextSlot: "NOT_APPLICABLE" },
        },
        bootstrap: { status: "NOT_APPLICABLE" },
      },
      reanalysis: { status: "REPRODUCED", findings: [], replayedStep: "FINAL BOOTSTRAP_ANCHOR" },
      usability: { usable: false, reasons: ["NOT_AN_ENUMERATION"] },
      bootstrapAnchor: { status: "ESTABLISHED", reasons: [], claim: b.bootstrap!.anchor },
      windows: null,
    });
    // The bootstrap's plan binds the acquisition target and digest and records no consumed slot.
    const bootstrapPlan = readDoc(bootstrapDir, F.plan);
    expect(bootstrapPlan.inputs).toEqual(JSON.parse(JSON.stringify(b.inputs)));
    expect(get(bootstrapPlan, "inputs", "acquisitionContextSlot")).toBeNull();
    expect(bootstrapPlan.acquisitionDerived).toEqual({ binding: BINDING, contextSlot: ACQ_SLOT });
    expect(get(bootstrapPlan, "dependencies", "acquisitionManifestSha256")).toBe(
      sha(readFileSync(path.join(ACQ_DIR, "evidence-manifest.json"))),
    );

    const anchor = b.bootstrap!.anchor!;
    const e = await h.settle(h.collector.enumerate({ anchor }));
    expect(e).toMatchObject({ outcome: "ANCHOR_WITNESSED", usable: true, failures: [] });
    const enumerationDir = seal(
      sealInput("ENUMERATION", e, { bootstrap: { dir: bootstrapDir, result: b } }),
    );
    sealedDirs.push(enumerationDir);
    expect(listFiles(enumerationDir)).toEqual(
      [
        F.manifest,
        F.operation,
        F.plan,
        F.report,
        F.requests,
        F.sessionLedger,
        "exchanges/000002.json",
        "exchanges/000003.json",
        "exchanges/000004.json",
      ].sort(),
    );
    const ev = track(verifyEnumeration(enumerationDir, { bootstrapDir }));
    expect(ev).toMatchObject({
      operation: "ENUMERATION",
      integrity: { ok: true, problems: [] },
      dependencies: {
        acquisition: {
          status: "BOUND",
          inputConsistency: { binding: "MATCHES", acquisitionContextSlot: "MATCHES" },
        },
        bootstrap: {
          status: "BOUND",
          findings: [],
          manifestSha256: bootstrapSealed.manifestSha256,
        },
      },
      reanalysis: { status: "REPRODUCED", findings: [], replayedStep: "FINAL ANCHOR_WITNESSED" },
      usability: { usable: true, reasons: [] },
      bootstrapAnchor: { status: "NOT_APPLICABLE" },
      sealedClaims: {
        outcome: "ANCHOR_WITNESSED",
        failures: [],
        usable: true,
        sessionOpenAtDecision: true,
        stopReasonAfterDecision: null,
        reportReanalysis: { status: "NOT_EVALUATED_AT_SEALING" },
      },
    });
    // The bundle records the collector's frozen metadata exactly as returned.
    const plan = readDoc(enumerationDir, F.plan);
    expect(plan.inputs).toEqual(JSON.parse(JSON.stringify(e.inputs)));
    expect(get(plan, "dependencies", "bootstrapManifestSha256")).toBe(
      bootstrapSealed.manifestSha256,
    );
    expect(readDoc(enumerationDir, F.requests).requests).toEqual(
      JSON.parse(JSON.stringify(e.requests)),
    );
    const ledger = readDoc(enumerationDir, F.sessionLedger);
    expect(ledger).toMatchObject({
      startLength: e.ledger!.startLength,
      endLength: e.ledger!.endLength,
      owned: JSON.parse(JSON.stringify(e.ledger!.entries)),
      unrelated: [],
      bootstrapEntry: JSON.parse(JSON.stringify(b.ledger!.entries[0])),
    });
    expect(readDoc(enumerationDir, F.operation)).toMatchObject({
      evidence: JSON.parse(JSON.stringify(e.evidence)),
      sessionOpenAtDecision: true,
      callerObservations: { stopReasonAfterDecision: null },
    });

    // A LEDGER_RECORD anchor needs no bootstrap dependency (a supplied assertion in stage A).
    const l = harness();
    const le = await l.settle(l.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    const ledgerDir = seal(sealInput("ENUMERATION", le));
    sealedDirs.push(ledgerDir);
    expect(track(verifyEnumeration(ledgerDir))).toMatchObject({
      dependencies: { bootstrap: { status: "NOT_APPLICABLE" } },
      reanalysis: { status: "REPRODUCED" },
      usability: { usable: true },
    });
  });

  // -------------------------------------------------------------------------------------------
  // E02: exclusive writes
  // -------------------------------------------------------------------------------------------

  it("E02: an existing directory refuses; a write failure leaves no manifest, lists the files written and is not retried", async () => {
    const h = harness();
    const b = await h.settle(h.collector.bootstrap());
    const input = sealInput("BOOTSTRAP", b);
    const first = sealCpmmHistoryEvidence(input);
    if (!first.ok) throw new Error(first.code);
    const before = listFiles(first.outDir).map((p) => [
      p,
      sha(readFileSync(path.join(first.outDir, p))),
    ]);
    expect(sealCpmmHistoryEvidence(input)).toEqual({
      ok: false,
      status: "OUTPUT_DIRECTORY_UNAVAILABLE",
      code: "OUTPUT_DIRECTORY_EXISTS",
      outDir: first.outDir,
      failedFile: null,
      filesWritten: [],
      directoriesCreated: [],
    });
    expect(
      listFiles(first.outDir).map((p) => [p, sha(readFileSync(path.join(first.outDir, p)))]),
    ).toEqual(before);

    for (const failAt of [1, 3, 5, 6, 7]) {
      const calls: string[] = [];
      const failing = sealCpmmHistoryEvidence({
        ...input,
        projectRoot: freshRoot(),
        writeEvidenceFile: (p, c, o) => {
          calls.push(path.relative(path.dirname(p), p));
          if (calls.length === failAt)
            throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          writeFileSync(p, c, o);
        },
      });
      const order = [
        F.plan,
        F.operation,
        F.requests,
        F.sessionLedger,
        "000001.json",
        F.report,
        F.manifest,
      ];
      expect(failing, String(failAt)).toMatchObject({
        ok: false,
        status: "ARTIFACT_WRITE_FAILED",
        code: "ARTIFACT_WRITE_FAILED:ENOSPC",
      });
      if (failing.ok) continue;
      expect(calls).toEqual(order.slice(0, failAt));
      expect(failing.filesWritten.map((p) => path.posix.basename(p))).toEqual(
        order.slice(0, failAt - 1),
      );
      expect(failing.filesWritten).not.toContain(F.manifest);
      expect(existsSync(path.join(failing.outDir!, F.manifest))).toBe(false);
      expect(
        track(verifyCpmmHistoryEvidence(failing.outDir!, { acquisitionDir: ACQ_DIR })).integrity,
      ).toEqual({
        ok: false,
        problems: ["MANIFEST_MISSING"],
      });
    }

    // Every refusal happens before any directory exists.
    const root = freshRoot();
    const refusedSeal = sealCpmmHistoryEvidence({
      ...input,
      projectRoot: root,
      acquisitionDir: FAILED_ACQ_DIR,
    });
    expect(refusedSeal).toMatchObject({ ok: false, status: "SEAL_REFUSED" });
    expect((refusedSeal as { code: string }).code).toMatch(/^ACQUISITION_BINDING:/);
    expect(readdirSync(root)).toEqual([]);
  });

  // -------------------------------------------------------------------------------------------
  // E03: tampering
  // -------------------------------------------------------------------------------------------

  it("E03: tampering: integrity catches byte changes; consistent rewrites are caught by reanalysis or block usability", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    const opts = { bootstrapDir };
    const verify = (d: string) => track(verifyEnumeration(d, opts));
    const problemsOf = (d: string) => verify(d).integrity.problems;
    expect(verify(enumerationDir).usability.usable).toBe(true);

    // A changed byte in any listed file.
    for (const rel of listFiles(enumerationDir).filter((p) => p !== F.manifest)) {
      const c = copyOf(enumerationDir);
      const file = path.join(c, ...rel.split("/"));
      const bytes = readFileSync(file);
      bytes[bytes.length - 2] = bytes[bytes.length - 2]! ^ 0x01;
      writeFileSync(file, bytes);
      const v = verify(c);
      expect(v.integrity.problems, rel).toEqual([`HASH_MISMATCH:${rel}`]);
      expect(v).toMatchObject({
        dependencies: null,
        reanalysis: { status: "NOT_EVALUATED" },
        usability: { usable: false, reasons: ["INTEGRITY_FAILED"] },
      });
    }
    // A changed manifest digest, an unlisted file, a missing file, a junction and a hard link.
    const md = copyOf(enumerationDir);
    const man = readDoc(md, F.manifest);
    const firstListed = (man.files as { path: string; sha256: string }[])[0]!;
    firstListed.sha256 = "0".repeat(64);
    writeFileSync(path.join(md, F.manifest), renderDoc(man));
    expect(problemsOf(md)).toEqual([`HASH_MISMATCH:${firstListed.path}`]);
    const u = copyOf(enumerationDir);
    writeFileSync(path.join(u, "extra.json"), "{}");
    expect(problemsOf(u)).toEqual(["UNLISTED_FILE:extra.json"]);
    const m = copyOf(enumerationDir);
    unlinkSync(path.join(m, F.requests));
    expect(problemsOf(m)).toEqual([`MISSING_FILE:${F.requests}`]);
    const outside = path.join(TMP, `outside-${++dirCounter}`);
    mkdirSync(outside);
    const j = copyOf(enumerationDir);
    symlinkSync(outside, path.join(j, "linked"), "junction");
    expect(problemsOf(j)).toEqual(["LINK_REJECTED:linked"]);
    const hl = copyOf(enumerationDir);
    linkSync(path.join(hl, F.plan), path.join(outside, "plan-hardlink.json"));
    expect(problemsOf(hl)).toEqual([`LINK_REJECTED:${F.plan}`]);
    // A reformatted bootstrap manifest is different bytes: the dependency digest no longer binds.
    const bc = copyOf(bootstrapDir);
    writeFileSync(path.join(bc, F.manifest), `${JSON.stringify(readDoc(bc, F.manifest))}\n`);
    expect(
      track(verifyEnumeration(enumerationDir, { bootstrapDir: bc })).dependencies!.bootstrap,
    ).toMatchObject({
      status: "DIGEST_MISMATCH",
      findings: ["BOOTSTRAP_MANIFEST_DIGEST"],
    });

    // Recorded counts and the payload summary are recomputed from the files.
    const counts = copyOf(enumerationDir);
    rewrite(counts, {
      [F.sessionLedger]: (d) =>
        void ((d.countsByLaneOwnerPurpose as Record<string, number>)["SOLANA_RPC|FLOW|X"] = 1),
    });
    expect(problemsOf(counts)).toEqual(["LEDGER_COUNTS_INCONSISTENT"]);
    const summary = copyOf(enumerationDir);
    rewrite(summary, {
      [F.report]: (d) => void ((d.payloads as { redacted: number }).redacted = 1),
    });
    expect(problemsOf(summary)).toEqual(["REPORT_PAYLOADS_INCONSISTENT"]);

    // Consistent rewrites: integrity holds, the semantic results catch them.
    const rewritten = (edits: Parameters<typeof rewrite>[1], remove: string[] = []) => {
      const c = copyOf(enumerationDir);
      rewrite(c, edits, remove);
      const v = verify(c);
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      return v;
    };
    // A reordered exchange (seq and file name kept, content swapped).
    const x3 = readDoc(enumerationDir, "exchanges/000003.json");
    const x4 = readDoc(enumerationDir, "exchanges/000004.json");
    const swapped = rewritten({
      "exchanges/000003.json": (d) =>
        Object.assign(d, { ...x4, seq: 3, entry: { ...(x4.entry as object), seq: 3 } }),
      "exchanges/000004.json": (d) =>
        Object.assign(d, { ...x3, seq: 4, entry: { ...(x3.entry as object), seq: 4 } }),
    });
    expect(swapped.reanalysis.status).toBe("MISMATCH");
    expect(swapped.reanalysis.findings).toEqual(
      expect.arrayContaining(["MISMATCH:LEDGER_FIELDS:3", "MISMATCH:LEDGER_FIELDS:4"]),
    );
    expect(swapped.usability.usable).toBe(false);
    // A renumbered seq in the request records.
    const renumbered = rewritten({
      [F.requests]: (d) => {
        (d.requests as { dispatchedSeq: number }[])[1]!.dispatchedSeq = 9;
      },
    });
    expect(renumbered.reanalysis.status).toBe("MISMATCH");
    expect(renumbered.reanalysis.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:LEDGER_OWNED_UNREQUESTED:3",
        "MISMATCH:EXCHANGE_3:NO_CLAIMED_REQUEST",
      ]),
    );
    // An edited LEDGER_FIELDS value.
    const ledgerEdit = rewritten({
      [F.sessionLedger]: (d) => {
        (d.owned as { completedAtMs: number }[])[1]!.completedAtMs += 1;
      },
    });
    expect(ledgerEdit.reanalysis).toMatchObject({ status: "MISMATCH" });
    expect(ledgerEdit.reanalysis.findings).toContain("MISMATCH:LEDGER_FIELDS:3");
    // Edited recorded claims: outcome, usable, and a consistent recorded failure.
    const outcome = rewritten({ [F.operation]: (d) => void (d.outcome = "ANCHOR_NOT_FOUND") });
    expect(outcome.reanalysis.findings).toEqual(["MISMATCH:RECORDED_OUTCOME"]);
    expect(outcome.usability.usable).toBe(false);
    const usable = rewritten({ [F.operation]: (d) => void (d.usable = false) });
    expect(usable.reanalysis.findings).toEqual(["MISMATCH:RECORDED_USABLE"]);
    const failed = rewritten({
      [F.operation]: (d) =>
        Object.assign(d, {
          outcome: "DEADLINE_EXPIRED",
          failures: ["DEADLINE_EXPIRED"],
          usable: false,
        }),
    });
    expect(failed.reanalysis).toMatchObject({ status: "REPRODUCED", findings: [] });
    expect(failed.usability).toEqual({ usable: false, reasons: ["RECORDED_FAILURES"] });
    // An edited recorded analysis field.
    const analysis = rewritten({
      [F.operation]: (d) => {
        (d.evidence as { records: { class: string }[] }).records[0]!.class = "BETWEEN";
      },
    });
    expect(analysis.reanalysis.findings).toEqual(["MISMATCH:ANALYSIS_FIELD:records"]);
    // Edited inputs and acquisition-derived facts: the dependency no longer binds.
    const slot = rewritten({
      [F.plan]: (d) =>
        void ((d.inputs as { acquisitionContextSlot: number }).acquisitionContextSlot += 1),
    });
    expect(slot.dependencies!.acquisition).toMatchObject({
      status: "BINDING_MISMATCH",
      findings: ["INPUT_ACQUISITION_SLOT_MISMATCH"],
      inputConsistency: { binding: "MATCHES", acquisitionContextSlot: "MISMATCH" },
    });
    expect(slot.usability.usable).toBe(false);
    const derived = rewritten({
      [F.plan]: (d) => void ((d.acquisitionDerived as { contextSlot: number }).contextSlot += 1),
    });
    expect(derived.dependencies!.acquisition).toMatchObject({
      status: "BINDING_MISMATCH",
      findings: ["ACQUISITION_DERIVED_FACTS"],
    });
  });

  // -------------------------------------------------------------------------------------------
  // E04: dependencies
  // -------------------------------------------------------------------------------------------

  it("E04: missing or wrong dependencies at verification and at sealing", async () => {
    const { enumerationDir, bootstrapDir, b, e, input } = await bootstrapAndEnumerate();
    const dep = (options: Record<string, unknown>) =>
      track(verifyCpmmHistoryEvidence(enumerationDir, options));
    const noAcq = dep({ bootstrapDir });
    expect(noAcq.dependencies!.acquisition).toMatchObject({
      status: "MISSING_DEPENDENCY",
      findings: ["ACQUISITION_DIRECTORY_NOT_SUPPLIED"],
      derived: null,
    });
    expect(noAcq.usability.reasons).toContain("ACQUISITION_MISSING_DEPENDENCY");
    // The bootstrap is then verified without an acquisition either: not established.
    expect(noAcq.dependencies!.bootstrap.status).toBe("DEPENDENCY_INVALID");
    expect(
      dep({ bootstrapDir, acquisitionDir: OTHER_ACQ_DIR }).dependencies!.acquisition,
    ).toMatchObject({
      status: "DIGEST_MISMATCH",
      findings: ["ACQUISITION_MANIFEST_DIGEST"],
    });
    expect(
      dep({ bootstrapDir, acquisitionDir: FAILED_ACQ_DIR }).dependencies!.acquisition.status,
    ).toBe("DIGEST_MISMATCH");
    // The same manifest bytes over a tampered acquisition: the dependency's own verifier fails.
    const brokenAcq = copyOf(ACQ_DIR);
    const acqFile = readdirSync(brokenAcq).find((n) => n !== "evidence-manifest.json")!;
    const acqBytes = readFileSync(path.join(brokenAcq, acqFile));
    acqBytes[acqBytes.length - 2] = acqBytes[acqBytes.length - 2]! ^ 0x01;
    writeFileSync(path.join(brokenAcq, acqFile), acqBytes);
    const broken = dep({ bootstrapDir, acquisitionDir: brokenAcq });
    expect(broken.dependencies!.acquisition.status).toBe("DEPENDENCY_INVALID");
    expect(broken.dependencies!.acquisition.findings[0]).toMatch(/^ACQUISITION_INTEGRITY:/);
    expect(broken.usability.usable).toBe(false);
    // No bootstrap directory; a different bootstrap bundle; the enumeration itself as bootstrap.
    expect(dep({ acquisitionDir: ACQ_DIR }).dependencies!.bootstrap).toMatchObject({
      status: "MISSING_DEPENDENCY",
      findings: ["BOOTSTRAP_DIRECTORY_NOT_SUPPLIED"],
    });
    const other = harness();
    const ob = await other.settle(other.collector.bootstrap());
    const otherBootstrap = seal(sealInput("BOOTSTRAP", ob, { bundleId: "bootstrap-2" }));
    expect(
      dep({ acquisitionDir: ACQ_DIR, bootstrapDir: otherBootstrap }).dependencies!.bootstrap.status,
    ).toBe("DIGEST_MISMATCH");
    expect(
      dep({ acquisitionDir: ACQ_DIR, bootstrapDir: enumerationDir }).dependencies!.bootstrap.status,
    ).toBe("DIGEST_MISMATCH");
    // The same bootstrap manifest over a tampered bootstrap file: its own verifier fails.
    const brokenBoot = copyOf(bootstrapDir);
    const opFile = path.join(brokenBoot, F.operation);
    const opBytes = readFileSync(opFile);
    opBytes[opBytes.length - 2] = opBytes[opBytes.length - 2]! ^ 0x01;
    writeFileSync(opFile, opBytes);
    expect(
      dep({ acquisitionDir: ACQ_DIR, bootstrapDir: brokenBoot }).dependencies!.bootstrap,
    ).toMatchObject({
      status: "DEPENDENCY_INVALID",
      findings: ["BOOTSTRAP_INTEGRITY"],
    });

    // Sealing: the dependency is required exactly when the consumed claim is a bootstrap's.
    const { bootstrap: _omit, ...noBootstrap } = input;
    void _omit;
    expect(sealCpmmHistoryEvidence({ ...noBootstrap, projectRoot: freshRoot() })).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "BOOTSTRAP_DEPENDENCY_REQUIRED",
    });
    const l = harness();
    const le = await l.settle(l.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(
      sealCpmmHistoryEvidence(
        sealInput("ENUMERATION", le, { bootstrap: { dir: bootstrapDir, result: b } }),
      ),
    ).toMatchObject({ status: "SEAL_INPUT_INVALID", code: "BOOTSTRAP_DEPENDENCY_NOT_APPLICABLE" });
    // A bootstrap bound to a different acquisition than the enumeration.
    const otherAcqBootstrap = seal(
      sealInput("BOOTSTRAP", b, { acquisitionDir: OTHER_ACQ_DIR, bundleId: "b-other" }),
    );
    expect(
      sealCpmmHistoryEvidence({
        ...input,
        projectRoot: freshRoot(),
        bootstrap: { dir: otherAcqBootstrap, result: b },
      }),
    ).toMatchObject({ status: "SEAL_REFUSED", code: "BOOTSTRAP_BINDING:ACQUISITION" });
    // A bootstrap result that is not the one the bundle holds (its entry differs).
    expect(
      sealCpmmHistoryEvidence({
        ...input,
        projectRoot: freshRoot(),
        bootstrap: { dir: otherBootstrap, result: b },
      }),
    ).toMatchObject({ status: "SEAL_REFUSED" });
    // The acquisition target must equal the collector's recorded binding; enumeration slots too.
    expect(e.inputs!.acquisitionContextSlot).toBe(ACQ_SLOT);

    // A claim with a different bootstrap seq or slot: the collector refuses to enumerate.
    const wrongSeq = harness();
    const wb = await wrongSeq.settle(wrongSeq.collector.bootstrap());
    const wbDir = seal(sealInput("BOOTSTRAP", wb, { bundleId: "bootstrap-w" }));
    const badSeq = await wrongSeq.settle(
      wrongSeq.collector.enumerate({
        anchor: { ...wb.bootstrap!.anchor!, bootstrapSeq: 99 } as CpmmAnchorClaim,
      }),
    );
    expect(badSeq.failures).toEqual(["ANCHOR_SOURCE_NOT_SETTLED"]);
    expect(
      sealCpmmHistoryEvidence(
        sealInput("ENUMERATION", badSeq, { bootstrap: { dir: wbDir, result: wb } }),
      ),
    ).toMatchObject({
      status: "SEAL_REFUSED",
      code: "BOOTSTRAP_BINDING:ENTRY_NOT_IN_BOOTSTRAP_RESULT",
    });
    const wrongSlot = harness();
    const sb = await wrongSlot.settle(wrongSlot.collector.bootstrap());
    const sbDir = seal(sealInput("BOOTSTRAP", sb, { bundleId: "bootstrap-s" }));
    const badSlot = await wrongSlot.settle(
      wrongSlot.collector.enumerate({
        anchor: { ...sb.bootstrap!.anchor!, slot: ANCHOR_SLOT - 1 } as CpmmAnchorClaim,
      }),
    );
    const badSlotDir = seal(
      sealInput("ENUMERATION", badSlot, { bootstrap: { dir: sbDir, result: sb } }),
    );
    const bs = track(verifyEnumeration(badSlotDir, { bootstrapDir: sbDir }));
    expect(bs.dependencies!.bootstrap).toMatchObject({
      status: "BINDING_MISMATCH",
      findings: ["BOOTSTRAP_CLAIM:slot"],
    });
    expect(bs.reanalysis.status).toBe("NO_RECORDED_ANALYSIS");
    expect(bs.usability.usable).toBe(false);

    // The bootstrap's ledger entry and the one-way order are checked against the bootstrap bundle.
    const verifyRewritten = (edits: Parameters<typeof rewrite>[1]) => {
      const c = copyOf(enumerationDir);
      rewrite(c, edits);
      return track(verifyEnumeration(c, { bootstrapDir }));
    };
    expect(
      verifyRewritten({
        [F.sessionLedger]: (d) =>
          void ((d.bootstrapEntry as { completedAtMs: number }).completedAtMs += 1),
      }).dependencies!.bootstrap,
    ).toMatchObject({ status: "BINDING_MISMATCH", findings: ["BOOTSTRAP_LEDGER_ENTRY"] });
    const reordered = verifyRewritten({
      [F.requests]: (d) => void ((d.requests as { jsonRpcId: number }[])[0]!.jsonRpcId = 1),
    });
    expect(reordered.dependencies!.bootstrap).toMatchObject({
      status: "BINDING_MISMATCH",
      findings: ["BOOTSTRAP_ORDER:JSON_RPC_ID"],
    });
    expect(reordered.usability.usable).toBe(false);
  });

  it("E04b: unavailable or invalid collector inputs stay null; acquisition-derived facts stay apart", async () => {
    // A binding refused at construction: nothing sent, the input is null, the target still binds.
    const refusedPool = harness({ pool: { ...POOL, candidateMint: FIXTURE_CPMM_TOKEN_0_VAULT } });
    const rp = await refusedPool.settle(refusedPool.collector.bootstrap());
    expect(rp).toMatchObject({ failures: ["POOL_BINDING_REFUSED"], inputs: { binding: null } });
    const rpDir = seal(sealInput("BOOTSTRAP", rp, { bundleId: "binding-refused" }));
    expect(readDoc(rpDir, F.plan)).toMatchObject({
      inputs: { binding: null, acquisitionContextSlot: null },
      acquisitionDerived: { binding: BINDING, contextSlot: ACQ_SLOT },
    });
    const rpv = track(verifyCpmmHistoryEvidence(rpDir, { acquisitionDir: ACQ_DIR }));
    expect(rpv).toMatchObject({
      dependencies: {
        acquisition: {
          status: "BOUND",
          inputConsistency: {
            binding: "INPUT_UNAVAILABLE",
            acquisitionContextSlot: "NOT_APPLICABLE",
          },
        },
      },
      reanalysis: { status: "NO_RECORDED_ANALYSIS", replayedStep: null },
      bootstrapAnchor: { status: "NOT_ESTABLISHED" },
    });
    expect(rpv.bootstrapAnchor.reasons).toContain("INPUT_BINDING_INPUT_UNAVAILABLE");

    // An invalid acquisition slot: recorded as null, never replaced by the acquisition's slot; the
    // analyzer's own refusal is reproduced.
    const badSlot = harness({ acquisitionContextSlot: -1 });
    const bsr = await badSlot.settle(badSlot.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(bsr).toMatchObject({
      inputs: { acquisitionContextSlot: null },
      evidence: { outcome: "ANCHOR_INVALID", detail: "ACQUISITION_CONTEXT_SLOT_INVALID" },
    });
    const bsv = track(
      verifyEnumeration(seal(sealInput("ENUMERATION", bsr, { bundleId: "slot-invalid" }))),
    );
    expect(bsv).toMatchObject({
      dependencies: {
        acquisition: {
          status: "BOUND",
          inputConsistency: { binding: "MATCHES", acquisitionContextSlot: "INPUT_UNAVAILABLE" },
        },
      },
      reanalysis: { status: "REPRODUCED", replayedStep: "FINAL ANCHOR_INVALID" },
      usability: { usable: false },
    });
    expect(bsv.usability.reasons).toContain("INPUT_ACQUISITION_SLOT_INPUT_UNAVAILABLE");

    // An invalid claim: INVALID with no recorded copy in the inputs; the analyzer's refusal of the
    // claim it actually received is reproduced.
    const badClaim = harness();
    const bcr = await badClaim.settle(
      badClaim.collector.enumerate({ anchor: { ...LEDGER_ANCHOR, slot: -5 } as CpmmAnchorClaim }),
    );
    expect(bcr.inputs).toMatchObject({ anchor: null, anchorStatus: "INVALID" });
    const bcv = track(
      verifyEnumeration(seal(sealInput("ENUMERATION", bcr, { bundleId: "claim-invalid" }))),
    );
    expect(bcv.reanalysis).toMatchObject({
      status: "REPRODUCED",
      replayedStep: "FINAL ANCHOR_INVALID",
    });
    expect(bcv.usability.usable).toBe(false);

    // A recorded input that contradicts the acquisition-derived fact refuses the seal.
    const otherSlot = harness({ acquisitionContextSlot: ACQ_SLOT - 1 });
    const osr = await otherSlot.settle(otherSlot.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(osr.inputs!.acquisitionContextSlot).toBe(ACQ_SLOT - 1);
    expect(sealCpmmHistoryEvidence(sealInput("ENUMERATION", osr))).toMatchObject({
      status: "SEAL_REFUSED",
      code: "ACQUISITION_BINDING:INPUT_ACQUISITION_SLOT_MISMATCH",
    });
    const otherBinding = { poolAddress: FIXTURE_CPMM_TOKEN_1_VAULT, candidateMint: CANDIDATE };
    const ob = harness({
      binding: otherBinding,
      pool: { ...POOL, poolAddress: otherBinding.poolAddress },
    });
    const obr = await ob.settle(ob.collector.bootstrap());
    expect(obr.inputs!.binding).toEqual(otherBinding);
    expect(sealCpmmHistoryEvidence(sealInput("BOOTSTRAP", obr))).toMatchObject({
      status: "SEAL_REFUSED",
      code: "ACQUISITION_BINDING:INPUT_BINDING_MISMATCH",
    });
  });

  it("E02b: sealing consumes only a frozen collector result of the stated operation that agrees with its snapshot", async () => {
    const h = harness();
    const b = await h.settle(h.collector.bootstrap());
    const root = freshRoot();
    const attempt = (extra: Partial<SealCpmmHistoryInput>) =>
      sealCpmmHistoryEvidence(sealInput("BOOTSTRAP", b, { projectRoot: root, ...extra }));
    expect(attempt({ operation: "ENUMERATION" })).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "RESULT_OPERATION_MISMATCH",
    });
    const unfrozen = JSON.parse(
      JSON.stringify({ ...b, exchanges: [] }),
    ) as CpmmHistoryOperationResult;
    expect(attempt({ result: unfrozen })).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "RESULT_NOT_FROZEN",
    });
    expect(attempt({ bundleId: ".." })).toMatchObject({ code: "BUNDLE_ID_INVALID" });
    expect(attempt({ acquisitionDir: "relative" })).toMatchObject({
      code: "ACQUISITION_DIRECTORY_INVALID",
    });
    expect(attempt({ stopReasonAfterDecision: "not a code" })).toMatchObject({
      code: "STOP_REASON_INVALID",
    });
    expect(readdirSync(root)).toEqual([]);

    // A genuine result whose claimed exchange contradicts its own ledger snapshot is refused
    // (the collector recorded LEDGER_EVIDENCE_MISMATCH); sealing never repairs it.
    const forged = harness({
      observe: (e, forward) => forward({ ...e, entry: { ...e.entry, httpStatus: 201 } }),
    });
    const fr = await forged.settle(forged.collector.bootstrap());
    expect(fr.failures).toContain("LEDGER_EVIDENCE_MISMATCH");
    expect(
      sealCpmmHistoryEvidence(sealInput("BOOTSTRAP", fr, { projectRoot: root })),
    ).toMatchObject({
      status: "SEAL_REFUSED",
      code: "LEDGER_EXCHANGE_MISMATCH:1",
    });
    expect(readdirSync(root)).toEqual([]);
  });

  // -------------------------------------------------------------------------------------------
  // E05: interrupted operations
  // -------------------------------------------------------------------------------------------

  it("E05: interrupted operations seal their retained evidence; no recorded analysis is never REPRODUCED", async () => {
    const verifyLedgerAnchored = (dir: string) => track(verifyEnumeration(dir));
    const requestsOf = (dir: string) =>
      (readDoc(dir, F.requests).requests as Record<string, unknown>[]).map((q) => [
        q.kind,
        q.dispatchedSeq,
        q.disposition,
        q.detail,
        q.stickyRefusal,
      ]);

    // Cancellation while the second request waits for pacing: CLAIMED then DECLINED.
    const c = harness();
    const ac = new AbortController();
    const cRun = c.collector.enumerate({ anchor: LEDGER_ANCHOR, signal: ac.signal });
    await vi.advanceTimersByTimeAsync(100);
    ac.abort();
    const cr = await c.settle(cRun);
    expect(cr.failures[0]).toBe("OPERATOR_CANCELLED");
    const cDir = seal(sealInput("ENUMERATION", cr, { bundleId: "cancelled" }));
    expect(requestsOf(cDir)).toEqual([
      ["CUTOFF_SLOT", 1, "CLAIMED", null, null],
      [
        "CUTOFF_BLOCK_TIME",
        null,
        "DECLINED",
        "CPMM_HISTORY_OPERATOR_CANCELLED",
        "CPMM_HISTORY_OPERATOR_CANCELLED",
      ],
    ]);
    expect(listFiles(cDir)).toContain("exchanges/000001.json");
    expect(verifyLedgerAnchored(cDir)).toMatchObject({
      integrity: { ok: true },
      reanalysis: {
        status: "NO_RECORDED_ANALYSIS",
        findings: ["NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"],
        replayedStep: "NEXT CUTOFF_BLOCK_TIME",
      },
      usability: { usable: false },
    });

    // A deadline during the pacing wait: request timeouts are bounded by the recorded deadline.
    const d = harness();
    const start = Date.now();
    const dr = await d.settle(
      d.collector.enumerate({ anchor: LEDGER_ANCHOR, deadlineMs: start + 1_000 }),
      20_000,
    );
    expect(dr.failures[0]).toBe("DEADLINE_EXPIRED");
    const dDir = seal(sealInput("ENUMERATION", dr, { bundleId: "deadline" }));
    expect((readDoc(dDir, F.requests).requests as { timeoutMs: number }[])[0]!.timeoutMs).toBe(
      1_000,
    );
    expect(verifyLedgerAnchored(dDir).reanalysis.status).toBe("NO_RECORDED_ANALYSIS");

    // Another owner stops the session after the first exchange: the session declines the next.
    const ref: { session: PaperRequestSession | null } = { session: null };
    const s = harness({
      observe: (ev, forward) => {
        forward(ev);
        if (ev.entry.purpose === CPMM_HISTORY_PURPOSES.CUTOFF_SLOT)
          ref.session!.stop("OTHER_OWNER_STOP");
      },
    });
    ref.session = s.session;
    const sr = await s.settle(s.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(sr.failures[0]).toBe("SESSION_STOPPED");
    const sDir = seal(
      sealInput("ENUMERATION", sr, {
        bundleId: "stopped",
        stopReasonAfterDecision: s.session.getStopReason(),
      }),
    );
    expect(requestsOf(sDir)[1]).toEqual([
      "CUTOFF_BLOCK_TIME",
      null,
      "DECLINED",
      "REQUEST_SESSION_STOPPED",
      null,
    ]);
    expect(readDoc(sDir, F.operation)).toMatchObject({
      sessionOpenAtDecision: false,
      callerObservations: { stopReasonAfterDecision: "OTHER_OWNER_STOP" },
    });
    const sv = verifyLedgerAnchored(sDir);
    expect(sv.reanalysis.status).toBe("NO_RECORDED_ANALYSIS");
    expect(sv.usability.reasons).toEqual(
      expect.arrayContaining(["RECORDED_FAILURES", "SESSION_NOT_OPEN_AT_DECISION"]),
    );

    // A dispatch that never settles: CLEANUP_UNSETTLED with an explicit UNCLAIMED NOT_SETTLED.
    class HangingSession extends PaperRequestSession {
      override dispatch(req: PaperRequestDispatch) {
        return new Promise<never>(() => {
          req.onDispatched?.({
            seq: 1,
            lane: "SOLANA_RPC",
            owner: "FLOW",
            purpose: req.purpose,
            requestedIdentity: req.requestedIdentity,
            jsonRpcId: req.jsonRpcId ?? null,
            dispatchedAtMs: Date.now(),
            completedAtMs: null,
            httpStatus: null,
            bodyComplete: false,
            error: null,
          });
        });
      }
    }
    const hung = harness({ SessionClass: HangingSession });
    const hr = await hung.settle(hung.collector.bootstrap(), 20_000);
    expect(hr.failures[0]).toBe("CLEANUP_UNSETTLED");
    const hDir = seal(sealInput("BOOTSTRAP", hr, { bundleId: "unsettled" }));
    expect(requestsOf(hDir)).toEqual([["BOOTSTRAP_PAGE", 1, "UNCLAIMED", "NOT_SETTLED", null]]);
    expect(readDoc(hDir, F.requests).unclaimedDispatches).toEqual(
      JSON.parse(JSON.stringify(hr.unclaimedDispatches)),
    );
    const hv = track(verifyCpmmHistoryEvidence(hDir, { acquisitionDir: ACQ_DIR }));
    expect(hv.reanalysis.status).toBe("NO_RECORDED_ANALYSIS");
    expect(hv.bootstrapAnchor.status).toBe("NOT_ESTABLISHED");

    // Queued behind unrelated work: PENDING with its sticky refusal. Unrelated work completing after
    // the decision changes neither the result nor the sealed snapshot.
    for (const foreignFirst of [true, false]) {
      let finish!: () => void;
      const q = harness({
        foreign: () => new Promise<Response>((r) => (finish = () => r(new Response("{}")))),
      });
      const qStart = Date.now();
      const foreignBefore = foreignFirst ? q.foreign() : null;
      if (foreignFirst) await vi.advanceTimersByTimeAsync(10);
      const qRun = q.collector.enumerate({ anchor: LEDGER_ANCHOR, deadlineMs: qStart + 5_000 });
      const foreignAfter = foreignFirst ? null : q.foreign();
      const qr = await q.settle(qRun, 6_000);
      expect(qr.failures[0]).toBe("DEADLINE_EXPIRED");
      const snapshot = JSON.stringify(qr);
      finish();
      await (foreignBefore ?? foreignAfter);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(q.session.getLedgerSince(0).every((x) => x.completedAtMs !== null)).toBe(true);
      expect(JSON.stringify(qr)).toBe(snapshot);
      const qDir = seal(
        sealInput("ENUMERATION", qr, { bundleId: `queued-${String(foreignFirst)}` }),
      );
      const pending = (readDoc(qDir, F.requests).requests as Record<string, unknown>[]).filter(
        (x) => x.disposition === "PENDING",
      );
      if (foreignFirst) {
        expect(pending).toEqual([
          expect.objectContaining({ stickyRefusal: "CPMM_HISTORY_DEADLINE_EXPIRED", detail: null }),
        ]);
      }
      const ledgerDoc = readDoc(qDir, F.sessionLedger);
      expect(ledgerDoc).toMatchObject({
        startLength: qr.ledger!.startLength,
        endLength: qr.ledger!.endLength,
      });
      if (!foreignFirst) {
        // The unrelated entry is kept as the snapshot held it: minimal fields, still in flight.
        expect(ledgerDoc.unrelated).toEqual([
          expect.objectContaining({ purpose: "OTHER_OWNER_SLOW", completedAtMs: null }),
        ]);
        expect(Object.keys((ledgerDoc.unrelated as object[])[0]!).sort()).toEqual([
          "completedAtMs",
          "dispatchedAtMs",
          "lane",
          "owner",
          "purpose",
          "seq",
        ]);
      }
      const qv = verifyLedgerAnchored(qDir);
      expect(qv.integrity.ok).toBe(true);
      expect(qv.reanalysis.status).toBe("NO_RECORDED_ANALYSIS");
      expect(qv.usability.usable).toBe(false);
      if (foreignFirst) {
        // A sticky refusal alone never makes a request DECLINED, and a decline records its code.
        const asDeclined = copyOf(qDir);
        rewrite(asDeclined, {
          [F.requests]: (d) =>
            void ((d.requests as { disposition: string }[])[0]!.disposition = "DECLINED"),
        });
        expect(verifyLedgerAnchored(asDeclined).reanalysis).toMatchObject({
          status: "MISMATCH",
          findings: ["MISMATCH:REQUEST_1:DETAIL", "NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"],
        });
      }
    }

    // A recorded analysis followed by a recorded failure is reproduced, and still never usable.
    const late = harness({
      observe: (ev, forward) => {
        forward(ev);
        if (ev.entry.purpose === CPMM_HISTORY_PURPOSES.PAGE)
          late.session.stop("STOPPED_AFTER_PAGE");
      },
    });
    const lr = await late.settle(late.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(lr).toMatchObject({
      failures: ["SESSION_STOPPED"],
      evidence: { outcome: "ANCHOR_WITNESSED", usable: true },
    });
    const lv = verifyLedgerAnchored(seal(sealInput("ENUMERATION", lr, { bundleId: "late-stop" })));
    expect(lv.reanalysis).toMatchObject({ status: "REPRODUCED", findings: [] });
    expect(lv.usability).toEqual({
      usable: false,
      reasons: ["RECORDED_FAILURES", "SESSION_NOT_OPEN_AT_DECISION"],
    });

    // A bootstrap is never usable; its anchor is ESTABLISHED only on the stated conditions.
    const empty = harness({ script: { ...DEFAULT_SCRIPT, bootstrap: [] } });
    const er = await empty.settle(empty.collector.bootstrap());
    const ev = track(
      verifyCpmmHistoryEvidence(seal(sealInput("BOOTSTRAP", er, { bundleId: "empty" })), {
        acquisitionDir: ACQ_DIR,
      }),
    );
    expect(ev).toMatchObject({
      reanalysis: { status: "REPRODUCED" },
      usability: { usable: false, reasons: ["NOT_AN_ENUMERATION"] },
      bootstrapAnchor: {
        status: "NOT_ESTABLISHED",
        reasons: ["BOOTSTRAP_OUTCOME_BOOTSTRAP_EMPTY"],
        claim: null,
      },
    });
    const stopB = harness({
      observe: (ev2, forward) => {
        forward(ev2);
        stopB.session.stop("STOPPED_AFTER_BOOTSTRAP");
      },
    });
    const stoppedBootstrap = await stopB.settle(stopB.collector.bootstrap());
    expect(stoppedBootstrap).toMatchObject({
      failures: ["SESSION_STOPPED"],
      bootstrap: { outcome: "BOOTSTRAP_ANCHOR" },
    });
    const sbDir = seal(sealInput("BOOTSTRAP", stoppedBootstrap, { bundleId: "stopped-bootstrap" }));
    const notSettled = await stopB.settle(
      stopB.collector.enumerate({ anchor: stoppedBootstrap.bootstrap!.anchor! }),
    );
    expect(notSettled.failures[0]).toBe("ANCHOR_SOURCE_NOT_SETTLED");
    const nsDir = seal(
      sealInput("ENUMERATION", notSettled, {
        bundleId: "not-settled",
        bootstrap: { dir: sbDir, result: stoppedBootstrap },
      }),
    );
    expect(
      track(verifyEnumeration(nsDir, { bootstrapDir: sbDir })).dependencies!.bootstrap,
    ).toEqual({
      status: "DEPENDENCY_INVALID",
      findings: ["BOOTSTRAP_ANCHOR_NOT_ESTABLISHED"],
      manifestSha256: sha(readFileSync(path.join(sbDir, F.manifest))),
    });
    expect(track(verifyCpmmHistoryEvidence(sbDir, { acquisitionDir: ACQ_DIR }))).toMatchObject({
      reanalysis: { status: "REPRODUCED" },
      bootstrapAnchor: {
        status: "NOT_ESTABLISHED",
        reasons: ["RECORDED_FAILURES", "SESSION_NOT_OPEN_AT_DECISION"],
      },
    });
    const { bootstrapDir } = await bootstrapAndEnumerate();
    expect(track(verifyCpmmHistoryEvidence(bootstrapDir)).bootstrapAnchor).toMatchObject({
      status: "NOT_ESTABLISHED",
      reasons: ["ACQUISITION_MISSING_DEPENDENCY", "INPUT_BINDING_NOT_EVALUATED"],
    });

    // Usage refusals sent nothing and are never sealed.
    const r = harness();
    const run = r.collector.enumerate({ anchor: LEDGER_ANCHOR });
    const refusal = await r.collector.enumerate({ anchor: LEDGER_ANCHOR });
    await r.settle(run);
    const root = freshRoot();
    expect(
      sealCpmmHistoryEvidence(sealInput("ENUMERATION", refusal, { projectRoot: root })),
    ).toMatchObject({
      status: "SEAL_REFUSED",
      code: "USAGE_REFUSAL",
    });
    expect(readdirSync(root)).toEqual([]);
  });

  // -------------------------------------------------------------------------------------------
  // E06: redaction
  // -------------------------------------------------------------------------------------------

  it("E06: redaction limits reanalysis but never hides contradictions in the available material", async () => {
    // A credential inside a genuine page (an accepted memo string): the page body is redacted.
    const withMemo: Script = {
      ...DEFAULT_SCRIPT,
      override: (method, _id, body) =>
        method === "getSignaturesForAddress"
          ? body.replace('"memo":null', `"memo":"${SECRET}"`)
          : null,
    };
    const p = harness({ script: withMemo });
    const pr = await p.settle(p.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(pr.usable).toBe(true);
    const pDir = seal(sealInput("ENUMERATION", pr, { bundleId: "page-redacted" }));
    sealedDirs.push(pDir);
    const page = readDoc(pDir, "exchanges/000003.json");
    expect(get(page, "body", "payloadRedacted")).toBe(true);
    const pv = track(verifyEnumeration(pDir));
    expect(pv).toMatchObject({
      integrity: { ok: true },
      reanalysis: {
        status: "LIMITED_BY_REDACTION",
        findings: ["LIMITED_BY_REDACTION:EXCHANGE_3_BODY_REDACTED"],
      },
      usability: { usable: false },
    });
    expect(pv.usability.reasons).toContain("REANALYSIS_LIMITED_BY_REDACTION");
    // Contradictions elsewhere still show: the ledger, the recorded sizes and the request records.
    const contradicted = (edits: Parameters<typeof rewrite>[1]) => {
      const c = copyOf(pDir);
      rewrite(c, edits);
      return track(verifyEnumeration(c));
    };
    const ledgerEdit = contradicted({
      [F.sessionLedger]: (d) => void ((d.owned as { httpStatus: number }[])[0]!.httpStatus = 201),
    });
    expect(ledgerEdit.reanalysis.status).toBe("MISMATCH");
    expect(ledgerEdit.reanalysis.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:LEDGER_FIELDS:1",
        "LIMITED_BY_REDACTION:EXCHANGE_3_BODY_REDACTED",
      ]),
    );
    const sizeEdit = contradicted({
      "exchanges/000003.json": (d) =>
        void ((d.body as { originalBytes: number }).originalBytes += 1),
    });
    expect(sizeEdit.reanalysis.status).toBe("MISMATCH");
    expect(sizeEdit.reanalysis.findings).toContain("MISMATCH:EXCHANGE_3:ACCOUNTING_INVALID");
    const requestEdit = contradicted({
      [F.requests]: (d) => void ((d.requests as { timeoutMs: number }[])[2]!.timeoutMs -= 1),
    });
    expect(requestEdit.reanalysis.findings).toContain("MISMATCH:REQUEST_3:TIMEOUT");

    // A credential in a cutoff response (an extra key): the analyzer refuses it, the body is redacted.
    const cutoff = harness({
      script: {
        ...DEFAULT_SCRIPT,
        override: (method, id) =>
          method === "getSlot"
            ? JSON.stringify({ jsonrpc: "2.0", id, result: S_C, note: SECRET })
            : null,
      },
    });
    const cr = await cutoff.settle(cutoff.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(cr.evidence).toMatchObject({
      outcome: "CUTOFF_FAILED",
      cutoffOutcome: "INVALID_SOURCE_CUTOFF",
    });
    const cv = track(
      verifyEnumeration(seal(sealInput("ENUMERATION", cr, { bundleId: "cutoff-redacted" }))),
    );
    expect(cv.reanalysis.status).toBe("LIMITED_BY_REDACTION");
    expect(cv.reanalysis.findings[0]).toMatch(
      /^LIMITED_BY_REDACTION:EXCHANGE_1_BODY_(REDACTED|WITHHELD)$/,
    );

    // A credential that is a whole request body: that request is not original, and an ORIGINAL
    // exchange edited consistently still contradicts the redacted request by digest.
    const q = harness();
    const qr = await q.settle(q.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    const blockTimeBody = cpmmCutoffBlockTimeBody(S_C, 2);
    // Distinctive from its first characters (the sanitizer withholds any payload holding a
    // secret's detection prefix), so only this request body carries it.
    const requestSecret = `[${S_C}]}`;
    expect(blockTimeBody.endsWith(requestSecret)).toBe(true);
    const qDir = seal(
      sealInput("ENUMERATION", qr, {
        bundleId: "request-redacted",
        credentials: { urls: [RPC_URL], additional: [SECRET, requestSecret] },
      }),
    );
    sealedDirs.push(qDir);
    expect(get(readDoc(qDir, "exchanges/000002.json"), "requestBody", "originalSha256")).toBe(
      sha(blockTimeBody),
    );
    const qv = track(verifyEnumeration(qDir));
    expect(qv.reanalysis.status).toBe("LIMITED_BY_REDACTION");
    expect(qv.reanalysis.findings).toEqual([
      expect.stringMatching(/^LIMITED_BY_REDACTION:EXCHANGE_2_REQUEST_(REDACTED|WITHHELD)$/),
    ]);
    const slotText = scalarResponse(1, S_C + 1);
    const qc = copyOf(qDir);
    rewrite(qc, {
      "exchanges/000001.json": (d) => {
        d.body = originalPayload(slotText);
        d.observedBodyBytes = Buffer.byteLength(slotText);
      },
    });
    const qcv = track(verifyEnumeration(qc));
    expect(qcv.integrity.ok).toBe(true);
    expect(qcv.reanalysis.status).toBe("MISMATCH");
    expect(qcv.reanalysis.findings).toContain("MISMATCH:EXCHANGE_2:REQUEST_NOT_REQUESTED");
    // Past the digest-proven request, the replay still checks later steps: a page request that is
    // not what the analyzer would send next is a contradiction, not merely a limitation.
    const qp = copyOf(qDir);
    rewrite(qp, {
      "exchanges/000003.json": (d) =>
        void (d.requestBody = originalPayload(cpmmHistoryPageBody(POOL_ADDRESS, 3, S_C - 1))),
    });
    // Claims only a full replay can check (record classes) are still compared past the
    // digest-proven request.
    const qa = copyOf(qDir);
    rewrite(qa, {
      [F.operation]: (d) => {
        (d.evidence as { records: { class: string }[] }).records[0]!.class = "BETWEEN";
      },
    });
    expect(track(verifyEnumeration(qa)).reanalysis.findings).toEqual([
      expect.stringMatching(/^LIMITED_BY_REDACTION:EXCHANGE_2_REQUEST_(REDACTED|WITHHELD)$/),
      "MISMATCH:ANALYSIS_FIELD:records",
    ]);
    const qpv = track(verifyEnumeration(qp));
    expect(qpv.integrity.ok).toBe(true);
    expect(qpv.reanalysis.status).toBe("MISMATCH");
    expect(qpv.reanalysis.findings).toEqual([
      expect.stringMatching(/^LIMITED_BY_REDACTION:EXCHANGE_2_REQUEST_(REDACTED|WITHHELD)$/),
      "MISMATCH:EXCHANGE_3:REQUEST_NOT_REQUESTED",
    ]);

    // A residual credential in any rendered file refuses the seal before anything is written.
    const root = freshRoot();
    expect(
      sealCpmmHistoryEvidence(
        sealInput("ENUMERATION", qr, {
          projectRoot: root,
          credentials: { urls: [RPC_URL], additional: [SECRET, ANCHOR_SIG] },
        }),
      ),
    ).toMatchObject({ status: "SEAL_REFUSED", code: `RESIDUAL_CREDENTIAL:${F.plan}` });
    expect(readdirSync(root)).toEqual([]);
  });

  // -------------------------------------------------------------------------------------------
  // E07: reanalysis catches what the slice 1 analyzer catches
  // -------------------------------------------------------------------------------------------

  it("E07: reanalysis catches accounting, chronology, pacing, ownership, request mismatches and extra exchanges", async () => {
    const h = harness();
    const r = await h.settle(h.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    const dir = seal(sealInput("ENUMERATION", r, { bundleId: "e07" }));
    const caught = (edits: Parameters<typeof rewrite>[1]) => {
      const c = copyOf(dir);
      rewrite(c, edits);
      const v = track(verifyEnumeration(c));
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      expect(v.reanalysis.status).toBe("MISMATCH");
      expect(v.usability.usable).toBe(false);
      return v.reanalysis.findings;
    };
    const entryEdit = (seq: number, edit: (e: Record<string, number | string | null>) => void) => ({
      [`exchanges/${String(seq).padStart(6, "0")}.json`]: (d: Record<string, unknown>) =>
        edit(d.entry as Record<string, number | string | null>),
      [F.sessionLedger]: (d: Record<string, unknown>) =>
        edit((d.owned as Record<string, number | string | null>[]).find((e) => e.seq === seq)!),
    });
    expect(
      caught({ "exchanges/000003.json": (d) => void ((d.observedBodyBytes as number) += 1) }),
    ).toContain("MISMATCH:EXCHANGE_3:ACCOUNTING_INVALID");
    const x1 = r.exchanges[0]!.entry;
    expect(
      caught(entryEdit(2, (e) => void (e.completedAtMs = (e.dispatchedAtMs as number) - 1))),
    ).toContain("MISMATCH:EXCHANGE_2:CHRONOLOGY_INVALID");
    expect(
      caught(
        entryEdit(2, (e) => {
          e.dispatchedAtMs = x1.dispatchedAtMs + 100;
          e.completedAtMs = x1.dispatchedAtMs + 100;
        }),
      ),
    ).toContain("MISMATCH:EXCHANGE_2:PACING_INVALID");
    expect(
      caught(entryEdit(3, (e) => void (e.requestedIdentity = FIXTURE_CPMM_TOKEN_0_VAULT))),
    ).toContain("MISMATCH:REQUEST_3:LEDGER_ENTRY_FIELDS");
    const pageKey = `SOLANA_RPC|FLOW|${CPMM_HISTORY_PURPOSES.PAGE}`;
    expect(
      caught({
        ...entryEdit(3, (e) => void (e.owner = "OTHER")),
        [F.sessionLedger]: (d: Record<string, unknown>) => {
          (d.owned as Record<string, unknown>[]).find((e) => e.seq === 3)!.owner = "OTHER";
          const counts = d.countsByLaneOwnerPurpose as Record<string, number>;
          delete counts[pageKey];
          counts[`SOLANA_RPC|OTHER|${CPMM_HISTORY_PURPOSES.PAGE}`] = 1;
        },
      }),
    ).toContain("MISMATCH:REQUEST_3:LEDGER_ENTRY_FIELDS");
    // A request body that is not what the analyzer would have sent next.
    expect(
      caught({
        "exchanges/000003.json": (d) =>
          void (d.requestBody = originalPayload(cpmmHistoryPageBody(POOL_ADDRESS, 3, S_C - 1))),
      }),
    ).toContain("MISMATCH:EXCHANGE_3:REQUEST_NOT_REQUESTED");
    // An extra exchange the analyzer would not have requested (after its final step).
    const extra = readDoc(dir, "exchanges/000003.json");
    const extraEntry = { ...(extra.entry as Record<string, unknown>), seq: 4, jsonRpcId: 4 };
    const findings = caught({
      "exchanges/000004.json": (d) => Object.assign(d, { ...extra, seq: 4, entry: extraEntry }),
      [F.requests]: (d) => {
        (d.requests as unknown[]).push({
          ...(d.requests as Record<string, unknown>[])[2],
          jsonRpcId: 4,
          dispatchedSeq: 4,
        });
        (d.claimed as unknown[]).push({ seq: 4, path: "exchanges/000004.json" });
      },
      [F.report]: (d) => void ((d.payloads as { stored: number }).stored += 2),
      [F.sessionLedger]: (d) => {
        (d.owned as unknown[]).push(extraEntry);
        d.endLength = (d.endLength as number) + 1;
        const key = `SOLANA_RPC|FLOW|${CPMM_HISTORY_PURPOSES.PAGE}`;
        (d.countsByLaneOwnerPurpose as Record<string, number>)[key]! += 1;
      },
    });
    expect(findings).toContain("MISMATCH:EXCHANGE_4:BEYOND_ANALYSIS");
  });

  // -------------------------------------------------------------------------------------------
  // E08: windows over reproduced evidence only
  // -------------------------------------------------------------------------------------------

  it("E08: windows: covered, not covered, ambiguous and contradiction over reproduced evidence only", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    const ms = (sec: number) => sec * 1000;
    const covered = { windowStartMs: ms(ANCHOR_T + 1), windowEndMs: ms(T_C) };
    const notCovered = { windowStartMs: ms(ANCHOR_T), windowEndMs: ms(T_C) };
    const v = track(
      verifyEnumeration(enumerationDir, {
        bootstrapDir,
        windows: [covered, notCovered, { windowStartMs: 5, windowEndMs: 5 }],
      }),
    );
    expect(v.windows).toEqual([
      { ...covered, result: { status: "COVERED", signatures: [SIG(950), SIG(920)] } },
      { ...notCovered, result: { status: "WINDOW_NOT_COVERED" } },
      { windowStartMs: 5, windowEndMs: 5, result: { status: "WINDOW_INVALID" } },
    ]);
    // Not usable (no bootstrap dependency supplied): never evaluated against recorded evidence.
    expect(track(verifyEnumeration(enumerationDir, { windows: [covered] })).windows).toEqual([
      { ...covered, result: { status: "EVIDENCE_NOT_USABLE" } },
    ]);
    const runWith = async (pageRecords: SyntheticHistoryRecord[], bundleId: string) => {
      const h = harness({ script: { ...DEFAULT_SCRIPT, pages: [pageRecords] } });
      const r = await h.settle(h.collector.enumerate({ anchor: LEDGER_ANCHOR }));
      return track(
        verifyEnumeration(seal(sealInput("ENUMERATION", r, { bundleId })), { windows: [covered] }),
      );
    };
    const ambiguous = await runWith(
      [rec(950, ACQ_SLOT + 950, null), anchorRec(), rec(850, ACQ_SLOT + 850, T_C - 700)],
      "ambiguous",
    );
    expect(ambiguous.usability.usable).toBe(true);
    expect(ambiguous.windows![0]!.result).toEqual({ status: "AMBIGUOUS_TIMESTAMP" });
    const contradiction = await runWith(
      [rec(950, ACQ_SLOT + 950, T_C - 400), rec(920, ACQ_SLOT + 920, T_C - 200), anchorRec()],
      "contradiction",
    );
    expect(contradiction.windows![0]!.result).toEqual({ status: "TIME_ORDER_CONTRADICTION" });
  });

  // -------------------------------------------------------------------------------------------
  // E09: flags, no secrets or paths, inert import
  // -------------------------------------------------------------------------------------------

  it("E09: literal false flags; no URL, header, path or credential in any file; importing is inert", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    sealedDirs.push(enumerationDir, bootstrapDir);
    expect(verifications.length).toBeGreaterThan(40);
    for (const v of verifications) expectFlagsFalse(v);
    const forbidden = [
      SECRET,
      HOST,
      "https://",
      "http://",
      "content-type",
      "api-key",
      TMP,
      TMP.split(path.sep).join("/"),
      FOREIGN_URL,
    ];
    for (const dir of sealedDirs) {
      for (const rel of listFiles(dir)) {
        const text = readFileSync(path.join(dir, ...rel.split("/")), "utf8");
        for (const f of forbidden) expect(text.includes(f), `${rel} ${f}`).toBe(false);
        expect(text.toLowerCase().includes("header"), rel).toBe(false);
      }
      const report = readDoc(dir, F.report);
      expect(report).toMatchObject({
        credentialsRecorded: false,
        endpointUrlsRecorded: false,
        nonCertifications: CPMM_HISTORY_EVIDENCE_FALSE_FLAGS,
      });
      expect(readDoc(dir, F.plan).labels).toMatchObject({ endpoint: "SOLANA_RPC_URL (redacted)" });
    }
    // An integrity failure keeps every flag false too.
    expectFlagsFalse(verifyCpmmHistoryEvidence(path.join(TMP, "absent")));
    expectFlagsFalse(verifyCpmmHistoryEvidence("relative/path"));

    const source = readFileSync(
      fileURLToPath(new URL("./cpmm-history-evidence.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(
      /process\.|globalThis|fetch\(|Date\.now|setTimeout|setInterval|loadEnvFile|require\(/,
    );
    const imports = source.split("\n").filter((l) => /^import |^} from /.test(l));
    expect(imports.join("\n")).not.toMatch(
      /cpmm-pool-observation-evidence|cpmm-pool-observation-run|RaydiumAmmV4/,
    );
    // Nothing at module level touches the file system: every fs call sits inside a function body.
    const topLevel = source.split("\n").filter((l) => /^(const|let|var) /.test(l));
    expect(topLevel.join("\n")).not.toMatch(/Sync\(/);
    expect(CPMM_HISTORY_LIMITS.instanceMaxRequests).toBe(6);
  });
});

// ---------------------------------------------------------------------------------------------
// Review regressions on d4857a8 (reproduced before their fixes)
// ---------------------------------------------------------------------------------------------

describe("stage A review regressions (d4857a8)", () => {
  /** A WITHHELD payload as the accepted sanitizer writes one: original size and digest only. */
  const withheld = (p: Record<string, unknown>) => ({
    ...p,
    storedEncoding: null,
    stored: null,
    storedBytes: null,
    storedSha256: null,
    payloadRedacted: false,
    redactions: 0,
    partialFragmentRedacted: false,
    withheldReason: "CREDENTIAL_MATERIAL_DETECTED",
  });

  it("R1: a request after the analyzer's final step contradicts the recorded progression", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    const op = readDoc(enumerationDir, F.operation);
    const deadline = get(readDoc(enumerationDir, F.plan), "inputs", "deadlineMs") as number;
    const decided = op.decidedAtMs as number;
    for (const [disposition, detail] of [
      ["PENDING", null],
      ["DECLINED", "REQUEST_SESSION_STOPPED"],
    ] as const) {
      const c = copyOf(enumerationDir);
      rewrite(c, {
        [F.requests]: (d) => {
          const requests = d.requests as Record<string, unknown>[];
          requests.push({
            kind: "PAGE",
            jsonRpcId: (requests.at(-1)!.jsonRpcId as number) + 1,
            createdAtMs: decided,
            timeoutMs: Math.min(
              CPMM_HISTORY_LIMITS.requestTimeoutMs,
              Math.max(1, deadline - decided),
            ),
            maxResponseBytes: CPMM_HISTORY_LIMITS.pageMaxResponseBytes,
            dispatchedSeq: null,
            disposition,
            detail,
            stickyRefusal: null,
          });
        },
      });
      const v = track(verifyEnumeration(c, { bootstrapDir }));
      expect(v.integrity, disposition).toEqual({ ok: true, problems: [] });
      expect(v.reanalysis.status, disposition).toBe("MISMATCH");
      expect(v.reanalysis.findings, disposition).toEqual(
        expect.arrayContaining(["MISMATCH:REQUEST_4:NOT_REQUESTED"]),
      );
      expect(v.usability.usable, disposition).toBe(false);
    }
  });

  it("R1 controls: genuine pending and declined requests in interrupted runs stay consistent", async () => {
    // Declined while waiting for pacing (cancellation) and declined by a stopped session.
    const c = harness();
    const ac = new AbortController();
    const run = c.collector.enumerate({ anchor: LEDGER_ANCHOR, signal: ac.signal });
    await vi.advanceTimersByTimeAsync(100);
    ac.abort();
    const cr = await c.settle(run);
    const ref: { session: PaperRequestSession | null } = { session: null };
    const s = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.purpose === CPMM_HISTORY_PURPOSES.CUTOFF_BLOCK_TIME) ref.session!.stop("OTHER");
      },
    });
    ref.session = s.session;
    const sr = await s.settle(s.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    // Pending behind unrelated work.
    let finish!: () => void;
    const q = harness({
      foreign: () => new Promise<Response>((r) => (finish = () => r(new Response("{}")))),
    });
    const foreign = q.foreign();
    await vi.advanceTimersByTimeAsync(10);
    const qr = await q.settle(
      q.collector.enumerate({ anchor: LEDGER_ANCHOR, deadlineMs: Date.now() + 5_000 }),
      6_000,
    );
    finish();
    await foreign;
    for (const [name, r, dispositions] of [
      ["cancelled", cr, ["CLAIMED", "DECLINED"]],
      ["stopped", sr, ["CLAIMED", "CLAIMED", "DECLINED"]],
      ["pending", qr, ["PENDING"]],
    ] as const) {
      expect(
        r.requests.map((x) => x.disposition),
        name,
      ).toEqual(dispositions);
      const v = track(
        verifyEnumeration(seal(sealInput("ENUMERATION", r, { bundleId: `r1-${name}` }))),
      );
      expect(v.reanalysis, name).toMatchObject({
        status: "NO_RECORDED_ANALYSIS",
        findings: ["NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"],
      });
    }
  });

  it("R2: the recorded deadline and times must follow the collector's timing rules", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    const op = readDoc(enumerationDir, F.operation);
    const started = op.startedAtMs as number;
    const cases: [string, Parameters<typeof rewrite>[1], string][] = [
      [
        "deadline beyond the operation limit",
        {
          [F.plan]: (d) =>
            void ((d.inputs as { deadlineMs: number }).deadlineMs =
              started + CPMM_HISTORY_LIMITS.enumerationDeadlineMs + 1),
        },
        "MISMATCH:TIMING_DEADLINE_OUT_OF_BOUNDS",
      ],
      [
        "no start time",
        { [F.operation]: (d) => void (d.startedAtMs = null) },
        "MISMATCH:TIMING_START_MISSING",
      ],
      [
        "no decision time",
        { [F.operation]: (d) => void (d.decidedAtMs = null) },
        "MISMATCH:TIMING_DECISION_MISSING",
      ],
    ];
    for (const [name, edits, code] of cases) {
      const c = copyOf(enumerationDir);
      rewrite(c, edits);
      const v = track(verifyEnumeration(c, { bootstrapDir }));
      expect(v.integrity, name).toEqual({ ok: true, problems: [] });
      expect(v.reanalysis.status, name).toBe("MISMATCH");
      expect(v.reanalysis.findings, name).toContain(code);
      expect(v.usability.usable, name).toBe(false);
      if (name !== "deadline beyond the operation limit") {
        expect(v.usability.reasons, name).toContain("TIMING_UNAVAILABLE");
      }
    }
  });

  it("R2 controls: clock failure and invalid options keep their evidence; exact deadline boundaries stay usable", async () => {
    // A start clock failure: no start, no deadline, nothing sent; nothing is fabricated.
    let failNext = false;
    const clockFail = harness({
      clock: () => {
        if (failNext) {
          failNext = false;
          throw new Error("CLOCK");
        }
        return Date.now();
      },
    });
    failNext = true;
    const cf = await clockFail.settle(clockFail.collector.bootstrap());
    expect(cf).toMatchObject({ failures: ["CLOCK_FAILURE"], startedAtMs: null, requests: [] });
    expect(cf.inputs!.deadlineMs).toBeNull();
    const cfDir = seal(sealInput("BOOTSTRAP", cf, { bundleId: "clock-failure" }));
    const cfv = track(verifyCpmmHistoryEvidence(cfDir, { acquisitionDir: ACQ_DIR }));
    expect(cfv.reanalysis).toMatchObject({
      status: "NO_RECORDED_ANALYSIS",
      findings: ["NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"],
    });
    expect(readDoc(cfDir, F.operation).startedAtMs).toBeNull();

    // Invalid options: a start time, but no effective deadline.
    const opt = harness();
    const or = await opt.settle(
      opt.collector.enumerate({
        anchor: LEDGER_ANCHOR,
        deadlineMs: Date.now() + CPMM_HISTORY_LIMITS.enumerationDeadlineMs + 1,
      }),
    );
    expect(or).toMatchObject({ failures: ["OPTIONS_INVALID"], requests: [] });
    expect(or.startedAtMs).not.toBeNull();
    expect(or.inputs!.deadlineMs).toBeNull();
    const ov = track(
      verifyEnumeration(seal(sealInput("ENUMERATION", or, { bundleId: "options" }))),
    );
    expect(ov.reanalysis.findings).toEqual(["NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"]);

    // Supplied deadlines exactly at each operation's limit are valid and usable.
    const exact = harness();
    const eb = await exact.settle(
      exact.collector.bootstrap({
        deadlineMs: Date.now() + CPMM_HISTORY_LIMITS.bootstrapDeadlineMs,
      }),
    );
    const ebDir = seal(sealInput("BOOTSTRAP", eb, { bundleId: "exact-bootstrap" }));
    expect(
      track(verifyCpmmHistoryEvidence(ebDir, { acquisitionDir: ACQ_DIR })).bootstrapAnchor.status,
    ).toBe("ESTABLISHED");
    const ee = await exact.settle(
      exact.collector.enumerate({
        anchor: eb.bootstrap!.anchor!,
        deadlineMs: Date.now() + CPMM_HISTORY_LIMITS.enumerationDeadlineMs,
      }),
    );
    expect(ee.inputs).toMatchObject({ deadlineSupplied: true });
    const eeDir = seal(
      sealInput("ENUMERATION", ee, {
        bundleId: "exact-enumeration",
        bootstrap: { dir: ebDir, result: eb },
      }),
    );
    expect(track(verifyEnumeration(eeDir, { bootstrapDir: ebDir }))).toMatchObject({
      reanalysis: { status: "REPRODUCED", findings: [] },
      usability: { usable: true, reasons: [] },
    });
  });

  it("R3: a withheld response does not hide a contradiction in later original evidence", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    const slotFile = "exchanges/000002.json";
    const timeFile = "exchanges/000003.json";
    const base = copyOf(enumerationDir);
    rewrite(base, {
      [slotFile]: (d) => void (d.body = withheld(d.body as Record<string, unknown>)),
      [F.report]: (d) => {
        const payloads = d.payloads as { stored: number; withheld: number };
        payloads.stored -= 1;
        payloads.withheld += 1;
      },
    });
    // Control: redaction alone is only a limitation.
    const control = track(verifyEnumeration(base, { bootstrapDir }));
    expect(control.integrity).toEqual({ ok: true, problems: [] });
    expect(control.reanalysis).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      findings: ["LIMITED_BY_REDACTION:EXCHANGE_2_BODY_WITHHELD"],
    });
    // The following ORIGINAL response with a contradicting JSON-RPC id.
    const c = copyOf(base);
    const text = scalarResponse(999_999, T_C);
    rewrite(c, {
      [timeFile]: (d) => {
        d.body = originalPayload(text);
        d.observedBodyBytes = Buffer.byteLength(text);
      },
    });
    const v = track(verifyEnumeration(c, { bootstrapDir }));
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.reanalysis.status).toBe("MISMATCH");
    expect(v.reanalysis.findings).toContain("LIMITED_BY_REDACTION:EXCHANGE_2_BODY_WITHHELD");
    expect(v.reanalysis.findings.some((x) => x.startsWith("MISMATCH:EXCHANGE_3:"))).toBe(true);
    expect(v.usability.usable).toBe(false);
  });

  it("R1b: request kinds and order follow the progression in interrupted runs too", async () => {
    // Pending behind unrelated work: the one record must be the analyzer's first step.
    let finish!: () => void;
    const q = harness({
      foreign: () => new Promise<Response>((r) => (finish = () => r(new Response("{}")))),
    });
    const foreign = q.foreign();
    await vi.advanceTimersByTimeAsync(10);
    const qr = await q.settle(
      q.collector.enumerate({ anchor: LEDGER_ANCHOR, deadlineMs: Date.now() + 5_000 }),
      6_000,
    );
    finish();
    await foreign;
    const qDir = seal(sealInput("ENUMERATION", qr, { bundleId: "r1b-pending" }));
    const kind = copyOf(qDir);
    rewrite(kind, {
      [F.requests]: (d) => {
        const r = (d.requests as Record<string, unknown>[])[0]!;
        r.kind = "PAGE";
        r.maxResponseBytes = CPMM_HISTORY_LIMITS.pageMaxResponseBytes;
      },
    });
    expect(track(verifyEnumeration(kind)).reanalysis.findings).toContain(
      "MISMATCH:REQUEST_1:KIND_NOT_REQUESTED",
    );
    // Cancelled while waiting: nothing may follow the declined request.
    const c = harness();
    const ac = new AbortController();
    const run = c.collector.enumerate({ anchor: LEDGER_ANCHOR, signal: ac.signal });
    await vi.advanceTimersByTimeAsync(100);
    ac.abort();
    const cr = await c.settle(run);
    const cDir = seal(sealInput("ENUMERATION", cr, { bundleId: "r1b-cancelled" }));
    const after = copyOf(cDir);
    const deadline = cr.inputs!.deadlineMs!;
    rewrite(after, {
      [F.requests]: (d) => {
        const requests = d.requests as Record<string, unknown>[];
        requests.push({
          ...requests[1],
          kind: "PAGE",
          jsonRpcId: (requests[1]!.jsonRpcId as number) + 1,
          createdAtMs: cr.decidedAtMs,
          timeoutMs: Math.min(
            CPMM_HISTORY_LIMITS.requestTimeoutMs,
            Math.max(1, deadline - cr.decidedAtMs!),
          ),
          maxResponseBytes: CPMM_HISTORY_LIMITS.pageMaxResponseBytes,
          disposition: "PENDING",
          detail: null,
          stickyRefusal: null,
        });
      },
    });
    expect(track(verifyEnumeration(after)).reanalysis.findings).toContain(
      "MISMATCH:REQUEST_3:AFTER_UNRETURNED_REQUEST",
    );
    // The collector's session-state sample exists whenever a request was made.
    const unsampled = copyOf(cDir);
    rewrite(unsampled, { [F.operation]: (d) => void (d.sessionOpenAtDecision = null) });
    expect(track(verifyEnumeration(unsampled)).reanalysis.findings).toContain(
      "MISMATCH:TIMING_SESSION_STATE_UNSAMPLED",
    );
  });

  it("R2b: each timing rule on its own, against exact-boundary and preflight-failure evidence", async () => {
    // A preflight failure (refused binding): established start and default deadline, nothing sent.
    const refused = harness({ pool: { ...POOL, candidateMint: FIXTURE_CPMM_TOKEN_0_VAULT } });
    const rp = await refused.settle(refused.collector.bootstrap());
    const rpDir = seal(sealInput("BOOTSTRAP", rp, { bundleId: "r2b-refused" }));
    const findingsOf = (dir: string, edits: Parameters<typeof rewrite>[1], enumeration = false) => {
      const c = copyOf(dir);
      rewrite(c, edits);
      const v = enumeration
        ? track(verifyEnumeration(c))
        : track(verifyCpmmHistoryEvidence(c, { acquisitionDir: ACQ_DIR }));
      expect(v.integrity.ok).toBe(true);
      return v.reanalysis.findings;
    };
    expect(findingsOf(rpDir, {})).toEqual(["NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"]);
    // Missing times also keep a bootstrap anchor from being established.
    const b = harness();
    const br = await b.settle(b.collector.bootstrap());
    const bc = copyOf(seal(sealInput("BOOTSTRAP", br, { bundleId: "r2b-bootstrap" })));
    rewrite(bc, { [F.operation]: (d) => void (d.decidedAtMs = null) });
    expect(
      track(verifyCpmmHistoryEvidence(bc, { acquisitionDir: ACQ_DIR })).bootstrapAnchor,
    ).toMatchObject({
      status: "NOT_ESTABLISHED",
      reasons: expect.arrayContaining(["TIMING_UNAVAILABLE"]),
    });
    expect(
      findingsOf(rpDir, {
        [F.plan]: (d) => void ((d.inputs as { deadlineMs: null }).deadlineMs = null),
      }),
    ).toContain("MISMATCH:TIMING_DEADLINE_MISSING");
    expect(
      findingsOf(rpDir, { [F.operation]: (d) => void (d.decidedAtMs = rp.startedAtMs! - 1) }),
    ).toContain("MISMATCH:TIMING_DECISION_BEFORE_START");
    expect(
      findingsOf(rpDir, {
        [F.plan]: (d) => void ((d.inputs as { deadlineMs: number }).deadlineMs -= 1),
      }),
    ).toEqual(["MISMATCH:TIMING_DEFAULT_DEADLINE", "NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS"]);
    expect(
      findingsOf(rpDir, {
        [F.plan]: (d) => void ((d.inputs as { deadlineMs: number }).deadlineMs = rp.startedAtMs!),
      }),
    ).toContain("MISMATCH:TIMING_DEADLINE_OUT_OF_BOUNDS");
    // A supplied deadline: one past the limit is out of bounds; the limit itself is valid.
    const exact = harness();
    const er = await exact.settle(
      exact.collector.enumerate({
        anchor: LEDGER_ANCHOR,
        deadlineMs: Date.now() + CPMM_HISTORY_LIMITS.enumerationDeadlineMs,
      }),
    );
    const erDir = seal(sealInput("ENUMERATION", er, { bundleId: "r2b-exact" }));
    expect(track(verifyEnumeration(erDir)).usability.usable).toBe(true);
    expect(
      findingsOf(
        erDir,
        { [F.plan]: (d) => void ((d.inputs as { deadlineMs: number }).deadlineMs += 1) },
        true,
      ),
    ).toEqual(["MISMATCH:TIMING_DEADLINE_OUT_OF_BOUNDS"]);
  });

  it("R3b: every independently checkable part of original evidence is checked past a withheld response", async () => {
    const { enumerationDir, bootstrapDir } = await bootstrapAndEnumerate();
    const withhold = (dir: string, file: string) =>
      rewrite(dir, {
        [file]: (d) => void (d.body = withheld(d.body as Record<string, unknown>)),
        [F.report]: (d) => {
          const payloads = d.payloads as { stored: number; withheld: number };
          payloads.stored -= 1;
          payloads.withheld += 1;
        },
      });
    const findingsAfter = (withheldFile: string, edits: Parameters<typeof rewrite>[1]) => {
      const c = copyOf(enumerationDir);
      withhold(c, withheldFile);
      rewrite(c, edits);
      const v = track(verifyEnumeration(c, { bootstrapDir }));
      expect(v.integrity.ok).toBe(true);
      expect(v.reanalysis.status).toBe("MISMATCH");
      expect(v.usability.usable).toBe(false);
      return v.reanalysis.findings;
    };
    const response = (text: string) => (d: Record<string, unknown>) => {
      d.body = originalPayload(text);
      d.observedBodyBytes = Buffer.byteLength(text);
    };
    const slotFile = "exchanges/000002.json";
    const timeFile = "exchanges/000003.json";
    const pageFile = "exchanges/000004.json";
    expect(findingsAfter(slotFile, { [timeFile]: response(scalarResponse(999_999, T_C)) })).toEqual(
      expect.arrayContaining([
        "MISMATCH:EXCHANGE_3:RESPONSE_ENDS_ANALYSIS:MALFORMED:RESPONSE_ID_MISMATCH",
        "MISMATCH:EXCHANGE_3:RECORDED_CUTOFF_TIME",
      ]),
    );
    expect(findingsAfter(slotFile, { [timeFile]: response(scalarResponse(3, T_C + 1)) })).toContain(
      "MISMATCH:EXCHANGE_3:RECORDED_CUTOFF_TIME",
    );
    expect(findingsAfter(timeFile, { [slotFile]: response(scalarResponse(2, S_C + 1)) })).toContain(
      "MISMATCH:EXCHANGE_2:RECORDED_CUTOFF_SLOT",
    );
    expect(
      findingsAfter(slotFile, {
        [pageFile]: (d) =>
          void (d.requestBody = originalPayload(cpmmHistoryPageBody(POOL_ADDRESS, 4, S_C - 1))),
      }),
    ).toContain("MISMATCH:EXCHANGE_4:REQUEST_NOT_REQUESTED");
    const altered = MIXED_PAGE.map((r, i) => (i === 2 ? { ...r, blockTime: r.blockTime! - 1 } : r));
    expect(findingsAfter(slotFile, { [pageFile]: response(pageResponse(4, altered)) })).toContain(
      "MISMATCH:EXCHANGE_4:RECORDED_PAGE_RECORDS",
    );
    expect(findingsAfter(slotFile, { [pageFile]: response(errorResponse(4, -32005)) })).toContain(
      "MISMATCH:EXCHANGE_4:RECORDED_OUTCOME_CONTRADICTED",
    );

    // With no recorded analysis: a response the analyzer would have stopped at, followed by a
    // later request, is a contradiction even when the replay is blocked before it.
    const ref: { session: PaperRequestSession | null } = { session: null };
    const s = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.purpose === CPMM_HISTORY_PURPOSES.CUTOFF_BLOCK_TIME) ref.session!.stop("OTHER");
      },
    });
    ref.session = s.session;
    const sr = await s.settle(s.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(sr.requests.map((r) => r.disposition)).toEqual(["CLAIMED", "CLAIMED", "DECLINED"]);
    const sDir = seal(sealInput("ENUMERATION", sr, { bundleId: "r3b-stopped" }));
    const c = copyOf(sDir);
    withhold(c, "exchanges/000001.json");
    rewrite(c, { "exchanges/000002.json": response(scalarResponse(999_999, T_C)) });
    const v = track(verifyEnumeration(c));
    expect(v.reanalysis.status).toBe("MISMATCH");
    expect(v.reanalysis.findings).toEqual([
      "NO_RECORDED_ANALYSIS:NO_RECORDED_ANALYSIS",
      "LIMITED_BY_REDACTION:EXCHANGE_1_BODY_WITHHELD",
      "MISMATCH:EXCHANGE_2:RESPONSE_ENDS_ANALYSIS:MALFORMED:RESPONSE_ID_MISMATCH",
    ]);
  });

  it("R3 controls: recorded RPC-error and malformed-response outcomes reproduce", async () => {
    const run = async (override: NonNullable<Script["override"]>, bundleId: string) => {
      const h = harness({ script: { ...DEFAULT_SCRIPT, override } });
      const r = await h.settle(h.collector.enumerate({ anchor: LEDGER_ANCHOR }));
      return { r, v: track(verifyEnumeration(seal(sealInput("ENUMERATION", r, { bundleId })))) };
    };
    const rpc = await run(
      (method, id) => (method === "getSignaturesForAddress" ? errorResponse(id, -32005) : null),
      "rpc-error",
    );
    expect(rpc.r.evidence).toMatchObject({ outcome: "RPC_ERROR", detail: "RPC_ERROR:-32005" });
    const notReached = await run(
      (method, id) => (method === "getSignaturesForAddress" ? errorResponse(id, -32016) : null),
      "not-reached",
    );
    expect(notReached.r.evidence!.outcome).toBe("CONTEXT_SLOT_NOT_REACHED");
    const malformed = await run(
      (method) => (method === "getSignaturesForAddress" ? "not json" : null),
      "malformed",
    );
    expect(malformed.r.evidence!.outcome).toBe("MALFORMED_PAGE");
    const cutoffRpc = await run(
      (method, id) => (method === "getSlot" ? errorResponse(id, -32005) : null),
      "cutoff-rpc",
    );
    expect(cutoffRpc.r.evidence).toMatchObject({
      outcome: "CUTOFF_FAILED",
      cutoffOutcome: "CUTOFF_UNAVAILABLE",
    });
    const wrongId = await run(
      (method) => (method === "getBlockTime" ? scalarResponse(999_999, T_C) : null),
      "cutoff-id",
    );
    expect(wrongId.r.evidence).toMatchObject({
      outcome: "CUTOFF_FAILED",
      cutoffOutcome: "INVALID_SOURCE_CUTOFF",
      detail: "RESPONSE_ID_MISMATCH",
    });
    // Duplicates across pages: the final page's recorded records are a prefix of what it parsed.
    const firstPage = Array.from({ length: CPMM_HISTORY_LIMITS.pageLimit }, (_, i) =>
      rec(2000 + i, ACQ_SLOT + 990 - i, T_C - 10 - i),
    );
    const dupHarness = harness({
      script: { ...DEFAULT_SCRIPT, pages: [firstPage, [firstPage.at(-1)!, anchorRec()]] },
    });
    const dr = await dupHarness.settle(dupHarness.collector.enumerate({ anchor: LEDGER_ANCHOR }));
    expect(dr.evidence!.outcome).toBe("DUPLICATE_ACROSS_PAGES");
    const duplicate = {
      r: dr,
      v: track(verifyEnumeration(seal(sealInput("ENUMERATION", dr, { bundleId: "duplicate" })))),
    };
    for (const x of [rpc, notReached, malformed, cutoffRpc, wrongId, duplicate]) {
      expect(x.v.reanalysis).toEqual({
        status: "REPRODUCED",
        findings: [],
        replayedStep: `FINAL ${x.r.evidence!.outcome}`,
      });
      expect(x.v.usability.usable).toBe(false);
    }
  });
});

/** A consistent ORIGINAL payload for `text` (what the sealer stores for clean UTF-8 JSON). */
function originalPayload(text: string) {
  const bytes = Buffer.from(text, "utf8");
  return {
    originalBytes: bytes.length,
    originalSha256: sha(bytes),
    storedEncoding: "utf8",
    stored: text,
    storedBytes: bytes.length,
    storedSha256: sha(bytes),
    payloadRedacted: false,
    redactions: 0,
    partialFragmentRedacted: false,
    jsonInspection: "INSPECTED",
    payloadOmitted: null,
    withheldReason: null,
  };
}

const get = (v: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>(
    (cur, k) =>
      cur !== null && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined,
    v,
  );
