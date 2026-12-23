import { lineKind } from '../schemas/project/normalized.ts';
import { type Writing, writingOf } from '../writing/index.ts';
import { slippedRows } from './alignment.ts';
import { ABBREVIATION, type CutDefect, cutDefect } from './cut-sentence.ts';
import { isIdentifier } from './identifier.ts';
import { holdsName } from './name-forms.ts';
import { common, type Leavable, lostTags, without } from './tags.ts';

// Checks one translated chunk before anything is written. Every rule here
// comes from a failure seen in real translations: shifted or missing
// lines, the original's text left in, lost placeholders, model notes, foreign
// words with the target language's particles, runaway repetition and cut-off
// sentences. What counts as the original's text or a foreign script, as too
// short, as a refusal or a note follows the two languages (writing/), which
// every check is given: none is assumed.

export interface ChunkLine {
  n: number;
  source: string;
  kind: string;
  /** Names the speaker may be shown as; the translation must not start with them. */
  speakerNames?: string[];
  /** Forms the glossary forbids for the terms this line holds, with what the glossary writes for the term. */
  forbidden?: ForbiddenForm[];
  /** Who says the line: a sentence cut across two lines is one speaker's (validate/cut-sentence.ts). */
  speaker?: string | null;
  /**
   * Which place of its scene the line comes from, when one answer holds lines
   * of several places: the last line of one place and the first of the next
   * are no neighbours. Places that touch are one.
   */
  part?: number;
}

/** A form of a glossary term the translation must not write: `form` for `source`, where the glossary writes `target`. */
export interface ForbiddenForm {
  source: string;
  target: string;
  form: string;
  /** The characters' names: a word nearer one of them is theirs, not the form (validate/name-forms.ts). */
  others?: string[];
}

export interface ChunkIssue {
  n: number | null;
  code:
    | 'chunk.missing_line'
    | 'chunk.extra_line'
    | 'chunk.duplicate_line'
    | 'chunk.order'
    | 'chunk.shifted'
    | 'chunk.cut_sentence'
    | 'chunk.out_of_step'
    | 'line.empty'
    | 'line.source_left'
    | 'line.foreign_script'
    | 'line.mixed_script_word'
    | 'line.placeholder_lost'
    | 'line.tag_lost'
    | 'line.markup_added'
    | 'line.repetition'
    | 'line.too_long'
    | 'line.too_short'
    | 'line.cut_off'
    | 'line.model_note'
    | 'line.soft_refusal'
    | 'line.speaker_prefix'
    | 'line.line_break'
    | 'line.kind_echo'
    | 'line.identifier_changed'
    | 'line.both_forms'
    | 'line.placeholder_invented'
    | 'line.placeholder_ending'
    | 'line.forbidden_form';
  detail?: string;
}

export interface ValidateOptions {
  /** Words or patterns that may legitimately stay in another script. */
  allowForeign?: string[];
  /** The translation's language (BCP 47, e.g. "ko", "zh-Hans"): its own script is never foreign. */
  target: string;
  /** The original's language (BCP 47): what is left of it, and how long a translation should be, follow it. */
  source: string;
  /** The game's tags a translation need not keep, as the project's adapter tells them; unset, only a reading left out whole is let go (validate/tags.ts). */
  leavable?: Leavable;
}

const REPETITION = /(.{1,6}?)\1{14,}|(.{7,24}?)\2{7,}/su;
// A model refuses or comments in English whatever it translates into; each
// language's own phrases are in its rules (writing/tables.ts). In a translation
// into English these words are ordinary dialogue, so its own, narrower phrase is used there.
const REFUSAL_EN = String.raw`\b(?:I can(?:'|’)?t|I cannot|I(?:'|’)m (?:sorry|unable)|as an AI)\b`;
const NOTE_EN = String.raw`\(see\s+(?:above|below)\)|\[translator'?s? note`;
// Latin is every language's script for a brand, a unit or a name kept as is,
// so it is never the original's text left over, nor foreign.
const LATIN = /\p{scx=Latn}/u;
const LETTER = /\p{L}/u;
// Letters every script shares, of none of their own: µ, ℓ, and ー where Japanese is neither language.
const NO_SCRIPT = /\p{sc=Zyyy}/u;
// Alphabets with look-alike letters: a word that mixes two of them is a
// misprint the eye cannot see (`яcно` with a Latin c) or a word half translated.
const LOOKALIKE_ALPHABETS = [/\p{sc=Latn}/u, /\p{sc=Cyrl}/u, /\p{sc=Grek}/u];

/**
 * A word in two forms at once, as a form to fill in says it: `дал(а)`,
 * `Уважаемый(ая)`, `cansado(a)`, `content(e)`, `Lehrer(in)`. One game held 20,
 * for a player it gives no gender; no character says that. Short lowercase
 * letters right after a word, in any script with case, Arabic and Hebrew too;
 * brackets after a space, a capital or kanji are ordinary text.
 */
const BOTH_FORMS =
  /[\p{Ll}\p{Script=Arabic}\p{Script=Hebrew}]\([\p{Ll}\p{Script=Arabic}\p{Script=Hebrew}]{1,4}\)(?!\p{L})/u;
/**
 * A longer bracket that repeats the word's first three letters, in a script
 * with case: `помог(помогла)`, `нашёл(нашла)`. Six of that game's quest log
 * lines the short rule missed; none of 58,100 lines of three games held one
 * that was not a word in both forms.
 */
const BOTH_WORDS =
  /(?<!\p{L})([\p{Lu}\p{Ll}\p{Lt}]{3})[\p{Lu}\p{Ll}\p{Lt}]*\(\1[\p{Lu}\p{Ll}\p{Lt}]*\)(?!\p{L})/iu;

/**
 * The other form after a slash: its ending, `wypełniłeś/aś`, `cansado/a`, or the word again, `wypełniłeś/wypełniłaś`.
 * Held only against a line whose original has no slash of its own («and/or», «On/Off»). One model wrote the first
 * 2 times in 132 answers into Polish, which the brackets' rules passed; none of 36,518 translations of one game
 * into Russian holds either.
 */
const BOTH_AFTER_SLASH =
  /\p{Ll}{3}\/-?\p{Ll}{1,3}(?!\p{L})|(?<!\p{L})(\p{L}{3})\p{L}*\/\1\p{L}*(?!\p{L})/iu;
const SLASH = /[/／]/u;

const bothForms = (text: string): string | null =>
  text.match(BOTH_FORMS)?.[0] ?? text.match(BOTH_WORDS)?.[0] ?? null;

/** A token a game reads in a line: the app's ⟦1⟧, `<player>`, `[name]`, `{hero}`, `%name%`. */
const TOKEN = /⟦[^⟧]*⟧|<[^<>]+>|\[[^[\]]+\]|\{[^{}]+\}|%[^%\s]+%/gu;

/** The checks that depend on the two languages. */
interface LanguageChecks {
  /** A letter of the scripts the translation's language is written in. */
  own: RegExp;
  /** A letter of the original's scripts that the translation's language does not write in: none when it writes in them all, or the original is in Latin letters. */
  sourceLetter: RegExp | null;
  refusal: RegExp;
  note: RegExp;
  /** A word in Latin letters with a particle of the translation's language: «jakim-то». */
  particle: RegExp | null;
  /** Letters the target's script spends on what Japanese says in one (letterWeight). */
  weight: number;
  sourceWeight: number;
  /** Thai and Lao end a sentence without punctuation, so a cut-off line cannot be told. */
  cutOff: boolean;
}

/**
 * Letters a script spends on what Japanese says in one: kanji and kana carry
 * the most, Hangul a little less, alphabets about two and a half times as many.
 */
export function letterWeight(script: string): number {
  if (['Hans', 'Hant', 'Jpan'].includes(script)) return 1;
  if (script === 'Kore') return 1.5;
  return 2.5;
}

/** A letter of any of these Unicode scripts, a letter several scripts share included (ー is Hiragana and Katakana). */
const letterOf = (scripts: string[]) =>
  new RegExp(`[${scripts.map((script) => `\\p{scx=${script}}`).join('')}]`, 'u');

/** Phrases as one expression, ignoring case; an empty one matches nothing. */
function phrases(patterns: (string | undefined)[]): RegExp {
  const given = patterns.filter((pattern): pattern is string => pattern !== undefined);
  return new RegExp(given.length ? given.join('|') : '(?!)', 'iu');
}

function particleOf(writing: Writing): RegExp | null {
  const particles = writing.rules.particles ?? [];
  if (!particles.length) return null;
  return new RegExp(`(?<!\\p{L})\\p{sc=Latn}+-(?:${particles.join('|')})(?!\\p{L})`, 'u');
}

const languageChecks = new Map<string, LanguageChecks>();

function checksFor(opts: Pick<ValidateOptions, 'target' | 'source'>): LanguageChecks {
  const key = `${opts.target}\u0000${opts.source}`;
  const cached = languageChecks.get(key);
  if (cached) return cached;
  const target = writingOf(opts.target);
  const source = writingOf(opts.source);
  const sourceOnly = source.scripts.filter(
    (script) => script !== 'Latn' && !target.scripts.includes(script),
  );
  const isEnglish = target.language === 'en';
  const checks: LanguageChecks = {
    own: letterOf(target.scripts),
    sourceLetter: sourceOnly.length ? letterOf(sourceOnly) : null,
    refusal: phrases([isEnglish ? undefined : REFUSAL_EN, target.rules.refusal]),
    note: phrases([NOTE_EN, target.rules.note]),
    particle: particleOf(target),
    weight: letterWeight(target.script),
    sourceWeight: letterWeight(source.script),
    cutOff: target.script !== 'Thai' && target.script !== 'Laoo',
  };
  languageChecks.set(key, checks);
  return checks;
}

/**
 * The first letter of the original's own scripts left in a translation
 * (kana in Chinese, Hangul in Japanese, Cyrillic in English), and the first
 * letter of another script that the original does not hold itself.
 */
function strayLetters(
  text: string,
  source: string,
  checks: LanguageChecks,
): { left: string | null; foreign: string | null } {
  let left: string | null = null;
  let foreign: string | null = null;
  for (const ch of text) {
    const isAtHome = !LETTER.test(ch) || checks.own.test(ch) || LATIN.test(ch);
    if (isAtHome) continue;
    if (checks.sourceLetter?.test(ch)) left ??= ch;
    else if (!NO_SCRIPT.test(ch) && !source.includes(ch)) foreign ??= ch;
  }
  return { left, foreign };
}

/** The first letter of the original's own scripts left in a translation, or null. */
export function sourceLeft(
  text: string,
  opts: Pick<ValidateOptions, 'target' | 'source'>,
): string | null {
  return strayLetters(text, '', checksFor(opts)).left;
}

/** The first word that mixes two alphabets with look-alike letters, unless the original writes it so. */
function mixedWord(text: string, source: string): string | null {
  for (const word of text.match(/\p{L}+/gu) ?? []) {
    const alphabets = LOOKALIKE_ALPHABETS.filter((alphabet) => alphabet.test(word)).length;
    if (alphabets > 1 && !source.includes(word)) return word;
  }
  return null;
}

// What ends a sentence in any language (। ؟ ։ included), and the marks a game ends a line with.
const SENTENCE_END = /[\p{Sentence_Terminal}…~～♪]$/u;
const CLOSING = /[\s」』）)»“”"]+$/u;
const LETTERS = /\p{L}/gu;
const letterCount = (s: string) => (s.match(LETTERS) ?? []).length;
const MARKUP = /[[\]{}<>]/g;
// "Ю: «…»", "???: …" or "小明：“…”" — a speaker name the model copied into the text.
// Only before a speech mark, so "Итак: начнём." is not mistaken for one.
const SPEAKER_PREFIX = /^[^\s:：«»「」"„“]{1,24}[:：]\s*(?=[\p{Pi}"„‚「『—…])/u;
// A word the original itself leads into quoted speech with, whatever stands between them: «whisper, "Oh…"» goes on with a
// sentence cut across two lines, and its translation «шепчу: «О…»» copied no name. Of 36,519 real lines of one game 3
// open so, and the one translation the rule above held against a line of that game is one of them.
const LEADS_INTO_SPEECH = /^\p{L}[^\s:：«»「」"„“]{0,23}\p{Po}\s*(?=[\p{Pi}"„‚「『])/u;
// A word and a colon the original opens with: a chat log's or a letter's «澪：こんにちは» names its speaker itself.
const NAME_FIRST = /^[^\s:：«»「」"„“]{1,24}\s*[:：]/u;
// No word in it, in any language: punctuation and symbols, and the Japanese long-vowel mark of a drawn-out «ーー».
const PUNCTUATION_ONLY = /^[\s\p{P}\p{S}ーｰ]*$/u;

export function isPunctuationOnly(source: string): boolean {
  return PUNCTUATION_ONLY.test(source);
}

const KIND_MARK = new RegExp(`^\\s*\\[(?:${lineKind.options.join('|')})(?:,[^\\]]*)?\\]\\s*`);

/**
 * A model's text without the mark it copied: the prompts show each line as
 * "N. [kind] text", or "N. [kind, goes on from 3] text" where it goes on with
 * the line before, and "[system] img_2046" would reach the game. The mark is
 * ours and never part of a translation, so nobody needs to be asked about it.
 * Any kind counts: a prompt may show a line under another kind than its own.
 * A game's own text that starts with such a bracket keeps it.
 */
export function withoutKindEcho(source: string, text: string): string {
  const mark = text.match(KIND_MARK)?.[0];
  if (mark === undefined) return text;
  const isGameText = source.trimStart().startsWith(mark.trim());
  return isGameText ? text : text.slice(mark.length);
}

function stripAllowed(text: string, allow: string[]): string {
  let out = text;
  for (const word of allow) if (word) out = out.replaceAll(word, '');
  return out;
}

/** The prompt's mark for the kind of line copied in, and a key of the game's changed. */
function markIssues(line: ChunkLine, text: string): ChunkIssue[] {
  const { n } = line;
  const issues: ChunkIssue[] = [];
  if (withoutKindEcho(line.source, text) !== text) issues.push({ n, code: 'line.kind_echo' });
  // A key the game looks things up by stays as it is, or the game no longer finds what it names.
  if (isIdentifier(line.source) && text.trim() !== line.source.trim())
    issues.push({ n, code: 'line.identifier_changed', detail: text.trim().slice(0, 60) });
  return issues;
}

/** Letters of the wrong script: the original's left in, a foreign one, a word of two look-alike alphabets or with the target's particle. */
function scriptIssues(line: ChunkLine, checked: string, checks: LanguageChecks): ChunkIssue[] {
  const { n } = line;
  const issues: ChunkIssue[] = [];
  const stray = strayLetters(checked, line.source, checks);
  if (stray.left) issues.push({ n, code: 'line.source_left', detail: stray.left });
  if (stray.foreign) issues.push({ n, code: 'line.foreign_script', detail: stray.foreign });
  const mixed = mixedWord(checked, line.source);
  if (mixed) issues.push({ n, code: 'line.mixed_script_word', detail: mixed });
  const particle = checks.particle === null ? undefined : checked.match(checks.particle)?.[0];
  if (particle) issues.push({ n, code: 'line.mixed_script_word', detail: particle });
  return issues;
}

/**
 * A token of the source with an ending in the translation's own letters
 * glued on by an apostrophe or a hyphen: «<player>'у». The game fills in a
 * name or a number whose ending no line can know. An ending in Latin
 * letters is left alone: English «<player>'s» fits any name, and whether a
 * Turkish «'e» fits the name only the language knows.
 */
function gluedEnding(source: string, text: string, checks: LanguageChecks): string | null {
  for (const token of new Set(source.match(TOKEN) ?? [])) {
    const glued = text.match(
      new RegExp(`${RegExp.escape(token)}['’-]${checks.own.source}`, 'u'),
    )?.[0];
    const isOwnEnding =
      glued !== undefined && !LATIN.test(glued.at(-1)!) && !source.includes(glued);
    if (isOwnEnding) return glued;
  }
  return null;
}

/** The tokens the game reads: every placeholder kept, none invented, no markup added, no ending glued on. */
function tokenIssues(
  line: ChunkLine,
  text: string,
  checked: string,
  checks: LanguageChecks,
): ChunkIssue[] {
  const { n } = line;
  const issues: ChunkIssue[] = [];
  // The marks an adapter writes for a token (⟦1⟧ for the first of the line's tokens) are in the source.
  const marks = new Set(line.source.match(/⟦\d+⟧/g) ?? []);
  for (const p of marks) {
    if (!text.includes(p)) issues.push({ n, code: 'line.placeholder_lost', detail: p });
  }
  // A model wrote ⟦player⟧ for a game's <player>: the game knows no such token,
  // so the name never shows, and only the build noticed, as letters no font holds.
  const invented = text.match(/⟦[^⟧]*⟧/g)?.find((mark) => !line.source.includes(mark));
  if (invented)
    issues.push({
      n,
      code: 'line.placeholder_invented',
      detail: `${invented}: write the line's tokens as its source does`,
    });
  const sourceMarkup = (line.source.match(MARKUP) ?? []).length;
  const textMarkup = (checked.match(MARKUP) ?? []).length;
  if (textMarkup > sourceMarkup) issues.push({ n, code: 'line.markup_added' });
  const glued = gluedEnding(line.source, text, checks);
  if (glued !== null)
    issues.push({
      n,
      code: 'line.placeholder_ending',
      detail: `${glued}: build the sentence so the word the game fills in needs no ending`,
    });
  return issues;
}

/** Only a source sentence that ends in punctuation inside its brackets requires the translation to end the same way; 「そうだね」 does not. */
function isCutOff(source: string, text: string, sourceLetters: number): boolean {
  const sourceEnd = source.replace(CLOSING, '');
  const textEnd = text.replace(CLOSING, '');
  const endsSentence = SENTENCE_END.test(sourceEnd) && !ABBREVIATION.test(sourceEnd);
  return sourceLetters >= 4 && endsSentence && /\p{L}$/u.test(textEnd);
}

/** A translation the model ran away with, or one cut short or off. */
function lengthIssues(line: ChunkLine, text: string, checks: LanguageChecks): ChunkIssue[] {
  const { n } = line;
  const issues: ChunkIssue[] = [];
  // A scream the game draws out itself is no model running away.
  if (REPETITION.test(text) && !REPETITION.test(line.source))
    issues.push({ n, code: 'line.repetition' });
  const sourceLen = [...line.source].length;
  const textLen = [...text].length;
  if (textLen > sourceLen * 4 + 80)
    issues.push({ n, code: 'line.too_long', detail: `${textLen} chars for ${sourceLen}` });
  // A translation with under a fifth of the letters the two scripts make
  // expected usually lost a clause: under half of a Japanese original in
  // Russian, under a fifth of an English one, whose «That's rather
  // delightful» is rightly «Бесподобно». A line of a few words is left alone:
  // a short reply is often said in one word.
  const sourceLetters = letterCount(line.source);
  const textLetters = letterCount(text);
  const isLongLine = sourceLetters >= 12 * checks.sourceWeight;
  const isTooShort = textLetters < (sourceLetters * checks.weight * 0.2) / checks.sourceWeight;
  if (isLongLine && isTooShort)
    issues.push({
      n,
      code: 'line.too_short',
      detail: `${textLetters} letters for ${sourceLetters}`,
    });
  if (checks.cutOff && isCutOff(line.source, text, sourceLetters))
    issues.push({ n, code: 'line.cut_off' });
  return issues;
}

/** A speaker name the model copied in front of the text: one the speaker is shown as, unless the original opens with a name too, or any before a speech mark the original lacks. */
function speakerPrefixIssue(line: ChunkLine, text: string): ChunkIssue | null {
  const opensWith = (name: string) =>
    name !== '' && new RegExp(`^${RegExp.escape(name)}\\s*[:：]`, 'u').test(text);
  const named = NAME_FIRST.test(line.source)
    ? undefined
    : (line.speakerNames ?? []).find(opensWith);
  if (named) return { n: line.n, code: 'line.speaker_prefix', detail: named };
  const isCopied =
    SPEAKER_PREFIX.test(text) &&
    !SPEAKER_PREFIX.test(line.source) &&
    !LEADS_INTO_SPEECH.test(line.source);
  if (!isCopied) return null;
  return { n: line.n, code: 'line.speaker_prefix', detail: text.match(SPEAKER_PREFIX)?.[0] };
}

/** Words that are no translation: a model's note, a speaker's name, a line break, a refusal, a word in both its forms. */
function wordingIssues(line: ChunkLine, text: string, checks: LanguageChecks): ChunkIssue[] {
  const { n } = line;
  const issues: ChunkIssue[] = [];
  if (checks.note.test(text) && !checks.note.test(line.source))
    issues.push({ n, code: 'line.model_note' });
  const prefix = speakerPrefixIssue(line, text);
  if (prefix !== null) issues.push(prefix);
  if (/[\r\n]/.test(text) && !/[\r\n]/.test(line.source))
    issues.push({ n, code: 'line.line_break' });
  if (checks.refusal.test(text) && !checks.refusal.test(line.source))
    issues.push({ n, code: 'line.soft_refusal' });
  const afterSlash = SLASH.test(line.source) ? null : (text.match(BOTH_AFTER_SLASH)?.[0] ?? null);
  const both = bothForms(text) ?? afterSlash;
  if (both !== null && bothForms(line.source) === null)
    issues.push({ n, code: 'line.both_forms', detail: `write one form, not both: ${both}` });
  // A form the user forbade for a term, in any of its forms: one game's character went by «Эй» and «Ай».
  for (const rule of line.forbidden ?? []) {
    if (writesForbidden(rule, line.source, text))
      issues.push({
        n,
        code: 'line.forbidden_form',
        detail: `write ${rule.source} as "${rule.target}", not "${rule.form}"`,
      });
  }
  return issues;
}

/** Whether `text`, a translation of `source`, writes the forbidden form where the original does not: the line check's rule, and what a newly forbidden form sends to translation again. */
export function writesForbidden(rule: ForbiddenForm, source: string, text: string): boolean {
  return holdsName(text, rule.form, rule.others) && !holdsName(source, rule.form);
}

export function validateLine(line: ChunkLine, text: string, opts: ValidateOptions): ChunkIssue[] {
  if (text.trim() === '')
    return line.source.trim() === '' ? [] : [{ n: line.n, code: 'line.empty' }];
  const checks = checksFor(opts);
  // The text the script checks read: without the words that may stay in another script.
  const checked = stripAllowed(text, opts.allowForeign ?? []);
  return [
    ...markIssues(line, text),
    ...scriptIssues(line, checked, checks),
    ...tokenIssues(line, text, checked, checks),
    ...lengthIssues(line, text, checks),
    ...wordingIssues(line, text, checks),
  ];
}

/** The rows of a chunk whose texts stand against other rows, each to be asked again; the first says how far it goes. */
function shiftedIssues(lines: ChunkLine[], items: { n: number; text: string }[]): ChunkIssue[] {
  const texts = new Map(items.map((item) => [item.n, item.text]));
  return slippedRows(lines.map((l) => ({ source: l.source, text: texts.get(l.n) ?? '' }))).flatMap(
    ({ from, to }) =>
      lines.slice(from, to).map((l, i) => {
        const issue: ChunkIssue = { n: l.n, code: 'chunk.shifted' };
        if (i === 0) issue.detail = `lines ${l.n} to ${lines[to - 1]!.n} hold each other's text`;
        return issue;
      }),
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
    const first = lines[i]!;
    const second = lines[i + 1]!;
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
    if (!expected.has(item.n)) {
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
    issues.push(...validateLine(expected.get(item.n)!, item.text, opts));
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
