import {
  COMMON_COLUMNS_SQL,
  createDataContext,
  createStore,
  migrateModule,
  moduleSchemaVersion,
  SEARCH_COLUMN_SQL,
} from "@handijitcom/data/sqlite";
import type {
  ModuleStep,
  SqlConnection,
  Transaction,
} from "@handijitcom/data/sqlite";
import { uniqueKey } from "@handijitcom/data";

import { createAccountNames } from "./account-name";
import { PARTY_TABLES } from "./tables";

const CURRENCY_CHECK = "CHECK (length(currency) BETWEEN 3 AND 8)";

/**
 * The module's tables (declared in `PARTY_TABLES`) as the first step made them (version 1); a
 * later change is a step of its own (`PARTY_SCHEMA_STEPS`), the first is never edited.
 *
 * - Main tables (`party_group`, `party_tag`, `party_contact`, `party_contact_person`,
 *   `party_contact_address`, `party_contact_link`, `party_contact_tag`, `party_note`,
 *   `party_account`, `party_account_member`) carry the common columns: a UUIDv7 `id`,
 *   `version`, ISO 8601 `created_at` and `updated_at`, and `deleted_at` for a soft delete.
 *   Codes and names are unique among live rows through their folded keys (`code_key`,
 *   `name_key`), never `COLLATE NOCASE`; a listed text has its Turkish sort key beside it
 *   (`name_sort`, `code_sort`, `city_sort`: `@handijitcom/tr`'s `sortKeyTr`).
 * - A contact's `parent_id` is its parent account (üst hesap: site management, chain, fleet,
 *   corporate); an address's `parent_id` places it in the contact's location tree
 *   (`party.location`), and a contact person may stand for one location (`location_id`).
 *   Neither tree makes a cycle (checked on write with `@handijitcom/data`'s tree helper). A
 *   contact's tags are parts of its card: `parts_changes` counts their writes, so a change of the
 *   tags alone moves the card's `version`.
 * - `party_account` (`party.account`) is the ledger's subject: it belongs to a contact and
 *   keeps one currency; its due rule, credit limit and risk action are its own, the contact's are
 *   the defaults of its new accounts. Its kind may be a fleet or a corporate account.
 * - The ledgers `party_movement` and `party_allocation` are only ever added to; `reversed_by`
 *   is their bond column. A source (`source_type`, `source_id`) is posted once while it is not
 *   reversed. An exchange difference is a movement of amount 0 with its lira value only.
 * - The derived `party_balance`, `party_open_item` and `party_payment_stat` are rebuilt from
 *   the ledgers on every computer and never synced.
 */
const PARTY_SCHEMA_SQL = `
CREATE TABLE party_group (
  ${COMMON_COLUMNS_SQL},
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  name_sort TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX party_group_name_idx ON party_group (name_key) WHERE deleted_at IS NULL;

CREATE TABLE party_tag (
  ${COMMON_COLUMNS_SQL},
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  name_sort TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'neutral' CHECK (tone IN ('neutral', 'ink', 'danger', 'info'))
);
CREATE UNIQUE INDEX party_tag_name_idx ON party_tag (name_key) WHERE deleted_at IS NULL;

CREATE TABLE party_contact (
  ${COMMON_COLUMNS_SQL},
  kind TEXT NOT NULL CHECK (kind IN ('customer', 'supplier', 'both', 'employee', 'other')),
  entity TEXT NOT NULL DEFAULT 'company' CHECK (entity IN ('company', 'person')),
  code TEXT NOT NULL,
  code_key TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL DEFAULT '',
  name_sort TEXT NOT NULL DEFAULT '',
  code_sort TEXT NOT NULL DEFAULT '',
  city_sort TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  tax_office TEXT NOT NULL DEFAULT '',
  tax_number TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  phone_e164 TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  district TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'TR',
  postal_code TEXT NOT NULL DEFAULT '',
  iban TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'TRY' ${CURRENCY_CHECK},
  due_rule TEXT CHECK (due_rule IN ('days', 'month-end-plus', 'day-of-month')),
  due_value INTEGER,
  credit_limit INTEGER CHECK (credit_limit IS NULL OR credit_limit >= 0),
  risk_action TEXT NOT NULL DEFAULT 'warn' CHECK (risk_action IN ('warn', 'approve', 'block')),
  discount_rate INTEGER NOT NULL DEFAULT 0 CHECK (discount_rate BETWEEN 0 AND 10000),
  einvoice_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (einvoice_status IN ('unknown', 'einvoice', 'earchive')),
  einvoice_alias TEXT NOT NULL DEFAULT '',
  despatch_alias TEXT NOT NULL DEFAULT '',
  einvoice_checked_at TEXT,
  group_id TEXT REFERENCES party_group (id),
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'passive')),
  parent_id TEXT REFERENCES party_contact (id),
  parent_kind TEXT
    CHECK (parent_kind IN ('site-management', 'chain', 'fleet', 'corporate', 'other')),
  tax_profile TEXT NOT NULL DEFAULT ''
    CHECK (tax_profile IN ('', 'company', 'sole_proprietor', 'consumer', 'public')),
  language TEXT NOT NULL DEFAULT '',
  roles TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(roles)),
  lifecycle TEXT CHECK (lifecycle IN ('candidate', 'active', 'frozen', 'passive', 'left')),
  person_no TEXT NOT NULL DEFAULT '',
  person_no_key TEXT NOT NULL DEFAULT '',
  card_no TEXT NOT NULL DEFAULT '',
  qr_code TEXT NOT NULL DEFAULT '',
  birth_date TEXT,
  parts_changes INTEGER NOT NULL DEFAULT 0,
  ${SEARCH_COLUMN_SQL}
);
CREATE UNIQUE INDEX party_contact_code_idx ON party_contact (code_key) WHERE deleted_at IS NULL;
CREATE INDEX party_contact_name_idx ON party_contact (name_key) WHERE deleted_at IS NULL;
CREATE INDEX party_contact_name_sort_idx ON party_contact (name_sort, id) WHERE deleted_at IS NULL;
CREATE INDEX party_contact_code_sort_idx ON party_contact (code_sort, id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX party_contact_person_no_idx ON party_contact (person_no_key)
  WHERE person_no_key <> '' AND deleted_at IS NULL;
CREATE UNIQUE INDEX party_contact_card_idx ON party_contact (card_no)
  WHERE card_no <> '' AND deleted_at IS NULL;
CREATE UNIQUE INDEX party_contact_qr_idx ON party_contact (qr_code)
  WHERE qr_code <> '' AND deleted_at IS NULL;
CREATE INDEX party_contact_tax_idx ON party_contact (tax_number)
  WHERE tax_number <> '' AND deleted_at IS NULL;
CREATE INDEX party_contact_phone_idx ON party_contact (phone_e164)
  WHERE phone_e164 <> '' AND deleted_at IS NULL;
CREATE INDEX party_contact_group_idx ON party_contact (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX party_contact_parent_idx ON party_contact (parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE party_contact_person (
  ${COMMON_COLUMNS_SQL},
  contact_id TEXT NOT NULL REFERENCES party_contact (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  phone_e164 TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  preferred_channel TEXT NOT NULL DEFAULT ''
    CHECK (preferred_channel IN ('', 'phone', 'email', 'sms', 'whatsapp')),
  is_reconciliation INTEGER NOT NULL DEFAULT 0 CHECK (is_reconciliation IN (0, 1)),
  is_invoice INTEGER NOT NULL DEFAULT 0 CHECK (is_invoice IN (0, 1)),
  notes TEXT NOT NULL DEFAULT '',
  starts_on TEXT,
  ends_on TEXT,
  location_id TEXT REFERENCES party_contact_address (id),
  ${SEARCH_COLUMN_SQL}
);
CREATE INDEX party_contact_person_location_idx ON party_contact_person (location_id)
  WHERE location_id IS NOT NULL;
CREATE INDEX party_contact_person_contact_idx ON party_contact_person (contact_id);
CREATE INDEX party_contact_person_phone_idx ON party_contact_person (phone_e164)
  WHERE phone_e164 <> '' AND deleted_at IS NULL;

CREATE TABLE party_contact_address (
  ${COMMON_COLUMNS_SQL},
  contact_id TEXT NOT NULL REFERENCES party_contact (id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES party_contact_address (id),
  label TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL,
  neighborhood TEXT NOT NULL DEFAULT '',
  district TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'TR',
  postal_code TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  coordinates TEXT NOT NULL DEFAULT '',
  access_note TEXT NOT NULL DEFAULT '',
  is_delivery INTEGER NOT NULL DEFAULT 0 CHECK (is_delivery IN (0, 1)),
  is_invoice INTEGER NOT NULL DEFAULT 0 CHECK (is_invoice IN (0, 1)),
  kind TEXT NOT NULL DEFAULT '',
  ${SEARCH_COLUMN_SQL}
);
CREATE INDEX party_contact_address_contact_idx ON party_contact_address (contact_id);
CREATE INDEX party_contact_address_parent_idx ON party_contact_address (parent_id)
  WHERE parent_id IS NOT NULL;

CREATE TABLE party_contact_link (
  ${COMMON_COLUMNS_SQL},
  contact_id TEXT NOT NULL REFERENCES party_contact (id) ON DELETE CASCADE,
  related_id TEXT NOT NULL REFERENCES party_contact (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  notify INTEGER NOT NULL DEFAULT 0 CHECK (notify IN (0, 1)),
  starts_on TEXT,
  ends_on TEXT,
  note TEXT NOT NULL DEFAULT '',
  CHECK (related_id <> contact_id)
);
CREATE UNIQUE INDEX party_contact_link_pair_idx ON party_contact_link (contact_id, related_id, kind)
  WHERE deleted_at IS NULL;
CREATE INDEX party_contact_link_related_idx ON party_contact_link (related_id);

CREATE TABLE party_contact_tag (
  ${COMMON_COLUMNS_SQL},
  contact_id TEXT NOT NULL REFERENCES party_contact (id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES party_tag (id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX party_contact_tag_pair_idx ON party_contact_tag (contact_id, tag_id)
  WHERE deleted_at IS NULL;
CREATE INDEX party_contact_tag_tag_idx ON party_contact_tag (tag_id);

CREATE TABLE party_note (
  ${COMMON_COLUMNS_SQL},
  contact_id TEXT NOT NULL REFERENCES party_contact (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  user_id TEXT,
  text TEXT NOT NULL,
  promise_date TEXT,
  promise_amount INTEGER CHECK (promise_amount IS NULL OR promise_amount > 0),
  currency TEXT NOT NULL DEFAULT 'TRY' ${CURRENCY_CHECK},
  channel TEXT NOT NULL DEFAULT ''
    CHECK (channel IN ('', 'phone', 'visit', 'email', 'sms', 'whatsapp', 'other')),
  outcome TEXT NOT NULL DEFAULT '',
  permission TEXT NOT NULL DEFAULT ''
);
CREATE INDEX party_note_contact_idx ON party_note (contact_id, at);
CREATE INDEX party_note_promise_idx ON party_note (promise_date)
  WHERE promise_date IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE party_account (
  ${COMMON_COLUMNS_SQL},
  contact_id TEXT NOT NULL REFERENCES party_contact (id),
  code TEXT NOT NULL,
  code_key TEXT NOT NULL,
  code_sort TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  due_rule TEXT CHECK (due_rule IN ('days', 'month-end-plus', 'day-of-month')),
  due_value INTEGER,
  credit_limit INTEGER CHECK (credit_limit IS NULL OR credit_limit >= 0),
  risk_action TEXT NOT NULL DEFAULT 'warn' CHECK (risk_action IN ('warn', 'approve', 'block')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'passive')),
  kind TEXT CHECK (kind IN ('person', 'family', 'household', 'company', 'unit', 'corporate', 'fleet', 'insurance')),
  responsible_id TEXT REFERENCES party_contact (id),
  ${SEARCH_COLUMN_SQL}
);
CREATE UNIQUE INDEX party_account_code_idx ON party_account (code_key) WHERE deleted_at IS NULL;
CREATE INDEX party_account_contact_idx ON party_account (contact_id) WHERE deleted_at IS NULL;

CREATE TABLE party_account_member (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  contact_id TEXT NOT NULL REFERENCES party_contact (id),
  role TEXT NOT NULL,
  starts_on TEXT,
  ends_on TEXT,
  CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX party_account_member_account_idx ON party_account_member (account_id)
  WHERE deleted_at IS NULL;
CREATE INDEX party_account_member_contact_idx ON party_account_member (contact_id)
  WHERE deleted_at IS NULL;

CREATE TABLE party_movement (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('debit', 'credit')),
  amount INTEGER NOT NULL CHECK (amount > 0 OR (amount = 0 AND origin = 'fx_difference')
    OR (amount = 0 AND origin = 'reversal')),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  rate INTEGER NOT NULL CHECK (rate > 0),
  rate_date TEXT,
  amount_base INTEGER NOT NULL,
  source_type TEXT,
  source_id TEXT,
  reference TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK (origin IN ('post', 'opening', 'reversal', 'fx_difference')),
  reversal_of TEXT REFERENCES party_movement (id),
  reversed_by TEXT REFERENCES party_movement (id),
  created_by TEXT,
  CHECK ((source_type IS NULL) = (source_id IS NULL))
);
CREATE INDEX party_movement_account_idx ON party_movement (account_id, date, id);
CREATE INDEX party_movement_due_idx ON party_movement (due_date);
CREATE UNIQUE INDEX party_movement_source_idx ON party_movement (source_type, source_id)
  WHERE source_type IS NOT NULL AND reversal_of IS NULL AND reversed_by IS NULL;

CREATE TABLE party_allocation (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  debit_id TEXT NOT NULL REFERENCES party_movement (id),
  credit_id TEXT NOT NULL REFERENCES party_movement (id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  date TEXT NOT NULL,
  debit_base INTEGER NOT NULL,
  credit_base INTEGER NOT NULL,
  reversal_of TEXT REFERENCES party_allocation (id),
  reversed_by TEXT REFERENCES party_allocation (id),
  created_by TEXT
);
CREATE INDEX party_allocation_debit_idx ON party_allocation (debit_id);
CREATE INDEX party_allocation_credit_idx ON party_allocation (credit_id);
CREATE INDEX party_allocation_account_idx ON party_allocation (account_id);

CREATE TABLE party_balance (
  account_id TEXT PRIMARY KEY REFERENCES party_account (id),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  debit INTEGER NOT NULL DEFAULT 0,
  credit INTEGER NOT NULL DEFAULT 0,
  debit_base INTEGER NOT NULL DEFAULT 0,
  credit_base INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE party_open_item (
  movement_id TEXT PRIMARY KEY REFERENCES party_movement (id),
  account_id TEXT NOT NULL REFERENCES party_account (id),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  open_amount INTEGER NOT NULL CHECK (open_amount > 0)
);
CREATE INDEX party_open_item_account_idx ON party_open_item (account_id);

CREATE TABLE party_payment_stat (
  account_id TEXT PRIMARY KEY REFERENCES party_account (id),
  as_of TEXT NOT NULL,
  closed_count INTEGER NOT NULL DEFAULT 0 CHECK (closed_count >= 0),
  average_delay_tenths INTEGER,
  average_term_tenths INTEGER,
  median_delay_tenths INTEGER,
  trend_tenths INTEGER,
  last_closed_on TEXT
);
`;

/**
 * The second step (version 2, 1.2.0): a card's preferred channel (tercih kanalı) and where it
 * came from (kaynak), both empty on the cards already saved.
 */
const PARTY_SCHEMA_STEP_2_SQL = `
ALTER TABLE party_contact ADD COLUMN preferred_channel TEXT NOT NULL DEFAULT ''
  CHECK (preferred_channel IN ('', 'phone', 'email', 'sms', 'whatsapp'));
ALTER TABLE party_contact ADD COLUMN source TEXT NOT NULL DEFAULT '';
`;

/**
 * The third step (version 3, 1.5.0, E19): the customer account (cari, ORTAK §17).
 *
 * - A source is posted once per account (`party_movement_source_idx` takes `account_id`), so a
 *   work order is one debt movement per payer; `party_movement_source_any_idx` finds every
 *   movement a source ever wrote (a debt set again keeps its age).
 * - `party_item_due` (`party.item_due`, main): the payment day (vade) agreed for an open debt,
 *   one live row per movement; set again or cleared, it follows the debt when its amount is set
 *   again.
 */
const PARTY_SCHEMA_STEP_3_SQL = `
DROP INDEX party_movement_source_idx;
CREATE UNIQUE INDEX party_movement_source_idx ON party_movement (source_type, source_id, account_id)
  WHERE source_type IS NOT NULL AND reversal_of IS NULL AND reversed_by IS NULL;
CREATE INDEX party_movement_source_any_idx ON party_movement (source_type, source_id, account_id)
  WHERE source_type IS NOT NULL;

CREATE TABLE party_item_due (
  ${COMMON_COLUMNS_SQL},
  movement_id TEXT NOT NULL REFERENCES party_movement (id),
  account_id TEXT NOT NULL REFERENCES party_account (id),
  due_on TEXT NOT NULL
);
CREATE UNIQUE INDEX party_item_due_movement_idx ON party_item_due (movement_id)
  WHERE deleted_at IS NULL;
CREATE INDEX party_item_due_account_idx ON party_item_due (account_id) WHERE deleted_at IS NULL;
`;

/**
 * The fourth step (version 4, 1.6.0): what a bond lets the related contact do for the contact
 * (a patient's guardian, an animal's owner, a companion): be told about it, give consent, pay,
 * and be the one to reach first. All off on the bonds already saved.
 */
const PARTY_SCHEMA_STEP_4_SQL = `
ALTER TABLE party_contact_link ADD COLUMN can_be_informed INTEGER NOT NULL DEFAULT 0
  CHECK (can_be_informed IN (0, 1));
ALTER TABLE party_contact_link ADD COLUMN can_consent INTEGER NOT NULL DEFAULT 0
  CHECK (can_consent IN (0, 1));
ALTER TABLE party_contact_link ADD COLUMN is_payer INTEGER NOT NULL DEFAULT 0
  CHECK (is_payer IN (0, 1));
ALTER TABLE party_contact_link ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0
  CHECK (is_primary IN (0, 1));
`;

/**
 * The fifth step (version 5, 1.8.0): what is open and what is late is read from two indexes alone.
 * Read from the tables, the first look at a large notebook's overdue accounts after the computer
 * starts took seconds of disk.
 */
const PARTY_SCHEMA_STEP_5_SQL = `
CREATE INDEX party_movement_late_idx ON party_movement (id, side, due_date, kind);
CREATE INDEX party_open_item_open_idx ON party_open_item (account_id, movement_id, open_amount);
DROP INDEX party_open_item_account_idx;
`;

/**
 * The sixth step (version 6, 1.11.0): an open item carries its movement's side, days and kind,
 * which never change once posted, so what is owed and what is late is read from
 * `party_open_item_late_idx` alone; `party_movement_day_idx` answers a period's totals.
 */
const PARTY_SCHEMA_STEP_6_SQL = `
CREATE TABLE party_open_item_next (
  movement_id TEXT PRIMARY KEY REFERENCES party_movement (id),
  account_id TEXT NOT NULL REFERENCES party_account (id),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  open_amount INTEGER NOT NULL CHECK (open_amount > 0),
  side TEXT NOT NULL CHECK (side IN ('debit', 'credit')),
  date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  kind TEXT NOT NULL
);
INSERT INTO party_open_item_next
  SELECT o.movement_id, o.account_id, o.currency, o.open_amount, m.side, m.date, m.due_date, m.kind
  FROM party_open_item o JOIN party_movement m ON m.id = o.movement_id ORDER BY o.rowid;
DROP TABLE party_open_item;
ALTER TABLE party_open_item_next RENAME TO party_open_item;
CREATE INDEX party_open_item_late_idx
  ON party_open_item (account_id, side, due_date, open_amount, date, kind, movement_id);
CREATE INDEX party_movement_day_idx ON party_movement (date, side, kind, amount)
  WHERE deleted_at IS NULL AND reversal_of IS NULL AND reversed_by IS NULL;
`;

/**
 * The seventh step (version 7, 1.20.0): the card being entered again is looked for by its e-mail
 * without reading every card. `part_id` is a movement's own id when it came over by a merge to an
 * account that had one of the same source: each stays the row it was, with its day and amount.
 */
const PARTY_SCHEMA_STEP_7_SQL = `
CREATE INDEX party_contact_email_idx ON party_contact (lower(email))
  WHERE email <> '' AND deleted_at IS NULL;
ALTER TABLE party_movement ADD COLUMN part_id TEXT;
DROP INDEX party_movement_source_idx;
CREATE UNIQUE INDEX party_movement_source_idx
  ON party_movement (source_type, source_id, account_id, COALESCE(part_id, ''))
  WHERE source_type IS NOT NULL AND reversal_of IS NULL AND reversed_by IS NULL;
`;

/**
 * The eighth step (version 8, 1.22.0): a person of a card is found by name and by e-mail over an
 * index. `counts_from` is the day a source's debt counts from when it was set again on a later day
 * (`reversedOn`): on the movement that took its place, and on the reversal of the one that stood
 * until then, which the customer's statement shows as an entry of its own day.
 */
const partySchemaStep8: ModuleStep = (db) => {
  db.exec(`
ALTER TABLE party_movement ADD COLUMN counts_from TEXT;
ALTER TABLE party_contact_person ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
`);
  const write = db.prepare(
    "UPDATE party_contact_person SET name_key = ? WHERE id = ?"
  );
  for (const { id, name } of db
    .prepare("SELECT id, name FROM party_contact_person")
    .all() as { id: string; name: string }[])
    write.run(uniqueKey(name), id);
  db.exec(`
CREATE INDEX party_contact_person_name_idx ON party_contact_person (name_key)
  WHERE deleted_at IS NULL;
CREATE INDEX party_contact_person_email_idx ON party_contact_person (lower(email))
  WHERE email <> '' AND deleted_at IS NULL;
`);
};

/**
 * The ninth step (version 9, 1.23.3): what was taken back is found without reading every movement,
 * and the people's list is searched, counted and put in order from its index alone.
 */
const PARTY_SCHEMA_STEP_9_SQL = `
CREATE INDEX party_movement_reversal_idx ON party_movement (reversal_of, date)
  WHERE reversal_of IS NOT NULL;
CREATE INDEX party_contact_list_idx
  ON party_contact (name_sort, id, search, phone_e164, lifecycle, entity) WHERE deleted_at IS NULL;
DROP INDEX party_contact_name_sort_idx;
`;

/**
 * The tenth step (version 10, 1.24.0): what falls due next is read in its order, a page at a time,
 * and not sorted out of every open item. The columns after the order are what a due list leaves out by.
 */
const PARTY_SCHEMA_STEP_10_SQL = `
CREATE INDEX party_open_item_due_idx
  ON party_open_item (due_date, movement_id, kind, side, account_id);
`;

/** The parts of a live payment day, one by one. */
const DUE_PARTS_INSERT = `INSERT INTO party_due_part (movement_id, due_on, amount, after)
    SELECT NEW.movement_id, value ->> 'dueOn', value ->> 'amount', value ->> 'after'
    FROM json_each(NEW.parts) WHERE NEW.deleted_at IS NULL;`;

/**
 * The eleventh step (version 11, 1.25.0): a debt due in parts. `party_item_due` stays one row per
 * debt, `due_on` the first part's day; `parts` holds `[{ dueOn, amount, after }]` in the order of
 * the days (`after`: the parts due later, together), null when the debt is due on one day.
 * `party_due_part` holds the parts of the live rows one by one, for the queries; its triggers
 * write it whichever way a payment day is written (a merge taken back, a removal, an archive).
 */
const PARTY_SCHEMA_STEP_11_SQL = `
ALTER TABLE party_item_due ADD COLUMN parts TEXT CHECK (parts IS NULL OR json_valid(parts));

CREATE TABLE party_due_part (
  movement_id TEXT NOT NULL REFERENCES party_movement (id),
  due_on TEXT NOT NULL,
  amount INTEGER NOT NULL,
  after INTEGER NOT NULL,
  PRIMARY KEY (movement_id, due_on)
) WITHOUT ROWID;
CREATE TRIGGER party_due_part_insert AFTER INSERT ON party_item_due
WHEN NEW.parts IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  ${DUE_PARTS_INSERT}
END;
CREATE TRIGGER party_due_part_update AFTER UPDATE OF movement_id, parts, deleted_at ON party_item_due
WHEN OLD.parts IS NOT NULL OR NEW.parts IS NOT NULL
BEGIN
  DELETE FROM party_due_part WHERE movement_id = OLD.movement_id AND OLD.deleted_at IS NULL;
  ${DUE_PARTS_INSERT}
END;
CREATE TRIGGER party_due_part_delete AFTER DELETE ON party_item_due
WHEN OLD.parts IS NOT NULL AND OLD.deleted_at IS NULL
BEGIN
  DELETE FROM party_due_part WHERE movement_id = OLD.movement_id;
END;
`;

/**
 * The twelfth step (version 12, 1.25.2): the tables stay as they are. An earlier version renamed a
 * card and left its accounts with the old name; those the journal proves are called as the card is.
 */
const partySchemaStep12: ModuleStep = (db) => {
  // A file with no account called apart (a new one) is not given a node or a clock for it.
  if (
    db
      .prepare(
        `SELECT 1 AS found FROM party_account a JOIN party_contact c ON c.id = a.contact_id
          WHERE a.name <> c.name LIMIT 1`
      )
      .get() === undefined
  )
    return;
  const data = createDataContext(db);
  createAccountNames({
    data,
    all: <T>(sql: string) => db.prepare(sql).all() as T[],
    stores: { account: createStore(data, PARTY_TABLES.account) },
  }).repair();
};

/**
 * Every step, in order: step `n` takes the tables from version `n - 1` to `n`. An engine's
 * migration chain names these (or `PARTY_MODULE`), never one version's SQL alone, so that it
 * keeps up when a version is added.
 */
const PARTY_SCHEMA_STEPS: readonly ModuleStep[] = Object.freeze([
  PARTY_SCHEMA_SQL,
  PARTY_SCHEMA_STEP_2_SQL,
  PARTY_SCHEMA_STEP_3_SQL,
  PARTY_SCHEMA_STEP_4_SQL,
  PARTY_SCHEMA_STEP_5_SQL,
  PARTY_SCHEMA_STEP_6_SQL,
  PARTY_SCHEMA_STEP_7_SQL,
  partySchemaStep8,
  PARTY_SCHEMA_STEP_9_SQL,
  PARTY_SCHEMA_STEP_10_SQL,
  PARTY_SCHEMA_STEP_11_SQL,
  partySchemaStep12,
]);

/** The version this package's store expects. */
const PARTY_SCHEMA_VERSION = PARTY_SCHEMA_STEPS.length;

/** Options of `migratePartySchema`. */
type MigratePartyOptions = {
  /** The host's transaction helper; default savepoints, which nest in the host's transaction. */
  transaction?: Transaction;
};

/**
 * Brings the module's tables to `PARTY_SCHEMA_VERSION` with `@handijitcom/data`'s module migration
 * (`migrateModule`, version in `party_schema`), inside one transaction. Idempotent. Call it from
 * a step of the host's migration chain after `migrateDataTables` (the store writes data's
 * journal and sequences), never on its own at start-up. A database newer than this package
 * throws data's `SchemaTooNewError` instead of being changed.
 */
const migratePartySchema = (
  db: SqlConnection,
  { transaction }: MigratePartyOptions = {}
): { from: number; to: number } =>
  migrateModule(db, {
    name: "party",
    steps: PARTY_SCHEMA_STEPS,
    ...(transaction === undefined ? {} : { transaction }),
  });

/**
 * The module as an engine's migration chain takes it (`@handijitcom/engine-kit`'s
 * `defineEngineModule`): every engine on the contacts declares it from here,
 * so its name, layer, tables and steps never drift between engines. It references no other
 * module's tables (`after` is empty); `party_schema`, the version table, is among the tables.
 */
const PARTY_MODULE = Object.freeze({
  name: "party",
  layer: "domain",
  tables: Object.freeze(Object.values(PARTY_TABLES)),
  steps: PARTY_SCHEMA_STEPS,
  after: Object.freeze([]),
} as const);

/** The version of the module's tables in `db` (0: none). Reads only. */
const partySchemaVersion = (db: SqlConnection): number =>
  moduleSchemaVersion(db, "party");

export type { MigratePartyOptions };
export {
  PARTY_MODULE,
  PARTY_SCHEMA_STEPS,
  PARTY_SCHEMA_SQL,
  PARTY_SCHEMA_VERSION,
  partySchemaVersion,
  migratePartySchema,
};
