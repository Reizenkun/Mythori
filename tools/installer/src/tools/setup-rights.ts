import type { Finding } from '../types/installer.ts';

/** How many characters after its name an element may take to end: more are not read. */
export const MAX_ELEMENT = 4096;

const ELEMENT_NAME = 'requestedExecutionLevel';
const NO_EXTRA_RIGHTS = 'asInvoker';
const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
/** How far before the name its tag may open: room for the prefix of a namespace. */
const MAX_LEAD = 64;
/** What may stand between the opening bracket and the name: nothing, or a prefix. */
const LEAD = /^(?:[A-Za-z_][\w.-]*:)?$/;
const LEVEL = /\slevel\s*=\s*(?:"([^"]*)"|'([^']*)')/;

// By index and not by a pattern: a pattern over the whole text can take seconds on a hostile one.
function withoutComments(text: string): string {
  const kept: string[] = [];
  let from = 0;
  let open = text.indexOf(COMMENT_OPEN);
  while (open !== -1) {
    kept.push(text.slice(from, open));
    const close = text.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
    if (close === -1) {
      return kept.join('');
    }
    from = close + COMMENT_CLOSE.length;
    open = text.indexOf(COMMENT_OPEN, from);
  }
  kept.push(text.slice(from));
  return kept.join('');
}

/** The level of each element, null for one that names none; or null when a form is not read. */
function levelsIn(text: string): Array<string | null> | null {
  const levels: Array<string | null> = [];
  let place = text.indexOf(ELEMENT_NAME);
  while (place !== -1) {
    const nameEnd = place + ELEMENT_NAME.length;
    const before = text.slice(Math.max(0, place - MAX_LEAD), place);
    const bracket = before.lastIndexOf('<');
    const lead = before.slice(bracket + 1);
    const isClosingTag = bracket !== -1 && lead.startsWith('/');
    if (!isClosingTag) {
      const after = text.slice(nameEnd, nameEnd + MAX_ELEMENT);
      const end = after.indexOf('>');
      if (bracket === -1 || !LEAD.test(lead) || end === -1) {
        return null;
      }
      const level = LEVEL.exec(after.slice(0, end));
      levels.push(level?.[1] ?? level?.[2] ?? null);
    }
    place = text.indexOf(ELEMENT_NAME, nameEnd);
  }
  return levels;
}

/**
 * What keeps a setup file with this manifest from running with the rights of whoever starts it,
 * or null when nothing does.
 */
export function rightsFinding(manifest: string | null): Finding | null {
  if (manifest === null) {
    const detail = 'the setup file has no manifest: Windows guesses which rights it needs';
    return { what: 'no_manifest', detail };
  }
  const levels = levelsIn(withoutComments(manifest));
  if (levels === null) {
    const detail = `the manifest names ${ELEMENT_NAME} in a form this check does not read`;
    return { what: 'unread_form', detail };
  }
  const [level] = levels;
  if (level === undefined || levels.length !== 1) {
    const detail = `elements ${ELEMENT_NAME} in the manifest: ${levels.length}, not 1`;
    return { what: 'level_count', detail };
  }
  if (level !== NO_EXTRA_RIGHTS) {
    const asked = level === null ? 'names no level' : `asks for the level "${level}"`;
    return { what: 'level', detail: `the setup file ${asked}, not "${NO_EXTRA_RIGHTS}"` };
  }
  return null;
}
