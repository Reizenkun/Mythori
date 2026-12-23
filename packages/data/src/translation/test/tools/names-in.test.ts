import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { describe, expect, test } from 'vitest';
import { namesIn } from '../../tools/names-in.ts';

type NamedLine = Parameters<typeof namesIn>[1][number];

function aCharacter(source: string, fields: Partial<PromptName> = {}): PromptName {
  return {
    kind: 'character',
    source,
    aliases: [],
    target: null,
    note: null,
    mentionNote: null,
    ...fields,
  };
}

function aTerm(source: string, fields: Partial<PromptName> = {}): PromptName {
  return {
    kind: 'term',
    source,
    aliases: [],
    target: `${source}-target`,
    note: null,
    mentionNote: null,
    ...fields,
  };
}

function aLine(source: string, fields: Partial<NamedLine> = {}): NamedLine {
  return { source, speaker: null, speakerDisplay: null, ...fields };
}

/** The names found, without what is told of them. */
function found(names: PromptName[], lines: NamedLine[]) {
  const { characters, glossary } = namesIn(names, lines);
  return {
    characters: characters.map(({ source }) => source),
    glossary: glossary.map(({ source }) => source),
  };
}

describe('namesIn', () => {
  test('tells of a character who speaks more than of one the lines only name', () => {
    const notes = { note: 'female; short sentences', mentionNote: 'female' };
    const names = [
      aCharacter('Mira', { target: 'Mira-target', ...notes }),
      aCharacter('Oren', { target: 'Oren-target', aliases: ['Captain'], ...notes }),
    ];
    const lines = [aLine('Mira is here, Captain.', { speaker: 'Mira' })];
    expect(namesIn(names, lines)).toEqual({
      characters: [
        { source: 'Mira', target: 'Mira-target', note: 'female; short sentences' },
        { source: 'Oren', target: 'Oren-target', note: 'female' },
      ],
      glossary: [],
    });
  });

  test('finds a character as a speaker, and by its name or another name in a text', () => {
    const names = [
      aCharacter('Mira'),
      aCharacter('Oren'),
      aCharacter('Guard', { aliases: ['Sentry', 'Old Tom'] }),
      aCharacter('Absent', { aliases: ['Nobody'] }),
    ];
    const lines = [aLine('Is Oren here?', { speaker: 'Mira' }), aLine('Old Tom waves.')];
    expect(found(names, lines)).toEqual({ characters: ['Mira', 'Oren', 'Guard'], glossary: [] });
  });

  test('finds a term in a text and in the name a speaker is shown under', () => {
    const names = [aTerm('Tower'), aTerm('Captain'), aTerm('Gate')];
    const lines = [aLine('The Tower fell.', { speaker: 'Oren', speakerDisplay: 'Captain Oren' })];
    expect(found(names, lines)).toEqual({ characters: [], glossary: ['Tower', 'Captain'] });
  });

  test('gives a term found with its translation and its note', () => {
    const names = [aTerm('Tower', { target: 'Tower-target', note: 'a place' })];
    expect(namesIn(names, [aLine('The Tower fell.')]).glossary).toEqual([
      { source: 'Tower', target: 'Tower-target', note: 'a place' },
    ]);
  });

  test('finds a name in a text that is written without spaces', () => {
    const lines = [aLine('昨日塔で澪を見た。')];
    expect(found([aCharacter('澪'), aTerm('塔')], lines)).toEqual({
      characters: ['澪'],
      glossary: ['塔'],
    });
  });

  test('leaves out a term without an agreed translation', () => {
    expect(found([aTerm('Tower', { target: null })], [aLine('The Tower fell.')])).toEqual({
      characters: [],
      glossary: [],
    });
  });

  test.each([
    ['empty', ''],
    ['one space', ' '],
  ])('a name that is %s is in no text', (_, blank) => {
    const names = [aCharacter(blank), aCharacter('Absent', { aliases: [blank] }), aTerm(blank)];
    const lines = [aLine('A line with spaces.', { speaker: blank, speakerDisplay: 'The old man' })];
    expect(found(names, lines)).toEqual({ characters: [], glossary: [] });
  });
});
