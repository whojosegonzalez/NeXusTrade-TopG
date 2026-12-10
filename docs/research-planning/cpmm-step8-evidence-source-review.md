# Step 8 Evidence-Source Review: Developer Disposal (D10) and Market Inputs (Offline; Design Review Only)

**Status**: design review only, 2026-12-09.

- Nothing here is implemented, adopted or authorized. No request was made, no credential or `.env` was read, and no sealed or retained file was changed.
- The handoff stays report-only (H6), and every threshold is unchanged (`BUY_GATE_DEFAULTS`, T3-3).
- The refusal for missing developer-disposal evidence (D10) stands until the decisions in §5 are made.

**Follow-up:** the design's revision 8 (§3.9) turns these recommendations into a proposal for review,
with two differences:

- **Momentum and the one-hour change** are left open until both price endpoints can be verified on the same basis. This review's chain-derived recommendation for them is not carried forward.
- **USD and the gate input:** the disposal measure and the depth are recorded in SOL as report fields. The USD gate input stays unavailable, so D10's refusal stands.

**What this reviews.** It reviews the open source questions of the Step 8 design
([`cpmm-step8-evidence-handoff-design.md`](cpmm-step8-evidence-handoff-design.md), revision 6):

- §3.5 (the market inputs a qualifying V4 bundle still lacks);
- §3.6 (MB1–MB8);
- D2–D4 and D9–D13.

It does not repeat those sections.

## 0. Evidence read (offline, read only)

| Evidence                                                                                                                                                                                                                                                    | What it holds                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The sealed V4 bundle `cpmm-active-window-05` (STEADY).** The result is under `data/research/cpmm-active-window-results/`. The rest is under `cpmm-acquisitions/`, `cpmm-history/…-enumeration/`, `cpmm-observations/` and `cpmm-security/…-05-security/`. | **`D`** = `1796546142667` (`2026-12-06T08:35:42.667Z`, host time, supplied assertion). **`W`** = `[1796546072000, 1796546132000)` on-chain; cutoff slot `478116284`. **The security reads:** RugCheck report, Solana Tracker bundlers, LP batch and mint account, each with its ledger times. **The enumeration:** one `getSignaturesForAddress` page of `20` entries. **Two transactions after the cutoff.** |
| The sealed transactions of `cpmm-active-window-03` and `-04` (STEADY)                                                                                                                                                                                       | the pool creator's fee collections and one sale                                                                                                                                                                                                                                                                                                                                                               |
| The sealed LP batches of `cpmm-lp-screen-02` to `-05`                                                                                                                                                                                                       | the pool accounts of USELESS, SDEX, FLOAT and one other pool                                                                                                                                                                                                                                                                                                                                                  |
| `cpmm-public-counts-01`'s retained bodies (`.tmp/public-counts-01`; hashes unchanged)                                                                                                                                                                       | **SDEX and FLOAT:** DexScreener pair and GeckoTerminal pool, read `1 s` apart from `2026-12-09T01:36:51Z`                                                                                                                                                                                                                                                                                                     |
| `lp-burn-pass-01`'s retained RugCheck reports (`.tmp/lp-burn-pass-01/bodies`)                                                                                                                                                                               | SDEX, FLOAT and two LaunchLab tokens (HIGH, MEME)                                                                                                                                                                                                                                                                                                                                                             |
| **Existing code, run offline** with `fetch` blocked                                                                                                                                                                                                         | `adaptRaydiumCpmmPoolState`, the accepted pool-state adapter, on the STEADY, SDEX and FLOAT batches. `parseDexScreenerCpmmTokenPairs` on the SDEX and FLOAT bodies. Also read: `BuyGateTriggerService.ts`, `RaydiumCpmmParser.ts`, `RaydiumCpmmSwapDecoder.ts`, `cpmm-paper-flow-policy.ts`                                                                                                                   |

**The read-only scripts** are kept in `.tmp/step8-source-review/`:

- `pool-creators.cjs`: decodes every sealed pool account;
- `tx-decode.cjs`: decodes the sealed transactions;
- `reserves.cjs`: computes reserves by hand;
- `run-parsers.ts`: runs the accepted adapter and parser.

The hand computation and the accepted adapter agree to the last unit on all three batches.

## 1. Recommended source for each input (summary)

| Input                         | Recommended source                                                                                                                                 | Bound to `D` by                                                                               | New requests                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Largest single disposal (D10) | **Every successful sell into `P`, by any wallet,** in `[cutoff − 180 s, cutoff)`, from the sealed enumeration and the accepted CPMM decoder (§2.5) | the enumeration's cutoff slot. The gap `(cutoff, D]` is labelled not covered (at most `15 s`) | **none.** V4 retrieves the transactions in that window, a profile change within its `22` retrievals                           |
| Spot price                    | the effective-reserve price from the sealed LP batch (`spotPriceSolApprox`)                                                                        | the batch's context slot `>=` the cutoff slot; retrieval within `15 s`                        | none                                                                                                                          |
| Liquidity                     | **two-sided effective depth** at the LP batch slot (`2 ×` the effective WSOL reserve), in SOL                                                      | as above                                                                                      | none                                                                                                                          |
| Market cap, `lmcRatio`        | **FDV:** sealed mint supply × reserve price. `lmcRatio` is computed in SOL                                                                         | the mint account's slot and the LP batch's slot                                               | none                                                                                                                          |
| Age                           | on-chain `open_time` from the sealed pool account                                                                                                  | `D − open_time`                                                                               | none                                                                                                                          |
| Five-minute counts and volume | **chain-derived** over `[cutoff − 300 s, cutoff)`, by the accepted decoder, with SOL volume                                                        | the enumeration's cutoff                                                                      | **none.** It uses V4 retrievals, so the profile changes; it refuses when the window's transactions exceed the retrievals left |
| Symbol                        | `tokenMeta.symbol` in the RugCheck report already sealed in V4                                                                                     | its ledger times (dispatched `5.0 s` before `D` in AW05)                                      | none                                                                                                                          |
| Five-minute momentum          | **chain-derived:** the raw-vault price ratio between the LP batch and the last pool transaction at or before `cutoff − 300 s` (D4)                 | slots                                                                                         | `+1` retrieval                                                                                                                |
| One-hour change               | chain-derived as above at `cutoff − 3,600 s`, only when the established branch applies (D9)                                                        | slots                                                                                         | `+1` retrieval, and possibly `+1` signatures page                                                                             |
| SOL/USD                       | the SOL price in the RugCheck report already sealed in V4 (`markets[P].lp.basePrice`), as one rate per handoff (D11)                               | its ledger times. Its provider as-of time is unknown                                          | none                                                                                                                          |

**Why these sources.** Most inputs can come from evidence a qualifying V4 bundle already seals, or
from retrievals inside V4's existing ceiling. A provider read (DexScreener or GeckoTerminal) is not
recommended for any input:

- its windows end at an unknown time;
- the two providers disagree with each other (§3.2);
- DexScreener omits the five-minute fields of a quiet pool (§3.3);
- reading it would add a lane, a budget line and a timing constraint (§3.4).

**Every recommendation is open** (§5). Until the decisions are made, the defaults of the design stand,
including D10's refusal.

## 2. Developer disposal (D10)

### 2.1 What the gate measures

**In the code.** `BuyGateTriggerService.ts:346–355`:

- `DEV_DISPOSAL_GATE` passes when `maxSingleDisposalUsd / liquidityUsd <= 0.05` (`maxSingleTxDisposalPct`).
- The code names no wallet and no window.
- No caller supplies the value, so it compares `0` (F1).

**In the original specification.** Phase 12 checklist, Task 9 (`docs/NeXusTrade-Phase-12-Detailed-Checklist.md:237`):
"no single transaction disposed `> 5%` of pool depth in the last `3` minutes".

The specification names a transaction, a share of pool depth and a three-minute window. It names
no developer. The word "Dev" is in the gate's name only.

**Two consequences:**

- **The ratio needs no USD.** If the disposal and the depth are in the same unit, or converted at the same rate, the rate cancels. Converting them at two different rates (for example, the depth from a provider's USD and the disposal from a chain amount times another rate) would bias the ratio by the rates' difference.
- **A wallet-agnostic measure bounds any developer's.** The largest single sell into `P` by anyone is at least as large as the largest by any developer wallet in the same window and venue. So a check on it can never pass a pool that a correctly attributed check would fail there.

### 2.2 The three wallet sources: what each proves

| Source                                                                                                                                                                                               | Where it is in the evidence                                                                                                                                                                                                                                                                                                                                                                                                                 | What it proves                                                                                                                                                                                                                                                                   | What it does not prove                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **On-chain pool creator** (`pool_creator`, bytes `40..72` of the CPMM pool account; `RAYDIUM_CPMM_OFFSETS.POOL_CREATOR`)                                                                             | the sealed LP batch, at its context slot. No new request                                                                                                                                                                                                                                                                                                                                                                                    | the key recorded when the pool was initialized. Where creator fees are on (`enable_creator_fee = 1`), it is the key the program accepted as signer of `CollectCreatorFee`: STEADY's `GHyNdU…` did so successfully in AW03, AW04 and AW05 (§2.4)                                  | that the key belongs to the token's developer, or holds or held any supply. For a launchpad pool it can be a platform key: `WLHv2UAZ…` is the pool creator of USELESS and is shared across at least five tokens (§2.3)                                                                                                                                                                                                 |
| **Documented deployer or treasury** (a project statement, or the token's authority records)                                                                                                          | **none retained:** <br>- RugCheck's `verification.links` is empty for STEADY and `verification.payer` is empty; <br>- DexScreener's `info` carries website and social links but no wallet; <br>- the mint and freeze authorities are `null` now (revoked), so the current mint account names no one; <br>- RugCheck's `tokenMeta.updateAuthority` and `events` give a provider's copy of metadata authority and of authority-change history | **nothing bindable:** <br>- a project statement is off-chain and cannot be recomputed (MB6); <br>- the authority history needs the mint's history, which is unbounded for an old, active mint; <br>- the metadata update authority is a platform key for STEADY and FLOAT (§2.3) | that any wallet named this way was the seller of a given transaction                                                                                                                                                                                                                                                                                                                                                   |
| **Provider-attributed:** RugCheck `creator` and `knownAccounts` "Creator", `creatorBalance`, `topHolders[].insider`, `graphInsidersDetected`, `insiderNetworks`; Solana Tracker `wallets` (bundlers) | the RugCheck report and Solana Tracker body sealed in V4, already bound to `D` (AW05: dispatched `5.0 s` before `D`)                                                                                                                                                                                                                                                                                                                        | **only that the provider labels the wallet so.** Neither body documents how its label is derived                                                                                                                                                                                 | **developer role:** <br>- RugCheck's `creator` is `null` for FLOAT, and the same key for two different LaunchLab tokens. <br>- `creatorBalance` is a current holding, not a past disposal. <br>- The bundler list is a proxy (`INITIAL_LAUNCH_ALLOCATION_PROXY`). For STEADY its `bundleTime`s span `4.7` days, not just the launch. Its `116` wallets hold `0` now, but the body gives no time or amount per disposal |

### 2.3 Cross-check across the retained pools

| Token (pool)                         | On-chain `pool_creator` (sealed) | RugCheck `creator`               | RugCheck `tokenMeta.updateAuthority` | RugCheck launchpad  | Reading                                                                                                   |
| ------------------------------------ | -------------------------------- | -------------------------------- | ------------------------------------ | ------------------- | --------------------------------------------------------------------------------------------------------- |
| STEADY (`FA2wage4…`)                 | `GHyNdU…`                        | `7UY3b9…` (`creatorBalance` `0`) | `WLHv2UAZ…`                          | `raydium_launchlab` | three different keys. Which one, if any, is the developer is not established                              |
| SDEX (`GXgciySr…`)                   | `6avcw3…SDEX`                    | `6avcw3…SDEX` ("Creator")        | `6avcw3…SDEX`                        | none                | all three agree. The key's vanity suffix matches the mint's (`J1sHN…SDEX`). That is suggestive, not proof |
| FLOAT (`FJk9sajd…`)                  | `2rQ13K…`                        | `null`                           | `WLHv2UAZ…`                          | none                | the provider names no creator                                                                             |
| USELESS (`Q2sPHPdU…`, LP screen 03)  | `WLHv2UAZ…`                      | no retained report               | —                                    | —                   | the shared key as a pool creator                                                                          |
| HIGH, MEME (no pool in the evidence) | —                                | `WLHv2UAZ…` ("Creator")          | `WLHv2UAZ…`                          | `raydium_launchlab` | the shared key as the provider's "creator"                                                                |

**Across all sealed pool accounts** (`7` pools), there are `7` distinct pool creators.
**`WLHv2UAZ…`** appears as:

- one pool's creator (USELESS);
- the metadata update authority of four tokens (STEADY, FLOAT, HIGH, MEME);
- RugCheck's "Creator" of two of them (HIGH, MEME).

It cannot be any one token's developer wallet. So neither the on-chain pool creator nor the
provider's creator is, by itself, evidence of a developer.

### 2.4 What the sealed transactions show (STEADY; all after `D`, so none would count)

| Bundle | Transaction   | Block time vs `D` | Signer and action                                                                                                                                                                                        | Amounts (exact)                                                                                                                     |
| ------ | ------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| AW03   | `2DTfnph9r6…` | `D + 78.5 s`      | `GHyNdU…` (pool creator): `CollectCreatorFee`, `CollectCpFees` and `Withdraw` through the locker program `LockrWmn…`                                                                                     | `+35,433.881937` STEADY to `GHyNdU…`; the pool's vaults pay out the same STEADY and `0.056435684` SOL                               |
| AW03   | `3F84DefSdS…` | `D + 80.5 s`      | `GHyNdU…`: `SwapBaseInput`. It sells all `35,433.881937` STEADY into `P`, `2 s` after collecting them                                                                                                    | `0.052236297` SOL out of the WSOL vault: `0.0156%` of that vault, `0.0078%` of two-sided depth                                      |
| AW04   | `4ZtJ3iqu1T…` | `D + 42.0 s`      | `GHyNdU…`: the same fee collection                                                                                                                                                                       | `+26,882.399583` STEADY                                                                                                             |
| AW05   | `4Ug5Ca1zWv…` | `D + 119.3 s`     | `GHyNdU…`: the same fee collection                                                                                                                                                                       | `+60,661.52717` STEADY                                                                                                              |
| AW05   | `3Lf9H9uxu8…` | `D + 30.3 s`      | `6UfC2EM3…`: a routed sell (`SwapToc`, then `SwapBaseInput`). in the RugCheck report sealed at `D − 5.0 s`, this wallet is holder `#19` with exactly `7,244,993.286823` STEADY (`0.79%`), not an insider | `7,244,993.286823` STEADY for `4.486077661` SOL, its whole holding: `2.08%` of the WSOL vault, `1.04%` of two-sided effective depth |

**What this shows:**

- **Attribution from a sealed transaction is exact.** The owner field of the transaction's own token-balance records names the wallet whose holding fell, and the pool's two vault changes give the SOL received.
- **The pool creator sells, but small.** STEADY's pool creator routinely sells its fee income. That is a disposal by a creator-role key, about `0.01%` of depth.
- **Labels would miss the largest seller.** The largest single sell in the evidence (`1.04%` of depth) came from a wallet no provider labels. An attributed-only check would not count it.

### 2.5 Recommended scope

| Element                       | Recommendation                                                                                                                                                                                                                                                                                                                                                                                 | Why                                                                                                                                                                                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gate input** (D16)          | **The largest single successful sell into `P` by any wallet** in the window. This is an upper bound on any developer's single sell at `P`, with no attribution needed                                                                                                                                                                                                                          | it matches the specification (§2.1). It is never more permissive than the developer-only reading. It needs no wallet role, which no retained source proves (§2.2–§2.3)                                                                                              |
| **Observation window** (D17)  | `[cutoff − 180,000 ms, cutoff)` in on-chain block time, half-open, anchored at the enumeration's cutoff as `W` is                                                                                                                                                                                                                                                                              | **`180 s`:** the specification's "last 3 minutes". **The cutoff anchor:** it is the last point the enumeration covers. **The gap `(cutoff, D]`** (at most `15 s`, H2) is reported as `NOT_COVERED`, as it already is for flow. A transaction after `D` never counts |
| **Which sells count**         | **Counted:** every successful transaction (`meta.err` null) with at least one `SELL` event at `P` from the accepted CPMM decoder: the candidate mint into `P`'s vault and WSOL out. One transaction is one disposal, so its `SELL` events at `P` are summed. **Not counted:** buys, failed transactions, liquidity changes, fee collections (as in `2DTfnph9r6…`), transfers, and other venues | the specification counts per transaction. Summing within a transaction prevents splitting one disposal into several swaps                                                                                                                                           |
| **Valuation**                 | the SOL received: the sum of the decoder's exact `solAmount` (lamports) over the transaction's `SELL` events. The ratio is that SOL over the two-sided effective depth at `D` (`2 ×` the LP batch's effective WSOL reserve), both in SOL. USD values are shown only through the handoff's one SOL/USD rate (D11), so the rate cancels in the ratio                                             | it is exact and observed, with no price assumption. It uses the same depth value the liquidity input uses (D18)                                                                                                                                                     |
| **Attribution** (report-only) | label each counted disposal with its owner, from the transaction's own token-balance records. Add role labels when they match: `POOL_CREATOR` (on-chain), `PROVIDER_CREATOR`, `PROVIDER_BUNDLER` and `PROVIDER_INSIDER` (provider-reported). Labels never change the gate input                                                                                                                | it keeps the developer question visible without resting the gate on it. It needs a small decoder change: `TradeEvent` has no owner field today (§2.7)                                                                                                               |

**The alternative: attributed only (D16 (b)).** Count only sells by a defined wallet set, using
role labels from §2.2. It is not recommended:

- no retained source proves a developer role;
- the label sources disagree or are shared across tokens;
- it would not count the largest sell in the evidence (§2.4).

If it is chosen anyway, it needs its own refusals: `ATTRIBUTION_UNDEFINED` when the set is empty
or unbound, and `UNVALUED_DISPOSAL` when an attributed wallet's holding falls other than by a sell
into `P` (a transfer, or another of the token's `33` markets in STEADY's case).

### 2.6 When a measured zero is supported, and when the handoff refuses

**A measured zero** (`maxSingleDisposalUsd = 0`, labelled `MEASURED_ZERO`) needs all of these:

- **The enumeration reaches the window start.** The sealed signatures page (or pages) reaches back past `cutoff − 180 s`, so every signature in the window is listed. This rests on the enumeration's provider assumption that the RPC node's address index is complete. It is not cryptographic completeness, and the label carries that.
- **Every listed signature in the window was retrieved,** inside the sealed ledger, with a complete body.
- **Every retrieved transaction decoded:** `SWAP_DECODED`, `NO_MATCHING_SWAPS` or `TRANSACTION_FAILED`, with none unresolved. A failed transaction moves no tokens and is not a disposal. The kept failed-transaction refusal for `W` is unchanged.
- **No counted `SELL` at `P`** in any of them.

The zero's scope is stated with it: pool `P`, the window, successful sells only, and the gap `(cutoff, D]` not covered.

**A measured value** (`MEASURED`) has the same coverage and at least one counted sell. The report
names its transaction, owner and labels.

**`REFUSED: MISSING_MAX_SINGLE_DISPOSAL`** applies otherwise. The report carries one reason:

| Reason (report detail)                                | When                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `DISPOSAL_SCOPE_UNDECIDED`                            | D16 and D17 are not decided. **Today's state:** every handoff refuses here, as D10 says                                        |
| `DISPOSAL_WINDOW_NOT_ENUMERATED`                      | no sealed signatures page reaches `cutoff − 180 s`                                                                             |
| `DISPOSAL_RETRIEVAL_INCOMPLETE`                       | a listed signature in the window was not retrieved: the retrieval ceiling was reached, or the request failed or was incomplete |
| `DISPOSAL_DECODE_UNRESOLVED`                          | a retrieved transaction in the window is `UNRESOLVED_EVIDENCE`                                                                 |
| `DISPOSAL_ATTRIBUTION_UNDEFINED`, `DISPOSAL_UNVALUED` | only under D16 (b) (§2.5)                                                                                                      |

**No reason may be satisfied by a substitute** (H4): not a zero, not the 60 s `W` standing in for
180 s, and not a provider's label.

### 2.7 Cost

| Element        | Cost                                                                                                                                                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Requests**   | none beyond V4's. The enumeration page already exists: AW05's `20`-entry page reached `2,443 s` back                                                                                                                                                      |
| **Retrievals** | every transaction in `[cutoff − 180 s, cutoff − 60 s)`, beyond `W`'s. They come from the `22` transaction retrievals, so the V4 profile changes. Under A2, a pool at the public screen's `8`-swaps-per-`300 s` line has about `5` transactions in `180 s` |
| **Code**       | the decoder exposes the selling owner for the labels, and `SELL` events are grouped by signature. The gate input itself uses only fields the decoder already produces (`side`, `solAmount`, `signature`)                                                  |

## 3. Market inputs

### 3.1 Field by field

The V4 column below is what a `QUALIFIED` V4 bundle can reproduce from evidence it already seals.

| Field                                                         | Consumer (unchanged thresholds)                                                                | From the sealed V4 bundle                                                                                                                                                                                | From a separate provider read                                                                                                                                                                                               | Unavailable                                                   | Recommended                                                                                                      |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Spot price** (`spotPriceSol`)                               | arms the retest; `NO_ACTIVE_DEX_PAIR` if missing                                               | **exact:** effective reserves at the LP batch slot (adapter `spotPriceSolApprox`; F5). Not exposed on the verified path (P2-like change)                                                                 | DexScreener `priceNative` (rounded to `4` significant figures); GeckoTerminal `base_token_price_native_currency`. They differ by `4.64%` for FLOAT, read `1 s` apart (§3.2)                                                 | —                                                             | sealed reserve price (D3)                                                                                        |
| **Liquidity** (`liquidityUsd`)                                | `MIN_LIQUIDITY_GATE` `$20,000`; live floors; classifications; the D10 ratio                    | two-sided effective depth `2 × WSOL_eff`, in SOL. RugCheck's `markets[P].lp` (sealed) reports the raw vaults and a USD split                                                                             | DexScreener `liquidity.usd`; GeckoTerminal `reserve_in_usd`. They disagree by `2.2%` for FLOAT                                                                                                                              | a USD value without a rate (D11)                              | sealed two-sided effective depth (D18), converted with the one rate                                              |
| **Market cap, `lmcRatio`**                                    | `DEPTH_BALANCE_GATE` (`15%`–`55%`); viral `$150,000`                                           | **FDV:** sealed mint supply (`SolanaRpcMintAccountParser`, F6) × reserve price. `lmcRatio` is rate-free                                                                                                  | DexScreener `marketCap` equals its `fdv` for both pools. GeckoTerminal `market_cap_usd` is `null` (SDEX) or its `fdv_usd` (FLOAT)                                                                                           | a circulating-supply basis: no source defines one             | FDV from the bundle, labelled FDV (D19)                                                                          |
| **Age** (`assetAgeSeconds`)                                   | `MATURITY_WINDOW_GATE`; classifications                                                        | `D − open_time` (exact; sealed pool account)                                                                                                                                                             | DexScreener `pairCreatedAt` and GeckoTerminal `pool_created_at` **equal `open_time` to the second** for SDEX and FLOAT. RugCheck's `detectedAt` for STEADY is `74.8 s` before `open_time`: the mint existed before the pool | —                                                             | `open_time` (D12)                                                                                                |
| **Five-minute counts and volume**                             | `MIN_SELLS_GATE`, `FLOW_ABSORPTION_GATE`, `VOLUME_SURGE_GATE`, washing and congestion ceilings | **chain-derived** over `[cutoff − 300 s, cutoff)`: exact buys, sells and SOL volume from the enumeration and the decoder. Needs every transaction in the window retrieved; today V4 retrieves only `W`'s | DexScreener `txns.m5`, with `volume.m5` **omitted when zero**. GeckoTerminal gives explicit zeros. Both end at unknown provider times (MB4)                                                                                 | the provider's window end                                     | chain-derived (D21). It replaces assumption A1 for the counts with a measured window, at a retrieval cost (§3.4) |
| **Symbol**                                                    | the symbol blacklist                                                                           | RugCheck `tokenMeta.symbol` (sealed; the provider's copy of the on-chain metadata)                                                                                                                       | DexScreener `baseToken.symbol`                                                                                                                                                                                              | the on-chain metadata account: not read, and no parser exists | RugCheck `tokenMeta.symbol` (D20). Note that `verification.symbol` differs in case (`steady` against `STEADY`)   |
| **Momentum** (`momentum5mBps`, scaled to `momentum1mBps`; F2) | gate 9 (at least `−500` bps)                                                                   | **chain-derived:** the raw-vault price at the LP batch against the raw-vault price after the last pool transaction at or before `cutoff − 300 s` (that transaction's post-balances)                      | DexScreener `priceChange.m5` (**omitted** when quiet); GeckoTerminal `price_change_percentage.m5` (explicit `0`)                                                                                                            | —                                                             | chain-derived (D4), labelled `RAW_VAULT_RATIO`. A missing value refuses, never `0`                               |
| **One-hour change** (`priceChange1hPct`)                      | `ESTABLISHED_MACRO_TREND_GATE`, established branch only                                        | chain-derived as above at `cutoff − 3,600 s`                                                                                                                                                             | DexScreener `priceChange.h1`; GeckoTerminal `h1`. **For FLOAT, 1 s apart, they disagree in sign:** `−1.74%` against `+1.391%`                                                                                               | —                                                             | chain-derived when the branch applies (D9); refuse when missing                                                  |
| **SOL/USD**                                                   | every USD value                                                                                | RugCheck `markets[P].lp.basePrice` (sealed in V4; `$59.18108866` for AW05)                                                                                                                               | DexScreener `priceUsd / priceNative` (`59.773`, `59.781`; rounding error up to about `±0.03%`); GeckoTerminal `quote_token_price_usd` (`59.946`, `59.904`)                                                                  | an on-chain oracle account: none is parsed in the repository  | RugCheck's sealed rate, as the one rate per handoff (D11)                                                        |
| **Largest single disposal**                                   | `DEV_DISPOSAL_GATE`                                                                            | §2                                                                                                                                                                                                       | none: no provider reports per-transaction disposals                                                                                                                                                                         | developer attribution (§2.2)                                  | §2.5                                                                                                             |

### 3.2 What a provider window actually establishes

**What a provider value establishes.** It establishes only the provider's own aggregate over its
own rolling window, as of an unknown time no later than the response:

- The DexScreener and GeckoTerminal bodies carry no as-of field.
- A dispatch within `15 s` before `D` (MB3) bounds the retrieval time. It does not bound the window's end.
- The counts are the provider's classification of buys and sells, not verified on-chain.

**The retained bodies** (SDEX and FLOAT, one DexScreener and one GeckoTerminal read each, `1 s`
apart) show three things:

1. **Absent is not zero.** DexScreener omits `volume.m5` and `priceChange.m5` for a pool with no five-minute swaps, while keeping `txns.m5` at `0/0`. GeckoTerminal reports explicit zeros. The accepted parser refuses the DexScreener bodies (`M5_VOLUME_UNAVAILABLE`, both pools, run offline), as F8 predicted.
2. **The providers disagree, beyond rounding:**

   | Pool  | Field                 | DexScreener | GeckoTerminal |
   | ----- | --------------------- | ----------- | ------------- |
   | FLOAT | one-hour change       | `−1.74%`    | `+1.391%`     |
   | FLOAT | one-hour volume       | `$515.31`   | `$1,321.60`   |
   | FLOAT | one-hour buys / sells | `7` / `3`   | `6` / `5`     |
   | FLOAT | native price          |             | `4.64%` lower |
   | SDEX  | one-hour change       | `−0.24%`    | `0`           |

   Neither body says which convention it uses.

3. **Accrued fees are a likely cause of the price gap.** FLOAT's sealed batch, read about `6,400 s` before the provider reads, shows `86.18` SOL of accrued protocol, fund and creator fees: `5.99%` of the WSOL vault. A provider that values the raw vault and one that nets those fees would differ by about that much. This is consistent with the gap but not verified: it would need a co-timed pool read.

**RugCheck's report has no window.** Its `markets[P].lp` values equal the sealed raw vaults to the
last unit, and they were read `2.6 s` apart in AW05. But the pool was quiet then, so the match does
not show RugCheck's own as-of time. Its token `price` is not `P`'s reserve price: it is `2.1%` below it,
and the body does not say how it is computed. Its `totalMarketLiquidity` (`$25,325.62`) covers all `33` of STEADY's markets, not `P`.

### 3.3 Fields omitted in the retained SDEX and FLOAT bodies

| Body                                    | Omitted or null                                                                                                                     | Present but not usable as-is                                                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DexScreener SDEX (`01`), FLOAT (`03`)   | **`volume.m5`, `priceChange.m5`** (both pools; both had `0` five-minute swaps); no buyer or seller counts; no wallet data in `info` | **The roles:** `marketCap` is the FDV (equal to `fdv`), and `priceNative` has `4` significant figures. **The windows:** `txns.m5` is `0/0`, and all windows have unknown ends |
| GeckoTerminal SDEX (`02`), FLOAT (`04`) | `pool_fee_percentage` `null` (both); `market_cap_usd` `null` (SDEX)                                                                 | `market_cap_usd` equals `fdv_usd` (FLOAT)                                                                                                                                     |
| RugCheck (sealed in V4, STEADY)         | `creatorTokens` `null`, `insiderNetworks` `null`, `verification.payer` empty, `events` empty                                        | `totalMarketLiquidity` (all markets); `price` (not `P`'s reserve price; derivation not stated)                                                                                |

**No retained body carries anything per transaction or per wallet over time**, so none can supply
the disposal input.

### 3.4 A read inside V4 against a separately sealed read

The table compares four ways of getting a market input: a public read inside V4 (D2 (a)), a separately sealed read (D2 (b)), reusing V4's own sealed evidence (D2 (c), new), and chain-derived retrievals inside V4.

|                    | **(a) A public read inside V4** (DexScreener or GeckoTerminal)                                                                  | **(b) A separately sealed read**                                                                                                                           | **(c, new) V4's own sealed evidence** (the LP batch, mint account and RugCheck report)                                                                                                    | **Chain-derived retrievals inside V4**                                                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Binding to `D`** | dispatched within `15 s` before `D` and complete at `D` (MB3), in the V4 ledger. The provider window end stays unknown (MB4)    | the same constraint, against a `D` that only the V4 run fixes. It needs the same coordination as (a) plus a second manifest. Otherwise `MARKET_STALE_AT_D` | already bound. The AW05 ledger shows: <br>- the LP batch `2.6 s` before `D`, at a slot `>=` the cutoff slot; <br>- the mint account `0.1 s` before `D`; <br>- RugCheck `5.0 s` before `D` | by slot and the enumeration's cutoff. Windows are on-chain and known                                                                                                                                                                                               |
| **Budget**         | `+1` HTTP attempt on a new provider lane (`34` becomes `35`); a V4 profile change                                               | `+1` attempt under its own manifest and ledger                                                                                                             | **`0`**                                                                                                                                                                                   | `0` new requests. Retrievals come from the `22`: every transaction in `[cutoff − 300 s, cutoff − 60 s)`, plus `1` (momentum) and `1` (one-hour change). AW05 would need `3 + 1` retrievals and, for the one-hour change, one more signatures page                  |
| **Parser**         | the DexScreener CPMM parser exists, but admission is limited to exactly `P` (D6). No GeckoTerminal parser exists in the backend | as (a)                                                                                                                                                     | **adapter:** exists, not exposed (P2-like change). **Mint parser:** exists. **RugCheck:** a parser extension for `markets[P].lp.basePrice` and `tokenMeta.symbol`                         | the accepted CPMM decoder exists. It needs grouping by signature and the owner field (§2.7)                                                                                                                                                                        |
| **Failure modes**  | omitted five-minute fields (§3.3); unknown window ends; provider disagreement (§3.2)                                            | as (a), plus coordination misses                                                                                                                           | **the provider's as-of time is unknown** for RugCheck's rate and symbol. **Raw versus effective reserves:** each value is labelled with its convention                                    | **a busy window can exceed the remaining retrievals.** Under A2, a pool with `15` sells in five minutes needs at least `15` retrievals for the counts alone. The fallback is a refusal (`MISSING_<FIELD>`, coverage incomplete), never a provider substitute (MB1) |

**Recommendation.** Use (c) plus chain-derived retrievals:

- They need no new request.
- Their windows are on-chain and known.
- They fail closed inside the existing budget.

(a) and (b) are not recommended for any field.

## 4. Worked example: STEADY, `cpmm-active-window-05` (sealed V4 bundle)

**Purpose: computation only.** This bundle's handoff refuses at S2:

- credential-free, Q is `NOT_EVALUABLE`;
- credentialed, `NOT_QUALIFIED`, because the window was quiet and the LP was `0%` burned (HR5).

In its §3.8 report, every diagnostic below would be `NOT_EVALUABLE` (`STAGE_NOT_CHECKED`). The
example shows what each recommended source yields from the sealed evidence.

| Input                                                | Computation from sealed evidence                                                                                                                                                                                                         | Result                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Effective reserves**                               | adapter, LP batch at slot `478116321` (dispatched `D − 2,614 ms`; slot `>=` the cutoff slot `478116284`). **WSOL:** vault `215.576956588`, minus fees `0.060995314`. **STEADY:** vault `333,989,780.193372`, minus fees `164,351.936353` | `215.515961274` SOL; `333,825,428.257019` STEADY                                                                                                                                                                                               |
| **Spot price**                                       | `215.515961274 / 333,825,428.257019`                                                                                                                                                                                                     | `6.455948020 × 10⁻⁷` SOL per STEADY (`spotPriceSolApprox`)                                                                                                                                                                                     |
| **Liquidity**                                        | `2 × 215.515961274` SOL                                                                                                                                                                                                                  | `431.031922548` SOL. At the one rate: `$25,508.94`. RugCheck's own split for `P` gives `$25,198.31` (`−1.2%`), because it values STEADY at its own token price (`quotePrice`), not at `P`'s reserve price                                      |
| **FDV**                                              | mint supply `920,761,317.337961` (mint account `D − 82 ms`, slot `478116332`) × spot                                                                                                                                                     | `594.4387` SOL; `$35,179.53`                                                                                                                                                                                                                   |
| **`lmcRatio`**                                       | `431.0319 / 594.4387` (rate-free)                                                                                                                                                                                                        | `0.7251`                                                                                                                                                                                                                                       |
| **Age**                                              | `D − open_time` = `1,796,546,142.667 − 1,795,824,280`                                                                                                                                                                                    | `721,862.667 s` (`8.36` days)                                                                                                                                                                                                                  |
| **SOL/USD**                                          | RugCheck `markets[P].lp.basePrice` (dispatched `D − 5,027 ms`; provider as-of time unknown)                                                                                                                                              | `$59.18108866`                                                                                                                                                                                                                                 |
| **Symbol**                                           | RugCheck `tokenMeta.symbol` (metadata immutable)                                                                                                                                                                                         | `STEADY`                                                                                                                                                                                                                                       |
| **Five-minute counts and volume**                    | **`W` alone:** `0` buys and `0` sells. **`[cutoff − 300 s, cutoff)`:** the sealed page lists `3` transactions (at `−203 s`, `−182 s` and `−180 s`), none retrieved                                                                       | **unavailable:** `MISSING_SELLS5M` and the others. `3` retrievals would settle it                                                                                                                                                              |
| **Momentum**                                         | the last transaction at or before `cutoff − 300 s` is `32LY7ZyK…` at `−645 s`, not retrieved                                                                                                                                             | **unavailable.** `+1` retrieval                                                                                                                                                                                                                |
| **One-hour change**                                  | the page reaches only `cutoff − 2,443 s`                                                                                                                                                                                                 | **unavailable.** `+1` page and `+1` retrieval                                                                                                                                                                                                  |
| **Largest single disposal, 60 s scope (`W`)**        | the page lists no signature in `W`                                                                                                                                                                                                       | `MEASURED_ZERO` for `W`. It is not the recommended scope                                                                                                                                                                                       |
| **Largest single disposal, recommended 180 s scope** | **`[cutoff − 180 s, cutoff)` holds one listed signature,** `3ykVANkp…`, at exactly `cutoff − 180 s` (inside the half-open window). It was not retrieved                                                                                  | **`REFUSED: MISSING_MAX_SINGLE_DISPOSAL` (`DISPOSAL_RETRIEVAL_INCOMPLETE`).** `+1` retrieval would settle it. Anchored at `D` instead, the window would start `10.7 s` later and exclude it. That is why D17 fixes the anchor and the boundary |
| **After `D`, excluded (H2)**                         | `3Lf9H9uxu8…`, at `D + 30.3 s`                                                                                                                                                                                                           | `4.486077661` SOL (`$265.49`): `1.04%` of depth. It does not count at `D`                                                                                                                                                                      |

**Illustration only: what the unchanged gates would say if this bundle had qualified.**

- **`MIN_LIQUIDITY_GATE`** would pass: `$25,508.94` is at least `$20,000`.
- **`DEPTH_BALANCE_GATE`** would fail: `72.5%` is above `55%`. The pool holds `36.3%` of the supply.
- **`MATURITY_WINDOW_GATE`** would fail: the age is above `7,200 s`.
- **`DEV_DISPOSAL_GATE`** would pass only under the 60 s scope (`0%`). Under the recommended scope, the handoff refuses first.

None of this is a gate outcome, and no threshold changes.

## 5. Decisions still open

**Unchanged from the design** (§4 there), each keeping its default until decided:

- **D1:** paper-qualified marker.
- **D5:** thresholds.
- **D6:** parser admission.
- **D7:** retest.
- **D8:** LP path.
- **D13:** the buy gates against band pools, with A1 and A2. D21 would give the gates' counts a measured on-chain window, so A1 would no longer apply to them. A2 still applies.

**Annotated by this review** (each keeps its design default):

| Id      | Question                  | This review's recommendation                                                                                                                                                                                                                          |
| ------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D2**  | market-input source       | a new option (c): V4's own sealed evidence plus chain-derived retrievals (§3.4). (a) and (b) are not recommended                                                                                                                                      |
| **D3**  | spot from reserves        | yes: the effective-reserve price                                                                                                                                                                                                                      |
| **D4**  | missing momentum          | chain-derived raw-vault ratio over `300 s` (`+1` retrieval). Refuse when unavailable                                                                                                                                                                  |
| **D9**  | one-hour change           | chain-derived when the established branch applies. Refuse when unavailable                                                                                                                                                                            |
| **D10** | missing disposal evidence | **the refusal stays** until D16 and D17 are decided (reason `DISPOSAL_SCOPE_UNDECIDED`)                                                                                                                                                               |
| **D11** | USD conversion            | RugCheck's sealed `markets[P].lp.basePrice` as the one rate per handoff, labelled provider-reported with an unknown as-of time. Alternative: an on-chain oracle account added to the LP batch (`0` new attempts; needs a parser and an oracle choice) |
| **D12** | age basis                 | `open_time`. Both providers' creation times equal it for SDEX and FLOAT                                                                                                                                                                               |

**New questions** (none adopted; each default refuses or changes nothing):

| Id      | Question                                                                                                                       | Default until decided | This review's recommendation                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D16** | What is `maxSingleDisposalUsd`? (a) the largest single sell into `P` by any wallet; (b) only sells by an attributed wallet set | **refuse** (D10)      | (a), with report-only owner and role labels                                                                                                                          |
| **D17** | The disposal window and its anchor                                                                                             | **refuse** (D10)      | `[cutoff − 180 s, cutoff)`, half-open, on-chain; `(cutoff, D]` reported `NOT_COVERED`                                                                                |
| **D18** | The depth convention for liquidity and for the disposal ratio                                                                  | no value is derived   | two-sided effective depth at the LP batch slot, in SOL. The same value feeds both, and the ratio is computed before any USD conversion                               |
| **D19** | The market-cap basis                                                                                                           | no value is derived   | FDV (supply × reserve price), labelled FDV. That is what both providers actually report for these pools                                                              |
| **D20** | The symbol source                                                                                                              | no value is derived   | RugCheck `tokenMeta.symbol` from the sealed report. Later: the on-chain metadata account, if a parser is reviewed                                                    |
| **D21** | Five-minute counts and volume                                                                                                  | no value is derived   | chain-derived over `[cutoff − 300 s, cutoff)` with the accepted decoder. Refuse when the window's transactions exceed the retrievals left. Never a provider fallback |

**Implementation needs if these are adopted** (each separately reviewed; none started):

- **The V4 profile:** retrieve every transaction in `[cutoff − 300 s, cutoff)`, plus the momentum endpoint. That is a budget change within the `22` retrievals, and the profile digest changes.
- **The verified path:** expose the adapter result (P2-like).
- **The RugCheck parser:** extend it with `markets[P].lp` and `tokenMeta`.
- **The decoder:** add an owner field, and group `SELL` events by signature.

## 6. What this review does not change

**Unchanged:**

- every threshold;
- the report-only scope (H6);
- D10's refusal;
- the `90%` holder-burn requirement (locks not counted);
- the activity checks, the failed-transaction refusal, the LP-first order and the budgets.

**Not touched:** no sealed or retained file was changed, and no request was made. Candidate requests stay paused. Any V4 packet, provider read or deeper search needs the operator's separate approval.
