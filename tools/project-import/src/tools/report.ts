import type {
  EarlierNotCarried,
  MappedCounts,
  MappedFacts,
} from '@mythori/machine/src/earlier-projects/index.ts';
import type { NumberRow } from '../types/import.ts';

/** What of a project read the words below its table are made of. */
interface Told {
  counts: { notCarried: EarlierNotCarried };
  mapped: Pick<
    MappedCounts,
    | 'approvedWithModelMark'
    | 'modelAfterHuman'
    | 'edgesWithLineGone'
    | 'modelUnknown'
    | 'jobGone'
    | 'undoneToUnknown'
    | 'entryScene'
  > &
    Pick<MappedFacts, 'cardsWithLockedEmptyGender'>;
}

const FILE_HEAD = 'in the file';
const DATABASE_HEAD = 'in the database';
export const GAP = '   ';

const LEFT_WORDS: Readonly<Record<keyof EarlierNotCarried, string>> = {
  jobs: 'jobs with their costs',
  proposals: 'proposals nobody accepted',
  runEvents: 'events of runs',
  stepSettings: 'settings of the steps',
  builtLines: 'texts laid out for a build',
  sceneRoutes: 'routes of scenes',
  memoryEntries: 'entries of the translation memory',
  mergedLines: 'joined lines',
  mergeGroups: 'joins of lines',
  measuredWindows: 'measured windows',
  styleGuides: 'style guides for the translator',
  linesOutOfDate: 'lines marked as out of date for another reason than a changed original',
  linesNeedingAttention: 'lines marked for a human to look at',
};

// Their table holds the keys, so it is not opened to be counted either.
const SERVICES_LEFT =
  'The model services and their keys stay in the file: enter them anew in Mythori.';

const CONVERSATIONS_LEFT = 'The conversations with the assistant stay in the file too.';

/** The table of a project's numbers, with the reason under each two that may differ. */
export function numbersText(rows: readonly NumberRow[]): string {
  const width = Math.max(...rows.map(({ what }) => what.length));
  const line = (what: string, inFile: string, inDatabase: string) =>
    [
      what.padEnd(width),
      inFile.padStart(FILE_HEAD.length),
      inDatabase.padStart(DATABASE_HEAD.length),
    ].join(GAP);
  return [
    line('', FILE_HEAD, DATABASE_HEAD),
    ...rows.flatMap(({ what, inFile, inDatabase, told }) => [
      line(what, shown(inFile), shown(inDatabase)),
      ...told.map(
        ({ by, why }) => `${GAP}${shown(Math.abs(by))} ${by < 0 ? 'left out' : 'more'}: ${why}`,
      ),
    ]),
  ].join('\n');
}

/**
 * What the table does not show: the lines a human has a part in that count as a model's, the
 * genders he left empty, what of the project stays in the file alone, and what of it was read with
 * something missing.
 */
export function leftText({ counts, mapped }: Told): string {
  const { approvedWithModelMark, modelAfterHuman, cardsWithLockedEmptyGender } = mapped;
  const left = Object.entries(LEFT_WORDS).map(
    ([name, words]) => [words, counts.notCarried[name as keyof EarlierNotCarried]] as const,
  );
  const gaps = [
    ['steps between scenes without the line that makes them', mapped.edgesWithLineGone],
    ['versions of a model that is not known', mapped.modelUnknown],
    ["instructions whose giver is not known, taken for a human's", mapped.jobGone],
    ["texts put back whose maker is not known, taken for a human's word", mapped.undoneToUnknown],
    ['first scene that is no longer in the project', mapped.entryScene === 'no_such_scene' ? 1 : 0],
  ] as const;
  return [
    ...(approvedWithModelMark > 0
      ? [
          `Lines a human approved and a model changed last: ${shown(approvedWithModelMark)}. The approval is not carried: such a line counts as a model's.`,
        ]
      : []),
    ...(modelAfterHuman > 0
      ? [
          `Lines a human or his request changed once and a model changed last: ${shown(modelAfterHuman)}. Such a line counts as a model's too.`,
        ]
      : []),
    ...(cardsWithLockedEmptyGender > 0
      ? [
          `Characters whose gender a human left empty and locked: ${shown(cardsWithLockedEmptyGender)}. The gender is left empty here too, as a human's: whether the game does not show it, the file does not say.`,
        ]
      : []),
    `Of what is counted here, left in the file: ${listed(left)}.`,
    `Of what is counted here, not whole in the file: ${listed(gaps)}.`,
    SERVICES_LEFT,
    CONVERSATIONS_LEFT,
  ].join('\n');
}

/** The projects of a file, for a person to pick from. */
export function projectsText(
  projects: readonly { id: string; name: string; lines: number }[],
): string {
  if (projects.length === 0) {
    return 'The file holds no project.';
  }
  return projects
    .map(({ id, name, lines }) => `${id}${GAP}${shown(lines)} lines${GAP}${name}`)
    .join('\n');
}

function listed(numbers: readonly (readonly [string, number])[]): string {
  const present = numbers.filter(([, number]) => number > 0);
  return present.length === 0
    ? 'nothing'
    : present.map(([words, number]) => `${words} ${shown(number)}`).join(', ');
}

export function shown(number: number): string {
  return number.toLocaleString('en-US');
}
