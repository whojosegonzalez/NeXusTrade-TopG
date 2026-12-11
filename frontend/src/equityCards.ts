// What the Overview equity chart's hover cards say, built only from what a closed trade and the
// session already carry. Each card's rows also make its dot's accessible label, so a screen
// reader hears the same facts.

import {
  direction,
  exitReasonWords,
  formatClockTime,
  formatDurationShort,
  formatNumber,
  formatPriceSol,
  formatSignedPct,
  formatSignedSol,
  sentenceCase,
  shortenMint,
} from "./format.js";
import {
  ENTRY_NOT_RECORDED,
  entryNotRecorded,
  finite,
  tierWords,
  tradeOutcome,
  type TradeOutcome,
} from "./historyStats.js";
import type { SessionClosedTrade } from "./sessionTypes.js";

export type Tone = "gain" | "loss" | "flat";

export interface CardRow {
  readonly label: string;
  readonly value: string;
  readonly tone?: Tone;
  /** Words for a screen reader, where the shown text uses symbols. */
  readonly spoken?: string;
}

export interface CardContent {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: { readonly text: TradeOutcome; readonly tone: Tone };
  readonly rows: readonly CardRow[];
  /** A line under the rows, such as why some of them are missing. */
  readonly note?: string;
}

const OUTCOME_TONE: Readonly<Record<TradeOutcome, Tone>> = {
  Win: "gain",
  Loss: "loss",
  Scratch: "flat",
};

/**
 * One closed trade: token, outcome by the ledger's rule, P/L, exit reason, prices, size, times,
 * the equity after it, and the peak gain and final tier only when the trade carries them. A
 * written-off or reconciled trade's entry, buy time and peak are stand-ins (see
 * entryNotRecorded), so its card leaves them out, shows when it closed and says why.
 */
export function tradeCard(
  trade: SessionClosedTrade,
  equityAfterSol: number,
  nowMs: number,
): CardContent {
  const outcome = tradeOutcome(trade.realizedPnlSol);
  const tone = outcome ? OUTCOME_TONE[outcome] : undefined;
  const standIn = entryNotRecorded(trade.exitReason);
  const rows: CardRow[] = [];
  const add = (row: CardRow | undefined) => {
    if (row) rows.push(row);
  };

  add(
    finite(trade.realizedPnlSol)
      ? {
          label: "P/L",
          value: `${formatSignedSol(trade.realizedPnlSol)} SOL${
            finite(trade.realizedPnlBps) ? ` (${formatSignedPct(trade.realizedPnlBps / 100)})` : ""
          }`,
          ...(tone ? { tone } : {}),
        }
      : undefined,
  );
  add(
    typeof trade.exitReason === "string" && trade.exitReason !== ""
      ? { label: "Exit", value: exitReasonWords(trade.exitReason) }
      : undefined,
  );
  if (!standIn && finite(trade.entryPriceSol) && finite(trade.exitPriceSol)) {
    const entry = formatPriceSol(trade.entryPriceSol);
    const exit = formatPriceSol(trade.exitPriceSol);
    add({
      label: "Entry → exit",
      value: `${entry.display} → ${exit.display} SOL`,
      spoken: `Entry ${entry.full} SOL, exit ${exit.full} SOL`,
    });
  }
  add(
    finite(trade.costBasisSol)
      ? {
          label: "Size",
          value: `${formatNumber(trade.costBasisSol, 4)} SOL`,
          spoken: `Size ${formatNumber(trade.costBasisSol, 4)} SOL at cost`,
        }
      : undefined,
  );
  // Bought and sold share a row, local time, so the card fits inside the chart.
  const bought =
    !standIn && finite(trade.openedAtMs) ? formatClockTime(trade.openedAtMs, nowMs) : undefined;
  const sold = finite(trade.closedAtMs)
    ? // On another day than now but the same day as the buy, the date isn't repeated.
      bought !== undefined &&
      !sameLocalDay(trade.closedAtMs, nowMs) &&
      sameLocalDay(trade.closedAtMs, trade.openedAtMs)
      ? hoursMinutes(trade.closedAtMs)
      : formatClockTime(trade.closedAtMs, nowMs)
    : undefined;
  if (bought && sold) {
    add({
      label: "Bought → sold",
      value: `${bought} → ${sold}`,
      spoken: `Bought ${bought}, sold ${sold}`,
    });
  } else if (bought) {
    add({ label: "Bought", value: bought });
  } else if (sold) {
    add({ label: standIn ? "Closed" : "Sold", value: sold });
  }
  add(
    !standIn &&
      finite(trade.openedAtMs) &&
      finite(trade.closedAtMs) &&
      trade.closedAtMs >= trade.openedAtMs
      ? { label: "Held", value: formatDurationShort((trade.closedAtMs - trade.openedAtMs) / 1000) }
      : undefined,
  );
  add(
    finite(equityAfterSol)
      ? { label: "Equity after", value: `${formatNumber(equityAfterSol, 4)} SOL` }
      : undefined,
  );
  add(
    !standIn && finite(trade.peakGainBps)
      ? { label: "Peak gain", value: formatSignedPct(trade.peakGainBps / 100) }
      : undefined,
  );
  add(
    typeof trade.finalTier === "string" && trade.finalTier !== ""
      ? { label: "Final tier", value: tierWords(trade.finalTier) ?? sentenceCase(trade.finalTier) }
      : undefined,
  );

  return {
    title: trade.symbol ?? shortenMint(trade.mintAddress),
    ...(outcome && tone ? { badge: { text: outcome, tone } } : {}),
    rows,
    ...(standIn ? { note: ENTRY_NOT_RECORDED } : {}),
  };
}

/** The "now" point: equity with open positions at current prices, and what the session has. */
export function nowCard({
  currentSol,
  unrealizedPnlSol,
  openPositionCount,
}: {
  readonly currentSol: number;
  readonly unrealizedPnlSol?: number | undefined;
  readonly openPositionCount?: number | undefined;
}): CardContent {
  const rows: CardRow[] = [];
  if (finite(currentSol))
    rows.push({ label: "Equity", value: `${formatNumber(currentSol, 4)} SOL` });
  if (finite(unrealizedPnlSol)) {
    rows.push({
      label: "Unrealized P/L",
      value: `${formatSignedSol(unrealizedPnlSol)} SOL`,
      tone: direction(unrealizedPnlSol),
    });
  }
  if (finite(openPositionCount) && openPositionCount >= 0) {
    rows.push({ label: "Open positions", value: String(openPositionCount) });
  }
  return { title: "Now", subtitle: "Open positions at current prices", rows };
}

/** The card as one sentence, for the dot's accessible label. */
export function cardLabel(card: CardContent, hint?: string): string {
  const head = [card.title, card.badge?.text.toLowerCase(), card.subtitle?.toLowerCase()]
    .filter(Boolean)
    .join(", ");
  const facts = card.rows.map((row) => row.spoken ?? `${row.label} ${row.value}`).join(". ");
  return [`${head}.`, facts ? `${facts}.` : "", card.note ?? "", hint ?? ""]
    .filter(Boolean)
    .join(" ");
}

function sameLocalDay(leftMs: number, rightMs: number): boolean {
  const left = new Date(leftMs);
  const right = new Date(rightMs);
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** "23:59", local time. */
function hoursMinutes(timestampMs: number): string {
  const at = new Date(timestampMs);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

export interface CardPlacement {
  readonly left: number;
  readonly top: number;
  /** Which side of the point the card sits on; it flips to the left near the right edge. */
  readonly side: "left" | "right";
}

/**
 * Puts a card beside a point and inside the box: to the right of the point, or to its left when
 * there's no room on the right, centred on the point vertically, and clamped to the box.
 */
export function placeCard(
  point: { readonly x: number; readonly y: number },
  card: { readonly width: number; readonly height: number },
  box: { readonly width: number; readonly height: number },
  gap = 12,
): CardPlacement {
  const fitsRight = point.x + gap + card.width <= box.width;
  const fitsLeft = point.x - gap - card.width >= 0;
  const side = fitsRight || !fitsLeft ? "right" : "left";
  const rawLeft = side === "right" ? point.x + gap : point.x - gap - card.width;
  const left = clamp(rawLeft, 0, Math.max(0, box.width - card.width));
  const top = clamp(point.y - card.height / 2, 0, Math.max(0, box.height - card.height));
  return { left, top, side };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}
