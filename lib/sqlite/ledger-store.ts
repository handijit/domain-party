import { daysUntil, fillText, formatMoney } from "@handijitcom/app-kit";
import { isCalendarDate, isId, newId } from "@handijitcom/data";
import type { SqlValue } from "@handijitcom/data/sqlite";
import {
  asKurus,
  BASE_CURRENCY,
  BASE_RATE,
  toBase,
} from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import {
  ageItems,
  buildStatement,
  PARTY_RECORD_TYPES,
  partyError,
  computeDueDate,
  DEFAULT_AGING_BUCKETS,
  isMovementKindName,
  isValidAgingBuckets,
  planAllocation,
  SETTLING_KINDS,
  UNDUE_KINDS,
  weightedAverageDays,
  openItemsOnSql,
} from "@handijitcom/domain-party";
import type {
  Account,
  DueRule,
  AccountId,
  AgingQuery,
  AgingRow,
  Allocation,
  AllocationId,
  AllocationPreview,
  AllocationTarget,
  AutoAllocateRule,
  Balance,
  BalanceReportQuery,
  BalanceReportRow,
  PostingInput,
  CashMovementInput,
  CashMovementResult,
  CashRecord,
  ContactId,
  DueItem,
  DueQuery,
  FieldIssue,
  GroupId,
  GroupPaymentStats,
  Movement,
  MovementId,
  MovementOrigin,
  MovementQuery,
  MovementSide,
  OpenItem,
  OpeningInput,
  PaymentStats,
  PaymentStatsOptions,
  PaymentStatsRow,
  RebuildResult,
  ReverseOptions,
  RiskCheck,
  RiskInput,
  SettlementQuery,
  SettlementResult,
  SourceSettlement,
  Statement,
  StatementQuery,
} from "@handijitcom/domain-party";
import { currencyLabelOf, minorUnitOf } from "@handijitcom/tr-codes";

import { baseAmountOf, baseShareOf, isBaseOf } from "./base-amount";
import { invalid } from "./account-store";
import { createDebtLedger } from "./debt-ledger";
import type { DebtLedger } from "./debt-ledger";
import type { StoreContext } from "./context";
import type { Readers } from "./readers";
import {
  type AllocationRow,
  clamp,
  MOVEMENT_SELECT,
  type MovementRow,
  offsetOf,
  toAllocation,
  toMovement,
} from "./rows";
import { type ClosedItem, summarizeClosed } from "./payment-stats";
import type { AllocationPreviewRule, LedgerApi } from "./store-types";

/** A record type: `<short name>.<entity>` (catalog §2.6), as a polymorphic reference names it. */
const RECORD_TYPE = /^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/;
const SETTLING = new Set(SETTLING_KINDS);
/** The SQL condition that leaves out what falls due on no day: an advance, a paper, a return. */
const fallsDue = (row: "m" | "o"): string =>
  `${row}.kind NOT IN (${UNDUE_KINDS.map((kind) => `'${kind}'`).join(", ")})`;
/** An open item: what is open, and what a list of open items reads of its movement. */
const OPEN_ITEM_COLUMNS = [
  "movement_id",
  "account_id",
  "currency",
  "open_amount",
  "side",
  "date",
  "due_date",
  "kind",
] as const;
type OpenItemRow = Readonly<
  Record<Exclude<(typeof OPEN_ITEM_COLUMNS)[number], "open_amount">, string>
> & { readonly open_amount: number };
const OPEN_ITEM_INSERT = `INSERT INTO party_open_item (${OPEN_ITEM_COLUMNS.join(", ")})
  VALUES (${OPEN_ITEM_COLUMNS.map(() => "?").join(", ")})`;
const LIVE_ALLOCATION = "reversal_of IS NULL AND reversed_by IS NULL";
/**
 * The credit kinds that pay an item off for the payment figures: the settling ones (collection,
 * payment, transfer, an import close) and a cheque or note taken in payment. A return, an
 * adjustment or an exchange difference closes an item without paying it.
 */
const PAYING_CREDIT_KINDS: readonly string[] = [
  ...SETTLING_KINDS,
  "cheque",
  "note",
];
const PAYING_CREDIT_SQL = PAYING_CREDIT_KINDS.map((kind) => `'${kind}'`).join(
  ", "
);
/** The debit kinds `paymentStats` counts as items unless asked for others: invoices. */
const STAT_ITEM_KINDS: readonly string[] = ["invoice"];

const opposite = (side: MovementSide): MovementSide =>
  side === "debit" ? "credit" : "debit";

/** A movement's settled fields, ready to insert. */
export type Prepared = {
  account: Account;
  date: string;
  dueDate: string;
  kind: string;
  side: MovementSide;
  amount: Kurus;
  rate: Rate6;
  rateDate: string | null;
  amountBase: Kurus;
  sourceType: string | null;
  sourceId: string | null;
  reference: string;
  description: string;
  /** The day a debt set again on a later day counts from; also on the reversal it left. */
  countsFrom?: string | null;
};

/** A row of `party_payment_stat`: the figures in tenths of a day. */
type StatRow = {
  account_id: string;
  as_of: string;
  closed_count: number;
  average_delay_tenths: number | null;
  average_term_tenths: number | null;
  median_delay_tenths: number | null;
  trend_tenths: number | null;
  last_closed_on: string | null;
};

/** The cached figures (`paymentStats` without the group's), as stored. */
type OwnStats = Omit<PaymentStats, "group">;

const toTenths = (days: number | null): number | null =>
  days === null ? null : Math.round(days * 10);
const fromTenths = (tenths: number | null): number | null =>
  tenths === null ? null : tenths / 10;

/** The window of the cached figures, in months. */
const STAT_MONTHS = 12;

type BalanceRow = {
  account_id: string;
  currency: string;
  debit: number;
  credit: number;
  debit_base: number;
  credit_base: number;
};

/** The ledger, and the steps the store's other parts reuse inside their own transaction. */
type LedgerStore = {
  ledger: LedgerApi;
  core: {
    settleAccount: DebtLedger["settleAccount"];
    /** Takes a match back; its exchange difference goes on `differenceOn` (default its own day). */
    unallocate: (allocationId: AllocationId, differenceOn?: string) => void;
  };
};

const createLedgerStore = (
  ctx: StoreContext,
  readers: Readers
): LedgerStore => {
  const { get, all, run, texts, stores } = ctx;
  const errors = texts.errors;
  const { getAccount, requireAccount } = readers;
  /** Movements whose reversal went out through the cash bridge and is not back yet. */
  const reversingThroughCash = new Set<string>();

  const getMovement = (id: MovementId): Movement | null => {
    const row = get<MovementRow>(`${MOVEMENT_SELECT} WHERE m.id = ?`, id);
    return row === undefined ? null : toMovement(row);
  };

  const requireMovement = (id: MovementId): Movement => {
    const movement = getMovement(id);
    if (movement === null) throw partyError(texts, "movementNotFound");
    return movement;
  };

  const findBySource = (
    sourceType: string,
    sourceId: string
  ): Movement | null => {
    const row = get<MovementRow>(
      `${MOVEMENT_SELECT} WHERE m.source_type = ? AND m.source_id = ?
         AND m.reversal_of IS NULL AND m.reversed_by IS NULL
       ORDER BY m.created_at, m.id LIMIT 1`,
      sourceType,
      sourceId
    );
    return row === undefined ? null : toMovement(row);
  };

  // --------------------------------------------------------------- derived: balances ---
  /** Every ledger write leaves the account's cached payment figures stale: they go. */
  const dropStats = (accountId: string): void => {
    run("DELETE FROM party_payment_stat WHERE account_id = ?", accountId);
  };

  const addToBalance = (
    account: Account,
    side: MovementSide,
    amount: number,
    amountBase: number
  ): void => {
    run(
      `INSERT INTO party_balance (account_id, currency, debit, credit, debit_base, credit_base)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id) DO UPDATE SET
         debit = debit + excluded.debit, credit = credit + excluded.credit,
         debit_base = debit_base + excluded.debit_base, credit_base = credit_base + excluded.credit_base`,
      account.id,
      account.currency,
      side === "debit" ? amount : 0,
      side === "credit" ? amount : 0,
      side === "debit" ? amountBase : 0,
      side === "credit" ? amountBase : 0
    );
  };

  /** Moves a movement's open amount by `delta`; a row at zero is dropped. */
  const moveOpen = (movement: Movement, delta: number): void => {
    const open = movement.openAmount + delta;
    if (open > 0)
      run(
        `${OPEN_ITEM_INSERT}
         ON CONFLICT (movement_id) DO UPDATE SET open_amount = excluded.open_amount`,
        movement.id,
        movement.accountId,
        movement.currency,
        open,
        movement.side,
        movement.countsFrom ?? movement.date,
        movement.dueDate,
        movement.kind
      );
    else run("DELETE FROM party_open_item WHERE movement_id = ?", movement.id);
  };

  // ----------------------------------------------------------------------------- post ---
  /** Checks a posting against the rules and the account, and settles its defaults. */
  /** The account's due date of a movement; one past the calendar's end is a date to correct. */
  const dueDateUnder = (date: string, rule: DueRule | null): string => {
    try {
      return computeDueDate(date, rule);
    } catch {
      throw invalid([{ field: "date", message: errors.dateInvalid }]);
    }
  };

  /** A source's type and id: both or neither, a record type and a UUIDv7 (a caller's mistake). */
  const checkSource = (
    sourceType: string | null,
    sourceId: string | null
  ): void => {
    if ((sourceType === null) !== (sourceId === null))
      throw new TypeError("ledger: pass sourceType and sourceId together");
    if (sourceType !== null && !RECORD_TYPE.test(sourceType))
      throw new TypeError(
        `ledger: sourceType must be a record type such as "treasury.movement", received ${JSON.stringify(sourceType)}`
      );
    if (sourceId !== null && !isId(sourceId))
      throw new TypeError(
        `ledger: sourceId must be the record's UUIDv7, received ${JSON.stringify(sourceId)}`
      );
  };

  const prepare = (input: PostingInput): Prepared => {
    if (!ctx.kinds.has(input.kind))
      throw new TypeError(
        `ledger: unknown movement kind ${JSON.stringify(input.kind)}; add it to createPartyStore's kinds`
      );
    if (input.side !== "debit" && input.side !== "credit")
      throw new TypeError(
        `ledger: side must be "debit" or "credit", received ${JSON.stringify(input.side)}`
      );
    const sourceType = input.sourceType ?? null;
    const sourceId = input.sourceId ?? null;
    checkSource(sourceType, sourceId);
    const account = requireAccount(input.accountId);
    const foreign = account.currency !== BASE_CURRENCY;
    const issues: FieldIssue[] = [];
    if (!isCalendarDate(input.date))
      issues.push({ field: "date", message: errors.dateInvalid });
    if (
      input.dueDate !== undefined &&
      input.dueDate !== null &&
      !isCalendarDate(input.dueDate)
    )
      issues.push({ field: "dueDate", message: errors.dateInvalid });
    if (
      input.countsFrom !== undefined &&
      (!isCalendarDate(input.countsFrom) || input.countsFrom > input.date)
    )
      issues.push({ field: "countsFrom", message: errors.dateInvalid });
    if (!(Number.isSafeInteger(input.amount) && input.amount > 0))
      issues.push({ field: "amount", message: errors.amountInvalid });
    if (foreign && input.rate === undefined)
      issues.push({
        field: "rate",
        message: fillText(errors.rateRequired, {
          currency: currencyLabelOf(account.currency),
        }),
      });
    else if (
      foreign &&
      !(Number.isSafeInteger(input.rate) && (input.rate as number) > 0)
    )
      issues.push({ field: "rate", message: errors.rateInvalid });
    if (
      input.rateDate !== undefined &&
      input.rateDate !== null &&
      !isCalendarDate(input.rateDate)
    )
      issues.push({ field: "rateDate", message: errors.dateInvalid });
    if (issues.length > 0) throw invalid(issues);
    const rate = foreign ? (input.rate as Rate6) : BASE_RATE;
    const exact = baseAmountOf(input.amount, account.currency, rate);
    if (
      input.amountBase !== undefined &&
      !(
        Number.isSafeInteger(input.amountBase) &&
        isBaseOf(input.amountBase, input.amount, account.currency, rate)
      )
    )
      throw invalid([
        { field: "amountBase", message: errors.amountBaseInvalid },
      ]);
    const dueDate =
      input.dueDate === undefined
        ? SETTLING.has(input.kind)
          ? input.date
          : dueDateUnder(input.date, account.dueRule)
        : (input.dueDate ?? input.date);
    return {
      account,
      date: input.date,
      dueDate,
      kind: input.kind,
      side: input.side,
      amount: input.amount,
      rate,
      rateDate: foreign ? (input.rateDate ?? null) : null,
      amountBase: input.amountBase ?? exact,
      sourceType,
      sourceId,
      reference: (input.reference ?? "").trim(),
      description: (input.description ?? "").trim(),
      countsFrom:
        input.countsFrom === input.date ? null : (input.countsFrom ?? null),
    };
  };

  const insert = (
    movement: Prepared,
    origin: MovementOrigin,
    reversalOf: MovementId | null = null
  ): Movement => {
    const row = stores.movement.insert({
      account_id: movement.account.id,
      date: movement.date,
      due_date: movement.dueDate,
      kind: movement.kind,
      side: movement.side,
      amount: movement.amount,
      currency: movement.account.currency,
      rate: movement.rate,
      rate_date: movement.rateDate,
      amount_base: movement.amountBase,
      source_type: movement.sourceType,
      source_id: movement.sourceId,
      reference: movement.reference,
      description: movement.description,
      origin,
      reversal_of: reversalOf,
      reversed_by: null,
      counts_from: movement.countsFrom ?? null,
      created_by: ctx.actor(),
    });
    addToBalance(
      movement.account,
      movement.side,
      movement.amount,
      movement.amountBase
    );
    dropStats(movement.account.id);
    const inserted = getMovement(row.id as MovementId) as Movement;
    if (origin !== "reversal" && movement.amount > 0)
      moveOpen(inserted, movement.amount);
    return getMovement(inserted.id) as Movement;
  };

  const postWith = (input: PostingInput, origin: MovementOrigin): Movement =>
    ctx.transaction(() => {
      const prepared = prepare(input);
      if (prepared.sourceType !== null) {
        const posted = findBySource(
          prepared.sourceType,
          prepared.sourceId as string
        );
        if (posted !== null) {
          const same =
            posted.accountId === prepared.account.id &&
            posted.side === prepared.side &&
            posted.amount === prepared.amount &&
            posted.amountBase === prepared.amountBase;
          if (same) return posted;
          throw partyError(texts, "sourceConflict");
        }
      }
      return insert(prepared, origin);
    });

  const post = (input: PostingInput): Movement => postWith(input, "post");

  const postOpening = (input: OpeningInput): Movement =>
    postWith({ ...input, kind: "opening" }, "opening");

  // ------------------------------------------------------------------------ allocation ---
  const liveAllocationRows = (movementId: MovementId): AllocationRow[] =>
    all<AllocationRow>(
      `SELECT * FROM party_allocation WHERE (debit_id = ? OR credit_id = ?) AND ${LIVE_ALLOCATION}
       ORDER BY created_at, id`,
      movementId,
      movementId
    );

  const matchedBaseOf = (movement: Movement): number =>
    (
      get<{ total: number }>(
        `SELECT COALESCE(SUM(CASE WHEN debit_id = ? THEN debit_base ELSE credit_base END), 0) AS total
         FROM party_allocation WHERE (debit_id = ? OR credit_id = ?) AND ${LIVE_ALLOCATION}`,
        movement.id,
        movement.id,
        movement.id
      ) as { total: number }
    ).total;

  const shareOf = (movement: Movement, take: Kurus): Kurus =>
    baseShareOf({
      amount: movement.amount,
      amountBase: movement.amountBase,
      matched: asKurus(movement.amount - movement.openAmount),
      matchedBase: asKurus(matchedBaseOf(movement)),
      take,
    });

  /**
   * The day a match is in force from: the later movement's, and never before a match it takes the
   * place of had ended (a payment cancelled later had paid the debt until then).
   */
  const matchDayOf = (debit: Movement, credit: Movement): string =>
    (
      get<{ day: string }>(
        `SELECT MAX(?, ?, COALESCE((SELECT MAX(e.date) FROM party_allocation al
           JOIN party_allocation e ON e.id = al.reversed_by AND e.date > al.date
           WHERE al.debit_id IN (?, ?) OR al.credit_id IN (?, ?)), '')) AS day`,
        debit.date,
        credit.date,
        debit.id,
        credit.id,
        debit.id,
        credit.id
      ) as { day: string }
    ).day;

  const allocate = (
    debitId: MovementId,
    creditId: MovementId,
    amount?: Kurus,
    /** The day of the exchange difference; default the later movement's. */
    differenceOn?: string
  ): Allocation =>
    ctx.transaction(() => {
      const debit = requireMovement(debitId);
      const credit = requireMovement(creditId);
      if (
        debit.side !== "debit" ||
        credit.side !== "credit" ||
        debit.accountId !== credit.accountId
      )
        throw partyError(texts, "allocationMismatch");
      if (
        debit.reversalOf !== null ||
        debit.reversedBy !== null ||
        credit.reversalOf !== null ||
        credit.reversedBy !== null
      )
        throw partyError(texts, "allocationClosed");
      const take = amount ?? Math.min(debit.openAmount, credit.openAmount);
      if (!(Number.isSafeInteger(take) && take > 0))
        throw invalid([{ field: "amount", message: errors.amountInvalid }]);
      if (take > debit.openAmount || take > credit.openAmount)
        throw invalid([{ field: "amount", message: errors.allocationExceeds }]);
      const debitBase = shareOf(debit, take as Kurus);
      const creditBase = shareOf(credit, take as Kurus);
      const id = newId<"party.allocation">();
      const date = matchDayOf(debit, credit);
      stores.allocation.insert({
        id,
        account_id: debit.accountId,
        debit_id: debit.id,
        credit_id: credit.id,
        amount: take,
        date,
        debit_base: debitBase,
        credit_base: creditBase,
        reversal_of: null,
        reversed_by: null,
        created_by: ctx.actor(),
      });
      moveOpen(debit, -take);
      moveOpen(credit, -take);
      dropStats(debit.accountId);
      const difference = creditBase - debitBase;
      if (difference !== 0) {
        // The account's lira value is off by the difference: domain-party writes the exchange
        // difference as a movement of its own (data contract §7.2), amount 0 in the currency.
        const later = debit.date > credit.date ? debit : credit;
        insert(
          {
            account: requireAccount(debit.accountId),
            date: differenceOn ?? date,
            dueDate: differenceOn ?? date,
            kind: "fx_difference",
            side: difference > 0 ? "debit" : "credit",
            amount: asKurus(0),
            rate: later.rate,
            rateDate: later.rateDate,
            amountBase: asKurus(Math.abs(difference)),
            sourceType: PARTY_RECORD_TYPES.fxDifference,
            sourceId: id,
            reference: "",
            description: "",
          },
          "fx_difference"
        );
      }
      return toAllocation(
        get<AllocationRow>(
          "SELECT * FROM party_allocation WHERE id = ?",
          id
        ) as AllocationRow
      );
    });

  // A reversal: the opposite movement, the original's allocations taken back first.
  const reverseMovement = (
    original: Movement,
    options: ReverseOptions,
    countsFrom: string | null = null
  ): Movement => {
    // Cancelled on a day of its own, it was matched until that day.
    for (const row of liveAllocationRows(original.id))
      unallocateRow(row, options.date, options.date);
    const date = options.date ?? original.date;
    const reversal = insert(
      {
        account: requireAccount(original.accountId),
        date,
        dueDate: date,
        kind: original.kind,
        side: opposite(original.side),
        amount: original.amount,
        rate: original.rate,
        rateDate: original.rateDate,
        amountBase: original.amountBase,
        sourceType: original.sourceType,
        sourceId: original.sourceId,
        reference: original.reference,
        description: (options.reason ?? original.description).trim(),
        countsFrom,
      },
      "reversal",
      original.id
    );
    stores.movement.link(original.id, "reversed_by", reversal.id);
    moveOpen(requireMovement(original.id), -original.amount);
    return reversal;
  };

  const unallocateRow = (
    row: AllocationRow,
    differenceOn?: string,
    /** The day the match ends; default its own: it never was. */
    endsOn: string = row.date
  ): Allocation => {
    const reversalId = newId<"party.allocation">();
    stores.allocation.insert({
      id: reversalId,
      account_id: row.account_id,
      debit_id: row.debit_id,
      credit_id: row.credit_id,
      amount: row.amount,
      date: endsOn > row.date ? endsOn : row.date,
      debit_base: row.debit_base,
      credit_base: row.credit_base,
      reversal_of: row.id,
      reversed_by: null,
      created_by: ctx.actor(),
    });
    stores.allocation.link(row.id, "reversed_by", reversalId);
    moveOpen(requireMovement(row.debit_id), row.amount);
    moveOpen(requireMovement(row.credit_id), row.amount);
    dropStats(row.account_id);
    const difference = findBySource(PARTY_RECORD_TYPES.fxDifference, row.id);
    if (difference !== null)
      reverseMovement(
        difference,
        differenceOn === undefined || differenceOn < difference.date
          ? {}
          : { date: differenceOn }
      );
    return toAllocation(
      get<AllocationRow>(
        "SELECT * FROM party_allocation WHERE id = ?",
        reversalId
      ) as AllocationRow
    );
  };

  const unallocate = (
    allocationId: AllocationId,
    differenceOn?: string
  ): Allocation =>
    ctx.transaction(() => {
      const row = get<AllocationRow>(
        `SELECT * FROM party_allocation WHERE id = ? AND ${LIVE_ALLOCATION}`,
        allocationId
      );
      if (row === undefined) throw partyError(texts, "allocationNotFound");
      return unallocateRow(row, differenceOn);
    });

  const reverse = (
    movementId: MovementId,
    given: ReverseOptions = {}
  ): Movement =>
    ctx.transaction(() => {
      const original = requireMovement(movementId);
      const today = ctx.today();
      // Without a day it is taken back today: a statement up to a past day stays as it was given.
      const options =
        given.date === undefined && today > original.date
          ? { ...given, date: today }
          : given;
      if (original.reversalOf !== null)
        throw partyError(texts, "reversalOfReversal");
      if (original.reversedBy !== null)
        throw partyError(texts, "alreadyReversed");
      if (original.origin === "fx_difference")
        throw partyError(texts, "fxNotReversible");
      if (options.date !== undefined && !isCalendarDate(options.date))
        throw invalid([{ field: "date", message: errors.dateInvalid }]);
      if (
        options.throughCash === true &&
        original.sourceType === "treasury.movement" &&
        ctx.cash?.reverse !== undefined &&
        !reversingThroughCash.has(original.id)
      ) {
        reversingThroughCash.add(original.id);
        try {
          ctx.cash.reverse({
            sourceType: original.sourceType,
            sourceId: original.sourceId as string,
            movementId: original.id,
            date: options.date ?? original.date,
            reason: options.reason ?? original.description,
          });
        } finally {
          reversingThroughCash.delete(original.id);
        }
        // The cash module may have reversed the movement itself through LedgerService.reverse.
        const after = requireMovement(original.id);
        if (after.reversedBy !== null) return requireMovement(after.reversedBy);
      }
      const freed = new Set(
        liveAllocationRows(original.id).map((row) =>
          original.side === "debit" ? row.credit_id : row.debit_id
        )
      );
      // Taken back on a later day it stood until then: the statement keeps both.
      const isLater =
        options.date !== undefined && options.date > original.date;
      const reversal = reverseMovement(
        original,
        options,
        isLater ? (original.countsFrom ?? original.date) : null
      );
      if (options.settle !== false && freed.size > 0)
        debts.settleAccount(original.accountId, {
          side: opposite(original.side),
          ids: freed,
        });
      return reversal;
    });

  const allocations = (movementId: MovementId): Allocation[] =>
    liveAllocationRows(movementId).map(toAllocation);

  const openItems = ({
    accountId,
    side,
  }: {
    accountId: AccountId;
    side?: MovementSide;
  }): Movement[] => {
    const params: SqlValue[] = [accountId];
    if (side !== undefined) params.push(side);
    return all<MovementRow>(
      `${MOVEMENT_SELECT} WHERE o.account_id = ? ${side === undefined ? "" : "AND o.side = ?"}
       ORDER BY m.due_date, m.date, m.id`,
      ...params
    ).map(toMovement);
  };

  /** What `planAllocation` reads of an account's open items, and no more. */
  const payable = (accountId: AccountId, side: MovementSide): OpenItem[] =>
    all<OpenItem>(
      `SELECT o.movement_id AS id, o.kind, o.due_date AS dueDate, m.date, o.open_amount AS openAmount
       FROM party_open_item o JOIN party_movement m ON m.id = o.movement_id
       WHERE o.account_id = ? AND o.side = ?`,
      accountId,
      side
    );

  const allocateTargets = (
    movement: Movement,
    targets: readonly AllocationTarget[]
  ): Allocation[] =>
    targets.map((target) =>
      movement.side === "debit"
        ? allocate(movement.id, target.movementId, target.amount)
        : allocate(target.movementId, movement.id, target.amount)
    );

  /** A rule's order for `planAllocation`, "past due" judged on its day (default today). */
  const planOptions = (rule: Omit<AutoAllocateRule, "movementId">) => {
    const asOf = rule.asOf ?? ctx.today();
    if (!isCalendarDate(asOf))
      throw invalid([{ field: "asOf", message: errors.dateInvalid }]);
    return {
      kindPriority: rule.kindPriority ?? [],
      overdueFirst: rule.overdueFirst === true,
      overpayment: rule.overpayment ?? "not-due",
      asOf,
    } as const;
  };

  const previewAllocation = (
    accountId: AccountId,
    amount: Kurus,
    rule: AllocationPreviewRule = {}
  ): AllocationPreview => {
    requireAccount(accountId);
    if (!(Number.isSafeInteger(amount) && amount > 0))
      throw invalid([{ field: "amount", message: errors.amountInvalid }]);
    const items = payable(accountId, rule.side ?? "debit");
    const targets = planAllocation(amount, items, planOptions(rule));
    const taken = targets.reduce((sum, target) => sum + target.amount, 0);
    return {
      targets,
      left: (amount - taken) as Kurus,
      open: items.reduce((sum, item) => sum + item.openAmount, 0) as Kurus,
    };
  };

  const reallocate = (
    movementId: MovementId,
    plan: readonly AllocationTarget[] | Omit<AutoAllocateRule, "movementId">
  ): Allocation[] =>
    ctx.transaction(() => {
      const movement = requireMovement(movementId);
      if (movement.reversalOf !== null || movement.reversedBy !== null)
        throw partyError(texts, "allocationClosed");
      for (const row of liveAllocationRows(movement.id)) unallocateRow(row);
      return Array.isArray(plan)
        ? allocateTargets(requireMovement(movement.id), plan)
        : autoAllocate(movement.accountId, {
            ...(plan as Omit<AutoAllocateRule, "movementId">),
            movementId: movement.id,
          });
    });

  const autoAllocate = (
    accountId: AccountId,
    rule: AutoAllocateRule = {}
  ): Allocation[] =>
    ctx.transaction(() => {
      requireAccount(accountId);
      const options = planOptions(rule);
      const against = (movement: Movement): Allocation[] => {
        const fresh = requireMovement(movement.id);
        if (fresh.openAmount === 0) return [];
        return allocateTargets(
          fresh,
          planAllocation(
            fresh.openAmount,
            payable(accountId, opposite(fresh.side)),
            options
          )
        );
      };
      if (rule.movementId !== undefined) {
        const movement = requireMovement(rule.movementId);
        if (movement.accountId !== accountId)
          throw partyError(texts, "allocationMismatch");
        return against(movement);
      }
      // Every open credit, oldest first, closes the open debits.
      const credits = openItems({ accountId, side: "credit" }).sort(
        (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
      );
      return credits.flatMap(against);
    });

  // ------------------------------------------------------------ the customer account ---
  const debts = createDebtLedger(ctx, readers, {
    checkSource,
    prepare,
    insert,
    reverseMovement,
    allocate,
    requireMovement,
  });

  // ------------------------------------------------------------------- collect and pay ---
  const cashMovement = (
    input: CashMovementInput,
    direction: "in" | "out"
  ): CashMovementResult =>
    ctx.transaction(() => {
      const cash = ctx.cash;
      if (cash === undefined)
        throw new TypeError(
          `ledger.${direction === "in" ? "collect" : "pay"}: pass a cash bridge as createPartyStore's cash option`
        );
      const kind = direction === "in" ? "collection" : "payment";
      const side: MovementSide = direction === "in" ? "credit" : "debit";
      if (
        input.cash !== undefined &&
        input.cash.currency !== BASE_CURRENCY &&
        input.cash.rate === undefined
      )
        throw invalid([
          {
            field: "cash.rate",
            message: fillText(errors.rateRequired, {
              currency: input.cash.currency,
            }),
          },
        ]);
      // The cash side's lira value is what both sides are worth (data contract §7.2).
      const cashBase =
        input.cash === undefined
          ? undefined
          : input.cash.currency === BASE_CURRENCY
            ? input.cash.amount
            : toBase(input.cash.amount, input.cash.rate as Rate6, {
                minorDigits: minorUnitOf(input.cash.currency),
              });
      const posting: PostingInput = {
        accountId: input.accountId,
        date: input.date,
        kind,
        side,
        amount: input.amount,
        ...(input.rate === undefined ? {} : { rate: input.rate }),
        ...(input.rateDate === undefined ? {} : { rateDate: input.rateDate }),
        ...(cashBase === undefined ? {} : { amountBase: cashBase }),
        ...(input.reference === undefined
          ? {}
          : { reference: input.reference }),
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
      };
      const prepared = prepare(posting);
      const record: CashRecord = cash.record({
        direction,
        accountId: prepared.account.id,
        contactId: prepared.account.contactId,
        cashAccountId: input.cashAccountId,
        date: prepared.date,
        amount: prepared.amount,
        currency: prepared.account.currency,
        rate: prepared.rate,
        rateDate: prepared.rateDate,
        cash: input.cash ?? null,
        method: input.method ?? "",
        reference: prepared.reference,
        description: prepared.description,
        ...(input.accept === undefined ? {} : { accept: input.accept }),
      });
      // Posted here, or already by the cash module with the same values (then returned).
      const movement = post({
        ...posting,
        amountBase: prepared.amountBase,
        sourceType: record.sourceType,
        sourceId: record.sourceId,
      });
      const plan = input.allocate ?? "auto";
      const made =
        plan === "none"
          ? []
          : plan === "auto"
            ? autoAllocate(movement.accountId, { movementId: movement.id })
            : plan === "oldest"
              ? debts.settleAccount(movement.accountId)
              : allocateTargets(movement, plan);
      return {
        movement: requireMovement(movement.id),
        cash: record,
        allocations: made,
      };
    });

  // --------------------------------------------------------------------------- reading ---
  const movements = (
    query: MovementQuery
  ): { rows: Movement[]; total: number } => {
    const where = ["m.account_id = ?"];
    const params: SqlValue[] = [query.accountId];
    if (query.from !== undefined) {
      where.push("m.date >= ?");
      params.push(query.from);
    }
    if (query.to !== undefined) {
      where.push("m.date <= ?");
      params.push(query.to);
    }
    const rows = all<MovementRow & { total: number }>(
      `${MOVEMENT_SELECT.replace("SELECT ", "SELECT COUNT(*) OVER () AS total, ")}
       WHERE ${where.join(" AND ")} ORDER BY m.date DESC, m.id DESC LIMIT ? OFFSET ?`,
      ...params,
      clamp(query.limit, 200, 2000),
      offsetOf(query.offset)
    );
    return { total: rows[0]?.total ?? 0, rows: rows.map(toMovement) };
  };

  /** The day a figure is asked for; null while the books as they stand now answer it. */
  const pastDay = (asOf: string | undefined): string | null => {
    if (asOf === undefined) return null;
    if (!isCalendarDate(asOf))
      throw invalid([{ field: "asOf", message: errors.dateInvalid }]);
    return asOf < ctx.today() ? asOf : null;
  };

  /** `AND <column> IN (…)` for these accounts, read by the column's index; all with null. */
  const inAccounts = (
    column: string,
    accountIds: readonly string[] | null
  ): { sql: string; params: SqlValue[] } =>
    accountIds === null
      ? { sql: "", params: [] }
      : {
          sql: `AND ${column} IN (SELECT value FROM json_each(?))`,
          params: [JSON.stringify(accountIds)],
        };

  /** The open items (`o`): the stored ones now, or as they stood at the end of a past day. */
  const openItemsOn = (
    day: string | null,
    accountIds: readonly string[] | null
  ): { sql: string; params: SqlValue[] } => {
    if (day === null) return { sql: "party_open_item", params: [] };
    return accountIds === null
      ? { sql: openItemsOnSql("?"), params: [day] }
      : {
          sql: openItemsOnSql("?", "(SELECT value FROM json_each(?))"),
          params: [day, JSON.stringify(accountIds)],
        };
  };

  /** The accounts' totals: the stored ones now, or of the movements until a past day. */
  const totalsOn = (
    day: string | null,
    accountIds: readonly string[] | null
  ): { sql: string; params: SqlValue[] } => {
    if (day === null) return { sql: "party_balance", params: [] };
    const scope = inAccounts("account_id", accountIds);
    return {
      sql: `(SELECT account_id, currency,
          SUM(CASE side WHEN 'debit' THEN amount ELSE 0 END) AS debit,
          SUM(CASE side WHEN 'credit' THEN amount ELSE 0 END) AS credit,
          SUM(CASE side WHEN 'debit' THEN amount_base ELSE 0 END) AS debit_base,
          SUM(CASE side WHEN 'credit' THEN amount_base ELSE 0 END) AS credit_base
        FROM party_movement WHERE date <= ? ${scope.sql} GROUP BY account_id, currency)`,
      params: [day, ...scope.params],
    };
  };

  const overdueOf = (
    accountIds: readonly string[] | null,
    asOf: string | undefined
  ): Map<string, { debit: number; credit: number }> => {
    const open = openItemsOn(pastDay(asOf), accountIds);
    const scope = inAccounts("o.account_id", accountIds);
    const rows = all<{ account_id: string; side: MovementSide; open: number }>(
      `SELECT o.account_id, o.side, SUM(o.open_amount) AS open FROM ${open.sql} o
       WHERE ${fallsDue("o")} AND o.due_date < ? ${scope.sql}
       GROUP BY o.account_id, o.side`,
      ...open.params,
      asOf ?? ctx.today(),
      ...scope.params
    );
    const byAccount = new Map<string, { debit: number; credit: number }>();
    for (const row of rows) {
      const entry = byAccount.get(row.account_id) ?? { debit: 0, credit: 0 };
      entry[row.side] = row.open;
      byAccount.set(row.account_id, entry);
    }
    return byAccount;
  };

  const toBalance = (
    account: { id: string; currency: string },
    row: BalanceRow | undefined,
    overdue: Map<string, { debit: number; credit: number }>
  ): Balance => {
    const late = overdue.get(account.id);
    const debit = row?.debit ?? 0;
    const credit = row?.credit ?? 0;
    const debitBase = row?.debit_base ?? 0;
    const creditBase = row?.credit_base ?? 0;
    return {
      accountId: account.id,
      currency: account.currency,
      debit: debit as Kurus,
      credit: credit as Kurus,
      balance: (debit - credit) as Kurus,
      debitBase: debitBase as Kurus,
      creditBase: creditBase as Kurus,
      balanceBase: (debitBase - creditBase) as Kurus,
      overdueDebit: (late?.debit ?? 0) as Kurus,
      overdueCredit: (late?.credit ?? 0) as Kurus,
    };
  };

  const balanceRowOf = (
    accountId: AccountId,
    asOf?: string
  ): BalanceRow | undefined => {
    const totals = totalsOn(pastDay(asOf), [accountId]);
    return get<BalanceRow>(
      `SELECT * FROM ${totals.sql} WHERE account_id = ?`,
      ...totals.params,
      accountId
    );
  };

  const balance = (
    accountId: AccountId,
    { asOf }: { asOf?: string } = {}
  ): Balance => {
    const account = requireAccount(accountId);
    return toBalance(
      account,
      balanceRowOf(accountId, asOf),
      overdueOf([accountId], asOf)
    );
  };

  const contactBalances = (
    contactId: ContactId,
    { asOf }: { asOf?: string } = {}
  ): Balance[] => {
    readers.requireContact(contactId);
    const accounts = all<{ id: string; currency: string }>(
      "SELECT id, currency FROM party_account WHERE contact_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
      contactId
    );
    const overdue = overdueOf(
      accounts.map((account) => account.id),
      asOf
    );
    return accounts.map((account) =>
      toBalance(account, balanceRowOf(account.id as AccountId, asOf), overdue)
    );
  };

  const balanceReport = ({
    asOf,
    currency,
    nonZeroOnly = true,
    kind = "all",
    status = "all",
  }: BalanceReportQuery = {}): BalanceReportRow[] => {
    const where = ["a.deleted_at IS NULL"];
    const params: SqlValue[] = [];
    if (currency !== undefined) {
      where.push("a.currency = ?");
      params.push(currency);
    }
    if (nonZeroOnly) where.push("b.debit <> b.credit");
    if (kind === "customer") where.push("c.kind IN ('customer', 'both')");
    if (kind === "supplier") where.push("c.kind IN ('supplier', 'both')");
    if (status !== "all") {
      where.push("a.status = ?");
      params.push(status);
    }
    const overdue = overdueOf(null, asOf);
    const totals = totalsOn(pastDay(asOf), null);
    // In Turkish order by the contact's name, then the account's code (their sort keys).
    return all<
      BalanceRow & {
        id: string;
        contact_id: string;
        contact_name: string;
        code: string;
        name: string;
        account_currency: string;
      }
    >(
      `SELECT b.*, a.id, a.contact_id, c.name AS contact_name, a.code, a.name,
           a.currency AS account_currency
         FROM ${totals.sql} b JOIN party_account a ON a.id = b.account_id
         JOIN party_contact c ON c.id = a.contact_id
         WHERE ${where.join(" AND ")}
         ORDER BY c.name_sort, a.code_sort, a.id`,
      ...totals.params,
      ...params
    ).map((row) => ({
      ...toBalance(
        { id: row.id, currency: row.account_currency },
        row,
        overdue
      ),
      contactId: row.contact_id,
      code: row.code,
      name: row.name,
    }));
  };

  const statement = (query: StatementQuery): Statement => {
    const account = requireAccount(query.accountId);
    const inBase = query.inBase === true;
    const from = query.from ?? null;
    const to = query.to ?? null;
    const column = inBase ? "amount_base" : "amount";
    const opening =
      from === null
        ? 0
        : (
            get<{ total: number }>(
              `SELECT COALESCE(SUM(CASE side WHEN 'debit' THEN ${column} ELSE -${column} END), 0) AS total
               FROM party_movement WHERE account_id = ? AND date < ?`,
              account.id,
              from
            ) as { total: number }
          ).total;
    // An exchange difference has no amount in the account's currency: only a lira statement shows it.
    const rows = all<MovementRow>(
      `${MOVEMENT_SELECT} WHERE m.account_id = ? ${inBase ? "" : "AND m.amount > 0"}
         AND (? IS NULL OR m.date >= ?) AND (? IS NULL OR m.date <= ?)
       ORDER BY m.date, m.created_at, m.id`,
      account.id,
      from,
      from,
      to,
      to
    );
    return buildStatement({
      accountId: account.id,
      currency: inBase ? BASE_CURRENCY : account.currency,
      inBase,
      from,
      to,
      opening: opening as Kurus,
      movements: rows.map(toMovement),
    });
  };

  const aging = ({
    asOf,
    side = "debit",
    limits = DEFAULT_AGING_BUCKETS,
    currency,
    accountIds,
  }: AgingQuery = {}): AgingRow[] => {
    if (!isValidAgingBuckets(limits))
      throw new RangeError(
        `ledger.aging: limits must be 1 to 12 rising whole days above zero, received ${JSON.stringify(limits)}`
      );
    const day = asOf ?? ctx.today();
    const open = openItemsOn(pastDay(asOf), accountIds ?? null);
    const scope = inAccounts("o.account_id", accountIds ?? null);
    const rows = all<{
      account_id: string;
      contact_id: string;
      contact_name: string;
      code: string;
      name: string;
      currency: string;
      due_date: string;
      open_amount: number;
    }>(
      `SELECT o.account_id, a.contact_id, c.name AS contact_name, a.code, a.name, a.currency,
         o.due_date, o.open_amount
       FROM ${open.sql} o
       JOIN party_account a ON a.id = o.account_id
       JOIN party_contact c ON c.id = a.contact_id
       WHERE ${fallsDue("o")} AND o.side = ? AND (? IS NULL OR a.currency = ?) ${scope.sql}
       ORDER BY c.name_sort, a.code_sort, o.account_id, o.due_date, o.movement_id`,
      ...open.params,
      side,
      currency ?? null,
      currency ?? null,
      ...scope.params
    );
    const groups = new Map<
      string,
      {
        head: (typeof rows)[number];
        items: { dueDate: string; openAmount: Kurus }[];
      }
    >();
    for (const row of rows) {
      const group = groups.get(row.account_id) ?? { head: row, items: [] };
      group.items.push({
        dueDate: row.due_date,
        openAmount: row.open_amount as Kurus,
      });
      groups.set(row.account_id, group);
    }
    // In Turkish order by the contact's name, then the account's code, as the rows came.
    return [...groups.values()].map(({ head, items }) => ({
      accountId: head.account_id,
      contactId: head.contact_id,
      code: head.code,
      name: head.name,
      currency: head.currency,
      ...ageItems(items, day, limits),
    }));
  };

  const dueItems = ({
    asOf,
    from,
    to,
    side,
    accountId,
    contactId,
    overdueOnly = false,
    offset,
    limit,
  }: DueQuery = {}): { rows: DueItem[]; total: number } => {
    const day = asOf ?? ctx.today();
    const where = ["o.movement_id IS NOT NULL", fallsDue("m")];
    const params: SqlValue[] = [];
    const add = (condition: string, value: SqlValue): void => {
      where.push(condition);
      params.push(value);
    };
    if (from !== undefined) add("m.due_date >= ?", from);
    if (to !== undefined) add("m.due_date <= ?", to);
    if (side !== undefined) add("m.side = ?", side);
    if (accountId !== undefined) add("m.account_id = ?", accountId);
    if (contactId !== undefined) add("a.contact_id = ?", contactId);
    if (overdueOnly) add("m.due_date < ?", day);
    const rows = all<
      MovementRow & {
        account_code: string;
        account_name: string;
        total: number;
      }
    >(
      `${MOVEMENT_SELECT.replace(
        "SELECT ",
        "SELECT a.code AS account_code, a.name AS account_name, COUNT(*) OVER () AS total, "
      )}
       WHERE ${where.join(" AND ")} ORDER BY m.due_date, m.id LIMIT ? OFFSET ?`,
      ...params,
      clamp(limit, 200, 2000),
      offsetOf(offset)
    );
    return {
      total: rows[0]?.total ?? 0,
      rows: rows.map((row) => ({
        movement: toMovement(row),
        code: row.account_code,
        name: row.account_name,
        daysOverdue: -daysUntil(row.due_date, day),
      })),
    };
  };

  const checkRisk = (
    accountId: AccountId,
    input: RiskInput = {}
  ): RiskCheck => {
    const account = requireAccount(accountId);
    const row = balanceRowOf(accountId);
    const current = (row?.debit ?? 0) - (row?.credit ?? 0);
    const risk =
      current +
      (input.openOrders ?? 0) +
      (input.chequeRisk ?? 0) +
      (input.amount ?? 0);
    const limit = account.creditLimit;
    return {
      accountId: account.id,
      currency: account.currency,
      limit,
      balance: current as Kurus,
      risk: risk as Kurus,
      available: limit === null ? null : ((limit - risk) as Kurus),
      exceeded: limit !== null && risk > limit,
      action: account.riskAction,
    };
  };

  const assertRisk = (
    accountId: AccountId,
    input: RiskInput = {}
  ): RiskCheck => {
    const check = checkRisk(accountId, input);
    if (check.exceeded && check.action === "block") {
      const limit = check.limit as Kurus;
      throw partyError(
        texts,
        "riskExceeded",
        {
          amount: formatMoney(asKurus(check.risk - limit), check.currency),
          limit: formatMoney(limit, check.currency),
        },
        { risk: check.risk, limit }
      );
    }
    return check;
  };

  // ---------------------------------------------------------------- payment figures ---
  /** `null` for every account, else the SQL condition's two parameters for these ids. */
  const scopeOf = (ids: readonly string[] | null): SqlValue[] => [
    ids === null ? null : 1,
    JSON.stringify(ids ?? []),
  ];

  /**
   * The closed items of these accounts, by account: debits of `kinds` with nothing open that a
   * paying credit matched; each closed on the last day such a credit matched it. An item a
   * return or an adjustment alone closed was not paid and is left out.
   */
  const closedItemsOf = (
    ids: readonly string[] | null,
    kinds: readonly string[]
  ): Map<string, ClosedItem[]> => {
    const byAccount = new Map<string, ClosedItem[]>();
    for (const row of all<{
      account_id: string;
      due_date: string;
      weight: number;
      closed_on: string | null;
    }>(
      `SELECT m.account_id, m.due_date, m.amount_base AS weight,
         (SELECT MAX(al.date) FROM party_allocation al
            JOIN party_movement c ON c.id = al.credit_id
          WHERE al.debit_id = m.id AND al.reversal_of IS NULL AND al.reversed_by IS NULL
            AND c.kind IN (${PAYING_CREDIT_SQL})) AS closed_on
       FROM party_movement m LEFT JOIN party_open_item o ON o.movement_id = m.id
       WHERE m.side = 'debit' AND m.amount > 0 AND m.reversal_of IS NULL
         AND m.reversed_by IS NULL AND ${fallsDue("m")} AND o.movement_id IS NULL
         AND m.kind IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR m.account_id IN (SELECT value FROM json_each(?)))`,
      JSON.stringify(kinds),
      ...scopeOf(ids)
    )) {
      if (row.closed_on === null) continue;
      const items = byAccount.get(row.account_id) ?? [];
      items.push({
        dueDate: row.due_date,
        closedOn: row.closed_on,
        weight: row.weight,
      });
      byAccount.set(row.account_id, items);
    }
    return byAccount;
  };

  /** Lira-weighted day averages of these accounts' rows, by account. */
  const averagesOf = (
    sql: string,
    ids: readonly string[],
    days: (row: { date: string; due_date: string }) => number
  ): Map<string, number | null> => {
    const parts = new Map<string, { days: number; weight: number }[]>();
    for (const row of all<{
      account_id: string;
      date: string;
      due_date: string;
      weight: number;
    }>(sql, ...scopeOf(ids))) {
      const list = parts.get(row.account_id) ?? [];
      list.push({ days: days(row), weight: row.weight });
      parts.set(row.account_id, list);
    }
    return new Map(
      ids.map((id) => [id, weightedAverageDays(parts.get(id) ?? [])])
    );
  };

  /** The figures of these accounts for a window, the group's left out. */
  const ownStatsOf = (
    ids: readonly string[],
    asOf: string,
    months: number,
    kinds: readonly string[] = STAT_ITEM_KINDS
  ): Map<string, OwnStats> => {
    const closed = closedItemsOf(ids, kinds);
    // Days from the due date to the matching (negative: paid early).
    const delays = averagesOf(
      `SELECT al.account_id, al.date, d.due_date, al.debit_base AS weight
       FROM party_allocation al JOIN party_movement d ON d.id = al.debit_id
       WHERE al.reversal_of IS NULL AND al.reversed_by IS NULL
         AND (? IS NULL OR al.account_id IN (SELECT value FROM json_each(?)))`,
      ids,
      (row) => daysUntil(row.date, row.due_date)
    );
    const terms = averagesOf(
      `SELECT account_id, date, due_date, amount_base AS weight FROM party_movement
       WHERE side = 'debit' AND amount > 0 AND reversal_of IS NULL AND reversed_by IS NULL
         AND (? IS NULL OR account_id IN (SELECT value FROM json_each(?)))`,
      ids,
      (row) => daysUntil(row.due_date, row.date)
    );
    return new Map(
      ids.map((id) => {
        const summary = summarizeClosed(closed.get(id) ?? [], asOf, months);
        return [
          id,
          {
            averageDelayDays: delays.get(id) ?? null,
            averageTermDays: terms.get(id) ?? null,
            closedCount: summary.closedCount,
            medianDelayDays: summary.medianDelayDays,
            trendDays: summary.trendDays,
            lastClosedOn: summary.lastClosedOn,
          },
        ];
      })
    );
  };

  const groupStatsOf = (
    groupId: GroupId,
    asOf: string,
    months: number,
    kinds: readonly string[]
  ): GroupPaymentStats => {
    const ids = all<{ id: string }>(
      `SELECT a.id FROM party_account a JOIN party_contact c ON c.id = a.contact_id
       WHERE c.group_id = ? AND a.deleted_at IS NULL AND c.deleted_at IS NULL`,
      groupId
    ).map((row) => row.id);
    const items = [...closedItemsOf(ids, kinds).values()].flat();
    const summary = summarizeClosed(items, asOf, months);
    return {
      groupId,
      closedCount: summary.closedCount,
      medianDelayDays: summary.medianDelayDays,
      averageDelayDays: summary.averageDelayDays,
    };
  };

  const writeStats = (id: string, asOf: string, stats: OwnStats): void => {
    run(
      `INSERT INTO party_payment_stat (account_id, as_of, closed_count, average_delay_tenths,
         average_term_tenths, median_delay_tenths, trend_tenths, last_closed_on)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id) DO UPDATE SET as_of = excluded.as_of,
         closed_count = excluded.closed_count, average_delay_tenths = excluded.average_delay_tenths,
         average_term_tenths = excluded.average_term_tenths,
         median_delay_tenths = excluded.median_delay_tenths, trend_tenths = excluded.trend_tenths,
         last_closed_on = excluded.last_closed_on`,
      id,
      asOf,
      stats.closedCount,
      toTenths(stats.averageDelayDays),
      toTenths(stats.averageTermDays),
      toTenths(stats.medianDelayDays),
      toTenths(stats.trendDays),
      stats.lastClosedOn
    );
  };

  const fromStatRow = (row: StatRow): OwnStats => ({
    averageDelayDays: fromTenths(row.average_delay_tenths),
    averageTermDays: fromTenths(row.average_term_tenths),
    closedCount: row.closed_count,
    medianDelayDays: fromTenths(row.median_delay_tenths),
    trendDays: fromTenths(row.trend_tenths),
    lastClosedOn: row.last_closed_on,
  });

  const paymentStatsMany = (
    query: PaymentStatsOptions & { accountIds?: readonly AccountId[] } = {}
  ): PaymentStatsRow[] =>
    ctx.transaction(() => {
      const today = ctx.today();
      const asOf = query.asOf ?? today;
      const months = query.months ?? STAT_MONTHS;
      const minClosed = query.minClosed ?? 5;
      const kinds = query.kinds ?? STAT_ITEM_KINDS;
      if (!isCalendarDate(asOf))
        throw invalid([{ field: "asOf", message: errors.dateInvalid }]);
      if (!(
        Number.isInteger(months) &&
        months >= 2 &&
        months <= 120 &&
        months % 2 === 0
      ))
        throw new RangeError(
          `ledger.paymentStats: months must be an even whole number from 2 to 120, received ${JSON.stringify(months)}`
        );
      if (!(Number.isInteger(minClosed) && minClosed >= 0))
        throw new RangeError(
          `ledger.paymentStats: minClosed must be a whole number from 0, received ${JSON.stringify(minClosed)}`
        );
      if (!(
        Array.isArray(kinds) &&
        kinds.length > 0 &&
        kinds.every(
          (kind) => typeof kind === "string" && isMovementKindName(kind)
        )
      ))
        throw new RangeError(
          `ledger.paymentStats: kinds must name at least one movement kind, received ${JSON.stringify(kinds)}`
        );
      const accounts = all<{ id: string; group_id: string | null }>(
        `SELECT a.id, c.group_id FROM party_account a JOIN party_contact c ON c.id = a.contact_id
         WHERE a.deleted_at IS NULL
           AND (? IS NULL OR a.id IN (SELECT value FROM json_each(?)))
         ORDER BY a.created_at, a.id`,
        ...scopeOf(query.accountIds ?? null)
      );
      const groupOf = new Map(accounts.map((row) => [row.id, row.group_id]));
      const ids = query.accountIds ?? accounts.map((row) => row.id);
      if (ids.some((id) => !groupOf.has(id)))
        throw partyError(texts, "accountNotFound");
      // Today's figures over the usual window are cached; any other day or window is computed.
      const cacheable =
        asOf === today &&
        months === STAT_MONTHS &&
        JSON.stringify([...new Set(kinds)].sort()) ===
          JSON.stringify(STAT_ITEM_KINDS);
      const own = new Map<string, OwnStats>();
      if (cacheable)
        for (const row of all<StatRow>(
          `SELECT * FROM party_payment_stat WHERE as_of = ?
             AND account_id IN (SELECT value FROM json_each(?))`,
          asOf,
          JSON.stringify(ids)
        ))
          own.set(row.account_id, fromStatRow(row));
      const missing = ids.filter((id) => !own.has(id));
      for (const [id, stats] of ownStatsOf(missing, asOf, months, kinds)) {
        own.set(id, stats);
        if (cacheable) writeStats(id, asOf, stats);
      }
      const groups = new Map<string, GroupPaymentStats>();
      return ids.map((id) => {
        const stats = own.get(id) as OwnStats;
        const groupId = groupOf.get(id) ?? null;
        let group: GroupPaymentStats | null = null;
        if (groupId !== null && stats.closedCount < minClosed) {
          group =
            groups.get(groupId) ?? groupStatsOf(groupId, asOf, months, kinds);
          groups.set(groupId, group);
        }
        return { accountId: id, ...stats, group };
      });
    });

  const paymentStats = (
    accountId: AccountId,
    options: PaymentStatsOptions = {}
  ): PaymentStats => {
    requireAccount(accountId);
    const row = paymentStatsMany({ ...options, accountIds: [accountId] })[0];
    const stats: Partial<PaymentStatsRow> = { ...row };
    delete stats.accountId;
    return stats as PaymentStats;
  };

  const rebuildPaymentStats = (
    accountIds?: readonly AccountId[]
  ): RebuildResult =>
    ctx.transaction(() => {
      const today = ctx.today();
      const ids =
        accountIds ??
        all<{ id: string }>(
          "SELECT id FROM party_account WHERE deleted_at IS NULL ORDER BY created_at, id"
        ).map((row) => row.id);
      const stored = new Map(
        all<StatRow>(
          `SELECT * FROM party_payment_stat WHERE account_id IN (SELECT value FROM json_each(?))`,
          JSON.stringify(ids)
        ).map((row) => [row.account_id, row])
      );
      if (accountIds === undefined)
        run(
          "DELETE FROM party_payment_stat WHERE account_id NOT IN (SELECT id FROM party_account WHERE deleted_at IS NULL)"
        );
      let fixed = 0;
      for (const [id, stats] of ownStatsOf(ids, today, STAT_MONTHS)) {
        const row = stored.get(id);
        const same =
          row !== undefined &&
          row.as_of === today &&
          JSON.stringify(fromStatRow(row)) === JSON.stringify(stats);
        if (same) continue;
        fixed += 1;
        writeStats(id, today, stats);
      }
      return { checked: ids.length, fixed };
    });

  // ------------------------------------------------------------------- settlements ---
  const settlements = ({
    sourceType,
    sourceIds,
  }: SettlementQuery): SettlementResult => {
    if (!RECORD_TYPE.test(sourceType))
      throw new TypeError(
        `ledger.settlements: sourceType must be a record type such as "billingschedule.accrual", received ${JSON.stringify(sourceType)}`
      );
    if (sourceIds.length > 5000)
      throw new RangeError(
        `ledger.settlements: at most 5000 sources at once, received ${String(sourceIds.length)}`
      );
    type PaidRow = MovementRow & {
      last_paid_on: string | null;
      paid_base: number;
    };
    const found = new Map<string, PaidRow>();
    for (const row of all<PaidRow>(
      `${MOVEMENT_SELECT.replace(
        "SELECT ",
        `SELECT (SELECT MAX(al.date) FROM party_allocation al
             WHERE (al.debit_id = m.id OR al.credit_id = m.id)
               AND al.reversal_of IS NULL AND al.reversed_by IS NULL) AS last_paid_on,
             (SELECT COALESCE(SUM(CASE WHEN al.debit_id = m.id THEN al.debit_base
                ELSE al.credit_base END), 0) FROM party_allocation al
             WHERE (al.debit_id = m.id OR al.credit_id = m.id)
               AND al.reversal_of IS NULL AND al.reversed_by IS NULL) AS paid_base, `
      )}
         WHERE m.source_type = ? AND m.source_id IN (SELECT value FROM json_each(?))
           AND m.reversal_of IS NULL AND m.reversed_by IS NULL
         ORDER BY m.part_id IS NOT NULL, m.id`,
      sourceType,
      JSON.stringify(sourceIds)
    )) {
      const sourceId = row.source_id as string;
      const first = found.get(sourceId);
      // The parts of one account are one settlement (a merge of two accounts kept them apart).
      found.set(
        sourceId,
        first === undefined || first.account_id !== row.account_id
          ? row
          : {
              ...first,
              amount: first.amount + row.amount,
              amount_base: first.amount_base + row.amount_base,
              open_amount: first.open_amount + row.open_amount,
              paid_base: first.paid_base + row.paid_base,
              last_paid_on:
                [first.last_paid_on, row.last_paid_on]
                  .filter((day) => day !== null)
                  .sort()
                  .at(-1) ?? null,
            }
      );
    }
    const rows: SourceSettlement[] = [];
    // Each currency's totals apart (data contract §4.1), and the lira values across them.
    const totals = new Map<string, { amount: number; paid: number }>();
    let amountBase = 0;
    let paidBase = 0;
    for (const sourceId of new Set(sourceIds)) {
      const row = found.get(sourceId);
      if (row === undefined) continue;
      const movement = toMovement(row);
      const matched = movement.amount - movement.openAmount;
      const total = totals.get(movement.currency) ?? { amount: 0, paid: 0 };
      total.amount += movement.amount;
      total.paid += matched;
      totals.set(movement.currency, total);
      amountBase += movement.amountBase;
      paidBase += row.paid_base;
      rows.push({
        sourceId,
        movementId: movement.id,
        accountId: movement.accountId,
        side: movement.side,
        currency: movement.currency,
        amount: movement.amount,
        paid: matched as Kurus,
        open: movement.openAmount,
        amountBase: movement.amountBase,
        paidBase: row.paid_base as Kurus,
        openBase: (movement.amountBase - row.paid_base) as Kurus,
        lastPaidOn: row.last_paid_on,
      });
    }
    const byCurrency = [...totals].map(([currency, total]) => ({
      currency,
      amount: total.amount as Kurus,
      paid: total.paid as Kurus,
      open: (total.amount - total.paid) as Kurus,
    }));
    const single = byCurrency.length === 1 ? byCurrency[0] : undefined;
    return {
      rows,
      currency: single?.currency ?? null,
      // One currency: its totals; several: the lira values, never minor units of two currencies.
      amount: single?.amount ?? (amountBase as Kurus),
      paid: single?.paid ?? (paidBase as Kurus),
      open: single?.open ?? ((amountBase - paidBase) as Kurus),
      totals: byCurrency,
      amountBase: amountBase as Kurus,
      paidBase: paidBase as Kurus,
      openBase: (amountBase - paidBase) as Kurus,
    };
  };

  // ------------------------------------------------------------------------- rebuild ---
  const rebuildBalances = (accountIds?: readonly AccountId[]): RebuildResult =>
    ctx.transaction(() => {
      // Said only when there is one: beside "or no scope" no index is used.
      const inScope = (column: string): string =>
        accountIds === undefined
          ? "TRUE"
          : `${column} IN (SELECT value FROM json_each(?))`;
      const scopeParams: SqlValue[] =
        accountIds === undefined ? [] : [JSON.stringify(accountIds)];
      let fixed = 0;

      // Open items: what each live movement has not matched (data contract §11.6).
      const expectedOpen = new Map(
        all<OpenItemRow>(
          `SELECT m.id AS movement_id, m.account_id, m.currency, m.amount - COALESCE((SELECT SUM(al.amount)
             FROM party_allocation al WHERE (al.debit_id = m.id OR al.credit_id = m.id)
               AND al.reversal_of IS NULL AND al.reversed_by IS NULL), 0) AS open_amount,
             m.side, COALESCE(m.counts_from, m.date) AS date, m.due_date, m.kind
           FROM party_movement m
           WHERE m.reversal_of IS NULL AND m.reversed_by IS NULL AND m.amount > 0
             AND ${inScope("m.account_id")}`,
          ...scopeParams
        )
          .filter((row) => row.open_amount > 0)
          .map((row) => [row.movement_id, row])
      );
      const wrong = new Set<string>();
      for (const row of all<OpenItemRow>(
        `SELECT * FROM party_open_item WHERE ${inScope("account_id")}`,
        ...scopeParams
      )) {
        const expected = expectedOpen.get(row.movement_id);
        if (
          expected !== undefined &&
          OPEN_ITEM_COLUMNS.every((column) => expected[column] === row[column])
        ) {
          expectedOpen.delete(row.movement_id);
          continue;
        }
        wrong.add(row.movement_id);
        run(
          "DELETE FROM party_open_item WHERE movement_id = ?",
          row.movement_id
        );
      }
      for (const row of expectedOpen.values()) {
        wrong.add(row.movement_id);
        run(
          OPEN_ITEM_INSERT,
          ...OPEN_ITEM_COLUMNS.map((column) => row[column])
        );
      }
      fixed += wrong.size;

      // Balances: the totals of each account's movements.
      const expected = all<BalanceRow>(
        `SELECT account_id, currency,
           SUM(CASE side WHEN 'debit' THEN amount ELSE 0 END) AS debit,
           SUM(CASE side WHEN 'credit' THEN amount ELSE 0 END) AS credit,
           SUM(CASE side WHEN 'debit' THEN amount_base ELSE 0 END) AS debit_base,
           SUM(CASE side WHEN 'credit' THEN amount_base ELSE 0 END) AS credit_base
         FROM party_movement WHERE ${inScope("account_id")} GROUP BY account_id, currency`,
        ...scopeParams
      );
      const stored = new Map(
        all<BalanceRow>(
          `SELECT * FROM party_balance WHERE ${inScope("account_id")}`,
          ...scopeParams
        ).map((row) => [row.account_id, row])
      );
      for (const row of expected) {
        const current = stored.get(row.account_id);
        stored.delete(row.account_id);
        if (
          current !== undefined &&
          current.currency === row.currency &&
          current.debit === row.debit &&
          current.credit === row.credit &&
          current.debit_base === row.debit_base &&
          current.credit_base === row.credit_base
        )
          continue;
        fixed += 1;
        run(
          `INSERT INTO party_balance (account_id, currency, debit, credit, debit_base, credit_base)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (account_id) DO UPDATE SET currency = excluded.currency, debit = excluded.debit,
             credit = excluded.credit, debit_base = excluded.debit_base, credit_base = excluded.credit_base`,
          row.account_id,
          row.currency,
          row.debit,
          row.credit,
          row.debit_base,
          row.credit_base
        );
      }
      // A total left without any movement behind it.
      for (const row of stored.values()) {
        fixed += 1;
        run("DELETE FROM party_balance WHERE account_id = ?", row.account_id);
      }
      // The cached payment figures follow the allocations; they are recomputed when read.
      run(
        `DELETE FROM party_payment_stat WHERE ${inScope("account_id")}`,
        ...scopeParams
      );
      const checked = (
        get<{ count: number }>(
          `SELECT COUNT(*) AS count FROM party_movement WHERE ${inScope("account_id")}`,
          ...scopeParams
        ) as { count: number }
      ).count;
      return { checked, fixed };
    });

  const ledger: LedgerApi = {
    post,
    postOpening,
    reverse,
    get: getMovement,
    findBySource,
    account: getAccount,
    movements,
    openItems,
    allocate: (debitId, creditId, amount) =>
      allocate(debitId, creditId, amount),
    autoAllocate,
    previewAllocation,
    reallocate,
    unallocate: (allocationId) => unallocate(allocationId),
    allocations,
    collect: (input) => cashMovement(input, "in"),
    pay: (input) => cashMovement(input, "out"),
    balance,
    contactBalances,
    balanceReport,
    statement,
    aging,
    dueItems,
    checkRisk,
    assertRisk,
    paymentStats,
    paymentStatsMany,
    rebuildPaymentStats,
    settlements,
    rebuildBalances,
    setSourceDebt: debts.setSourceDebt,
    setSourceDebts: debts.setSourceDebts,
    sourceDebts: debts.sourceDebts,
    openByGroup: debts.openByGroup,
    receivables: debts.receivables,
    removeSourceDebt: debts.removeSourceDebt,
    findSourceDebt: debts.findSourceDebt,
    openingBalance: debts.openingBalance,
    setOpeningBalance: debts.setOpeningBalance,
    setDue: debts.setDue,
    openDebts: debts.openDebts,
    settle: debts.settle,
    accountSummary: debts.accountSummary,
    debtors: debts.debtors,
    accountStatement: debts.accountStatement,
  };
  return {
    ledger,
    core: { settleAccount: debts.settleAccount, unallocate },
  };
};

export type { LedgerStore };
export { PAYING_CREDIT_KINDS, createLedgerStore };
