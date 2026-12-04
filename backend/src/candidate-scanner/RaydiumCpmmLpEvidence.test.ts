/**
 * [SYNTHETIC TEST CONTEXT] Step 7 Stage 4a: Raydium CPMM LP evidence (offline, no I/O).
 *
 * Every response here is SYNTHETIC: built from the authoritative CPMM pool and vault fixtures and an
 * 82-byte SPL mint written at literal offsets in this file (independent of the parser constants).
 * The LP mint address comes from the installed `@solana/web3.js` `PublicKey.findProgramAddress`.
 * Contract: docs/research-planning/cpmm-lp-security-evidence-step7-contract.md (LS01-LS20).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import { parseSolanaRpcMintAccountResponse } from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";
import type * as MintParserModule from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";
import {
  checkCpmmLpResultBinding,
  evaluateRaydiumCpmmLpEvidence,
  findCpmmLpEvidenceExpiredAt,
  isGenuineCpmmLpResult,
  type CpmmLpEvaluationParams,
  type CpmmLpEvidenceResult,
} from "./RaydiumCpmmLpEvidence.js";

vi.mock("../providers/solana-rpc/SolanaRpcMintAccountParser.js", async (importOriginal) => {
  const actual = await importOriginal<typeof MintParserModule>();
  return {
    ...actual,
    parseSolanaRpcMintAccountResponse: vi.fn(actual.parseSolanaRpcMintAccountResponse),
  };
});
const parserSpy = vi.mocked(parseSolanaRpcMintAccountResponse);
const realParser = (
  await vi.importActual<typeof MintParserModule>(
    "../providers/solana-rpc/SolanaRpcMintAccountParser.js",
  )
).parseSolanaRpcMintAccountResponse;

afterEach(() => {
  parserSpy.mockClear();
});

// Literal identities (independent of module constants).
const CPMM_PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const LP_AUTHORITY = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL";
const WSOL = "So11111111111111111111111111111111111111112";
const POOL = FIXTURE_CPMM_POOL_ADDRESS;
const VAULT0 = FIXTURE_CPMM_TOKEN_0_VAULT;
const VAULT1 = FIXTURE_CPMM_TOKEN_1_VAULT;
/** Sorts before WSOL, so it is token_0. */
const CANDIDATE = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const OTHER_KEY = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const OTHER_POOL = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

const D = 1_800_000_000_000;
const SLOT = 300_000_000;
const REQUEST_ID = 7;

let LP_MINT = "";
beforeAll(async () => {
  const [pda] = await PublicKey.findProgramAddress(
    [Buffer.from("pool_lp_mint"), new PublicKey(POOL).toBytes()],
    new PublicKey(CPMM_PROGRAM),
  );
  LP_MINT = pda.toBase58();
});

interface MintOptions {
  mintTag?: readonly number[];
  mintAuthority?: string;
  mintBody?: string;
  supply?: bigint;
  decimals?: number;
  initialized?: number;
  freezeTag?: readonly number[];
  freezeBody?: string;
  length?: number;
}

/** 82-byte SPL Token mint at literal offsets: 0 tag, 4 authority, 36 supply, 44 decimals, 45 init, 46 tag, 50 freeze. */
function mintBytes(options: MintOptions = {}): Buffer {
  const bytes = Buffer.alloc(options.length ?? 82);
  const full = Buffer.alloc(82);
  full.set(options.mintTag ?? [1, 0, 0, 0], 0);
  full.set(new PublicKey(options.mintBody ?? options.mintAuthority ?? LP_AUTHORITY).toBytes(), 4);
  full.writeBigUInt64LE(options.supply ?? 100_000n, 36);
  full[44] = options.decimals ?? 9;
  full[45] = options.initialized ?? 1;
  full.set(options.freezeTag ?? [0, 0, 0, 0], 46);
  if (options.freezeBody !== undefined) full.set(new PublicKey(options.freezeBody).toBytes(), 50);
  full.copy(bytes, 0, 0, Math.min(82, bytes.length));
  return bytes;
}

interface BatchOptions {
  poolLpSupply?: bigint;
  poolLpMintDecimals?: number;
  poolLpMint?: string;
  authBump?: number;
  token0Program?: string;
  mint1Decimals?: number;
  vault0Mint?: string;
  mint?: MintOptions;
  lpMintOwner?: string;
  requested?: [string, string, string, string];
  dispatchedAtMs?: number;
  completedAtMs?: number;
  slot?: number;
}

type TestAccount = Record<string, unknown>;
interface TestEvidence {
  requestedAddresses: [string, string, string, string];
  expectedRequestId: number | string;
  dispatchedAtMs: number;
  completedAtMs: number;
  httpStatus: number;
  bodyComplete: boolean;
  response: {
    jsonrpc: unknown;
    id?: unknown;
    error?: unknown;
    result?: { context: { slot: unknown; apiVersion?: string }; value: unknown };
  };
}

function account(bytes: Buffer, owner: string): TestAccount {
  return {
    data: [bytes.toString("base64"), "base64"],
    executable: false,
    lamports: 2_039_280,
    owner,
    rentEpoch: 18446744073709552000,
    space: bytes.length,
  };
}

/** [SYNTHETIC] One getMultipleAccounts batch: pool, vault0 (candidate), vault1 (WSOL), LP mint. */
function batch(options: BatchOptions = {}): TestEvidence {
  const pool = createAuthoritativeRaydiumCpmmBuffer({
    authBump: options.authBump ?? 253,
    token0MintBase58: CANDIDATE,
    token1MintBase58: WSOL,
    token0VaultBase58: VAULT0,
    token1VaultBase58: VAULT1,
    token0ProgramBase58: options.token0Program ?? SPL_TOKEN,
    mint0Decimals: 6,
    mint1Decimals: options.mint1Decimals ?? 9,
    lpMintDecimals: options.poolLpMintDecimals ?? 9,
    lpMintBase58: options.poolLpMint ?? LP_MINT,
    lpSupply: options.poolLpSupply ?? 1_000_100n,
  });
  const vault0 = createAuthoritativeCpmmSplVaultBuffer({
    mintBase58: options.vault0Mint ?? CANDIDATE,
    ownerBase58: LP_AUTHORITY,
    rawAmount: 10_000_000_000n,
    state: 1,
  });
  const vault1 = createAuthoritativeCpmmSplVaultBuffer({
    mintBase58: WSOL,
    ownerBase58: LP_AUTHORITY,
    rawAmount: 50_000_000_000n,
    state: 1,
  });
  return {
    requestedAddresses: options.requested ?? [POOL, VAULT0, VAULT1, options.poolLpMint ?? LP_MINT],
    expectedRequestId: REQUEST_ID,
    dispatchedAtMs: options.dispatchedAtMs ?? D - 1_000,
    completedAtMs: options.completedAtMs ?? D - 400,
    httpStatus: 200,
    bodyComplete: true,
    response: {
      jsonrpc: "2.0",
      id: REQUEST_ID,
      result: {
        context: { slot: options.slot ?? SLOT, apiVersion: "2.2.0" },
        value: [
          account(pool, CPMM_PROGRAM),
          account(vault0, SPL_TOKEN),
          account(vault1, SPL_TOKEN),
          account(mintBytes(options.mint), options.lpMintOwner ?? SPL_TOKEN),
        ],
      },
    },
  };
}

function accountsOf(evidence: TestEvidence): TestAccount[] {
  return evidence.response.result?.value as TestAccount[];
}

function params(
  evidence: unknown,
  overrides: Partial<Record<keyof CpmmLpEvaluationParams, unknown>> = {},
): CpmmLpEvaluationParams {
  return {
    executionContext: "PAPER_SIMULATION",
    target: { poolAddress: POOL, candidateMint: CANDIDATE },
    decisionTimeMs: D,
    minimumContextSlot: SLOT - 100,
    evidence,
    ...overrides,
  } as CpmmLpEvaluationParams;
}

async function evaluate(
  evidence: unknown,
  overrides: Partial<Record<keyof CpmmLpEvaluationParams, unknown>> = {},
): Promise<CpmmLpEvidenceResult> {
  return evaluateRaydiumCpmmLpEvidence(params(evidence, overrides));
}

async function codeOf(evidence: unknown, overrides = {}): Promise<string | null> {
  return (await evaluate(evidence, overrides)).code;
}

function edited(edit: (evidence: TestEvidence) => void, options: BatchOptions = {}): TestEvidence {
  const evidence = batch(options);
  edit(evidence);
  return evidence;
}

function setData(evidence: TestEvidence, position: number, encoded: string): void {
  (accountsOf(evidence)[position] as TestAccount).data = [encoded, "base64"];
}

function base64At(evidence: TestEvidence, position: number): string {
  return ((accountsOf(evidence)[position] as TestAccount).data as [string, string])[0];
}

describe("LS01 genuine batch", () => {
  it("evaluates a complete batch with facts, provenance and binding; the result is frozen and genuine", async () => {
    const result = await evaluate(batch());
    expect(result.status).toBe("QUALIFIED");
    expect(result.code).toBeNull();
    expect(result.binding).toEqual({
      poolAddress: POOL,
      candidateMint: CANDIDATE,
      lpMint: LP_MINT,
      decisionTimeMs: D,
      minimumContextSlot: SLOT - 100,
      method: "CPMM_HOLDER_BURN_ONLY_V1",
      policy: "CPMM_LP_EVIDENCE_POLICY_V1",
      upstreamCommit: "b3187ae53a1b95a201f855a59024a12ca8f5b51a",
    });
    expect(result.facts).toEqual({
      poolLpSupply: "1000100",
      lpMintSupply: "100000",
      initialUnmintedLp: "100",
      issued: "1000000",
      burned: "900000",
      lpMintDecimals: 9,
      lpMintAuthority: LP_AUTHORITY,
      lpMintFreezeAuthority: null,
    });
    expect(result.provenance).toEqual({
      contextSlot: SLOT,
      requestId: REQUEST_ID,
      dispatchedAtMs: D - 1_000,
      completedAtMs: D - 400,
      retrievalAgeMs: 1_000,
      httpStatus: 200,
    });
    expect(result.evidenceBoundary).toEqual({ strategyGateAdmitted: false });
    expect(result.unresolvedUncertainties.join(" ")).toMatch(/deployed CPMM program bytecode/);
    expect(result.providerAssumptions.length).toBeGreaterThan(0);
    for (const part of [
      result,
      result.binding,
      result.facts,
      result.provenance,
      result.evidenceBoundary,
      result.providerAssumptions,
      result.unresolvedUncertainties,
    ]) {
      expect(Object.isFrozen(part)).toBe(true);
    }
    expect(isGenuineCpmmLpResult(result)).toBe(true);
    expect(parserSpy).toHaveBeenCalledTimes(1);
    expect(parserSpy.mock.calls[0]?.[3]).toBe("BASE64_LAYOUT");
  });

  it("the fixture LP mint is the real installed-SDK PDA and differs from the pool and vaults", () => {
    expect(LP_MINT).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(new Set([LP_MINT, POOL, VAULT0, VAULT1]).size).toBe(4);
  });
});

describe("LS02 method examples E1-E8", () => {
  const cases: readonly [
    string,
    bigint,
    bigint,
    string,
    string | null,
    string | null,
    string | null,
  ][] = [
    ["E1", 1_000_100n, 100_000n, "QUALIFIED", null, "1000000", "900000"],
    ["E2", 1_000_100n, 100_001n, "BELOW_THRESHOLD", null, "1000000", "899999"],
    ["E3", 1_000_100n, 1_000_000n, "BELOW_THRESHOLD", null, "1000000", "0"],
    ["E4", 1_000_100n, 0n, "QUALIFIED", null, "1000000", "1000000"],
    ["E5", 100n, 0n, "REFUSED", "LP_NO_ISSUED_SUPPLY", "0", "0"],
    ["E6", 99n, 0n, "REFUSED", "LP_SUPPLY_BELOW_BASELINE", null, null],
    ["E7", 1_000_100n, 1_000_001n, "REFUSED", "LP_SUPPLY_INCONSISTENT", "1000000", null],
    [
      "E8",
      18_446_744_073_709_551_615n,
      0n,
      "QUALIFIED",
      null,
      "18446744073709551515",
      "18446744073709551515",
    ],
  ];
  it.each(cases)(
    "%s: pool %s, mint %s",
    async (_id, poolLpSupply, lpMintSupply, status, code, issued, burned) => {
      const result = await evaluate(batch({ poolLpSupply, mint: { supply: lpMintSupply } }));
      expect(result.status).toBe(status);
      expect(result.code).toBe(code);
      expect(result.facts?.poolLpSupply).toBe(poolLpSupply.toString());
      expect(result.facts?.lpMintSupply).toBe(lpMintSupply.toString());
      expect(result.facts?.issued).toBe(issued);
      expect(result.facts?.burned).toBe(burned);
    },
  );

  it("E3: the 100-unit baseline alone never counts as burned", async () => {
    // Without the baseline exclusion, 100 of 1,000,100 would be "burned"; still 0 here.
    const result = await evaluate(
      batch({ poolLpSupply: 1_000_100n, mint: { supply: 1_000_000n } }),
    );
    expect(result.facts?.burned).toBe("0");
    // Exactly 90% only when the baseline is excluded from the denominator.
    const boundary = await evaluate(batch({ poolLpSupply: 1_100n, mint: { supply: 100n } }));
    expect(boundary.status).toBe("QUALIFIED");
    const withBaseline = await evaluate(batch({ poolLpSupply: 1_100n, mint: { supply: 101n } }));
    expect(withBaseline.status).toBe("BELOW_THRESHOLD");
  });
});

describe("LS03 (obsolete): no POLICY_PENDING switch", () => {
  it("L1 is accepted: no caller-controlled approval switch exists and POLICY_PENDING is never produced", async () => {
    const source = readFileSync(
      fileURLToPath(new URL("./RaydiumCpmmLpEvidence.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/POLICY_PENDING/);
    const withExtra = await evaluateRaydiumCpmmLpEvidence({
      ...params(batch()),
      methodAccepted: false,
    } as CpmmLpEvaluationParams);
    expect(withExtra.status).toBe("QUALIFIED");
  });
});

describe("LS04 COption tags", () => {
  const invalidTags = [
    [2, 0, 0, 0],
    [1, 0, 0, 1],
    [0, 0, 0, 1],
  ] as const;
  it.each(invalidTags)("mint authority tag %j refuses", async (...tag) => {
    expect(await codeOf(batch({ mint: { mintTag: tag } }))).toBe(
      "LP_MINT_COPTION_TAG_INVALID:MINT_AUTHORITY",
    );
  });
  it.each(invalidTags)("freeze authority tag %j refuses", async (...tag) => {
    expect(await codeOf(batch({ mint: { freezeTag: tag } }))).toBe(
      "LP_MINT_COPTION_TAG_INVALID:FREEZE_AUTHORITY",
    );
  });
  it("a None option with a nonzero body is still None", async () => {
    const freezeNone = await evaluate(
      batch({ mint: { freezeTag: [0, 0, 0, 0], freezeBody: OTHER_KEY } }),
    );
    expect(freezeNone.status).toBe("QUALIFIED");
    expect(freezeNone.facts?.lpMintFreezeAuthority).toBeNull();
    const mintNone = await evaluate(
      batch({ mint: { mintTag: [0, 0, 0, 0], mintBody: LP_AUTHORITY } }),
    );
    expect(mintNone.code).toBe("LP_MINT_AUTHORITY_UNEXPECTED");
  });
});

describe("LS05 initialization byte", () => {
  it("0 is uninitialized; 2 and 255 are invalid flags", async () => {
    expect(await codeOf(batch({ mint: { initialized: 0 } }))).toBe("LP_MINT_UNINITIALIZED");
    expect(await codeOf(batch({ mint: { initialized: 2 } }))).toBe(
      "LP_MINT_INITIALIZED_FLAG_INVALID",
    );
    expect(await codeOf(batch({ mint: { initialized: 255 } }))).toBe(
      "LP_MINT_INITIALIZED_FLAG_INVALID",
    );
  });
});

describe("LS06 exact decoded lengths", () => {
  const resized = (position: number, length: number) =>
    edited((evidence) => {
      const original = Buffer.from(base64At(evidence, position), "base64");
      const bytes = Buffer.alloc(length);
      original.copy(bytes, 0, 0, Math.min(length, original.length));
      setData(evidence, position, bytes.toString("base64"));
      (accountsOf(evidence)[position] as TestAccount).space = length;
    });
  it.each([
    [3, 81],
    [3, 83],
    [3, 165],
    [0, 636],
    [0, 638],
    [1, 164],
    [1, 166],
    [2, 164],
    [2, 166],
  ])("position %i with %i bytes refuses", async (position, length) => {
    expect(await codeOf(resized(position, length))).toBe(`ACCOUNT_LENGTH_INVALID:${position}`);
  });
});

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

describe("LS07 canonical base64", () => {
  it("the LP mint and pool encodings end with two padding characters", () => {
    const evidence = batch();
    expect(base64At(evidence, 3).endsWith("==")).toBe(true);
    expect(base64At(evidence, 0).endsWith("==")).toBe(true);
  });
  const cases: readonly [string, (s: string) => string][] = [
    ["missing padding", (s) => s.replace(/=+$/, "")],
    ["extra padding", (s) => `${s}====`],
    ["inner whitespace", (s) => `${s.slice(0, 8)} ${s.slice(8, -3)}${s.slice(-2)}`],
    ["trailing newline", (s) => `${s}\n`],
    [
      "non-zero trailing bits",
      (s) => {
        const index = ALPHABET.indexOf(s.charAt(s.length - 3));
        return `${s.slice(0, -3)}${ALPHABET.charAt((index & 0x30) | 0x01)}==`;
      },
    ],
  ];
  it.each(cases)("%s on the LP mint refuses", async (_name, transform) => {
    const evidence = edited((e) => setData(e, 3, transform(base64At(e, 3))));
    // Node's decoder is lenient about each of these.
    expect(() => Buffer.from(base64At(evidence, 3), "base64")).not.toThrow();
    expect(await codeOf(evidence)).toBe("ACCOUNT_DATA_NONCANONICAL:3");
  });
  it("URL-safe alphabet refuses at the position that carries it", async () => {
    const evidence = batch();
    const position = [0, 1, 2, 3].find((i) => /[+/]/.test(base64At(evidence, i)));
    expect(position).toBeDefined();
    const p = position as number;
    setData(evidence, p, base64At(evidence, p).replace(/\+/g, "-").replace(/\//g, "_"));
    expect(await codeOf(evidence)).toBe(`ACCOUNT_DATA_NONCANONICAL:${p}`);
  });
  it("non-zero trailing bits on the pool refuse at position 0", async () => {
    const evidence = edited((e) => {
      const s = base64At(e, 0);
      const index = ALPHABET.indexOf(s.charAt(s.length - 3));
      setData(e, 0, `${s.slice(0, -3)}${ALPHABET.charAt((index & 0x30) | 0x01)}==`);
    });
    expect(await codeOf(evidence)).toBe("ACCOUNT_DATA_NONCANONICAL:0");
  });
});

describe("LS08 per-account envelope", () => {
  const at = (position: number, edit: (a: TestAccount) => void) =>
    edited((evidence) => edit(accountsOf(evidence)[position] as TestAccount));
  it.each([0, 1, 2, 3])("position %i: executable true and missing", async (position) => {
    expect(await codeOf(at(position, (a) => (a.executable = true)))).toBe(
      `ACCOUNT_EXECUTABLE:${position}`,
    );
    expect(await codeOf(at(position, (a) => delete a.executable))).toBe(
      `ACCOUNT_STRUCTURE_INVALID:${position}`,
    );
  });
  it.each([0, 1, 2, 3])("position %i: encodings and data shapes", async (position) => {
    const code = `ACCOUNT_DATA_ENCODING_INVALID:${position}`;
    expect(await codeOf(at(position, (a) => ((a.data as unknown[])[1] = "base58")))).toBe(code);
    expect(
      await codeOf(at(position, (a) => (a.data = { program: "spl-token", parsed: {}, space: 82 }))),
    ).toBe(code);
    expect(await codeOf(at(position, (a) => (a.data = [...(a.data as unknown[]), "x"])))).toBe(
      code,
    );
    expect(await codeOf(at(position, (a) => (a.data = [(a.data as unknown[])[0]])))).toBe(code);
    expect(await codeOf(at(position, (a) => (a.data = "AAAA")))).toBe(code);
  });
  it.each([0, 1, 2, 3])("position %i: space, lamports, owner and shape", async (position) => {
    expect(await codeOf(at(position, (a) => (a.space = (a.space as number) + 1)))).toBe(
      `ACCOUNT_SPACE_MISMATCH:${position}`,
    );
    expect(await codeOf(at(position, (a) => (a.space = "82")))).toBe(
      `ACCOUNT_SPACE_MISMATCH:${position}`,
    );
    expect(await codeOf(at(position, (a) => (a.lamports = -1)))).toBe(
      `ACCOUNT_STRUCTURE_INVALID:${position}`,
    );
    expect(await codeOf(at(position, (a) => (a.lamports = 1.5)))).toBe(
      `ACCOUNT_STRUCTURE_INVALID:${position}`,
    );
    expect(await codeOf(at(position, (a) => delete a.owner))).toBe(
      `ACCOUNT_STRUCTURE_INVALID:${position}`,
    );
    const notObject = edited((e) => ((e.response.result?.value as unknown[])[position] = [1]));
    expect(await codeOf(notObject)).toBe(`ACCOUNT_STRUCTURE_INVALID:${position}`);
  });
  it("space, when absent, is not required", async () => {
    const evidence = edited((e) => accountsOf(e).forEach((a) => delete a.space));
    expect((await evaluate(evidence)).status).toBe("QUALIFIED");
  });
});

describe("LS09 guards run before the lenient accepted parser", () => {
  const singleEnvelope = (encoded: string) => ({
    jsonrpc: "2.0",
    id: 1,
    result: {
      context: { slot: SLOT },
      value: { owner: SPL_TOKEN, executable: false, lamports: 1, data: [encoded, "base64"] },
    },
  });
  const cases: readonly [string, () => TestEvidence, string][] = [
    [
      "COption tag 2",
      () => batch({ mint: { mintTag: [2, 0, 0, 0] } }),
      "LP_MINT_COPTION_TAG_INVALID:MINT_AUTHORITY",
    ],
    [
      "initialization byte 2",
      () => batch({ mint: { initialized: 2 } }),
      "LP_MINT_INITIALIZED_FLAG_INVALID",
    ],
    [
      "83 bytes",
      () =>
        edited((e) => {
          setData(e, 3, Buffer.concat([mintBytes(), Buffer.alloc(1)]).toString("base64"));
          (accountsOf(e)[3] as TestAccount).space = 83;
        }),
      "ACCOUNT_LENGTH_INVALID:3",
    ],
    [
      "noncanonical base64",
      () => edited((e) => setData(e, 3, base64At(e, 3).replace(/=+$/, ""))),
      "ACCOUNT_DATA_NONCANONICAL:3",
    ],
  ];
  it.each(cases)(
    "%s: accepted parser alone accepts; the guard refuses without calling it",
    async (_name, build, code) => {
      const evidence = build();
      const alone = realParser(
        singleEnvelope(base64At(evidence, 3)),
        LP_MINT as never,
        new Date(D),
        "BASE64_LAYOUT",
      );
      expect(alone.ok).toBe(true);
      parserSpy.mockClear();
      expect(await codeOf(evidence)).toBe(code);
      expect(parserSpy).not.toHaveBeenCalled();
    },
  );
});

describe("LS10 accepted parser outcome", () => {
  it("disagreement with the guard's own reading refuses", async () => {
    const valid = realParser(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: SLOT },
          value: {
            owner: SPL_TOKEN,
            executable: false,
            lamports: 1,
            data: [mintBytes().toString("base64"), "base64"],
          },
        },
      },
      LP_MINT as never,
      new Date(D),
      "BASE64_LAYOUT",
    );
    if (!valid.ok) throw new Error("fixture must parse");
    const altered = (data: Partial<typeof valid.data>) => ({
      ok: true as const,
      data: { ...valid.data, ...data },
    });
    for (const change of [
      { supply: "100001" },
      { decimals: 6 },
      { mintAuthority: OTHER_KEY },
      { freezeAuthority: OTHER_KEY },
      { isInitialized: false },
      { tokenProgram: TOKEN_2022 },
      { parser: "JSON_PARSED" as const },
    ]) {
      parserSpy.mockReturnValueOnce(altered(change));
      expect(await codeOf(batch())).toBe("LP_MINT_PARSER_DISAGREEMENT");
    }
  });
  it("a parser failure refuses with its category", async () => {
    parserSpy.mockReturnValueOnce({ ok: false, category: "SOLANA_RPC_PARSE_FAILED", message: "x" });
    expect(await codeOf(batch())).toBe("LP_MINT_PARSE_FAILED:SOLANA_RPC_PARSE_FAILED");
  });
  it("the parser sees a single-account envelope rebuilt from the same bytes and slot", async () => {
    const evidence = batch();
    await evaluate(evidence);
    const [envelope, address, fetchedAt, mode] = parserSpy.mock.calls[0] ?? [];
    expect(envelope).toEqual({
      jsonrpc: "2.0",
      id: REQUEST_ID,
      result: {
        context: { slot: SLOT },
        value: {
          owner: SPL_TOKEN,
          executable: false,
          lamports: 2_039_280,
          data: [base64At(evidence, 3), "base64"],
          space: 82,
        },
      },
    });
    expect(address).toBe(LP_MINT);
    expect((fetchedAt as Date).getTime()).toBe(D - 1_000);
    expect(mode).toBe("BASE64_LAYOUT");
  });
});

describe("LS11 expected LP mint", () => {
  it("refuses a Token-2022 owner", async () => {
    expect(await codeOf(batch({ lpMintOwner: TOKEN_2022 }))).toBe("LP_MINT_PROGRAM_UNSUPPORTED");
  });
  it("refuses an absent or different mint authority", async () => {
    expect(await codeOf(batch({ mint: { mintTag: [0, 0, 0, 0] } }))).toBe(
      "LP_MINT_AUTHORITY_UNEXPECTED",
    );
    expect(await codeOf(batch({ mint: { mintAuthority: OTHER_KEY } }))).toBe(
      "LP_MINT_AUTHORITY_UNEXPECTED",
    );
  });
  it("refuses a freeze authority", async () => {
    expect(await codeOf(batch({ mint: { freezeTag: [1, 0, 0, 0], freezeBody: OTHER_KEY } }))).toBe(
      "LP_MINT_FREEZE_AUTHORITY_PRESENT",
    );
  });
  it("refuses decimals 6 and a mismatch with the pool's lp_mint_decimals", async () => {
    expect(await codeOf(batch({ poolLpMintDecimals: 6, mint: { decimals: 6 } }))).toBe(
      "LP_DECIMALS_UNEXPECTED",
    );
    expect(await codeOf(batch({ poolLpMintDecimals: 6, mint: { decimals: 9 } }))).toBe(
      "LP_DECIMALS_MISMATCH",
    );
  });
  it("refuses a non-PDA LP mint even when it equals pool.lp_mint and the requested address", async () => {
    const result = await evaluate(batch({ poolLpMint: OTHER_KEY }));
    expect(result.code).toBe("LP_MINT_ADDRESS_NOT_CANONICAL");
    expect(result.binding.lpMint).toBe(OTHER_KEY);
    expect(result.facts).toBeNull();
  });
});

describe("LS12 requested identities", () => {
  it("an LP mint request that differs from pool.lp_mint refuses", async () => {
    const requested: [string, string, string, string] = [POOL, VAULT0, VAULT1, OTHER_KEY];
    expect(await codeOf(batch({ requested }))).toBe("REQUESTED_ACCOUNT_MISMATCH");
  });
  it("a pool recording another LP mint than the requested PDA refuses", async () => {
    const evidence = batch({ poolLpMint: OTHER_KEY });
    evidence.requestedAddresses = [POOL, VAULT0, VAULT1, LP_MINT];
    expect(await codeOf(evidence)).toBe("REQUESTED_ACCOUNT_MISMATCH");
  });
  it("requested pool and vault mismatches are refused first by the accepted adapter", async () => {
    expect(await codeOf(batch({ requested: [OTHER_POOL, VAULT0, VAULT1, LP_MINT] }))).toBe(
      "POOL_STATE_REFUSED:POOL_ADDRESS_MISMATCH",
    );
    expect(await codeOf(batch({ requested: [POOL, VAULT1, VAULT0, LP_MINT] }))).toBe(
      "POOL_STATE_REFUSED:VAULT_ADDRESS_MISMATCH",
    );
    expect(await codeOf(batch({ requested: [POOL, VAULT0, OTHER_KEY, LP_MINT] }))).toBe(
      "POOL_STATE_REFUSED:VAULT_ADDRESS_MISMATCH",
    );
  });
  it("the caller's target is never used to derive a requested address", async () => {
    const result = await evaluate(batch(), {
      target: { poolAddress: OTHER_POOL, candidateMint: CANDIDATE },
    });
    expect(result.code).toBe("POOL_STATE_REFUSED:POOL_ADDRESS_MISMATCH");
  });
});

describe("LS13 pool-state refusals pass through", () => {
  it.each([
    [
      "Token-2022 candidate",
      { token0Program: TOKEN_2022 },
      "POOL_STATE_REFUSED:UNSUPPORTED_TOKEN_PROGRAM",
    ],
    ["bump 254", { authBump: 254 }, "POOL_STATE_REFUSED:AUTH_BUMP_INVALID"],
    ["WSOL decimals", { mint1Decimals: 6 }, "POOL_STATE_REFUSED:WSOL_DECIMALS_INVALID"],
    ["vault mint mismatch", { vault0Mint: OTHER_KEY }, "POOL_STATE_REFUSED:VAULT_MINT_MISMATCH"],
  ] as const)("%s", async (_name, options, code) => {
    expect(await codeOf(batch(options))).toBe(code);
  });
  it("the adapter is given each account at the response context slot", async () => {
    // Pool owner is checked by the adapter with the supplied owner program.
    const evidence = edited((e) => ((accountsOf(e)[0] as TestAccount).owner = SPL_TOKEN));
    expect(await codeOf(evidence)).toBe("POOL_STATE_REFUSED:POOL_OWNER_UNAUTHORIZED");
    expect(
      await codeOf(edited((e) => ((accountsOf(e)[1] as TestAccount).owner = TOKEN_2022))),
    ).toBe("POOL_STATE_REFUSED:VAULT_OWNER_UNAUTHORIZED");
  });
});

describe("LS14 response envelope", () => {
  const cases: readonly [string, (e: TestEvidence) => void, string][] = [
    ["non-2xx", (e) => (e.httpStatus = 503), "REQUEST_NOT_OK"],
    ["HTTP 199", (e) => (e.httpStatus = 199), "REQUEST_NOT_OK"],
    ["HTTP 300", (e) => (e.httpStatus = 300), "REQUEST_NOT_OK"],
    ["non-integer status", (e) => (e.httpStatus = 200.5), "INVALID_TRANSPORT_METADATA"],
    ["incomplete", (e) => (e.bodyComplete = false), "RESPONSE_INCOMPLETE"],
    [
      "bodyComplete not boolean",
      (e) => ((e as { bodyComplete: unknown }).bodyComplete = 1),
      "INVALID_TRANSPORT_METADATA",
    ],
    [
      "request id missing",
      (e) => ((e as { expectedRequestId: unknown }).expectedRequestId = undefined),
      "INVALID_REQUEST_METADATA",
    ],
    [
      "requested addresses three",
      (e) => ((e as { requestedAddresses: unknown }).requestedAddresses = [POOL, VAULT0, VAULT1]),
      "INVALID_REQUEST_METADATA",
    ],
    [
      "requested address malformed",
      (e) => (e.requestedAddresses[3] = "0OIl"),
      "INVALID_REQUEST_METADATA",
    ],
    [
      "response not object",
      (e) => ((e as { response: unknown }).response = "{}"),
      "RESPONSE_NOT_JSON",
    ],
    ["version", (e) => (e.response.jsonrpc = "1.0"), "JSON_RPC_VERSION_INVALID"],
    ["id missing", (e) => delete e.response.id, "JSON_RPC_ID_MISSING"],
    ["id mismatch", (e) => (e.response.id = 8), "JSON_RPC_ID_MISMATCH"],
    ["id type mismatch", (e) => (e.response.id = "7"), "JSON_RPC_ID_MISMATCH"],
    [
      "error member with result",
      (e) => (e.response.error = { code: -32000 }),
      "JSON_RPC_CONTRADICTORY_ERROR_AND_RESULT",
    ],
    [
      "error member alone",
      (e) => {
        e.response.error = { code: -32000 };
        delete e.response.result;
      },
      "JSON_RPC_ERROR",
    ],
    ["missing result", (e) => delete e.response.result, "JSON_RPC_RESULT_MISSING"],
    [
      "negative slot",
      (e) => ((e.response.result as { context: { slot: unknown } }).context.slot = -1),
      "CONTEXT_SLOT_INVALID",
    ],
    [
      "string slot",
      (e) => ((e.response.result as { context: { slot: unknown } }).context.slot = "300000000"),
      "CONTEXT_SLOT_INVALID",
    ],
    ["three accounts", (e) => (accountsOf(e) as unknown[]).pop(), "ACCOUNT_SET_INVALID"],
    [
      "five accounts",
      (e) => (accountsOf(e) as unknown[]).push(accountsOf(e)[3]),
      "ACCOUNT_SET_INVALID",
    ],
    [
      "value not array",
      (e) => ((e.response.result as { value: unknown }).value = {}),
      "ACCOUNT_SET_INVALID",
    ],
    ["null pool", (e) => ((accountsOf(e) as unknown[])[0] = null), "ACCOUNT_NOT_FOUND:0"],
    ["null LP mint", (e) => ((accountsOf(e) as unknown[])[3] = null), "ACCOUNT_NOT_FOUND:3"],
  ];
  it.each(cases)("%s", async (_name, edit, code) => {
    const result = await evaluate(edited(edit));
    expect(result.status).toBe("REFUSED");
    expect(result.code).toBe(code);
    expect(result.facts).toBeNull();
  });
  it("a string request id must be echoed exactly", async () => {
    const evidence = edited((e) => {
      e.expectedRequestId = "lp-1";
      e.response.id = "lp-1";
    });
    expect((await evaluate(evidence)).status).toBe("QUALIFIED");
  });
});

describe("LS15 slot floor", () => {
  it("equal is accepted; one below is refused", async () => {
    expect((await evaluate(batch(), { minimumContextSlot: SLOT })).status).toBe("QUALIFIED");
    const below = await evaluate(batch(), { minimumContextSlot: SLOT + 1 });
    expect(below.code).toBe("CONTEXT_SLOT_BELOW_MINIMUM");
    expect(below.provenance?.contextSlot).toBe(SLOT);
  });
});

describe("LS16 timing on the LP batch's own dispatch and completion", () => {
  it("age 0 and age 15,000 are accepted; 15,001 is stale", async () => {
    expect((await evaluate(batch({ dispatchedAtMs: D, completedAtMs: D }))).status).toBe(
      "QUALIFIED",
    );
    const edge = await evaluate(batch({ dispatchedAtMs: D - 15_000, completedAtMs: D - 14_000 }));
    expect(edge.status).toBe("QUALIFIED");
    expect(edge.provenance?.retrievalAgeMs).toBe(15_000);
    expect(await codeOf(batch({ dispatchedAtMs: D - 15_001, completedAtMs: D - 14_000 }))).toBe(
      "STALE_RETRIEVAL_EVIDENCE",
    );
  });
  it("dispatch after D, completion after D, and completion before dispatch refuse", async () => {
    expect(await codeOf(batch({ dispatchedAtMs: D + 1, completedAtMs: D + 2 }))).toBe(
      "FUTURE_DATED_EVIDENCE",
    );
    expect(await codeOf(batch({ dispatchedAtMs: D - 10, completedAtMs: D + 1 }))).toBe(
      "COMPLETED_AFTER_DECISION",
    );
    expect(await codeOf(batch({ dispatchedAtMs: D - 10, completedAtMs: D - 11 }))).toBe(
      "RETRIEVAL_TIMES_INVALID",
    );
  });
  it("precedence: invalid before future, future before completed-after-D, completed-after-D before stale", async () => {
    expect(await codeOf(batch({ dispatchedAtMs: D + 5, completedAtMs: D + 1 }))).toBe(
      "RETRIEVAL_TIMES_INVALID",
    );
    expect(await codeOf(batch({ dispatchedAtMs: D + 1, completedAtMs: D + 1 }))).toBe(
      "FUTURE_DATED_EVIDENCE",
    );
    expect(await codeOf(batch({ dispatchedAtMs: D - 20_000, completedAtMs: D + 1 }))).toBe(
      "COMPLETED_AFTER_DECISION",
    );
  });
  it.each([1.5, Number.NaN, 0, -1, Number.MAX_SAFE_INTEGER + 1, "1799999999000", null, undefined])(
    "non-integer or missing time %s refuses as RETRIEVAL_TIMES_INVALID with no provenance",
    async (bad) => {
      for (const field of ["dispatchedAtMs", "completedAtMs"] as const) {
        const evidence = edited((e) => ((e as unknown as Record<string, unknown>)[field] = bad));
        const result = await evaluate(evidence);
        expect(result.code).toBe("RETRIEVAL_TIMES_INVALID");
        expect(result.provenance).toBeNull();
      }
    },
  );
  it("timing is checked before the envelope (a stale batch with a broken envelope is stale)", async () => {
    const evidence = edited((e) => (e.response.jsonrpc = "1.0"), {
      dispatchedAtMs: D - 20_000,
      completedAtMs: D - 19_000,
    });
    expect(await codeOf(evidence)).toBe("STALE_RETRIEVAL_EVIDENCE");
  });
});

describe("LS17 context and target", () => {
  it.each([
    ["context", { executionContext: "LIVE" }, "EXECUTION_CONTEXT_PROHIBITED"],
    ["context missing", { executionContext: undefined }, "EXECUTION_CONTEXT_PROHIBITED"],
    ["WSOL candidate", { target: { poolAddress: POOL, candidateMint: WSOL } }, "INVALID_TARGET"],
    [
      "non-canonical pool",
      { target: { poolAddress: "0OIl", candidateMint: CANDIDATE } },
      "INVALID_TARGET",
    ],
    ["non-string mint", { target: { poolAddress: POOL, candidateMint: 5 } }, "INVALID_TARGET"],
    ["target missing", { target: null }, "INVALID_TARGET"],
    ["D zero", { decisionTimeMs: 0 }, "INVALID_DECISION_TIME"],
    ["D fractional", { decisionTimeMs: D + 0.5 }, "INVALID_DECISION_TIME"],
    ["D string", { decisionTimeMs: String(D) }, "INVALID_DECISION_TIME"],
    ["slot floor zero", { minimumContextSlot: 0 }, "INVALID_MINIMUM_SLOT"],
    ["slot floor negative", { minimumContextSlot: -1 }, "INVALID_MINIMUM_SLOT"],
    ["slot floor unsafe", { minimumContextSlot: 2 ** 53 }, "INVALID_MINIMUM_SLOT"],
  ] as const)("%s", async (_name, overrides, code) => {
    const result = await evaluate(batch(), overrides);
    expect(result.status).toBe("REFUSED");
    expect(result.code).toBe(code);
    expect(result.facts).toBeNull();
    expect(result.provenance).toBeNull();
    expect(result.binding.lpMint).toBeNull();
  });
  it("invalid inputs leave the corresponding binding fields null, never a placeholder", async () => {
    const badTarget = await evaluate(batch(), {
      target: { poolAddress: "0OIl", candidateMint: CANDIDATE },
    });
    expect(badTarget.binding).toMatchObject({
      poolAddress: null,
      candidateMint: null,
      decisionTimeMs: null,
    });
    const badD = await evaluate(batch(), { decisionTimeMs: -5 });
    expect(badD.binding).toMatchObject({
      poolAddress: POOL,
      candidateMint: CANDIDATE,
      decisionTimeMs: null,
      minimumContextSlot: null,
    });
    const badSlot = await evaluate(batch(), { minimumContextSlot: 1.5 });
    expect(badSlot.binding).toMatchObject({ decisionTimeMs: D, minimumContextSlot: null });
  });
  it("missing evidence and missing params refuse", async () => {
    expect(await codeOf(undefined)).toBe("EVIDENCE_MISSING");
    expect(await codeOf(null)).toBe("EVIDENCE_MISSING");
    expect(await codeOf([])).toBe("EVIDENCE_MISSING");
    const none = await evaluateRaydiumCpmmLpEvidence(
      undefined as unknown as CpmmLpEvaluationParams,
    );
    expect(none.code).toBe("EXECUTION_CONTEXT_PROHIBITED");
  });
});

describe("LS18 genuineness", () => {
  it("copies and hand-built objects are not genuine", async () => {
    const result = await evaluate(batch());
    const expected = {
      target: { poolAddress: POOL, candidateMint: CANDIDATE },
      decisionTimeMs: D,
      minimumContextSlot: SLOT - 100,
    };
    expect(checkCpmmLpResultBinding(result, expected)).toEqual([]);
    const handBuilt = {
      status: "QUALIFIED",
      code: null,
      binding: { ...result.binding },
      facts: result.facts,
      provenance: result.provenance,
      providerAssumptions: [],
      unresolvedUncertainties: [],
      evidenceBoundary: { strategyGateAdmitted: false },
    };
    for (const fake of [
      handBuilt,
      { ...result },
      JSON.parse(JSON.stringify(result)) as unknown,
      Object.freeze({ ...result }),
      Object.create(result) as unknown,
      null,
      undefined,
      "QUALIFIED",
    ]) {
      expect(isGenuineCpmmLpResult(fake)).toBe(false);
      expect(checkCpmmLpResultBinding(fake, expected)).toEqual(["LP_RESULT_NOT_GENUINE"]);
    }
  });
});

describe("LS19 binding", () => {
  it("reports each mismatched field", async () => {
    const result = await evaluate(batch());
    const base = {
      target: { poolAddress: POOL, candidateMint: CANDIDATE },
      decisionTimeMs: D,
      minimumContextSlot: SLOT - 100,
    };
    expect(
      checkCpmmLpResultBinding(result, {
        ...base,
        target: { ...base.target, poolAddress: OTHER_POOL },
      }),
    ).toEqual(["LP_BINDING_MISMATCH:poolAddress"]);
    expect(
      checkCpmmLpResultBinding(result, {
        ...base,
        target: { ...base.target, candidateMint: OTHER_KEY },
      }),
    ).toEqual(["LP_BINDING_MISMATCH:candidateMint"]);
    expect(checkCpmmLpResultBinding(result, { ...base, decisionTimeMs: D + 1 })).toEqual([
      "LP_BINDING_MISMATCH:decisionTimeMs",
    ]);
    expect(checkCpmmLpResultBinding(result, { ...base, minimumContextSlot: SLOT })).toEqual([
      "LP_BINDING_MISMATCH:minimumContextSlot",
    ]);
    expect(
      checkCpmmLpResultBinding(result, {
        target: { poolAddress: OTHER_POOL, candidateMint: OTHER_KEY },
        decisionTimeMs: 1,
        minimumContextSlot: 1,
      }),
    ).toEqual([
      "LP_BINDING_MISMATCH:poolAddress",
      "LP_BINDING_MISMATCH:candidateMint",
      "LP_BINDING_MISMATCH:decisionTimeMs",
      "LP_BINDING_MISMATCH:minimumContextSlot",
    ]);
  });
  it("a refused result with null binding fields never matches", async () => {
    const refused = await evaluate(batch(), { decisionTimeMs: 0 });
    expect(
      checkCpmmLpResultBinding(refused, {
        target: { poolAddress: POOL, candidateMint: CANDIDATE },
        decisionTimeMs: D,
        minimumContextSlot: SLOT - 100,
      }),
    ).toEqual(["LP_BINDING_MISMATCH:decisionTimeMs", "LP_BINDING_MISMATCH:minimumContextSlot"]);
  });
});

describe("freshness recheck (section 5.3)", () => {
  it("is monotonic, without extension or skew", async () => {
    const result = await evaluate(batch({ dispatchedAtMs: D - 1_000, completedAtMs: D - 500 }));
    expect(findCpmmLpEvidenceExpiredAt(result, D)).toEqual([]);
    expect(findCpmmLpEvidenceExpiredAt(result, D - 1_000 + 15_000)).toEqual([]);
    expect(findCpmmLpEvidenceExpiredAt(result, D - 1_000 + 15_001)).toEqual(["LP"]);
    expect(findCpmmLpEvidenceExpiredAt(result, D - 1)).toEqual(["LP"]);
    expect(findCpmmLpEvidenceExpiredAt(result, Number.NaN)).toEqual(["LP"]);
    const below = await evaluate(batch({ mint: { supply: 1_000_000n } }));
    expect(below.status).toBe("BELOW_THRESHOLD");
    expect(findCpmmLpEvidenceExpiredAt(below, D + 20_000)).toEqual(["LP"]);
  });
  it("refused results contribute nothing; non-genuine values are always expired", async () => {
    const refused = await evaluate(batch({ poolLpSupply: 99n, mint: { supply: 0n } }));
    expect(findCpmmLpEvidenceExpiredAt(refused, D + 60_000)).toEqual([]);
    const result = await evaluate(batch());
    expect(findCpmmLpEvidenceExpiredAt({ ...result }, D)).toEqual(["LP"]);
  });
});

describe("LS20 inputs, defaults and static boundaries", () => {
  it("does not mutate or freeze caller inputs", async () => {
    const evidence = batch();
    const input = params(evidence);
    const before = structuredClone(input);
    await evaluateRaydiumCpmmLpEvidence(input);
    expect(input).toEqual(before);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(evidence)).toBe(false);
    expect(Object.isFrozen(evidence.response)).toBe(false);
    expect(Object.isFrozen(accountsOf(evidence)[3])).toBe(false);
  });

  it("uses owned snapshots: caller mutation after the call returns does not reach the evaluation", async () => {
    const reference = await evaluate(batch());
    const evidence = batch();
    const input = params(evidence) as unknown as {
      target: { poolAddress: string };
      decisionTimeMs: number;
      minimumContextSlot: number;
    };
    const pending = evaluateRaydiumCpmmLpEvidence(input as unknown as CpmmLpEvaluationParams);
    // Synchronous mutation before the evaluator resumes from its first await.
    setData(evidence, 3, mintBytes({ supply: 1_000_000n }).toString("base64"));
    setData(evidence, 0, Buffer.alloc(637).toString("base64"));
    evidence.dispatchedAtMs = 1;
    evidence.requestedAddresses[3] = OTHER_KEY;
    input.target.poolAddress = OTHER_POOL;
    input.decisionTimeMs = 5;
    input.minimumContextSlot = SLOT + 1;
    const result = await pending;
    expect(result.status).toBe("QUALIFIED");
    expect(result.binding).toEqual(reference.binding);
    expect(result.facts).toEqual(reference.facts);
    expect(result.provenance).toEqual(reference.provenance);
    // Control: the same mutation applied before the call does change the outcome.
    expect(
      (await evaluateRaydiumCpmmLpEvidence(input as unknown as CpmmLpEvaluationParams)).status,
    ).toBe("REFUSED");
  });

  it("reads each caller field once (getters cannot change values between checks)", async () => {
    const evidence = batch();
    let reads = 0;
    const tricky = {
      ...evidence,
      get dispatchedAtMs() {
        reads += 1;
        return reads === 1 ? D - 1_000 : D + 50_000;
      },
    };
    const result = await evaluate(tricky);
    expect(reads).toBe(1);
    expect(result.status).toBe("QUALIFIED");
    expect(result.provenance?.dispatchedAtMs).toBe(D - 1_000);
  });

  it("never defaults a missing field favourably", async () => {
    for (const field of [
      "requestedAddresses",
      "expectedRequestId",
      "dispatchedAtMs",
      "completedAtMs",
      "httpStatus",
      "bodyComplete",
      "response",
    ] as const) {
      const evidence = edited((e) => delete (e as Partial<TestEvidence>)[field]);
      const result = await evaluate(evidence);
      expect(result.status, field).toBe("REFUSED");
    }
  });

  it("static: no I/O, environment, timers, AMM v4 LP code or public burn figures", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./RaydiumCpmmLpEvidence.ts", import.meta.url)),
      "utf8",
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of [
      /\bfetch\s*\(/,
      /WebSocket|node:net|node:http|node:https|\bsocket\b/i,
      /node:fs|from "fs"|readFileSync|writeFile/,
      /process\.env|dotenv/,
      /setTimeout|setInterval|setImmediate|Date\.now|new Date\(\)/,
      /RaydiumAmmV4|LpScreeningBridge|RaydiumAmmLpAccounting/,
      /burnPercent/i,
      /Connection\b|getMultipleAccountsInfo|sendTransaction/,
      /findProgramAddressSync/,
    ]) {
      expect(code, String(forbidden)).not.toMatch(forbidden);
    }
    expect(code).toMatch(/PublicKey\.findProgramAddress\(/);
    const imports = [...code.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(imports).toEqual([
      "@solana/web3.js",
      "@nexustrade/shared",
      "./RaydiumCpmmPoolStateAdapter.js",
      "../research/pilot/RaydiumCpmmParser.js",
      "../research/pilot/RaydiumAmmParser.js",
      "../providers/solana-rpc/SolanaRpcMintAccountParser.js",
    ]);
  });
});
