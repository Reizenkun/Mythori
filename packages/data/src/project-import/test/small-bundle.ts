import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';

type BundleLine = LinesBundle['lines'][number];
type BundleVersion = LinesBundle['versions'][number];

export const LANGUAGE = 'pt-BR';

const WINDOW = {
  kinds: ['dialogue', 'narration'],
  widthPx: 640,
  maxLines: 3,
  source: 'settings:12',
};

/** A narration of the first scene without a translation, others' fields to change it. */
function line(key: string, values: Partial<BundleLine> = {}): BundleLine {
  return {
    key,
    sceneKey: 'harbour',
    file: null,
    locator: `story/one.txt:${key}`,
    kind: 'narration',
    place: 'message',
    speaker: null,
    speakerDisplay: null,
    source: `原文 ${key}`,
    tokens: [],
    voice: null,
    label: null,
    commandSignature: '',
    canJoinNext: false,
    barrierAfter: null,
    canBlank: false,
    maxBytes: null,
    notTranslatedReason: null,
    translation: null,
    ...values,
  };
}

/** A model's version of the line, all of one moment, others' fields to change it. */
function version(key: string, lineKey: string, values: Partial<BundleVersion> = {}): BundleVersion {
  return {
    key,
    lineKey,
    text: `texto ${key}`,
    changedBy: 'model',
    modelId: 'vendor/model-1',
    reason: null,
    isByCurrentOriginal: null,
    createdAt: 1_760_000_001_000,
    ...values,
  };
}

/** Two scenes, three speakers, a closed line, a cleared one and versions of every source. */
export function smallBundle(mark: string): LinesBundle {
  return {
    format: 1,
    mark,
    project: {
      name: 'Lantern Bay',
      kind: 'game_extraction',
      sourceLanguage: 'ja',
      targetLanguage: LANGUAGE,
      notesLanguage: 'ko',
      createdAt: 1_760_000_000_000,
    },
    places: [
      { name: 'message', origin: 'adapter', window: WINDOW } as LinesBundle['places'][number],
      { name: 'choice', origin: 'line_kind', window: null },
    ],
    scenes: [
      { key: 'harbour', file: 'story/one.txt', title: '港の朝', givenTitle: null },
      { key: 'lighthouse', file: null, title: null, givenTitle: 'Утро на маяке' },
    ],
    edges: [
      {
        key: '7',
        from: 'harbour',
        to: 'lighthouse',
        kind: 'choice',
        confidence: 'certain',
        viaLineKey: 'l4',
        condition: 'visited = 0',
        origin: 'adapter',
        answer: null,
      },
      {
        key: '8',
        from: 'harbour',
        to: 'lighthouse',
        kind: 'jump',
        confidence: null,
        viaLineKey: null,
        condition: null,
        origin: 'human',
        answer: 'confirmed',
      },
    ],
    entrySceneKey: 'harbour',
    lines: [
      line('l1', {
        file: 'story/one.txt',
        kind: 'dialogue',
        speaker: '등대지기',
        speakerDisplay: '？？？',
        source: '船が着いたよ、{name}！',
        tokens: ['{name}'],
        voice: 'v001',
        label: 'greeting',
        commandSignature: 'say',
        canJoinNext: true,
        barrierAfter: 'voice',
        canBlank: true,
        maxBytes: 120,
        translation: 'texto 3',
      }),
      line('l2', { kind: 'dialogue', speaker: 'Аня', translation: 'texto 5' }),
      line('l5', { sceneKey: 'lighthouse', kind: 'dialogue', translation: 'texto 6' }),
      line('l3', { notTranslatedReason: 'key' }),
      line('l4', { kind: 'choice', place: 'choice' }),
      line('l6', { sceneKey: 'lighthouse', kind: 'dialogue', speaker: 'Ann' }),
      line('l7', { sceneKey: 'lighthouse', kind: 'dialogue', speaker: 'Аня' }),
    ],
    versions: [
      version('1', 'l1'),
      version('2', 'l1', { changedBy: 'on_human_word', modelId: null, reason: 'replace: a' }),
      version('4', 'l2'),
      version('3', 'l1', { changedBy: 'human', modelId: null, isByCurrentOriginal: true }),
      version('5', 'l2', { changedBy: 'on_human_word', isByCurrentOriginal: false }),
      version('6', 'l5', { isByCurrentOriginal: true }),
      version('8', 'l4', { createdAt: 1_760_000_000_500 }),
      version('9', 'l4', { text: null, changedBy: 'human', modelId: null }),
    ],
  };
}
