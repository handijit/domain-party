import type { DueBasis } from "../../types/ledger";
import { SETTLING_KINDS } from "./movement-kinds";

const BY_BASIS: Readonly<Record<DueBasis, (row: string) => string>> = {
  agreed: () => "d.due_on",
  terms: (row) =>
    `COALESCE(d.due_on, CASE WHEN ${row}.kind NOT IN (${SETTLING_KINDS.map(
      (kind) => `'${kind}'`
    ).join(", ")}) THEN ${row}.due_date END)`,
};

/**
 * The day an open debt is late from, as SQL over its payment day (`party_item_due d`, live, left
 * joined) and `row`: the open item itself (`party_open_item o`, which needs no movement read), or
 * its movement (`party_movement m`, the default). The ledger's own reading of `DueBasis`, for a
 * report's source or a host's query. A debt with no such day reads null and is never late.
 */
const dueDaySql = (dueBy: DueBasis, row: "m" | "o" = "m"): string => {
  if (!Object.hasOwn(BY_BASIS, dueBy))
    throw new RangeError(
      `dueBy must be agreed or terms, received ${JSON.stringify(dueBy)}`
    );
  return BY_BASIS[dueBy](row);
};

export { dueDaySql };
