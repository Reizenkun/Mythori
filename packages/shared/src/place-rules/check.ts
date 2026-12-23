import type {
  PlacedText,
  PlaceRuleCode,
  PlaceRuleIssue,
  TextPiece,
  UncheckedRule,
} from '../types/project/place-rules.ts';
import type { PlaceRules } from '../types/projects.ts';
import { glyphCount, textPieces } from './pieces.ts';

// An engine that reads a digit at the start reads these: a full-width one it shows as a character.
const DIGITS = '0123456789';

const SPACE = ' ';

/**
 * What a text breaks in the rules of its place, always in this order: the forbidden characters as
 * they first appear, the first character, a digit at the start, a space in a name, the capacity.
 * A rule nobody established is not checked, and neither is the inside of a token.
 */
export function placeRuleIssues(placed: PlacedText, rules: PlaceRules): PlaceRuleIssue[] {
  const pieces = textPieces(placed.text, placed.tokens);
  const shown = pieces
    .filter((piece) => !piece.isToken)
    .map((piece) => piece.text)
    .join('');
  return [
    ...forbiddenCharacterIssues(shown, rules),
    ...firstCharacterIssues(firstCharacter(pieces), rules),
    ...nameSpaceIssues(placed.kind, shown, rules),
    ...capacityIssues(placed, rules),
  ];
}

/** The most glyphs a message takes: null when there is no limit, undefined when nobody knows. */
export function glyphLimit(rules: PlaceRules): number | null | undefined {
  return rules.capacity?.perMessage?.glyphs;
}

/** The codes `placeRuleIssues` can give under these rules: each stands for a rule the place has. */
export function checkedCodes(rules: PlaceRules): PlaceRuleCode[] {
  const { forbiddenCharacters = [], forbiddenFirstCharacters = [] } = rules;
  const present: [PlaceRuleCode, boolean][] = [
    ['place.forbidden_character', forbiddenCharacters.length > 0],
    ['place.forbidden_first_character', forbiddenFirstCharacters.length > 0],
    ['place.leading_digit', typeof rules.leadingDigitMeaning === 'string'],
    ['place.name_space', rules.nameMayHoldSpace === false],
    ['place.over_capacity', typeof glyphLimit(rules) === 'number'],
  ];
  return present.filter(([, isPresent]) => isPresent).map(([code]) => code);
}

/** The rules a place has that `placeRuleIssues` says nothing of. */
export function uncheckedRules(rules: PlaceRules): UncheckedRule[] {
  const { perMessage, perLogRecord } = rules.capacity ?? {};
  const values: [UncheckedRule, number | string | null | undefined][] = [
    ['capacity.perMessage.bytes', perMessage?.bytes],
    ['capacity.perLogRecord.glyphs', perLogRecord?.glyphs],
    ['capacity.perLogRecord.bytes', perLogRecord?.bytes],
    ['joinRule', rules.joinRule],
  ];
  return values.filter(([, value]) => value !== null && value !== undefined).map(([rule]) => rule);
}

/** The character the text begins with; undefined when a token stands there or the text is empty. */
function firstCharacter(pieces: readonly TextPiece[]): string | undefined {
  const first = pieces[0];
  if (first === undefined || first.isToken) {
    return undefined;
  }
  const [character] = first.text;
  return character;
}

function forbiddenCharacterIssues(shown: string, rules: PlaceRules): PlaceRuleIssue[] {
  const forbidden = new Set(rules.forbiddenCharacters);
  // A set keeps its characters in the order they first appear.
  return [...new Set(shown)]
    .filter((character) => forbidden.has(character))
    .map((character) => ({ code: 'place.forbidden_character', character }));
}

function firstCharacterIssues(first: string | undefined, rules: PlaceRules): PlaceRuleIssue[] {
  if (first === undefined) {
    return [];
  }
  const issues: PlaceRuleIssue[] = [];
  if (rules.forbiddenFirstCharacters?.includes(first)) {
    issues.push({ code: 'place.forbidden_first_character', character: first });
  }
  const meaning = rules.leadingDigitMeaning;
  if (typeof meaning === 'string' && DIGITS.includes(first)) {
    issues.push({ code: 'place.leading_digit', meaning });
  }
  return issues;
}

function nameSpaceIssues(
  kind: PlacedText['kind'],
  shown: string,
  rules: PlaceRules,
): PlaceRuleIssue[] {
  const mayHoldNoSpace = kind === 'name' && rules.nameMayHoldSpace === false;
  return mayHoldNoSpace && shown.includes(SPACE) ? [{ code: 'place.name_space' }] : [];
}

function capacityIssues(placed: PlacedText, rules: PlaceRules): PlaceRuleIssue[] {
  const limit = glyphLimit(rules);
  if (typeof limit !== 'number') {
    return [];
  }
  const glyphs = glyphCount(placed.text, placed.tokens);
  return glyphs > limit ? [{ code: 'place.over_capacity', glyphs, limit }] : [];
}
