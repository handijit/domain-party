import { mergeTexts } from "@handijitcom/app-kit";
import {
  DATA_TEXTS,
  DataError,
  isCalendarDate,
  uniqueKey,
} from "@handijitcom/data";
import type { DataContext, SqlValue } from "@handijitcom/data/sqlite";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import type {
  FilterValue,
  RecordService,
  RecordServiceQuery,
  RecordServiceRow,
  RecordServiceSave,
} from "@handijitcom/engine-kit";
import {
  contactMoneyField,
  dueDaySql,
  fromContactAmount,
  invalidFields,
  isPartyError,
  PARTY_RECORD_TYPES,
  PARTY_TEXTS,
  PartyError,
  partyError,
  toContactAmount,
} from "@handijitcom/domain-party";
import type {
  AccountId,
  AccountKind,
  ContactEntity,
  ContactId,
  ContactInput,
  ContactKind,
  ContactMoneyField,
  DueBasis,
  DueRule,
  PartyTextOverrides,
} from "@handijitcom/domain-party";
import { currencyLabelOf, minorUnitOf } from "@handijitcom/tr-codes";

import {
  booleanClause,
  type Clause,
  inClause,
  rangeClause,
  readPage,
  searchClauses,
} from "./record-list";
import type { PartyStore } from "./store-types";

/** What one of the engine's kinds is on the card and its account. */
type ContactKindSpec = {
  /** Default `customer` on a new card, unchanged on a saved one. */
  readonly kind?: ContactKind;
  /** Written when the kind is chosen; default `company` on a new card. */
  readonly entity?: ContactEntity;
  /** Roles the kind stands for; the card wears no other kind's. */
  readonly roles?: readonly string[];
  /** The account's kind; left out: none. */
  readonly accountKind?: AccountKind;
};

/** The rows an extension writes beside a card, by their ids. */
type ContactRecordKeys = {
  /** The record's own id (`extension.id`, else the account's or the contact's). */
  readonly id: string;
  readonly contactId: ContactId;
  /** The record's account, or null for a card without one. */
  readonly accountId: AccountId | null;
};

/**
 * The engine's own row beside a card (`salon_client`, `trip_customer`), read, written and removed
 * with it. Its SQL sees the card as `c` and the record's account as `a`.
 */
type ContactRecordExtension = {
  /** Columns after the card's own (`s.client_no AS client_no, s.gender AS gender`). */
  readonly select?: string;
  /** Joins (`JOIN salon_client s ON s.contact_id = c.id AND s.deleted_at IS NULL`). */
  readonly from: string;
  /** The row's id, when the record goes by it instead of the card's or the account's (`s.id`). */
  readonly id?: string;
  /** With `id`: the card of a removed record, which the joins no longer read. */
  readonly contactOf?: (id: string) => ContactId | null;
  /** The row's version (`s.version`): added to the card's, so a change of either is one. */
  readonly version?: string;
  /** The row's folded search text (`s.search`), searched beside the card's. */
  readonly search?: string;
  /** Columns as the record's fields hold them (a 0 or 1 as a boolean). */
  readonly read?: (row: RecordServiceRow) => Readonly<Record<string, unknown>>;
  /** Adds (`previous` null) or changes the row; the card and the account are saved. */
  readonly save?: (
    keys: Omit<ContactRecordKeys, "id">,
    save: RecordServiceSave,
    previous: RecordServiceRow | null
  ) => void;
  /** Removes the row, before the card goes. */
  readonly remove?: (keys: ContactRecordKeys) => void;
  /** Brings the row back, after the card came. */
  readonly restore?: (keys: ContactRecordKeys) => void;
  /** The list's further filters by id; null leaves the filter out. */
  readonly filters?: Readonly<
    Record<string, (value: FilterValue) => Clause | null>
  >;
  /**
   * How a field of the row finds its records (`client_no: (value) => ({ sql: "s.client_no = ?",
   * params: [value] })`, over an index): an import asks it for every row of a file.
   */
  readonly finds?: Readonly<Record<string, (value: string) => Clause>>;
  /** The list's further orders: a field and the SQL it is ordered by. */
  readonly sorts?: Readonly<Record<string, string>>;
};

/** What `contactRecordService` takes. */
type ContactRecordServiceOptions = {
  /** The context the store was made over (its connection and transaction). */
  readonly context: DataContext;
  /** The company's day, `YYYY-MM-DD`. */
  readonly today: () => string;
  /**
   * What the record is. `account`: a cari hesap, its id the account's and its amounts in the
   * account's currency. `contact`: a contact, its id the contact's and its amounts over its
   * accounts, one set of fields per currency.
   */
  readonly keyedBy: "account" | "contact";
  /**
   * `main` (default): one record per contact, its oldest account of its own. `all` (with
   * `account`): every account is a record, a family's, a flat's and a unit's too; a new one may be
   * opened for a saved contact (`contact`).
   */
  readonly accounts?: "main" | "all";
  /** The currencies the record keeps; the first is a new account's. Default `["TRY"]`. */
  readonly currencies?: readonly string[];
  /** The engine's kinds; a card none of them fits reads as the first. */
  readonly kinds: Readonly<Record<string, ContactKindSpec>>;
  /** Roles beside the kind, each a yes or no field `role_<value>`. */
  readonly roles?: readonly string[];
  /** Whether a new contact gets its account (`contact` only). Default true. */
  readonly openAccount?: boolean;
  readonly extension?: ContactRecordExtension;
  /** The day a debt is late from. Default `agreed`. */
  readonly dueBy?: DueBasis;
  /** The day's rate of a currency for a new "Önceki borcu" in it, or null without one. */
  readonly rateOf?: (currency: string, date: string) => Rate6 | null;
  readonly texts?: PartyTextOverrides;
};

/** The card's record service, and its way between a record's id and its contact. */
type ContactRecordService = RecordService &
  Required<Pick<RecordService, "find" | "undoInsert" | "restore">> & {
    /** The contact of a live record; `PartyError` `NOT_FOUND` without one. */
    readonly contactOf: (id: string) => ContactId;
    /** The live record of a contact (its first), or null. */
    readonly idOf: (contactId: string) => string | null;
  };

type Raw = Record<string, unknown> & {
  id: string;
  version: number;
  contact_id: ContactId;
  account_id: AccountId | null;
  contact_version: number;
  account_shared: number;
};

/** Text fields of the card: the record's field and the card's. */
const TEXT_FIELDS = {
  code: "code",
  tax_number: "taxNumber",
  tax_office: "taxOffice",
  address: "address",
  district: "district",
  city: "city",
  country: "country",
  postal_code: "postalCode",
  phone: "phone",
  email: "email",
  iban: "iban",
  notes: "notes",
  first_name: "firstName",
  last_name: "lastName",
  tax_profile: "taxProfile",
  language: "language",
  person_no: "personNo",
  card_no: "cardNo",
  qr_code: "qrCode",
  preferred_channel: "preferredChannel",
  source: "source",
} as const satisfies Record<string, keyof ContactInput>;

/** The record's field for a field the store names in a refusal, where the names differ in more than case. */
const FIELD_OF: Readonly<Record<string, string>> = {
  eInvoiceStatus: "e_invoice",
  parentId: "parent_account",
  groupId: "contact_group",
  tagIds: "tags",
};

/** What a person's one name is told by, on a record that asks for the name alone. */
const NAME_PARTS: ReadonlySet<string> = new Set(["firstName", "lastName"]);

const DUE_RULES: ReadonlySet<unknown> = new Set([
  "days",
  "month-end-plus",
  "day-of-month",
]);

/** The most records one value of a field finds. */
const MAX_FOUND = 50;

const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const amountOf = (value: unknown): number =>
  typeof value === "number" ? value : 0;

/** The accounts that are nobody's own: a family's, a household's and a unit's. */
const SHARED = "COALESCE(pa.kind, '') IN ('family', 'household', 'unit')";

/** What a kind writes on a new card and its account, the defaults filled in. */
const writtenBy = (spec: ContactKindSpec) => ({
  kind: spec.kind ?? "customer",
  entity: spec.entity ?? "company",
  roles: [...new Set(spec.roles ?? [])].sort(),
  accountKind: spec.accountKind ?? "",
});

/**
 * The engine's kind of a card, in SQL. The kind's roles say it first; then all of what the kind
 * writes, so that two kinds may share a trait; then, on a card changed since, what only one kind
 * has.
 */
const kindSql = (kinds: ContactRecordServiceOptions["kinds"]): string => {
  const entries = Object.entries(kinds);
  const when = (conditions: readonly string[], name: string): string =>
    `WHEN ${conditions.join(" AND ")} THEN ${quote(name)}`;
  const cardOf = (spec: ContactKindSpec): string[] => {
    const { kind, entity } = writtenBy(spec);
    return [`c.kind = ${quote(kind)}`, `c.entity = ${quote(entity)}`];
  };
  const allOf = (spec: ContactKindSpec): string[] => [
    ...cardOf(spec),
    `COALESCE(a.kind, '') = ${quote(writtenBy(spec).accountKind)}`,
  ];
  const wears = (spec: ContactKindSpec): string[] =>
    writtenBy(spec).roles.map(
      (role) =>
        `EXISTS (SELECT 1 FROM json_each(c.roles) r WHERE r.value = ${quote(role)})`
    );
  // The kind of more roles first: it wears the other's too.
  const byRole = entries
    .filter(([, spec]) => wears(spec).length > 0)
    .sort(([, one], [, other]) => wears(other).length - wears(one).length);
  const others = entries.filter(([, spec]) => wears(spec).length === 0);
  const byTrait = (
    [
      ["kind", "c.kind"],
      ["accountKind", "a.kind"],
      ["entity", "c.entity"],
    ] as const
  ).flatMap(([trait, column]) =>
    entries
      .filter(
        ([, spec]) =>
          spec[trait] !== undefined &&
          entries.filter(([, other]) => other[trait] === spec[trait]).length ===
            1
      )
      .map(
        ([name, spec]) =>
          `WHEN ${column} = ${quote(spec[trait] as string)} THEN ${quote(name)}`
      )
  );
  const fallback = quote(entries[0]?.[0] as string);
  return entries.length === 1
    ? fallback
    : `CASE ${[
        ...byRole.map(([name, spec]) =>
          when([...wears(spec), ...allOf(spec)], name)
        ),
        ...byRole.map(([name, spec]) => when(wears(spec), name)),
        ...others.map(([name, spec]) => when(allOf(spec), name)),
        ...byTrait,
        // A card without its account.
        ...others.map(([name, spec]) => when(cardOf(spec), name)),
      ].join(" ")} ELSE ${fallback} END`;
};

const checkOptions = ({
  keyedBy,
  accounts = "main",
  currencies = [BASE_CURRENCY],
  kinds,
  extension,
}: ContactRecordServiceOptions): void => {
  const fail = (problem: string): never => {
    throw new TypeError(`contactRecordService: ${problem}`);
  };
  if (keyedBy !== "account" && keyedBy !== "contact")
    fail(
      `keyedBy must be "account" or "contact", received ${JSON.stringify(keyedBy)}`
    );
  if (accounts === "all" && keyedBy !== "account")
    fail('accounts: "all" lists accounts; pass keyedBy: "account"');
  if (currencies.length === 0) fail("pass at least one currency");
  if (
    keyedBy === "account" &&
    new Set(currencies.map((code) => minorUnitOf(code) === 2)).size > 1
  )
    fail(
      'one amount field cannot hold currencies of different decimals; pass keyedBy: "contact"'
    );
  if (Object.keys(kinds).length === 0) fail("pass at least one kind");
  const written = new Map<string, string>();
  for (const [name, spec] of Object.entries(kinds)) {
    const key = JSON.stringify(writtenBy(spec));
    const same = written.get(key);
    if (same !== undefined)
      fail(
        `the kinds "${same}" and "${name}" write the same card and could not be told apart; give one a role`
      );
    written.set(key, name);
  }
  if (extension?.id !== undefined && extension.contactOf === undefined)
    fail("an extension with an id needs contactOf, for its restore");
  if (extension?.id !== undefined && accounts === "all")
    fail('accounts: "all" goes by the account\'s id; leave extension.id out');
};

/**
 * The customer's card as engine-kit's `serviceRecordOps` takes it (`RecordService`): a contact with
 * its account over this store, and the engine's own row beside it (`extension`). The fields are
 * `contactFields`'; the engine gives the definition, the channel and the permissions. A record is
 * a contact or an account (`keyedBy`); that a contact has one account is assumed nowhere.
 *
 * "Önceki borcu" (`opening_balance`) and "Önceki borcumuz" (`opening_payable`) are the two sides of
 * the account's one devir: posted on the day it is first written and kept on that day when it is
 * corrected. The credit limit and the due rule are written to the card (its next accounts) and to
 * the record's account. Refusals name the record's fields. Each write runs in one transaction,
 * nested in the caller's.
 */
const contactRecordService = (
  party: PartyStore,
  options: ContactRecordServiceOptions
): ContactRecordService => {
  checkOptions(options);
  const {
    context,
    keyedBy,
    accounts = "main",
    currencies = [BASE_CURRENCY],
    kinds,
    roles = [],
    openAccount = true,
    extension,
    dueBy = "agreed",
    rateOf = () => null,
  } = options;
  const { db } = context;
  const texts = mergeTexts(PARTY_TEXTS, options.texts);
  const first = currencies[0] as string;
  const isAll = accounts === "all";
  const byContact = keyedBy === "contact";
  const today = (): string => {
    const day = options.today();
    if (!isCalendarDate(day))
      throw new TypeError(
        `contactRecordService: today must answer YYYY-MM-DD, received ${JSON.stringify(day)}`
      );
    return day;
  };

  // --------------------------------------------------------------------------------- SQL ---
  const inCurrencies = (codes: readonly string[]): string =>
    `pa.currency IN (${codes.map(quote).join(", ")})`;
  /** A contact's main account: its oldest account of its own, else its oldest. */
  const mainSql = (contact: string, codes: readonly string[]): string =>
    `(SELECT pa.id FROM party_account pa WHERE pa.contact_id = ${contact}
      AND ${inCurrencies(codes)} AND pa.deleted_at IS NULL
      ORDER BY ${SHARED}, pa.created_at, pa.id LIMIT 1)`;
  /** The main account a record stands for: any of its currencies, or the first of a contact's. */
  const mainCurrencies = byContact ? [first] : currencies;
  /** The accounts (`pa`) whose amounts a row holds, of these currencies. */
  const scopeSql = (codes: readonly string[]): string =>
    byContact
      ? `pa.contact_id = c.id AND pa.deleted_at IS NULL AND ${inCurrencies(codes)}`
      : "pa.id = a.id";
  const balanceSql = (codes: readonly string[]): string =>
    `COALESCE((SELECT SUM(b.debit - b.credit) FROM party_account pa
      JOIN party_balance b ON b.account_id = pa.id WHERE ${scopeSql(codes)}), 0)`;
  const overdueSql = (codes: readonly string[]): string =>
    `COALESCE((SELECT SUM(o.open_amount) FROM party_account pa
      JOIN party_open_item o ON o.account_id = pa.id
      JOIN party_movement m ON m.id = o.movement_id AND m.side = 'debit'
      LEFT JOIN party_item_due d ON d.movement_id = m.id AND d.deleted_at IS NULL
      WHERE ${scopeSql(codes)} AND ${dueDaySql(dueBy)} < ${quote(today())}), 0)`;
  const openingSql = (side: "debit" | "credit", code: string): string =>
    `COALESCE((SELECT m.amount FROM party_movement m
      WHERE m.source_type = '${PARTY_RECORD_TYPES.account}'
        AND m.source_id = ${byContact ? mainSql("c.id", [code]) : "a.id"}
        AND m.kind = 'opening' AND m.side = '${side}'
        AND m.reversal_of IS NULL AND m.reversed_by IS NULL), 0)`;
  const LAST_MOVEMENT = `(SELECT MAX(m.date) FROM party_account pa
    JOIN party_movement m ON m.account_id = pa.id
    WHERE ${scopeSql(currencies)} AND m.amount > 0
      AND m.reversal_of IS NULL AND m.reversed_by IS NULL)`;
  /** Whether any of the row's accounts is so. */
  const anyAccount = (condition: string): string =>
    `EXISTS (SELECT 1 FROM party_account pa
      LEFT JOIN party_balance b ON b.account_id = pa.id
      WHERE ${scopeSql(currencies)} AND ${condition})`;
  const IS_DEBTOR = anyAccount("b.debit > b.credit");
  const IS_OVER_LIMIT = anyAccount(
    "pa.credit_limit IS NOT NULL AND COALESCE(b.debit - b.credit, 0) > pa.credit_limit"
  );
  const isOverdueSql = (): string => `${overdueSql(currencies)} > 0`;
  const KIND = kindSql(kinds);
  const PARENT = byContact ? "c.parent_id" : mainSql("c.parent_id", currencies);
  const IS_SHARED = "COALESCE(a.kind, '') IN ('family', 'household', 'unit')";
  // A family's or a unit's account goes by its own name.
  const NAME = isAll
    ? `CASE WHEN ${IS_SHARED} THEN a.name ELSE c.name END`
    : "c.name";
  const KEY = extension?.id ?? (byContact ? "c.id" : "a.id");
  const VERSION = [
    "c.version",
    ...(isAll ? ["a.version"] : []),
    ...(extension?.version === undefined ? [] : [extension.version]),
  ].join(" + ");
  /** The codes that have an amount field of their own; one account's amounts are in its currency. */
  const moneyCodes = byContact ? currencies : [first];
  const field = (name: ContactMoneyField, code: string): string =>
    contactMoneyField(name, code, first);

  const FROM = `${
    isAll
      ? `party_account a JOIN party_contact c ON c.id = a.contact_id`
      : `party_contact c ${byContact ? "LEFT " : ""}JOIN party_account a
           ON a.id = ${mainSql("c.id", mainCurrencies)}`
  } ${extension?.from ?? ""}`;
  const LIVE: Clause = {
    sql: `c.deleted_at IS NULL${
      isAll
        ? ` AND a.deleted_at IS NULL AND a.currency IN (${currencies.map(quote).join(", ")})`
        : ""
    }`,
    params: [],
  };
  const plain = (column: string, name = column): string =>
    `NULLIF(c.${column}, '') AS ${name}`;
  /** Read again each time: what is late depends on the day. */
  const selectSql = (): string =>
    [
      `${KEY} AS id`,
      `${VERSION} AS version`,
      "c.created_at AS created_at",
      "c.updated_at AS updated_at",
      "NULL AS deleted_at",
      "c.id AS contact_id",
      "a.id AS account_id",
      "c.version AS contact_version",
      `${IS_SHARED} AS account_shared`,
      `${NAME} AS name`,
      `${KIND} AS kind`,
      ...roles.map(
        (role) =>
          `EXISTS (SELECT 1 FROM json_each(c.roles) r WHERE r.value = ${quote(role)}) AS "role_${role}"`
      ),
      "c.code AS code",
      "c.status AS status",
      "c.lifecycle AS lifecycle",
      plain("tax_profile"),
      plain("tax_number"),
      plain("tax_office"),
      plain("address"),
      plain("district"),
      plain("city"),
      "c.country AS country",
      plain("postal_code"),
      "c.einvoice_status = 'einvoice' AS e_invoice",
      plain("phone_e164", "phone"),
      plain("email"),
      plain("iban"),
      plain("notes"),
      plain("first_name"),
      plain("last_name"),
      plain("language"),
      plain("person_no"),
      plain("card_no"),
      plain("qr_code"),
      "c.birth_date AS birth_date",
      plain("preferred_channel"),
      plain("source"),
      `(SELECT json_group_array(id) FROM (SELECT t.id AS id FROM party_contact_tag ct
        JOIN party_tag t ON t.id = ct.tag_id
        WHERE ct.contact_id = c.id AND ct.deleted_at IS NULL AND t.deleted_at IS NULL
        ORDER BY t.name_sort, t.name)) AS tags`,
      "c.group_id AS contact_group",
      `${PARENT} AS parent_account`,
      "COALESCE(a.currency, c.currency) AS currency",
      "CASE WHEN a.id IS NULL THEN c.credit_limit ELSE a.credit_limit END AS credit_limit",
      "CASE WHEN a.id IS NULL THEN c.due_rule ELSE a.due_rule END AS due_rule",
      "CASE WHEN a.id IS NULL THEN c.due_value ELSE a.due_value END AS due_value",
      ...moneyCodes.flatMap((code) => [
        `${balanceSql([code])} AS ${field("balance", code)}`,
        `${overdueSql([code])} AS ${field("overdue", code)}`,
        `${openingSql("debit", code)} AS ${field("opening_balance", code)}`,
        `${openingSql("credit", code)} AS ${field("opening_payable", code)}`,
      ]),
      `${IS_DEBTOR} AS is_debtor`,
      `${isOverdueSql()} AS is_overdue`,
      `${IS_OVER_LIMIT} AS is_over_limit`,
      `${LAST_MOVEMENT} AS last_movement`,
      ...(extension?.select === undefined ? [] : [extension.select]),
    ].join(", ");

  // ------------------------------------------------------------------------------ reading ---
  const toRow = (raw: Raw): RecordServiceRow => {
    const row: Record<string, unknown> & { id: string; version: number } = {
      ...raw,
    };
    // What only the service itself reads.
    delete row["contact_version"];
    delete row["account_shared"];
    for (const name of [
      "e_invoice",
      "is_debtor",
      "is_overdue",
      "is_over_limit",
      ...roles.map((role) => `role_${role}`),
    ])
      row[name] = row[name] === 1;
    row["tags"] = JSON.parse(raw["tags"] as string) as string[];
    row["due_days"] = raw["due_rule"] === "days" ? raw["due_value"] : null;
    if (raw["credit_limit"] !== null)
      row["credit_limit"] = toContactAmount(
        raw["credit_limit"] as number,
        raw["currency"] as string
      );
    for (const code of moneyCodes)
      for (const name of [
        "balance",
        "overdue",
        "opening_balance",
        "opening_payable",
      ] as const)
        row[field(name, code)] = toContactAmount(
          raw[field(name, code)] as number,
          code
        );
    return extension?.read === undefined
      ? row
      : { ...row, ...extension.read(row) };
  };

  /**
   * The record of an id. The joins start from the card, so the card is named too, or every card
   * would be read to find one.
   */
  const readRaw = (id: string): Raw | null => {
    const contactId =
      extension?.id !== undefined
        ? (extension.contactOf as (id: string) => ContactId | null)(id)
        : byContact || isAll
          ? null
          : (party.accounts.get(id as AccountId)?.contactId ?? null);
    return (
      (db
        .prepare(
          `SELECT ${selectSql()} FROM ${FROM} WHERE ${LIVE.sql} AND ${KEY} = ?${contactId === null ? "" : " AND c.id = ?"}`
        )
        .get(id, ...(contactId === null ? [] : [contactId])) as
        Raw | undefined) ?? null
    );
  };

  /** What a field is compared by, over the card's indexes and in the form the card keeps. */
  const FINDS: Readonly<Record<string, (value: string) => Clause>> = {
    ...(isAll
      ? {}
      : {
          name: (value) => ({
            sql: "c.name_key = ?",
            params: [uniqueKey(value)],
          }),
        }),
    code: (value) => ({ sql: "c.code_key = ?", params: [uniqueKey(value)] }),
    person_no: (value) => ({
      sql: "c.person_no_key = ? AND c.person_no_key <> ''",
      params: [uniqueKey(value)],
    }),
    tax_number: (value) => ({
      sql: "c.tax_number = ? AND c.tax_number <> ''",
      params: [value.trim()],
    }),
    phone: (value) => ({
      sql: "c.phone_e164 = ? AND c.phone_e164 <> ''",
      params: [value.trim()],
    }),
    ...extension?.finds,
  };

  const find = (name: string, value: string): string[] | undefined => {
    if (!Object.hasOwn(FINDS, name)) return undefined;
    const { sql, params } = (FINDS[name] as (value: string) => Clause)(value);
    return (
      db
        .prepare(
          `SELECT ${KEY} AS id FROM ${FROM} WHERE ${LIVE.sql} AND (${sql}) ORDER BY ${KEY} LIMIT ${String(MAX_FOUND)}`
        )
        .all(...params) as { id: string }[]
    ).map((row) => row.id);
  };

  const get = (id: string): RecordServiceRow | null => {
    const raw = readRaw(id);
    return raw === null ? null : toRow(raw);
  };

  const requireRaw = (id: string): Raw => {
    const raw = readRaw(id);
    if (raw === null)
      throw partyError(
        texts,
        byContact ? "contactNotFound" : "accountNotFound"
      );
    return raw;
  };

  /** The record as the caller read it: a version that moved since is refused. */
  const requireVersion = (id: string, version: number | null): Raw => {
    const raw = requireRaw(id);
    if (raw.version !== version)
      throw new DataError(
        DATA_TEXTS.store.versionConflict,
        "VERSION_CONFLICT",
        {
          details: { currentVersion: raw.version },
        }
      );
    return raw;
  };

  const FILTERS: Readonly<
    Record<string, (value: FilterValue) => Clause | null>
  > = {
    kind: (value) => inClause(KIND, value),
    status: (value) => inClause("c.status", value),
    lifecycle: (value) => inClause("c.lifecycle", value),
    source: (value) => inClause("c.source", value),
    parent: (value) => inClause(PARENT, value),
    group: (value) => inClause("c.group_id", value),
    role: (value) => {
      const inner = inClause("r.value", value);
      return inner === null
        ? null
        : {
            sql: `EXISTS (SELECT 1 FROM json_each(c.roles) r WHERE ${inner.sql})`,
            params: inner.params,
          };
    },
    // A card that has any of the tags.
    tag: (value) => {
      const inner = inClause("ct.tag_id", value);
      return inner === null
        ? null
        : {
            sql: `EXISTS (SELECT 1 FROM party_contact_tag ct WHERE ct.contact_id = c.id
                AND ct.deleted_at IS NULL AND ${inner.sql})`,
            params: inner.params,
          };
    },
    currency: (value) => {
      const inner = inClause("pa.currency", value);
      return inner === null
        ? null
        : { sql: anyAccount(inner.sql), params: inner.params };
    },
    debtor: (value) => booleanClause(IS_DEBTOR, value),
    overdue: (value) => booleanClause(isOverdueSql(), value),
    "over-limit": (value) => booleanClause(IS_OVER_LIMIT, value),
    "last-movement": (value) => rangeClause(LAST_MOVEMENT, value),
    ...extension?.filters,
  };

  /** What a sorted column is ordered by; another field leaves the list by name. */
  const sortSql = (name: string): string | undefined => {
    const plainSorts: Readonly<Record<string, string>> = {
      code: "c.code_sort",
      city: "CASE WHEN c.city <> '' THEN c.city_sort END",
      phone: "NULLIF(c.phone_e164, '')",
      last_movement: LAST_MOVEMENT,
      ...extension?.sorts,
    };
    if (Object.hasOwn(plainSorts, name)) return plainSorts[name];
    for (const code of moneyCodes) {
      if (name === field("balance", code)) return balanceSql([code]);
      if (name === field("overdue", code)) return overdueSql([code]);
    }
    return undefined;
  };

  const orderOf = ({ sort }: RecordServiceQuery): string => {
    const dir = sort.direction === "desc" ? "DESC" : "ASC";
    const expression = sortSql(sort.field);
    const names = `c.name_sort ${sort.field === "name" ? dir : "ASC"}, ${KEY}`;
    // A card without the value comes last either way.
    return expression === undefined
      ? names
      : `${expression} IS NULL, ${expression} ${dir}, ${names}`;
  };

  const list = (query: RecordServiceQuery) => {
    const filters = Object.entries(query.filters).map(([id, value]) => {
      const clause = FILTERS[id];
      if (clause === undefined)
        throw new TypeError(
          `contactRecordService: no filter "${id}"; give it in extension.filters`
        );
      return clause(value);
    });
    const page = readPage<Raw>(db, {
      select: selectSql(),
      from: FROM,
      key: KEY,
      where: [
        LIVE,
        ...searchClauses(
          query.search,
          [
            "c.search",
            ...(isAll ? ["a.search"] : []),
            ...(extension?.search === undefined ? [] : [extension.search]),
          ],
          "c.phone_e164"
        ),
        ...filters,
      ],
      orderBy: orderOf(query),
      offset: query.offset,
      limit: query.limit,
    });
    return { rows: page.rows.map(toRow), total: page.total };
  };

  // ------------------------------------------------------------------------------ writing ---
  type Values = RecordServiceSave["values"];
  const has = (values: Values, name: string): boolean =>
    Object.hasOwn(values, name);

  /**
   * A write in one transaction, its refusals naming the record's fields.
   */
  const write = <T>(work: () => T, values: Values = {}): T =>
    context.transaction(() => {
      try {
        return work();
      } catch (error) {
        if (!isPartyError(error) || error.fields.length === 0) throw error;
        throw new PartyError(error.message, error.code, {
          fields: error.fields.map((issue) => ({
            ...issue,
            field:
              (NAME_PARTS.has(issue.field) && !has(values, "first_name")
                ? "name"
                : FIELD_OF[issue.field]) ??
              issue.field.replace(
                /[A-Z]/g,
                (letter) => `_${letter.toLowerCase()}`
              ),
          })),
          details: error.details,
        });
      }
    });

  const one = <T>(sql: string, ...params: SqlValue[]): T | undefined =>
    db.prepare(sql).get(...params) as T | undefined;

  const mainAccount = (
    contactId: ContactId,
    codes: readonly string[]
  ): AccountId | null =>
    (
      one<{ id: AccountId | null }>(
        `SELECT ${mainSql("?", codes)} AS id`,
        contactId
      ) as { id: AccountId | null }
    ).id;

  /** The contact a parent reference names: an account's, or the contact itself. */
  const parentOf = (value: unknown): ContactId | null => {
    if (typeof value !== "string" || value === "") return null;
    if (byContact) return value as ContactId;
    const account = party.accounts.get(value as AccountId);
    if (account === null)
      throw invalidFields([
        { field: "parentId", message: texts.errors.parentMissing },
      ]);
    return account.contactId;
  };

  /** The due rule the given fields make with the stored ones; undefined: not given. */
  const dueRuleOf = (
    values: Values,
    previous: RecordServiceRow | null
  ): DueRule | null | undefined => {
    if (has(values, "due_days"))
      return values["due_days"] === null
        ? null
        : { kind: "days", days: values["due_days"] as number };
    if (!has(values, "due_rule") && !has(values, "due_value")) return undefined;
    const value = (name: string): unknown =>
      has(values, name) ? values[name] : (previous?.[name] ?? null);
    const rule = value("due_rule");
    if (!DUE_RULES.has(rule)) return null;
    const count = amountOf(value("due_value"));
    return rule === "day-of-month"
      ? { kind: rule, day: count }
      : { kind: rule as "days" | "month-end-plus", days: count };
  };

  /** The terms the account holds, given by this save. */
  const termsOf = (
    values: Values,
    currency: string,
    previous: RecordServiceRow | null
  ): Pick<ContactInput, "creditLimit" | "dueRule"> => {
    const dueRule = dueRuleOf(values, previous);
    return {
      ...(has(values, "credit_limit")
        ? {
            creditLimit:
              values["credit_limit"] === null
                ? null
                : (amountIn(
                    "credit_limit",
                    values["credit_limit"],
                    currency
                  ) as Kurus),
          }
        : {}),
      ...(dueRule === undefined ? {} : { dueRule }),
    };
  };

  const amountIn = (name: string, value: unknown, currency: string): number => {
    const amount = fromContactAmount(amountOf(value), currency);
    if (amount === null) throw partyFieldError(name, "amountTooFine", currency);
    return amount;
  };

  const partyFieldError = (
    name: string,
    reason: "amountTooFine" | "openingRateMissing",
    currency: string
  ): PartyError => {
    const { message } = partyError(texts, reason, {
      currency: currencyLabelOf(currency),
    });
    return invalidFields([{ field: name, message }]);
  };

  /** The card's roles after a save: the kind's, the flagged ones, and what the record does not know. */
  const rolesOf = (
    values: Values,
    spec: ContactKindSpec | undefined,
    current: readonly string[]
  ): string[] => {
    const ofKinds = new Set(
      Object.values(kinds).flatMap((other) => other.roles ?? [])
    );
    const kept =
      spec === undefined
        ? current
        : [
            ...(spec.roles ?? []),
            ...current.filter((role) => !ofKinds.has(role)),
          ];
    const off = new Set(
      roles.filter((role) => values[`role_${role}`] === false)
    );
    const on = roles.filter((role) => values[`role_${role}`] === true);
    return [...new Set([...kept.filter((role) => !off.has(role)), ...on])];
  };

  /** The card's fields a save gives, as the store takes them. */
  const cardOf = (
    values: Values,
    previous: RecordServiceRow | null,
    currency: string
  ): Omit<ContactInput, "kind" | "name"> => {
    const card: Record<string, unknown> = {};
    for (const [name, target] of Object.entries(TEXT_FIELDS))
      if (has(values, name)) card[target] = text(values[name]);
    // Unmarked is a customer who is not a registered e-Fatura user: an e-Arşiv invoice.
    if (has(values, "e_invoice"))
      card["eInvoiceStatus"] =
        values["e_invoice"] === true ? "einvoice" : "earchive";
    if (has(values, "birth_date")) card["birthDate"] = values["birth_date"];
    if (has(values, "lifecycle")) card["lifecycle"] = values["lifecycle"];
    if (typeof values["status"] === "string") card["status"] = values["status"];
    if (has(values, "tags")) card["tagIds"] = values["tags"] ?? [];
    if (has(values, "contact_group")) card["groupId"] = values["contact_group"];
    if (has(values, "parent_account"))
      card["parentId"] = parentOf(values["parent_account"]);
    return { ...card, ...termsOf(values, currency, previous) };
  };

  /** Writes "Önceki borcu" or "Önceki borcumuz": the one devir of an account. */
  const saveOpening = (
    values: Values,
    contactId: ContactId,
    account: AccountId | null,
    code: string
  ): void => {
    // One account's amounts have the plain names, whatever its currency.
    const named = byContact ? code : first;
    const debitField = field("opening_balance", named);
    const creditField = field("opening_payable", named);
    if (!has(values, debitField) && !has(values, creditField)) return;
    const debit = amountIn(debitField, values[debitField], code);
    const credit = amountIn(creditField, values[creditField], code);
    if (debit > 0 && credit > 0)
      throw invalidFields([
        { field: creditField, message: texts.errors.openingBoth },
      ]);
    const isNone = debit === 0 && credit === 0;
    if (account === null && isNone) return;
    const accountId =
      account ?? party.accounts.save({ contactId, currency: code }).id;
    const posted = party.ledger.findSourceDebt({
      accountId,
      sourceType: PARTY_RECORD_TYPES.account,
      sourceId: accountId,
    });
    // An emptied field takes back its own side only.
    if (
      isNone &&
      posted !== null &&
      !has(values, posted.side === "debit" ? debitField : creditField)
    )
      return;
    const date = posted?.date ?? today();
    const side = credit > 0 ? "credit" : "debit";
    const rate =
      code === BASE_CURRENCY || isNone
        ? null
        : (posted?.rate ?? rateOf(code, date));
    if (code !== BASE_CURRENCY && !isNone && rate === null)
      throw partyFieldError(
        side === "debit" ? debitField : creditField,
        "openingRateMissing",
        code
      );
    party.ledger.setOpeningBalance({
      accountId,
      date,
      amount: (debit + credit) as Kurus,
      side,
      description: texts.fields.openingDescription,
      ...(rate === null
        ? {}
        : { rate, rateDate: posted === null ? date : posted.rateDate }),
    });
  };

  const saveRecord = (
    save: RecordServiceSave,
    previous: RecordServiceRow | null
  ): string => {
    const { values } = save;
    const raw = save.id === null ? null : requireVersion(save.id, save.version);
    const kind = has(values, "kind")
      ? text(values["kind"])
      : raw === null
        ? (Object.keys(kinds)[0] as string)
        : undefined;
    if (kind !== undefined && !Object.hasOwn(kinds, kind))
      throw new TypeError(`contactRecordService: no kind "${kind}"`);
    const spec = kind === undefined ? undefined : kinds[kind];
    const isNewKind = kind !== undefined && kind !== raw?.["kind"];
    const currency =
      text(values["currency"]) || text(raw?.["currency"]) || first;
    /** The saved contact a new account is opened for (`accounts: "all"`). */
    const owner =
      isAll && raw === null && text(values["contact"]) !== ""
        ? party.contacts.get(text(values["contact"]) as ContactId)
        : null;
    if (
      owner === null &&
      raw === null &&
      isAll &&
      text(values["contact"]) !== ""
    )
      throw invalidFields([
        { field: "contact", message: texts.errors.contactNotFound },
      ]);
    const saved = raw === null ? owner : party.contacts.get(raw.contact_id);
    // A family's or a unit's account beside the contact's own: its kind and name are its own.
    const isBeside =
      owner !== null ||
      (raw !== null &&
        isAll &&
        raw.account_shared === 1 &&
        party.accounts.forContact(raw.contact_id).length > 1);
    const card = cardOf(
      owner === null
        ? values
        : // What was left empty for the new account is not emptied on the contact's card.
          Object.fromEntries(
            Object.entries(values).filter(([, value]) => value !== null)
          ),
      previous,
      currency
    );
    const contact = party.contacts.save({
      ...card,
      ...(saved === null
        ? { currency, openAccount: byContact ? openAccount : true }
        : { id: saved.id, version: saved.version }),
      kind: isBeside
        ? (saved as { kind: ContactKind }).kind
        : (spec?.kind ?? saved?.kind ?? "customer"),
      ...(isNewKind &&
      !isBeside &&
      (spec?.entity !== undefined || saved === null)
        ? { entity: spec?.entity ?? "company" }
        : {}),
      ...(has(values, "name") && !isBeside
        ? { name: text(values["name"]) }
        : {}),
      roles: rolesOf(values, isBeside ? undefined : spec, saved?.roles ?? []),
      ...(!byContact && has(values, "currency") && !isBeside
        ? { currency }
        : {}),
    });

    let accountId: AccountId | null =
      owner !== null
        ? null
        : (raw?.account_id ??
          mainAccount(contact.id, byContact ? mainCurrencies : [currency]));
    if (accountId !== null || owner !== null) {
      const account = accountId === null ? null : party.accounts.get(accountId);
      const changes = {
        ...termsOf(values, currency, previous),
        ...(spec === undefined ? {} : { kind: spec.accountKind ?? null }),
        ...(byContact || !has(values, "currency") ? {} : { currency }),
        ...(isAll && has(values, "name") ? { name: text(values["name"]) } : {}),
      };
      accountId = party.accounts.save({
        ...changes,
        contactId: contact.id,
        ...(account === null
          ? { currency }
          : { id: account.id, version: account.version }),
      }).id;
    }
    for (const code of byContact ? currencies : [first])
      saveOpening(
        values,
        contact.id,
        byContact ? mainAccount(contact.id, [code]) : accountId,
        byContact ? code : currency
      );
    extension?.save?.({ contactId: contact.id, accountId }, save, previous);
    const written = one<{ id: string }>(
      `SELECT ${KEY} AS id FROM ${FROM} WHERE ${LIVE.sql} AND c.id = ?${isAll ? " AND a.id = ?" : ""}`,
      contact.id,
      ...(isAll ? [accountId] : [])
    );
    if (written === undefined)
      throw new TypeError(
        "contactRecordService: the saved card is not in the list; extension.save must write the row its joins read"
      );
    return written.id;
  };

  const keysOf = (raw: Raw): ContactRecordKeys => ({
    id: raw.id,
    contactId: raw.contact_id,
    accountId: raw.account_id,
  });

  /** Removes the record: its account when the contact has others, else the card with its account. */
  const removeRecord =
    (isUndo: boolean) =>
    (
      { id, version }: { readonly id: string; readonly version: number },
      previous: RecordServiceRow
    ): RecordServiceRow =>
      write(() => {
        const raw = requireVersion(id, version);
        extension?.remove?.(keysOf(raw));
        const isOneOf =
          isAll && party.accounts.forContact(raw.contact_id).length > 1;
        const owner = isOneOf ? party.accounts : party.contacts;
        const ownId = isOneOf ? (raw.account_id as AccountId) : raw.contact_id;
        const ownVersion = isOneOf
          ? (
              party.accounts.get(raw.account_id as AccountId) as {
                version: number;
              }
            ).version
          : raw.contact_version;
        owner[isUndo ? "undoInsert" : "remove"](ownId as never, ownVersion);
        // The version its restore is asked with: the removed row's own.
        return {
          ...previous,
          version: ownVersion + 1,
          deleted_at: context.now(),
        };
      });

  const restore = ({
    id,
    version,
  }: {
    readonly id: string;
    readonly version: number;
  }): RecordServiceRow =>
    write(() => {
      const account = byContact
        ? undefined
        : one<{ contact_id: ContactId; is_owned: number }>(
            `SELECT a.contact_id, c.deleted_at IS NULL AS is_owned FROM party_account a
             JOIN party_contact c ON c.id = a.contact_id WHERE a.id = ?`,
            id
          );
      const contactId =
        extension?.contactOf !== undefined
          ? extension.contactOf(id)
          : byContact
            ? (id as ContactId)
            : (account?.contact_id ?? null);
      if (contactId === null)
        throw partyError(
          texts,
          byContact ? "contactNotFound" : "accountNotFound"
        );
      if (isAll && account?.is_owned === 1)
        party.accounts.restore(id as AccountId, version);
      else party.contacts.restore(contactId, version);
      extension?.restore?.({
        id,
        contactId,
        accountId:
          account === undefined
            ? mainAccount(contactId, mainCurrencies)
            : (id as AccountId),
      });
      return toRow(requireRaw(id));
    });

  return {
    list,
    get,
    find,
    save: (save, previous) =>
      write(() => saveRecord(save, previous), save.values),
    remove: removeRecord(false),
    undoInsert: removeRecord(true),
    restore,
    contactOf: (id) => requireRaw(id).contact_id,
    idOf: (contactId) =>
      one<{ id: string }>(
        `SELECT ${KEY} AS id FROM ${FROM} WHERE ${LIVE.sql} AND c.id = ?
         ORDER BY ${isAll ? `${IS_SHARED}, a.created_at, a.id` : KEY} LIMIT 1`,
        contactId
      )?.id ?? null,
  };
};

export type {
  ContactKindSpec,
  ContactRecordExtension,
  ContactRecordKeys,
  ContactRecordService,
  ContactRecordServiceOptions,
};
export { contactRecordService };
