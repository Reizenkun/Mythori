import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { describe, expect, test } from 'vitest';
import { sceneFacts } from '../../../tools/facts/scene-facts.ts';
import { CHUNK_LINES, sceneRequest } from '../../../tools/scene-request.ts';
import { translatorUserPrompt } from '../../../tools/translator-prompt.ts';
import type { RequestLine } from '../../../types/translation.ts';

function aLine(position: number, fields: Partial<RequestLine> = {}): RequestLine {
  return {
    id: `line-${position}`,
    position,
    kind: 'dialogue',
    speakerState: 'named',
    speaker: null,
    speakerDisplay: null,
    source: `Source ${position}`,
    sourceRevision: 1,
    isClosed: false,
    translation: { text: `Target ${position}`, seq: 1, lastChangedBy: 'model' },
    ...fields,
  };
}

function aName(source: string, fields: Partial<PromptName> = {}): PromptName {
  const nothing = { aliases: [], target: null, note: null, mentionNote: null };
  return { kind: 'character', source, ...nothing, ...fields };
}

const names = [
  aName('灯', { target: 'Akari', note: 'female; says «du» to one person they speak to' }),
  aName('番人', { target: 'der Wächter', note: 'male; gruff', mentionNote: 'male' }),
  aName('小夏', { target: 'Konatsu', note: 'female' }),
  aName('門', { kind: 'term', target: 'das Tor', note: 'never «die Pforte»' }),
  aName('港', { kind: 'term', target: 'der Hafen' }),
];
const unspoken = { narration: 'Sie' };

describe('what a request tells of the facts of its lines', () => {
  test('is what the translator is told for the same lines, word for word', () => {
    const lines = [
      aLine(0, { speaker: '灯', source: '番人が門にいる。' }),
      aLine(1, { kind: 'narration', speakerState: 'none', source: '静かだ。' }),
    ];
    const { sections } = sceneFacts(lines, names, unspoken);
    expect(sections).toEqual([
      `# Characters
- 灯 → Akari: female; says «du» to one person they speak to
- 番人 → der Wächter: male
- [narration] lines: say «Sie» to the reader`,
      `# Glossary
- 門 → das Tor (never «die Pforte»)`,
    ]);
    const { prompt } = sceneRequest(lines, { from: 0, until: CHUNK_LINES }, names, unspoken);
    const [told] = prompt === null ? [] : translatorUserPrompt(prompt).split('\n\n# Chunk');
    expect(sections.join('\n\n')).toBe(told);
  });

  test.each([
    ['the characters alone', { speaker: '小夏' }, ['# Characters\n- 小夏 → Konatsu: female']],
    ['the terms alone', { source: '港へ。' }, ['# Glossary\n- 港 → der Hafen']],
    ['nothing', {}, []],
  ])('leaves out a section with nothing to list: %s', (_, fields, sections) => {
    expect(sceneFacts([aLine(0, fields)], names, unspoken).sections).toEqual(sections);
  });

  test('names a speaker as the player sees him, else by his agreed name, else as the files do', () => {
    const lines = [
      aLine(0, { speaker: '灯', speakerDisplay: 'Jemand' }),
      aLine(1, { speaker: '灯' }),
      aLine(2, { speaker: '門番' }),
      aLine(3),
    ];
    expect(sceneFacts(lines, names, {}).speakerOf).toEqual(
      new Map([
        ['line-0', 'Jemand'],
        ['line-1', 'Akari'],
        ['line-2', '門番'],
        ['line-3', null],
      ]),
    );
  });
});
