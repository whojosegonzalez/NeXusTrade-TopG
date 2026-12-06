/**
 * [SYNTHETIC TEST CONTEXT] Step 7 Stage 4b: CPMM security evidence capture, sealing and read-only
 * verification (offline).
 *
 * Every exchange here is SYNTHETIC. The LP batch reuses the authoritative CPMM pool and vault
 * fixtures plus a literal-offset SPL mint (the LP mint address comes from the installed SDK's
 * `PublicKey.findProgramAddress`); mint, RugCheck and bundler bodies come from the synthetic
 * builders addressed to the CPMM candidate. Credentials are synthetic literals passed as seal input.
 * Bundles are written only below the guarded temporary directory: nothing touches `data/`, the
 * network, the environment or a credential file.
 * Contract: docs/research-planning/cpmm-security-evidence-sealing-step7-stage4b-contract.md (§12).
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type * as FsModule from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PublicKey } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  CPMM_T3_REQUIREMENT_POLICY_V1,
  evaluateCpmmPaperSecurityContext,
  type CpmmPaperSecurityParams,
  type CpmmPaperSecurityResult,
} from "../candidate-scanner/CpmmPaperSecurityContext.js";
import type * as SecurityContextModule from "../candidate-scanner/CpmmPaperSecurityContext.js";
import {
  PaperRequestSession,
  type PaperRequestExchangeEvidence,
  type PaperRequestLane,
  type PaperRequestLedgerEntry,
} from "../candidate-scanner/PaperRequestSession.js";
import type * as LpEvidenceModule from "../candidate-scanner/RaydiumCpmmLpEvidence.js";
import {
  SYNTHETIC_ACTIVE_AUTHORITY,
  syntheticMintAccountResponse,
  syntheticRugCheckReport,
  syntheticSolanaTrackerBundlersPayload,
} from "../candidate-scanner/fixtures/SyntheticPaperSecurityEvidenceFixture.js";
import {
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import {
  CPMM_LP_MINT_SEED_PINNED,
  CPMM_SECURITY_EVALUATOR_CONSTANTS,
  CPMM_SECURITY_EVIDENCE_FALSE_FLAGS,
  CPMM_SECURITY_EVIDENCE_FILES,
  CPMM_SECURITY_EVIDENCE_LIMITS,
  CPMM_SECURITY_METADATA_DECIDED_CODES,
  CPMM_SECURITY_PURPOSES,
  CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1,
  buildCpmmSecurityEvaluationInput,
  projectCpmmSecurityCaptureEntry,
  captureCpmmSecurityExchange,
  projectCpmmSecurityRuntimeClaim,
  reconstructCpmmSecurityRawEvidence,
  sealCpmmSecurityEvidence,
  verifyCpmmSecurityEvidence,
  verifyCpmmSecurityEvidenceForBinding,
  type CpmmSecurityComponent,
  type CpmmSecurityComponentSlot,
  type CpmmSecurityRawEvidence,
  type CpmmSecurityRawExchange,
  type CpmmSecurityVerification,
  type SealCpmmSecurityEvidenceInput,
} from "./cpmm-security-evidence.js";
import {
  deriveEvidenceEndpointDetection,
  deriveEvidenceSecrets,
  sanitizeEvidenceBytes,
} from "./evidence-credential-sanitizer.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>();
  const spied = {
    ...actual,
    openSync: vi.fn(actual.openSync),
    readSync: vi.fn(actual.readSync),
    readFileSync: vi.fn(actual.readFileSync),
    lstatSync: vi.fn(actual.lstatSync),
    opendirSync: vi.fn(actual.opendirSync),
  };
  return { ...spied, default: spied };
});
vi.mock("../candidate-scanner/CpmmPaperSecurityContext.js", async (importOriginal) => {
  const actual = await importOriginal<typeof SecurityContextModule>();
  return {
    ...actual,
    evaluateCpmmPaperSecurityContext: vi.fn(actual.evaluateCpmmPaperSecurityContext),
  };
});
const stage4aSpy = vi.mocked(evaluateCpmmPaperSecurityContext);
const fsReadSpies = [
  vi.mocked(openSync),
  vi.mocked(readSync),
  vi.mocked(readFileSync),
  vi.mocked(lstatSync),
  vi.mocked(opendirSync),
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;
type Component = CpmmSecurityComponent;
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

// ---------------------------------------------------------------------------------------------
// SYNTHETIC identities, timeline and credentials
// ---------------------------------------------------------------------------------------------

const CPMM_PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const LP_AUTHORITY = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL";
const WSOL = "So11111111111111111111111111111111111111112";
const POOL = FIXTURE_CPMM_POOL_ADDRESS;
const VAULT0 = FIXTURE_CPMM_TOKEN_0_VAULT;
const VAULT1 = FIXTURE_CPMM_TOKEN_1_VAULT;
const CANDIDATE = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const OTHER_MINT = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const TARGET = Object.freeze({ poolAddress: POOL, candidateMint: CANDIDATE });

const D = 1_800_000_000_000;
const SLOT = 300_000_000;
const FLOOR = SLOT - 50;
const MINT_SLOT = 462_100_000;
const LP_ID = 11;
const MINT_ID = 1;
const TIMES: Readonly<Record<Component, readonly [number, number]>> = {
  LP_BATCH: [D - 9_000, D - 8_600],
  MINT_ACCOUNT: [D - 6_000, D - 5_500],
  RUGCHECK: [D - 4_000, D - 3_400],
  BUNDLER: [D - 3_000, D - 2_300],
};
const SEQ: Readonly<Record<Component, number>> = {
  LP_BATCH: 1,
  MINT_ACCOUNT: 2,
  RUGCHECK: 3,
  BUNDLER: 4,
};
const LANE: Readonly<Record<Component, PaperRequestLane>> = {
  LP_BATCH: "SOLANA_RPC",
  MINT_ACCOUNT: "SOLANA_RPC",
  RUGCHECK: "RUGCHECK",
  BUNDLER: "SOLANA_TRACKER",
};
const SLOT_KEY = {
  LP_BATCH: "lp",
  MINT_ACCOUNT: "mintAccount",
  RUGCHECK: "rugCheck",
  BUNDLER: "bundler",
} as const;
const COMPONENTS: readonly Component[] = ["LP_BATCH", "MINT_ACCOUNT", "RUGCHECK", "BUNDLER"];

const RPC_KEY = "SYNTHRPCKEY0123456789";
const RPC_URL = `https://rpc.synthetic.test/?api-key=${RPC_KEY}`;
const PROVIDER_KEY = "SYNTHPROVIDERKEY987654";
const SHORT_KEY = "SKEY01";
const CREDENTIALS = Object.freeze({ urls: [RPC_URL], additional: [PROVIDER_KEY, SHORT_KEY] });
const LANES = Object.freeze({
  SOLANA_RPC: { pacingMs: 2_500, maxResponseBytes: 65_536 },
  RUGCHECK: { pacingMs: 1_000, maxResponseBytes: 65_536 },
  SOLANA_TRACKER: { pacingMs: 1_000, maxResponseBytes: 65_536 },
  DEXSCREENER: { pacingMs: 1_000, maxResponseBytes: 65_536 },
});
const VERSIONS = Object.freeze({
  lpEvidence: "6916c48",
  securityContext: "6916c48",
  acceptedSecurityContext: "a8ea43e",
  mintParser: "a8ea43e",
  poolStateAdapter: "a8ea43e",
  requestSession: "a8ea43e",
  sanitizer: "a8ea43e",
  securityEvidence: "ca9a85c",
});
const F = CPMM_SECURITY_EVIDENCE_FILES;

let LP_MINT = "";
let BASE = "";
beforeAll(async () => {
  LP_MINT = await deriveLpMint(CPMM_LP_MINT_SEED_PINNED);
  BASE = mkdtempSync(path.join(tmpdir(), "cpmm-security-"));
});
afterAll(() => {
  if (BASE) rmSync(BASE, { recursive: true, force: true });
});

async function deriveLpMint(seed: string, pool = POOL): Promise<string> {
  const [pda] = await PublicKey.findProgramAddress(
    [Buffer.from(seed), new PublicKey(pool).toBytes()],
    new PublicKey(CPMM_PROGRAM),
  );
  return pda.toBase58();
}

// ---------------------------------------------------------------------------------------------
// SYNTHETIC bodies
// ---------------------------------------------------------------------------------------------

const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), "utf8");
const b64 = (value: string | Buffer): string => Buffer.from(value).toString("base64");
const sha = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

function mintBytes(supply: bigint): Buffer {
  const bytes = Buffer.alloc(82);
  bytes.set([1, 0, 0, 0], 0);
  bytes.set(new PublicKey(LP_AUTHORITY).toBytes(), 4);
  bytes.writeBigUInt64LE(supply, 36);
  bytes[44] = 9;
  bytes[45] = 1;
  return bytes;
}
const account = (bytes: Buffer, owner: string) => ({
  data: [bytes.toString("base64"), "base64"],
  executable: false,
  lamports: 2_039_280,
  owner,
  space: bytes.length,
});

const lpKeys = (lpMint = LP_MINT): [string, string, string, string] => [
  POOL,
  VAULT0,
  VAULT1,
  lpMint,
];

/** [SYNTHETIC] getMultipleAccounts response: pool, vault0 (candidate), vault1 (WSOL), LP mint. */
function lpResponse(
  o: { id?: number | string; slot?: number; lpMintSupply?: bigint; lpMint?: string } = {},
): Doc {
  const pool = createAuthoritativeRaydiumCpmmBuffer({
    authBump: 253,
    token0MintBase58: CANDIDATE,
    token1MintBase58: WSOL,
    token0VaultBase58: VAULT0,
    token1VaultBase58: VAULT1,
    mint0Decimals: 6,
    mint1Decimals: 9,
    lpMintDecimals: 9,
    lpMintBase58: o.lpMint ?? LP_MINT,
    lpSupply: 1_000_100n,
  });
  const vault = (mintBase58: string, rawAmount: bigint) =>
    createAuthoritativeCpmmSplVaultBuffer({
      mintBase58,
      ownerBase58: LP_AUTHORITY,
      rawAmount,
      state: 1,
    });
  return {
    jsonrpc: "2.0",
    id: o.id ?? LP_ID,
    result: {
      context: { slot: o.slot ?? SLOT },
      value: [
        account(pool, CPMM_PROGRAM),
        account(vault(CANDIDATE, 10_000_000_000n), SPL_TOKEN),
        account(vault(WSOL, 50_000_000_000n), SPL_TOKEN),
        account(mintBytes(o.lpMintSupply ?? 50_000n), SPL_TOKEN),
      ],
    },
  };
}
const lpRequest = (id: number | string, keys: readonly string[], floor = FLOOR): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getMultipleAccounts",
    params: [keys, { commitment: "confirmed", encoding: "base64", minContextSlot: floor }],
  });
const mintRequest = (id: number | string, mint: string): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getAccountInfo",
    params: [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
  });
const mintResponse = (o: Parameters<typeof syntheticMintAccountResponse>[0] = {}): Doc => {
  const response: Doc = { ...syntheticMintAccountResponse({ slot: MINT_SLOT, ...o }), id: MINT_ID };
  if (o.owner === TOKEN_2022) response.result.value.data.program = "spl-token-2022";
  return response;
};
const rugCheckPayload = (extra: Record<string, unknown> = {}): Doc =>
  syntheticRugCheckReport({ mint: CANDIDATE, ...extra });
const bundlerPayload = (extra: Record<string, unknown> = {}): Doc =>
  syntheticSolanaTrackerBundlersPayload(extra);

function defaultBody(component: Component): Buffer {
  if (component === "LP_BATCH") return json(lpResponse());
  if (component === "MINT_ACCOUNT") return json(mintResponse());
  if (component === "RUGCHECK") return json(rugCheckPayload());
  return json(bundlerPayload());
}

// ---------------------------------------------------------------------------------------------
// SYNTHETIC raw exchanges, ledgers and seal inputs
// ---------------------------------------------------------------------------------------------

interface ExchangeOptions {
  seq?: number;
  dispatchedAtMs?: number;
  completedAtMs?: number | null;
  httpStatus?: number | null;
  bodyState?: "COMPLETE" | "PARTIAL_OVERFLOW" | "NOT_READ";
  body?: Buffer | null;
  observedBodyBytes?: number | null;
  maxResponseBytes?: number;
  error?: string | null;
  bodyComplete?: boolean;
  jsonRpcId?: number | string | null;
  requestedIdentity?: string;
  requestBody?: string | null;
  owner?: "FLOW" | "SECURITY" | "SPOT";
  purpose?: string;
  lane?: PaperRequestLane;
}

function ex(component: Component, o: ExchangeOptions = {}): Mutable<CpmmSecurityRawExchange> {
  const [dispatched, completed] = TIMES[component];
  const jsonRpcId =
    "jsonRpcId" in o
      ? (o.jsonRpcId ?? null)
      : component === "LP_BATCH"
        ? LP_ID
        : component === "MINT_ACCOUNT"
          ? MINT_ID
          : null;
  const body = "body" in o ? (o.body ?? null) : defaultBody(component);
  const bodyState = o.bodyState ?? (body === null ? "NOT_READ" : "COMPLETE");
  const entry: PaperRequestLedgerEntry = {
    seq: o.seq ?? SEQ[component],
    lane: o.lane ?? LANE[component],
    owner: o.owner ?? "SECURITY",
    purpose: o.purpose ?? CPMM_SECURITY_PURPOSES[component],
    requestedIdentity: o.requestedIdentity ?? (component === "LP_BATCH" ? POOL : CANDIDATE),
    jsonRpcId,
    dispatchedAtMs: o.dispatchedAtMs ?? dispatched,
    completedAtMs: "completedAtMs" in o ? (o.completedAtMs ?? null) : completed,
    httpStatus: "httpStatus" in o ? (o.httpStatus ?? null) : bodyState === "NOT_READ" ? null : 200,
    bodyComplete: o.bodyComplete ?? bodyState === "COMPLETE",
    error:
      "error" in o
        ? (o.error ?? null)
        : bodyState === "NOT_READ"
          ? "NETWORK_ERROR"
          : bodyState === "PARTIAL_OVERFLOW"
            ? "RESPONSE_TOO_LARGE"
            : null,
  };
  const requestBody =
    "requestBody" in o
      ? (o.requestBody ?? null)
      : component === "LP_BATCH"
        ? lpRequest(jsonRpcId as number, lpKeys())
        : component === "MINT_ACCOUNT"
          ? mintRequest(jsonRpcId as number, CANDIDATE)
          : null;
  return {
    component,
    entry,
    requestBody,
    bodyState,
    body,
    observedBodyBytes:
      "observedBodyBytes" in o ? (o.observedBodyBytes ?? null) : body === null ? null : body.length,
    maxResponseBytes: o.maxResponseBytes ?? 65_536,
  };
}

/** A `PARTIAL_OVERFLOW` exchange: the first `max` bytes of `full` were retained. */
function overflow(component: Component, full: Buffer, max: number, o: ExchangeOptions = {}) {
  return ex(component, {
    bodyState: "PARTIAL_OVERFLOW",
    body: full.subarray(0, max),
    observedBodyBytes: full.length,
    maxResponseBytes: max,
    ...o,
  });
}

type Slots = Partial<Record<(typeof SLOT_KEY)[Component], CpmmSecurityComponentSlot>>;
function evidenceOf(o: Slots = {}): CpmmSecurityRawEvidence {
  return {
    lp: o.lp ?? ex("LP_BATCH"),
    mintAccount: o.mintAccount ?? ex("MINT_ACCOUNT"),
    rugCheck: o.rugCheck ?? ex("RUGCHECK"),
    bundler: o.bundler ?? ex("BUNDLER"),
  };
}
const isExchange = (slot: CpmmSecurityComponentSlot): slot is CpmmSecurityRawExchange =>
  !("absent" in slot);

/** An unrelated ledger entry. */
function other(
  seq: number,
  lane: PaperRequestLane,
  dispatchedAtMs: number,
  completedAtMs: number | null,
  o: Partial<PaperRequestLedgerEntry> = {},
): PaperRequestLedgerEntry {
  return {
    seq,
    lane,
    owner: "FLOW",
    purpose: "FLOW_SYNTHETIC",
    requestedIdentity: "SYNTHETIC_OTHER",
    jsonRpcId: null,
    dispatchedAtMs,
    completedAtMs,
    httpStatus: 200,
    bodyComplete: true,
    error: null,
    ...o,
  };
}

function ledgerOf(
  evidence: CpmmSecurityRawEvidence,
  unrelated: readonly PaperRequestLedgerEntry[] = [],
): PaperRequestLedgerEntry[] {
  const owned = Object.values(evidence)
    .filter(isExchange)
    .map((e) => ({ ...e.entry }));
  return [...owned, ...unrelated].sort((a, b) => a.seq - b.seq);
}

async function runtime(evidence: CpmmSecurityRawEvidence): Promise<CpmmPaperSecurityResult> {
  const built = buildCpmmSecurityEvaluationInput({
    target: TARGET,
    decisionTimeMs: D,
    minimumContextSlot: FLOOR,
    evidence,
  });
  if (!built.ok) throw new Error(built.code);
  return evaluateCpmmPaperSecurityContext(built.params);
}

let bundleCounter = 0;
const newRoot = () => mkdtempSync(path.join(BASE, "r-"));

function sealInput(
  evidence: CpmmSecurityRawEvidence,
  runtimeResult: CpmmPaperSecurityResult | null,
  o: Partial<Mutable<SealCpmmSecurityEvidenceInput>> & {
    unrelated?: readonly PaperRequestLedgerEntry[] | undefined;
  } = {},
): Mutable<SealCpmmSecurityEvidenceInput> {
  const { unrelated, ...rest } = o;
  return {
    projectRoot: newRoot(),
    bundleId: `bundle-${++bundleCounter}`,
    target: { ...TARGET },
    decisionTimeMs: D,
    minimumContextSlot: FLOOR,
    sessionLanes: LANES,
    componentVersions: VERSIONS,
    evidence,
    ledger: ledgerOf(evidence, unrelated),
    runtimeResult,
    credentials: { urls: [...CREDENTIALS.urls], additional: [...CREDENTIALS.additional] },
    ...rest,
  };
}

/** Seal with a genuine runtime claim (or `null`); fails the test when sealing refuses. */
async function sealed(
  o: {
    evidence?: CpmmSecurityRawEvidence;
    claim?: "RUNTIME" | null | CpmmPaperSecurityResult;
    unrelated?: readonly PaperRequestLedgerEntry[];
    input?: Partial<Mutable<SealCpmmSecurityEvidenceInput>>;
  } = {},
) {
  const evidence = o.evidence ?? evidenceOf();
  const claim = o.claim === undefined || o.claim === "RUNTIME" ? await runtime(evidence) : o.claim;
  const input = sealInput(evidence, claim, { unrelated: o.unrelated, ...o.input });
  const result = sealCpmmSecurityEvidence(input);
  if (!result.ok) throw new Error(`seal refused: ${result.code}`);
  return { dir: result.outDir, input, result, claim };
}

const sealOnly = (evidence: CpmmSecurityRawEvidence) => sealed({ evidence, claim: null });

// ---------------------------------------------------------------------------------------------
// Bundle file helpers (re-sealing writes a self-consistent, re-hashed bundle)
// ---------------------------------------------------------------------------------------------

const filePath = (dir: string, rel: string) => path.join(dir, ...rel.split("/"));
const readDoc = (dir: string, rel: string): Doc =>
  JSON.parse(readFileSync(filePath(dir, rel), "utf8")) as Doc;
const writeDoc = (dir: string, rel: string, doc: unknown) =>
  writeFileSync(filePath(dir, rel), `${JSON.stringify(doc, null, 2)}\n`);

/** Recompute sizes and digests in the report, then in the manifest. */
function rehash(dir: string): void {
  const entry = (rel: string) => {
    const data = readFileSync(filePath(dir, rel));
    return { path: rel, bytes: data.length, sha256: sha(data) };
  };
  const report = readDoc(dir, F.report);
  report.files = (report.files as { path: string }[]).map((f) => entry(f.path));
  writeDoc(dir, F.report, report);
  const manifest = readDoc(dir, F.manifest);
  manifest.files = (manifest.files as { path: string }[]).map((f) => entry(f.path));
  writeDoc(dir, F.manifest, manifest);
}

function reseal(dir: string, edits: Record<string, (doc: Doc) => void>): void {
  for (const [rel, edit] of Object.entries(edits)) {
    const doc = readDoc(dir, rel);
    edit(doc);
    writeDoc(dir, rel, doc);
  }
  rehash(dir);
}

/** Apply the same entry edit to an exchange file and its owned ledger entry (counts kept). */
function resealEntry(dir: string, component: Component, edit: (entry: Doc) => void): void {
  reseal(dir, {
    [F.exchanges[component]]: (d) => edit(d.entry),
    [F.ledger]: (d) => {
      for (const e of d.entries as Doc[]) if (e.component === component) edit(e);
      const tally = (key: string) => {
        const out: Record<string, number> = {};
        for (const e of d.entries as Doc[]) out[e[key]] = (out[e[key]] ?? 0) + 1;
        return out;
      };
      d.counts = { byLane: tally("lane"), byOwner: tally("owner"), byPurpose: tally("purpose") };
    },
  });
}

const utf8Payload = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  return {
    state: "ORIGINAL",
    originalBytes: bytes.length,
    originalSha256: sha(bytes),
    storedBytes: bytes.length,
    storedSha256: sha(bytes),
    encoding: "utf8",
    stored: text,
  };
};

const handling = (dir: string, component: Component): [string, string] => {
  const doc = readDoc(dir, F.exchanges[component]);
  return [doc.handling as string, doc.response.state as string];
};

function allBundleText(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (lstatSync(p).isDirectory()) walk(p);
      else out.push(readFileSync(p, "latin1"));
    }
  };
  walk(dir);
  return out.join("\n");
}

function snapshotTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name);
      const s = lstatSync(p);
      out.push(`${path.relative(dir, p)}|${s.size}|${s.mtimeMs}|${s.isDirectory()}`);
      if (s.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

function deeplyFrozen(value: unknown, seen = new Set<unknown>()): boolean {
  if (value === null || typeof value !== "object" || seen.has(value)) return true;
  if (Buffer.isBuffer(value)) return true;
  seen.add(value);
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every((v) => deeplyFrozen(v, seen));
}

const verify = (dir: string) => verifyCpmmSecurityEvidence(dir);
const componentOf = (v: CpmmSecurityVerification, c: Component) => v.recomputation.components![c];

/** Minimal base58 encoder for the stated-limitation test (SE14). */
function base58(bytes: Buffer): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt(`0x${bytes.toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) {
    out = alphabet[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

// =============================================================================================
// SC: capture
// =============================================================================================

describe("SC01 capture", () => {
  const observed = (): Doc => {
    const exchange = ex("LP_BATCH");
    return {
      entry: { ...exchange.entry },
      method: "POST",
      url: RPC_URL,
      requestBody: exchange.requestBody,
      responseHeaders: { "content-type": "application/json", "x-api-key": PROVIDER_KEY },
      bodyState: "COMPLETE",
      body: Buffer.from(exchange.body!),
      observedBodyBytes: exchange.body!.length,
      maxResponseBytes: 65_536,
    };
  };

  it("copies entry and body, drops URL, method and headers, leaves the observer unchanged", () => {
    const evidence = observed();
    const before = JSON.stringify(evidence);
    const result = captureCpmmSecurityExchange(
      "LP_BATCH",
      evidence as PaperRequestExchangeEvidence,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const captured = result.exchange;
    expect(Object.keys(captured).sort()).toEqual([
      "body",
      "bodyState",
      "component",
      "entry",
      "maxResponseBytes",
      "observedBodyBytes",
      "requestBody",
    ]);
    expect(captured.entry).toEqual(evidence.entry);
    expect(captured.entry).not.toBe(evidence.entry);
    expect(captured.body).not.toBe(evidence.body);
    expect(Buffer.from(captured.body!).equals(evidence.body as Buffer)).toBe(true);
    const text = JSON.stringify(captured);
    for (const forbidden of [RPC_KEY, "rpc.synthetic.test", "x-api-key", PROVIDER_KEY]) {
      expect(text).not.toContain(forbidden);
    }
    expect(JSON.stringify(evidence)).toBe(before);
    expect(Object.isFrozen(evidence)).toBe(false);
    expect(Object.isFrozen(evidence.entry)).toBe(false);
    expect(Object.isFrozen(captured)).toBe(true);
    (evidence.body as Buffer)[0] = 0x20;
    evidence.entry.seq = 99;
    expect(captured.body![0]).toBe("{".charCodeAt(0));
    expect(captured.entry.seq).toBe(1);
  });

  it("refuses a method that does not fit the component and other invalid evidence", () => {
    const capture = (component: Component, value: unknown) => {
      const result = captureCpmmSecurityExchange(component, value as PaperRequestExchangeEvidence);
      return result.ok ? "OK" : result.code;
    };
    expect(capture("LP_BATCH", { ...observed(), method: "GET" })).toBe(
      "CAPTURE_REFUSED:METHOD_MISMATCH",
    );
    expect(capture("RUGCHECK", { ...observed(), requestBody: null })).toBe(
      "CAPTURE_REFUSED:METHOD_MISMATCH",
    );
    expect(capture("RUGCHECK", { ...observed(), method: "GET" })).toBe(
      "CAPTURE_REFUSED:REQUEST_BODY_UNEXPECTED",
    );
    expect(capture("OTHER" as Component, observed())).toBe("CAPTURE_REFUSED:COMPONENT_INVALID");
    expect(capture("LP_BATCH", new Proxy(observed(), {}))).toBe("CAPTURE_REFUSED:EVIDENCE_INVALID");
    expect(capture("LP_BATCH", null)).toBe("CAPTURE_REFUSED:EVIDENCE_INVALID");
    expect(capture("LP_BATCH", { ...observed(), entry: { ...observed().entry, seq: {} } })).toBe(
      "CAPTURE_REFUSED:ENTRY_INVALID",
    );
    expect(capture("LP_BATCH", { ...observed(), requestBody: null })).toBe(
      "CAPTURE_REFUSED:REQUEST_BODY_MISSING",
    );
    expect(
      capture("LP_BATCH", {
        ...observed(),
        requestBody: "x".repeat(CPMM_SECURITY_EVIDENCE_LIMITS.maxRequestBodyChars + 1),
      }),
    ).toBe("CAPTURE_REFUSED:REQUEST_BODY_TOO_LARGE");
    expect(capture("LP_BATCH", { ...observed(), bodyState: "DONE" })).toBe(
      "CAPTURE_REFUSED:BODY_STATE_INVALID",
    );
    expect(capture("LP_BATCH", { ...observed(), body: "text" })).toBe(
      "CAPTURE_REFUSED:BODY_INVALID",
    );
    expect(
      capture("LP_BATCH", { ...observed(), body: new Uint8Array(new SharedArrayBuffer(4)) }),
    ).toBe("CAPTURE_REFUSED:BODY_INVALID");
    expect(capture("LP_BATCH", { ...observed(), observedBodyBytes: "1" })).toBe(
      "CAPTURE_REFUSED:OBSERVED_BYTES_INVALID",
    );
    expect(capture("LP_BATCH", { ...observed(), maxResponseBytes: undefined })).toBe(
      "CAPTURE_REFUSED:RESPONSE_LIMIT_INVALID",
    );
  });

  it("never invokes getters on the observer's object", () => {
    let reads = 0;
    const evidence = observed();
    Object.defineProperty(evidence, "url", {
      enumerable: true,
      get: () => {
        reads++;
        return RPC_URL;
      },
    });
    expect(
      captureCpmmSecurityExchange("LP_BATCH", evidence as PaperRequestExchangeEvidence).ok,
    ).toBe(true);
    const entryGetter = observed();
    Object.defineProperty(entryGetter, "entry", {
      enumerable: true,
      get: () => {
        reads++;
        return {};
      },
    });
    expect(
      captureCpmmSecurityExchange("LP_BATCH", entryGetter as PaperRequestExchangeEvidence),
    ).toEqual({ ok: false, code: "CAPTURE_REFUSED:ENTRY_INVALID" });
    expect(reads).toBe(0);
  });
});

// =============================================================================================
// SB: shared builder
// =============================================================================================

describe("SB builder", () => {
  it("SB01 builds every Stage 4a field from the exchanges and never mutates its input", () => {
    const evidence = evidenceOf();
    const before = JSON.stringify(evidence);
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.preconditions).toEqual({
      lpRequestIdentity: "MATCHES",
      mintRequestIdentity: "MATCHES",
    });
    const [lpD, lpC] = TIMES.LP_BATCH;
    const [mD, mC] = TIMES.MINT_ACCOUNT;
    const [rD, rC] = TIMES.RUGCHECK;
    const [bD, bC] = TIMES.BUNDLER;
    expect(built.params).toEqual({
      executionContext: "PAPER_SIMULATION",
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence: {
        lp: {
          requestedAddresses: lpKeys(),
          expectedRequestId: LP_ID,
          dispatchedAtMs: lpD,
          completedAtMs: lpC,
          httpStatus: 200,
          bodyComplete: true,
          response: lpResponse(),
        },
        mintAccount: {
          evidence: {
            requestedMint: CANDIDATE,
            retrievedAtMs: mD,
            httpStatus: 200,
            bodyComplete: true,
            expectedRequestId: MINT_ID,
            response: mintResponse(),
          },
          timing: { dispatchedAtMs: mD, completedAtMs: mC },
        },
        rugCheck: {
          evidence: {
            requestedMint: CANDIDATE,
            retrievedAtMs: rD,
            httpStatus: 200,
            bodyComplete: true,
            payload: rugCheckPayload(),
          },
          timing: { dispatchedAtMs: rD, completedAtMs: rC },
        },
        bundler: {
          evidence: {
            requestedMint: CANDIDATE,
            retrievedAtMs: bD,
            httpStatus: 200,
            bodyComplete: true,
            payload: bundlerPayload(),
          },
          timing: { dispatchedAtMs: bD, completedAtMs: bC },
        },
      },
    });
    expect(JSON.stringify(evidence)).toBe(before);
    expect(Object.isFrozen(evidence)).toBe(false);
    expect(Object.isFrozen((evidence.lp as CpmmSecurityRawExchange).entry)).toBe(false);
  });

  it("SB01 passes null for duplicate-key, non-JSON, partial or unread bodies", () => {
    const duplicate = Buffer.from('{"mint":"a","mint":"b"}');
    const cases: [Slots, (p: Doc) => unknown][] = [
      [{ rugCheck: ex("RUGCHECK", { body: duplicate }) }, (p) => p.rugCheck.evidence.payload],
      [
        { rugCheck: ex("RUGCHECK", { body: Buffer.from("not json") }) },
        (p) => p.rugCheck.evidence.payload,
      ],
      [
        { bundler: ex("BUNDLER", { body: Buffer.from([0xff, 0xfe, 0x7b, 0x7d]) }) },
        (p) => p.bundler.evidence.payload,
      ],
      [
        { mintAccount: overflow("MINT_ACCOUNT", json(mintResponse()), 64) },
        (p) => p.mintAccount.evidence.response,
      ],
      [{ lp: ex("LP_BATCH", { body: null }) }, (p) => p.lp.response],
    ];
    for (const [slots, pick] of cases) {
      const built = buildCpmmSecurityEvaluationInput({
        target: TARGET,
        decisionTimeMs: D,
        minimumContextSlot: FLOOR,
        evidence: evidenceOf(slots),
      });
      expect(built.ok).toBe(true);
      if (built.ok) expect(pick(built.params.evidence)).toBeNull();
    }
  });

  it("SB01 bodyComplete requires both the entry flag and a COMPLETE body state", () => {
    const inconsistent = (component: "LP_BATCH" | "MINT_ACCOUNT", body: Buffer) => {
      const base = ex(component, { body });
      return { ...base, bodyState: "PARTIAL_OVERFLOW" as const };
    };
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence: evidenceOf({
        lp: inconsistent("LP_BATCH", json(lpResponse())),
        mintAccount: inconsistent("MINT_ACCOUNT", json(mintResponse())),
      }),
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const p = built.params.evidence as Doc;
    expect(p.lp.bodyComplete).toBe(false);
    expect(p.lp.response).toBeNull();
    expect(p.mintAccount.evidence.bodyComplete).toBe(false);
    expect(p.mintAccount.evidence.response).toBeNull();
  });

  it("SB02 reports request identity preconditions; Stage 4a alone still qualifies the LP", async () => {
    const evidence = evidenceOf({
      lp: ex("LP_BATCH", { requestedIdentity: CANDIDATE }),
      mintAccount: ex("MINT_ACCOUNT", { requestedIdentity: OTHER_MINT }),
    });
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence,
    });
    expect(built.ok && built.preconditions).toEqual({
      lpRequestIdentity: "MISMATCH",
      mintRequestIdentity: "MISMATCH",
    });
    const result = await runtime(evidence);
    expect(result.lp.status).toBe("QUALIFIED");
    expect(result.mintAuthority.code).toBe("REQUEST_IDENTITY_MISMATCH");
  });

  it("refuses a non-canonical JSON-RPC request body", () => {
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence: evidenceOf({
        lp: ex("LP_BATCH", { requestBody: lpRequest(LP_ID, lpKeys(), FLOOR + 1) }),
      }),
    });
    expect(built).toEqual({ ok: false, code: "REQUEST_STRUCTURE_INVALID:LP_BATCH" });
  });
});

// =============================================================================================
// SE: sealing
// =============================================================================================

describe("SE sealing", () => {
  it("SE01 a genuine four-component bundle seals with every file kind, the manifest last", async () => {
    const evidence = evidenceOf();
    const input = sealInput(evidence, await runtime(evidence));
    const kinds: string[] = [];
    const result = sealCpmmSecurityEvidence(input, (fd, data) => {
      kinds.push((JSON.parse(data.toString("utf8")) as { kind: string }).kind);
      writeFileSync(fd, data);
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(kinds).toEqual([
      "CPMM_SECURITY_PLAN",
      "CPMM_SECURITY_SESSION_LEDGER",
      "CPMM_SECURITY_EXCHANGE",
      "CPMM_SECURITY_EXCHANGE",
      "CPMM_SECURITY_EXCHANGE",
      "CPMM_SECURITY_EXCHANGE",
      "CPMM_SECURITY_LP_ACCOUNTS",
      "CPMM_SECURITY_RUNTIME_CLAIMS",
      "CPMM_SECURITY_REPORT",
      "CPMM_SECURITY_MANIFEST",
    ]);
    const dir = result.outDir;
    expect(dir).toBe(
      path.join(input.projectRoot, "data", "research", "cpmm-security", input.bundleId),
    );
    expect(readdirSync(dir).sort()).toEqual([
      "exchanges",
      "lp-accounts.json",
      "report.json",
      "runtime-claims.json",
      "security-manifest.json",
      "security-plan.json",
      "session-ledger.json",
    ]);
    expect(readdirSync(path.join(dir, "exchanges")).sort()).toEqual([
      "bundler.json",
      "lp-batch.json",
      "mint-account.json",
      "rugcheck.json",
    ]);
    const plan = readDoc(dir, F.plan);
    expect(Object.keys(plan).sort()).toEqual([
      "bundleId",
      "componentVersions",
      "components",
      "credentialsRecorded",
      "decisionTimeMs",
      "endpoints",
      "evaluatorConstants",
      "executionContext",
      "flags",
      "kind",
      "minimumContextSlot",
      "provenance",
      "purposes",
      "sessionLanes",
      "target",
      "version",
    ]);
    expect(plan.provenance).toEqual({
      target: "SUPPLIED_TARGET",
      decisionTimeMs: "SUPPLIED_DECISION_TIME",
      minimumContextSlot: "SUPPLIED_SLOT_FLOOR",
      sessionLanes: "SUPPLIED_SESSION_LIMITS",
    });
    expect(plan.flags).toEqual(CPMM_SECURITY_EVIDENCE_FALSE_FLAGS);
    const ledger = readDoc(dir, F.ledger);
    expect(ledger.startLength).toBe(0);
    expect(ledger.entries.map((e: Doc) => e.seq)).toEqual([1, 2, 3, 4]);
    const lp = readDoc(dir, F.exchanges.LP_BATCH);
    expect(Object.keys(lp).sort()).toEqual([
      "bodyState",
      "component",
      "entry",
      "handling",
      "kind",
      "maxResponseBytes",
      "observedBodyBytes",
      "overflowExcessBytes",
      "request",
      "response",
      "responseClass",
      "version",
    ]);
    expect(lp.responseClass).toBe("RPC_BASE64_ACCOUNTS");
    expect(readDoc(dir, F.exchanges.MINT_ACCOUNT).responseClass).toBe("RPC_JSON_PARSED_ACCOUNT");
    const accounts = readDoc(dir, F.lpAccounts);
    expect(accounts.lpComponent).toBe("EXCHANGE");
    expect(accounts.contextSlot).toBe(SLOT);
    expect(accounts.accounts.map((a: Doc) => [a.position, a.requestedAddress, a.state])).toEqual([
      ["POOL", POOL, "AVAILABLE"],
      ["VAULT0", VAULT0, "AVAILABLE"],
      ["VAULT1", VAULT1, "AVAILABLE"],
      ["LP_MINT", LP_MINT, "AVAILABLE"],
    ]);
    const report = readDoc(dir, F.report);
    expect(report.payloads).toEqual({ original: 6, redacted: 0, withheld: 0, notCaptured: 0 });
    expect(report.recomputation).toEqual({ status: "NOT_EVALUATED_AT_SEALING" });
    const manifest = readDoc(dir, F.manifest);
    expect(manifest.files.map((f: Doc) => f.path)).toEqual([
      "exchanges/bundler.json",
      "exchanges/lp-batch.json",
      "exchanges/mint-account.json",
      "exchanges/rugcheck.json",
      "lp-accounts.json",
      "report.json",
      "runtime-claims.json",
      "security-plan.json",
      "session-ledger.json",
    ]);
    expect(result.manifestSha256).toBe(sha(readFileSync(filePath(dir, F.manifest))));
  });

  it("SE02 refuses invalid input before any directory exists", async () => {
    const evidence = evidenceOf();
    const claim = await runtime(evidence);
    const refusal = (mutate: (input: Doc) => void, wrap?: (input: Doc) => unknown) => {
      const input = sealInput(evidence, claim);
      mutate(input);
      const result = sealCpmmSecurityEvidence(
        (wrap ? wrap(input) : input) as SealCpmmSecurityEvidenceInput,
      );
      expect(existsSync(path.join(input.projectRoot, "data"))).toBe(false);
      return result.ok ? "SEALED" : result.code;
    };
    expect(refusal((i) => delete i.evidence)).toBe("SEAL_REFUSED:INPUT_INVALID");
    expect(
      refusal((i) => {
        i.extra = 1;
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
    let getterReads = 0;
    expect(
      refusal((i) =>
        Object.defineProperty(i, "bundleId", {
          enumerable: true,
          get: () => {
            getterReads++;
            return "x";
          },
        }),
      ),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:UNSUPPORTED_STRUCTURE");
    expect(getterReads).toBe(0);
    expect(
      refusal(
        () => undefined,
        (i) => new Proxy(i, {}),
      ),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:UNSUPPORTED_STRUCTURE");
    expect(
      refusal((i) => {
        i.target.toJSON = () => ({});
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:UNSUPPORTED_STRUCTURE");
    expect(
      refusal((i) => {
        const target = Object.create({ inherited: 1 }) as Doc;
        target.poolAddress = POOL;
        target.candidateMint = CANDIDATE;
        i.target = target;
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:UNSUPPORTED_STRUCTURE");
    expect(
      refusal((i) => {
        i.evidence = {
          ...i.evidence,
          rugCheck: { ...i.evidence.rugCheck, body: new Uint8Array(new SharedArrayBuffer(8)) },
        };
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:UNSUPPORTED_STRUCTURE");
    expect(
      refusal((i) => {
        i.evidence = {
          ...i.evidence,
          lp: { ...i.evidence.lp, requestBody: "x".repeat(70_000) },
        };
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:STRUCTURE_LIMIT");
    expect(
      refusal((i) => {
        let nested: Doc = {};
        for (let k = 0; k < 40; k++) nested = { nested };
        i.runtimeResult = nested;
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID:STRUCTURE_LIMIT");
    for (const bundleId of ["", ".", "..", "../x", "a/b", "con", "COM1.json", "x".repeat(65)]) {
      expect(
        refusal((i) => {
          i.bundleId = bundleId;
        }),
      ).toBe("SEAL_REFUSED:INPUT_INVALID");
    }
    expect(
      refusal((i) => {
        i.projectRoot = "relative/root";
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
    expect(
      refusal((i) => {
        i.target = { poolAddress: POOL, candidateMint: "bad" };
      }),
    ).toMatch(/^SEAL_REFUSED:EVALUATION_INPUT_INVALID:/);
    expect(
      refusal((i) => {
        i.target = { poolAddress: "bad", candidateMint: CANDIDATE };
      }),
    ).toMatch(/^SEAL_REFUSED:EVALUATION_INPUT_INVALID:/);
    expect(
      refusal((i) => {
        i.decisionTimeMs = 0;
      }),
    ).toMatch(/^SEAL_REFUSED:EVALUATION_INPUT_INVALID:/);
    expect(
      refusal((i) => {
        i.decisionTimeMs = 1.5;
      }),
    ).toMatch(/^SEAL_REFUSED:EVALUATION_INPUT_INVALID:/);
    expect(
      refusal((i) => {
        i.decisionTimeMs = Number.NaN;
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
    expect(
      refusal((i) => {
        i.minimumContextSlot = -1;
      }),
    ).toMatch(/^SEAL_REFUSED:EVALUATION_INPUT_INVALID:/);
    for (const lanes of [
      { ...LANES, RUGCHECK: { pacingMs: 0, maxResponseBytes: 1 } },
      { ...LANES, RUGCHECK: { pacingMs: 1, maxResponseBytes: 1.5 } },
      { ...LANES, SOLANA_RPC: { pacingMs: 2_499, maxResponseBytes: 65_536 } },
    ]) {
      expect(
        refusal((i) => {
          i.sessionLanes = lanes;
        }),
      ).toBe("SEAL_REFUSED:SESSION_LIMITS_INVALID");
    }
    expect(
      refusal((i) => {
        i.sessionLanes = { ...LANES, EXTRA: LANES.RUGCHECK };
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
    expect(
      refusal((i) => {
        i.componentVersions = { ...VERSIONS, sanitizer: "main" };
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
    expect(
      refusal((i) => {
        i.credentials = { urls: [], additional: [] };
      }),
    ).toBe("SEAL_REFUSED:CREDENTIAL_INPUT_INVALID");
    expect(
      refusal((i) => {
        i.credentials = { urls: [], additional: ["short"] };
      }),
    ).toBe("SEAL_REFUSED:CREDENTIAL_INPUT_INVALID");
    expect(
      refusal((i) => {
        i.ledger = [];
      }),
    ).toBe("SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:OWNED_ENTRY_MISSING");
    expect(
      refusal((i) => {
        i.ledger = [other(1, "DEXSCREENER", D - 20_000, D - 19_000)];
      }),
    ).toBe("SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:OWNED_ENTRY_DIFFERENT");
    expect(
      refusal((i) => {
        i.ledger = (i.ledger as Doc[]).slice(1);
      }),
    ).toBe("SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:NOT_FROM_SEQ_1");
    expect(
      refusal((i) => {
        i.ledger = [...(i.ledger as Doc[]), { ...(i.ledger as Doc[])[3], seq: 5, x: 1 }];
      }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
  });

  it("SE03 ownership: missing, duplicated or different entries, labels, unclaimed dispatches", async () => {
    const refusal = (evidence: CpmmSecurityRawEvidence, ledger?: PaperRequestLedgerEntry[]) => {
      const input = sealInput(evidence, null);
      if (ledger) input.ledger = ledger;
      const result = sealCpmmSecurityEvidence(input);
      return result.ok ? "SEALED" : result.code;
    };
    const evidence = evidenceOf();
    const ledger = ledgerOf(evidence);
    expect(
      refusal(
        evidence,
        ledger.filter((e) => e.seq !== 2),
      ),
    ).toBe("SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:OWNED_ENTRY_MISSING");
    expect(refusal(evidence, [...ledger.slice(0, 2), ledger[1]!, ...ledger.slice(2)])).toBe(
      "SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:SEQ_DUPLICATED",
    );
    expect(
      refusal(
        evidence,
        ledger.map((e) => (e.seq === 3 ? { ...e, httpStatus: 201 } : e)),
      ),
    ).toBe("SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:OWNED_ENTRY_DIFFERENT");
    expect(refusal(evidenceOf({ rugCheck: ex("RUGCHECK", { owner: "FLOW" }) }))).toBe(
      "SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:OWNER_INVALID",
    );
    expect(refusal(evidenceOf({ rugCheck: ex("RUGCHECK", { lane: "SOLANA_TRACKER" }) }))).toBe(
      "SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:LANE_INVALID",
    );
    expect(refusal(evidenceOf({ rugCheck: ex("RUGCHECK", { purpose: "RUGCHECK_OTHER" }) }))).toBe(
      "SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:PURPOSE_INVALID",
    );
    const absentRug = evidenceOf({ rugCheck: { absent: "DECLINED" } });
    expect(
      refusal(absentRug, [
        ...ledgerOf(absentRug),
        other(5, "RUGCHECK", D - 1_000, D - 900, {
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.RUGCHECK,
        }),
      ]),
    ).toBe("SEAL_REFUSED:LEDGER_SNAPSHOT_INVALID:UNCLAIMED_SECURITY_DISPATCH");
    // Unrelated entries are projected to the minimal fields.
    const { dir } = await sealed({
      evidence,
      claim: null,
      unrelated: [other(5, "DEXSCREENER", D - 1_000, D - 900, { requestedIdentity: "SPOT_X" })],
    });
    const unrelated = (readDoc(dir, F.ledger).entries as Doc[]).find((e) => e.seq === 5);
    expect(Object.keys(unrelated).sort()).toEqual([
      "completedAtMs",
      "dispatchedAtMs",
      "lane",
      "owner",
      "ownership",
      "purpose",
      "seq",
    ]);
    expect(readDoc(dir, F.ledger).counts.byOwner).toEqual({ FLOW: 1, SECURITY: 4 });
  });

  it("SE04 request structure: non-canonical bodies refused; GET descriptors fixed; no URL input", async () => {
    const refusal = (slots: Slots) => {
      const result = sealCpmmSecurityEvidence(sealInput(evidenceOf(slots), null));
      return result.ok ? "SEALED" : result.code;
    };
    const lpBodies = [
      JSON.stringify({
        id: LP_ID,
        jsonrpc: "2.0",
        method: "getMultipleAccounts",
        params: [lpKeys(), { commitment: "confirmed", encoding: "base64", minContextSlot: FLOOR }],
      }),
      lpRequest(LP_ID, lpKeys()).replace('"base64"', '"base58"'),
      lpRequest(LP_ID, lpKeys()).replace('"confirmed"', '"finalized"'),
      lpRequest(LP_ID, lpKeys(), FLOOR - 1),
      lpRequest(LP_ID + 1, lpKeys()),
      lpRequest(LP_ID, [POOL, VAULT0, VAULT1]),
      `${lpRequest(LP_ID, lpKeys())} `,
    ];
    for (const requestBody of lpBodies) {
      expect(refusal({ lp: ex("LP_BATCH", { requestBody }) })).toBe(
        "SEAL_REFUSED:REQUEST_STRUCTURE_INVALID:LP_BATCH",
      );
    }
    for (const requestBody of [
      mintRequest(MINT_ID, CANDIDATE).replace('"jsonParsed"', '"base64"'),
      mintRequest(MINT_ID + 1, CANDIDATE),
      JSON.stringify({
        jsonrpc: "2.0",
        id: MINT_ID,
        method: "getAccountInfo",
        params: [CANDIDATE],
      }),
    ]) {
      expect(refusal({ mintAccount: ex("MINT_ACCOUNT", { requestBody }) })).toBe(
        "SEAL_REFUSED:REQUEST_STRUCTURE_INVALID:MINT_ACCOUNT",
      );
    }
    expect(refusal({ lp: ex("LP_BATCH", { jsonRpcId: null }) })).toBe(
      "SEAL_REFUSED:REQUEST_STRUCTURE_INVALID:LP_BATCH",
    );
    expect(refusal({ rugCheck: ex("RUGCHECK", { requestBody: "{}" }) })).toBe(
      "SEAL_REFUSED:REQUEST_STRUCTURE_INVALID:RUGCHECK",
    );
    expect(
      refusal({ rugCheck: { ...ex("RUGCHECK"), url: RPC_URL } as CpmmSecurityRawExchange }),
    ).toBe("SEAL_REFUSED:INPUT_INVALID");
    // A string JSON-RPC id is canonical too.
    expect(
      refusal({
        lp: ex("LP_BATCH", { jsonRpcId: "lp-1", requestBody: lpRequest("lp-1", lpKeys()) }),
      }),
    ).toBe("SEALED");
    const { dir } = await sealOnly(evidenceOf());
    expect(readDoc(dir, F.exchanges.RUGCHECK).request).toEqual({
      kind: "GET",
      method: "GET",
      endpointLabel: "RUGCHECK_API",
      pathTemplate: "/v1/tokens/{mint}/report",
    });
    expect(readDoc(dir, F.exchanges.BUNDLER).request).toEqual({
      kind: "GET",
      method: "GET",
      endpointLabel: "SOLANA_TRACKER_API",
      pathTemplate: "/tokens/{mint}/bundlers",
    });
  });

  it("SE05 transport refusals T1-T7, each alone, on original counts", () => {
    const refusal = (slots: Slots, lanes: Doc = LANES) => {
      const input = sealInput(evidenceOf(slots), null);
      input.sessionLanes = lanes;
      const result = sealCpmmSecurityEvidence(input);
      return result.ok ? "SEALED" : result.code;
    };
    const rug = (o: ExchangeOptions) => ({ rugCheck: ex("RUGCHECK", o) });
    for (const max of [0, -1, 1.5, 2 ** 53]) {
      expect(refusal(rug({ maxResponseBytes: max }))).toBe(
        "SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T1",
      );
    }
    expect(refusal(rug({ maxResponseBytes: 65_537 }))).toBe(
      "SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T1",
    );
    const body = defaultBody("RUGCHECK");
    // T3 boundary: observed equal to the limit passes; one byte over refuses.
    expect(refusal(rug({ maxResponseBytes: body.length }))).toBe("SEALED");
    expect(refusal(rug({ maxResponseBytes: body.length - 1 }))).toBe(
      "SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T3",
    );
    for (const o of [
      { observedBodyBytes: body.length + 1 },
      { observedBodyBytes: null },
      { bodyComplete: false },
      { httpStatus: null },
      { error: "SOMETHING" },
    ] satisfies ExchangeOptions[]) {
      expect(refusal(rug(o))).toBe("SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T3");
    }
    const full = defaultBody("BUNDLER");
    expect(refusal({ bundler: overflow("BUNDLER", full, 100) })).toBe("SEALED");
    for (const o of [
      { body: full.subarray(0, 99) },
      { body: full.subarray(0, 101) },
      { observedBodyBytes: 100 },
      { bodyComplete: true },
      { error: "OTHER_ERROR" },
      { httpStatus: null },
    ] satisfies ExchangeOptions[]) {
      expect(refusal({ bundler: overflow("BUNDLER", full, 100, o) })).toBe(
        "SEAL_REFUSED:TRANSPORT_INVALID:BUNDLER:T4",
      );
    }
    expect(refusal({ mintAccount: ex("MINT_ACCOUNT", { body: null }) })).toBe("SEALED");
    for (const o of [
      { bodyState: "NOT_READ", body: Buffer.from("{}"), observedBodyBytes: null },
      { body: null, observedBodyBytes: 0 },
      { body: null, error: null },
      { body: null, bodyComplete: true },
    ] satisfies ExchangeOptions[]) {
      expect(refusal({ mintAccount: ex("MINT_ACCOUNT", o) })).toBe(
        "SEAL_REFUSED:TRANSPORT_INVALID:MINT_ACCOUNT:T5",
      );
    }
    // T6 (decision 1): an observed exchange has a valid, non-null completion time.
    expect(refusal(rug({ completedAtMs: null }))).toBe(
      "SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T6",
    );
    for (const status of [99, 600, 200.5]) {
      expect(refusal(rug({ httpStatus: status }))).toMatch(
        /^SEAL_REFUSED:(TRANSPORT_INVALID:RUGCHECK:T7|INPUT_INVALID)$/,
      );
    }
    expect(refusal(rug({ httpStatus: 600 }))).toBe("SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T7");
    expect(refusal(rug({ bodyState: "DONE" as "COMPLETE" }))).toBe(
      "SEAL_REFUSED:TRANSPORT_INVALID:RUGCHECK:T2",
    );
  });

  it("SE06 original counts: a redacted body longer than the original still passes T3", async () => {
    // `SKEY01` (6 characters) is replaced by `[REDACTED]` (10 characters).
    const body = json(rugCheckPayload({ note: `marker ${SHORT_KEY} marker` }));
    const { dir } = await sealed({
      evidence: evidenceOf({ rugCheck: ex("RUGCHECK", { body, maxResponseBytes: body.length }) }),
    });
    const doc = readDoc(dir, F.exchanges.RUGCHECK);
    expect(doc.response.state).toBe("REDACTED");
    expect(doc.response.originalBytes).toBe(body.length);
    expect(doc.response.storedBytes).toBeGreaterThan(doc.maxResponseBytes);
    const v = await verify(dir);
    expect(v.transport.contradictions).toEqual([]);
    expect(v.scoped.status).toBe("ESTABLISHED");
  });

  it("SE07 identity and chronology contradictions and missing timing are sealed, not refused", async () => {
    const cases: { slots: Slots; unrelated?: PaperRequestLedgerEntry[] }[] = [
      { slots: { lp: ex("LP_BATCH", { requestedIdentity: CANDIDATE }) } },
      { slots: { mintAccount: ex("MINT_ACCOUNT", { requestedIdentity: OTHER_MINT }) } },
      { slots: { mintAccount: ex("MINT_ACCOUNT", { dispatchedAtMs: D - 8_000 }) } },
      { slots: { mintAccount: ex("MINT_ACCOUNT", { dispatchedAtMs: D - 8_700 }) } },
      { slots: { mintAccount: ex("MINT_ACCOUNT", { completedAtMs: D - 6_100 }) } },
      { slots: { bundler: ex("BUNDLER", { seq: 5 }) } },
      {
        slots: {
          lp: ex("LP_BATCH", { seq: 2 }),
          mintAccount: ex("MINT_ACCOUNT", { seq: 3 }),
          rugCheck: ex("RUGCHECK", { seq: 4 }),
          bundler: ex("BUNDLER", { seq: 5 }),
        },
        unrelated: [other(1, "SOLANA_RPC", D - 12_000, null)],
      },
    ];
    for (const c of cases) {
      const evidence = evidenceOf(c.slots);
      const input = sealInput(evidence, null, { unrelated: c.unrelated });
      const result = sealCpmmSecurityEvidence(input);
      expect(result.ok).toBe(true);
    }
  });

  it("SE08 credentials are redacted; residue anywhere refuses with nothing written", async () => {
    const leak = (text: string) => json(rugCheckPayload({ note: text }));
    for (const text of [`pre ${PROVIDER_KEY} post`, `pre ${RPC_KEY}`, RPC_URL]) {
      const { dir } = await sealOnly(
        evidenceOf({ rugCheck: ex("RUGCHECK", { body: leak(text) }) }),
      );
      expect(handling(dir, "RUGCHECK")).toEqual(["REDACTED", "REDACTED"]);
      const all = allBundleText(dir);
      expect(all).not.toContain(PROVIDER_KEY);
      expect(all).not.toContain(RPC_KEY);
    }
    // Escaped forms inside JSON strings.
    const escaped = Buffer.from(
      JSON.stringify(rugCheckPayload({ note: "X" })).replace(
        '"note":"X"',
        `"note":"\\u0053YNTHPROVIDERKEY987654"`,
      ),
    );
    const escapedDir = (await sealOnly(evidenceOf({ rugCheck: ex("RUGCHECK", { body: escaped }) })))
      .dir;
    expect(handling(escapedDir, "RUGCHECK")[1]).not.toBe("ORIGINAL");
    // Case variants are detected (redacted or withheld, never retained).
    const folded = (
      await sealOnly(
        evidenceOf({ rugCheck: ex("RUGCHECK", { body: leak(PROVIDER_KEY.toLowerCase()) }) }),
      )
    ).dir;
    expect(handling(folded, "RUGCHECK")[1]).not.toBe("ORIGINAL");
    // A credential in a JSON-RPC request body (the mint parameter) is redacted.
    const requestLeak = (
      await sealOnly(
        evidenceOf({
          mintAccount: ex("MINT_ACCOUNT", { requestBody: mintRequest(MINT_ID, `x${RPC_KEY}x`) }),
        }),
      )
    ).dir;
    expect(readDoc(requestLeak, F.exchanges.MINT_ACCOUNT).request.body.state).toBe("REDACTED");
    // A request that is not ORIGINAL makes the whole component unavailable (PARTIAL basis).
    const requestLeakVerified = await verify(requestLeak);
    expect(requestLeakVerified.retention.status).toBe("LIMITED");
    expect(componentOf(requestLeakVerified, "MINT_ACCOUNT").basis).toBe("PARTIAL");
    expect(reconstructCpmmSecurityRawEvidence(requestLeak)!.requestUnavailable).toEqual([
      "MINT_ACCOUNT",
    ]);
    expect(allBundleText(requestLeak)).not.toContain(RPC_KEY);
    // Residue in a rendered metadata file (here the ledger, through a string JSON-RPC id).
    const id = `id-${RPC_KEY}`;
    const residue = sealInput(
      evidenceOf({ lp: ex("LP_BATCH", { jsonRpcId: id, requestBody: lpRequest(id, lpKeys()) }) }),
      null,
    );
    expect(sealCpmmSecurityEvidence(residue)).toEqual({
      ok: false,
      code: "SEAL_REFUSED:RESIDUAL_CREDENTIAL",
    });
    expect(existsSync(path.join(residue.projectRoot, "data"))).toBe(false);
    const residueIdentity = sealInput(
      evidenceOf({ bundler: ex("BUNDLER", { requestedIdentity: PROVIDER_KEY }) }),
      null,
    );
    expect(sealCpmmSecurityEvidence(residueIdentity)).toEqual({
      ok: false,
      code: "SEAL_REFUSED:RESIDUAL_CREDENTIAL",
    });
    // No URL, header, path, environment value or exception text in any sealed byte.
    const { dir } = await sealed();
    const all = allBundleText(dir);
    for (const forbidden of [
      "rpc.synthetic.test",
      "https://",
      "x-api-key",
      "content-type",
      `/v1/tokens/${CANDIDATE}/report`,
      `/tokens/${CANDIDATE}/bundlers`,
      "Error:",
      "    at ",
      tmpdir(),
    ]) {
      expect(all).not.toContain(forbidden);
    }
  });

  it("SE09 LP opaque bytes: any decoded credential or non-canonical base64 withholds the whole response", async () => {
    const credentialBytes = Buffer.from(`ab${RPC_KEY}cd`);
    for (let position = 0; position < 4; position++) {
      const response = lpResponse();
      response.result.value[position].data = [credentialBytes.toString("base64"), "base64"];
      const { dir } = await sealOnly(evidenceOf({ lp: ex("LP_BATCH", { body: json(response) }) }));
      expect(handling(dir, "LP_BATCH")).toEqual(["WITHHELD_DECODED_CREDENTIAL", "WITHHELD"]);
      expect(readDoc(dir, F.lpAccounts).accounts.map((a: Doc) => a.reason)).toEqual(
        Array(4).fill("RESPONSE_NOT_RETAINED_ORIGINAL"),
      );
    }
    const errorEnvelope = {
      jsonrpc: "2.0",
      id: LP_ID,
      error: { code: -32_000, message: "m", data: [credentialBytes.toString("base64"), "base64"] },
    };
    const unexpected = lpResponse();
    unexpected.result.value.push(account(credentialBytes, SPL_TOKEN));
    const nonCanonical = lpResponse();
    nonCanonical.result.value[2].data = ["QUJ=", "base64"];
    const cases: [Doc, string][] = [
      [errorEnvelope, "WITHHELD_DECODED_CREDENTIAL"],
      [unexpected, "WITHHELD_DECODED_CREDENTIAL"],
      [nonCanonical, "WITHHELD_OPAQUE_ENCODING"],
    ];
    for (const [response, expected] of cases) {
      const { dir } = await sealOnly(evidenceOf({ lp: ex("LP_BATCH", { body: json(response) }) }));
      expect(handling(dir, "LP_BATCH")).toEqual([expected, "WITHHELD"]);
      expect(allBundleText(dir)).not.toContain(credentialBytes.toString("base64"));
    }
  });

  it("SE09 a redaction that breaks an encoded tuple is caught by the post-redaction rescan", async () => {
    // An allowed synthetic credential equal to an encoding label. The mint's clean base64
    // fallback tuple passes the first structural pass, then the sanitizer redacts its label, so
    // `result.value.data` is no longer a tuple: only the rescan of the redacted document sees
    // that, and it withholds the whole response. (No LP exchange: its fixed response-class label
    // contains the same word, so the residue scan would refuse the seal before this matters.)
    const label = "base64";
    const response = mintResponse();
    response.result.value.data = [mintBytes(1n).toString("base64"), label];
    const evidence = evidenceOf({
      lp: { absent: "NOT_REQUESTED" },
      mintAccount: ex("MINT_ACCOUNT", { seq: 1, body: json(response) }),
      rugCheck: ex("RUGCHECK", { seq: 2 }),
      bundler: ex("BUNDLER", { seq: 3 }),
    });
    const withLabel = sealCpmmSecurityEvidence(
      sealInput(evidence, null, {
        credentials: {
          urls: [...CREDENTIALS.urls],
          additional: [...CREDENTIALS.additional, label],
        },
      }),
    );
    if (!withLabel.ok) throw new Error(`seal refused: ${withLabel.code}`);
    expect(handling(withLabel.outDir, "MINT_ACCOUNT")).toEqual([
      "WITHHELD_OPAQUE_SHAPE",
      "WITHHELD",
    ]);
    expect(allBundleText(withLabel.outDir).toLowerCase()).not.toContain(label);
    // Control: without that credential the same response is retained unchanged.
    const control = sealCpmmSecurityEvidence(sealInput(evidence, null));
    if (!control.ok) throw new Error(`seal refused: ${control.code}`);
    expect(handling(control.outDir, "MINT_ACCOUNT")).toEqual(["RETAINED", "ORIGINAL"]);
  });

  it("SE10 mint transparent: clean SPL Token and Token-2022 mints are retained; parsed credentials redacted", async () => {
    const token2022 = mintResponse({ owner: TOKEN_2022 });
    token2022.result.value.data.parsed.info.extensions = [
      {
        extension: "transferFeeConfig",
        state: {
          newerTransferFee: { epoch: 600, maximumFee: 0, transferFeeBasisPoints: 0 },
          withheldAmount: 0,
        },
      },
    ];
    const spl = await sealed();
    expect(handling(spl.dir, "MINT_ACCOUNT")).toEqual(["RETAINED", "ORIGINAL"]);
    const t22 = await sealed({
      evidence: evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { body: json(token2022) }) }),
    });
    expect(handling(t22.dir, "MINT_ACCOUNT")).toEqual(["RETAINED", "ORIGINAL"]);
    const v = await verify(t22.dir);
    expect(componentOf(v, "MINT_ACCOUNT")).toMatchObject({ status: "REPRODUCED", basis: "FULL" });
    expect(v.recomputation.recomputed!.tokenProgram.code).toBe("UNSUPPORTED_TOKEN_PROGRAM");
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", lpAndAuthoritiesSatisfied: false });
    const leaked = mintResponse({ info: { name: `name ${PROVIDER_KEY}` } });
    const leak = await sealOnly(
      evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { body: json(leaked) }) }),
    );
    expect(handling(leak.dir, "MINT_ACCOUNT")).toEqual(["REDACTED", "REDACTED"]);
  });

  it("SE11 mint opaque positions", async () => {
    const credentialBytes = Buffer.from(`ab${RPC_KEY}cd`);
    const at = (edit: (r: Doc) => void) => {
      const response = mintResponse();
      edit(response);
      return evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { body: json(response) }) });
    };
    const cases: [CpmmSecurityRawEvidence, [string, string]][] = [
      [
        at((r) => (r.result.value.data = [mintBytes(1n).toString("base64"), "base64"])),
        ["RETAINED", "ORIGINAL"],
      ],
      [
        at((r) => (r.result.value.data = [credentialBytes.toString("base64"), "base64"])),
        ["WITHHELD_DECODED_CREDENTIAL", "WITHHELD"],
      ],
      [
        at(
          (r) =>
            (r.result.value.data.parsed.info.extra = [
              credentialBytes.toString("base64"),
              "base64",
            ]),
        ),
        ["WITHHELD_DECODED_CREDENTIAL", "WITHHELD"],
      ],
      [
        at((r) => (r.result.value.data = [base58(mintBytes(1n)), "base58"])),
        ["WITHHELD_OPAQUE_ENCODING", "WITHHELD"],
      ],
      [
        at((r) => (r.result.value.data = ["KLUv/QBYAQAA", "base64+zstd"])),
        ["WITHHELD_OPAQUE_ENCODING", "WITHHELD"],
      ],
      [at((r) => (r.result.value.data = "AAAA")), ["WITHHELD_OPAQUE_SHAPE", "WITHHELD"]],
      [
        at((r) => (r.result.value.data = { program: "spl-token", parsed: {}, space: 82, x: 1 })),
        ["WITHHELD_OPAQUE_SHAPE", "WITHHELD"],
      ],
      [at((r) => (r.result.context.data = { n: 1 })), ["WITHHELD_OPAQUE_SHAPE", "WITHHELD"]],
      [
        at((r) => (r.result.value.data.parsed.info.data = { n: 1 })),
        ["WITHHELD_OPAQUE_SHAPE", "WITHHELD"],
      ],
    ];
    for (const [evidence, expected] of cases) {
      const { dir } = await sealOnly(evidence);
      expect(handling(dir, "MINT_ACCOUNT")).toEqual(expected);
    }
    // A clean base64 fallback is retained, and Stage 4a refuses it as a negative result.
    const fallback = cases[0]![0];
    const { dir } = await sealed({ evidence: fallback });
    const v = await verify(dir);
    expect(componentOf(v, "MINT_ACCOUNT")).toMatchObject({ status: "REPRODUCED", basis: "FULL" });
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", lpAndAuthoritiesSatisfied: false });
  });

  it("SE12 error envelopes: numeric-only error.data is transparent; its keys are still scanned", async () => {
    const envelope = (component: "LP_BATCH" | "MINT_ACCOUNT", error: Doc) =>
      json({ jsonrpc: "2.0", id: component === "LP_BATCH" ? LP_ID : MINT_ID, error });
    const numeric = {
      code: -32_016,
      message: "Minimum context slot has not been reached",
      data: { contextSlot: 123, retry: true, hint: null },
    };
    for (const component of ["LP_BATCH", "MINT_ACCOUNT"] as const) {
      const slot = component === "LP_BATCH" ? "lp" : "mintAccount";
      const run = async (error: Doc) =>
        handling(
          (
            await sealOnly(
              evidenceOf({ [slot]: ex(component, { body: envelope(component, error) }) }),
            )
          ).dir,
          component,
        );
      expect(await run(numeric)).toEqual(["RETAINED", "ORIGINAL"]);
      expect(await run({ ...numeric, data: "text" })).toEqual([
        "WITHHELD_OPAQUE_SHAPE",
        "WITHHELD",
      ]);
      expect(await run({ ...numeric, data: { nested: { n: 1 } } })).toEqual([
        "WITHHELD_OPAQUE_SHAPE",
        "WITHHELD",
      ]);
      expect(await run({ ...numeric, data: { list: [1] } })).toEqual([
        "WITHHELD_OPAQUE_SHAPE",
        "WITHHELD",
      ]);
      expect(await run({ ...numeric, data: [b64(`ab${RPC_KEY}cd`), "base64"] })).toEqual([
        "WITHHELD_DECODED_CREDENTIAL",
        "WITHHELD",
      ]);
      expect(await run({ ...numeric, data: [b64("clean error bytes"), "base64"] })).toEqual([
        "RETAINED",
        "ORIGINAL",
      ]);
      expect(await run({ ...numeric, data: ["AAAA", "base58"] })).toEqual([
        "WITHHELD_OPAQUE_ENCODING",
        "WITHHELD",
      ]);
      // N1: keys of a numeric-only object are still sanitized and base64-scanned.
      expect(await run({ ...numeric, data: { [b64(`k ${PROVIDER_KEY}`)]: 1 } })).toEqual([
        "WITHHELD_BASE64_STRING_CREDENTIAL",
        "WITHHELD",
      ]);
      expect((await run({ ...numeric, data: { [`k ${PROVIDER_KEY}`]: 1 } }))[1]).not.toBe(
        "ORIGINAL",
      );
      // No other part of an error envelope is exempt.
      expect(await run({ ...numeric, details: { data: { n: 1 } } })).toEqual([
        "WITHHELD_OPAQUE_SHAPE",
        "WITHHELD",
      ]);
      expect(await run({ ...numeric, message: `m ${PROVIDER_KEY}` })).toEqual([
        "REDACTED",
        "REDACTED",
      ]);
    }
  });

  it("SE13 the bounded canonical-base64 string scan", async () => {
    const rug = async (payload: Doc, max = 65_536, lanes: Doc = LANES) => {
      const evidence = evidenceOf({
        rugCheck: ex("RUGCHECK", { body: json(payload), maxResponseBytes: max }),
      });
      const result = sealCpmmSecurityEvidence(sealInput(evidence, null, { sessionLanes: lanes }));
      if (!result.ok) throw new Error(`${result.code} (${JSON.stringify(payload).slice(0, 60)})`);
      return handling(result.outDir, "RUGCHECK");
    };
    expect(await rug(rugCheckPayload({ note: b64(`pre ${PROVIDER_KEY}`) }))).toEqual([
      "WITHHELD_BASE64_STRING_CREDENTIAL",
      "WITHHELD",
    ]);
    expect(await rug(rugCheckPayload({ [b64(`key ${RPC_KEY}`)]: 1 }))).toEqual([
      "WITHHELD_BASE64_STRING_CREDENTIAL",
      "WITHHELD",
    ]);
    const randomLike = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37 + 11) % 256));
    expect(
      await rug(
        rugCheckPayload({ blob: b64(randomLike), holder: POOL, other: SYNTHETIC_ACTIVE_AUTHORITY }),
      ),
    ).toEqual(["RETAINED", "ORIGINAL"]);
    expect(POOL.length % 4).toBe(0);
    const many = Array.from({ length: 4_097 }, (_, i) => b64(`c${String(i).padStart(5, "0")}`));
    expect(many.every((s) => s.length >= 8)).toBe(true);
    expect(
      await rug(rugCheckPayload({ many }), 256_000, {
        ...LANES,
        RUGCHECK: { pacingMs: 1_000, maxResponseBytes: 256_000 },
      }),
    ).toEqual(["WITHHELD_SCAN_INCONCLUSIVE", "WITHHELD"]);
    expect(
      await rug(rugCheckPayload({ many: many.slice(0, 4_000) }), 256_000, {
        ...LANES,
        RUGCHECK: { pacingMs: 1_000, maxResponseBytes: 256_000 },
      }),
    ).toEqual(["RETAINED", "ORIGINAL"]);
    const big = 8 * 1024 * 1024;
    expect(
      await rug(rugCheckPayload({ blob: b64(Buffer.alloc(4 * 1024 * 1024 + 3, 1)) }), big, {
        ...LANES,
        RUGCHECK: { pacingMs: 1_000, maxResponseBytes: big },
      }),
    ).toEqual(["WITHHELD_SCAN_INCONCLUSIVE", "WITHHELD"]);
    // Decoded output is never decoded again by the string scan; any finding here is the sanitizer's.
    const double = await rug(rugCheckPayload({ note: b64(b64(`pre ${PROVIDER_KEY}`)) }));
    expect(double[0]).not.toBe("WITHHELD_BASE64_STRING_CREDENTIAL");
  });

  it("SE14 stated limitations: other text encodings of a credential are not detected", async () => {
    const bytes = Buffer.from(`~~~${PROVIDER_KEY}~`);
    const forms = [
      bytes.toString("base64url"),
      bytes.toString("base64").replace(/=+$/, ""),
      bytes.toString("hex"),
      base58(bytes),
      `prefix${bytes.toString("base64")}`,
    ];
    for (const note of forms) {
      const { dir } = await sealOnly(
        evidenceOf({ rugCheck: ex("RUGCHECK", { body: json(rugCheckPayload({ note })) }) }),
      );
      // Documented limitation (§10.3), not a pass: the response is retained.
      expect(handling(dir, "RUGCHECK")).toEqual(["RETAINED", "ORIGINAL"]);
    }
  });

  it("SE15 writes: existing directory, symbolic-link ancestor, injected failures, short write", async () => {
    const evidence = evidenceOf();
    const claim = await runtime(evidence);
    const first = sealInput(evidence, claim);
    expect(sealCpmmSecurityEvidence(first).ok).toBe(true);
    expect(sealCpmmSecurityEvidence(first)).toMatchObject({
      ok: false,
      code: "OUTPUT_DIRECTORY_EXISTS",
    });
    const root = newRoot();
    mkdirSync(path.join(root, "real"));
    let linked = true;
    try {
      symlinkSync(path.join(root, "real"), path.join(root, "link"), "junction");
    } catch {
      linked = false;
    }
    if (linked) {
      const viaLink = sealInput(evidence, claim, { projectRoot: path.join(root, "link") });
      expect(sealCpmmSecurityEvidence(viaLink)).toMatchObject({
        ok: false,
        code: "UNSAFE_DIRECTORY",
      });
      expect(readdirSync(path.join(root, "real"))).toEqual([]);
    }
    const total = 10;
    for (let failAt = 0; failAt < total; failAt++) {
      const input = sealInput(evidence, claim);
      let calls = 0;
      const result = sealCpmmSecurityEvidence(input, (fd, data) => {
        if (calls++ === failAt) throw new Error("injected");
        writeFileSync(fd, data);
      });
      expect(result).toMatchObject({ ok: false, code: "WRITE_FAILED" });
      if (result.ok) continue;
      expect(calls).toBe(failAt + 1);
      expect(result.filesWritten).toHaveLength(failAt);
      const manifest = path.join(result.outDir!, F.manifest);
      if (failAt < total - 1) expect(existsSync(manifest)).toBe(false);
      if (failAt === total - 1) expect(result.failedFile).toBe(F.manifest);
      else expect(typeof result.failedFile).toBe("string");
      expect((await verify(result.outDir!)).integrity.status).toBe("FAILED");
    }
    const short = sealInput(evidence, claim);
    const result = sealCpmmSecurityEvidence(short, (fd, data) =>
      writeFileSync(fd, data.subarray(0, Math.max(0, data.length - 1))),
    );
    expect(result).toMatchObject({ ok: false, code: "WRITE_FAILED", failedFile: F.plan });
    // Every file is created exclusively: an entry that appears in the new bundle directory while
    // sealing (here the manifest, planted during the first write) is never overwritten.
    const raced = sealInput(evidence, claim);
    const racedDir = path.join(
      raced.projectRoot,
      "data",
      "research",
      "cpmm-security",
      raced.bundleId,
    );
    let planted = false;
    const racedResult = sealCpmmSecurityEvidence(raced, (fd, data) => {
      if (!planted) {
        writeFileSync(path.join(racedDir, F.manifest), "planted");
        planted = true;
      }
      writeFileSync(fd, data);
    });
    expect(racedResult).toMatchObject({
      ok: false,
      code: "WRITE_FAILED",
      failedFile: F.manifest,
    });
    expect(readFileSync(path.join(racedDir, F.manifest), "utf8")).toBe("planted");
  });

  it("SE16 caller input is not mutated, frozen or re-read; the sealer never calls Stage 4a", async () => {
    const evidence = evidenceOf();
    const claim = await runtime(evidence);
    const input = sealInput(evidence, claim);
    const before = JSON.stringify(input);
    stage4aSpy.mockClear();
    const result = sealCpmmSecurityEvidence(input);
    expect(result.ok).toBe(true);
    expect(stage4aSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(input)).toBe(before);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.evidence)).toBe(false);
    expect(Object.isFrozen(input.ledger[0])).toBe(false);
    // Mutating the input after sealing changes nothing sealed.
    const lp = input.evidence.lp as Mutable<CpmmSecurityRawExchange>;
    (lp.body as Buffer)[0] = 0x20;
    (lp.entry as Mutable<PaperRequestLedgerEntry>).httpStatus = 500;
    const v = await verify(result.ok ? result.outDir : "");
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.scoped.status).toBe("ESTABLISHED");
    // Stale, misbound and refused evidence is sealed unchanged.
    for (const slots of [
      { lp: ex("LP_BATCH", { dispatchedAtMs: D - 20_000, completedAtMs: D - 19_000 }) },
      { mintAccount: ex("MINT_ACCOUNT", { requestedIdentity: OTHER_MINT }) },
      { rugCheck: ex("RUGCHECK", { httpStatus: 500 }) },
    ] satisfies Slots[]) {
      const ev = evidenceOf(slots);
      const { dir } = await sealed({ evidence: ev });
      for (const c of COMPONENTS) {
        expect(readDoc(dir, F.exchanges[c]).entry).toEqual(
          (ev[SLOT_KEY[c]] as CpmmSecurityRawExchange).entry,
        );
      }
    }
  });

  it("SE17 absent components, duplicates, a null claim and an invalid claim projection", async () => {
    const evidence = evidenceOf({
      lp: { absent: "NOT_REQUESTED" },
      mintAccount: ex("MINT_ACCOUNT", { seq: 1 }),
      rugCheck: ex("RUGCHECK", { seq: 2 }),
      bundler: { absent: "DECLINED" },
    });
    const { dir } = await sealed({ evidence });
    const plan = readDoc(dir, F.plan);
    expect(plan.components).toEqual({
      LP_BATCH: { presence: "ABSENT", reason: "NOT_REQUESTED" },
      MINT_ACCOUNT: { presence: "EXCHANGE" },
      RUGCHECK: { presence: "EXCHANGE" },
      BUNDLER: { presence: "ABSENT", reason: "DECLINED" },
    });
    expect(readdirSync(path.join(dir, "exchanges")).sort()).toEqual([
      "mint-account.json",
      "rugcheck.json",
    ]);
    expect(readDoc(dir, F.lpAccounts)).toMatchObject({ lpComponent: "ABSENT", accounts: [] });
    const noExchanges = await sealed({
      evidence: evidenceOf({
        lp: { absent: "DECLINED" },
        mintAccount: { absent: "DECLINED" },
        rugCheck: { absent: "NOT_REQUESTED" },
        bundler: { absent: "NOT_REQUESTED" },
      }),
    });
    expect(existsSync(path.join(noExchanges.dir, "exchanges"))).toBe(false);
    expect((await verify(noExchanges.dir)).integrity.status).toBe("VERIFIED");
    const duplicate = sealInput(
      evidenceOf({
        mintAccount: ex("MINT_ACCOUNT", { seq: 1, dispatchedAtMs: TIMES.LP_BATCH[0] }),
      }),
      null,
    );
    expect(sealCpmmSecurityEvidence(duplicate)).toEqual({
      ok: false,
      code: "SEAL_REFUSED:COMPONENT_DUPLICATED",
    });
    const twice = sealInput(evidenceOf(), null, {
      unrelated: [
        other(5, "RUGCHECK", D - 1_000, D - 900, {
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.RUGCHECK,
        }),
      ],
    });
    expect(sealCpmmSecurityEvidence(twice)).toEqual({
      ok: false,
      code: "SEAL_REFUSED:COMPONENT_DUPLICATED",
    });
    const nullClaim = await sealed({ claim: null });
    expect(readDoc(nullClaim.dir, F.runtimeClaims)).toEqual({
      kind: "CPMM_SECURITY_RUNTIME_CLAIMS",
      version: 1,
      claim: null,
      reason: "NOT_EVALUATED_BEFORE_SEAL",
    });
    for (const runtimeResult of [{}, { status: "X" }]) {
      expect(
        sealCpmmSecurityEvidence(
          sealInput(evidenceOf(), runtimeResult as unknown as CpmmPaperSecurityResult),
        ),
      ).toEqual({ ok: false, code: "SEAL_REFUSED:RUNTIME_CLAIM_INVALID" });
    }
  });
});

// =============================================================================================
// SV: verification
// =============================================================================================

describe("SV verification", () => {
  it("SV01 a genuine bundle verifies, reproduces in full and establishes the scoped result", async () => {
    const { dir, claim } = await sealed();
    const v = await verify(dir);
    expect(v.integrity).toEqual({ status: "VERIFIED", problems: [] });
    expect(v.retention.status).toBe("COMPLETE");
    expect(v.retention.ledger).toEqual({ owned: 4, unrelated: 0 });
    expect(v.transport).toEqual({ status: "EVALUATED", contradictions: [], missingTiming: [] });
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.recomputation.findings).toEqual([]);
    for (const c of COMPONENTS) {
      expect(componentOf(v, c)).toEqual({
        status: "REPRODUCED",
        basis: "FULL",
        findings: [],
        limitedFields: [],
      });
    }
    expect(v.recomputation.recomputed).toEqual(
      JSON.parse(JSON.stringify(projectCpmmSecurityRuntimeClaim(claim!))),
    );
    expect(v.scoped).toEqual({
      status: "ESTABLISHED",
      reasons: [],
      scope: "LP_AND_MINT_AUTHORITIES_ONLY",
      lp: { status: "QUALIFIED", code: null, satisfied: true, basis: "FULL" },
      mintAuthority: { status: "DISABLED", code: null, passed: true, basis: "FULL" },
      freezeAuthority: { status: "DISABLED", code: null, passed: true, basis: "FULL" },
      tokenProgram: { status: "SPL_TOKEN", code: null, passed: true, basis: "FULL" },
      slots: { lpContextSlot: SLOT, mintContextSlot: MINT_SLOT, slotCoherence: "NOT_CLAIMED" },
      lpAndAuthoritiesSatisfied: true,
      rugCheckRequirement: "UNDECIDED",
      bundlerRequirement: "UNDECIDED",
      securityRequirementsComplete: false,
      outstanding: ["RUGCHECK_REQUIREMENT_UNDECIDED", "BUNDLER_REQUIREMENT_UNDECIDED"],
    });
    expect(v.flags).toEqual(CPMM_SECURITY_EVIDENCE_FALSE_FLAGS);
    expect(Object.values(v.flags).every((f) => f === false)).toBe(true);
    expect(v.manifestSha256).toBe(sha(readFileSync(filePath(dir, F.manifest))));
  });

  it("SV02 integrity failures stop every later result", async () => {
    const files = [
      F.plan,
      F.ledger,
      F.lpAccounts,
      F.runtimeClaims,
      F.report,
      F.exchanges.LP_BATCH,
      F.exchanges.MINT_ACCOUNT,
      F.exchanges.RUGCHECK,
      F.exchanges.BUNDLER,
    ];
    const { dir: template } = await sealed();
    const copy = () => {
      const target = path.join(newRoot(), path.basename(template));
      mkdirSync(path.join(target, "exchanges"), { recursive: true });
      for (const rel of [...files, F.manifest]) {
        writeFileSync(filePath(target, rel), readFileSync(filePath(template, rel)));
      }
      return target;
    };
    const failure = async (dir: string) => {
      const v = await verify(dir);
      expect(v.integrity.status).toBe("FAILED");
      expect(v.retention.status).toBe("NOT_EVALUATED");
      expect(v.transport.status).toBe("NOT_EVALUATED");
      expect(v.recomputation.status).toBe("NOT_EVALUATED");
      expect(v.scoped).toMatchObject({ status: "NOT_ESTABLISHED", reasons: ["INTEGRITY_FAILED"] });
      return v.integrity.problems[0];
    };
    for (const rel of files) {
      const flipped = copy();
      const data = readFileSync(filePath(flipped, rel));
      data[10] = data[10]! ^ 0x01;
      writeFileSync(filePath(flipped, rel), data);
      expect(await failure(flipped)).toBe("FILE_HASH_MISMATCH");
      const grown = copy();
      writeFileSync(
        filePath(grown, rel),
        Buffer.concat([readFileSync(filePath(grown, rel)), Buffer.from(" ")]),
      );
      expect(await failure(grown)).toBe("FILE_SIZE_MISMATCH");
      const missing = copy();
      unlinkSync(filePath(missing, rel));
      expect(await failure(missing)).toBe("FILE_MISSING");
    }
    const flippedManifest = copy();
    const manifestBytes = readFileSync(filePath(flippedManifest, F.manifest));
    manifestBytes[0] = 0x5b;
    writeFileSync(filePath(flippedManifest, F.manifest), manifestBytes);
    expect(await failure(flippedManifest)).toMatch(/^(DOCUMENT_INVALID|MANIFEST_INVALID)$/);
    const missingManifest = copy();
    unlinkSync(filePath(missingManifest, F.manifest));
    expect(await failure(missingManifest)).toBe("FILE_MISSING");
    const extra = copy();
    writeFileSync(path.join(extra, "notes.txt"), "x");
    expect(await failure(extra)).toBe("EXTRA_ENTRY");
    const extraNested = copy();
    writeFileSync(path.join(extraNested, "exchanges", "extra.json"), "{}");
    expect(await failure(extraNested)).toBe("EXTRA_ENTRY");
    const junction = copy();
    const elsewhere = path.join(newRoot(), "exchanges");
    mkdirSync(elsewhere);
    for (const name of readdirSync(path.join(junction, "exchanges"))) {
      writeFileSync(
        path.join(elsewhere, name),
        readFileSync(path.join(junction, "exchanges", name)),
      );
    }
    rmSync(path.join(junction, "exchanges"), { recursive: true });
    let junctionMade = true;
    try {
      symlinkSync(elsewhere, path.join(junction, "exchanges"), "junction");
    } catch {
      junctionMade = false;
    }
    if (junctionMade) expect(await failure(junction)).toMatch(/^(UNSAFE_FILE|UNSAFE_DIRECTORY)$/);
    const fileLink = copy();
    let fileLinkMade = true;
    try {
      const target = path.join(newRoot(), "plan.json");
      writeFileSync(target, readFileSync(filePath(fileLink, F.plan)));
      unlinkSync(filePath(fileLink, F.plan));
      symlinkSync(target, filePath(fileLink, F.plan), "file");
    } catch {
      fileLinkMade = false;
    }
    if (fileLinkMade) expect(await failure(fileLink)).toMatch(/^UNSAFE_FILE$/);
    // Manifest key set, kind and version; plan and manifest disagreement (all re-hashed).
    const editManifest = async (edit: (m: Doc) => void) => {
      const dir = copy();
      const m = readDoc(dir, F.manifest);
      edit(m);
      writeDoc(dir, F.manifest, m);
      return failure(dir);
    };
    expect(await editManifest((m) => (m.extra = 1))).toBe("MANIFEST_INVALID");
    expect(await editManifest((m) => (m.kind = "OTHER"))).toBe("MANIFEST_INVALID");
    expect(await editManifest((m) => (m.version = 2))).toBe("MANIFEST_INVALID");
    // T3: schema 2 is recognized; a schema 1 plan relabelled 2 carries no policy.
    expect(await editManifest((m) => (m.evidenceSchemaVersion = 2))).toBe(
      "SECURITY_POLICY_UNRECOGNIZED",
    );
    // T3 revision 4: schema 3 is recognized too; a schema 1 plan relabelled 3 carries no policy.
    expect(await editManifest((m) => (m.evidenceSchemaVersion = 3))).toBe(
      "SECURITY_POLICY_UNRECOGNIZED",
    );
    expect(await editManifest((m) => (m.evidenceSchemaVersion = 4))).toBe("MANIFEST_INVALID");
    expect(await editManifest((m) => (m.componentVersions.sanitizer = "0000000"))).toBe(
      "PLAN_MANIFEST_VERSIONS_DISAGREE",
    );
    expect(await editManifest((m) => (m.evaluatorConstants = { other: 1 }))).toBe(
      "PLAN_MANIFEST_CONSTANTS_DISAGREE",
    );
    expect(await editManifest((m) => m.files.reverse())).toBe("MANIFEST_PATHS_INVALID");
    expect(await editManifest((m) => (m.bundleId = "other"))).toBe("MANIFEST_BUNDLE_ID_MISMATCH");
    const resealed = async (edits: Record<string, (d: Doc) => void>) => {
      const dir = copy();
      reseal(dir, edits);
      return failure(dir);
    };
    expect(await resealed({ [F.plan]: (p) => (p.extra = 1) })).toBe("PLAN_INVALID");
    expect(await resealed({ [F.plan]: (p) => (p.flags.admissionEligible = true) })).toBe(
      "PLAN_INVALID",
    );
    expect(await resealed({ [F.ledger]: (l) => (l.counts.byOwner.SECURITY = 5) })).toBe(
      "LEDGER_COUNTS_INVALID",
    );
    expect(
      await resealed({
        [F.exchanges.RUGCHECK]: (e) => (e.response.stored = `${e.response.stored} `),
      }),
    ).toBe("PAYLOAD_DIGEST_MISMATCH");
    expect(await resealed({ [F.exchanges.RUGCHECK]: (e) => (e.handling = "REDACTED") })).toBe(
      "EXCHANGE_HANDLING_INVALID",
    );
    expect(await resealed({ [F.report]: (r) => (r.payloads.original = 5) })).toBe(
      "REPORT_PAYLOADS_DISAGREE",
    );
    expect(
      await resealed({
        [F.plan]: (p) => (p.components.BUNDLER = { presence: "ABSENT", reason: "DECLINED" }),
      }),
    ).toBe("COMPONENT_FILES_DISAGREE");
    expect(
      await resealed({
        [F.exchanges.RUGCHECK]: (e) => (e.request.pathTemplate = `/v1/tokens/${CANDIDATE}/report`),
      }),
    ).toBe("EXCHANGE_REQUEST_INVALID");
    // An invalid path is refused before anything is read.
    expect(await failure(`relative/${path.basename(template)}`)).toBe("INVALID_BUNDLE_PATH");
  });

  it("SV03 a claim contradicted field by field is MISMATCH and blocks the scope", async () => {
    const { dir: template, claim } = await sealed();
    const genuine = JSON.parse(JSON.stringify(projectCpmmSecurityRuntimeClaim(claim!))) as Doc;
    const cases: [(c: Doc) => void, string, Component | null][] = [
      [(c) => (c.status = "OTHER"), "MISMATCH:CLAIM_STATUS", null],
      [(c) => (c.decisionTimeMs = D - 1), "MISMATCH:CLAIM_decisionTimeMs", null],
      [(c) => (c.lp.status = "BELOW_THRESHOLD"), "MISMATCH:CLAIM_LP.status", "LP_BATCH"],
      [(c) => (c.lp.code = "OTHER"), "MISMATCH:CLAIM_LP.code", "LP_BATCH"],
      [(c) => (c.lp.facts.burned = "1"), "MISMATCH:CLAIM_LP.facts", "LP_BATCH"],
      [(c) => c.lp.bindingCodes.push("X"), "MISMATCH:CLAIM_LP.bindingCodes", "LP_BATCH"],
      [(c) => (c.lp.provenance.contextSlot += 1), "MISMATCH:CLAIM_LP.provenance", "LP_BATCH"],
      [
        (c) => (c.mintAuthority.passed = false),
        "MISMATCH:CLAIM_MINT_AUTHORITY.passed",
        "MINT_ACCOUNT",
      ],
      [
        (c) => (c.freezeAuthority.status = "ACTIVE"),
        "MISMATCH:CLAIM_FREEZE_AUTHORITY.status",
        "MINT_ACCOUNT",
      ],
      [
        (c) => (c.mintAuthority.provenance.slot += 1),
        "MISMATCH:CLAIM_MINT_AUTHORITY.provenance",
        "MINT_ACCOUNT",
      ],
      [
        (c) => (c.tokenProgram.program = TOKEN_2022),
        "MISMATCH:CLAIM_TOKEN_PROGRAM.program",
        "MINT_ACCOUNT",
      ],
      [(c) => (c.rugCheck.available = false), "MISMATCH:CLAIM_RUGCHECK.available", "RUGCHECK"],
      [
        (c) => (c.bundler.provenance.dispatchedAtMs -= 1),
        "MISMATCH:CLAIM_BUNDLER.provenance",
        "BUNDLER",
      ],
      [
        (c) => (c.aggregate.lpAndAuthoritiesSatisfied = false),
        "MISMATCH:CLAIM_AGGREGATE.lpAndAuthoritiesSatisfied",
        null,
      ],
      [
        (c) => (c.aggregate.securityRequirementsComplete = true),
        "MISMATCH:CLAIM_AGGREGATE.securityRequirementsComplete",
        null,
      ],
    ];
    for (const [edit, finding, component] of cases) {
      const dir = path.join(newRoot(), path.basename(template));
      mkdirSync(path.join(dir, "exchanges"), { recursive: true });
      for (const name of readdirSync(template)) {
        if (name !== "exchanges")
          writeFileSync(path.join(dir, name), readFileSync(path.join(template, name)));
      }
      for (const name of readdirSync(path.join(template, "exchanges"))) {
        writeFileSync(
          path.join(dir, "exchanges", name),
          readFileSync(path.join(template, "exchanges", name)),
        );
      }
      reseal(dir, {
        [F.runtimeClaims]: (d) => {
          d.claim = JSON.parse(JSON.stringify(genuine));
          edit(d.claim);
        },
      });
      const v = await verify(dir);
      expect(v.integrity.status).toBe("VERIFIED");
      expect(v.recomputation.findings).toContain(finding);
      expect(v.recomputation.status).toBe("MISMATCH");
      if (component) expect(componentOf(v, component).status).toBe("MISMATCH");
      expect(v.scoped.status).toBe("NOT_ESTABLISHED");
      expect(v.scoped.reasons).toContain("CONTRADICTION");
      expect(v.scoped.lpAndAuthoritiesSatisfied).toBe(false);
      // Scoped values are the recomputed ones (equal to the genuine claim), never the edited claim.
      const part = (c: Doc, flag: "satisfied" | "passed") => ({
        status: c.status,
        code: c.code,
        [flag]: c[flag],
        basis: "FULL",
      });
      expect(v.scoped.lp).toEqual(part(genuine.lp, "satisfied"));
      expect(v.scoped.mintAuthority).toEqual(part(genuine.mintAuthority, "passed"));
      expect(v.scoped.freezeAuthority).toEqual(part(genuine.freezeAuthority, "passed"));
      expect(v.scoped.tokenProgram).toEqual(part(genuine.tokenProgram, "passed"));
      expect(v.scoped.slots.lpContextSlot).toBe(genuine.lp.provenance.contextSlot);
      expect(v.scoped.slots.mintContextSlot).toBe(genuine.mintAuthority.provenance.slot);
    }
  });

  it("SV04 genuine negative results reproduce and stay established negatives", async () => {
    const otherLpMint = OTHER_MINT;
    const cases: [string, Slots, (v: CpmmSecurityVerification) => void][] = [
      [
        "below threshold",
        { lp: ex("LP_BATCH", { body: json(lpResponse({ lpMintSupply: 100_001n })) }) },
        (v) => expect(v.scoped.lp).toMatchObject({ status: "BELOW_THRESHOLD", satisfied: false }),
      ],
      [
        "wrong LP mint",
        {
          lp: ex("LP_BATCH", {
            body: json(lpResponse({ lpMint: otherLpMint })),
            requestBody: lpRequest(LP_ID, lpKeys(otherLpMint)),
          }),
        },
        (v) => expect(v.scoped.lp).toMatchObject({ code: "LP_MINT_ADDRESS_NOT_CANONICAL" }),
      ],
      [
        "Token-2022",
        { mintAccount: ex("MINT_ACCOUNT", { body: json(mintResponse({ owner: TOKEN_2022 })) }) },
        (v) => expect(v.scoped.tokenProgram).toMatchObject({ code: "UNSUPPORTED_TOKEN_PROGRAM" }),
      ],
      [
        "active authority",
        {
          mintAccount: ex("MINT_ACCOUNT", {
            body: json(mintResponse({ info: { mintAuthority: SYNTHETIC_ACTIVE_AUTHORITY } })),
          }),
        },
        (v) => expect(v.scoped.mintAuthority).toMatchObject({ code: "MINT_AUTHORITY_ACTIVE" }),
      ],
      [
        "stale at D",
        { lp: ex("LP_BATCH", { dispatchedAtMs: D - 20_000, completedAtMs: D - 19_000 }) },
        (v) => expect(v.scoped.lp).toMatchObject({ code: "STALE_RETRIEVAL_EVIDENCE" }),
      ],
      [
        "completed after D",
        {
          mintAccount: ex("MINT_ACCOUNT", {
            seq: 1,
            dispatchedAtMs: D - 12_000,
            completedAtMs: D - 11_000,
          }),
          lp: ex("LP_BATCH", { seq: 2, dispatchedAtMs: D - 6_000, completedAtMs: D + 10 }),
        },
        (v) => expect(v.scoped.lp).toMatchObject({ code: "COMPLETED_AFTER_DECISION" }),
      ],
      [
        "slot below floor",
        { lp: ex("LP_BATCH", { body: json(lpResponse({ slot: FLOOR - 1 })) }) },
        (v) => expect(v.scoped.lp).toMatchObject({ code: "CONTEXT_SLOT_BELOW_MINIMUM" }),
      ],
      [
        "absent LP",
        {
          lp: { absent: "NOT_REQUESTED" },
          mintAccount: ex("MINT_ACCOUNT", { seq: 1 }),
          rugCheck: ex("RUGCHECK", { seq: 2 }),
          bundler: ex("BUNDLER", { seq: 3 }),
        },
        (v) => expect(v.scoped.lp).toMatchObject({ code: "EVIDENCE_MISSING", basis: "FULL" }),
      ],
      [
        "unread mint body",
        { mintAccount: ex("MINT_ACCOUNT", { body: null }) },
        (v) =>
          expect(v.scoped.mintAuthority).toMatchObject({
            code: "INVALID_TRANSPORT_METADATA",
            basis: "FULL",
          }),
      ],
    ];
    for (const [name, slots, check] of cases) {
      const { dir } = await sealed({ evidence: evidenceOf(slots) });
      const v = await verify(dir);
      expect({ name, status: v.recomputation.status }).toEqual({ name, status: "REPRODUCED" });
      expect({ name, scoped: v.scoped.status }).toEqual({ name, scoped: "ESTABLISHED" });
      expect(v.scoped.lpAndAuthoritiesSatisfied).toBe(false);
      expect(v.retention.status).toBe("COMPLETE");
      check(v);
    }
  });

  it("SV05 each re-sealed T1-T7 and I4 violation is a MISMATCH on original counts", async () => {
    const { dir: template } = await sealed();
    const fresh = () => {
      const dir = path.join(newRoot(), path.basename(template));
      mkdirSync(path.join(dir, "exchanges"), { recursive: true });
      for (const name of readdirSync(template)) {
        if (name !== "exchanges")
          writeFileSync(path.join(dir, name), readFileSync(path.join(template, name)));
      }
      for (const name of readdirSync(path.join(template, "exchanges"))) {
        writeFileSync(
          path.join(dir, "exchanges", name),
          readFileSync(path.join(template, "exchanges", name)),
        );
      }
      return dir;
    };
    const check = async (dir: string, finding: string) => {
      const v = await verify(dir);
      expect(v.integrity).toEqual({ status: "VERIFIED", problems: [] });
      expect(v.transport.contradictions).toContain(finding);
      expect(v.scoped.status).toBe("NOT_ESTABLISHED");
      expect(v.scoped.reasons).toContain("CONTRADICTION");
    };
    let dir = fresh();
    reseal(dir, { [F.exchanges.RUGCHECK]: (e) => (e.maxResponseBytes = 0) });
    await check(dir, "MISMATCH:TRANSPORT_T1:RUGCHECK");
    dir = fresh();
    reseal(dir, { [F.exchanges.RUGCHECK]: (e) => (e.maxResponseBytes = 1.5) });
    await check(dir, "MISMATCH:TRANSPORT_T1:RUGCHECK");
    dir = fresh();
    reseal(dir, { [F.plan]: (p) => (p.sessionLanes.RUGCHECK.maxResponseBytes = 10) });
    await check(dir, "MISMATCH:TRANSPORT_T1:RUGCHECK");
    dir = fresh();
    reseal(dir, { [F.exchanges.RUGCHECK]: (e) => (e.observedBodyBytes += 1) });
    await check(dir, "MISMATCH:TRANSPORT_T3:RUGCHECK");
    dir = fresh();
    reseal(dir, { [F.exchanges.RUGCHECK]: (e) => (e.bodyState = "PARTIAL_OVERFLOW") });
    await check(dir, "MISMATCH:TRANSPORT_T4:RUGCHECK");
    dir = fresh();
    reseal(dir, { [F.exchanges.RUGCHECK]: (e) => (e.bodyState = "NOT_READ") });
    await check(dir, "MISMATCH:TRANSPORT_T5:RUGCHECK");
    dir = fresh();
    resealEntry(dir, "RUGCHECK", (e) => (e.completedAtMs = null));
    await check(dir, "MISMATCH:TRANSPORT_T6:RUGCHECK");
    dir = fresh();
    resealEntry(dir, "RUGCHECK", (e) => (e.httpStatus = 700));
    await check(dir, "MISMATCH:TRANSPORT_T7:RUGCHECK");
    const { dir: over } = await sealed({
      evidence: evidenceOf({ rugCheck: overflow("RUGCHECK", json(rugCheckPayload()), 64) }),
    });
    expect((await verify(over)).transport.contradictions).toEqual([]);
    reseal(over, { [F.exchanges.RUGCHECK]: (e) => (e.overflowExcessBytes += 1) });
    await check(over, "MISMATCH:TRANSPORT_T4:RUGCHECK");
    dir = fresh();
    reseal(dir, {
      [F.exchanges.LP_BATCH]: (e) =>
        (e.request.body = utf8Payload(lpRequest(LP_ID, lpKeys(), FLOOR + 1))),
    });
    await check(dir, "MISMATCH:REQUEST_STRUCTURE:LP_BATCH");
    const v = await verify(dir);
    expect(v.recomputation.findings).toContain(
      "MISMATCH:BUILDER_REFUSED:REQUEST_STRUCTURE_INVALID:LP_BATCH",
    );
    dir = fresh();
    resealEntry(dir, "MINT_ACCOUNT", (e) => (e.owner = "FLOW"));
    await check(dir, "MISMATCH:LEDGER_OWNERSHIP:OWNER_INVALID:MINT_ACCOUNT");
    dir = fresh();
    reseal(dir, {
      [F.ledger]: (l) => {
        const e = (l.entries as Doc[]).find((x) => x.component === "BUNDLER");
        e.httpStatus = 201;
      },
    });
    await check(dir, "MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_DIFFERENT:BUNDLER");
    dir = fresh();
    reseal(dir, {
      [F.ledger]: (l) => {
        const e = (l.entries as Doc[]).find((x) => x.component === "BUNDLER");
        for (const k of [
          "requestedIdentity",
          "jsonRpcId",
          "httpStatus",
          "bodyComplete",
          "error",
          "component",
        ])
          delete e[k];
        e.ownership = "UNRELATED";
      },
    });
    await check(dir, "MISMATCH:LEDGER_OWNERSHIP:OWNED_ENTRY_MISSING:BUNDLER");
    // A re-sealed account index that differs from what the verifier derives.
    dir = fresh();
    reseal(dir, { [F.lpAccounts]: (a) => (a.accounts[1].lamports += 1) });
    const accounts = await verify(dir);
    expect(componentOf(accounts, "LP_BATCH").findings).toEqual(["MISMATCH:LP_ACCOUNTS"]);
    expect(accounts.scoped.status).toBe("NOT_ESTABLISHED");
  });

  it("SV06 chronology across adjacent lane entries, including unrelated ones", async () => {
    const run = async (
      slots: Slots,
      unrelated: PaperRequestLedgerEntry[] = [],
      lanes: Doc = LANES,
    ) => {
      const { dir } = await sealed({
        evidence: evidenceOf(slots),
        unrelated,
        input: { sessionLanes: lanes },
      });
      return verify(dir);
    };
    // An unrelated SOLANA_RPC entry between the LP batch and the mint request violating pacing.
    let v = await run(
      {
        lp: ex("LP_BATCH", { seq: 1 }),
        mintAccount: ex("MINT_ACCOUNT", { seq: 3 }),
        rugCheck: ex("RUGCHECK", { seq: 4 }),
        bundler: ex("BUNDLER", { seq: 5 }),
      },
      [other(2, "SOLANA_RPC", D - 8_000, D - 7_900)],
    );
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L1:2", "MISMATCH:LEDGER_L1:3"]);
    expect(componentOf(v, "LP_BATCH").findings).toContain("MISMATCH:LEDGER_L1:2");
    expect(componentOf(v, "MINT_ACCOUNT").findings).toContain("MISMATCH:LEDGER_L1:3");
    expect(v.scoped.status).toBe("NOT_ESTABLISHED");
    // The same entry violating serialization only.
    v = await run(
      {
        lp: ex("LP_BATCH", { seq: 1, dispatchedAtMs: D - 12_000, completedAtMs: D - 11_000 }),
        mintAccount: ex("MINT_ACCOUNT", { seq: 3 }),
        rugCheck: ex("RUGCHECK", { seq: 4 }),
        bundler: ex("BUNDLER", { seq: 5 }),
      },
      [other(2, "SOLANA_RPC", D - 9_000, D - 1_000)],
    );
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L2:3"]);
    expect(componentOf(v, "MINT_ACCOUNT").status).toBe("MISMATCH");
    expect(componentOf(v, "LP_BATCH").status).toBe("REPRODUCED");
    // RUGCHECK and SOLANA_TRACKER pacing at their recorded values.
    v = await run(
      {
        rugCheck: ex("RUGCHECK", { seq: 4 }),
        bundler: ex("BUNDLER", { seq: 5 }),
      },
      [other(3, "RUGCHECK", D - 4_500, D - 4_400)],
    );
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L1:4"]);
    expect(componentOf(v, "RUGCHECK").status).toBe("MISMATCH");
    expect(v.scoped.reasons).toContain("CONTRADICTION");
    v = await run({}, [], {
      ...LANES,
      SOLANA_TRACKER: { pacingMs: 5_000, maxResponseBytes: 65_536 },
    });
    expect(v.transport.contradictions).toEqual([]);
    v = await run(
      { bundler: ex("BUNDLER", { seq: 5 }) },
      [other(4, "SOLANA_TRACKER", D - 3_500, D - 3_400)],
      { ...LANES, SOLANA_TRACKER: { pacingMs: 5_000, maxResponseBytes: 65_536 } },
    );
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L1:5"]);
    // SOLANA_RPC is checked at 2,500 ms whatever was recorded.
    const { dir } = await sealed({
      evidence: evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { dispatchedAtMs: D - 7_000 }) }),
    });
    reseal(dir, { [F.plan]: (p) => (p.sessionLanes.SOLANA_RPC.pacingMs = 1) });
    v = await verify(dir);
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L1:2"]);
    // Seq gaps and dispatch order across lanes.
    const gap = await sealed({
      evidence: evidenceOf({ bundler: ex("BUNDLER", { seq: 5 }) }),
    });
    expect((await verify(gap.dir)).transport.contradictions).toEqual(["MISMATCH:LEDGER_L5:5"]);
    v = await run(
      {
        lp: ex("LP_BATCH", { seq: 1 }),
        mintAccount: ex("MINT_ACCOUNT", { seq: 2 }),
        rugCheck: ex("RUGCHECK", { seq: 3 }),
        bundler: ex("BUNDLER", { seq: 5 }),
      },
      [other(4, "DEXSCREENER", D - 4_500, D - 4_400)],
    );
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L5:4"]);
    expect(componentOf(v, "BUNDLER").status).toBe("REPRODUCED");
    expect(v.scoped.status).toBe("NOT_ESTABLISHED");
  });

  it("decision 1: completion before dispatch survives sealing and verifies as an L4 MISMATCH", async () => {
    const evidence = evidenceOf({
      mintAccount: ex("MINT_ACCOUNT", { completedAtMs: D - 6_100 }),
    });
    const { dir, claim } = await sealed({ evidence });
    expect(claim!.mintAuthority.code).toBe("RETRIEVAL_TIMES_INVALID");
    const sealedEntry = readDoc(dir, F.exchanges.MINT_ACCOUNT).entry;
    expect(sealedEntry).toMatchObject({ dispatchedAtMs: D - 6_000, completedAtMs: D - 6_100 });
    const ledgerEntry = (readDoc(dir, F.ledger).entries as Doc[]).find((e) => e.seq === 2);
    expect(ledgerEntry.completedAtMs).toBe(D - 6_100);
    const v = await verify(dir);
    expect(v.integrity.status).toBe("VERIFIED");
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L4:2"]);
    expect(componentOf(v, "MINT_ACCOUNT")).toMatchObject({ status: "MISMATCH", basis: "FULL" });
    expect(componentOf(v, "MINT_ACCOUNT").findings).toEqual(["MISMATCH:LEDGER_L4:2"]);
    expect(componentOf(v, "LP_BATCH").status).toBe("REPRODUCED");
    expect(v.scoped).toMatchObject({
      status: "NOT_ESTABLISHED",
      reasons: ["CONTRADICTION"],
      lpAndAuthoritiesSatisfied: false,
    });
    // An unrelated entry completing before its dispatch is evidence too, and still blocks.
    const unrelated = await sealed({
      unrelated: [other(5, "DEXSCREENER", D - 1_000, D - 1_100)],
    });
    const u = await verify(unrelated.dir);
    expect(u.transport.contradictions).toEqual(["MISMATCH:LEDGER_L4:5"]);
    expect(u.scoped.status).toBe("NOT_ESTABLISHED");
  });

  it("SV07 missing timing is listed with every contradiction", async () => {
    const shifted = {
      lp: ex("LP_BATCH", { seq: 2 }),
      mintAccount: ex("MINT_ACCOUNT", { seq: 3 }),
      rugCheck: ex("RUGCHECK", { seq: 4 }),
      bundler: ex("BUNDLER", { seq: 5 }),
    };
    let { dir } = await sealed({
      evidence: evidenceOf(shifted),
      unrelated: [other(1, "SOLANA_RPC", D - 12_000, null)],
    });
    let v = await verify(dir);
    expect(v.transport.contradictions).toEqual([]);
    expect(v.transport.missingTiming).toEqual([
      {
        code: "SERIALIZATION_UNDETERMINED:1",
        predecessorSeq: 1,
        successorSeq: 2,
        lane: "SOLANA_RPC",
        ownedInvolved: true,
        components: ["LP_BATCH"],
      },
    ]);
    expect(componentOf(v, "LP_BATCH")).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:TIMING:SERIALIZATION_UNDETERMINED:1"],
    });
    expect(v.recomputation.status).toBe("MISSING_EVIDENCE");
    expect(v.scoped).toMatchObject({ status: "NOT_ESTABLISHED", reasons: ["TIMING_MISSING"] });
    // With a pacing contradiction in the same bundle, both are listed and the status is MISMATCH.
    ({ dir } = await sealed({
      evidence: evidenceOf(shifted),
      unrelated: [other(1, "SOLANA_RPC", D - 10_000, null)],
    }));
    v = await verify(dir);
    expect(v.transport.contradictions).toEqual(["MISMATCH:LEDGER_L1:2"]);
    expect(v.transport.missingTiming).toHaveLength(1);
    expect(componentOf(v, "LP_BATCH").status).toBe("MISMATCH");
    expect(componentOf(v, "LP_BATCH").findings).toEqual([
      "MISMATCH:LEDGER_L1:2",
      "MISSING_EVIDENCE:TIMING:SERIALIZATION_UNDETERMINED:1",
    ]);
    expect(v.scoped.reasons).toEqual(["CONTRADICTION", "TIMING_MISSING"]);
    // Missing timing among unrelated entries only is listed and changes nothing.
    ({ dir } = await sealed({
      unrelated: [
        other(5, "DEXSCREENER", D - 2_000, null),
        other(6, "DEXSCREENER", D - 500, D - 400),
      ],
    }));
    v = await verify(dir);
    expect(v.transport.missingTiming).toEqual([
      expect.objectContaining({
        code: "SERIALIZATION_UNDETERMINED:5",
        ownedInvolved: false,
        components: [],
      }),
    ]);
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.scoped.status).toBe("ESTABLISHED");
  });

  it("SV08 a request identity contradiction blocks the scope although Stage 4a qualified", async () => {
    const first = await sealed({
      evidence: evidenceOf({ lp: ex("LP_BATCH", { requestedIdentity: CANDIDATE }) }),
    });
    let dir = first.dir;
    expect(first.claim!.lp.status).toBe("QUALIFIED");
    let v = await verify(dir);
    expect(v.transport.contradictions).toEqual(["MISMATCH:REQUEST_IDENTITY:LP_BATCH"]);
    expect(componentOf(v, "LP_BATCH").status).toBe("MISMATCH");
    expect(v.scoped).toMatchObject({ status: "NOT_ESTABLISHED", lpAndAuthoritiesSatisfied: false });
    ({ dir } = await sealed({
      evidence: evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { requestedIdentity: OTHER_MINT }) }),
    }));
    v = await verify(dir);
    expect(v.transport.contradictions).toEqual(["MISMATCH:REQUEST_IDENTITY:MINT_ACCOUNT"]);
    expect(v.scoped.status).toBe("NOT_ESTABLISHED");
  });

  it("SV09 review example: RugCheck completed after D with its body withheld", async () => {
    const withheldBody = json(rugCheckPayload({ note: b64(`pre ${PROVIDER_KEY}`) }));
    const evidence = evidenceOf({
      rugCheck: ex("RUGCHECK", { body: withheldBody, completedAtMs: D + 50 }),
    });
    const { dir, claim } = await sealed({ evidence });
    expect(handling(dir, "RUGCHECK")).toEqual(["WITHHELD_BASE64_STRING_CREDENTIAL", "WITHHELD"]);
    expect(claim!.rugCheck).toMatchObject({ code: "COMPLETED_AFTER_DECISION", available: false });
    let v = await verify(dir);
    expect(componentOf(v, "RUGCHECK")).toMatchObject({ status: "REPRODUCED", basis: "METADATA" });
    expect(v.retention.status).toBe("LIMITED");
    expect(v.scoped.status).toBe("ESTABLISHED");
    const genuine = (await sealed()).claim!;
    reseal(dir, {
      [F.runtimeClaims]: (d) => {
        d.claim.rugCheck = JSON.parse(
          JSON.stringify(projectCpmmSecurityRuntimeClaim(genuine).rugCheck),
        );
      },
    });
    v = await verify(dir);
    expect(v.recomputation.findings).toContain("MISMATCH:CLAIM_RUGCHECK.available");
    expect(componentOf(v, "RUGCHECK").status).toBe("MISMATCH");
    expect(v.scoped).toMatchObject({ status: "NOT_ESTABLISHED", reasons: ["CONTRADICTION"] });
  });

  it("SV10 provider PARTIAL basis: provable fields compared, the rest limited", async () => {
    const withheldBody = json(rugCheckPayload({ note: b64(`pre ${PROVIDER_KEY}`) }));
    const { dir, claim } = await sealed({
      evidence: evidenceOf({ rugCheck: ex("RUGCHECK", { body: withheldBody }) }),
    });
    expect(claim!.rugCheck.available).toBe(true);
    const v = await verify(dir);
    expect(componentOf(v, "RUGCHECK")).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      basis: "PARTIAL",
      findings: [],
    });
    expect(componentOf(v, "RUGCHECK").limitedFields).toEqual(
      expect.arrayContaining(["CLAIM_RUGCHECK.status", "CLAIM_RUGCHECK.available"]),
    );
    expect(v.scoped.status).toBe("ESTABLISHED");
    const forged = async (edit: (c: Doc) => void) => {
      const copy = await sealed({
        evidence: evidenceOf({ rugCheck: ex("RUGCHECK", { body: withheldBody }) }),
      });
      reseal(copy.dir, { [F.runtimeClaims]: (d) => edit(d.claim.rugCheck) });
      return verify(copy.dir);
    };
    let f = await forged((r) => (r.provenance.dispatchedAtMs -= 1));
    expect(componentOf(f, "RUGCHECK").findings).toContain(
      "MISMATCH:CLAIM_RUGCHECK.provenance.dispatchedAtMs",
    );
    expect(f.scoped.status).toBe("NOT_ESTABLISHED");
    f = await forged((r) => (r.provenance.retrievalAgeMs += 1));
    expect(componentOf(f, "RUGCHECK").findings).toContain(
      "MISMATCH:CLAIM_RUGCHECK.provenance.retrievalAgeMs",
    );
    f = await forged((r) => {
      r.status = "STALE_RETRIEVAL_EVIDENCE";
      r.code = "STALE_RETRIEVAL_EVIDENCE";
      r.available = false;
      r.provenance = null;
    });
    expect(componentOf(f, "RUGCHECK").findings).toContain("MISMATCH:CLAIM_RUGCHECK.code");
    f = await forged((r) => (r.provenance = null));
    expect(componentOf(f, "RUGCHECK").findings).toContain("MISMATCH:CLAIM_SHAPE:RUGCHECK");
  });

  it("decision 2: PARTIAL honest negatives keep null provenance; forged timing is MISMATCH", async () => {
    const secret = b64(`pre ${PROVIDER_KEY}`);
    // RugCheck: a body-dependent negative (payload names another mint), body withheld.
    const rug = await sealed({
      evidence: evidenceOf({
        rugCheck: ex("RUGCHECK", {
          body: json(rugCheckPayload({ mint: OTHER_MINT, note: secret })),
        }),
      }),
    });
    expect(rug.claim!.rugCheck).toMatchObject({ available: false, provenance: null });
    expect(rug.claim!.rugCheck.code).not.toBeNull();
    let v = await verify(rug.dir);
    expect(componentOf(v, "RUGCHECK")).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      basis: "PARTIAL",
      findings: [],
    });
    expect(v.scoped.status).toBe("ESTABLISHED");
    // Bundler: a body-dependent negative (malformed payload), body withheld.
    const bundler = await sealed({
      evidence: evidenceOf({
        bundler: ex("BUNDLER", { body: json({ total: "x", wallets: "y", note: secret }) }),
      }),
    });
    expect(bundler.claim!.bundler).toMatchObject({ available: false, provenance: null });
    v = await verify(bundler.dir);
    expect(componentOf(v, "BUNDLER")).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      basis: "PARTIAL",
      findings: [],
    });
    expect(v.scoped.status).toBe("ESTABLISHED");
    // Mint: a body-dependent negative before the authorities are available (not a mint account).
    const mintNeg = await sealed({
      evidence: evidenceOf({
        mintAccount: ex("MINT_ACCOUNT", {
          body: json(mintResponse({ type: "account", info: { note: secret } })),
        }),
      }),
    });
    expect(mintNeg.claim!.mintAuthority).toMatchObject({ passed: false, provenance: null });
    v = await verify(mintNeg.dir);
    expect(componentOf(v, "MINT_ACCOUNT")).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      basis: "PARTIAL",
      findings: [],
    });
    expect(v.recomputation.findings.filter((f) => f.startsWith("MISMATCH"))).toEqual([]);
    expect(v.scoped).toMatchObject({
      status: "NOT_ESTABLISHED",
      reasons: ["MINT_EVIDENCE_UNAVAILABLE"],
    });
    // Mint with authorities available (active authority): exposed timing compared with the ledger.
    const active = await sealed({
      evidence: evidenceOf({
        mintAccount: ex("MINT_ACCOUNT", {
          body: json(
            mintResponse({ info: { mintAuthority: SYNTHETIC_ACTIVE_AUTHORITY, note: secret } }),
          ),
        }),
      }),
    });
    expect(active.claim!.mintAuthority.provenance).not.toBeNull();
    v = await verify(active.dir);
    expect(componentOf(v, "MINT_ACCOUNT")).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      findings: [],
    });
    expect(componentOf(v, "MINT_ACCOUNT").limitedFields).toEqual(
      expect.arrayContaining([
        "CLAIM_MINT_AUTHORITY.provenance.slot",
        "CLAIM_MINT_AUTHORITY.provenance.tokenProgram",
      ]),
    );
    reseal(active.dir, {
      [F.runtimeClaims]: (d) => (d.claim.mintAuthority.provenance.dispatchedAtMs -= 1),
    });
    v = await verify(active.dir);
    expect(componentOf(v, "MINT_ACCOUNT").findings).toContain(
      "MISMATCH:CLAIM_MINT_AUTHORITY.provenance.dispatchedAtMs",
    );
    expect(v.scoped.reasons).toContain("CONTRADICTION");
    // Forged timing on honest provider negatives that grew provenance.
    reseal(rug.dir, {
      [F.runtimeClaims]: (d) => {
        d.claim.rugCheck.provenance = {
          dispatchedAtMs: TIMES.RUGCHECK[0],
          completedAtMs: TIMES.RUGCHECK[1] + 1,
          retrievalAgeMs: D - TIMES.RUGCHECK[0],
        };
      },
    });
    v = await verify(rug.dir);
    expect(componentOf(v, "RUGCHECK").findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:CLAIM_SHAPE:RUGCHECK",
        "MISMATCH:CLAIM_RUGCHECK.provenance.completedAtMs",
      ]),
    );
    reseal(bundler.dir, {
      [F.runtimeClaims]: (d) => {
        d.claim.bundler = {
          status: "QUALIFIED_PAPER_PROXY",
          code: null,
          available: true,
          provenance: {
            dispatchedAtMs: TIMES.BUNDLER[0],
            completedAtMs: TIMES.BUNDLER[1],
            retrievalAgeMs: D - TIMES.BUNDLER[0] + 5,
          },
        };
      },
    });
    v = await verify(bundler.dir);
    expect(componentOf(v, "BUNDLER").findings).toEqual([
      "MISMATCH:CLAIM_BUNDLER.provenance.retrievalAgeMs",
    ]);
    expect(v.scoped.status).toBe("NOT_ESTABLISHED");
    // An honest available bundler claim with correct timing stays limited, not contradicted.
    const honest = await sealed({
      evidence: evidenceOf({
        bundler: ex("BUNDLER", { body: json(bundlerPayload({ note: secret })) }),
      }),
    });
    v = await verify(honest.dir);
    expect(componentOf(v, "BUNDLER")).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      findings: [],
    });
  });

  it("SV11 LP or mint body withheld: metadata refusals establish negatives; fresh metadata is unavailable", async () => {
    const leak = (response: Doc) => json({ ...response, note: b64(`pre ${PROVIDER_KEY}`) });
    const cases: [string, Slots, string | null][] = [
      [
        "stale",
        {
          lp: ex("LP_BATCH", {
            body: leak(lpResponse()),
            dispatchedAtMs: D - 20_000,
            completedAtMs: D - 19_000,
          }),
        },
        "STALE_RETRIEVAL_EVIDENCE",
      ],
      [
        "completed after D",
        {
          mintAccount: ex("MINT_ACCOUNT", {
            seq: 1,
            dispatchedAtMs: D - 12_000,
            completedAtMs: D - 11_000,
          }),
          lp: ex("LP_BATCH", {
            seq: 2,
            body: leak(lpResponse()),
            dispatchedAtMs: D - 6_000,
            completedAtMs: D + 10,
          }),
        },
        "COMPLETED_AFTER_DECISION",
      ],
      [
        "non-2xx",
        { lp: ex("LP_BATCH", { body: leak(lpResponse()), httpStatus: 503 }) },
        "REQUEST_NOT_OK",
      ],
      ["fresh", { lp: ex("LP_BATCH", { body: leak(lpResponse()) }) }, null],
    ];
    for (const [name, slots, code] of cases) {
      const { dir, claim } = await sealed({ evidence: evidenceOf(slots) });
      expect(handling(dir, "LP_BATCH")[1]).toBe("WITHHELD");
      const v = await verify(dir);
      expect(v.retention.status).toBe("LIMITED");
      if (code) {
        expect({ name, c: componentOf(v, "LP_BATCH") }).toMatchObject({
          name,
          c: { status: "REPRODUCED", basis: "METADATA" },
        });
        expect(v.scoped).toMatchObject({
          status: "ESTABLISHED",
          lpAndAuthoritiesSatisfied: false,
          lp: { code, basis: "METADATA" },
        });
      } else {
        expect(claim!.lp.satisfied).toBe(true);
        expect(componentOf(v, "LP_BATCH")).toMatchObject({
          status: "LIMITED_BY_REDACTION",
          basis: "PARTIAL",
          findings: [],
        });
        expect(v.scoped).toMatchObject({
          status: "NOT_ESTABLISHED",
          reasons: ["LP_EVIDENCE_UNAVAILABLE"],
          lp: null,
          lpAndAuthoritiesSatisfied: false,
        });
      }
    }
    // LP PARTIAL: binding codes and the exposed provenance (request id, status, timing) are provable.
    const lpLeak = evidenceOf({ lp: ex("LP_BATCH", { body: leak(lpResponse()) }) });
    for (const [edit, finding] of [
      [(c: Doc) => c.lp.bindingCodes.push("X"), "MISMATCH:CLAIM_LP.bindingCodes"],
      [
        (c: Doc) => (c.lp.provenance.requestId = LP_ID + 1),
        "MISMATCH:CLAIM_LP.provenance.requestId",
      ],
      [(c: Doc) => (c.lp.provenance.httpStatus = 201), "MISMATCH:CLAIM_LP.provenance.httpStatus"],
      [
        (c: Doc) => (c.lp.provenance.completedAtMs += 1),
        "MISMATCH:CLAIM_LP.provenance.completedAtMs",
      ],
      [(c: Doc) => (c.lp.code = "REQUEST_NOT_OK"), "MISMATCH:CLAIM_LP.code"],
    ] as const) {
      const forged = await sealed({ evidence: lpLeak });
      reseal(forged.dir, { [F.runtimeClaims]: (d) => edit(d.claim) });
      const fv = await verify(forged.dir);
      expect(componentOf(fv, "LP_BATCH").findings).toContain(finding);
      expect(fv.scoped.reasons).toContain("CONTRADICTION");
    }
    // The mint equivalent of the fresh case.
    const { dir } = await sealed({
      evidence: evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { body: leak(mintResponse()) }) }),
    });
    const v = await verify(dir);
    expect(componentOf(v, "MINT_ACCOUNT")).toMatchObject({ status: "LIMITED_BY_REDACTION" });
    expect(v.scoped).toMatchObject({
      status: "NOT_ESTABLISHED",
      reasons: ["MINT_EVIDENCE_UNAVAILABLE"],
      mintAuthority: null,
    });
  });

  it("SV12 partial and unread bodies are established negatives", async () => {
    let { dir } = await sealed({
      evidence: evidenceOf({ lp: overflow("LP_BATCH", defaultBody("LP_BATCH"), 512) }),
    });
    expect(handling(dir, "LP_BATCH")).toEqual(["WITHHELD_PARTIAL_BODY", "WITHHELD"]);
    let v = await verify(dir);
    expect(componentOf(v, "LP_BATCH")).toMatchObject({ status: "REPRODUCED", basis: "METADATA" });
    expect(v.scoped).toMatchObject({
      status: "ESTABLISHED",
      lp: { code: "RESPONSE_INCOMPLETE", basis: "METADATA" },
      lpAndAuthoritiesSatisfied: false,
    });
    expect(v.retention.status).toBe("LIMITED");
    expect(readDoc(dir, F.exchanges.LP_BATCH).overflowExcessBytes).toBe(
      defaultBody("LP_BATCH").length - 512,
    );
    ({ dir } = await sealed({
      evidence: evidenceOf({
        mintAccount: overflow("MINT_ACCOUNT", defaultBody("MINT_ACCOUNT"), 64),
      }),
    }));
    v = await verify(dir);
    expect(v.scoped).toMatchObject({
      status: "ESTABLISHED",
      mintAuthority: { code: "RESPONSE_INCOMPLETE", basis: "METADATA" },
    });
    ({ dir } = await sealed({ evidence: evidenceOf({ lp: ex("LP_BATCH", { body: null }) }) }));
    expect(handling(dir, "LP_BATCH")).toEqual(["NOT_CAPTURED", "NOT_CAPTURED"]);
    v = await verify(dir);
    expect(componentOf(v, "LP_BATCH")).toMatchObject({ status: "REPRODUCED", basis: "FULL" });
    expect(v.retention.status).toBe("COMPLETE");
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", lpAndAuthoritiesSatisfied: false });
  });

  it("SV12 a stored overflow prefix is a contradiction; the faithful withheld overflow binds", async () => {
    const lpOverflow = () => evidenceOf({ lp: overflow("LP_BATCH", defaultBody("LP_BATCH"), 512) });
    // Control: the genuine overflow bundle, withheld whole, verifies on a METADATA basis.
    const { dir: control } = await sealed({ evidence: lpOverflow() });
    expect(handling(control, "LP_BATCH")).toEqual(["WITHHELD_PARTIAL_BODY", "WITHHELD"]);
    const genuine = await verifyCpmmSecurityEvidenceForBinding(control);
    expect(genuine.verification.integrity.status).toBe("VERIFIED");
    expect(genuine.verification.transport.contradictions).toEqual([]);
    expect(componentOf(genuine.verification, "LP_BATCH")).toMatchObject({
      status: "REPRODUCED",
      basis: "METADATA",
    });
    expect(genuine.verification.scoped).toMatchObject({
      status: "ESTABLISHED",
      lp: { code: "RESPONSE_INCOMPLETE", basis: "METADATA" },
      lpAndAuthoritiesSatisfied: false,
    });
    expect(genuine.context).not.toBeNull();
    // The same overflow re-sealed with its 512-byte prefix stored, digests refreshed.
    const prefix = defaultBody("LP_BATCH").subarray(0, 512).toString("utf8");
    const redactedText = `[REDACTED]${prefix.slice(10)}`;
    const stored = (state: "ORIGINAL" | "REDACTED") =>
      state === "ORIGINAL"
        ? utf8Payload(prefix)
        : {
            ...utf8Payload(redactedText),
            state: "REDACTED",
            originalBytes: 512,
            originalSha256: sha(Buffer.from(prefix, "utf8")),
          };
    for (const [state, handlingValue, count] of [
      ["ORIGINAL", "RETAINED", "original"],
      ["REDACTED", "REDACTED", "redacted"],
    ] as const) {
      const { dir } = await sealed({ evidence: lpOverflow() });
      reseal(dir, {
        [F.exchanges.LP_BATCH]: (e) => {
          e.response = stored(state);
          e.handling = handlingValue;
        },
        [F.report]: (r) => {
          r.payloads.withheld -= 1;
          r.payloads[count] += 1;
        },
      });
      expect(handling(dir, "LP_BATCH")).toEqual([handlingValue, state]);
      const forged = await verifyCpmmSecurityEvidenceForBinding(dir);
      const v = forged.verification;
      expect(v.integrity).toEqual({ status: "VERIFIED", problems: [] });
      expect(v.transport.contradictions).toEqual(["MISMATCH:RESPONSE_FORM:LP_BATCH"]);
      expect(componentOf(v, "LP_BATCH").status).toBe("MISMATCH");
      expect(v.scoped.status).toBe("NOT_ESTABLISHED");
      expect(v.scoped.reasons).toContain("CONTRADICTION");
      expect(v.scoped.lpAndAuthoritiesSatisfied).toBe(false);
      expect(forged.context).toBeNull();
      expect(forged.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    }
    // A partial-body handling on a complete body is the converse contradiction.
    const { dir: complete } = await sealed();
    reseal(complete, {
      [F.exchanges.RUGCHECK]: (e) => {
        e.response = {
          state: "WITHHELD",
          originalBytes: e.response.originalBytes,
          originalSha256: e.response.originalSha256,
        };
        e.handling = "WITHHELD_PARTIAL_BODY";
      },
      [F.report]: (r) => {
        r.payloads.original -= 1;
        r.payloads.withheld += 1;
      },
    });
    const converse = await verifyCpmmSecurityEvidenceForBinding(complete);
    expect(converse.verification.integrity.status).toBe("VERIFIED");
    expect(converse.verification.transport.contradictions).toEqual([
      "MISMATCH:RESPONSE_FORM:RUGCHECK",
    ]);
    expect(converse.context).toBeNull();
  });

  it("SV13 missing evidence and absent components", async () => {
    const full = evidenceOf();
    const claim = await runtime(full);
    const lacking = evidenceOf({ bundler: { absent: "NOT_REQUESTED" } });
    let { dir } = await sealed({ evidence: lacking, claim });
    let v = await verify(dir);
    expect(componentOf(v, "BUNDLER")).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:CLAIM_BUNDLER"],
    });
    expect(v.scoped).toMatchObject({ status: "NOT_ESTABLISHED", reasons: ["MISSING_EVIDENCE"] });
    ({ dir } = await sealed({ evidence: lacking }));
    v = await verify(dir);
    expect(componentOf(v, "BUNDLER")).toMatchObject({ status: "REPRODUCED", basis: "FULL" });
    expect(v.recomputation.recomputed!.bundler.code).toBe("EVIDENCE_MISSING");
    expect(v.scoped.status).toBe("ESTABLISHED");
    expect(v.retention.components!.BUNDLER).toEqual({
      presence: "ABSENT",
      reason: "NOT_REQUESTED",
    });
    ({ dir } = await sealed({
      evidence: evidenceOf({
        mintAccount: { absent: "DECLINED" },
        rugCheck: ex("RUGCHECK", { seq: 2 }),
        bundler: ex("BUNDLER", { seq: 3 }),
      }),
    }));
    v = await verify(dir);
    expect(v.scoped).toMatchObject({
      status: "ESTABLISHED",
      mintAuthority: { code: "EVIDENCE_MISSING", basis: "FULL" },
      lpAndAuthoritiesSatisfied: false,
    });
  });

  it("SV14 status precedence with every finding listed", async () => {
    const shifted = {
      lp: ex("LP_BATCH", { seq: 2 }),
      mintAccount: ex("MINT_ACCOUNT", { seq: 3 }),
      rugCheck: ex("RUGCHECK", { seq: 4 }),
      bundler: ex("BUNDLER", { seq: 5 }),
    };
    const missing = [other(1, "SOLANA_RPC", D - 12_000, null)];
    // MISMATCH over MISSING_EVIDENCE on one component.
    let { dir } = await sealed({ evidence: evidenceOf(shifted), unrelated: missing });
    reseal(dir, { [F.runtimeClaims]: (d) => (d.claim.lp.status = "OTHER") });
    let v = await verify(dir);
    expect(componentOf(v, "LP_BATCH")).toMatchObject({
      status: "MISMATCH",
      findings: [
        "MISMATCH:CLAIM_LP.status",
        "MISSING_EVIDENCE:TIMING:SERIALIZATION_UNDETERMINED:1",
      ],
    });
    expect(v.recomputation.status).toBe("MISMATCH");
    expect(v.scoped.reasons).toEqual(["CONTRADICTION", "TIMING_MISSING"]);
    // MISSING_EVIDENCE over LIMITED_BY_REDACTION.
    ({ dir } = await sealed({
      evidence: evidenceOf({
        ...shifted,
        lp: ex("LP_BATCH", {
          seq: 2,
          body: json({ ...lpResponse(), note: b64(`p ${PROVIDER_KEY}`) }),
        }),
      }),
      unrelated: missing,
    }));
    v = await verify(dir);
    expect(componentOf(v, "LP_BATCH")).toMatchObject({
      status: "MISSING_EVIDENCE",
      basis: "PARTIAL",
    });
    // LIMITED_BY_REDACTION over NO_RECORDED_RESULT.
    ({ dir } = await sealed({
      evidence: evidenceOf({
        lp: ex("LP_BATCH", { body: json({ ...lpResponse(), note: b64(`p ${PROVIDER_KEY}`) }) }),
      }),
      claim: null,
    }));
    v = await verify(dir);
    expect(componentOf(v, "LP_BATCH").status).toBe("LIMITED_BY_REDACTION");
    expect(componentOf(v, "MINT_ACCOUNT").status).toBe("NO_RECORDED_RESULT");
    expect(v.recomputation.status).toBe("LIMITED_BY_REDACTION");
    expect(v.scoped.reasons).toEqual(["NO_RECORDED_RESULT", "LP_EVIDENCE_UNAVAILABLE"]);
    // NO_RECORDED_RESULT over REPRODUCED; recomputed values still returned.
    ({ dir } = await sealed({ claim: null }));
    v = await verify(dir);
    expect(v.recomputation.status).toBe("NO_RECORDED_RESULT");
    expect(v.recomputation.recomputed!.lp.status).toBe("QUALIFIED");
    expect(v.scoped).toMatchObject({ status: "NOT_ESTABLISHED", reasons: ["NO_RECORDED_RESULT"] });
  });

  it("SV15 verification is read-only and returns deep-frozen, repeatable values", async () => {
    const { dir } = await sealed();
    const before = snapshotTree(dir);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const spy of fsReadSpies) spy.mockClear();
    const first = await verify(dir);
    const openPaths = vi.mocked(openSync).mock.calls.map((c) => path.resolve(String(c[0])));
    expect(openPaths.length).toBeGreaterThan(0);
    for (const p of openPaths) expect(p.startsWith(path.resolve(dir))).toBe(true);
    expect(vi.mocked(readFileSync)).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    const second = await verify(dir);
    expect(second).toEqual(first);
    expect(snapshotTree(dir)).toEqual(before);
    expect(deeplyFrozen(first)).toBe(true);
    expect(() => {
      (first.scoped as Mutable<typeof first.scoped>).status = "NOT_ESTABLISHED";
    }).toThrow();
    // The module reads no environment, clock, timers or network (static).
    const source = readFileSync(
      fileURLToPath(new URL("./cpmm-security-evidence.ts", import.meta.url)),
      "utf8",
    );
    for (const forbidden of [
      "process.env",
      "Date.now",
      "fetch(",
      "setTimeout",
      "new Date",
      "performance.",
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it("SV16 capture, builder, Stage 4a, seal and verify reproduce exactly", async () => {
    vi.useFakeTimers({ now: D - 9_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const captured: Partial<Record<Component, CpmmSecurityRawExchange>> = {};
    const purposeComponent = new Map<string, Component>(
      COMPONENTS.map((c) => [CPMM_SECURITY_PURPOSES[c], c]),
    );
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      const u = String(url);
      if (u === RPC_URL) {
        const request = JSON.parse(String(init?.body)) as { id: number; method: string };
        return new Response(
          JSON.stringify(
            request.method === "getMultipleAccounts"
              ? lpResponse({ id: request.id })
              : { ...mintResponse(), id: request.id },
          ),
        );
      }
      if (u.endsWith("/report")) return new Response(JSON.stringify(rugCheckPayload()));
      return new Response(JSON.stringify(bundlerPayload()));
    });
    const lane = { maxAttempts: 2, pacingMs: 1_000, maxResponseBytes: 65_536 };
    const session = new PaperRequestSession({
      executionContext: "PAPER_SIMULATION",
      fetchFn,
      clock: Date.now,
      timers: { setTimeout, clearTimeout },
      limits: {
        lifetimeMs: 60_000,
        maxHttpAttempts: 8,
        requestTimeoutMs: 20_000,
        lanes: {
          SOLANA_RPC: { ...lane, pacingMs: 2_500 },
          RUGCHECK: lane,
          SOLANA_TRACKER: lane,
          DEXSCREENER: lane,
        },
      },
      onExchangeComplete: (observed) => {
        const component = purposeComponent.get(observed.entry.purpose)!;
        const result = captureCpmmSecurityExchange(component, observed);
        if (result.ok) captured[component] = result.exchange;
      },
    });
    let runtimeResult: CpmmPaperSecurityResult;
    let ledger: readonly PaperRequestLedgerEntry[];
    try {
      session.open();
      const settle = async <T>(p: Promise<T>): Promise<T> => {
        let done = false;
        void p.finally(() => (done = true));
        while (!done) await vi.advanceTimersByTimeAsync(100);
        return p;
      };
      for (const spy of fsReadSpies) spy.mockClear();
      const lpId = session.nextJsonRpcId();
      await settle(
        session.dispatch({
          lane: "SOLANA_RPC",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.LP_BATCH,
          requestedIdentity: POOL,
          url: RPC_URL,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: lpRequest(lpId, lpKeys()),
          jsonRpcId: lpId,
        }),
      );
      const mintId = session.nextJsonRpcId();
      await settle(
        session.dispatch({
          lane: "SOLANA_RPC",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.MINT_ACCOUNT,
          requestedIdentity: CANDIDATE,
          url: RPC_URL,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: mintRequest(mintId, CANDIDATE),
          jsonRpcId: mintId,
        }),
      );
      await settle(
        session.dispatch({
          lane: "RUGCHECK",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.RUGCHECK,
          requestedIdentity: CANDIDATE,
          url: `https://rugcheck.synthetic.test/v1/tokens/${CANDIDATE}/report`,
          method: "GET",
          headers: { "x-api-key": PROVIDER_KEY },
        }),
      );
      await settle(
        session.dispatch({
          lane: "SOLANA_TRACKER",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.BUNDLER,
          requestedIdentity: CANDIDATE,
          url: `https://tracker.synthetic.test/tokens/${CANDIDATE}/bundlers?k=${PROVIDER_KEY}`,
          method: "GET",
        }),
      );
      ledger = session.getLedgerSince(0);
      const evidence = evidenceOf({
        lp: captured.LP_BATCH!,
        mintAccount: captured.MINT_ACCOUNT!,
        rugCheck: captured.RUGCHECK!,
        bundler: captured.BUNDLER!,
      });
      runtimeResult = await runtime(evidence);
      for (const spy of fsReadSpies) expect(spy).not.toHaveBeenCalled();
    } finally {
      session.stop("TEST_DONE");
      vi.useRealTimers();
    }
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(runtimeResult.lp.status).toBe("QUALIFIED");
    expect(runtimeResult.aggregate.lpAndAuthoritiesSatisfied).toBe(true);
    const evidence = evidenceOf({
      lp: captured.LP_BATCH!,
      mintAccount: captured.MINT_ACCOUNT!,
      rugCheck: captured.RUGCHECK!,
      bundler: captured.BUNDLER!,
    });
    const runtimeSnapshot = JSON.stringify(runtimeResult);
    const input = sealInput(evidence, runtimeResult);
    input.ledger = ledger;
    const result = sealCpmmSecurityEvidence(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const v = await verify(result.outDir);
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.transport).toMatchObject({ contradictions: [], missingTiming: [] });
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", lpAndAuthoritiesSatisfied: true });
    expect(v.recomputation.recomputed).toEqual(
      JSON.parse(JSON.stringify(projectCpmmSecurityRuntimeClaim(runtimeResult))),
    );
    const reconstruction = reconstructCpmmSecurityRawEvidence(result.outDir);
    expect(reconstruction).not.toBeNull();
    expect(reconstruction!.bodyUnavailable).toEqual([]);
    expect(reconstruction!.requestUnavailable).toEqual([]);
    expect(reconstruction!.evidence).toEqual(evidence);
    expect(allBundleText(result.outDir)).not.toContain(PROVIDER_KEY);
    // A seal failure leaves the runtime result unchanged.
    expect(sealCpmmSecurityEvidence(input)).toMatchObject({
      ok: false,
      code: "OUTPUT_DIRECTORY_EXISTS",
    });
    expect(sealCpmmSecurityEvidence({ ...input, bundleId: ".." })).toMatchObject({ ok: false });
    expect(JSON.stringify(runtimeResult)).toBe(runtimeSnapshot);
  });

  it("SV17 binding export: context only when established, digest of the bytes read", async () => {
    const { dir } = await sealed();
    const bound = await verifyCpmmSecurityEvidenceForBinding(dir);
    expect(bound.manifestSha256).toBe(sha(readFileSync(filePath(dir, F.manifest))));
    expect(bound.context).not.toBeNull();
    expect(Object.keys(bound.context!).sort()).toEqual([
      "decisionTimeMs",
      "decisionTimeSource",
      "evaluatorConstants",
      "minimumContextSlot",
      "scoped",
      "slotFloorSource",
      "target",
      "targetSource",
    ]);
    expect(bound.context).toMatchObject({
      target: TARGET,
      targetSource: "SUPPLIED_TARGET",
      decisionTimeMs: D,
      decisionTimeSource: "SUPPLIED_DECISION_TIME",
      minimumContextSlot: FLOOR,
      slotFloorSource: "SUPPLIED_SLOT_FLOOR",
      evaluatorConstants: CPMM_SECURITY_EVALUATOR_CONSTANTS,
    });
    const text = JSON.stringify(bound.context);
    for (const forbidden of [
      "stored",
      "entries",
      "runtimeClaim",
      "requestBody",
      "jsonRpcId",
      "sha256",
    ]) {
      expect(text).not.toContain(forbidden);
    }
    expect(deeplyFrozen(bound)).toBe(true);
    // Not established: no context.
    reseal(dir, { [F.runtimeClaims]: (d) => (d.claim.lp.code = "X") });
    const contradicted = await verifyCpmmSecurityEvidenceForBinding(dir);
    expect(contradicted.context).toBeNull();
    expect(contradicted.manifestSha256).toBe(sha(readFileSync(filePath(dir, F.manifest))));
    // Integrity failure: still the digest of the manifest bytes read.
    const plan = readFileSync(filePath(dir, F.plan));
    plan[5] = plan[5]! ^ 1;
    writeFileSync(filePath(dir, F.plan), plan);
    const failed = await verifyCpmmSecurityEvidenceForBinding(dir);
    expect(failed.verification.integrity.status).toBe("FAILED");
    expect(failed.context).toBeNull();
    expect(failed.manifestSha256).toBe(sha(readFileSync(filePath(dir, F.manifest))));
  });

  it("SV17b binding export: the additive plan projection whenever integrity holds (Q §4)", async () => {
    const { dir } = await sealed();
    const bound = await verifyCpmmSecurityEvidenceForBinding(dir);
    expect(Object.keys(bound).sort()).toEqual([
      "context",
      "ledger",
      "manifestSha256",
      "plan",
      "schema",
      "sessionLanes",
      "verification",
    ]);
    // T3: the schema projection; schema 1 has no policy, capture ledger or detection policy.
    expect(bound.schema).toEqual({
      evidenceSchemaVersion: 1,
      requirementPolicy: null,
      captureLedger: null,
      responseDetectionPolicyId: null,
    });
    expect(bound.plan).toEqual({ target: TARGET, decisionTimeMs: D, minimumContextSlot: FLOOR });
    expect(Object.keys(bound.plan!.target).sort()).toEqual(["candidateMint", "poolAddress"]);
    expect(deeplyFrozen(bound.plan)).toBe(true);
    // The plan equals the context's copy, and is present without it.
    expect(bound.plan).toEqual({
      target: bound.context!.target,
      decisionTimeMs: bound.context!.decisionTimeMs,
      minimumContextSlot: bound.context!.minimumContextSlot,
    });
    reseal(dir, { [F.runtimeClaims]: (d) => (d.claim.lp.code = "X") });
    const contradicted = await verifyCpmmSecurityEvidenceForBinding(dir);
    expect(contradicted.context).toBeNull();
    expect(contradicted.plan).toEqual(bound.plan);
    // Integrity failure: no plan, like the ledger and lanes.
    const plan = readFileSync(filePath(dir, F.plan));
    plan[5] = plan[5]! ^ 1;
    writeFileSync(filePath(dir, F.plan), plan);
    const failed = await verifyCpmmSecurityEvidenceForBinding(dir);
    expect(failed.verification.integrity.status).toBe("FAILED");
    expect(failed.plan).toBeNull();
    expect(failed.ledger).toBeNull();
  });

  it("SV18 retention says whether evidence can be re-read, never whether it is valid", async () => {
    let { dir } = await sealed({
      evidence: evidenceOf({
        rugCheck: ex("RUGCHECK", { body: json(rugCheckPayload({ note: `x ${PROVIDER_KEY}` })) }),
      }),
    });
    let v = await verify(dir);
    expect(v.retention.status).toBe("LIMITED");
    expect(v.retention.components!.RUGCHECK).toEqual({
      presence: "EXCHANGE",
      request: null,
      response: "REDACTED",
      responseClass: "PROVIDER_JSON",
      handling: "REDACTED",
    });
    expect(componentOf(v, "RUGCHECK").status).toBe("LIMITED_BY_REDACTION");
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", lpAndAuthoritiesSatisfied: true });
    ({ dir } = await sealed({
      evidence: evidenceOf({
        lp: ex("LP_BATCH", { body: json(lpResponse({ lpMintSupply: 100_001n })) }),
      }),
    }));
    v = await verify(dir);
    expect(v.retention.status).toBe("COMPLETE");
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", lpAndAuthoritiesSatisfied: false });
  });

  it("SV19 every metadata-decided code gives the same component result for any body", async () => {
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence: evidenceOf(),
    });
    if (!built.ok) throw new Error(built.code);
    const base = built.params;
    type Edit = (p: Doc) => void;
    const wrapper = (key: "mintAccount" | "rugCheck" | "bundler"): Record<string, Edit> => ({
      EVIDENCE_MISSING: (p) => delete p.evidence[key],
      COMPLETION_TIME_MISSING: (p) => (p.evidence[key].timing.completedAtMs = null),
      RETRIEVAL_TIMES_INVALID: (p) =>
        (p.evidence[key].timing.completedAtMs = p.evidence[key].timing.dispatchedAtMs - 1),
      RETRIEVAL_TIME_MISMATCH: (p) => (p.evidence[key].evidence.retrievedAtMs += 1),
      FUTURE_DATED_EVIDENCE: (p) => {
        p.evidence[key].timing = { dispatchedAtMs: D + 10, completedAtMs: D + 20 };
        p.evidence[key].evidence.retrievedAtMs = D + 10;
      },
      COMPLETED_AFTER_DECISION: (p) => (p.evidence[key].timing.completedAtMs = D + 1),
      STALE_RETRIEVAL_EVIDENCE: (p) => {
        p.evidence[key].timing = { dispatchedAtMs: D - 20_000, completedAtMs: D - 19_000 };
        p.evidence[key].evidence.retrievedAtMs = D - 20_000;
      },
      REQUEST_IDENTITY_MISMATCH: (p) => (p.evidence[key].evidence.requestedMint = OTHER_MINT),
      REQUEST_NOT_OK: (p) => (p.evidence[key].evidence.httpStatus = 500),
      RESPONSE_INCOMPLETE: (p) => (p.evidence[key].evidence.bodyComplete = false),
    });
    const edits: Record<Component, Record<string, Edit>> = {
      LP_BATCH: {
        EVIDENCE_MISSING: (p) => delete p.evidence.lp,
        RETRIEVAL_TIMES_INVALID: (p) =>
          (p.evidence.lp.completedAtMs = p.evidence.lp.dispatchedAtMs - 1),
        FUTURE_DATED_EVIDENCE: (p) => {
          p.evidence.lp.dispatchedAtMs = D + 10;
          p.evidence.lp.completedAtMs = D + 20;
        },
        COMPLETED_AFTER_DECISION: (p) => (p.evidence.lp.completedAtMs = D + 1),
        STALE_RETRIEVAL_EVIDENCE: (p) => {
          p.evidence.lp.dispatchedAtMs = D - 20_000;
          p.evidence.lp.completedAtMs = D - 19_000;
        },
        INVALID_TRANSPORT_METADATA: (p) => (p.evidence.lp.httpStatus = null),
        INVALID_REQUEST_METADATA: (p) => (p.evidence.lp.requestedAddresses[0] = "not-base58"),
        REQUEST_NOT_OK: (p) => (p.evidence.lp.httpStatus = 500),
        RESPONSE_INCOMPLETE: (p) => (p.evidence.lp.bodyComplete = false),
      },
      MINT_ACCOUNT: {
        ...wrapper("mintAccount"),
        INVALID_TRANSPORT_METADATA: (p) => (p.evidence.mintAccount.evidence.httpStatus = null),
        INVALID_REQUEST_METADATA: (p) => (p.evidence.mintAccount.evidence.expectedRequestId = -1),
      },
      RUGCHECK: wrapper("rugCheck"),
      BUNDLER: wrapper("bundler"),
    };
    const setBody: Record<Component, (p: Doc, body: unknown) => void> = {
      LP_BATCH: (p, b) => p.evidence.lp && (p.evidence.lp.response = b),
      MINT_ACCOUNT: (p, b) =>
        p.evidence.mintAccount && (p.evidence.mintAccount.evidence.response = b),
      RUGCHECK: (p, b) => p.evidence.rugCheck && (p.evidence.rugCheck.evidence.payload = b),
      BUNDLER: (p, b) => p.evidence.bundler && (p.evidence.bundler.evidence.payload = b),
    };
    const parts: Record<Component, readonly string[]> = {
      LP_BATCH: ["lp"],
      MINT_ACCOUNT: ["mintAuthority", "freezeAuthority", "tokenProgram"],
      RUGCHECK: ["rugCheck"],
      BUNDLER: ["bundler"],
    };
    const original: Record<Component, unknown> = {
      LP_BATCH: base.evidence.lp!.response,
      MINT_ACCOUNT: base.evidence.mintAccount!.evidence.response,
      RUGCHECK: base.evidence.rugCheck!.evidence.payload,
      BUNDLER: base.evidence.bundler!.evidence.payload,
    };
    for (const component of COMPONENTS) {
      expect(Object.keys(edits[component]).sort()).toEqual(
        [...CPMM_SECURITY_METADATA_DECIDED_CODES[component]].sort(),
      );
      for (const [code, edit] of Object.entries(edits[component])) {
        const results: string[] = [];
        for (const body of [original[component], null, { unrelated: true }, [1, 2, 3]]) {
          const params = structuredClone(base) as Doc;
          edit(params);
          setBody[component](params, body);
          const claim = projectCpmmSecurityRuntimeClaim(
            await evaluateCpmmPaperSecurityContext(params as CpmmPaperSecurityParams),
          ) as Doc;
          expect({ component, code, got: claim[parts[component][0]!].code }).toEqual({
            component,
            code,
            got: code,
          });
          results.push(JSON.stringify(parts[component].map((k) => claim[k])));
        }
        expect(new Set(results).size).toBe(1);
      }
    }
    // A body-dependent code is not body-independent.
    const withBody = projectCpmmSecurityRuntimeClaim(await evaluateCpmmPaperSecurityContext(base));
    const nullBody = structuredClone(base) as Doc;
    nullBody.evidence.rugCheck.evidence.payload = null;
    const withoutBody = projectCpmmSecurityRuntimeClaim(
      await evaluateCpmmPaperSecurityContext(nullBody as CpmmPaperSecurityParams),
    );
    expect(withoutBody.rugCheck.code).toBe("RESPONSE_NOT_JSON");
    expect(withBody.rugCheck.code).toBeNull();
    expect(
      (CPMM_SECURITY_METADATA_DECIDED_CODES.RUGCHECK as readonly string[]).includes(
        "RESPONSE_NOT_JSON",
      ),
    ).toBe(false);
  });

  it("SV20 evaluator constants: canonical form, reordering, unsupported versions, pinned seed", async () => {
    const constantsText = JSON.stringify(CPMM_SECURITY_EVALUATOR_CONSTANTS);
    expect(constantsText).toContain('{"$bigint":"');
    expect(CPMM_SECURITY_EVALUATOR_CONSTANTS).toMatchObject({
      lpMintSeed: "pool_lp_mint",
      lpMintSeedSource: "PINNED_LITERAL",
    });
    const sortedKeys = (value: unknown): boolean =>
      value === null || typeof value !== "object"
        ? true
        : Array.isArray(value)
          ? value.every(sortedKeys)
          : JSON.stringify(Object.keys(value)) === JSON.stringify(Object.keys(value).sort()) &&
            Object.values(value).every(sortedKeys);
    const { dir: template } = await sealed();
    expect(sortedKeys(readDoc(template, F.plan).evaluatorConstants)).toBe(true);
    const fresh = async () => (await sealed()).dir;
    const editBoth = (dir: string, edit: (c: Doc) => void) =>
      reseal(dir, {
        [F.plan]: (p) => edit(p.evaluatorConstants),
        [F.manifest]: (m) => edit(m.evaluatorConstants),
      });
    const reverseKeys = (value: Doc): Doc =>
      value === null || typeof value !== "object"
        ? value
        : Array.isArray(value)
          ? value.map(reverseKeys)
          : Object.fromEntries(
              Object.keys(value)
                .reverse()
                .map((k) => [k, reverseKeys(value[k])]),
            );
    const dir = await fresh();
    reseal(dir, {
      [F.plan]: (p) => (p.evaluatorConstants = reverseKeys(p.evaluatorConstants)),
      [F.manifest]: (m) => (m.evaluatorConstants = reverseKeys(m.evaluatorConstants)),
    });
    expect(Object.keys(readDoc(dir, F.plan).evaluatorConstants)[0]).not.toBe(
      Object.keys(CPMM_SECURITY_EVALUATOR_CONSTANTS!).sort()[0],
    );
    let v = await verify(dir);
    expect(v.integrity.status).toBe("VERIFIED");
    expect(v.scoped.status).toBe("ESTABLISHED");
    const unsupported = async (edit: (c: Doc) => void) => {
      const d = await fresh();
      editBoth(d, edit);
      const result = await verify(d);
      expect(result.integrity.status).toBe("VERIFIED");
      expect(result.recomputation).toMatchObject({
        status: "NOT_EVALUATED",
        findings: ["EVALUATOR_VERSION_UNSUPPORTED"],
      });
      expect(result.scoped).toMatchObject({
        status: "NOT_ESTABLISHED",
        reasons: ["EVALUATOR_VERSION_UNSUPPORTED"],
      });
      expect(result.retention.status).toBe("COMPLETE");
    };
    await unsupported((c) => {
      const replace = (value: Doc): boolean => {
        if (value === null || typeof value !== "object") return false;
        for (const [k, inner] of Object.entries(value as Record<string, Doc>)) {
          if (inner !== null && typeof inner === "object" && "$bigint" in inner) {
            value[k] = Number(inner.$bigint);
            return true;
          }
          if (replace(inner)) return true;
        }
        return false;
      };
      expect(replace(c)).toBe(true);
    });
    await unsupported((c) => (c.lpPolicyId = `${c.lpPolicyId}-x`));
    await unsupported((c) => (c.lpMintSeed = "pool_lp_mint_other"));
    await unsupported((c) => (c.extra = 1));
    // The pinned literal derives the LP mint Stage 4a accepts; another seed is refused.
    expect(CPMM_LP_MINT_SEED_PINNED).toBe("pool_lp_mint");
    const otherSeedMint = await deriveLpMint("pool_lp_mint_other");
    expect(otherSeedMint).not.toBe(LP_MINT);
    const result = await runtime(
      evidenceOf({
        lp: ex("LP_BATCH", {
          body: json(lpResponse({ lpMint: otherSeedMint })),
          requestBody: lpRequest(LP_ID, lpKeys(otherSeedMint)),
        }),
      }),
    );
    expect(result.lp).toMatchObject({ code: "LP_MINT_ADDRESS_NOT_CANONICAL", satisfied: false });
    v = await verify(template);
    expect(v.scoped.lp).toMatchObject({ status: "QUALIFIED" });
  });

  it("SV21 different LP and mint context slots are reported without a coherence claim", async () => {
    const { dir } = await sealed({
      evidence: evidenceOf({
        lp: ex("LP_BATCH", { body: json(lpResponse({ slot: SLOT + 7 })) }),
        mintAccount: ex("MINT_ACCOUNT", { body: json(mintResponse({ slot: SLOT + 99 })) }),
      }),
    });
    const v = await verify(dir);
    expect(v.scoped).toMatchObject({
      status: "ESTABLISHED",
      slots: { lpContextSlot: SLOT + 7, mintContextSlot: SLOT + 99, slotCoherence: "NOT_CLAIMED" },
    });
    expect(v.recomputation.status).toBe("REPRODUCED");
  });

  it("constants that cannot be encoded refuse sealing and verification", async () => {
    const { dir, input } = await sealed();
    vi.resetModules();
    vi.doMock("../candidate-scanner/RaydiumCpmmLpEvidence.js", async (importOriginal) => {
      const actual = await importOriginal<typeof LpEvidenceModule>();
      return {
        ...actual,
        CPMM_LP_EVIDENCE_POLICY: { ...actual.CPMM_LP_EVIDENCE_POLICY, broken: Number.NaN },
      };
    });
    try {
      const fresh = await import("./cpmm-security-evidence.js");
      expect(fresh.CPMM_SECURITY_EVALUATOR_CONSTANTS).toBeNull();
      const again = { ...input, projectRoot: newRoot() };
      expect(fresh.sealCpmmSecurityEvidence(again)).toEqual({
        ok: false,
        code: "SEAL_REFUSED:EVALUATOR_CONSTANTS_INVALID",
      });
      expect(existsSync(path.join(again.projectRoot, "data"))).toBe(false);
      const v = await fresh.verifyCpmmSecurityEvidence(dir);
      expect(v.integrity).toEqual({ status: "FAILED", problems: ["EVALUATOR_CONSTANTS_INVALID"] });
      expect(v.scoped.status).toBe("NOT_ESTABLISHED");
    } finally {
      vi.doUnmock("../candidate-scanner/RaydiumCpmmLpEvidence.js");
      vi.resetModules();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// T3: security evidence schema 2 (cpmm-t3-provider-requirements-step7-contract.md §3, §7, §10, §11)
// ---------------------------------------------------------------------------------------------

describe("T3 schema 2: policy, provider metrics, capture ledger and storage withholding", () => {
  const POLICY = CPMM_T3_REQUIREMENT_POLICY_V1;
  const pendingForm = (e: PaperRequestLedgerEntry): PaperRequestLedgerEntry => ({
    ...e,
    completedAtMs: null,
    httpStatus: null,
    bodyComplete: false,
    error: null,
  });
  /** Runtime and seal under the policy; `capture` edits the capture ledger (default: the final). */
  async function sealedV2(
    o: {
      evidence?: CpmmSecurityRawEvidence;
      capture?: (ledger: PaperRequestLedgerEntry[]) => PaperRequestLedgerEntry[];
      lanes?: typeof LANES;
    } = {},
  ) {
    const evidence = o.evidence ?? evidenceOf();
    const ledger = ledgerOf(evidence);
    const captureLedger = (o.capture ?? ((l) => l))(ledger.map((e) => ({ ...e })));
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence,
      requirementPolicy: POLICY,
      captureLedger: captureLedger.map(projectCpmmSecurityCaptureEntry),
    });
    if (!built.ok) throw new Error(built.code);
    const runtimeResult = await evaluateCpmmPaperSecurityContext(built.params);
    const input = sealInput(evidence, runtimeResult, {
      requirementPolicy: structuredClone(POLICY),
      captureLedger,
      ...(o.lanes === undefined ? {} : { sessionLanes: o.lanes }),
    });
    const result = sealCpmmSecurityEvidence(input);
    return { input, result, runtimeResult, captureLedger };
  }

  it("T3-SCHEMA2: a complete V4 bundle verifies; the claim carries the metrics, policy and codes", async () => {
    const { result, runtimeResult } = await sealedV2();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(readDoc(result.outDir, F.manifest).evidenceSchemaVersion).toBe(2);
    const plan = readDoc(result.outDir, F.plan);
    expect(plan.requirementPolicy).toEqual(POLICY);
    expect(plan.captureLedger.map((e: Doc) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(Object.keys(plan.captureLedger[0]).sort()).toEqual([
      "bodyComplete",
      "completedAtMs",
      "dispatchedAtMs",
      "error",
      "httpStatus",
      "lane",
      "owner",
      "purpose",
      "requestedIdentity",
      "seq",
    ]);
    const claim = readDoc(result.outDir, F.runtimeClaims).claim;
    expect(claim.rugCheck.metrics).toEqual({
      rugScore: 150,
      hasDangerRisk: false,
      top10HolderPct: 0.09,
      holdersCount: 450,
    });
    expect(claim.bundler).toMatchObject({ bundlerPct: 0.02, currentHoldingPct: 0.025 });
    expect(claim.aggregate).toMatchObject({
      rugCheckRequirement: "REQUIRED",
      securityRequirementsComplete: true,
      requirementCodes: [],
      policy: POLICY,
    });
    expect(runtimeResult.aggregate.securityRequirementsComplete).toBe(true);
    const bound = await verifyCpmmSecurityEvidenceForBinding(result.outDir);
    const v = bound.verification;
    expect(v.integrity.status).toBe("VERIFIED");
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.scoped).toMatchObject({
      status: "ESTABLISHED",
      rugCheckRequirement: "REQUIRED",
      bundlerRequirement: "REQUIRED",
      securityRequirementsComplete: true,
      outstanding: [],
      requirementCodes: [],
      rugCheck: { status: "AVAILABLE", code: null, available: true, basis: "FULL" },
      bundler: { status: "QUALIFIED_PAPER_PROXY", code: null, available: true, basis: "FULL" },
    });
    expect(bound.schema).toMatchObject({ evidenceSchemaVersion: 2, requirementPolicy: POLICY });
    expect(bound.schema!.captureLedger).toHaveLength(4);
    expect(v.flags).toEqual(CPMM_SECURITY_EVIDENCE_FALSE_FLAGS);
  });

  it("T3-D01/D02 (Stage 4b): completion is decided by the capture ledger, recomputed from the sealed copy", async () => {
    const atD = ex("RUGCHECK", { completedAtMs: D });
    // D01: complete in the capture ledger at D (inclusive): usable.
    const d01 = await sealedV2({ evidence: evidenceOf({ rugCheck: atD }) });
    expect(d01.runtimeResult.rugCheck.status).toBe("AVAILABLE");
    // D02: pending at capture, completed at D in the final ledger: not complete by D.
    const d02 = await sealedV2({
      evidence: evidenceOf({ rugCheck: atD }),
      capture: (l) => l.map((e) => (e.seq === SEQ.RUGCHECK ? pendingForm(e) : e)),
    });
    expect(d02.result.ok).toBe(true);
    expect(d02.runtimeResult.rugCheck.status).toBe("COMPLETED_AFTER_DECISION");
    const v = await verifyCpmmSecurityEvidence((d02.result as { outDir: string }).outDir);
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.scoped).toMatchObject({
      securityRequirementsComplete: false,
      requirementCodes: ["REQUIRED_COMPONENT_UNAVAILABLE:RUGCHECK"],
      rugCheck: { status: "COMPLETED_AFTER_DECISION", available: false },
    });
    // D03 (Stage 4b part): the sealed capture ledger edited to show it complete; the claim no
    // longer reproduces.
    const dir = (d02.result as { outDir: string }).outDir;
    const plan = readDoc(dir, F.plan);
    plan.captureLedger = plan.captureLedger.map((e: Doc) =>
      e.seq === SEQ.RUGCHECK ? projectCpmmSecurityCaptureEntry(atD.entry) : e,
    );
    writeDoc(dir, F.plan, plan);
    rehash(dir);
    const tampered = await verifyCpmmSecurityEvidence(dir);
    expect(tampered.integrity.status).toBe("VERIFIED");
    expect(tampered.recomputation.status).toBe("MISMATCH");
    expect(tampered.scoped.securityRequirementsComplete).toBe(false);
    // LP and mint pending at capture are refused the same way.
    const lpPending = await sealedV2({
      capture: (l) => l.map((e) => (e.seq === SEQ.LP_BATCH ? pendingForm({ ...e }) : e)),
      evidence: evidenceOf({ lp: ex("LP_BATCH") }),
    });
    expect(lpPending.result.ok).toBe(false);
    expect((lpPending.result as { code: string }).code).toBe(
      `SEAL_REFUSED:CAPTURE_LEDGER_TRANSITION:${SEQ.LP_BATCH}`,
    );
  });

  it("T3-D04 (seal): a capture entry the final ledger contradicts is refused", async () => {
    const refusedCode = async (
      capture: (l: PaperRequestLedgerEntry[]) => PaperRequestLedgerEntry[],
      evidence = evidenceOf(),
    ) => {
      const { result } = await sealedV2({ evidence, capture });
      expect(result.ok).toBe(false);
      return (result as { code: string }).code.replace(/^SEAL_REFUSED:/, "");
    };
    // Complete at capture, different later.
    expect(
      await refusedCode((l) =>
        l.map((e) => (e.seq === 3 ? { ...e, completedAtMs: e.completedAtMs! - 1 } : e)),
      ),
    ).toBe("CAPTURE_LEDGER_TRANSITION:3");
    // Pending at capture, final completion before D.
    expect(await refusedCode((l) => l.map((e) => (e.seq === 4 ? pendingForm(e) : e)))).toBe(
      "CAPTURE_LEDGER_TRANSITION:4",
    );
    // A capture entry missing from the final ledger.
    expect(
      await refusedCode((l) => [
        ...l.slice(0, 3),
        {
          ...l[3]!,
          seq: 9,
          completedAtMs: null,
          httpStatus: null,
          bodyComplete: false,
          error: null,
        },
      ]),
    ).toBe("CAPTURE_LEDGER_TRANSITION:9");
  });

  it("T3-V03 (Stage 4b): the policy must be the recognized constant; schema 1 carries none", async () => {
    const evidence = evidenceOf();
    const runtimeResult = await runtime(evidence);
    for (const requirementPolicy of [
      { ...POLICY, id: "OTHER" },
      { ...POLICY, bundlerFields: [] },
      { ...POLICY, extra: 1 },
      { ...POLICY, thresholds: "Q" },
      null,
    ]) {
      const r = sealCpmmSecurityEvidence(
        sealInput(evidence, runtimeResult, {
          requirementPolicy,
          captureLedger: ledgerOf(evidence),
        }),
      );
      expect(r).toMatchObject({ ok: false, code: "SEAL_REFUSED:SECURITY_POLICY_UNRECOGNIZED" });
    }
    expect(
      sealCpmmSecurityEvidence(sealInput(evidence, runtimeResult, { requirementPolicy: POLICY })),
    ).toMatchObject({ ok: false, code: "SEAL_REFUSED:SECURITY_POLICY_UNRECOGNIZED" });
    // Resealed tampering of a genuine schema 2 bundle's policy.
    const { result } = await sealedV2();
    const dir = (result as { outDir: string }).outDir;
    const original = readDoc(dir, F.plan);
    for (const edit of [
      (p: Doc) => delete p.requirementPolicy,
      (p: Doc) => (p.requirementPolicy.id = "CPMM_T3_REQUIREMENT_POLICY_V2"),
      (p: Doc) => p.requirementPolicy.rugCheckFields.pop(),
      (p: Doc) => (p.requirementPolicy.extra = true),
      (p: Doc) => (p.requirementPolicy.rugCheck = "OPTIONAL"),
    ]) {
      const plan = structuredClone(original);
      edit(plan);
      writeDoc(dir, F.plan, plan);
      rehash(dir);
      const v = await verifyCpmmSecurityEvidence(dir);
      expect(v.integrity).toEqual({ status: "FAILED", problems: ["SECURITY_POLICY_UNRECOGNIZED"] });
    }
    // A policy added to a schema 1 bundle.
    const { dir: v1 } = await sealed();
    const plan1 = readDoc(v1, F.plan);
    plan1.requirementPolicy = structuredClone(POLICY);
    writeDoc(v1, F.plan, plan1);
    rehash(v1);
    expect((await verifyCpmmSecurityEvidence(v1)).integrity.problems).toEqual([
      "SECURITY_POLICY_UNRECOGNIZED",
    ]);
  });

  it("T3-B02: a provider body whose stored file would exceed maxFileBytes is withheld for that component only", async () => {
    const lanes = { ...LANES, RUGCHECK: { pacingMs: 5_000, maxResponseBytes: 4_194_304 } };
    // Quote-dense: every backslash pair doubles when stored as a UTF-8 string in a JSON file.
    const base = json(rugCheckPayload({ pad: "" })).length;
    const pad = "\\".repeat(Math.floor((4_194_304 - base) / 2));
    const body = json(rugCheckPayload({ pad }));
    expect(body.length).toBeLessThanOrEqual(4_194_304);
    const rugCheck = ex("RUGCHECK", { body, maxResponseBytes: 4_194_304 });
    const { result, runtimeResult } = await sealedV2({ evidence: evidenceOf({ rugCheck }), lanes });
    expect(runtimeResult.rugCheck.status).toBe("AVAILABLE");
    expect(result.ok).toBe(true);
    const dir = (result as { outDir: string }).outDir;
    const doc = readDoc(dir, F.exchanges.RUGCHECK);
    expect(doc.handling).toBe("WITHHELD_STORAGE_LIMIT");
    expect(doc.response).toEqual({
      state: "WITHHELD",
      originalBytes: body.length,
      originalSha256: sha(body),
    });
    const v = await verifyCpmmSecurityEvidence(dir);
    expect(v.integrity.status).toBe("VERIFIED");
    expect(v.recomputation.components!.RUGCHECK.basis).toBe("PARTIAL");
    expect(v.recomputation.components!.LP_BATCH.status).toBe("REPRODUCED");
    expect(v.recomputation.components!.MINT_ACCOUNT.status).toBe("REPRODUCED");
    expect(v.scoped).toMatchObject({
      status: "ESTABLISHED",
      lpAndAuthoritiesSatisfied: true,
      securityRequirementsComplete: false,
      rugCheck: null,
      requirementCodes: null,
    });
    expect((v.retention.components as Doc).RUGCHECK.handling).toBe("WITHHELD_STORAGE_LIMIT");

    // Schema 1 (no policy) keeps the Stage 4b rule: the same B02 body refuses the whole seal.
    const v1Input = sealInput(evidenceOf({ rugCheck }), await runtime(evidenceOf({ rugCheck })), {
      sessionLanes: lanes,
    });
    expect(sealCpmmSecurityEvidence(v1Input)).toEqual({
      ok: false,
      code: "SEAL_REFUSED:FILE_LIMIT",
    });
    expect(existsSync(path.join(v1Input.projectRoot, "data"))).toBe(false);
  }, 120_000);

  it("T3-B02 (verify): WITHHELD_STORAGE_LIMIT is refused in schema 1 and on RPC components", async () => {
    const withheld = (d: Doc) => {
      d.response = { state: "WITHHELD", originalBytes: 2, originalSha256: sha("{}") };
      d.handling = "WITHHELD_STORAGE_LIMIT";
    };
    const v1 = (await sealed()).dir;
    expect(readDoc(v1, F.manifest).evidenceSchemaVersion).toBe(1);
    reseal(v1, { [F.exchanges.RUGCHECK]: withheld });
    expect((await verifyCpmmSecurityEvidence(v1)).integrity.problems).toEqual([
      "EXCHANGE_HANDLING_INVALID",
    ]);
    const { result } = await sealedV2();
    const v2 = (result as { outDir: string }).outDir;
    reseal(v2, { [F.exchanges.LP_BATCH]: withheld });
    expect((await verifyCpmmSecurityEvidence(v2)).integrity.problems).toEqual([
      "EXCHANGE_HANDLING_INVALID",
    ]);
  });

  it("T3-B03: a report with more than 4,096 44-character address strings is WITHHELD_SCAN_INCONCLUSIVE; the seal succeeds", async () => {
    const lanes = { ...LANES, RUGCHECK: { pacingMs: 5_000, maxResponseBytes: 4_194_304 } };
    const address = (i: number) => `A${i.toString().padStart(6, "0")}`.padEnd(44, "B");
    const body = json(
      rugCheckPayload({
        markets: Array.from({ length: 4_100 }, (_, i) => ({ pubkey: address(i) })),
      }),
    );
    const rugCheck = ex("RUGCHECK", { body, maxResponseBytes: 4_194_304 });
    const { result } = await sealedV2({ evidence: evidenceOf({ rugCheck }), lanes });
    expect(result.ok).toBe(true);
    const dir = (result as { outDir: string }).outDir;
    expect(readDoc(dir, F.exchanges.RUGCHECK).handling).toBe("WITHHELD_SCAN_INCONCLUSIVE");
    const v = await verifyCpmmSecurityEvidence(dir);
    expect(v.scoped).toMatchObject({ status: "ESTABLISHED", securityRequirementsComplete: false });
  }, 120_000);

  it("T3-H01 (Stage 4b): without a policy the bundle is schema 1 and byte-identical in form", async () => {
    const { dir } = await sealed();
    expect(readDoc(dir, F.manifest).evidenceSchemaVersion).toBe(1);
    const plan = readDoc(dir, F.plan);
    expect(plan).not.toHaveProperty("requirementPolicy");
    expect(plan).not.toHaveProperty("captureLedger");
    const claim = readDoc(dir, F.runtimeClaims).claim;
    expect(Object.keys(claim.rugCheck).sort()).toEqual([
      "available",
      "code",
      "provenance",
      "status",
    ]);
    expect(Object.keys(claim.aggregate).sort()).toEqual([
      "bundlerRequirement",
      "lpAndAuthoritiesSatisfied",
      "outstanding",
      "rugCheckRequirement",
      "scope",
      "securityRequirementsComplete",
    ]);
    const v = await verifyCpmmSecurityEvidence(dir);
    expect(v.scoped).not.toHaveProperty("rugCheck");
    expect(v.scoped).not.toHaveProperty("requirementCodes");
    expect(v.scoped.securityRequirementsComplete).toBe(false);
  });
});

describe("T3 revision 4: schema 3 provider-response detection (Stage 4b, synthetic)", () => {
  const POLICY = CPMM_T3_REQUIREMENT_POLICY_V1;
  const DETECTION = CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1;
  /** The configured RPC URL's endpoint prefix and origin (both "https://rpc.synthetic.test"). */
  const ORIGIN = new URL(RPC_URL).origin;
  /** [SYNTHETIC] an ordinary public link of the kind a provider carries. */
  const LINK = "https://ipfs.io/ipfs/bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  const RETAINED: [string, string] = ["RETAINED", "ORIGINAL"];
  const SANITIZER: [string, string] = ["WITHHELD_SANITIZER", "WITHHELD"];
  const REDACTED: [string, string] = ["REDACTED", "REDACTED"];

  /** Runtime and seal under the requirement policy; schema 3 adds the detection policy. */
  async function sealT3(
    o: {
      evidence?: CpmmSecurityRawEvidence;
      schema?: 2 | 3;
      claim?: null;
      credentials?: { urls: string[]; additional: string[] };
    } = {},
  ) {
    const evidence = o.evidence ?? evidenceOf();
    const captureLedger = ledgerOf(evidence);
    let runtimeResult: CpmmPaperSecurityResult | null = null;
    if (o.claim !== null) {
      const built = buildCpmmSecurityEvaluationInput({
        target: TARGET,
        decisionTimeMs: D,
        minimumContextSlot: FLOOR,
        evidence,
        requirementPolicy: POLICY,
        captureLedger: captureLedger.map(projectCpmmSecurityCaptureEntry),
      });
      if (!built.ok) throw new Error(built.code);
      runtimeResult = await evaluateCpmmPaperSecurityContext(built.params);
    }
    const input = sealInput(evidence, runtimeResult, {
      requirementPolicy: structuredClone(POLICY),
      captureLedger,
      ...((o.schema ?? 3) === 3 ? { responseDetectionPolicy: structuredClone(DETECTION) } : {}),
      ...(o.credentials === undefined ? {} : { credentials: o.credentials }),
    });
    return { input, result: sealCpmmSecurityEvidence(input), runtimeResult };
  }
  const dirOf = (r: Awaited<ReturnType<typeof sealT3>>): string => {
    if (!r.result.ok) throw new Error(r.result.code);
    return r.result.outDir;
  };
  const rugBody = (body: Buffer) => evidenceOf({ rugCheck: ex("RUGCHECK", { body }) });
  const rugNote = (note: unknown) => rugBody(json(rugCheckPayload({ note })));
  /** Paths (relative to the bundle) of the files whose bytes contain `needle`. */
  const filesHolding = (dir: string, needle: string): string[] => {
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (readFileSync(full, "latin1").includes(needle)) {
          out.push(path.relative(dir, full).split(path.sep).join("/"));
        }
      }
    };
    walk(dir);
    return out.sort();
  };

  it("T3R4-SCHEMA3: a complete bundle seals schema 3 with the policy; the schema 2 content is carried over", async () => {
    const sealedBundle = await sealT3();
    const dir = dirOf(sealedBundle);
    expect(readDoc(dir, F.manifest).evidenceSchemaVersion).toBe(3);
    const plan = readDoc(dir, F.plan);
    expect(plan.responseDetectionPolicy).toEqual(DETECTION);
    expect(plan.requirementPolicy).toEqual(POLICY);
    expect(plan.captureLedger.map((e: Doc) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(readDoc(dir, F.runtimeClaims).claim.aggregate).toMatchObject({
      securityRequirementsComplete: true,
      requirementCodes: [],
      policy: POLICY,
    });
    const bound = await verifyCpmmSecurityEvidenceForBinding(dir);
    const v = bound.verification;
    expect(v.integrity.status).toBe("VERIFIED");
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.scoped).toMatchObject({ securityRequirementsComplete: true, requirementCodes: [] });
    expect(bound.schema).toMatchObject({
      evidenceSchemaVersion: 3,
      requirementPolicy: POLICY,
      responseDetectionPolicyId: DETECTION.id,
    });
    expect(bound.schema!.captureLedger).toHaveLength(4);
    expect(v.flags).toEqual(CPMM_SECURITY_EVIDENCE_FALSE_FLAGS);
    // Schema 2 projects no detection policy.
    const v2 = await verifyCpmmSecurityEvidenceForBinding(dirOf(await sealT3({ schema: 2 })));
    expect(v2.schema).toMatchObject({ evidenceSchemaVersion: 2, responseDetectionPolicyId: null });
  });

  it("A02-A04/A10/A13 (Stage 4b): ordinary links are retained in schema 3; the same bodies are withheld in schema 2", async () => {
    const evidence = evidenceOf({
      rugCheck: ex("RUGCHECK", { body: json(rugCheckPayload({ tokenMeta: { uri: LINK } })) }),
      bundler: ex("BUNDLER", { body: json(bundlerPayload({ image: `${LINK}?img=1` })) }),
    });
    const s3 = await sealT3({ evidence });
    const dir = dirOf(s3);
    expect(handling(dir, "RUGCHECK")).toEqual(RETAINED);
    expect(handling(dir, "BUNDLER")).toEqual(RETAINED);
    expect(s3.runtimeResult!.aggregate.securityRequirementsComplete).toBe(true);
    const v = await verifyCpmmSecurityEvidence(dir);
    expect(v.integrity.status).toBe("VERIFIED");
    expect(v.recomputation.status).toBe("REPRODUCED");
    expect(v.recomputation.components!.RUGCHECK.basis).toBe("FULL");
    expect(v.scoped).toMatchObject({ securityRequirementsComplete: true, requirementCodes: [] });
    // A10: the link text is held only by the provider exchange files.
    expect(filesHolding(dir, LINK)).toEqual([F.exchanges.BUNDLER, F.exchanges.RUGCHECK].sort());
    // A13 / A16: schema 2 keeps the legacy forms, so the same bodies are withheld (never residue).
    const s2 = await sealT3({ evidence, schema: 2 });
    const dir2 = dirOf(s2);
    expect(handling(dir2, "RUGCHECK")).toEqual(SANITIZER);
    expect(handling(dir2, "BUNDLER")).toEqual(SANITIZER);
    expect(filesHolding(dir2, LINK)).toEqual([]);
    const v2 = await verifyCpmmSecurityEvidence(dir2);
    expect(v2.integrity.status).toBe("VERIFIED");
    expect(v2.recomputation.components!.RUGCHECK.basis).toBe("PARTIAL");
    expect(v2.scoped).toMatchObject({ securityRequirementsComplete: false });
  });

  it("A06/A07: the configured endpoints are still detected in every form; another path on the RPC host too", async () => {
    const escapedSlashes = Buffer.from(
      JSON.stringify(rugCheckPayload({ note: ORIGIN })).replace(
        ORIGIN,
        ORIGIN.replace(/\//g, "\\/"),
      ),
      "utf8",
    );
    expect(escapedSlashes.toString()).toContain("https:\\/\\/rpc.synthetic.test");
    const cases: [string, CpmmSecurityRawEvidence][] = [
      ["literal", rugNote(ORIGIN)],
      ["upper-case", rugNote(ORIGIN.toUpperCase())],
      ["slash-escaped", rugBody(escapedSlashes)],
      ["percent-encoded", rugNote(encodeURIComponent(ORIGIN))],
      ["in a key", rugBody(json(rugCheckPayload({ [ORIGIN]: 1 })))],
      ["another path on the RPC host (A07)", rugNote(`${ORIGIN}/v2/other?x=1`)],
    ];
    for (const [label, evidence] of cases) {
      const dir = dirOf(await sealT3({ evidence, claim: null }));
      expect(handling(dir, "RUGCHECK"), label).toEqual(SANITIZER);
      expect(handling(dir, "BUNDLER"), label).toEqual(RETAINED);
      expect(filesHolding(dir, "rpc.synthetic.test"), label).toEqual([]);
      const v = await verifyCpmmSecurityEvidence(dir);
      expect(v.integrity.status, label).toBe("VERIFIED");
      expect(v.recomputation.components!.RUGCHECK.basis, label).toBe("PARTIAL");
    }
    // A07: the configured stream URL's origin, with an RPC URL also configured.
    const WS_URL = `wss://stream.synthetic.test/ws?api-key=${RPC_KEY}`;
    const credentials = { urls: [RPC_URL, WS_URL], additional: [...CREDENTIALS.additional] };
    const ws = dirOf(
      await sealT3({ evidence: rugNote("wss://stream.synthetic.test"), claim: null, credentials }),
    );
    expect(handling(ws, "RUGCHECK")).toEqual(SANITIZER);
    // ... while an ordinary link is still retained under the same two configured URLs.
    const ok = dirOf(await sealT3({ evidence: rugNote(LINK), claim: null, credentials }));
    expect(handling(ok, "RUGCHECK")).toEqual(RETAINED);
  });

  it("A08/A05 (Stage 4b): the whole configured URL, its key, and the provider key are redacted, never ORIGINAL", async () => {
    for (const [label, note] of [
      ["whole RPC URL", RPC_URL],
      ["RPC api-key value", RPC_KEY],
      ["provider key", PROVIDER_KEY],
    ] as const) {
      const sealedBundle = await sealT3({ evidence: rugNote(`see ${note} here`) });
      const dir = dirOf(sealedBundle);
      expect(handling(dir, "RUGCHECK"), label).toEqual(REDACTED);
      expect(allBundleText(dir).toLowerCase(), label).not.toContain(note.toLowerCase());
      const v = await verifyCpmmSecurityEvidence(dir);
      expect(v.integrity.status, label).toBe("VERIFIED");
      expect(v.recomputation.components!.RUGCHECK.basis, label).toBe("PARTIAL");
      expect(v.scoped.securityRequirementsComplete, label).toBe(false);
    }
  });

  it("A09: a base64 string decoding to a link is retained; one decoding to the RPC origin is withheld", async () => {
    const link = dirOf(await sealT3({ evidence: rugNote(b64(LINK)), claim: null }));
    expect(handling(link, "RUGCHECK")).toEqual(RETAINED);
    const origin = dirOf(await sealT3({ evidence: rugNote(b64(`${ORIGIN}/`)), claim: null }));
    expect(handling(origin, "RUGCHECK")).toEqual(["WITHHELD_BASE64_STRING_CREDENTIAL", "WITHHELD"]);
    // Schema 2: the decoded link is withheld too (legacy "https://" needle).
    const legacy = dirOf(await sealT3({ evidence: rugNote(b64(LINK)), claim: null, schema: 2 }));
    expect(handling(legacy, "RUGCHECK")).toEqual(["WITHHELD_BASE64_STRING_CREDENTIAL", "WITHHELD"]);
  });

  it("A11: RPC components keep the legacy forms in schema 3 (out of scope)", async () => {
    const mint = mintResponse();
    mint.result.value.data.parsed.info.uri = LINK;
    const evidence = evidenceOf({ mintAccount: ex("MINT_ACCOUNT", { body: json(mint) }) });
    const h3 = handling(dirOf(await sealT3({ evidence, claim: null })), "MINT_ACCOUNT");
    const h2 = handling(dirOf(await sealT3({ evidence, claim: null, schema: 2 })), "MINT_ACCOUNT");
    expect(h3).toEqual(SANITIZER);
    expect(h3).toEqual(h2);
  });

  it("A12/A17 (sanitizer): endpoint forms are never shorter than the legacy needle; the default path is unchanged", () => {
    const COMPLETE = { partial: false, parseJson: true } as const;
    const body = (note: string) => Buffer.from(JSON.stringify({ note }), "utf8");
    const status = (b: Buffer, secrets: readonly string[], urls?: string[]) =>
      sanitizeEvidenceBytes(
        b,
        secrets,
        COMPLETE,
        ...(urls === undefined ? [] : [{ configuredUrls: urls }]),
      ).status;
    const secrets = deriveEvidenceSecrets([RPC_URL], [PROVIDER_KEY]);
    // A17: the default path still detects any https link by the legacy 8-character prefix.
    for (const note of [LINK, "plain text", ORIGIN]) {
      const deflt = sanitizeEvidenceBytes(body(note), secrets, COMPLETE);
      expect(deflt.status, note).toBe(note === "plain text" ? "STORED" : "WITHHELD");
      expect(sanitizeEvidenceBytes(body(note), secrets, COMPLETE, undefined)).toEqual(deflt);
    }
    expect(status(body(LINK), secrets, [RPC_URL])).toBe("STORED");
    expect(status(body(ORIGIN), secrets, [RPC_URL])).toBe("WITHHELD");
    // A12: an authority shorter than 8 characters falls back to the URL's first 8 characters.
    const shortUrl = "ws://a/?k=SYNTHSHORTAUTHORITY01";
    const short = deriveEvidenceSecrets([shortUrl], []);
    expect(status(body("ws://a/?"), short, [shortUrl])).toBe("WITHHELD");
    expect(status(body("ws://a "), short, [shortUrl])).toBe("STORED");
    // A URL that does not parse keeps its legacy 8-character prefix.
    const notUrl = "synthetic-not-a-url-credential";
    expect(status(body("synthetic-"), [notUrl], [notUrl])).toBe("WITHHELD");
    expect(status(body("synthet"), [notUrl], [notUrl])).toBe("STORED");
    // A URL shorter than 8 characters is its own (whole) needle: redacted, never a shorter prefix.
    const tiny = sanitizeEvidenceBytes(body("x a://b y"), ["a://b"], COMPLETE, {
      configuredUrls: ["a://b"],
    });
    expect(tiny.status).toBe("STORED");
    expect((tiny as { stored: string }).stored).not.toContain("a://b");
    expect(status(body("x a:// y"), ["a://b"], ["a://b"])).toBe("STORED");
    // The detection input is explicit and validated.
    for (const bad of [
      { configuredUrls: ["https://not.a.secret.test"] },
      { configuredUrls: [RPC_URL], extra: 1 },
      { urls: [RPC_URL] },
      null,
    ]) {
      expect(() => sanitizeEvidenceBytes(body(LINK), secrets, COMPLETE, bad as never)).toThrow();
    }
  });

  it("T3R4-OVERLAP: a configured URL that is also a supplied or derived secret keeps the legacy rule", async () => {
    // [SYNTHETIC] configured URLs that derive the RPC URL as a query value and as a path segment.
    const viaQuery = `https://proxy.synthetic.test/?target=${encodeURIComponent(RPC_URL)}`;
    const viaPath = `https://proxy.synthetic.test/${encodeURIComponent(RPC_URL)}`;
    // The helper lists only URLs whose sole role is the configured endpoint.
    expect(deriveEvidenceEndpointDetection([RPC_URL], [PROVIDER_KEY])).toEqual({
      configuredUrls: [RPC_URL],
    });
    expect(deriveEvidenceEndpointDetection([RPC_URL], [RPC_URL, PROVIDER_KEY])).toEqual({
      configuredUrls: [],
    });
    expect(deriveEvidenceEndpointDetection([RPC_URL, viaQuery], [])).toEqual({
      configuredUrls: [viaQuery],
    });
    expect(deriveEvidenceEndpointDetection([RPC_URL, viaPath], [])).toEqual({
      configuredUrls: [viaPath],
    });
    // A duplicate configured URL has no other role.
    expect(deriveEvidenceEndpointDetection([RPC_URL, RPC_URL], [])).toEqual({
      configuredUrls: [RPC_URL],
    });
    // The secret list itself is unaffected by the roles.
    expect(deriveEvidenceSecrets([RPC_URL], [RPC_URL, PROVIDER_KEY])).toEqual(
      deriveEvidenceSecrets([RPC_URL], [PROVIDER_KEY]),
    );
    expect(() => deriveEvidenceEndpointDetection([""], [])).toThrow();

    // Seal level: an ordinary link is retained only when the RPC URL has the endpoint role alone.
    const handlingWith = async (credentials: { urls: string[]; additional: string[] }) =>
      handling(dirOf(await sealT3({ evidence: rugNote(LINK), credentials })), "RUGCHECK");
    expect(await handlingWith({ urls: [RPC_URL], additional: [PROVIDER_KEY] })).toEqual(RETAINED);
    for (const [label, credentials] of [
      ["independently supplied", { urls: [RPC_URL], additional: [RPC_URL, PROVIDER_KEY] }],
      ["derived from a query value", { urls: [RPC_URL, viaQuery], additional: [PROVIDER_KEY] }],
      ["derived from a path segment", { urls: [RPC_URL, viaPath], additional: [PROVIDER_KEY] }],
    ] as const) {
      const c = { urls: [...credentials.urls], additional: [...credentials.additional] };
      expect(await handlingWith(c), label).toEqual(SANITIZER);
      // The overlapping value is still redacted wherever it appears.
      const dir = dirOf(await sealT3({ evidence: rugNote(`see ${RPC_URL}`), credentials: c }));
      expect(handling(dir, "RUGCHECK"), label).toEqual(REDACTED);
    }
    // With the endpoint role alone the endpoint is still detected by its prefix.
    const echo = dirOf(
      await sealT3({ evidence: rugNote(ORIGIN), credentials: { urls: [RPC_URL], additional: [] } }),
    );
    expect(handling(echo, "RUGCHECK")).toEqual(SANITIZER);
  });

  it("A14: a missing, altered or misplaced detection policy is DETECTION_POLICY_UNRECOGNIZED", async () => {
    const evidence = evidenceOf();
    const runtimeResult = await runtime(evidence);
    // Seal: an unrecognized policy, or one without the requirement policy.
    for (const responseDetectionPolicy of [
      { ...DETECTION, id: "OTHER" },
      { ...DETECTION, scope: ["RUGCHECK"] },
      { ...DETECTION, extra: 1 },
      { ...DETECTION, redaction: "CHANGED" },
      null,
    ]) {
      const r = sealCpmmSecurityEvidence(
        sealInput(evidence, runtimeResult, {
          requirementPolicy: structuredClone(POLICY),
          captureLedger: ledgerOf(evidence),
          responseDetectionPolicy,
        }),
      );
      expect(r).toMatchObject({ ok: false, code: "SEAL_REFUSED:DETECTION_POLICY_UNRECOGNIZED" });
    }
    expect(
      sealCpmmSecurityEvidence(
        sealInput(evidence, runtimeResult, { responseDetectionPolicy: structuredClone(DETECTION) }),
      ),
    ).toMatchObject({ ok: false, code: "SEAL_REFUSED:DETECTION_POLICY_UNRECOGNIZED" });
    // Verify: resealed tampering of a genuine schema 3 bundle's policy.
    const dir = dirOf(await sealT3());
    const original = readDoc(dir, F.plan);
    for (const edit of [
      (p: Doc) => delete p.responseDetectionPolicy,
      (p: Doc) => (p.responseDetectionPolicy.id = "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V2"),
      (p: Doc) => p.responseDetectionPolicy.scope.pop(),
      (p: Doc) => p.responseDetectionPolicy.scope.push("LP_BATCH"),
      (p: Doc) => (p.responseDetectionPolicy.extra = true),
      (p: Doc) => (p.responseDetectionPolicy.configuredUrlDetection = "LEADING_8_CHARACTERS"),
    ]) {
      const plan = structuredClone(original);
      edit(plan);
      writeDoc(dir, F.plan, plan);
      rehash(dir);
      const v = await verifyCpmmSecurityEvidence(dir);
      expect(v.integrity.problems).toContain("DETECTION_POLICY_UNRECOGNIZED");
      expect(v.integrity.status).toBe("FAILED");
    }
    // A policy added to a schema 1 or schema 2 bundle.
    const { dir: v1 } = await sealed();
    const v2 = dirOf(await sealT3({ schema: 2 }));
    for (const target of [v1, v2]) {
      const plan = readDoc(target, F.plan);
      plan.responseDetectionPolicy = structuredClone(DETECTION);
      writeDoc(target, F.plan, plan);
      rehash(target);
      const v = await verifyCpmmSecurityEvidence(target);
      expect(v.integrity.problems).toContain("DETECTION_POLICY_UNRECOGNIZED");
    }
  });

  it("A15 (Stage 4b): schema 3 is sealed only with both policies; a schema label change without the policy fails", async () => {
    const dir = dirOf(await sealT3({ schema: 2 }));
    // A schema 2 bundle relabelled 3 (policy absent).
    reseal(dir, { [F.manifest]: (m) => (m.evidenceSchemaVersion = 3) });
    expect((await verifyCpmmSecurityEvidence(dir)).integrity.status).toBe("FAILED");
    // A schema 3 bundle relabelled 2 (policy present).
    const d3 = dirOf(await sealT3());
    reseal(d3, { [F.manifest]: (m) => (m.evidenceSchemaVersion = 2) });
    expect((await verifyCpmmSecurityEvidence(d3)).integrity.status).toBe("FAILED");
  });

  it("T3R4-D03 (Stage 4b): the schema 3 capture ledger is bound; an edited copy no longer reproduces", async () => {
    const atD = ex("RUGCHECK", { completedAtMs: D });
    const evidence = evidenceOf({ rugCheck: atD });
    const captureLedger = ledgerOf(evidence).map((e) =>
      e.seq === SEQ.RUGCHECK
        ? { ...e, completedAtMs: null, httpStatus: null, bodyComplete: false, error: null }
        : e,
    );
    const built = buildCpmmSecurityEvaluationInput({
      target: TARGET,
      decisionTimeMs: D,
      minimumContextSlot: FLOOR,
      evidence,
      requirementPolicy: POLICY,
      captureLedger: captureLedger.map(projectCpmmSecurityCaptureEntry),
    });
    if (!built.ok) throw new Error(built.code);
    const runtimeResult = await evaluateCpmmPaperSecurityContext(built.params);
    expect(runtimeResult.rugCheck.status).toBe("COMPLETED_AFTER_DECISION");
    const result = sealCpmmSecurityEvidence(
      sealInput(evidence, runtimeResult, {
        requirementPolicy: structuredClone(POLICY),
        captureLedger,
        responseDetectionPolicy: structuredClone(DETECTION),
      }),
    );
    if (!result.ok) throw new Error(result.code);
    const dir = result.outDir;
    expect(readDoc(dir, F.manifest).evidenceSchemaVersion).toBe(3);
    expect((await verifyCpmmSecurityEvidence(dir)).recomputation.status).toBe("REPRODUCED");
    const plan = readDoc(dir, F.plan);
    plan.captureLedger = plan.captureLedger.map((e: Doc) =>
      e.seq === SEQ.RUGCHECK ? projectCpmmSecurityCaptureEntry(atD.entry) : e,
    );
    writeDoc(dir, F.plan, plan);
    rehash(dir);
    const tampered = await verifyCpmmSecurityEvidence(dir);
    expect(tampered.integrity.status).toBe("VERIFIED");
    expect(tampered.recomputation.status).toBe("MISMATCH");
  });

  it("T3R4-B02: provider storage withholding is carried into schema 3", async () => {
    const lanes = { ...LANES, RUGCHECK: { pacingMs: 5_000, maxResponseBytes: 4_194_304 } };
    const base = json(rugCheckPayload({ pad: "" })).length;
    const pad = "\\".repeat(Math.floor((4_194_304 - base) / 2));
    const body = json(rugCheckPayload({ pad }));
    const evidence = evidenceOf({
      rugCheck: ex("RUGCHECK", { body, maxResponseBytes: 4_194_304 }),
    });
    const input = sealInput(evidence, null, {
      requirementPolicy: structuredClone(POLICY),
      captureLedger: ledgerOf(evidence),
      responseDetectionPolicy: structuredClone(DETECTION),
      sessionLanes: lanes,
    });
    const result = sealCpmmSecurityEvidence(input);
    if (!result.ok) throw new Error(result.code);
    expect(readDoc(result.outDir, F.manifest).evidenceSchemaVersion).toBe(3);
    expect(handling(result.outDir, "RUGCHECK")).toEqual(["WITHHELD_STORAGE_LIMIT", "WITHHELD"]);
    expect((await verifyCpmmSecurityEvidence(result.outDir)).integrity.status).toBe("VERIFIED");
  }, 120_000);
});
