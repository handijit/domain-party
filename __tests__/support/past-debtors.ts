import type { ReportDefinition } from "@handijitcom/report";

import {
  debtorsReport,
  openItemsOnSql,
  type DebtorsReportOptions,
} from "../../lib/index";

/**
 * The debtors as a host's query of a past day has them: the report's own columns over
 * `openItemsOnSql` in place of the stored open items, which are today's.
 */
const pastDebtors = (
  day: string,
  options: Partial<DebtorsReportOptions> = {}
): ReportDefinition => {
  const today = debtorsReport({ id: "debtors", ...options, today: () => day });
  return {
    ...today,
    source: (values) => {
      const { sql } = (
        today.source as Extract<
          ReportDefinition["source"],
          (...args: never[]) => unknown
        >
      )(values);
      return {
        sql: sql.replace(
          "FROM party_open_item o",
          () => `FROM ${openItemsOnSql("?")} o`
        ),
        params: [day, day],
      };
    },
  };
};

export { pastDebtors };
