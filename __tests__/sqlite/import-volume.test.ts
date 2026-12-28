import {
  defineRecord,
  serviceRecordOps,
  type RecordImportReport,
} from "@handijitcom/engine-kit";
import { describe, expect, test } from "vitest";

import { contactFields } from "../../lib/index";
import { contactRecordService } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { cpuMs } from "../support/cpu";
import { openStore } from "../support/db";

const RECORD = defineRecord({
  id: "account",
  module: "party",
  class: "main",
  channel: "party.account",
  terms: { one: "account", many: "account.plural" },
  fields: contactFields({
    kinds: [
      { value: "person", label: "Bireysel" },
      { value: "company", label: "Kurumsal" },
    ],
    opening: "both",
  }),
  title: "name",
  list: {
    columns: [{ field: "name" }],
    defaultSort: { field: "name", direction: "asc" },
  },
  import: { duplicates: ["phone", "tax_number"] },
});

const phoneOf = (n: number): string => `0532${String(1_000_000 + n)}`;

/** A file with this many customers, and an import of rows of which a tenth are known. */
const openWith = (customers: number, keyedBy: "account" | "contact") => {
  const { store, data } = openStore({ cash: createMemoryCashBridge() });
  data.transaction(() => {
    for (let n = 0; n < customers; n += 1)
      store.contacts.save({
        kind: "customer",
        name: `Müşteri ${String(n)}`,
        phone: phoneOf(n),
      });
  });
  const service = contactRecordService(store, {
    context: data,
    today: () => "2026-11-12",
    keyedBy,
    kinds: { person: { entity: "person" }, company: { entity: "company" } },
  });
  const ops = serviceRecordOps(RECORD, service, {
    track: (_, work) => data.transaction(work),
    transaction: (work) => data.transaction(work),
  });
  return (rows: number) => {
    const started = cpuMs();
    const report = (
      ops["party.account:import-preview"] as (
        input: unknown
      ) => RecordImportReport
    )({
      fileName: "musteriler.xlsx",
      mapping: { name: 0, phone: 1, opening_balance: 2 },
      rows: Array.from({ length: rows }, (_, n) => [
        `Yeni ${String(n)}`,
        phoneOf(n % 10 === 0 ? n : customers + n),
        "150,00",
      ]),
    });
    return { report, ms: cpuMs() - started };
  };
};

// Guard: every row searched the whole list and read its record by a scan: 1,000 rows into 5,000
// customers took 64 to 134 seconds.
describe("an import into a full file", () => {
  test.each(["account", "contact"] as const)(
    "by %s, stays fast however many customers there are",
    (keyedBy) => {
      const few = openWith(500, keyedBy);
      const many = openWith(5000, keyedBy);
      few(100);
      const small = few(1000);
      const large = many(1000);
      expect(large.report).toMatchObject({ createCount: 1000, errorCount: 0 });
      expect(
        large.report.rows.filter(({ candidates }) => candidates?.length === 1)
      ).toHaveLength(100);
      expect(large.ms).toBeLessThan(5000);
      // Ten times the customers: the time stays far from ten times.
      expect(large.ms).toBeLessThan(small.ms * 3 + 200);
    },
    120_000
  );
});
