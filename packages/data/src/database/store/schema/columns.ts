import { type SQL, sql } from 'drizzle-orm';
import { type AnyPgColumn, text, timestamp } from 'drizzle-orm/pg-core';

/** A moment with its time zone: every time of the tables is kept so. */
export function timestamptz(name: string) {
  return timestamp(name, { withTimezone: true });
}

/**
 * A text column that holds one of the words of a list. The list gives the column its type in
 * code; the database refuses another word through a check made with oneOf.
 */
export function word<T extends string>(name: string, _words: readonly T[]) {
  return text(name).$type<T>();
}

/** `column in ('a', 'b')`, the words written into the SQL: they are the code's own, never input. */
export function oneOf(column: AnyPgColumn, words: readonly string[]): SQL {
  const list = words.map((value) => `'${value}'`).join(', ');
  return sql`${column} in (${sql.raw(list)})`;
}

/** `jsonb_typeof(column) = 'array'`: a jsonb column holds a value of this type, or is empty. */
export function isJson(column: AnyPgColumn, type: 'array' | 'object'): SQL {
  return sql`jsonb_typeof(${column}) = ${sql.raw(`'${type}'`)}`;
}
