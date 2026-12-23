import type { EarlierRead } from '@mythori/machine/src/earlier-projects/index.ts';
import type { NumberRow } from '../types/import.ts';

type Read = Extract<EarlierRead, { kind: 'read' }>;
type LeftInFile = Read['counts']['notCarried'];

const FILE_HEAD = 'in the file';
const DATABASE_HEAD = 'in the database';
const GAP = '   ';

const LEFT_WORDS: Readonly<Record<keyof LeftInFile, string>> = {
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
};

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

/** What of the project stays in the file alone, and what of it was read with something missing. */
export function leftText({ counts, mapped }: Read): string {
  const left = Object.entries(LEFT_WORDS).map(
    ([name, words]) => [words, counts.notCarried[name as keyof LeftInFile]] as const,
  );
  const gaps = [
    ['steps between scenes without the line that makes them', mapped.edgesWithLineGone],
    ['versions of a model that is not known', mapped.modelUnknown],
    ["instructions whose giver is not known, taken for a human's", mapped.jobGone],
    ["texts put back whose maker is not known, taken for a human's word", mapped.undoneToUnknown],
    ['first scene that is no longer in the project', mapped.entryScene === 'no_such_scene' ? 1 : 0],
  ] as const;
  return [`Left in the file: ${listed(left)}.`, `Not whole in the file: ${listed(gaps)}.`].join(
    '\n',
  );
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

function shown(number: number): string {
  return number.toLocaleString('en-US');
}
