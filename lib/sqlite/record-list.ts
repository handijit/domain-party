import { searchWords, uniqueKey } from "@handijitcom/data";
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

/**
 * What finds the phone (E.164) these typed digits may be: a piece of it ("0532 555 44 33", "555 44
 * 33"), its beginning after a 0 ("0532") or its last four digits. A LIKE pattern, else null.
 */
const phonePattern = (typed: string): string | null => {
  const national = typed.replace(/^(?:00)?90(?=\d{10}$)|^0/, "");
  if (national.length >= PHONE_PIECE) return `%${national}%`;
  if (national !== typed && national.length >= 3) return `+90${national}%`;
  return typed.length === 4 ? `%${typed}` : null;
};

/** The search's folded words, numbers typed after each other in one group: one phone, perhaps. */
const wordRuns = (search: string): readonly (readonly string[])[] => {
  const runs: string[][] = [];
  let isNumber = false;
  for (const word of searchWords(search, MAX_WORDS)) {
    const wasNumber = isNumber;
    isNumber = /^\d+$/.test(word);
    if (isNumber && wasNumber) runs.at(-1)?.push(word);
    else runs.push([word]);
  }
  return runs;
};

/**
 * A list's search (data contract §8.1): each folded word starts a word of one of the search
 * columns. Numbers typed after each other, alone or beside a name, also find the phone they are
 * (`phone`, an E.164 column): whole or in part, with its spaces and its 0, or its last four digits.
 */
const searchClauses = (
  search: string,
  columns: readonly string[],
  phone?: string
): Clause[] =>
  wordRuns(search).map((words): Clause => {
    // Folded words hold only letters and digits: none reads as a LIKE pattern.
    const inColumns = columns
      .map((column) => `(' ' || ${column}) LIKE ?`)
      .join(" OR ");
    const typed = words.join("");
    const pattern =
      phone === undefined || !/^\d+$/.test(typed) ? null : phonePattern(typed);
    return {
      sql: [
        `(${words.map(() => `(${inColumns})`).join(" AND ")})`,
        ...(pattern === null ? [] : [`${String(phone)} LIKE ?`]),
      ].join(" OR "),
      params: [
        ...words.flatMap((word) => columns.map(() => `% ${word}%`)),
        ...(pattern === null ? [] : [pattern]),
      ],
    };
  });

/** What `readPage` takes. */
type PageQuery = {
  readonly select: string;
  readonly from: string;
  /** The row's id. */
  readonly key: string;
  readonly where: readonly (Clause | null)[];
  readonly orderBy: string;
  /** The order whose index holds what the search reads: the count is read from it alone. */
  readonly countBy?: string;
  readonly offset: number;
  readonly limit: number;
};

/**
 * A page of rows (each with its `key` as `id`) and the count over every page. The page's ids are
 * read first, so a column that adds up a ledger is read for the page's rows only.
 */
const readPage = <R extends { id: string }>(
  db: SqlConnection,
  { select, from, key, where, orderBy, countBy, offset, limit }: PageQuery
): { rows: R[]; total: number } => {
  const clauses = where.filter((clause) => clause !== null);
  const condition = clauses.map(({ sql }) => `(${sql})`).join(" AND ");
  const params = clauses.flatMap((clause) => clause.params);
  // SQLite leaves an unused LEFT JOIN out of a plain query but never out of a COUNT, and LIMIT -1
  // (every row) keeps it from folding the two back into one: without it the count reads each table.
  const { total } = db
    .prepare(
      `SELECT COUNT(*) AS total FROM (SELECT 1 FROM ${from} WHERE ${condition}${
        countBy === undefined ? "" : ` ORDER BY ${countBy}`
      } LIMIT -1)`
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

/** The most records an import's match key answers. */
const MAX_FOUND = 50;

/** What a card and a person of a card are found by, over their own indexes (`row`: the alias). */
type FindBy = (row: string) => (value: string) => Clause;
const nameIs: FindBy = (row) => (value) => ({
  sql: `${row}.name_key = ?`,
  params: [uniqueKey(value)],
});
const phoneIs: FindBy = (row) => (value) => ({
  sql: `${row}.phone_e164 = ? AND ${row}.phone_e164 <> ''`,
  params: [value.trim()],
});
/** A record's phone: in E.164, or as it was typed when it is no Turkish number. */
const phoneSql = (row: string): string =>
  `COALESCE(NULLIF(${row}.phone_e164, ''), NULLIF(${row}.phone, ''))`;
/** An e-mail as it is written, or as its unique key: "INFO@X" and "İnfo@x" are "info@x". */
const emailIs: FindBy = (row) => (value) => ({
  sql: `lower(${row}.email) IN (?, ?) AND ${row}.email <> ''`,
  params: [uniqueKey(value).toLowerCase(), value.trim().toLowerCase()],
});

export type { Clause };
export {
  booleanClause,
  emailIs,
  inClause,
  MAX_FOUND,
  nameIs,
  phoneIs,
  phoneSql,
  rangeClause,
  readPage,
  searchClauses,
};
