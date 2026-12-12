import type { Kurus } from "@handijitcom/decimal";

import type { MovementId } from "../../types/ids";
import type { AllocationTarget, OverpaymentRule } from "../../types/ledger";

/** An open item as the allocation planner reads it. */
type OpenItem = {
  id: MovementId;
  kind: string;
  dueDate: string;
  date: string;
  openAmount: Kurus;
};

/** How `planAllocation` orders and limits the items, besides the kinds. */
type AllocationPlanOptions = {
  /** Kinds closed first, in this order; then the rest. Default none. */
  kindPriority?: readonly string[];
  /** Items past due on `asOf` (due before it) first. Default false. */
  overdueFirst?: boolean;
  /** `advance`: only items past due on `asOf` are closed, the rest of the amount stays open. */
  overpayment?: OverpaymentRule;
  /** `YYYY-MM-DD`; required with `overdueFirst` or `overpayment: "advance"`. */
  asOf?: string;
};

/**
 * How `amount` closes the open items of the other side: the kinds of `kindPriority` first, in
 * its order, then the oldest due date, the oldest date and the oldest id (UUIDv7 ids sort by
 * time); each item takes what it still has open until the amount runs out. What is left over
 * stays open on the paying movement (an advance). With `overdueFirst`, the items past due on
 * `asOf` come before the rest (each part in the order above, önce gecikmiş); with
 * `overpayment: "advance"`, items not yet due are not closed at all. The third argument may be
 * the kind priority alone.
 */
const planAllocation = (
  amount: Kurus,
  items: readonly OpenItem[],
  options: readonly string[] | AllocationPlanOptions = []
): AllocationTarget[] => {
  const {
    kindPriority = [],
    overdueFirst = false,
    overpayment = "not-due",
    asOf,
  }: AllocationPlanOptions = Array.isArray(options)
    ? { kindPriority: options as readonly string[] }
    : (options as AllocationPlanOptions);
  const byDay = overdueFirst || overpayment === "advance";
  if (byDay && asOf === undefined)
    throw new TypeError(
      'planAllocation: pass asOf with overdueFirst or overpayment "advance"'
    );
  const overdue = (item: OpenItem): number =>
    overdueFirst && item.dueDate < (asOf as string) ? 0 : 1;
  const rank = (kind: string): number => {
    const index = kindPriority.indexOf(kind);
    return index === -1 ? kindPriority.length : index;
  };
  const ordered = items
    .filter(
      (item) =>
        item.openAmount > 0 &&
        (overpayment !== "advance" || item.dueDate < (asOf as string))
    )
    .sort(
      (a, b) =>
        overdue(a) - overdue(b) ||
        rank(a.kind) - rank(b.kind) ||
        a.dueDate.localeCompare(b.dueDate) ||
        a.date.localeCompare(b.date) ||
        a.id.localeCompare(b.id)
    );
  const plan: AllocationTarget[] = [];
  let left: number = amount;
  for (const item of ordered) {
    if (left <= 0) break;
    const take = Math.min(left, item.openAmount) as Kurus;
    plan.push({ movementId: item.id, amount: take });
    left -= take;
  }
  return plan;
};

export type { AllocationPlanOptions, OpenItem };
export { planAllocation };
