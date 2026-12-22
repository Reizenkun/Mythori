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
export const BLOCKS = 6;
/** For each block, how many lines of the bundler's file stand before it. */
export const BLOCK_PLACES: readonly number[] = [509, 514, 582, 798, 807, 808];
/**
 * Of JSON.stringify(blocksOf(the template)): our blocks as they stand. Whoever changes a block
 * changes this value, and reads again what the check of the generated script does not see: no check
 * judges what a block's instructions do.
 */
export const BLOCKS_SHA256 = '93dd40b89faafb51638dabbcec31c8fd356a2f7931205b4852465ab7f4323416';

const TAG_PREFIX = 'tauri-cli-v';

interface Block {
  /** The number of its begin line, counted from 1. */
  beginsAt: number;
  /** How many lines outside any block stand before it. */
  place: number;
  /** Trimmed, its two marks left out. */
  lines: string[];
}

interface Parts {
  /** The blocks that have an end. */
  blocks: Block[];
  /** The lines that are not ours. */
  rest: string[];
  findings: Finding[];
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function takeApart(text: string): Parts {
  const blocks: Block[] = [];
  const rest: string[] = [];
  const findings: Finding[] = [];
  let open: Block | null = null;
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  for (const [index, line] of lines.entries()) {
    const at = index + 1;
    const trimmed = line.trim();
    if (trimmed === BLOCK_BEGIN) {
      if (open !== null) {
        const detail = `line ${at} begins a block inside the block of line ${open.beginsAt}`;
        findings.push({ what: 'begin_inside_block', detail });
        continue;
      }
      open = { beginsAt: at, place: rest.length, lines: [] };
      continue;
    }
    if (trimmed === BLOCK_END) {
      if (open === null) {
        findings.push({ what: 'end_without_begin', detail: `line ${at} ends a block never begun` });
        continue;
      }
      blocks.push(open);
      open = null;
      continue;
    }
    if (open === null) {
      rest.push(line);
    } else {
      open.lines.push(trimmed);
    }
  }
  if (open !== null) {
    const detail = `the block of line ${open.beginsAt} has no end`;
    findings.push({ what: 'block_not_closed', detail });
  }
  return { blocks, rest, findings };
}

/** The lines of each whole block of a text, trimmed, its two marks left out. */
export function blocksOf(text: string): string[][] {
  return takeApart(text).blocks.map(({ lines }) => lines);
}

function placeFindings(blocks: readonly Block[]): Finding[] {
  const findings: Finding[] = [];
  for (const [index, place] of BLOCK_PLACES.entries()) {
    const block = blocks[index];
    if (block !== undefined && block.place !== place) {
      const detail = `before the block of line ${block.beginsAt} stand ${block.place} lines of the bundler's file, not ${place}`;
      findings.push({ what: 'block_place', detail });
    }
  }
  return findings;
}

/**
 * What keeps the text from being the bundler's template of TEMPLATE_TAG with our blocks, as pinned,
 * at their places.
 */
export function checkTemplate(templateText: string): Finding[] {
  const { blocks, rest, findings } = takeApart(templateText);
  if (blocks.length !== BLOCKS) {
    const detail = `whole blocks of ours in the template: ${blocks.length}, not ${BLOCKS}`;
    findings.push({ what: 'block_count', detail });
  }
  findings.push(...placeFindings(blocks));
  const blocksSha256 = sha256Of(JSON.stringify(blocks.map(({ lines }) => lines)));
  if (blocksSha256 !== BLOCKS_SHA256) {
    const detail = `our blocks are not the pinned ones: their sha256 is ${blocksSha256}`;
    findings.push({ what: 'blocks_differ', detail });
  }
  const restSha256 = sha256Of(rest.join('\n'));
  if (restSha256 !== TEMPLATE_SHA256) {
    const detail = `outside our blocks the text is not the template of ${TEMPLATE_TAG}: its sha256 is ${restSha256}`;
    findings.push({ what: 'rest_differs', detail });
  }
  return findings;
}

/** The finding `bundler_release` when the installed bundler is not the template's release. */
export function releaseFinding(installedVersion: string): Finding | null {
  const release = TEMPLATE_TAG.slice(TAG_PREFIX.length);
  if (installedVersion === release) {
    return null;
  }
  const detail = `the installed bundler is of the release ${installedVersion}, the template of ${release}`;
  return { what: 'bundler_release', detail };
}
