import type { ParentKind, Period } from "../../types/contact";

/**
 * The kinds of a bond between two contacts the texts name (`relatedId` is the contact's …); a
 * host may add its own codes (lower-case letters, digits and `_`).
 */
const LINK_KINDS: readonly string[] = [
  "guardian",
  "sibling",
  "household",
  "employer",
  "pickup",
  "representative",
  // The parent account's kinds as a bond (üst hesap): a flat's site management, a branch's
  // chain, a vehicle owner's fleet, a firm's corporate account (no dealer kind).
  "site_management",
  "chain",
  "fleet",
  "corporate",
  // Who stands beside a patient, a child or an animal, and whom to call in an emergency.
  "custodian",
  "spouse",
  "relative",
  "owner",
  "companion",
  "emergency",
  "other",
];

/**
 * The kinds of a location the texts name (lokasyon türü); a host may add its own codes
 * (lower-case letters, digits and `_`).
 */
const LOCATION_KINDS: readonly string[] = [
  "home",
  "workplace",
  "building",
  "flat",
  "area",
  "branch",
  "warehouse",
  "other",
];

/** The kinds of a parent account (üst hesap). */
const PARENT_KINDS: readonly ParentKind[] = [
  "site-management",
  "chain",
  "fleet",
  "corporate",
  "other",
];

/** True for one of `PARENT_KINDS`. */
const isParentKind = (value: unknown): value is ParentKind =>
  (PARENT_KINDS as readonly unknown[]).includes(value);

/**
 * True when the period holds the day (`YYYY-MM-DD`): on or after its start, on or before its
 * end; an open end holds every day on that side.
 */
const isCurrentOn = (period: Period, day: string): boolean =>
  (period.startsOn === null || period.startsOn <= day) &&
  (period.endsOn === null || day <= period.endsOn);

// Decimal degrees with at most six decimals (about 11 cm), latitude first.
const COORDINATES =
  /^\s*([+-]?\d{1,3}(?:\.\d{1,6})?)\s*[,;\s]\s*([+-]?\d{1,3}(?:\.\d{1,6})?)\s*$/;

// "-0", "+5", "5.10" → "0", "5", "5.1": one spelling per point, compared exactly as text.
const canonical = (degrees: string): string => {
  const unsigned = degrees.replace(/^[+-]/, "");
  const [whole = "", fraction = ""] = unsigned.split(".");
  const digits = fraction.replace(/0+$/, "");
  const text = `${String(Number(whole))}${digits === "" ? "" : `.${digits}`}`;
  return degrees.startsWith("-") && text !== "0" ? `-${text}` : text;
};

// Whole degrees and their fraction compared as text: no binary fraction plays a part.
const withinLimit = (degrees: string, limit: number): boolean => {
  const [whole = "", fraction = ""] = degrees.replace(/^-/, "").split(".");
  const value = Number(whole);
  return value < limit || (value === limit && fraction === "");
};

/**
 * A location's coordinates as stored (`"41.008238,28.978359"`): decimal degrees, latitude
 * (−90 to 90) first, then longitude (−180 to 180), separated by a comma, a semicolon or a
 * space; at most six decimals. Empty text is empty; anything else that is not a point is null.
 */
const normalizeCoordinates = (text: string): string | null => {
  if (text.trim() === "") return "";
  const match = COORDINATES.exec(text);
  if (match === null) return null;
  const latitude = canonical(match[1] as string);
  const longitude = canonical(match[2] as string);
  if (!withinLimit(latitude, 90) || !withinLimit(longitude, 180)) return null;
  return `${latitude},${longitude}`;
};

export {
  isCurrentOn,
  isParentKind,
  LINK_KINDS,
  LOCATION_KINDS,
  normalizeCoordinates,
  PARENT_KINDS,
};
