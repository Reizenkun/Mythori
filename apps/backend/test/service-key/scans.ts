import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '@mythori/data/database/index.ts';
import { sql } from 'drizzle-orm';
import type { FilesRead, RowsRead } from './types/scans.ts';

// How the proof looks for a service's key. It is code of its own and imports nothing of the
// program's cleaning.

const PIECE_CHARACTERS = 8;

/** The form of a stored key: `v1:` and at least 38 base64 characters. */
export const CIPHER_FORM = /v1:[A-Za-z0-9+/]{38,}/;

/**
 * Every stretch of 8 characters of the key as it is, of its JSON string form without the outer
 * quotes and of its percent-encoded form, each once. Throws for a key under 8 characters, in
 * which no piece could be found.
 */
export function piecesOfKey(key: string): string[] {
  if (key.length < PIECE_CHARACTERS) {
    throw new Error(`a key of ${key.length} characters has no piece of ${PIECE_CHARACTERS}`);
  }
  const forms = [key, JSON.stringify(key).slice(1, -1), encodeURIComponent(key)];
  return [...new Set(forms.flatMap(windowsOf))];
}

function windowsOf(text: string): string[] {
  const starts = Array.from({ length: text.length - PIECE_CHARACTERS + 1 }, (_, start) => start);
  return starts.map((start) => text.slice(start, start + PIECE_CHARACTERS));
}

/**
 * The names of the keys of which the text holds a piece: for a failure's message, a name and never
 * a piece.
 */
export function keysIn(text: string, keys: Readonly<Record<string, string>>): string[] {
  return Object.entries(keys)
    .filter(([, key]) => piecesOfKey(key).some((piece) => text.includes(piece)))
    .map(([name]) => name);
}

/** The name of the key the value is, or is a piece of; `none` for null, `unknown` otherwise. */
export function nameOfKey(value: string | null, keys: Readonly<Record<string, string>>): string {
  if (value === null) {
    return 'none';
  }
  const found = Object.entries(keys).find(
    ([, key]) => key === value || piecesOfKey(key).includes(value),
  );
  return found?.[0] ?? 'unknown';
}

/**
 * A text of the program as a compared value or a message gives it: itself when no piece of a key is
 * in it, else that it holds one, and whose. A difference of two values prints both.
 */
export function shown<T extends string | null>(
  text: T,
  keys: Readonly<Record<string, string>>,
): T | string {
  const found = text === null ? [] : keysIn(text, keys);
  return found.length === 0 ? text : `a text that holds a piece of a key: ${found.join(', ')}`;
}

/**
 * The text read as JSON. One that is none is told by its length: the error of JSON itself quotes
 * the text, which may hold a key.
 */
export function jsonOf(text: string, whose: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${whose} gave ${text.length} characters that are no JSON`);
  }
}

/** Reads every row of every table outside PostgreSQL's own schemas. */
export async function readEveryRow(db: Database): Promise<RowsRead> {
  const tables = await db.execute<{ schema: string; name: string }>(sql`
    select table_schema as schema, table_name as name
    from information_schema.tables
    where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')
    order by table_schema, table_name`);
  const read: RowsRead = { tables: [], text: '' };
  for (const { schema, name } of tables.rows) {
    const table = sql`${sql.identifier(schema)}.${sql.identifier(name)}`;
    const found = await db.execute<{ line: string }>(
      sql`select row_to_json(t)::text as line from ${table} as t`,
    );
    read.tables.push({ name: `${schema}.${name}`, rows: found.rows.length });
    read.text += found.rows.map((row) => `${row.line}\n`).join('');
  }
  return read;
}

/**
 * Looks for every needle, as UTF-8, in every regular file under the folder; links are not
 * followed. Throws on no needles, an empty needle, and a folder or a file it cannot read, named
 * with the reason: what was not read is no evidence.
 */
export async function searchFiles(folder: string, needles: readonly string[]): Promise<FilesRead> {
  if (needles.length === 0 || needles.includes('')) {
    throw new Error('a search needs needles, none of them empty');
  }
  // Read before the first wait: the caller's list may change while the files are read.
  const sought = needles.map((needle) => ({ needle, bytes: Buffer.from(needle) }));
  const read: FilesRead = { files: 0, bytes: 0, hits: [] };
  for (const file of await filesUnder(folder)) {
    // One at a time: a cluster holds files of 16 MB.
    const content = await readOrName(file, () => readFile(file));
    read.files += 1;
    read.bytes += content.length;
    const found = sought.filter(({ bytes }) => content.includes(bytes));
    read.hits.push(...found.map(({ needle }) => ({ file, needle })));
  }
  return read;
}

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readOrName(folder, () => readdir(folder, { withFileTypes: true }));
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await filesUnder(path)));
    }
    if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

// An error of a read that began names no path by itself.
async function readOrName<T>(path: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new Error(`cannot read ${path}: ${String(error)}`, { cause: error });
  }
}
