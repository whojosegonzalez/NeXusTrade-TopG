import { test } from "node:test";
import assert from "node:assert/strict";
import { runVerification, verificationPlan } from "./verify-isolated.mjs";

test("isolated plan contains exactly the audited suites and no operational command", () => {
  const plan = verificationPlan("tests");
  const vitest = plan.filter((step) => step.args[0].includes("vitest.mjs"));
  assert.deepEqual(
    vitest.map((step) => step.args.at(-1)),
    [
      "backend/vitest.measurement-analysis.config.ts",
      "backend/vitest.h2.config.ts",
      "backend/vitest.h3.config.ts",
      "backend/vitest.h4.config.ts",
      "scripts/vitest.handoff-watch.config.ts",
      "scripts/vitest.cpmm-scripts.config.ts",
      "frontend/vite.config.ts",
    ],
  );
  assert.ok(vitest.every((step) => step.args.slice(1, 3).join(" ") === "run --config"));
  assert.ok(vitest.every((step) => step.args.length === 4));
  const nodeTests = plan.find((step) => step.args[0] === "--test");
  assert.ok(nodeTests?.args.includes("scripts/offline-test-guard.test.mjs"));
  assert.ok(
    plan.every(
      (step) => !step.args.some((arg) => /collect|migrate|reset|terminal|smoke/.test(arg)),
    ),
  );
});
test("the handoff/watch suite is an explicit offline selection with env-file loading disabled", async () => {
  const { default: config } = await import("./vitest.handoff-watch.config.ts");
  assert.equal(config.envDir, false);
  assert.deepEqual(config.test.include, [
    "src/scripts/paper-pilot-handoff.test.ts",
    "src/scripts/fresh-amm-v4-watch.test.ts",
    "src/candidate-scanner/BoundedAmmV4CreationWatch.test.ts",
    "src/candidate-scanner/AmmV4WatchCandidateValidation.test.ts",
    "src/scripts/fresh-amm-v4-watch-evidence.test.ts",
    "src/scripts/paper-pilot-sequence.test.ts",
    "src/scripts/paper-single-candidate-diagnostic.test.ts",
  ]);
  assert.ok(config.test.include.every((p) => !/[*?{}[\]]/.test(p)));
  assert.equal(config.test.watch, false);
  assert.match(config.root.replaceAll("\\", "/"), /\/backend\/$/);
  const typecheck = verificationPlan("static").find((step) =>
    step.args.includes("backend/vitest.h4.config.ts"),
  );
  assert.ok(typecheck?.args.includes("scripts/vitest.handoff-watch.config.ts"));
});
test("the CPMM script suites are an explicit, guarded offline selection with env-file loading disabled", async () => {
  const { default: config } = await import("./vitest.cpmm-scripts.config.ts");
  assert.equal(config.envDir, false);
  assert.deepEqual(config.test.include, [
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
  ]);
  assert.ok(config.test.include.every((p) => !/[*?{}[\]]/.test(p)));
  assert.equal(config.test.setupFiles.length, 1);
  assert.match(
    config.test.setupFiles[0].replaceAll("\\", "/"),
    /\/scripts\/vitest-offline-guard\.setup\.mjs$/,
  );
  assert.equal(config.test.watch, false);
  const typecheck = verificationPlan("static").find((step) =>
    step.args.includes("backend/vitest.h4.config.ts"),
  );
  assert.ok(typecheck?.args.includes("scripts/vitest.cpmm-scripts.config.ts"));
});
test("the frontend suites run under the offline guard with the frontend pinned as root", async () => {
  const { default: config } = await import("../frontend/vite.config.ts");
  // The config's own root, not the working directory: the repo root's .env stays out of reach.
  assert.match(config.test.root.replaceAll("\\", "/"), /\/frontend$/);
  assert.equal(config.test.environment, "jsdom");
  assert.equal(config.test.setupFiles.length, 2);
  assert.match(
    config.test.setupFiles[0].replaceAll("\\", "/"),
    /\/scripts\/vitest-offline-guard\.setup\.mjs$/,
  );
  assert.equal(config.test.setupFiles[1], "./src/setupTests.ts");
  const typecheck = verificationPlan("static").filter((step) => step.args.includes("-p"));
  assert.deepEqual(
    typecheck.map((step) => step.args[step.args.indexOf("-p") + 1]),
    [
      "backend/tsconfig.json",
      "shared/tsconfig.json",
      "frontend/tsconfig.app.json",
      "frontend/tsconfig.node.json",
    ],
  );
});
test("the frontend config loads no env files under Vitest, and still does for the dev server", async () => {
  const saved = process.env.VITEST;
  try {
    // Separate module instances: the config reads process.env.VITEST when it is evaluated.
    process.env.VITEST = "true";
    const { default: underVitest } = await import("../frontend/vite.config.ts?under-vitest");
    assert.equal(underVitest.envDir, false);
    delete process.env.VITEST;
    const { default: devServer } = await import("../frontend/vite.config.ts?dev-server");
    assert.ok(!("envDir" in devServer));
  } finally {
    if (saved === undefined) delete process.env.VITEST;
    else process.env.VITEST = saved;
  }
});
test("first child failure stops subsequent commands with nonzero status", () => {
  let count = 0;
  assert.equal(
    runVerification(
      "all",
      (_command, _args, options) => {
        count++;
        assert.equal(options.shell, false);
        assert.match(options.env.TEMP, /isolated$/);
        return { status: 7 };
      },
      () => undefined,
    ),
    7,
  );
  assert.equal(count, 1);
});
test("spawn errors and signals fail closed", () => {
  assert.equal(
    runVerification(
      "tests",
      () => ({ error: new Error("synthetic") }),
      () => undefined,
    ),
    1,
  );
  assert.equal(
    runVerification(
      "tests",
      () => ({ signal: "SIGTERM", status: null }),
      () => undefined,
    ),
    1,
  );
});
test("invalid modes fail before execution", () => {
  assert.throws(() => verificationPlan("unsafe"), /INVALID_MODE/);
});
