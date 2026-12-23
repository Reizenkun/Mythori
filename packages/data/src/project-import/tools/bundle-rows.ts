import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import type { FirstLines, LineSpeaker, NewVersion } from '../../lines/index.ts';
import { importedId } from './imported-id.ts';

type BundleLine = LinesBundle['lines'][number];

/** The revision of the original a line of a new project has. */
const FIRST_REVISION = 1;

interface BundleRows {
  projectId: string;
  load: Omit<FirstLines, 'projectId' | 'versionId'>;
  versions: NewVersion[];
}

/** The rows of a checked bundle, each with the id its old key gives in the workspace. */
export function bundleRows(workspaceId: string, bundle: LinesBundle): BundleRows {
  const { mark, entrySceneKey } = bundle;
  const idOf = (kind: string, oldKey: string) => importedId(workspaceId, mark, kind, oldKey);
  const sceneId = (key: string) => idOf('scene', key);
  const lineId = (key: string) => idOf('line', key);
  const placeId = (name: string) => idOf('place', name);
  return {
    // The mark names the project alone, so it is the key too.
    projectId: idOf('project', mark),
    load: {
      places: bundle.places.map((place) => ({ ...place, id: placeId(place.name) })),
      scenes: bundle.scenes.map((scene) => ({ ...scene, id: sceneId(scene.key) })),
      edges: bundle.edges.map(({ key, from, to, viaLineKey, ...edge }) => ({
        ...edge,
        id: idOf('edge', key),
        fromSceneId: sceneId(from),
        toSceneId: sceneId(to),
        viaLineId: viaLineKey === null ? null : lineId(viaLineKey),
      })),
      entrySceneId: entrySceneKey === null ? null : sceneId(entrySceneKey),
      lines: bundle.lines.map(({ sceneKey, place, translation: _, ...line }) => ({
        ...line,
        id: lineId(line.key),
        sceneId: sceneId(sceneKey),
        outputPlaceId: placeId(place),
        speaker: speakerOf(line),
      })),
    },
    versions: bundle.versions.map(
      ({ key, lineKey, isByCurrentOriginal, createdAt, ...version }) => ({
        ...version,
        id: idOf('version', key),
        lineId: lineId(lineKey),
        sourceRevision: isByCurrentOriginal === true ? FIRST_REVISION : null,
        createdAt: new Date(createdAt),
      }),
    ),
  };
}

// The kind of a line tells what a missing name means. A line of dialogue is somebody's, so the
// files leave out whose; a narration, a choice, a name or a system text is nobody's.
function speakerOf({ kind, speaker }: Pick<BundleLine, 'kind' | 'speaker'>): LineSpeaker {
  if (speaker !== null) {
    return { state: 'named', designation: speaker };
  }
  return { state: kind === 'dialogue' ? 'not_in_files' : 'none' };
}
