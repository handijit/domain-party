import { toNumber } from "@handijitcom/decimal";
import { minorUnitOf } from "@handijitcom/tr-codes";

// A sheet's number cell holds a real number: an amount is written in units of its currency,
// read exactly from its decimal text (data contract §4.4), never divided as a double.
const unitsOf = (amount: number, currency: string): number =>
  toNumber(amount, minorUnitOf(currency));

/** A calendar day as a sheet's date cell: written GG.AA.YYYY, and sorted as a day. */
const dayCell = (day: string | null): Date | null =>
  day === null ? null : new Date(`${day}T00:00:00.000Z`);

export { dayCell, unitsOf };
