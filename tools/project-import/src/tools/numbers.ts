import type { ProjectCounts } from '@mythori/data/lines/index.ts';
import type {
  EarlierCounts,
  MappedCounts,
  MappedNames,
} from '@mythori/machine/src/earlier-projects/index.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { NumberRow } from '../types/import.ts';

/** What the reader counted in the file, and what it made of the project. */
interface FileNumbers {
  counts: EarlierCounts;
  mapped: MappedCounts & MappedNames;
}

/** What the database holds of the project in its one language. */
interface DatabaseNumbers {
  counts: ProjectCounts;
  language: string;
  names: readonly PromptName[];
}

const NO_NUMBERS = { translations: 0, versions: 0, human: 0, onHumanWord: 0 };

/** Everything the import carries, counted in the file and in the database. */
export function numberRows(file: FileNumbers, database: DatabaseNumbers): NumberRow[] {
  const { counts: earlier, mapped } = file;
  const { counts, language, names } = database;
  const translated = counts.byLanguage[language] ?? NO_NUMBERS;
  const marks = marksInFile(file);
  const named = (kind: PromptName['kind']) => names.filter((name) => name.kind === kind).length;
  return [
    row('Lines', earlier.lines, counts.lines),
    row('Closed lines', earlier.skippedLines, counts.closedLines),
    row('Translations', earlier.translations, translated.translations),
    row('Versions', earlier.versions, translated.versions),
    row('Lines changed last by a human', marks.human, translated.human),
    row("Lines changed last on a human's word", marks.onHumanWord, translated.onHumanWord),
    row('Scenes', earlier.scenes, counts.scenes),
    row('Steps between scenes', earlier.edges, counts.edges, [
      { by: -mapped.edgesOfMissingScenes, why: 'their scene is no longer in the project' },
    ]),
    row('Speakers', earlier.speakers, counts.speakers),
    row('Places that show text', earlier.windows, counts.places, [
      {
        by: mapped.placesFromLineKind,
        why: 'made for kinds of lines the adapter has no window for',
      },
    ]),
    row('Characters', earlier.characters, named('character')),
    row('Terms', earlier.terms, named('term'), [
      { by: -mapped.termsWithoutSource, why: 'they do not say what they translate' },
      {
        by: -mapped.termsWithOtherName,
        why: "they write a character's name otherwise than its card",
      },
    ]),
  ];
}

/** Whether the two numbers differ by anything the import does not tell of. */
export function isDifferent({ inFile, inDatabase, told }: NumberRow): boolean {
  return inDatabase !== told.reduce((number, { by }) => number + by, inFile);
}

function row(
  what: string,
  inFile: number,
  inDatabase: number,
  told: NumberRow['told'] = [],
): NumberRow {
  return { what, inFile, inDatabase, told: told.filter(({ by }) => by !== 0) };
}

/**
 * The lines by who changed them last. The file counts them by where the newest entry came from,
 * and some of those entries are not what their origin says: a join a human made, an instruction
 * the run gave itself, a text the assistant put back.
 */
function marksInFile({ counts, mapped }: FileNumbers): { human: number; onHumanWord: number } {
  const lastBy = (origins: readonly string[], isWanted = (_hasJob: boolean) => true) =>
    counts.lastChangeByOrigin
      .filter(({ origin, hasJob }) => origins.includes(origin) && isWanted(hasJob === 1))
      .reduce((sum, { lines }) => sum + lines, 0);
  const accepted = lastBy(['qa', 'translator'], (hasJob) => !hasJob);
  const asked = lastBy(['assistant', 'bulk']);
  const { userLastOnWord, putBackInDoubt, madeByRun, undoneToModel, undoneToHuman } = mapped;
  return {
    human: lastBy(['user']) - userLastOnWord + undoneToHuman,
    onHumanWord:
      accepted +
      asked +
      userLastOnWord +
      putBackInDoubt -
      madeByRun -
      undoneToModel -
      undoneToHuman,
  };
}
