/**
 * Wrapper orchestration (offline): `Invoke-PilotSequence` from scripts/paper-pilot-sequence.core.ps1
 * runs in Windows PowerShell 5.1 against STUBBED hooks only. Every child (pin check, dry runs,
 * discovery, handoffs, Stage B, verifications), the wait, the wallet hash and path checks are
 * scripted per scenario, so no real watch, precheck, handoff or Stage B path is ever launched.
 * The driver is passed as an encoded command (no script file is executed) and loads the core from
 * its text.
 * The entry script is only parsed (its parameter sets), never run.
 * Clock checks (four-hour policy) are stubbed too: no time server is ever queried; each scripted
 * answer is a synthetic w32tm result judged by the core's pure parser.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const CORE = fileURLToPath(
  new URL("../../../scripts/paper-pilot-sequence.core.ps1", import.meta.url),
);
const ENTRY = fileURLToPath(new URL("../../../scripts/paper-pilot-sequence.ps1", import.meta.url));

const PINNED = "a".repeat(40);
const WATCH_DIR = "data/research/prechecks/watch-run-01";
const PRECHECK_DIR = "data/research/prechecks/precheck-run-01";
const PILOT = "data/research/single-candidate/pilot-01";
const WALLET = "7F2C2353AC2F62CAC1BB98703742AB19C74AC5521635AF6F49BBE777AD020ED9";
const POOL = "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2";
const MINT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
const OTHER = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const MANIFEST = "b".repeat(64);
const SCRIPTS = {
  Handoff: "backend/src/scripts/paper-pilot-handoff.ts",
  Precheck: "backend/src/scripts/fresh-amm-v4-precheck.ts",
  Watch: "backend/src/scripts/fresh-amm-v4-watch.ts",
  Runner: "backend/src/scripts/paper-single-candidate-diagnostic.ts",
};

type Step =
  | "PIN"
  | "DISCOVERY_DRY_RUN"
  | "DISCOVERY_LIVE"
  | "HANDOFF_FIRST"
  | "STAGE_B_DRY_RUN"
  | "HANDOFF_FINAL"
  | "STAGE_B_LIVE"
  | "STAGE_B_VERIFY"
  | "WATCH_VERIFY";
type ChildAnswer = { code: number; output: string } | { stop: true } | { none: true };

interface Scenario {
  name: string;
  mode?: "WATCH" | "PRECHECK";
  execute?: boolean;
  existing?: string[];
  wallet?: string[];
  children?: Partial<Record<Step, ChildAnswer>>;
  waitStops?: boolean;
  cancelAfter?: string;
  /** Four-hour policy: the watch policy, the clock server and the scripted clock answers in order. */
  watchPolicy?: string;
  clockServer?: string | null;
  clock?: ClockAnswer[];
  noClockHook?: boolean;
}
type ClockAnswer = { code: number; output: string } | { none: true };

interface Outcome {
  name: string;
  result: {
    Outcome: string;
    Failure: string | null;
    CheckFailures: string[];
    PoolId: string | null;
    MintAddress: string | null;
    ManifestSha256: string | null;
    Steps: string[];
  };
  calls: { step: string; args: string[] }[];
  waits: number[];
  logs: string[];
}

// ---------------------------------------------------------------------------------------------
// Scripted child answers
// ---------------------------------------------------------------------------------------------

const ok = (output = "SYNTHETIC ok"): ChildAnswer => ({ code: 0, output });
const exit = (code: number, output = "SYNTHETIC"): ChildAnswer => ({ code, output });
const pinOk: ChildAnswer = ok(JSON.stringify({ decision: "PIN_OK", refusals: [] }));
const decision = (
  d: Record<string, unknown>,
  o: { mode?: "WATCH" | "PRECHECK"; code?: number } = {},
): ChildAnswer => {
  const base: Record<string, unknown> = {
    refusals: [],
    poolId: POOL,
    mintAddress: MINT,
    pilotOutDir: PILOT,
    ageSecNow: 300,
    ageSource: "DEXSCREENER_PAIR_CREATED_AT",
    evaluatedAtIso: "2026-11-15T00:00:00.000Z",
    ...((o.mode ?? "WATCH") === "WATCH"
      ? { evidenceSource: "WATCH_EVIDENCE", manifestSha256: MANIFEST }
      : {}),
  };
  const merged = { ...base, ...d };
  const code = o.code ?? (merged.decision === "ALLOWED" ? 0 : merged.decision === "WAIT" ? 2 : 1);
  return { code, output: JSON.stringify(merged) };
};
const allowed = (d: Record<string, unknown> = {}, mode: "WATCH" | "PRECHECK" = "WATCH") =>
  decision({ decision: "ALLOWED", ...d }, { mode });
const wait = (waitMs: number) =>
  decision({ decision: "WAIT", refusals: ["START_WINDOW_NOT_YET_OPEN"], waitMs });
const refused = (refusal: string) =>
  ({
    code: 1,
    output: JSON.stringify({ decision: "REFUSED", refusals: [refusal], evaluatedAtIso: "x" }),
  }) as ChildAnswer;

const happy = (mode: "WATCH" | "PRECHECK" = "WATCH"): Partial<Record<Step, ChildAnswer>> => ({
  PIN: pinOk,
  DISCOVERY_DRY_RUN: ok("[DRY_RUN] plan"),
  DISCOVERY_LIVE: ok("[LIVE] sealed"),
  HANDOFF_FIRST: allowed({}, mode),
  STAGE_B_DRY_RUN: ok("[DRY_RUN] runner plan"),
  HANDOFF_FINAL: allowed({}, mode),
  STAGE_B_LIVE: ok("[LIVE] runner"),
  STAGE_B_VERIFY: ok("[VERIFY] ok"),
  WATCH_VERIFY: ok("[VERIFY] Integrity: OK"),
});
const withChildren = (over: Partial<Record<Step, ChildAnswer>>, mode?: "WATCH" | "PRECHECK") => ({
  ...happy(mode),
  ...over,
});

// Synthetic w32tm /stripchart /samples:1 results (the shape the clock-check README records).
const W32TM_HEAD =
  "Tracking time.example.invalid [192.0.2.1:123].\nCollecting 1 samples.\nThe current time is 12/12/2026 10:00:00.";
const sample = (delay: string, offset: string, code = 0): ClockAnswer => ({
  code,
  output: `${W32TM_HEAD}\n10:00:00, d:${delay}s o:${offset}s  [                 *                 ]`,
});
const CLOCK_PASS = sample("+00.0400000", "+00.1200000");
const CLOCK_FAIL = sample("+00.0400000", "+02.5000000");
const CLOCK_BAND = sample("+00.1000000", "-00.9800000");
const CLOCK_ERROR: ClockAnswer = {
  code: 0,
  output: `${W32TM_HEAD}\n10:00:00, error: 0x800705B4`,
};
/** Parser cases: [label, answer, expected status]. */
const CLOCK_CASES: [string, ClockAnswer, "PASS" | "FAIL" | "INCONCLUSIVE"][] = [
  ["small offset", CLOCK_PASS, "PASS"],
  ["negative offset inside the tolerance", sample("+00.0400000", "-00.9000000"), "PASS"],
  ["exactly at the tolerance", sample("+01.0000000", "+00.5000000"), "PASS"],
  ["offset beyond the tolerance", CLOCK_FAIL, "FAIL"],
  ["negative offset beyond the tolerance", sample("+00.0400000", "-01.2000000"), "FAIL"],
  ["delay straddles the tolerance", CLOCK_BAND, "INCONCLUSIVE"],
  ["error line", CLOCK_ERROR, "INCONCLUSIVE"],
  ["non-zero exit with a sample", sample("+00.0400000", "+00.1200000", 1), "INCONCLUSIVE"],
  [
    "two samples",
    {
      code: 0,
      output: `${(CLOCK_PASS as { output: string }).output}\n10:00:02, d:+00.0400000s o:+00.1200000s`,
    },
    "INCONCLUSIVE",
  ],
  ["no sample", { code: 0, output: W32TM_HEAD }, "INCONCLUSIVE"],
  ["comma decimals", sample("+00,0400000", "+00,1200000"), "INCONCLUSIVE"],
  ["empty output", { code: 0, output: "" }, "INCONCLUSIVE"],
];

// ---------------------------------------------------------------------------------------------
// The PowerShell driver (stubs only)
// ---------------------------------------------------------------------------------------------

const DRIVER = String.raw`
$ErrorActionPreference = 'Stop'
. ([scriptblock]::Create([IO.File]::ReadAllText($env:PILOT_CORE)))
$scenarios = [IO.File]::ReadAllText($env:PILOT_SCENARIOS) | ConvertFrom-Json
$out = New-Object System.Collections.ArrayList
foreach ($sc in $scenarios) {
  $calls = New-Object System.Collections.ArrayList
  $waits = New-Object System.Collections.ArrayList
  $logs = New-Object System.Collections.ArrayList
  $walletIndex = @{ i = 0 }
  $prop = { param($o, $n) $p = $o.PSObject.Properties[$n]; if ($null -eq $p) { $null } else { $p.Value } }
  $hooks = @{
    RunChild = {
      param($Step, [string[]]$Arguments)
      [void]$calls.Add(@{ step = $Step; args = @($Arguments) })
      $a = & $prop $sc.children $Step
      if ($null -eq $a) { return @{ Code = 99; Output = 'UNSCRIPTED' } }
      if ($null -ne (& $prop $a 'stop')) { throw (New-Object System.OperationCanceledException "SYNTHETIC operator cancellation") }
      if ($null -ne (& $prop $a 'none')) { return $null }
      return @{ Code = [int]$a.code; Output = [string]$a.output }
    }
    Wait = {
      param([long]$Ms)
      [void]$waits.Add($Ms)
      if ($sc.waitStops) { throw (New-Object System.OperationCanceledException "SYNTHETIC operator cancellation") }
    }
    WalletHash = {
      $w = @($sc.wallet)
      $v = $w[[Math]::Min($walletIndex.i, $w.Count - 1)]
      $walletIndex.i++
      return $v
    }
    PathExists = { param($Path) @($sc.existing) -contains $Path }
    IsCancelled = {
      $after = & $prop $sc 'cancelAfter'
      if ($null -eq $after) { return $false }
      return @($calls | ForEach-Object { $_.step }) -contains $after -or ($after -eq 'WAIT' -and $waits.Count -gt 0)
    }
    Log = { param($Line) [void]$logs.Add([string]$Line) }
  }
  $clockIndex = @{ i = 0 }
  if (-not $sc.noClockHook) {
    $hooks.ClockCheck = {
      param([string]$Server)
      [void]$calls.Add(@{ step = 'CLOCK'; args = @($Server) })
      $answers = @($sc.clock)
      if ($clockIndex.i -ge $answers.Count) { return @{ Code = 99; Output = 'UNSCRIPTED' } }
      $a = $answers[$clockIndex.i]
      $clockIndex.i++
      if ($null -ne (& $prop $a 'none')) { return $null }
      return @{ Code = [int]$a.code; Output = [string]$a.output }
    }
  }
  $config = @{
    Mode = $sc.mode; PinnedCommit = $sc.pinned; EvidenceOutDir = $sc.evidence; PilotOutDir = $sc.pilot
    Execute = [bool]$sc.execute; WalletSha256 = $sc.expectedWallet
    Scripts = @{ Handoff = $sc.scripts.Handoff; Precheck = $sc.scripts.Precheck; Watch = $sc.scripts.Watch; Runner = $sc.scripts.Runner }
  }
  if ($null -ne (& $prop $sc 'watchPolicy')) { $config.WatchPolicy = [string]$sc.watchPolicy }
  if ($null -ne (& $prop $sc 'clockServer')) { $config.ClockServer = [string]$sc.clockServer }
  try { $r = Invoke-PilotSequence -Config $config -Hooks $hooks } catch { $r = @{ Outcome = 'DRIVER_ERROR'; Failure = ($_.Exception.Message + ' ' + $_.InvocationInfo.PositionMessage); CheckFailures = @(); Steps = @() } }
  [void]$out.Add(@{ name = $sc.name; result = $r; calls = @($calls); waits = @($waits); logs = @($logs) })
}
# The entry script's parameters (parsed only; never run).
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:PILOT_ENTRY, [ref]$tokens, [ref]$errors)
$params = @($ast.ParamBlock.Parameters | ForEach-Object {
  $p = $_
  $attrs = @($p.Attributes | Where-Object { $_.TypeName.Name -eq 'Parameter' })
  @{
    name = $p.Name.VariablePath.UserPath
    sets = @($attrs | ForEach-Object { @($_.NamedArguments | Where-Object { $_.ArgumentName -eq 'ParameterSetName' } | ForEach-Object { $_.Argument.Value }) })
    mandatory = @($attrs | ForEach-Object { @($_.NamedArguments | Where-Object { $_.ArgumentName -eq 'Mandatory' }) }).Count -gt 0
    validateSet = @($p.Attributes | Where-Object { $_.TypeName.Name -eq 'ValidateSet' } | ForEach-Object { @($_.PositionalArguments | ForEach-Object { $_.Value }) })
    default = $(if ($null -ne $p.DefaultValue) { $p.DefaultValue.Extent.Text } else { $null })
  }
})
# The clock-sample parser on synthetic w32tm results (pure; nothing is queried).
$clockParse = @()
if ($env:PILOT_CLOCK_CASES) {
  $clockParse = @(([IO.File]::ReadAllText($env:PILOT_CLOCK_CASES) | ConvertFrom-Json) | ForEach-Object {
    $c = ConvertFrom-PilotClockSample -Result @{ Code = [int]$_.code; Output = [string]$_.output }
    @{ label = $_.label; status = $c.Status; offset = $c.OffsetSec; delay = $c.DelaySec; reason = $c.Reason }
  })
}
$coreErrors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($env:PILOT_CORE, [ref]$tokens, [ref]$coreErrors)
$report = @{
  scenarios = @($out); entryParseErrors = @($errors).Count; coreParseErrors = @($coreErrors).Count
  clockParse = @($clockParse)
  entryParams = $params; defaultSet = [string]($ast.ParamBlock.Attributes | Where-Object { $_.TypeName.Name -eq 'CmdletBinding' } | ForEach-Object { $_.NamedArguments | Where-Object { $_.ArgumentName -eq 'DefaultParameterSetName' } | ForEach-Object { $_.Argument.Value } })
}
Write-Output ('PILOT_SEQUENCE_TEST_REPORT ' + ($report | ConvertTo-Json -Depth 10 -Compress))
`;

/**
 * A genuine PowerShell pipeline stop: a real `PipelineStoppedException` thrown from a stubbed hook,
 * so catch blocks are skipped and only finally blocks run (as when Ctrl+C stops the wrapper). It
 * does not deliver a console Ctrl+C to any native child. Configured through the environment:
 * where to stop, the discovery exit code, the final wallet hash and the watch verification code.
 */
const STOP_DRIVER = String.raw`
$ErrorActionPreference = 'Stop'
. ([scriptblock]::Create([IO.File]::ReadAllText($env:PILOT_CORE)))
$calls = New-Object System.Collections.ArrayList
$logs = New-Object System.Collections.ArrayList
$wallet = @{ n = 0 }
$hooks = @{
  RunChild = {
    param($Step, [string[]]$Arguments)
    [void]$calls.Add($Step)
    if ($Step -eq $env:PILOT_STOP_AT) { throw (New-Object System.Management.Automation.PipelineStoppedException) }
    if ($Step -eq 'PIN') { return @{ Code = 0; Output = '{"decision":"PIN_OK","refusals":[]}' } }
    if ($Step -eq 'DISCOVERY_LIVE') { return @{ Code = [int]$env:PILOT_LIVE_CODE; Output = 'SYNTHETIC watch' } }
    if ($Step -eq 'WATCH_VERIFY') { return @{ Code = [int]$env:PILOT_WATCH_VERIFY_CODE; Output = 'SYNTHETIC verify' } }
    return @{ Code = 0; Output = 'SYNTHETIC' }
  }
  Wait = { param([long]$Ms) [void]$calls.Add('WAIT') }
  WalletHash = {
    [void]$calls.Add('WALLET')
    $wallet.n++
    if ($wallet.n -eq 1) { 'W' } else { $env:PILOT_FINAL_WALLET }
  }
  PathExists = { param($Path) $false }
  IsCancelled = { $false }
  Log = { param($Line) [void]$logs.Add([string]$Line) }
}
$config = @{
  Mode = 'WATCH'; PinnedCommit = ('a' * 40); EvidenceOutDir = 'data/research/prechecks/w'
  PilotOutDir = 'data/research/single-candidate/p'; Execute = $true; WalletSha256 = 'W'
  Scripts = @{ Handoff = 'h.ts'; Precheck = 'p.ts'; Watch = 'w.ts'; Runner = 'r.ts' }
}
try {
  $r = Invoke-PilotSequence -Config $config -Hooks $hooks
  [IO.File]::WriteAllText($env:PILOT_REPORT, 'RETURNED' + [char]10)
} finally {
  [IO.File]::AppendAllText($env:PILOT_REPORT, ('CALLS ' + ($calls -join ',')) + [char]10 + ($logs -join [char]10))
}
`;

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

const MALFORMED: [string, ChildAnswer][] = [
  [
    "two lines",
    {
      code: 0,
      output: `${(allowed() as { output: string }).output}\n${(allowed() as { output: string }).output}`,
    },
  ],
  [
    "noise before JSON",
    { code: 0, output: `SYNTHETIC noise\n${(allowed() as { output: string }).output}` },
  ],
  ["not JSON", { code: 0, output: "ALLOWED pool " + POOL }],
  ["JSON array", { code: 0, output: "[1]" }],
  ["ALLOWED with exit 2", decision({ decision: "ALLOWED" }, { code: 2 })],
  [
    "REFUSED with exit 0",
    { code: 0, output: JSON.stringify({ decision: "REFUSED", refusals: ["X"] }) },
  ],
  ["unknown decision", { code: 0, output: JSON.stringify({ decision: "MAYBE", refusals: [] }) }],
  ["PIN_OK as a handoff decision", pinOk],
  ["missing manifest digest", allowed({ manifestSha256: undefined })],
  ["manifest digest not hex", allowed({ manifestSha256: "Z".repeat(64) })],
  ["wrong evidence source", allowed({ evidenceSource: "PRECHECK" })],
  ["other pilot directory", allowed({ pilotOutDir: "data/research/single-candidate/other" })],
  ["pool equals mint", allowed({ poolId: MINT })],
  ["pool not base58", allowed({ poolId: "0OIl" + POOL.slice(4) })],
  ["missing refusals", { code: 0, output: JSON.stringify({ decision: "ALLOWED", poolId: POOL }) }],
  ["ALLOWED with refusals", allowed({ refusals: ["X"] })],
  ["WAIT beyond 240 s", wait(300_000)],
  ["WAIT not an integer", wait(1.5)],
  ["WAIT with a different reason", decision({ decision: "WAIT", refusals: ["X"], waitMs: 1000 })],
];

function scenarios(): Scenario[] {
  const list: Scenario[] = [
    { name: "inert watch", execute: false, children: happy() },
    { name: "inert precheck", mode: "PRECHECK", execute: false, children: happy("PRECHECK") },
    { name: "inert existing evidence", execute: false, existing: [WATCH_DIR], children: happy() },
    { name: "inert existing pilot", execute: false, existing: [PILOT], children: happy() },
    {
      name: "inert dry run fails",
      execute: false,
      children: withChildren({ DISCOVERY_DRY_RUN: exit(1) }),
    },
    { name: "pin refused", children: withChildren({ PIN: refused("RELEVANT_FILES_DIRTY") }) },
    {
      name: "pin malformed",
      children: withChildren({
        PIN: { code: 0, output: JSON.stringify({ decision: "REFUSED", refusals: ["X"] }) },
      }),
    },
    { name: "success", children: happy() },
    { name: "success precheck", mode: "PRECHECK", children: happy("PRECHECK") },
    { name: "wait then allowed", children: withChildren({ HANDOFF_FIRST: wait(120_000) }) },
    { name: "wait at the final check", children: withChildren({ HANDOFF_FINAL: wait(1_000) }) },
    {
      name: "expired at the first check",
      children: withChildren({ HANDOFF_FIRST: refused("START_WINDOW_EXPIRED") }),
    },
    {
      name: "expired at the final check",
      children: withChildren({ HANDOFF_FINAL: refused("START_WINDOW_EXPIRED") }),
    },
    { name: "watch not confirmed (exit 3)", children: withChildren({ DISCOVERY_LIVE: exit(3) }) },
    {
      name: "watch seal failure with failing evidence check",
      children: withChildren({ DISCOVERY_LIVE: exit(5), WATCH_VERIFY: exit(4) }),
    },
    {
      name: "watch child returns nothing",
      children: withChildren({ DISCOVERY_LIVE: { none: true } }),
    },
    { name: "cancel during the watch", children: withChildren({ DISCOVERY_LIVE: { stop: true } }) },
    {
      name: "cancel during the wait",
      waitStops: true,
      children: withChildren({ HANDOFF_FIRST: wait(5_000) }),
    },
    {
      name: "cancel observed after the wait",
      cancelAfter: "WAIT",
      children: withChildren({ HANDOFF_FIRST: wait(5_000) }),
    },
    {
      name: "cancel observed after the first handoff",
      cancelAfter: "HANDOFF_FIRST",
      children: happy(),
    },
    {
      name: "cancel observed after the Stage B dry run",
      cancelAfter: "STAGE_B_DRY_RUN",
      children: happy(),
    },
    {
      name: "cancel during the final handoff",
      children: withChildren({ HANDOFF_FINAL: { stop: true } }),
    },
    {
      name: "cancel observed after the final handoff",
      cancelAfter: "HANDOFF_FINAL",
      children: happy(),
    },
    { name: "cancel during Stage B", children: withChildren({ STAGE_B_LIVE: { stop: true } }) },
    {
      name: "identity changed",
      children: withChildren({ HANDOFF_FINAL: allowed({ poolId: OTHER }) }),
    },
    {
      name: "mint changed",
      children: withChildren({ HANDOFF_FINAL: allowed({ mintAddress: OTHER }) }),
    },
    {
      name: "manifest changed",
      children: withChildren({ HANDOFF_FINAL: allowed({ manifestSha256: "c".repeat(64) }) }),
    },
    {
      name: "precheck decision with watch fields",
      mode: "PRECHECK",
      children: withChildren(
        { HANDOFF_FIRST: allowed({ manifestSha256: MANIFEST }, "WATCH") },
        "PRECHECK",
      ),
    },
    { name: "Stage B dry run fails", children: withChildren({ STAGE_B_DRY_RUN: exit(1) }) },
    {
      name: "Stage B fails",
      children: withChildren({ STAGE_B_LIVE: exit(1), STAGE_B_VERIFY: exit(1) }),
    },
    { name: "final verification fails", children: withChildren({ STAGE_B_VERIFY: exit(1) }) },
    { name: "final wallet changed", wallet: [WALLET, "0".repeat(64)], children: happy() },
    { name: "wallet changed before discovery", wallet: ["0".repeat(64)], children: happy() },
    {
      name: "final checks fail after an earlier failure",
      wallet: [WALLET, "0".repeat(64)],
      children: withChildren({
        HANDOFF_FIRST: refused("START_WINDOW_EXPIRED"),
        WATCH_VERIFY: exit(4),
      }),
    },
  ];
  // The four-hour policy: --policy 4h and the two clock checks (stubbed answers only).
  const fourHour = (s: Scenario): Scenario => ({
    watchPolicy: "4h",
    clockServer: "time.example.invalid",
    ...s,
  });
  list.push(
    fourHour({ name: "4h inert", execute: false, children: happy() }),
    fourHour({ name: "4h success", clock: [CLOCK_PASS, CLOCK_PASS], children: happy() }),
    fourHour({
      name: "4h wait then allowed",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ HANDOFF_FIRST: wait(200_000) }),
    }),
    fourHour({ name: "4h preflight fails", clock: [CLOCK_FAIL], children: happy() }),
    fourHour({ name: "4h preflight error", clock: [CLOCK_ERROR], children: happy() }),
    fourHour({ name: "4h preflight returns nothing", clock: [{ none: true }], children: happy() }),
    fourHour({
      name: "4h watch not confirmed (exit 3)",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ DISCOVERY_LIVE: exit(3) }),
    }),
    fourHour({ name: "4h recheck fails", clock: [CLOCK_PASS, CLOCK_FAIL], children: happy() }),
    fourHour({
      name: "4h recheck inconclusive",
      clock: [CLOCK_PASS, CLOCK_BAND],
      children: happy(),
    }),
    fourHour({
      name: "4h handoff expired after the recheck",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ HANDOFF_FIRST: refused("START_WINDOW_EXPIRED") }),
    }),
    fourHour({
      name: "4h cancel before the recheck",
      clock: [CLOCK_PASS, CLOCK_PASS],
      cancelAfter: "DISCOVERY_LIVE",
      children: happy(),
    }),
    fourHour({
      name: "4h in precheck mode",
      mode: "PRECHECK",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: happy("PRECHECK"),
    }),
    fourHour({
      name: "4h without a clock server",
      clockServer: null,
      clock: [CLOCK_PASS],
      children: happy(),
    }),
    fourHour({ name: "4h without a clock hook", noClockHook: true, children: happy() }),
    fourHour({ name: "unknown watch policy", watchPolicy: "2h", children: happy() }),
    { name: "15m explicit", watchPolicy: "15m", clock: [CLOCK_FAIL], children: happy() },
  );
  // The one-reconnect four-hour policy: --policy 4h-r1 and the same two clock checks.
  const reconnect = (s: Scenario): Scenario => fourHour({ ...s, watchPolicy: "4h-r1" });
  list.push(
    reconnect({ name: "4h-r1 inert", execute: false, children: happy() }),
    reconnect({ name: "4h-r1 success", clock: [CLOCK_PASS, CLOCK_PASS], children: happy() }),
    reconnect({ name: "4h-r1 preflight fails", clock: [CLOCK_FAIL], children: happy() }),
    reconnect({
      name: "4h-r1 watch not confirmed (exit 3)",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ DISCOVERY_LIVE: exit(3) }),
    }),
    reconnect({
      name: "4h-r1 recheck fails",
      clock: [CLOCK_PASS, CLOCK_FAIL],
      children: happy(),
    }),
    reconnect({
      name: "4h-r1 in precheck mode",
      mode: "PRECHECK",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: happy("PRECHECK"),
    }),
    reconnect({
      name: "4h-r1 without a clock server",
      clockServer: null,
      clock: [CLOCK_PASS],
      children: happy(),
    }),
  );
  // The delayed-market policy: --policy 4h-r1-m210 and the same two clock checks.
  const delayed = (s: Scenario): Scenario => fourHour({ ...s, watchPolicy: "4h-r1-m210" });
  list.push(
    delayed({ name: "4h-r1-m210 inert", execute: false, children: happy() }),
    delayed({ name: "4h-r1-m210 success", clock: [CLOCK_PASS, CLOCK_PASS], children: happy() }),
    delayed({ name: "4h-r1-m210 preflight fails", clock: [CLOCK_FAIL], children: happy() }),
    delayed({
      name: "4h-r1-m210 watch not confirmed (exit 3)",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ DISCOVERY_LIVE: exit(3) }),
    }),
    delayed({
      name: "4h-r1-m210 recheck fails",
      clock: [CLOCK_PASS, CLOCK_FAIL],
      children: happy(),
    }),
    delayed({
      name: "4h-r1-m210 in precheck mode",
      mode: "PRECHECK",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: happy("PRECHECK"),
    }),
    delayed({
      name: "4h-r1-m210 without a clock server",
      clockServer: null,
      clock: [CLOCK_PASS],
      children: happy(),
    }),
  );
  // The eight-hour delayed-market policy: --policy 8h-r1-m210 and the same two clock checks.
  const eightHour = (s: Scenario): Scenario => fourHour({ ...s, watchPolicy: "8h-r1-m210" });
  list.push(
    eightHour({ name: "8h-r1-m210 inert", execute: false, children: happy() }),
    eightHour({ name: "8h-r1-m210 success", clock: [CLOCK_PASS, CLOCK_PASS], children: happy() }),
    eightHour({
      name: "8h-r1-m210 wait then allowed",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ HANDOFF_FIRST: wait(200_000) }),
    }),
    eightHour({ name: "8h-r1-m210 preflight fails", clock: [CLOCK_FAIL], children: happy() }),
    eightHour({ name: "8h-r1-m210 preflight error", clock: [CLOCK_ERROR], children: happy() }),
    eightHour({
      name: "8h-r1-m210 preflight returns nothing",
      clock: [{ none: true }],
      children: happy(),
    }),
    eightHour({
      name: "8h-r1-m210 watch not confirmed (exit 3)",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ DISCOVERY_LIVE: exit(3) }),
    }),
    eightHour({
      name: "8h-r1-m210 recheck fails",
      clock: [CLOCK_PASS, CLOCK_FAIL],
      children: happy(),
    }),
    eightHour({
      name: "8h-r1-m210 recheck inconclusive",
      clock: [CLOCK_PASS, CLOCK_BAND],
      children: happy(),
    }),
    eightHour({
      name: "8h-r1-m210 handoff expired after the recheck",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ HANDOFF_FIRST: refused("START_WINDOW_EXPIRED") }),
    }),
    eightHour({
      name: "8h-r1-m210 cancel before the recheck",
      clock: [CLOCK_PASS, CLOCK_PASS],
      cancelAfter: "DISCOVERY_LIVE",
      children: happy(),
    }),
    eightHour({
      name: "8h-r1-m210 Stage B dry run fails",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ STAGE_B_DRY_RUN: exit(1) }),
    }),
    eightHour({
      name: "8h-r1-m210 Stage B fails",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: withChildren({ STAGE_B_LIVE: exit(1), STAGE_B_VERIFY: exit(1) }),
    }),
    eightHour({
      name: "8h-r1-m210 in precheck mode",
      mode: "PRECHECK",
      clock: [CLOCK_PASS, CLOCK_PASS],
      children: happy("PRECHECK"),
    }),
    eightHour({
      name: "8h-r1-m210 without a clock server",
      clockServer: null,
      clock: [CLOCK_PASS],
      children: happy(),
    }),
    eightHour({ name: "8h-r1-m210 without a clock hook", noClockHook: true, children: happy() }),
    fourHour({ name: "8h policy name variant", watchPolicy: "8h", children: happy() }),
  );
  for (const [label, answer] of MALFORMED) {
    list.push({
      name: `malformed first: ${label}`,
      children: withChildren({ HANDOFF_FIRST: answer }),
    });
    list.push({
      name: `malformed final: ${label}`,
      children: withChildren({ HANDOFF_FINAL: answer }),
    });
  }
  return list;
}

let report: {
  scenarios: Outcome[];
  entryParseErrors: number;
  coreParseErrors: number;
  entryParams: {
    name: string;
    sets: string[] | string | null;
    mandatory: boolean;
    validateSet: string[] | string | null;
    default: string | null;
  }[];
  defaultSet: string;
  clockParse: {
    label: string;
    status: string;
    offset: number | null;
    delay: number | null;
    reason: string;
  }[];
};
const byName = new Map<string, Outcome>();

const runOn = process.platform === "win32" ? describe : describe.skip;

runOn("paper pilot sequence wrapper (offline orchestration, stubbed children)", () => {
  beforeAll(async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(os.tmpdir(), "pilot-sequence-test-"));
    try {
      const file = path.join(dir, "scenarios.json");
      writeFileSync(
        file,
        JSON.stringify(
          scenarios().map((s) => ({
            name: s.name,
            mode: s.mode ?? "WATCH",
            execute: s.execute ?? true,
            existing: s.existing ?? [],
            wallet: s.wallet ?? [WALLET],
            expectedWallet: WALLET,
            children: s.children ?? {},
            waitStops: s.waitStops ?? false,
            ...(s.cancelAfter ? { cancelAfter: s.cancelAfter } : {}),
            pinned: PINNED,
            evidence: (s.mode ?? "WATCH") === "WATCH" ? WATCH_DIR : PRECHECK_DIR,
            pilot: PILOT,
            scripts: SCRIPTS,
            ...(s.watchPolicy !== undefined ? { watchPolicy: s.watchPolicy } : {}),
            ...(s.clockServer ? { clockServer: s.clockServer } : {}),
            clock: s.clock ?? [],
            noClockHook: s.noClockHook ?? false,
          })),
        ),
      );
      const clockFile = path.join(dir, "clock-cases.json");
      writeFileSync(clockFile, JSON.stringify(CLOCK_CASES.map(([label, a]) => ({ label, ...a }))));
      const r = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(DRIVER, "utf16le").toString("base64"),
        ],
        {
          encoding: "utf8",
          timeout: 50_000,
          env: {
            ...process.env,
            PILOT_CORE: CORE,
            PILOT_ENTRY: ENTRY,
            PILOT_SCENARIOS: file,
            PILOT_CLOCK_CASES: clockFile,
          },
          windowsHide: true,
        },
      );
      const line = (r.stdout ?? "")
        .split(/\r?\n/)
        .find((l) => l.startsWith("PILOT_SEQUENCE_TEST_REPORT "));
      if (!line)
        throw new Error(`driver failed (exit ${r.status}): ${r.stderr ?? ""}${r.stdout ?? ""}`);
      report = JSON.parse(line.slice("PILOT_SEQUENCE_TEST_REPORT ".length));
      for (const s of report.scenarios) byName.set(s.name, s);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 55_000);

  const get = (name: string) => {
    const s = byName.get(name);
    if (!s) throw new Error(`scenario missing: ${name}`);
    return s;
  };
  const steps = (name: string) => get(name).calls.map((c) => c.step);
  const LIVE_AFTER = ["STAGE_B_DRY_RUN", "HANDOFF_FINAL", "STAGE_B_LIVE"];
  const FINAL_CHECKS_WATCH = ["WATCH_VERIFY", "WALLET_AFTER"];

  it("P-01: both scripts parse; the entry has mutually exclusive precheck and watch modes", () => {
    expect(report.entryParseErrors).toBe(0);
    expect(report.coreParseErrors).toBe(0);
    expect(report.defaultSet).toBe("Precheck");
    const p = Object.fromEntries(report.entryParams.map((x) => [x.name, x]));
    expect(Object.keys(p).sort()).toEqual(
      [
        "Execute",
        "PilotOutDir",
        "PinnedCommit",
        "PrecheckOutDir",
        "Watch",
        "WatchOutDir",
        "WatchPolicy",
      ].sort(),
    );
    expect([p.PrecheckOutDir!.sets].flat()).toEqual(["Precheck"]);
    expect([p.Watch!.sets].flat()).toEqual(["Watch"]);
    expect([p.WatchOutDir!.sets].flat()).toEqual(["Watch"]);
    // The watch policy: watch mode only, optional, 15m by default, and only the reviewed values.
    expect([p.WatchPolicy!.sets].flat()).toEqual(["Watch"]);
    expect(p.WatchPolicy!.mandatory).toBe(false);
    expect([p.WatchPolicy!.validateSet].flat()).toEqual([
      "15m",
      "4h",
      "4h-r1",
      "4h-r1-m210",
      "8h-r1-m210",
    ]);
    expect(p.WatchPolicy!.default).toBe("'15m'");
    for (const n of ["PrecheckOutDir", "Watch", "WatchOutDir", "PinnedCommit", "PilotOutDir"]) {
      expect(p[n]!.mandatory, n).toBe(true);
    }
    expect(p.Execute!.mandatory).toBe(false);
  });

  it("P-02: without -Execute only the pin check and the discovery dry run run", () => {
    for (const [name, script, evidence] of [
      ["inert watch", SCRIPTS.Watch, WATCH_DIR],
      ["inert precheck", SCRIPTS.Precheck, PRECHECK_DIR],
    ] as const) {
      const s = get(name);
      expect(s.result.Outcome, name).toBe("INERT");
      expect(s.calls, name).toEqual([
        { step: "PIN", args: [SCRIPTS.Handoff, "--pinned-commit", PINNED, "--pin-only"] },
        { step: "DISCOVERY_DRY_RUN", args: [script, "--out-dir", evidence] },
      ]);
      expect(s.waits, name).toEqual([]);
      expect(s.result.Steps, name).not.toContain("WALLET_AFTER");
    }
    expect(get("inert watch").logs.join("\n")).toContain(
      "watched handoff recheck (same manifest, pool and mint)",
    );
    for (const name of ["inert existing evidence", "inert existing pilot"]) {
      expect(get(name).result.Outcome, name).toBe("STOPPED");
      expect(steps(name), name).toEqual(["PIN"]);
    }
    expect(get("inert dry run fails").result).toMatchObject({ Outcome: "STOPPED" });
    expect(get("pin refused").result.Failure).toContain("pin check");
    expect(steps("pin refused")).toEqual(["PIN"]);
    expect(get("pin malformed").result.Failure).toContain("malformed or inconsistent");
    expect(steps("pin malformed")).toEqual(["PIN"]);
  });

  it("P-03: a confirmed watch is handed off and Stage B runs once with the exact identity", () => {
    const s = get("success");
    expect(s.result).toMatchObject({
      Outcome: "COMPLETE",
      Failure: null,
      CheckFailures: [],
      PoolId: POOL,
      MintAddress: MINT,
      ManifestSha256: MANIFEST,
    });
    const handoff = [
      SCRIPTS.Handoff,
      "--pinned-commit",
      PINNED,
      "--watch-evidence-dir",
      WATCH_DIR,
      "--pilot-out-dir",
      PILOT,
    ];
    expect(s.calls).toEqual([
      { step: "PIN", args: [SCRIPTS.Handoff, "--pinned-commit", PINNED, "--pin-only"] },
      { step: "DISCOVERY_DRY_RUN", args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR] },
      { step: "DISCOVERY_LIVE", args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--live"] },
      { step: "HANDOFF_FIRST", args: handoff },
      {
        step: "STAGE_B_DRY_RUN",
        args: [SCRIPTS.Runner, "--pool", POOL, "--mint", MINT, "--out-dir", PILOT],
      },
      { step: "HANDOFF_FINAL", args: handoff },
      {
        step: "STAGE_B_LIVE",
        args: [SCRIPTS.Runner, "--pool", POOL, "--mint", MINT, "--out-dir", PILOT, "--live"],
      },
      { step: "STAGE_B_VERIFY", args: [SCRIPTS.Runner, "--verify", PILOT] },
      { step: "WATCH_VERIFY", args: [SCRIPTS.Watch, "--verify", WATCH_DIR] },
    ]);
    expect(s.result.Steps.at(-1)).toBe("WALLET_AFTER");
    expect(s.waits).toEqual([]);
    // The precheck mode keeps its reviewed sequence (no watch fields, no watch verification).
    const p = get("success precheck");
    expect(p.result.Outcome).toBe("COMPLETE");
    expect(p.calls.map((c) => c.step)).toEqual([
      "PIN",
      "DISCOVERY_DRY_RUN",
      "DISCOVERY_LIVE",
      "HANDOFF_FIRST",
      "STAGE_B_DRY_RUN",
      "HANDOFF_FINAL",
      "STAGE_B_LIVE",
      "STAGE_B_VERIFY",
    ]);
    expect(p.calls[2]!.args).toEqual([SCRIPTS.Precheck, "--out-dir", PRECHECK_DIR, "--live"]);
    expect(p.calls[3]!.args).toEqual([
      SCRIPTS.Handoff,
      "--pinned-commit",
      PINNED,
      "--precheck-dir",
      PRECHECK_DIR,
      "--pilot-out-dir",
      PILOT,
    ]);
    expect(get("precheck decision with watch fields").result.Failure).toContain(
      "watch fields in a precheck decision",
    );
  });

  it("P-04: one bounded wait at most; a WAIT or refusal at either check ends the sequence", () => {
    const w = get("wait then allowed");
    expect(w.result.Outcome).toBe("COMPLETE");
    expect(w.waits).toEqual([121_000]);
    expect(steps("wait then allowed")).toContain("STAGE_B_LIVE");
    for (const name of ["wait at the final check", "expired at the final check"]) {
      const s = get(name);
      expect(s.result.Outcome, name).toBe("STOPPED");
      expect(steps(name), name).not.toContain("STAGE_B_LIVE");
      expect(s.result.Steps.slice(-2), name).toEqual(FINAL_CHECKS_WATCH);
    }
    expect(get("wait at the final check").waits).toEqual([]);
    const first = get("expired at the first check");
    expect(first.result.Failure).toContain("START_WINDOW_EXPIRED");
    for (const step of LIVE_AFTER) expect(steps("expired at the first check")).not.toContain(step);
  });

  it("P-05: only a confirmed watch continues; there is no fallback and no repetition", () => {
    for (const name of [
      "watch not confirmed (exit 3)",
      "watch seal failure with failing evidence check",
      "watch child returns nothing",
    ]) {
      const s = get(name);
      expect(s.result.Outcome, name).toBe("STOPPED");
      expect(
        steps(name).filter((x) => x === "DISCOVERY_LIVE"),
        name,
      ).toHaveLength(1);
      expect(steps(name), name).not.toContain("HANDOFF_FIRST");
      expect(
        s.calls.some((c) => c.args.includes(SCRIPTS.Precheck)),
        name,
      ).toBe(false);
      expect(s.result.Steps.slice(-2), name).toEqual(FINAL_CHECKS_WATCH);
    }
    const sealFail = get("watch seal failure with failing evidence check").result;
    expect(sealFail.Failure).toContain("did not confirm a selected target (exit 5)");
    expect(sealFail.CheckFailures).toEqual([
      "watch evidence integrity verification failed (exit 4)",
    ]);
    expect(get("watch child returns nothing").result.Failure).toContain("returned no exit code");
  });

  it("P-06: cancellation during a child, the wait or a check prevents every later live step", () => {
    const cases: [string, string[]][] = [
      ["cancel during the watch", ["HANDOFF_FIRST", ...LIVE_AFTER]],
      ["cancel during the wait", LIVE_AFTER],
      ["cancel observed after the wait", LIVE_AFTER],
      ["cancel observed after the first handoff", LIVE_AFTER],
      ["cancel observed after the Stage B dry run", ["HANDOFF_FINAL", "STAGE_B_LIVE"]],
      ["cancel during the final handoff", ["STAGE_B_LIVE"]],
      ["cancel observed after the final handoff", ["STAGE_B_LIVE"]],
    ];
    for (const [name, never] of cases) {
      const s = get(name);
      expect(s.result.Outcome, name).toBe("CANCELLED");
      expect(s.result.Failure, name).toMatch(/^\[PILOT_SEQUENCE_CANCELLED\]/);
      for (const step of never) expect(steps(name), `${name}: ${step}`).not.toContain(step);
      // Final offline checks still run.
      expect(s.result.Steps.slice(-2), name).toEqual(FINAL_CHECKS_WATCH);
      expect(steps(name), name).not.toContain("STAGE_B_VERIFY");
    }
    expect(get("cancel during the watch").result.Failure).toContain(
      "interrupted during DISCOVERY_LIVE",
    );
    expect(get("cancel during the wait").result.Failure).toContain("interrupted during WAIT");
    expect(get("cancel during the wait").waits).toEqual([6_000]);
    // Cancelled while Stage B ran: its evidence is still verified, with the wallet.
    const b = get("cancel during Stage B");
    expect(b.result.Outcome).toBe("CANCELLED");
    expect(b.result.Steps.slice(-3)).toEqual(["STAGE_B_VERIFY", "WATCH_VERIFY", "WALLET_AFTER"]);
  });

  it("P-07: identity or manifest changes and malformed handoff output stop before Stage B", () => {
    expect(get("identity changed").result.Failure).toContain(
      "identity changed between handoff checks",
    );
    expect(get("mint changed").result.Failure).toContain("identity changed between handoff checks");
    expect(get("manifest changed").result.Failure).toContain("sealed watch manifest changed");
    for (const name of ["identity changed", "mint changed", "manifest changed"]) {
      expect(steps(name), name).not.toContain("STAGE_B_LIVE");
    }
    for (const [label] of MALFORMED) {
      for (const which of ["first", "final"] as const) {
        const name = `malformed ${which}: ${label}`;
        const s = get(name);
        expect(s.result.Outcome, name).toBe("STOPPED");
        expect(s.result.Failure, name).toContain("malformed or inconsistent handoff output");
        expect(steps(name), name).not.toContain("STAGE_B_LIVE");
        if (which === "first") expect(steps(name), name).not.toContain("STAGE_B_DRY_RUN");
        expect(s.waits, name).toEqual([]);
        expect(s.result.Steps.slice(-2), name).toEqual(FINAL_CHECKS_WATCH);
      }
    }
  });

  it("P-08: Stage B dry-run failure, Stage B failure and failed final checks are reported without losing the original failure", () => {
    const dry = get("Stage B dry run fails");
    expect(dry.result.Failure).toContain("Stage B dry run failed");
    expect(steps("Stage B dry run fails")).not.toContain("HANDOFF_FINAL");
    expect(steps("Stage B dry run fails")).not.toContain("STAGE_B_LIVE");

    const b = get("Stage B fails");
    expect(b.result).toMatchObject({
      Outcome: "STOPPED",
      CheckFailures: ["Stage B integrity verification failed (exit 1)"],
    });
    expect(b.result.Failure).toContain("Stage B exited with 1");
    expect(steps("Stage B fails").filter((x) => x === "STAGE_B_LIVE")).toHaveLength(1);

    expect(get("final verification fails").result).toMatchObject({
      Outcome: "STOPPED",
      Failure:
        "[PILOT_SEQUENCE_REFUSED] final check failed: Stage B integrity verification failed (exit 1)",
    });
    expect(get("final wallet changed").result).toMatchObject({
      Outcome: "STOPPED",
      CheckFailures: ["wallet hash changed (final check)"],
    });
    const before = get("wallet changed before discovery");
    expect(before.result.Failure).toContain("wallet hash changed (before discovery)");
    expect(steps("wallet changed before discovery")).toEqual(["PIN", "DISCOVERY_DRY_RUN"]);

    const both = get("final checks fail after an earlier failure");
    expect(both.result.Failure).toContain("START_WINDOW_EXPIRED");
    expect(both.result.CheckFailures).toEqual([
      "watch evidence integrity verification failed (exit 4)",
      "wallet hash changed (final check)",
    ]);
  });
  it("P-11: the clock-sample parser passes only |offset| + delay/2 <= 1 s and fails closed", () => {
    const got = Object.fromEntries(report.clockParse.map((c) => [c.label, c]));
    for (const [label, , status] of CLOCK_CASES) {
      expect(got[label]?.status, label).toBe(status);
    }
    expect(got["small offset"]).toMatchObject({ offset: 0.12, delay: 0.04 });
    // The sign of the offset is recorded, never used.
    expect(got["negative offset beyond the tolerance"]).toMatchObject({ offset: -1.2 });
    expect(got["error line"]!.reason).toContain("error");
    expect(got["non-zero exit with a sample"]!.reason).toContain("exit 1");
    expect(got["two samples"]!.reason).toContain("got 2");
  });

  it("P-12: the four-hour policy passes --policy 4h and gates the watch and the handoff on clock checks", () => {
    const handoff = [
      SCRIPTS.Handoff,
      "--pinned-commit",
      PINNED,
      "--watch-evidence-dir",
      WATCH_DIR,
      "--pilot-out-dir",
      PILOT,
    ];
    // Inert: the four-hour dry run only; no clock check (nothing is queried without -Execute).
    const inert = get("4h inert");
    expect(inert.result.Outcome).toBe("INERT");
    expect(inert.calls).toEqual([
      { step: "PIN", args: [SCRIPTS.Handoff, "--pinned-commit", PINNED, "--pin-only"] },
      {
        step: "DISCOVERY_DRY_RUN",
        args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--policy", "4h"],
      },
    ]);
    expect(inert.logs.join("\n")).toContain("clock preflight (one NTP sample, PASS required)");
    expect(inert.logs.join("\n")).toContain("clock recheck only after a confirmed watch");

    // Success: preflight before the watch, recheck after it, then the unchanged handoff path.
    const s = get("4h success");
    expect(s.result).toMatchObject({ Outcome: "COMPLETE", PoolId: POOL, ManifestSha256: MANIFEST });
    expect(s.calls).toEqual([
      { step: "PIN", args: [SCRIPTS.Handoff, "--pinned-commit", PINNED, "--pin-only"] },
      {
        step: "DISCOVERY_DRY_RUN",
        args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--policy", "4h"],
      },
      { step: "CLOCK", args: ["time.example.invalid"] },
      {
        step: "DISCOVERY_LIVE",
        args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--policy", "4h", "--live"],
      },
      { step: "CLOCK", args: ["time.example.invalid"] },
      { step: "HANDOFF_FIRST", args: handoff },
      {
        step: "STAGE_B_DRY_RUN",
        args: [SCRIPTS.Runner, "--pool", POOL, "--mint", MINT, "--out-dir", PILOT],
      },
      { step: "HANDOFF_FINAL", args: handoff },
      {
        step: "STAGE_B_LIVE",
        args: [SCRIPTS.Runner, "--pool", POOL, "--mint", MINT, "--out-dir", PILOT, "--live"],
      },
      { step: "STAGE_B_VERIFY", args: [SCRIPTS.Runner, "--verify", PILOT] },
      // The sealed run is verified under the policy it recorded (no --policy here).
      { step: "WATCH_VERIFY", args: [SCRIPTS.Watch, "--verify", WATCH_DIR] },
    ]);
    expect(s.result.Steps.slice(0, 5)).toEqual([
      "PIN",
      "DISCOVERY_DRY_RUN",
      "CLOCK_PREFLIGHT",
      "DISCOVERY_LIVE",
      "CLOCK_RECHECK",
    ]);
    expect(s.logs.filter((l) => l.includes("Clock check ")).length).toBe(2);
    expect(get("4h wait then allowed").result.Outcome).toBe("COMPLETE");
    expect(get("4h wait then allowed").waits).toEqual([201_000]);

    // A preflight that does not pass: the watch never opens; only the wallet check follows.
    for (const [name, why] of [
      ["4h preflight fails", "FAIL"],
      ["4h preflight error", "INCONCLUSIVE"],
      ["4h preflight returns nothing", "returned no result"],
    ] as const) {
      const r = get(name);
      expect(r.result.Outcome, name).toBe("STOPPED");
      expect(r.result.Failure, name).toContain("clock check CLOCK_PREFLIGHT");
      expect(r.result.Failure, name).toContain(why);
      expect(steps(name), name).toEqual(["PIN", "DISCOVERY_DRY_RUN", "CLOCK"]);
      expect(r.result.Steps.slice(-1), name).toEqual(["WALLET_AFTER"]);
    }
    expect(get("4h preflight fails").result.Failure).toContain("the watch is not started");

    // An unconfirmed watch: no recheck, no handoff, no Stage B.
    const quiet = get("4h watch not confirmed (exit 3)");
    expect(quiet.result.Failure).toContain("did not confirm a selected target (exit 3)");
    expect(steps("4h watch not confirmed (exit 3)").filter((x) => x === "CLOCK")).toHaveLength(1);
    expect(steps("4h watch not confirmed (exit 3)")).not.toContain("HANDOFF_FIRST");

    // A recheck that does not pass after the watch: no handoff, no Stage B; evidence verified.
    for (const [name, why] of [
      ["4h recheck fails", "FAIL"],
      ["4h recheck inconclusive", "INCONCLUSIVE"],
    ] as const) {
      const r = get(name);
      expect(r.result.Outcome, name).toBe("STOPPED");
      expect(r.result.Failure, name).toContain(`clock check CLOCK_RECHECK did not pass (${why}`);
      expect(r.result.Failure, name).toContain("no handoff and no Stage B step runs");
      for (const step of ["HANDOFF_FIRST", ...LIVE_AFTER]) {
        expect(steps(name), `${name}: ${step}`).not.toContain(step);
      }
      expect(r.result.Steps.slice(-2), name).toEqual(FINAL_CHECKS_WATCH);
    }

    // A handoff that expires after a passing recheck ends the sequence as before.
    const expired = get("4h handoff expired after the recheck");
    expect(expired.result.Failure).toContain("START_WINDOW_EXPIRED");
    for (const step of LIVE_AFTER) {
      expect(steps("4h handoff expired after the recheck")).not.toContain(step);
    }
    // Cancellation after the watch prevents the recheck and everything after it.
    const cancelled = get("4h cancel before the recheck");
    expect(cancelled.result.Outcome).toBe("CANCELLED");
    expect(cancelled.result.Failure).toContain("cancelled before the clock recheck");
    expect(steps("4h cancel before the recheck").filter((x) => x === "CLOCK")).toHaveLength(1);

    // Configuration refusals happen before any step runs.
    for (const [name, why] of [
      ["4h in precheck mode", "WATCH mode only"],
      ["4h without a clock server", "needs a clock server and a ClockCheck hook"],
      ["4h without a clock hook", "needs a clock server and a ClockCheck hook"],
      ["unknown watch policy", "unknown watch policy 2h"],
    ] as const) {
      const r = get(name);
      expect(r.result.Outcome, name).toBe("DRIVER_ERROR");
      expect(r.result.Failure, name).toContain(why);
      expect(r.calls, name).toEqual([]);
    }
    // An explicit 15m policy runs the original sequence: no --policy argument, no clock check.
    const m = get("15m explicit");
    expect(m.result.Outcome).toBe("COMPLETE");
    expect(m.calls.map((c) => c.step)).toEqual(get("success").calls.map((c) => c.step));
    expect(m.calls).toEqual(get("success").calls);
  });

  it("P-13: the one-reconnect policy passes --policy 4h-r1 with exactly the four-hour clock gates and steps", () => {
    // The same steps, outcomes and arguments as the four-hour policy, except the policy name.
    const asFourHour = (calls: Outcome["calls"]) =>
      calls.map((c) => ({ ...c, args: c.args.map((a) => (a === "4h-r1" ? "4h" : a)) }));
    for (const [r1, fourHourName] of [
      ["4h-r1 inert", "4h inert"],
      ["4h-r1 success", "4h success"],
      ["4h-r1 preflight fails", "4h preflight fails"],
      ["4h-r1 watch not confirmed (exit 3)", "4h watch not confirmed (exit 3)"],
      ["4h-r1 recheck fails", "4h recheck fails"],
    ] as const) {
      const a = get(r1);
      const b = get(fourHourName);
      expect(a.result.Outcome, r1).toBe(b.result.Outcome);
      expect(a.result.Steps, r1).toEqual(b.result.Steps);
      expect(asFourHour(a.calls), r1).toEqual(b.calls);
      expect(
        a.calls.some((c) => c.args.includes("4h")),
        r1,
      ).toBe(false);
    }
    expect(get("4h-r1 success").calls.find((c) => c.step === "DISCOVERY_LIVE")).toEqual({
      step: "DISCOVERY_LIVE",
      args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--policy", "4h-r1", "--live"],
    });
    expect(get("4h-r1 success").calls.filter((c) => c.step === "CLOCK")).toHaveLength(2);
    const inert = get("4h-r1 inert").logs.join("\n");
    expect(inert).toContain(
      "watch --policy 4h-r1 --live (one bounded four-hour watch, at most one reconnect after an acknowledged connection closes; validation; sealing)",
    );
    expect(inert).toContain("clock recheck only after a confirmed watch");
    // The four-hour plan line is unchanged.
    expect(get("4h inert").logs.join("\n")).toContain(
      "watch --policy 4h --live (one bounded four-hour watch; validation; sealing)",
    );
    for (const [name, why] of [
      ["4h-r1 in precheck mode", "WATCH mode only"],
      ["4h-r1 without a clock server", "needs a clock server and a ClockCheck hook"],
    ] as const) {
      const r = get(name);
      expect(r.result.Outcome, name).toBe("DRIVER_ERROR");
      expect(r.result.Failure, name).toContain(why);
      expect(r.calls, name).toEqual([]);
    }
  });

  it("P-14: the delayed-market policy passes --policy 4h-r1-m210 with exactly the four-hour clock gates and steps", () => {
    // The same steps, outcomes and arguments as the four-hour policy, except the policy name: the
    // market delay lives in the watch child; the sequence, its clock gates and Stage B are unchanged.
    const asFourHour = (calls: Outcome["calls"]) =>
      calls.map((c) => ({ ...c, args: c.args.map((a) => (a === "4h-r1-m210" ? "4h" : a)) }));
    for (const [m210, fourHourName] of [
      ["4h-r1-m210 inert", "4h inert"],
      ["4h-r1-m210 success", "4h success"],
      ["4h-r1-m210 preflight fails", "4h preflight fails"],
      ["4h-r1-m210 watch not confirmed (exit 3)", "4h watch not confirmed (exit 3)"],
      ["4h-r1-m210 recheck fails", "4h recheck fails"],
    ] as const) {
      const a = get(m210);
      const b = get(fourHourName);
      expect(a.result.Outcome, m210).toBe(b.result.Outcome);
      expect(a.result.Steps, m210).toEqual(b.result.Steps);
      expect(asFourHour(a.calls), m210).toEqual(b.calls);
      expect(
        a.calls.some((c) => c.args.includes("4h") || c.args.includes("4h-r1")),
        m210,
      ).toBe(false);
    }
    expect(get("4h-r1-m210 success").calls.find((c) => c.step === "DISCOVERY_LIVE")).toEqual({
      step: "DISCOVERY_LIVE",
      args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--policy", "4h-r1-m210", "--live"],
    });
    expect(get("4h-r1-m210 success").calls.filter((c) => c.step === "CLOCK")).toHaveLength(2);
    const inert = get("4h-r1-m210 inert").logs.join("\n");
    expect(inert).toContain(
      "watch --policy 4h-r1-m210 --live (one bounded four-hour watch, at most one reconnect after an acknowledged connection closes; the one market check at notification receipt + 210 s; validation; sealing)",
    );
    expect(inert).toContain("clock recheck only after a confirmed watch");
    // The one-reconnect plan line is unchanged.
    expect(get("4h-r1 inert").logs.join("\n")).toContain(
      "watch --policy 4h-r1 --live (one bounded four-hour watch, at most one reconnect after an acknowledged connection closes; validation; sealing)",
    );
    for (const [name, why] of [
      ["4h-r1-m210 in precheck mode", "WATCH mode only"],
      ["4h-r1-m210 without a clock server", "needs a clock server and a ClockCheck hook"],
    ] as const) {
      const r = get(name);
      expect(r.result.Outcome, name).toBe("DRIVER_ERROR");
      expect(r.result.Failure, name).toContain(why);
      expect(r.calls, name).toEqual([]);
    }
  });

  it("P-15: the eight-hour delayed-market policy passes --policy 8h-r1-m210 with exactly the four-hour clock gates, handoff and Stage B steps", () => {
    // The same steps, outcomes, waits and arguments as the four-hour policy, except the policy
    // name: the eight-hour duration lives in the watch child; the sequence, its clock gates, the
    // conditional handoff and Stage B are unchanged.
    const asFourHour = (calls: Outcome["calls"]) =>
      calls.map((c) => ({ ...c, args: c.args.map((a) => (a === "8h-r1-m210" ? "4h" : a)) }));
    for (const [h8, fourHourName] of [
      ["8h-r1-m210 inert", "4h inert"],
      ["8h-r1-m210 success", "4h success"],
      ["8h-r1-m210 wait then allowed", "4h wait then allowed"],
      ["8h-r1-m210 preflight fails", "4h preflight fails"],
      ["8h-r1-m210 preflight error", "4h preflight error"],
      ["8h-r1-m210 preflight returns nothing", "4h preflight returns nothing"],
      ["8h-r1-m210 watch not confirmed (exit 3)", "4h watch not confirmed (exit 3)"],
      ["8h-r1-m210 recheck fails", "4h recheck fails"],
      ["8h-r1-m210 recheck inconclusive", "4h recheck inconclusive"],
      ["8h-r1-m210 handoff expired after the recheck", "4h handoff expired after the recheck"],
      ["8h-r1-m210 cancel before the recheck", "4h cancel before the recheck"],
    ] as const) {
      const a = get(h8);
      const b = get(fourHourName);
      expect(a.result.Outcome, h8).toBe(b.result.Outcome);
      expect(a.result.Failure, h8).toEqual(b.result.Failure);
      expect(a.result.Steps, h8).toEqual(b.result.Steps);
      expect(a.waits, h8).toEqual(b.waits);
      expect(asFourHour(a.calls), h8).toEqual(b.calls);
      expect(
        a.calls.some((c) => c.args.some((x) => x === "4h" || x === "4h-r1" || x === "4h-r1-m210")),
        h8,
      ).toBe(false);
    }
    const ok = get("8h-r1-m210 success");
    expect(ok.result).toMatchObject({
      Outcome: "COMPLETE",
      PoolId: POOL,
      ManifestSha256: MANIFEST,
    });
    expect(ok.calls.find((c) => c.step === "DISCOVERY_LIVE")).toEqual({
      step: "DISCOVERY_LIVE",
      args: [SCRIPTS.Watch, "--out-dir", WATCH_DIR, "--policy", "8h-r1-m210", "--live"],
    });
    // Clock preflight before the watch; clock recheck only after a confirmed watch, before the
    // first handoff; Stage B only after the second handoff allows the same pool and mint.
    expect(ok.result.Steps.slice(0, 5)).toEqual([
      "PIN",
      "DISCOVERY_DRY_RUN",
      "CLOCK_PREFLIGHT",
      "DISCOVERY_LIVE",
      "CLOCK_RECHECK",
    ]);
    expect(steps("8h-r1-m210 success")).toEqual([
      "PIN",
      "DISCOVERY_DRY_RUN",
      "CLOCK",
      "DISCOVERY_LIVE",
      "CLOCK",
      "HANDOFF_FIRST",
      "STAGE_B_DRY_RUN",
      "HANDOFF_FINAL",
      "STAGE_B_LIVE",
      "STAGE_B_VERIFY",
      "WATCH_VERIFY",
    ]);
    // No clock check without -Execute; at most two in any run.
    expect(steps("8h-r1-m210 inert")).toEqual(["PIN", "DISCOVERY_DRY_RUN"]);
    for (const name of [
      "8h-r1-m210 success",
      "8h-r1-m210 watch not confirmed (exit 3)",
      "8h-r1-m210 Stage B fails",
    ]) {
      expect(steps(name).filter((x) => x === "CLOCK").length, name).toBeLessThanOrEqual(2);
    }
    const inert = get("8h-r1-m210 inert").logs.join("\n");
    expect(inert).toContain(
      "watch --policy 8h-r1-m210 --live (one bounded eight-hour watch, at most one reconnect after an acknowledged connection closes; the one market check at notification receipt + 210 s; validation; sealing)",
    );
    expect(inert).toContain("clock preflight (one NTP sample, PASS required)");
    expect(inert).toContain("clock recheck only after a confirmed watch");
    // The four-hour plan lines are unchanged.
    expect(get("4h-r1-m210 inert").logs.join("\n")).toContain(
      "watch --policy 4h-r1-m210 --live (one bounded four-hour watch, at most one reconnect after an acknowledged connection closes; the one market check at notification receipt + 210 s; validation; sealing)",
    );
    expect(get("4h inert").logs.join("\n")).toContain(
      "watch --policy 4h --live (one bounded four-hour watch; validation; sealing)",
    );

    // Stage B stays conditional: a failed dry run never reaches the second handoff or Stage B; a
    // failed Stage B runs once and the final checks still run.
    const dry = get("8h-r1-m210 Stage B dry run fails");
    expect(dry.result.Outcome).toBe("STOPPED");
    expect(steps("8h-r1-m210 Stage B dry run fails")).not.toContain("HANDOFF_FINAL");
    expect(steps("8h-r1-m210 Stage B dry run fails")).not.toContain("STAGE_B_LIVE");
    const b = get("8h-r1-m210 Stage B fails");
    expect(b.result).toMatchObject({
      Outcome: "STOPPED",
      CheckFailures: ["Stage B integrity verification failed (exit 1)"],
    });
    expect(b.result.Failure).toContain("Stage B exited with 1");
    expect(steps("8h-r1-m210 Stage B fails").filter((x) => x === "STAGE_B_LIVE")).toHaveLength(1);
    expect(b.result.Steps.slice(-3)).toEqual(["STAGE_B_VERIFY", ...FINAL_CHECKS_WATCH]);
    for (const name of [
      "8h-r1-m210 preflight fails",
      "8h-r1-m210 watch not confirmed (exit 3)",
      "8h-r1-m210 recheck fails",
      "8h-r1-m210 handoff expired after the recheck",
    ]) {
      for (const step of LIVE_AFTER) expect(steps(name), `${name}: ${step}`).not.toContain(step);
    }

    // Configuration refusals happen before any step and name the eight-hour policy; the
    // four-hour refusals keep their exact wording.
    for (const [name, why] of [
      ["8h-r1-m210 in precheck mode", "the eight-hour policy applies to WATCH mode only"],
      [
        "8h-r1-m210 without a clock server",
        "the eight-hour policy needs a clock server and a ClockCheck hook",
      ],
      [
        "8h-r1-m210 without a clock hook",
        "the eight-hour policy needs a clock server and a ClockCheck hook",
      ],
      ["8h policy name variant", "unknown watch policy 8h"],
      ["4h in precheck mode", "the four-hour policy applies to WATCH mode only"],
      ["4h-r1-m210 in precheck mode", "the four-hour policy applies to WATCH mode only"],
      [
        "4h-r1-m210 without a clock server",
        "the four-hour policy needs a clock server and a ClockCheck hook",
      ],
    ] as const) {
      const r = get(name);
      expect(r.result.Outcome, name).toBe("DRIVER_ERROR");
      expect(r.result.Failure, name).toContain(why);
      expect(r.calls, name).toEqual([]);
    }
  });

  it("P-09: a real PowerShell pipeline stop still reports the cancellation and every final-check failure, and no later step runs", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(os.tmpdir(), "pilot-sequence-stop-"));
    const stop = (name: string, env: Record<string, string>) => {
      const reportFile = path.join(dir, `${name}.txt`);
      spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(STOP_DRIVER, "utf16le").toString("base64"),
        ],
        {
          encoding: "utf8",
          timeout: 20_000,
          env: {
            ...process.env,
            PILOT_CORE: CORE,
            PILOT_REPORT: reportFile,
            PILOT_LIVE_CODE: "0",
            PILOT_FINAL_WALLET: "W",
            PILOT_WATCH_VERIFY_CODE: "0",
            ...env,
          },
          windowsHide: true,
        },
      );
      const [first, ...logs] = readFileSync(reportFile, "utf8").split(/\r?\n/);
      return { first: first!, logs };
    };
    const summary = (logs: string[]) =>
      logs.slice(logs.findIndex((l) => l.startsWith("[PILOT_SEQUENCE] Outcome: ")));
    const STOPPED_IN_WATCH =
      "[PILOT_SEQUENCE] [PILOT_SEQUENCE_CANCELLED] interrupted during DISCOVERY_LIVE";
    try {
      // A pipeline stop during the watch, with a final wallet mismatch.
      const wallet = stop("wallet", { PILOT_STOP_AT: "DISCOVERY_LIVE", PILOT_FINAL_WALLET: "X" });
      // The function never returned, and only the final checks followed the stopped watch.
      expect(wallet.first).toBe(
        "CALLS PIN,DISCOVERY_DRY_RUN,WALLET,DISCOVERY_LIVE,WATCH_VERIFY,WALLET",
      );
      expect(summary(wallet.logs)).toEqual([
        "[PILOT_SEQUENCE] Outcome: CANCELLED",
        STOPPED_IN_WATCH,
        "[PILOT_SEQUENCE] Final check failure: wallet hash changed (final check)",
      ]);

      // A pipeline stop during the watch, with a failed watch verification.
      const verify = stop("verify", {
        PILOT_STOP_AT: "DISCOVERY_LIVE",
        PILOT_WATCH_VERIFY_CODE: "4",
      });
      expect(verify.first).toBe(
        "CALLS PIN,DISCOVERY_DRY_RUN,WALLET,DISCOVERY_LIVE,WATCH_VERIFY,WALLET",
      );
      expect(summary(verify.logs)).toEqual([
        "[PILOT_SEQUENCE] Outcome: CANCELLED",
        STOPPED_IN_WATCH,
        "[PILOT_SEQUENCE] Final check failure: watch evidence integrity verification failed (exit 4)",
      ]);

      // A pipeline stop with passing final checks reports the cancellation alone.
      const clean = stop("clean", { PILOT_STOP_AT: "DISCOVERY_LIVE" });
      expect(summary(clean.logs)).toEqual([
        "[PILOT_SEQUENCE] Outcome: CANCELLED",
        STOPPED_IN_WATCH,
      ]);

      // A pipeline stop during the final checks keeps the original failure and reports the
      // interruption; the remaining checks do not run.
      const late = stop("late", { PILOT_LIVE_CODE: "3", PILOT_STOP_AT: "WATCH_VERIFY" });
      expect(late.first).toBe("CALLS PIN,DISCOVERY_DRY_RUN,WALLET,DISCOVERY_LIVE,WATCH_VERIFY");
      expect(summary(late.logs)).toEqual([
        "[PILOT_SEQUENCE] Outcome: STOPPED",
        "[PILOT_SEQUENCE] [PILOT_SEQUENCE_REFUSED] WATCH did not confirm a selected target (exit 3); sequence ends, no fallback, no retry",
        "[PILOT_SEQUENCE] Final check failure: final checks interrupted before they finished",
      ]);

      for (const r of [wallet, verify, clean, late]) {
        // Never a return, exactly one summary, and no later live step.
        expect(r.first.startsWith("RETURNED")).toBe(false);
        expect(r.logs.filter((l) => l.startsWith("[PILOT_SEQUENCE] Outcome: "))).toHaveLength(1);
        for (const step of [
          "HANDOFF_FIRST",
          "WAIT",
          "STAGE_B_DRY_RUN",
          "HANDOFF_FINAL",
          "STAGE_B_LIVE",
        ]) {
          expect(r.first.split(" ")[1]!.split(","), step).not.toContain(step);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 50_000);

  it("P-10: every ordinary path prints exactly one summary, from the core; the entry prints none", async () => {
    const { readFileSync } = await import("node:fs");
    for (const s of report.scenarios) {
      // Configuration refusals throw before the sequence starts (no summary; asserted in P-12).
      if (s.result.Outcome === "DRIVER_ERROR") continue;
      const outcomes = s.logs.filter((l) => l.startsWith("[PILOT_SEQUENCE] Outcome: "));
      expect(outcomes, s.name).toEqual([`[PILOT_SEQUENCE] Outcome: ${s.result.Outcome}`]);
      const at = s.logs.indexOf(outcomes[0]!);
      const expected = [
        ...(s.result.Failure ? [`[PILOT_SEQUENCE] ${s.result.Failure}`] : []),
        ...s.result.CheckFailures.map((f) => `[PILOT_SEQUENCE] Final check failure: ${f}`),
      ];
      // The summary closes the log: outcome, original failure, then each secondary failure once.
      expect(s.logs.slice(at + 1), s.name).toEqual(expected);
    }
    const entry = readFileSync(ENTRY, "utf8");
    expect(entry).not.toContain("Outcome:");
    expect(entry).not.toContain("Final check failure");
    expect(entry).toContain(
      "Log         = { param($Line) [Console]::Out.WriteLine([string]$Line) }",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Child launch (real Node children, synthetic scripts): the entry script's own launch functions
// ---------------------------------------------------------------------------------------------

/**
 * Loads ConvertTo-PilotChildArgument, Invoke-PilotChild and the two launch variables ($TsxLoader,
 * $Node) from the entry script's text (it is parsed, never run), then runs SYNTHETIC .mts children
 * from a temporary directory through them and, as the control, through the b327a03c launch
 * (`& node <tsx cli.mjs>`, a captured native command). No repository script, no network, no
 * configuration. Part 4 runs each launch in a nested PowerShell and calls Stop() on it: the same
 * pipeline stop that Ctrl+C starts in the console host. Part 5 starts a child from a finally block
 * of a stopping pipeline, as the core's final checks do after Ctrl+C.
 */
const CHILD_DRIVER = String.raw`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:PILOT_ENTRY, [ref]$null, [ref]$errs)
if (@($errs).Count -ne 0) { throw 'entry parse errors' }
$defs = New-Object System.Collections.ArrayList
foreach ($name in 'ConvertTo-PilotChildArgument', 'Invoke-PilotChild') {
  $f = @($ast.FindAll({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq $name }, $true))
  if ($f.Count -ne 1) { throw ('function ' + $name + ' found ' + $f.Count + ' times') }
  [void]$defs.Add($f[0].Extent.Text)
}
foreach ($var in 'TsxLoader', 'Node') {
  $lines = @([IO.File]::ReadAllLines($env:PILOT_ENTRY) | Where-Object { $_.StartsWith('$' + $var + ' = ') })
  if ($lines.Count -ne 1) { throw ('variable ' + $var + ' found ' + $lines.Count + ' times') }
  [void]$defs.Add($lines[0])
}
$setup = ('$RepoRoot = ''{0}''' -f $env:PILOT_REPO) + [char]10 + ($defs -join [char]10)
. ([scriptblock]::Create($setup))
$Tsx = Join-Path $RepoRoot 'backend/node_modules/tsx/dist/cli.mjs'
$dir = $env:PILOT_CHILD_DIR
Set-Location -LiteralPath $dir
$report = [ordered]@{ loader = $TsxLoader }
$native = { param([string[]]$a) $ErrorActionPreference = 'Continue'; $o = & node $Tsx @a; return @{ Code = [int]$LASTEXITCODE; Output = (@($o) -join [char]10) } }
$new = Invoke-PilotChild 'OUT' @('--import', $TsxLoader, 'out.mts')
$old = & $native @('out.mts')
$report.out = [ordered]@{ newCode = $new.Code; newOutput = $new.Output; oldCode = $old.Code; oldOutput = $old.Output }
$sent = @('plain', 'with space', 'quote"inside', 'trailing\', 'back\\slash "q"', '', ('tab' + [char]9 + 'x'), 'C:\dir with space\')
$a = Invoke-PilotChild 'ARGS' (@('--import', $TsxLoader, 'args.mts') + $sent)
$report.args = [ordered]@{ code = $a.Code; sent = $sent; received = $a.Output }
$new = Invoke-PilotChild 'SIGINT' @('--import', $TsxLoader, 'sigint.mts')
$old = & $native @('sigint.mts')
$report.sigint = [ordered]@{ newCode = $new.Code; newOutput = $new.Output; oldCode = $old.Code; oldOutput = $old.Output }
$report.stop = [ordered]@{}
foreach ($mode in 'new', 'old') {
  $done = Join-Path $dir ('done-' + $mode + '.txt')
  $call = if ($mode -eq 'new') { ('$r = Invoke-PilotChild ''STOP'' @(''--import'', ''{0}'', ''slow.mts'', ''{1}'')' -f $TsxLoader, $done) } else { ('$o = & node ''{0}'' ''slow.mts'' ''{1}''' -f $Tsx, $done) }
  $ps = [PowerShell]::Create()
  [void]$ps.AddScript($setup + [char]10 + ('Set-Location -LiteralPath ''{0}''' -f $dir) + [char]10 + $call + [char]10 + '[Console]::Out.WriteLine(''RETURNED'')')
  [void]$ps.BeginInvoke()
  $wait = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path -LiteralPath ($done + '.started')) -and $wait.ElapsedMilliseconds -lt 20000) { Start-Sleep -Milliseconds 50 }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $ps.Stop()
  $stopMs = $sw.ElapsedMilliseconds
  $state = [string]$ps.InvocationStateInfo.State
  $atStop = Test-Path -LiteralPath $done
  Start-Sleep -Milliseconds 2000
  $report.stop[$mode] = [ordered]@{ started = (Test-Path -LiteralPath ($done + '.started')); stopMs = $stopMs; state = $state; finishedWhenStopReturned = $atStop; finishedLater = (Test-Path -LiteralPath $done) }
  $ps.Dispose()
}
# A child started from a finally block while the pipeline is stopping (the core's final checks after
# Ctrl+C) runs and returns its result.
$finalFile = Join-Path $dir 'final.txt'
$ps = [PowerShell]::Create()
[void]$ps.AddScript($setup + [char]10 + ('Set-Location -LiteralPath ''{0}''' -f $dir) + [char]10 + ('try {{ Start-Sleep -Seconds 60 }} finally {{ $v = Invoke-PilotChild ''FINAL'' @(''--import'', ''{0}'', ''final.mts''); [IO.File]::WriteAllText(''{1}'', (''CODE '' + $v.Code + '' OUTPUT '' + $v.Output)) }}' -f $TsxLoader, $finalFile))
[void]$ps.BeginInvoke()
Start-Sleep -Milliseconds 1500
$ps.Stop()
$report.finalDuringStop = [ordered]@{ state = [string]$ps.InvocationStateInfo.State; result = $(if (Test-Path -LiteralPath $finalFile) { [IO.File]::ReadAllText($finalFile) } else { $null }) }
$ps.Dispose()
[Console]::Out.WriteLine('PILOT_CHILD_TEST_REPORT ' + ($report | ConvertTo-Json -Depth 6 -Compress))
`;

const CHILDREN: Record<string, string> = {
  "out.mts": [
    'process.stdout.write("alpha\\r\\n\\r\\nbeta\\ngamma");',
    'process.stderr.write("SYNTHETIC standard error line\\n");',
    "process.exitCode = 7;",
  ].join("\n"),
  "args.mts": "process.stdout.write(JSON.stringify(process.argv.slice(2)));",
  "final.mts": 'console.log("final check output");\nprocess.exitCode = 4;',
  // Mirrors the watch CLI and the Stage B runner: one process.once("SIGINT") listener registered at
  // module load. 1.5 s later the child delivers SIGINT to its JavaScript listeners (what Node does
  // on Ctrl+C) and "seals" 300 ms after its listener ran.
  "sigint.mts": [
    "const keep = setInterval(() => {}, 1000);",
    "const names = (): string[] =>",
    '  process.rawListeners("SIGINT").map((f) => {',
    "    const inner = (f as { listener?: { name: string } }).listener;",
    '    return inner ? "once(" + inner.name + ")" : f.name || "anonymous";',
    "  });",
    "function onSignal(): void {",
    "  setTimeout(() => {",
    '    console.log("SEALED");',
    "    clearInterval(keep);",
    "    process.exitCode = 3;",
    "  }, 300);",
    "}",
    'process.once("SIGINT", onSignal);',
    "setTimeout(() => {",
    '  console.log("ORDER " + JSON.stringify(names()));',
    '  process.emit("SIGINT", "SIGINT");',
    "}, 1500);",
  ].join("\n"),
  "slow.mts": [
    'import { writeFileSync } from "node:fs";',
    'writeFileSync((process.argv[2] ?? "") + ".started", "STARTED");',
    'console.log("child started");',
    "setTimeout(() => {",
    '  writeFileSync(process.argv[2] ?? "", "DONE");',
    '  console.log("child done");',
    "  process.exitCode = 5;",
    "}, 1500);",
  ].join("\n"),
};

interface ChildReport {
  loader: string;
  out: { newCode: number; newOutput: string; oldCode: number; oldOutput: string };
  args: { code: number; sent: string[]; received: string };
  sigint: { newCode: number; newOutput: string; oldCode: number; oldOutput: string };
  stop: Record<
    "new" | "old",
    {
      started: boolean;
      stopMs: number;
      state: string;
      finishedWhenStopReturned: boolean;
      finishedLater: boolean;
    }
  >;
  finalDuringStop: { state: string; result: string | null };
}

runOn("paper pilot sequence child launch (real Node children, synthetic scripts)", () => {
  let child: ChildReport;
  let stdout = "";
  let stderr = "";

  beforeAll(async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(os.tmpdir(), "pilot-sequence-child-"));
    try {
      for (const [name, text] of Object.entries(CHILDREN)) {
        writeFileSync(path.join(dir, name), `${text}\n`);
      }
      const r = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(CHILD_DRIVER, "utf16le").toString("base64"),
        ],
        {
          encoding: "utf8",
          timeout: 90_000,
          env: {
            ...process.env,
            PILOT_ENTRY: ENTRY,
            PILOT_REPO: fileURLToPath(new URL("../../../", import.meta.url)),
            PILOT_CHILD_DIR: dir,
          },
          windowsHide: true,
        },
      );
      stdout = r.stdout ?? "";
      stderr = r.stderr ?? "";
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith("PILOT_CHILD_TEST_REPORT "));
      if (!line) throw new Error(`child driver failed (exit ${r.status}): ${stderr}${stdout}`);
      child = JSON.parse(line.slice("PILOT_CHILD_TEST_REPORT ".length)) as ChildReport;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 95_000);

  it("P-16: the entry launches every child as node --import <tsx's loader> through Invoke-PilotChild, never the tsx CLI or a captured native command", async () => {
    const { readFileSync } = await import("node:fs");
    const entry = readFileSync(ENTRY, "utf8");
    expect(entry).toContain(
      "$TsxLoader = ([System.Uri](Join-Path $RepoRoot 'backend/node_modules/tsx/dist/loader.mjs')).AbsoluteUri",
    );
    expect(entry).toContain(
      "    return Invoke-PilotChild $Step (@('--import', $TsxLoader) + $Arguments)",
    );
    expect(entry).not.toContain("cli.mjs");
    expect(entry).not.toMatch(/&\s*node\b/);
    const fn = entry.slice(entry.indexOf("function Invoke-PilotChild("));
    expect(fn).toContain("$info.RedirectStandardOutput = $true");
    expect(fn).not.toContain("RedirectStandardError");
    expect(fn).not.toContain("RedirectStandardInput");
    expect(fn).not.toMatch(/\.Kill\(|Stop-Process/);
    expect(child.loader).toMatch(/^file:\/\/\/.+\/backend\/node_modules\/tsx\/dist\/loader\.mjs$/);
    // The loader is tsx's own package entry, i.e. what `node --import tsx` loads.
    const tsxPackage = JSON.parse(
      readFileSync(new URL("../../node_modules/tsx/package.json", import.meta.url), "utf8"),
    ) as { exports: Record<string, unknown> };
    expect(tsxPackage.exports["."]).toBe("./dist/loader.mjs");
    // The synthetic SIGINT child mirrors the two cancellable CLIs: one module-level once listener.
    for (const file of ["./fresh-amm-v4-watch.ts", "./paper-single-candidate-diagnostic.ts"]) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(text.split('process.once("SIGINT"').length - 1, file).toBe(1);
      expect(text, file).not.toContain('process.on("SIGINT"');
    }
  });

  it("P-17: Invoke-PilotChild returns the exit code and standard output exactly as the native capture did, keeps standard error on the console and passes arguments unchanged", () => {
    expect(child.out.newCode).toBe(7);
    expect(child.out.oldCode).toBe(7);
    expect(child.out.newOutput).toBe("alpha\n\nbeta\ngamma");
    expect(child.out.newOutput).toBe(child.out.oldOutput);
    expect(stderr.split("SYNTHETIC standard error line").length - 1).toBe(2);
    expect(child.args.code).toBe(0);
    expect(JSON.parse(child.args.received)).toEqual(child.args.sent);
  });

  it("P-18: a child's own one-shot SIGINT listener runs to its end under the new launch; under the tsx CLI (the b327a03c launch) the same child exits 130 first", () => {
    expect(child.sigint.newCode).toBe(3);
    expect(child.sigint.newOutput.split("\n")).toEqual(['ORDER ["once(onSignal)"]', "SEALED"]);
    // Sentinel: the stimulus reproduces the Watch 12 rehearsal finding with the old launch.
    expect(child.sigint.oldCode).toBe(130);
    expect(child.sigint.oldOutput.split("\n")).toEqual([
      'ORDER ["once(onSignal)","hiddenHandler"]',
    ]);
  });

  it("P-19: a real pipeline stop (what Ctrl+C starts) waits for the running child's own end and reports its exit code; the b327a03c capture returned before the child ended", () => {
    expect(child.stop.new.started).toBe(true);
    expect(child.stop.new.state).toBe("Stopped");
    expect(child.stop.new.finishedWhenStopReturned).toBe(true);
    expect(child.stop.new.finishedLater).toBe(true);
    // The stop came while the child ran (it had started, 1.5 s before its end): Stop() waited.
    expect(child.stop.new.stopMs).toBeGreaterThanOrEqual(500);
    const lines = stdout.split(/\r?\n/);
    const at = lines.indexOf(
      "[PILOT_SEQUENCE_CHILD] STOP ended with exit code 5 (0x00000005) while the sequence was stopping; its output follows.",
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines.slice(at + 1, at + 3)).toEqual(["child started", "child done"]);
    expect(lines.filter((l) => l.startsWith("[PILOT_SEQUENCE_CHILD]"))).toHaveLength(1);
    expect(lines).not.toContain("RETURNED");
    // Control: the b327a03c capture (PowerShell terminates the tsx CLI process it captures) let the
    // stop return while the script's own process had not finished; whether that process then ends
    // on its own is not asserted.
    expect(child.stop.old.started).toBe(true);
    expect(child.stop.old.state).toBe("Stopped");
    expect(child.stop.old.finishedWhenStopReturned).toBe(false);
  });

  it("P-20: a child started from a finally block during a pipeline stop (the final checks after Ctrl+C) runs and returns its exit code and output", () => {
    expect(child.finalDuringStop.state).toBe("Stopped");
    expect(child.finalDuringStop.result).toBe("CODE 4 OUTPUT final check output");
  });
});
