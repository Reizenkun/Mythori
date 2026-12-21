import { createHash } from 'node:crypto';
import type { Finding } from '../types/installer.ts';

/** The release of Tauri's command line whose bundler has the template. */
export const TEMPLATE_TAG = 'tauri-cli-v2.12.6';
/** The sha256 of that release's template, each line ended by a line feed. */
export const TEMPLATE_SHA256 = 'd00089d3b1a2c4a30d7b6e098079100cb8f25e980f84d4515aca4597b95e967d';

/** The lines that stand around each block of our own in the template. */
export const BLOCK_BEGIN = '; mythori: begin';
export const BLOCK_END = '; mythori: end';
/** How many such blocks the template holds. */
export const BLOCKS = 2;

const COMMENT_MARKS = [';', '#'];

interface Block {
  /** The number of its begin line, counted from 1. */
  beginsAt: number;
  lines: string[];
}

interface Parts {
  /** The blocks that have an end. */
  blocks: Block[];
  /** The lines that are not ours. */
  rest: string[];
  findings: Finding[];
}

function takeApart(lines: readonly string[]): Parts {
  const blocks: Block[] = [];
  const rest: string[] = [];
  const findings: Finding[] = [];
  let open: Block | null = null;
  for (const [index, line] of lines.entries()) {
    const at = index + 1;
    const mark = line.trim();
    if (mark === BLOCK_BEGIN) {
      if (open !== null) {
        const detail = `line ${at} begins a block inside the block of line ${open.beginsAt}`;
        findings.push({ what: 'begin_inside_block', detail });
        continue;
      }
      open = { beginsAt: at, lines: [] };
      continue;
    }
    if (mark === BLOCK_END) {
      if (open === null) {
        findings.push({ what: 'end_without_begin', detail: `line ${at} ends a block never begun` });
        continue;
      }
      blocks.push(open);
      open = null;
      continue;
    }
    const part = open === null ? rest : open.lines;
    part.push(line);
  }
  if (open !== null) {
    const detail = `the block of line ${open.beginsAt} has no end`;
    findings.push({ what: 'block_not_closed', detail });
  }
  return { blocks, rest, findings };
}

function isInstruction(line: string): boolean {
  const text = line.trim();
  return text !== '' && !COMMENT_MARKS.some((mark) => text.startsWith(mark));
}

function blockFindings({ beginsAt, lines }: Block): Finding[] {
  const findings: Finding[] = [];
  if (!lines.some(isInstruction)) {
    const detail = `the block of line ${beginsAt} holds no instruction`;
    findings.push({ what: 'no_instruction', detail });
  }
  for (const [index, line] of lines.entries()) {
    const at = beginsAt + 1 + index;
    // Either would let a block swallow the lines after it, which are the bundler's own.
    if (line.includes('/*')) {
      findings.push({ what: 'block_comment', detail: `line ${at} holds /*` });
    }
    if (line.endsWith('\\')) {
      findings.push({ what: 'continued_line', detail: `line ${at} ends with \\` });
    }
  }
  return findings;
}

/**
 * What keeps the text from being the bundler's template of TEMPLATE_TAG with our marked blocks
 * and nothing else added. Neither the place of a block nor what it does is judged.
 */
export function checkTemplate(templateText: string): Finding[] {
  const lines = templateText.replaceAll('\r\n', '\n').split('\n');
  const { blocks, rest, findings } = takeApart(lines);
  for (const block of blocks) {
    findings.push(...blockFindings(block));
  }
  if (blocks.length !== BLOCKS) {
    const detail = `whole blocks of ours in the template: ${blocks.length}, not ${BLOCKS}`;
    findings.push({ what: 'block_count', detail });
  }
  const sha256 = createHash('sha256').update(rest.join('\n')).digest('hex');
  if (sha256 !== TEMPLATE_SHA256) {
    const detail = `outside our blocks the text is not the template of ${TEMPLATE_TAG}: its sha256 is ${sha256}`;
    findings.push({ what: 'rest_differs', detail });
  }
  return findings;
}
