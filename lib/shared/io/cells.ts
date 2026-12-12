import { parseKurus, parseRate } from "@handijitcom/app-kit";
import { isCalendarDate } from "@handijitcom/data";
import type { CellValue } from "@handijitcom/data";
import { fromNumber, SCALE } from "@handijitcom/decimal";
import type { Rate6 } from "@handijitcom/decimal";
import { parseDateTr } from "@handijitcom/tr";
import { minorUnitOf } from "@handijitcom/tr-codes";

// Türkiye keeps UTC+03:00 all year.
const TURKIYE_OFFSET_MS = 3 * 60 * 60 * 1000;

const isoOf = (date: Date): string | null =>
  Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);

/** A cell as trimmed text: a number as written, a date as its calendar day, empty for nothing. */
const cellText = (value: CellValue | undefined): string => {
  if (value === null || value === undefined || typeof value === "boolean")
    return "";
  if (value instanceof Date) return isoOf(value) ?? "";
  return String(value).trim();
};

/**
 * A cell as an amount in `currency`'s minor unit (`@handijitcom/tr-codes` digits): a number of
 * units read from its shortest decimal form (1250.5 TRY → 125050, never through a binary
 * fraction), or text as Turkish writes it ("1.250,50", "-75"). Null when empty; NaN when it
 * cannot be read or the currency is not a `@handijitcom/tr-codes` code.
 */
const cellAmount = (
  value: CellValue | undefined,
  currency = "TRY"
): number | null => {
  const text = cellText(value);
  if (text === "") return null;
  try {
    return typeof value === "number"
      ? fromNumber(value, minorUnitOf(currency))
      : (parseKurus(text, currency) ?? Number.NaN);
  } catch {
    // A currency outside the table, or a number past the safe integer range.
    return Number.NaN;
  }
};

/** A cell as a whole number ("30", 30). Null when empty; NaN when it is not one. */
const cellInteger = (value: CellValue | undefined): number | null => {
  if (typeof value === "number")
    return Number.isInteger(value) ? value : Number.NaN;
  const text = cellText(value);
  if (text === "") return null;
  return /^-?\d+$/.test(text) ? Number(text) : Number.NaN;
};

/** A cell as a calendar day: a date, `2026-11-12` or `12.11.2026`. Null when empty or unreadable. */
const cellDay = (value: CellValue | undefined): string | null => {
  if (value instanceof Date) return isoOf(value);
  const text = cellText(value);
  if (isCalendarDate(text)) return text;
  if (text === "") return null;
  // `parseDateTr` reads "dd.MM.yyyy" as the start of that day in Türkiye (UTC+03:00).
  const day = parseDateTr(text);
  return day === undefined
    ? null
    : new Date(day.getTime() + TURKIYE_OFFSET_MS).toISOString().slice(0, 10);
};

/**
 * A cell as a lira rate (`Rate6`): a number read from its shortest decimal form (40.5 →
 * 40 500 000) or Turkish text ("40,5"). Null when empty; NaN when it is not a rate above zero.
 */
const cellRate = (value: CellValue | undefined): Rate6 | number | null => {
  const text = cellText(value);
  if (text === "") return null;
  let rate: number | null;
  try {
    rate =
      typeof value === "number"
        ? fromNumber(value, SCALE.rate6)
        : parseRate(text);
  } catch {
    rate = null;
  }
  return rate !== null && rate > 0 ? (rate as Rate6) : Number.NaN;
};

export { cellAmount, cellDay, cellInteger, cellRate, cellText };
