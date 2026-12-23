import type { ChunkIssue, ChunkLine, ValidateOptions } from '../types/validate/chunk.ts';
import type { CutDefect } from '../types/validate/cut-sentence.ts';
import type { Leavable } from '../types/validate/tags.ts';
import { slippedRows } from './alignment.ts';
import { cutDefect } from './cut-sentence.ts';
import { validateLine } from './line.ts';
import { common, lostTags, without } from './tags.ts';

// Checks one translated chunk before anything is written: each line by itself
// (line.ts), then what only several lines show. Every rule here comes from a
// failure seen in real translations: shifted or missing lines, a sentence
// broken where the source cuts it across two lines, a tag the chunk lost.

/** The rows of a chunk whose texts stand against other rows, each to be asked again; the first says how far it goes. */
function shiftedIssues(lines: ChunkLine[], items: { n: number; text: string }[]): ChunkIssue[] {
  const texts = new Map(items.map((item) => [item.n, item.text]));
  return slippedRows(lines.map((l) => ({ source: l.source, text: texts.get(l.n) ?? '' }))).flatMap(
    ({ from, to }) => {
      const last = lines[to - 1];
      return lines.slice(from, to).map((l, i) => {
        const issue: ChunkIssue = { n: l.n, code: 'chunk.shifted' };
        if (i === 0 && last !== undefined)
          issue.detail = `lines ${l.n} to ${last.n} hold each other's text`;
        return issue;
      });
    },
  );
}

/** How the model is told what is wrong at a cut; the first two by their names, as before the others came. */
const AT_THE_CUT: Record<Exclude<CutDefect, 'out_of_step'>, string> = {
  closed: 'closed',
  repeated: 'repeated',
  ellipsis: 'an ellipsis at the cut, where the source has none',
  doubled: 'a word said on both sides of the cut',
};

/** The issue of two neighbouring lines whose translations do not meet as their sources do, on the first of them. */
function seamIssue(first: number, second: number, defect: CutDefect): ChunkIssue {
  if (defect === 'out_of_step')
    return {
      n: first,
      code: 'chunk.out_of_step',
      detail: `line ${second} goes on in lower case, where its source starts a sentence`,
    };
  return {
    n: first,
    code: 'chunk.cut_sentence',
    detail: `lines ${first} and ${second} are one sentence: ${AT_THE_CUT[defect]}`,
  };
}

/** Where neighbouring lines of one voice do not meet as their sources do (a sentence the source cuts in two ended on the first, said twice, paused or doubled at the cut, or two run together), and what is wrong there. */
export function brokenSeams(
  lines: ChunkLine[],
  items: { n: number; text: string }[],
): { first: number; second: number; defect: CutDefect }[] {
  const texts = new Map(items.map((item) => [item.n, item.text]));
  const seams: { first: number; second: number; defect: CutDefect }[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const first = lines[i];
    const second = lines[i + 1];
    if (first === undefined || second === undefined) continue;
    const isOneVoice =
      second.n === first.n + 1 &&
      second.kind === first.kind &&
      (second.speaker ?? null) === (first.speaker ?? null);
    if (!isOneVoice) continue;
    const defect = cutDefect(
      { source: first.source, text: texts.get(first.n) ?? '' },
      { source: second.source, text: texts.get(second.n) ?? '' },
    );
    if (defect !== null) seams.push({ first: first.n, second: second.n, defect });
  }
  return seams;
}

/** The lines of the broken seams: both are asked again. */
function cutIssues(lines: ChunkLine[], items: { n: number; text: string }[]): ChunkIssue[] {
  const issues: ChunkIssue[] = [];
  for (const seam of brokenSeams(lines, items)) {
    const issue = seamIssue(seam.first, seam.second, seam.defect);
    const last = issues.at(-1);
    // The line is asked already as the second of the cut before: it takes what is wrong at its own cut.
    const isAsked = last?.n === seam.first && last.code === issue.code;
    if (isAsked) last.detail = issue.detail;
    else issues.push(issue);
    issues.push({ n: seam.second, code: issue.code });
  }
  return issues;
}

/**
 * Lines told or spoken: a row of theirs that ends no sentence was only too
 * long for its place. The rows of a menu, a list or a table are short on
 * purpose, and end no sentence either: their breaks are the text's own.
 */
const PROSE = new Set(['dialogue', 'narration']);

/**
 * The tags a chunk lost, on the rows that held them. A sentence cut across rows
 * is put together anew in another language, and a tag goes with its word onto
 * the next row, so only what the whole chunk no longer holds is lost.
 */
function tagIssues(
  lines: ChunkLine[],
  items: { n: number; text: string }[],
  leavable: Leavable | undefined,
): ChunkIssue[] {
  const texts = new Map(items.map((item) => [item.n, item.text]));
  const keepsRows = leavable && { ...leavable, lineBreaks: [] };
  // Whether a break only wrapped a row is read line by line: the chunk as a whole is asked for every break.
  let missing = lostTags(
    lines.map((l) => l.source).join('\n'),
    items.map((item) => item.text).join('\n'),
    keepsRows,
  );
  return lines.flatMap((l) => {
    const own = common(
      lostTags(l.source, texts.get(l.n) ?? '', PROSE.has(l.kind) ? leavable : keepsRows),
      missing,
    );
    if (!own.length) return [];
    missing = without(missing, own);
    return [{ n: l.n, code: 'line.tag_lost' as const, detail: own.join(' ') }];
  });
}

/**
 * What reading rows against their neighbours finds. Whether rows slipped is
 * read on the whole answer: it takes rows enough to tell (alignment.ts), and
 * the places of one request hold two lines in the middle. On 594 requests of
 * several places that one game's queue made, read place by place it found
 * nothing; read whole, 21 rows in 7 requests, 6 of them a sentence written
 * whole onto its first row while the next kept dots or words of its own. A
 * sentence cut across two rows and a tag moved over are read in each place by
 * itself (`ChunkLine.part`).
 */
function neighbourIssues(
  lines: ChunkLine[],
  items: { n: number; text: string }[],
  leavable: Leavable | undefined,
): ChunkIssue[] {
  const places = new Map<number, ChunkLine[]>();
  for (const line of lines) {
    const part = line.part ?? 0;
    const place = places.get(part);
    if (place) place.push(line);
    else places.set(part, [line]);
  }
  const issues = shiftedIssues(lines, items);
  for (const place of places.values()) {
    const numbers = new Set(place.map((line) => line.n));
    const own = items.filter((item) => numbers.has(item.n));
    issues.push(...cutIssues(place, own), ...tagIssues(place, own, leavable));
  }
  return issues;
}

/** Validates a whole chunk: the exact set and order of numbers, every line, then whether each holds its own text and the chunk its tags. */
export function validateChunk(
  lines: ChunkLine[],
  items: { n: number; text: string }[],
  opts: ValidateOptions,
): ChunkIssue[] {
  const issues: ChunkIssue[] = [];
  const expected = new Map(lines.map((l) => [l.n, l]));
  const seen = new Set<number>();
  let last = 0;
  for (const item of items) {
    const line = expected.get(item.n);
    if (line === undefined) {
      issues.push({ n: item.n, code: 'chunk.extra_line' });
      continue;
    }
    if (seen.has(item.n)) {
      issues.push({ n: item.n, code: 'chunk.duplicate_line' });
      continue;
    }
    if (item.n < last) issues.push({ n: item.n, code: 'chunk.order' });
    last = item.n;
    seen.add(item.n);
    issues.push(...validateLine(line, item.text, opts));
  }
  for (const l of lines) if (!seen.has(l.n)) issues.push({ n: l.n, code: 'chunk.missing_line' });
  // Only a whole answer can be read against its rows; a number gone is asked for first.
  if (!issues.some((issue) => issue.code.startsWith('chunk.')))
    issues.push(...neighbourIssues(lines, items, opts.leavable));
  return issues;
}

/** True when most lines of a chunk read like a refusal rather than a translation. */
export function isWholesaleRefusal(issues: ChunkIssue[], lineCount: number): boolean {
  const refused = new Set(issues.filter((i) => i.code === 'line.soft_refusal').map((i) => i.n));
  return lineCount > 0 && refused.size / lineCount >= 0.5;
}
