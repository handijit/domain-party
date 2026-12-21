import type { DataTable } from "@handijitcom/data";
import { searchText } from "@handijitcom/data";
import type { SqlConnection } from "@handijitcom/data/sqlite";
import type {
  RecordServiceRow,
  RecordServiceSave,
} from "@handijitcom/engine-kit";
import { formatLira } from "@handijitcom/tr";

import type { AccountId, ContactId } from "../../lib/index";
import type { PartyStore } from "../../lib/sqlite";

// The work order engine's customer account as the engine wrote it itself, before this package took
// it over: the reference the randomised comparison holds the package to. Not to be improved.

const WORK_ORDER = "workorder.work_order";
const TODAY = "2026-11-12";

const lira = (kurus: number): string =>
  `${formatLira(kurus as never, { symbol: false })} TL`;
const balanceText = (kurus: number): string =>
  kurus === 0
    ? "—"
    : kurus > 0
      ? `${lira(kurus)} borçlu`
      : `${lira(-kurus)} alacaklı`;
const dayText = (value: string): string => value.split("-").reverse().join(".");

type EngineLine = {
  id: string;
  date: string;
  document: string;
  documentId: string;
  number: string;
  label: string;
  debit: number;
  credit: number;
  balance: number;
};
type EngineInvoice = {
  id: string;
  number: string;
  date: string;
  finalizedAt: string;
  eDocumentNumber: string | null;
};
type Range = { from?: string; to?: string };

/** The engine's own debt posting, statement and account line. */
const engineDebts = (
  db: SqlConnection,
  { ledger }: PartyStore,
  invoicesOf: (accountId: string) => readonly EngineInvoice[],
  deposits: ReadonlySet<string>
) => {
  const sync = (
    orderId: string,
    order: { code: string; openedOn: string },
    wanted: ReadonlyMap<string, number>
  ): void => {
    const live = db
      .prepare(
        `SELECT m.account_id AS account FROM party_movement m
         WHERE m.source_type = ? AND m.source_id = ? AND m.side = 'debit'
           AND m.reversal_of IS NULL AND m.reversed_by IS NULL
         ORDER BY m.created_at, m.id`
      )
      .all(WORK_ORDER, orderId) as { account: string }[];
    for (const account of new Set([
      ...wanted.keys(),
      ...live.map((debt) => debt.account),
    ])) {
      const key = {
        accountId: account as AccountId,
        sourceType: WORK_ORDER,
        sourceId: orderId,
      };
      const amount = wanted.get(account) ?? 0;
      if (amount === 0) ledger.removeSourceDebt(key);
      else
        ledger.setSourceDebt({
          ...key,
          amount: amount as never,
          date: order.openedOn,
          reference: order.code,
        });
    }
  };

  const documentOf = (row: {
    kind: string;
    documentType: string;
    documentId: string;
    documentLabel: string;
  }) => {
    if (row.kind === "opening")
      return {
        document: "opening",
        documentId: row.documentId,
        number: "Devir",
        label: "Devir",
      };
    if (row.documentType === WORK_ORDER)
      return {
        document: "workOrder",
        documentId: row.documentId,
        number: row.documentLabel,
        label: `İş emri ${row.documentLabel}`,
      };
    return {
      document: "collection",
      documentId: row.documentId,
      number: row.documentLabel,
      label: `Tahsilat ${row.documentLabel}`,
    };
  };

  const statement = (accountId: string, range: Range = {}) => {
    const read = ledger.accountStatement({
      accountId: accountId as AccountId,
      ...range,
    });
    const moment = db.prepare(
      `SELECT COALESCE((SELECT MIN(f.created_at) FROM party_movement f
         WHERE f.source_type = m.source_type AND f.source_id = m.source_id
           AND f.account_id = m.account_id AND f.reversal_of IS NULL), m.created_at) AS at
       FROM party_movement m WHERE m.id = ?`
    );
    const moves = read.rows.map((row) => ({
      at: `${row.date}|${(moment.get(row.id) as { at: string }).at}`,
      line: {
        id: row.id,
        date: row.date,
        ...documentOf(row),
        debit: row.debit,
        credit: row.credit,
        balance: row.runningBalance,
      } as EngineLine,
    }));
    const invoices = invoicesOf(accountId)
      .filter(
        (invoice) =>
          (range.from === undefined || invoice.date >= range.from) &&
          (range.to === undefined || invoice.date <= range.to)
      )
      .map((invoice) => ({
        at: `${invoice.date}|${invoice.finalizedAt}`,
        invoice,
      }))
      .sort((a, b) => a.at.localeCompare(b.at));
    const rows: EngineLine[] = [];
    let balance: number = read.opening;
    let next = 0;
    const invoicesBefore = (at: string | null): void => {
      for (
        let entry = invoices[next];
        entry !== undefined && (at === null || entry.at < at);
        entry = invoices[next]
      ) {
        rows.push({
          id: entry.invoice.id,
          date: entry.invoice.date,
          document: "invoice",
          documentId: entry.invoice.id,
          number: entry.invoice.number,
          label: `Fatura ${entry.invoice.number}${
            entry.invoice.eDocumentNumber === null
              ? ""
              : ` · e-Belge ${entry.invoice.eDocumentNumber}`
          }`,
          debit: 0,
          credit: 0,
          balance,
        });
        next += 1;
      }
    };
    for (const move of moves) {
      invoicesBefore(move.at);
      rows.push(move.line);
      balance = move.line.balance;
    }
    invoicesBefore(null);
    return {
      opening: read.opening as number,
      rows,
      closing: read.closing as number,
    };
  };

  const accountLine = (
    accountId: string,
    document: number,
    own: readonly string[] = []
  ) => {
    const { rows, closing } = statement(accountId);
    const isOwn = (row: EngineLine): boolean => own.includes(row.documentId);
    const first = rows.findIndex((row) => isOwn(row) && row.debit > 0);
    if (first === -1)
      return {
        previous: balanceText(closing - document),
        document: lira(document),
        paid: null,
        total: balanceText(closing),
      };
    const start = rows[first] as EngineLine;
    let previous = start.balance - start.debit + start.credit;
    let paid = 0;
    rows.forEach((row, index) => {
      if (isOwn(row)) return;
      if (deposits.has(row.documentId)) {
        paid += row.credit;
        if (index < first) previous += row.credit;
      } else if (index > first) paid += row.credit;
    });
    return {
      previous: balanceText(previous),
      document: lira(document),
      paid: paid === 0 ? null : lira(paid),
      total: balanceText(previous + document - paid),
    };
  };

  const statementData = (
    accountId: string,
    customer: { name: string; phone: string | null },
    { from, to }: Range
  ) => {
    const read = statement(accountId, {
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
    return {
      customer,
      period:
        from === undefined && to === undefined
          ? "Başlangıçtan bugüne"
          : `${from === undefined ? "…" : dayText(from)} – ${to === undefined ? dayText(TODAY) : dayText(to)}`,
      opening: balanceText(read.opening),
      rows: read.rows.map((row) => ({
        ...row,
        balance: balanceText(row.balance),
      })),
      totals: {
        debit: read.rows.reduce((sum, row) => sum + row.debit, 0),
        credit: read.rows.reduce((sum, row) => sum + row.credit, 0),
      },
      closing: balanceText(read.closing),
    };
  };

  const statementTable = (
    accountId: string,
    range: Range
  ): { fileName: string; tables: DataTable[] } => {
    const read = statement(accountId, range);
    return {
      fileName: `hesap-dokumu-${range.from ?? "baslangic"}-${range.to ?? TODAY}.xlsx`,
      tables: [
        {
          name: "Hesap dökümü",
          columns: [
            { header: "Tarih", kind: "date" },
            { header: "Belge", width: 30 },
            { header: "Borç", kind: "money" },
            { header: "Ödenen", kind: "money" },
            { header: "Kalan borç", width: 22 },
          ],
          rows: [
            [null, "Devreden", null, null, balanceText(read.opening)],
            ...read.rows.map((row) => [
              new Date(`${row.date}T00:00:00.000Z`),
              row.label,
              row.debit / 100,
              row.credit / 100,
              balanceText(row.balance),
            ]),
          ],
        },
      ],
    };
  };
  return { sync, statement, accountLine, statementData, statementTable };
};

/** The engine's own statement template (`service.account-statement`). */
const ENGINE_STATEMENT_SOURCE = `{{> letterhead}}
<div class="hd-section">01 · MÜŞTERİ</div>
<div class="hd-boxes">
<div class="hd-field hd-field--2"><div class="hd-field__label">Müşteri</div><div class="hd-field__value">{{customer.name}}</div></div>
<div class="hd-field"><div class="hd-field__label">Telefon</div><div class="hd-field__value">{{customer.phone | phone | default:"–"}}</div></div>
<div class="hd-field hd-field--key"><div class="hd-field__label">Dönem</div><div class="hd-field__value">{{period}}</div></div>
</div>
<div class="hd-section">02 · HAREKETLER</div>
<table class="hd-table">
<thead><tr><th>Tarih</th><th>Belge</th><th class="num">Borç</th><th class="num">Ödenen</th><th class="num">Kalan borç</th></tr></thead>
<tbody>
<tr><td></td><td>Devreden</td><td class="num"></td><td class="num"></td><td class="num">{{opening}}</td></tr>
{{#each rows as row}}
<tr><td>{{row.date | day}}</td><td>{{row.label}}</td><td class="num">{{row.debit | money}}</td><td class="num">{{row.credit | money}}</td><td class="num">{{row.balance}}</td></tr>
{{else}}
<tr><td colspan="5" class="hd-muted">Bu dönemde hareket yok.</td></tr>
{{/each}}
</tbody>
</table>
<table class="hd-totals">
<tr><td>Borç toplamı</td><td class="num">{{totals.debit | money}}</td></tr>
<tr><td>Ödenen toplamı</td><td class="num">{{totals.credit | money}}</td></tr>
<tr><td>Toplam borcunuz</td><td class="num">{{closing}}</td></tr>
</table>
<p class="hd-note">Fatura işin belgesidir; borç iş emrinin kalemlerinden doğar, fatura ikinci kez borç yazmaz.</p>
{{> footer}}`;

/** The engine's own account line at the end of a printout. */
const ENGINE_ACCOUNT_LINE = `{{#if account}}
<table class="hd-totals hd-account">
<tr><td>Önceki borcunuz</td><td class="num">{{account.previous}}</td></tr>
<tr><td>Bu belge</td><td class="num">{{account.document}}</td></tr>
{{#if account.paid}}<tr><td>Ödenen</td><td class="num">{{account.paid}}</td></tr>{{/if}}
<tr><td>Toplam borcunuz</td><td class="num">{{account.total}}</td></tr>
</table>
<p class="hd-note">{{#if account.paid}}Önceki borcunuz + Bu belge − Ödenen = Toplam borcunuz{{else}}Önceki borcunuz + Bu belge = Toplam borcunuz{{/if}}</p>
{{/if}}`;

// ------------------------------------------------------------------------- the card ---
const KIND_VALUES = [
  "individual",
  "corporate",
  "parent",
  "fleet",
  "supplier",
  "insurance",
];
const ACCOUNT_KIND_OF: Readonly<Record<string, string>> = {
  individual: "person",
  corporate: "corporate",
  fleet: "fleet",
  insurance: "insurance",
};
const MAIN_ACCOUNT_SQL = `(SELECT pa.id FROM party_account pa
  WHERE pa.contact_id = c.id AND pa.currency = 'TRY' AND pa.deleted_at IS NULL
  ORDER BY pa.created_at, pa.id LIMIT 1)`;
const PARENT_SQL = `(SELECT pa.id FROM party_account pa WHERE pa.contact_id = c.parent_id
    AND pa.currency = 'TRY' AND pa.deleted_at IS NULL ORDER BY pa.created_at, pa.id LIMIT 1)`;
const ACCOUNT_SELECT = `a.id AS id, c.version AS version, c.created_at AS created_at,
  c.updated_at AS updated_at, NULL AS deleted_at, c.id AS contact_id, c.name AS name,
  c.kind AS contact_kind, c.roles AS roles, a.kind AS account_kind,
  NULLIF(c.tax_number, '') AS tax_number, NULLIF(c.tax_office, '') AS tax_office,
  NULLIF(c.address, '') AS address, NULLIF(c.district, '') AS district,
  NULLIF(c.city, '') AS city, c.einvoice_status = 'einvoice' AS e_invoice,
  NULLIF(c.phone_e164, '') AS phone,
  NULLIF(c.email, '') AS email,
  NULLIF(c.preferred_channel, '') AS preferred_channel, NULLIF(c.source, '') AS source,
  (SELECT json_group_array(id) FROM (SELECT t.id AS id FROM party_contact_tag ct
    JOIN party_tag t ON t.id = ct.tag_id
    WHERE ct.contact_id = c.id AND ct.deleted_at IS NULL AND t.deleted_at IS NULL
    ORDER BY t.name_sort, t.name)) AS tags,
  ${PARENT_SQL} AS parent_account,
  COALESCE((SELECT b.debit - b.credit FROM party_balance b WHERE b.account_id = a.id), 0)
    AS balance,
  COALESCE((SELECT m.amount FROM party_movement m WHERE m.source_type = 'party.account'
    AND m.source_id = a.id AND m.kind = 'opening' AND m.side = 'debit'
    AND m.reversal_of IS NULL AND m.reversed_by IS NULL), 0) AS opening_balance`;
const ACCOUNT_FROM =
  "party_account a JOIN party_contact c ON c.id = a.contact_id";
const ACCOUNT_LIVE = `a.deleted_at IS NULL AND c.deleted_at IS NULL AND a.id = ${MAIN_ACCOUNT_SQL}`;

/** The engine's own account record over the store (`modules/party.ts`). */
const engineAccounts = (db: SqlConnection, party: PartyStore) => {
  const toRow = ({
    contact_kind,
    roles,
    account_kind,
    ...raw
  }: Record<string, unknown>): RecordServiceRow => ({
    ...raw,
    id: raw["id"] as string,
    version: raw["version"] as number,
    e_invoice: raw["e_invoice"] === 1,
    tags: JSON.parse(raw["tags"] as string) as string[],
    kind:
      (JSON.parse(roles as string) as string[]).find((role) =>
        KIND_VALUES.includes(role)
      ) ??
      (contact_kind === "supplier"
        ? "supplier"
        : (Object.entries(ACCOUNT_KIND_OF).find(
            ([, kind]) => kind === account_kind
          )?.[0] ?? "individual")),
  });
  const get = (id: string): RecordServiceRow | null => {
    const raw = db
      .prepare(
        `SELECT ${ACCOUNT_SELECT} FROM ${ACCOUNT_FROM} WHERE ${ACCOUNT_LIVE} AND a.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return raw === undefined ? null : toRow(raw);
  };
  const contactOf = (id: string): ContactId =>
    (get(id) as { contact_id?: unknown }).contact_id as ContactId;
  const text = (value: unknown): string =>
    typeof value === "string" ? value : "";
  const save = (
    { values, version }: Pick<RecordServiceSave, "values" | "version">,
    previous: RecordServiceRow | null
  ): string => {
    const kind = (values["kind"] ?? previous?.["kind"]) as string;
    const has = (field: string): boolean => Object.hasOwn(values, field);
    const contact = party.contacts.save({
      ...(previous === null
        ? {}
        : {
            id: previous["contact_id"] as ContactId,
            version: version as number,
          }),
      kind: kind === "supplier" ? "supplier" : "customer",
      ...(previous === null
        ? { entity: kind === "individual" ? "person" : "company" }
        : {}),
      ...(has("name") ? { name: text(values["name"]) } : {}),
      ...(has("tax_number") ? { taxNumber: text(values["tax_number"]) } : {}),
      ...(has("tax_office") ? { taxOffice: text(values["tax_office"]) } : {}),
      ...(has("address") ? { address: text(values["address"]) } : {}),
      ...(has("district") ? { district: text(values["district"]) } : {}),
      ...(has("city") ? { city: text(values["city"]) } : {}),
      ...(has("e_invoice")
        ? {
            eInvoiceStatus:
              values["e_invoice"] === true ? "einvoice" : "earchive",
          }
        : {}),
      ...(has("phone") ? { phone: text(values["phone"]) } : {}),
      ...(has("email") ? { email: text(values["email"]) } : {}),
      ...(has("preferred_channel")
        ? { preferredChannel: text(values["preferred_channel"]) as never }
        : {}),
      ...(has("source") ? { source: text(values["source"]) } : {}),
      ...(has("tags") ? { tagIds: values["tags"] as never } : {}),
      ...(has("parent_account")
        ? {
            parentId:
              typeof values["parent_account"] === "string"
                ? contactOf(values["parent_account"])
                : null,
          }
        : {}),
      roles: [kind],
    });
    const accountId = (
      db
        .prepare(
          `SELECT a.id AS id FROM ${ACCOUNT_FROM} WHERE ${ACCOUNT_LIVE} AND c.id = ?`
        )
        .get(contact.id) as { id: AccountId }
    ).id;
    if (has("opening_balance")) {
      const posted = party.ledger.findSourceDebt({
        accountId,
        sourceType: "party.account",
        sourceId: accountId,
      });
      party.ledger.setOpeningBalance({
        accountId,
        date: posted?.date ?? TODAY,
        amount: Number(values["opening_balance"] ?? 0) as never,
        description: "Önceki borç",
      });
    }
    const accountKind = ACCOUNT_KIND_OF[kind] ?? null;
    const account = party.accounts.get(accountId);
    if (account !== null && account.kind !== accountKind)
      party.accounts.save({
        id: account.id,
        version: account.version,
        contactId: contact.id,
        kind: accountKind as never,
      });
    return accountId;
  };
  const list = (
    search: string,
    filters: Readonly<Record<string, readonly string[]>>
  ) => {
    const words = searchText(search)
      .split(" ")
      .filter((word) => word !== "");
    const within = (sql: string, values: readonly string[] | undefined) =>
      values === undefined
        ? []
        : [
            {
              sql: `${sql} IN (${values.map(() => "?").join(", ")})`,
              params: values,
            },
          ];
    const clauses = [
      { sql: ACCOUNT_LIVE, params: [] as readonly string[] },
      ...words.map((word) => ({
        sql: "(' ' || c.search) LIKE ?",
        params: [`% ${word}%`],
      })),
      ...within(
        "(SELECT value FROM json_each(c.roles) WHERE value IN ('individual','corporate','parent','fleet','supplier','insurance'))",
        filters["kind"]
      ),
      ...within(PARENT_SQL, filters["parent"]),
      ...within("ct.tag_id", filters["tag"]).map(({ sql, params }) => ({
        sql: `EXISTS (SELECT 1 FROM party_contact_tag ct WHERE ct.contact_id = c.id
          AND ct.deleted_at IS NULL AND ${sql})`,
        params,
      })),
    ];
    return (
      db
        .prepare(
          `SELECT ${ACCOUNT_SELECT} FROM ${ACCOUNT_FROM}
           WHERE ${clauses.map(({ sql }) => `(${sql})`).join(" AND ")} ORDER BY c.name_sort, a.id`
        )
        .all(...clauses.flatMap(({ params }) => params)) as Record<
        string,
        unknown
      >[]
    ).map(toRow);
  };
  return { get, save, list };
};

export type { EngineInvoice };
export {
  ENGINE_ACCOUNT_LINE,
  ENGINE_STATEMENT_SOURCE,
  engineAccounts,
  engineDebts,
  TODAY,
  WORK_ORDER,
};
