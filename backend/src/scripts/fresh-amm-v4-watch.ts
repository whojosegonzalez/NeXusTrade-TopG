#!/usr/bin/env node
/**
 * NeXusTrade — bounded AMM v4 creation-watch entry point (collector → validator → sealer).
 *
 * Composes the reviewed components only; it adds no acquisition logic of its own:
 *
 * 1. `BoundedAmmV4CreationWatch`: one WebSocket connection, one logsSubscribe on the pinned fee
 *    destination, no reconnect or retry, at most one qualifying notification, 900 s ceiling and the
 *    reviewed message, keepalive and cleanup limits. The explicit `--policy 4h` selects the
 *    reviewed four-hour policy instead (14,400 s ceiling, 720 pings, 2,048 control frames); the
 *    explicit `--policy 4h-r1` selects the same four-hour limits with at most one reconnect after
 *    the peer closes the acknowledged first connection (fixed 1,000 ms delay, request id 2, one
 *    active subscription, the original deadline). The explicit `--policy 4h-r1-m210` runs the same
 *    one-reconnect watch with the delayed market check, and `--policy 8h-r1-m210` runs that watch
 *    with the eight-hour limits (28,800 s ceiling, 1,440 pings, 4,096 control frames, the same one
 *    reconnect against the original deadline). The sealed evidence records the policy and is
 *    verified under it.
 * 2. `executeWatchCandidateValidation`: only after a captured notification and settled cleanup; at
 *    most one transaction retrieval and one market request (10 s timeouts, 1 MiB responses, the
 *    reviewed pacing), bounded by min(notification receipt + 30 s, watch start + 930 s), or
 *    watch start + 14,430 s under the four-hour policies. Under `4h-r1-m210` the transaction is
 *    read at once and the one market request waits until receipt + 210 s and is admitted only
 *    strictly before the effective deadline minus the 10 s request timeout, within
 *    min(receipt + 225 s, watch start + 14,625 s); `8h-r1-m210` does the same within
 *    min(receipt + 225 s, watch start + 29,025 s).
 * 3. `sealWatchEvidence`: every terminal path is sealed with its original cause; credentials are
 *    passed explicitly for redaction. A write failure is reported and never triggers reacquisition.
 * 4. `verifyWatchEvidence`: integrity, completeness and confirmed selection reported separately.
 *
 * It never collects a signature page, never falls back to other discovery, never launches Stage B
 * and never waits for a start window. Importing this module performs no I/O. Help and the default
 * dry run print the plan without loading configuration, opening transports, sending requests or
 * writing files; `--verify` reads a sealed run offline. Acquisition needs the explicit `--live`
 * flag and remains AWAITING SEPARATE OPERATOR APPROVAL.
 *
 * Exit codes: 0 help, dry run, or a sealed (or verified) run whose selection is confirmed;
 * 1 invalid arguments, configuration or output location (nothing opened or written), or an
 * unexpected error; 3 sealed or verified with integrity but no confirmed selection; 4 integrity
 * failure; 5 sealing failed (nothing reacquired); 6 the process did not end within 10 s after its
 * result (the shutdown timeout below; it overrides every other code, 0 included).
 */

import path from "node:path";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  BoundedAmmV4CreationWatch,
  type BoundedAmmV4CreationWatchResult,
} from "../candidate-scanner/BoundedAmmV4CreationWatch.js";
import {
  WATCH_RUN_POLICY_15M,
  WATCH_RUN_POLICY_4H,
  WATCH_RUN_POLICY_4H_R1,
  WATCH_RUN_POLICY_4H_R1_M210,
  WATCH_RUN_POLICY_8H_R1_M210,
  executeWatchCandidateValidation,
  type ReviewedWatchRunPolicy,
  type WatchCandidateValidationResult,
} from "../candidate-scanner/AmmV4WatchCandidateValidation.js";
import {
  WsWebSocketTransport,
  type ISolanaKeepaliveWebSocketTransport,
} from "../candidate-scanner/RaydiumTransportObservationProbe.js";
import { getWebSocketTransportReadyState } from "../candidate-scanner/CandidateDecisionDiagnostic.js";
import { resolveSolanaEndpoints } from "./paper-single-candidate-diagnostic.js";
import type { PaperRequestSessionTimers } from "../candidate-scanner/PaperRequestSession.js";
import { serializeJsonPreservingBigInts } from "../research/pilot/RaydiumAmmV4SnapshotAcquisition.js";
import { findWorkspaceRoot } from "../paper/CanonicalPaths.js";
import { loadDaemonEnvironment } from "./paper-trading-daemon.js";
import {
  PLANNING_START_WINDOW,
  PRECHECK_APPROVAL_STATUS,
  PRECHECK_ROOT_SEGMENTS,
  type EvidenceFileWriter,
} from "./fresh-amm-v4-precheck.js";
import {
  sealWatchEvidence,
  verifyWatchEvidence,
  WATCH_PLAN_POLICY_15M,
  WATCH_PLAN_POLICY_4H,
  WATCH_PLAN_POLICY_4H_R1,
  WATCH_PLAN_POLICY_4H_R1_M210,
  WATCH_PLAN_POLICY_8H_R1_M210,
  type WatchEvidenceVerification,
  type WatchRunTerminalCause,
} from "./fresh-amm-v4-watch-evidence.js";

/** The reviewed, fixed limits (never overridden by this entry point); sealed runs must state them. */
export const WATCH_RUN_POLICY = WATCH_PLAN_POLICY_15M;

/**
 * The reviewed four-hour plan policy (AMM_V4_WATCH_4H_V1, selected only by `--policy 4h`): the
 * same one-connection, one-subscription, first-notification and two-read rules; only the duration,
 * keepalive and control-frame ceilings and the validation backstop differ.
 */
export const WATCH_RUN_POLICY_FOUR_HOUR = WATCH_PLAN_POLICY_4H;

/**
 * The reviewed one-reconnect four-hour plan policy (AMM_V4_WATCH_4H_R1_V1, selected only by
 * `--policy 4h-r1`): the four-hour limits and reads, at most two connections and subscriptions,
 * one active at a time, one reconnect only after the peer closes the acknowledged first connection.
 */
export const WATCH_RUN_POLICY_FOUR_HOUR_RECONNECT = WATCH_PLAN_POLICY_4H_R1;

/**
 * The reviewed one-reconnect four-hour plan policy with the delayed market check
 * (AMM_V4_WATCH_4H_R1_M210_V1, selected only by `--policy 4h-r1-m210`): the one-reconnect watch
 * unchanged; one market read at receipt + 210 s within a 225 s validation window.
 */
export const WATCH_RUN_POLICY_FOUR_HOUR_RECONNECT_DELAYED_MARKET = WATCH_PLAN_POLICY_4H_R1_M210;

/**
 * The reviewed one-reconnect eight-hour plan policy with the delayed market check
 * (AMM_V4_WATCH_8H_R1_M210_V1, selected only by `--policy 8h-r1-m210`): the delayed-market watch
 * with the eight-hour limits and a 29,025 s backstop.
 */
export const WATCH_RUN_POLICY_EIGHT_HOUR_RECONNECT_DELAYED_MARKET = WATCH_PLAN_POLICY_8H_R1_M210;

/**
 * `--policy` values: the original 15-minute policy (default), the four-hour policy, the
 * one-reconnect four-hour policy, that policy with the delayed market check, and the eight-hour
 * one-reconnect policy with the delayed market check.
 */
export const WATCH_POLICY_NAMES = Object.freeze([
  "15m",
  "4h",
  "4h-r1",
  "4h-r1-m210",
  "8h-r1-m210",
] as const);
export type WatchPolicyName = (typeof WATCH_POLICY_NAMES)[number];
const RUN_POLICIES: Readonly<Record<WatchPolicyName, ReviewedWatchRunPolicy>> = Object.freeze({
  "15m": WATCH_RUN_POLICY_15M,
  "4h": WATCH_RUN_POLICY_4H,
  "4h-r1": WATCH_RUN_POLICY_4H_R1,
  "4h-r1-m210": WATCH_RUN_POLICY_4H_R1_M210,
  "8h-r1-m210": WATCH_RUN_POLICY_8H_R1_M210,
});
const PLAN_POLICIES = Object.freeze({
  "15m": WATCH_RUN_POLICY,
  "4h": WATCH_RUN_POLICY_FOUR_HOUR,
  "4h-r1": WATCH_RUN_POLICY_FOUR_HOUR_RECONNECT,
  "4h-r1-m210": WATCH_RUN_POLICY_FOUR_HOUR_RECONNECT_DELAYED_MARKET,
  "8h-r1-m210": WATCH_RUN_POLICY_EIGHT_HOUR_RECONNECT_DELAYED_MARKET,
});

/** Same pattern as the sealer's run names: the output is one new directory in the precheck root. */
const RUN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const WATCH_EXIT_CODES = Object.freeze({
  OK: 0,
  INVALID: 1,
  NOT_CONFIRMED: 3,
  INTEGRITY_FAILED: 4,
  SEAL_FAILED: 5,
  /** The CLI process did not end within WATCH_CLI_SHUTDOWN_TIMEOUT_MS after its result. */
  SHUTDOWN_TIMEOUT: 6,
});

export const WATCH_USAGE = [
  "Usage: fresh-amm-v4-watch [--help] | --out-dir <dir> [--policy 15m|4h|4h-r1|4h-r1-m210|8h-r1-m210] [--live] | --verify <dir>",
  "  --help            Print this usage and the proposed plan (nothing loaded, opened or written).",
  "  --out-dir <dir>   A new directory directly inside data/research/prechecks/ (default: dry run).",
  "  --policy 15m|4h|4h-r1|4h-r1-m210|8h-r1-m210  The reviewed watch policy (default 15m;",
  "                    4h = 14,400 s watch, 720 pings; 4h-r1 = 4h with at most one reconnect after",
  "                    an acknowledged connection closes; 4h-r1-m210 = 4h-r1 with the one market",
  "                    request at notification receipt + 210 s, validation window 225 s;",
  "                    8h-r1-m210 = 4h-r1-m210 with a 28,800 s watch, 1,440 pings and 4,096",
  "                    control frames).",
  "  --live            Acquire: one bounded watch, validation and sealing (separate approval required).",
  "  --verify <dir>    Verify a sealed watch run offline under the policy it recorded (no network).",
  "Exit codes: 0 confirmed or informational, 1 invalid input or error, 3 not confirmed,",
  "            4 integrity failure, 5 sealing failed, 6 the process did not end within 10 s",
  "            after its result (shutdown timeout; overrides the intended code, 0 included).",
].join("\n");

export type WatchTimers = PaperRequestSessionTimers;

export interface FreshAmmV4WatchDeps {
  /** Configuration source for --live (default: process.env after the existing loader). */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Existing configuration loader (default: loadDaemonEnvironment); called only for --live. */
  readonly loadEnvironment?: (() => void) | undefined;
  readonly createWebSocketTransport?:
    | ((wsUrl: string) => ISolanaKeepaliveWebSocketTransport)
    | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timers?: WatchTimers | undefined;
  readonly projectRoot?: string | undefined;
  /** Operator cancellation (any stage); evidence is still sealed. */
  readonly signal?: AbortSignal | undefined;
  readonly log?: ((line: string) => void) | undefined;
  /** Offline tests only: called at each stage boundary (to cancel between stages). */
  readonly onStage?: ((stage: WatchRunStageBoundary) => void) | undefined;
  /** Offline tests only: replaces the sealer's exclusive writer (to force a write failure). */
  readonly writeEvidenceFile?: EvidenceFileWriter | undefined;
}

export type WatchRunStageBoundary =
  | "BEFORE_WATCH"
  | "AFTER_WATCH"
  | "AFTER_VALIDATION"
  | "BEFORE_SEAL";

export interface WatchVerificationReport {
  readonly integrity: { readonly ok: boolean; readonly problems: readonly string[] };
  readonly completeness: {
    readonly sufficientForSelection: boolean;
    readonly reasons: readonly string[];
  };
  readonly rederivation: string;
  readonly selectionConfirmed: boolean;
  readonly confirmedTarget: { readonly poolId: string; readonly mintAddress: string } | null;
}

export interface FreshAmmV4WatchResult {
  readonly mode: "HELP" | "DRY_RUN" | "LIVE" | "VERIFY";
  readonly exitCode: number;
  readonly planDigestSha256?: string | undefined;
  readonly outDir?: string | undefined;
  readonly watchStatus?: string | undefined;
  readonly validationOutcome?: string | null | undefined;
  readonly terminalCause?: WatchRunTerminalCause | undefined;
  /**
   * Cancellation observed after validation finished and before sealing started: the completed
   * validation and its exchanges are sealed unchanged, but the run is sealed as OPERATOR_CANCELLED
   * at RUN, so it is never actionable.
   */
  readonly cancellationAfterValidation?: boolean | undefined;
  readonly seal?:
    | {
        readonly ok: boolean;
        readonly status: string;
        readonly manifestSha256: string | null;
        readonly reason: string | null;
      }
    | undefined;
  readonly verification?: WatchVerificationReport | undefined;
  readonly cleanup?:
    | {
        readonly transportsOpened: number;
        readonly transportsForceClosed: number;
        readonly transportsStillOpen: number;
      }
    | undefined;
}

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

function cliError(message: string): Error {
  return new Error(`[CLI_INVALID_ARG] ${message}`);
}

export function buildWatchPlan(
  outDirRelative: string,
  mode: "DRY_RUN" | "LIVE",
  policy: WatchPolicyName = "15m",
) {
  return {
    kind: "PAPER_FRESH_AMM_V4_WATCH_RUN_PLAN",
    executionContext: "PAPER_SIMULATION",
    mode,
    approval: PRECHECK_APPROVAL_STATUS,
    outDir: outDirRelative,
    endpoints: {
      solanaRpc: "SOLANA_RPC_URL (configuration; never printed)",
      webSocket:
        "SOLANA_WS_URL (configuration; never printed), required for Alchemy RPC hosts; otherwise derived from SOLANA_RPC_URL (http->ws, https->wss)",
      market:
        "https://api.dexscreener.com/latest/dex/tokens/<decoded candidate mint> (the runner's endpoint)",
    },
    policy: PLAN_POLICIES[policy],
    startWindow: PLANNING_START_WINDOW,
    sequence: [
      "Validate the new output directory (refuse an existing one) before any transport",
      RUN_POLICIES[policy].sealed.reconnect !== undefined
        ? "One bounded watch: one connection and subscription at a time; at most one reconnect, only after the peer closes the acknowledged first connection (fixed 1,000 ms delay, request id 2, the original deadline); at most one qualifying notification"
        : "One bounded watch: one connection and subscription; at most one qualifying notification",
      RUN_POLICIES[policy].marketDispatchDelayMs !== null
        ? "Validation only after a captured notification and settled cleanup: one getTransaction at once, then one market request only for a qualifying AMM v4 initialization, dispatched no earlier than notification receipt + 210 s and strictly before the validation deadline minus the 10 s request timeout (otherwise none)"
        : "Validation only after a captured notification and settled cleanup: one getTransaction, then one market request only for a qualifying AMM v4 initialization",
      "Seal every terminal path with its original cause (no capture, cancellation, rejection, selection, run failure)",
      "Verify the sealed evidence and report integrity, completeness and confirmed selection separately",
    ],
    boundaries: [
      RUN_POLICIES[policy].sealed.reconnect !== undefined
        ? "No signature page, no fallback discovery, no second reconnect, no reconnect after an error or a keepalive timeout, no retry, no polling"
        : "No signature page, no fallback discovery, no reconnect, no retry, no polling",
      "No Stage B launch and no start-window wait: the run ends after sealing and reporting",
      "A write failure is reported and never triggers reacquisition",
      "A selected target is PROVISIONAL: security and strategy eligibility are unverified",
    ],
  };
}

type Parsed =
  | { readonly mode: "HELP" }
  | { readonly mode: "VERIFY"; readonly dir: string }
  | {
      readonly mode: "DRY_RUN" | "LIVE";
      readonly outDir: string;
      readonly policy: WatchPolicyName;
    };

function parseCli(rawArgs: readonly string[]): Parsed {
  let values: Record<string, string | boolean | undefined>;
  let tokens: readonly { kind: string; name?: string }[] = [];
  try {
    ({ values, tokens = [] } = parseArgs({
      args: [...rawArgs],
      options: {
        help: { type: "boolean" },
        live: { type: "boolean" },
        "out-dir": { type: "string" },
        policy: { type: "string" },
        verify: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
      tokens: true,
    }));
  } catch (err) {
    throw cliError(err instanceof Error ? err.message : String(err));
  }
  const seen = new Set<string>();
  for (const t of tokens) {
    if (t.kind !== "option" || t.name === undefined) continue;
    if (seen.has(t.name)) throw cliError(`--${t.name} may be given only once`);
    seen.add(t.name);
  }
  if (values.help === true) {
    if (seen.size > 1) throw cliError("--help cannot be combined with other options");
    return { mode: "HELP" };
  }
  if (values.verify !== undefined) {
    if (values.live === true || values["out-dir"] !== undefined || values.policy !== undefined) {
      throw cliError(
        "--verify cannot be combined with --live, --out-dir or --policy (the sealed run names its policy)",
      );
    }
    if (typeof values.verify !== "string" || values.verify === "") {
      throw cliError("--verify needs a sealed run directory");
    }
    return { mode: "VERIFY", dir: values.verify };
  }
  const rawOut = typeof values["out-dir"] === "string" ? values["out-dir"] : "";
  if (rawOut === "") throw cliError("--out-dir is required (a new directory)");
  const policy = values.policy ?? "15m";
  if (!(WATCH_POLICY_NAMES as readonly unknown[]).includes(policy)) {
    throw cliError("--policy must be 15m, 4h, 4h-r1, 4h-r1-m210 or 8h-r1-m210");
  }
  return {
    mode: values.live === true ? "LIVE" : "DRY_RUN",
    outDir: rawOut,
    policy: policy as WatchPolicyName,
  };
}

/** A new run directory directly inside the precheck root (checked before anything is opened). */
function resolveNewRunDir(projectRoot: string, rawOut: string) {
  const root = path.join(projectRoot, ...PRECHECK_ROOT_SEGMENTS);
  const outDir = path.resolve(projectRoot, rawOut);
  const runName = path.basename(outDir);
  if (path.dirname(outDir) !== root || !RUN_NAME.test(runName)) {
    throw cliError(
      `--out-dir must be a new directory directly inside ${PRECHECK_ROOT_SEGMENTS.join("/")}/ (letters, digits, '.', '_', '-')`,
    );
  }
  if (existsSync(outDir)) {
    throw new Error(
      `[OUTPUT_EXISTS] ${path.relative(projectRoot, outDir).replace(/\\/g, "/")} already exists; refusing to overwrite`,
    );
  }
  return { outDir, runName, rel: path.relative(projectRoot, outDir).replace(/\\/g, "/") };
}

function verificationReport(v: WatchEvidenceVerification): WatchVerificationReport {
  return {
    integrity: { ok: v.integrity.ok, problems: [...v.integrity.problems] },
    completeness: {
      sufficientForSelection: v.completeness.sufficientForSelection,
      reasons: [...v.completeness.reasons],
    },
    rederivation: v.rederivation.status,
    selectionConfirmed: v.selectionConfirmed,
    confirmedTarget:
      v.confirmedTarget === null
        ? null
        : { poolId: v.confirmedTarget.poolId, mintAddress: v.confirmedTarget.mintAddress },
  };
}

/**
 * One-reconnect policy: the reconnect line. A gap is reported, never hidden: the disconnected time
 * and the time with an acknowledged subscription, of the whole watch.
 */
export function reconnectLine(watchResult: BoundedAmmV4CreationWatchResult): string {
  const obs = watchResult.observations;
  const used = obs.reconnectsUsed ?? 0;
  if (used === 0) return "Reconnect: 0";
  const disconnected = (obs.disconnectedIntervals ?? []).reduce((s, g) => s + g.durationMs, 0);
  return `Reconnect: ${used} (disconnected ${disconnected} ms; subscribed ${obs.subscribedMs ?? 0} ms of the ${obs.durationMs} ms watch)`;
}

const exitFor = (r: WatchVerificationReport) =>
  !r.integrity.ok
    ? WATCH_EXIT_CODES.INTEGRITY_FAILED
    : r.selectionConfirmed
      ? WATCH_EXIT_CODES.OK
      : WATCH_EXIT_CODES.NOT_CONFIRMED;

function logVerification(out: (line: string) => void, prefix: string, r: WatchVerificationReport) {
  out(
    `[${prefix}] Integrity: ${r.integrity.ok ? "OK" : `FAILED (${r.integrity.problems.join(", ")})`}`,
  );
  out(
    `[${prefix}] Completeness: ${r.completeness.sufficientForSelection ? "SUFFICIENT" : `INSUFFICIENT (${r.completeness.reasons.join(", ")})`}`,
  );
  out(`[${prefix}] Re-derivation: ${r.rederivation}`);
  out(
    `[${prefix}] Selection: ${r.confirmedTarget ? `CONFIRMED (PROVISIONAL target: pool ${r.confirmedTarget.poolId} mint ${r.confirmedTarget.mintAddress})` : "NOT CONFIRMED"}`,
  );
}

/** The bracketed code of an error message, never its free text (which could carry a value). */
const errorCode = (err: unknown) => {
  const m = /^\[([A-Z0-9_]+)\]/.exec(err instanceof Error ? err.message : "");
  return m ? m[1] : "UNEXPECTED_ERROR";
};

/** Errors raised by this entry point carry fixed text only; anything else prints its code. */
const OWN_ERROR_CODES = new Set([
  "CLI_INVALID_ARG",
  "OUTPUT_EXISTS",
  "MISSING_CONFIGURATION",
  "INVALID_CONFIGURATION",
  "WATCH_FAILED_UNSEALED",
]);
export const printableError = (err: unknown): string =>
  OWN_ERROR_CODES.has(errorCode(err) ?? "") && err instanceof Error
    ? err.message
    : `[${errorCode(err)}]`;

export async function runFreshAmmV4Watch(
  rawArgs: readonly string[],
  deps: FreshAmmV4WatchDeps = {},
): Promise<FreshAmmV4WatchResult> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const parsed = parseCli(rawArgs);

  if (parsed.mode === "HELP") {
    const planJson = serializeJsonPreservingBigInts(
      buildWatchPlan("<new directory inside data/research/prechecks/>", "DRY_RUN"),
    );
    log(WATCH_USAGE);
    log("[HELP] No configuration loaded, no transport opened, no request sent, nothing written.");
    log(planJson);
    return { mode: "HELP", exitCode: WATCH_EXIT_CODES.OK, planDigestSha256: sha256(planJson) };
  }

  const projectRoot = path.resolve(deps.projectRoot ?? findWorkspaceRoot());

  if (parsed.mode === "VERIFY") {
    const root = path.join(projectRoot, ...PRECHECK_ROOT_SEGMENTS);
    const dir = path.resolve(projectRoot, parsed.dir);
    const rel = path.relative(root, dir);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw cliError(`--verify must name a run inside ${PRECHECK_ROOT_SEGMENTS.join("/")}/`);
    }
    const report = verificationReport(verifyWatchEvidence(dir));
    logVerification(log, "VERIFY", report);
    return {
      mode: "VERIFY",
      exitCode: exitFor(report),
      outDir: path.relative(projectRoot, dir).replace(/\\/g, "/"),
      verification: report,
    };
  }

  const target = resolveNewRunDir(projectRoot, parsed.outDir);
  const plan = buildWatchPlan(target.rel, parsed.mode, parsed.policy);
  const planJson = serializeJsonPreservingBigInts(plan);
  const planDigestSha256 = sha256(planJson);
  const runPolicy = RUN_POLICIES[parsed.policy];
  if (parsed.mode === "DRY_RUN") {
    log(
      "[DRY_RUN] No configuration loaded, no transport opened, no request sent, nothing written.",
    );
    log(`[DRY_RUN] Live execution: ${PRECHECK_APPROVAL_STATUS}`);
    if (runPolicy !== WATCH_RUN_POLICY_15M) log(`[DRY_RUN] Watch policy: ${runPolicy.id}`);
    log(`[DRY_RUN] Plan digest (sha256): ${planDigestSha256}`);
    log(planJson);
    return { mode: "DRY_RUN", exitCode: WATCH_EXIT_CODES.OK, planDigestSha256 };
  }

  // ------------------------------------------------------------------------------------------
  // Explicit live path (awaiting separate operator approval). Configuration is loaded only here.
  // ------------------------------------------------------------------------------------------
  (deps.loadEnvironment ?? loadDaemonEnvironment)();
  const env = deps.env ?? process.env;
  // The shared resolver: HTTP requests use SOLANA_RPC_URL; the WebSocket uses SOLANA_WS_URL, or
  // the scheme-derived URL only for providers that serve both on one host. Nothing is printed.
  const endpoints = resolveSolanaEndpoints(env);
  if (!endpoints.ok) throw new Error(endpoints.error);
  const { rpcUrl, wsUrl: wssUrl } = endpoints;
  return runLive({
    deps,
    log,
    projectRoot,
    target,
    plan,
    planDigestSha256,
    rpcUrl,
    wssUrl,
    runPolicy,
  });
}

async function runLive(a: {
  deps: FreshAmmV4WatchDeps;
  log: (line: string) => void;
  projectRoot: string;
  target: { outDir: string; runName: string; rel: string };
  plan: ReturnType<typeof buildWatchPlan>;
  planDigestSha256: string;
  rpcUrl: string;
  wssUrl: string;
  /** The reviewed policy this run is bound to (collector limits, validation backstop, seal). */
  runPolicy: ReviewedWatchRunPolicy;
}): Promise<FreshAmmV4WatchResult> {
  const { deps, log, target } = a;
  const clock = deps.clock ?? (() => Date.now());
  const signal = deps.signal;
  const stage = (s: WatchRunStageBoundary) => deps.onStage?.(s);
  log(`[LIVE] ${PRECHECK_APPROVAL_STATUS}`);
  log(`[LIVE] Plan digest (sha256): ${a.planDigestSha256}`);
  if (a.runPolicy !== WATCH_RUN_POLICY_15M) log(`[LIVE] Watch policy: ${a.runPolicy.id}`);

  // The output location is re-checked immediately before the transport can open.
  if (existsSync(target.outDir)) {
    throw new Error(`[OUTPUT_EXISTS] ${target.rel} already exists; refusing to overwrite`);
  }

  // Transports are created only by the collector, through this owned factory.
  const transports: ISolanaKeepaliveWebSocketTransport[] = [];
  const factory = (url: string) => {
    const t = deps.createWebSocketTransport
      ? deps.createWebSocketTransport(url)
      : new WsWebSocketTransport(url);
    transports.push(t);
    return t;
  };
  let transportsForceClosed = 0;
  const closeOwnedTransports = () => {
    for (const t of transports) {
      if (getWebSocketTransportReadyState(t) === 3) continue;
      try {
        if (typeof t.terminate === "function") t.terminate();
        else t.close();
      } catch {
        // Reported below as still open.
      }
      transportsForceClosed++;
    }
  };

  // 1. The bounded watch (the bound policy's reviewed limits; nothing else overridden).
  stage("BEFORE_WATCH");
  let watchResult: BoundedAmmV4CreationWatchResult;
  try {
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: a.wssUrl,
      transportFactory: factory,
      clock,
      timers: deps.timers,
      abortSignal: signal,
      limits: a.runPolicy.collectorLimits,
    });
    watchResult = await watch.start();
  } catch (err) {
    closeOwnedTransports();
    throw new Error(`[WATCH_FAILED_UNSEALED] ${errorCode(err)}`);
  }
  // The collector settles its own cleanup; anything it could not close is terminated here.
  closeOwnedTransports();
  stage("AFTER_WATCH");
  const obs = watchResult.observations;
  log(`[LIVE] Watch: ${watchResult.status}`);
  if (a.runPolicy.sealed.reconnect !== undefined) log(`[LIVE] ${reconnectLine(watchResult)}`);

  // 2. Validation only after a captured notification and settled, successful cleanup.
  let validation: WatchCandidateValidationResult | null = null;
  let cause: WatchRunTerminalCause;
  if (watchResult.status === "OPERATOR_CANCELLED") {
    cause = { code: "OPERATOR_CANCELLED", stage: "WATCH", detail: watchResult.reason };
  } else if (watchResult.status !== "NOTIFICATION_CAPTURED") {
    cause = { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH", detail: watchResult.reason };
  } else if (!obs.cleanupSettled || obs.cleanupFailed) {
    cause = {
      code: "RUN_FAILED",
      stage: "WATCH",
      detail: `COLLECTOR_CLEANUP_NOT_SETTLED: ${obs.cleanupFailureReason ?? "cleanup did not settle"}`,
    };
  } else if (signal?.aborted) {
    cause = {
      code: "OPERATOR_CANCELLED",
      stage: "RUN",
      detail: "Operator cancellation after capture, before validation",
    };
  } else {
    try {
      validation = await executeWatchCandidateValidation({
        watchResult,
        rpcUrl: a.rpcUrl,
        fetchFn: deps.fetchFn ?? globalThis.fetch,
        clock,
        timers: deps.timers,
        abortSignal: signal,
        watchPolicy: a.runPolicy.sealed,
      });
      cause =
        validation.outcome === "OPERATOR_CANCELLED"
          ? { code: "OPERATOR_CANCELLED", stage: "VALIDATION", detail: validation.reason }
          : { code: "COMPLETED", stage: "VALIDATION", detail: null };
    } catch (err) {
      validation = null;
      cause = {
        code: "RUN_FAILED",
        stage: "VALIDATION",
        detail: `VALIDATION_FAILED: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    log(`[LIVE] Validation: ${validation?.outcome ?? "NOT_RECORDED"}`);
  }
  stage("AFTER_VALIDATION");
  stage("BEFORE_SEAL");

  // 3. Cancellation is checked after the stage hooks, immediately before the sealer is called. A
  //    cancellation observed here turns a completed run into a cancelled one (the completed
  //    validation and its exchanges are kept); an earlier failure or cancellation cause is kept.
  const cancellationAfterValidation = cause.code === "COMPLETED" && signal?.aborted === true;
  if (cancellationAfterValidation) {
    cause = {
      code: "OPERATOR_CANCELLED",
      stage: "RUN",
      detail: "Operator cancellation after validation finished, before sealing",
    };
  }

  // 4. Seal (uninterrupted: nothing checks the signal from here on; never retried).
  const sealed = sealWatchEvidence({
    projectRoot: a.projectRoot,
    runName: target.runName,
    plan: a.plan,
    watchResult,
    validation,
    terminalCause: cause,
    policyContext: { watchPolicy: a.runPolicy.sealed },
    credentials: { rpcUrl: a.rpcUrl, wssUrl: a.wssUrl },
    clock,
    writeEvidenceFile: deps.writeEvidenceFile,
  });
  const transportsStillOpen = transports.filter(
    (t) => getWebSocketTransportReadyState(t) !== 3,
  ).length;
  const cleanup = {
    transportsOpened: transports.length,
    transportsForceClosed,
    transportsStillOpen,
  };
  const common = {
    mode: "LIVE" as const,
    planDigestSha256: a.planDigestSha256,
    outDir: target.rel,
    watchStatus: watchResult.status,
    validationOutcome: validation?.outcome ?? null,
    terminalCause: cause,
    cancellationAfterValidation,
    cleanup,
  };
  if (!sealed.ok) {
    log(`[LIVE] Sealing FAILED: ${sealed.status} (no reacquisition)`);
    return {
      ...common,
      exitCode: WATCH_EXIT_CODES.SEAL_FAILED,
      seal: { ok: false, status: sealed.status, manifestSha256: null, reason: sealed.reason },
    };
  }
  log(`[LIVE] Evidence sealed: ${target.rel} (manifest sha256 ${sealed.manifestSha256})`);
  log(`[LIVE] Terminal cause: ${sealed.runCause.code} at ${sealed.runCause.stage}`);
  if (cancellationAfterValidation) {
    log(
      "[LIVE] Cancelled after validation finished: the evidence is sealed as OPERATOR_CANCELLED and is not actionable.",
    );
  }

  // 5. Offline verification of what was sealed.
  const report = verificationReport(verifyWatchEvidence(target.outDir));
  logVerification(log, "LIVE", report);
  log("[LIVE] Ends here: no Stage B launch and no start-window wait.");
  return {
    ...common,
    exitCode: exitFor(report),
    seal: { ok: true, status: sealed.status, manifestSha256: sealed.manifestSha256, reason: null },
    verification: report,
  };
}

/** How long the CLI lets Node end on its own after the result before the shutdown timeout. */
export const WATCH_CLI_SHUTDOWN_TIMEOUT_MS = 10_000;

/** The part of `process` the CLI ending uses (injected in tests). */
export interface WatchCliProcess {
  exitCode?: number | string | null | undefined;
  exit(code?: number): never;
}

export interface WatchCliEndingDeps {
  readonly proc?: WatchCliProcess | undefined;
  readonly setTimer?: ((fn: () => void, ms: number) => { unref(): unknown }) | undefined;
  readonly report?: ((line: string) => void) | undefined;
}

/**
 * Ends the CLI with `code` through Node's natural shutdown (`process.exitCode`), never with an
 * immediate `process.exit()`. On Windows (Node 24.17.0), exiting at once right after a fetch()
 * response could abort the process in libuv (`!(handle->flags & UV_HANDLE_CLOSING)`,
 * src\win\async.c:94, exit 0xC0000409) while V8 was still optimizing undici's WebAssembly HTTP
 * parser on a background thread (Watch 08). The natural shutdown disposes V8 first.
 *
 * One unreferenced timer bounds the shutdown: it fires only if something still holds the event
 * loop after WATCH_CLI_SHUTDOWN_TIMEOUT_MS. It then reports the timeout on standard error and exits
 * with SHUTDOWN_TIMEOUT (6) whatever the intended code was, 0 included, so a run that did not end
 * as designed never reads as confirmed. Sealed evidence is not touched.
 */
export function endWatchCliProcess(code: number, deps: WatchCliEndingDeps = {}): void {
  const proc = deps.proc ?? process;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const report = deps.report ?? ((line: string) => console.error(line));
  proc.exitCode = code;
  setTimer(() => {
    report(
      `[FRESH_AMM_V4_WATCH_SHUTDOWN_TIMEOUT] the process did not end within ${WATCH_CLI_SHUTDOWN_TIMEOUT_MS} ms after its result (intended exit ${code}); exiting with ${WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT}`,
    );
    proc.exitCode = WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT;
    proc.exit(WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT);
  }, WATCH_CLI_SHUTDOWN_TIMEOUT_MS).unref();
}

if (process.argv[1] && process.argv[1].endsWith("fresh-amm-v4-watch.ts")) {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once("SIGINT", onSignal);
  runFreshAmmV4Watch(process.argv.slice(2), { signal: controller.signal })
    .then((r) => {
      process.removeListener("SIGINT", onSignal);
      endWatchCliProcess(r.exitCode);
    })
    .catch((err: unknown) => {
      process.removeListener("SIGINT", onSignal);
      console.error("[FRESH_AMM_V4_WATCH_ERROR]", printableError(err));
      endWatchCliProcess(WATCH_EXIT_CODES.INVALID);
    });
}
