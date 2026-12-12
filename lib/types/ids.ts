import type { Id } from "@handijitcom/data";

// The ids of the module's records: UUIDv7 text, branded with the record type.

/** A contact (`party_contact`). */
type ContactId = Id<"party.contact">;
/** An account, the ledger's subject (`party_account`). */
type AccountId = Id<"party.account">;
/** A member of an account (`party_account_member`). */
type AccountMemberId = Id<"party.account_member">;
/** A ledger movement (`party_movement`). */
type MovementId = Id<"party.movement">;
/** A match of a debit with a credit (`party_allocation`). */
type AllocationId = Id<"party.allocation">;
/** A contact person (`party_contact_person`). */
type PersonId = Id<"party.contact_person">;
/** A further address (`party_contact_address`). */
type AddressId = Id<"party.location">;
/** A bond between two contacts (`party_contact_link`). */
type LinkId = Id<"party.contact_link">;
/** A tag (`party_tag`). */
type TagId = Id<"party.tag">;
/** A contact group (`party_group`). */
type GroupId = Id<"party.group">;
/** A note (`party_note`). */
type NoteId = Id<"party.note">;
/** What every record of a main table carries besides its fields (data contract §2.1). */
type RecordMeta = {
  /** The optimistic lock: pass it back to change or delete the record. */
  version: number;
  /** ISO 8601 UTC. */
  createdAt: string;
  /** ISO 8601 UTC. */
  updatedAt: string;
};

export type {
  AccountId,
  AccountMemberId,
  AddressId,
  AllocationId,
  ContactId,
  GroupId,
  LinkId,
  MovementId,
  NoteId,
  PersonId,
  RecordMeta,
  TagId,
};
