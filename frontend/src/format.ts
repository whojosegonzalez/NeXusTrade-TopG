// Display formatting shared by the dashboard views. Pure functions: no locale state, no clock
// (times are read in the browser's own time zone).

const MINUS = "−";

function signOf(rounded: number): string {
  if (rounded > 0) return "+";
  if (rounded < 0) return MINUS;
  return "";
}

/** Fixed-decimal number with a proper minus sign and no sign on a value that rounds to zero. */
export function formatNumber(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits));
  const body = Math.abs(rounded).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return rounded < 0 ? `${MINUS}${body}` : body;
}

/** "+0.1250", "−0.0513", "0.0000". */
export function formatSignedSol(value: number, digits = 4): string {
  const rounded = Number(value.toFixed(digits));
  return `${signOf(rounded)}${Math.abs(rounded).toFixed(digits)}`;
}

/** "+12.50%", "−1.93%", "0.00%". */
export function formatSignedPct(value: number, digits = 2): string {
  const rounded = Number(value.toFixed(digits));
  return `${signOf(rounded)}${Math.abs(rounded).toFixed(digits)}%`;
}

/** Direction of a value for colouring: gains, losses, or flat. */
export function direction(value: number, digits = 4): "gain" | "loss" | "flat" {
  const rounded = Number(value.toFixed(digits));
  if (rounded > 0) return "gain";
  if (rounded < 0) return "loss";
  return "flat";
}

/** Short dollar figures: "$950", "$2.4k", "$40.8k", "$1.2M", "$3B". */
export function formatUsdShort(value: number): string {
  const sign = value < 0 ? MINUS : "";
  const abs = Math.abs(value);
  const units: ReadonlyArray<readonly [number, string]> = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ];
  for (let index = 0; index < units.length; index += 1) {
    const [size, suffix] = units[index]!;
    if (abs >= size) {
      const scaled = Math.round((abs / size) * 10) / 10;
      // 999,950 rounds to 1,000.0k: carry it into the next unit up.
      const larger = units[index - 1];
      if (scaled >= 1000 && larger) {
        return `${sign}$${trimZero(Math.round((abs / larger[0]) * 10) / 10)}${larger[1]}`;
      }
      return `${sign}$${trimZero(scaled)}${suffix}`;
    }
  }
  const whole = Math.round(abs);
  if (whole >= 1000) return `${sign}$1k`;
  return `${sign}$${whole}`;
}

function trimZero(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/**
 * "45s", "4m 52s", "1h 17m", "2d 3h"; a zero second unit is dropped ("7m", "1d").
 * With `days: false` hours are the largest unit ("24h", "30h 5m").
 */
export function formatDurationShort(
  totalSeconds: number,
  { days: useDays = true }: { readonly days?: boolean } = {},
): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = useDays ? Math.floor(seconds / 86_400) : 0;
  const hours = Math.floor((seconds - days * 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  const pair = (major: string, minor: number, minorUnit: string) =>
    minor > 0 ? `${major} ${minor}${minorUnit}` : major;
  if (days > 0) return pair(`${days}d`, hours, "h");
  if (hours > 0) return pair(`${hours}h`, minutes, "m");
  if (minutes > 0) return pair(`${minutes}m`, secs, "s");
  return `${secs}s`;
}

const SUBSCRIPT_DIGITS = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"] as const;

export interface FormattedPrice {
  /** Compact text; tiny prices use a subscript zero count, as "0.0₅1773". */
  readonly display: string;
  /** Full decimal for tooltips and screen readers. */
  readonly full: string;
}

/** Token prices in SOL, which are often far below 0.0001. */
export function formatPriceSol(value: number): FormattedPrice {
  if (!Number.isFinite(value)) return { display: "—", full: "not available" };
  if (value === 0) return { display: "0", full: "0" };
  const abs = Math.abs(value);
  const sign = value < 0 ? MINUS : "";
  if (abs >= 1) {
    const text = `${sign}${abs.toFixed(4)}`;
    return { display: text, full: text };
  }
  // Four significant digits; the exponent is taken after rounding, so 0.00009999 → 0.0001000.
  const [mantissa = "0", exponent = "0"] = abs.toExponential(3).split("e");
  const significant = mantissa.replace(".", "");
  // Zeros between the decimal point and the first significant digit.
  const leadingZeros = Math.max(0, -Number(exponent) - 1);
  if (Number(exponent) >= 0) {
    const text = `${sign}${Number(mantissa).toFixed(4)}`;
    return { display: text, full: text };
  }
  const full = `${sign}0.${"0".repeat(leadingZeros)}${significant}`;
  if (leadingZeros < 4) return { display: full, full };
  const subscript = String(leadingZeros)
    .split("")
    .map((digit) => SUBSCRIPT_DIGITS[Number(digit)])
    .join("");
  return { display: `${sign}0.0${subscript}${significant}`, full };
}

/** "Ct6H…pump". */
export function shortenMint(mint: string): string {
  return mint.length <= 10 ? mint : `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

/** "BUY_TRIGGERED" → "Buy triggered"; "STOPPED" → "Stopped". */
export function sentenceCase(code: string): string {
  const words = code.toLowerCase().replace(/_/g, " ").trim();
  return words.length === 0 ? code : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

const EXIT_REASON_WORDS: Readonly<Record<string, string>> = {
  CATASTROPHIC_HARD_STOP: "Hard stop hit",
  RUG_PULL_DETECTED: "Rug pull detected",
  SELL_PRESSURE_UNABSORBED: "Sell pressure not absorbed",
  PROBE_UNCONFIRMED_DUMP_CUT: "Cut: dumped before entry confirmed",
  UNCONFIRMED_PRE_BREAKEVEN_CUT: "Cut before breakeven",
  MOONBAG_PROTECTION_EXIT: "Moonbag protected",
  SCALED_BREAKEVEN_EXIT: "Breakeven exit",
  EMERGENCY_SELL_PRESSURE_CUT: "Cut on heavy selling",
  WHALE_DEV_DUMP_CLIFF_CUT: "Cut on whale or dev dump",
  DRAWDOWN_GRACE_EXPIRED: "Drawdown grace expired",
  SCRATCH_EXIT: "Scratched near entry",
  ARMED_BREAKEVEN_BREACH: "Fell back to breakeven",
  RATCHET_TIER_1_TRIGGERED: "Tier 1 profit taken",
  RATCHET_TIER_1_BREACH: "Tier 1 stop hit",
  RATCHET_TIER_2_TRIGGERED: "Tier 2 profit taken",
  RATCHET_TIER_2_BREACH: "Tier 2 stop hit",
  HARD_TAKE_PROFIT_CAP_TRIGGERED: "Take-profit cap hit",
  SESSION_DURATION_CASHOUT: "Session time ended",
  STAGNANCY_TIMEOUT_EXIT: "Timed out flat",
  MANUAL_OPERATOR_EXIT: "Closed manually",
  MANUAL_RECONCILIATION: "Reconciled manually",
};

/** The daemon's exit reason code in plain words; unknown codes fall back to sentence case. */
export function exitReasonWords(code: string): string {
  const known = EXIT_REASON_WORDS[code];
  if (known) return known;
  if (code.startsWith("FINAL_DISPOSAL")) return "Written off";
  return sentenceCase(code);
}

const REJECTION_REASON_WORDS: Readonly<Record<string, string>> = {
  FAILED_BASELINE_SCANNER_PRESCREEN: "Failed the watchlist's entry checks",
  EXCEEDED_MAX_WATCHLIST_AGE_20M: "Older than 20 min",
  EXCEEDED_MAX_WATCHLIST_AGE_60M: "Older than 60 min",
  EXCEEDED_MAX_ESTABLISHED_AGE_2H: "Older than 2 h",
  REJECTED_UNLOCKED_LP_RISK: "LP not burned",
  REJECTED_INSUFFICIENT_LIVE_LIQUIDITY: "Too little liquidity",
  REJECTED_NET_SELLER_DOMINANCE: "Sellers outweigh buyers",
  REJECTED_IN_FLIGHT_SELLER_SURGE: "Seller surge",
  REJECTED_EXCESSIVE_PULLBACK: "Pulled back too far",
  REJECTED_PULLBACK_CRATERED: "Pullback cratered",
  REJECTED_PULLBACK_EXPIRED: "Pullback window expired",
};

/** Why a watchlist token was dropped, in plain words; unknown codes fall back to sentence case. */
export function rejectionReasonWords(code: string): string {
  const known = REJECTION_REASON_WORDS[code];
  if (known) return known;
  return sentenceCase(code.replace(/^REJECTED_/, ""));
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Local clock time: "22:39:07" on the same day as `nowMs`, "Oct 13, 22:39" on another day, and
 * "Dec 10, 2025, 08:01" in another year.
 */
export function formatClockTime(timestampMs: number, nowMs: number): string {
  const at = new Date(timestampMs);
  const now = new Date(nowMs);
  const two = (value: number) => String(value).padStart(2, "0");
  const hoursMinutes = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  if (sameDay) return `${hoursMinutes}:${two(at.getSeconds())}`;
  const year = at.getFullYear() === now.getFullYear() ? "" : `, ${at.getFullYear()}`;
  return `${MONTHS[at.getMonth()]} ${at.getDate()}${year}, ${hoursMinutes}`;
}

/** A local date: "Oct 13", or "Oct 13, 2025" in another year than `nowMs`. */
export function formatDay(timestampMs: number, nowMs: number): string {
  const at = new Date(timestampMs);
  const year = at.getFullYear() === new Date(nowMs).getFullYear() ? "" : `, ${at.getFullYear()}`;
  return `${MONTHS[at.getMonth()]} ${at.getDate()}${year}`;
}

/** A month heading: "October 2026". */
export function formatMonth(year: number, month: number): string {
  return new Date(year, month, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
