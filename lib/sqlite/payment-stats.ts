import { daysBetween, getDaysInMonth } from "@handijitcom/date";

/** A debit that falls due and is closed: when, how late, and its lira weight. */
type ClosedItem = { dueDate: string; closedOn: string; weight: number };

/** What `summarizeClosed` reads off the closed items for a window. */
type ClosedSummary = {
  closedCount: number;
  medianDelayDays: number | null;
  trendDays: number | null;
  lastClosedOn: string | null;
  /** The lira-weighted average delay of the window's items, one decimal. */
  averageDelayDays: number | null;
};

/** The same day `months` earlier (`YYYY-MM-DD`); a day past the earlier month's end is its last. */
const monthsBefore = (day: string, months: number): string => {
  const [year, month, date] = day.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const total = year * 12 + (month - 1) - months;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  const d = Math.min(date, getDaysInMonth(y, m));
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/** The median of whole numbers, one decimal (a half between two middles), or null without any. */
const medianOf = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

/** The days an item was paid after its due date (negative: early). */
const delayOf = (item: ClosedItem): number =>
  daysBetween(item.dueDate, item.closedOn);

/**
 * The window's figures: the items closed after `monthsBefore(asOf, months)` and on or before
 * `asOf`, their median and lira-weighted average delay, and the trend (the last half's median
 * minus the first half's). The last close is the latest on or before `asOf`.
 */
const summarizeClosed = (
  items: readonly ClosedItem[],
  asOf: string,
  months: number
): ClosedSummary => {
  const start = monthsBefore(asOf, months);
  const middle = monthsBefore(asOf, months / 2);
  const upTo = items.filter((item) => item.closedOn <= asOf);
  const inWindow = upTo.filter((item) => item.closedOn > start);
  const late = inWindow.filter((item) => item.closedOn > middle);
  const early = inWindow.filter((item) => item.closedOn <= middle);
  const lateMedian = medianOf(late.map(delayOf));
  const earlyMedian = medianOf(early.map(delayOf));
  let weight = 0;
  let sum = 0;
  for (const item of inWindow) {
    weight += item.weight;
    sum += delayOf(item) * item.weight;
  }
  return {
    closedCount: inWindow.length,
    medianDelayDays: medianOf(inWindow.map(delayOf)),
    trendDays:
      lateMedian === null || earlyMedian === null
        ? null
        : lateMedian - earlyMedian,
    lastClosedOn: upTo.reduce<string | null>(
      (last, item) =>
        last === null || item.closedOn > last ? item.closedOn : last,
      null
    ),
    averageDelayDays:
      weight === 0 ? null : Math.round((sum / weight) * 10) / 10,
  };
};

export type { ClosedItem, ClosedSummary };
export { medianOf, monthsBefore, summarizeClosed };
