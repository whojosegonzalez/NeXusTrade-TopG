# Step 7 CPMM LP Screen Revision 4: Implementation Record (Offline)

Implements [`cpmm-lp-screen-step7-contract.md`](cpmm-lp-screen-step7-contract.md) (revision 4,
`747128d`), with the Appendix A guard applied first. Offline only:

- synthetic credentials, an injected or blocked `fetchFn`, and an injected clock and timers;
- no live run, provider request, socket, `.env` read or operator packet;
- `PAPER_SIMULATION` only, with every qualification and admission flag `false`;
- the 90% threshold and the budget of 1 (retained) or 2 (discovery) `SOLANA_RPC` requests are
  unchanged.

The candidate is local for independent review. Operator-packet preparation and provider requests
need separate approvals.

## 1. Commits

| Commit    | Change                                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `67f91e5` | `PaperRequestSession.dispatch`: the Appendix A guard, placed right after the dispatch timestamp read and before budget accounting. If `now >= deadlineMs`, the dispatch is refused with `LIFETIME_EXPIRED`. Adds five focused tests (`PaperRequestSession.test.ts`) and includes them in the guarded config.  |
| `09377b0` | Pin refresh: `requestSession` / `session` `bebe191` → `67f91e5` in `cpmm-active-window.ts` (two places), `cpmm-pool-observation.ts` and the CL12 expectation.                                                                                                                                                 |
| `54a0282` | `cpmm-lp-screen.ts`, `cpmm-lp-screen.test.ts` (LS01–LS43), `cpmm-lp-screen-components.ts`, and the guarded-config include.                                                                                                                                                                                    |
| `c612ed8` | The screen's own pin: `screen` `54a0282` (`cpmm-lp-screen.ts`).                                                                                                                                                                                                                                               |
| `74194b7` | Runner pin: the exact paths of `PaperRequestSession.test.ts`, `cpmm-lp-screen.ts`, `cpmm-lp-screen-components.ts` and `cpmm-lp-screen.test.ts` added to `ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER`, with near-miss refusals. The guard's modification of `PaperRequestSession.ts` is **not** accepted (§5.12). |

### Guard tests (`PaperRequestSession.test.ts`)

The clock is armed from inside `precondition`, so the final admission check reads `deadline - 1`
and the dispatch timestamp reads `deadline`:

1. Crossing on the first dispatch: `dispatched: false`, `LIFETIME_EXPIRED`, 0 fetches, ledger
   empty, `httpAttempts` 0, `budgetManagerAttempts` 0, state `STOPPED`.
2. A timestamp past the deadline is refused in the same way.
3. A crossing after an earlier successful dispatch: the fetch count stays 1, and the ledger and
   budget are unchanged.
4. Control: a dispatch timestamp of `deadline - 1` dispatches.
5. The same `deadline - 1` control after an earlier dispatch.

## 2. Acceptance coverage (`cpmm-lp-screen.test.ts`, guarded config, offline)

Every case runs through the real `PaperRequestSession` with a counting fake fetch, virtual timers
and acquisitions sealed by the accepted acquisition sealer.

| Id        | Test                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LS01      | "LS01": import, `--help` and dry runs on both paths: no configuration, transport, request or write                                                                                                                                                                                                                                                                                                                                                    |
| LS02/LS35 | "LS02/LS35": retained path, one batch at floor `A`, `PASS` reproduced; budget 1                                                                                                                                                                                                                                                                                                                                                                       |
| LS03      | "LS03": an acquisition slot days older than the batch slot is the floor                                                                                                                                                                                                                                                                                                                                                                               |
| LS04      | "LS04": `ACQUISITION_DEPENDENCY_REQUIRED` and `_NOT_APPLICABLE` (exit 1), also through the CLI                                                                                                                                                                                                                                                                                                                                                        |
| LS05      | "LS05": another valid acquisition gives `ACQUISITION_DIGEST_MISMATCH`; a byte changed in the bound acquisition gives exit 4                                                                                                                                                                                                                                                                                                                           |
| LS06      | "LS06": the plan's slot or a vault edited and resealed gives `ACQUISITION_BINDING_MISMATCH`                                                                                                                                                                                                                                                                                                                                                           |
| LS07      | "LS07": an acquisition for another mint, or one failing integrity, is refused before configuration                                                                                                                                                                                                                                                                                                                                                    |
| LS08/LS35 | "LS08/LS35": two paced requests; the batch is byte-equal to the rebuild; budget 2                                                                                                                                                                                                                                                                                                                                                                     |
| LS09–LS13 | One test per case, named after it                                                                                                                                                                                                                                                                                                                                                                                                                     |
| LS14–LS21 | One test per case, named after it (faithful malformed bodies, binding, genuine overflow, short prefix, 16,384 bytes, `NOT_READ`)                                                                                                                                                                                                                                                                                                                      |
| LS22–LS27 | One test per case, named after it (ledger, `T0`, late `S`, late-`S` edit, `T0 + 24,999`, stall)                                                                                                                                                                                                                                                                                                                                                       |
| LS28/LS29 | "LS28" and "LS29": signals in every phase, including after the batch settles and after `S`                                                                                                                                                                                                                                                                                                                                                            |
| LS30–LS34 | One test per case, named after it                                                                                                                                                                                                                                                                                                                                                                                                                     |
| LS36–LS38 | "LS36" precedence, "LS37" ranking, "LS38" static check                                                                                                                                                                                                                                                                                                                                                                                                |
| LS39–LS41 | One test per case, named after it, plus a "rebuild" unit test                                                                                                                                                                                                                                                                                                                                                                                         |
| LS42      | Retained batch, discovery request, and the batch after a successful discovery. Each time: no additional fetch, `budgetManagerAttempts` unchanged (`httpAttempts` too, asserted for the retained batch and after discovery), no ledger entry for the blocked dispatch, outcome `NO_BATCH:DEADLINE_BEFORE_DISPATCH`, exit 3 on live and verify, stop reason `LIFETIME_EXPIRED`. After discovery: 1 fetch, ledger `[discovery]`, budget 1, rebuild `ok`. |
| LS43      | A dispatch timestamp of `deadline - 1` dispatches, is ledgered at `deadline - 1` and gives `PASS`, exit 0                                                                                                                                                                                                                                                                                                                                             |
| Pins      | "pins": every key in `CPMM_LP_SCREEN_COMPONENT_VERSIONS` resolves to its source's `git log -1` commit                                                                                                                                                                                                                                                                                                                                                 |

Result: 44 of 44 tests passed in three consecutive runs.

## 3. Checks outside the suite

1. **Guarded suites.** See §6 for the commands and their exit codes.
2. **Pin checks.** The active-window and observation pin check passed with 29 pins and 0 stale. The
   LP-screen pin test passed with 9 pins.
3. **Historical verification.** These were plain `--verify` runs with no credentials, of AW01–AW05,
   observations 01–04, activity checks 01–03 and retrospective 01. They ran before the guard and
   after `c612ed8`. See §6.
4. **Local AW05 check (§10, not in CI).** The screen's evaluator path ran on
   `cpmm-active-window-05-security/exchanges/lp-batch.json` with its recorded inputs: request id 7,
   `minContextSlot` `478116284`, and `[pool, VAULT0, VAULT1, LP mint]`, where the LP mint equals
   `PDA(pool_lp_mint, pool)`. `S` was the recorded `D` (`1796546142667`). It gave `BELOW_THRESHOLD`,
   burned `0` of `3209492104228`, `FAIL`, and margin `null`. The run was read-only: the `data/research`
   inventory digest is unchanged.

## 4. Plan digests

### 4.1 New plan digests (this implementation; inert dry runs, nothing written)

LP screen, with pool `FA2wage4…MTkA`, mint `AvvXpCVp…8hFT` and run ID `cpmm-lp-screen-01`. The dry
runs used a scratch project root that holds an empty `data/research/cpmm-lp-screens` and a copy of
the `cpmm-active-window-05` acquisition. The real `data/research` has no LP-screen root, and none
was created.

| Plan                                          | At `c612ed8` (screen pin `54a0282`)                                | Current, at `895fbc2` (screen pin `f160d80`, §7)                   |
| --------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `--help` template (`DISCOVERY`, placeholders) | `3556c242eab2e70925383316610f3fc40894b03dd6369831d656f25f1aae9443` | `16c5787e3794c798d403b740f95a7ee8cf8653a8b762976a1f8f7caa50e74873` |
| Dry run, discovery path                       | `000e9c0882efd6edd5b951a692f3a5e7400f3f292a852994fed23627fc71910b` | `b828fbf39acaeb68f63a163979879aa6448f21052b5cedcc40361028b0317b61` |
| Dry run, retained path (AW05 acquisition)     | `d5c16504c2f30cce4eb40b3971cc1164039954436d4d895a45675c01f3b1dfc2` | `09ddd19a33f2a1995d13b7e07084816abe9144893bb14cfdd42bbee18e6b45d8` |

The LP plan digests changed only because the `screen` pin moved. The plan content is otherwise
unchanged.

Active window and observation plans. These are dry runs for `cpmm-active-window-06` and
`cpmm-observation-05`. They changed only because the `requestSession` pin moved from `bebe191` to
`67f91e5`:

| Plan                 | Before the guard (`747128d`)                                       | After the pin refresh (`09377b0`)                                  |
| -------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| V1                   | `94fecb9bd27f84cd32c1fd3b88d3cc660dd4804a079c9a6176f70aa2a7647c47` | `12ef9c9c9e01150617124e5ff7e39dc3a3bb0f7027603203016f77e03d44492c` |
| V2                   | `dc645ee1fcf6d78f6baa8bfad3fca6d7c06fad63489b1958f1fe5856b8c63c11` | `b7d8d9ef800fdbd4d711caa2efe4652654b0e2a54b3b4f8e93d0300eae9f3e3a` |
| V3                   | `a970283bef639a7dd3050a1ff11658c4db94b2904e591aeb5e2ef6e3ed564808` | `203aa5160ce65c51ef0492c7403b7814bbd83d17b9d1e7d5acf02aa03f0dac24` |
| V4                   | `4a1b8db9088cdb102606d5123de4a2276091af5ec2b0febb202b4ce0c250faae` | `3a57b08356c46e636e77fe0a4faabc51b38ad9ae384cd0c581a931c34a00f9ec` |
| Observation short    | `fe99ec364bb079b593e17e0727cd43a80e19bb9d0a5de952c74f991e1acd38e9` | `6a9a155801006d33997d18be83ef2fc22be065d3c974f8f9e7fe8e7f01a108b4` |
| Observation extended | `f29b134cac9be530b0956cda6229ea8a58b313b1485e970b51f71dcefb61c5c5` | `e917a89ada94c0ea7db269e2ead20d7f63c4987521957b0bec459b40b29907ad` |

### 4.2 Historical capture digests (unchanged, for reference only)

These are the digests recorded for capture 05 (AW05). They are sealed evidence and are not
recomputed by this work:

| Digest         | Value                                                              |
| -------------- | ------------------------------------------------------------------ |
| AW05 dry plan  | `1ed402a4d6f4ec531d27531b9a0e7a34a5497eb97eefd63684bec61d6eed6e5d` |
| AW05 live plan | `129a67ad28753a3f261639782542120ebbdbf91a44f08592c05a36c7be24b32e` |
| AW05 V4 limits | `ac8d7f1f600228e7cb46fe7903e8071c0d6041036b3f5679db1b920d134d1ae4` |

A new plan digest is never a substitute for a capture digest. Historical bundles still verify
against their own recorded plans (§6).

## 5. Deviations and clarifications

Items 2 to 8 and 11 are now reconciled in the contract text (contract §0, "Implementation
reconciliation"). Item 12 is resolved (§7).

1. **Pins in a third file.** `cpmm-lp-screen-components.ts` holds `CPMM_LP_SCREEN_COMPONENT_VERSIONS`
   and `_SOURCES`. If the screen's pin lived in `cpmm-lp-screen.ts`, pinning would change the file
   being pinned.
2. **Three more pins.** §6.4 lists five components and the screen. The implementation also pins
   `requestSession` (`PaperRequestSession.ts`), `poolAccountResponse`
   (`CpmmPoolAccountAcquisition.ts`, the response validator used by the rebuild) and `poolParser`
   (`RaydiumCpmmParser.ts`), because each one decides recorded behaviour.
3. **The dependency flag is checked as soon as the plan is read.** The verifier refuses with exit 1
   (`ACQUISITION_DEPENDENCY_REQUIRED` or `_NOT_APPLICABLE`) right after integrity and plan parsing,
   before the ledger, because the path is known only from the plan. The acquisition checks themselves
   (exit 4) stay in step 5.
4. **`NO_BATCH:DISPATCH_REFUSED:<code>`.** §8.1 names only `DEADLINE_BEFORE_DISPATCH` for a request
   that was not dispatched. A refusal for any other reason (for example `BUDGET_MANAGER_DENIED` or
   `REQUEST_SESSION_STOPPED`) is recorded with this code, with no ledger entry, and exits 3. A
   `LIFETIME_EXPIRED` refusal, whether it comes from the error or from the stop reason, is still
   `NO_BATCH:DEADLINE_BEFORE_DISPATCH`.
5. **Which `notEvaluatedReason` wins.** A late `S` takes precedence over `EVALUATOR_REFUSED:<code>`.
   Both exit 3. The evaluator's result is kept unchanged in either case.
6. **Recorded `batchInputs`.** These are the inputs of a dispatched batch only. If the batch was
   blocked at dispatch (LS42), the field is `null`, as the verifier's step 7 expects. The plan and
   the discovery derivation still show the inputs.
7. **Dry run.** A dry run refuses a missing root (`data/research/cpmm-lp-screens`) in the same way as
   `--live`, and never creates it.
8. **Order in `--live`.** Configuration and signal handlers are set up before the single
   non-recursive `mkdir` of the run directory. A configuration failure therefore leaves nothing
   behind.
9. **Async PDA.** The installed `@solana/web3.js` 3.1.1 has only the async
   `PublicKey.findProgramAddress`. As a result `cpmmLpMintAddress` and
   `reconstructBatchInputs(bytes, id, pool, mint)` are async. Their results and refusal codes match
   §4.2.
10. **Test harness.** The virtual scheduler waits for in-flight `crypto.subtle` calls before it
    steps virtual time. The async PDA derivation runs on the thread pool, so without this wait a
    slow digest could look idle or let a timer fire early. LS38 checks the code for forbidden methods
    with comments removed, because the header comment names what is excluded.
11. **Appendix A status.** The guard is applied at `67f91e5`. The contract text, including "for
    review, not applied", was left as reviewed. This record is where the change is recorded.
12. **Resolved in §7: the paper-pilot runner pin refused the guard.** `PaperRequestSession.ts` is a reviewed
    runner dependency. Since `67f91e5`, `git diff --name-status` from `REVIEWED_RUNNER_COMMIT`
    shows `M backend/src/candidate-scanner/PaperRequestSession.ts`. `checkPin` therefore reports
    `REVIEWED_RUNNER_DEPENDENCY_CHANGED` for any pinned commit at or after the guard, and handoff
    test H-12 (the live-repository check) fails on that one line. The four new files are allowed
    at `74194b7`, so the modification is the only remaining difference. Accepting it means adding
    the new blob to a reviewed-modification table, as `2b3a631` did for the lockfile. That step
    approves a change to the reviewed runner, so it is left for the independent review and has
    not been done here.

## 6. Commands and exit codes

All commands ran from the repository root, offline, with no credential variables set.

| Command                                                                                                                          | Exit                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node node_modules/vitest/vitest.mjs run --config scripts/vitest.cpmm-scripts.config.ts src/scripts/cpmm-lp-screen.test.ts` (3×) | `0` each (44/44)                                                                                                                                                                |
| `node node_modules/vitest/vitest.mjs run --config scripts/vitest.cpmm-scripts.config.ts`                                         | `0` (18 files, 867 tests)                                                                                                                                                       |
| `node node_modules/vitest/vitest.mjs run --config scripts/vitest.handoff-watch.config.ts`                                        | `1`: H-12 only, 26 of 27 pass (§5.12)                                                                                                                                           |
| `node ../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` (in `backend/`)                                              | `0`                                                                                                                                                                             |
| `eslint` and `prettier --check` on the new files                                                                                 | `0`                                                                                                                                                                             |
| Active-window and observation pin check (read-only `git log` comparison)                                                         | `0` (29 OK, 0 stale)                                                                                                                                                            |
| Historical `--verify` set, before the guard and after `c612ed8`                                                                  | Identical to the baseline (§6.1)                                                                                                                                                |
| AW05 local check (§3.4)                                                                                                          | `0`                                                                                                                                                                             |
| Session-consumer config (`src/candidate-scanner`, `src/paper`, single-candidate diagnostic; offline guard), run from `backend/`  | `0` in an earlier full run started at 15:42, during the guard work (1871/1871). At `74194b7`: `1` (1868/1871), then `0` twice for the two affected files alone (179/179) (§6.2) |

### 6.1 Historical verification

This was plain `--verify` with no credentials, before any code change (`747128d`) and after
`74194b7`. Exit codes before and after:

| Run          | Exit |
| ------------ | ---- |
| AW01–AW05    | `2`  |
| OBS01, OBS02 | `0`  |
| OBS03, OBS04 | `2`  |
| ACT01–ACT03  | `0`  |
| RETRO01      | `0`  |

Every stdout, stderr and exit file was byte-identical before and after. The digest list's digest
was `af300b8752858229` both times.

### 6.2 Session-consumer failures not reproduced

The full consumer run at `74194b7` failed three tests:

- two `RaydiumTransportObservationProbe` `--reconcile` deadline tests that assert real elapsed
  time (`666 < 350` and `272 < 250` ms);
- `PaperTradingDaemon` E8-08, a Windows `EPERM` on the rename of a temp journal file.

The same two files passed twice when rerun on their own. An earlier full run passed all 1871 tests,
but it started while the guard was being committed, so it is not established whether that run
included the guard. The failures are treated as timing and file-lock flakes on this host, not as
guard regressions.

### 6.3 Preservation

- The `data/research` AW05 inventory is 53 files, digest
  `3e3538b3ca0ca7a22fdb2968d62caeab44c7d6db18d223a03866b4d2440dee01`. That is sorted per role in
  role order, with `path sha256` lines joined by a newline. All six manifest hashes are as recorded.
- No `data/research/cpmm-lp-screens` was created.
- `.tmp/aw04-packet/attempt.started` and `.tmp/aw05-packet/attempt.started` are present and empty.
- `.tmp/virtual-wallet.json` is `7f2c2353…020ed9`.
- There are six `.tmp/review-*` entries, untouched.
- No operator script was run.

## 7. Review follow-up (after `37b48eb`)

Independent review accepted the shared deadline guard at `67f91e5` and named three LP verifier
gaps. All of this work is offline and local.

| Commit      | Change                                                                                                                                                                                                                                                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `458ff6c`   | The reviewed `PaperRequestSession.ts` blob `4a54ca656f814117dc3e996cd0368b9b0ee405db` (mode `100644`, type `blob`) is recorded in `REVIEWED_TREE_MODIFICATIONS`. The file stays under the runner pin. The new test H-17 is listed below. H-02, H-13 and H-14 now use `GlobalResourceBudgetManager.ts` as their example of an unreviewed dependency. |
| `f160d80`   | The three verifier fixes and the regressions LV1 to LV3. LS06 now edits the acquisition and its declared request together.                                                                                                                                                                                                                          |
| `895fbc2`   | Pin refresh: `screen` `54a0282` → `f160d80`.                                                                                                                                                                                                                                                                                                        |
| This commit | Contract reconciliation (§0, §5.2, §6.1, §6.2, §6.4, §7.1–§7.3, §8.1, §10, §11, Appendix A) and this section.                                                                                                                                                                                                                                       |

**H-17** accepts only the reviewed blob. It refuses each of the following:

- the pre-guard runner blob `1e3fb47384df5ae9ba066ad354cbddf4b1ac4331`, an arbitrary blob and a
  near-miss blob;
- the file missing, deleted or re-added;
- the reviewed object id with mode `100755`, `120000`, `040000`, `160000`, or with type `tree`;
- duplicate entries (`REVIEWED_RUNNER_COMPARISON_FAILED`);
- changes to its budget manager, its stream helpers or near-miss siblings;
- the guard test as a modification rather than an addition.

H-17 also reads `git ls-tree` on this repository: `HEAD` holds exactly the reviewed blob, and the
reviewed runner held `1e3fb473…`. A mutation check that records a wrong blob fails H-17. H-12
still passes in that case, because its tree listing comes from the map itself.

**Verifier gaps.** Each regression was also run against the previous verifier (`37b48eb`), where
it fails:

| Gap                                                                               | Fix                                                                                                                                                                                                                                                                                  | Regression | Previous verifier    |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | -------------------- |
| Discovery completion at or before the batch dispatch                              | Ledger step: `LEDGER:DISCOVERY_NOT_COMPLETE_BEFORE_BATCH` for a later or `null` completion. Exact equality is accepted                                                                                                                                                               | LV1        | Exit `0`             |
| Outcome and ledger consistency before a redacted or withheld discovery is limited | Step 5 checks the outcome against the batch entry and the recorded derivation (classification `null`, refusal code, inputs) before adding `DISCOVERY_BODY_<state>`. Coherent no-batch bundles stay `2`                                                                               | LV2        | Exit `2`             |
| Declared requests against the canonical request plan                              | Plan step: `requests` must equal `buildLpScreenPlan(...).requests` for the plan's path, target, LP mint and acquisition, giving `PLAN:REQUESTS`                                                                                                                                      | LV3        | Exit `0`             |
| Recorded rebuild inputs when the discovery body is unavailable                    | When the body is `REDACTED` or `WITHHELD` and the record claims `rebuild.ok = true`, step 5 requires exactly `vault0`, `vault1`, `lpMint` and `contextSlot`, well formed, with `lpMint` equal to the plan's: `DISCOVERY_REBUILD_INPUTS_INVALID:<FIELD>`                              | LV4        | Exit `2`             |
| Recorded rebuild inputs bound to the sent batch                                   | With a batch entry over an unrebuildable discovery, step 5 requires `batchInputs` to equal the plan the validated recorded inputs describe, and step 6 binds the batch request to it with the ledger's `jsonRpcId`. Used for consistency only; evaluation still needs rebuilt inputs | LV5        | Exit `2` or `6`      |
| Recorded batch inputs without a batch entry                                       | Step 7 requires `batchInputs` to be explicitly `null` whenever the ledger has no batch entry, whether or not discovery was rebuilt: `MISMATCH:BATCH_INPUTS`                                                                                                                          | LV6        | Exit `2`, `3` or `6` |

The LP suite now has 50 tests (LS01–LS43, the rebuild unit test, the pin test and LV1–LV6). LV4
to LV6 were added in the follow-up branch `codex/step7-cpmm-lp-screen-rebuild-inputs`; their
previous verifiers are `5e5d7fc` (LV4), `2c78641` (LV5) and `bef6574` (LV6).

**Commands** (repository root; `TEMP`, `TMP` and `TMPDIR` set to `.tmp/isolated` and `HUSKY=0`,
as in `scripts/verify-isolated.mjs`):

| Command                                                                                                           | Exit                                                              |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `node node_modules/vitest/vitest.mjs run --config scripts/vitest.cpmm-scripts.config.ts`                          | `1`, `1`, then `0` (18 files, 870 tests); see below               |
| `node node_modules/vitest/vitest.mjs run --config scripts/vitest.handoff-watch.config.ts`                         | `0` (28 tests, H-12 and H-17 included)                            |
| Standalone active-window and observation pin check (read-only `git log` comparison)                               | `0` (29 pins, 0 stale; the LP-screen pin test passes with 9 pins) |
| `tsc --noEmit -p backend/tsconfig.json`, `eslint` and `prettier --check` on the changed files, `git diff --check` | `0`                                                               |
| LP plan digests and the AW05 local check (§3.4, §4.1), unchanged result: `BELOW_THRESHOLD`, burned `0`, `FAIL`    | `0`                                                               |

**Isolated-temp timeouts (open, environmental).** The first two full `cpmm-scripts` runs under
`.tmp/isolated` each failed on a timeout in a file this work does not touch:

- SE04 in `cpmm-security-evidence.test.ts` hit its 5,000 ms test limit. That file passed alone
  (72 of 72).
- The `afterAll` cleanup in `cpmm-pool-observation-evidence.test.ts` (`rmSync` of its own temp
  folder) hit the 10,000 ms hook limit. All 870 tests passed in that run.

The third full run passed (exit `0`). The observation file run alone passed all 107 tests but hit
the same cleanup timeout. On this host, `.tmp/isolated` is on drive `U:` and already holds 188 MB
of earlier runs' fixtures, which were left in place as the verify script requires. The
non-isolated run at `37b48eb` (§6) passed both files. Windows and Ubuntu CI should show whether
the timeouts belong to this host.

The full isolated verification (`node scripts/verify-isolated.mjs`) and the Windows and Ubuntu CI
have not been run. The candidate stays local for review first.
