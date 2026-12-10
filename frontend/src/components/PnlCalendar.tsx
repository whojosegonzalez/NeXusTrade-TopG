import type { CSSProperties } from "react";

import { direction, formatDay, formatMonth, formatSignedSol } from "../format.js";
import { dayBounds, localDayKey, type DayPnl } from "../historyStats.js";

const WEEKDAYS = [
  ["M", "Monday"],
  ["T", "Tuesday"],
  ["W", "Wednesday"],
  ["T", "Thursday"],
  ["F", "Friday"],
  ["S", "Saturday"],
  ["S", "Sunday"],
] as const;

export interface PnlCalendarProps {
  readonly days: ReadonlyMap<string, DayPnl>;
  readonly selectedDay: string | undefined;
  readonly onSelectDay: (key: string | undefined) => void;
  readonly nowMs: number;
}

/** The months from the first to the last listed day, as [year, month] pairs. */
export function calendarMonths(keys: readonly string[]): Array<readonly [number, number]> {
  if (keys.length === 0) return [];
  const sorted = [...keys].sort();
  const [firstYear, firstMonth] = sorted[0]!.split("-").map(Number) as [number, number];
  const [lastYear, lastMonth] = sorted.at(-1)!.split("-").map(Number) as [number, number];
  const months: Array<readonly [number, number]> = [];
  for (let year = firstYear, month = firstMonth - 1; ; ) {
    months.push([year, month]);
    if (year === lastYear && month === lastMonth - 1) break;
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
  }
  return months;
}

/** Plain words for a day, for its button's label. */
export function describeDay(day: DayPnl, nowMs: number): string {
  const date = formatDay(dayBounds(day.key).start, nowMs);
  const sessions = `${day.sessions} ${day.sessions === 1 ? "session" : "sessions"}`;
  if (day.pnlSol === undefined) return `${date}: no closed trades, ${sessions}`;
  const trades =
    day.trades > 0 ? ` from ${day.trades} ${day.trades === 1 ? "trade" : "trades"}` : "";
  return `${date}: ${formatSignedSol(day.pnlSol)} SOL${trades}, ${sessions}`;
}

/**
 * Daily P/L by month, Monday first. A day's colour is green or red by the sign of its P/L and
 * deeper the larger it is. Days with a session are buttons that filter the session list.
 */
export function PnlCalendar({ days, selectedDay, onSelectDay, nowMs }: PnlCalendarProps) {
  const months = calendarMonths([...days.keys()]);
  const largest = Math.max(0, ...[...days.values()].map((day) => Math.abs(day.pnlSol ?? 0)));

  return (
    <div className="calendar">
      {months.map(([year, month]) => {
        const firstDay = new Date(year, month, 1);
        const leading = (firstDay.getDay() + 6) % 7; // Monday first
        const length = new Date(year, month + 1, 0).getDate();
        const label = formatMonth(year, month);
        return (
          <div key={`${year}-${month}`} className="calendar-month" role="group" aria-label={label}>
            <h3 className="calendar-title">{label}</h3>
            <div className="calendar-grid">
              {WEEKDAYS.map(([short, long], index) => (
                <abbr key={index} className="calendar-weekday" title={long}>
                  {short}
                </abbr>
              ))}
              {Array.from({ length: leading }, (_, index) => (
                <span key={`pad-${index}`} className="calendar-pad" aria-hidden="true" />
              ))}
              {Array.from({ length }, (_, index) => {
                const date = index + 1;
                const key = localDayKey(new Date(year, month, date).getTime());
                const day = days.get(key);
                if (!day) {
                  return (
                    <span key={key} className="calendar-day idle" aria-hidden="true">
                      <span className="calendar-date">{date}</span>
                    </span>
                  );
                }
                const pnl = day.pnlSol;
                const strength =
                  pnl === undefined || largest === 0 ? 0 : 0.18 + 0.72 * (Math.abs(pnl) / largest);
                const selected = selectedDay === key;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`calendar-day ${pnl === undefined ? "quiet" : direction(pnl)}`}
                    style={{ "--strength": strength.toFixed(3) } as CSSProperties}
                    aria-pressed={selected}
                    aria-label={describeDay(day, nowMs)}
                    title={describeDay(day, nowMs)}
                    data-day={key}
                    onClick={() => onSelectDay(selected ? undefined : key)}
                  >
                    <span className="calendar-date">{date}</span>
                    <span className="calendar-pnl">
                      {pnl === undefined ? "—" : formatSignedSol(pnl, 2)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
