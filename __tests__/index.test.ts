import { describe, expect, test } from "vitest";

import * as pure from "../lib/index";
import * as react from "../lib/react";
import * as sqlite from "../lib/sqlite";
import * as testing from "../lib/testing";

// The public surface of every entry, name for name (NPM_PACKAGE.md section 12): a name missing
// or added here is a breaking change or a new feature, never an accident.

const PURE_EXPORTS = [
  "ACCOUNT_LINE_PARTIAL",
  "ACCOUNT_STATEMENT_TEMPLATE_KEY",
  "accountLine",
  "accountLinePartial",
  "accountStatementData",
  "accountStatementFile",
  "accountStatementTemplate",
  "balanceInWords",
  "buildCustomerStatement",
  "statementRowDetail",
  "contactFields",
  "contactFilters",
  "contactMoneyField",
  "debtorsReport",
  "defaultAccountName",
  "followedAccountName",
  "arrangeDueParts",
  "duePartsSql",
  "fitDueParts",
  "openDueParts",
  "spreadDueParts",
  "storeDueParts",
  "dueDaySql",
  "fromContactAmount",
  "toContactAmount",
  "ACCOUNT_FIELD_LIMITS",
  "ACCOUNT_KINDS",
  "CONTACT_FIELD_LIMITS",
  "CONTACT_IMPORT_FIELDS",
  "CONTACT_KINDS",
  "CONTACT_ROLES",
  "DEFAULT_AGING_BUCKETS",
  "LIFECYCLES",
  "LINK_KINDS",
  "LOCATION_KINDS",
  "MEMBER_ROLES",
  "MOVEMENT_KINDS",
  "PARTY_DERIVED_EVENTS",
  "NOTE_CHANNELS",
  "PREFERRED_CHANNELS",
  "OPENING_IMPORT_FIELDS",
  "PARENT_KINDS",
  "PARTY_RECORD_TYPES",
  "PARTY_REFUSAL_CODES",
  "PARTY_TEXTS",
  "PartyError",
  "SETTLING_KINDS",
  "STATEMENT_TEMPLATE_KEY",
  "TAX_PROFILES",
  "UNDUE_KINDS",
  "UNKNOWN_TCKN",
  "ageItems",
  "agingBucketLabels",
  "agingBucketOf",
  "agingTable",
  "buildAccountStatement",
  "buildStatement",
  "cellAmount",
  "cellDay",
  "cellInteger",
  "cellRate",
  "cellText",
  "checkTaxNumber",
  "computeDueDate",
  "contactsTable",
  "dueRuleLabel",
  "invalidFields",
  "isCurrentOn",
  "isCustomerKind",
  "isLanguageCode",
  "isMovementKindName",
  "isParentKind",
  "isPartyError",
  "isSupplierKind",
  "isValidAgingBuckets",
  "isValidDueRule",
  "isValidEDocumentAlias",
  "lifecycleStatus",
  "linkKindLabel",
  "memberRoleLabel",
  "movementKindLabel",
  "movementLabel",
  "normalizeCoordinates",
  "openItemsOnSql",
  "openingBalanceSql",
  "overdueDaysOf",
  "parentKindLabel",
  "parseContactKind",
  "parseContactRole",
  "partyError",
  "planAllocation",
  "statementDocumentData",
  "statementTable",
  "statementTemplate",
  "validateAccount",
  "validateContact",
  "weightedAverageDays",
];

const SQLITE_EXPORTS = [
  "contactPersonRecordService",
  "contactRecordService",
  "customerStatement",
  "tagRecordService",
  "PARTY_MODULE",
  "PARTY_SCHEMA_SQL",
  "PARTY_SCHEMA_STEPS",
  "PARTY_SCHEMA_VERSION",
  "PARTY_TABLES",
  "createPartyStore",
  "migratePartySchema",
  "partySchemaVersion",
];

const REACT_EXPORTS = [
  "Amount",
  "ContactCard",
  "ContactForm",
  "ContactList",
  "LedgerTable",
  "PartyTextsProvider",
  "usePartyTexts",
];

const TESTING_EXPORTS = [
  "auditPartyMerge",
  "createMemoryCashBridge",
  "findPartyReferences",
];

describe("the public surface", () => {
  test.each([
    ["@handijitcom/domain-party", pure, PURE_EXPORTS],
    ["@handijitcom/domain-party/sqlite", sqlite, SQLITE_EXPORTS],
    ["@handijitcom/domain-party/react", react, REACT_EXPORTS],
    ["@handijitcom/domain-party/testing", testing, TESTING_EXPORTS],
  ])("%s exports exactly its list", (_entry, entry, expected) => {
    expect(Object.keys(entry).sort()).toEqual([...expected].sort());
  });

  test("the record types other modules name, and the frozen tables", () => {
    expect(pure.PARTY_RECORD_TYPES).toMatchObject({
      contact: "party.contact",
      account: "party.account",
      location: "party.location",
    });
    expect(Object.isFrozen(pure.PARTY_REFUSAL_CODES)).toBe(true);
    expect(Object.keys(sqlite.PARTY_TABLES).length).toBeGreaterThan(10);
    expect(
      Object.values(sqlite.PARTY_TABLES).every((table) =>
        table.name.startsWith("party_")
      )
    ).toBe(true);
  });
});
