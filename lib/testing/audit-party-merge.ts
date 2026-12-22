import { newId } from "@handijitcom/data";
import type { DataContext, SqlValue } from "@handijitcom/data/sqlite";
import type { ContactId } from "@handijitcom/domain-party";
import type { PartyStore } from "@handijitcom/domain-party/sqlite";

import { liveSql, readTables } from "./file-tables";
import type { FileColumn, FileTable } from "./file-tables";

/** The ids of one new card by record type: `{ "party.contact": …, "party.account": … }`. */
type AuditCard = { readonly "party.contact": string } & Readonly<
  Record<string, string>
>;

/** Options of `auditPartyMerge`. */
type AuditPartyMergeOptions = {
  /** The open file, every module's tables made. */
  data: DataContext;
  /** The program's own store, with its `onContactMerge` and `onAccountMerge`. */
  party: Pick<PartyStore, "contacts" | "accounts">;
  /**
   * Opens a card as the program does and answers its records' ids by type; a type names its
   * table (`salon.client` is `salon_client`), and columns naming those records are audited too.
   * Default: a customer and its account.
   */
  newCard?: () => AuditCard;
  /**
   * `table.column` → the record type an untyped column names, where its name does not say it
   * (`{ "shop_order.buyer_id": "party.contact" }`).
   */
  bonds?: Readonly<Record<string, string>>;
  /** `table.column` → why it never names a card (`{ "stock_movement.source_id": "a document" }`). */
  exempt?: Readonly<Record<string, string>>;
};

/** What `auditPartyMerge` found. */
type PartyMergeAudit = {
  /** The columns tried, as `table.column (record type)`. */
  readonly checked: readonly string[];
  /** One sentence per fault, naming its column; empty when a merge moves everything. */
  readonly problems: readonly string[];
};

type Bond = {
  readonly table: FileTable;
  readonly column: FileColumn;
  readonly type: string;
  readonly typeColumn: string | null;
};

/** The merge's own tables, and data's (the journal and the merge map keep the old id). */
const OWN_TABLES = /^(party|data)_/;

/** Roles of a `<role>_type` + `<role>_id` pair that by name are a record of another kind. */
const OTHER_ROLES = new Set(
  "asset attachment booking branch category charge consumption cost_center document document_ref evidence file group item location media message object period place project resource result session task template unit_ref warehouse work_order".split(
    " "
  )
);

/** Untyped columns whose name says a person or an account without saying which record. */
const PERSON_NAME =
  /(^|_)(account|client|contact|customer|guest|holder|member|owner|party|patient|payer|person|student|subject|supplier|tenant|vendor)_id$/;

/** Undoes a trial. */
class Undo extends Error {}

const tableOf = (type: string): string => type.replace(".", "_");

/** A value a column takes: its CHECK's first allowed one, else one its name and type suggest. */
const fillerOf = ({ name, type, definition }: FileColumn): SqlValue => {
  const listed = /\bIN\s*\(\s*(?:'([^']*)'|(\d+))/i.exec(definition);
  if (listed !== null) return listed[1] ?? Number(listed[2]);
  if (type === "INTEGER") return 1;
  if (definition.includes("json_valid"))
    return definition.includes("'array'") ? "[]" : "{}";
  if (/_at$/.test(name)) return "2026-01-01T00:00:00.000Z";
  if (/(^|_)(on|day|date|from|to)$/.test(name)) return "2026-01-01";
  return newId();
};

/** Whether a type column's CHECK lets it hold `type`. */
const allows = (column: FileColumn, type: string): boolean => {
  const quoted = [...column.definition.matchAll(/'([^']*\.[^']*)'/g)];
  return quoted.length === 0 || quoted.some((match) => match[1] === type);
};

/**
 * Proves that a program's merge of two cards moves every column that names one. It reads the
 * file's real schema, so a module or a column added later is audited without a word here: every
 * foreign key to a card's table, every `<role>_type` + `<role>_id` pair and every column named
 * after a contact or an account. For each it opens two cards, writes a row naming the one that
 * goes, runs the program's own `contacts.merge`, looks for the old id, and undoes it all; where a
 * unique index holds the column, once more with the other card having the same row.
 *
 * What it cannot see in a schema, an id inside JSON or inside a key's text, is found in real rows
 * by `findPartyReferences`.
 *
 * ```ts
 * expect(auditPartyMerge({ data, party }).problems).toEqual([]);
 * ```
 */
const auditPartyMerge = ({
  data,
  party,
  bonds: declared = {},
  exempt = {},
  newCard = () => {
    const contact = party.contacts.save({ kind: "customer", name: newId() });
    return {
      "party.contact": contact.id,
      "party.account": party.accounts.ensure(contact.id).id,
    };
  },
}: AuditPartyMergeOptions): PartyMergeAudit => {
  const { db } = data;
  const problems: string[] = [];
  const checked: string[] = [];
  const tables = readTables(db).filter(({ name }) => !OWN_TABLES.test(name));

  /** Runs `work` and takes back everything it wrote. */
  const trial = <T>(work: () => T): T => {
    let answer: { value: T } | undefined;
    try {
      data.transaction(() => {
        answer = { value: work() };
        throw new Undo();
      });
    } catch (error) {
      if (!(error instanceof Undo)) throw error;
    }
    return (answer as { value: T }).value;
  };

  const types = Object.keys(trial(newCard));
  const typeOfTable = new Map(types.map((type) => [tableOf(type), type]));

  const bondsOf = (table: FileTable, column: FileColumn): Bond[] => {
    const name = `${table.name}.${column.name}`;
    if (name in exempt) return [];
    const untyped = (type: string): Bond[] => [
      { table, column, type, typeColumn: null },
    ];
    const said = declared[name];
    if (said !== undefined) return untyped(said);
    if (column.references !== null) {
      const type = typeOfTable.get(column.references);
      return type === undefined ? [] : untyped(type);
    }
    if (!column.name.endsWith("_id")) return [];
    const role = column.name.slice(0, -"_id".length);
    const typeColumn = table.columns.find(
      (other) => other.name === `${role}_type`
    );
    if (typeColumn !== undefined)
      return OTHER_ROLES.has(role)
        ? []
        : types
            .filter((type) => allows(typeColumn, type))
            .map((type) => ({
              table,
              column,
              type,
              typeColumn: typeColumn.name,
            }));
    const word = PERSON_NAME.exec(column.name)?.[2];
    if (word === "contact" || word === "account")
      return untyped(`party.${word}`);
    if (word !== undefined)
      problems.push(
        `${name}: say in \`bonds\` which record it names, or in \`exempt\` why it is no card.`
      );
    return [];
  };

  /** Adds a row naming `id`; false when the card already came with the only one it may have. */
  const seed = (
    bond: Bond,
    id: string,
    values: ReadonlyMap<string, SqlValue>
  ): boolean => {
    const row = new Map(values).set(bond.column.name, id);
    // A row numbered by SQLite takes its next number.
    const key = bond.table.columns.find((column) => column.name === "id");
    if (key?.type === "INTEGER") row.delete("id");
    else row.set("id", newId());
    if (bond.typeColumn !== null) row.set(bond.typeColumn, bond.type);
    const names = bond.table.columns
      .map((column) => column.name)
      .filter((name) => row.has(name));
    try {
      db.prepare(
        `INSERT INTO ${bond.table.name} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`
      ).run(...names.map((name) => row.get(name) as SqlValue));
      return true;
    } catch (error) {
      if (/UNIQUE/.test(String(error))) return false;
      throw error;
    }
  };

  const valuesFor = (
    table: FileTable,
    names: (column: FileColumn) => boolean
  ): [string, SqlValue][] =>
    table.columns
      .filter((column) => column.isRequired && names(column))
      .map((column) => [column.name, fillerOf(column)]);

  /** One merge with a row (or a row on each card) naming the card; the fault, or null. */
  const tryMerge = (bond: Bond, hasTwin: boolean): string | null => {
    const { table, column, type } = bond;
    const name = `${table.name}.${column.name} (${type})`;
    return trial(() => {
      const keep = newCard();
      const gone = newCard();
      const from = gone[type] as string;
      const to = keep[type] as string;
      // The filler rows stand alone: no parent rows, and CHECKs across columns do not matter.
      db.exec(
        "PRAGMA defer_foreign_keys = ON; PRAGMA ignore_check_constraints = ON"
      );
      try {
        const values = new Map(valuesFor(table, () => true));
        seed(bond, from, values);
        if (hasTwin) {
          // The same row on the other card, but for what must differ on any two rows.
          const apart = new Set(
            table.uniqueIndexes
              .filter((index) => !index.includes(column.name))
              .flat()
          );
          seed(
            bond,
            to,
            new Map([
              ...values,
              ...valuesFor(table, (item) => apart.has(item.name)),
            ])
          );
        }
        const card = party.contacts.get(gone["party.contact"] as ContactId);
        try {
          party.contacts.merge({
            keepId: keep["party.contact"] as ContactId,
            mergeId: gone["party.contact"] as ContactId,
            mergeVersion: (card as { version: number }).version,
          });
        } catch (error) {
          return `${name}: the merge stops${hasTwin ? " when both cards have such a row" : ""}: ${String(error)}`;
        }
        // An account the program keeps apart is still there, and so is what names it.
        const isGone =
          db
            .prepare(
              `SELECT 1 AS found FROM ${tableOf(type)} WHERE id = ? AND deleted_at IS NULL`
            )
            .get(from) === undefined;
        const holds = (id: string): boolean =>
          db
            .prepare(
              `SELECT 1 AS found FROM ${table.name} WHERE ${column.name} = ?${liveSql(table)} LIMIT 1`
            )
            .get(id) !== undefined;
        if (!isGone) return null;
        if (holds(from)) return `${name}: still names the card that went.`;
        return holds(to) ? null : `${name}: the row is lost in the merge.`;
      } finally {
        db.exec("PRAGMA ignore_check_constraints = OFF");
      }
    });
  };

  const known = new Set<string>();
  for (const table of tables)
    for (const column of table.columns) {
      known.add(`${table.name}.${column.name}`);
      for (const bond of bondsOf(table, column)) {
        checked.push(`${table.name}.${column.name} (${bond.type})`);
        const isUnique = table.uniqueIndexes.some((index) =>
          index.includes(column.name)
        );
        const fault =
          tryMerge(bond, false) ?? (isUnique ? tryMerge(bond, true) : null);
        if (fault !== null) problems.push(fault);
      }
    }
  for (const name of [...Object.keys(declared), ...Object.keys(exempt)])
    if (!known.has(name))
      problems.push(`${name}: no such column; take it off the list.`);
  return { checked, problems };
};

export { auditPartyMerge };
export type { AuditCard, AuditPartyMergeOptions, PartyMergeAudit };
