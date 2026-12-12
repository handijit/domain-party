import {
  type Column,
  type RowKey,
  type Sort,
  VirtualTable,
} from "@handijitcom/app-kit/react";
import type { ContactListRow } from "@handijitcom/domain-party";
import { Badge, Input, SegmentedControl } from "@handijitcom/ui";
import type { ReactElement, ReactNode } from "react";

import { Amount } from "./amount";
import { usePartyTexts } from "./texts-context";

/** The kind filter of the list. */
type ContactKindFilter = "all" | "customer" | "supplier";

/** Props of `ContactList`. */
type ContactListProps = {
  /** The rows loaded so far (`contacts.list`). */
  rows: readonly ContactListRow[];
  /** Every row the query matches. */
  total?: number;
  isLoading?: boolean;
  /** Why the rows could not be loaded. */
  error?: string | null;
  onRetry?: () => void;
  /** What is typed in the search box. */
  query: string;
  onQueryChange: (query: string) => void;
  kind: ContactKindFilter;
  onKindChange: (kind: ContactKindFilter) => void;
  /** Sort keys are `contacts.list`'s: `code`, `name`, `city`, `balance`. */
  sort?: Sort;
  onSort?: (sort: Sort) => void;
  /** Enter or a double click on a row. */
  onOpen: (row: ContactListRow) => void;
  /** The next page, when the loaded rows near their end. */
  onEndReached?: () => void;
  selection?: ReadonlySet<RowKey>;
  onSelectionChange?: (next: Set<RowKey>) => void;
  /** The currency of the balance column. Default `TRY`. */
  baseCurrency?: string;
  /** Shown in the empty state (a "Yeni cari" button). */
  emptyAction?: ReactNode;
  testId?: string;
};

/** The contact list: search, a kind filter and a virtual table with the balance. */
const ContactList = ({
  rows,
  total,
  isLoading,
  error,
  onRetry,
  query,
  onQueryChange,
  kind,
  onKindChange,
  sort,
  onSort,
  onOpen,
  onEndReached,
  selection,
  onSelectionChange,
  baseCurrency = "TRY",
  emptyAction,
  testId,
}: ContactListProps): ReactElement => {
  const texts = usePartyTexts();
  const columns: Column<ContactListRow>[] = [
    {
      key: "code",
      label: texts.columns.code,
      width: "110px",
      sortKey: "code",
      render: (row) => row.code,
    },
    {
      key: "name",
      label: texts.columns.name,
      width: "minmax(200px, 3fr)",
      sortKey: "name",
      render: (row) => (
        <span className="hd-party-list__name">
          {row.name}
          {row.status === "passive" ? (
            <Badge tone="neutral">{texts.statuses.passive}</Badge>
          ) : null}
        </span>
      ),
    },
    {
      key: "kind",
      label: texts.columns.kind,
      width: "150px",
      drop: 3,
      render: (row) => texts.kinds[row.kind],
    },
    {
      key: "taxNumber",
      label: texts.columns.taxNumber,
      width: "130px",
      drop: 1,
      render: (row) => row.taxNumber,
    },
    {
      key: "phone",
      label: texts.columns.phone,
      width: "140px",
      drop: 2,
      render: (row) => row.phone,
    },
    {
      key: "city",
      label: texts.columns.city,
      width: "120px",
      sortKey: "city",
      drop: 4,
      render: (row) => row.city,
    },
    {
      key: "balance",
      label: texts.columns.balance,
      width: "150px",
      align: "end",
      sortKey: "balance",
      render: (row) => (
        <Amount value={row.balanceBase} currency={baseCurrency} isSigned />
      ),
    },
  ];
  const isFiltered = query.trim() !== "" || kind !== "all";
  return (
    <section className="hd-party-list" data-testid={testId}>
      <div className="hd-party-list__toolbar">
        <Input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={texts.ui.searchPlaceholder}
          aria-label={texts.ui.searchLabel}
          size="sm"
        />
        <SegmentedControl<ContactKindFilter>
          label={texts.ui.kindFilter}
          size="sm"
          value={kind}
          onChange={onKindChange}
          options={[
            { value: "all", label: texts.ui.all },
            { value: "customer", label: texts.kinds.customer },
            { value: "supplier", label: texts.kinds.supplier },
          ]}
        />
      </div>
      <VirtualTable<ContactListRow>
        label={texts.ui.contacts}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        total={total}
        isLoading={isLoading}
        error={error}
        onRetry={onRetry}
        sort={sort}
        onSort={onSort}
        onEndReached={onEndReached}
        selection={selection}
        onSelectionChange={onSelectionChange}
        onOpen={onOpen}
        rowTone={(row) => (row.status === "passive" ? "muted" : null)}
        empty={
          isFiltered
            ? {
                title: texts.ui.noMatchTitle,
                description: texts.ui.noMatchDescription,
              }
            : {
                title: texts.ui.emptyTitle,
                description: texts.ui.emptyDescription,
                ...(emptyAction === undefined ? {} : { action: emptyAction }),
              }
        }
      />
    </section>
  );
};

export type { ContactKindFilter, ContactListProps };
export { ContactList };
