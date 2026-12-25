import { fillText } from "@handijitcom/app-kit";

import type { DueRule, ParentKind } from "../../types/contact";
import type { Movement } from "../../types/ledger";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/** A due rule in words ("30 gün vadeli", "Peşin"). */
const dueRuleLabel = (
  rule: DueRule | null,
  texts: PartyTexts = PARTY_TEXTS
): string => {
  if (rule === null) return texts.dueRules.none;
  return rule.kind === "day-of-month"
    ? fillText(texts.dueRules["day-of-month"], { day: rule.day })
    : fillText(texts.dueRules[rule.kind], { days: rule.days });
};

/** A movement kind's name; a kind the texts do not know is shown as written. */
const movementKindLabel = (
  kind: string,
  texts: PartyTexts = PARTY_TEXTS
): string => texts.movementKinds[kind] ?? kind;

/** A movement's line text: its kind; a reversal is "Tahsilat iptali", or the kind and "Ters kayıt". */
const movementLabel = (
  movement: Movement,
  texts: PartyTexts = PARTY_TEXTS
): string => {
  const kind = movementKindLabel(movement.kind, texts);
  return movement.reversalOf === null
    ? kind
    : (texts.cancelledKinds[movement.kind] ??
        `${kind} (${texts.statement.reversal})`);
};

/** A member role's name; a role the texts do not know is shown as written. */
const memberRoleLabel = (
  role: string,
  texts: PartyTexts = PARTY_TEXTS
): string => texts.memberRoles[role] ?? role;

/** A bond's kind; a kind the texts do not know is shown as written. */
const linkKindLabel = (kind: string, texts: PartyTexts = PARTY_TEXTS): string =>
  texts.linkKinds[kind] ?? kind;

/** A parent account's kind ("Zincir", "Site yönetimi"). */
const parentKindLabel = (
  kind: ParentKind,
  texts: PartyTexts = PARTY_TEXTS
): string => texts.parentKinds[kind];

export {
  dueRuleLabel,
  linkKindLabel,
  memberRoleLabel,
  movementKindLabel,
  movementLabel,
  parentKindLabel,
};
