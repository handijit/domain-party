import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import {
  createDocTemplateStore,
  createOutputs,
  migrateDocTemplateSchema,
} from "@handijitcom/doc-template/sqlite";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";

import { ACCOUNT_LINE_PARTIAL } from "../../lib/index";
import { ENGINE_ACCOUNT_LINE } from "../support/service-engine";

/* A document handed out is printed again as it was; the ones after it say no older debt. */

/** A program over one file, whose invoice ends with `partial`. */
const program = (db: DatabaseSync, partial: string) => {
  const data = createDataContext(db, { actor: () => "u1" });
  const outputs = createOutputs({
    data,
    store: createDocTemplateStore(data),
    company: () => ({ name: "Örnek Oto Servis" }),
    stylesheet: "",
  });
  outputs.register({
    code: "invoice",
    layouts: {
      A4: {
        key: "invoice.a4",
        name: "Fatura",
        kind: "invoice",
        source: `<p>Fatura {{no}}</p>\n${partial}`,
      },
    },
    data: (no) => ({
      no,
      account: {
        previous: "1.200,00 TL borçlu",
        document: "500,00 TL",
        paid: null,
        total: "1.700,00 TL borçlu",
        credit: { previous: null, total: null },
      },
    }),
    frozen: () => true,
  });
  outputs.install();
  /** Prints it; a final document is kept as it is first printed. */
  return (record: string): string =>
    outputs.render({ output: "invoice", record, layout: "A4" }).html;
};

test("a document kept with its debt line prints it for good; a new one has none", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrateDataTables(db);
  migrateDocTemplateSchema(db);
  const kept = program(db, ENGINE_ACCOUNT_LINE)("SFT-1");
  expect(kept).toContain("1.700,00 TL borçlu");

  const updated = program(db, ACCOUNT_LINE_PARTIAL);
  expect(updated("SFT-1")).toBe(kept);
  const fresh = updated("SFT-2");
  expect(fresh).toContain("Fatura SFT-2");
  expect(fresh).not.toMatch(/borcunuz|borçlu|1\.700/);
});
