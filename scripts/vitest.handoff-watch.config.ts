import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Explicit offline selection for isolated verification: the runner-pin handoff, the bounded AMM v4
 * watch entry point, the watch collector, the watch candidate validation, the watch evidence
 * sealing and verification, the PowerShell pilot sequence (Windows only; it skips elsewhere), and
 * the Stage B single-candidate diagnostic and its evidence (the pilot's second stage).
 * They inject fake git, scripted fetch, in-memory transports, virtual clocks and stubbed sequence
 * steps; no environment file is loaded (envDir: false) and no glob widens the selection.
 */
export default defineConfig({
  root: fileURLToPath(new URL("../backend/", import.meta.url)),
  envDir: false,
  publicDir: false,
  cacheDir: "../node_modules/.cache/handoff-watch",
  test: {
    include: [
      "src/scripts/paper-pilot-handoff.test.ts",
      "src/scripts/fresh-amm-v4-watch.test.ts",
      "src/candidate-scanner/BoundedAmmV4CreationWatch.test.ts",
      "src/candidate-scanner/AmmV4WatchCandidateValidation.test.ts",
      "src/scripts/fresh-amm-v4-watch-evidence.test.ts",
      "src/scripts/paper-pilot-sequence.test.ts",
      "src/scripts/paper-single-candidate-diagnostic.test.ts",
    ],
    environment: "node",
    watch: false,
    maxWorkers: 1,
    fileParallelism: false,
  },
});
