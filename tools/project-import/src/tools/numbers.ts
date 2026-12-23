import type { ProjectCounts } from '@mythori/data/lines/index.ts';
import type { FactsCounts } from '@mythori/data/project-import/index.ts';
import type {
  EarlierCounts,
  MappedCounts,
  MappedFacts,
} from '@mythori/machine/src/earlier-projects/index.ts';
import type { NumberRow } from '../types/import.ts';

/** What the reader counted of the lines in the file, and what it made of them. */
interface LinesInFile {
  counts: EarlierCounts;
  mapped: MappedCounts;
}

/** The same of the facts. */
interface FactsInFile {
  counts: Pick<EarlierCounts, 'characters' | 'terms' | 'addressForms' | 'addressFormsByHuman'>;
  mapped: MappedFacts;
}

type CountedRow = Omit<NumberRow, 'part'>;

/** What the database holds of the project's lines in its one language. */
interface LinesInDatabase {
  counts: ProjectCounts;
  language: string;
}

const NO_NUMBERS = { translations: 0, versions: 0, human: 0, onHumanWord: 0 };

/** What the import carries of the lines and around them, counted in the file and in the database. */
export function lineRows(file: LinesInFile, { counts, language }: LinesInDatabase): NumberRow[] {
  const { counts: earlier, mapped } = file;
  const translated = counts.byLanguage[language] ?? NO_NUMBERS;
  const marks = marksInFile(file);
  const rows = [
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
  ];
  return rows.map((counted) => ({ part: 'lines', ...counted }));
}

/** What the import carries of the facts, counted in the file and in the database. */
export function factRows(
  { counts: earlier, mapped }: FactsInFile,
  counts: FactsCounts,
): NumberRow[] {
  const { towardOne, withoutCard, ofUnknownKind } = mapped.addresses;
  const leftOut = (by: 'all' | 'byHuman') => [
    { by: -towardOne[by], why: 'they are towards one person alone' },
    { by: -withoutCard[by], why: 'who speaks has no card' },
    { by: -ofUnknownKind[by], why: 'they are for a kind of line there is not' },
  ];
  const rows = [
    row('Characters', earlier.characters, counts.characters, [
      { by: -mapped.cardsWithoutName.all, why: 'they have no name' },
    ]),
    row('Terms', earlier.terms, counts.terms, [
      { by: -mapped.termsWithoutSource, why: 'they do not say what they translate' },
      {
        by: -mapped.termsWithOtherName,
        why: "they write a character's name otherwise than its card",
      },
    ]),
    row('Forms of address', earlier.addressForms, counts.addresses, leftOut('all')),
    row(
      'Forms of address set by a human',
      earlier.addressFormsByHuman,
      counts.humanAddresses,
      leftOut('byHuman'),
    ),
  ];
  return rows.map((counted) => ({ part: 'facts', ...counted }));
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
): CountedRow {
  return { what, inFile, inDatabase, told: told.filter(({ by }) => by !== 0) };
}

/**
 * The lines by who changed them last. The file counts them by where the newest entry came from,
 * and some of those entries are not what their origin says: a join a human made, an instruction
 * the run gave itself, a text the assistant put back.
 */
function marksInFile({ counts, mapped }: LinesInFile): {
  human: number;
  onHumanWord: number;
} {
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
