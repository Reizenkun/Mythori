import { linesAnswer } from '@mythori/shared/contract/projects-api.ts';
import type { LinesAnswer, LineView } from '@mythori/shared/types/project/projects-api.ts';

export const PROJECT_ID = '019a4d6e-2f00-7000-8000-000000000001';

let scenes = 0;

/** The id of a scene no other test has. */
export function newSceneId(): string {
  scenes += 1;
  return `019a4d6e-2f00-7000-9000-${String(scenes).padStart(12, '0')}`;
}

/** The line a page shows under this number, translated by a model. */
export function lineOf(number: number, fields: Partial<LineView> = {}): LineView {
  return {
    id: `019a4d6e-2f00-7000-a000-${String(number).padStart(12, '0')}`,
    position: number - 1,
    kind: 'dialogue',
    speaker: 'Aki',
    source: `original ${number}`,
    sourceRevision: 1,
    isClosed: false,
    translation: { text: `text ${number}`, seq: 1, lastChangedBy: 'model' },
    ...fields,
  };
}

/** The lines with the numbers from 1 to this one. */
export function linesUpTo(number: number): LineView[] {
  return Array.from({ length: number }, (_, index) => lineOf(index + 1));
}

/** What the backend answers of a scene that has these lines: those from `from` up to `to`. */
export function answerOf(
  sceneId: string,
  lines: LineView[],
  { from, to }: { from: number; to: number } = { from: 0, to: 200 },
): LinesAnswer {
  return linesAnswer.parse({
    scene: { id: sceneId, key: 'chapter-1', title: 'First morning', lines: lines.length },
    language: 'pt-BR',
    lines: lines.slice(from, to),
  });
}
