import type { PlaceRuleCounts } from '@mythori/data/lines/index.ts';
import type { PlaceRuleCode, UncheckedRule } from '@mythori/shared/types/project/place-rules.ts';
import type { ProjectKind } from '@mythori/shared/types/projects.ts';
import { GAP, shown } from './report.ts';

const CODE_WORDS: Readonly<Record<PlaceRuleCode, string>> = {
  'place.forbidden_character': 'with a forbidden character',
  'place.forbidden_first_character': 'with a character forbidden at the start',
  'place.leading_digit': 'with a digit at the start',
  'place.name_space': 'of a name with a space',
  'place.over_capacity': 'over the capacity',
};

const UNCHECKED_WORDS: Readonly<Record<UncheckedRule, string>> = {
  'capacity.perMessage.bytes': 'the capacity in bytes',
  'capacity.perLogRecord.glyphs': 'the capacity of a log record in glyphs',
  'capacity.perLogRecord.bytes': 'the capacity of a log record in bytes',
  joinRule: 'how the parts of an utterance are joined',
};

/** A game is measured; what files of a developer have to fit, he says. */
const UNKNOWN_CAPACITY: Readonly<Record<ProjectKind, string>> = {
  game_extraction: 'not measured',
  developer_files: 'not set',
};

/** What the rules of the places say of the project's translated lines, place by place. */
export function rulesText(kind: ProjectKind, counts: readonly PlaceRuleCounts[]): string {
  if (counts.length === 0) {
    return 'The project has no translated line to count by them.';
  }
  return counts.map((ofPlace) => placeText(kind, ofPlace)).join('\n');
}

function placeText(kind: ProjectKind, counts: PlaceRuleCounts): string {
  const { place, language, lines, byCode, replaced, left, unchecked } = counts;
  const head = place === null ? 'Lines without a place' : `Place "${place}"`;
  const rows = Object.entries(CODE_WORDS).flatMap(([code, words]) => {
    const broken = byCode[code as PlaceRuleCode];
    return broken === undefined ? [] : [`lines ${words}: ${shown(broken)}`];
  });
  return [
    `${head}, ${language}: ${shown(lines)} translated lines`,
    ...[
      `capacity: ${capacityWords(kind, counts)}`,
      ...rows,
      // A place with no rule to break is not told to be clean.
      ...(rows.length > 0 || replaced > 0
        ? [
            `lines the replacements would change: ${shown(replaced)}; lines that would still break a rule: ${shown(left)}`,
          ]
        : []),
      ...(unchecked.length > 0
        ? [
            `given, and not checked yet: ${unchecked.map((rule) => UNCHECKED_WORDS[rule]).join(', ')}`,
          ]
        : []),
    ].map((row) => `${GAP}${row}`),
  ].join('\n');
}

function capacityWords(kind: ProjectKind, { glyphLimit, lines }: PlaceRuleCounts): string {
  if (glyphLimit === undefined) {
    return `${UNKNOWN_CAPACITY[kind]}, lines ${shown(lines)}`;
  }
  return glyphLimit === null ? 'no limit' : `${shown(glyphLimit)} glyphs`;
}
