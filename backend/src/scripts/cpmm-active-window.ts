/**
 * Step 7: the thin CPMM active-window composition CLI (contract
 * docs/research-planning/cpmm-active-window-cli-step7-contract.md). It parses arguments, prints a
 * plan and its digest, calls accepted functions, maps their frozen results to report lines and an
 * exit code, and settles the process. It never acquires, observes, enumerates, decides, seals,
 * verifies, evaluates or computes an outcome itself: `runCpmmActiveWindowComposition` and
 * `verifyCpmmActiveWindowResultWithSecurity` do (the latter returns exactly the synchronous
 * `verifyCpmmActiveWindowResult` result for versions 1 and 2; Stage 4c adds the V3 security role).
 *
 * Help, the dry run and both verify modes never write. Configuration is read only for --live and
 * for --verify with --analysis-credentials; verify never loads `fetch` or `ws` and never makes a
 * request. --live is not operator approval; this file adds no live command to any runbook.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CPMM_WINDOW_SCOPED_FAILURES } from "../candidate-scanner/CpmmWindowPlacement.js";
import type { CpmmWsClientConstructor } from "../candidate-scanner/CpmmPoolWebSocketTransport.js";
import type { PaperRequestSessionTimers } from "../candidate-scanner/PaperRequestSession.js";
import { findWorkspaceRoot } from "../paper/CanonicalPaths.js";
import { CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS } from "./cpmm-history-evidence.js";
import {
  CPMM_EVIDENCE_ROOT_SEGMENTS,
  CPMM_HISTORY_LINKED_EVIDENCE_SCHEMA_VERSION,
  CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION,
} from "./cpmm-pool-observation-evidence.js";
import {
  CPMM_ACQUISITION_ROOT_SEGMENTS,
  CPMM_RUN_COMPOSITION_LIMITS,
} from "./cpmm-pool-observation-run.js";
import {
  CPMM_EXTENDED_OBSERVATION_PROFILE_LABEL,
  CPMM_OBSERVATION_COMPONENT_VERSIONS,
  CPMM_OBSERVATION_CONFIG_ERRORS,
  CPMM_OBSERVATION_DEPENDENCY_ERRORS,
  CPMM_OBSERVATION_RUN_CONSTANTS,
  CPMM_OBSERVATION_SHUTDOWN_GRACE_MS,
  CPMM_OBSERVATION_SIGNALS,
  isCpmmObservationMainModule,
  isSolanaAddress,
  settleCpmmObservationProcess,
  type CpmmObservationSignal,
  type CpmmObservationSignalSource,
} from "./cpmm-pool-observation.js";
import {
  CPMM_ACTIVE_WINDOW_CONSTANTS,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
  CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS,
  checkCpmmActiveWindowProfile,
  runCpmmActiveWindowComposition,
  type CpmmActiveWindowCompositionResult,
} from "./cpmm-active-window-composition.js";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS,
  verifyCpmmActiveWindowResultWithSecurity,
  type CpmmActiveWindowResultSecurityVerification,
  type CpmmActiveWindowResultVerification,
} from "./cpmm-active-window-result-evidence.js";
import { CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS } from "./cpmm-security-evidence.js";

// ---------------------------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------------------------

export const CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES = Object.freeze({
  OK: 0,
  INVALID: 1,
  EVIDENCE_LIMITED: 2,
  PARTIAL_OR_RUN_FAILED: 3,
  EVIDENCE_NOT_VERIFIED: 4,
  SEAL_FAILED: 5,
  CANCELLED: 6,
  CLEANUP_FAILED: 7,
});

export const CPMM_ACTIVE_WINDOW_PROFILE_STATUS = "PROPOSED_NOT_APPROVED_FOR_LIVE_USE" as const;
export const CPMM_ACTIVE_WINDOW_LIVE_STATUS =
  "NOT_APPROVED: the composition is accepted offline only; no operator-limit review or live approval exists" as const;
export const CPMM_ACTIVE_WINDOW_LIVE_FLAG_MEANING =
  "--live only selects the acquiring mode; it is not, and does not record, operator approval" as const;
export const CPMM_ACTIVE_WINDOW_DECISION_TIME_LINE =
  "No answer was available at decision time; this was computed after sealing, as of D." as const;

/** The history bundles' component versions: the commit that last changed each source file. */
export const CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS: Readonly<Record<string, string>> =
  Object.freeze({
    historyCollector: "cfa8683",
    requestSession: "d327301",
    acquisitionEvidence: "e3d875d",
    sanitizer: "378c893",
    historyEvidence: "8e6d940",
  });
export const CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_SOURCES: Readonly<Record<string, string>> =
  Object.freeze({
    historyCollector: "backend/src/candidate-scanner/CpmmWitnessedHistory.ts",
    requestSession: "backend/src/candidate-scanner/PaperRequestSession.ts",
    acquisitionEvidence: "backend/src/scripts/cpmm-pool-acquisition-evidence.ts",
    sanitizer: "backend/src/scripts/evidence-credential-sanitizer.ts",
    historyEvidence: "backend/src/scripts/cpmm-history-evidence.ts",
  });
/** Plan only (K4): the composition and evidence modules, pinned to their last-change commits. */
export const CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_VERSIONS: Readonly<Record<string, string>> =
  Object.freeze({
    runCore: "a214443",
    composition: "0052d3f",
    observationEvidence: "ab68600",
    resultEvidence: "9ab29eb",
    reconciliation: "7ab75c3",
    windowPlacement: "7ab75c3",
    paperFlowPolicy: "3570706",
    historyScheduler: "a214443",
    retrievalEvidence: "0052d3f",
    historyVerification: "3f7a5fa",
  });
export const CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_SOURCES: Readonly<Record<string, string>> =
  Object.freeze({
    runCore: "backend/src/scripts/cpmm-pool-observation-run.ts",
    composition: "backend/src/scripts/cpmm-active-window-composition.ts",
    observationEvidence: "backend/src/scripts/cpmm-pool-observation-evidence.ts",
    resultEvidence: "backend/src/scripts/cpmm-active-window-result-evidence.ts",
    reconciliation: "backend/src/scripts/cpmm-window-reconciliation.ts",
    windowPlacement: "backend/src/candidate-scanner/CpmmWindowPlacement.ts",
    paperFlowPolicy: "backend/src/scripts/cpmm-paper-flow-policy.ts",
    historyScheduler: "backend/src/candidate-scanner/CpmmHistoryRetrievalScheduler.ts",
    retrievalEvidence: "backend/src/scripts/cpmm-history-retrieval-evidence.ts",
    historyVerification: "backend/src/scripts/cpmm-history-retrieval-verification.ts",
  });

/**
 * Stage 4c (V3 only): the Stage 4b bundle's component versions, pinned to their last-change
 * commits; listed in the plan only for --profile v3.
 */
export const CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS: Readonly<Record<string, string>> =
  Object.freeze({
    lpEvidence: "ea19833",
    securityContext: "62c0702",
    acceptedSecurityContext: "1befecc",
    mintParser: "26f0ddd",
    poolStateAdapter: "52809e6",
    requestSession: "d327301",
    sanitizer: "378c893",
    securityEvidence: "378c893",
  });
export const CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_SOURCES: Readonly<Record<string, string>> =
  Object.freeze({
    lpEvidence: "backend/src/candidate-scanner/RaydiumCpmmLpEvidence.ts",
    securityContext: "backend/src/candidate-scanner/CpmmPaperSecurityContext.ts",
    acceptedSecurityContext: "backend/src/candidate-scanner/PaperCandidateSecurityContext.ts",
    mintParser: "backend/src/providers/solana-rpc/SolanaRpcMintAccountParser.ts",
    poolStateAdapter: "backend/src/candidate-scanner/RaydiumCpmmPoolStateAdapter.ts",
    requestSession: "backend/src/candidate-scanner/PaperRequestSession.ts",
    sanitizer: "backend/src/scripts/evidence-credential-sanitizer.ts",
    securityEvidence: "backend/src/scripts/cpmm-security-evidence.ts",
  });

export const CPMM_ACTIVE_WINDOW_CLI_USAGE = [
  "Usage: cpmm-active-window --help [--profile v1|v2|v3|v4]",
  "     | cpmm-active-window --pool <address> --mint <address> --run-id <id> [--profile v1|v2|v3|v4] [--live]",
  "     | cpmm-active-window --verify <result-dir> [--acquisition-dir <dir>] [--bootstrap-dir <dir>]",
  "                          [--enumeration-dir <dir>] [--observation-dir <dir>] [--security-dir <dir>]",
  "                          [--analysis-credentials]",
  "  --help               Print this usage and the plan with placeholders (nothing loaded or written).",
  "  --pool <address>     The exact Raydium CPMM pool account (no discovery or selection).",
  "  --mint <address>     The exact candidate mint of that pool.",
  "  --run-id <id>        New run id for all five bundles (letters, digits, '_', '-'; up to 52).",
  "                       Without --live: dry run (plan and complete limits only; nothing written).",
  "  --profile v1|v2|v3   Default v1 (unqueued); v2 opts into the bounded queue; v3 is v2 plus the",
  "                       LP batch and mint account (two attempts) and a sealed security bundle.",
  "                       v4 is v3 plus one RugCheck report and one Solana Tracker bundlers request",
  "                       (34 attempts), the T3 requirement policy and the provider-response detection",
  "                       policy (security evidence schema 3).",
  "                       Linked observation schema / decision state: v1 4/1, v2 5/2, v3 5/2, v4 5/2.",
  "  --live               One composition under the proposed profile. Requires explicit",
  "                       SOLANA_RPC_URL (https) and SOLANA_WS_URL (wss); v4 also needs",
  "                       SOLANA_TRACKER_API_KEY (never printed). Not operator approval.",
  "  --verify <dir>       Verify a sealed result bundle read-only against the source directories",
  "                       given (each present role needs its directory; nothing written).",
  "                       A v3 or v4 result's security role needs --security-dir.",
  "  --analysis-credentials  With --verify only: read SOLANA_RPC_URL from the configuration so the",
  "                       transaction analysis can be reproduced. No request is made.",
  "Exit codes: 0 verified decided result (eligible or policy-refused) or informational,",
  "            1 invalid input or error, 2 evidence limited, 3 partial run or operational failure,",
  "            4 evidence not verified, 5 sealing failed, 6 cancelled,",
  "            7 a signal listener could not be removed (otherwise 0 or 2).",
  "Eligibility is never encoded in the exit code: read the report.",
].join("\n");

export interface CpmmActiveWindowCliDeps {
  /** Configuration source for --live and credentialed --verify (default: process.env). */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Existing configuration loader (default: loadDaemonEnvironment). */
  readonly loadEnvironment?: (() => void | Promise<void>) | undefined;
  /** Default: the global fetch, read only in --live after every check. */
  readonly fetchFn?: typeof fetch | undefined;
  /** Default: imports the installed `ws` client, only in --live after every check. */
  readonly loadWebSocketConstructor?: (() => Promise<CpmmWsClientConstructor>) | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timers?: PaperRequestSessionTimers | undefined;
  /** Default: the process. Listeners exist only around the live composition call. */
  readonly signals?: CpmmObservationSignalSource | undefined;
  readonly projectRoot?: string | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

export interface CpmmActiveWindowCliResult {
  readonly mode: "HELP" | "DRY_RUN" | "LIVE" | "VERIFY";
  readonly exitCode: number;
  readonly planDigestSha256?: string;
  /** The JSON report line's object (live and verify). */
  readonly report?: Readonly<Record<string, unknown>>;
}

// ---------------------------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------------------------

type Profile = "v1" | "v2" | "v3" | "v4";
const PROFILES = {
  v1: {
    label: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_LABEL,
    limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
    observationSchema: CPMM_HISTORY_LINKED_EVIDENCE_SCHEMA_VERSION,
    decisionState: 1,
  },
  v2: {
    label: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL,
    limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2,
    observationSchema: CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION,
    decisionState: 2,
  },
  v3: {
    label: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
    limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
    observationSchema: CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION,
    decisionState: 2,
  },
  v4: {
    label: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
    limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
    observationSchema: CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION,
    decisionState: 2,
  },
} as const;
/** Profiles with security retrieval (V3 and V4); V4 adds the provider lanes (T3 §4). */
const withSecurity = (p: Profile | undefined) => p === "v3" || p === "v4";

/** T3 §4.3: the configuration name the V4 entry point reads the Solana Tracker key from. */
export const CPMM_ACTIVE_WINDOW_PROVIDER_KEY_ERRORS = Object.freeze({
  missing: "[MISSING_CONFIGURATION] SOLANA_TRACKER_API_KEY is required for --profile v4 --live",
});

export function buildCpmmActiveWindowPlan(input: {
  readonly mode: "HELP" | "DRY_RUN" | "LIVE";
  readonly runId: string;
  readonly target: { readonly poolAddress: string; readonly candidateMint: string };
  readonly outputs: Readonly<Record<string, string>>;
  readonly profile?: Profile;
}) {
  const selected = PROFILES[input.profile ?? "v1"];
  const v3 = withSecurity(input.profile);
  const v4 = input.profile === "v4";
  const L = selected.limits;
  const C = CPMM_ACTIVE_WINDOW_CONSTANTS;
  const H = CPMM_RUN_COMPOSITION_LIMITS;
  const ownerCeilingMs =
    L.owner.observationMs +
    L.owner.unsubscribeAckTimeoutMs +
    Math.max(L.owner.drainMs, L.owner.cleanupTimeoutMs);
  const requiredMs = L.acquisition.durationMs + H.beforeObservationMs + ownerCeilingMs;
  return {
    kind: "CPMM_ACTIVE_WINDOW_CLI_PLAN",
    version: 1,
    executionContext: "PAPER_RESEARCH_OBSERVATION_ONLY",
    mode: input.mode,
    liveExecution: CPMM_ACTIVE_WINDOW_LIVE_STATUS,
    liveFlag: CPMM_ACTIVE_WINDOW_LIVE_FLAG_MEANING,
    profile: {
      label: selected.label,
      status: CPMM_ACTIVE_WINDOW_PROFILE_STATUS,
      limits: L,
      runConstants: CPMM_OBSERVATION_RUN_CONSTANTS,
      compositionConstants: C,
      runCompositionLimits: H,
      derivedFrom: CPMM_EXTENDED_OBSERVATION_PROFILE_LABEL,
      changes: [
        "session.lifetimeMs 350000 -> 365000 (the bootstrap hook bound)",
        "adapter.maxTrackedSignatures 256 -> 22 (30 - (2 + 1 + 5))",
        ...(input.profile === "v2" || v3
          ? [
              "bounded FIFO: 8 queued, 20000 ms maximum wait, 128 transitions, 16 retained unprocessed",
            ]
          : []),
        ...(v3
          ? [
              "session.maxHttpAttempts and SOLANA_RPC.maxAttempts 30 -> 32 (two security attempts)",
              `security: LP batch then mint account after the enumeration, cancelled at D; settle wait ${CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS.settleMs} ms; sealed and verified as of D`,
            ]
          : []),
        ...(v4
          ? [
              "session.maxHttpAttempts 32 -> 34: RUGCHECK 1 attempt (5000 ms, 4194304 bytes) and SOLANA_TRACKER 1 attempt (5000 ms, 1048576 bytes); DEXSCREENER 0",
              "providers: one RugCheck report and one Solana Tracker bundlers request, dispatched with the LP batch and mint account, never retried",
              "requirement policy CPMM_T3_REQUIREMENT_POLICY_V1 and response detection policy CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1 (security evidence schema 3); Gate 11 inputs reported on QUALIFIED only, never applied",
            ]
          : []),
      ],
    },
    evidenceVersions: {
      windowSemantics: CPMM_WINDOW_SCOPED_FAILURES,
      linkedObservationSchema: selected.observationSchema,
      decisionState: selected.decisionState,
    },
    target: { poolAddress: input.target.poolAddress, candidateMint: input.target.candidateMint },
    runId: input.runId,
    outputs: { ...input.outputs, existingOutput: "REFUSED" },
    endpoints: {
      rpc: "SOLANA_RPC_URL: required for --live, explicitly configured, https (configuration; never printed)",
      stream:
        "SOLANA_WS_URL: required for --live, explicitly configured, wss; never derived (configuration; never printed)",
      ...(v4
        ? {
            rugCheck:
              "RugCheck token report for the target mint: the reviewed fixed origin CPMM_RUGCHECK_ORIGIN (not configurable; no credential)",
            solanaTracker:
              "Solana Tracker bundlers for the target mint: the reviewed fixed origin CPMM_SOLANA_TRACKER_ORIGIN (not configurable); SOLANA_TRACKER_API_KEY: required for --live (configuration; never printed or recorded)",
          }
        : {}),
    },
    sessionBudget: {
      description:
        "Everything here runs inside one never-extended session lifetime, on one never-reset attempt ceiling.",
      lifetimeMs: L.session.lifetimeMs,
      lifetimeComposition: {
        acquisitionDurationMs: L.acquisition.durationMs,
        bootstrapHookMs: H.beforeObservationMs,
        ownerCeilingMs,
        requiredMs,
        marginMs: L.session.lifetimeMs - requiredMs,
        settleAfterOwnerMs: `${H.settleAfterOwnerMs}, bounded by the remaining lifetime`,
      },
      attempts: {
        ceiling: L.session.maxHttpAttempts,
        acquisition: 2,
        bootstrap: 1,
        enumerationMax: 5,
        ...(v3 ? { security: CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS.reservedAttempts } : {}),
        transactionsMax: L.adapter.maxTrackedSignatures,
        sharedBudgetReset: false,
        retries: 0,
        lane: "SOLANA_RPC",
        otherLaneAttempts: v4
          ? L.session.lanes.RUGCHECK.maxAttempts + L.session.lanes.SOLANA_TRACKER.maxAttempts
          : 0,
        ...(v4
          ? {
              lanes: {
                SOLANA_RPC: { ...L.session.lanes.SOLANA_RPC },
                RUGCHECK: { ...L.session.lanes.RUGCHECK },
                SOLANA_TRACKER: { ...L.session.lanes.SOLANA_TRACKER },
                DEXSCREENER: { ...L.session.lanes.DEXSCREENER },
              },
            }
          : {}),
        pacingMs: L.session.lanes.SOLANA_RPC.pacingMs,
        perRequestTimeoutMs: L.session.requestTimeoutMs,
      },
      connection: { connections: 1, subscriptions: 1, reconnects: 0, fallback: "NONE" },
    },
    timeline: {
      observationMs: L.owner.observationMs,
      warmUpAfterAcknowledgementMs: C.windowMs + C.warmUpMarginMs,
      enumerationMs: C.enumerationMs,
      maxDecisionAgeMs: C.maxDecisionAgeMs,
      decisionPollMs: C.decisionPollMs,
      postDecisionMarginMs: C.postDecisionMarginMs,
    },
    localOverhead: {
      description:
        "Local file writes and offline re-derivation only, separate from the session budget. The acquisition is sealed and verified inside the session lifetime; the history, observation and result bundles are sealed and every verification runs after the session has stopped. There is no hard wall-clock bound: data limits bound size, not time.",
      network: "NONE",
      acquisitionEvidence: "SEALED_AND_VERIFIED_INSIDE_THE_SESSION_LIFETIME",
      historyObservationAndResultEvidence: "SEALED_AND_VERIFIED_AFTER_THE_SESSION_STOPPED",
      postRunHistorySettleMs: C.postRunSettleMs,
      hardWallClockBound: false,
    },
    shutdownFallback: {
      graceMs: CPMM_OBSERVATION_SHUTDOWN_GRACE_MS,
      description:
        "Separate from the session and from local overhead: once the result is known the exit code is set and the process drains; only a process still alive this long afterwards is forced to exit with the same code. It bounds neither sealing nor verification.",
    },
    componentVersions: {
      observation: CPMM_OBSERVATION_COMPONENT_VERSIONS,
      history: CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS,
      historySources: CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_SOURCES,
      composition: CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_VERSIONS,
      compositionSources: CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_SOURCES,
      ...(v3
        ? {
            security: CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS,
            securitySources: CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_SOURCES,
          }
        : {}),
    },
    eligibility: {
      basis: "VERIFIED_AFTER_CAPTURE_AS_OF_D",
      answerAtDecisionTime: "NOT_AVAILABLE",
      exitCode: "NEVER_ENCODES_ELIGIBILITY",
    },
    boundaries: [
      "No discovery, target selection, retry, reconnect, rerun, backfill or automatic follow-up",
      "No purchase, order, position, strategy, admission, daemon or paper trading",
      "Help, dry run and verify never write; live writes only through the accepted composition",
    ],
    flags: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  };
}

// ---------------------------------------------------------------------------------------------
// Refusals and arguments
// ---------------------------------------------------------------------------------------------

/** Refusals this entry point creates, with fixed text; nothing else is ever printed as text. */
const trustedRefusals = new WeakSet<Error>();
function refusal(message: string): Error {
  const err = new Error(message);
  trustedRefusals.add(err);
  return Object.freeze(err);
}
const cliError = (message: string) => refusal(`[CLI_INVALID_ARG] ${message}`);
export const printableCpmmActiveWindowError = (err: unknown): string =>
  err instanceof Error && trustedRefusals.has(err) ? err.message : "[UNEXPECTED_ERROR]";

export const CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS = Object.freeze({
  missing: "[MISSING_CONFIGURATION] SOLANA_RPC_URL (https) is required for --analysis-credentials",
  invalid:
    "[INVALID_CONFIGURATION] SOLANA_RPC_URL must use https without a fragment for --analysis-credentials",
});

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,51}$/;
const DIR_FLAGS = [
  "acquisition-dir",
  "bootstrap-dir",
  "enumeration-dir",
  "observation-dir",
  "security-dir",
] as const;

type Parsed =
  | { readonly mode: "HELP"; readonly profile: Profile }
  | {
      readonly mode: "VERIFY";
      readonly resultDir: string;
      readonly dirs: Partial<Record<(typeof DIR_FLAGS)[number], string>>;
      readonly analysisCredentials: boolean;
    }
  | {
      readonly mode: "DRY_RUN" | "LIVE";
      readonly profile: Profile;
      readonly runId: string;
      readonly target: { readonly poolAddress: string; readonly candidateMint: string };
    };

function parseCli(rawArgs: readonly string[]): Parsed {
  let values: Record<string, string | boolean | undefined>;
  let tokens: readonly {
    kind: string;
    name?: string | undefined;
    inlineValue?: boolean | undefined;
  }[] = [];
  try {
    ({ values, tokens = [] } = parseArgs({
      args: [...rawArgs],
      options: {
        help: { type: "boolean" },
        profile: { type: "string" },
        live: { type: "boolean" },
        pool: { type: "string" },
        mint: { type: "string" },
        "run-id": { type: "string" },
        verify: { type: "string" },
        "acquisition-dir": { type: "string" },
        "bootstrap-dir": { type: "string" },
        "enumeration-dir": { type: "string" },
        "observation-dir": { type: "string" },
        "security-dir": { type: "string" },
        "analysis-credentials": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
      tokens: true,
    }));
  } catch {
    // The parser's message can echo an argument; only fixed text is reported.
    throw cliError("unknown, malformed or positional argument");
  }
  const seen = new Set<string>();
  for (const t of tokens) {
    if (t.kind !== "option" || t.name === undefined) continue;
    if (t.inlineValue === true) throw cliError("use '--flag value', not '--flag=value'");
    if (seen.has(t.name)) throw cliError(`--${t.name} may be given only once`);
    seen.add(t.name);
  }
  for (const [k, v] of Object.entries(values)) {
    if (v === "") throw cliError(`--${k} needs a value`);
  }
  const profile = values.profile ?? "v1";
  if (profile !== "v1" && profile !== "v2" && profile !== "v3" && profile !== "v4") {
    throw cliError("--profile must be v1, v2, v3 or v4");
  }
  if (values.help === true) {
    if ([...seen].some((k) => k !== "help" && k !== "profile"))
      throw cliError("--help cannot be combined with other options");
    return { mode: "HELP", profile };
  }
  const verifyFlags = ["verify", "analysis-credentials", ...DIR_FLAGS];
  if (verifyFlags.some((k) => seen.has(k))) {
    if (["live", "pool", "mint", "run-id"].some((k) => seen.has(k))) {
      throw cliError("--verify cannot be combined with --live, --pool, --mint or --run-id");
    }
    if (seen.has("profile")) throw cliError("--profile cannot be combined with --verify");
    const resultDir = values.verify;
    if (typeof resultDir !== "string") {
      throw cliError("source directories and --analysis-credentials need --verify <result-dir>");
    }
    const dirs: Partial<Record<(typeof DIR_FLAGS)[number], string>> = {};
    for (const k of DIR_FLAGS) {
      const v = values[k];
      if (typeof v === "string") dirs[k] = v;
    }
    return {
      mode: "VERIFY",
      resultDir,
      dirs,
      analysisCredentials: values["analysis-credentials"] === true,
    };
  }
  const pool = values.pool;
  const mint = values.mint;
  const runId = values["run-id"];
  if (typeof pool !== "string" || typeof mint !== "string" || typeof runId !== "string") {
    throw cliError("--pool, --mint and --run-id are all required");
  }
  if (!isSolanaAddress(pool)) throw cliError("--pool must be a base58 account address");
  if (!isSolanaAddress(mint)) throw cliError("--mint must be a base58 account address");
  if (pool === mint) throw cliError("--pool and --mint must differ");
  if (!RUN_ID.test(runId)) {
    throw cliError(
      "--run-id must be letters, digits, '_' or '-' (up to 52, not starting with '_' or '-')",
    );
  }
  return {
    mode: values.live === true ? "LIVE" : "DRY_RUN",
    profile,
    runId,
    target: { poolAddress: pool, candidateMint: mint },
  };
}

// ---------------------------------------------------------------------------------------------
// Exit codes (contract §3.2, §3.3 and §6)
// ---------------------------------------------------------------------------------------------

const PRE_DECISION: readonly string[] = [
  "ACQUISITION_NOT_REPRODUCED",
  "BOOTSTRAP_NOT_ANCHORED",
  "OBSERVATION_ENDED_BEFORE_DECISION",
  "ENUMERATION_NOT_USABLE",
  "DECISION_NOT_CAPTURED",
  "CANCELLED_BEFORE_DECISION",
];
const DECIDED: readonly string[] = ["DECIDED_PAPER_FLOW_ELIGIBLE", "DECIDED_REFUSED"];
const SEALED_OUTCOMES: ReadonlySet<unknown> = new Set([
  ...PRE_DECISION,
  ...DECIDED,
  "EVIDENCE_NOT_SEALED",
  "EVIDENCE_NOT_VERIFIED",
]);
const LIVE_OUTCOMES: ReadonlySet<unknown> = new Set([...SEALED_OUTCOMES, "SETUP_REFUSED"]);
const UNKNOWN_OUTCOME = "UNKNOWN" as const;
const NOT_VERIFIED = "NOT_VERIFIED" as const;

function projectOutcome(raw: unknown, allowed: ReadonlySet<unknown>): string {
  return typeof raw === "string" && allowed.has(raw) ? raw : UNKNOWN_OUTCOME;
}

/** Verify: about the evidence only, from the verifier's public result. */
export function cpmmActiveWindowVerifyExitCode(v: CpmmActiveWindowResultVerification): number {
  const X = CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES;
  if (v.status === "ANALYSIS_UNAVAILABLE") return X.EVIDENCE_LIMITED;
  if (v.status !== "VERIFIED") return X.EVIDENCE_NOT_VERIFIED;
  const outcome = projectOutcome(v.outcome, SEALED_OUTCOMES);
  if (outcome === "EVIDENCE_NOT_SEALED") return X.SEAL_FAILED;
  if (outcome === "EVIDENCE_NOT_VERIFIED") return X.EVIDENCE_NOT_VERIFIED;
  if (DECIDED.includes(outcome)) return X.OK;
  if (PRE_DECISION.includes(outcome)) return X.PARTIAL_OR_RUN_FAILED;
  return X.EVIDENCE_NOT_VERIFIED;
}

/** Live: from the composition's frozen public result and whether this process saw a signal. */
export function cpmmActiveWindowLiveExitCode(
  r: CpmmActiveWindowCompositionResult,
  signalReceived: boolean,
): number {
  const X = CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES;
  const outcome = projectOutcome(r.outcome, LIVE_OUTCOMES);
  if (outcome === "SETUP_REFUSED") return signalReceived ? X.CANCELLED : X.INVALID;
  const bundle = r.resultBundle;
  if (outcome === "EVIDENCE_NOT_SEALED" || bundle === null || !bundle.seal.ok) {
    return X.SEAL_FAILED;
  }
  if (
    outcome === "EVIDENCE_NOT_VERIFIED" ||
    bundle.verification === null ||
    bundle.verification.status !== "VERIFIED"
  ) {
    return X.EVIDENCE_NOT_VERIFIED;
  }
  if (signalReceived || outcome === "CANCELLED_BEFORE_DECISION") return X.CANCELLED;
  if (PRE_DECISION.includes(outcome)) return X.PARTIAL_OR_RUN_FAILED;
  if (!DECIDED.includes(outcome)) return X.EVIDENCE_NOT_VERIFIED;
  // K3: an operational failure stays nonzero even after D.
  if (r.run === null || r.run.status !== "SUCCEEDED") return X.PARTIAL_OR_RUN_FAILED;
  return X.OK;
}

/** A listener that could not be removed replaces only 0 or 2 (refinement 2). */
export function cpmmActiveWindowCliExitCode(code: number, cleanupFailures: readonly string[]) {
  const X = CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES;
  if (cleanupFailures.length === 0) return code;
  return code === X.OK || code === X.EVIDENCE_LIMITED ? X.CLEANUP_FAILED : code;
}

// ---------------------------------------------------------------------------------------------
// Reports: only fields of accepted public results (refinement 1)
// ---------------------------------------------------------------------------------------------

const NOT_EXPOSED_BY_VERIFIER = "NOT_EXPOSED_BY_VERIFIER" as const;
const NOT_EXPOSED_BY_RESULT = "NOT_EXPOSED_BY_COMPOSITION_RESULT" as const;
const NOT_AVAILABLE = "NOT_AVAILABLE" as const;

function scopedFailureFindings(reconciliation: unknown) {
  const signatures = (reconciliation as { postCutoffFailedTransactions?: readonly string[] } | null)
    ?.postCutoffFailedTransactions;
  return Array.isArray(signatures) && signatures.every((s) => typeof s === "string")
    ? { postCutoffFailedTransactions: [...signatures] }
    : {};
}

export function cpmmActiveWindowVerifyReport(
  v: CpmmActiveWindowResultVerification | CpmmActiveWindowResultSecurityVerification,
) {
  const security = "security" in v ? v.security : null;
  const qualification = "qualification" in v ? v.qualification : null;
  const s = v.recomputed;
  const outcome = projectOutcome(v.outcome, SEALED_OUTCOMES);
  const overallVerified =
    v.status === "VERIFIED" &&
    outcome !== UNKNOWN_OUTCOME &&
    outcome !== "EVIDENCE_NOT_SEALED" &&
    outcome !== "EVIDENCE_NOT_VERIFIED";
  const eligible =
    overallVerified &&
    outcome === "DECIDED_PAPER_FLOW_ELIGIBLE" &&
    s !== null &&
    s.paperFlowEligibleAsOfDecision === true;
  const displayedEligibility = overallVerified ? eligible : NOT_VERIFIED;
  return {
    kind: "CPMM_ACTIVE_WINDOW_CLI_VERIFY_REPORT",
    version: 1,
    verifier: {
      status: v.status,
      codes: [...v.codes],
      manifestSha256: v.manifestSha256,
      outcome,
    },
    runtime: {
      runtimeLifecycle: NOT_EXPOSED_BY_VERIFIER,
      roleAbsenceReasons: NOT_EXPOSED_BY_VERIFIER,
      runExecutionStatus: NOT_EXPOSED_BY_VERIFIER,
    },
    verifiedAfterCapture:
      s === null
        ? NOT_AVAILABLE
        : {
            decisionTimeMs: s.decisionTimeMs,
            notEvaluated: s.notEvaluated,
            roles: s.roles.map((r) => ({
              role: r.role,
              integrity: r.integrity,
              replay: r.replay,
              recordedClass: r.recorded.class,
            })),
            linkedHistoryRoles: [...s.linkage.linkedHistoryRoles],
            decisionStateChecks: s.decisionStateChecks?.status ?? NOT_AVAILABLE,
            refusals: [...s.refusals],
            ...(overallVerified ? scopedFailureFindings(s.reconciliation) : {}),
            paperFlowEligibleAsOfDecision: displayedEligibility,
            counts: eligible ? s.counts : null,
          },
    // Stage 4c: version 3 results only; reported beside the flow, never combined with it.
    ...(security === null
      ? {}
      : {
          security: {
            status: security.status,
            findings: [...security.findings],
            ledgerAgreement: security.ledgerAgreement?.status ?? NOT_AVAILABLE,
            // T3 revision 4: schema 3 bundles only; earlier output is unchanged.
            ...(security.responseDetectionPolicyId === undefined
              ? {}
              : { responseDetectionPolicy: security.responseDetectionPolicyId }),
            scoped:
              (security.stage4b?.scoped as Record<string, unknown> | undefined) ?? NOT_AVAILABLE,
          },
        }),
    // Q: version 3 and 4 results only; computed on verification, never sealed. Version 4 (T3
    // §3.3) adds gate11Inputs, null unless QUALIFIED; version 3 output is unchanged.
    ...(qualification === null
      ? {}
      : {
          qualification: {
            status: qualification.status,
            primaryClass: qualification.primaryClass,
            reasons: [...qualification.reasons],
            ...(qualification.gate11Inputs === undefined
              ? {}
              : {
                  gate11Inputs:
                    qualification.gate11Inputs === null ? null : { ...qualification.gate11Inputs },
                }),
          },
        }),
    eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
    answerAtDecisionTime: "NOT_AVAILABLE",
    flags: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  };
}

export function cpmmActiveWindowLiveReport(
  r: CpmmActiveWindowCompositionResult,
  signalReceived: boolean,
  signalCleanupFailures: readonly string[],
) {
  const run = r.run;
  const v = r.verifiedAfterCapture;
  const bundle = r.resultBundle;
  const outcome = projectOutcome(r.outcome, LIVE_OUTCOMES);
  const overallVerified =
    outcome !== UNKNOWN_OUTCOME &&
    outcome !== "SETUP_REFUSED" &&
    outcome !== "EVIDENCE_NOT_SEALED" &&
    outcome !== "EVIDENCE_NOT_VERIFIED" &&
    bundle !== null &&
    bundle.seal.ok &&
    bundle.verification?.status === "VERIFIED";
  const eligible =
    overallVerified &&
    outcome === "DECIDED_PAPER_FLOW_ELIGIBLE" &&
    run?.status === "SUCCEEDED" &&
    r.paperOnlyFlowEligible === true;
  const displayedEligibility = overallVerified ? eligible : NOT_VERIFIED;
  return {
    kind: "CPMM_ACTIVE_WINDOW_CLI_LIVE_REPORT",
    version: 1,
    outcome,
    firstFailure: r.firstFailure,
    runtime: {
      decisionCaptured: r.decision.captured,
      decisionTimeMs: r.decision.decisionTimeMs,
      readiness: r.decision.state === null ? null : { ...r.decision.state.readiness },
      run:
        run === null
          ? null
          : {
              status: run.status,
              firstFailure: run.firstFailure,
              clockFailure: run.clockFailure,
              finalizationCancelled: run.finalizationCancelled,
              cleanupFailures: [...run.cleanupFailures],
              sessionStopReason: run.session.stopReason,
              httpAttempts: run.session.httpAttempts,
              ownerTerminalCause: run.observation.report?.terminal.cause ?? null,
              webSocketConnections: run.observation.transportFactoryCalls,
            },
      attemptsByPurpose: NOT_EXPOSED_BY_RESULT,
      hookEndReason: NOT_EXPOSED_BY_RESULT,
      captureRefusal: NOT_EXPOSED_BY_RESULT,
      signalReceived,
    },
    sources: r.sources.map((x) => ({ ...x })),
    ...(r.security === undefined ? {} : { security: { ...r.security } }),
    linkedHistoryRoles: [...r.linkedHistoryRoles],
    verifiedAfterCapture:
      v === null
        ? NOT_AVAILABLE
        : {
            decisionTimeMs: v.decisionTimeMs,
            notEvaluated: v.notEvaluated,
            refusals: [...r.refusals],
            ...(overallVerified ? scopedFailureFindings(v.reconciliation) : {}),
            paperOnlyFlowEligible: displayedEligibility,
            counts: eligible ? r.counts : null,
          },
    resultBundle:
      bundle === null
        ? null
        : {
            sealed: bundle.seal.ok,
            sealCode: bundle.seal.ok ? null : bundle.seal.code,
            verification: bundle.verification?.status ?? null,
            verificationCodes: bundle.verification === null ? [] : [...bundle.verification.codes],
          },
    eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
    answerAtDecisionTime: "NOT_AVAILABLE",
    entryPoint: { signalCleanupFailures: [...signalCleanupFailures] },
    flags: r.nonCertifications,
  };
}

// ---------------------------------------------------------------------------------------------
// Lazy loaders: the only places configuration, `fetch` or `ws` are reached
// ---------------------------------------------------------------------------------------------

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const posix = (p: string) => p.split(path.sep).join("/");

async function loadConfiguredEnvironment(): Promise<void> {
  (await import("./paper-trading-daemon.js")).loadDaemonEnvironment();
}

async function loadInstalledWebSocket(): Promise<CpmmWsClientConstructor> {
  const { default: WebSocket } = await import("ws");
  const ctor: CpmmWsClientConstructor = WebSocket;
  return ctor;
}

/** Configuration for --live or --verify --analysis-credentials only; never printed. */
async function readConfiguration(
  deps: CpmmActiveWindowCliDeps,
): Promise<Readonly<Record<string, string | undefined>>> {
  try {
    await (deps.loadEnvironment ?? loadConfiguredEnvironment)();
  } catch {
    throw refusal(CPMM_OBSERVATION_DEPENDENCY_ERRORS.configurationLoad);
  }
  return deps.env ?? process.env;
}

/** The analysis credential for verification: SOLANA_RPC_URL only, https without a fragment. */
async function loadAnalysisCredential(deps: CpmmActiveWindowCliDeps): Promise<string> {
  const env = await readConfiguration(deps);
  const rpcUrl = env.SOLANA_RPC_URL;
  if (typeof rpcUrl !== "string" || rpcUrl === "") {
    throw refusal(CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.missing);
  }
  let parsed: URL;
  try {
    parsed = new URL(rpcUrl);
  } catch {
    throw refusal(CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.invalid);
  }
  if (parsed.protocol !== "https:" || rpcUrl.includes("#")) {
    throw refusal(CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.invalid);
  }
  return rpcUrl;
}

const defaultTimers: PaperRequestSessionTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

// ---------------------------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------------------------

function logVerifiedSection(log: (line: string) => void, p: string, lines: readonly string[]) {
  log(`[${p}] VERIFIED AFTER CAPTURE, AS OF D`);
  log(`[${p}] ${CPMM_ACTIVE_WINDOW_DECISION_TIME_LINE}`);
  for (const l of lines) log(`[${p}] ${l}`);
}

/** Read-only verification: one verifier call; never `fetch`, `ws` or a request. */
async function runVerify(
  parsed: Extract<Parsed, { mode: "VERIFY" }>,
  projectRoot: string,
  deps: CpmmActiveWindowCliDeps,
  log: (line: string) => void,
): Promise<CpmmActiveWindowCliResult> {
  const analysisSecrets = parsed.analysisCredentials ? [await loadAnalysisCredential(deps)] : null;
  const resultDir = path.resolve(projectRoot, parsed.resultDir);
  const sources: Record<string, string> = {};
  for (const [flag, dir] of Object.entries(parsed.dirs)) {
    sources[flag.replace("-dir", "")] = path.resolve(projectRoot, dir);
  }
  const { security: securityDir, ...roleSources } = sources;
  // Always the asynchronous verifier: versions 1 and 2 get exactly the synchronous result.
  const v = await verifyCpmmActiveWindowResultWithSecurity(resultDir, {
    sources: roleSources,
    ...(analysisSecrets === null ? {} : { analysisSecrets }),
    ...(securityDir === undefined ? {} : { securityDir }),
  });
  const report = cpmmActiveWindowVerifyReport(v);
  const exitCode = cpmmActiveWindowVerifyExitCode(v);
  log(
    `[VERIFY] Read-only: ${analysisSecrets === null ? "no configuration or credential loaded" : "SOLANA_RPC_URL read for transaction analysis only (never printed)"}; no request; nothing written.`,
  );
  log(`[VERIFY] Verifier status: ${v.status}; outcome: ${report.verifier.outcome}`);
  log(`[VERIFY] Codes: ${v.codes.length ? v.codes.join(", ") : "none"}`);
  if (v.security !== null) {
    log(
      `[VERIFY] Security role: ${v.security.status}; findings: ${v.security.findings.length ? v.security.findings.join(", ") : "none"}; ledger agreement: ${v.security.ledgerAgreement?.status ?? NOT_AVAILABLE}`,
    );
    if (v.security.responseDetectionPolicyId !== undefined) {
      log(
        `[VERIFY] Provider response detection: ${v.security.responseDetectionPolicyId} (security evidence schema 3; redaction unchanged)`,
      );
    }
  }
  if (v.qualification !== null) {
    log(
      `[VERIFY] Qualification: ${v.qualification.status}; class: ${v.qualification.primaryClass ?? "none"}; reasons: ${v.qualification.reasons.length ? v.qualification.reasons.join(", ") : "none"} (computed on verification; never sealed)`,
    );
    const g = v.qualification.gate11Inputs;
    if (v.qualification.status === "QUALIFIED" && g !== undefined && g !== null) {
      log(
        `[VERIFY] Gate 11 inputs: rugScore ${g.rugScore}; hasDangerRisk ${g.hasDangerRisk}; top10HolderPct ${g.top10HolderPct}; holdersCount ${g.holdersCount}; bundlerPct ${g.bundlerPct} (${g.bundlerProvenance}, ${g.bundlerMetric}); D ${g.decisionTimeMs}; recomputed from sealed evidence; no threshold applied; not admitted`,
      );
    }
  }
  log(
    `[VERIFY] RUNTIME OBSERVATION: ${NOT_EXPOSED_BY_VERIFIER} (lifecycle, absence reasons, run status)`,
  );
  const s = report.verifiedAfterCapture;
  logVerifiedSection(
    log,
    "VERIFY",
    s === NOT_AVAILABLE
      ? ["Verified section: NOT_AVAILABLE (no recomputation)"]
      : [
          `Decision time (D): ${s.decisionTimeMs ?? "none"}; not evaluated: ${s.notEvaluated ?? "no"}`,
          `Paper-only flow eligible: ${typeof s.paperFlowEligibleAsOfDecision === "boolean" ? (s.paperFlowEligibleAsOfDecision ? "yes" : "no") : s.paperFlowEligibleAsOfDecision}; counts: ${s.counts === null ? "none" : JSON.stringify(s.counts)}`,
          `Refusals: ${s.refusals.length ? s.refusals.join(", ") : "none"}`,
        ],
  );
  if (v.status === "ANALYSIS_UNAVAILABLE") {
    log(
      "[VERIFY] Limitation: transaction analysis not reproduced (no --analysis-credentials); sources, links, roles and claims were still checked.",
    );
  }
  log(`[VERIFY] Exit code ${exitCode}. The exit code describes the evidence, never eligibility.`);
  log(JSON.stringify(report));
  return { mode: "VERIFY", exitCode, report };
}

async function runLive(
  parsed: Extract<Parsed, { runId: string }>,
  projectRoot: string,
  planDigestSha256: string,
  deps: CpmmActiveWindowCliDeps,
  log: (line: string) => void,
): Promise<CpmmActiveWindowCliResult> {
  const D = CPMM_OBSERVATION_DEPENDENCY_ERRORS;
  const profile = PROFILES[parsed.profile];
  const securityRetrieval = withSecurity(parsed.profile);
  const providers = parsed.profile === "v4";
  const profileCodes = checkCpmmActiveWindowProfile(profile.limits, securityRetrieval, providers);
  if (profileCodes.length > 0) throw refusal(`[PROFILE_REFUSED] ${profileCodes.join(", ")}`);
  const env = await readConfiguration(deps);
  // T3 §4.3: V4 only; the composition validates the key's form after the origins are checked.
  let solanaTrackerApiKey: string | null = null;
  if (providers) {
    const key = env.SOLANA_TRACKER_API_KEY;
    if (typeof key !== "string" || key === "") {
      throw refusal(CPMM_ACTIVE_WINDOW_PROVIDER_KEY_ERRORS.missing);
    }
    solanaTrackerApiKey = key;
  }
  const { resolveSolanaEndpoints, SOLANA_ENDPOINT_ERRORS } =
    await import("./paper-single-candidate-diagnostic.js");
  const endpoints = resolveSolanaEndpoints(env);
  if (!endpoints.ok) {
    const known: readonly string[] = Object.values(SOLANA_ENDPOINT_ERRORS);
    throw refusal(known.includes(endpoints.error) ? endpoints.error : D.endpointRefused);
  }
  if (endpoints.wsSource !== "SOLANA_WS_URL") {
    throw refusal(CPMM_OBSERVATION_CONFIG_ERRORS.wsExplicit);
  }
  if (new URL(endpoints.rpcUrl).protocol !== "https:") {
    throw refusal(CPMM_OBSERVATION_CONFIG_ERRORS.rpcHttps);
  }
  if (endpoints.rpcUrl.includes("#") || endpoints.wsUrl.includes("#")) {
    throw refusal(CPMM_OBSERVATION_CONFIG_ERRORS.fragment);
  }
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  let webSocketClientConstructor: CpmmWsClientConstructor;
  try {
    webSocketClientConstructor = await (deps.loadWebSocketConstructor ?? loadInstalledWebSocket)();
  } catch {
    throw refusal(D.webSocketClientLoad);
  }
  log(
    `[LIVE] Profile: ${profile.label} (${CPMM_ACTIVE_WINDOW_PROFILE_STATUS}); linked observation schema ${profile.observationSchema}, decision state ${profile.decisionState}`,
  );
  log(`[LIVE] ${CPMM_ACTIVE_WINDOW_LIVE_FLAG_MEANING}`);
  log(`[LIVE] Plan digest (sha256): ${planDigestSha256}`);

  const signals = deps.signals ?? process;
  const controller = new AbortController();
  let listening = true;
  let signalReceived = false;
  const listeners = new Map(
    CPMM_OBSERVATION_SIGNALS.map((s) => [
      s,
      () => {
        if (!listening || controller.signal.aborted) return;
        signalReceived = true;
        log(`[LIVE] ${s} received: cancelling; the composition still seals what it has`);
        controller.abort();
      },
    ]),
  );
  const attempted: CpmmObservationSignal[] = [];
  const signalCleanupFailures: string[] = [];
  let installFailed = false;
  let result: CpmmActiveWindowCompositionResult | null = null;
  try {
    try {
      for (const s of CPMM_OBSERVATION_SIGNALS) {
        attempted.push(s);
        signals.on(s, listeners.get(s)!);
      }
    } catch {
      installFailed = true;
    }
    if (!installFailed) {
      result = await runCpmmActiveWindowComposition({
        projectRoot,
        runId: parsed.runId,
        target: { ...parsed.target },
        endpoints: { rpcUrl: endpoints.rpcUrl, streamUrl: endpoints.wsUrl },
        secrets: [],
        fetchFn,
        webSocketClientConstructor,
        clock: deps.clock ?? (() => Date.now()),
        timers: deps.timers ?? defaultTimers,
        signal: controller.signal,
        componentVersions: { ...CPMM_OBSERVATION_COMPONENT_VERSIONS },
        historyComponentVersions: { ...CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS },
        epoch: CPMM_OBSERVATION_RUN_CONSTANTS.epoch,
        subscribeRequestId: CPMM_OBSERVATION_RUN_CONSTANTS.subscribeRequestId,
        unsubscribeRequestId: CPMM_OBSERVATION_RUN_CONSTANTS.unsubscribeRequestId,
        limits: profile.limits,
        windowSemantics: CPMM_WINDOW_SCOPED_FAILURES,
        ...(securityRetrieval
          ? {
              securityRetrieval: {
                componentVersions: { ...CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS },
              },
            }
          : {}),
        ...(solanaTrackerApiKey === null ? {} : { providerCredentials: { solanaTrackerApiKey } }),
      });
    }
  } finally {
    listening = false;
    for (const s of attempted) {
      try {
        signals.removeListener(s, listeners.get(s)!);
      } catch {
        signalCleanupFailures.push(`SIGNAL_REMOVE_FAILED:${s}`);
      }
    }
  }
  if (installFailed || result === null) {
    throw refusal(
      signalCleanupFailures.length === 0
        ? D.signalInstall
        : `${D.signalInstall}; listener cleanup failed: ${signalCleanupFailures.join(", ")}`,
    );
  }

  const report = cpmmActiveWindowLiveReport(result, signalReceived, signalCleanupFailures);
  const exitCode = cpmmActiveWindowCliExitCode(
    cpmmActiveWindowLiveExitCode(result, signalReceived),
    signalCleanupFailures,
  );
  const rt = report.runtime;
  log("[LIVE] RUNTIME OBSERVATION");
  log(
    `[LIVE] Outcome: ${report.outcome}; first failure: ${result.firstFailure === null ? "none" : `${result.firstFailure.phase}:${result.firstFailure.code}`}`,
  );
  log(
    `[LIVE] Decision captured: ${rt.decisionCaptured ? `yes, D = ${String(rt.decisionTimeMs)}` : "no"}; signal received: ${signalReceived ? "yes" : "no"}`,
  );
  if (rt.run !== null) {
    log(
      `[LIVE] Run: ${rt.run.status}; first failure: ${rt.run.firstFailure === null ? "none" : `${rt.run.firstFailure.stage}:${rt.run.firstFailure.code}`}; session stop: ${rt.run.sessionStopReason ?? "none"}; HTTP attempts: ${rt.run.httpAttempts}; WebSocket connections: ${rt.run.webSocketConnections}`,
    );
  }
  log(`[LIVE] Attempts by purpose, hook end and capture refusal: ${NOT_EXPOSED_BY_RESULT}`);
  log(
    `[LIVE] Sources: ${report.sources.map((x) => `${x.role}=${x.status === "PRESENT" ? "PRESENT" : x.reason}`).join(", ")}; linked: ${report.linkedHistoryRoles.join(", ") || "none"}`,
  );
  if (result.security !== undefined) {
    log(
      `[LIVE] Security: ${result.security.status === "PRESENT" ? `PRESENT ${result.security.relativeDir}` : result.security.reason} (reported beside the flow, never combined with it)`,
    );
  }
  log(
    `[LIVE] Entry-point cleanup failures: ${signalCleanupFailures.length ? signalCleanupFailures.join(", ") : "none"}`,
  );
  const vs = report.verifiedAfterCapture;
  logVerifiedSection(
    log,
    "LIVE",
    vs === NOT_AVAILABLE
      ? ["Verified section: NOT_AVAILABLE"]
      : [
          `Paper-only flow eligible: ${typeof vs.paperOnlyFlowEligible === "boolean" ? (vs.paperOnlyFlowEligible ? "yes" : "no") : vs.paperOnlyFlowEligible}; counts: ${vs.counts === null ? "none" : JSON.stringify(vs.counts)}`,
          `Refusals: ${vs.refusals.length ? vs.refusals.join(", ") : "none"}`,
        ],
  );
  log(
    `[LIVE] Result bundle: ${report.resultBundle === null ? "none" : `${report.resultBundle.sealed ? "SEALED" : `SEAL_FAILED:${String(report.resultBundle.sealCode)}`}; verification ${String(report.resultBundle.verification)}`}`,
  );
  log(
    `[LIVE] Exit code ${exitCode}. Ends here: no follow-up, retry or rerun. The exit code never encodes eligibility.`,
  );
  log(JSON.stringify(report));
  return { mode: "LIVE", exitCode, planDigestSha256, report };
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

export async function runCpmmActiveWindowCli(
  rawArgs: readonly string[],
  deps: CpmmActiveWindowCliDeps = {},
): Promise<CpmmActiveWindowCliResult> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const parsed = parseCli(rawArgs);
  const X = CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES;
  const outputsFor = (runId: string, profile: Profile) => ({
    acquisition: [...CPMM_ACQUISITION_ROOT_SEGMENTS, runId].join("/"),
    bootstrap: [...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, `${runId}-bootstrap`].join("/"),
    enumeration: [...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, `${runId}-enumeration`].join("/"),
    observation: [...CPMM_EVIDENCE_ROOT_SEGMENTS, runId].join("/"),
    result: [...CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS, runId].join("/"),
    ...(withSecurity(profile)
      ? { security: [...CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS, `${runId}-security`].join("/") }
      : {}),
  });

  if (parsed.mode === "HELP") {
    const planJson = JSON.stringify(
      buildCpmmActiveWindowPlan({
        mode: "HELP",
        profile: parsed.profile,
        runId: "<run id>",
        target: { poolAddress: "<pool address>", candidateMint: "<candidate mint>" },
        outputs: outputsFor("<run id>", parsed.profile),
      }),
    );
    log(CPMM_ACTIVE_WINDOW_CLI_USAGE);
    log("[HELP] No configuration loaded, no transport opened, no request sent, nothing written.");
    log(planJson);
    return { mode: "HELP", exitCode: X.OK, planDigestSha256: sha256(planJson) };
  }

  const projectRoot = path.resolve(deps.projectRoot ?? findWorkspaceRoot());
  if (parsed.mode === "VERIFY") return runVerify(parsed, projectRoot, deps, log);

  const outputs = outputsFor(parsed.runId, parsed.profile);
  for (const [role, dir] of Object.entries(outputs)) {
    if (existsSync(path.join(projectRoot, ...dir.split("/")))) {
      throw refusal(`[OUTPUT_EXISTS] ${role} ${posix(dir)} already exists; refusing to overwrite`);
    }
  }
  const planJson = JSON.stringify(
    buildCpmmActiveWindowPlan({
      mode: parsed.mode,
      profile: parsed.profile,
      runId: parsed.runId,
      target: parsed.target,
      outputs,
    }),
  );
  const planDigestSha256 = sha256(planJson);
  if (parsed.mode === "DRY_RUN") {
    log(
      "[DRY_RUN] No configuration loaded, no transport opened, no request sent, nothing written.",
    );
    log(
      `[DRY_RUN] Profile: ${PROFILES[parsed.profile].label} (${CPMM_ACTIVE_WINDOW_PROFILE_STATUS})`,
    );
    log(`[DRY_RUN] Live execution: ${CPMM_ACTIVE_WINDOW_LIVE_STATUS}`);
    log(`[DRY_RUN] Plan digest (sha256): ${planDigestSha256}`);
    log(planJson);
    return { mode: "DRY_RUN", exitCode: X.OK, planDigestSha256 };
  }
  return runLive(parsed, projectRoot, planDigestSha256, deps, log);
}

if (isCpmmObservationMainModule(process.argv[1], import.meta.url)) {
  runCpmmActiveWindowCli(process.argv.slice(2))
    .then((r) => settleCpmmObservationProcess(r.exitCode))
    .catch((err: unknown) => {
      console.error("[CPMM_ACTIVE_WINDOW_ERROR]", printableCpmmActiveWindowError(err));
      settleCpmmObservationProcess(CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES.INVALID);
    });
}
