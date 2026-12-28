import { isCalendarDate } from "@handijitcom/data";
import type { SqlValue } from "@handijitcom/data/sqlite";
import { BASE_CURRENCY, mulDiv } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import {
  PARTY_DERIVED_EVENTS,
  buildAccountStatement,
  arrangeDueParts,
  duePartsSql,
  fitDueParts,
  openDueParts,
  overdueDaysOf,
  PARTY_RECORD_TYPES,
  partyError,
  spreadDueParts,
  storeDueParts,
} from "@handijitcom/domain-party";
import type {
  AccountId,
  AccountStatement,
  AccountStatementQuery,
  AccountSummary,
  Allocation,
  DebtorQuery,
  DebtorRow,
  DueBasis,
  DuePart,
  FieldIssue,
  Movement,
  MovementId,
  MovementOrigin,
  MovementSide,
  OpenDebt,
  OpeningBalance,
  OpeningBalanceInput,
  PartyLedgerEvent,
  PostingInput,
  Receivables,
  ReceivablesQuery,
  ReverseOptions,
  SetDueInput,
  SourceDebtInput,
  SourceDebtKey,
  SourceDebtResult,
  SourceDebtsInput,
  SourceKey,
  StoredDuePart,
} from "@handijitcom/domain-party";

import { invalid } from "./account-store";
import type { StoreContext } from "./context";
import type { Prepared } from "./ledger-store";
import type { Readers } from "./readers";
import type { LedgerApi } from "./store-types";
import {
  clamp,
  MOVEMENT_SELECT,
  type MovementRow,
  offsetOf,
  toMovement,
} from "./rows";
import { searchClauses } from "./record-list";

/** What the customer account reuses of the ledger's own steps. */
type DebtCore = {
  checkSource: (sourceType: string | null, sourceId: string | null) => void;
  prepare: (input: PostingInput) => Prepared;
  insert: (movement: Prepared, origin: MovementOrigin) => Movement;
  reverseMovement: (
    original: Movement,
    options: ReverseOptions,
    countsFrom?: string | null
  ) => Movement;
  allocate: (
    debitId: MovementId,
    creditId: MovementId,
    amount?: Kurus,
    differenceOn?: string
  ) => Allocation;
  requireMovement: (id: MovementId) => Movement;
};

/** When the movement's source first wrote a movement to the account. */
const POSTED_AT = `COALESCE((SELECT MIN(f.created_at) FROM party_movement f
    WHERE f.source_type = m.source_type AND f.source_id = m.source_id
      AND f.account_id = m.account_id AND f.reversal_of IS NULL), m.created_at)`;
/**
 * A movement's age: its date (the day a debt set again on a later day counts from), then when its source first wrote a movement to the account (a debt
 * set again keeps its place among the oldest), then its id.
 */
const BY_AGE = `COALESCE(m.counts_from, m.date), ${POSTED_AT}, m.id`;
/** The payment day of an open debt (`o`, its agreed day `d`): of its first part still open. */
const OPEN_DUE_DAY = `COALESCE((SELECT MIN(p.due_on) FROM party_due_part p
    WHERE p.movement_id = o.movement_id AND o.open_amount > p.after), d.due_on)`;
const LIVE = "m.reversal_of IS NULL AND m.reversed_by IS NULL";
/**
 * What the statement shows: the live movements, and a debt that stood until a day of its own with
 * the reversal of that day.
 */
const SHOWN = `CASE WHEN m.reversal_of IS NOT NULL THEN m.counts_from IS NOT NULL
    WHEN m.reversed_by IS NULL THEN 1
    ELSE EXISTS (SELECT 1 FROM party_movement k
      WHERE k.id = m.reversed_by AND k.counts_from IS NOT NULL) END`;
/** The day a debt counts from: its own, or the first one's when it was set again later. */
const startOf = ({ countsFrom, date }: Movement): string => countsFrom ?? date;
const signed = ({ amount, side }: Movement): number =>
  side === "debit" ? amount : -amount;

/**
 * What was taken back on a day and what took its place that day are one row: the difference. The
 * debts of one source are netted together: cards made one may hold several on the same day.
 */
const netByDay = (movements: readonly Movement[]): Movement[] => {
  const keyOf = (movement: Movement): string =>
    `${movement.date} ${movement.sourceType ?? ""} ${movement.sourceId ?? movement.id}`;
  const taken = new Set(
    movements.filter(({ reversalOf }) => reversalOf !== null).map(keyOf)
  );
  if (taken.size === 0) return [...movements];
  /** The row that took the place of what was taken back, by its key. */
  const inPlace = new Map<string, Movement>();
  const net = new Map<string, number>();
  for (const movement of movements) {
    const key = keyOf(movement);
    if (!taken.has(key)) continue;
    net.set(key, (net.get(key) ?? 0) + signed(movement));
    if (movement.reversalOf === null && !inPlace.has(key))
      inPlace.set(key, movement);
  }
  return movements.flatMap((movement) => {
    const key = keyOf(movement);
    const row = inPlace.get(key);
    // Nothing took its place: the reversal is the row.
    if (row === undefined) return [movement];
    const difference = net.get(key) as number;
    return movement !== row || difference === 0
      ? []
      : [
          {
            ...movement,
            side: difference < 0 ? ("credit" as const) : ("debit" as const),
            amount: Math.abs(difference) as Kurus,
          },
        ];
  });
};
const WITH_DUE = `${MOVEMENT_SELECT.replace(
  "SELECT ",
  "SELECT d.due_on AS due_on, d.parts AS due_parts, d.version AS due_version, "
)}
LEFT JOIN party_item_due d ON d.movement_id = m.id AND d.deleted_at IS NULL`;

const [ACCOUNT_SETTLED] = PARTY_DERIVED_EVENTS;

type DueRow = {
  id: string;
  version: number;
  due_on: string;
  parts: string | null;
};
/** What is agreed on a debt's payment: the parts it is due in, none when it is due on no day. */
type DuePlan = readonly DuePart[];
const partsOf = (parts: string): StoredDuePart[] =>
  JSON.parse(parts) as StoredDuePart[];
/** How a plan is stored: a debt due on one day has no parts. */
const dueColumns = (
  plan: DuePlan
): { due_on: string; parts: StoredDuePart[] | null } => ({
  due_on: (plan[0] as DuePart).dueOn,
  parts: plan.length === 1 ? null : storeDueParts(plan),
});
type OpenPart = Pick<Movement, "id" | "openAmount">;
type OpenRow = MovementRow & {
  due_on: string | null;
  due_parts: string | null;
  due_version: number | null;
};

/** Each account's open debits put together (`columns`, over their parts). */
const openDebitsSql = (
  dueBy: DueBasis,
  columns: string,
  where = ""
): string => `SELECT o.account_id, ${columns}
  FROM party_open_item o
  LEFT JOIN party_item_due d ON d.movement_id = o.movement_id AND d.deleted_at IS NULL
  ${duePartsSql(dueBy).join}
  WHERE o.side = 'debit' AND ${duePartsSql(dueBy).open} > 0${where} GROUP BY o.account_id`;
const OLDEST = "MIN(o.date) AS oldest";
const earliestDue = (dueBy: DueBasis): string =>
  `MIN(${duePartsSql(dueBy).day}) AS due`;

const DEBTOR_ORDER: Readonly<
  Record<
    NonNullable<DebtorQuery["sort"]>,
    (dir: string, flip: string) => string
  >
> = {
  balance: (dir) => `balance ${dir}, c.name_sort, a.code_sort, a.id`,
  name: (dir) => `c.name_sort ${dir}, a.code_sort ${dir}, a.id ${dir}`,
  oldest: (dir) => `od.oldest IS NULL, od.oldest ${dir}, c.name_sort, a.id`,
  due: (dir) => `od.due IS NULL, od.due ${dir}, c.name_sort, a.id`,
  // Most overdue first is the earliest payment day first.
  overdue: (_dir, flip) => `od.due IS NULL, od.due ${flip}, c.name_sort, a.id`,
};

/** The customer account's part of the ledger, and the settling `collect` reuses. */
type DebtLedger = Pick<
  LedgerApi,
  | "setSourceDebt"
  | "setSourceDebts"
  | "sourceDebts"
  | "openByGroup"
  | "receivables"
  | "removeSourceDebt"
  | "findSourceDebt"
  | "openingBalance"
  | "setOpeningBalance"
  | "setDue"
  | "openDebts"
  | "settle"
  | "accountSummary"
  | "debtors"
  | "accountStatement"
> & {
  /**
   * `settle` inside the caller's transaction, the account already read; with `only`, no more than
   * those movements of one side are closed. `differenceOn` is the day of an exchange difference:
   * a merge is written today, whatever the days of what it matches.
   */
  settleAccount: (
    accountId: string,
    only?: { side: MovementSide; ids: ReadonlySet<string> },
    differenceOn?: string
  ) => Allocation[];
};

/** A source's debt as the upsert takes it. */
type DebtSpec = {
  accountId: AccountId;
  sourceType: string;
  sourceId: string;
  kind: string;
  side: MovementSide;
  /** Whether a live movement on the other side is a conflict (a source's debt) or replaced (devir). */
  sideFixed: boolean;
  origin: MovementOrigin;
  amount: Kurus;
  date: string;
  reference: string;
  description: string;
  dueOn: string | null | undefined;
  dueParts: readonly DuePart[] | undefined;
  rate: Rate6 | undefined;
  rateDate: string | null | undefined;
  reversedOn: string | undefined;
};

/**
 * The customer account (cari, E19, ORTAK §17) over the ledger: a source's debt set again as the
 * record changes (one live movement per source per account, replaced by a reversal and a new
 * movement, never edited), the opening balance (devir), the payment day (vade) of an open debt,
 * settling oldest first, the account's summary, the debtors and the live statement.
 */
const createDebtLedger = (
  ctx: StoreContext,
  readers: Readers,
  core: DebtCore
): DebtLedger => {
  const { get, all, texts, stores } = ctx;
  const errors = texts.errors;
  const { requireAccount } = readers;

  const tell = (
    event: PartyLedgerEvent,
    table: string,
    rowId: string,
    facts: Readonly<Record<string, unknown>>
  ): void => {
    ctx.data.journal.event({ type: event.type, table, rowId, data: facts });
    ctx.onEvent(event);
  };

  const dayOf = (field: string, value: string | undefined): string => {
    const day = value ?? ctx.today();
    if (!isCalendarDate(day))
      throw invalid([{ field, message: errors.dateInvalid }]);
    return day;
  };

  /** A source's live movements on an account: its own, then those a merge brought beside it. */
  const liveOf = (
    sourceType: string,
    sourceId: string,
    accountId: string
  ): Movement[] =>
    all<MovementRow>(
      `${MOVEMENT_SELECT} WHERE m.source_type = ? AND m.source_id = ? AND m.account_id = ?
         AND ${LIVE} ORDER BY m.part_id IS NOT NULL, m.id`,
      sourceType,
      sourceId,
      accountId
    ).map(toMovement);

  /** Those movements as one: the first, with the amounts of all by their side at their average rate. */
  const wholeOf = (rows: readonly Movement[]): Movement | null => {
    const [main] = rows;
    if (main === undefined || rows.length === 1) return main ?? null;
    const sum = (of: "amount" | "amountBase" | "openAmount"): number =>
      rows.reduce(
        (total, row) => total + (row.side === "debit" ? row[of] : -row[of]),
        0
      );
    // Debts of a foreign account keep the lira value they have together.
    const isOneSided = rows.every(({ side }) => side === main.side);
    let taken = 0;
    let rate: number = main.rate;
    for (const row of isOneSided ? rows : []) {
      taken += row.amount;
      rate += mulDiv(row.rate - rate, row.amount, taken);
    }
    return {
      ...main,
      rate: rate as Rate6,
      side: sum("amount") < 0 ? "credit" : "debit",
      amount: Math.abs(sum("amount")) as Kurus,
      amountBase: Math.abs(sum("amountBase")) as Kurus,
      openAmount: Math.abs(sum("openAmount")) as Kurus,
    };
  };

  const findSourceDebt = ({ accountId, sourceType, sourceId }: SourceDebtKey) =>
    wholeOf(liveOf(sourceType, sourceId, accountId));

  // ------------------------------------------------------------------------ settling ---
  /**
   * Only what the matching reads: a payment on an account of thousands of open debts reads them
   * all. The oldest first, and a debt whose payment day (of the first part still open) has not
   * come after every other, the nearest day first.
   */
  const openByAge = (accountId: string, side: MovementSide): OpenPart[] =>
    all<OpenPart>(
      `SELECT m.id, o.open_amount AS openAmount FROM party_open_item o
       JOIN party_movement m ON m.id = o.movement_id
       LEFT JOIN party_item_due d ON d.movement_id = o.movement_id AND d.deleted_at IS NULL
       WHERE o.account_id = ? AND o.side = ?
       ORDER BY CASE WHEN ${OPEN_DUE_DAY} > ? THEN ${OPEN_DUE_DAY} END, ${BY_AGE}`,
      accountId,
      side,
      ctx.today()
    );

  /**
   * Matches the account's open credits, oldest first, with its open debits in `openByAge`'s
   * order: a payment closes what is due before a later instalment, an advance the debt posted
   * after it.
   */
  const settleAccount: DebtLedger["settleAccount"] = (
    accountId,
    only,
    differenceOn
  ) => {
    const openOf = (side: MovementSide): OpenPart[] => {
      const open = openByAge(accountId, side);
      return only?.side === side
        ? open.filter(({ id }) => only.ids.has(id))
        : open;
    };
    // Without an open credit there is nothing to close: a debt posted to an account of thousands of
    // open ones does not read them all.
    const credits = openOf("credit");
    if (credits.length === 0) return [];
    const debits = openOf("debit");
    const left = debits.map((debit) => debit.openAmount as number);
    const made: Allocation[] = [];
    let index = 0;
    for (const credit of credits) {
      let open: number = credit.openAmount;
      while (open > 0 && index < debits.length) {
        const take = Math.min(open, left[index] as number);
        made.push(
          core.allocate(
            (debits[index] as OpenPart).id,
            credit.id,
            take as Kurus,
            differenceOn
          )
        );
        open -= take;
        left[index] = (left[index] as number) - take;
        if (left[index] === 0) index += 1;
      }
    }
    if (made.length > 0)
      tell(
        {
          type: ACCOUNT_SETTLED,
          accountId: accountId as AccountId,
          allocations: made,
        },
        "party_account",
        accountId,
        {
          allocations: made.length,
          amount: made.reduce((sum, allocation) => sum + allocation.amount, 0),
        }
      );
    return made;
  };

  const settle = (accountId: AccountId): Allocation[] =>
    ctx.transaction(() => {
      requireAccount(accountId);
      return settleAccount(accountId);
    });

  // ------------------------------------------------------------------- payment day ---
  const dueRowOf = (movementId: string): DueRow | undefined =>
    get<DueRow>(
      "SELECT id, version, due_on, parts FROM party_item_due WHERE movement_id = ? AND deleted_at IS NULL",
      movementId
    );

  const checkDueOn = (dueOn: string, date: string): void => {
    if (!isCalendarDate(dueOn))
      throw invalid([{ field: "dueOn", message: errors.dateInvalid }]);
    if (dueOn < date)
      throw invalid([{ field: "dueOn", message: errors.dueBeforeDate }]);
  };

  /**
   * What is agreed, as it is written: a day is the whole debt's, parts add up to it exactly.
   * Undefined when nothing is said.
   */
  const planOf = (
    dueOn: string | null | undefined,
    parts: readonly DuePart[] | undefined,
    amount: Kurus,
    date: string,
    field: string
  ): DuePlan | undefined => {
    if (parts === undefined) {
      if (dueOn === undefined) return undefined;
      if (dueOn === null) return [];
      checkDueOn(dueOn, date);
      return [{ dueOn, amount }];
    }
    if (dueOn !== undefined)
      throw new TypeError(
        "ledger: a debt is due on one day or in parts; give one of them"
      );
    for (const part of parts) {
      checkDueOn(part.dueOn, date);
      if (!(Number.isSafeInteger(part.amount) && part.amount > 0))
        throw invalid([{ field, message: errors.duePartInvalid }]);
    }
    if (parts.reduce((sum, part) => sum + part.amount, 0) !== amount)
      throw invalid([{ field, message: errors.duePartsTotal }]);
    return arrangeDueParts(parts);
  };

  const writeDue = (
    movement: Movement,
    plan: DuePlan,
    version?: number
  ): void => {
    const row = dueRowOf(movement.id);
    const stale =
      row !== undefined && version !== undefined && version !== row.version;
    if (plan.length === 0) {
      if (row === undefined) return;
      const removed = stores.itemDue.remove(row.id, version ?? row.version);
      tell(
        {
          type: "party.due.cleared",
          movementId: movement.id,
          accountId: movement.accountId,
        },
        "party_item_due",
        removed.id as string,
        { movementId: movement.id, dueOn: null }
      );
      return;
    }
    const columns = dueColumns(plan);
    const { due_on: dueOn, parts } = columns;
    if (
      row?.due_on === dueOn &&
      row.parts === (parts === null ? null : JSON.stringify(parts)) &&
      !stale
    )
      return;
    const written =
      row === undefined
        ? stores.itemDue.insert({
            movement_id: movement.id,
            account_id: movement.accountId,
            ...columns,
          })
        : stores.itemDue.update(row.id, version ?? row.version, columns);
    tell(
      {
        type: "party.due.set",
        movementId: movement.id,
        accountId: movement.accountId,
        dueOn,
        ...(parts === null ? {} : { parts: plan }),
      },
      "party_item_due",
      written.id as string,
      {
        movementId: movement.id,
        dueOn,
        ...(parts === null ? {} : { parts: plan }),
      }
    );
  };

  const toOpenDebt = (row: OpenRow, today: string): OpenDebt => {
    const movement = toMovement(row);
    const { amount, openAmount } = movement;
    const parts =
      row.due_on === null
        ? []
        : openDueParts(
            row.due_parts === null
              ? [{ dueOn: row.due_on, amount, after: 0 }]
              : partsOf(row.due_parts),
            openAmount,
            today
          );
    const next = parts.find((part) => part.openAmount > 0) ?? parts.at(-1);
    const dueOn = next?.dueOn ?? null;
    const overdueDays = overdueDaysOf(dueOn, today);
    return {
      movement,
      dueOn,
      dueVersion: row.due_version,
      overdue: overdueDays > 0,
      overdueDays,
      overdueAmount: parts.reduce(
        (sum, part) => sum + (part.overdue ? part.openAmount : 0),
        0
      ) as Kurus,
      parts,
    };
  };

  const setDue = ({
    movementId,
    dueOn,
    parts,
    version,
  }: SetDueInput): OpenDebt =>
    ctx.transaction(() => {
      const movement = core.requireMovement(movementId);
      if (dueOn !== null) {
        if (
          movement.side !== "debit" ||
          movement.reversalOf !== null ||
          movement.reversedBy !== null ||
          movement.openAmount === 0
        )
          throw partyError(texts, "dueNotOpen");
      }
      writeDue(
        movement,
        planOf(
          dueOn,
          parts,
          movement.amount,
          startOf(movement),
          "parts"
        ) as DuePlan,
        version
      );
      return toOpenDebt(
        get<OpenRow>(`${WITH_DUE} WHERE m.id = ?`, movement.id) as OpenRow,
        ctx.today()
      );
    });

  const openDebts = ({
    accountId,
    today,
  }: {
    accountId: AccountId;
    today?: string;
  }): OpenDebt[] => {
    requireAccount(accountId);
    const day = dayOf("today", today);
    return all<OpenRow>(
      `${WITH_DUE} WHERE o.account_id = ? AND o.side = 'debit' ORDER BY ${BY_AGE}`,
      accountId
    ).map((row) => toOpenDebt(row, day));
  };

  // ----------------------------------------------------------------------- upsert ---
  const sameAs = (movement: Movement, prepared: Prepared): boolean =>
    movement.kind === prepared.kind &&
    movement.side === prepared.side &&
    startOf(movement) === prepared.date &&
    movement.amount === prepared.amount &&
    movement.amountBase === prepared.amountBase &&
    movement.rate === prepared.rate &&
    movement.rateDate === prepared.rateDate &&
    movement.reference === prepared.reference &&
    movement.description === prepared.description;

  const isSameTotal = (
    whole: Movement,
    prepared: Prepared,
    { rate }: DebtSpec
  ): boolean =>
    whole.amount === prepared.amount &&
    whole.side === prepared.side &&
    startOf(whole) === prepared.date &&
    whole.reference === prepared.reference &&
    whole.description === prepared.description &&
    (rate === undefined || whole.rate === rate);

  const factsOf = (movement: Movement) => ({
    accountId: movement.accountId,
    sourceType: movement.sourceType,
    sourceId: movement.sourceId,
    kind: movement.kind,
    side: movement.side,
    amount: movement.amount,
    date: movement.date,
  });

  /** The day a movement stands until, when it is not taken back as if it never was. */
  const keptUntil = (
    { date }: Movement,
    reversedOn: string | undefined
  ): string | null =>
    reversedOn !== undefined && reversedOn > date ? reversedOn : null;

  const takeBack = (row: Movement, until: string | null): void => {
    if (until === null) core.reverseMovement(row, {});
    else core.reverseMovement(row, { date: until }, startOf(row));
  };

  /**
   * The first day a debt set now can be written on: no earlier than the day its source's last one
   * stood until, or the days before would count both. (`+date`: a bare `MAX(date)` is read by the
   * account's days, every movement of it.)
   */
  const freeFrom = ({ accountId, sourceId, sourceType }: DebtSpec) =>
    (
      get<{ day: string | null }>(
        `SELECT MAX(+date) AS day FROM party_movement WHERE source_type = ? AND source_id = ?
           AND account_id = ? AND reversal_of IS NOT NULL AND counts_from IS NOT NULL`,
        sourceType,
        sourceId,
        accountId
      ) as { day: string | null }
    ).day;

  const upsert = (spec: DebtSpec): SourceDebtResult =>
    ctx.transaction(() => {
      core.checkSource(spec.sourceType, spec.sourceId);
      const account = requireAccount(spec.accountId);
      const issues: FieldIssue[] = [];
      if (!isCalendarDate(spec.date))
        issues.push({ field: "date", message: errors.dateInvalid });
      if (!(Number.isSafeInteger(spec.amount) && spec.amount >= 0))
        issues.push({ field: "amount", message: errors.debtAmountInvalid });
      if (spec.reversedOn !== undefined && !isCalendarDate(spec.reversedOn))
        issues.push({ field: "reversedOn", message: errors.dateInvalid });
      if (issues.length > 0) throw invalid(issues);
      const plan = planOf(
        spec.dueOn,
        spec.amount === 0 ? undefined : spec.dueParts,
        spec.amount,
        spec.date,
        "dueParts"
      );
      const rows = liveOf(spec.sourceType, spec.sourceId, account.id);
      const current = wholeOf(rows);
      if (current !== null && spec.sideFixed && current.side !== spec.side)
        throw partyError(texts, "sourceDebtConflict");
      if (spec.amount === 0) {
        if (current === null)
          return {
            change: "none",
            movement: null,
            previous: null,
            allocations: [],
          };
        for (const row of rows) {
          const until = keptUntil(row, spec.reversedOn);
          const due = dueRowOf(row.id);
          if (due !== undefined && until === null)
            stores.itemDue.remove(due.id, due.version);
          takeBack(row, until);
        }
        const allocations = settleAccount(account.id);
        tell(
          { type: "party.debt.removed", previous: current },
          "party_movement",
          current.id,
          {
            ...factsOf(current),
            amount: 0,
            previousAmount: current.amount,
          }
        );
        return {
          change: "removed",
          movement: null,
          previous: current,
          allocations,
        };
      }
      const prepared = core.prepare({
        accountId: account.id,
        date: spec.date,
        kind: spec.kind,
        side: spec.side,
        amount: spec.amount,
        ...(spec.rate === undefined ? {} : { rate: spec.rate }),
        ...(spec.rateDate === undefined ? {} : { rateDate: spec.rateDate }),
        sourceType: spec.sourceType,
        sourceId: spec.sourceId,
        reference: spec.reference,
        description: spec.description,
      });
      // Of a merged account: the same total leaves each part as it was written.
      const isSame =
        rows.length > 1
          ? isSameTotal(current as Movement, prepared, spec)
          : current !== null && sameAs(current, prepared);
      if (isSame) {
        if (plan !== undefined) {
          const debits = rows
            .filter(({ side }) => side === "debit")
            .sort((a, b) =>
              `${startOf(a)} ${a.id}` < `${startOf(b)} ${b.id}` ? -1 : 1
            );
          // The oldest is closed first: the earliest days are its.
          const own =
            plan.length === 0
              ? []
              : spreadDueParts(
                  plan,
                  debits.map(({ amount }) => amount)
                );
          for (const [index, row] of debits.entries())
            writeDue(row, own[index] ?? []);
        }
        return {
          change: "none",
          movement: findSourceDebt(spec),
          previous: current,
          allocations: [],
        };
      }
      // Another label is no change of what was owed: it is written as if it had always been so.
      const isOwedSame =
        current !== null &&
        current.side === prepared.side &&
        current.amount === prepared.amount &&
        current.amountBase === prepared.amountBase &&
        startOf(current) === prepared.date;
      const reversedOn = isOwedSame ? undefined : spec.reversedOn;
      const free = freeFrom(spec);
      const date = [
        prepared.date,
        free ?? "",
        (current === null && free === null ? undefined : reversedOn) ?? "",
      ].reduce((late, day) => (day > late ? day : late));
      const isLater = date > prepared.date;
      // Of several parts the earliest payment day goes on; one that stood until a day keeps its own.
      const [carried, ...others] = rows
        .flatMap((row) => {
          const due = dueRowOf(row.id);
          const isKept = keptUntil(row, reversedOn) !== null;
          return due === undefined
            ? []
            : [{ ...due, isKept, amount: row.amount }];
        })
        .sort((a, b) => a.due_on.localeCompare(b.due_on));
      for (const due of others)
        if (!due.isKept) stores.itemDue.remove(due.id, due.version);
      // The parts of all go on together, the difference of the amount on the last of them.
      const dues = carried === undefined ? [] : [carried, ...others];
      const carriedPlan = dues.some(({ parts }) => parts !== null)
        ? fitDueParts(
            arrangeDueParts(
              dues.flatMap((due) =>
                due.parts === null
                  ? [{ dueOn: due.due_on, amount: due.amount }]
                  : partsOf(due.parts)
              )
            ),
            prepared.amount
          )
        : dues
            .slice(0, 1)
            .map(({ due_on: dueOn }) => ({ dueOn, amount: prepared.amount }));
      for (const row of rows) takeBack(row, keptUntil(row, reversedOn));
      const inserted = core.insert(
        {
          ...prepared,
          date,
          countsFrom: isLater ? prepared.date : null,
          // The due date is the first debt's.
          ...(isLater && current !== null && startOf(current) === prepared.date
            ? { dueDate: current.dueDate }
            : {}),
        },
        spec.origin
      );
      // An opening credit has no payment day: the one its debt had goes with it.
      if (carried !== undefined && spec.side === "credit") {
        if (!carried.isKept) stores.itemDue.remove(carried.id, carried.version);
      } else if (carried?.isKept === true)
        stores.itemDue.insert({
          movement_id: inserted.id,
          account_id: inserted.accountId,
          ...dueColumns(carriedPlan),
        });
      else if (carried !== undefined)
        stores.itemDue.update(carried.id, carried.version, {
          movement_id: inserted.id,
          ...dueColumns(carriedPlan),
        });
      if (plan !== undefined) writeDue(inserted, plan);
      const allocations = settleAccount(account.id);
      const movement = core.requireMovement(inserted.id);
      if (current === null)
        tell(
          { type: "party.debt.created", movement },
          "party_movement",
          movement.id,
          factsOf(movement)
        );
      else
        tell(
          { type: "party.debt.changed", movement, previous: current },
          "party_movement",
          movement.id,
          {
            ...factsOf(movement),
            previousId: current.id,
            previousAmount: current.amount,
          }
        );
      return {
        change: current === null ? "created" : "changed",
        movement,
        previous: current,
        allocations,
      };
    });

  const setSourceDebt = (input: SourceDebtInput): SourceDebtResult =>
    upsert({
      accountId: input.accountId,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      kind: input.kind ?? "charge",
      side: "debit",
      sideFixed: true,
      origin: "post",
      amount: input.amount,
      date: input.date,
      reference: (input.reference ?? "").trim(),
      description: (input.description ?? "").trim(),
      dueOn: input.dueOn,
      dueParts: input.dueParts,
      rate: input.rate,
      rateDate: input.rateDate,
      reversedOn: input.reversedOn,
    });

  const sourceDebts = ({ sourceType, sourceId }: SourceKey): OpenDebt[] => {
    core.checkSource(sourceType, sourceId);
    const today = ctx.today();
    return all<OpenRow>(
      `${WITH_DUE} WHERE m.source_type = ? AND m.source_id = ? AND m.side = 'debit' AND ${LIVE}
       ORDER BY m.created_at, m.id`,
      sourceType,
      sourceId
    ).map((row) => toOpenDebt(row, today));
  };

  const setSourceDebts = ({
    debts,
    ...source
  }: SourceDebtsInput): Map<AccountId, SourceDebtResult> =>
    ctx.transaction(() => {
      const accounts = new Set([
        ...debts.keys(),
        ...sourceDebts(source).map((debt) => debt.movement.accountId),
      ]);
      return new Map(
        [...accounts].map((accountId) => {
          const debt = debts.get(accountId) ?? (0 as Kurus);
          return [
            accountId,
            setSourceDebt({
              ...source,
              ...(typeof debt === "number" ? { amount: debt } : debt),
              accountId,
            }),
          ];
        })
      );
    });

  const removeSourceDebt: DebtLedger["removeSourceDebt"] = (key) =>
    ctx.transaction(() => {
      const current = findSourceDebt(key);
      return setSourceDebt({
        ...key,
        amount: 0 as Kurus,
        date: current?.date ?? ctx.today(),
      });
    });

  const openingBalance = (accountId: AccountId): OpeningBalance | null => {
    const whole = findSourceDebt({
      accountId,
      sourceType: PARTY_RECORD_TYPES.account,
      sourceId: accountId,
    });
    if (whole === null) return null;
    const { amount, rate, rateDate, side } = whole;
    return { amount, date: startOf(whole), rate, rateDate, side };
  };

  const setOpeningBalance = (input: OpeningBalanceInput): SourceDebtResult => {
    const side = input.side ?? "debit";
    if (
      side === "credit" &&
      (typeof input.dueOn === "string" || input.dueParts !== undefined)
    )
      throw new TypeError(
        "ledger.setOpeningBalance: an opening credit has no payment day; leave dueOn and dueParts out"
      );
    return upsert({
      accountId: input.accountId,
      // The account is the opening balance's source.
      sourceType: PARTY_RECORD_TYPES.account,
      sourceId: input.accountId,
      kind: "opening",
      side,
      sideFixed: false,
      origin: "opening",
      amount: input.amount,
      date: input.date,
      reference: "",
      description: (input.description ?? "").trim(),
      dueOn: input.dueOn,
      dueParts: input.dueParts,
      rate: input.rate,
      rateDate: input.rateDate,
      reversedOn: input.reversedOn,
    });
  };

  // ------------------------------------------------------------------------- reading ---
  const accountSummary = (
    accountId: AccountId,
    { today }: { today?: string } = {}
  ): AccountSummary => {
    const account = requireAccount(accountId);
    const debts = openDebts({
      accountId,
      ...(today === undefined ? {} : { today }),
    });
    const totals = get<{ debit: number; credit: number }>(
      "SELECT debit, credit FROM party_balance WHERE account_id = ?",
      accountId
    );
    const dueDates = debts
      .map((debt) => debt.dueOn)
      .filter((day): day is string => day !== null)
      .sort();
    const dueDate = dueDates[0] ?? null;
    return {
      accountId: account.id,
      currency: account.currency,
      balance: ((totals?.debit ?? 0) - (totals?.credit ?? 0)) as Kurus,
      openItems: debts.length,
      openAmount: debts.reduce(
        (sum, debt) => sum + debt.movement.openAmount,
        0
      ) as Kurus,
      oldestOpenDate:
        debts[0] === undefined ? null : startOf(debts[0].movement),
      dueDate,
      overdueDays: overdueDaysOf(dueDate, dayOf("today", today)),
      overdueAmount: debts.reduce(
        (sum, debt) => sum + debt.overdueAmount,
        0
      ) as Kurus,
    };
  };

  const openByGroup = (
    accountId: AccountId,
    groupOf: (debt: OpenDebt) => string
  ): Record<string, Kurus> => {
    const groups: Record<string, Kurus> = {};
    for (const debt of openDebts({ accountId })) {
      const group = groupOf(debt);
      groups[group] = ((groups[group] ?? 0) +
        debt.movement.openAmount) as Kurus;
    }
    return groups;
  };

  const receivables = ({
    today,
    currency = BASE_CURRENCY,
    dueBy = "agreed",
  }: ReceivablesQuery = {}): Receivables => {
    const row = get<{
      count: number;
      amount: number;
      late: number;
      late_amount: number;
    }>(
      `WITH od AS (${openDebitsSql(dueBy, earliestDue(dueBy))}),
       owed AS (SELECT b.debit - b.credit AS balance, COALESCE(od.due < ?, 0) AS late
         FROM party_balance b
         JOIN party_account a ON a.id = b.account_id AND a.deleted_at IS NULL
         JOIN party_contact c ON c.id = a.contact_id AND c.deleted_at IS NULL
         LEFT JOIN od ON od.account_id = a.id
         WHERE a.currency = ? AND b.debit > b.credit)
       SELECT COUNT(*) AS count, COALESCE(SUM(balance), 0) AS amount,
         COALESCE(SUM(late), 0) AS late, COALESCE(SUM(balance * late), 0) AS late_amount
       FROM owed`,
      dayOf("today", today),
      currency
    ) as { count: number; amount: number; late: number; late_amount: number };
    return {
      count: row.count,
      amount: row.amount as Kurus,
      overdue: { count: row.late, amount: row.late_amount as Kurus },
    };
  };

  const debtors = ({
    today,
    search,
    currency,
    overdueOnly = false,
    dueBy = "agreed",
    sort = "balance",
    direction,
    offset,
    limit,
  }: DebtorQuery = {}): { rows: DebtorRow[]; total: number } => {
    const day = dayOf("today", today);
    const order = DEBTOR_ORDER[sort];
    if (order === undefined)
      throw new RangeError(
        `ledger.debtors: sort must be balance, name, oldest, due or overdue, received ${JSON.stringify(sort)}`
      );
    const dir =
      direction ?? (sort === "balance" || sort === "overdue" ? "desc" : "asc");
    if (dir !== "asc" && dir !== "desc")
      throw new RangeError(
        `ledger.debtors: direction must be asc or desc, received ${JSON.stringify(dir)}`
      );
    const where = [
      "a.deleted_at IS NULL",
      "c.deleted_at IS NULL",
      "b.debit > b.credit",
    ];
    const params: SqlValue[] = [];
    if (currency !== undefined) {
      where.push("a.currency = ?");
      params.push(currency);
    }
    if (overdueOnly) {
      where.push("od.due < ?");
      params.push(day);
    }
    for (const clause of searchClauses(
      search ?? "",
      ["c.search"],
      "c.phone_e164"
    )) {
      where.push(`(${clause.sql})`);
      params.push(...clause.params);
    }
    // What the order or the filter reads of every account's open debits; the rest is read of the
    // page's accounts alone.
    const isByDay = overdueOnly || sort === "due" || sort === "overdue";
    const early = [
      ...(isByDay ? [earliestDue(dueBy)] : []),
      ...(sort === "oldest" ? [OLDEST] : []),
    ].join(", ");
    const rows = all<{
      id: string;
      contact_id: string;
      name: string;
      code: string;
      currency: string;
      balance: number;
      total: number;
    }>(
      `${early === "" ? "" : `WITH od AS (${openDebitsSql(dueBy, early)})`}
       SELECT a.id, a.contact_id, c.name, a.code, a.currency, b.debit - b.credit AS balance,
         COUNT(*) OVER () AS total
       FROM party_balance b JOIN party_account a ON a.id = b.account_id
       JOIN party_contact c ON c.id = a.contact_id
       ${early === "" ? "" : "LEFT JOIN od ON od.account_id = a.id"}
       WHERE ${where.join(" AND ")}
       ORDER BY ${order(dir.toUpperCase(), dir === "desc" ? "ASC" : "DESC")}
       LIMIT ? OFFSET ?`,
      ...params,
      clamp(limit, 200, 2000),
      offsetOf(offset)
    );
    type Open = {
      account_id: string;
      oldest: string;
      due: string | null;
      late: number;
    };
    const open = new Map(
      all<Open>(
        openDebitsSql(
          dueBy,
          `${OLDEST}, ${earliestDue(dueBy)},
           SUM(CASE WHEN ${duePartsSql(dueBy).day} < ? THEN ${duePartsSql(dueBy).open} ELSE 0 END) AS late`,
          ` AND o.account_id IN (${rows.map(() => "?").join(", ")})`
        ),
        day,
        ...rows.map(({ id }) => id)
      ).map((row) => [row.account_id, row])
    );
    return {
      total: rows[0]?.total ?? 0,
      rows: rows.map((row) => {
        // Who owes has an open debit: the open items add up to the balance.
        const { late, oldest, due } = open.get(row.id) as Open;
        return {
          accountId: row.id as AccountId,
          contactId: row.contact_id as DebtorRow["contactId"],
          name: row.name,
          code: row.code,
          currency: row.currency,
          balance: row.balance as Kurus,
          oldestOpenDate: oldest,
          dueDate: due,
          overdueDays: overdueDaysOf(due, day),
          overdueAmount: late as Kurus,
        };
      }),
    };
  };

  /**
   * The movements of an account's records cancelled for good: nothing of the record stands, on any
   * account (a merge moves a movement by taking it back and writing it again). `rows` are the last
   * movement of each and its reversal, unless the statement shows the cancelling already (one of a
   * later day). A movement of no source is a record of its own.
   */
  const cancelledFor = (
    accountId: AccountId
  ): { ids: Set<string>; rows: (MovementRow & { posted_at: string })[] } => {
    const taken = all<MovementRow & { posted_at: string; shown: number }>(
      `${MOVEMENT_SELECT.replace(
        "SELECT ",
        `SELECT ${POSTED_AT} AS posted_at, ${SHOWN} AS shown, `
      )}
       WHERE m.account_id = ? AND m.amount > 0
         AND (m.reversal_of IS NOT NULL OR m.reversed_by IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM party_movement s
           WHERE s.source_type = m.source_type AND s.source_id = m.source_id
             AND s.reversal_of IS NULL AND s.reversed_by IS NULL)
       ORDER BY m.created_at, m.id`,
      accountId
    );
    const recordOf = (row: MovementRow): string =>
      row.source_id === null
        ? (row.reversal_of ?? row.id)
        : `${String(row.source_type)}|${row.source_id}`;
    const told = new Set(
      taken.filter(({ shown }) => shown === 1).map(recordOf)
    );
    const last = new Map<string, MovementRow>();
    for (const row of taken)
      if (row.reversal_of === null) last.set(recordOf(row), row);
    return {
      ids: new Set(taken.map(({ id }) => id)),
      rows: taken.filter((row) => {
        const record = recordOf(row);
        return (
          !told.has(record) &&
          last.get(record)?.id === (row.reversal_of ?? row.id)
        );
      }),
    };
  };

  const accountStatement = ({
    accountId,
    from,
    to,
    cancelled = false,
  }: AccountStatementQuery): AccountStatement => {
    const account = requireAccount(accountId);
    const issues: FieldIssue[] = [];
    if (from !== undefined && !isCalendarDate(from))
      issues.push({ field: "from", message: errors.dateInvalid });
    if (to !== undefined && !isCalendarDate(to))
      issues.push({ field: "to", message: errors.dateInvalid });
    if (
      issues.length === 0 &&
      from !== undefined &&
      to !== undefined &&
      from > to
    )
      issues.push({ field: "to", message: errors.rangeInvalid });
    if (issues.length > 0) throw invalid(issues);
    const gone = cancelled ? cancelledFor(account.id) : null;
    // A reversed movement and its reversal add up to nothing: the statement shows the live ones.
    const standing =
      from === undefined
        ? 0
        : (
            get<{ total: number }>(
              `SELECT COALESCE(SUM(CASE m.side WHEN 'debit' THEN m.amount ELSE -m.amount END), 0) AS total
               FROM party_movement m WHERE m.account_id = ? AND ${SHOWN} AND m.date < ?`,
              account.id,
              from
            ) as { total: number }
          ).total;
    const rows = all<MovementRow & { posted_at: string }>(
      `${MOVEMENT_SELECT.replace("SELECT ", `SELECT ${POSTED_AT} AS posted_at, `)}
       WHERE m.account_id = ? AND ${SHOWN} AND m.amount > 0
         AND (? IS NULL OR m.date >= ?) AND (? IS NULL OR m.date <= ?)
       ORDER BY m.date, ${POSTED_AT}, m.id`,
      account.id,
      from ?? null,
      from ?? null,
      to ?? null,
      to ?? null
    );
    const goneRows = gone?.rows ?? [];
    // One taken back on a later day may have its two rows on both sides of `from`.
    const opening = goneRows
      .filter(({ date }) => from !== undefined && date < from)
      .reduce((sum, row) => sum + signed(toMovement(row)), standing);
    const postedAt = new Map(
      [...rows, ...goneRows].map((row) => [row.id, row.posted_at])
    );
    const placeOf = ({ id, date }: Movement): string =>
      `${date}|${postedAt.get(id) as string}|${id}`;
    const shown = [
      ...netByDay(rows.map(toMovement)),
      ...goneRows
        .filter(
          ({ date }) =>
            (from === undefined || date >= from) &&
            (to === undefined || date <= to)
        )
        .map(toMovement),
    ];
    return buildAccountStatement({
      accountId: account.id,
      currency: account.currency,
      from: from ?? null,
      to: to ?? null,
      opening: opening as Kurus,
      movements:
        goneRows.length === 0
          ? shown
          : shown.sort((a, b) => (placeOf(a) < placeOf(b) ? -1 : 1)),
      postedAt,
      ...(gone === null ? {} : { cancelled: gone.ids }),
      texts,
    });
  };

  return {
    setSourceDebt,
    setSourceDebts,
    sourceDebts,
    openByGroup,
    receivables,
    removeSourceDebt,
    findSourceDebt,
    openingBalance,
    setOpeningBalance,
    setDue,
    openDebts,
    settle,
    settleAccount,
    accountSummary,
    debtors,
    accountStatement,
  };
};

export type { DebtLedger };
export { createDebtLedger };
