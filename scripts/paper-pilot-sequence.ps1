<#
.SYNOPSIS
  NeXusTrade - conditional discovery -> Stage B single-candidate pilot (decision-only).

.DESCRIPTION
  PROPOSAL: live execution AWAITS A SEPARATE, COMBINED OPERATOR APPROVAL.

  Discovery is exactly one of two explicit modes (mutually exclusive parameter sets):
    -PrecheckOutDir <dir>          the reviewed one-shot Stage A precheck (unchanged), or
    -Watch -WatchOutDir <dir>      the bounded AMM v4 creation watch (collector -> validator -> sealer).

  Without -Execute this script is INERT: it runs only offline checks (the code/configuration pin and
  the discovery dry run, which loads no configuration, opens no transport, sends nothing and writes
  nothing) and prints the planned sequence.

  With -Execute it runs, at most once each, with no retry, substitution, fallback or polling:
    1. Pin check (relevant code/configuration equal the pinned commit and are clean; the reviewed
       runner and its dependencies are unchanged since 6855efb).
    2. Wallet hash check.
    3. Discovery into a NEW directory: the precheck (--live) or ONE watch run (--live). Only exit 0
       (a selected target; for the watch, a sealed, verified, confirmed selection) continues.
       Cancellation, no target, failure or incomplete evidence ends the sequence; the watch never
       falls back to the precheck and discovery is never repeated.
    4. Handoff check (offline; structured JSON whose exit code must match its decision). For watch
       evidence: integrity, completeness, REPRODUCED, confirmed selection, identity, start window,
       new pilot directory, and the sealed manifest digest. WAIT -> exactly one bounded sleep.
    5. Stage B dry run with the exact handed-off pool and mint.
    6. Handoff check AGAIN, immediately before Stage B (pin, evidence and window rechecked); it must
       allow the identical pool and mint and, for watch evidence, the identical manifest digest.
    7. Stage B (--live) once.
  -WatchPolicy 4h (watch mode only) selects the reviewed four-hour watch (--policy 4h) and adds two
  read-only clock checks, each one NTP sample (w32tm /stripchart /samples:1; it sets nothing):
  before the watch, and again only after a confirmed watch, before the first handoff. Each must
  PASS (|offset| + delay/2 <= 1.0 s) or the sequence ends there. -WatchPolicy 4h-r1 is the same
  four-hour watch with at most one reconnect after the peer closes the acknowledged connection
  (--policy 4h-r1); both clock checks apply unchanged. -WatchPolicy 4h-r1-m210 is that watch with
  the delayed market check (--policy 4h-r1-m210: the one market request at notification receipt
  + 210 s, validation window 225 s); both clock checks apply unchanged. -WatchPolicy 8h-r1-m210 is
  that delayed-market watch for up to eight hours (--policy 8h-r1-m210: 28,800 s ceiling, 1,440
  pings, 4,096 control frames, the same one reconnect against the original deadline); both clock
  checks apply unchanged. -WatchPolicy 15m (the default) runs exactly as before, with no clock
  check.
  Final checks run on every path once a live step may have run, and never replace the original
  failure: Stage B integrity verification (if Stage B ran), watch evidence verification (if the
  watch ran), and the wallet hash. Operator Ctrl+C stops the sequence; the final checks are
  attempted and the summary (outcome, original failure, final-check failures) is printed from the
  sequence core's finally block, which runs even though the core then never returns. Each child is
  Node with tsx's loader (node --import <loader>), run to its own end and never terminated by this
  script: a child running at Ctrl+C receives it itself (the watch and Stage B seal their own
  cancellation) and has ended before the stop reaches the sequence.

.PARAMETER PinnedCommit
  The reviewed commit (40 hex characters) the working tree must match.
.PARAMETER PrecheckOutDir
  Precheck mode: new directory under data/research/prechecks/ for Stage A.
.PARAMETER Watch
  Watch mode (requires -WatchOutDir).
.PARAMETER WatchOutDir
  Watch mode: new directory directly under data/research/prechecks/ for the sealed watch run.
.PARAMETER WatchPolicy
  Watch mode: the reviewed watch policy, 15m (default), 4h, 4h-r1, 4h-r1-m210 or 8h-r1-m210
  (each four- or eight-hour policy with the two clock checks).
.PARAMETER PilotOutDir
  New directory under data/research/single-candidate/ for Stage B.
.PARAMETER Execute
  Explicit request to perform the live sequence. Omit for the inert check.
#>
[CmdletBinding(DefaultParameterSetName = 'Precheck')]
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$PinnedCommit,
  [Parameter(Mandatory = $true, ParameterSetName = 'Precheck')][ValidatePattern('^data/research/prechecks/[A-Za-z0-9._-]+$')][string]$PrecheckOutDir,
  [Parameter(Mandatory = $true, ParameterSetName = 'Watch')][switch]$Watch,
  [Parameter(Mandatory = $true, ParameterSetName = 'Watch')][ValidatePattern('^data/research/prechecks/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')][string]$WatchOutDir,
  [Parameter(ParameterSetName = 'Watch')][ValidateSet('15m', '4h', '4h-r1', '4h-r1-m210', '8h-r1-m210')][string]$WatchPolicy = '15m',
  [Parameter(Mandatory = $true)][ValidatePattern('^data/research/single-candidate/[A-Za-z0-9._-]+$')][string]$PilotOutDir,
  [switch]$Execute
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $RepoRoot
. (Join-Path $PSScriptRoot 'paper-pilot-sequence.core.ps1')

# Every child is Node itself with tsx's loader (`node --import <loader> <script> ...`), not the tsx
# command-line wrapper: the wrapper starts the script in a second Node process whose preflight adds a
# hidden SIGINT handler that exits with 130 once the script's own one-shot SIGINT listener has run,
# so a watch or Stage B child cancelled with Ctrl+C ended before sealing its cancellation. The
# loader, the tsx version, the scripts and their arguments are unchanged.
$TsxLoader = ([System.Uri](Join-Path $RepoRoot 'backend/node_modules/tsx/dist/loader.mjs')).AbsoluteUri
$Node = (Get-Command -Name node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$WalletPath = Join-Path $RepoRoot '.tmp/virtual-wallet.json'

# One Windows command-line argument, quoted only when it must be (C runtime rules, as Node reads them).
function ConvertTo-PilotChildArgument([string]$Value) {
  if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
  $backslash = [char]92
  $quoted = New-Object System.Text.StringBuilder
  [void]$quoted.Append([char]34)
  $backslashes = 0
  foreach ($c in $Value.ToCharArray()) {
    if ($c -eq $backslash) { $backslashes++; continue }
    if ($c -eq [char]34) { [void]$quoted.Append($backslash, 2 * $backslashes + 1) } else { [void]$quoted.Append($backslash, $backslashes) }
    [void]$quoted.Append($c)
    $backslashes = 0
  }
  [void]$quoted.Append($backslash, 2 * $backslashes).Append([char]34)
  return $quoted.ToString()
}

<#
  Runs one child to its own end and returns @{ Code; Output }. The child is started through
  System.Diagnostics.Process in the current location, not as a PowerShell native command: on Ctrl+C
  PowerShell terminates a native command whose output it captures, before a watch or Stage B child
  could seal its own cancellation. Only standard output is redirected; standard error and standard
  input stay on this console, so the child receives the operator's Ctrl+C itself. Nothing here ever
  terminates the child: its end is awaited in a finally block as well, so a pipeline stop (Ctrl+C)
  that arrives while the child starts or runs reaches the sequence only after the child has ended.
  When the stop surfaces here, the child's exit code and output are written to the console. A child
  that seals and ends before PowerShell registers the stop returns here normally, and the stop then
  surfaces as this function returns: its result does not reach the core and is not printed (its
  sealed evidence and the final checks report it). Output is decoded with the console's output
  encoding and split into lines as a native command's output is, joined with LF.
#>
function Invoke-PilotChild([string]$Step, [string[]]$Arguments) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $Node
  $info.Arguments = (@($Arguments | ForEach-Object { ConvertTo-PilotChildArgument $_ }) -join ' ')
  $info.WorkingDirectory = (Get-Location -PSProvider FileSystem).ProviderPath
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.StandardOutputEncoding = [Console]::OutputEncoding
  $child = New-Object System.Diagnostics.Process
  $child.StartInfo = $info
  $reading = $null
  $returned = $false
  try {
    [void]$child.Start()
    $reading = $child.StandardOutput.ReadToEndAsync()
    $child.WaitForExit()
    # A pending pipeline stop surfaces at the next command (New-Object), still inside this try.
    $lines = New-Object System.Collections.Generic.List[string]
    $reader = New-Object System.IO.StringReader($reading.GetAwaiter().GetResult())
    while ($null -ne ($line = $reader.ReadLine())) { $lines.Add($line) }
    $result = @{ Code = [int]$child.ExitCode; Output = ($lines -join "`n") }
    $returned = $true
  } finally {
    $started = $true
    try { [void]$child.Id } catch { $started = $false }
    if ($started -and -not $returned) {
      # A pipeline stop (Ctrl+C) or a failure while the child started or ran: wait for its own end.
      if ($null -eq $reading) { $reading = $child.StandardOutput.ReadToEndAsync() }
      $child.WaitForExit()
      $code = $child.ExitCode
      [Console]::Out.WriteLine(('[PILOT_SEQUENCE_CHILD] {0} ended with exit code {1} (0x{2:X8}) while the sequence was stopping; its output follows.' -f $Step, $code, $code))
      [Console]::Out.WriteLine(([string]$reading.GetAwaiter().GetResult()).TrimEnd([char]13, [char]10))
    }
  }
  return $result
}

$config = @{
  Mode           = $(if ($PSCmdlet.ParameterSetName -eq 'Watch') { 'WATCH' } else { 'PRECHECK' })
  PinnedCommit   = $PinnedCommit
  EvidenceOutDir = $(if ($PSCmdlet.ParameterSetName -eq 'Watch') { $WatchOutDir } else { $PrecheckOutDir })
  PilotOutDir    = $PilotOutDir
  WatchPolicy    = $(if ($PSCmdlet.ParameterSetName -eq 'Watch') { $WatchPolicy } else { '15m' })
  ClockServer    = 'time.windows.com'
  Execute        = [bool]$Execute
  WalletSha256   = '7F2C2353AC2F62CAC1BB98703742AB19C74AC5521635AF6F49BBE777AD020ED9'
  Scripts        = @{
    Handoff  = 'backend/src/scripts/paper-pilot-handoff.ts'
    Precheck = 'backend/src/scripts/fresh-amm-v4-precheck.ts'
    Watch    = 'backend/src/scripts/fresh-amm-v4-watch.ts'
    Runner   = 'backend/src/scripts/paper-single-candidate-diagnostic.ts'
  }
}

$hooks = @{
  # Each child runs once, to its own end; its standard output is captured, its standard error goes
  # to the console.
  RunChild    = {
    param($Step, [string[]]$Arguments)
    return Invoke-PilotChild $Step (@('--import', $TsxLoader) + $Arguments)
  }
  Wait        = { param([long]$Ms) Start-Sleep -Milliseconds $Ms }
  WalletHash  = { (Get-FileHash -Algorithm SHA256 -LiteralPath $WalletPath).Hash }
  PathExists  = { param($Path) Test-Path -LiteralPath $Path }
  # Four-hour policies only: one read-only NTP sample (measures; sets nothing). Judged by the core.
  ClockCheck  = {
    param([string]$Server)
    $output = & w32tm /stripchart "/computer:$Server" /samples:1
    return @{ Code = [int]$LASTEXITCODE; Output = (@($output) -join "`n") }
  }
  # Operator cancellation is Ctrl+C: it reaches a running child in the same console, which seals its
  # own cancellation and ends; then it stops this script, and the finally block still attempts the
  # final checks.
  IsCancelled = { $false }
  # Written straight to the console, not through the PowerShell pipeline, so the core's summary
  # still prints while a pipeline stop (Ctrl+C) is propagating through its finally blocks.
  Log         = { param($Line) [Console]::Out.WriteLine([string]$Line) }
}

# The core prints the one summary (outcome, original failure, final-check failures) from its own
# finally block, which also runs when a pipeline stop means it never returns here.
$result = Invoke-PilotSequence -Config $config -Hooks $hooks
if ($result.Outcome -eq 'INERT') { exit 0 }
if ($result.Outcome -eq 'COMPLETE') {
  Write-Host '[PILOT_SEQUENCE] Sequence complete (decision-only; no buy, no position). No rerun.'
  exit 0
}
exit 1
