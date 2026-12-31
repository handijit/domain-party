import { fillText, todayIso } from "@handijitcom/app-kit";
import type {
  ReportColumn,
  ReportDefinition,
  ReportFilter,
} from "@handijitcom/report";
import { currencyLabelOf } from "@handijitcom/tr-codes";

import type { DueBasis } from "../../types/ledger";
import { DEFAULT_AGING_BUCKETS, isValidAgingBuckets } from "../ledger/aging";
import { duePartsSql } from "../ledger/due-parts";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/** What `debtorsReport` takes. */
type DebtorsReportOptions = {
  /** The report's id in the program (`"billing.debtors"`). */
  id: string;
  /** The catalogue group. */
  group?: string;
  /** The permission that shows the report. */
  restricted?: string;
  /** What the account's owner is called ("Müşteri", "Danışan"); default the texts'. */
  partyLabel?: string;
  /** The currencies the program keeps accounts in; more than one adds a column and a filter. Default `["TRY"]`. */
  currencies?: readonly string[];
  /** The day a debt is late from. Default `agreed`. */
  dueBy?: DueBasis;
  /** The upper day limits of the aging columns. Default 30, 60, 90. */
  limits?: readonly number[];
  /** The company's day, read each time the report is: the program's own clock. Default today in Turkey. */
  today?: () => string;
  texts?: PartyTexts;
};

const CURRENCY = /^[A-Z][A-Z0-9-]{2,7}$/;

/** A phone as screens and prints write it ("0532 900 12 34"); one that is not Turkish as it was typed. */
const phoneSql = (row: string): string => {
  const column = `${row}.phone_e164`;
  return `CASE WHEN ${column} LIKE '+90__________' THEN '0' || substr(${column}, 4, 3) || ' ' ||
          substr(${column}, 7, 3) || ' ' || substr(${column}, 10, 2) || ' ' || substr(${column}, 12, 2)
        ELSE NULLIF(${row}.phone, '') END`;
};

/**
 * Borçlular ve yaşlandırma for `@handijitcom/report`: every account that owes, its balance split by
 * how long each open debt is past its day today, the oldest debt, the earliest payment day, and the
 * payments not matched to a debt yet (the split less these is the balance). It always says how
 * things stand now, with the same rows as `ledger.debtors`, what is dated ahead among them: it
 * reads the open items as they are kept, never the past (`openItemsOnSql`).
 */
const debtorsReport = ({
  id,
  group,
  restricted,
  partyLabel,
  currencies = ["TRY"],
  dueBy = "agreed",
  limits = DEFAULT_AGING_BUCKETS,
  today = () => todayIso(),
  texts = PARTY_TEXTS,
}: DebtorsReportOptions): ReportDefinition => {
  if (!isValidAgingBuckets(limits))
    throw new RangeError(
      `debtorsReport: limits must be rising whole days, received ${JSON.stringify(limits)}`
    );
  if (
    currencies.length === 0 ||
    !currencies.every((code) => CURRENCY.test(code))
  )
    throw new RangeError(
      `debtorsReport: currencies must be currency codes, received ${JSON.stringify(currencies)}`
    );
  const words = texts.debtorsReport;
  const labels = texts.fields.labels;
  const isSingle = currencies.length === 1;
  const money = (key: string, label: string): ReportColumn => ({
    key,
    label,
    kind: "money",
    currency: isSingle ? (currencies[0] as string) : { field: "currency" },
    total: "sum",
    sort: true,
    width: 16,
  });
  /** Each aging column: its limits in days late, both ends included. */
  const buckets = [...limits, null].map((to, index) => ({
    key: `late_${String(index + 1)}`,
    from: index === 0 ? 1 : (limits[index - 1] as number) + 1,
    to,
  }));
  const filters: ReportFilter[] = [
    { key: "search", label: words.search, type: "search", column: "search" },
    { key: "overdue_only", label: words.overdueOnly, type: "boolean" },
    ...(isSingle
      ? []
      : [
          {
            key: "currency",
            label: labels.currency,
            type: "choice" as const,
            column: "currency",
            options: currencies.map((value) => ({
              value,
              label: currencyLabelOf(value),
            })),
          },
        ]),
  ];
  const { day, join, open } = duePartsSql(dueBy);
  const source: ReportDefinition["source"] = (values) => {
    return {
      sql: `WITH open_debt AS (
        SELECT o.account_id, ${open} AS open_amount, o.side, o.date, ${day} AS due,
          CAST(julianday(?) - julianday(${day}) AS INTEGER) AS late
        FROM party_open_item o
        LEFT JOIN party_item_due d ON d.movement_id = o.movement_id AND d.deleted_at IS NULL
        ${join}
        WHERE ${open} > 0),
      aged AS (
        SELECT account_id,
          MIN(CASE WHEN side = 'debit' THEN date END) AS oldest,
          MIN(CASE WHEN side = 'debit' THEN due END) AS due,
          MAX(CASE WHEN side = 'debit' THEN MAX(COALESCE(late, 0), 0) END) AS overdue_days,
          SUM(CASE side WHEN 'debit' THEN open_amount ELSE -open_amount END) AS balance,
          SUM(CASE WHEN side = 'credit' THEN open_amount ELSE 0 END) AS unapplied,
          SUM(CASE WHEN side = 'debit' AND COALESCE(late, 0) <= 0 THEN open_amount ELSE 0 END) AS not_due,
          ${buckets
            .map(
              ({ key, from, to }) =>
                `SUM(CASE WHEN side = 'debit' AND late >= ${String(from)}${
                  to === null ? "" : ` AND late <= ${String(to)}`
                } THEN open_amount ELSE 0 END) AS ${key}`
            )
            .join(",\n          ")}
        FROM open_debt GROUP BY account_id)
      SELECT a.id AS account_id, a.contact_id, a.code, c.name, c.name_sort, c.search,
        ${phoneSql("c")} AS phone, a.currency,
        CASE a.currency ${currencies
          .map((code) => `WHEN '${code}' THEN '${currencyLabelOf(code)}'`)
          .join(" ")} END AS currency_label, aged.balance,
        aged.not_due, ${buckets.map(({ key }) => `aged.${key}`).join(", ")},
        aged.unapplied, aged.oldest, aged.due, aged.overdue_days
      FROM aged
      JOIN party_account a ON a.id = aged.account_id AND a.deleted_at IS NULL
      JOIN party_contact c ON c.id = a.contact_id AND c.deleted_at IS NULL
      WHERE aged.balance > 0 AND a.currency IN (${currencies
        .map((code) => `'${code}'`)
        .join(", ")})${
        values["overdue_only"] === true ? " AND aged.overdue_days > 0" : ""
      }`,
      params: [today()],
    };
  };
  return {
    id,
    title: words.title,
    description: words.description,
    keywords: words.keywords,
    ...(group === undefined ? {} : { group }),
    ...(restricted === undefined ? {} : { restricted }),
    source,
    rowKey: "account_id",
    columns: [
      {
        key: "name",
        label: partyLabel ?? texts.accountStatement.party,
        kind: "text",
        sort: "name_sort",
        width: 32,
      },
      {
        key: "code",
        label: texts.columns.accountCode,
        kind: "code",
        hidden: true,
      },
      { key: "phone", label: labels.phone, kind: "text", width: 16 },
      ...(isSingle
        ? []
        : [
            {
              key: "currency_label",
              label: labels.currency,
              kind: "text" as const,
              width: 10,
            },
          ]),
      money("balance", labels.balance),
      money("not_due", words.notDue),
      ...buckets.map(({ key, from, to }) =>
        money(
          key,
          to === null
            ? fillText(words.latest, { from: from - 1 })
            : fillText(words.late, { from, to })
        )
      ),
      { ...money("unapplied", words.unapplied), hidden: true },
      { key: "oldest", label: words.oldest, kind: "date", sort: true },
      { key: "due", label: words.dueDate, kind: "date", sort: true },
      {
        key: "overdue_days",
        label: words.overdueDays,
        kind: "integer",
        sort: true,
      },
    ],
    fields: [
      "contact_id",
      "name_sort",
      "search",
      ...(isSingle ? [] : ["currency"]),
    ],
    filters,
    sort: { key: "balance", direction: "desc" },
  };
};

export type { DebtorsReportOptions };
export { debtorsReport };
