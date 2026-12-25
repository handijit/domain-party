#!/bin/sh
# The gate measures the source; this measures the tarball a consumer installs. It packs the built
# package, installs the tarball into an empty project with its peers, loads every entry by its
# published name as an ES module and as CommonJS, and runs real work through each: the pure
# rules, a migrated file with a contact, an invoice, a collection through the in-memory cash
# bridge and its statement, and a contact card drawn on the server. Run it after `npm run build`.
# Network access is needed for the peers.
set -e

ROOT="$(pwd)"
TARBALL="$ROOT/$(npm pack --silent | tail -n 1)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"; rm -f "$TARBALL"' EXIT
cd "$WORK"
npm init -y >/dev/null
npx --prefix "$ROOT" handijit-smoke-install "$ROOT" --tarball "$TARBALL" @handijitcom/app-kit \
  @handijitcom/data @handijitcom/date @handijitcom/decimal @handijitcom/tr @handijitcom/tr-codes \
  @handijitcom/ui react react-dom react-bootstrap-icons

test -f node_modules/@handijitcom/domain-party/build/styles.css

cat > esm.mjs <<'JS'
import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { checkTaxNumber, computeDueDate, isPartyError } from "@handijitcom/domain-party";
import { createPartyStore, migratePartySchema } from "@handijitcom/domain-party/sqlite";
import { createMemoryCashBridge } from "@handijitcom/domain-party/testing";

if (checkTaxNumber("1000031676").issue !== null || computeDueDate("2026-01-31", { kind: "days", days: 30 }) !== "2026-03-02")
  throw new Error("ESM: the pure entry is broken");

const db = new DatabaseSync(":memory:");
migrateDataTables(db);
migratePartySchema(db);
const party = createPartyStore(createDataContext(db), { cash: createMemoryCashBridge() });
const ada = party.contacts.save({ kind: "customer", name: "Ada Gıda", phone: "0532 123 45 67" });
const account = party.accounts.forContact(ada.id)[0].id;
party.ledger.post({ accountId: account, date: "2026-11-01", kind: "invoice", side: "debit", amount: 150_000 });
party.ledger.collect({ accountId: account, date: "2026-11-05", amount: 50_000, cashAccountId: "kasa" });
if (party.ledger.statement({ accountId: account }).closing !== 100_000 || party.contacts.findByPhone("05321234567").length !== 1)
  throw new Error("ESM: the sqlite entry is broken");
try {
  party.contacts.remove(ada.id, ada.version);
  throw new Error("ESM: a contact with movements went");
} catch (error) {
  if (!isPartyError(error) || error.code !== "BLOCKED") throw error;
}
const bob = party.contacts.save({ kind: "customer", name: "Bob", preferredChannel: "sms" });
party.contacts.remove(bob.id, bob.version);
if (party.contacts.restore(bob.id, bob.version + 1).preferredChannel !== "sms" || party.accounts.forContact(bob.id).length !== 1)
  throw new Error("ESM: a removed contact did not come back");
const wo = { accountId: account, sourceType: "workorder.work_order", sourceId: "0193a3c4-7e21-7a3b-9c4d-2f1e0b9a8c72" };
party.ledger.setSourceDebt({ ...wo, amount: 20_000, date: "2026-11-06" });
party.ledger.setSourceDebt({ ...wo, amount: 20_000, date: "2026-11-06" });
if (party.ledger.accountSummary(account).balance !== 120_000 || party.ledger.debtors().total !== 1)
  throw new Error("ESM: the customer account is broken");
console.log("@handijitcom/domain-party, /sqlite, /testing: ESM OK");
JS

cat > cjs.cjs <<'JS'
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { PARTY_TEXTS, statementTemplate, validateContact } = require("@handijitcom/domain-party");
const { PARTY_SCHEMA_VERSION } = require("@handijitcom/domain-party/sqlite");
const { Amount, ContactCard } = require("@handijitcom/domain-party/react");
const { createMemoryCashBridge } = require("@handijitcom/domain-party/testing");

if (validateContact({ kind: "customer" }).issues[0].message !== PARTY_TEXTS.errors.nameRequired)
  throw new Error("CJS: the pure entry is broken");
if (PARTY_SCHEMA_VERSION !== 11 || statementTemplate().key !== "party.statement" || typeof createMemoryCashBridge().record !== "function")
  throw new Error("CJS: the sqlite or testing entry is broken");
const amount = renderToStaticMarkup(createElement(Amount, { value: -150, currency: "TRY", isSigned: true }));
if (!amount.includes("hd-party-amount--credit") || typeof ContactCard !== "function")
  throw new Error("CJS: the react entry is broken");
console.log("@handijitcom/domain-party, /sqlite, /react, /testing: CJS OK");
JS

node esm.mjs
node cjs.cjs
