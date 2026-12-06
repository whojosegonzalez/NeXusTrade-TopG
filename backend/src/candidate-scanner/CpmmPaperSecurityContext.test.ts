/**
 * [SYNTHETIC TEST CONTEXT] Step 7 Stage 4a: CPMM PAPER security context (offline, no I/O).
 *
 * The LP batch is SYNTHETIC (authoritative CPMM pool and vault fixtures plus a literal-offset SPL
 * mint; the LP mint address comes from the installed SDK's `PublicKey.findProgramAddress`). The
 * mint-account, RugCheck and bundler bodies are the SYNTHETIC builders from
 * `SyntheticPaperSecurityEvidenceFixture.ts`, addressed to the CPMM candidate. Nothing was captured.
 * Contract: docs/research-planning/cpmm-lp-security-evidence-step7-contract.md (SC01-SC12).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import {
  evaluatePaperCandidateSecurityContext,
  findPaperSecurityEvidenceExpiredAt,
  type PaperCandidateSecurityEvidence,
  type PaperMintAccountEvidence,
  type PaperProviderResponseEvidence,
} from "./PaperCandidateSecurityContext.js";
import type * as AcceptedContextModule from "./PaperCandidateSecurityContext.js";
import {
  CPMM_T3_REQUIREMENT_POLICY_V1,
  evaluateCpmmPaperSecurityContext,
  findCpmmPaperSecurityEvidenceExpiredAt,
  isCpmmT3RequirementPolicy,
  type CpmmPaperSecurityAggregate,
  type CpmmPaperSecurityPolicyAggregate,
  type CpmmPaperSecurityUndecidedAggregate,
  type CpmmPaperSecurityParams,
  type CpmmPaperSecurityResult,
} from "./CpmmPaperSecurityContext.js";
import { evaluateRaydiumCpmmLpEvidence, type CpmmLpRawEvidence } from "./RaydiumCpmmLpEvidence.js";
import type * as LpEvidenceModule from "./RaydiumCpmmLpEvidence.js";
import {
  SYNTHETIC_ACTIVE_AUTHORITY,
  syntheticMintAccountEvidence,
  syntheticMintAccountResponse,
  syntheticRugCheckReport,
  syntheticSolanaTrackerBundlersPayload,
} from "./fixtures/SyntheticPaperSecurityEvidenceFixture.js";

vi.mock("./PaperCandidateSecurityContext.js", async (importOriginal) => {
  const actual = await importOriginal<typeof AcceptedContextModule>();
  return {
    ...actual,
    evaluatePaperCandidateSecurityContext: vi.fn(actual.evaluatePaperCandidateSecurityContext),
  };
});
vi.mock("./RaydiumCpmmLpEvidence.js", async (importOriginal) => {
  const actual = await importOriginal<typeof LpEvidenceModule>();
  return {
    ...actual,
    evaluateRaydiumCpmmLpEvidence: vi.fn(actual.evaluateRaydiumCpmmLpEvidence),
  };
});
const acceptedSpy = vi.mocked(evaluatePaperCandidateSecurityContext);
const lpSpy = vi.mocked(evaluateRaydiumCpmmLpEvidence);
afterEach(() => {
  acceptedSpy.mockClear();
  lpSpy.mockClear();
});

const CPMM_PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const LP_AUTHORITY = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL";
const WSOL = "So11111111111111111111111111111111111111112";
const POOL = FIXTURE_CPMM_POOL_ADDRESS;
const CANDIDATE = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const OTHER_MINT = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const OTHER_POOL = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

// SYNTHETIC timeline relative to D.
const D = 1_800_000_000_000;
const SLOT = 300_000_000;
const T_LP = Object.freeze({ dispatchedAtMs: D - 3_000, completedAtMs: D - 2_600 });
const T_MINT = Object.freeze({ dispatchedAtMs: D - 2_000, completedAtMs: D - 1_500 });
const T_RUGCHECK = Object.freeze({ dispatchedAtMs: D - 1_500, completedAtMs: D - 900 });
const T_BUNDLER = Object.freeze({ dispatchedAtMs: D - 1_000, completedAtMs: D - 300 });

let LP_MINT = "";
beforeAll(async () => {
  const [pda] = await PublicKey.findProgramAddress(
    [Buffer.from("pool_lp_mint"), new PublicKey(POOL).toBytes()],
    new PublicKey(CPMM_PROGRAM),
  );
  LP_MINT = pda.toBase58();
});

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

/** [SYNTHETIC] Raw LP batch: pool, vault0 (candidate), vault1 (WSOL), LP mint. */
function lpBatch(
  options: {
    lpMintSupply?: bigint;
    timing?: { dispatchedAtMs: number; completedAtMs: number };
  } = {},
): CpmmLpRawEvidence {
  const pool = createAuthoritativeRaydiumCpmmBuffer({
    authBump: 253,
    token0MintBase58: CANDIDATE,
    token1MintBase58: WSOL,
    token0VaultBase58: FIXTURE_CPMM_TOKEN_0_VAULT,
    token1VaultBase58: FIXTURE_CPMM_TOKEN_1_VAULT,
    mint0Decimals: 6,
    mint1Decimals: 9,
    lpMintDecimals: 9,
    lpMintBase58: LP_MINT,
    lpSupply: 1_000_100n,
  });
  const vault = (mintBase58: string, rawAmount: bigint) =>
    createAuthoritativeCpmmSplVaultBuffer({
      mintBase58,
      ownerBase58: LP_AUTHORITY,
      rawAmount,
      state: 1,
    });
  const timing = options.timing ?? T_LP;
  return {
    requestedAddresses: [POOL, FIXTURE_CPMM_TOKEN_0_VAULT, FIXTURE_CPMM_TOKEN_1_VAULT, LP_MINT],
    expectedRequestId: 11,
    dispatchedAtMs: timing.dispatchedAtMs,
    completedAtMs: timing.completedAtMs,
    httpStatus: 200,
    bodyComplete: true,
    response: {
      jsonrpc: "2.0",
      id: 11,
      result: {
        context: { slot: SLOT },
        value: [
          account(pool, CPMM_PROGRAM),
          account(vault(CANDIDATE, 10_000_000_000n), SPL_TOKEN),
          account(vault(WSOL, 50_000_000_000n), SPL_TOKEN),
          account(mintBytes(options.lpMintSupply ?? 50_000n), SPL_TOKEN),
        ],
      },
    },
  };
}

const mintEvidence = (
  timing = T_MINT,
  options: Parameters<typeof syntheticMintAccountEvidence>[1] = {},
): { evidence: PaperMintAccountEvidence; timing: typeof T_MINT } => ({
  evidence: syntheticMintAccountEvidence(timing.dispatchedAtMs, {
    requestedMint: CANDIDATE,
    ...options,
  }),
  timing: { ...timing },
});

const providerEvidence = (
  timing: typeof T_RUGCHECK,
  payload: unknown,
  overrides: Partial<PaperProviderResponseEvidence> = {},
): { evidence: PaperProviderResponseEvidence; timing: typeof T_RUGCHECK } => ({
  evidence: {
    requestedMint: CANDIDATE,
    retrievedAtMs: timing.dispatchedAtMs,
    httpStatus: 200,
    bodyComplete: true,
    payload,
    ...overrides,
  },
  timing: { ...timing },
});

type MutableEvidence = {
  -readonly [K in keyof CpmmPaperSecurityParams["evidence"]]: unknown;
};

function validEvidence(overrides: MutableEvidence = {}): MutableEvidence {
  return {
    lp: lpBatch(),
    mintAccount: mintEvidence(),
    rugCheck: providerEvidence(T_RUGCHECK, syntheticRugCheckReport({ mint: CANDIDATE })),
    bundler: providerEvidence(T_BUNDLER, syntheticSolanaTrackerBundlersPayload()),
    ...overrides,
  };
}

function params(
  evidence: MutableEvidence = validEvidence(),
  overrides: Partial<Record<keyof CpmmPaperSecurityParams, unknown>> = {},
): CpmmPaperSecurityParams {
  return {
    executionContext: "PAPER_SIMULATION",
    target: { poolAddress: POOL, candidateMint: CANDIDATE },
    decisionTimeMs: D,
    minimumContextSlot: SLOT - 50,
    evidence,
    ...overrides,
  } as CpmmPaperSecurityParams;
}

const evaluate = (
  evidence: MutableEvidence = validEvidence(),
  overrides: Partial<Record<keyof CpmmPaperSecurityParams, unknown>> = {},
): Promise<CpmmPaperSecurityResult> =>
  evaluateCpmmPaperSecurityContext(params(evidence, overrides));

function acceptedEvidenceOfLastCall(): PaperCandidateSecurityEvidence {
  const call = acceptedSpy.mock.calls.at(-1);
  if (call === undefined) throw new Error("accepted context was not called");
  return call[0].evidence;
}

/** Every boolean `true` in a result, by path. */
function truePaths(value: unknown, path = "$"): string[] {
  if (value === true) return [path];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => truePaths(inner, `${path}.${key}`));
}

function allKeys(value: unknown): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...allKeys(inner)]);
}

describe("SC01 genuine composition", () => {
  it("raw LP plus jsonParsed mint, RugCheck and bundler, all causal and fresh", async () => {
    const result = await evaluate();
    expect(result.status).toBe("EVALUATED");
    expect(result.lp).toMatchObject({
      status: "QUALIFIED",
      code: null,
      satisfied: true,
      bindingCodes: [],
    });
    expect(result.lp.result?.facts).toMatchObject({ issued: "1000000", burned: "950000" });
    expect(result.mintAuthority).toMatchObject({ status: "DISABLED", code: null, passed: true });
    expect(result.freezeAuthority).toMatchObject({ status: "DISABLED", code: null, passed: true });
    expect(result.tokenProgram).toMatchObject({
      status: "SPL_TOKEN",
      passed: true,
      program: SPL_TOKEN,
    });
    expect(result.rugCheck).toMatchObject({ status: "AVAILABLE", available: true, code: null });
    expect(result.bundler).toMatchObject({ status: "QUALIFIED_PAPER_PROXY", available: true });
    expect(result.mintAuthority.provenance).toMatchObject({
      dispatchedAtMs: T_MINT.dispatchedAtMs,
      completedAtMs: T_MINT.completedAtMs,
      retrievalAgeMs: 2_000,
      accepted: { retrievedAtMs: T_MINT.dispatchedAtMs, tokenProgram: SPL_TOKEN },
    });
    expect(result.rugCheck.provenance).toMatchObject({ completedAtMs: T_RUGCHECK.completedAtMs });
    expect(result.bundler.provenance).toMatchObject({
      completedAtMs: T_BUNDLER.completedAtMs,
      accepted: { localRetrievedAtMs: T_BUNDLER.dispatchedAtMs },
    });
    expect(result.lp.result?.provenance?.completedAtMs).toBe(T_LP.completedAtMs);
    expect(result.aggregate).toEqual({
      scope: "LP_AND_MINT_AUTHORITIES_ONLY",
      lpAndAuthoritiesSatisfied: true,
      rugCheckRequirement: "UNDECIDED",
      bundlerRequirement: "UNDECIDED",
      securityRequirementsComplete: false,
      outstanding: ["RUGCHECK_REQUIREMENT_UNDECIDED", "BUNDLER_REQUIREMENT_UNDECIDED"],
    });
    expect(result.evidenceBoundary).toEqual({ strategyGateAdmitted: false });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.aggregate)).toBe(true);
  });

  it("the accepted context is called once, for this pool, mint and D, without any lp", async () => {
    await evaluate();
    expect(acceptedSpy).toHaveBeenCalledTimes(1);
    const [call] = acceptedSpy.mock.calls[0] ?? [];
    expect(call?.target).toEqual({ poolId: POOL, mintAddress: CANDIDATE });
    expect(call?.decisionTimeMs).toBe(D);
    expect(call?.executionContext).toBe("PAPER_SIMULATION");
    expect(Object.keys(call?.evidence ?? {}).sort()).toEqual([
      "bundler",
      "mintAccount",
      "rugCheck",
    ]);
    expect("lp" in (call?.evidence ?? {})).toBe(false);
  });
});

describe("SC02 authorities", () => {
  it("an active mint authority fails only that check", async () => {
    const reference = await evaluate();
    const result = await evaluate(
      validEvidence({
        mintAccount: mintEvidence(T_MINT, {
          response: syntheticMintAccountResponse({
            info: { mintAuthority: SYNTHETIC_ACTIVE_AUTHORITY },
          }),
        }),
      }),
    );
    expect(result.mintAuthority).toMatchObject({
      status: "ACTIVE",
      passed: false,
      code: "MINT_AUTHORITY_ACTIVE",
    });
    expect(result.freezeAuthority).toEqual(reference.freezeAuthority);
    expect(result.tokenProgram).toEqual(reference.tokenProgram);
    expect(result.lp.status).toBe("QUALIFIED");
    expect(result.rugCheck.status).toBe("AVAILABLE");
    expect(result.bundler.status).toBe("QUALIFIED_PAPER_PROXY");
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
  it("an active freeze authority fails only that check", async () => {
    const reference = await evaluate();
    const result = await evaluate(
      validEvidence({
        mintAccount: mintEvidence(T_MINT, {
          response: syntheticMintAccountResponse({
            info: { freezeAuthority: SYNTHETIC_ACTIVE_AUTHORITY },
          }),
        }),
      }),
    );
    expect(result.freezeAuthority).toMatchObject({
      status: "ACTIVE",
      passed: false,
      code: "FREEZE_AUTHORITY_ACTIVE",
    });
    expect(result.mintAuthority).toEqual(reference.mintAuthority);
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
  it("an omitted authority is not disabled", async () => {
    const result = await evaluate(
      validEvidence({
        mintAccount: mintEvidence(T_MINT, {
          response: syntheticMintAccountResponse({ omit: ["freezeAuthority"] }),
        }),
      }),
    );
    expect(result.freezeAuthority).toMatchObject({ status: "OMITTED", passed: false });
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
});

describe("SC03 token program", () => {
  it("a Token-2022 mint account is UNSUPPORTED_TOKEN_PROGRAM although the accepted parser accepts it", async () => {
    const response = syntheticMintAccountResponse({ owner: TOKEN_2022 });
    (response.result as { value: { data: { program: string } } }).value.data.program =
      "spl-token-2022";
    const evidence = validEvidence({ mintAccount: mintEvidence(T_MINT, { response }) });
    const result = await evaluate(evidence);
    expect(result.tokenProgram).toMatchObject({
      status: "UNSUPPORTED",
      code: "UNSUPPORTED_TOKEN_PROGRAM",
      passed: false,
      program: TOKEN_2022,
    });
    // The accepted context alone reports the authorities as available.
    const accepted = await evaluatePaperCandidateSecurityContext({
      executionContext: "PAPER_SIMULATION",
      target: { poolId: POOL, mintAddress: CANDIDATE },
      decisionTimeMs: D,
      evidence: {
        mintAccount: syntheticMintAccountEvidence(T_MINT.dispatchedAtMs, {
          requestedMint: CANDIDATE,
          response,
        }),
      },
    });
    expect(accepted.authorities.status).toBe("AVAILABLE");
    expect(accepted.authorities.provenance?.tokenProgram).toBe(TOKEN_2022);
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
});

describe("SC04 token-level identity", () => {
  it("evidence for another mint passes the accepted REQUEST_IDENTITY_MISMATCH through", async () => {
    const result = await evaluate(
      validEvidence({
        mintAccount: mintEvidence(T_MINT, { requestedMint: OTHER_MINT }),
        rugCheck: providerEvidence(T_RUGCHECK, syntheticRugCheckReport({ mint: CANDIDATE }), {
          requestedMint: OTHER_MINT,
        }),
        bundler: providerEvidence(T_BUNDLER, syntheticSolanaTrackerBundlersPayload(), {
          requestedMint: OTHER_MINT,
        }),
      }),
    );
    expect(result.mintAuthority).toMatchObject({
      status: "UNAVAILABLE",
      code: "REQUEST_IDENTITY_MISMATCH",
    });
    expect(result.freezeAuthority.code).toBe("REQUEST_IDENTITY_MISMATCH");
    expect(result.tokenProgram.code).toBe("REQUEST_IDENTITY_MISMATCH");
    expect(result.rugCheck).toMatchObject({
      status: "REQUEST_IDENTITY_MISMATCH",
      available: false,
    });
    expect(result.bundler).toMatchObject({ status: "REQUEST_IDENTITY_MISMATCH", available: false });
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
});

describe("SC05 timing and causality per component", () => {
  type Component = "mintAccount" | "rugCheck" | "bundler";
  const timingOf: Record<Component, typeof T_MINT> = {
    mintAccount: T_MINT,
    rugCheck: T_RUGCHECK,
    bundler: T_BUNDLER,
  };
  const build = (component: Component, timing: unknown, retrievedAtMs?: number) => {
    const base = validEvidence()[component] as { evidence: Record<string, unknown> };
    const evidence =
      retrievedAtMs === undefined ? base.evidence : { ...base.evidence, retrievedAtMs };
    return timing === "ABSENT" ? { evidence } : { evidence, timing };
  };
  const statusOf = (result: CpmmPaperSecurityResult, component: Component) =>
    component === "mintAccount"
      ? {
          status: result.mintAuthority.status,
          code: result.mintAuthority.code,
          available: result.mintAuthority.provenance !== null,
        }
      : {
          status: result[component].status,
          code: result[component].code,
          available: result[component].available,
        };

  const components: Component[] = ["mintAccount", "rugCheck", "bundler"];
  it.each(components)(
    "%s: each rule withholds the component and reports the wrapper code",
    async (component) => {
      const t = timingOf[component];
      const cases: readonly [string, unknown, string, number?][] = [
        ["timing missing", "ABSENT", "COMPLETION_TIME_MISSING"],
        ["timing null", null, "COMPLETION_TIME_MISSING"],
        ["completion missing", { dispatchedAtMs: t.dispatchedAtMs }, "COMPLETION_TIME_MISSING"],
        ["dispatch missing", { completedAtMs: t.completedAtMs }, "RETRIEVAL_TIMES_INVALID"],
        [
          "completion before dispatch",
          { dispatchedAtMs: t.dispatchedAtMs, completedAtMs: t.dispatchedAtMs - 1 },
          "RETRIEVAL_TIMES_INVALID",
        ],
        [
          "fractional completion",
          { dispatchedAtMs: t.dispatchedAtMs, completedAtMs: t.completedAtMs + 0.5 },
          "RETRIEVAL_TIMES_INVALID",
        ],
        [
          "dispatch not retrievedAtMs",
          { dispatchedAtMs: t.dispatchedAtMs + 1, completedAtMs: t.completedAtMs },
          "RETRIEVAL_TIME_MISMATCH",
        ],
        [
          "completion after D",
          { dispatchedAtMs: t.dispatchedAtMs, completedAtMs: D + 1 },
          "COMPLETED_AFTER_DECISION",
        ],
        [
          "dispatch after D",
          { dispatchedAtMs: D + 1, completedAtMs: D + 2 },
          "FUTURE_DATED_EVIDENCE",
          D + 1,
        ],
        [
          "stale",
          { dispatchedAtMs: D - 15_001, completedAtMs: D - 15_000 },
          "STALE_RETRIEVAL_EVIDENCE",
          D - 15_001,
        ],
        [
          "stale and completion after D",
          { dispatchedAtMs: D - 20_000, completedAtMs: D + 1 },
          "COMPLETED_AFTER_DECISION",
          D - 20_000,
        ],
      ];
      for (const [name, timing, code, retrievedAtMs] of cases) {
        acceptedSpy.mockClear();
        const result = await evaluate(
          validEvidence({ [component]: build(component, timing, retrievedAtMs) }),
        );
        const observed = statusOf(result, component);
        expect(observed.code, name).toBe(code);
        expect(observed.available, name).toBe(false);
        expect(component in acceptedEvidenceOfLastCall(), name).toBe(false);
        expect(result.aggregate.securityRequirementsComplete).toBe(false);
      }
    },
  );

  it.each(components)(
    "%s: completion after D is accepted by the accepted context alone",
    async (component) => {
      const evidence = (validEvidence()[component] as { evidence: unknown }).evidence;
      const accepted = await evaluatePaperCandidateSecurityContext({
        executionContext: "PAPER_SIMULATION",
        target: { poolId: POOL, mintAddress: CANDIDATE },
        decisionTimeMs: D,
        evidence: { [component]: evidence } as PaperCandidateSecurityEvidence,
      });
      const available =
        component === "mintAccount"
          ? accepted.authorities.status === "AVAILABLE"
          : component === "rugCheck"
            ? accepted.rugCheck.status === "AVAILABLE"
            : accepted.bundler.status === "QUALIFIED_PAPER_PROXY";
      expect(available).toBe(true);
    },
  );

  it("age exactly 15,000 ms and completion exactly at D are accepted", async () => {
    const edge = { dispatchedAtMs: D - 15_000, completedAtMs: D };
    const result = await evaluate(
      validEvidence({
        mintAccount: mintEvidence(edge),
        rugCheck: providerEvidence(edge, syntheticRugCheckReport({ mint: CANDIDATE })),
        bundler: providerEvidence(edge, syntheticSolanaTrackerBundlersPayload()),
      }),
    );
    expect(result.mintAuthority.passed).toBe(true);
    expect(result.mintAuthority.provenance?.retrievalAgeMs).toBe(15_000);
    expect(result.rugCheck.available).toBe(true);
    expect(result.bundler.available).toBe(true);
  });

  it("evidence missing and uncopyable evidence are reported, never available", async () => {
    const missing = await evaluate(
      validEvidence({ mintAccount: undefined, rugCheck: null, bundler: { timing: T_BUNDLER } }),
    );
    expect(missing.mintAuthority.code).toBe("EVIDENCE_MISSING");
    expect(missing.rugCheck.code).toBe("EVIDENCE_MISSING");
    expect(missing.bundler.code).toBe("EVIDENCE_MISSING");
    const withFunction = providerEvidence(T_RUGCHECK, { mint: CANDIDATE, toJSON: () => ({}) });
    const uncopyable = await evaluate(validEvidence({ rugCheck: withFunction }));
    expect(uncopyable.rugCheck.code).toBe("EVIDENCE_NOT_COPYABLE");
    expect("rugCheck" in acceptedEvidenceOfLastCall()).toBe(false);
  });
});

describe("SC06 one stale component", () => {
  const stale = { dispatchedAtMs: D - 15_001, completedAtMs: D - 14_000 };
  it("stale LP: only LP unavailable; aggregate false", async () => {
    const result = await evaluate(validEvidence({ lp: lpBatch({ timing: stale }) }));
    expect(result.lp).toMatchObject({
      status: "REFUSED",
      code: "STALE_RETRIEVAL_EVIDENCE",
      satisfied: false,
    });
    expect(result.mintAuthority.passed).toBe(true);
    expect(result.rugCheck.available).toBe(true);
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
  it("stale mint account: authorities and program unavailable; aggregate false", async () => {
    const result = await evaluate(validEvidence({ mintAccount: mintEvidence(stale) }));
    expect(result.mintAuthority.code).toBe("STALE_RETRIEVAL_EVIDENCE");
    expect(result.tokenProgram.code).toBe("STALE_RETRIEVAL_EVIDENCE");
    expect(result.lp.satisfied).toBe(true);
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
  it("stale RugCheck or bundler: only that component; aggregate unchanged", async () => {
    const rug = await evaluate(
      validEvidence({
        rugCheck: providerEvidence(stale, syntheticRugCheckReport({ mint: CANDIDATE })),
      }),
    );
    expect(rug.rugCheck.code).toBe("STALE_RETRIEVAL_EVIDENCE");
    expect(rug.bundler.available).toBe(true);
    expect(rug.aggregate.lpAndAuthoritiesSatisfied).toBe(true);
    const bundler = await evaluate(
      validEvidence({ bundler: providerEvidence(stale, syntheticSolanaTrackerBundlersPayload()) }),
    );
    expect(bundler.bundler.code).toBe("STALE_RETRIEVAL_EVIDENCE");
    expect(bundler.rugCheck.available).toBe(true);
    expect(bundler.aggregate.lpAndAuthoritiesSatisfied).toBe(true);
  });
  it("LP below threshold is observed, not satisfied", async () => {
    const result = await evaluate(validEvidence({ lp: lpBatch({ lpMintSupply: 100_001n }) }));
    expect(result.lp).toMatchObject({ status: "BELOW_THRESHOLD", code: null, satisfied: false });
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
});

describe("SC07 no LP result object is accepted", () => {
  it("genuine, hand-built and foreign results are all LP_RESULT_NOT_ACCEPTED", async () => {
    const genuine = await evaluateRaydiumCpmmLpEvidence({
      executionContext: "PAPER_SIMULATION",
      target: { poolAddress: POOL, candidateMint: CANDIDATE },
      decisionTimeMs: D,
      minimumContextSlot: SLOT - 50,
      evidence: lpBatch(),
    });
    expect(genuine.status).toBe("QUALIFIED");
    const otherD = await evaluateRaydiumCpmmLpEvidence({
      executionContext: "PAPER_SIMULATION",
      target: { poolAddress: POOL, candidateMint: CANDIDATE },
      decisionTimeMs: D - 1,
      minimumContextSlot: SLOT - 50,
      evidence: lpBatch(),
    });
    const handBuilt = JSON.parse(JSON.stringify(genuine)) as unknown;
    for (const lp of [
      genuine,
      otherD,
      handBuilt,
      { status: "QUALIFIED" },
      { binding: {} },
      { facts: {} },
    ]) {
      const result = await evaluate(validEvidence({ lp }));
      expect(result.lp).toMatchObject({
        status: "REFUSED",
        code: "LP_RESULT_NOT_ACCEPTED",
        satisfied: false,
        result: null,
      });
      expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
    }
  });
});

describe("SC08 raw LP evidence is evaluated at this context's target", () => {
  it("raw evidence for another pool is refused inside the context", async () => {
    const result = await evaluate(validEvidence(), {
      target: { poolAddress: OTHER_POOL, candidateMint: CANDIDATE },
    });
    expect(result.lp.code).toBe("POOL_STATE_REFUSED:POOL_ADDRESS_MISMATCH");
    expect(result.lp.result?.binding.poolAddress).toBe(OTHER_POOL);
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
  it("AMM LP evidence shapes are refused", async () => {
    for (const lp of [
      { ok: true, accounting: {}, diagnostics: {} },
      { schemaVersion: "1.0", command: "RaydiumAmmV4SnapshotAcquisition", config: {} },
      { evidence: { command: "RaydiumAmmV4SnapshotAcquisition" } },
      { evidenceOrigin: "LIVE" },
    ]) {
      const result = await evaluate(validEvidence({ lp }));
      expect(result.lp).toMatchObject({
        status: "REFUSED",
        code: "AMM_LP_EVIDENCE_SUPPLIED",
        result: null,
      });
    }
  });
  it("missing LP evidence is refused", async () => {
    const result = await evaluate(validEvidence({ lp: undefined }));
    expect(result.lp).toMatchObject({
      status: "REFUSED",
      code: "EVIDENCE_MISSING",
      satisfied: false,
    });
  });
  it("the slot floor is this context's", async () => {
    const result = await evaluate(validEvidence(), { minimumContextSlot: SLOT + 1 });
    expect(result.lp.code).toBe("CONTEXT_SLOT_BELOW_MINIMUM");
  });
});

describe("SC07/SC08 defence in depth: the evaluator's own result is held to this binding", () => {
  it("a genuine result bound to another D is never satisfied", async () => {
    const real = (await vi.importActual<typeof LpEvidenceModule>("./RaydiumCpmmLpEvidence.js"))
      .evaluateRaydiumCpmmLpEvidence;
    lpSpy.mockImplementationOnce((p) => real({ ...p, decisionTimeMs: p.decisionTimeMs - 1 }));
    const result = await evaluate();
    expect(lpSpy).toHaveBeenCalledTimes(1);
    expect(result.lp.result?.status).toBe("QUALIFIED");
    expect(result.lp).toMatchObject({
      status: "REFUSED",
      code: "LP_BINDING_MISMATCH:decisionTimeMs",
      satisfied: false,
      bindingCodes: ["LP_BINDING_MISMATCH:decisionTimeMs"],
    });
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
  it("a copied result is not genuine and never satisfied", async () => {
    const real = (await vi.importActual<typeof LpEvidenceModule>("./RaydiumCpmmLpEvidence.js"))
      .evaluateRaydiumCpmmLpEvidence;
    lpSpy.mockImplementationOnce(async (p) => ({ ...(await real(p)) }));
    const result = await evaluate();
    expect(result.lp).toMatchObject({
      status: "REFUSED",
      code: "LP_RESULT_NOT_GENUINE",
      satisfied: false,
    });
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
});

describe("SC09 RugCheck and bundler do not count", () => {
  it("absent or failing RugCheck and bundler leave the aggregate unchanged", async () => {
    const reference = await evaluate();
    for (const evidence of [
      validEvidence({ rugCheck: undefined, bundler: undefined }),
      validEvidence({
        rugCheck: providerEvidence(T_RUGCHECK, syntheticRugCheckReport({ mint: CANDIDATE }), {
          httpStatus: 500,
        }),
        bundler: providerEvidence(T_BUNDLER, syntheticSolanaTrackerBundlersPayload(), {
          bodyComplete: false,
        }),
      }),
    ]) {
      const result = await evaluate(evidence);
      expect(result.rugCheck.available).toBe(false);
      expect(result.bundler.available).toBe(false);
      expect(result.aggregate).toEqual(reference.aggregate);
    }
  });
});

describe("SC10 aggregate scope", () => {
  it("type level: securityRequirementsComplete is the literal false without a policy (T3: boolean only with the V4 policy)", () => {
    expectTypeOf<
      CpmmPaperSecurityUndecidedAggregate["securityRequirementsComplete"]
    >().toEqualTypeOf<false>();
    expectTypeOf<
      CpmmPaperSecurityPolicyAggregate["securityRequirementsComplete"]
    >().toEqualTypeOf<boolean>();
    expectTypeOf<
      CpmmPaperSecurityAggregate["scope"]
    >().toEqualTypeOf<"LP_AND_MINT_AUTHORITIES_ONLY">();
    expectTypeOf<
      CpmmPaperSecurityResult["evidenceBoundary"]["strategyGateAdmitted"]
    >().toEqualTypeOf<false>();
  });
  it("runtime: only lpAndAuthoritiesSatisfied can be true in the aggregate; no *Complete is ever true", async () => {
    const result = await evaluate();
    expect(truePaths(result.aggregate)).toEqual(["$.lpAndAuthoritiesSatisfied"]);
    const completeTrue = truePaths(result).filter((p) => /Complete$/i.test(p));
    expect(completeTrue).toEqual([]);
    expect(allKeys(result).filter((k) => /Complete$/.test(k))).toContain(
      "securityRequirementsComplete",
    );
  });
});

describe("SC11 later recheck", () => {
  it("is monotonic per component and identical to the accepted helper for token-level parts", async () => {
    const result = await evaluate();
    const accepted = await evaluatePaperCandidateSecurityContext({
      executionContext: "PAPER_SIMULATION",
      target: { poolId: POOL, mintAddress: CANDIDATE },
      decisionTimeMs: D,
      evidence: acceptedEvidenceOfLastCall(),
    });
    for (const finalTimeMs of [
      D,
      D + 11_999,
      D + 12_000,
      D + 12_001,
      D + 13_001,
      D + 13_501,
      D + 14_001,
      D + 20_000,
      D - 1,
    ]) {
      const ours = findCpmmPaperSecurityEvidenceExpiredAt(result, finalTimeMs);
      const tokenParts = ours.filter((c) => c !== "LP");
      expect(tokenParts).toEqual(findPaperSecurityEvidenceExpiredAt(accepted, finalTimeMs));
    }
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D)).toEqual([]);
    // LP dispatched at D-3,000 expires first, at D+12,001.
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 12_000)).toEqual([]);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 12_001)).toEqual(["LP"]);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 13_001)).toEqual([
      "LP",
      "MINT_ACCOUNT",
    ]);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 14_001)).toEqual([
      "LP",
      "MINT_ACCOUNT",
      "RUGCHECK",
      "BUNDLER",
    ]);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D - 1)).toEqual([
      "LP",
      "MINT_ACCOUNT",
      "RUGCHECK",
      "BUNDLER",
    ]);
  });
  it("withheld components contribute nothing; copies are expired everywhere", async () => {
    const result = await evaluate(validEvidence({ rugCheck: undefined, bundler: undefined }));
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 14_001)).toEqual([
      "LP",
      "MINT_ACCOUNT",
    ]);
    expect(findCpmmPaperSecurityEvidenceExpiredAt({ ...result }, D)).toEqual([
      "LP",
      "MINT_ACCOUNT",
      "RUGCHECK",
      "BUNDLER",
    ]);
  });
});

describe("SC12 boundaries", () => {
  it("every non-certification flag is false and no AMM marker appears", async () => {
    const result = await evaluate();
    expect(result.evidenceBoundary.strategyGateAdmitted).toBe(false);
    expect(result.aggregate.securityRequirementsComplete).toBe(false);
    const keys = allKeys(result);
    for (const marker of [
      "paperQuietStreamQualified",
      "paperActiveWindowQualified",
      "isPaperQualified",
      "preAdmission",
      "gateInputs",
    ]) {
      expect(keys).not.toContain(marker);
    }
    expect(truePaths(result).filter((p) => /Admitted|Qualified$/i.test(p))).toEqual([]);
  });
  it("static: AMM code arrives only transitively through PaperCandidateSecurityContext", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./CpmmPaperSecurityContext.ts", import.meta.url)),
      "utf8",
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect([...code.matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual([
      "./PaperCandidateSecurityContext.js",
      "./RaydiumCpmmLpEvidence.js",
      "../providers/solana-rpc/SolanaRpcMintAccountParser.js",
    ]);
    for (const forbidden of [
      /RaydiumAmm|LpScreeningBridge|ValidatedLpEvidenceInput/,
      /paperQuietStreamQualified|paperActiveWindowQualified|isPaperQualified/,
      /\bfetch\s*\(|WebSocket|node:|process\.env|setTimeout|setInterval|Date\.now|new Date\(/,
      /burnPercent/i,
    ]) {
      expect(code, String(forbidden)).not.toMatch(forbidden);
    }
  });
});

describe("context inputs and owned snapshots", () => {
  it.each([
    ["context", { executionContext: "LIVE" }, "EXECUTION_CONTEXT_PROHIBITED"],
    ["WSOL target", { target: { poolAddress: POOL, candidateMint: WSOL } }, "INVALID_TARGET"],
    ["D", { decisionTimeMs: 0 }, "INVALID_DECISION_TIME"],
    ["slot floor", { minimumContextSlot: -1 }, "INVALID_MINIMUM_SLOT"],
  ] as const)("%s refuses and evaluates nothing", async (_name, overrides, status) => {
    const result = await evaluate(validEvidence(), overrides);
    expect(result.status).toBe(status);
    expect(acceptedSpy).not.toHaveBeenCalled();
    expect(result.lp.code).toBe("NOT_EVALUATED");
    expect(result.mintAuthority.code).toBe("NOT_EVALUATED");
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
    expect(truePaths(result)).toEqual([]);
  });

  it("does not mutate or freeze caller inputs", async () => {
    const input = params();
    const before = structuredClone(input);
    await evaluateCpmmPaperSecurityContext(input);
    expect(input).toEqual(before);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.evidence)).toBe(false);
    expect(Object.isFrozen(input.evidence.mintAccount?.evidence)).toBe(false);
  });

  it("caller mutation after the call returns does not reach any component", async () => {
    const reference = await evaluate();
    const evidence = validEvidence();
    const input = params(evidence);
    const pending = evaluateCpmmPaperSecurityContext(input);
    // Synchronous mutations before the context or the accepted context resumes from an await.
    const mint = evidence.mintAccount as {
      evidence: { response: ReturnType<typeof syntheticMintAccountResponse> };
      timing: { completedAtMs: number };
    };
    const info = (
      mint.evidence.response.result as {
        value: { data: { parsed: { info: Record<string, unknown> } } };
      }
    ).value.data.parsed.info;
    info.mintAuthority = SYNTHETIC_ACTIVE_AUTHORITY;
    info.freezeAuthority = SYNTHETIC_ACTIVE_AUTHORITY;
    mint.timing.completedAtMs = D + 5;
    const rug = evidence.rugCheck as {
      evidence: { payload: Record<string, unknown>; retrievedAtMs: number };
    };
    rug.evidence.payload.mint = OTHER_MINT;
    rug.evidence.retrievedAtMs = 1;
    (evidence.bundler as { evidence: { requestedMint: string } }).evidence.requestedMint =
      OTHER_MINT;
    (evidence.lp as { dispatchedAtMs: number }).dispatchedAtMs = 1;
    (input.target as { poolAddress: string }).poolAddress = OTHER_POOL;
    (input as { decisionTimeMs: number }).decisionTimeMs = D + 60_000;
    const result = await pending;
    expect(result.aggregate).toEqual(reference.aggregate);
    expect(result.mintAuthority).toEqual(reference.mintAuthority);
    expect(result.freezeAuthority).toEqual(reference.freezeAuthority);
    expect(result.rugCheck).toEqual(reference.rugCheck);
    expect(result.bundler).toEqual(reference.bundler);
    expect(result.lp.status).toBe("QUALIFIED");
    expect(result.lp.result?.facts).toEqual(reference.lp.result?.facts);
    // Control: the mutated input, evaluated afresh, fails.
    const control = await evaluateCpmmPaperSecurityContext(input);
    expect(control.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });

  it("an accepted context that throws or is inconsistent withholds every token-level part", async () => {
    acceptedSpy.mockRejectedValueOnce(new Error("synthetic"));
    const threw = await evaluate();
    expect(threw.mintAuthority.code).toBe("ACCEPTED_CONTEXT_THREW");
    expect(threw.rugCheck.code).toBe("ACCEPTED_CONTEXT_THREW");
    expect(threw.bundler.code).toBe("ACCEPTED_CONTEXT_THREW");
    expect(threw.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
    const real = await vi
      .importActual<typeof AcceptedContextModule>("./PaperCandidateSecurityContext.js")
      .then((m) => m.evaluatePaperCandidateSecurityContext);
    acceptedSpy.mockImplementationOnce(async (p) => {
      const ctx = await real(p);
      return { ...ctx, decisionTimeMs: D - 1 };
    });
    const inconsistent = await evaluate();
    expect(inconsistent.mintAuthority.code).toBe("ACCEPTED_CONTEXT_INCONSISTENT");
    expect(inconsistent.rugCheck.code).toBe("ACCEPTED_CONTEXT_INCONSISTENT");
    expect(inconsistent.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
  });
});

describe("ownership and immutability of returned metadata (review blocker on 4a3698f)", () => {
  const LP_RECENT = Object.freeze({ dispatchedAtMs: D - 1_000, completedAtMs: D - 600 });
  const OLDER = Object.freeze({ dispatchedAtMs: D - 2_000, completedAtMs: D - 1_500 });
  const FINAL = D + 14_000;

  /** Every object or array reachable from `value`, with its path. */
  function reachable(value: unknown, path = "$", seen = new Set<object>()): [string, object][] {
    if (value === null || typeof value !== "object" || seen.has(value)) return [];
    seen.add(value);
    return [
      [path, value],
      ...Object.entries(value).flatMap(([key, inner]) => reachable(inner, `${path}.${key}`, seen)),
    ];
  }

  /** Attempts to overwrite every reachable number with `D` and every reachable string. */
  function attemptMutations(result: unknown): number {
    let succeeded = 0;
    for (const [, object] of reachable(result)) {
      for (const [key, inner] of Object.entries(object)) {
        if (typeof inner === "number" && Reflect.set(object, key, D)) succeeded += 1;
        if (typeof inner === "string" && Reflect.set(object, key, "MUTATED")) succeeded += 1;
        if (typeof inner === "boolean" && Reflect.set(object, key, !inner)) succeeded += 1;
      }
    }
    return succeeded;
  }

  const report = (result: CpmmPaperSecurityResult) =>
    JSON.stringify(result, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));

  it("mint isolated: shared mint/freeze/program provenance cannot reset the private freshness state", async () => {
    const result = await evaluate({
      lp: lpBatch({ timing: LP_RECENT }),
      mintAccount: mintEvidence(OLDER),
    });
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(true);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, FINAL)).toEqual(["MINT_ACCOUNT"]);
    for (const provenance of [
      result.mintAuthority.provenance,
      result.freezeAuthority.provenance,
      result.tokenProgram.provenance,
    ]) {
      expect(provenance?.accepted.retrievedAtMs).toBe(D - 2_000);
      expect(Reflect.set(provenance?.accepted ?? {}, "retrievedAtMs", D)).toBe(false);
      expect(Reflect.set(provenance ?? {}, "dispatchedAtMs", D)).toBe(false);
      expect(provenance?.accepted.retrievedAtMs).toBe(D - 2_000);
      expect(provenance?.dispatchedAtMs).toBe(D - 2_000);
    }
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, FINAL)).toEqual(["MINT_ACCOUNT"]);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 13_000)).toEqual([]);
  });

  it("RugCheck: returned provenance and metrics cannot reset the private freshness state", async () => {
    const result = await evaluate({
      lp: lpBatch({ timing: LP_RECENT }),
      rugCheck: providerEvidence(OLDER, syntheticRugCheckReport({ mint: CANDIDATE })),
    });
    expect(result.rugCheck.available).toBe(true);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, FINAL)).toEqual(["RUGCHECK"]);
    const accepted = result.rugCheck.provenance?.accepted ?? {};
    expect(Reflect.set(accepted, "retrievedAtMs", D)).toBe(false);
    expect(Reflect.set(result.rugCheck.metrics ?? {}, "rugScore", 0)).toBe(false);
    expect(result.rugCheck.provenance?.accepted.retrievedAtMs).toBe(D - 2_000);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, FINAL)).toEqual(["RUGCHECK"]);
  });

  it("bundler control: provenance stays immutable and expiry unchanged", async () => {
    const result = await evaluate({
      lp: lpBatch({ timing: LP_RECENT }),
      bundler: providerEvidence(OLDER, syntheticSolanaTrackerBundlersPayload()),
    });
    expect(result.bundler.available).toBe(true);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, FINAL)).toEqual(["BUNDLER"]);
    expect(Reflect.set(result.bundler.provenance?.accepted ?? {}, "localRetrievedAtMs", D)).toBe(
      false,
    );
    expect(result.bundler.provenance?.accepted.localRetrievedAtMs).toBe(D - 2_000);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, FINAL)).toEqual(["BUNDLER"]);
  });

  it("authority evaluations are immutable, including an active authority", async () => {
    const result = await evaluate(
      validEvidence({
        mintAccount: mintEvidence(T_MINT, {
          response: syntheticMintAccountResponse({
            info: { mintAuthority: SYNTHETIC_ACTIVE_AUTHORITY },
          }),
        }),
      }),
    );
    const evaluation = result.mintAuthority.evaluation;
    expect(evaluation?.status).toBe("ACTIVE");
    expect(Reflect.set(evaluation ?? {}, "status", "DISABLED")).toBe(false);
    expect(Reflect.set(evaluation ?? {}, "address", null)).toBe(false);
    expect(result.mintAuthority.evaluation?.status).toBe("ACTIVE");
    expect(result.mintAuthority.passed).toBe(false);
  });

  it("every object reachable from a genuine result is frozen", async () => {
    for (const result of [
      await evaluate(),
      await evaluate(validEvidence({ lp: undefined, rugCheck: undefined })),
      await evaluate(validEvidence(), { decisionTimeMs: 0 }),
    ]) {
      const unfrozen = reachable(result)
        .filter(([, object]) => !Object.isFrozen(object))
        .map(([path]) => path);
      expect(unfrozen).toEqual([]);
    }
  });

  it("fresh and stale genuine results: mutation attempts fail and leave report and expiry unchanged", async () => {
    for (const evidence of [
      validEvidence(),
      validEvidence({
        mintAccount: mintEvidence({ dispatchedAtMs: D - 15_001, completedAtMs: D - 15_000 }),
      }),
      { lp: lpBatch({ timing: LP_RECENT }), mintAccount: mintEvidence(OLDER) },
    ]) {
      const result = await evaluate(evidence);
      const before = report(result);
      const finals = [D, D + 12_001, D + 13_001, FINAL, D + 14_001, D + 20_000, D - 1];
      const expiryBefore = finals.map((t) => findCpmmPaperSecurityEvidenceExpiredAt(result, t));
      expect(attemptMutations(result)).toBe(0);
      expect(report(result)).toBe(before);
      expect(finals.map((t) => findCpmmPaperSecurityEvidenceExpiredAt(result, t))).toEqual(
        expiryBefore,
      );
    }
  });

  it("an accepted result that cannot be copied withholds every token-level part", async () => {
    const real = (
      await vi.importActual<typeof AcceptedContextModule>("./PaperCandidateSecurityContext.js")
    ).evaluatePaperCandidateSecurityContext;
    acceptedSpy.mockImplementationOnce(async (p) => ({ ...(await real(p)), extra: () => 1 }));
    const result = await evaluate();
    expect(result.mintAuthority.code).toBe("ACCEPTED_CONTEXT_NOT_COPYABLE");
    expect(result.rugCheck.code).toBe("ACCEPTED_CONTEXT_NOT_COPYABLE");
    expect(result.bundler.code).toBe("ACCEPTED_CONTEXT_NOT_COPYABLE");
    expect(result.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
    expect(findCpmmPaperSecurityEvidenceExpiredAt(result, D + 20_000)).toEqual(["LP"]);
  });

  it("caller-owned inputs stay unfrozen and unchanged after evaluation and mutation attempts", async () => {
    const input = params(validEvidence());
    const before = structuredClone(input);
    const result = await evaluateCpmmPaperSecurityContext(input);
    attemptMutations(result);
    expect(input).toEqual(before);
    const callerObjects = reachable(input).filter(([, object]) => Object.isFrozen(object));
    expect(callerObjects.map(([path]) => path)).toEqual([]);
  });
});

describe("T3 requirement policy (V4 only; cpmm-t3-provider-requirements-step7-contract.md)", () => {
  const POLICY = CPMM_T3_REQUIREMENT_POLICY_V1;
  const captured = (e: MutableEvidence): MutableEvidence => {
    const out: MutableEvidence = { ...e, lpCompletedAtCapture: true };
    for (const k of ["mintAccount", "rugCheck", "bundler"] as const) {
      const c = e[k] as { evidence: unknown; timing: object } | undefined;
      if (c !== undefined && c !== null)
        out[k] = { ...c, timing: { ...c.timing, completedAtCapture: true } };
    }
    return out;
  };
  const withPolicy = (e: MutableEvidence = validEvidence()) =>
    evaluate(captured(e), { requirementPolicy: structuredClone(POLICY) });

  it("T3-POLICY: all four RugCheck fields and bundlerPct give a complete requirement; values unchanged", async () => {
    const result = await withPolicy();
    expect(result.status).toBe("EVALUATED");
    expect(result.aggregate).toEqual({
      scope: "LP_AND_MINT_AUTHORITIES_ONLY",
      lpAndAuthoritiesSatisfied: true,
      rugCheckRequirement: "REQUIRED",
      bundlerRequirement: "REQUIRED",
      securityRequirementsComplete: true,
      outstanding: [],
      policy: POLICY,
      requirementCodes: [],
    });
    expect(result.rugCheck.metrics).toMatchObject({
      rugScore: 150,
      hasDangerRisk: false,
      top10HolderPct: 0.09,
      holdersCount: 450,
    });
    expect(result.bundler.bundlerPct).toBe(0.02);
    expect(result.evidenceBoundary.strategyGateAdmitted).toBe(false);
  });

  it("T3-POLICY: without a policy the aggregate and every part are byte-identical to today, completedAtCapture ignored", async () => {
    const reference = await evaluate();
    const pendingEverywhere = validEvidence();
    const ignored = await evaluate({
      ...pendingEverywhere,
      lpCompletedAtCapture: false,
      mintAccount: {
        ...(pendingEverywhere.mintAccount as object),
        timing: { ...T_MINT, completedAtCapture: false },
      },
    });
    expect(JSON.stringify(ignored)).toBe(JSON.stringify(reference));
  });

  it("T3-Q02: each missing RugCheck field is reported; the part stays AVAILABLE", async () => {
    const report = syntheticRugCheckReport({ mint: CANDIDATE }) as Record<string, unknown>;
    const { totalHolders: _h, ...noHolders } = report;
    const { topHolders: _t, ...noTop } = report;
    void _h;
    void _t;
    for (const [payload, codes] of [
      [noHolders, ["REQUIRED_FIELD_MISSING:RUGCHECK:holdersCount"]],
      [noTop, ["REQUIRED_FIELD_MISSING:RUGCHECK:top10HolderPct"]],
      [
        { ...noHolders, topHolders: [] },
        [
          "REQUIRED_FIELD_MISSING:RUGCHECK:holdersCount",
          "REQUIRED_FIELD_MISSING:RUGCHECK:top10HolderPct",
        ],
      ],
    ] as const) {
      const result = await withPolicy(
        validEvidence({ rugCheck: providerEvidence(T_RUGCHECK, payload) }),
      );
      expect(result.rugCheck.status).toBe("AVAILABLE");
      expect(result.aggregate).toMatchObject({
        securityRequirementsComplete: false,
        requirementCodes: codes,
        lpAndAuthoritiesSatisfied: true,
      });
    }
  });

  it("T3-POLICY: an unavailable provider is a requirement code; LP and authorities unchanged", async () => {
    const result = await withPolicy(validEvidence({ bundler: undefined, rugCheck: null }));
    expect(result.aggregate).toMatchObject({
      lpAndAuthoritiesSatisfied: true,
      securityRequirementsComplete: false,
      requirementCodes: [
        "REQUIRED_COMPONENT_UNAVAILABLE:RUGCHECK",
        "REQUIRED_COMPONENT_UNAVAILABLE:BUNDLER",
      ],
    });
    expect(result.rugCheck.code).toBe("EVIDENCE_MISSING");
  });

  it("T3-D02 (Stage 4a): a component pending at capture is COMPLETED_AFTER_DECISION even at completedAtMs = D", async () => {
    const atD = { dispatchedAtMs: D - 1_000, completedAtMs: D };
    const e = captured(
      validEvidence({
        rugCheck: providerEvidence(atD, syntheticRugCheckReport({ mint: CANDIDATE })),
      }),
    );
    const complete = await evaluate(e, { requirementPolicy: POLICY });
    expect(complete.rugCheck.status).toBe("AVAILABLE");
    for (const completedAtCapture of [false, undefined, "true", 1]) {
      const rc = e.rugCheck as { evidence: unknown; timing: Record<string, unknown> };
      const timing = { ...atD } as Record<string, unknown>;
      if (completedAtCapture !== undefined) timing.completedAtCapture = completedAtCapture;
      const result = await evaluate(
        { ...e, rugCheck: { evidence: rc.evidence, timing } },
        { requirementPolicy: POLICY },
      );
      expect(result.rugCheck).toMatchObject({
        status: "COMPLETED_AFTER_DECISION",
        available: false,
      });
      expect(result.aggregate).toMatchObject({
        requirementCodes: ["REQUIRED_COMPONENT_UNAVAILABLE:RUGCHECK"],
        securityRequirementsComplete: false,
      });
    }
    const lpPending = await evaluate(
      { ...e, lpCompletedAtCapture: false },
      { requirementPolicy: POLICY },
    );
    expect(lpPending.lp).toMatchObject({
      status: "REFUSED",
      code: "COMPLETED_AFTER_DECISION",
      satisfied: false,
      result: null,
    });
    expect(lpPending.aggregate.lpAndAuthoritiesSatisfied).toBe(false);
    const mint = e.mintAccount as { evidence: unknown; timing: object };
    const mintPending = await evaluate(
      { ...e, mintAccount: { evidence: mint.evidence, timing: { ...T_MINT } } },
      { requirementPolicy: POLICY },
    );
    expect(mintPending.mintAuthority).toMatchObject({
      code: "COMPLETED_AFTER_DECISION",
      passed: false,
    });
  });

  it("T3-V03 (Stage 4a): an unrecognized policy evaluates nothing", async () => {
    const variants: unknown[] = [
      null,
      {},
      { ...POLICY, id: "CPMM_T3_REQUIREMENT_POLICY_V2" },
      { ...POLICY, rugCheckFields: ["holdersCount", "hasDangerRisk", "rugScore"] },
      { ...POLICY, extra: true },
      { ...POLICY, bundler: "OPTIONAL" },
      {
        ...POLICY,
        rugCheckFields: ["hasDangerRisk", "holdersCount", "rugScore", "top10HolderPct"],
      },
    ];
    for (const requirementPolicy of variants) {
      expect(isCpmmT3RequirementPolicy(requirementPolicy)).toBe(false);
      const result = await evaluate(captured(validEvidence()), { requirementPolicy });
      expect(result.status).toBe("REQUIREMENT_POLICY_UNRECOGNIZED");
      expect(result.aggregate.securityRequirementsComplete).toBe(false);
      expect(result.lp.satisfied).toBe(false);
    }
    const reordered = Object.fromEntries(Object.entries(POLICY).reverse());
    expect(isCpmmT3RequirementPolicy(reordered)).toBe(true);
    expect(isCpmmT3RequirementPolicy(JSON.parse(JSON.stringify(POLICY)))).toBe(true);
  });

  it("T3-Q03 (Stage 4a): Gate 11-failing values are still complete; no threshold is applied", async () => {
    const result = await withPolicy(
      validEvidence({
        rugCheck: providerEvidence(
          T_RUGCHECK,
          syntheticRugCheckReport({
            mint: CANDIDATE,
            score: 900,
            risks: [{ name: "SYNTHETIC danger", level: "danger" }],
            topHolders: Array.from({ length: 10 }, (_, i) => ({
              address: `SYNTHETIC_${i}`,
              pct: 9,
            })),
          }),
        ),
        bundler: providerEvidence(
          T_BUNDLER,
          syntheticSolanaTrackerBundlersPayload({ initialPercentage: 95 }),
        ),
      }),
    );
    expect(result.rugCheck.metrics).toMatchObject({
      rugScore: 900,
      hasDangerRisk: true,
      top10HolderPct: 0.9,
    });
    expect(result.bundler.bundlerPct).toBe(0.95);
    expect(result.aggregate.securityRequirementsComplete).toBe(true);
  });
});
