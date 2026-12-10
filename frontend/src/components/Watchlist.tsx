import { useEffect, useState, type ReactNode } from "react";
import type { WatchlistCandidateItem } from "@nexustrade/shared";

import {
  formatDurationShort,
  formatUsdShort,
  rejectionReasonWords,
  sentenceCase,
  shortenMint,
} from "../format.js";
import { TokenLink } from "./TokenLink.js";

const STATUS_RANK: Readonly<Record<string, number>> = {
  BUY_TRIGGERED: 0,
  WATCHING: 1,
  DROPPED: 2,
};

const STATUS_WORDS: Readonly<Record<string, string>> = {
  BUY_TRIGGERED: "Bought",
  WATCHING: "Watching",
  DROPPED: "Dropped",
};

/** Bought, then watching, then dropped; the feed's order is kept within each group. */
export function sortWatchlist(
  items: readonly WatchlistCandidateItem[],
): readonly WatchlistCandidateItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (left, right) =>
        (STATUS_RANK[left.item.status] ?? 1) - (STATUS_RANK[right.item.status] ?? 1) ||
        left.index - right.index,
    )
    .map(({ item }) => item);
}

type Provenance = NonNullable<WatchlistCandidateItem["metricProvenance"]>[string];

/**
 * The provenance keys each column depends on. A derived figure (L/MC, the buy/sell ratio) is
 * only as good as its inputs. The scanner names the age `tokenAgeSec`.
 */
const METRIC_INPUTS = {
  liquidity: ["liquidityUsd"],
  marketCap: ["marketCapUsd"],
  lmc: ["lmcRatio", "liquidityUsd", "marketCapUsd"],
  volume: ["volume5mUsd"],
  buysSells: ["buys5m", "sells5m"],
  ratio: ["buyToSellRatio", "buys5m", "sells5m"],
  lpBurn: ["lpBurnPct"],
  age: ["assetAgeSeconds", "tokenAgeSec"],
} as const;

export type WatchlistMetric = keyof typeof METRIC_INPUTS;

const NOT_REAL_WORDS: Readonly<Record<"PLACEHOLDER" | "UNAVAILABLE", string>> = {
  PLACEHOLDER: "Placeholder from the data source, not a real reading",
  UNAVAILABLE: "Not available from the data source",
};

/**
 * Why a watchlist figure must not be shown as a number: the provenance of it or one of its
 * inputs is PLACEHOLDER or UNAVAILABLE. Undefined when the figure is real.
 */
export function unrealMetric(
  item: WatchlistCandidateItem,
  metric: WatchlistMetric,
): "PLACEHOLDER" | "UNAVAILABLE" | undefined {
  const provenance = item.metricProvenance;
  if (!provenance) return undefined;
  let found: "PLACEHOLDER" | "UNAVAILABLE" | undefined;
  for (const key of METRIC_INPUTS[metric]) {
    const value: Provenance | undefined = provenance[key];
    if (value === "UNAVAILABLE") return "UNAVAILABLE";
    if (value === "PLACEHOLDER") found = "PLACEHOLDER";
  }
  return found;
}

export interface WatchlistProps {
  readonly items: readonly WatchlistCandidateItem[];
}

export function Watchlist({ items }: WatchlistProps) {
  const [showDropped, setShowDropped] = useState(false);
  const sorted = sortWatchlist(items);
  const active = sorted.filter((item) => item.status !== "DROPPED");
  const dropped = sorted.filter((item) => item.status === "DROPPED");
  const visible = showDropped ? sorted : active;

  return (
    <section className="block" aria-label="Watchlist Table">
      <div className="block-head">
        <h2>Watchlist</h2>
        <span className="meta" data-testid="watch-count">
          {items.length} {items.length === 1 ? "token" : "tokens"} watched
          {dropped.length > 0 ? ` · ${dropped.length} dropped` : ""}
        </span>
      </div>

      {items.length === 0 ? (
        <p className="empty-line">Nothing on the watchlist yet.</p>
      ) : (
        <>
          {visible.length === 0 ? (
            <p className="empty-line">No tokens bought or being watched.</p>
          ) : (
            <div
              className="table-scroll"
              role="region"
              aria-label="Watchlist; scroll horizontally for all columns"
              tabIndex={0}
            >
              <table className="watchlist-table">
                <thead>
                  <tr>
                    <th scope="col">Token</th>
                    <th scope="col" className="num">
                      Liquidity
                    </th>
                    <th scope="col" className="num">
                      Market cap
                    </th>
                    <th scope="col" className="num">
                      <abbr title="Liquidity ÷ market cap">L/MC</abbr>
                    </th>
                    <th scope="col" className="num">
                      Volume 5m
                    </th>
                    <th scope="col">Buys / sells 5m</th>
                    <th scope="col" className="num">
                      LP burn
                    </th>
                    <th scope="col" className="num">
                      Age
                    </th>
                    <th scope="col">Mint</th>
                  </tr>
                </thead>
                <tbody id="watchlist-rows">
                  {visible.map((item) => (
                    <WatchlistRow key={item.poolId} item={item} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {dropped.length > 0 && (
            <button
              type="button"
              className="text-button"
              aria-expanded={showDropped}
              aria-controls="watchlist-rows"
              onClick={() => setShowDropped((value) => !value)}
            >
              {showDropped ? "Hide dropped" : `Show ${dropped.length} dropped`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function WatchlistRow({ item }: { readonly item: WatchlistCandidateItem }) {
  const status = STATUS_WORDS[item.status] ?? sentenceCase(item.status);
  const droppedWhy =
    item.status === "DROPPED"
      ? item.rejectionReason
        ? rejectionReasonWords(item.rejectionReason)
        : "no reason recorded"
      : undefined;
  const buysSellsUnreal = unrealMetric(item, "buysSells");
  return (
    <tr
      className={`watch-${item.status.toLowerCase()}`}
      data-testid={`watchlist-${item.poolId}`}
      data-status={item.status}
    >
      <td>
        <TokenLink mintAddress={item.mintAddress} symbol={item.symbol} />
        <span
          className="sub"
          data-testid="watch-status"
          title={item.status === "DROPPED" ? item.rejectionReason : undefined}
        >
          {status}
          {droppedWhy === undefined ? "" : ` · ${droppedWhy}`}
        </span>
      </td>
      <MetricCell item={item} metric="liquidity" exact={usdExact(item.liquidityUsd)}>
        {formatUsdShort(item.liquidityUsd)}
      </MetricCell>
      <MetricCell item={item} metric="marketCap" exact={usdExact(item.marketCapUsd)}>
        {formatUsdShort(item.marketCapUsd)}
      </MetricCell>
      <MetricCell
        item={item}
        metric="lmc"
        exact={finite(item.lmcRatio) ? `Liquidity ÷ market cap = ${item.lmcRatio}` : undefined}
      >
        {finite(item.lmcRatio) ? formatLmcPct(item.lmcRatio) : undefined}
      </MetricCell>
      <MetricCell item={item} metric="volume" exact={usdExact(item.volume5mUsd)}>
        {formatUsdShort(item.volume5mUsd)}
      </MetricCell>
      <td data-metric="buysSells">
        {buysSellsUnreal ? (
          <NotShown why={buysSellsUnreal} />
        ) : (
          <span className="buy-sell-cell">
            <BuySellBar buys={item.buys5m} sells={item.sells5m} />
            <BuySellRatio item={item} />
          </span>
        )}
      </td>
      <MetricCell
        item={item}
        metric="lpBurn"
        exact={item.lpBurnPct === null ? undefined : `${item.lpBurnPct}%`}
        missing="No LP burn reading"
      >
        {item.lpBurnPct === null || !finite(item.lpBurnPct)
          ? undefined
          : `${trimPct(item.lpBurnPct)}%`}
      </MetricCell>
      <MetricCell item={item} metric="age">
        {formatDurationShort(item.assetAgeSeconds)}
      </MetricCell>
      <td>
        <span className="mint">
          <code title={item.mintAddress}>{shortenMint(item.mintAddress)}</code>
          <CopyButton value={item.mintAddress} label={`Copy mint address of ${item.symbol}`} />
        </span>
      </td>
    </tr>
  );
}

const finite = (value: number) => Number.isFinite(value);

function usdExact(value: number): string | undefined {
  return finite(value) ? `$${value.toLocaleString("en-US")}` : undefined;
}

/** L/MC as a whole percentage, as Settings shows its thresholds: 0.25 → "25%". */
export function formatLmcPct(ratio: number): string {
  return `${(ratio * 100).toFixed(0)}%`;
}

function trimPct(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
}

/** Buys per sell over 5m; "—" when it is not real or there were no trades to compare. */
function BuySellRatio({ item }: { readonly item: WatchlistCandidateItem }) {
  const unreal = unrealMetric(item, "ratio");
  const why = unreal
    ? NOT_REAL_WORDS[unreal]
    : item.buys5m + item.sells5m === 0
      ? "No buys or sells in 5m"
      : !finite(item.buyToSellRatio)
        ? "No ratio reported"
        : undefined;
  return (
    <span className="buy-sell-ratio" data-testid="buy-sell-ratio" title={why ?? "Buys per sell"}>
      {why === undefined ? `${item.buyToSellRatio.toFixed(2)}×` : <NotShown why={why} />}
    </span>
  );
}

/** A right-aligned figure, or "—" with a tooltip when it is a placeholder or missing. */
function MetricCell({
  item,
  metric,
  exact,
  missing = "No reading",
  children,
}: {
  readonly item: WatchlistCandidateItem;
  readonly metric: WatchlistMetric;
  readonly exact?: string | undefined;
  readonly missing?: string;
  readonly children: ReactNode;
}) {
  const unreal = unrealMetric(item, metric);
  if (unreal) {
    return (
      <td className="num" data-metric={metric}>
        <NotShown why={unreal} />
      </td>
    );
  }
  if (children === undefined) {
    return (
      <td className="num" data-metric={metric}>
        <NotShown why={missing} />
      </td>
    );
  }
  return (
    <td className="num" data-metric={metric} title={exact}>
      {children}
    </td>
  );
}

function NotShown({ why }: { readonly why: string }) {
  const words = why in NOT_REAL_WORDS ? NOT_REAL_WORDS[why as keyof typeof NOT_REAL_WORDS] : why;
  return (
    <span className="not-shown" title={words} data-testid="not-shown">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{words}</span>
    </span>
  );
}

export function buySellLabel(buys: number, sells: number): string {
  return `${buys.toLocaleString("en-US")} buys · ${sells.toLocaleString("en-US")} sells in 5m`;
}

export function BuySellBar({ buys, sells }: { readonly buys: number; readonly sells: number }) {
  const total = buys + sells;
  const buyShare = total > 0 ? (buys / total) * 100 : 0;
  const label = buySellLabel(buys, sells);
  return (
    <span className="buy-sell" role="img" aria-label={label} title={label}>
      {total === 0 ? (
        <span className="buy-sell-empty" />
      ) : (
        <>
          <span className="buy-sell-buys" style={{ width: `${buyShare}%` }} />
          <span className="buy-sell-sells" style={{ width: `${100 - buyShare}%` }} />
        </>
      )}
    </span>
  );
}

function CopyButton({ value, label }: { readonly value: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="icon-button"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : "Copy mint address"}
      onClick={() => {
        const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
        if (!clipboard) return;
        void clipboard.writeText(value).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" />
      <path d="M3.5 10.5h-1v-8h8v1" fill="none" stroke="currentColor" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
