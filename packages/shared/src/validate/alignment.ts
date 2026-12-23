import type { AlignedRow, SlippedRange } from '../types/validate/alignment.ts';

// Whether each row of a chunk holds its own translation.
//
// A game that cuts sentences across rows tempts a model to write a whole
// sentence on its first number. The next number is left with nothing, takes the
// next sentence, and every row after it stands one too far, while the count of
// answers stays exact and each text reads well alone: no check of one line can
// see it. One chunk of 40 slipped at its 7th row and came back at its 38th, by
// one row, then two, then three.
//
// So the two sides are aligned as two texts (Gale and Church, 1993), by what
// needs no knowledge of either language: how long a row is, against this
// chunk's own ratio of the two, and where sentences begin and end. Where the
// cheapest reading of the chunk leaves the diagonal, and gains enough by it,
// the rows slipped. On 23,236 rows of one game this found every chunk that QA
// had caught and some it had not reached; on 5,374 rows of two other games,
// whose lines are whole sentences, it found nothing.

/** Fewer rows say nothing of a chunk's ratio between the languages. */
const MIN_ROWS = 6;
/** How far from its own row a text is looked for. One model went 11 rows off, and a band of 9 finds that as well as 12 does. */
const BAND = 9;
/** On each row off the diagonal: a reading no better than the plain one stays the plain one. */
const OFF_DIAGONAL = 0.12;
/** One text for two rows or two texts for one row: what a slip starts with. */
const JOINED = 0.5;
/** A row with no text, or a text with no row. */
const LEFT_OUT = 1.6;
/** What the chunk must gain by the other reading before a slip is claimed. */
const MIN_GAIN = 1;
/** And on each row of it: a table of repeating blocks fits a little better anywhere, by next to nothing on each row. */
const MIN_GAIN_PER_ROW = 0.12;
/** Two ranges this close are one slip: the rows between them merely look right. */
const JOIN_GAP = 4;

const LONGEST_MISFIT = 1.5;
const OPEN_MISFIT = 0.7;
const ENDING_MISFIT = 0.25;
const CASE_MISFIT = 0.5;

type Ending = 'open' | 'full' | 'question' | 'exclaim' | 'trailing';

interface Side {
  letters: number;
  ending: Ending;
  lower: boolean;
}

const LETTER = /\p{L}/gu;
const CLOSING = /[\s*"»”」』）)]+$/u;

function endingOf(text: string): Ending {
  const end = text.replace(CLOSING, '');
  if (/[?？؟][.…!]*$/u.test(end)) return 'question';
  if (/[!！][.…]*$/u.test(end)) return 'exclaim';
  if (/(?:…|\.\.\.)$/u.test(end)) return 'trailing';
  return /[.。۔।~～♪]$/u.test(end) ? 'full' : 'open';
}

function sideOf(text: string): Side {
  const letters = text.match(LETTER) ?? [];
  return {
    letters: letters.length,
    ending: endingOf(text),
    lower: /^\p{Ll}/u.test(letters[0] ?? ''),
  };
}

const joined = (a: Side, b: Side): Side => ({
  letters: a.letters + b.letters,
  ending: b.ending,
  lower: a.letters ? a.lower : b.lower,
});

const logRatio = (source: Side, text: Side) => Math.log((text.letters + 2) / (source.letters + 2));

function misfit(source: Side, text: Side, ratio: number): number {
  let cost = Math.min(LONGEST_MISFIT, Math.abs(logRatio(source, text) - ratio));
  if ((source.ending === 'open') !== (text.ending === 'open')) cost += OPEN_MISFIT;
  else if (source.ending !== text.ending) cost += ENDING_MISFIT;
  if (source.lower !== text.lower) cost += CASE_MISFIT;
  return cost;
}

/** The value at a place the caller knows is there. */
function known<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`no value at ${index} of ${values.length}`);
  return value;
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return (known(sorted, (sorted.length - 1) >> 1) + known(sorted, sorted.length >> 1)) / 2;
}

/** The cheapest reading of the chunk: for each cell (row, text) what it costs to get there, and from where. */
function readChunk(sources: Side[], texts: Side[], ratio: number) {
  const n = sources.length;
  const cell = (i: number, j: number) => i * (n + 1) + j;
  const cost = new Float64Array((n + 1) * (n + 1)).fill(Infinity);
  const from = new Int32Array((n + 1) * (n + 1)).fill(-1);
  cost[0] = 0;
  const step = (origin: number, i: number, j: number, price: number) => {
    const total = known(cost, origin) + price;
    if (total < known(cost, cell(i, j))) {
      cost[cell(i, j)] = total;
      from[cell(i, j)] = origin;
    }
  };
  for (let i = 0; i <= n; i++) {
    for (let j = Math.max(0, i - BAND); j <= Math.min(n, i + BAND); j++) {
      const at = cell(i, j);
      if (cost[at] === Infinity) continue;
      if (i < n && j < n)
        step(
          at,
          i + 1,
          j + 1,
          misfit(known(sources, i), known(texts, j), ratio) + (i === j ? 0 : OFF_DIAGONAL),
        );
      if (i + 1 < n && j < n)
        step(
          at,
          i + 2,
          j + 1,
          misfit(joined(known(sources, i), known(sources, i + 1)), known(texts, j), ratio) + JOINED,
        );
      if (i < n && j + 1 < n)
        step(
          at,
          i + 1,
          j + 2,
          misfit(known(sources, i), joined(known(texts, j), known(texts, j + 1)), ratio) + JOINED,
        );
      if (i < n) step(at, i + 1, j, LEFT_OUT);
      if (j < n) step(at, i, j + 1, LEFT_OUT);
    }
  }
  const path: number[] = [cell(n, n)];
  while (known(from, known(path, 0)) >= 0) path.unshift(known(from, known(path, 0)));
  return {
    path,
    cost,
    row: (at: number) => Math.floor(at / (n + 1)),
    text: (at: number) => at % (n + 1),
  };
}

/** The ranges of rows whose texts stand against other rows; none in a chunk that reads straight. */
export function slippedRows(rows: AlignedRow[]): SlippedRange[] {
  if (rows.length < MIN_ROWS) return [];
  const sources = rows.map((r) => sideOf(r.source));
  const texts = rows.map((r) => sideOf(r.text));
  const ratio = median(sources.map((s, i) => logRatio(s, known(texts, i))));
  const plain = sources.map((s, i) => misfit(s, known(texts, i), ratio));
  const { path, cost, row, text } = readChunk(sources, texts, ratio);

  // A step on the diagonal goes from (i, i) to (i + 1, i + 1).
  const straight = (k: number) =>
    row(known(path, k)) === text(known(path, k)) &&
    row(known(path, k + 1)) === text(known(path, k + 1)) &&
    row(known(path, k + 1)) === row(known(path, k)) + 1;
  const found: SlippedRange[] = [];
  for (let k = 0; k < path.length - 1; k++) {
    if (straight(k)) continue;
    const start = k;
    while (k < path.length - 1 && !straight(k)) k++;
    const [from, to] = [row(known(path, start)), row(known(path, k))];
    const gain =
      plain.slice(from, to).reduce((sum, c) => sum + c, 0) -
      (known(cost, known(path, k)) - known(cost, known(path, start)));
    if (gain >= MIN_GAIN && gain >= MIN_GAIN_PER_ROW * (to - from)) found.push({ from, to });
  }

  const merged: SlippedRange[] = [];
  for (const range of found) {
    const last = merged.at(-1);
    if (last && range.from - last.to <= JOIN_GAP) last.to = range.to;
    else merged.push({ ...range });
  }
  return merged;
}
