import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { describe, expect, test } from 'vitest';
import {
  CHUNK_LINES,
  FOLLOWING_LINES,
  PREVIOUS_LINES,
  sceneRequest,
} from '../../tools/scene-request.ts';
import type { LineSpan, RequestLine } from '../../types/translation.ts';

type Translation = NonNullable<RequestLine['translation']>;

function aLine(position: number, fields: Partial<RequestLine> = {}): RequestLine {
  return {
    id: `line-${position}`,
    position,
    kind: 'dialogue',
    speakerState: 'none',
    speaker: null,
    speakerDisplay: null,
    source: `Source ${position}`,
    sourceRevision: 1,
    isClosed: false,
    translation: null,
    ...fields,
  };
}

function aTranslation(position: number, fields: Partial<Translation> = {}): Translation {
  return { text: `Target ${position}`, seq: 1, lastChangedBy: 'model', ...fields };
}

/** The span of a whole chunk that begins at the position. */
function chunkFrom(from: number): LineSpan {
  return { from, until: from + CHUNK_LINES };
}

/** The scene's lines at the positions from `from` up to `to`, each translated by a model. */
function translatedLines(from: number, to: number): RequestLine[] {
  const positions = Array.from({ length: to - from }, (_, index) => from + index);
  return positions.map((position) => aLine(position, { translation: aTranslation(position) }));
}

function aName(source: string, fields: Partial<PromptName> = {}): PromptName {
  const target = `${source}-target`;
  return {
    kind: 'character',
    source,
    aliases: [],
    target,
    note: null,
    mentionNote: null,
    ...fields,
  };
}

describe('sceneRequest', () => {
  test('asks for the lines of the chunk, numbered from 1, with the lines around them', () => {
    const from = CHUNK_LINES;
    const until = from + CHUNK_LINES;
    const rows = translatedLines(from - PREVIOUS_LINES - 1, until + FOLLOWING_LINES + 1);
    const { asked, kept, prompt } = sceneRequest(rows, chunkFrom(from), [], {});
    expect(asked).toHaveLength(CHUNK_LINES);
    expect(asked[0]).toEqual({
      n: 1,
      lineId: `line-${from}`,
      position: from,
      expected: { seq: 1, sourceRevision: 1 },
    });
    expect(asked.at(-1)).toMatchObject({ n: CHUNK_LINES, position: until - 1 });
    expect(kept).toBe(0);
    expect(prompt?.chunk.map(({ n }) => n)).toEqual(asked.map(({ n }) => n));
    expect(prompt?.chunk[0]).toEqual({
      n: 1,
      kind: 'dialogue',
      speaker: null,
      source: `Source ${from}`,
    });
    expect(prompt?.previous).toEqual(
      [35, 36, 37, 38, 39].map((position) => ({
        speaker: null,
        source: `Source ${position}`,
        translation: `Target ${position}`,
      })),
    );
    expect(prompt?.following).toEqual(
      [80, 81, 82].map((position) => ({ speaker: null, source: `Source ${position}` })),
    );
  });

  test('of a part asks only for its lines, numbered from 1, with the lines around the part', () => {
    const rows = translatedLines(0, CHUNK_LINES);
    const { asked, prompt } = sceneRequest(rows, { from: 10, until: 20 }, [], {});
    expect(asked.map(({ n, position }) => [n, position])).toEqual(
      Array.from({ length: 10 }, (_, index) => [index + 1, 10 + index]),
    );
    const sources = (positions: number[]) => positions.map((position) => `Source ${position}`);
    expect(prompt?.previous.map(({ source }) => source)).toEqual(sources([5, 6, 7, 8, 9]));
    expect(prompt?.following.map(({ source }) => source)).toEqual(sources([20, 21, 22]));
  });

  test('leaves out the lines a human changed last, counted as kept, and the closed ones', () => {
    const rows = [
      aLine(0),
      aLine(1, { translation: aTranslation(1, { lastChangedBy: 'human' }) }),
      aLine(2, { translation: aTranslation(2, { lastChangedBy: 'on_human_word' }) }),
      aLine(3, { translation: aTranslation(3, { lastChangedBy: 'human', text: null }) }),
      aLine(4, { isClosed: true }),
      aLine(5, {
        isClosed: true,
        translation: aTranslation(5, { lastChangedBy: 'human' }),
      }),
      aLine(6, { sourceRevision: 3, translation: aTranslation(6, { seq: 4 }) }),
      aLine(7, { translation: aTranslation(7, { text: null, seq: 2 }) }),
    ];
    const { asked, kept, prompt } = sceneRequest(rows, chunkFrom(0), [], {});
    expect(asked).toEqual([
      { n: 1, lineId: 'line-0', position: 0, expected: { seq: null, sourceRevision: 1 } },
      { n: 2, lineId: 'line-6', position: 6, expected: { seq: 4, sourceRevision: 3 } },
      { n: 3, lineId: 'line-7', position: 7, expected: { seq: 2, sourceRevision: 1 } },
    ]);
    expect(kept).toBe(3);
    expect(prompt?.chunk.map(({ n, source }) => `${n} ${source}`)).toEqual([
      '1 Source 0',
      '2 Source 6',
      '3 Source 7',
    ]);
  });

  test('has no prompt when nothing of the chunk is asked for', () => {
    const rows = [
      aLine(0, { translation: aTranslation(0, { lastChangedBy: 'human' }) }),
      aLine(1, { isClosed: true }),
      aLine(CHUNK_LINES),
    ];
    expect(sceneRequest(rows, chunkFrom(0), [], {})).toEqual({ asked: [], kept: 1, prompt: null });
  });

  test('shows before the chunk only lines that have a text', () => {
    const from = CHUNK_LINES;
    const rows = [
      aLine(from - 3, { translation: aTranslation(from - 3, { lastChangedBy: 'human' }) }),
      aLine(from - 2),
      aLine(from - 1, { translation: aTranslation(from - 1, { text: null }) }),
      aLine(from),
    ];
    const { prompt } = sceneRequest(rows, chunkFrom(from), [], {});
    expect(prompt?.previous.map(({ source }) => source)).toEqual([`Source ${from - 3}`]);
  });

  test('names a speaker as the player sees him, else by his agreed name, else as the files do', () => {
    const rows = [
      aLine(0, { speaker: 'mira', speakerDisplay: 'Someone' }),
      aLine(1, { speaker: 'mira' }),
      aLine(2, { speaker: 'oren' }),
      aLine(3, { speaker: 'guard' }),
      aLine(4),
      aLine(5, { speaker: ' ', speakerDisplay: '' }),
    ];
    const names = [
      aName('mira'),
      aName('oren', { target: null }),
      aName('guard', { kind: 'term' }),
    ];
    const { prompt } = sceneRequest(rows, chunkFrom(0), names, {});
    expect(prompt?.chunk.map(({ speaker }) => speaker)).toEqual([
      'Someone',
      'mira-target',
      'oren',
      'guard',
      null,
      null,
    ]);
  });

  test('lists the characters of the chunk, and the terms of the lines around it too', () => {
    const from = CHUNK_LINES;
    const until = from + CHUNK_LINES;
    const before = { speaker: 'Mira', source: 'The Tower.', translation: aTranslation(from - 1) };
    const rows = [
      aLine(from - 1, before),
      aLine(from, { speaker: 'Oren', source: 'The Gate.' }),
      aLine(until, { source: 'The Bridge, says Mira.' }),
    ];
    const names = [
      aName('Mira'),
      aName('Oren'),
      ...['Tower', 'Gate', 'Bridge', 'Well'].map((term) => aName(term, { kind: 'term' })),
    ];
    const { prompt } = sceneRequest(rows, chunkFrom(from), names, {});
    expect(prompt?.characters.map(({ source }) => source)).toEqual(['Oren']);
    expect(prompt?.glossary.map(({ source }) => source)).toEqual(['Tower', 'Gate', 'Bridge']);
    // A speaker around the chunk is called by the agreed name all the same.
    expect(prompt?.previous[0]?.speaker).toBe('Mira-target');
  });

  test('tells after the characters the form of each kind of the chunk that nobody speaks', () => {
    const rows = [
      aLine(0, { kind: 'narration' }),
      aLine(1, { speakerState: 'named', speaker: 'Mira' }),
      aLine(2, { kind: 'narration' }),
      aLine(3, { kind: 'choice' }),
      aLine(CHUNK_LINES, { kind: 'system' }),
    ];
    const forms = { narration: 'du', dialogue: 'ihr', system: 'Sie' };
    const { prompt } = sceneRequest(rows, chunkFrom(0), [aName('Mira')], forms);
    expect(prompt?.characters).toEqual([
      { source: 'Mira', target: 'Mira-target', note: null },
      { source: '[narration] lines', target: null, note: 'say «du» to the reader' },
    ]);
  });

  test('tells no form for a line whose speaker the files do not name', () => {
    const rows = [aLine(0, { speakerState: 'not_in_files' })];
    const { prompt } = sceneRequest(rows, chunkFrom(0), [], { dialogue: 'du' });
    expect(prompt?.characters).toEqual([]);
  });
});
