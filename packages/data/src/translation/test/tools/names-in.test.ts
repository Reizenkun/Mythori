import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { describe, expect, test } from 'vitest';
import { namesIn } from '../../tools/names-in.ts';

type NamedLine = Parameters<typeof namesIn>[1][number];

function aCharacter(source: string, fields: Partial<PromptName> = {}): PromptName {
  return {
    kind: 'character',
    source,
    aliases: [],
    target: `${source}-target`,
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

  test('finds a name as a whole word, and a term of several words in any letter case', () => {
    const names = [aCharacter('Ann'), aCharacter('Tom'), aTerm('ore'), aTerm('lantern oil')];
    const lines = [aLine('Anna wants more Lantern Oil.'), aLine("That is Tom's.")];
    expect(found(names, lines)).toEqual({ characters: ['Tom'], glossary: ['lantern oil'] });
  });

  test('finds a name in a text that is written without spaces, and none inside a longer name', () => {
    const names = [aCharacter('ミナ'), aCharacter('ミナト'), aCharacter('葵'), aTerm('塔')];
    const lines = [aLine('昨日塔でミナトと葵を見た。')];
    expect(found(names, lines)).toEqual({ characters: ['ミナト', '葵'], glossary: ['塔'] });
  });

  test('finds no term that a text without spaces holds only inside a name of a character', () => {
    const names = [aCharacter('星野', { aliases: ['星ちゃん'] }), aTerm('星')];
    expect(found(names, [aLine('星野が来た。'), aLine('星ちゃん！')]).glossary).toEqual([]);
    expect(found(names, [aLine('やあ。', { speakerDisplay: '星野' })]).glossary).toEqual([]);
    expect(found(names, [aLine('星野が星を見た。')]).glossary).toEqual(['星']);
  });

  test('finds no term inside a longer one, though the longer has no translation', () => {
    const names = [aTerm('灯'), aTerm('灯台', { target: null })];
    expect(found(names, [aLine('灯台へ行く。')]).glossary).toEqual([]);
  });

  test('lists a character with neither a translation nor a note only as a speaker', () => {
    const names = [aCharacter('Mira', { target: null }), aCharacter('Oren', { target: null })];
    const lines = [aLine('Is Oren here?', { speaker: 'Mira' })];
    expect(found(names, lines).characters).toEqual(['Mira']);
    const told = names.map((name) => ({ ...name, mentionNote: 'male' }));
    expect(found(told, lines).characters).toEqual(['Mira', 'Oren']);
  });

  test('a name without a letter is a speaker only: it names nobody in a text', () => {
    const names = [aCharacter('???')];
    expect(found(names, [aLine('What???')]).characters).toEqual([]);
    expect(found(names, [aLine('Hello.', { speaker: '???' })]).characters).toEqual(['???']);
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
