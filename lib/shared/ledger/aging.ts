import { daysUntil, fillText } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";

import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/** The upper day limits of the aging buckets: 1–30, 31–60, 61–90 and over 90. */
const DEFAULT_AGING_BUCKETS: readonly number[] = [30, 60, 90];

/** True for bucket limits that are whole days above zero, rising, at most 12 of them. */
const isValidAgingBuckets = (limits: readonly number[]): boolean =>
  limits.length >= 1 &&
  limits.length <= 12 &&
  limits.every(
    (limit, index) =>
      Number.isInteger(limit) &&
      limit > 0 &&
      (index === 0 || limit > (limits[index - 1] as number))
  );

/**
 * The bucket of an item `daysOverdue` past due: -1 when it is not yet due (0 days or fewer),
 * else the index of the first limit it fits under, or `limits.length` past the last one.
 */
const agingBucketOf = (
  daysOverdue: number,
  limits: readonly number[]
): number => {
  if (daysOverdue <= 0) return -1;
  const index = limits.findIndex((limit) => daysOverdue <= limit);
  return index === -1 ? limits.length : index;
};

/** The headers of the buckets ("1–30 gün", …, "90 gün üstü"). */
const agingBucketLabels = (
  limits: readonly number[],
  texts: PartyTexts = PARTY_TEXTS
): string[] => [
  ...limits.map((limit, index) =>
    fillText(texts.aging.bucket, {
      from: index === 0 ? 1 : (limits[index - 1] as number) + 1,
      to: limit,
    })
  ),
  fillText(texts.aging.lastBucket, { from: limits.at(-1) as number }),
];

/** One open item's share of an aging row. */
type AgingItem = { dueDate: string; openAmount: Kurus };

/** The totals of open items by age on `asOf` (calendar days, `YYYY-MM-DD`). */
const ageItems = (
  items: readonly AgingItem[],
  asOf: string,
  limits: readonly number[] = DEFAULT_AGING_BUCKETS
): { notDue: Kurus; buckets: Kurus[]; total: Kurus; oldestDays: number } => {
  const buckets: number[] = Array.from({ length: limits.length + 1 }, () => 0);
  let notDue = 0;
  let total = 0;
  let oldestDays = 0;
  for (const item of items) {
    // Days past due: how far the due date lies before the day asked about.
    const days = -daysUntil(item.dueDate, asOf);
    const bucket = agingBucketOf(days, limits);
    if (bucket === -1) notDue += item.openAmount;
    else buckets[bucket] = (buckets[bucket] as number) + item.openAmount;
    total += item.openAmount;
    if (days > oldestDays) oldestDays = days;
  }
  return {
    notDue: notDue as Kurus,
    buckets: buckets as Kurus[],
    total: total as Kurus,
    oldestDays,
  };
};

export type { AgingItem };
export {
  ageItems,
  agingBucketLabels,
  agingBucketOf,
  DEFAULT_AGING_BUCKETS,
  isValidAgingBuckets,
};
