import { toNumber } from "@handijitcom/decimal";
import { minorUnitOf } from "@handijitcom/tr-codes";

// A sheet's number cell holds a real number: an amount is written in units of its currency,
// read exactly from its decimal text (data contract §4.4), never divided as a double.
const unitsOf = (amount: number, currency: string): number =>
  toNumber(amount, minorUnitOf(currency));

export { unitsOf };
