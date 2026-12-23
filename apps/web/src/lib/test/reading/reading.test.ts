import { expect, test } from 'vitest';
import { createReading } from '../../tools/reading/index.ts';
import type { ApiAnswer } from '../../types/api.ts';
import type { Trouble } from '../../types/trouble.ts';

const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };

// A reading whose requests stay out until the test answers them.
function held() {
  const requests: (PromiseWithResolvers<ApiAnswer<string>> & { signal: AbortSignal })[] = [];
  const reading = createReading((signal) => {
    const request = { ...Promise.withResolvers<ApiAnswer<string>>(), signal };
    requests.push(request);
    return request.promise;
  });
  return { reading, requests };
}

test('asks nothing before load()', () => {
  const { reading, requests } = held();

  expect(requests).toHaveLength(0);
  expect(reading.state).toEqual({ step: 'loading' });
  expect(reading.isOut).toBe(false);
});

test('shows what a good answer holds', async () => {
  const { reading, requests } = held();

  const loaded = reading.load();
  expect(reading.isOut).toBe(true);
  requests[0]?.resolve({ status: 'ok', value: 'the list' });
  await loaded;

  expect(reading.state).toEqual({ step: 'shown', value: 'the list' });
  expect(reading.isOut).toBe(false);
});

test('keeps a failure while it reads again, and a second load() asks nothing', async () => {
  const { reading, requests } = held();
  const first = reading.load();
  requests[0]?.resolve(TIMEOUT);
  await first;
  expect(reading.state).toEqual({ step: 'failed', trouble: TIMEOUT });

  const second = reading.load();
  await reading.load();
  expect(requests).toHaveLength(2);
  expect(reading.isOut).toBe(true);
  expect(reading.state).toEqual({ step: 'failed', trouble: TIMEOUT });
  requests[1]?.resolve({ status: 'ok', value: 'the list' });
  await second;

  expect(reading.state).toEqual({ step: 'shown', value: 'the list' });
});

test('stop() ends the request that is out, drops its answer and lets no other one go', async () => {
  const { reading, requests } = held();
  const loaded = reading.load();

  reading.stop();
  expect(requests[0]?.signal.aborted).toBe(true);
  requests[0]?.resolve({ status: 'ok', value: 'the list' });
  await loaded;
  await reading.load();

  expect(reading.state).toEqual({ step: 'loading' });
  expect(requests).toHaveLength(1);
});
