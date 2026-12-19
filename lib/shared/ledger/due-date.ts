import { isCalendarDate } from "@handijitcom/data";
import { addDays, getDaysInMonth } from "@handijitcom/date";

import type { DueRule } from "../../types/contact";

// A due rule is the account's business rule, so it lives here; the days it counts are plain
// calendar days, moved by `@handijitcom/date` (the one owner of calendar arithmetic, ORTAK §5).
const calendarDay = (year: number, month: number, day: number): string =>
  `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

/** True for a rule whose numbers are in range: 0–3650 days, the 1st–31st of a month. */
const isValidDueRule = (rule: DueRule): boolean => {
  if (rule.kind === "day-of-month") {
    return Number.isInteger(rule.day) && rule.day >= 1 && rule.day <= 31;
  }
  return (
    (rule.kind === "days" || rule.kind === "month-end-plus") &&
    Number.isInteger(rule.days) &&
    rule.days >= 0 &&
    rule.days <= 3650
  );
};

/**
 * The due date of a movement dated `date` (`YYYY-MM-DD`) under `rule` (vade kuralı): the date
 * itself without a rule; the date plus the days; the month's last day plus the days; or the
 * next given day of a month on or after the date (the 31st in a 30-day month is its 30th). A
 * `date` that is not a calendar day, a date before the year 1 (with a rule or without, as
 * `@handijitcom/date` counts days from 0001-01-01), or a due date past the year 9999, is a
 * `RangeError`.
 */
const computeDueDate = (date: string, rule: DueRule | null): string => {
  if (!isCalendarDate(date))
    throw new RangeError(
      `computeDueDate: expected a calendar day (YYYY-MM-DD), received ${JSON.stringify(date)}`
    );
  // `@handijitcom/date`'s calendar runs from the year 1 to 9999; moving the date by no days checks
  // it is inside, so the date alone is held to the same range as a date under a rule.
  const day0 = addDays(date, 0);
  if (rule === null) return day0;
  if (rule.kind === "days") return addDays(day0, rule.days);
  const [year, month, day] = date.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  if (rule.kind === "month-end-plus")
    return addDays(
      calendarDay(year, month, getDaysInMonth(year, month)),
      rule.days
    );
  const thisMonth = Math.min(rule.day, getDaysInMonth(year, month));
  if (thisMonth >= day) return calendarDay(year, month, thisMonth);
  const [nextYear, nextMonth] =
    month === 12 ? [year + 1, 1] : [year, month + 1];
  return calendarDay(
    nextYear,
    nextMonth,
    Math.min(rule.day, getDaysInMonth(nextYear, nextMonth))
  );
};

export { computeDueDate, isValidDueRule };
