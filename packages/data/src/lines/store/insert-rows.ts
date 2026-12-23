import type { PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { Transaction } from '../../database/index.ts';

// A statement takes at most 65,535 values: a row of the widest table here has under 30.
const ROWS_PER_STATEMENT = 1000;

/** Inserts the rows in their order, as many statements as they need; no row, no statement. */
export async function insertRows<Table extends PgTable>(
  transaction: Transaction,
  table: Table,
  rows: readonly PgInsertValue<Table>[],
): Promise<void> {
  for (let start = 0; start < rows.length; start += ROWS_PER_STATEMENT) {
    await transaction.insert(table).values(rows.slice(start, start + ROWS_PER_STATEMENT));
  }
}
