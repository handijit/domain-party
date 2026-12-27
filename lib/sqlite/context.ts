import { mergeTexts, todayIso } from "@handijitcom/app-kit";
import type { Row, TableDefinition } from "@handijitcom/data";
import { createSequences, createStore } from "@handijitcom/data/sqlite";
import type {
  DataContext,
  Sequences,
  SqlStatement,
  SqlValue,
  Store,
  Transaction,
} from "@handijitcom/data/sqlite";
import {
  PARTY_TEXTS,
  isMovementKindName,
  MOVEMENT_KINDS,
} from "@handijitcom/domain-party";
import type {
  PartyTextOverrides,
  PartyTexts,
  AccountId,
  CashBridge,
  ContactId,
  PartyLedgerEvent,
} from "@handijitcom/domain-party";

import { PARTY_TABLES } from "./tables";

/** How the contact code series reads (`C00001`); the node's number prefix comes first. */
type CodeFormat = { prefix?: string; width?: number };

/** Options of `createPartyStore`. */
type PartyStoreOptions = {
  /** The company's time zone, where "today" is taken (overdue days, aging). Default `Europe/Istanbul`. */
  timeZone?: string;
  /** Movement kinds of the host besides `MOVEMENT_KINDS` (`dues`, `progress_payment`). */
  kinds?: readonly string[];
  /** The cash and bank module, for `ledger.collect`, `ledger.pay` and a reversal through it. */
  cash?: CashBridge;
  /** Replaces any of the sentences the store's errors carry (app-kit's `mergeTexts`). */
  texts?: PartyTextOverrides;
  /**
   * Whether the host still refers to a contact (its documents, its sector records): a reason
   * (shown to the user) stops `contacts.remove`; null lets it go on.
   */
  isContactInUse?: (contactId: ContactId) => string | null;
  /** Refuse a second live contact with the same VKN/TCKN. Default true. */
  uniqueTaxNumber?: boolean;
  /** The contact code series. Default `{ prefix: "C", width: 5 }`. */
  codes?: CodeFormat;
  /**
   * Whether the signed-in user holds a permission key (`access`'s check): a note with a
   * permission (a guidance note) is listed only when it answers true. Default: none held.
   */
  hasPermission?: (key: string) => boolean;
  /**
   * Called inside `contacts.merge`'s transaction, before the duplicate goes: the host moves its
   * own references (documents, sector records) from `fromId` to `toId` (data contract §3.2).
   */
  onContactMerge?: (fromId: ContactId, toId: ContactId) => void;
  /**
   * Called inside `contacts.unmerge`'s transaction once every row is back: the host runs its scans
   * again (reminders, tasks), so both cards have their own. What the program had written by itself
   * since the merge (`contacts.derived`) is gone by then; what it writes here counts as such.
   */
  onContactUnmerge?: (contactId: ContactId, keptId: ContactId) => void;
  /**
   * Called inside the transaction of an account merge (`accounts.merge`, and `contacts.merge` for
   * the two cards' own accounts of one currency), once the ledger moved: the host moves every
   * other module's account columns (a work order's payer, a cash movement's party account) from
   * `fromId` to `toId`. Movement ids do not change, so what names a movement stays as it is.
   * Without it accounts are never merged: a merged card keeps both cards' accounts.
   */
  onAccountMerge?: (fromId: AccountId, toId: AccountId) => void;
  /**
   * The host's tables that `onContactMerge`, `onAccountMerge` or `contacts.derived` write: a row
   * `contacts.unmerge` gives its values back has its `search` text folded from them again.
   */
  tables?: readonly TableDefinition[];
  /**
   * Told of each change of the customer account (a source's debt set, removed or changed, a
   * payment day set or cleared, an account settled) inside the write's transaction; the same
   * change is in data's journal as an audit event of the same type.
   */
  onEvent?: (event: PartyLedgerEvent) => void;
};

/** The record stores of the module's synced tables (`@handijitcom/data`'s `createStore`). */
type PartyStores = {
  group: Store;
  tag: Store;
  contact: Store;
  person: Store;
  address: Store;
  link: Store;
  contactTag: Store;
  note: Store;
  account: Store;
  member: Store;
  movement: Store;
  allocation: Store;
  itemDue: Store;
};

/** What every part of the store shares. */
type StoreContext = {
  data: DataContext;
  get: <T>(sql: string, ...params: SqlValue[]) => T | undefined;
  all: <T>(sql: string, ...params: SqlValue[]) => T[];
  run: (sql: string, ...params: SqlValue[]) => number;
  transaction: Transaction;
  /** The file's clock: an ISO 8601 UTC instant. */
  now: () => string;
  /** Today in the company's time zone, `YYYY-MM-DD`. */
  today: () => string;
  /** The day an ISO 8601 instant falls on in the company's time zone. */
  dayOf: (instant: string) => string;
  /** The signed-in user (an `access` user id), or null. */
  actor: () => string | null;
  stores: PartyStores;
  sequences: Sequences;
  codes: Required<CodeFormat>;
  kinds: ReadonlySet<string>;
  cash: CashBridge | undefined;
  texts: PartyTexts;
  isContactInUse: (contactId: ContactId) => string | null;
  uniqueTaxNumber: boolean;
  hasPermission: (key: string) => boolean;
  onContactMerge: (fromId: ContactId, toId: ContactId) => void;
  onContactUnmerge: (contactId: ContactId, keptId: ContactId) => void;
  onAccountMerge: ((fromId: AccountId, toId: AccountId) => void) | undefined;
  tables: readonly TableDefinition[];
  onEvent: (event: PartyLedgerEvent) => void;
};

/** The series key of contact codes in `data_sequence`. */
const CONTACT_SERIES = "party.contact";

const createContext = (
  data: DataContext,
  {
    timeZone = "Europe/Istanbul",
    kinds = [],
    cash,
    texts,
    isContactInUse = () => null,
    uniqueTaxNumber = true,
    codes = {},
    hasPermission = () => false,
    onContactMerge = () => undefined,
    onContactUnmerge = () => undefined,
    onAccountMerge,
    tables = [],
    onEvent = () => undefined,
  }: PartyStoreOptions
): StoreContext => {
  for (const kind of kinds) {
    if (!isMovementKindName(kind)) {
      throw new TypeError(
        `createPartyStore: a movement kind must be lower-case letters, digits and _ (at most 40), received ${JSON.stringify(kind)}`
      );
    }
  }
  // Prepared once per SQL text: the store's statements are a fixed set (the list's filters
  // combine into a few dozen at most), so the cache stays small.
  const statements = new Map<string, SqlStatement>();
  const prepare = (sql: string): SqlStatement => {
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = data.db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };
  const store = (table: (typeof PARTY_TABLES)[keyof typeof PARTY_TABLES]) =>
    createStore<Row>(data, table);
  return {
    data,
    get: <T>(sql: string, ...params: SqlValue[]) =>
      prepare(sql).get(...params) as T | undefined,
    all: <T>(sql: string, ...params: SqlValue[]) =>
      prepare(sql).all(...params) as T[],
    run: (sql, ...params) => Number(prepare(sql).run(...params).changes),
    transaction: data.transaction,
    now: data.now,
    today: () => todayIso(data.now(), timeZone),
    dayOf: (instant) => todayIso(instant, timeZone),
    actor: data.actor,
    stores: {
      group: store(PARTY_TABLES.group),
      tag: store(PARTY_TABLES.tag),
      contact: store(PARTY_TABLES.contact),
      person: store(PARTY_TABLES.person),
      address: store(PARTY_TABLES.address),
      link: store(PARTY_TABLES.link),
      contactTag: store(PARTY_TABLES.contactTag),
      note: store(PARTY_TABLES.note),
      account: store(PARTY_TABLES.account),
      member: store(PARTY_TABLES.member),
      movement: store(PARTY_TABLES.movement),
      allocation: store(PARTY_TABLES.allocation),
      itemDue: store(PARTY_TABLES.itemDue),
    },
    sequences: createSequences(data),
    codes: { prefix: codes.prefix ?? "C", width: codes.width ?? 5 },
    kinds: new Set([...MOVEMENT_KINDS, ...kinds]),
    cash,
    texts: mergeTexts(PARTY_TEXTS, texts),
    isContactInUse,
    uniqueTaxNumber,
    hasPermission,
    onContactMerge,
    onContactUnmerge,
    onAccountMerge,
    tables,
    onEvent,
  };
};

export type { PartyStoreOptions, CodeFormat, StoreContext };
export { CONTACT_SERIES, createContext };
