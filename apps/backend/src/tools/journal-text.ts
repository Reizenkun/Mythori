/**
 * A text of any origin as the body of one journal record: its line breaks, whatever system they
 * come from, are one kind, those at the end are gone, and a line after the first is indented, so
 * that none of them reads as a record of its own.
 */
export function recordBody(text: string): string {
  let body = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  while (body.endsWith('\n')) {
    body = body.slice(0, -1);
  }
  return body.replaceAll('\n', '\n  ');
}
