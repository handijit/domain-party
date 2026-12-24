import type { MovementSide } from "../../types/ledger";

/**
 * SQL: one side of an account's opening balance (devir), 0 when it is on the other side or there is
 * none. An account has one devir of its own and those of the accounts merged into it; what is asked
 * is their sum. `accountId` is an SQL expression of the outer query (`a.id`).
 */
const openingBalanceSql = (
  accountId: string,
  side: MovementSide = "debit"
): string => {
  const [plus, minus] =
    side === "debit" ? ["debit", "credit"] : ["credit", "debit"];
  return `MAX(0, COALESCE((SELECT SUM(CASE m.side WHEN '${plus}' THEN m.amount WHEN '${minus}' THEN -m.amount END)
    FROM party_movement m WHERE m.source_type = 'party.account' AND m.source_id = ${accountId}
      AND m.account_id = m.source_id
      AND m.reversal_of IS NULL AND m.reversed_by IS NULL), 0))`;
};

export { openingBalanceSql };
