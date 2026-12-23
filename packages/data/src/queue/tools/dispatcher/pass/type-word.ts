/** The word for the kind of a value, for a message that does not show the value itself. */
export function typeWord(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'an array' : typeof value;
}
