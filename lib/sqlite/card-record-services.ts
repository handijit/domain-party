import { mergeTexts } from "@handijitcom/app-kit";
import type { DataContext } from "@handijitcom/data/sqlite";
import type {
  RecordService,
  RecordServiceRow,
  RecordServiceSave,
} from "@handijitcom/engine-kit";
import { sortKeyTr } from "@handijitcom/tr";
import { PARTY_TEXTS, partyError } from "@handijitcom/domain-party";
import type {
  AddressId,
  PartyTextOverrides,
  PersonId,
  PreferredChannel,
  TagId,
  TagTone,
} from "@handijitcom/domain-party";

import type { ContactRecordService } from "./contact-record-service";
import {
  type Clause,
  emailIs,
  inClause,
  MAX_FOUND,
  nameIs,
  phoneIs,
  phoneSql,
  readPage,
  searchClauses,
} from "./record-list";
import type { PartyStore } from "./store-types";

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** A field's value after a save: the one given, else the saved one. */
const valueOf =
  ({ values }: RecordServiceSave, previous: RecordServiceRow | null) =>
  (field: string): unknown =>
    Object.hasOwn(values, field) ? values[field] : previous?.[field];

/** What `contactPersonRecordService` takes. */
type ContactPersonRecordServiceOptions = {
  /** The context the store was made over. */
  readonly context: DataContext;
  /** The card's record service: a person's `account` is its record. */
  readonly contacts: Pick<ContactRecordService, "contactOf" | "idOf" | "get">;
  readonly texts?: PartyTextOverrides;
};

/**
 * A card's people (ilgili kişi) for engine-kit's `serviceRecordOps`: `account` (the card's
 * record), `name`, `title`, `phone`, `email`, `preferred_channel`, `starts_on`, `ends_on`,
 * `location`; filter `account`. A person whose role ended stays: its removal is `WRONG_STATUS`
 * (`personEnded`), so the history keeps the name.
 */
const contactPersonRecordService = (
  party: PartyStore,
  { context, contacts, texts: overrides }: ContactPersonRecordServiceOptions
): RecordService & Required<Pick<RecordService, "find" | "restore">> => {
  const { db } = context;
  const texts = mergeTexts(PARTY_TEXTS, overrides);
  const FROM =
    "party_contact_person p JOIN party_contact c ON c.id = p.contact_id";
  const LIVE = "p.deleted_at IS NULL AND c.deleted_at IS NULL";
  const SELECT = `p.id AS id, p.version AS version, p.created_at AS created_at,
    p.updated_at AS updated_at, NULL AS deleted_at, p.contact_id AS account,
    p.name AS name, NULLIF(p.title, '') AS title, ${phoneSql("p")} AS phone,
    NULLIF(p.email, '') AS email, NULLIF(p.preferred_channel, '') AS preferred_channel,
    p.starts_on AS starts_on, p.ends_on AS ends_on, p.location_id AS location`;
  const toRow = (raw: RecordServiceRow): RecordServiceRow => ({
    ...raw,
    account: contacts.idOf(raw["account"] as string),
  });
  const get = (id: string): RecordServiceRow | null => {
    const raw = db
      .prepare(`SELECT ${SELECT} FROM ${FROM} WHERE ${LIVE} AND p.id = ?`)
      .get(id) as RecordServiceRow | undefined;
    return raw === undefined ? null : toRow(raw);
  };
  /** The people of the filtered cards; a card that is gone has none. */
  const accountClause = (values: unknown): Clause | null => {
    if (!Array.isArray(values) || values.length === 0) return null;
    const ids = (values as string[])
      .filter((id) => contacts.get(id) !== null)
      .map((id) => contacts.contactOf(id));
    return inClause("p.contact_id", ids) ?? { sql: "0", params: [] };
  };
  const FINDS: Readonly<Record<string, (value: string) => Clause>> = {
    name: nameIs("p"),
    phone: phoneIs("p"),
    email: emailIs("p"),
  };
  return {
    find: (field, value) => {
      if (!Object.hasOwn(FINDS, field)) return undefined;
      const { sql, params } = (FINDS[field] as (value: string) => Clause)(
        value
      );
      return (
        db
          .prepare(
            `SELECT p.id FROM ${FROM} WHERE ${LIVE} AND ${sql} ORDER BY p.id LIMIT ${String(MAX_FOUND)}`
          )
          .all(...params) as { id: string }[]
      ).map(({ id }) => id);
    },
    list: ({ search, filters, sort, offset, limit }) => {
      // Names have no sort key of their own in the table: the matching ones are put in Turkish order here.
      const { rows, total } = readPage<RecordServiceRow>(db, {
        select: SELECT,
        from: FROM,
        key: "p.id",
        where: [
          { sql: LIVE, params: [] },
          ...searchClauses(search, ["p.search"], "p.phone_e164"),
          accountClause(filters["account"]),
        ],
        orderBy: "p.id",
        offset: 0,
        limit: -1,
      });
      const isDown = sort.field === "name" && sort.direction === "desc";
      const ordered = rows
        .map((row) => ({ row, key: sortKeyTr(row["name"] as string) }))
        .sort((left, right) =>
          left.key === right.key ? 0 : left.key < right.key === isDown ? 1 : -1
        );
      return {
        rows: ordered
          .slice(offset, offset + limit)
          .map(({ row }) => toRow(row)),
        total,
      };
    },
    get,
    save: (save, previous) => {
      const value = valueOf(save, previous);
      return party.persons.save({
        ...(previous === null
          ? {}
          : { id: previous.id as PersonId, version: save.version as number }),
        contactId: contacts.contactOf(text(value("account"))),
        name: text(value("name")),
        title: text(value("title")),
        phone: text(value("phone")),
        email: text(value("email")),
        preferredChannel: text(value("preferred_channel")) as PreferredChannel,
        startsOn: (value("starts_on") ?? null) as string | null,
        endsOn: (value("ends_on") ?? null) as string | null,
        locationId: (value("location") ?? null) as AddressId | null,
      }).id;
    },
    remove: ({ id, version }, previous) => {
      if (previous["ends_on"] !== null) throw partyError(texts, "personEnded");
      party.persons.remove(id as PersonId, version);
    },
    restore: ({ id, version }) => {
      party.persons.restore(id as PersonId, version);
      return get(id) as RecordServiceRow;
    },
  };
};

/**
 * The tags of cards (etiket) for engine-kit's `serviceRecordOps`: `name` and `tone`. A tag has no
 * restore: a removed one is taken off every card at once.
 */
const tagRecordService = (
  party: PartyStore,
  { context: { db } }: { readonly context: DataContext }
): RecordService => {
  const SELECT = `t.id AS id, t.version AS version, t.created_at AS created_at,
    t.updated_at AS updated_at, NULL AS deleted_at, t.name AS name, t.tone AS tone`;
  return {
    list: ({ search, sort, offset, limit }) =>
      readPage<RecordServiceRow>(db, {
        select: SELECT,
        from: "party_tag t",
        key: "t.id",
        where: [
          { sql: "t.deleted_at IS NULL", params: [] },
          ...searchClauses(search, ["t.name_key"]),
        ],
        orderBy: `t.name_sort ${sort.field === "name" && sort.direction === "desc" ? "DESC" : "ASC"}, t.id`,
        offset,
        limit,
      }),
    get: (id) =>
      (db
        .prepare(
          `SELECT ${SELECT} FROM party_tag t WHERE t.deleted_at IS NULL AND t.id = ?`
        )
        .get(id) as RecordServiceRow | undefined) ?? null,
    save: (save, previous) => {
      const value = valueOf(save, previous);
      const tone = value("tone");
      return party.tags.save({
        ...(previous === null
          ? {}
          : { id: previous.id as TagId, version: save.version as number }),
        name: text(value("name")),
        ...(typeof tone === "string" ? { tone: tone as TagTone } : {}),
      }).id;
    },
    remove: ({ id, version }) => {
      party.tags.remove(id as TagId, version);
    },
  };
};

export type { ContactPersonRecordServiceOptions };
export { contactPersonRecordService, tagRecordService };
