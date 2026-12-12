import { newId } from "@handijitcom/data";
import { BASE_CURRENCY, BASE_RATE, toBase } from "@handijitcom/decimal";
import type {
  LedgerService,
  CashBridge,
  CashEntry,
  CashRecord,
  MovementId,
} from "@handijitcom/domain-party";
import { minorUnitOf } from "@handijitcom/tr-codes";

/** A cash entry the fake bridge holds, with its record and whether it was reversed. */
type RecordedCashEntry = CashEntry & { record: CashRecord; reversed: boolean };

/** Options of `createMemoryCashBridge`. */
type MemoryCashBridgeOptions = {
  /**
   * The ledger, read when an entry comes: given, the fake behaves as `@handijitcom/domain-treasury`
   * does, posting the movement itself (`treasury.movement`, the cash side's lira value) and
   * reversing it through the ledger. Left out, it only records, and the ledger posts.
   */
  ledger?: () => LedgerService;
  /** Refuse every entry with this error (a closed cash day, a missing account). */
  failWith?: Error;
};

/**
 * A cash and bank module in memory, for a program's tests of `ledger.collect`, `ledger.pay` and
 * a reversal through the bridge: it keeps every entry it was asked to write, gives each a
 * `treasury.movement` record with a UUIDv7, and marks them reversed.
 */
const createMemoryCashBridge = ({
  ledger,
  failWith,
}: MemoryCashBridgeOptions = {}): CashBridge & {
  entries: RecordedCashEntry[];
} => {
  const entries: RecordedCashEntry[] = [];
  return {
    entries,
    record: (entry) => {
      if (failWith !== undefined) throw failWith;
      const record: CashRecord = {
        sourceType: "treasury.movement",
        sourceId: newId<"treasury.movement">(),
      };
      entries.push({ ...entry, record, reversed: false });
      if (ledger !== undefined) {
        const cash = entry.cash;
        ledger().post({
          accountId: entry.accountId,
          date: entry.date,
          kind: entry.direction === "in" ? "collection" : "payment",
          side: entry.direction === "in" ? "credit" : "debit",
          amount: entry.amount,
          rate: entry.rate,
          rateDate: entry.rateDate,
          ...(cash === null
            ? {}
            : {
                amountBase:
                  cash.currency === BASE_CURRENCY
                    ? cash.amount
                    : toBase(cash.amount, cash.rate ?? BASE_RATE, {
                        minorDigits: minorUnitOf(cash.currency),
                      }),
              }),
          ...record,
          reference: entry.reference,
          description: entry.description,
        });
      }
      return record;
    },
    reverse: (request) => {
      const entry = entries.find(
        (item) => item.record.sourceId === request.sourceId
      );
      if (entry === undefined)
        throw new Error(
          `createMemoryCashBridge: no entry ${request.sourceType}:${request.sourceId}`
        );
      entry.reversed = true;
      ledger?.().reverse(request.movementId as MovementId, {
        date: request.date,
        reason: request.reason,
      });
    },
  };
};

export type { MemoryCashBridgeOptions, RecordedCashEntry };
export { createMemoryCashBridge };
