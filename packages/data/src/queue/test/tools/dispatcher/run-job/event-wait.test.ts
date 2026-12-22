import { expect, test } from 'vitest';
import { CONNECTION_WAIT_MS } from '../../../../../database/index.ts';
import { EVENT_INSERT_LIMIT_MS } from '../../../../../events/index.ts';
import { EVENT_WAIT_MS } from '../../../../tools/dispatcher/run-job.ts';

test("one insert with its wait for a connection ends before a job's run gives its event up", () => {
  expect(CONNECTION_WAIT_MS + EVENT_INSERT_LIMIT_MS).toBeLessThan(EVENT_WAIT_MS);
});
