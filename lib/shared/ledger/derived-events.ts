/**
 * The events the store writes to data's journal by itself, beside what the user did: a payment
 * matched with the debts it pays, a value the program works out of others. The journal keeps them;
 * a list of what was done (İşlem günlüğü) leaves them out, by data's `journalEventSql`.
 */
const PARTY_DERIVED_EVENTS = Object.freeze([
  "party.account.settled",
  "party.contact.derived",
] as const);

export { PARTY_DERIVED_EVENTS };
