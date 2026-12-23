import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { RequestOption } from '../../../../model-layer/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import type { TestLine } from '../../../../test-project/index.ts';
import { CHUNK_LINES, PART_LINES } from '../../../tools/scene-request.ts';
import { answerTo, sceneWork } from '../../scene-work.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

type Rows = Parameters<typeof answerTo>[0];

function newLines(count: number): TestLine[] {
  return Array.from({ length: count }, () => ({}));
}

/** A model that answers every request, each sent without these options. */
function answeringWithout(...leftOut: RequestOption[]) {
  return (rows: Rows) => ({ ...answerTo(rows), leftOut });
}

describe('the requests that went without the reasoning setting', () => {
  test('are counted, one for each chunk', async () => {
    const work = await sceneWork(database, newLines(2 * CHUNK_LINES));
    await work.pass(answeringWithout('tier', 'reasoning'));
    const progress = { written: 2 * CHUNK_LINES, missed: 0, reasoningLeftOut: 2 };
    expect(await work.progress()).toMatchObject(progress);
  });

  test('are counted when the answer was cut off, and for each part asked again', async () => {
    const work = await sceneWork(database, newLines(CHUNK_LINES));
    const cutOff = { errorClass: 'truncated', detail: 'a detail' } as const;
    await work.pass((rows, call) =>
      call === 1
        ? { kind: 'failed', classified: cutOff, leftOut: ['reasoning'] }
        : answeringWithout('reasoning')(rows),
    );
    const parts = CHUNK_LINES / PART_LINES;
    expect(work.requests).toHaveLength(1 + parts);
    const progress = { written: CHUNK_LINES, missed: 0, reasoningLeftOut: 1 + parts };
    expect(await work.progress()).toMatchObject(progress);
  });

  test('are not those that went without the tier alone', async () => {
    const work = await sceneWork(database, newLines(2));
    await work.pass(answeringWithout('tier'));
    expect(await work.progress()).toMatchObject({ written: 2, reasoningLeftOut: 0 });
  });

  test('are added to those of the attempt before', async () => {
    const work = await sceneWork(database, newLines(4 * CHUNK_LINES));
    const outcome = await work.pass((rows, call) =>
      call <= 3 ? answeringWithout('reasoning')(rows) : { kind: 'waits', reason: 'rate_limit' },
    );
    expect(outcome).toMatchObject({ kind: 'handBack' });
    expect(await work.progress()).toMatchObject({ reasoningLeftOut: 3 });
    await work.pass(answeringWithout('reasoning'));
    const progress = { written: 4 * CHUNK_LINES, reasoningLeftOut: 4 };
    expect(await work.progress()).toMatchObject(progress);
  });
});
