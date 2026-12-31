# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.28.2] - 2026-12-31

### Fixed

- The days of `accountStatementFile`, `statementTable` and `contactsTable` are dates in Excel, written GG.AA.YYYY and
  sorted as days. They were texts ("2026-12-31").
- A phone that is no Turkish number is shown as it was typed: on the card's record and in its list, on its people's and in
  the debtors' report. It was kept and shown nowhere, and saving the card's form dropped it.
- `accountStatementTemplate`: a receipt's number and a plate stay on one line beside the payment days too.
- A supplier's statement calls its running column "Bakiye", as a customer's does; it was "Kalan".

## [1.28.1] - 2026-12-31

### Fixed

- `movementKinds` names what domain-billing-schedule writes: `installment` is "Taksit", `accrual` is "Borç". A statement
  said "installment" in its "Tür" column, on the screen, on paper and in Excel.

## [1.28.0] - 2026-12-28

### Added

- The customer's statement says on each row what it is, its number, the record it is about and what was done: `type`, `no`,
  `about` (`StatementAbout`) and `description`. A source may give them beside its `label`; without them they are read from
  the `label`, so a program that names its documents as before has the columns too. `statementRowDetail` reads them for a
  screen. `accountStatement`'s rows carry the movement's own `description`.
- `accountStatementTemplate` and `accountStatementFile` take `aboutLabel`, the heading of the record's column ("Plaka").
- `accountStatementData`'s customer may have a `taxNumber` and an `address`.
- The statement of a customer who owes prints the company's bank accounts.

### Changed

- The statement's columns are "Tarih, Tür, No, (İlgili kayıt), (Açıklama), (Son ödeme), Tutar, Ödenen, Bakiye" on the paper
  and in Excel; it was "Tarih, Belge, Borç, Ödenen, Kalan borç". What was paid is written below zero. A column no row fills
  is not drawn, nor a box or a carried balance there is nothing to write in. An account that owes nothing says 0,00 TL.
- The balance confirmation has the same clean head: the phone, tax number and address when they are known, without the
  account's code; nothing carried has no row.
- `@handijitcom/doc-template` ^1.9.0 for the printouts.

## [1.27.0] - 2026-12-28

### Changed

- `ACCOUNT_LINE_PARTIAL` and `accountLinePartial()` are empty: an invoice, a delivery slip or a receipt no longer prints
  the customer's older and total debt. It is on the statement alone. The names stay, so a template that uses them builds.
  A document kept before (`@handijitcom/doc-template`'s outputs) prints again with the line it was given with: it has its
  own template revision.
- `ledger.reverse` without a `date` writes the reversal today, never before the movement's own day: a statement up to a
  past day stays as it was given. It was written on the movement's own day. An import's undo still takes an opening
  balance back on its own day.
- Excel of the customer's statement: what is left ("Kalan borç", "Kalan") is a number that can be added and sorted, below
  zero when the other side owes it; it was a text ("4.000,00 TL borçlu"). The paper says it in words as before.
- The customer's statement leaves the cell of a debt or a payment a row does not have empty, on the paper and in Excel, as
  the screen does; it said 0,00 TL. The totals are the same.

## [1.26.0] - 2026-12-28

### Added

- `contacts.phoneOwner(phone, { name?, exceptId? })`: whose number it is and whether the name typed is theirs, for a
  form that must ask before it writes to a card found by its phone.
- `accept` on `ledger.collect` and `ledger.pay`, handed to the cash bridge: the cash module's questions answered with yes.
- `cancelled: true` of `ledger.accountStatement` and `customerStatement`: a record cancelled for good shows as two rows,
  itself (`isCancelled`) and its cancelling (`isReversal`). Without it the statement is as it was.

### Changed

- `ledger.settle` and `collect({ allocate: "oldest" })` close a debt whose payment day has not come after every other,
  the nearest day first. A payment for today's work went to next month's instalment. What was matched before stays.

### Fixed

- `contacts.remove` and `accounts.remove` are no longer refused for movements that were all taken back: a card opened by
  mistake goes once its debt is. The movements stay in the ledger, and `restore` brings the card and its account back.
- `contacts.unmerge` is no longer refused for a movement written after the merge and taken back since.

## [1.25.4] - 2026-12-28

### Fixed

- `notes.promises` adds up what a card paid from its own accounts' movements: beside a host's index on the day it read
  what everybody paid since. With 20,000 promises among 1.3 million movements it took minutes. The answers are the same.
- `ledger.rebuildBalances` of some accounts, which every merge and its taking back run, no longer reads the movements of
  the whole file.

## [1.25.3] - 2026-12-28

### Fixed

- `contacts.unmerge` gave an account its own name back but left the other card's in its `search`, so the account was
  found by the wrong name. The search text is written again with every row of the module's tables that goes back.

### Added

- `createPartyStore`'s `tables`: the host's tables its merge hooks write, whose rows `contacts.unmerge` gives their
  `search` back the same way.

## [1.25.2] - 2026-12-28

### Fixed

- A renamed card left its accounts with the old name, which payments, receipts and account lists went on showing. The
  card's own accounts called as it was ("Ada", "Ada USD") are renamed with it, in the same transaction: taken back in
  one step, and right after a merge, its taking back and a restore. An account with a name of its own, a family's, a
  household's and a unit's keep theirs; what was issued keeps the name it was issued with.
- An account's form opened before its card was renamed is saved over the new name instead of being refused
  (`VERSION_CONFLICT`); any other change since is refused as before.
- `statementDocumentData` prints two names only for an account with a name of its own, not for "Ada USD".

### Added

- `accounts.alignNames()`: calls every live own account as its card is, for a host that has no way to name an account.
  Never run by itself.
- `defaultAccountName` and `followedAccountName`: the name an account takes from its card.

### Changed

- Schema version 12: the tables stay as they are. Once, as a file is opened, an own account still called as its card
  was when the account was last named, by what the journal says, is called as the card is now. Any other name stays.

## [1.25.1] - 2026-12-26

### Fixed

- A list of people (`contactRecordService` keyed by contact) found each one's last movement by reading every movement
  they have. It stops at the newest one now: of 20,000 people the first search reads half the pages.

## [1.25.0] - 2026-12-26

### Added

- A debt due in parts (taksit): `setDue({ movementId, parts })` and `dueParts` of `setSourceDebt`, `setSourceDebts` and
  `setOpeningBalance`. A payment closes the earliest part; `overdueAmount`, `overdueDays`, `debtors`, `debtorsReport`
  (each part in its own column) and `contactRecordService` count only the parts past their days.
- `parts` and `overdueAmount` on `OpenDebt`; `parts` on the `party.due.set` event.
- `duePartsSql`: the day and the open amount of each part, for a host's own query.

### Changed

- Schema version 11: `party_item_due.parts`, and `party_due_part`, which its triggers keep for the queries. A payment
  day set before is as it was.

## [1.24.0] - 2026-12-26

### Added

- `overdueAmount` on `AccountSummary` and `DebtorRow`: what is still open of the debts past the day `overdueDays`
  counts from, so a screen says how much of a debt is late and not the whole of it.

### Changed

- Schema version 10: `party_open_item_due_idx` holds the open items in the order of their due dates, so a list of what
  falls due next reads its first page alone.

## [1.23.4] - 2026-12-25

### Fixed

- A debt set on an account read all of the account's open debts and movements, so ten thousand debts on one account
  took a square of their count. The open items are found by their side and a source's days by the source; posting them
  took 18 seconds and takes about 2.
- A payment read every open debt of its account as a whole movement to match it. The matching reads only what it
  compares.

## [1.23.3] - 2026-12-25

### Added

- `PARTY_DERIVED_EVENTS`: the journal's events the store writes by itself (`party.account.settled`,
  `party.contact.derived`), which a list of what the user did leaves out.

### Changed

- Schema version 9: `party_movement_reversal_idx` finds what was taken back without reading every movement, and
  `party_contact_list_idx` holds what the people's list is searched by. It takes the place of
  `party_contact_name_sort_idx`.

### Fixed

- `contactRecordService` looked up every card, in the order of the names, to search and to count its list. A search
  in a book of 20.000 people is read from the index alone.

## [1.23.2] - 2026-12-25

### Added

- `cancelledKinds` texts ("Tahsilat iptali", "Ödeme iptali") and `isReversal` on a row of `ledger.accountStatement`.

### Changed

- A collection cancelled on a later day is "Tahsilat iptali TH-…" on the customer's statement, a payment
  "Ödeme iptali …"; before, both rows read "Tahsilat TH-…". `movementLabel` (the ledger's list, the balance
  statement and their files) says the same in place of "Tahsilat (Ters kayıt)". A name from the program's own
  source still comes first.

### Fixed

- `debtorsReport` rebuilt today's open items from the whole history and took seconds to open in a large book. It reads
  `party_open_item`, and its rows are those of `ledger.debtors` again, what is dated ahead included.

## [1.23.1] - 2026-12-25

### Fixed

- `ledger.accountStatement` counted a correction twice when an account held two debts of one source corrected on the
  same day, as after two cards with an "Önceki borç" are made one: the statement closed away from the balance. Debts of
  one source corrected on a day are now one row with the whole difference, and none when they even out.
- `openItemsOnSql` and what reads it for a past day (`aging`, the overdue part of `balance`): a debt deleted on its own
  day still took off a payment what an ended match with it had closed, so the open items of the days between fell short
  of the balance.

## [1.23.0] - 2026-12-25

### Added

- `countsFrom` of `ledger.post`: the day a debt counts from when it is written again on a later day in place of one
  taken back. Not after `date`.
- `reversedOn` of `ledger.setOpeningBalance`: the day a corrected or removed "Önceki borç" is written on, as
  `setSourceDebt` takes it.
- `today` of `debtorsReport`: the program's own clock. Default today in Turkey.

### Changed

- `debtorsReport` always says how things stand today: its "Gecikme günü" filter (`as_of`) is gone, and the text
  `debtorsReport.asOf` with it. What was open on a past day is `openItemsOnSql(day)`.
- `contactRecordService`: an "Önceki borcu" or "Önceki borcumuz" corrected or emptied on a later day keeps its own day,
  and the difference is written on the day of the correction. One corrected on its own day leaves no trace.
- A movement taken back on a later day (`reverse(id, { date })`) stays on the customer's statement on its own day, and
  its reversal shows on that later day; before, the statement hid both and a closed month changed. Without a day, or on
  the movement's own day, neither shows, as before.

### Fixed

- `ledger.openingBalance` answers the devir's first day after a correction on a later one.
- Saving a contact finds a used person number, card number or QR code by its index instead of reading every contact.

## [1.22.0] - 2026-12-25

### Added

- `reversedOn` of `ledger.setSourceDebt`, `setSourceDebts` and `removeSourceDebt`: the day a changed amount or a
  removal is written on. The days before keep what was owed, in `openItemsOnSql`, `debtorsReport`, `aging`, `balance` and
  the customer's statement, which shows the difference on that day; the debt keeps its age (`Movement.countsFrom`), its due
  date and its payment day. Without it nothing changes.
- `contactRecordService(…).find` finds by e-mail, and `contactPersonRecordService(…).find` by name, phone and e-mail,
  over their indexes: an import no longer reads the people to see who is there already.

### Changed

- Schema step 8: `party_movement.counts_from`, `party_contact_person.name_key` and the indexes of a person's name and
  e-mail.

## [1.21.0] - 2026-12-25

### Added

- `openItemsOnSql(day, accounts?)`: the open items as they stood at the end of a day, as an SQL table with the columns of
  `party_open_item`, for the debtors, the creditors or any report of open debts on a day the user picks.

### Fixed

- `debtorsReport` shows a past day as it was: a later payment, a later debt and a later cancelling are not in it. It had
  shown today's debts, aged by the day asked for.
- A payment or a debt cancelled with a day (`reverse(id, { date })`) stays matched until that day in `balance`, `aging`
  and the debtors of an earlier one; before, the debt it had paid was shown open and the payment unmatched beside it.
  What takes its place is matched from that day on, and the exchange difference of its match is taken back on it, so
  that a closed month's lira balance stands. Without a day nothing changes, and matches undone by an earlier version
  read as before.

## [1.20.0] - 2026-12-24

### Added

- `contacts.unmerge({ mergeId, reason? })` takes a merge of two cards back: every row it moved, the host's own too as
  long as the host journaled the move, goes back to the card and the account it came from; what was removed because
  it repeated comes back; the balances and the matches of both accounts are made anew. Refused with its reason once
  something was written for the card that stayed. A merge made by an earlier version is not taken back.
  `contacts.lastMerged(keepId)` names the last card merged into one, none when an earlier
  version merged it.
- `ledger.openingBalance(accountId)` and `openingBalanceSql(accountId, side)`: an account's devirs together.
- `contacts.derived(work)` runs a scan of the program's own: what it writes does not stop an `unmerge`, which takes it
  back; a row of it the user touched does. `onContactUnmerge(contactId, keptId)` runs the scans again for both cards.
- The customer's statement: `dueOn` of a row prints a "Son ödeme" column, `dues` the lines "Bugün ödenmesi gereken" and
  "Vadesi gelmemiş" under the totals; the Excel file has the same.

### Changed

- Two cards merged keep every movement as it was written: a devir each, and each its part of a debt both owed
  (`setSourceDebts`), in place of one row for both. The debt set again counts the parts together: the same total writes
  nothing, another one puts one row in their place, 0 removes them all. `findSourceDebt` and `settlements` answer the
  sum, `sourceDebts` each part. The exchange differences of the merge are dated today. A merge and its taking back therefore work after the month was closed and leave its
  figures as they were. A host that reads a devir by its source reads `openingBalance` or `openingBalanceSql` instead, and one that
  reads a debt by its source and account in SQL adds the rows up.
- The statement's period has a wider box and stays on one line.
- The reconciliation letter and the account statement say whose each running balance is ("154.400,00 Alacaklı") instead
  of a sign. A template a user changed keeps reading `balance` and `opening`.
- Looking for a card being entered again reads an index for the e-mail, and a movement that came over by a merge
  is marked (`party_movement.part_id`; schema 7, the migration runs by itself).

## [1.19.0] - 2026-12-24

### Added

- `reverse(id, { settle: false })`: for a caller that posts the movement again and matches it itself.

### Fixed

- A payment taken back left its debt wholly open beside another payment the account still had: 100 owed, 100 and 50
  paid, the 100 taken back, showed 100 open instead of 50 until the next movement. `ledger.reverse` now closes what it
  opened again with what else the account has open, oldest first, in the same transaction; the payment of a debt taken
  back goes on to the next debt the same way. What the reversed movement had not closed is not touched, and a host
  that calls `settle` after it finds nothing left. No migration.

## [1.18.0] - 2026-12-24

### Added

- `notes.update(id, version, { text?, promiseDate?, promiseAmount? })`: a kept note's text and payment promise are
  changed, checked as `notes.add` checks them, refused when somebody changed the note meanwhile, and journaled.
  A field left out stays; null takes the promise's day or amount off.

## [1.17.1] - 2026-12-24

### Fixed

- Finding a contact by its tax number, phone, person number, card or QR code (a card saved, the duplicate warning,
  every row of an import) reads the index of that key: the queries did not say the condition of the partial indexes,
  so each of them read every contact. No migration.

## [1.17.0] - 2026-12-24

### Fixed

- The statement of one the company buys from headed what they billed "Ödenen" and called them "Müşteri". With
  `isSupplier: true` in `accountStatementData` and `accountStatementFile` the page and the Excel file read
  "Ödenen", "Alacak" and "Kalan", and the party is "Tedarikçi" (`supplierStatement` of the texts;
  `supplierLabel` of `accountStatementTemplate` for another word, such as "Araç sahibi"). Without it nothing
  changes, and a statement kept before prints as it did.

## [1.16.1] - 2026-12-24

### Fixed

- `statementDocumentData({ isReconciliation: true })` names the paper "Mutabakat mektubu"
  (`statement.reconciliationTitle` of the texts); it was headed "Cari hesap ekstresi".
- The letter says the day its balance stands at ("24.12.2026 günü itibarıyla", `{day}` in
  `statement.reconciliation`), and a statement without a first or a last day says "Tüm hareketler" or ends
  at the day it is printed (`asOf`) where it printed "… – …". One printed and kept before prints as it did.

## [1.16.0] - 2026-12-24

### Added

- The customer's statement (`accountStatementTemplate`) names itself "Hesap dökümü" beside the letterhead when
  the program's data has no `document.title`; a title the program gives stands in its place. The name comes
  with `accountStatementData` (`named`). A statement printed and kept before prints as it did.

## [1.15.0] - 2026-12-24

### Added

- `store.removeLedger({ movementIds, accountIds?, reason? })`: a removed customer's or vehicle's debts leave
  the ledger with their matches, and each payment loses only the part matched with them. The debts that stay
  are as paid as they were; no undo takes it back.

## [1.14.3] - 2026-12-23

### Fixed

- `ledger.debtors`, `contacts.list` and `accounts.list` find a phone as the card lists do: "0532 555 12 34",
  its last four digits, a phone beside a name ("Ali 0532").

## [1.14.2] - 2026-12-23

### Fixed

- Card and person lists find a phone typed beside a name ("Ali 0532 555 12 34", "Ali 0532"), and a phone
  by its beginning after a 0 ("0532"). They found it only when nothing else was typed.

## [1.14.1] - 2026-12-23

### Fixed

- `accountLine` says a document's own payments as paid also while the document is not on the account yet (a
  deposit's receipt); they were called an older credit there.

## [1.14.0] - 2026-12-23

### Added

- `accountLine({ heldOf })`: how much of a row's credit is still held for another document (a deposit not set
  off yet); it stays out of this document's line. The balance and the statement do not change.

## [1.13.0] - 2026-12-23

### Added

- `accountLine` answers `credit`, `accountStatementData` `closingCredit`: the amount of a balance that is
  the customer's own.

### Fixed

- The account line and the statement's last row call a balance in the customer's favour theirs, "Önceki
  alacağınız 2.000,00 TL", where they said "Önceki borcunuz 2.000,00 TL alacaklı"; the sum under the line is
  written the way it then goes. A printout already issued stays as it was.

## [1.12.1] - 2026-12-23

### Fixed

- `contactFields` says what each amount is in (`currency` of `@handijitcom/engine-kit` 2.21): with
  `byCurrency` the column's code, with `currency` the card's own choice. `@handijitcom/app-kit` 8.12 then
  writes "USD" beside a dollar balance, where "TL" stood.

## [1.12.0] - 2026-12-22

### Added

- `UNDUE_KINDS`: the movement kinds that fall due on no day, `SETTLING_KINDS` with `cheque`, `note`
  and `return`.

### Changed

- An open cheque, note or return is no longer late, aged or listed as due: in the debtors report,
  `dueDaySql("terms")`, the contact list's overdue filter and figure, `receivables`, `debtors`,
  `balances`, `aging` and `dueItems`. A payment day given by hand still counts under `dueBy`, and
  what matches what is as it was.

## [1.11.0] - 2026-12-22

### Added

- `party_open_item` carries its movement's `side`, `date`, `due_date` and `kind` (schema version 6), and
  `dueDaySql(dueBy, "o")` reads a debt's day from it: a report of open debts needs no movement read.
- `party_movement_day_idx`: totals of a period, by side and kind, are read from an index alone.

### Fixed

- The first look at the debtors, the overdue accounts and the aging after the computer starts read a page of
  the file for nearly every open debt; it now reads one index.
- `contacts.list` read every account for each contact (balance, overdue, inactive): with 20,000 contacts the
  page took minutes. It finds a contact's accounts by their index.
- The contact list's count no longer reads the tables a card is only shown with.

## [1.10.3] - 2026-12-22

### Fixed

- A currency is written as people read it ("TL", "g has") in the labels, sentences, statements and the debtors
  report; the code itself was shown. Requires `@handijitcom/tr-codes` ^1.4.0 (`currencyLabelOf`).

## [1.10.2] - 2026-12-22

### Fixed

- A debt posted to an account with thousands of open debts no longer reads all of them when the account has
  no open credit to close them with; posting many debts to one account took time by their square.

## [1.10.1] - 2026-12-22

### Changed

- `@handijitcom/app-kit` 8 is accepted beside 7: nothing this package uses changed in it.

## [1.10.0] - 2026-12-22

### Added

- `accountLine` takes `paidNow`, what was paid with the document itself, and needs no `rows` for a document
  just made: `accountLine({ closing, currency }, { document, paidNow })`.

## [1.9.2] - 2026-12-22

### Fixed

- No button of the package sends the form it stands in by itself: each says its type, and lint
  (`handijit/button-has-type`, `@handijitcom/config` 1.6) refuses one that does not.

## [1.9.1] - 2026-12-22

### Changed

- A settled balance and an empty group read "–", as every empty value of ui does; they were "—".

## [1.9.0] - 2026-12-22

### Added

- `contactRecordService` answers `find(field, value)` over the card's indexes (name, code, person number, tax
  number, phone), and `extension.finds` adds the engine's own fields. With `@handijitcom/engine-kit` 2.7 an
  import of 1,000 rows into 5,000 customers takes seconds instead of a minute or more.

### Fixed

- `contactRecordService` reads one record through its card's index instead of walking every card.
- Two kinds that share a trait are told apart by everything they write; the first of them was shown, and
  written with the next save. Kinds that write the very same card are refused when the service is made.

## [1.8.1] - 2026-12-22

### Changed

- `ledger.debtors` reads the open debits of the accounts on the page alone, unless its order or `overdueOnly`
  asks for every account's day due: the first page of a large notebook no longer walks every open item.

## [1.8.0] - 2026-12-22

### Changed

- Schema version 5: the open items and the movements' days are read from two indexes. After the computer
  starts, a notebook of 300,000 movements first listed its overdue accounts in 3-7 s; it takes under 1 s.
- `ledger.balance`, `contactBalances` and `aging({ accountIds })` read only the accounts asked for; they walked
  every open item of the file (1 s in the same notebook).

### Fixed

- `balance`, `contactBalances`, `balanceReport` and `aging` with a past `asOf` answered today's totals and
  open items, only the lateness judged on that day. They answer the books as they stood at its end;
  an impossible day is refused (`INVALID`, `asOf`).

## [1.7.3] - 2026-12-22

### Fixed

- `debtorsReport` wrote the phone as it is stored (`+905329001234`); it reads `0532 900 12 34`.

## [1.7.2] - 2026-12-22

### Fixed

- A list's search found nobody by a phone typed whole or in part (`0532 555 44 33`, `0532 555`): only
  its last four digits, or the number as it is stored, found the card.

## [1.7.1] - 2026-12-22

### Fixed

- `auditPartyMerge` stopped with "datatype mismatch" on a table whose `id` is an `INTEGER PRIMARY KEY`
  (print's jobs); such a row now takes its own number.

## [1.7.0] - 2026-12-22

### Added

- `auditPartyMerge` (`/testing`): proves over a program's own file that a merge of two cards moves
  every column that names one, columns under a unique index with both cards having the row; it names
  each column left behind. `findPartyReferences` finds a merged id in real rows, inside JSON and keys
  too.

## [1.6.0] - 2026-12-22

### Added

- `contactRecordService` (`/sqlite`): engine-kit's `RecordService` over a card, its account and the
  engine's own row (`extension`). Keyed by the account or the contact, one account or every
  account, per currency; kinds, roles, the invoice's party, terms, "Önceki borcu" and "Önceki
  borcumuz"; owed, late and last movement columns, filters, sorting, a phone's last four digits;
  `undoInsert`. `contactPersonRecordService` and `tagRecordService` beside it.
- `contactFields`, `contactFilters`, `contactMoneyField`, `toContactAmount`, `fromContactAmount`: the
  record's fields for `defineRecord`.
- `ledger.setSourceDebts`, `sourceDebts`, `receivables`, `openByGroup`; `debtors({ dueBy })`;
  `postedAt` on the statement's rows; `dueDaySql`.
- `customerStatement` (`/sqlite`), `buildCustomerStatement`, `accountLine`, `ACCOUNT_LINE_PARTIAL`,
  `accountLinePartial`, `accountStatementTemplate`, `accountStatementData`, `accountStatementFile`,
  `balanceInWords`.
- `debtorsReport`: Borçlular ve yaşlandırma for `@handijitcom/report`.
- `accounts.merge` and the `onAccountMerge` option: merging two cards makes their accounts of one
  currency one account. Without the option a merge leaves both accounts, as before.
- `accounts.restore`, `accounts.undoInsert`, `contacts.undoInsert`.
- Bonds: `canBeInformed`, `canConsent`, `isPayer`, `isPrimary` (schema step 4) and the kinds
  `custodian`, `spouse`, `relative`, `owner`, `companion`, `emergency`.
- Optional, type-only peers `@handijitcom/engine-kit` and `@handijitcom/report`.

### Fixed

- An opening balance turned from debit to credit drops the payment day its debt had; it stayed on
  the credit and came back with the next debit.

## [1.5.4] - 2026-12-19

### Changed

- `PreferredChannel`, `PREFERRED_CHANNELS` and the README say the preferred channel is a preference
  only; they no longer point at a message add-on's consent record (D43: no add-ons).

## [1.5.3] - 2026-12-19

### Changed

- Works with `@handijitcom/app-kit` 7 (peer `|| ^7.0.0`): the license-key model (D43) changes only
  a program's start, frame and settings, nothing this package uses.

## [1.5.2] - 2026-12-18

### Changed

- Works with `@handijitcom/app-kit` 6 (peer `|| ^6.0.0`): Back is now the shell's (owner, 18 Dec 2026, S1).

## [1.5.1] - 2026-12-16

### Changed

- Accepts `@handijitcom/app-kit` 5 (peer `^1.0.0 || ^2.0.0 || ^3.0.0 || ^4.0.0 || ^5.0.0`): 5 changes only the program frame
  (D41: Eklentiler in the menu, the sign-in gate), nothing this package uses.

## [1.5.0] - 2026-12-15

### Added

- **Customer account (cari, E19, ORTAK §17, billing rule C4)** on the ledger:
  - `ledger.setSourceDebt`, `removeSourceDebt`, `findSourceDebt`: one live debt movement per
    source per account (a work order per payer), its whole amount set again as the record
    changes: posted when missing, replaced by a reversal and a new movement when its amount,
    date, label or kind changed, reversed at 0; the same values again change nothing. New kind
    `charge` (`Borç`), the default.
  - `ledger.settle` and `collect({ allocate: "oldest" })`: open credits close the open debits
    oldest first (date, then the source's first posting); after every debt change the account is
    settled, so a lowered debt's freed payment closes the next oldest debt and an advance closes
    a later debt.
  - `ledger.setOpeningBalance`: the account's one devir (debit or credit), `Devir` on the
    statement.
  - `ledger.setDue` and `ledger.openDebts`: the payment day (vade) of an open debt, set, set again
    under its version or cleared; it follows the debt when set again; open debts with `overdue`
    and `overdueDays` on a given day.
  - `ledger.accountSummary` (balance, open items, oldest open date, earliest payment day,
    overdue days), `ledger.debtors` (balance above zero; sorted, searched, filtered, paged) and
    `ledger.accountStatement` (the live movements with their documents and a debt-positive
    running balance, the balance before `from`); pure `buildAccountStatement`, `overdueDaysOf`.
  - `onEvent` option and journal audit events: `party.debt.created`, `party.debt.changed`,
    `party.debt.removed`, `party.due.set`, `party.due.cleared`, `party.account.settled`.
  - Refusals `sourceDebtConflict` (`CONFLICT`), `dueNotOpen` (`WRONG_STATUS`), `debtAmountInvalid`,
    `dueBeforeDate`, `rangeInvalid` (`INVALID`).
- Schema step 3 (`PARTY_SCHEMA_VERSION` 3): `party_item_due` (main); a source is unique per
  account (`party_movement_source_idx` on `source_type, source_id, account_id`) and
  `party_movement_source_any_idx`.

### Changed

- `ledger.findBySource` answers the earliest live movement when a source has one on several
  accounts.
- Tests run against `@handijitcom/app-kit` 4.3, `@handijitcom/ui` 4.5 and
  `@handijitcom/doc-template` 1.3.1 (dev floors raised to the locked versions); peers unchanged. The `sqlite` entry's gzip budget is 49.2 kB (the customer
  account adds about 4 kB).

## [1.4.1] - 2026-12-15

### Changed

- Accepts `@handijitcom/app-kit` 4 (peer `^1.0.0 || ^2.0.0 || ^3.0.0 || ^4.0.0`): 4.0 removed only the feature
  switches and the menu limit, which this package never used.

## [1.4.0] - 2026-12-15

### Changed

- Accepts `@handijitcom/app-kit` 3 (peer `^1.0.0 || ^2.0.0 || ^3.0.0`); tests run
  against it. The smoke test installs the peers at the lockfile's versions
  (`@handijitcom/config`'s `handijit-smoke-install`).

## [1.3.0] - 2026-12-15

### Changed

- Accepts the new majors; tests and the smoke test run against ui 4 and app-kit 2. Peers:
  `@handijitcom/ui` `^3.20.0 || ^4.0.0` and `@handijitcom/app-kit` `^1.0.0 || ^2.0.0`.
- The contact card: a passive contact's badge is `neutral`, a payment promise `warning` (were `ink`);
  a tag stored with the `ink` tone draws as `warning`.

## [1.2.0] - 2026-12-13

### Added

- **Restore** (ORTAK §10 record channels): `contacts.restore`, `addresses.restore` and
  `persons.restore` take the removed row's `id` and `version` and answer the record; data's
  `NOT_DELETED` and `VERSION_CONFLICT` hold. A card comes back with the accounts (and their
  members), memberships and bonds its removal took, each while its other side is live; another
  live card with its code, tax number, person or card number or QR code, a removed group or
  parent, or a live account of its code is `INVALID`; a merged duplicate is `WRONG_STATUS`
  (`contactMerged`). A location needs a live card and parent, a person a live card and location.
- **The card's preferred channel and source** (service engine 4.2, Hesap):
  `Contact.preferredChannel` (`phone`, `sms`, `whatsapp`, `email` or empty: the interaction
  channels of `@handijitcom/domain-communication`; `PREFERRED_CHANNELS`) and `Contact.source`
  (at most 100 characters), in `validateContact`, the form and the card. The card's tags remain
  `tagIds` (`party_tag`). Message consent is not stored: it is read from the message add-on's
  consent record (`ConsentPort`).
- **Schema step 2** (version 2): `party_contact.preferred_channel` and `party_contact.source`,
  empty on the cards already saved. Step 1 is unchanged.

### Changed

- `contacts.remove` removes the card before what goes with it (bonds, accounts, memberships), so
  `restore` knows them by the removal's instant. A card removed by 1.1.0 or earlier comes back
  alone (its accounts by the undo).

## [1.1.0] - 2026-12-12

### Added

- `addresses.get(id)`: a live location by its id, or null for a removed or unknown one, so a
  module that names a location (a work order's `location_id`) can check it and its card.

## [1.0.0] - 2026-12-12

First release under the `@handijitcom` scope: previously `@handijit/domain-party` 0.3.4,
unpublished and used by no program, so the owner's decisions of 12 December 2026 are taken here
instead of in a later major: the service engine's revised `party` module, English names and
polymorphic types, the data contract's refusal codes, the sort columns, the lock over a card's
tags and one schema step. The four entries are the same (`@handijitcom/domain-party`, `/sqlite`,
`/react`, `/testing`). An archive build (with its archive peers) and this one were run side by
side on 111,600 random calls of the pure functions and 40 random worlds of 250 store steps on
SQLite (9,586 steps, ids and instants named by their order); they differ only where listed below.

### Changed

- Needs `@handijitcom/data` 2.1: the contact import's undo steps name contacts by their UUIDv7.
- **Renamed** to `@handijitcom/domain-party`; the entries import each other by the new name. The
  `Cari*` and `CARI_*` names are `Party*` and `PARTY_*`; `CariHizmeti` is `LedgerService` and
  `CariPostingInput` is `PostingInput` ([the README's table](./README.md#migrating-from-handijitdomain-party)).
- **Tables** are `party_*` and the module is `party` (`party_schema`); record types are `party.*`,
  a location is `party.location`, a cash entry's source is `treasury.movement`.
- **Refusals carry the data contract's codes** (§10) and name themselves in `details.reason`
  (`PartyRefusal`): `RISK_LIMIT` is `BLOCKED`; the old `CONFLICT` is `BLOCKED` (movements,
  sub-accounts, a location's people or children, a group in use, the host's reason, a merge below
  the duplicate), `WRONG_STATUS` (a reversed movement, a reversal, an exchange difference, an ended
  person) or `CONFLICT` (a source posted with other values). The sentences are the same.
- **Lists sort by sort-key columns** (`name_sort`, `code_sort`, `city_sort`, `@handijitcom/tr`'s
  `sortKeyTr`) in SQL instead of reading every row and sorting it in memory.
- **One schema step** (`PARTY_SCHEMA_SQL`, version 1): the 0.3 second step's columns are in it.
- **Tag tones** are `@handijitcom/ui` 3's badge tones (`neutral`, `ink`, `danger`, `info`); the
  screens use ui 3 components and its tokens; the classes are `hd-party-*`.
- Dates in the screens use app-kit's `formatDay`; a sheet's `dd.MM.yyyy` day is read with
  `@handijitcom/tr`'s `parseDateTr`; calendar arithmetic comes from `@handijitcom/date`.

### Added

- `corporate` among the parent-account and bond kinds, `corporate`, `fleet` and `insurance` among
  the account kinds (the service engine's K8 and E2), `home` and `workplace` among the location
  kinds.
- `partyError`, `invalidFields`, `PARTY_REFUSAL_CODES`, `PARTY_RECORD_TYPES.location`.
- **The statement as a shared document** (D25, D26, D29): `statementTemplate(texts?)`, a
  `@handijitcom/doc-template` template definition on `@handijitcom/document-theme`'s classes
  (letterhead, field boxes, line table, totals), `statementDocumentData` (the data it reads, the
  program's company in the letterhead, D30) and `STATEMENT_TEMPLATE_KEY`. Both packages are
  optional peers (types only).

### Fixed

- A change of a card's tags alone moves the card's `version` (`parts_changes`), so a screen
  holding the old version is refused instead of overwriting it.
- The contact list sorted by balance or creation time counted 0 rows past its last page.
- A movement whose due date would pass the year 9999 threw a `RangeError` (and stopped an opening
  import) instead of refusing the date.

### Removed

- `StatementDocument` (react) and `statementPrintHtml` with their own print style: the program
  renders `statementTemplate` like its other documents.
- `dealer` among the parent-account and bond kinds (K8: there is no dealer type).
- `copyLegacyContacts` (moving a 1.x program's contacts: no program keeps such files) and the
  second schema step.
- The `program-tools` contract step and the e2e tests.
