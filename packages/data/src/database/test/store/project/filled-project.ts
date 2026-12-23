import { randomUUIDv7 } from 'node:crypto';
import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { insertTestProject } from '../../../../test-database/index.ts';
import { facts } from '../../../store/schema/project/facts.ts';
import { lines, outputPlaces, scenes, speakers } from '../../../store/schema/project/lines.ts';
import { projectLanguages, sourceVersions } from '../../../store/schema/project/projects.ts';
import type { Database } from '../../../types/database.ts';

/** The one language a filled project is translated into. */
export const LANGUAGE = 'ko';

/** A project with one row of each thing that another row can name. */
interface FilledProject {
  projectId: string;
  versionId: string;
  placeId: string;
  sceneId: string;
  speakerId: string;
  lineId: string;
}

/** The smallest line: the fields a line of the project requires, others to change it. */
export function insertLine(
  db: Database,
  project: Pick<FilledProject, 'projectId' | 'versionId'>,
  values: Partial<typeof lines.$inferInsert> = {},
) {
  const { projectId, versionId } = project;
  const versions = { appearedInVersionId: versionId, sourceChangedInVersionId: versionId };
  const flags = { canJoinNext: false, canBlank: false };
  const text = { locator: 'locator', kind: 'narration', source: 'source' } as const;
  const required = { position: 0, speakerState: 'none', ...text, ...flags, ...versions } as const;
  return db.insert(lines).values({ id: randomUUIDv7(), projectId, ...required, ...values });
}

/** The head row of a new fact of the project, with no row in the table of its kind: its id. */
export async function newFact(db: Database, projectId: string, kind: FactKind): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(facts).values({ id, projectId, kind });
  return id;
}

/**
 * Makes a project with one language, version, place, scene and speaker, and one line that names
 * the last three.
 */
export async function filledProject(
  db: Database,
  owner: Pick<TestDatabase, 'workspaceId' | 'userId'>,
): Promise<FilledProject> {
  const { userId } = owner;
  const projectId = await insertTestProject(db, owner);
  const [versionId, placeId, sceneId] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
  const [speakerId, lineId] = [randomUUIDv7(), randomUUIDv7()];
  await db.insert(projectLanguages).values({ projectId, language: LANGUAGE, addedBy: userId });
  const version = { id: versionId, projectId, number: 1, writtenBy: userId };
  await db.insert(sourceVersions).values(version);
  const place = { id: placeId, projectId, name: 'place', origin: 'adapter' } as const;
  await db.insert(outputPlaces).values(place);
  await db.insert(scenes).values({ id: sceneId, projectId, key: 'scene', position: 0 });
  await db.insert(speakers).values({ id: speakerId, projectId, designation: 'speaker' });
  const named = { outputPlaceId: placeId, sceneId, speakerId, speakerState: 'named' } as const;
  await insertLine(db, { projectId, versionId }, { id: lineId, key: 'line', ...named });
  return { projectId, versionId, placeId, sceneId, speakerId, lineId };
}
