import type { Kurus } from "@handijitcom/decimal";
import type {
  ContactId,
  AccountListQuery,
  AccountListRow,
  AccountId,
  Account,
  AccountInput,
  ContactAddress,
  ContactAddressInput,
  AddressId,
  AutoAllocateRule,
  MovementSide,
  ContactListQuery,
  ContactListResult,
  Contact,
  ContactDetail,
  ContactInput,
  PhoneMatch,
  PhoneOwner,
  DuplicateQuery,
  DuplicateSuggestion,
  AccountMergeInput,
  AccountMergeResult,
  ContactMergeInput,
  ContactMergeResult,
  ContactUnmergeInput,
  ContactUnmergeResult,
  MergedCard,
  PeriodQuery,
  ContactPerson,
  ContactPersonInput,
  PersonId,
  PersonReplaceInput,
  ContactLinkRow,
  LinkId,
  ContactLink,
  ContactLinkInput,
  Tag,
  TagId,
  TagTone,
  ContactGroup,
  GroupId,
  ContactNote,
  NoteChannel,
  NoteId,
  PromiseQuery,
  PromiseRow,
  AccountMember,
  AccountMemberInput,
  AccountMemberId,
  LedgerService,
  AccountStatement,
  AccountStatementQuery,
  AccountSummary,
  DebtorQuery,
  DebtorRow,
  OpenDebt,
  OpeningBalance,
  OpeningBalanceInput,
  SetDueInput,
  SourceDebtInput,
  SourceDebtKey,
  SourceDebtResult,
  SourceDebtsInput,
  SourceKey,
  Receivables,
  ReceivablesQuery,
  PostingInput,
  Movement,
  OpeningInput,
  MovementQuery,
  AllocationId,
  Allocation,
  MovementId,
  CashMovementInput,
  CashMovementResult,
  Balance,
  BalanceReportQuery,
  BalanceReportRow,
  RiskInput,
  RiskCheck,
  PaymentStatsOptions,
  PaymentStats,
  PaymentStatsRow,
  RebuildResult,
  AllocationPreview,
  AllocationTarget,
  SettlementQuery,
  SettlementResult,
} from "@handijitcom/domain-party";

import type { RemoveLedgerInput } from "./ledger-removal";
import type { TreeNode } from "@handijitcom/data";

type EInvoiceStatusInput = {
  status: Contact["eInvoiceStatus"];
  /** The e-Fatura mailbox label found; left out: unchanged. */
  alias?: string;
  /** The e-İrsaliye mailbox label found; left out: unchanged. */
  despatchAlias?: string;
};
/** The match `contacts.findOrCreate` reports. */
type FindOrCreateResult = {
  contact: Contact;
  created: boolean;
};
/** What `notes.add` takes. */
type NoteInput = {
  contactId: ContactId;
  text: string;
  /** `YYYY-MM-DD` of a payment promise, or null. */
  promiseDate?: string | null;
  /** The promised amount in `currency`'s minor unit, or null. */
  promiseAmount?: Kurus | null;
  /** The currency of the promise. Default the contact's currency. */
  currency?: string;
  /** The author (an `access` user id). Default the signed-in user. */
  userId?: string | null;
  /** How the note was taken (a talk's channel). Default empty: a plain note. */
  channel?: NoteChannel;
  /** What came of the talk. */
  outcome?: string;
  /**
   * The permission key a viewer needs to see the note (`people.guidance`); default empty:
   * everyone who sees the contact.
   */
  permission?: string;
};
/** What may change on a note that is kept: a field left out stays, null takes it off. */
type NoteUpdate = Partial<
  Pick<NoteInput, "promiseAmount" | "promiseDate" | "text">
>;
/** What `persons.replace` did: the person whose role ended and the one who took it over. */
type PersonReplaceResult = {
  ended: ContactPerson;
  person: ContactPerson;
};
/** What `ledger.previewAllocation` takes besides the account and the amount. */
type AllocationPreviewRule = Omit<AutoAllocateRule, "movementId"> & {
  /** The side of the items the amount closes; default `debit` (a collection closes debits). */
  side?: MovementSide;
};
/** Contact cards. Every write is journaled by `@handijitcom/data`. */
type ContactsApi = {
  /** A page of live contacts with the lira value of their balances. */
  list: (query?: ContactListQuery) => ContactListResult;
  get: (id: ContactId) => Contact | null;
  /** The card with its parent account, people, locations, bonds and accounts. */
  detail: (id: ContactId) => ContactDetail | null;
  /**
   * Creates or updates a card (`version` required with `id`); a new card gets an account in its
   * currency unless `openAccount` is false. A new name goes to the card's own accounts called as
   * the card was ("Ada", "Ada USD"), in the same transaction; an account with a name of its own, a
   * family's, a household's and a unit's keep theirs. Throws `PartyError` `INVALID` with the fields, or
   * data's `VERSION_CONFLICT` when the card changed meanwhile.
   */
  save: (input: ContactInput) => Contact;
  /**
   * Soft-deletes a card whose accounts have no movement standing (each was taken back), that is no other card's parent account
   * and that the host does not refer to (`CONFLICT` otherwise), with its accounts, its
   * memberships and its bonds (both sides).
   */
  remove: (id: ContactId, version: number) => void;
  /**
   * Brings back a removed card (`version`: the removed row's) with what its removal took: its
   * accounts with their members, its memberships on other accounts and its bonds, each while
   * its other side is live (a bond also while no live bond of its kind repeats it). Refused
   * like a save when another live card now holds its code, tax number (when unique), person or
   * card number or QR code, or its group or parent account is gone (`INVALID`), or an account of
   * its code is live again; a duplicate merged into another card is `WRONG_STATUS`
   * (`contactMerged`). A live card is data's `NOT_DELETED`, a stale version `VERSION_CONFLICT`.
   */
  restore: (id: ContactId, version: number) => Contact;
  /**
   * Takes back a card just added (an import's undo): its opening balances (devir) are reversed,
   * then the card goes as `remove` takes it. Refused (`BLOCKED`, `contactHasMovements`) once its
   * accounts have any movement besides their devir.
   */
  undoInsert: (id: ContactId, version: number) => void;
  /** The cards whose parent account this is (a chain's branches), in Turkish order. */
  subAccounts: (id: ContactId) => Contact[];
  /** The parent accounts above the card, the top one first (empty without a parent). */
  ancestors: (id: ContactId) => Contact[];
  /** Every live card with this VKN/TCKN (an incoming e-invoice's sender), active ones first. */
  findByTaxNumber: (taxNumber: string) => Contact[];
  /** Caller recognition: the cards and people whose phone is this number (E.164). */
  findByPhone: (phone: string) => PhoneMatch[];
  /**
   * Whose number this is, the card of the same name first, or null. Nothing is matched by phone
   * alone: a program asks before it writes to a card whose `sameName` is false.
   */
  phoneOwner: (
    phone: string,
    options?: { name?: string; exceptId?: ContactId }
  ) => PhoneOwner | null;
  /**
   * Cards that may be the one being entered again: same person number, tax number, phone, name
   * with birth date, e-mail or title.
   */
  suggestDuplicates: (query: DuplicateQuery) => DuplicateSuggestion[];
  /** The live card whose card number, else whose QR code, is this text (a card reader), or null. */
  findByCard: (value: string) => Contact | null;
  /**
   * Merges a duplicate into the card that stays (mükerrer birleştirme, data's `mergeRecords`):
   * its accounts with their ledgers, people, locations, notes, tags, memberships, bonds and sub
   * accounts move over (a bond or membership that would repeat or point at the card itself is
   * removed), the host moves its own references (`onContactMerge`), the duplicate is
   * soft-deleted and `data_merge_map` records it. With the store's `onAccountMerge` the two
   * cards' own accounts of one currency become one (`accounts.merge`; the account of the card
   * that stays, else the one that came); a family's, a household's or a unit's account stays an
   * account of its own. Refused when the card that stays is below the
   * duplicate (`CONFLICT`); a stale `mergeVersion` is data's `VERSION_CONFLICT`. Taken back
   * with `unmerge`.
   */
  merge: (input: ContactMergeInput) => ContactMergeResult;
  /**
   * Takes a merge back (1.20): every row it moved, the host's own too (they are read from the
   * journal), goes back to the card and the account it came from, what was removed because it
   * repeated comes back, and both accounts are matched anew, oldest first. Refused (`BLOCKED`)
   * once the user wrote anything for the card that stayed or a moved row changed hands;
   * `WRONG_STATUS` for a card that was not merged, or by a version before 1.20.
   */
  unmerge: (input: ContactUnmergeInput) => ContactUnmergeResult;
  /**
   * Runs a scan of the program's own (reminders, tasks it opens by itself) and notes in the journal
   * that nobody wrote it (1.20): it does not stop an `unmerge`, which takes it back and calls
   * `onContactUnmerge`. A row of it the user touched since does stop it. Never for money: what a scan
   * writes to the ledger stops an `unmerge` as the user's own does.
   */
  derived: <T>(work: () => T) => T;
  /** The last card merged into this one that has not come back (1.20): what `unmerge` may take back, so none of an earlier version. */
  lastMerged: (keepId: ContactId) => MergedCard | null;
  /** The card the input names by code, tax number or exact title, or a new one from it. */
  findOrCreate: (input: ContactInput) => FindOrCreateResult;
  /** Records a taxpayer lookup's answer (the host asks the e-document connector). */
  setEInvoiceStatus: (id: ContactId, input: EInvoiceStatusInput) => Contact;
  /** The code the next new card gets (`C00042`), without taking it. */
  peekCode: () => string;
};
/** A card's people, with the period each holds the role. */
type PersonsApi = {
  /** In the order added; with `asOf`, only those in the role that day. */
  list: (contactId: ContactId, query?: PeriodQuery) => ContactPerson[];
  save: (input: ContactPersonInput) => ContactPerson;
  remove: (id: PersonId, version: number) => void;
  /**
   * Brings back a removed person (`version`: the removed row's) on a live card; a location that
   * is gone is `INVALID` (`locationId`). A live person is data's `NOT_DELETED`, a stale version
   * `VERSION_CONFLICT`.
   */
  restore: (id: PersonId, version: number) => ContactPerson;
  /**
   * Hands a person's role to another from `on` (yönetici değişimi): the person's period ends the
   * day before, and the new one starts on `on` with the same title, location and flags unless
   * the input gives its own. The host raises its event (`party.contact_person.replaced`).
   */
  replace: (
    id: PersonId,
    version: number,
    input: PersonReplaceInput
  ) => PersonReplaceResult;
};
/** A card's locations (lokasyon ağacı): further addresses, each under another or at the top. */
type AddressesApi = {
  /** In the tree's order: each location followed by those under it, siblings as added. */
  list: (contactId: ContactId) => ContactAddress[];
  /** The same as a tree (`@handijitcom/data`'s `TreeNode`), for a picker. */
  tree: (contactId: ContactId) => TreeNode<ContactAddress>[];
  /**
   * A live location by its id, or null (a removed or unknown one): what another module checks
   * before it names the location (a work order's `location_id`) and whose card it is.
   */
  get: (id: AddressId) => ContactAddress | null;
  /**
   * Creates or updates a location (`version` required with `id`). The parent is one of the same
   * card's locations and never the location itself or one under it (`INVALID`).
   */
  save: (input: ContactAddressInput) => ContactAddress;
  /** Soft-deletes a location with nothing under it (`CONFLICT` otherwise). */
  remove: (id: AddressId, version: number) => void;
  /**
   * Brings back a removed location (`version`: the removed row's) on a live card; a parent
   * location that is gone is `INVALID` (`parentId`). A live location is data's `NOT_DELETED`, a
   * stale version `VERSION_CONFLICT`.
   */
  restore: (id: AddressId, version: number) => ContactAddress;
};
/** Bonds between contacts (kişi bağlantısı): guardian, sibling, household, employer … */
type LinksApi = {
  /** The bonds on the card (its guardian, its employer), by kind and the other's name. */
  list: (contactId: ContactId, query?: PeriodQuery) => ContactLinkRow[];
  /** The bonds that name the card (whose guardian it is, who works for it). */
  relatedTo: (contactId: ContactId, query?: PeriodQuery) => ContactLinkRow[];
  get: (id: LinkId) => ContactLink | null;
  /**
   * Creates or updates a bond (`version` required with `id`): two different live cards, one
   * live bond of a kind between them, a period that does not end before it starts.
   */
  save: (input: ContactLinkInput) => ContactLink;
  remove: (id: LinkId, version: number) => void;
};
/** Free labels. */
type TagsApi = {
  list: () => Tag[];
  save: (input: {
    id?: TagId | null;
    version?: number;
    name: string;
    tone?: TagTone;
  }) => Tag;
  /** Takes the tag off every card too. */
  remove: (id: TagId, version: number) => void;
};
/** Contact groups. */
type GroupsApi = {
  list: () => ContactGroup[];
  save: (input: {
    id?: GroupId | null;
    version?: number;
    name: string;
  }) => ContactGroup;
  /** Refused (`CONFLICT`) while a live card is in the group. */
  remove: (id: GroupId, version: number) => void;
};
/** Dated notes, talks and payment promises. */
type NotesApi = {
  /** Newest first; a note with a permission only when `hasPermission` grants it. */
  list: (contactId: ContactId) => ContactNote[];
  add: (input: NoteInput) => ContactNote;
  /** Changes the text or the promise, checked as `add` checks them; its day, author and currency stay. */
  update: (id: NoteId, version: number, change: NoteUpdate) => ContactNote;
  remove: (id: NoteId, version: number) => void;
  /**
   * The payment promises (söz) with what was paid toward each and its state, by promise day:
   * kept once the paid amount reaches the promise, broken when its day passed short of it.
   */
  promises: (query?: PromiseQuery) => PromiseRow[];
};
/** Accounts (cari hesap). */
type AccountsApi = {
  /** Live accounts with their balances, by the contact's name and the account's code. */
  list: (query?: AccountListQuery) => {
    rows: AccountListRow[];
    total: number;
  };
  get: (id: AccountId) => Account | null;
  /** A contact's live accounts, oldest first. */
  forContact: (contactId: ContactId) => Account[];
  /**
   * The contact's live account in `currency` (its oldest), or a new one with the contact's
   * defaults: what a document or an import posts to.
   */
  ensure: (contactId: ContactId, currency?: string) => Account;
  /**
   * Opens or changes an account (`version` required with `id`). The contact cannot change, nor
   * the currency once the account has a movement. A `version` read before the card was renamed is
   * taken when the name is all that changed since, and the old name with it is not written back.
   */
  save: (input: AccountInput) => Account;
  /**
   * Soft-deletes an account with no movement standing (`BLOCKED`, `accountHasMovements` otherwise).
   * Those taken back stay in the ledger with what took them back.
   */
  remove: (id: AccountId, version: number) => void;
  /**
   * Brings back a removed account (`version`: the removed row's) of a live card with the members
   * that went with it. Refused when another account took its code (`INVALID`); a live account is
   * data's `NOT_DELETED`, a stale version `VERSION_CONFLICT`; one merged into another is
   * `WRONG_STATUS` (`accountMerged`).
   */
  restore: (id: AccountId, version: number) => Account;
  /**
   * Takes back an account just opened, its opening balance (devir) reversed first; refused
   * (`BLOCKED`) once it has any other movement.
   */
  undoInsert: (id: AccountId, version: number) => void;
  /**
   * Calls every live own account as its card is ("Ada", "Ada USD") and answers how many it
   * changed: for a file an earlier version left with the old names of renamed cards. Never run by
   * itself, and only for a host that has no way to name an account: it writes over a name given on
   * purpose. A family's, a household's and a unit's account keep theirs. Run again it writes nothing.
   */
  alignNames: () => number;
  /**
   * Merges two accounts of one contact in one currency: the ledger, the payment days and the
   * members move to the account that stays (its terms stay too), where the two hold the same
   * source (the devir) one movement of both amounts takes their place, and the account is
   * settled oldest first. Movements keep their ids. The host moves the other modules' account
   * columns (`onAccountMerge`, a `TypeError` without it), the account that goes is soft-deleted
   * and `data_merge_map` records it. A stale `mergeVersion` is data's `VERSION_CONFLICT`. Not
   * undone.
   */
  merge: (input: AccountMergeInput) => AccountMergeResult;
};
/** The members of accounts: others answerable for an account's debt. */
type MembersApi = {
  /** An account's live members. */
  list: (accountId: AccountId) => AccountMember[];
  /** The live memberships of a contact in others' accounts. */
  ofContact: (contactId: ContactId) => AccountMember[];
  save: (input: AccountMemberInput) => AccountMember;
  remove: (id: AccountMemberId, version: number) => void;
};
/** The ledger: the service face other modules call (`LedgerService`) and the screens' reads. */
type LedgerApi = LedgerService & {
  post: (input: PostingInput) => Movement;
  /** Posts an opening balance (devir). */
  postOpening: (input: OpeningInput) => Movement;
  movements: (query: MovementQuery) => {
    rows: Movement[];
    total: number;
  };
  /** An account's open items, oldest due first. */
  openItems: (query: {
    accountId: AccountId;
    side?: MovementSide;
  }) => Movement[];
  /**
   * Takes an allocation back with a reversing row; its exchange difference is reversed too.
   * Returns the reversing row.
   */
  unallocate: (allocationId: AllocationId) => Allocation;
  /** A movement's live allocations. */
  allocations: (movementId: MovementId) => Allocation[];
  /** A collection through the cash bridge: the cash entry, a credit and its matches. */
  collect: (input: CashMovementInput) => CashMovementResult;
  /** A payment through the cash bridge: the cash entry, a debit and its matches. */
  pay: (input: CashMovementInput) => CashMovementResult;
  /** The balances of every live account of a contact (the contact-level total). */
  contactBalances: (
    contactId: ContactId,
    options?: {
      asOf?: string;
    }
  ) => Balance[];
  balanceReport: (query?: BalanceReportQuery) => BalanceReportRow[];
  checkRisk: (accountId: AccountId, input?: RiskInput) => RiskCheck;
  /** `checkRisk`, throwing `PartyError` `BLOCKED` (`riskExceeded`) when exceeded and the action is `block`. */
  assertRisk: (accountId: AccountId, input?: RiskInput) => RiskCheck;
  /**
   * How the account pays (ödeme davranışı); today's 12-month figures come from the derived
   * `party_payment_stat`, kept fresh on every ledger write.
   */
  paymentStats: (
    accountId: AccountId,
    options?: PaymentStatsOptions
  ) => PaymentStats;
  /** `paymentStats` of these accounts (default every live one), in the order given. */
  paymentStatsMany: (
    query?: PaymentStatsOptions & {
      accountIds?: readonly AccountId[];
    }
  ) => PaymentStatsRow[];
  /** Recomputes the cached payment figures of these accounts (or all) for today. */
  rebuildPaymentStats: (accountIds?: readonly AccountId[]) => RebuildResult;
  /** What `amount` would close under the rule (a collection's proposal), without writing. */
  previewAllocation: (
    accountId: AccountId,
    amount: Kurus,
    rule?: AllocationPreviewRule
  ) => AllocationPreview;
  /**
   * Takes back a movement's live allocations and matches it again: with the items given (the
   * user's own choice, elle değiştirme) or by the rule.
   */
  reallocate: (
    movementId: MovementId,
    plan: readonly AllocationTarget[] | Omit<AutoAllocateRule, "movementId">
  ) => Allocation[];
  /** How much of each source's live movement is paid (a plan's installments). */
  settlements: (query: SettlementQuery) => SettlementResult;
  /**
   * Sets a source's whole debt on the account (E19, ORTAK §17): posted when missing, replaced
   * (reversal and a new movement, the payment day carried) when its amount, date, label or kind
   * changed, reversed at 0; then the account is settled oldest first, so a lowered debt's freed
   * payment closes the next oldest debt. The same values again change nothing. With `reversedOn` a
   * changed amount is written on that day and the days before keep what was owed.
   */
  setSourceDebt: (input: SourceDebtInput) => SourceDebtResult;
  /**
   * Sets a source's debt on every paying account at once: each as `setSourceDebt` does, and an
   * account that owed for the source and is not among `debts` owes no more. One transaction;
   * answers what happened on each account.
   */
  setSourceDebts: (input: SourceDebtsInput) => Map<AccountId, SourceDebtResult>;
  /**
   * The live debts of a source, one per paying account (a merge of two that paid leaves both), in the order posted: the amount, what
   * is still open of it (0: paid) and its payment day.
   */
  sourceDebts: (key: SourceKey) => OpenDebt[];
  /** `setSourceDebt` at 0: the source was cancelled. */
  removeSourceDebt: (
    key: SourceDebtKey & Pick<SourceDebtInput, "reversedOn">
  ) => SourceDebtResult;
  /**
   * The source's live movement on this account, or null. Of an account another was merged into it is
   * the first of its parts with the amounts of all; each part to pay is a row of `sourceDebts`.
   */
  findSourceDebt: (key: SourceDebtKey) => Movement | null;
  /**
   * The account's opening balance (devir), or null: after a merge the sum of both cards' devirs,
   * each still the row it was written as.
   */
  openingBalance: (accountId: AccountId) => OpeningBalance | null;
  /**
   * Sets the account's opening balance (devir, `Devir` on the statement) as a source's debt. The
   * same total changes nothing; another one replaces every devir with one row.
   */
  setOpeningBalance: (input: OpeningBalanceInput) => SourceDebtResult;
  /** Sets or clears the payment day (vade) of an open debt; answers it judged on today. */
  setDue: (input: SetDueInput) => OpenDebt;
  /** The account's open debts, oldest first (date, then age), judged on `today` (default today). */
  openDebts: (query: { accountId: AccountId; today?: string }) => OpenDebt[];
  /** Matches the account's open credits with its open debits, oldest first; the matches made. */
  settle: (accountId: AccountId) => Allocation[];
  /** The account's state (Güncel borç): balance, open debts, oldest, payment day, overdue days. */
  accountSummary: (
    accountId: AccountId,
    options?: { today?: string }
  ) => AccountSummary;
  /**
   * The account's open debt split by the host's own question about each open debt (in the
   * workshop or handed over, a contract's fee, the devir): the open amounts per answer.
   */
  openByGroup: (
    accountId: AccountId,
    groupOf: (debt: OpenDebt) => string
  ) => Record<string, Kurus>;
  /**
   * What is owed to the company in one currency (Bugün's "Ödenmemiş alacaklar"): every account
   * that owes, and those of them with a debt past its day.
   */
  receivables: (query?: ReceivablesQuery) => Receivables;
  /** The accounts that owe (Borçlular): balance above zero, sorted, searched and paged. */
  debtors: (query?: DebtorQuery) => { rows: DebtorRow[]; total: number };
  /** The customer's statement (Hesap): the live movements with their documents and balance. */
  accountStatement: (query: AccountStatementQuery) => AccountStatement;
};
/** The module's store over the host's data context. */
type PartyStore = {
  contacts: ContactsApi;
  persons: PersonsApi;
  addresses: AddressesApi;
  links: LinksApi;
  tags: TagsApi;
  groups: GroupsApi;
  notes: NotesApi;
  accounts: AccountsApi;
  members: MembersApi;
  ledger: LedgerApi;
  /**
   * Takes a removed customer's or vehicle's debts out of the ledger, with the part of each payment
   * matched with them; the debts that stay are as paid as they were. No undo takes it back. The host removes the
   * accounts' and cards' own rows.
   */
  removeLedger: (input: RemoveLedgerInput) => void;
};

export type {
  AccountsApi,
  AddressesApi,
  AllocationPreviewRule,
  PartyStore,
  ContactsApi,
  EInvoiceStatusInput,
  FindOrCreateResult,
  GroupsApi,
  LedgerApi,
  LinksApi,
  MembersApi,
  NoteInput,
  NoteUpdate,
  NotesApi,
  PersonReplaceResult,
  PersonsApi,
  TagsApi,
};
