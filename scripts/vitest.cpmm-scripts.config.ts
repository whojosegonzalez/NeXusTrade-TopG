import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Explicit offline selection for isolated verification: the CPMM active-window composition, evidence,
 * acquisition, history evidence, paper-flow policy, activity check, observation, retrospective, window reconciliation
 * and credential-sanitizer script suites, and the Stage 4a CPMM LP evidence and CPMM paper security
 * context suites, and the shared request-session dispatch deadline guard suite, and the V5 offline
 * foundation's synthetic suites (the request-session V4 baseline and dispatch window, the history
 * retrieval scheduler, bundle and verifier, and the V5 paired harness), and the Step 8 paper evidence
 * handoff's suites (core, gates, measurements and the credential-free CLI, synthetic; and its
 * sealed-bundle suite), and the V4-R4 sealed-results golden (O10). The sealed-bundle suite and the
 * golden read retained evidence read-only and are skipped unless V4_SEALED_RESULTS_PROJECT_ROOT is
 * set. No glob widens the selection, no environment file is loaded (envDir: false), and the offline
 * guard refuses external requests and real credential-file reads (loopback only).
 */
export default defineConfig({
  root: fileURLToPath(new URL("../backend/", import.meta.url)),
  envDir: false,
  publicDir: false,
  cacheDir: "../node_modules/.cache/cpmm-scripts",
  test: {
    include: [
      "src/scripts/cpmm-active-window-composition.test.ts",
      "src/scripts/cpmm-active-window-result-evidence.test.ts",
      "src/scripts/cpmm-active-window.test.ts",
      "src/scripts/cpmm-pool-acquisition-evidence.test.ts",
      "src/scripts/cpmm-history-evidence.test.ts",
      "src/scripts/cpmm-paper-flow-policy.test.ts",
      "src/scripts/cpmm-pool-activity-check.test.ts",
      "src/scripts/cpmm-pool-observation-evidence.test.ts",
      "src/scripts/cpmm-pool-observation-run.test.ts",
      "src/scripts/cpmm-pool-observation.test.ts",
      "src/scripts/cpmm-retrospective-transaction.test.ts",
      "src/scripts/cpmm-window-reconciliation.test.ts",
      "src/scripts/evidence-credential-sanitizer.test.ts",
      "src/scripts/cpmm-lp-screen.test.ts",
      "src/candidate-scanner/PaperRequestSession.test.ts",
      "src/candidate-scanner/RaydiumCpmmLpEvidence.test.ts",
      "src/candidate-scanner/CpmmPaperSecurityContext.test.ts",
      "src/scripts/cpmm-security-evidence.test.ts",
      "src/candidate-scanner/PaperRequestSession.v4-baseline.test.ts",
      "src/candidate-scanner/PaperRequestSession.dispatch-window.test.ts",
      "src/candidate-scanner/CpmmHistoryRetrievalScheduler.test.ts",
      "src/scripts/cpmm-history-retrieval-evidence.test.ts",
      "src/scripts/cpmm-history-retrieval-verification.test.ts",
      "src/scripts/cpmm-active-window-v5-paired.test.ts",
      "src/scripts/cpmm-paper-evidence-handoff-core.test.ts",
      "src/scripts/cpmm-paper-evidence-handoff-gates.test.ts",
      "src/scripts/cpmm-paper-evidence-handoff-measurements.test.ts",
      "src/scripts/cpmm-paper-evidence-handoff.test.ts",
      "src/scripts/cpmm-paper-evidence-handoff-sealed.test.ts",
      "src/scripts/cpmm-active-window-v4-sealed-goldens.test.ts",
    ],
    setupFiles: [fileURLToPath(new URL("./vitest-offline-guard.setup.mjs", import.meta.url))],
    environment: "node",
    watch: false,
    maxWorkers: 1,
    fileParallelism: false,
  },
});
