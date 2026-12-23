import type { ChangeLine } from '@mythori/shared/types/project/facts-api.ts';
import type { SceneLines } from '../types/change.ts';

function nameOf({ sceneTitle, sceneKey }: ChangeLine): string {
  return sceneTitle === null || sceneTitle.trim() === '' ? (sceneKey ?? '') : sceneTitle;
}

/** The lines by their scenes, both in the order they come in: those of a scene stand together. */
export function linesByScene(lines: readonly ChangeLine[]): SceneLines[] {
  const byScene = Map.groupBy(lines, ({ sceneId }) => sceneId);
  return [...byScene].map(([sceneId, ofScene]) => ({
    sceneId,
    name: ofScene[0] === undefined ? '' : nameOf(ofScene[0]),
    lines: ofScene,
  }));
}
