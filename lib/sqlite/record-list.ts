import { searchWords } from "@handijitcom/data";
import type { SqlConnection, SqlValue } from "@handijitcom/data/sqlite";

/** A piece of a WHERE clause and its parameters. */
type Clause = { readonly sql: string; readonly params: readonly SqlValue[] };

/** The most words of a search read, as in the store's own lists. */
const MAX_WORDS = 8;

/** `expression IN (…)` for a choice or reference filter's values; null when none is chosen. */
const inClause = (expression: string, values: unknown): Clause | null => {
  const list = Array.isArray(values)
    ? values.filter((value): value is string => typeof value === "string")
    : [];
  return list.length === 0
    ? null
    : {
        sql: `${expression} IN (SELECT value FROM json_each(?))`,
        params: [JSON.stringify(list)],
      };
};

/** A condition for a yes or no filter; null when it is not set. */
const booleanClause = (condition: string, value: unknown): Clause | null =>
  typeof value === "boolean"
    ? { sql: value ? condition : `NOT (${condition})`, params: [] }
    : null;

/** A from-to filter over an expression, both ends included; null when neither is set. */
const rangeClause = (expression: string, value: unknown): Clause | null => {
  if (typeof value !== "object" || value === null) return null;
  const { from, to } = value as { from?: SqlValue; to?: SqlValue };
  const ends = [
    ...(from === undefined || from === null ? [] : [[">=", from] as const]),
    ...(to === undefined || to === null ? [] : [["<=", to] as const]),
  ];
  return ends.length === 0
    ? null
    : {
        sql: ends
          .map(([operator]) => `${expression} ${operator} ?`)
          .join(" AND "),
        params: ends.map(([, end]) => end),
      };
};

/** The fewest digits read as a piece of a phone; a shorter number is a code or a file's number. */
const PHONE_PIECE = 6;

/** A search typed as a phone ("0532 555 44 33", "0532 555"): its national digits, else null. */
const phonePiece = (search: string): string | null => {
  if (!/^[\d\s()+-]+$/.test(search)) return null;
  const digits = search
    .replace(/\D/g, "")
    .replace(/^(?:00)?90(?=\d{10}$)|^0/, "");
  return digits.length < PHONE_PIECE ? null : digits;
};

/**
 * A list's search (data contract §8.1): each folded word starts a word of one of the search
 * columns. A word of four digits also finds the phone it ends (`phone`, an E.164 column), and a
 * phone typed whole or in part, with its spaces and its 0, finds the phones that hold it.
 */
const searchClauses = (
  search: string,
  columns: readonly string[],
  phone?: string
): Clause[] => {
  const words = searchWords(search, MAX_WORDS).map((word): Clause => {
    // Folded words hold only letters and digits: none reads as a LIKE pattern.
    const isPhoneEnd = phone !== undefined && /^\d{4}$/.test(word);
    return {
      sql: [
        ...columns.map((column) => `(' ' || ${column}) LIKE ?`),
        ...(isPhoneEnd ? [`${phone} LIKE ?`] : []),
      ].join(" OR "),
      params: [
        ...columns.map(() => `% ${word}%`),
        ...(isPhoneEnd ? [`%${word}`] : []),
      ],
    };
  });
  const piece = phone === undefined ? null : phonePiece(search);
  return piece === null
    ? words
    : [
        {
          sql: `(${words.map(({ sql }) => `(${sql})`).join(" AND ")}) OR ${String(phone)} LIKE ?`,
          params: [...words.flatMap(({ params }) => params), `%${piece}%`],
        },
      ];
};

/** What `readPage` takes. */
type PageQuery = {
  readonly select: string;
  readonly from: string;
  /** The row's id. */
  readonly key: string;
  readonly where: readonly (Clause | null)[];
  readonly orderBy: string;
  readonly offset: number;
  readonly limit: number;
};

/**
 * A page of rows (each with its `key` as `id`) and the count over every page. The page's ids are
 * read first, so a column that adds up a ledger is read for the page's rows only.
 */
const readPage = <R extends { id: string }>(
  db: SqlConnection,
  { select, from, key, where, orderBy, offset, limit }: PageQuery
): { rows: R[]; total: number } => {
  const clauses = where.filter((clause) => clause !== null);
  const condition = clauses.map(({ sql }) => `(${sql})`).join(" AND ");
  const params = clauses.flatMap((clause) => clause.params);
  // SQLite leaves an unused LEFT JOIN out of a plain query but never out of a COUNT, and LIMIT -1
  // (every row) keeps it from folding the two back into one: without it the count reads each table.
  const { total } = db
    .prepare(
      `SELECT COUNT(*) AS total FROM (SELECT 1 FROM ${from} WHERE ${condition} LIMIT -1)`
    )
    .get(...params) as { total: number };
  const ids = (
    db
      .prepare(
        `SELECT ${key} AS id FROM ${from} WHERE ${condition} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as { id: string }[]
  ).map((row) => row.id);
  const byId = new Map(
    (
      db
        .prepare(
          `SELECT ${select} FROM ${from} WHERE (${(clauses[0] as Clause).sql})
             AND ${key} IN (SELECT value FROM json_each(?))`
        )
        .all(...(clauses[0] as Clause).params, JSON.stringify(ids)) as R[]
    ).map((row) => [row.id, row])
  );
  return { total, rows: ids.map((id) => byId.get(id) as R) };
};

export type { Clause };
export { booleanClause, inClause, rangeClause, readPage, searchClauses };
