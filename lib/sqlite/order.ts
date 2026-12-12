/** A key a row is ordered by: a Turkish sort key (`*_sort`, `sortKeyTr`) or a code. */
type OrderKey<T> = (row: T) => string;

/**
 * The rows in the binary order of their keys (a `*_sort` column holds `@handijitcom/tr`'s
 * `sortKeyTr`, whose binary order is Turkish alphabetical order), then by `id`, so the order is
 * total. A new array.
 */
const sortByKeys = <T extends { id: string }>(
  rows: readonly T[],
  ...keys: readonly OrderKey<T>[]
): T[] =>
  [...rows].sort((left, right) => {
    for (const key of keys) {
      const a = key(left);
      const b = key(right);
      if (a !== b) return a < b ? -1 : 1;
    }
    // Ids are unique: two rows never tie.
    return left.id < right.id ? -1 : 1;
  });

export { sortByKeys };
