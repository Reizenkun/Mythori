import { EarlierRefusal } from './refusal.ts';

/** Where a text of the file stands, for the refusal of it. */
interface Stored {
  table: string;
  column: string;
  id: string | number;
}

/** The list of texts a column holds as JSON. */
export function storedTexts(json: string, stored: Stored): string[] {
  const value = parsed(json, stored);
  if (!isTextList(value)) {
    throw otherForm(stored);
  }
  return value;
}

/** The object a column holds as JSON. */
export function storedObject(json: string, stored: Stored): Record<string, unknown> {
  const value = parsed(json, stored);
  if (!isObject(value)) {
    throw otherForm(stored);
  }
  return value;
}

export function otherForm({ table, column, id }: Stored): EarlierRefusal {
  return new EarlierRefusal(
    'not_this_format',
    `the column ${column} of the table ${table} holds another form than the program's earlier generation writes, in the row ${id}`,
  );
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

// The parser's own message quotes the text, which is the user's: it is not passed on.
function parsed(json: string, stored: Stored): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw otherForm(stored);
  }
}
