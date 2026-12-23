/** The parts of a technical detail that are not blank, as one text; null when none is left. */
export function joinedDetail(...parts: (string | null)[]): string | null {
  const said = parts.filter((part) => part !== null && part.trim() !== '');
  return said.length === 0 ? null : said.join(': ');
}
