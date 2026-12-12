/**
 * Synthetic fixtures for the Step 8 paper evidence handoff tests (design
 * docs/research-planning/cpmm-step8-evidence-handoff-design.md, §5 `SQ`, revision 9).
 *
 * Constructed objects only: verified-result shapes injected, no credential, file or request. Every
 * builder returns a fresh, mutable copy, so a test edits its own case.
 */
import { createHash } from "node:crypto";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  type CpmmActiveWindowResultSecurityVerification,
} from "./cpmm-active-window-result-evidence.js";
import {
  CPMM_PAPER_FLOW_NON_CERTIFICATIONS,
  CPMM_PAPER_FLOW_UNCERTAINTIES,
} from "./cpmm-paper-flow-policy.js";
import { WSOL_MINT_ADDRESS } from "../candidate-scanner/DexScreenerCpmmCandidateMarketParser.js";
import {
  CPMM_HANDOFF_MARKET_FIELDS,
  type CpmmHandoffLpBinding,
  type CpmmHandoffMarketEvidence,
  type CpmmHandoffMarketField,
  type CpmmPaperEvidenceHandoffInput,
} from "./cpmm-paper-evidence-handoff-core.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Doc = Record<string, any>;

/** §5 `SQ`: pool `P`, mint `M`, `D`, `W = [c − 60,000, c)`, cutoff retrieved `4,000 ms` before `D`. */
export const SQ = Object.freeze({
  P: "SqPoo1111111111111111111111111111111111111",
  M: "SqMint111111111111111111111111111111111111",
  D: 1_800_000_000_000,
  /** The cutoff's on-chain block time `c`, in ms; `W` ends there. */
  C: 1_799_999_995_000,
  CUTOFF_SLOT: 400_000_000,
  CUTOFF_RETRIEVED_AT_MS: 1_800_000_000_000 - 4_000,
  LP_CONTEXT_SLOT: 400_000_010,
  MINT_CONTEXT_SLOT: 400_000_012,
  EPOCH: 1,
  SECURITY_MANIFEST_SHA256: "5ec0".padEnd(64, "0"),
});

export const sha256 = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

const part = (status: string) => ({ status, code: null, ok: true, basis: "FULL" });

/** The sealed result manifest of `SQ` (version 4, security present), as a plain document. */
export function sqManifestDocument(): Doc {
  return {
    kind: "CPMM_ACTIVE_WINDOW_RESULT",
    version: 4,
    windowSemantics: "CPMM_WINDOW_SCOPED_FAILURES",
    security: {
      role: "SECURITY",
      status: "PRESENT",
      relativeDir: "data/research/cpmm-security/sq-security",
      manifestSha256: SQ.SECURITY_MANIFEST_SHA256,
      bundleId: "sq-security",
      profileLabel: "PROPOSED_ACTIVE_WINDOW_COMPOSITION_V4",
      profileSha256: "aa".repeat(32),
      sessionLanesSha256: "bb".repeat(32),
    },
    runId: "sq-run",
    outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
    firstFailure: null,
    paperOnlyFlowEligible: true,
    counts: { buys: 3, sells: 1, flowRatio: 3, unit: "SWAP_EVENTS" },
    sources: [],
    linkedHistoryRoles: [],
    nonCertifications: { ...CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS },
    files: [],
  };
}

/** The recomputed paper-flow result of `SQ` (3 buys, 1 sell from 4 swaps, ratio 3). */
function sqPaperFlow(): Doc {
  return {
    status: "PAPER_FLOW_ELIGIBLE",
    refusals: [],
    counts: { buys: 3, sells: 1, flowRatio: 3, unit: "SWAP_EVENTS" },
    paperFlow: {
      policy: "CPMM_ACTIVE_WINDOW_FLOW_V1",
      executionContext: "PAPER_SIMULATION",
      validatedEpoch: SQ.EPOCH,
      windowStartMs: SQ.C - 60_000,
      windowEndMs: SQ.C,
      timeBasis: "ON_CHAIN",
      decisionTimeMs: SQ.D,
      decisionAgeMs: 4_000,
      reason: "ACTIVE_WINDOW_RESOLVED_TARGET_SWAPS",
    },
    providerAssumptions: ["SQ synthetic provider assumption"],
    unresolvedUncertainties: ["SQ synthetic slice uncertainty", ...CPMM_PAPER_FLOW_UNCERTAINTIES],
    markers: { paperOnlyFlowEligible: true },
    nonCertifications: { ...CPMM_PAPER_FLOW_NON_CERTIFICATIONS },
  };
}

/** `SQ`'s `gate11Inputs` (§5: RugCheck 120 / false / 0.22 / 480; bundler 0.04). */
export function sqGate11Inputs(): Doc {
  return {
    source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D",
    decisionTimeMs: SQ.D,
    candidateMint: SQ.M,
    rugScore: 120,
    hasDangerRisk: false,
    top10HolderPct: 0.22,
    holdersCount: 480,
    bundlerPct: 0.04,
    bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED",
    bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY",
    requireVerifiedHolders: true,
    thresholdsApplied: false,
    strategyGateAdmitted: false,
  };
}

const spec = (field: CpmmHandoffMarketField) =>
  CPMM_HANDOFF_MARKET_FIELDS.find((f) => f.field === field)!;

/** A synthetic market value (D2 (c)) with the field's unit and window. */
export const synthetic = (field: CpmmHandoffMarketField, value: unknown): Doc => ({
  value,
  unit: spec(field).unit,
  window: spec(field).window,
  label: "SYNTHETIC",
  source: { kind: "SYNTHETIC" },
});

/**
 * §5 `SQ`'s market inputs, all synthetic: they pass the non-V4 gates, with an explicit momentum of
 * `0` and a disposal of `$500` against `$20,000` of liquidity. Off the established branch.
 */
export const SQ_MARKET = Object.freeze({
  liquidityUsd: 20_000,
  marketCapUsd: 50_000,
  lmcRatio: 0.4,
  assetAgeSeconds: 600,
  volume5mUsd: 5_000,
  buys5m: 30,
  sells5m: 15,
  buyToSellRatio: 2,
  symbol: "SQTOKEN",
  momentum5mBps: 0,
  priceChange1hPct: 2,
  maxSingleDisposalUsd: 500,
});

export function sqMarket(): Doc {
  return {
    values: Object.fromEntries(
      Object.entries(SQ_MARKET).map(([f, v]) => [f, synthetic(f as CpmmHandoffMarketField, v)]),
    ),
    providerReads: [],
    accountReads: [],
  };
}

/** §3.9.2: a RugCheck report for `SQ` whose mint is `M`, with one CPMM market for `P`. */
export function sqRugCheckReport(): Doc {
  return {
    mint: SQ.M,
    tokenMeta: { symbol: "SQTOKEN" },
    markets: [
      {
        pubkey: SQ.P,
        marketType: "raydium_cpmm",
        lp: { baseMint: SQ.M, quoteMint: WSOL_MINT_ADDRESS, basePrice: 0.0075, quotePrice: 150.25 },
      },
    ],
  };
}

/** A DexScreener token-pairs pair for `SQ` that the CPMM parser accepts (HM1). */
export function sqPair(): Doc {
  return {
    chainId: "solana",
    dexId: "raydium",
    pairAddress: SQ.P,
    labels: ["CPMM"],
    baseToken: { address: SQ.M, name: "SQ Token", symbol: "SQTOKEN" },
    quoteToken: { address: WSOL_MINT_ADDRESS, name: "Wrapped SOL", symbol: "SOL" },
    priceNative: "0.00005",
    priceUsd: "0.0075",
    txns: { m5: { buys: 30, sells: 15 } },
    volume: { m5: 5_000 },
    priceChange: { m5: 0.5, h1: 2 },
    liquidity: { usd: 20_000, base: 1_000_000, quote: 50 },
    marketCap: 50_000,
    pairCreatedAt: SQ.D - 600_000,
  };
}

/** An on-chain CPMM pool state bound to `P` and `M`, as the parser requires. */
export function sqPoolState(): Doc {
  return {
    ok: true,
    poolAddress: SQ.P,
    candidateMint: SQ.M,
    wsolMint: WSOL_MINT_ADDRESS,
    orientation: "TOKEN_0_BASE_WSOL_QUOTE",
    spotPriceSolApprox: 0.00005,
    swapActivationTimeSec: 1_799_999_000n,
  };
}

/** A retained provider read of `body`, dispatched and completed at the given times. */
export function providerRead(
  readId: string,
  body: string,
  dispatchedAtMs = SQ.D - 4_000,
  completedAtMs: number | null = SQ.D - 3_500,
): Doc {
  return {
    readId,
    request: { url: "synthetic://dexscreener/token-pairs/v1/solana/SQ" },
    ledger: { dispatchedAtMs, completedAtMs, httpStatus: 200, bodyComplete: true },
    body,
    sealedBodySha256: sha256(body),
    poolState: sqPoolState(),
  };
}

const observed = (field: CpmmHandoffMarketField, value: unknown, readId: string): Doc => ({
  value,
  unit: spec(field).unit,
  window: spec(field).window,
  label: "OBSERVED",
  source: { kind: "PROVIDER_READ", readId },
});
const derived = (
  field: CpmmHandoffMarketField,
  value: unknown,
  readId: string,
  derivedFrom: string[],
): Doc => ({ ...observed(field, value, readId), label: "DERIVED", derivedFrom });

/**
 * HM1: `SQ`'s market with every provider field from one read of `sqPair()` (recomputed values),
 * and the disposal still synthetic (no provider supplies it).
 */
export function sqProviderMarket(pair: Doc = sqPair(), readId = "dexscreener-1"): Doc {
  const body = JSON.stringify({ schemaVersion: "1.0.0", pairs: [pair] });
  // A body may lack a field (HM5, HM6): the value is then a claim the parser cannot back.
  const liq = pair.liquidity?.usd;
  const mcap = pair.marketCap;
  const buys = pair.txns?.m5?.buys;
  const sells = pair.txns?.m5?.sells;
  return {
    values: {
      liquidityUsd: observed("liquidityUsd", liq, readId),
      marketCapUsd: observed("marketCapUsd", mcap, readId),
      lmcRatio: derived("lmcRatio", liq / mcap, readId, ["liquidityUsd", "marketCapUsd"]),
      assetAgeSeconds: derived(
        "assetAgeSeconds",
        Math.floor((SQ.D - pair.pairCreatedAt) / 1000),
        readId,
        ["pairCreatedAtMs", "decisionTimeMs"],
      ),
      volume5mUsd: observed("volume5mUsd", pair.volume?.m5, readId),
      buys5m: observed("buys5m", buys, readId),
      sells5m: observed("sells5m", sells, readId),
      buyToSellRatio: derived("buyToSellRatio", sells > 0 ? buys / sells : buys, readId, [
        "buys5m",
        "sells5m",
      ]),
      symbol: observed("symbol", pair.baseToken.symbol, readId),
      momentum5mBps: observed(
        "momentum5mBps",
        pair.priceChange?.m5 === undefined ? undefined : Math.round(pair.priceChange.m5 * 100),
        readId,
      ),
      priceChange1hPct: observed("priceChange1hPct", pair.priceChange?.h1, readId),
      maxSingleDisposalUsd: synthetic("maxSingleDisposalUsd", 500),
      spotPriceSol: observed("spotPriceSol", Number(pair.priceNative), readId),
      spotPriceUsd: observed("spotPriceUsd", Number(pair.priceUsd), readId),
    },
    providerReads: [providerRead(readId, body)],
    accountReads: [],
  };
}

/** HL1: `SQ`'s LP facts (`9,500` bps holder burn). */
export function sqLpFacts(): Doc {
  return {
    poolLpSupply: "1000000100",
    lpMintSupply: "50000000",
    initialUnmintedLp: "100",
    issued: "1000000000",
    burned: "950000000",
    lpMintDecimals: 9,
    lpMintAuthority: "SqLpAuth11111111111111111111111111111111111",
    lpMintFreezeAuthority: null,
  };
}

const component = () => ({ status: "REPRODUCED", basis: "FULL", findings: [], limitedFields: [] });
const scopedPart = (status: string, okKey: string) => ({
  status,
  code: null,
  basis: "FULL",
  [okKey]: true,
});

/**
 * §3.3 P1 for `SQ`: what `verifyCpmmSecurityEvidenceForBinding` returns for its security bundle,
 * the parts S6 reads (manifest, integrity, recomputation and scoped result).
 */
export function sqLpBinding(): Doc {
  return {
    manifestSha256: SQ.SECURITY_MANIFEST_SHA256,
    verification: {
      integrity: { status: "VERIFIED", problems: [] },
      recomputation: {
        status: "REPRODUCED",
        findings: [],
        components: {
          LP_BATCH: component(),
          MINT_ACCOUNT: component(),
          RUGCHECK: component(),
          BUNDLER: component(),
        },
        recomputed: {
          status: "SQ_SYNTHETIC",
          target: { poolAddress: SQ.P, candidateMint: SQ.M },
          decisionTimeMs: SQ.D,
          minimumContextSlot: SQ.CUTOFF_SLOT,
          lp: {
            status: "QUALIFIED",
            code: null,
            satisfied: true,
            bindingCodes: [],
            facts: sqLpFacts(),
            provenance: {
              contextSlot: SQ.LP_CONTEXT_SLOT,
              requestId: 1,
              dispatchedAtMs: SQ.D - 3_000,
              completedAtMs: SQ.D - 2_900,
              retrievalAgeMs: 2_900,
              httpStatus: 200,
            },
          },
        },
      },
      scoped: {
        status: "ESTABLISHED",
        reasons: [],
        scope: "SQ_SYNTHETIC_SCOPE",
        lp: scopedPart("QUALIFIED", "satisfied"),
        mintAuthority: scopedPart("DISABLED", "passed"),
        freezeAuthority: scopedPart("DISABLED", "passed"),
        tokenProgram: scopedPart("SPL_TOKEN", "passed"),
        slots: {
          lpContextSlot: SQ.LP_CONTEXT_SLOT,
          mintContextSlot: SQ.MINT_CONTEXT_SLOT,
          slotCoherence: "NOT_CLAIMED",
        },
        lpAndAuthoritiesSatisfied: true,
        rugCheckRequirement: "REQUIRED",
        bundlerRequirement: "REQUIRED",
        securityRequirementsComplete: true,
        outstanding: [],
        rugCheck: scopedPart("AVAILABLE", "available"),
        bundler: scopedPart("AVAILABLE", "available"),
        requirementCodes: [],
      },
      sealedClaims: null,
      manifestSha256: SQ.SECURITY_MANIFEST_SHA256,
    },
  };
}

/** The Q projection of `SQ` (version 4, QUALIFIED; LP `9,500` bps, authorities disabled). */
function sqProjection(manifestSha256: string): Doc {
  return {
    version: 1,
    result: {
      manifestVersion: 4,
      status: "VERIFIED",
      codes: [],
      manifestSha256,
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
      paperOnlyFlowEligible: true,
      paperFlowEligibleAsOfDecision: true,
      refusals: [],
      target: { poolAddress: SQ.P, candidateMint: SQ.M },
      decisionTimeMs: SQ.D,
      enumeration: {
        decidedAtMs: SQ.D - 1_000,
        cutoff: { slot: SQ.CUTOFF_SLOT, retrievedAtMs: SQ.CUTOFF_RETRIEVED_AT_MS },
      },
    },
    security: {
      role: "PRESENT",
      absenceReason: null,
      check: "VERIFIED",
      recordedManifestSha256: SQ.SECURITY_MANIFEST_SHA256,
      readManifestSha256: SQ.SECURITY_MANIFEST_SHA256,
      integrity: "VERIFIED",
      plan: {
        target: { poolAddress: SQ.P, candidateMint: SQ.M },
        decisionTimeMs: SQ.D,
        minimumContextSlot: SQ.CUTOFF_SLOT,
      },
      contextAvailable: true,
      scoped: {
        status: "ESTABLISHED",
        reasons: [],
        lpAndAuthoritiesSatisfied: true,
        parts: {
          LP: { status: "QUALIFIED", code: null, ok: true, basis: "FULL" },
          MINT_AUTHORITY: part("DISABLED"),
          FREEZE_AUTHORITY: part("DISABLED"),
          TOKEN_PROGRAM: part("SPL_TOKEN"),
          RUGCHECK: part("AVAILABLE"),
          BUNDLER: part("AVAILABLE"),
        },
        contextSlots: { lp: SQ.LP_CONTEXT_SLOT, mint: SQ.MINT_CONTEXT_SLOT },
        securityRequirementsComplete: true,
        requirementCodes: [],
      },
      providerValues: {
        rugScore: 120,
        hasDangerRisk: false,
        top10HolderPct: 0.22,
        holdersCount: 480,
        bundlerPct: 0.04,
      },
      components: null,
      ownedTimingUndetermined: false,
    },
  };
}

/** A mutable handoff input whose `verification` is a plain document. */
export interface SqDraft {
  evidenceOrigin: CpmmPaperEvidenceHandoffInput["evidenceOrigin"];
  resultManifestText: string | null;
  verification: Doc | null;
  lpBinding: Doc | null;
  market: Doc | null;
  rugCheckReport: Doc | null;
  conversion: {
    executionContext: string;
    conversionTimeMs: number | null;
    candidate: { poolId: string; mintAddress: string } | null;
  };
}

/** §5 `SQ`: a credentialed, `QUALIFIED` V4 verification, as synthetic evidence. */
export function sq(): SqDraft {
  const text = JSON.stringify(sqManifestDocument());
  const manifestSha256 = sha256(text);
  return {
    evidenceOrigin: "SYNTHETIC",
    resultManifestText: text,
    verification: {
      status: "VERIFIED",
      codes: [],
      manifestSha256,
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
      recomputed: {
        kind: "CPMM_ACTIVE_WINDOW_VERIFIED_AFTER_CAPTURE",
        version: 1,
        roles: [],
        linkage: { linkedHistoryRoles: [], observation: null },
        decisionTimeMs: SQ.D,
        notEvaluated: null,
        reconciliation: null,
        paperFlow: sqPaperFlow(),
        decisionStateChecks: null,
        refusals: [],
        paperFlowEligibleAsOfDecision: true,
        counts: { buys: 3, sells: 1, flowRatio: 3, unit: "SWAP_EVENTS" },
      },
      security: { status: "VERIFIED", findings: [], stage4b: null, ledgerAgreement: null },
      qualification: {
        kind: "CPMM_COMBINED_PAPER_QUALIFICATION",
        version: 1,
        status: "QUALIFIED",
        primaryClass: null,
        reasons: [],
        projection: sqProjection(manifestSha256),
        gate11Inputs: sqGate11Inputs(),
        provenance: {
          eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
          answerAtDecisionTime: "NOT_AVAILABLE",
          decisionTimeProvenanceEstablishedAfterSealing: false,
        },
        flags: { ...CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS },
      },
    },
    lpBinding: sqLpBinding(),
    market: sqMarket(),
    rugCheckReport: sqRugCheckReport(),
    conversion: {
      executionContext: "PAPER_SIMULATION",
      conversionTimeMs: SQ.D,
      candidate: { poolId: SQ.P, mintAddress: SQ.M },
    },
  };
}

/**
 * Re-seals a draft's manifest after `edit`: the text, the verifier's digest and the projection's
 * digest move together, as one verifier read of the edited manifest would give.
 */
export function withManifest(draft: SqDraft, edit: (manifest: Doc) => void): SqDraft {
  const manifest = JSON.parse(draft.resultManifestText!) as Doc;
  edit(manifest);
  const text = JSON.stringify(manifest);
  draft.resultManifestText = text;
  if (draft.verification !== null) {
    draft.verification.manifestSha256 = sha256(text);
    const projection = draft.verification.qualification?.projection;
    if (projection) projection.result.manifestSha256 = sha256(text);
  }
  return draft;
}

/**
 * AW05's credential-free shape (the tracked S0 golden: version 4, `ANALYSIS_UNAVAILABLE`,
 * `[ANALYSIS_CREDENTIALS_NOT_SUPPLIED]`, `DECIDED_REFUSED`), rebuilt on `SQ`'s identities: no
 * recomputation, Q `NOT_EVALUABLE` (`VERIFICATION`, `[ANALYSIS_UNAVAILABLE]`), `gate11Inputs` null,
 * the security role verified. The values are synthetic; only the shape follows AW05.
 */
export function aw05CredentialFree(): SqDraft {
  const draft = withManifest(sq(), (m) => {
    m.outcome = "DECIDED_REFUSED";
    m.paperOnlyFlowEligible = false;
    m.counts = null;
  });
  const v = draft.verification!;
  v.status = "ANALYSIS_UNAVAILABLE";
  v.codes = ["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"];
  v.outcome = "DECIDED_REFUSED";
  v.recomputed = null;
  const q = v.qualification;
  q.status = "NOT_EVALUABLE";
  q.primaryClass = "VERIFICATION";
  q.reasons = ["ANALYSIS_UNAVAILABLE"];
  q.gate11Inputs = null;
  const r = q.projection.result;
  r.status = "ANALYSIS_UNAVAILABLE";
  r.codes = ["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"];
  r.outcome = "DECIDED_REFUSED";
  r.paperOnlyFlowEligible = false;
  r.paperFlowEligibleAsOfDecision = null;
  r.refusals = null;
  r.target = null;
  r.decisionTimeMs = null;
  r.enumeration = null;
  q.projection.security.providerValues = null;
  return draft;
}

/**
 * A version 1 or 2 result (HP1, HP2): no security role in the manifest, and the verifier returns
 * `security` and `qualification` null for these versions.
 */
export function legacyVersion(version: 1 | 2): SqDraft {
  const draft = withManifest(sq(), (m) => {
    m.version = version;
    delete m.security;
    if (version === 1) delete m.windowSemantics;
  });
  const v = draft.verification!;
  v.status = "ANALYSIS_UNAVAILABLE";
  v.codes = ["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"];
  v.recomputed = null;
  v.security = null;
  v.qualification = null;
  draft.lpBinding = null;
  return draft;
}

/** The draft as the core's input type (the verification is a plain document). */
export const asInput = (draft: SqDraft): CpmmPaperEvidenceHandoffInput => ({
  ...draft,
  verification: draft.verification as unknown as CpmmActiveWindowResultSecurityVerification | null,
  lpBinding: draft.lpBinding as unknown as CpmmHandoffLpBinding | null,
  market: draft.market as unknown as CpmmHandoffMarketEvidence | null,
});
