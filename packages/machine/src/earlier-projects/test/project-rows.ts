import type {
  EarlierEdge,
  EarlierLine,
  EarlierRevision,
  EarlierRows,
  EarlierScene,
} from '../types/earlier.ts';

// Rows as the store gives them, with invented texts. A test names only what it is about.

export function lineRow(change: Partial<EarlierLine> = {}): EarlierLine {
  return {
    uid: 'l1',
    sceneId: 's1',
    ord: 0,
    locator: 'a:1',
    kind: 'dialogue',
    speakerId: null,
    speakerDisplay: null,
    voice: null,
    label: null,
    cmdSig: '',
    source: '雨だ。',
    tokens: '[]',
    mergeableWithNext: 0,
    barrierAfter: null,
    canBlank: 0,
    maxBytes: null,
    translation: null,
    phase: 'pending',
    review: 'none',
    stale: '[]',
    ...change,
  };
}

/** An entry of the first line, written by the translator in a job, with the model named. */
export function entryRow(change: Partial<EarlierRevision> = {}): EarlierRevision {
  return {
    id: 1,
    lineUid: 'l1',
    text: 'Дождь.',
    origin: 'translator',
    jobId: 7,
    attemptId: 'try-7',
    reason: null,
    createdAt: 4000,
    ...change,
  };
}

export function sceneRow(change: Partial<EarlierScene> = {}): EarlierScene {
  return {
    id: 's1',
    key: 'start',
    file: 'a.txt',
    title: null,
    generatedTitle: null,
    ord: 0,
    ...change,
  };
}

export function edgeRow(change: Partial<EarlierEdge> = {}): EarlierEdge {
  return {
    id: 1,
    fromKey: 'start',
    toKey: 'start',
    kind: 'jump',
    confidence: 'certain',
    viaLineUid: null,
    condition: null,
    source: 'extractor',
    confirmed: 0,
    ...change,
  };
}

/** A project with one scene, one line and no translation. */
export function projectRows(change: Partial<EarlierRows> = {}): EarlierRows {
  return {
    project: {
      id: 'p1',
      name: '등대',
      sourceLang: 'ja',
      targetLang: 'ru',
      createdAt: 1000,
      graphEntry: null,
    },
    adapterManifest: null,
    scenes: [sceneRow()],
    edges: [],
    lines: [lineRow()],
    revisions: [],
    jobs: [{ id: 7, basis: null }],
    attempts: [{ attemptId: 'try-7', model: 'model-a' }],
    ...change,
  };
}

/** The refusal's reason and its sentence, from work that must be refused. */
export function refusalFrom(work: () => unknown): { reason: unknown; message: string } {
  try {
    work();
  } catch (error) {
    const { reason, message } = error as { reason?: unknown; message: string };
    return { reason, message };
  }
  throw new Error('the rows were taken, and a refusal was expected');
}

/** Puts two whole windows into the adapter of the built file, with a field more in the first. */
export function windowsWritten(field: string): string {
  const measures = '"widthPx":600,"maxLines":3,"source":"x"';
  return `update app_adapter_versions set manifest = '{"windows":{
    "talk":{${field}"kinds":["dialogue","narration"],${measures}},
    "menu":{"kinds":["choice"],${measures}}}}';`;
}

/** The change of the built file after which its first project can be mapped. */
export const DESCRIBED_WINDOWS = windowsWritten('');
