import type { TypographyChange, TypographyOptions } from '../types/typography/typography.ts';
import type { Writing } from '../types/writing/writing.ts';
import { isCjk, writingOf } from '../writing/index.ts';
import { withEndMark } from './end-mark.ts';
import { withJoinSpace, withoutPairHalf } from './join.ts';
import { isApostropheLike, OPEN_CLOSE } from './quote-marks.ts';
import { withoutSourceMarks } from './source-marks.ts';

// Deterministic typography for the literary translation, by the rules of
// its language: quotes as the language writes them («» „“ in Russian, “” ‘’
// in English, 「」『』 in Japanese), Chinese and Japanese punctuation left
// full-width, the conventions a language has in its rules (writing/tables.ts:
// ?.. and !.. and ?! for !? in Russian, French spaces before ! and ?),
// look-alikes of the other alphabet inside a Cyrillic or a Latin word, the full
// stop and the comma of the original's language left in the translation, the
// join of a reply the game cuts into several lines, and the full stop of a
// phrase the original finished. Runs after the translator and again after QA,
// so every rule must be idempotent: applying it to its own output changes nothing.

export const DEFAULT_TYPOGRAPHY: Omit<TypographyOptions, 'target'> = {
  dialogueBrackets: 'remove',
  tilde: '~',
  allowMixed: [],
  canEncode: () => true,
};

type Rule = {
  id: string;
  apply: (text: string, kind: string, opts: TypographyOptions, writing: Writing) => string;
};

const FULLWIDTH: Record<string, string> = {
  '！': '!',
  '？': '?',
  '，': ',',
  '：': ':',
  '；': ';',
  '（': '(',
  '）': ')',
  '　': ' ',
  '．': '.',
  '／': '/',
};

// Latin letters that look exactly like Cyrillic ones. і, ј and ѕ are letters
// of some Cyrillic alphabets only (Ukrainian, Kazakh, Serbian, Macedonian).
const HOMOGLYPHS: Record<string, string> = {
  a: 'а',
  e: 'е',
  o: 'о',
  p: 'р',
  c: 'с',
  x: 'х',
  y: 'у',
  i: 'і',
  j: 'ј',
  s: 'ѕ',
  A: 'А',
  B: 'В',
  E: 'Е',
  K: 'К',
  M: 'М',
  H: 'Н',
  O: 'О',
  P: 'Р',
  C: 'С',
  T: 'Т',
  X: 'Х',
  I: 'І',
  J: 'Ј',
  S: 'Ѕ',
};
const LATIN_LOOKALIKES: Record<string, string> = Object.fromEntries(
  Object.entries(HOMOGLYPHS).map(([latin, cyrillic]) => [cyrillic, latin]),
);
const LOOKALIKES: Record<string, Record<string, string>> = {
  Cyrl: HOMOGLYPHS,
  Latn: LATIN_LOOKALIKES,
};
/** The letters of each script, whatever alphabet of it a language writes. */
const SCRIPT_LETTER: Record<string, RegExp> = {
  Cyrl: /\p{Script=Cyrillic}/u,
  Latn: /\p{Script=Latin}/u,
};

/**
 * The look-alike letters of the other script, each with the letter of the
 * language it stands for: a Latin i in a Russian word has no Russian letter to become.
 */
function lookalikesOf(writing: Writing): Record<string, string> | null {
  const map = LOOKALIKES[writing.script];
  if (map === undefined) return null;
  return Object.fromEntries(Object.entries(map).filter(([, own]) => writing.letters.includes(own)));
}

const escapeInClass = (chars: string[]) =>
  chars.map((ch) => ch.replace(/[\\\]^-]/g, '\\$&')).join('');

type Pair = [open: string, close: string];

/** The language's outer and inner quotes, or plainer ones when the target encoding cannot store them. */
function quotes(opts: TypographyOptions, writing: Writing): { outer: Pair; inner: Pair } {
  const canStore = (pair: Pair) => pair.every((ch) => [...ch].every(opts.canEncode));
  const { outer, inner } = writing.quotes;
  const plainOuter: Pair = ['"', '"'];
  const plainInner: Pair = ["'", "'"];
  return {
    outer: canStore(outer) ? outer : plainOuter,
    inner: [inner, outer].find(canStore) ?? plainInner,
  };
}

/**
 * Splits a line wrapped in one pair of speech marks into its inside and any
 * punctuation after the closing mark («Да». → "Да" + ".").
 */
function stripOuter(
  text: string,
  pairs: [string, string][],
): { inner: string; trailing: string; wrapped: boolean } {
  const line = text.trim();
  const trailing = line.match(/[.!?…]+$/u)?.[0] ?? '';
  const tails = trailing === '' ? [''] : [trailing, ''];
  for (const pair of pairs) {
    for (const tail of tails) {
      const body = tail === '' ? line : line.slice(0, -tail.length);
      const inner = enclosed(body, pair);
      if (inner !== null) return { inner, trailing: tail, wrapped: true };
    }
  }
  return { inner: line, trailing: '', wrapped: false };
}

/**
 * What a pair of speech marks holds when it encloses the whole body; null when
 * it does not, as in «a» and «b», or ”a” and ”b” where one mark both opens and
 * closes (Swedish, Finnish, straight quotes).
 */
function enclosed(body: string, [open, close]: [string, string]): string | null {
  if (body.length < 2 || !body.startsWith(open) || !body.endsWith(close)) return null;
  const inner = body.slice(open.length, body.length - close.length);
  if (inner.includes(close)) return null;
  return inner;
}

/**
 * A quotation mark or bracket an original uses for speech, thought, a title or
 * a quote (` as in old licence texts, （） for a thought in Japanese, 《》 for a title in Chinese).
 */
const SOURCE_QUOTES = /[「」『』«»„“”"〝〞〟‘`《》〈〉‹›（）]/u;
/**
 * A single quote that opens the line or closes it after its last word is
 * quoting, not an apostrophe: an English original may write thoughts as
 * 'Where did the lantern go...?', which a translation rightly puts in «…».
 */
const SINGLE_QUOTED = /^\s*['‘]|['’][.,;:!?…]*\s*$/u;
const hasQuotes = (source: string) => SOURCE_QUOTES.test(source) || SINGLE_QUOTED.test(source);

/** The quotes a line's ends may hold: the common ones and the language's own, apostrophes left out. */
function quotePairs(opts: TypographyOptions, writing: Writing): Pair[] {
  const q = quotes(opts, writing);
  return [...OPEN_CLOSE, q.outer, q.inner].filter((pair) => !isApostropheLike(pair));
}

/** The pairs a reply is taken out of. */
const speechPairs = (opts: TypographyOptions, writing: Writing): Pair[] => [
  ...OPEN_CLOSE,
  quotes(opts, writing).outer,
];

/** ? before ! in a run of both: «!!?» → «?!!». */
const questionsFirst = (run: string) => run.replace(/!/g, '') + run.replace(/\?/g, '');

/**
 * The quotes a translation has at its ends where its original line has none:
 * a pair around the whole line, or half of a pair that opens on this row and
 * closes on the next. They are the model's, not the game's (1,012 dialogue
 * lines of one game). A quote inside the line («Лулу») stays: the language may
 * quote a name its original writes bare.
 */
function withoutAddedQuotes(text: string, pairs: Pair[]): string {
  const whole = stripOuter(text, pairs);
  if (whole.wrapped) return whole.inner.trim() + whole.trailing;
  // A mark pairs with every partner the pairs give it: ” closes “ in English, „ in Polish and ” in Swedish.
  const closesOf = (open: string) => pairs.filter(([o]) => o === open).map(([, c]) => c);
  const opensOf = (close: string) => pairs.filter(([, c]) => c === close).map(([o]) => o);
  let t = text.trim();
  for (const [open, close] of pairs) {
    const rest = t.slice(open.length);
    const isUnclosedOpen = t.startsWith(open) && !closesOf(open).some((c) => rest.includes(c));
    if (isUnclosedOpen) t = rest.trimStart();
    const punctuation = t.match(/[.!?…]*$/u)?.[0] ?? '';
    const body = t.slice(0, t.length - punctuation.length);
    const before = body.slice(0, body.length - close.length);
    const isUnopenedClose = body.endsWith(close) && !opensOf(close).some((o) => before.includes(o));
    if (isUnopenedClose) t = before.trimEnd() + punctuation;
  }
  return t === text.trim() ? text : t;
}

/** Marks the ellipsis and the ?! rules read as one run when they touch. */
const RUN_MARK = /^[.!?…]$/u;

/**
 * Spaces collapsed, none before closing punctuation or after an opening
 * quote. French keeps its spaces before ; : ! ? and inside « ». An original
 * laid out with spaces keeps the layout its translation copied: the
 * indentation and the trailing space of a row, the runs of spaces inside
 * (columns, a word spaced out for effect). One game lost it on 169 answers,
 * 90 of them system lines such as its indented licence. A space between two
 * marks stays: the rules for runs of them came first, and «Да? ...Ну» joined
 * would read as «?..» on the next pass (25 of 61,586 real answers changed again).
 */
function spaces(text: string, opts: TypographyOptions, writing: Writing): string {
  const { outer, inner } = quotes(opts, writing);
  const french = writing.rules.spacedPunctuation === true;
  const marks = [outer, inner].filter(
    ([open, close]) => open !== close && !(french && open === '«'),
  );
  // ’ is also the apostrophe: "rock ’n’ roll" keeps its space.
  const closing = marks.map(([, close]) => close).filter((ch) => ch !== '’');
  const opening = marks.map(([open]) => open);
  const before = french ? ',.)' : ',.!?:;)';
  const source = opts.source ?? '';
  const lead = /^[ \t\u3000]/u.test(source) ? (text.match(/^[ \t\u3000]*/u)?.[0] ?? '') : '';
  const rest = text.slice(lead.length);
  const trail = /[ \t\u3000]$/u.test(source) ? (rest.match(/[ \t\u3000]*$/u)?.[0] ?? '') : '';
  const isSpacedOut = /\S[ \t\u3000]{2,}\S/u.test(source);
  const body = isSpacedOut ? rest : rest.replace(/[ \t]{2,}/g, ' ');
  const isBetweenMarks = (mark: string, at: number, whole: string) =>
    RUN_MARK.test(mark) && RUN_MARK.test(whole[at - 1] ?? '');
  const tidy = body
    .replace(
      new RegExp(` +([${escapeInClass([...before, ...closing])}])`, 'gu'),
      (spaced: string, mark: string, at: number, whole: string) =>
        isBetweenMarks(mark, at, whole) ? spaced : mark,
    )
    .replace(new RegExp(`([${escapeInClass(['(', ...opening])}]) +`, 'gu'), '$1')
    .trim();
  return lead + tidy + trail;
}

const RULES: Rule[] = [
  {
    // Chinese and Japanese keep their full-width punctuation. The comma of a Chinese
    // original waits for source-marks, which knows where a space follows it.
    id: 'fullwidth',
    apply: (text, _kind, opts, writing) => {
      if (isCjk(writing)) return text;
      const comma = opts.sourceLanguage === undefined ? null : writingOf(opts.sourceLanguage).comma;
      return text.replace(/[！？，：；（）\u3000．／]/g, (c) =>
        c === comma ? c : (FULLWIDTH[c] ?? c),
      );
    },
  },
  {
    // Chinese and Japanese keep their full-width tilde.
    id: 'tilde',
    apply: (text, _kind, opts, writing) =>
      isCjk(writing) ? text : text.replace(/[～〜]/g, opts.tilde),
  },
  {
    // The half of a reply's speech marks that a part of it holds (join.ts), under the policy that takes
    // the whole pair. Before every rule of quotes: those count and pair the marks that are left.
    id: 'utterance-pair',
    apply: (text, kind, opts, writing) => {
      const isTaken = kind === 'dialogue' && opts.dialogueBrackets === 'remove';
      if (opts.utterance === undefined || !isTaken) return text;
      return withoutPairHalf(text, opts.utterance, speechPairs(opts, writing));
    },
  },
  {
    // Japanese brackets inside a line become the language's quotes, unless they are its quotes.
    id: 'inner-brackets',
    apply: (text, _kind, opts, writing) => {
      const { outer, inner } = quotes(opts, writing);
      if (outer[0] === '「') return text;
      return text
        .replace(/『([^』]*)』/g, `${inner[0]}$1${inner[1]}`)
        .replace(/「([^」]*)」/g, `${outer[0]}$1${outer[1]}`);
    },
  },
  {
    // Straight double quotes are paired; a pair inside the outer quotes becomes inner ones.
    id: 'straight-quotes',
    apply: (text, _kind, opts, writing) => {
      const { outer, inner } = quotes(opts, writing);
      if (outer[0] === '"') return text;
      let depth = 0;
      let open = true;
      let out = '';
      for (const ch of text) {
        // Swedish and Finnish open and close with the same mark.
        if (outer[0] === outer[1] && ch === outer[0]) depth = depth ? 0 : 1;
        else if (ch === outer[0]) depth++;
        else if (ch === outer[1]) depth = Math.max(0, depth - 1);
        if (ch === '"') {
          const pair = depth > 0 ? inner : outer;
          out += open ? pair[0] : pair[1];
          open = !open;
        } else out += ch;
      }
      return open ? out : text; // unbalanced: leave as is rather than guess
    },
  },
  {
    // Every kind of ellipsis becomes three dots; a language whose rules say so
    // keeps two after ? and ! (Russian ?.. and !..). Chinese and Japanese keep their own (……).
    // A run of … and dots is one ellipsis: «Постой….» made «Постой....» would become «Постой...» on the next pass.
    id: 'ellipsis',
    apply: (text, _kind, _opts, writing) =>
      isCjk(writing)
        ? text
        : text.replace(/[.…‥]{2,}|[…‥]|[・。]{2,}/g, (_run, offset: number, s: string) => {
            const prev = s[offset - 1];
            // Any ellipsis, not dots alone: «?…» made «?...» would become «?..» on the next pass.
            if (writing.rules.twoDotsAfterMark && (prev === '?' || prev === '!')) return '..';
            return '...';
          }),
  },
  {
    // Chinese and Japanese keep their double dash (——, ――). A hyphen just inside
    // an opening quote is one too: «- Привет» with its quotes taken off would
    // start with a hyphen, and become a dash only on the next pass.
    id: 'dashes',
    apply: (text, _kind, opts, writing) => {
      if (isCjk(writing)) return text;
      const opening = escapeInClass(quotePairs(opts, writing).map(([open]) => open));
      const hyphen = new RegExp(`(^|\\s|[${opening}])--?(?=\\s|$)`, 'gu');
      return text
        .replace(/[―—]{2,}|―/g, '—')
        .replace(hyphen, '$1—')
        .replace(/ - /g, ' — ');
    },
  },
  {
    // A run of marks as a whole: «!!?» made «!?!» would become «?!!» on the next pass.
    id: 'exclamation-question',
    apply: (text, _kind, _opts, writing) =>
      writing.rules.questionFirst ? text.replace(/[!?]*!\?[!?]*/g, questionsFirst) : text,
  },
  {
    // A word of the language's script with a look-alike of the other script
    // inside it: Latin in a Cyrillic word, Cyrillic in a Latin one.
    id: 'homoglyphs',
    apply: (text, _kind, opts, writing) => {
      const map = lookalikesOf(writing);
      const own = SCRIPT_LETTER[writing.script];
      const foreign = SCRIPT_LETTER[writing.script === 'Cyrl' ? 'Latn' : 'Cyrl'];
      if (map === null || own === undefined || foreign === undefined) return text;
      return text.replace(/[\p{L}]+/gu, (word) => {
        if (opts.allowMixed.includes(word)) return word;
        const mine = [...word].filter((ch) => own.test(ch)).length;
        const others = [...word].filter((ch) => foreign.test(ch)).length;
        if (mine === 0 || others === 0 || others > 2) return word;
        const hasLookalikeOnly = [...word].every(
          (ch) => !foreign.test(ch) || map[ch] !== undefined,
        );
        if (!hasLookalikeOnly) return word;
        return [...word].map((ch) => map[ch] ?? ch).join('');
      });
    },
  },
  {
    // Before the spaces, so they are tidied around what it leaves: marks of the original's language (source-marks.ts).
    id: 'source-marks',
    apply: (text, _kind, opts) =>
      opts.sourceLanguage === undefined
        ? text
        : withoutSourceMarks(text, { source: opts.sourceLanguage, target: opts.target }),
  },
  {
    id: 'spaces',
    apply: (text, _kind, opts, writing) => spaces(text, opts, writing),
  },
  {
    // Near the end, on the normalised quotes: an original with none gets none at the ends (withoutAddedQuotes).
    id: 'added-quotes',
    apply: (text, _kind, opts, writing) => {
      const hasNoQuotes = opts.source !== undefined && !hasQuotes(opts.source);
      if (!hasNoQuotes) return text;
      // Again until nothing comes off: a model that doubled the opening mark (««текст», 9 of 61,586 raw answers) left one « for the next pass.
      const pairs = quotePairs(opts, writing);
      let previous = text;
      let next = withoutAddedQuotes(text, pairs);
      while (next !== previous) {
        previous = next;
        next = withoutAddedQuotes(next, pairs);
      }
      return next;
    },
  },
  {
    // After the marks and the spaces, so it sees the normalised text: outer speech marks per project policy.
    id: 'dialogue-brackets',
    apply: (text, kind, opts, writing) => {
      if (kind !== 'dialogue' || opts.dialogueBrackets === 'keep') return text;
      const { outer } = quotes(opts, writing);
      const { inner, trailing, wrapped } = stripOuter(text, speechPairs(opts, writing));
      if (!wrapped) return text;
      const body = inner.trim();
      if (opts.dialogueBrackets === 'remove')
        return /[.!?…。！？]$/u.test(body) ? body : body + trailing;
      return `${outer[0]}${body}${outer[1]}${trailing}`;
    },
  },
  {
    id: 'utterance-join',
    apply: (text, _kind, opts) =>
      opts.utterance === undefined ? text : withJoinSpace(text, opts.utterance, opts.target),
  },
  {
    // Last, on the text as it will stand: an end mark the translation lost (end-mark.ts).
    id: 'end-mark',
    apply: (text, kind, opts, writing) =>
      opts.source === undefined
        ? text
        : withEndMark(text, opts.source, kind, {
            fullStop: writing.fullStop,
            sourceLanguage: opts.sourceLanguage,
            target: opts.target,
            utterance: opts.utterance,
          }),
  },
];

export function applyTypography(
  text: string,
  kind: string,
  options: Partial<TypographyOptions> & Pick<TypographyOptions, 'target'>,
): { text: string; changes: TypographyChange[] } {
  // A line of spaces alone is a blank line the game draws (a gap in the credits): trimmed, it would be no line at all.
  if (text && !text.trim()) return { text, changes: [] };
  const opts: TypographyOptions = { ...DEFAULT_TYPOGRAPHY, ...options };
  const writing = writingOf(opts.target);
  const changes: TypographyChange[] = [];
  let current = text;
  for (const rule of RULES) {
    const next = rule.apply(current, kind, opts, writing);
    if (next !== current) changes.push({ rule: rule.id, before: current, after: next });
    current = next;
  }
  return { text: current, changes };
}

export const TYPOGRAPHY_RULES = RULES.map((r) => r.id);
