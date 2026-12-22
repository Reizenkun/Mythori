// Visible ASCII, the only characters a request header carries unchanged wherever they stand:
// Node trims a space or a tab at an edge, refuses a line break with an error that quotes the
// whole value, and refuses any character past U+00FF.
const VISIBLE_ASCII = /^[\u0021-\u007E]+$/;

/** A key of a model service that a request header carries as it is. */
export function isServiceKey(text: string): boolean {
  return VISIBLE_ASCII.test(text);
}
