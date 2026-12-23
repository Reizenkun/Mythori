import type { Database } from '../../database/index.ts';
import { readFacts } from '../../facts/index.ts';
import { readSceneOrder } from '../../lines/index.ts';
import { readPromptNames } from '../../prompt-names/index.ts';
import { promptFacts } from '../tools/prompt-facts.ts';
import type { ToldFacts } from '../types/translation.ts';

/** What the project's facts tell the requests for lines of the scene, and the version read. */
export async function readToldFacts(
  db: Database,
  projectId: string,
  sceneId: string,
  language: string,
): Promise<ToldFacts> {
  const facts = await readFacts(db, projectId, language);
  const { version: factsVersion } = facts;
  // A project that never had a fact is translated by the names it was imported with.
  const told =
    factsVersion > 0
      ? promptFacts(facts, sceneId, await readSceneOrder(db, projectId))
      : { names: await readPromptNames(db, projectId, language), unspoken: {} };
  return { factsVersion, ...told };
}
