# @handijitcom/domain-party

> Formerly `@handijit/domain-party` 0.3.4 (unpublished); see [Migrating](#migrating-from-handijitdomain-party).

[![npm version](https://img.shields.io/npm/v/@handijitcom/domain-party.svg)](https://www.npmjs.com/package/@handijitcom/domain-party)
[![npm downloads](https://img.shields.io/npm/dm/@handijitcom/domain-party.svg)](https://www.npmjs.com/package/@handijitcom/domain-party)
[![license](https://img.shields.io/npm/l/@handijitcom/domain-party.svg)](./LICENSE)

Contacts, accounts and the receivables and payables ledger (cari hesap) for Han Dijit's desktop
programs (the service engine's `party` module and its `billing` ledger), in plain TypeScript on
`@handijitcom/data`'s contract layer: customer and supplier **cards** with VKN/TCKN checks,
e-document labels, an E.164 phone index for **caller lookup** and **duplicate suggestions** and a
**merge**; **parent accounts** (site management, chain, fleet, corporate); a **location
tree** (`party.location`) whose nodes a contact person may stand for; **contact people** over time
with a hand-over; bonds between contacts; groups, tags, notes and payment promises; **accounts**
(`party.account`) in one currency each, with due rule, credit limit, risk action and members; and
a debit/credit **ledger** written through one service face (`LedgerService.post`) with open-item
matching, exchange differences, a cash bridge, derived balances that rebuild, statements, aging,
due lists, credit limits and payment behaviour. The statement is a `@handijitcom/doc-template`
template with its data, printed like every other document of the program. Import and export
mappings and React screens on
`@handijitcom/ui` 3 come with it.

- **On the data contract.** Every table is declared with its class (`defineTable`), keyed by
  UUIDv7, with `version` (the optimistic lock), ISO 8601 times and soft deletes, written through
  data's record store and journal; ledger rows are only added. Amounts are `@handijitcom/decimal`'s
  scaled integers, currencies `@handijitcom/tr-codes` codes. Lists sort by `<field>_sort` columns
  (`@handijitcom/tr`'s `sortKeyTr`) and search data's folded `search` column. A change of a card's
  tags moves the card's `version`. Schema steps are only added (version 4).
- **Peers only**: `@handijitcom/app-kit`, `data` (2.1 or newer), `date`, `decimal`, `tr`,
  `tr-codes`; the types of the statement's template, the card's record and the debtors report come
  from `@handijitcom/doc-template`, `document-theme`, `engine-kit` and `report` (optional peers,
  never imported at runtime); the react
  entry adds React 19, `@handijitcom/ui` 3 and `react-bootstrap-icons` (app-kit's screens).
- **Four entries by environment**: `@handijitcom/domain-party` (pure rules, texts, refusals,
  import fields, export tables), `/sqlite` (tables, migration, the store over the host's data
  context; no Node import of its own), `/react` (list, card, editor, ledger table, statement) and
  `/testing` (an in-memory cash bridge, the merge audit).
- **No network**: a taxpayer lookup or an exchange rate comes from the host and is recorded here.
- **Tested**: 556 tests, 100 % statements, branches, functions and lines, on real in-memory
  SQLite; every screen scanned by axe in both themes; the packed tarball installed and run as ES
  module and CommonJS.

## Table of contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [When to use it](#when-to-use-it)
- [Concepts](#concepts)
- [Customer account (cari)](#customer-account-cari)
- [The card as an engine's record](#the-card-as-an-engines-record)
- [The customer's statement and the account line](#the-customers-statement-and-the-account-line)
- [Merging accounts](#merging-accounts)
- [API reference](#api-reference)
- [Tables](#tables)
- [Errors](#errors)
- [Migrating from @handijit/domain-party](#migrating-from-handijitdomain-party)
- [Bundle size](#bundle-size)
- [Contributing](#contributing)
- [License](#license)

## Requirements

- Node.js 24 or newer (`node:sqlite`), or Electron's utility process.
- The host opens the database, runs `migrateDataTables` and `migratePartySchema` in its migration
  chain, and passes `@handijitcom/data`'s context to the store.

| Entry                               | Needs                                                               |
| ----------------------------------- | ------------------------------------------------------------------- |
| `@handijitcom/domain-party`         | `@handijitcom/app-kit`, `data`, `date`, `decimal`, `tr`, `tr-codes` |
| `@handijitcom/domain-party/sqlite`  | the same, on a `node:sqlite` connection                             |
| `@handijitcom/domain-party/react`   | the same, `react` 19, `@handijitcom/ui` 3, `react-bootstrap-icons`  |
| `@handijitcom/domain-party/testing` | `@handijitcom/data`, `decimal`, `tr-codes`                          |

## Installation

```sh
npm install @handijitcom/domain-party @handijitcom/app-kit @handijitcom/data @handijitcom/date \
  @handijitcom/decimal @handijitcom/tr @handijitcom/tr-codes
```

The screens also need `react`, `react-dom`, `@handijitcom/ui` and `react-bootstrap-icons`; import
`@handijitcom/domain-party/styles.css` after ui's and app-kit's stylesheets.

## Quick start

```ts
import { openDatabase } from "@handijitcom/data/node";
import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { asKurus } from "@handijitcom/decimal";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";

const db = openDatabase({
  path: "firma.db",
  migrations: [
    {
      version: 1,
      name: "party",
      up: (raw) => {
        migrateDataTables(raw);
        migratePartySchema(raw);
      },
    },
  ],
});
const data = createDataContext(db.raw, {
  transaction: db.transaction,
  actor: () => userId,
});
const party = createPartyStore(data, { cash }); // cash: the treasury module's CashBridge

const ada = party.contacts.save({
  kind: "customer",
  name: "Ada Gıda Ltd. Şti.",
  taxNumber: "1000031676",
  taxOffice: "Kadıköy",
  city: "İstanbul",
  dueRule: { kind: "days", days: 30 },
  creditLimit: asKurus(5_000_000),
}); // C00001, with a TRY account
const [account] = party.accounts.forContact(ada.id);

party.ledger.post({
  accountId: account.id,
  date: "2026-11-01",
  kind: "invoice",
  side: "debit",
  amount: asKurus(161_940),
  sourceType: "commercialdocument.document",
  sourceId: invoiceId,
  reference: "FAT2026000000042",
});
party.ledger.balance(account.id, { asOf: "2026-11-12" }); // { balance: 161940, overdueDebit: 0, … }
party.ledger.collect({
  accountId: account.id,
  date: "2026-11-20",
  amount: asKurus(100_000),
  cashAccountId: "kasa-1",
}); // the cash entry, a credit and its matches, in one transaction
```

Caller lookup and duplicates: `party.contacts.findByPhone("0532 123 45 67")` finds cards and
contact people by their E.164 number; `phoneOwner(phone, { name })` says
whose number it is and whether the name typed is theirs (`sameName`; false is to be asked); `suggestDuplicates({ name, taxNumber, phone, email })` names
the likely twins and why; `contacts.merge({ keepId, mergeId, mergeVersion })` moves everything of
the duplicate onto the card that stays (data's `mergeRecords`, `data_merge_map`). `contacts.unmerge({ mergeId })`
takes it back (1.20) until something is written for the card that stayed (a movement written and taken back since is nothing); the host's rows go back too,
read from the journal, so a host journals what it moves (every package's `moveSubject` does). `contacts.lastMerged(id)`
names the last card merged into one, for the page that offers it. A scan that opens reminders or tasks by itself runs
in `contacts.derived(() => scan())`, so it does not stop an `unmerge`; `onContactUnmerge` runs it again after one.

## When to use it

Use it for any Han Dijit program that keeps customers, suppliers or members with a balance: the
service engine's `party` and `billing` modules, the commercial documents and the treasury post to
its ledger. It keeps no stock, prices or documents of its own; those packages name its records
(`party.account`, `party.location`) in their polymorphic references.

## Concepts

- **Card (`party_contact`)**: a company or a person with its tax number (VKN 10 digits, TCKN 11,
  `11111111111` for an unknown citizen), phone (`phone_e164` via `@handijitcom/tr`'s
  `normalizePhone`), e-invoice status and labels, the defaults of its new accounts, roles, a
  lifecycle, person and card numbers, a preferred channel (`preferredChannel`: `phone`, `sms`,
  `whatsapp`, `email` or empty, `PREFERRED_CHANNELS`), a source (`source`, where it came from) and
  tags (`tagIds`, the `party_tag` labels; the list filters by `tagId`). Codes come from data's
  sequence (`C00001`). The preferred channel is a preference only: it records no message
  consent.
- **Removal and restore**: a removal is a soft delete. `contacts.restore`, `addresses.restore`
  and `persons.restore` bring one back (data's rules: a live one is `NOT_DELETED`, a stale
  `version` `VERSION_CONFLICT`); a card comes back with the accounts, memberships and bonds its
  removal took, each while its other side is live, and is refused (`INVALID`) when another live
  card took its code or numbers or its group or parent is gone; a merged duplicate stays merged
  (`WRONG_STATUS`).
- **Parent account**: `parentId` and `parentKind` (`site-management`, `chain`, `fleet`,
  `corporate`, `other`); the tree never makes a cycle. `subAccounts` and `ancestors`
  walk it. Bonds between cards (`party_contact_link`) carry the same kinds as link kinds and the
  personal ones (`guardian`, `custodian`, `spouse`, `relative`, `owner`, `companion`,
  `emergency` …), with a period and what the related card is to the other: notified (`notify`), told about
  it (`canBeInformed`), able to consent for it (`canConsent`), its payer (`isPayer`), the first to
  reach (`isPrimary`).
- **Location (`party_contact_address`, `party.location`)**: a tree of a card's places with a kind
  (`home`, `workplace`, `building`, `flat`, `area`, `branch`, `warehouse`, `other` or a host's
  code), coordinates and an access note. A **contact person** may stand for one location
  (`location_id`); a location with people or children is not removed.
- **Contact person**: a name, title, phone and channel for a period (`startsOn`, `endsOn`);
  `persons.replace` ends one and starts the next on a day.
- **Account (`party_account`, `party.account`)**: one currency; its own due rule, credit limit,
  risk action (`warn`, `approve`, `block`), kind (`person`, `family`, `household`, `company`,
  `unit`, `corporate`, `fleet`, `insurance`) and members answerable for its debt. Without a name of its own it is
  called as its card ("Ada", "Ada USD") and is renamed with it; a family's, a household's and a unit's never are.
  `accounts.alignNames()` calls every own account as its card, for a host that has no way to name one.
- **Ledger**: `party_movement` and `party_allocation` are only added to; a reversal is a new row.
  A source (`sourceType`, `sourceId`) is posted once per account. Matching another currency at another rate
  posts the exchange difference. `party_balance`, `party_open_item` and `party_payment_stat` are
  derived and rebuild (`rebuildBalances`, `rebuildPaymentStats`). An open item carries its
  movement's `side`, `date`, `due_date` and `kind`: a report of open or late debts reads
  `party_open_item o` alone, its day from `dueDaySql(dueBy, "o")`, without joining the movements.
- **A past day**: what was open at the end of a day is `openItemsOnSql(day)`, a table with the same columns; what
  asks about a day reads it in place of `party_open_item`, never the stored rows with a day filter. `balance` and
  `aging` read it; `debtorsReport` says today and reads `party_open_item`. A record cancelled with a day (`reverse(id, { date })`) and its matches stand
  until that day, and the statement shows both rows on their days; without one it never was. A debt written again in
  its place keeps its age with `countsFrom` (`post`). What is dated after the day is not in it.

## Customer account (cari)

ORTAK §17: a customer's **Güncel borç** is the work itself (every work-order line as soon
as it is added, rejected or postponed lines left out) + the opening balance (devir) − the
collections. An invoice of the same work writes no second debt; debt exists without an invoice.

```ts
// Each time the work order's counted lines change (the service engine's billing rule, §5.2 billing):
party.ledger.setSourceDebt({
  accountId, // the payer's account
  sourceType: "workorder.work_order",
  sourceId: workOrder.id,
  amount: asKurus(90_000), // the whole debt now; 0 removes it
  date: "2026-11-02",
  reference: "İE-000123", // the statement's label
});
party.ledger.setOpeningBalance({
  accountId,
  date: "2026-11-01",
  amount: asKurus(50_000),
});
party.ledger.collect({
  accountId,
  date,
  amount,
  cashAccountId,
  allocate: "oldest",
});
party.ledger.setDue({ movementId, dueOn: "2026-11-13" }); // veresiye: the payment day
party.ledger.setDue({
  movementId,
  parts: [
    { dueOn: "2026-12-01", amount: asKurus(25_000) },
    { dueOn: "2027-01-01", amount: asKurus(25_000) },
  ],
}); // taksit: the same debt, due in parts
party.ledger.accountSummary(accountId); // { balance, openItems, oldestOpenDate, dueDate, overdueDays, overdueAmount, … }
```

- **One live debt per source per account** (`setSourceDebt`, `removeSourceDebt`,
  `findSourceDebt`): set again, it is replaced (a reversal and a new movement; ledger rows never
  change) when its amount, date, label or kind changed, and reversed at 0. The same values again
  change nothing, so posting a source twice never counts twice. Two payers (customer and insurer)
  each have their own. Default kind `charge` (`Borç`).
- **Settling what is due first** (`settle`): after every such change, the account's open credits
  close its open debits oldest first (by date, then by when the source first posted, so a debt set
  again keeps its age): those with no payment day or whose day has come, then the ones due later,
  the nearest day first (a debt due in parts stands by its first part still open). What was matched
  before stays matched. A lowered debt's freed payment closes the next oldest debt; what is left
  stays open as an advance and closes the next debt posted. `collect({ allocate: "oldest" })`
  settles the same way; `auto`, manual targets, `allocate` and `reallocate` work as before.
- **Taking a movement back** (`reverse`) is written today, or on the `date` given; the movement's own
  day says it never was. What it had closed is open again and is settled at once with
  what else the account has open, so no host has to remember `settle`. A host that posts the movement
  again and matches it itself passes `{ settle: false }`.
- **A change on a day of its own** (`reversedOn` of `setSourceDebt`, `setSourceDebts` and
  `removeSourceDebt`): a changed amount, or the removal, is written on that day; the days before keep
  what was owed. 10.000 of 25 November set to 14.000 on 3 December is 10.000 at the end of November
  and 4.000 more on the 3rd, on the statement too. The debt keeps its age (`countsFrom`), its due date and its
  payment day. A day before the debt's own is the debt's; without one the debt is as if it had always
  been so, and so is another label.
- **Opening balance** (`setOpeningBalance`): the account's devir (its source is the
  account, `party.account`), debit (önceki borcu) or credit, set again or removed at 0; `Devir` on
  the statement. After a merge the card that came over keeps its own row beside it, on its own day:
  `openingBalance(accountId)` and the SQL `openingBalanceSql("a.id", "debit")` answer their sum (a host's
  list reads these, never a row by its source). Setting the same total changes nothing; another one
  puts one row in their place; `reversedOn` writes the correction on a day of its own, as `setSourceDebt` does.
- **Payment day** (vade, `setDue`, `party_item_due`): on an open debit, not before its date;
  null clears it; `version` locks it (`dueVersion`). It follows the debt when the debt is set
  again. A debt without one is never overdue. `openDebts({ accountId, today })` lists the open
  debts oldest first with `dueOn`, `overdue` and `overdueDays`.
- **A debt due in parts** (taksit; `setDue({ movementId, parts })`, `dueParts` of `setSourceDebt`,
  `setSourceDebts` and `setOpeningBalance`): it stays one debt, and only the parts past their days are late.
  The parts add up to the debt's whole amount, what is paid of it too, or they are refused; those of
  one day are put together. A payment closes the earliest part first, and taking it back opens it
  again: nothing is written on the parts. When the amount changes and no parts are given, the days
  stay and the difference is the last part's. The parts follow the debt as its payment day does, on a
  change with `reversedOn` and through a merge and its taking back; the same parts again write
  nothing; `dueOn` puts one day in their place. `openDebts` answers `parts` (`dueOn`, `amount`,
  `openAmount`, `overdue`, `overdueDays`) and `overdueAmount`, its `dueOn` the first part not paid.
  A host's own query takes the row's day and open amount from `duePartsSql(dueBy)`
  (`{ join, day, open }`, over `party_open_item o` and `party_item_due d`): `dueDaySql` alone reads
  the first part's day for the whole debt.
- **Summary and debtors**: `accountSummary(accountId, { today })` answers `balance`
  (debt-positive), `openItems`, `openAmount`, `oldestOpenDate`, `dueDate` (the earliest payment
  day among the open debts), `overdueDays` and `overdueAmount` (what is open of the debts past
  their day; a debtor's row has it too). `debtors({ today, search, currency, overdueOnly,
sort, direction, offset, limit })` lists the accounts with a balance above zero (`sort`:
  `balance`, `name`, `oldest`, `due`, `overdue`) as `{ rows, total }`.
- **A source several accounts pay** (`setSourceDebts({ sourceType, sourceId, date, reference,
debts })`, `debts` a `Map` of account to amount): each share as `setSourceDebt`; an account that
  owed for the source and is not in the map owes no more. `sourceDebts(source)` lists its live debts.
- **What is owed to the company** (`receivables({ today, currency })`): the count and amount of the
  accounts that owe, and of those past a payment day. `openByGroup(accountId, groupOf)` splits an
  account's open debt by the host's own question.
- **When a debt is late** (`dueBy` of `receivables`, `debtors`, `debtorsReport` and
  `contactRecordService`): `agreed` (default) counts only a payment day set on the debt; `terms`
  falls back to the due day of the account's terms.
- **Statement** (`accountStatement({ accountId, from, to })`): the live movements only (a debt set
  again shows once, at its current amount; a reversed movement and its reversal are left out),
  ordered by date and age, each row `{ id, date, kind, documentType, documentId, documentLabel,
debit, credit, runningBalance }` (the document is the movement's source, or `party.movement`
  and its id); `opening` is the balance before `from`. `buildAccountStatement` and
  `overdueDaysOf` are the pure parts.
- **Events**: `createPartyStore`'s `onEvent` hears, inside the write's transaction,
  `party.debt.created`, `party.debt.changed`, `party.debt.removed`, `party.due.set`,
  `party.due.cleared` and `party.account.settled` (`PartyLedgerEvent`); each is also an audit
  event in data's journal. `PARTY_DERIVED_EVENTS` are those the store writes by itself: a list of what the user did
  leaves them out (data's `journalEventSql`).

## The card as an engine's record

`contactRecordService` is engine-kit's `RecordService` over a card, its account and the engine's own
row beside them; `contactFields` are its fields. The engine gives the record's id, channel, terms
and permissions.

```ts
const CUSTOMER = defineRecord({
  id: "customer",
  // module, channel, terms, permissions …
  fields: {
    ...contactFields({
      kinds: [
        { value: "person", label: "Bireysel" },
        { value: "company", label: "Kurumsal" },
      ],
      terms: "days",
    }),
    client_no: { kind: "integer", label: "Müşteri no", readOnly: true },
  },
  list: {
    columns: [{ field: "name" }, { field: "balance", sortable: true }],
    defaultSort: { field: "name", direction: "asc" },
    filters: contactFilters(["kind", "debtor", "overdue"]),
  },
});

const customers = contactRecordService(party, {
  context: data,
  today,
  keyedBy: "account", // the record's id is the account's; "contact": the card's
  kinds: {
    person: { entity: "person", accountKind: "person" },
    company: { entity: "company", accountKind: "corporate" },
  },
  extension: {
    select: "s.client_no AS client_no",
    from: "JOIN salon_client s ON s.contact_id = c.id AND s.deleted_at IS NULL",
    version: "s.version",
    save: ({ contactId }, { values }, previous) => {
      /* the engine's own row, in the same transaction */
    },
  },
});
serviceRecordOps(CUSTOMER, customers, { track, transaction, batches });
```

- **Not one account per contact.** `keyedBy: "account"` is the contact's own account (its oldest
  that is not a family's, a household's or a unit's); `accounts: "all"` makes every account a record,
  and a new one may be opened for a saved card (`contact`). `keyedBy: "contact"` adds a contact's
  accounts up, one set of amount fields per currency (`balance`, `balance_usd`, `balance_has_g`;
  `contactMoneyField`).
- **Önceki borcu** (`opening_balance`) and **Önceki borcumuz** (`opening_payable`) are the two sides
  of the account's devirs together; the first day is kept when it is corrected,
  and the difference is written on the day of the correction.
- **Columns**: `balance`, `overdue`, `last_movement`, `is_debtor`, `is_overdue`, `is_over_limit`.
  Filters: `kind`, `status`, `lifecycle`, `source`, `parent`, `group`, `role`, `tag`, `currency`,
  `debtor`, `overdue`, `over-limit`, `last-movement` and the extension's. Sorts: `name`, `code`,
  `city`, `phone`, the balance and overdue columns, `last_movement` and the extension's. The
  search also finds a phone by its last four digits, or as it is typed, whole or in part
  (`0532 555 44 33`, `0532 555`).
- **`find(field, value)`** answers an import's match keys (name, code, person and tax number, phone, e-mail) over the card's indexes; the engine's own
  fields come with `extension.finds`.
- **`kinds`** may share traits, as long as no two of them write the very same card.
- **`undoInsert`** (an import's undo) reverses the devir and removes the card; with any other
  movement since, it refuses (`BLOCKED`).
- `contactPersonRecordService` and `tagRecordService` do the same for a card's people and the tags.

## The customer's statement and the account line

```ts
const statement = customerStatement(
  {
    ledger: party.ledger,
    sources: new Map([
      [
        "workorder.work_order",
        (id, row) => ({
          document: "workOrder",
          documentId: id,
          number: row.documentLabel,
          label: `İş emri ${row.documentLabel}`,
          type: "İş emri",
          about: {
            label: "21 ABC 01",
            document: "vehicle",
            documentId: vehicleId,
          },
          description: "Fren balatası değişimi",
        }),
      ],
    ]),
    documents: (accountId, range) => invoicesOf(accountId, range), // rows without an amount
  },
  accountId,
  { from: "2026-11-01" }
);
accountStatementData({ statement, customer, today }); // the template's data
accountStatementFile({ statement, today }); // { fileName, tables } for Excel
accountLine(statement, { document, own: [workOrderId], isOwnPayment }); // the whole account's statement
accountLine({ closing: balance, currency }, { document, paidNow }); // a sale paid in part as it is made
```

Each row says on one line what it is (`type`), its number (`no`), the record it is about (`about`: a plate, a room, a
member), what was done (`description`), its amount and what is left. A source that gives no `type` has them read from its
`label`: "Tahsilat TH-1 · Nakit" is the "Tahsilat" TH-1, "Nakit" (`statementRowDetail`). A row no source names is
described by what was written on its movement.

Asked with `cancelled: true` (`accountStatement`, `customerStatement`), a record cancelled for good is
on it too: its last movement (`isCancelled`) and what took it back (`isReversal`), each a row on its
own day. A source names the cancelling by `row.isReversal`. A movement a changed amount replaced is
never shown.

`accountStatementTemplate({ key, partyLabel, aboutLabel, note })` is the printout (`key` default
`party.account-statement`; `aboutLabel` heads the record's column: "Plaka"). The paper and the Excel file have the same
columns: "Tarih, Tür, No, Plaka, Açıklama, Son ödeme, Tutar, Ödenen, Bakiye"; the record, the description and the payment
day only when a row has one. What was paid is below zero. The customer's phone, `taxNumber` and `address` are printed when
they are known, a balance carried in when there is one, and the company's bank accounts (`{{> payment}}`) for a customer who
owes. What the customer owes in all is printed there alone: an invoice, a slip
or a receipt says its own amount, so `ACCOUNT_LINE_PARTIAL` is empty. The invoices and which payment was a document's own
deposit come from the host: this package imports neither the documents nor the treasury.
`statementTemplate` stays the balance confirmation (mutabakat) with due dates and rates.

`debtorsReport({ id, currencies, dueBy, limits, today })` is Borçlular ve yaşlandırma for
`@handijitcom/report`: how things stand today, no day is asked for, with the rows of `ledger.debtors`.
`today` is the program's own clock (default today in Turkey).

A collection or payment cancelled on a later day is "Tahsilat iptali TH-…" / "Ödeme iptali …" on every statement
(`PARTY_TEXTS.cancelledKinds`); its `accountStatement` row says `isReversal`. A name the program's own source
gives comes first.

## Merging accounts

`contacts.merge` leaves the card with both cards' accounts. With the store's `onAccountMerge(from, to)`
the two cards' own accounts of one currency become one (`accounts.merge` does it for two accounts
of a card): the movements keep their ids and days, each devir and each part of a debt both accounts owed
(`setSourceDebts`) its own row, members and payment days come
over, and the account is settled oldest first; an exchange difference of that is dated today. So a merge and
its taking back pass a closed period and leave its figures alone. The debt set again counts its
parts together and puts one row in their place only when the total changes. A family's, a household's or a unit's account stays
its own. The hook moves every account column the other modules keep, in the same transaction; a module
left out would still name the removed account.
`contacts.unmerge` gives every row the hooks wrote its values back; `tables` names the host's tables among them, so
that the rows' `search` text goes back too.

```ts
createPartyStore(data, {
  cash,
  onAccountMerge: (from, to) => {
    for (const [table, column] of ACCOUNT_COLUMNS)
      moveAccount(table, column, from, to);
  },
});
```

`accounts.restore` brings a removed account back with its members; `contacts.undoInsert` and
`accounts.undoInsert` take back one just added, its devir reversed.

## Removing a customer's or a vehicle's debts

`store.removeLedger({ movementIds, accountIds })` takes debts out of the ledger as if they never were:
nothing is written against them. A payment loses the part matched with them and keeps what it paid of another
debt or of none; a returned item that goes keeps the part that closed a debt that stays, without its source.
`accountIds` go whole, with their members and payment days; the host then removes the accounts' and cards'
own rows in the same transaction, and takes the money out of the tills before
(`@handijitcom/domain-treasury`'s `removePartyMoney`).

## Proving that a merge moves everything

A module the program forgets to call leaves its rows on the card that went. `auditPartyMerge`
(`/testing`) reads the program's own file: every foreign key to a card, every `<role>_type` +
`<role>_id` pair and every column named after a contact or an account. For each it writes a row on the
card that goes, runs the program's own merge, looks for the old id and undoes it all; under a unique
index it tries once more with both cards having the row. A module or a column added later is audited
without a change to the test.

```ts
const { problems } = auditPartyMerge({
  data,
  party,
  exempt: { "stock_movement.source_id": "the document that moved the stock" },
});
expect(problems).toEqual([]);
```

`bonds` says which record an untyped column names where its name does not; a name in `bonds` or
`exempt` that the file no longer has is a problem too. `newCard` opens a card as the program does and
answers its ids by record type (`{ "party.contact": …, "party.account": …, "salon.client": … }`):
columns naming the program's own card are audited with it. An id inside JSON or a key's text does not
show in a schema: after a merge of real cards, `findPartyReferences(db, id)` names every
`table.column` whose live rows still hold it.

## API reference

### Pure entry (`@handijitcom/domain-party`)

Texts: `PARTY_TEXTS` (Turkish, replaceable). Refusals: `PartyError`, `isPartyError`,
`partyError`, `invalidFields`, `PARTY_REFUSAL_CODES`. Rules: `validateContact`,
`validateAccount`, `checkTaxNumber`, `isValidEDocumentAlias`, `computeDueDate`, `isValidDueRule`,
`planAllocation`, `ageItems`, `agingBucketOf`, `agingBucketLabels`, `isValidAgingBuckets`,
`buildStatement`, `weightedAverageDays`, `normalizeCoordinates`, `isCurrentOn`, `lifecycleStatus`,
`parseContactKind`, `parseContactRole`, `isLanguageCode`, `isParentKind`, `isMovementKindName`,
`isCustomerKind`, `isSupplierKind`. Labels: `dueRuleLabel`, `movementKindLabel`, `movementLabel`,
`memberRoleLabel`, `linkKindLabel`, `parentKindLabel`. Sheets: `CONTACT_IMPORT_FIELDS`,
`OPENING_IMPORT_FIELDS`, `cellText`, `cellAmount`, `cellInteger`, `cellDay`, `cellRate`,
`contactsTable`, `statementTable`, `agingTable`. The statement document: `statementTemplate`,
`statementDocumentData`, `STATEMENT_TEMPLATE_KEY`. The customer account: `buildCustomerStatement`,
`statementRowDetail`, `accountLine`, `accountLinePartial`, `ACCOUNT_LINE_PARTIAL`, `accountStatementTemplate`,
`ACCOUNT_STATEMENT_TEMPLATE_KEY`, `accountStatementData`, `accountStatementFile`, `balanceInWords`,
`debtorsReport`, `dueDaySql`, `duePartsSql`, `arrangeDueParts`, `fitDueParts`, `spreadDueParts`,
`storeDueParts`, `openDueParts`, `openItemsOnSql`,
`openingBalanceSql`. The card's record: `contactFields`, `contactFilters`,
`contactMoneyField`, `toContactAmount`, `fromContactAmount`. Lists: `CONTACT_KINDS`,
`PARENT_KINDS`, `LINK_KINDS`, `LOCATION_KINDS`, `ACCOUNT_KINDS`, `MEMBER_ROLES`,
`MOVEMENT_KINDS`, `SETTLING_KINDS`, `UNDUE_KINDS`, `CONTACT_ROLES`, `LIFECYCLES`, `TAX_PROFILES`,
`NOTE_CHANNELS`, `PREFERRED_CHANNELS`, `PARTY_RECORD_TYPES`, `DEFAULT_AGING_BUCKETS`, `CONTACT_FIELD_LIMITS`,
`ACCOUNT_FIELD_LIMITS`, `UNKNOWN_TCKN`.

### Store (`@handijitcom/domain-party/sqlite`)

`createPartyStore(data, options)` returns `contacts`, `persons`, `addresses`, `links`, `tags`,
`groups`, `notes`, `accounts`, `members`, `ledger` and `imports`; `addresses.get(id)` reads one
live location (null when removed or unknown) for a module that names it; `contacts.restore`,
`addresses.restore` and `persons.restore` (`(id, version)`, the removed row's version) bring a
removed one back and answer it. `notes.update(id, version, { text?, promiseDate?,
promiseAmount? })` changes a kept note or its payment promise. Options: `timeZone` (default
`Europe/Istanbul`), `kinds` (the host's movement kinds), `cash` (the `CashBridge`), `texts`,
`isContactInUse` (a reason that stops a removal), `uniqueTaxNumber` (default true), `codes`,
`hasPermission` (notes that need a permission), `onContactMerge` (the host moves its own
references inside the merge's transaction), `onAccountMerge` ([Merging accounts](#merging-accounts)), `tables` (the host's tables these hooks write) and `onEvent` (the customer account's events). Also `migratePartySchema`, `partySchemaVersion`,
`PARTY_SCHEMA_SQL`, `PARTY_SCHEMA_STEPS`, `PARTY_SCHEMA_VERSION`, `PARTY_TABLES`, `PARTY_MODULE`,
`contactRecordService`, `contactPersonRecordService`, `tagRecordService`, `customerStatement`.

The ledger's service face (`LedgerService`) is what other modules call in their own transaction:
`post`, `reverse`, `allocate`, `autoAllocate`, `findBySource`, `get`, `account`, `balance`,
`statement`, `aging`, `dueItems`, `rebuildBalances`. The store adds `postOpening`, `movements`,
`openItems`, `unallocate`, `allocations`, `collect`, `pay`, `contactBalances`, `balanceReport`,
`checkRisk`, `assertRisk`, `paymentStats`, `paymentStatsMany`, `rebuildPaymentStats`,
`previewAllocation`, `reallocate`, `settlements` and the customer account's `setSourceDebt`,
`removeSourceDebt`, `findSourceDebt`, `setOpeningBalance`, `setDue`, `openDebts`, `settle`,
`accountSummary`, `debtors`, `accountStatement`, `setSourceDebts`, `sourceDebts`, `receivables` and
`openByGroup`.

`imports.contacts` and `imports.openings` plug into data's import pipeline (`process`, `undo`,
`fields`; its steps name contacts by their UUIDv7, which data 2.1 takes): a preview runs inside
the pipeline's transaction and is rolled back.

### Screens (`@handijitcom/domain-party/react`)

`ContactList`, `ContactCard`, `ContactForm`, `LedgerTable`, `Amount`, `PartyTextsProvider`,
`usePartyTexts`. Built on `@handijitcom/ui` 3 components and app-kit's `VirtualTable`; the
stylesheet uses ui's design tokens only.

### The statement document

Every document of a program comes from the shared mechanism (ORTAK §15): this package gives
the template and the data, the program renders and prints them.

```ts
import {
  STATEMENT_TEMPLATE_KEY,
  statementDocumentData,
  statementTemplate,
} from "@handijitcom/domain-party";

templates.install([statementTemplate(), ...programTemplates]); // the program's template store
const printed = templates.render(
  STATEMENT_TEMPLATE_KEY,
  statementDocumentData({
    statement,
    contact,
    account,
    company,
    printedOn,
    isReconciliation,
  }),
  { title: `Ekstre ${account.code}`, stylesheet }
);
```

`company` is the program's own (`data_company`), never Han Dijit's; the theme's letterhead and footer print
it. `statementTemplate(texts?)` takes its headings from the texts.

### Testing (`@handijitcom/domain-party/testing`)

`createMemoryCashBridge({ ledger?, failWith? })`: a cash module in memory for a program's tests of
`collect`, `pay` and a reversal through the cash side.

`auditPartyMerge({ data, party, newCard?, bonds?, exempt? })` answers `{ checked, problems }`, and
`findPartyReferences(db, id)` the columns that still hold a merged id
([Proving that a merge moves everything](#proving-that-a-merge-moves-everything)).

## Tables

| Table                                                    | Class   | Holds                                                                                           |
| -------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `party_group`, `party_tag`                               | main    | groups and tags (`name_key` unique, `name_sort`)                                                |
| `party_contact`                                          | main    | cards (`code_key` unique, `name_sort`, `code_sort`, `city_sort`, `phone_e164`, `parts_changes`) |
| `party_contact_person`                                   | main    | contact people for a period, `location_id`                                                      |
| `party_contact_address`                                  | main    | the location tree (`party.location`), `kind`                                                    |
| `party_contact_link`                                     | main    | bonds between cards for a period, what each allows (step 4)                                     |
| `party_contact_tag`                                      | main    | a card's tags                                                                                   |
| `party_note`                                             | main    | notes, talks and payment promises                                                               |
| `party_account`, `party_account_member`                  | main    | accounts (`code_key` unique, `code_sort`) and members                                           |
| `party_movement`, `party_allocation`                     | ledger  | movements and matches (`reversed_by` is the bond column)                                        |
| `party_item_due`                                         | main    | the payment day (vade) of an open debt, one live row per movement (step 3)                      |
| `party_balance`, `party_open_item`, `party_payment_stat` | derived | rebuilt, never synced                                                                           |

## Errors

Every refusal is a `PartyError` (data's `ServiceError`) with a Turkish sentence, an ORTAK §10 code
and `details.reason`:

| Code           | When                                                                                                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID`      | an input to correct (`fields`), a merge with itself, a mismatched allocation                                                                                                                            |
| `NOT_FOUND`    | the record does not exist (any more)                                                                                                                                                                    |
| `CONFLICT`     | a source already posted with other values, a source's credit set as a debt                                                                                                                              |
| `WRONG_STATUS` | a reversed movement, a reversal reversed, an exchange difference alone, a person whose duty ended, a merged card's or account's restore, a payment day on a closed debt                                 |
| `BLOCKED`      | a movement still standing (one taken back does not hold a card or an account), sub-accounts, a location's people or children, a group in use, the host's reason, a credit limit with the `block` action |

A stale `version` is data's `VERSION_CONFLICT`; a restore of a live record is data's `NOT_DELETED`.

## Migrating from @handijit/domain-party

The archive package was never published to a program, so 1.0.0 takes these changes at once:

| 0.3.4                                                              | 1.0.0                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `@handijit/domain-party`                                           | `@handijitcom/domain-party`                                                   |
| `cari_*` tables, module `cari`                                     | `party_*` tables, module `party`; one schema step                             |
| `cari.*` record types, `kasa.movement`                             | `party.*` (and `party.location`), `treasury.movement`                         |
| `CariError`, `isCariError`, `CariErrorCode`                        | `PartyError`, `isPartyError`, `PartyErrorCode`                                |
| `RISK_LIMIT`; `CONFLICT` for every state                           | `BLOCKED`; `CONFLICT`, `WRONG_STATUS`, `BLOCKED` by reason                    |
| `CARI_TEXTS`, `CariTextsProvider`, `useCariTexts`                  | `PARTY_TEXTS`, `PartyTextsProvider`, `usePartyTexts`                          |
| `CariHizmeti`, `CariPostingInput`                                  | `LedgerService`, `PostingInput`                                               |
| `createCariStore`, `migrateCariSchema`, `cariSchemaVersion`        | `createPartyStore`, `migratePartySchema`, `partySchemaVersion`                |
| `CARI_TABLES`, `CARI_MODULE`, `CARI_SCHEMA_*`, `CARI_RECORD_TYPES` | `PARTY_TABLES`, `PARTY_MODULE`, `PARTY_SCHEMA_*`, `PARTY_RECORD_TYPES`        |
| tag tones `success`, `warning`, `highlight`                        | ui 3's `neutral`, `ink`, `danger`, `info`                                     |
| `hd-cari-*` classes                                                | `hd-party-*`                                                                  |
| `StatementDocument`, `statementPrintHtml` (own print style)        | `statementTemplate` + `statementDocumentData` for `@handijitcom/doc-template` |
| parent and link kind `dealer`                                      | removed (no dealer type)                                                      |
| `copyLegacyContacts`                                               | removed (no program keeps old files)                                          |

## Bundle size

Gzip, unminified ESM: about 36.1 kB pure, 75.7 kB `sqlite`, 7.1 kB `react`, 5.3 kB `testing`,
1.2 kB stylesheet (`npm run size` holds each to a budget).

## Contributing

`npm run verify` runs lint (with Prettier), the architecture check, the type check, the tests with
coverage, the build, the build check, the size budgets, publint, attw and the smoke test.

## License

MIT © Han Dijit
