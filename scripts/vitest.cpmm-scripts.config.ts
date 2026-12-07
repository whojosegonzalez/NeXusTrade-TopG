import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Explicit offline selection for isolated verification: the CPMM active-window composition, evidence,
 * acquisition, history evidence, paper-flow policy, activity check, observation, retrospective, window reconciliation
 * and credential-sanitizer script suites, and the Stage 4a CPMM LP evidence and CPMM paper security
 * context suites, and the shared request-session dispatch deadline guard suite. No glob widens the selection, no environment file is loaded
 * (envDir: false), and the offline guard refuses external requests and real credential-file reads
 * (loopback only).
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
    ],
    setupFiles: [fileURLToPath(new URL("./vitest-offline-guard.setup.mjs", import.meta.url))],
    environment: "node",
    watch: false,
    maxWorkers: 1,
    fileParallelism: false,
  },
});
