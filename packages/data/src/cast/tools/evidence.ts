import type { CastOutput } from '@mythori/shared/types/project/cast.ts';
import { names, namesOf } from '../../name-matching/index.ts';
import type { CastCard, CastEvidence, CastFact, CastLine, CastReading } from '../types/cast.ts';

// What a game says of its characters, gathered by code, one character at a time. A scene alone
// rarely shows a gender: 74 scenes of one game, each read by itself, all left one character's
// unknown, while the game's own character table tells it. The code measures (which lines concern
// whom) and the model judges (what a line shows), and an answer holds only with a line the code
// gave for that person.

const DESCRIPTIONS = 3;
const FIRST_MENTIONS = 8;
const MENTIONS = 16;
const OWN_LINES = 5;
const LONGEST_LINE_CHARACTERS = 300;
/** The lines of a later portion: as many as the first holds at most, a size a weak model reads whole. */
const PORTION_LINES = 32;

/** Up to `n` items spread through the list: what a story says of someone is seldom all in one place. */
export function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) {
    return items;
  }
  const places = new Set(Array.from({ length: n }, (_, i) => Math.floor((i * items.length) / n)));
  return items.filter((_, i) => places.has(i));
}

/** The lines right after the line of a name, as a character table keeps its descriptions. */
function descriptions(lines: readonly CastLine[], ownNames: readonly string[]): CastLine[] {
  return lines.filter((line, i) => {
    const before = lines[i - 1];
    const isAfterOwnName = before?.kind === 'name' && ownNames.includes(before.source.trim());
    return isAfterOwnName && line.kind !== 'name';
  });
}

/**
 * The items cut into portions of at most PORTION_LINES, each spread through the whole list: a
 * later part of a story may say what its start does not.
 */
function portionsOf<T>(items: T[]): T[][] {
  const count = Math.ceil(items.length / PORTION_LINES);
  return Array.from({ length: count }, (_, portion) =>
    items.filter((_, i) => i % count === portion),
  );
}

function shownLine(line: CastLine): { id: string; text: string } {
  const text = line.source.replace(/<br\s*\/?>/gi, ' ').slice(0, LONGEST_LINE_CHARACTERS);
  return { id: line.id, text };
}

/**
 * Every line that concerns the card, in portions; null when nothing speaks of it. `lines` are the
 * game's, in the order of the story. The first portion is where a story introduces someone: first
 * mentions first. The later ones hold all the rest, what others say before what the character
 * says: the first alone left 10 of one game's 24 cards without a gender. `others` are the names of
 * the game's other characters: a line that names one of them by a longer name that holds the
 * card's («ミナト», «ミナ») is about that one, and would be taken for evidence of the card.
 */
export function castReading(
  card: CastCard,
  lines: readonly CastLine[],
  others: readonly string[],
): CastReading | null {
  const ownNames = namesOf(card);
  const about = descriptions(lines, ownNames);
  const described = new Set(about);
  const undescribed = lines.filter((line) => !described.has(line));
  const said = undescribed.filter((line) => line.speaker === card.source);
  const mentions = undescribed.filter(
    (line) =>
      line.kind !== 'name' &&
      line.speaker !== card.source &&
      ownNames.some((name) => names(line.source, name, others)),
  );
  const first = [
    ...about.slice(0, DESCRIPTIONS),
    ...mentions.slice(0, FIRST_MENTIONS),
    ...spread(mentions.slice(FIRST_MENTIONS), MENTIONS),
    ...spread(said, OWN_LINES),
  ];
  if (first.length === 0) {
    return null;
  }
  const inFirst = new Set(first);
  const rest = (group: CastLine[]) => group.filter((line) => !inFirst.has(line));
  const later = [...portionsOf([...rest(about), ...rest(mentions)]), ...portionsOf(rest(said))];
  const portions = [first, ...later].map((portion) => portion.map(shownLine));
  return { id: card.source, names: ownNames, portions };
}

/** The portions of one question, their lines numbered through it from 1. */
export function numbered(
  asked: { id: string; names: string[]; lines: { id: string; text: string }[] }[],
): CastEvidence[] {
  let n = 0;
  return asked.map((character) => {
    const lines = character.lines.map(({ id, text }) => {
      n += 1;
      return { n, id, text };
    });
    return { id: character.id, names: character.names, lines };
  });
}

/**
 * The answers that hold: a gender with a line the code gave for that very character, which is what
 * the user sees on the card beside it. A line of someone else's, or a number that was never given,
 * proves nothing.
 */
export function verifiedCast(answer: CastOutput, asked: CastEvidence[]): CastFact[] {
  return answer.characters.flatMap(({ id, gender, line }) => {
    const character = asked.find((candidate) => candidate.id === id);
    const shown = character?.lines.find(({ n }) => n === line);
    if (shown === undefined || gender === 'unknown') {
      return [];
    }
    return [{ id, gender, lineId: shown.id }];
  });
}
