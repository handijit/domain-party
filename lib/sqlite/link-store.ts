import { isCalendarDate } from "@handijitcom/data";
import {
  partyError,
  isCurrentOn,
  isMovementKindName,
  LINK_KINDS,
} from "@handijitcom/domain-party";
import type {
  ContactId,
  ContactLink,
  ContactLinkInput,
  ContactLinkRow,
  FieldIssue,
  LinkId,
  PeriodQuery,
} from "@handijitcom/domain-party";

import { assertVersion, invalid } from "./account-store";
import type { StoreContext } from "./context";
import type { Readers } from "./readers";
import { type LinkRow, toLink } from "./rows";
import type { LinksApi } from "./store-types";
import { sortByKeys } from "./order";

/** The texts' kinds first, in their order; a host's own after them. */
const kindRank = (kind: string): string => {
  const index = LINK_KINDS.indexOf(kind);
  return index === -1 ? `999${kind}` : String(index).padStart(3, "0");
};

/**
 * Bonds between contacts (kişi bağlantısı, data contract §7.1; üye B1, servis X8): a contact's
 * guardian, sibling, household, employer, authorised pick-up person or representative, for a
 * period, whether that contact receives the notices, may be told about the contact, may consent
 * for it, pays for it and is the first to reach.
 */
const createLinkStore = (ctx: StoreContext, readers: Readers): LinksApi => {
  const { get, all, texts, stores } = ctx;
  const errors = texts.errors;

  const getLink = (id: LinkId): ContactLink | null => {
    const row = get<LinkRow>(
      "SELECT * FROM party_contact_link WHERE id = ? AND deleted_at IS NULL",
      id
    );
    return row === undefined ? null : toLink(row);
  };

  const requireLink = (id: LinkId): ContactLink => {
    const link = getLink(id);
    if (link === null) throw partyError(texts, "linkNotFound");
    return link;
  };

  /** The live bonds on one side of the contact, with the other side's code and name. */
  const listSide = (
    side: "contact_id" | "related_id",
    contactId: ContactId,
    { asOf }: PeriodQuery = {}
  ): ContactLinkRow[] => {
    const other = side === "contact_id" ? "related_id" : "contact_id";
    const rows = all<
      LinkRow & { other_code: string; other_name: string; other_sort: string }
    >(
      `SELECT l.*, c.code AS other_code, c.name AS other_name, c.name_sort AS other_sort
       FROM party_contact_link l
       JOIN party_contact c ON c.id = l.${other} AND c.deleted_at IS NULL
       WHERE l.${side} = ? AND l.deleted_at IS NULL`,
      contactId
    );
    return sortByKeys(
      rows,
      (row) => kindRank(row.kind),
      (row) => row.other_sort
    )
      .map((row) => ({
        ...toLink(row),
        otherCode: row.other_code,
        otherName: row.other_name,
      }))
      .filter((link) => asOf === undefined || isCurrentOn(link, asOf));
  };

  const save = (input: ContactLinkInput): ContactLink =>
    ctx.transaction(() => {
      const version = assertVersion("links.save", input);
      const existing =
        version === null ? null : requireLink(input.id as LinkId);
      readers.requireContact(input.contactId);
      readers.requireContact(input.relatedId);
      const issues: FieldIssue[] = [];
      if (input.relatedId === input.contactId)
        issues.push({ field: "relatedId", message: errors.linkSelf });
      const kind = (input.kind ?? existing?.kind ?? "other").trim();
      if (!isMovementKindName(kind))
        issues.push({ field: "kind", message: errors.linkKindInvalid });
      const startsOn =
        input.startsOn === undefined
          ? (existing?.startsOn ?? null)
          : input.startsOn;
      const endsOn =
        input.endsOn === undefined ? (existing?.endsOn ?? null) : input.endsOn;
      for (const [field, day] of [
        ["startsOn", startsOn],
        ["endsOn", endsOn],
      ] as const)
        if (day !== null && !isCalendarDate(day))
          issues.push({ field, message: errors.dateInvalid });
      if (
        isCalendarDate(startsOn) &&
        isCalendarDate(endsOn) &&
        endsOn < startsOn
      )
        issues.push({ field: "endsOn", message: errors.linkDatesInvalid });
      const twin = get<{ id: string }>(
        "SELECT id FROM party_contact_link WHERE contact_id = ? AND related_id = ? AND kind = ? AND deleted_at IS NULL",
        input.contactId,
        input.relatedId,
        kind
      );
      if (twin !== undefined && twin.id !== existing?.id)
        issues.push({ field: "relatedId", message: errors.linkTaken });
      if (issues.length > 0) throw invalid(issues);
      const values = {
        contact_id: input.contactId,
        related_id: input.relatedId,
        kind,
        notify: input.notify ?? existing?.notify ?? false,
        starts_on: startsOn,
        ends_on: endsOn,
        can_be_informed:
          input.canBeInformed ?? existing?.canBeInformed ?? false,
        can_consent: input.canConsent ?? existing?.canConsent ?? false,
        is_payer: input.isPayer ?? existing?.isPayer ?? false,
        is_primary: input.isPrimary ?? existing?.isPrimary ?? false,
        note: (input.note ?? existing?.note ?? "").trim(),
      };
      const row =
        existing === null
          ? stores.link.insert(values)
          : stores.link.update(existing.id, version as number, values);
      return toLink(row as LinkRow);
    });

  return {
    list: (contactId, query) => listSide("contact_id", contactId, query),
    relatedTo: (contactId, query) => listSide("related_id", contactId, query),
    get: getLink,
    save,
    remove: (id, version) =>
      ctx.transaction(() => {
        requireLink(id);
        stores.link.remove(id, version);
      }),
  };
};

export { createLinkStore };
