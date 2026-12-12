import { formatDay } from "@handijitcom/app-kit";
import { type Column, VirtualTable } from "@handijitcom/app-kit/react";
import type { Kurus } from "@handijitcom/decimal";
import {
  type Movement,
  movementLabel,
  type Statement,
  type StatementLine,
} from "@handijitcom/domain-party";
import type { ReactElement } from "react";

import { Amount } from "./amount";
import { usePartyTexts } from "./texts-context";

/** Props of `LedgerTable`. */
type LedgerTableProps = {
  /** `ledger.statement`'s answer. */
  statement: Statement;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Enter or a double click on a line (open its document). */
  onOpen?: (movement: Movement) => void;
  testId?: string;
};

/**
 * An account's movements with the running balance, oldest first: the balance brought forward
 * and the closing balance in the foot, reversed and reversing lines muted.
 */
const LedgerTable = ({
  statement,
  isLoading,
  error,
  onRetry,
  onOpen,
  testId,
}: LedgerTableProps): ReactElement => {
  const texts = usePartyTexts();
  const { currency } = statement;
  const money = (value: Kurus, isSigned = false): ReactElement => (
    <Amount value={value} currency={currency} isSigned={isSigned} />
  );
  const columns: Column<StatementLine>[] = [
    {
      key: "date",
      label: texts.columns.date,
      width: "100px",
      render: (line) => formatDay(line.movement.date),
    },
    {
      key: "dueDate",
      label: texts.columns.dueDate,
      width: "100px",
      drop: 2,
      render: (line) => formatDay(line.movement.dueDate),
    },
    {
      key: "kind",
      label: texts.columns.movementKind,
      width: "minmax(120px, 1fr)",
      render: (line) => movementLabel(line.movement, texts),
    },
    {
      key: "reference",
      label: texts.columns.reference,
      width: "130px",
      drop: 3,
      render: (line) => line.movement.reference,
    },
    {
      key: "description",
      label: texts.columns.description,
      width: "minmax(140px, 2fr)",
      drop: 1,
      render: (line) => line.movement.description,
    },
    {
      key: "debit",
      label: texts.columns.debit,
      width: "130px",
      align: "end",
      render: (line) => (line.debit === 0 ? "" : money(line.debit)),
    },
    {
      key: "credit",
      label: texts.columns.credit,
      width: "130px",
      align: "end",
      render: (line) => (line.credit === 0 ? "" : money(line.credit)),
    },
    {
      key: "balance",
      label: texts.columns.runningBalance,
      width: "140px",
      align: "end",
      render: (line) => money(line.balance, true),
    },
  ];
  return (
    <VirtualTable<StatementLine>
      label={texts.ui.ledger}
      columns={columns}
      rows={statement.lines}
      rowKey={(line) => line.movement.id}
      isLoading={isLoading}
      error={error}
      onRetry={onRetry}
      onOpen={
        onOpen === undefined ? undefined : (line) => onOpen(line.movement)
      }
      rowTone={(line) =>
        line.movement.reversalOf !== null || line.movement.reversedBy !== null
          ? "muted"
          : null
      }
      empty={{ title: texts.ui.noMovements }}
      footer={
        <span className="hd-party-ledger__foot">
          <span>
            {texts.statement.opening}: {money(statement.opening, true)}
          </span>
          <span>
            {texts.statement.closing}: {money(statement.closing, true)}
          </span>
        </span>
      }
      testId={testId}
    />
  );
};

export type { LedgerTableProps };
export { LedgerTable };
