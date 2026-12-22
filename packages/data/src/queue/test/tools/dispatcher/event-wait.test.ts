import { expect, test } from 'vitest';
import { CONNECTION_WAIT_MS } from '../../../../database/index.ts';
import { EVENT_INSERT_LIMIT_MS } from '../../../../events/index.ts';
import { EVENT_WAIT_MS } from '../../../tools/dispatcher/run-job.ts';

test("an event's insert ends by its own limits before a job's run stops waiting for it", () => {
  expect(CONNECTION_WAIT_MS + EVENT_INSERT_LIMIT_MS).toBeLessThan(EVENT_WAIT_MS);
});
