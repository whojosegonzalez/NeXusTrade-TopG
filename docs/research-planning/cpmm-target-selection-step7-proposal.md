# CPMM Target Selection for the Next V4 Capture (Step 7, Proposal Revision 1)

**Status**: proposal only, for review. Nothing here is implemented, requested, approved or
authorized: no provider or RPC request, no discovery, no operator packet and no capture. No limit,
policy, threshold, profile or pin changes. Every qualification and admission flag stays `false`,
and PAPER_SIMULATION remains the only mode. The bounded LP screen it relies on is drafted
separately for review in [`cpmm-lp-screen-step7-contract.md`](cpmm-lp-screen-step7-contract.md).

## 1. Why

Capture `cpmm-active-window-05` (`STEADY/WSOL`, V4) is sealed and verified, but it cannot qualify
for two independent reasons (assessment §8.38.59, runbook §41):

1. **LP**: `0%` burned against the `90%` requirement (`CPMM_HOLDER_BURN_ONLY_V1`,
   `BELOW_THRESHOLD`). Burn can only be established on chain, and this pair has none.
2. **Activity**: the decision window `W` was quiet. Nothing was placed in it by the stream or the
   address index, and the unreviewed quiet-window policy refused it.

The LP failure decides the pair. Burned LP cannot come back, and new LP issued by deposits only
lowers the burned share, so a pair at `0%` cannot pass without new burns. A quiet window is a
property of one minute. That fixes the order of the screens. A candidate that fails the LP
requirement can never qualify however active it is, so the LP comes first. Activity comes second,
close to the capture, because it decays: `STEADY/WSOL` showed `20` records in `310 s` on
2026-12-01 (activity check 03) and about `0.53` per minute before capture 05.

## 2. Fixed inputs (unchanged)

- **LP requirement**: `CPMM_HOLDER_BURN_ONLY_V1` under `CPMM_LP_EVIDENCE_POLICY_V1` (pinned source
  `b3187ae`). With `issued = lp_supply - 100` and `burned = issued - lpMintSupply`, it passes when
  `100 * burned >= 90 * issued`. The LP mint must be the canonical PDA under SPL Token, with the
  pool's decimals (`9`), the CPMM authority as mint authority and no freeze authority. LP held by a
  lock program or a burn-style address is outstanding supply and is not counted (LP contract
  §9 L2).
- **Other security requirements**: mint and freeze authority disabled, canonical SPL Token, and
  RugCheck `AVAILABLE` with all four fields plus a bundler `QUALIFIED_PAPER_PROXY` result
  (`CPMM_T3_REQUIREMENT_POLICY_V1`). Strategy thresholds stay in strategy integration.
- **V4 limits** (`ac8d7f1f...1ae4`): `34` HTTP attempts. `SOLANA_RPC` gets `32`: `10` reserved
  (including `2` for security) and `22` transaction retrievals across the whole `300 s`
  observation. `RUGCHECK` and `SOLANA_TRACKER` get `1` each. Pacing is `2,500 ms`, with `4`
  outstanding handoffs and an `8`-entry queue.
- **Window**: `W = [cutoffBlockTime - 60,000 ms, cutoffBlockTime)`, with enumeration no earlier than
  `tAck + 65 s`. `W` is the on-chain minute that ends about a minute after the subscription
  acknowledgement.
- **Pending policies**: quiet window, no-target swap and in-window failed transaction. All three
  are unreviewed, and each refuses any window that invokes it.

## 3. Screen 1: LP holder burn (first)

**Pass**: the accepted evaluator returns `QUALIFIED`, that is at least `90%` holder burn with every
LP mint check passed. The threshold stays `90%`. `BELOW_THRESHOLD` and every `REFUSED` code are
not passes.

**Margin ranks passes only.** For passing candidates, the margin is the exact burned share
`burned / issued` minus `90%`. It orders which pass to carry to screen 2 first. It never turns a
fail into a pass, never excludes a pass, and is not a forecast. A deposit between the screen and
`D` lowers the share, and only the capture's own check at its `D` counts.

**What establishes it**: the same evidence the accepted evaluator
(`evaluateRaydiumCpmmLpEvidence` in `RaydiumCpmmLpEvidence.ts`) takes inside an active-window
run. That is one `getMultipleAccounts` batch of `[pool, vault0, vault1, lpMint]` (`confirmed`,
`base64`, with `minContextSlot`), all four accounts at one provider context slot, as the Stage 4c
`LP_BATCH`. The evaluator runs the accepted pool-state adapter over the pool and both vaults. It
refuses with `REQUESTED_ACCOUNT_MISMATCH` unless the requested vaults and LP mint are the ones the
pool records. It then checks the LP mint, its canonical PDA and the supplies. A batch without the
vaults cannot be evaluated, so the screen always requests all four.

**Per-candidate request budget**:

| Candidate                                                                                                     | Requests                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retained vault addresses (a sealed acquisition `accounts.json` lists `POOL`, `VAULT0`, `VAULT1` for the pool) | **One** LP batch. The LP mint is the canonical PDA, derived offline; the batch re-checks every address against the pool at its own slot                                                       |
| New pool (no retained acquisition)                                                                            | **One** bounded discovery read, `getMultipleAccounts([pool])`, the same form as the acquisition's `CPMM_POOL_VAULT_DISCOVERY`, to read the vault and LP mint addresses, then **one** LP batch |

At most `2` `SOLANA_RPC` requests per candidate. No provider lane, WebSocket, transaction
retrieval or retry. The tool and its evidence are specified in the
[LP-screen contract](cpmm-lp-screen-step7-contract.md).

**Shortlist clues, not screen evidence.** Public burn and locker figures have their own
definitions, which are not the holder-burn share, and their own timestamps. They may order or
shortlist candidates for screen 1. They never pass or exclude a candidate.

| Clue                                                                                     | Source and definition                                                                                                                          | Recorded                                                                                                                                                                                                                 | Relation to holder burn                                                                                             |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Raydium v3 `burnPercent`                                                                 | Raydium's public pool-info API (`api-v3.raydium.io/pools/info/ids`); Raydium's own definition, not documented or reproduced in this repository | `2026-12-01T02:06:03.655Z` (assessment §8.38.40): `CEO/WSOL` `99.99`, `STEADY/WSOL` `96.88`, `USELESS/WSOL` `98.43`                                                                                                      | Not the same quantity. `STEADY/WSOL` read `96.88` while its holder-burn share at capture 05 (`2026-12-06`) was `0%` |
| RugCheck `markets[].lp.lpLockedPct`, with `lpLocked`, `lpUnlocked` and the `lockers` map | RugCheck token report; RugCheck's own lock figure and locker entries                                                                           | Capture 05 RugCheck body, dispatched `2026-12-06T08:35:37.640Z`, completed `08:35:38.328Z`: `98.51` for the target market; locker entry type `raydium_locker`, token account the system program address, unlock date `0` | A lock claim. Under L2 locked LP is outstanding supply and does not count; the same LP is `0%` burned               |

## 4. Screen 2: recent activity (second)

This screen is applied only to candidates with a **fully reproduced `PASS`** from screen 1 (the
LP screen's `--verify` exits `0`, recomputation `REPRODUCED`, recorded and recomputed result both
`PASS`; LP-screen contract §5.3), in margin order, as close to the planned capture as practical.
A `PASS` that is redacted, withheld or not reproduced does not admit a candidate. Its request is counted separately from screen 1.

**What establishes it**: one `getSignaturesForAddress` page of `20` (`confirmed`) through the
existing, reviewed `cpmm-pool-activity-check.ts`, unchanged. The page is sealed, and `--verify`
works without credentials. It reports address-activity metadata only: no decoded swaps, no stream
arrival times, no completeness.

**Heuristic acceptance** (not guarantees; for review):

| Signal from one page                     | Proposed heuristic                                           | Why                                                                                                                                                                                                               |
| ---------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Newest record age at check start         | `<= 60 s`                                                    | A pool silent for minutes is likely to leave `W` quiet, as in capture 05 (silent `3 min 41 s` around `W`)                                                                                                         |
| Pace (20 records over the observed span) | about `2` to `4` per minute (span about `5` to `10` minutes) | Below that, `W` is often empty: if arrivals were Poisson, `0.53` per minute would leave it empty about `59%` of the time and `2` per minute about `14%`. Above it, the `22` retrievals across `300 s` are at risk |
| Largest gap between consecutive records  | `< 60 s` preferred                                           | A gap longer than `W` can contain it entirely                                                                                                                                                                     |
| Clustering                               | `maxPerSlot <= 4`; flag more than `4` records within `10 s`  | `4` outstanding handoffs; no large burst has exercised the `8`-entry queue live                                                                                                                                   |
| Failed records                           | `0` preferred                                                | An in-window failed transaction invokes the pending failed-transaction policy                                                                                                                                     |

The page cannot show no-target swaps, which invoke the third pending policy. Only the capture can
find them.

## 5. What the retained evidence can establish

All retained evidence is local, under the git-ignored `data/research/`, and is read only.

| Retained evidence                                                                         | Establishes                                                                                                                                                                                                                                                                                                                                 | Does not establish                                                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Capture 05 security bundle (`STEADY/WSOL`)                                                | Holder burn `0%` at slot `478116321` (LP batch) with the expected LP mint; mint and freeze authority disabled; RugCheck and bundler bodies retained (RugCheck `AVAILABLE`, bundler `QUALIFIED_PAPER_PROXY`)                                                                                                                                 | Any other pool's LP or security                                                                                                  |
| Capture 05 history pages (`STEADY/WSOL`)                                                  | About `0.53` records per minute over `07:54:49Z`-`08:32:32Z` on 2026-12-06, and silence across `W`                                                                                                                                                                                                                                          | Current activity                                                                                                                 |
| Sealed acquisitions (`accounts.json`, `POOL`, `VAULT0`, `VAULT1`)                         | Vault addresses and pool-reported `lp_supply` at old slots for three pools: `CYBERLEEK/WSOL` `G8kgi7aU...iMGh` (latest slot `475980591`, capture 01), `WSOL/USDC` `47hq28mc...YUp4` (`473455432`, observation 02) and `STEADY/WSOL` `FA2wage4...MTkA` (`478115966`, capture 05). Each of these needs **one** LP batch, not a discovery read | LP mint supply, so no burn share; any current fact                                                                               |
| Activity checks 01 to 03 (`47hq...`, `G8kgi...`, `FA2wage4...`; 2026-11-24 to 2026-12-01) | Past address-activity metadata                                                                                                                                                                                                                                                                                                              | Current activity                                                                                                                 |
| Public shortlist (assessment §8.38.40, 2026-12-01)                                        | What public sources then claimed: shortlist clues (§3)                                                                                                                                                                                                                                                                                      | Any holder burn; `CEO/WSOL` and `USELESS/WSOL` have no retained acquisition, so each would need a discovery read and an LP batch |

**Conclusions available offline now**:

- `STEADY/WSOL` (`FA2wage4WKTwYgtPmkaxsegNYze7Anje4bYzZLHyMTkA`) fails screen 1 and is excluded.
  It could only pass after new on-chain burns, and that would need a new LP batch to establish.
- `WSOL/USDC` (`47hq...`) is not a useful candidate. The candidate mint, USDC, is widely
  documented to have an active mint and freeze authority, which would fail the authority
  requirement. No retained evidence establishes this; it is noted only to explain the exclusion.
- No other pool's holder burn or current activity is established by anything retained.

## 6. What would require a separately approved request

Each row needs its own review and explicit operator approval before it runs. None is requested here.

| Step                               | Requests                                                                                         | Counted as                   | Precondition                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------- | -------------------------------------------------------------------- |
| Candidate list refresh             | Non-credentialed public market metadata (Raydium v3, DexScreener, GeckoTerminal), as in §8.38.40 | Public metadata, no RPC      | Approval; the output is shortlist clues only                         |
| Screen 1, retained vault addresses | `1` `SOLANA_RPC` LP batch `getMultipleAccounts([pool, vault0, vault1, lpMint])`                  | Screen 1                     | The LP screen tool reviewed and implemented offline first            |
| Screen 1, new pool                 | `1` `SOLANA_RPC` discovery read `getMultipleAccounts([pool])`, then `1` LP batch                 | Screen 1 (`2` requests)      | As above                                                             |
| Screen 2, per screen-1 pass        | `1` `SOLANA_RPC` `getSignaturesForAddress` page (limit `20`) via `cpmm-pool-activity-check.ts`   | Screen 2, counted separately | Its own operator packet and approval, as for checks 01 to 03         |
| V4 capture on the chosen pool      | Up to `34` HTTP attempts under the unchanged V4 limits                                           | The capture                  | A new operator packet (`cpmm-active-window-06`), review and approval |

So a retained-vault candidate costs `1` request to screen for LP and `1` more for activity if it
passes, and a new pool costs `2` and `1`. Neither screen guarantees the result at `D`. The V4
capture re-establishes the LP, authorities and providers at its own `D`, and only that counts.

## 7. Proposed order

1. Review this proposal and the [LP-screen contract](cpmm-lp-screen-step7-contract.md).
2. Implement the LP screen offline, with synthetic credentials and an injected or blocked fetch,
   and review it.
3. With separate approval, refresh the candidate list from public metadata (shortlist clues only).
4. With separate approval, run screen 1 on the shortlist. Verify each bundle without credentials,
   keep only fully reproduced `PASS` results, and rank them offline by margin.
5. With separate approval, run screen 2 on those passes in margin order, shortly before a planned
   capture.
6. Prepare a V4 packet for one pool that passed both screens, for review and separate approval.

## 8. Questions for review

1. Is the margin ranking enough, or should screen 2 skip passes whose margin is very small (a
   ranking cut-off, not a threshold change)?
2. Many pools may lock LP instead of burning it, as the RugCheck and Raydium clues suggest. If few
   active pools pass, is the burn-only requirement still the intended one for a paper pilot?
   Changing it would be a separate policy review; this proposal keeps it unchanged.
3. Should the quiet-window policy be reviewed rather than relying on activity screening? This
   proposal assumes it stays pending.
