#!/usr/bin/env node
/**
 * NeXusTrade — enforced conditional handoff from the Stage A precheck to the Stage B pilot.
 *
 * Read-only and offline: git and local files only; no request, socket or provider call. It is
 * evaluated by the PowerShell wrapper (`scripts/paper-pilot-sequence.ps1`) once after the
 * precheck and again immediately before Stage B. It ALLOWS Stage B only when every check passes:
 *
 * 1. Code and configuration: the relevant tracked files equal the pinned (reviewed) commit, none
 *    are modified or untracked, and since the reviewed runner commit only the allowed new files
 *    were added (the runner and everything it depends on are byte-identical).
 * 2. Evidence: the sealed precheck verifies (manifest, digests, paths, nothing unlisted).
 * 3. Selection: re-deriving from the sealed responses reproduces the sealed target exactly; the
 *    outcome is TARGET_SELECTED; the identity is canonical, candidate base / WSOL quote.
 * 4. Start window (PLANNING ESTIMATE): the pool's age on the runner's own age source (DexScreener
 *    `pairCreatedAt`) is inside 240–760 s. Before the window opens it answers WAIT with the exact
 *    wait (one wait only, no polling); after it closes it refuses.
 * 5. Output: the pilot directory is new and inside the single-candidate evidence root.
 *
 * Nothing is substituted: Stage B uses exactly the sealed pool and mint.
 *
 * A separate, explicit entry point (`evaluateWatchedPilotHandoff`) accepts sealed watch evidence
 * instead of a precheck. It never guesses the format: it consumes only `verifyWatchEvidence` and
 * proceeds only on a confirmed selection, using the target from that verification's own snapshot.
 * The CLI selects it only with the explicit `--watch-evidence-dir` option (mutually exclusive with
 * `--precheck-dir`); the precheck invocation and its results are unchanged.
 */

import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { isCanonicalSolanaBase58 } from "../candidate-scanner/LpScreeningBridge.js";
import { WSOL_MINT } from "../research/pilot/RaydiumAmmParser.js";
import { findWorkspaceRoot } from "../paper/CanonicalPaths.js";
import { EVIDENCE_ROOT_SEGMENTS } from "./paper-single-candidate-diagnostic.js";
import {
  PLANNING_START_WINDOW,
  PRECHECK_CORE_FILES,
  PRECHECK_MANIFEST_KIND,
  PRECHECK_MANIFEST_VERSION,
  PRECHECK_ROOT_SEGMENTS,
  derivePrecheckSelection,
  precheckExchangePath,
  type PrecheckExchange,
  type PrecheckSelection,
} from "./fresh-amm-v4-precheck.js";
import {
  verifyWatchEvidence,
  type WatchEvidenceVerification,
} from "./fresh-amm-v4-watch-evidence.js";

/** The runner reviewed for Stage B; it and its dependencies must be unchanged since. */
export const REVIEWED_RUNNER_COMMIT = "6855efb0e4ab5023e2c556030c42613a0ee86f53" as const;
/**
 * Inherited runtime configuration outside backend/ and shared/: the root TypeScript base
 * configuration (extended by backend/tsconfig.json; it maps @nexustrade/shared), the package
 * manager configuration and the Node version declarations. Tooling-only files (ESLint, Prettier,
 * EditorConfig) and the example environment file do not affect the run. The secret .env file is
 * untracked and deliberately never inspected: its values stay out of every check and output.
 */
export const INHERITED_RUNTIME_CONFIGURATION = Object.freeze([
  "tsconfig.base.json",
  ".npmrc",
  ".node-version",
  ".nvmrc",
]);
/** The runner's dependency surface, compared with the reviewed runner commit. */
export const RUNNER_DEPENDENCY_PATHS = Object.freeze([
  "backend",
  "shared",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ...INHERITED_RUNTIME_CONFIGURATION,
]);
/** Tracked code and configuration that must equal the pinned commit and be clean. */
export const PIN_PATHS = Object.freeze([
  ...RUNNER_DEPENDENCY_PATHS,
  "scripts/paper-pilot-sequence.ps1",
  "scripts/paper-pilot-sequence.core.ps1",
]);
/** The only changes allowed in that surface since the reviewed runner: these added files. */
export const ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER = Object.freeze([
  "backend/src/scripts/fresh-amm-v4-precheck.ts",
  "backend/src/scripts/fresh-amm-v4-precheck.test.ts",
  "backend/src/scripts/fresh-amm-v4-precheck.test-support.ts",
  "backend/src/scripts/paper-pilot-handoff.ts",
  "backend/src/scripts/paper-pilot-handoff.test.ts",
  // The reviewed watch collector, candidate validator and watch-evidence layer (section 8.38).
  "backend/src/candidate-scanner/BoundedAmmV4CreationWatch.ts",
  "backend/src/candidate-scanner/BoundedAmmV4CreationWatch.test.ts",
  "backend/src/candidate-scanner/AmmV4WatchCandidateValidation.ts",
  "backend/src/candidate-scanner/AmmV4WatchCandidateValidation.test.ts",
  "backend/src/scripts/fresh-amm-v4-watch-evidence.ts",
  "backend/src/scripts/fresh-amm-v4-watch-evidence.test.ts",
  // The watch entry point composing them (section 8.38.10).
  "backend/src/scripts/fresh-amm-v4-watch.ts",
  "backend/src/scripts/fresh-amm-v4-watch.test.ts",
  // The wrapper's orchestration tests (section 8.38.11).
  "backend/src/scripts/paper-pilot-sequence.test.ts",
  // The subscription-only capability check and its tests (section 8.38.13).
  "backend/src/scripts/solana-subscription-capability.ts",
  "backend/src/scripts/solana-subscription-capability.test.ts",
  // The watch 02 retrospective metadata check and its tests (section 8.38.16).
  "backend/src/scripts/amm-v4-watch-retrospective.ts",
  "backend/src/scripts/amm-v4-watch-retrospective.test.ts",
  // The isolated CPMM pool-state adapter and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/RaydiumCpmmPoolStateAdapter.ts",
  "backend/src/candidate-scanner/RaydiumCpmmPoolStateAdapter.test.ts",
  // The isolated pure CPMM market parser and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/DexScreenerCpmmCandidateMarketParser.ts",
  "backend/src/candidate-scanner/DexScreenerCpmmCandidateMarketParser.test.ts",
  // The isolated pure CPMM swap decoder and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/RaydiumCpmmSwapDecoder.ts",
  "backend/src/candidate-scanner/RaydiumCpmmSwapDecoder.test.ts",
  // The isolated CPMM transaction source adapter and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/RaydiumCpmmTransactionSourceAdapter.ts",
  "backend/src/candidate-scanner/RaydiumCpmmTransactionSourceAdapter.test.ts",
  // The isolated CPMM resolution accounting ledger and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/CpmmResolutionAccountingLedger.ts",
  "backend/src/candidate-scanner/CpmmResolutionAccountingLedger.test.ts",
  // The isolated passive CPMM pool notification collector and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/CpmmPoolNotificationCollector.ts",
  "backend/src/candidate-scanner/CpmmPoolNotificationCollector.test.ts",
  // The isolated bounded CPMM pool connection owner and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/CpmmPoolConnectionOwner.ts",
  "backend/src/candidate-scanner/CpmmPoolConnectionOwner.test.ts",
  // The isolated CPMM pool WebSocket transport wrapper and its synthetic tests (section 8.38.17).
  "backend/src/candidate-scanner/CpmmPoolWebSocketTransport.ts",
  "backend/src/candidate-scanner/CpmmPoolWebSocketTransport.test.ts",
  // The offline evidence credential sanitizer and its synthetic tests (section 8.38.17 item 17 D).
  "backend/src/scripts/evidence-credential-sanitizer.ts",
  "backend/src/scripts/evidence-credential-sanitizer.test.ts",
  // The in-memory CPMM pool observation recorder and its synthetic tests (section 8.38.17 item 17).
  "backend/src/candidate-scanner/CpmmPoolObservationRecorder.ts",
  "backend/src/candidate-scanner/CpmmPoolObservationRecorder.test.ts",
  // Offline sealing and integrity verification of CPMM observations, and their synthetic tests
  // (section 8.38.17 item 17 D-F).
  "backend/src/scripts/cpmm-pool-observation-evidence.ts",
  "backend/src/scripts/cpmm-pool-observation-evidence.test.ts",
  // In-memory CPMM account acquisition and its synthetic tests (section 8.38.17 item 17 S, step 1).
  "backend/src/candidate-scanner/CpmmPoolAccountAcquisition.ts",
  "backend/src/candidate-scanner/CpmmPoolAccountAcquisition.test.ts",
  // Separate offline acquisition evidence and synthetic tests (section 8.38.17 item 17 S, step 2).
  "backend/src/scripts/cpmm-pool-acquisition-evidence.ts",
  "backend/src/scripts/cpmm-pool-acquisition-evidence.test.ts",
  // The offline composition core (roadmap step 3) and its synthetic tests (section 8.38.17 item 17 T).
  "backend/src/scripts/cpmm-pool-observation-run.ts",
  "backend/src/scripts/cpmm-pool-observation-run.test.ts",
  // The offline-testable observation entry point (roadmap step 3) and its tests (item 17 T).
  "backend/src/scripts/cpmm-pool-observation.ts",
  "backend/src/scripts/cpmm-pool-observation.test.ts",
  // The bounded single-page CPMM activity checker and its tests (assessment section 8.38.20).
  "backend/src/scripts/cpmm-pool-activity-check.ts",
  "backend/src/scripts/cpmm-pool-activity-check.test.ts",
  // The bounded retrospective cap-1 transaction retrieval and its tests (section 8.38.27).
  "backend/src/scripts/cpmm-retrospective-transaction.ts",
  "backend/src/scripts/cpmm-retrospective-transaction.test.ts",
  // The isolated CPMM witnessed-history analyzer and collector, their tests and portable
  // synthetic fixtures (Step 7 slice 1; docs/research-planning/cpmm-witnessed-history-step7-contract.md).
  "backend/src/candidate-scanner/CpmmWitnessedHistory.ts",
  "backend/src/candidate-scanner/CpmmWitnessedHistory.test.ts",
  "backend/src/candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.ts",
  // The offline CPMM history bundle sealer and verifier and their synthetic tests (Step 7 slice 2
  // stage A; docs/research-planning/cpmm-history-evidence-step7-slice2-contract.md).
  "backend/src/scripts/cpmm-history-evidence.ts",
  "backend/src/scripts/cpmm-history-evidence.test.ts",
  // The offline CPMM bounded window reconciliation (loader and pure evaluator) and its synthetic
  // tests (Step 7 slice 3; docs/research-planning/cpmm-window-reconciliation-step7-slice3-contract.md).
  "backend/src/scripts/cpmm-window-reconciliation.ts",
  "backend/src/scripts/cpmm-window-reconciliation.test.ts",
  // The offline CPMM paper-only active-window flow policy and its synthetic tests (Step 7;
  // docs/research-planning/cpmm-paper-flow-policy-step7-contract.md).
  "backend/src/scripts/cpmm-paper-flow-policy.ts",
  "backend/src/scripts/cpmm-paper-flow-policy.test.ts",
  // The offline CPMM active-window composition, its result evidence and their synthetic tests
  // (Step 7; docs/research-planning/cpmm-active-window-composition-step7-contract.md).
  "backend/src/scripts/cpmm-active-window-composition.ts",
  "backend/src/scripts/cpmm-active-window-composition.test.ts",
  "backend/src/scripts/cpmm-active-window-result-evidence.ts",
  "backend/src/scripts/cpmm-active-window-result-evidence.test.ts",
  // The offline CPMM active-window composition CLI and its synthetic tests (Step 7;
  // docs/research-planning/cpmm-active-window-cli-step7-contract.md).
  "backend/src/scripts/cpmm-active-window.ts",
  "backend/src/scripts/cpmm-active-window.test.ts",
  // AW03 shared placement and its offline tests.
  "backend/src/candidate-scanner/CpmmWindowPlacement.ts",
  "backend/src/candidate-scanner/CpmmWindowPlacement.test.ts",
  // The offline Stage 4a CPMM LP evidence evaluator, CPMM paper security context and their
  // synthetic tests (Step 7; docs/research-planning/cpmm-lp-security-evidence-step7-contract.md).
  "backend/src/candidate-scanner/RaydiumCpmmLpEvidence.ts",
  "backend/src/candidate-scanner/RaydiumCpmmLpEvidence.test.ts",
  "backend/src/candidate-scanner/CpmmPaperSecurityContext.ts",
  "backend/src/candidate-scanner/CpmmPaperSecurityContext.test.ts",
  // The offline Stage 4b CPMM security evidence sealer and verifier and its synthetic tests
  // (Step 7; docs/research-planning/cpmm-security-evidence-sealing-step7-stage4b-contract.md).
  "backend/src/scripts/cpmm-security-evidence.ts",
  "backend/src/scripts/cpmm-security-evidence.test.ts",
  // The shared request-session dispatch deadline guard tests (Step 7; Appendix A of
  // docs/research-planning/cpmm-lp-screen-step7-contract.md).
  "backend/src/candidate-scanner/PaperRequestSession.test.ts",
  // The offline bounded CPMM LP screen, its component pins and its synthetic tests
  // (Step 7; docs/research-planning/cpmm-lp-screen-step7-contract.md, revision 4).
  "backend/src/scripts/cpmm-lp-screen.ts",
  "backend/src/scripts/cpmm-lp-screen-components.ts",
  "backend/src/scripts/cpmm-lp-screen.test.ts",
  // The offline V5 foundation and its synthetic tests (docs/research-planning/
  // cpmm-v5-history-retrieval-step8-contract.md, revision 5.3; cpmm-v5-implementation-plan.md):
  // the V4 byte-identity goldens (S0), the request-session dispatch-window tests (S1), the history
  // retrieval scheduler (S2, S4), the RETRIEVAL bundle and the history verifier (S5, S6) and the
  // V4/V5 paired harness (S8). V5 live mode stays disabled.
  "backend/src/candidate-scanner/PaperRequestSession.v4-baseline.test.ts",
  "backend/src/candidate-scanner/PaperRequestSession.v4-baseline.test-support.ts",
  "backend/src/candidate-scanner/__goldens__/paper-request-session-v4-baseline.json",
  "backend/src/scripts/__goldens__/v4-s0-composition.json",
  "backend/src/scripts/__goldens__/v4-s0-sealed-results.json",
  "backend/src/scripts/cpmm-active-window-v4-sealed-goldens.test.ts",
  "backend/src/candidate-scanner/PaperRequestSession.dispatch-window.test.ts",
  "backend/src/candidate-scanner/CpmmHistoryRetrievalScheduler.ts",
  "backend/src/candidate-scanner/CpmmHistoryRetrievalScheduler.test.ts",
  "backend/src/scripts/cpmm-history-retrieval-evidence.ts",
  "backend/src/scripts/cpmm-history-retrieval-evidence.test.ts",
  "backend/src/scripts/cpmm-history-retrieval-verification.ts",
  "backend/src/scripts/cpmm-history-retrieval-verification.test.ts",
  "backend/src/scripts/cpmm-active-window-v5-paired.test.ts",
  // The offline Step 8 paper evidence handoff and its synthetic tests (docs/research-planning/
  // cpmm-step8-evidence-handoff-design.md, revision 9, Option C). Report-only (H6).
  "backend/src/scripts/cpmm-paper-evidence-handoff-core.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff-core.test.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff.test-support.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff-gates.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff-gates.test.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff-measurements.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff-measurements.test.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff.test.ts",
  "backend/src/scripts/cpmm-paper-evidence-handoff-sealed.test.ts",
  // The Stage B open-contract regression tests and their synthetic transport, which keeps the ws
  // open contract (CONNECTING until one open; send and ping throw unless OPEN). Test code only.
  "backend/src/candidate-scanner/WsOpenContractTransport.test-support.ts",
  "backend/src/candidate-scanner/PaperRollingCandidateFlowProvider.open-contract.test.ts",
]);

export interface ReviewedTreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly oid: string;
}

/**
 * Exact-version exceptions for the two modified endpoint files reviewed at
 * 83a320a38a00b3ac868e1472e1d07b6379acee51, revised by the Stage B send-evidence change (a send or
 * ping the socket refuses is recorded as SEND_FAILED or PING_FAILED, never as SEND or PING_SENT)
 * and its open-contract tests. Both must be ordinary files with mode 100644.
 */
export const REVIEWED_ENDPOINT_MODIFICATIONS: Readonly<Record<string, ReviewedTreeEntry>> =
  Object.freeze({
    "backend/src/scripts/paper-single-candidate-diagnostic.ts": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "7228d4953bbcf7873be3807df69f2ee82aff3c74",
    }),
    "backend/src/scripts/paper-single-candidate-diagnostic.test.ts": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "9faab0c645a75d5e8538c5832f731cec8dd453b2",
    }),
  });
/**
 * Exact-version exception for the reviewed lockfile: the minimal source-map-js 1.2.1 -> 1.2.2
 * update (GHSA-68fv-2mgg-jv7q; affected >=1.0.0 <1.2.2, patched 1.2.2), reviewed at
 * 2a1d8c9828cd5e42815291bb434163f888a773cb. Only this exact blob, as an ordinary file with mode
 * 100644, is accepted; the lockfile stays inside RUNNER_DEPENDENCY_PATHS and PIN_PATHS, and any
 * other content, mode, type or a missing file is refused.
 */
export const REVIEWED_LOCKFILE_MODIFICATIONS: Readonly<Record<string, ReviewedTreeEntry>> =
  Object.freeze({
    "pnpm-lock.yaml": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "5fc0a766b6dbe93bb9f94bcc3538a1ffd21d021e",
    }),
  });
/**
 * Exact-version exception for the repaired transport-probe test fixtures (21be531): explicit
 * synthetic RPC for the two tests that fell back to the public endpoint, a file-level guard that
 * refuses unmocked fetch, and uniquely owned output directories. Test code only; the probe
 * itself is unchanged. Only this exact blob, as an ordinary file with mode 100644, is accepted.
 */
export const REVIEWED_TEST_FIXTURE_MODIFICATIONS: Readonly<Record<string, ReviewedTreeEntry>> =
  Object.freeze({
    "backend/src/candidate-scanner/RaydiumTransportObservationProbe.test.ts": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "4e6c897f9e0590a230ba3587309f58b39d25ba67",
    }),
    // The bundler-capture tests without real repository .env reads (46b48c7): the tool's
    // path-less default load reads a synthetic fixture. Test code only; the tool is unchanged.
    "backend/src/candidate-scanner/SolanaTrackerBundlerCaptureTool.test.ts": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "b051306fd707c8524faf93e707e699e807df6919",
    }),
  });
/** Every exact-version exception the pin checks: endpoint files, lockfile and test fixtures. */
export const REVIEWED_TREE_MODIFICATIONS: Readonly<Record<string, ReviewedTreeEntry>> =
  Object.freeze({
    ...REVIEWED_ENDPOINT_MODIFICATIONS,
    ...REVIEWED_LOCKFILE_MODIFICATIONS,
    ...REVIEWED_TEST_FIXTURE_MODIFICATIONS,
    // The shared request-session dispatch deadline guard (67f91e5), accepted by independent
    // review: a dispatch whose own timestamp reaches the session deadline is refused with
    // LIFETIME_EXPIRED before budget accounting; with the V5 S1 opt-in dispatch window
    // (d327301), which a session without a window never consults. The file stays under the
    // runner pin; only this exact blob, as an ordinary file with mode 100644, is accepted.
    "backend/src/candidate-scanner/PaperRequestSession.ts": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "cda4cc2a5457a307623537fc6bfe19d244b494da",
    }),
    // The Stage B flow provider subscribing once per connection, only on an open socket (from the
    // coordinator's open handler, or at attach when the socket is already open), instead of also
    // sending while CONNECTING; retiring a socket whose acknowledgement deadline passed or whose
    // epoch ended before any replacement work (a retired socket cannot send and none of its events
    // reach the coordinator); and treating an open or a frame at the earlier of the acknowledgement
    // and lifetime deadlines as late, whichever callback runs first at that millisecond. Deadlines,
    // ack timeout, reconnect limit and request ceilings are unchanged. The file stays under the runner pin; only this exact blob, as an ordinary file
    // with mode 100644, is accepted.
    "backend/src/candidate-scanner/PaperRollingCandidateFlowProvider.ts": Object.freeze({
      mode: "100644",
      type: "blob",
      oid: "5edb8568e44d0eda474df6171c9d639ee8169411",
    }),
  });
/** One wait at most, never longer than the window's lower bound. */
export const MAX_WAIT_MS = PLANNING_START_WINDOW.minAgeSec * 1000;

export type GitRunner = (args: readonly string[]) => { status: number; stdout: string };

export const defaultGit =
  (repoRoot: string): GitRunner =>
  (args) => {
    const r = spawnSync("git", ["-C", repoRoot, ...args], { encoding: "utf8", timeout: 20_000 });
    return { status: r.status ?? 1, stdout: r.stdout ?? "" };
  };

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const SHA256_HEX = /^[0-9a-f]{64}$/;
const COMMIT_HEX = /^[0-9a-f]{40}$/;

/** Code and configuration pin (read-only git). */
export function checkPin(pinnedCommit: string, git: GitRunner): string[] {
  if (!COMMIT_HEX.test(pinnedCommit)) return ["PINNED_COMMIT_INVALID"];
  const problems: string[] = [];
  if (git(["rev-parse", "--verify", "--quiet", `${pinnedCommit}^{commit}`]).status !== 0) {
    return ["PINNED_COMMIT_UNKNOWN"];
  }
  if (git(["diff", "--quiet", pinnedCommit, "--", ...PIN_PATHS]).status !== 0) {
    problems.push("CODE_OR_CONFIGURATION_CHANGED");
  }
  const dirty = git(["status", "--porcelain", "--untracked-files=all", "--", ...PIN_PATHS]);
  if (dirty.status !== 0 || dirty.stdout.trim() !== "") problems.push("RELEVANT_FILES_DIRTY");
  const changed = git([
    "diff",
    "--name-status",
    "--no-renames",
    REVIEWED_RUNNER_COMMIT,
    pinnedCommit,
    "--",
    ...RUNNER_DEPENDENCY_PATHS,
  ]);
  if (changed.status !== 0) {
    problems.push("REVIEWED_RUNNER_COMPARISON_FAILED");
  } else {
    for (const line of changed.stdout.split(/\r?\n/).filter((l) => l.trim() !== "")) {
      const [kind, file] = line.split("\t");
      if (file && file in REVIEWED_TREE_MODIFICATIONS) {
        if (kind !== "M") {
          problems.push(`REVIEWED_RUNNER_DEPENDENCY_CHANGED:${file}`);
        }
      } else if (kind !== "A" || !ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER.includes(file ?? "")) {
        problems.push(`REVIEWED_RUNNER_DEPENDENCY_CHANGED:${file ?? line}`);
      }
    }
  }

  // Verify candidate pinned commit's tree entries against every reviewed exact-version exception.
  const reviewedPaths = Object.keys(REVIEWED_TREE_MODIFICATIONS);
  const treeResult = git(["ls-tree", pinnedCommit, "--", ...reviewedPaths]);
  if (treeResult.status !== 0) {
    problems.push("REVIEWED_RUNNER_COMPARISON_FAILED");
  } else {
    const found = new Map<string, { mode: string; type: string; oid: string }>();
    let comparisonFailed = false;
    for (const line of treeResult.stdout.split(/\r?\n/).filter((l) => l.trim() !== "")) {
      const match = /^([0-7]{6})\s+([a-z]+)\s+([0-9a-f]{40})\t(.*)$/.exec(line);
      if (!match) {
        comparisonFailed = true;
        break;
      }
      const [, mode, type, oid, path] = match;
      if (!reviewedPaths.includes(path!) || found.has(path!)) {
        comparisonFailed = true;
        break;
      }
      found.set(path!, { mode: mode!, type: type!, oid: oid! });
    }
    if (comparisonFailed) {
      problems.push("REVIEWED_RUNNER_COMPARISON_FAILED");
    } else {
      for (const [file, expected] of Object.entries(REVIEWED_TREE_MODIFICATIONS)) {
        const actual = found.get(file);
        if (
          !actual ||
          actual.mode !== expected.mode ||
          actual.type !== expected.type ||
          actual.oid !== expected.oid
        ) {
          if (!problems.includes(`REVIEWED_RUNNER_DEPENDENCY_CHANGED:${file}`)) {
            problems.push(`REVIEWED_RUNNER_DEPENDENCY_CHANGED:${file}`);
          }
        }
      }
    }
  }

  return problems;
}

function isSafeRelativePath(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > 256) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(p) || p.startsWith("/")) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

const readJson = (dir: string, rel: string): unknown =>
  JSON.parse(readFileSync(path.join(dir, ...rel.split("/")), "utf8"));

/** Integrity of a sealed precheck directory (fails closed). */
export function verifyPrecheckEvidence(dir: string): string[] {
  const problems: string[] = [];
  let manifest: Record<string, unknown>;
  try {
    manifest = readJson(dir, "evidence-manifest.json") as Record<string, unknown>;
  } catch {
    return ["MANIFEST_MISSING_OR_INVALID"];
  }
  if (manifest.kind !== PRECHECK_MANIFEST_KIND) problems.push("MANIFEST_KIND_INVALID");
  if (manifest.manifestVersion !== PRECHECK_MANIFEST_VERSION)
    problems.push("MANIFEST_VERSION_INVALID");
  if (!Array.isArray(manifest.files)) return [...problems, "MANIFEST_FILES_INVALID"];
  const listed = new Set<string>();
  for (const [i, raw] of (manifest.files as unknown[]).entries()) {
    const f = (raw ?? {}) as Record<string, unknown>;
    if (!isSafeRelativePath(f.path) || f.path === "evidence-manifest.json") {
      problems.push(`INVALID_PATH:#${i}`);
      continue;
    }
    if (listed.has(f.path)) {
      problems.push(`DUPLICATE_PATH:${f.path}`);
      continue;
    }
    listed.add(f.path);
    const expected = f.path.startsWith("exchanges/") ? "RESPONSE" : "EVIDENCE";
    if (f.category !== expected) problems.push(`INVALID_CATEGORY:${f.path}`);
    const full = path.join(dir, ...f.path.split("/"));
    if (!existsSync(full) || !lstatSync(full).isFile()) {
      problems.push(`MISSING:${f.path}`);
      continue;
    }
    const buf = readFileSync(full);
    if (
      typeof f.sha256 !== "string" ||
      !SHA256_HEX.test(f.sha256) ||
      typeof f.bytes !== "number" ||
      buf.length !== f.bytes ||
      sha256(buf) !== f.sha256
    ) {
      problems.push(`MODIFIED:${f.path}`);
    }
  }
  for (const required of PRECHECK_CORE_FILES) {
    if (required !== "evidence-manifest.json" && !listed.has(required)) {
      problems.push(`REQUIRED_ENTRY_MISSING:${required}`);
    }
  }
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, ...(rel ? rel.split("/") : [])))) {
      const child = rel ? `${rel}/${name}` : name;
      const st = lstatSync(path.join(dir, ...child.split("/")));
      if (st.isDirectory()) walk(child);
      else if (!st.isFile()) problems.push(`UNEXPECTED_ENTRY:${child}`);
      else if (child !== "evidence-manifest.json" && !listed.has(child))
        problems.push(`UNLISTED:${child}`);
    }
  };
  walk("");
  if (listed.has("plan.json") && existsSync(path.join(dir, "plan.json"))) {
    if (sha256(readFileSync(path.join(dir, "plan.json"))) !== manifest.planDigestSha256) {
      problems.push("PLAN_DIGEST_MISMATCH");
    }
  }
  return problems;
}

export interface HandoffResult {
  readonly decision: "ALLOWED" | "WAIT" | "REFUSED";
  readonly refusals: readonly string[];
  readonly poolId?: string | undefined;
  readonly mintAddress?: string | undefined;
  readonly ageSecNow?: number | undefined;
  readonly ageSource?: string | undefined;
  readonly startWindow?:
    | { readonly opensAtIso: string; readonly closesAtIso: string; readonly status: string }
    | undefined;
  readonly waitMs?: number | undefined;
  readonly pilotOutDir?: string | undefined;
  /** Set only by the watched-evidence handoff. */
  readonly evidenceSource?: "WATCH_EVIDENCE" | undefined;
  /** Watched handoff only: SHA-256 of the sealed manifest bytes that were verified. */
  readonly manifestSha256?: string | undefined;
  readonly evaluatedAtIso: string;
}

/** The identity Stage B receives: canonical, distinct, candidate base / WSOL quote. */
interface HandoffTarget {
  readonly poolId: string;
  readonly mintAddress: string;
  readonly quoteMint: string;
  readonly orientation: string;
  readonly market: { readonly runnerOpenTimeSec: number };
}

function targetIdentityValid(t: HandoffTarget): boolean {
  return (
    isCanonicalSolanaBase58(t.poolId) &&
    isCanonicalSolanaBase58(t.mintAddress) &&
    t.poolId !== t.mintAddress &&
    t.mintAddress !== WSOL_MINT &&
    t.quoteMint === WSOL_MINT &&
    t.orientation === "CANDIDATE_BASE_WSOL_QUOTE"
  );
}

/** The pilot directory must be new and strictly inside the single-candidate evidence root. */
function checkPilotOutput(
  projectRoot: string,
  pilotOutDir: string,
): { problem: string } | { abs: string } {
  const abs = path.resolve(projectRoot, pilotOutDir);
  const root = path.join(projectRoot, ...EVIDENCE_ROOT_SEGMENTS);
  const rel = path.relative(root, abs);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel))
    return { problem: "PILOT_OUTPUT_INVALID" };
  if (existsSync(abs)) return { problem: "PILOT_OUTPUT_EXISTS" };
  return { abs };
}

/**
 * Start window on the runner's own age source (PLANNING ESTIMATE; runtime checks decide). The
 * clock is read here, after every validation, immediately before deciding.
 */
function decideStartWindow(
  t: HandoffTarget,
  projectRoot: string,
  pilotOutAbs: string,
  clock: () => number,
  extra: Pick<HandoffResult, "evidenceSource" | "manifestSha256"> = {},
): HandoffResult {
  const nowMs = clock();
  const evaluatedAtIso = new Date(nowMs).toISOString();
  const openTimeSec = t.market.runnerOpenTimeSec;
  const ageSecNow = Math.floor(nowMs / 1000) - openTimeSec;
  const opensAtMs = (openTimeSec + PLANNING_START_WINDOW.minAgeSec) * 1000;
  const closesAtMs = (openTimeSec + PLANNING_START_WINDOW.maxAgeSec) * 1000;
  const base = {
    poolId: t.poolId,
    mintAddress: t.mintAddress,
    ageSecNow,
    ageSource: "DEXSCREENER_PAIR_CREATED_AT",
    startWindow: {
      opensAtIso: new Date(opensAtMs).toISOString(),
      closesAtIso: new Date(closesAtMs).toISOString(),
      status: PLANNING_START_WINDOW.status,
    },
    pilotOutDir: path.relative(projectRoot, pilotOutAbs).replace(/\\/g, "/"),
    ...extra,
    evaluatedAtIso,
  };
  if (ageSecNow > PLANNING_START_WINDOW.maxAgeSec) {
    return { ...base, decision: "REFUSED", refusals: ["START_WINDOW_EXPIRED"] };
  }
  if (ageSecNow < PLANNING_START_WINDOW.minAgeSec) {
    const waitMs = opensAtMs - nowMs;
    if (waitMs > MAX_WAIT_MS) {
      return { ...base, decision: "REFUSED", refusals: ["START_WINDOW_TOO_FAR_AHEAD"] };
    }
    return { ...base, decision: "WAIT", refusals: ["START_WINDOW_NOT_YET_OPEN"], waitMs };
  }
  return { ...base, decision: "ALLOWED", refusals: [] };
}

const LEDGER_FIELDS = [
  "purpose",
  "lane",
  "jsonRpcId",
  "dispatchedAtMs",
  "completedAtMs",
  "httpStatus",
  "error",
] as const;

/**
 * Validates every response reference BEFORE any indexed response is read, then reads only the
 * canonical, manifest-listed files and checks each against the request ledger. Returns the
 * exchanges or the refusals. Outside, duplicate, unlisted or miscategorised references, missing
 * exchanges, capture failures and inconsistent accounting all refuse.
 */
export function loadVerifiedExchanges(
  dir: string,
): { ok: true; exchanges: PrecheckExchange[] } | { ok: false; refusals: string[] } {
  const fail = (refusals: string[]) => ({ ok: false as const, refusals });
  let manifest: { files?: unknown };
  let index: Record<string, unknown>;
  let ledgerFile: Record<string, unknown>;
  try {
    manifest = readJson(dir, "evidence-manifest.json") as { files?: unknown };
    index = readJson(dir, "request-exchanges.json") as Record<string, unknown>;
    ledgerFile = readJson(dir, "request-ledger.json") as Record<string, unknown>;
  } catch {
    return fail(["INVALID_EVIDENCE:UNREADABLE"]);
  }
  const listed = new Map<string, unknown>();
  for (const f of Array.isArray(manifest.files)
    ? (manifest.files as Record<string, unknown>[])
    : []) {
    if (typeof f?.path === "string") listed.set(f.path, f.category);
  }
  if (!Array.isArray(index.missingExchangeSeqs) || !Array.isArray(index.captureFailures)) {
    return fail(["INVALID_EXCHANGE_REFERENCE:INDEX_MALFORMED"]);
  }
  if (index.missingExchangeSeqs.length > 0) return fail(["EVIDENCE_INCOMPLETE:MISSING_EXCHANGES"]);
  if (index.captureFailures.length > 0) return fail(["EVIDENCE_INCOMPLETE:CAPTURE_FAILURES"]);
  if (!Array.isArray(index.exchanges)) return fail(["INVALID_EXCHANGE_REFERENCE:INDEX_MALFORMED"]);
  const problems: string[] = [];
  const seqs = new Set<number>();
  const files = new Set<string>();
  for (const [i, raw] of (index.exchanges as unknown[]).entries()) {
    const x = (raw ?? {}) as Record<string, unknown>;
    const seq = x.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) {
      problems.push(`INVALID_EXCHANGE_REFERENCE:#${i}:SEQ`);
      continue;
    }
    // The only acceptable reference is the canonical, confined path for that sequence number.
    if (x.file !== precheckExchangePath(seq)) {
      problems.push(`INVALID_EXCHANGE_REFERENCE:#${i}:PATH`);
      continue;
    }
    if (listed.get(x.file) !== "RESPONSE") {
      problems.push(`INVALID_EXCHANGE_REFERENCE:#${i}:NOT_A_LISTED_RESPONSE`);
      continue;
    }
    if (seqs.has(seq) || files.has(x.file)) {
      problems.push(`INVALID_EXCHANGE_REFERENCE:#${i}:DUPLICATE`);
      continue;
    }
    seqs.add(seq);
    files.add(x.file);
  }
  for (const [p, category] of listed) {
    if (category === "RESPONSE" && !files.has(p))
      problems.push(`INVALID_EXCHANGE_REFERENCE:UNINDEXED:${p}`);
  }
  if (problems.length > 0) return fail(problems);

  // Accounting: the ledger and the index name exactly the same requests.
  const ledger = Array.isArray(ledgerFile.ledger)
    ? (ledgerFile.ledger as Record<string, unknown>[])
    : null;
  if (!ledger || ledgerFile.httpAttempts !== ledger.length)
    return fail(["LEDGER_MISMATCH:ACCOUNTING"]);
  const ledgerSeqs = ledger.map((e) => e.seq);
  const indexSeqs = [...seqs].sort((a, b) => a - b);
  if (JSON.stringify(ledgerSeqs) !== JSON.stringify(indexSeqs)) {
    return fail(["LEDGER_MISMATCH:SEQUENCE_SET"]);
  }
  // Only now are the (canonical, listed, verified) response files read.
  const exchanges: PrecheckExchange[] = [];
  for (const seq of indexSeqs) {
    let record: PrecheckExchange;
    try {
      record = readJson(dir, precheckExchangePath(seq)) as PrecheckExchange;
    } catch {
      return fail([`INVALID_EVIDENCE:UNREADABLE:${precheckExchangePath(seq)}`]);
    }
    const entry = ledger.find((e) => e.seq === seq)!;
    if (record.seq !== seq || LEDGER_FIELDS.some((k) => record[k] !== entry[k])) {
      return fail([`LEDGER_MISMATCH:EXCHANGE_${seq}`]);
    }
    exchanges.push(record);
  }
  return { ok: true, exchanges };
}

/** Every pre-Stage-B check, in order; nothing is substituted or retried. */
export function evaluatePilotHandoff(input: {
  readonly projectRoot: string;
  readonly precheckDir: string;
  readonly pilotOutDir: string;
  readonly pinnedCommit: string;
  /** Read only after validation, immediately before deciding (injected for tests). */
  readonly clock: () => number;
  readonly git: GitRunner;
}): HandoffResult {
  const refuse = (refusals: readonly string[]): HandoffResult => ({
    decision: "REFUSED",
    refusals,
    evaluatedAtIso: new Date(input.clock()).toISOString(),
  });
  const pin = checkPin(input.pinnedCommit, input.git);
  if (pin.length > 0) return refuse(pin);

  const precheckDir = path.resolve(input.projectRoot, input.precheckDir);
  if (!existsSync(precheckDir)) return refuse(["PRECHECK_EVIDENCE_MISSING"]);
  const evidence = verifyPrecheckEvidence(precheckDir);
  if (evidence.length > 0) return refuse(evidence.map((p) => `INVALID_EVIDENCE:${p}`));

  const loaded = loadVerifiedExchanges(precheckDir);
  if (!loaded.ok) return refuse(loaded.refusals);
  const exchanges = loaded.exchanges;
  let sealed: PrecheckSelection;
  try {
    sealed = readJson(precheckDir, "selection.json") as PrecheckSelection;
  } catch {
    return refuse(["INVALID_EVIDENCE:UNREADABLE"]);
  }
  if (sealed.outcome !== "TARGET_SELECTED" || !sealed.target) {
    return refuse([`PRECHECK_NO_TARGET:${sealed.outcome}`]);
  }
  const rederived = derivePrecheckSelection(exchanges, { complete: true }).selection;
  if (JSON.stringify(rederived) !== JSON.stringify(sealed)) {
    return refuse(["SELECTION_NOT_REPRODUCIBLE_FROM_SEALED_RESPONSES"]);
  }
  const t = sealed.target;
  if (!targetIdentityValid(t)) return refuse(["TARGET_IDENTITY_INVALID"]);

  const output = checkPilotOutput(input.projectRoot, input.pilotOutDir);
  if ("problem" in output) return refuse([output.problem]);

  return decideStartWindow(t, input.projectRoot, output.abs, input.clock);
}

/**
 * Explicit handoff from sealed WATCH evidence (offline; never selected by format detection).
 *
 * Proceeds only when `verifyWatchEvidence` reports integrity, sufficient completeness, a
 * `REPRODUCED` re-derivation and `selectionConfirmed`, and then uses `confirmedTarget` from that
 * same verification: selection.json is never reopened. Cancellation, run failure, a watch without
 * capture, missing exchanges, redaction limitations and mismatches all refuse. The code pin,
 * canonical identity and orientation, output-directory checks and the 240-760 s planning window
 * on the runner's age source are the same as for the precheck. Returns ALLOWED, WAIT or REFUSED;
 * it never sleeps, retries or executes anything.
 */
export function evaluateWatchedPilotHandoff(input: {
  readonly projectRoot: string;
  /** A sealed watch run directory inside the precheck evidence root. */
  readonly watchEvidenceDir: string;
  readonly pilotOutDir: string;
  readonly pinnedCommit: string;
  /** Read only after verification, immediately before deciding (injected for tests). */
  readonly clock: () => number;
  readonly git: GitRunner;
  /** Test seam only; in use this is always the reviewed `verifyWatchEvidence`. */
  readonly verify?: (dir: string) => WatchEvidenceVerification;
}): HandoffResult {
  const refuse = (refusals: readonly string[]): HandoffResult => ({
    decision: "REFUSED",
    refusals,
    evidenceSource: "WATCH_EVIDENCE",
    evaluatedAtIso: new Date(input.clock()).toISOString(),
  });
  const pin = checkPin(input.pinnedCommit, input.git);
  if (pin.length > 0) return refuse(pin);

  const evidenceRoot = path.join(input.projectRoot, ...PRECHECK_ROOT_SEGMENTS);
  const evidenceDir = path.resolve(input.projectRoot, input.watchEvidenceDir);
  const evidenceRel = path.relative(evidenceRoot, evidenceDir);
  if (evidenceRel === "" || evidenceRel.startsWith("..") || path.isAbsolute(evidenceRel)) {
    return refuse(["WATCH_EVIDENCE_LOCATION_INVALID"]);
  }
  if (!existsSync(evidenceDir)) return refuse(["WATCH_EVIDENCE_MISSING"]);

  const v = (input.verify ?? verifyWatchEvidence)(evidenceDir);
  if (!v.integrity.ok) return refuse(v.integrity.problems.map((p) => `INVALID_EVIDENCE:${p}`));
  const notConfirmed: string[] = [];
  if (!v.completeness.sufficientForSelection) {
    notConfirmed.push(...v.completeness.reasons.map((r) => `WATCH_EVIDENCE_INCOMPLETE:${r}`));
  }
  if (v.rederivation.status !== "REPRODUCED") {
    notConfirmed.push(`WATCH_SELECTION_${v.rederivation.status}`);
  }
  if (!v.verified || !v.selectionConfirmed || v.confirmedTarget === null) {
    notConfirmed.push("WATCH_SELECTION_NOT_CONFIRMED");
  }
  if (notConfirmed.length > 0 || v.confirmedTarget === null) return refuse(notConfirmed);

  // The target and manifest digest of the verified snapshot; nothing is reread from disk.
  const t = v.confirmedTarget;
  if (typeof v.manifestSha256 !== "string" || !SHA256_HEX.test(v.manifestSha256)) {
    return refuse(["WATCH_EVIDENCE_MANIFEST_DIGEST_MISSING"]);
  }
  if (!targetIdentityValid(t)) return refuse(["TARGET_IDENTITY_INVALID"]);
  if (!Number.isSafeInteger(t.market.runnerOpenTimeSec) || t.market.runnerOpenTimeSec <= 0) {
    return refuse(["START_WINDOW_SOURCE_INVALID"]);
  }

  const output = checkPilotOutput(input.projectRoot, input.pilotOutDir);
  if ("problem" in output) return refuse([output.problem]);

  return decideStartWindow(t, input.projectRoot, output.abs, input.clock, {
    evidenceSource: "WATCH_EVIDENCE",
    manifestSha256: v.manifestSha256,
  });
}

/** Handoff exit codes, one per structured decision. */
export const HANDOFF_EXIT_CODES = Object.freeze({ ALLOWED: 0, PIN_OK: 0, REFUSED: 1, WAIT: 2 });

export interface HandoffCliDeps {
  readonly projectRoot?: string | undefined;
  readonly git?: GitRunner | undefined;
  readonly clock?: (() => number) | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

/**
 * The handoff CLI. Prints exactly one JSON line and returns the exit code of its decision:
 * `--pin-only`; or `--precheck-dir` (the reviewed one-shot precheck, unchanged); or
 * `--watch-evidence-dir` (sealed watch evidence). The evidence inputs are mutually exclusive and
 * one is required; nothing is inferred from the evidence format.
 */
export function runHandoffCli(argv: readonly string[], deps: HandoffCliDeps = {}): number {
  const log = deps.log ?? ((line: string) => console.log(line));
  const clock = deps.clock ?? (() => Date.now());
  const refuseInput = (refusal: string): number => {
    log(
      JSON.stringify({
        decision: "REFUSED",
        refusals: [refusal],
        evaluatedAtIso: new Date(clock()).toISOString(),
      }),
    );
    return HANDOFF_EXIT_CODES.REFUSED;
  };
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "pinned-commit": { type: "string" },
      "pin-only": { type: "boolean" },
      "precheck-dir": { type: "string" },
      "watch-evidence-dir": { type: "string" },
      "pilot-out-dir": { type: "string" },
    },
    strict: true,
  });
  const projectRoot = path.resolve(deps.projectRoot ?? findWorkspaceRoot());
  const git = deps.git ?? defaultGit(projectRoot);
  const pinnedCommit = String(values["pinned-commit"] ?? "");
  const precheckDir = values["precheck-dir"];
  const watchDir = values["watch-evidence-dir"];
  if (values["pin-only"] === true) {
    if (
      precheckDir !== undefined ||
      watchDir !== undefined ||
      values["pilot-out-dir"] !== undefined
    ) {
      return refuseInput("HANDOFF_INPUT_CONFLICT:PIN_ONLY_WITH_EVIDENCE");
    }
    const problems = checkPin(pinnedCommit, git);
    log(
      JSON.stringify({
        decision: problems.length === 0 ? "PIN_OK" : "REFUSED",
        refusals: problems,
        evaluatedAtIso: new Date(clock()).toISOString(),
      }),
    );
    return problems.length === 0 ? HANDOFF_EXIT_CODES.PIN_OK : HANDOFF_EXIT_CODES.REFUSED;
  }
  if (precheckDir !== undefined && watchDir !== undefined) {
    return refuseInput("HANDOFF_INPUT_CONFLICT:PRECHECK_AND_WATCH_EVIDENCE");
  }
  if (watchDir !== undefined && (typeof watchDir !== "string" || watchDir === "")) {
    return refuseInput("HANDOFF_INPUT_MISSING:WATCH_EVIDENCE_DIR");
  }
  const pilotOutDir = String(values["pilot-out-dir"] ?? "");
  const result =
    watchDir !== undefined
      ? evaluateWatchedPilotHandoff({
          projectRoot,
          watchEvidenceDir: String(watchDir),
          pilotOutDir,
          pinnedCommit,
          clock,
          git,
        })
      : precheckDir !== undefined
        ? evaluatePilotHandoff({
            projectRoot,
            precheckDir: String(precheckDir),
            pilotOutDir,
            pinnedCommit,
            clock,
            git,
          })
        : null;
  if (result === null) return refuseInput("HANDOFF_INPUT_MISSING:EVIDENCE_DIR");
  log(JSON.stringify(result));
  return HANDOFF_EXIT_CODES[result.decision];
}

if (process.argv[1] && process.argv[1].endsWith("paper-pilot-handoff.ts")) {
  try {
    process.exit(runHandoffCli(process.argv.slice(2)));
  } catch (err) {
    console.log(
      JSON.stringify({
        decision: "REFUSED",
        refusals: [`HANDOFF_ERROR:${err instanceof Error ? err.message : String(err)}`],
      }),
    );
    process.exit(1);
  }
}
