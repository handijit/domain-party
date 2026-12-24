import { fillText } from "@handijitcom/app-kit";
import { isServiceError, ServiceError } from "@handijitcom/data";
import type {
  FieldIssue,
  JsonValue,
  ServiceErrorOptions,
} from "@handijitcom/data";

import type { PartyTexts } from "../texts/party.texts";

/**
 * Why an operation was refused (ORTAK §10):
 *
 * - `INVALID`: an input to correct (`fields` names each field and what to do).
 * - `NOT_FOUND`: the record does not exist (any more).
 * - `CONFLICT`: a source is already posted with other values.
 * - `WRONG_STATUS`: the record does not take this operation in its state (a reversed movement, a
 *   person whose duty ended, a duplicate merged into another card).
 * - `BLOCKED`: something stands on the record (movements, sub-accounts, a location's people, the
 *   host's documents) or the account's credit limit with the `block` risk action.
 *
 * `details.reason` names the refusal (`PartyRefusal`). A stale `version` is data's
 * `VERSION_CONFLICT`.
 */
type PartyErrorCode =
  "INVALID" | "NOT_FOUND" | "CONFLICT" | "WRONG_STATUS" | "BLOCKED";

/**
 * The refusal behind an error, in its `details.reason`: a sentence of `PARTY_TEXTS.errors`,
 * `invalid` (fields to correct) or `contactInUse` (the host's own reason).
 */
type PartyRefusal = keyof PartyTexts["errors"] | "invalid" | "contactInUse";

/** The code of each refusal that is not `INVALID`. */
const PARTY_REFUSAL_CODES: Readonly<
  Partial<Record<PartyRefusal, Exclude<PartyErrorCode, "INVALID">>>
> = Object.freeze({
  contactNotFound: "NOT_FOUND",
  accountNotFound: "NOT_FOUND",
  memberNotFound: "NOT_FOUND",
  personNotFound: "NOT_FOUND",
  linkNotFound: "NOT_FOUND",
  addressNotFound: "NOT_FOUND",
  noteNotFound: "NOT_FOUND",
  tagNotFound: "NOT_FOUND",
  groupNotFound: "NOT_FOUND",
  movementNotFound: "NOT_FOUND",
  allocationNotFound: "NOT_FOUND",
  sourceConflict: "CONFLICT",
  sourceDebtConflict: "CONFLICT",
  dueNotOpen: "WRONG_STATUS",
  alreadyReversed: "WRONG_STATUS",
  reversalOfReversal: "WRONG_STATUS",
  fxNotReversible: "WRONG_STATUS",
  allocationClosed: "WRONG_STATUS",
  replaceEnded: "WRONG_STATUS",
  personEnded: "WRONG_STATUS",
  contactMerged: "WRONG_STATUS",
  accountMerged: "WRONG_STATUS",
  unmergeNotMerged: "WRONG_STATUS",
  unmergeUnknown: "WRONG_STATUS",
  unmergeLater: "BLOCKED",
  unmergeChanged: "BLOCKED",
  unmergeTaken: "BLOCKED",
  contactHasMovements: "BLOCKED",
  accountHasMovements: "BLOCKED",
  hasSubAccounts: "BLOCKED",
  addressHasChildren: "BLOCKED",
  addressHasPersons: "BLOCKED",
  groupInUse: "BLOCKED",
  mergeBelow: "BLOCKED",
  riskExceeded: "BLOCKED",
  contactInUse: "BLOCKED",
});

/**
 * A refusal with a sentence for the user (`message`, Turkish by default), a `code` (ORTAK §10),
 * the fields to correct and `details.reason`: `@handijitcom/data`'s `ServiceError`, so the data
 * process's bridge carries it to a screen with its class, code, fields and details. The sqlite
 * store throws it, a screen shows it. A programmer's mistake (a wrong type, a missing version)
 * is a `TypeError` or a `RangeError` instead.
 */
class PartyError extends ServiceError<PartyErrorCode> {
  constructor(
    message: string,
    code: PartyErrorCode,
    options: ServiceErrorOptions = {}
  ) {
    super(message, code, options);
    this.name = "PartyError";
  }
}

/** True for a `PartyError`, also one from another copy of this package or another process. */
const isPartyError = (value: unknown): value is PartyError =>
  isServiceError(value, "PartyError");

/**
 * A `PartyError` for a refusal (`reason`, a sentence of `texts.errors`): its sentence with the
 * values filled in, the refusal's code and `details` with `reason` beside the ones given.
 */
const partyError = (
  texts: PartyTexts,
  reason: keyof PartyTexts["errors"],
  values: Readonly<Record<string, string | number>> = {},
  details: Readonly<Record<string, JsonValue>> = {}
): PartyError =>
  new PartyError(
    fillText(texts.errors[reason], values),
    PARTY_REFUSAL_CODES[reason] ?? "INVALID",
    { details: { reason, ...details } }
  );

/** A `PartyError` `INVALID` for the fields to correct; the first one's sentence is the message. */
const invalidFields = (issues: readonly FieldIssue[]): PartyError =>
  new PartyError((issues[0] as FieldIssue).message, "INVALID", {
    fields: issues,
    details: { reason: "invalid" },
  });

export type { FieldIssue, PartyErrorCode, PartyRefusal };
export {
  invalidFields,
  isPartyError,
  PARTY_REFUSAL_CODES,
  PartyError,
  partyError,
};
