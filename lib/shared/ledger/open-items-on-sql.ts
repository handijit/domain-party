/** The day asked about, bound once wherever it is read. */
const DAY = "(SELECT day FROM asked)";

/**
 * What can have been open on the day: what is open now, and what was matched, freed or cancelled
 * after it. Whatever else there is was closed by then and is closed still, so a day near today is
 * read from a few rows of a large book.
 */
const CANDIDATES = `(SELECT movement_id FROM party_open_item
        UNION SELECT debit_id FROM party_allocation WHERE date > ${DAY}
        UNION SELECT credit_id FROM party_allocation WHERE date > ${DAY}
        UNION SELECT reversal_of FROM party_movement WHERE reversal_of IS NOT NULL AND date > ${DAY})`;

/**
 * What a match since ended was with still stood on the day. One taken back on its own day never was,
 * and closed nothing on any day, whenever its matches ended.
 */
const OTHER_STOOD = `NOT EXISTS (SELECT 1 FROM party_movement x JOIN party_movement xr ON xr.id = x.reversed_by
            WHERE x.id = CASE al.debit_id WHEN p.id THEN al.credit_id ELSE al.debit_id END AND xr.date <= ${DAY})`;

/**
 * The open items as they stood at the end of a day, as an SQL table in parentheses with the columns
 * `movement_id`, `account_id`, `currency`, `side`, `date`, `due_date`, `kind` and `open_amount`: the
 * movements and the matches dated until then, one cancelled later still in force. On the last day
 * of the books they are the rows of `party_open_item`; what is dated after the day is never in it.
 * The ledger's own reading of a past day, for a report's source or a host's query.
 *
 * `day` is an SQL expression, read once (`?`, `:day`). `accounts` narrows it to the accounts of an
 * SQL list (`(SELECT value FROM json_each(?))`), found by their index; it comes after `day`.
 *
 * ```ts
 * `SELECT o.account_id, SUM(o.open_amount) FROM ${openItemsOnSql("?")} o
 *   WHERE o.side = 'credit' GROUP BY o.account_id`;
 * ```
 */
const openItemsOnSql = (day: string, accounts?: string): string =>
  `(WITH asked AS (SELECT ${day} AS day)
    SELECT * FROM (SELECT p.id AS movement_id, p.account_id, p.currency, p.side,
        COALESCE(p.counts_from, p.date) AS date, p.due_date, p.kind,
        p.amount - COALESCE((SELECT SUM(al.amount) FROM party_allocation al
          LEFT JOIN party_allocation e ON e.id = al.reversed_by
          WHERE (al.debit_id = p.id OR al.credit_id = p.id) AND al.reversal_of IS NULL
            AND al.date <= ${DAY} AND (e.id IS NULL OR (e.date > ${DAY} AND ${OTHER_STOOD}))), 0) AS open_amount
      FROM party_movement p LEFT JOIN party_movement r ON r.id = p.reversed_by
      WHERE p.date <= ${DAY} AND p.reversal_of IS NULL AND (r.id IS NULL OR r.date > ${DAY})
        AND ${accounts === undefined ? `p.id IN ${CANDIDATES}` : `p.account_id IN ${accounts}`})
    WHERE open_amount > 0)`;

export { openItemsOnSql };
