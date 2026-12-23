import { randomUUIDv7 } from 'node:crypto';
import type { DecisionQuestion } from '@mythori/shared/types/project/decisions.ts';
import type { ChangedBy } from '@mythori/shared/types/projects.ts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { writeHistory } from '../../../../lines/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { checkFacts } from '../../../store/decisions/check.ts';
import { countTranslated } from '../../../store/decisions/decision-counts.ts';
import type { LanguageLines } from '../../../types/decisions.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../../new-facts.ts';
import { askedProject, storedDecisions } from '../../projects/asked-project.ts';

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A project whose facts were checked: its lines and the ids of its open decisions. */
async function checkedProject() {
  const { projectId, lineIds } = await askedProject(database);
  await checkFacts(db, projectId);
  const stored = await storedDecisions(db, projectId);
  const idOf = (question: DecisionQuestion, language: string | null = null): string => {
    const decision = stored.find((row) => row.question === question && row.language === language);
    if (decision === undefined) {
      throw new Error(`the check of the test opened no decision of ${question}`);
    }
    return decision.id;
  };
  return { projectId, lineIds, idOf };
}

/** Gives each line one version in the language: a text of the one named, or null for a cleared. */
async function translate(
  projectId: string,
  language: string,
  versions: [lineId: string | undefined, changedBy: ChangedBy, text: string | null][],
): Promise<void> {
  const made = versions.map(([lineId = '', changedBy, text]) => {
    const modelId = changedBy === 'model' ? 'test-model' : null;
    const rest = { reason: null, sourceRevision: 1, createdAt: new Date() };
    return { id: randomUUIDv7(), lineId, changedBy, text, modelId, ...rest };
  });
  const history = { projectId, language, humanAuthorId: database.userId, versions: made };
  await db.transaction((transaction) => writeHistory(transaction, history));
}

function count(decisionIds: readonly string[]): Promise<Map<string, LanguageLines[]>> {
  return db.transaction((transaction) => countTranslated(transaction, decisionIds));
}

describe('the lines of a decision', () => {
  test('are counted for every language when it is about the original', async () => {
    const { projectId, lineIds, idOf } = await checkedProject();
    const [said, named] = lineIds;
    const [gender, guest] = [idOf('character_gender'), idOf('speaker_card')];
    // The project's own order of its languages, which is not that of their tags.
    const untranslated = [
      { language: LANGUAGE, translated: 0, byHuman: 0 },
      { language: OTHER_LANGUAGE, translated: 0, byHuman: 0 },
    ];
    const before = await count([gender, guest]);
    expect(before).toEqual(
      new Map([
        [gender, untranslated],
        [guest, untranslated],
      ]),
    );

    await translate(projectId, LANGUAGE, [
      [said, 'model', '안녕.'],
      [named, 'human', '미나가 왔다.'],
    ]);
    // A line a human cleared is one he changed, and has no text.
    await translate(projectId, OTHER_LANGUAGE, [
      [said, 'on_human_word', 'Bonjour.'],
      [named, 'human', null],
    ]);

    expect(await count([gender, guest])).toEqual(
      new Map([
        [
          gender,
          [
            { language: LANGUAGE, translated: 2, byHuman: 1 },
            { language: OTHER_LANGUAGE, translated: 1, byHuman: 2 },
          ],
        ],
        [guest, untranslated],
      ]),
    );
  });

  test('are counted for its own language alone when it is about one', async () => {
    const { projectId, lineIds, idOf } = await checkedProject();
    const [said] = lineIds;
    await translate(projectId, LANGUAGE, [[said, 'model', '안녕.']]);
    const [name, otherName] = [LANGUAGE, OTHER_LANGUAGE].map((language) =>
      idOf('character_name', language),
    );

    expect(await count([name ?? '', otherName ?? ''])).toEqual(
      new Map([
        [name, [{ language: LANGUAGE, translated: 1, byHuman: 0 }]],
        [otherName, [{ language: OTHER_LANGUAGE, translated: 0, byHuman: 0 }]],
      ]),
    );
  });

  test('are not counted for a decision nobody asked about, nor when none is', async () => {
    const { idOf } = await checkedProject();
    const guest = idOf('speaker_card');
    expect([...(await count([guest])).keys()]).toEqual([guest]);
    expect(await count([])).toEqual(new Map());
  });
});
