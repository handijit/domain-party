/** The movement kinds every store knows; a host adds its own (`dues`, `progress_payment`). */
const MOVEMENT_KINDS: readonly string[] = [
  "invoice",
  // A debt the work itself makes (a work order, a ticket, a sale), set again as it changes
  // (`ledger.setSourceDebt`); an invoice of the same work writes no second debt (ORTAK §17).
  "charge",
  "return",
  "collection",
  "payment",
  "cheque",
  "note",
  "transfer",
  "opening",
  "fx_difference",
  "due_difference",
  "adjustment",
  // A close made outside the program, written by a snapshot import (dış kapama): it settles an
  // open item the new list no longer holds, and its date is when it was paid.
  "import_close",
];

/**
 * Kinds that settle rather than fall due: their due date is their date, and an unmatched one
 * (an advance) is never overdue, aged or listed as due.
 */
const SETTLING_KINDS: readonly string[] = [
  "collection",
  "payment",
  "transfer",
  "import_close",
];

/**
 * Kinds that fall due on no day: what settles, a cheque or a note given (its own day is the
 * paper's, followed there) and goods returned. An open one is matched like any other, and is late
 * only from a payment day given to it by hand.
 */
const UNDUE_KINDS: readonly string[] = [
  ...SETTLING_KINDS,
  "cheque",
  "note",
  "return",
];

const KIND_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * True for a kind name (or a member role) a host may add: lower-case letters, digits and `_`,
 * at most 40.
 */
const isMovementKindName = (value: string): boolean => KIND_NAME.test(value);

/**
 * The record types of this package (`<short name>.<entity>`, catalog §2.6) as other modules name
 * them in their polymorphic references (`entity_type`, `target_type`), and the source type of
 * the exchange-difference movements the ledger writes (data contract §7.2).
 */
const PARTY_RECORD_TYPES = {
  contact: "party.contact",
  contactLink: "party.contact_link",
  location: "party.location",
  account: "party.account",
  movement: "party.movement",
  fxDifference: "party.fx_difference",
} as const;

/** The member roles the texts name; a host may add its own codes (lower-case, digits and `_`). */
const MEMBER_ROLES: readonly string[] = [
  "family",
  "household",
  "employee",
  "guarantor",
  "other",
];

export {
  PARTY_RECORD_TYPES,
  isMovementKindName,
  MEMBER_ROLES,
  MOVEMENT_KINDS,
  SETTLING_KINDS,
  UNDUE_KINDS,
};
