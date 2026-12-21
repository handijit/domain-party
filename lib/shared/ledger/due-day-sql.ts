import type { DueBasis } from "../../types/ledger";
import { SETTLING_KINDS } from "./movement-kinds";

const BY_BASIS: Readonly<Record<DueBasis, string>> = {
  agreed: "d.due_on",
  terms: `COALESCE(d.due_on, CASE WHEN m.kind NOT IN (${SETTLING_KINDS.map(
    (kind) => `'${kind}'`
  ).join(", ")}) THEN m.due_date END)`,
};

/**
 * The day an open debt is late from, as SQL over its movement (`party_movement m`) and its payment
 * day (`party_item_due d`, live, left joined): the ledger's own reading of `DueBasis`, for a
 * report's source or a host's query. A debt with no such day reads null and is never late.
 */
const dueDaySql = (dueBy: DueBasis): string => {
  if (!Object.hasOwn(BY_BASIS, dueBy))
    throw new RangeError(
      `dueBy must be agreed or terms, received ${JSON.stringify(dueBy)}`
    );
  return BY_BASIS[dueBy];
};

export { dueDaySql };
