import type { Kurus } from "@handijitcom/decimal";
import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import type { AccountId, StatementDocument } from "../../lib/index";
import {
  accountLine,
  accountStatementData,
  accountStatementFile,
  accountStatementTemplate,
} from "../../lib/index";
import { contactRecordService, customerStatement } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { openStore, sourceId } from "../support/db";
import { randomOf } from "../support/random";
import {
  ENGINE_STATEMENT_SOURCE,
  engineAccounts,
  engineDebts,
  type EngineInvoice,
  TODAY,
  WORK_ORDER,
} from "../support/service-engine";

// The work order engine's customer account moved here keeps its movements, its balances and its
// words: random histories run through the engine's own code of before and through the package.

const SEEDS = Array.from({ length: 25 }, (_, index) => index + 1);
const NAMES = [
  "Ece Yılmaz",
  "Çınar Oto",
  "Güven Sigorta",
  "İpek Şahin",
  "Ali Kaya",
];

/** A store with these customers, whose clock runs as the other's does. */
const openShop = () => {
  const opened = openStore({ cash: createMemoryCashBridge() });
  const accounts = NAMES.slice(0, 3).map(
    (name) =>
      (
        opened.store.accounts.forContact(
          opened.store.contacts.save({ kind: "customer", name }).id
        )[0] as { id: AccountId }
      ).id
  );
  return { ...opened, accounts };
};

type Shop = ReturnType<typeof openShop>;

/** The ledger's rows without their ids, each naming its account and source by its place. */
const ledgerOf = ({ data, accounts }: Shop) =>
  (
    data.db
      .prepare(
        `SELECT m.account_id, m.date, m.kind, m.side, m.amount, m.reference, m.origin,
           m.source_type, CASE WHEN m.source_type = '${WORK_ORDER}' THEN m.source_id END AS source,
           m.reversal_of IS NOT NULL AS is_reversal, m.reversed_by IS NOT NULL AS is_reversed,
           COALESCE(o.open_amount, 0) AS open, d.due_on
         FROM party_movement m LEFT JOIN party_open_item o ON o.movement_id = m.id
         LEFT JOIN party_item_due d ON d.movement_id = m.id AND d.deleted_at IS NULL
         ORDER BY m.created_at, m.id`
      )
      .all() as { account_id: AccountId }[]
  ).map(({ account_id, ...row }) => ({
    ...row,
    account: accounts.indexOf(account_id),
  }));

describe("the work order engine's customer account", () => {
  test.each(SEEDS)("random history %i reads the same", (seed) => {
    const random = randomOf(seed);
    const before = openShop();
    const after = openShop();
    const invoices = new Map<string, EngineInvoice[]>();
    const deposits = new Set<string>();
    const engine = (shop: Shop) =>
      engineDebts(
        shop.data.db,
        shop.store,
        (accountId) => invoices.get(accountId) ?? [],
        deposits
      );
    const day = () => `2026-11-${String(1 + random.int(12)).padStart(2, "0")}`;
    const orders = Array.from({ length: 5 }, (_, index) => ({
      id: sourceId(index + 1),
      code: `IE00000${String(index + 1)}`,
      openedOn: day(),
    }));
    for (let step = 0; step < 30; step += 1) {
      const kind = random.int(10);
      const who = random.int(3);
      const amount = (1 + random.int(900)) * 100;
      if (kind < 5) {
        const order = random.pick(orders);
        const shares = [0, 1, 2]
          .filter(() => random.chance(0.4))
          .map((place) => [place, random.int(500) * 100] as const);
        const debtsOf = (shop: Shop) =>
          new Map(
            shares.map(([place, share]) => [
              shop.accounts[place] as AccountId,
              share as Kurus,
            ])
          );
        engine(before).sync(order.id, order, debtsOf(before));
        after.store.ledger.setSourceDebts({
          sourceType: WORK_ORDER,
          sourceId: order.id,
          date: order.openedOn,
          reference: order.code,
          debts: debtsOf(after),
        });
      } else if (kind < 8) {
        const date = day();
        const isDeposit = random.chance(0.4);
        for (const shop of [before, after]) {
          const { movement } = shop.store.ledger.collect({
            accountId: shop.accounts[who] as AccountId,
            date,
            amount: amount as Kurus,
            cashAccountId: "kasa",
            method: "Nakit",
            reference: `TH-${String(step)}`,
            allocate: "oldest",
          });
          if (isDeposit) deposits.add(movement.sourceId as string);
        }
      } else if (kind === 8) {
        const devir = random.chance(0.2) ? 0 : amount;
        for (const shop of [before, after])
          shop.store.ledger.setOpeningBalance({
            accountId: shop.accounts[who] as AccountId,
            date: "2026-11-01",
            amount: devir as Kurus,
          });
      } else {
        const accountId = after.accounts[who] as string;
        invoices.set(accountId, [
          ...(invoices.get(accountId) ?? []),
          {
            id: `f${String(step)}`,
            number: `FAT${String(step)}`,
            date: day(),
            finalizedAt: after.data.now(),
            eDocumentNumber: random.chance(0.5) ? "EFT2026000000001" : null,
          },
        ]);
        before.data.now();
      }
    }
    expect(ledgerOf(after)).toEqual(ledgerOf(before));
    expect(after.store.ledger.rebuildBalances().fixed).toBe(0);

    const documents = (accountId: AccountId): StatementDocument[] =>
      (invoices.get(accountId) ?? []).map((invoice) => ({
        id: invoice.id,
        date: invoice.date,
        postedAt: invoice.finalizedAt,
        document: "invoice",
        documentId: invoice.id,
        number: invoice.number,
        label: `Fatura ${invoice.number}${invoice.eDocumentNumber === null ? "" : ` · e-Belge ${invoice.eDocumentNumber}`}`,
      }));
    const read = {
      ledger: after.store.ledger,
      sources: new Map([
        [
          WORK_ORDER,
          (id: string, row: { documentLabel: string }) => ({
            document: "workOrder",
            documentId: id,
            number: row.documentLabel,
            label: `İş emri ${row.documentLabel}`,
          }),
        ],
      ]),
      documents,
    };
    const old = engine(after);
    const customer = { name: "Ece Yılmaz", phone: "+905329000007" };
    const page = { title: "Hesap dökümü", stylesheet: "" };
    // The engine printed 0,00 TL where a row owes or pays nothing; the statement leaves it empty.
    const withoutZeros = (
      source: string,
      data: Parameters<typeof renderDocument>[1]
    ) =>
      renderDocument(source, data, page).html.replaceAll(
        '<td class="num">0,00 TL</td>',
        '<td class="num"></td>'
      );
    for (const accountId of after.accounts) {
      for (const range of [
        {},
        { from: "2026-11-04" },
        { to: "2026-11-08" },
        { from: "2026-11-04", to: "2026-11-08" },
      ]) {
        const statement = customerStatement(read, accountId, range);
        const was = old.statement(accountId, range);
        expect({
          opening: statement.opening,
          rows: statement.rows,
          closing: statement.closing,
        }).toEqual(was);
        const data = accountStatementData({
          statement,
          customer,
          today: TODAY,
        });
        const wasData = old.statementData(accountId, customer, range);
        const { closingCredit, isSupplier, named, ...said } = data;
        expect(isSupplier).toBe(false);
        expect(named).toEqual([{ title: "Hesap dökümü" }]);
        expect(said).toEqual({ ...wasData, currency: "TRY" });
        // A balance in the customer's favour is called theirs; the engine's page said it as a debt.
        if (closingCredit === null)
          expect(
            withoutZeros(
              accountStatementTemplate({
                key: "service.account-statement",
                note: "Fatura işin belgesidir; borç iş emrinin kalemlerinden doğar, fatura ikinci kez borç yazmaz.",
              }).source,
              data
            )
          ).toEqual(withoutZeros(ENGINE_STATEMENT_SOURCE, wasData));
        const table = old.statementTable(accountId, range);
        const file = accountStatementFile({ statement, today: TODAY });
        // What is left is a number here, the engine wrote it in words.
        const withoutLeft = <T>(cells: readonly T[]): T[] => cells.slice(0, 4);
        expect({
          ...file,
          tables: file.tables.map((sheet) => ({
            ...sheet,
            columns: withoutLeft(sheet.columns),
            rows: sheet.rows.map(withoutLeft),
          })),
        }).toEqual({
          ...table,
          // The same day, as the day itself.
          tables: table.tables.map((sheet) => ({
            ...sheet,
            columns: withoutLeft(sheet.columns),
            rows: sheet.rows
              .map(withoutLeft)
              .map(([date, ...cells]) => [
                date instanceof Date ? date.toISOString().slice(0, 10) : date,
                ...cells.map((cell) => (cell === 0 ? null : cell)),
              ]),
          })),
        });
      }
      const whole = customerStatement(read, accountId);
      expect(
        accountStatementFile({
          statement: whole,
          today: TODAY,
        }).tables[0]?.rows.map((cells) => cells[4])
      ).toEqual([0, ...whole.rows.map(({ balance }) => balance / 100)]);
      for (const own of [
        [],
        [orders[0]?.id as string],
        orders.map(({ id }) => id),
      ]) {
        const line = accountLine(whole, {
          document: 12_500 as Kurus,
          own,
          isOwnPayment: (row) => deposits.has(row.documentId),
        });
        const was = old.accountLine(accountId, 12_500, own);
        const { credit } = line;
        const isPosted = whole.rows.some(
          ({ debit, documentId }) => debit > 0 && own.includes(documentId)
        );
        // Not on the account yet, its own deposits are said as paid: the engine called them credit.
        if (!isPosted && line.paid !== null) {
          expect(line.total).toBe(was.total);
          continue;
        }
        expect(line).toEqual({ ...was, amounts: line.amounts, credit });
      }
    }
  });

  test.each(SEEDS)("random cards %i are the same records", (seed) => {
    const random = randomOf(seed * 101);
    const before = openStore();
    const after = openStore();
    const engine = engineAccounts(before.data.db, before.store);
    const service = contactRecordService(after.store, {
      context: after.data,
      today: () => TODAY,
      keyedBy: "account",
      kinds: {
        individual: {
          entity: "person",
          roles: ["individual"],
          accountKind: "person",
        },
        corporate: { roles: ["corporate"], accountKind: "corporate" },
        parent: { roles: ["parent"] },
        fleet: { roles: ["fleet"], accountKind: "fleet" },
        supplier: { kind: "supplier", roles: ["supplier"] },
        insurance: { roles: ["insurance"], accountKind: "insurance" },
      },
    });
    const tags = [before, after].map(({ store }) =>
      ["Sadık", "Çözüm bekliyor"].map((name) => store.tags.save({ name }).id)
    );
    const ids: [string, string][] = [];
    const indexOf = (side: 0 | 1, id: unknown): unknown =>
      typeof id === "string" ? ids.findIndex((pair) => pair[side] === id) : id;
    const comparable = (side: 0 | 1, row: Record<string, unknown> | null) => {
      const {
        id,
        parent_account,
        tags: tagIds,
        ...rest
      } = row as Record<string, unknown>;
      for (const own of ["contact_id", "created_at", "updated_at"])
        delete rest[own];
      return {
        ...rest,
        id: indexOf(side, id),
        parent_account: indexOf(side, parent_account),
        tags: (tagIds as string[]).map((tag) =>
          tags[side]?.indexOf(tag as never)
        ),
      };
    };
    /** Only the engine's own fields of the package's row, which has more. */
    const shared = (row: object, of: object) =>
      Object.fromEntries(
        Object.keys(of).map((key) => [
          key,
          (row as Record<string, unknown>)[key],
        ])
      );
    const maybe = <T>(value: T): T | null =>
      random.chance(0.2) ? null : value;
    const valuesOf = (isNew: boolean) => {
      const values: Record<string, unknown> = {
        ...(isNew || random.chance(0.3)
          ? { name: `${random.pick(NAMES)} ${String(random.int(9))}` }
          : {}),
        ...(isNew || random.chance(0.3)
          ? {
              kind: random.pick([
                "individual",
                "corporate",
                "parent",
                "fleet",
                "supplier",
                "insurance",
              ]),
            }
          : {}),
        ...(random.chance(0.5)
          ? { phone: maybe(`+90532900${String(1000 + random.int(9000))}`) }
          : {}),
        ...(random.chance(0.3)
          ? { city: maybe("İstanbul"), district: maybe("Pendik") }
          : {}),
        ...(random.chance(0.3)
          ? { e_invoice: random.pick([true, false, null]) }
          : {}),
        ...(random.chance(0.3)
          ? { preferred_channel: maybe("sms"), source: maybe("Tavsiye") }
          : {}),
        ...(random.chance(0.6)
          ? { opening_balance: maybe(random.int(5) * 1_000) }
          : {}),
      };
      const tagPlaces = random.chance(0.4)
        ? [0, 1].filter(() => random.chance(0.5))
        : null;
      const parent = random.chance(0.2) && ids.length > 1 ? 0 : null;
      return (side: 0 | 1): Record<string, never> =>
        ({
          ...values,
          ...(tagPlaces === null
            ? {}
            : { tags: tagPlaces.map((place) => tags[side]?.[place]) }),
          ...(parent === null ? {} : { parent_account: ids[parent]?.[side] }),
        }) as never;
    };
    for (let step = 0; step < 14; step += 1) {
      const place =
        ids.length > 2 && random.chance(0.5)
          ? 1 + random.int(ids.length - 1)
          : null;
      const values = valuesOf(place === null);
      if (place === null) {
        ids.push([
          engine.save({ values: values(0), version: null }, null),
          service.save({ id: null, version: null, values: values(1) }, null),
        ]);
      } else {
        const [was, is] = ids[place] as [string, string];
        const wasRow = engine.get(was);
        const isRow = service.get(is);
        engine.save(
          { values: values(0), version: wasRow?.version as number },
          wasRow
        );
        service.save(
          { id: is, version: isRow?.version as number, values: values(1) },
          isRow
        );
      }
    }
    ids.forEach(([was, is]) => {
      const wasRow = comparable(0, engine.get(was));
      expect(shared(comparable(1, service.get(is)), wasRow)).toEqual(wasRow);
    });
    for (const [search, filters] of [
      ["", {}],
      ["çınar", {}],
      ["sig güv", {}],
      ["", { kind: ["fleet", "supplier"] }],
      ["", { parent: [0] }],
      ["", { tag: [1] }],
    ] as const) {
      const filtersOf = (side: 0 | 1) =>
        Object.fromEntries(
          Object.entries(filters).map(([id, values]) => [
            id,
            (values as readonly (string | number)[]).map((value) =>
              typeof value === "string"
                ? value
                : id === "parent"
                  ? (ids[value]?.[side] as string)
                  : (tags[side]?.[value] as string)
            ),
          ])
        );
      const was = engine
        .list(search, filtersOf(0))
        .map((row) => indexOf(0, row.id));
      const { rows, total } = service.list({
        search,
        filters: filtersOf(1),
        sort: { field: "name", direction: "asc" },
        offset: 0,
        limit: 100,
      });
      expect(rows.map((row) => indexOf(1, row.id))).toEqual(was);
      expect(total).toBe(was.length);
    }
    // The ledger behind them is the same too.
    const movements = ({ data }: typeof before) =>
      data.db
        .prepare(
          `SELECT date, kind, side, amount, description, origin, source_type,
             reversal_of IS NULL AS is_own, reversed_by IS NULL AS is_live
           FROM party_movement ORDER BY created_at, id`
        )
        .all();
    expect(movements(after)).toEqual(movements(before));
  });
});
