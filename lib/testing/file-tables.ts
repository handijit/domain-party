import type { SqlConnection } from "@handijitcom/data/sqlite";

/** A column as the file has it. */
type FileColumn = {
  readonly name: string;
  readonly type: string;
  /** NOT NULL without a default: an insert must give it. */
  readonly isRequired: boolean;
  /** The table its foreign key names. */
  readonly references: string | null;
  /** Its own words in the table's SQL, checks included. */
  readonly definition: string;
};

/** A table as the file has it. */
type FileTable = {
  readonly name: string;
  readonly columns: readonly FileColumn[];
  /** The columns each unique index is over, those inside an expression too. */
  readonly uniqueIndexes: readonly (readonly string[])[];
};

/** The parts of a table's SQL between its commas, each column's or constraint's own words. */
const splitParts = (sql: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = sql.indexOf("(") + 1;
  for (const { 0: found, index } of sql.matchAll(/'[^']*'|[(),]/g)) {
    if (found === "(") depth += 1;
    else if (found === ")") depth -= 1;
    if ((found === "," && depth === 1) || (found === ")" && depth === 0)) {
      parts.push(sql.slice(start, index).trim());
      start = index + 1;
    }
  }
  return parts;
};

/** The file's own tables: no view, no search index or its shadow tables, nothing of SQLite's. */
const readTables = (db: SqlConnection): FileTable[] => {
  const all = <T>(sql: string, ...params: string[]): T[] =>
    db.prepare(sql).all(...params) as T[];
  return all<{ name: string; sql: string }>(
    `SELECT s.name, s.sql FROM sqlite_schema s JOIN pragma_table_list t
       ON t.name = s.name AND t.schema = 'main' AND t.type = 'table'
     WHERE s.type = 'table' AND s.name NOT LIKE 'sqlite~_%' ESCAPE '~' ORDER BY s.name`
  ).map(({ name, sql }) => {
    const parts = splitParts(sql);
    const keys = new Map(
      all<{ from: string; table: string }>(
        'SELECT "from", "table" FROM pragma_foreign_key_list(?)',
        name
      ).map((key) => [key.from, key.table])
    );
    const columns = all<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }>(
      'SELECT name, type, "notnull", dflt_value FROM pragma_table_info(?)',
      name
    ).map((column) => ({
      name: column.name,
      type: column.type,
      isRequired: column.notnull === 1 && column.dflt_value === null,
      references: keys.get(column.name) ?? null,
      definition:
        parts.find((part) => part.split(/\s/)[0] === column.name) ?? "",
    }));
    const uniqueIndexes = all<{ name: string; sql: string | null }>(
      `SELECT i.name, s.sql FROM pragma_index_list(?) i JOIN sqlite_schema s ON s.name = i.name
       WHERE i."unique" = 1`,
      name
    ).map((index) => {
      // A key written in the table itself has no SQL of its own.
      if (index.sql === null)
        return all<{ name: string }>(
          "SELECT name FROM pragma_index_info(?)",
          index.name
        ).map((item) => item.name);
      // The words between the table's name and the WHERE: `ON x (a, ifnull(b, ''))`.
      const [over] = index.sql
        .slice(index.sql.indexOf("("))
        .split(/\bWHERE\b/i) as [string];
      const words = new Set(over.match(/\w+/g));
      return columns
        .map((column) => column.name)
        .filter((item) => words.has(item));
    });
    return { name, columns, uniqueIndexes };
  });
};

/** The condition a removed row fails, for a table that soft-deletes. */
const liveSql = ({ columns }: FileTable): string =>
  columns.some((column) => column.name === "deleted_at")
    ? " AND deleted_at IS NULL"
    : "";

/** Tables that keep a merged record's old id on purpose: the journal, the merge map, tombstones. */
const HISTORY_TABLES = /^data_/;

/**
 * Every `table.column` whose live rows still hold a record's id anywhere in their text: a column,
 * a list in JSON, a key made of it (`<session>|<contact>`). After a merge of real cards it must be
 * empty for the contact and the account that went.
 *
 * ```ts
 * expect(findPartyReferences(db, gone.id)).toEqual([]);
 * ```
 */
const findPartyReferences = (db: SqlConnection, id: string): string[] =>
  readTables(db)
    .filter(({ name }) => !HISTORY_TABLES.test(name))
    .flatMap((table) =>
      table.columns
        .filter(
          (column) =>
            db
              .prepare(
                `SELECT 1 AS found FROM ${table.name} WHERE instr(${column.name}, ?) > 0${liveSql(table)} LIMIT 1`
              )
              .get(id) !== undefined
        )
        .map((column) => `${table.name}.${column.name}`)
    );

export { findPartyReferences, liveSql, readTables };
export type { FileColumn, FileTable };
