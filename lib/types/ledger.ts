import type { Kurus, Rate6 } from "@handijitcom/decimal";

import type {
  ContactId,
  AccountId,
  MovementId,
  AllocationId,
  GroupId,
} from "./ids";
import type { ContactStatus, ContactNote, Account } from "./contact";

/** Borç (debit: the account owes us more) or alacak (credit: we owe the account more). */
type MovementSide = "debit" | "credit";
/**
 * How a movement entered the ledger: posted by a module or the user, an opening balance, the
 * reversal of another movement, or the exchange difference of an allocation.
 */
type MovementOrigin = "post" | "opening" | "reversal" | "fx_difference";
/**
 * What `LedgerService.post` takes (data contract §7.2): the one posting shape every module
 * writes the ledger with (`domain-treasury`, `domain-commercial-document`, `domain-billing-schedule`).
 */
type PostingInput = {
  accountId: AccountId;
  /** `YYYY-MM-DD`. */
  date: string;
  /**
   * The day the debt counts from (its age), when it is written again on a later day in place of one
   * taken back (`reverse(id, { date })`). Not after `date`; default `date`.
   */
  countsFrom?: string;
  /** `YYYY-MM-DD`; left out: from the account's due rule; null: the movement's date. */
  dueDate?: string | null;
  /** One of the store's movement kinds (`invoice`, `collection`, … and the host's own). */
  kind: string;
  side: MovementSide;
  /** In the account's currency's minor unit, above zero. */
  amount: Kurus;
  /**
   * The account currency's lira rate at the moment of the transaction (`Rate6`). Required for
   * an account in another currency; left out for a TRY account.
   */
  rate?: Rate6;
  /** The day the rate is of (`YYYY-MM-DD`), or null. */
  rateDate?: string | null;
  /**
   * The lira value the caller already holds (a cash desk's own amount in lira), so both sides
   * of one transaction have the same value. It may differ from `amount` at `rate` by at most
   * one minor unit of the account's currency; left out, it is `amount` at `rate`.
   */
  amountBase?: Kurus;
  /** The record this movement posts (`treasury.movement`, `commercialdocument.document`, `billingschedule.accrual`). */
  sourceType?: string | null;
  /** Its id (a UUIDv7). A source is posted once while its movement is not reversed. */
  sourceId?: string | null;
  /** The document's number, shown on the statement. */
  reference?: string;
  description?: string;
};
/** A ledger movement. Movements are never edited; a mistake is reversed. */
type Movement = {
  id: MovementId;
  accountId: AccountId;
  /** The account's contact. */
  contactId: ContactId;
  date: string;
  dueDate: string;
  kind: string;
  side: MovementSide;
  /** In `currency`'s minor unit; 0 only for an exchange difference. */
  amount: Kurus;
  /** The account's currency. */
  currency: string;
  rate: Rate6;
  rateDate: string | null;
  /** The amount in kuruş of TRY at the movement's rate. */
  amountBase: Kurus;
  /** What is not yet matched against the other side, in `currency`'s minor unit (derived). */
  openAmount: Kurus;
  sourceType: string | null;
  sourceId: string | null;
  reference: string;
  description: string;
  origin: MovementOrigin;
  /** The movement this one reverses, or null. */
  reversalOf: MovementId | null;
  /** The movement that reversed this one, or null. */
  reversedBy: MovementId | null;
  /**
   * The day a source's debt counts from (its age), when it was set again on a later day
   * (`SourceDebtInput.reversedOn`): `date` is then that later day. Left out otherwise.
   */
  countsFrom?: string;
  /** ISO 8601 UTC. */
  createdAt: string;
  /** The `access` user who posted it, or null. */
  createdBy: string | null;
};
/** A match of a debit with a credit of one account (açık kalem kapama). */
type Allocation = {
  id: AllocationId;
  accountId: AccountId;
  debitId: MovementId;
  creditId: MovementId;
  /** In the account's currency's minor unit. */
  amount: Kurus;
  /** `YYYY-MM-DD`: the later of the two movements' dates. */
  date: string;
  /** The lira value of the matched part of the debit. */
  debitBase: Kurus;
  /** The lira value of the matched part of the credit. */
  creditBase: Kurus;
  /**
   * `creditBase − debitBase`: the exchange difference the allocation posted as a movement
   * (`party.fx_difference`); above zero on a receivable, a debit movement (kur farkı geliri).
   */
  fxDifferenceBase: Kurus;
  /** The allocation this one takes back (an unallocation), or null. */
  reversalOf: AllocationId | null;
  /** The allocation that took this one back, or null. */
  reversedBy: AllocationId | null;
  createdAt: string;
};
/** A part of a credit matched to one debit (or the reverse), when the caller picks the items. */
type AllocationTarget = {
  movementId: MovementId;
  amount: Kurus;
};
/**
 * What an amount left after the overdue items does (fazla ödeme): `not-due` (default) closes
 * the items not yet due too, oldest due first; `advance` leaves it open on the paying movement
 * (an advance, avans) and closes only items past due.
 */
type OverpaymentRule = "not-due" | "advance";
/** How `autoAllocate` matches an account's open items. */
type AutoAllocateRule = {
  /** Only this movement against the other side; default every open credit, oldest first. */
  movementId?: MovementId;
  /** Kinds closed first, in this order (`["invoice", "dues"]`); then the rest. */
  kindPriority?: readonly string[];
  /**
   * Items past due on `asOf` first (önce gecikmiş), each class in the kind priority and due
   * order; default false.
   */
  overdueFirst?: boolean;
  /** Default `not-due`. */
  overpayment?: OverpaymentRule;
  /** The day "past due" is judged on (`YYYY-MM-DD`); default today. */
  asOf?: string;
};
/** What `ledger.previewAllocation` proposes, without writing anything. */
type AllocationPreview = {
  /** The open items the amount would close, in order. */
  targets: AllocationTarget[];
  /** What would be left open on the paying movement (an advance), in the account's currency. */
  left: Kurus;
  /** What the open items of the other side hold together. */
  open: Kurus;
};
/** An account's totals. */
type Balance = {
  accountId: AccountId;
  currency: string;
  debit: Kurus;
  credit: Kurus;
  /** Debit minus credit: above zero, the account owes us. */
  balance: Kurus;
  debitBase: Kurus;
  creditBase: Kurus;
  balanceBase: Kurus;
  /** Open debits past their due date on `asOf`. */
  overdueDebit: Kurus;
  /** Open credits past their due date on `asOf`. */
  overdueCredit: Kurus;
};
/** A statement line: the movement and the balance after it. */
type StatementLine = {
  movement: Movement;
  /** The line's debit in the statement's unit (0 for a credit). */
  debit: Kurus;
  credit: Kurus;
  /** The running balance after this line. */
  balance: Kurus;
};
/** An account's statement (ekstre) for a period. */
type Statement = {
  accountId: AccountId;
  /** The unit of every amount: the account's currency, or TRY when `inBase`. */
  currency: string;
  inBase: boolean;
  from: string | null;
  to: string | null;
  /** The balance before `from`. */
  opening: Kurus;
  lines: StatementLine[];
  debitTotal: Kurus;
  creditTotal: Kurus;
  closing: Kurus;
};
/** One account's open items by age. */
type AgingRow = {
  accountId: AccountId;
  contactId: ContactId;
  /** The account's code. */
  code: string;
  /** The account's name. */
  name: string;
  currency: string;
  /** Not yet due. */
  notDue: Kurus;
  /** One amount per bucket: `1–30`, `31–60`, … and the last open-ended one. */
  buckets: Kurus[];
  total: Kurus;
  /** Days past due of the oldest open item, 0 when nothing is overdue. */
  oldestDays: number;
};
/** An open item with its due state. */
type DueItem = {
  movement: Movement;
  /** The account's code. */
  code: string;
  /** The account's name. */
  name: string;
  /** Days past due on `asOf`; negative: days left. */
  daysOverdue: number;
};
/** The answer of a credit-limit check, in the account's currency. */
type RiskCheck = {
  accountId: AccountId;
  currency: string;
  /** Null: the account has no limit. */
  limit: Kurus | null;
  balance: Kurus;
  /** Balance + open orders + uncleared cheques + the sale being checked. */
  risk: Kurus;
  /** Limit minus risk; null without a limit. */
  available: Kurus | null;
  exceeded: boolean;
  action: "warn" | "approve" | "block";
};
/** The group's figures `paymentStats` falls back on when the account closed too few items. */
type GroupPaymentStats = {
  groupId: GroupId;
  /** Items the group's accounts closed in the window. */
  closedCount: number;
  /** Their median delay in days, or null with none. */
  medianDelayDays: number | null;
  /** Their lira-weighted average delay in days, or null with none. */
  averageDelayDays: number | null;
};
/**
 * How an account pays, from the matched items. A closed item is an invoice (or a debit of the
 * `kinds` asked for) with nothing left open that a paying credit matched (a collection, payment,
 * transfer, import close, cheque or note); it closed on the last day such a credit matched it,
 * and its delay is the days from its due date to then (negative: early). An item a return or an
 * adjustment alone closed was not paid and does not count.
 */
type PaymentStats = {
  /** Lira-weighted days between due date and matching, or null with nothing matched. */
  averageDelayDays: number | null;
  /** Lira-weighted days between date and due date of the debits, or null without any. */
  averageTermDays: number | null;
  /** Items closed in the window (default the last 12 months up to `asOf`). */
  closedCount: number;
  /** The median delay of those items in days (one decimal), or null with none. */
  medianDelayDays: number | null;
  /**
   * The trend over the window's last half (default 6 months): the median delay of the items
   * closed in it minus that of the half before; above zero, the account pays later than it did.
   * Null when either half closed nothing.
   */
  trendDays: number | null;
  /** The day the account last closed an item, or null. */
  lastClosedOn: string | null;
  /**
   * When the account closed fewer than `minClosed` items in the window and its contact is in a
   * group: the group's figures over the same window (cari grubu ortalaması); else null.
   */
  group: GroupPaymentStats | null;
};
/** What `paymentStats` takes. */
type PaymentStatsOptions = {
  /** The window's last day; default today. */
  asOf?: string;
  /** The window in months, an even number from 2 to 120; default 12. */
  months?: number;
  /** Fewer closed items than this falls back on the group; default 5, 0 never does. */
  minClosed?: number;
  /**
   * The debit kinds counted as items; default `["invoice"]` (the invoices
   * closed). Only the default's figures are cached.
   */
  kinds?: readonly string[];
};
/** An account's payment figures in a list (`paymentStatsMany`). */
type PaymentStatsRow = PaymentStats & {
  accountId: AccountId;
};
/** What `ledger.settlements` takes: the records of one type whose movements to read. */
type SettlementQuery = {
  /** The posting module's record type (`billingschedule.accrual`). */
  sourceType: string;
  /** Their ids; at most 5 000. */
  sourceIds: readonly string[];
};
/** How much of a source's live movement is paid (plan bazında ödenen). */
type SourceSettlement = {
  sourceId: string;
  movementId: MovementId;
  accountId: AccountId;
  side: MovementSide;
  /** The account's currency: `amount`, `paid` and `open` are in its minor unit. */
  currency: string;
  /** The movement's amount, in its account's currency. */
  amount: Kurus;
  /** What is matched: amount minus open. */
  paid: Kurus;
  open: Kurus;
  /** The movement's lira value (`amount_base`). */
  amountBase: Kurus;
  /** The lira value of what is matched, at the movement's own rate. */
  paidBase: Kurus;
  /** `amountBase − paidBase`. */
  openBase: Kurus;
  /** The last live allocation's date, or null. */
  lastPaidOn: string | null;
};
/** One currency's totals of a settlement query. */
type SettlementTotal = {
  currency: string;
  amount: Kurus;
  paid: Kurus;
  open: Kurus;
};
/** The settlements of a set of sources and their totals, never adding up two currencies. */
type SettlementResult = {
  /** One row per source that has a live movement, in the order asked. */
  rows: SourceSettlement[];
  /**
   * The rows' one currency, the one `amount`, `paid` and `open` are in; null with no rows or
   * with rows in several currencies, when those three are the lira totals (`amountBase`, …).
   */
  currency: string | null;
  amount: Kurus;
  paid: Kurus;
  open: Kurus;
  /** Each currency's totals, in the order the currencies first appear in the rows. */
  totals: SettlementTotal[];
  /** The lira totals across every row. */
  amountBase: Kurus;
  paidBase: Kurus;
  openBase: Kurus;
};
/** Where a payment promise stands: waiting, kept, or broken (its day passed short of the amount). */
type PromiseStatus = "pending" | "kept" | "broken";
/** What `notes.promises` takes. */
type PromiseQuery = {
  contactId?: ContactId;
  /** First promise day. */
  from?: string;
  /** Last promise day. */
  to?: string;
  /** Only promises in this state. */
  status?: PromiseStatus;
  /** The day the state is judged on; default today. */
  asOf?: string;
  /** The credit kinds that count as paying; default `collection`, `cheque`, `note`, `transfer`. */
  kinds?: readonly string[];
};
/** A payment promise with what was paid toward it. */
type PromiseRow = ContactNote & {
  contactCode: string;
  contactName: string;
  /** The promised amount (`promiseAmount`, 0 when the note gave none). */
  amount: Kurus;
  /**
   * The live credits of `kinds` on the contact's accounts in the promise's currency, from the
   * note's day through the promise day (or `asOf`, when earlier).
   */
  paid: Kurus;
  status: PromiseStatus;
};
/** The cash side in its own currency, when it differs from the account's. */
type CashSide = {
  /** In `currency`'s minor unit. */
  amount: Kurus;
  /** The cash or bank account's currency. */
  currency: string;
  /** `currency`'s lira rate; left out for TRY. */
  rate?: Rate6;
  rateDate?: string | null;
};
/** A cash or bank entry the ledger asks the cash module to write (a collection or a payment). */
type CashEntry = {
  /** `in`: a collection; `out`: a payment. */
  direction: "in" | "out";
  accountId: AccountId;
  contactId: ContactId;
  /** The cash box or bank account (the cash module's id). */
  cashAccountId: string;
  date: string;
  /** In the account's currency: what the ledger posts. */
  amount: Kurus;
  currency: string;
  rate: Rate6;
  rateDate: string | null;
  /** The cash side, when the host gave it (a lira cash desk paying a dollar account). */
  cash: CashSide | null;
  /** Nakit, havale, kredi kartı: the cash module's names. */
  method: string;
  reference: string;
  description: string;
  /** The cash module's questions already answered with yes (its refusals' `details.accept`); left out for none. */
  accept?: readonly string[];
};
/** The cash module's record of an entry: the source the ledger's movement posts. */
type CashRecord = {
  /** `treasury.movement`. */
  sourceType: string;
  sourceId: string;
};
/**
 * The cash and bank module as the ledger sees it (data contract §7.2): owned by this package,
 * implemented by `@handijitcom/domain-treasury`. Called inside the ledger's transaction, so a throw
 * undoes the movement too. `record` writes the cash side and may post the movement itself
 * (`LedgerService.post` with its `treasury.movement` source, the same values); the ledger posts it
 * when it did not.
 */
type CashBridge = {
  record: (entry: CashEntry) => CashRecord;
  /**
   * Takes the cash side back when its movement is reversed through the ledger
   * (`reverse(id, { throughCash: true })`). It may reverse the movement itself
   * (`LedgerService.reverse`); the ledger reverses it when it did not.
   */
  reverse?: (
    record: CashRecord & {
      movementId: MovementId;
      date: string;
      reason: string;
    }
  ) => void;
};
/** What `reverse` takes. */
type ReverseOptions = {
  /**
   * The reversal's date; default today, never before the original's. On a later day the movement
   * stands until then, on the statement too, which shows both rows on their days; on the original's
   * own day the movement never was.
   */
  date?: string;
  /** The reason, the reversal's description; default the original's description. */
  reason?: string;
  /** Also take back the cash side of a `treasury.movement` through the cash bridge. Default false. */
  throughCash?: boolean;
  /**
   * What the reversal opens again is closed by what else the account has open, oldest first: a debt
   * whose payment is taken back by another payment kept as an advance, a payment whose debt is taken
   * back on the next debt. False only when the caller posts the movement again and matches it itself.
   * Default true.
   */
  settle?: boolean;
};
/** What `ledger.postOpening` takes: a posting without a kind or a source. */
type OpeningInput = Omit<PostingInput, "kind" | "sourceType" | "sourceId">;
/** What `ledger.collect` and `ledger.pay` take. */
type CashMovementInput = {
  accountId: AccountId;
  date: string;
  /** In the account's currency. */
  amount: Kurus;
  /** Required for an account in another currency. */
  rate?: Rate6;
  rateDate?: string | null;
  /** The cash box or bank account (the cash module's id). */
  cashAccountId: string;
  /** The cash side in its own currency, when it differs from the account's. */
  cash?: CashSide;
  /** Nakit, havale, kredi kartı: the cash module's names. Default empty. */
  method?: string;
  reference?: string;
  description?: string;
  /**
   * `auto` (default): oldest due first; `oldest`: the account's open credits to its oldest open
   * debits by date (`settle`, the customer account's rule); `none`: leave it open; or the items
   * to close.
   */
  allocate?: "auto" | "oldest" | "none" | readonly AllocationTarget[];
  /**
   * The questions already answered with yes: the words the cash module's refusals carried in
   * `details.accept`. Handed to the cash bridge as they are.
   */
  accept?: readonly string[];
};
/** What `ledger.collect` and `ledger.pay` return. */
type CashMovementResult = {
  movement: Movement;
  /** The cash module's record (the movement's source). */
  cash: CashRecord;
  allocations: Allocation[];
};
/** What `ledger.movements` takes. */
type MovementQuery = {
  accountId: AccountId;
  from?: string;
  to?: string;
  offset?: number;
  /** Default 200, at most 2 000. */
  limit?: number;
};
/** What `ledger.statement` takes. */
type StatementQuery = {
  accountId: AccountId;
  /** Amounts in kuruş of TRY at each movement's rate. Default false. */
  inBase?: boolean;
  /** First day; default the first movement. */
  from?: string;
  /** Last day; default the last movement. */
  to?: string;
};
/** What `ledger.aging` takes. */
type AgingQuery = {
  /** Default today; a past day answers what was open at its end. */
  asOf?: string;
  /** `debit` (default): receivables; `credit`: payables. */
  side?: MovementSide;
  /** Bucket limits in days. Default 30, 60, 90. */
  limits?: readonly number[];
  /** Default every currency. */
  currency?: string;
  /** Default every account. */
  accountIds?: readonly AccountId[];
};
/** What `ledger.dueItems` takes. */
type DueQuery = {
  /** Default today. */
  asOf?: string;
  /** First due day. */
  from?: string;
  /** Last due day. */
  to?: string;
  /** Default both sides. */
  side?: MovementSide;
  accountId?: AccountId;
  contactId?: ContactId;
  /** Only items past due on `asOf`. Default false. */
  overdueOnly?: boolean;
  offset?: number;
  /** Default 200, at most 2 000. */
  limit?: number;
};
/** A row of the balance report. */
type BalanceReportRow = Balance & {
  contactId: ContactId;
  /** The account's code and name. */
  code: string;
  name: string;
};
/** What `ledger.balanceReport` takes. */
type BalanceReportQuery = {
  /** Default today; a past day answers the balances at its end. */
  asOf?: string;
  /** Default every currency. */
  currency?: string;
  /** Leave out settled balances. Default true. */
  nonZeroOnly?: boolean;
  /** `customer` includes `both`; so does `supplier`. Default `all`. */
  kind?: "all" | "customer" | "supplier";
  /** Default `all`. */
  status?: ContactStatus | "all";
};
/** What `ledger.checkRisk` adds to the balance, in the account's currency. */
type RiskInput = {
  /** The sale being checked. Default 0. */
  amount?: Kurus;
  /** Open orders (the document module's figure). Default 0. */
  openOrders?: Kurus;
  /** The account's cheques and notes not yet cleared (the cash module's figure). Default 0. */
  chequeRisk?: Kurus;
};
/** What `rebuildBalances` did. */
type RebuildResult = {
  /** Movements read. */
  checked: number;
  /** Balances and open items corrected. */
  fixed: number;
};
/**
 * The ledger's service face (data contract §7.2, `LedgerService`): what other modules call, in
 * the same database transaction as their own write. A module never writes the ledger's tables
 * with SQL.
 */
type LedgerService = {
  /** Posts a movement; a source already posted returns its movement (`CONFLICT` if it differs). */
  post: (input: PostingInput) => Movement;
  /**
   * Posts the opposite movement and takes back the original's allocations; what they had closed is
   * settled again with what the account still has open (`ReverseOptions.settle`).
   */
  reverse: (movementId: MovementId, options?: ReverseOptions) => Movement;
  /** Matches a debit with a credit of one account; default the most both still have open. */
  allocate: (
    debitId: MovementId,
    creditId: MovementId,
    amount?: Kurus
  ) => Allocation;
  /** Matches an account's open items: kind priority, then the oldest due date first. */
  autoAllocate: (accountId: AccountId, rule?: AutoAllocateRule) => Allocation[];
  /** The live movement posting a source, or null. */
  findBySource: (sourceType: string, sourceId: string) => Movement | null;
  get: (movementId: MovementId) => Movement | null;
  /** The account, for its currency and terms. */
  account: (accountId: AccountId) => Account | null;
  /**
   * An account's totals and what is past due; with a past `asOf`, as they stood at the end of that
   * day (the closing of `statement({ to: asOf })`).
   */
  balance: (
    accountId: AccountId,
    options?: {
      asOf?: string;
    }
  ) => Balance;
  statement: (query: StatementQuery) => Statement;
  aging: (query?: AgingQuery) => AgingRow[];
  dueItems: (query?: DueQuery) => {
    rows: DueItem[];
    total: number;
  };
  /** Recomputes balances and open items from the movements (of these accounts, or all). */
  rebuildBalances: (accountIds?: readonly AccountId[]) => RebuildResult;
};

/** A part of a debt due on a day of its own (taksit). */
type DuePart = {
  /** `YYYY-MM-DD`, not before the debt's date. */
  readonly dueOn: string;
  /** Above zero, in the account's currency's minor unit. */
  readonly amount: Kurus;
};
/** A part of a debt as it stands: what is paid of the debt closed the earliest days first. */
type DebtPart = DuePart & {
  readonly openAmount: Kurus;
  /** Some of it is open and its day is before today. */
  readonly overdue: boolean;
  readonly overdueDays: number;
};
/**
 * What `ledger.setSourceDebt` takes (E19, ORTAK §17): the debt a record (a work order, a
 * ticket, a sale) owes on one account, set again whenever the record changes. One live movement
 * per source per account.
 */
type SourceDebtInput = {
  accountId: AccountId;
  /** The record's type (`workorder.work_order`). */
  sourceType: string;
  /** Its UUIDv7. */
  sourceId: string;
  /** The whole debt now, in the account's currency's minor unit; 0 removes the debt. */
  amount: Kurus;
  /** `YYYY-MM-DD`: the day the debt counts from (its age). */
  date: string;
  /** The document's label on the statement (`İE-000123`); default the kind's name. */
  reference?: string;
  description?: string;
  /** A debit movement kind; default `charge`. */
  kind?: string;
  /**
   * The payment day (vade): a date sets it, null clears it, left out keeps it. Of a debt due in
   * parts whose amount changes, the days stay and the difference is the last part's.
   */
  dueOn?: string | null;
  /**
   * The parts the debt is due in, in place of `dueOn`: together exactly `amount`. Those of one day
   * are put together. Not read when `amount` is 0.
   */
  dueParts?: readonly DuePart[];
  /**
   * The day a change of the amount (or its removal) is written on: what was owed on the days before
   * stays as it was, and the debt keeps its age and its due date. Before the debt's own day it is
   * that day. Default: the debt is set as if it had always been so.
   */
  reversedOn?: string;
  /** Required for an account in another currency, as `post` takes it. */
  rate?: Rate6;
  rateDate?: string | null;
};
/** What `ledger.setOpeningBalance` takes: the account's one opening balance (devir). */
type OpeningBalanceInput = {
  accountId: AccountId;
  date: string;
  /** 0 removes the opening balance. */
  amount: Kurus;
  /** `debit` (default): the customer owed this before (önceki borcu); `credit`: we owed them. */
  side?: MovementSide;
  description?: string;
  /** The payment day of an opening debt, as `SourceDebtInput.dueOn`. */
  dueOn?: string | null;
  /** The parts an opening debt is due in, as `SourceDebtInput.dueParts`. */
  dueParts?: readonly DuePart[];
  /** The day a correction (or the removal) is written on, as `SourceDebtInput.reversedOn`. */
  reversedOn?: string;
  rate?: Rate6;
  rateDate?: string | null;
};
/** What `ledger.openingBalance` answers: an account's devirs together, a merged card's among them. */
type OpeningBalance = {
  amount: Kurus;
  /** `debit`: owed to us (önceki borcu); `credit`: owed by us. */
  side: MovementSide;
  /** The account's own devir's day (the first one's, corrected since or not) and rate. */
  date: string;
  rate: Rate6;
  rateDate: string | null;
};
/** What setting a source's debt (or the opening balance) did. */
type SourceDebtResult = {
  /** `none`: the same values were set again; only the payment day may have changed. */
  change: "created" | "changed" | "removed" | "none";
  /** The live movement now, or null when removed (or never there). */
  movement: Movement | null;
  /** The live movement before, or null when created. */
  previous: Movement | null;
  /** The matches the account's settling made (`ledger.settle`). */
  allocations: Allocation[];
};
/** What `ledger.findSourceDebt` takes. */
type SourceDebtKey = {
  accountId: AccountId;
  sourceType: string;
  sourceId: string;
};
/** One payer's part of `ledger.setSourceDebts`, when its amount alone does not say it all. */
type SourceDebtShare = Pick<
  SourceDebtInput,
  "amount" | "dueOn" | "dueParts" | "rate" | "rateDate"
>;
/**
 * What `ledger.setSourceDebts` takes: every payer of a record at once (a work order the customer
 * and the insurance share, a client and an institution). An account that owed for the source and
 * is not among `debts` owes no more.
 */
type SourceDebtsInput = Omit<
  SourceDebtInput,
  "accountId" | "amount" | "dueOn" | "dueParts" | "rate" | "rateDate"
> & {
  /** Each paying account's whole debt now; 0 removes it, an empty map removes every one. */
  debts: ReadonlyMap<AccountId, Kurus | SourceDebtShare>;
};
/** What `ledger.sourceDebts` takes: a record, on whichever accounts it is owed. */
type SourceKey = Omit<SourceDebtKey, "accountId">;
/**
 * The day a debt counts as late from: `agreed` (default), the payment day given to that debt
 * (vade, `setDue`), a debt without one never late (ORTAK §17); `terms`, that day or else the due
 * date the account's own due rule gave the movement (bookkeeping, wholesale).
 */
type DueBasis = "agreed" | "terms";
/** What `ledger.receivables` takes. */
type ReceivablesQuery = {
  /** The day overdue is judged on; default today. */
  today?: string;
  /** Amounts add up in one currency only; default `TRY`. */
  currency?: string;
  /** Default `agreed`. */
  dueBy?: DueBasis;
};
/** What is owed to the company in one currency (ödenmemiş alacaklar). */
type Receivables = {
  /** The accounts that owe. */
  count: number;
  /** Their balances together. */
  amount: Kurus;
  /** Those with a debt past its day: how many, and their whole balances. */
  overdue: { count: number; amount: Kurus };
};
/** What `ledger.setDue` takes. */
type SetDueInput = {
  /** An open debit of the account. */
  movementId: MovementId;
  /** The payment day's `dueVersion`, for the optimistic lock; left out: the current one. */
  version?: number;
} & (
  | {
      /** `YYYY-MM-DD`, not before the debt's date; null clears it, its parts too. */
      dueOn: string | null;
      parts?: undefined;
    }
  | {
      /** The parts it is due in: together exactly the debt's amount, what is paid of it too. */
      parts: readonly DuePart[];
      dueOn?: undefined;
    }
);
/** An open debt with its payment day (vade), judged on `today`. */
type OpenDebt = {
  movement: Movement;
  /**
   * The agreed payment day, or null: none agreed, never overdue. Of a debt due in parts, the day of
   * the first part not paid yet (the last one's when all are).
   */
  dueOn: string | null;
  /** The payment day's version (`setDue`'s lock), or null. */
  dueVersion: number | null;
  /** `dueOn` is before today. */
  overdue: boolean;
  /** Days from `dueOn` to today when overdue, else 0. */
  overdueDays: number;
  /** What is open of it past its day: of a debt due in parts, of those parts alone. */
  overdueAmount: Kurus;
  /** What it is due in, in the order of the days: one part on `dueOn` alone, none without a day. */
  parts: DebtPart[];
};
/** An account's state for the customer page and the work order's side card (Güncel borç). */
type AccountSummary = {
  accountId: AccountId;
  currency: string;
  /** Debit minus credit: above zero the customer owes (Borcu), below we owe (Alacaklı). */
  balance: Kurus;
  /** The open debts' count. */
  openItems: number;
  /** What the open debts hold together. */
  openAmount: Kurus;
  /** The oldest open debt's date, or null. */
  oldestOpenDate: string | null;
  /** The earliest payment day among the open debts, or null. */
  dueDate: string | null;
  /** Days `dueDate` is past on today, 0 when not past. */
  overdueDays: number;
  /**
   * What is still open of the debts (or their parts) whose payment day is past on today: above zero exactly when
   * `overdueDays` is. More than `balance` when a payment not matched yet waits beside them.
   */
  overdueAmount: Kurus;
};
/** What `ledger.debtors` takes. */
type DebtorQuery = {
  /** The day overdue is judged on; default today. */
  today?: string;
  /** Words matched against the contact's name, code, tax number and phone. */
  search?: string;
  /** Default every currency (each row's amounts are in its own). */
  currency?: string;
  /** Only accounts with a payment day past on today. Default false. */
  overdueOnly?: boolean;
  /** The day a debt is late from. Default `agreed`. */
  dueBy?: DueBasis;
  /** Default `balance`. `overdue` orders by the earliest payment day. */
  sort?: "balance" | "name" | "oldest" | "due" | "overdue";
  /** Default `desc` for `balance` and `overdue` (most first), else `asc`. */
  direction?: "asc" | "desc";
  offset?: number;
  /** Default 200, at most 2 000. */
  limit?: number;
};
/** A row of the debtors list (Borçlular). */
type DebtorRow = {
  accountId: AccountId;
  contactId: ContactId;
  /** The contact's name. */
  name: string;
  /** The account's code. */
  code: string;
  currency: string;
  /** Above zero. */
  balance: Kurus;
  oldestOpenDate: string | null;
  dueDate: string | null;
  overdueDays: number;
  /** What is still open of the debts past the day `dueBy` reads; `overdueDays` is of the oldest. */
  overdueAmount: Kurus;
};
/** What `ledger.accountStatement` takes. */
type AccountStatementQuery = {
  accountId: AccountId;
  /** First day; default the first movement. */
  from?: string;
  /** Last day; default the last movement. */
  to?: string;
  /**
   * Also shows a record cancelled for good: its last movement and what took it back, each a row
   * on its own day. A movement a changed amount replaced is not shown. Default false.
   */
  cancelled?: boolean;
};
/** A row of the customer's statement (Hesap): one live movement, a link to its document. */
type AccountStatementRow = {
  /** The movement's id. */
  id: MovementId;
  date: string;
  kind: string;
  /** The record the row opens: the movement's source type, or `party.movement` without one. */
  documentType: string;
  /** The source's id, or the movement's. */
  documentId: string;
  /** The movement's reference, or its kind's name (`Devir`, `Tahsilat`). */
  documentLabel: string;
  /** 1.28: what was written on the movement; absent when nothing was. */
  description?: string;
  /** The row takes another back on a later day (a collection cancelled since); absent otherwise. */
  isReversal?: true;
  /** With `cancelled`: the row's record was cancelled for good, nothing of it stands. */
  isCancelled?: true;
  debit: Kurus;
  credit: Kurus;
  /** Debit-positive, after this row. */
  runningBalance: Kurus;
  /**
   * When the row's source was first written to the account (ISO 8601 UTC): its place among the
   * day's rows, kept when the debt is set again.
   */
  postedAt: string;
};
/**
 * The customer's statement (hesap dökümü): the live movements only (a debt set again shows its
 * current amount once; a reversed movement and its reversal are left out), in the account's
 * currency; with `cancelled`, a cancelled record and its cancelling too. A debt changed on a day of its own (`reversedOn`) shows as it was, then the difference
 * on that day.
 */
type AccountStatement = {
  accountId: AccountId;
  currency: string;
  from: string | null;
  to: string | null;
  /** The balance before `from` (the opening line), 0 without `from`. */
  opening: Kurus;
  rows: AccountStatementRow[];
  debitTotal: Kurus;
  creditTotal: Kurus;
  /** The balance after the last row. */
  closing: Kurus;
};
/**
 * What the ledger tells `onEvent` (and writes to the journal as an audit event) inside the
 * write's transaction.
 */
type PartyLedgerEvent =
  | {
      /** A source's debt (or the opening balance) was posted. */
      readonly type: "party.debt.created";
      readonly movement: Movement;
    }
  | {
      /** Its amount, date, label or kind was set again: the movement was replaced. */
      readonly type: "party.debt.changed";
      readonly movement: Movement;
      readonly previous: Movement;
    }
  | {
      /** Its amount reached 0 or the source was cancelled: the movement was reversed. */
      readonly type: "party.debt.removed";
      readonly previous: Movement;
    }
  | {
      readonly type: "party.due.set";
      readonly movementId: MovementId;
      readonly accountId: AccountId;
      /** The first day, of a debt due in parts. */
      readonly dueOn: string;
      readonly parts?: readonly DuePart[];
    }
  | {
      readonly type: "party.due.cleared";
      readonly movementId: MovementId;
      readonly accountId: AccountId;
    }
  | {
      /** Open credits matched to the oldest open debts (`settle`). */
      readonly type: "party.account.settled";
      readonly accountId: AccountId;
      readonly allocations: readonly Allocation[];
    };

/** A due rule in words ("30 gün vadeli", "Peşin"). */

export type {
  DebtPart,
  DuePart,
  AccountStatement,
  AccountStatementQuery,
  AccountStatementRow,
  AccountSummary,
  DueBasis,
  Receivables,
  ReceivablesQuery,
  SourceDebtShare,
  SourceDebtsInput,
  SourceKey,
  DebtorQuery,
  DebtorRow,
  OpenDebt,
  OpeningBalance,
  OpeningBalanceInput,
  PartyLedgerEvent,
  SetDueInput,
  SourceDebtInput,
  SourceDebtKey,
  SourceDebtResult,
  AgingQuery,
  AgingRow,
  Allocation,
  AllocationPreview,
  AllocationTarget,
  AutoAllocateRule,
  Balance,
  BalanceReportQuery,
  BalanceReportRow,
  LedgerService,
  PostingInput,
  CashBridge,
  CashEntry,
  CashMovementInput,
  CashMovementResult,
  CashRecord,
  CashSide,
  DueItem,
  DueQuery,
  GroupPaymentStats,
  Movement,
  MovementOrigin,
  MovementQuery,
  MovementSide,
  OpeningInput,
  OverpaymentRule,
  PaymentStats,
  PaymentStatsOptions,
  PaymentStatsRow,
  PromiseQuery,
  PromiseRow,
  PromiseStatus,
  RebuildResult,
  ReverseOptions,
  RiskCheck,
  RiskInput,
  SettlementQuery,
  SettlementResult,
  SettlementTotal,
  SourceSettlement,
  Statement,
  StatementLine,
  StatementQuery,
};
