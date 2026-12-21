import type { Kurus } from "@handijitcom/decimal";
import { PARTY_RECORD_TYPES } from "@handijitcom/domain-party";
import type { AccountId } from "@handijitcom/domain-party";

import type { StoreContext } from "./context";
import type { LedgerApi } from "./store-types";

/**
 * Takes an account's devir back (a reversal, the ledger is only added to), so that an account
 * just opened with its "Önceki borcu" can go again. Answers false, writing nothing, when the
 * account ever had another movement: it has been used since.
 */
const createOpeningUndo =
  (ctx: StoreContext, ledger: LedgerApi) =>
  (id: AccountId): boolean => {
    const isUsed =
      ctx.get(
        `SELECT 1 AS found FROM party_movement WHERE account_id = ?
           AND (source_type IS NOT ? OR source_id <> account_id) LIMIT 1`,
        id,
        PARTY_RECORD_TYPES.account
      ) !== undefined;
    if (isUsed) return false;
    ledger.setOpeningBalance({
      accountId: id,
      date: ctx.today(),
      amount: 0 as Kurus,
    });
    return true;
  };

export { createOpeningUndo };
