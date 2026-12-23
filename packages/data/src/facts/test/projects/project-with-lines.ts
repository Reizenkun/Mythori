import { and, asc, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { factChangeLines, factChanges, lines } from '../../../database/index.ts';
import { addLanguage } from '../../../projects/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import type { TestLine } from '../../../test-project/index.ts';
import { buildTestProject } from '../../../test-project/index.ts';
import { createFactsIn } from '../../store/create.ts';
import type { FactChange, FactWrite } from '../../types/facts.ts';
import { humanChange } from '../human-changes.ts';
import {
  LANGUAGE,
  newAddress,
  newCharacter,
  newFacts,
  newTerm,
  OTHER_LANGUAGE,
} from '../new-facts.ts';

/** The lines of the project by what they say or name of its facts. */
const LINES = {
  'said by her': { speaker: 'ミナ', source: 'おはよう。' },
  'said by her, translated': { speaker: 'ミナ', versions: [{ text: '안녕.' }] },
  'narration said by her': { kind: 'narration', speaker: 'ミナ', source: '朝だった。' },
  'names her': { source: 'ミナが来た。' },
  'names her otherwise': { source: 'みーちゃんが来た。' },
  "holds her name in another's": { source: 'ミナトが来た。' },
  'holds the term': { speaker: 'ミナト', source: '港へ行こう。' },
  'shows the term as its speaker': {
    speaker: 'ミナト',
    speakerDisplay: '港の人',
    source: 'やあ。',
  },
  'holds the term only in a name': { speaker: 'ミナト', source: '港川が来た。' },
  'holds the term only in a longer one': { speaker: 'ミナト', source: '港町へ行こう。' },
  'narration of nothing': { source: '海は静かだ。' },
  'narration of an unknown speaker': { source: '夜になった。' },
  'closed for translation': { speaker: 'ミナ', source: 'ミナと港。', notTranslatedReason: 'key' },
  removed: { speaker: 'ミナ', source: 'ミナと港。' },
} satisfies Record<string, TestLine>;

type LineName = keyof typeof LINES;

const NAMES = Object.keys(LINES) as LineName[];

/**
 * A project of the test's own from its developer's files, into the first language: the lines
 * above, and facts of version 1. They are the card of ミナ and that of ミナト, whose name holds
 * hers; the term 港, and the card of 港川 and the term 港町, which hold it; and the forms of address
 * of ミナ and of the narration nobody speaks. A human set her name alone.
 */
export async function projectWithLines(database: TestDatabase) {
  const { db, userId, workspaceId } = database;
  const { id: projectId, scenes } = await buildTestProject(db, database, {
    kind: 'developer_files',
    language: LANGUAGE,
    scenes: [Object.values(LINES)],
  });
  const lineIds = new Map(NAMES.map((name, index) => [name, scenes[0]?.lineIds[index] ?? '']));
  const isLine = (name: LineName) => eq(lines.id, lineIds.get(name) ?? '');
  await db
    .update(lines)
    .set({ speakerState: 'not_in_files' })
    .where(isLine('narration of an unknown speaker'));
  await db
    .update(lines)
    .set({ removedInVersionId: lines.appearedInVersionId })
    .where(isLine('removed'));
  const mina = newCharacter({
    sourceName: 'ミナ',
    aliases: ['みーちゃん'],
    gender: 'female',
    name: '미나',
    note: 'never laughs',
    humanFields: ['name'],
  });
  const minato = newCharacter({ sourceName: 'ミナト' });
  const term = newTerm({ target: '항구', note: 'a place' });
  const ofMina = newAddress({ voice: { speakerId: mina.id }, form: '너' });
  const ofNarration = newAddress();
  const facts = newFacts(projectId, {
    characters: [mina, minato, newCharacter({ sourceName: '港川' })],
    terms: [term, newTerm({ source: '港町' })],
    addresses: [ofMina, ofNarration],
  });
  const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
  expect(made).toEqual({ kind: 'created', version: 1 });
  return {
    projectId,
    lineIds,
    ids: {
      card: mina.id,
      otherCard: minato.id,
      term: term.id,
      ofMina: ofMina.id,
      ofNarration: ofNarration.id,
      scene: scenes[0]?.id ?? '',
    },
    /** The user's change of a fact, of the first language when no other is given. */
    changeOf: (write: FactWrite, language = LANGUAGE): FactChange => {
      const source = { changedBy: 'human', authorId: userId } as const;
      return humanChange(write, { projectId, source, language });
    },
    addOtherLanguage: async (): Promise<void> => {
      const added = { workspaceId, projectId, language: OTHER_LANGUAGE, addedBy: userId };
      expect(await addLanguage(db, added)).toEqual({ kind: 'added' });
    },
    /** How many rows are kept for all the project's changes. */
    keptLines: () => db.$count(factChangeLines, eq(factChangeLines.projectId, projectId)),
    /**
     * The lines kept for the version's changes, in the scene's order: by the language of the
     * change, or the original, and the language whose translation it touches.
     */
    touchedBy: async (version: number): Promise<Record<string, LineName[]>> => {
      const rows = await db
        .select({
          ofChange: factChanges.language,
          language: factChangeLines.language,
          position: lines.position,
        })
        .from(factChangeLines)
        .innerJoin(factChanges, eq(factChanges.id, factChangeLines.changeId))
        .innerJoin(lines, eq(lines.id, factChangeLines.lineId))
        .where(and(eq(factChanges.projectId, projectId), eq(factChanges.version, version)))
        .orderBy(asc(lines.position));
      const byLanguages = Object.groupBy(
        rows,
        ({ ofChange, language }) => `${ofChange ?? 'original'} in ${language}`,
      );
      return Object.fromEntries(
        Object.entries(byLanguages).map(([languages, touched = []]) => [
          languages,
          touched.flatMap(({ position }) => NAMES[position] ?? []),
        ]),
      );
    },
  };
}
