# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
