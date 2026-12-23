import { afterAll, beforeAll, expect, test } from 'vitest';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { NO_PROGRESS } from '../../tools/scene-progress.ts';
import { CHUNK_LINES } from '../../tools/scene-request.ts';
import { answerWith, sceneWork, textOf } from '../scene-work.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

test('an attempt that ends right after a chunk leaves its refused line counted as such', async () => {
  const work = await sceneWork(database, [{}, {}, {}]);
  let checkpoints = 0;
  const outcome = await work.pass(
    // The second text keeps a letter of the original.
    (rows) => {
      const texts = rows.map(({ source }) => textOf(source)).with(1, '집에 帰る');
      return answerWith(rows.map(({ n }, index) => ({ n, text: texts[index] ?? '' })));
    },
    // The job is taken from the attempt once the first checkpoint is in.
    ({ checkpoint }) => ({
      checkpoint: async (where, write) => {
        checkpoints += 1;
        return checkpoints === 1 ? await checkpoint(where, write) : false;
      },
    }),
  );
  expect(outcome).toMatchObject({ kind: 'handBack' });
  const counts = { written: 2, missed: 1, sourceLeft: 1, missedAt: [2] };
  const progress = { ...NO_PROGRESS, next: CHUNK_LINES, ...counts };
  expect(await work.progress()).toEqual(progress);
  const lines = await work.lines();
  const texts = [textOf('line 1'), undefined, textOf('line 3')];
  expect(lines.map(({ translation }) => translation?.text)).toEqual(texts);

  expect(await work.pass()).toMatchObject({ kind: 'done' });
  expect(await work.progress()).toEqual(progress);
  expect(work.requests).toHaveLength(1);
});
