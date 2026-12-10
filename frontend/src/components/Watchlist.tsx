import { useEffect, useState } from "react";
import type { WatchlistCandidateItem } from "@nexustrade/shared";

import { formatDurationShort, formatUsdShort, sentenceCase, shortenMint } from "../format.js";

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

export function birdeyeTokenUrl(mintAddress: string): string {
  return `https://birdeye.so/solana/token/${encodeURIComponent(mintAddress)}?tab=trades&trades_layout=table`;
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
        <span className="meta">
          {active.length} active · {dropped.length} dropped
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
                      Volume 5m
                    </th>
                    <th scope="col">Buys / sells 5m</th>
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
  return (
    <tr
      className={`watch-${item.status.toLowerCase()}`}
      data-testid={`watchlist-${item.poolId}`}
      data-status={item.status}
    >
      <td>
        <a
          href={birdeyeTokenUrl(item.mintAddress)}
          target="_blank"
          rel="noopener noreferrer"
          className="token-link"
          title={`View ${item.symbol} on Birdeye`}
        >
          {item.symbol}
        </a>
        <span className="sub" title={item.rejectionReason}>
          {status}
        </span>
      </td>
      <td className="num" title={`$${item.liquidityUsd.toLocaleString("en-US")}`}>
        {formatUsdShort(item.liquidityUsd)}
      </td>
      <td className="num" title={`$${item.marketCapUsd.toLocaleString("en-US")}`}>
        {formatUsdShort(item.marketCapUsd)}
      </td>
      <td className="num" title={`$${item.volume5mUsd.toLocaleString("en-US")}`}>
        {formatUsdShort(item.volume5mUsd)}
      </td>
      <td>
        <BuySellBar buys={item.buys5m} sells={item.sells5m} />
      </td>
      <td className="num">{formatDurationShort(item.assetAgeSeconds)}</td>
      <td>
        <span className="mint">
          <code title={item.mintAddress}>{shortenMint(item.mintAddress)}</code>
          <CopyButton value={item.mintAddress} label={`Copy mint address of ${item.symbol}`} />
        </span>
      </td>
    </tr>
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
