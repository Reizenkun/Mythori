import { describe, expect, test, vi } from 'vitest';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import { createQuietReading } from '../../tools/quiet-reading.ts';
import { failed, ok } from '../fakes/api-answers.ts';
import { heldCalls } from '../fakes/held-doors.ts';
import { settle } from '../fakes/on-screen.ts';
import { watched } from '../fakes/watched.ts';

const TIMEOUT = failed({ kind: 'timeout' });

function held() {
  const reads = heldCalls<string>();
  const take = vi.fn<(answer: ApiAnswer<string>) => void>();
  return { reads, take, reading: createQuietReading(reads.ask, take) };
}

describe('a reading', () => {
  test.each([
    { name: 'a good answer', answer: ok('the list') },
    { name: 'a failure', answer: TIMEOUT },
  ])('gives $name once, and then its promise settles', async ({ answer }) => {
    const { reads, take, reading } = held();
    const asked = watched(reading.ask());
    const seen: boolean[] = [];
    take.mockImplementation(() => {
      seen.push(asked.isSettled);
    });
    await settle();
    expect(asked.isSettled).toBe(false);

    await reads.give(0, answer);

    expect(take.mock.calls).toEqual([[answer]]);
    expect(seen).toEqual([false]);
    expect(asked.isSettled).toBe(true);
    expect(reads.count).toBe(1);
  });

  test('is dropped as often as the page changed after it was sent', async () => {
    const { reads, take, reading } = held();
    reading.ask();
    reading.changed();
    await reads.give(0, ok('first'));
    expect(reads.count).toBe(2);
    expect(take).not.toHaveBeenCalled();

    reading.changed();
    await reads.give(1, ok('second'));
    expect(reads.count).toBe(3);
    expect(take).not.toHaveBeenCalled();
    await reads.give(2, ok('third'));

    expect(take.mock.calls).toEqual([[ok('third')]]);
    expect(reads.count).toBe(3);
  });

  test('is not made old by a change before it was sent', async () => {
    const { reads, take, reading } = held();

    reading.changed();
    expect(reads.count).toBe(0);
    reading.ask();
    await reads.give(0, ok('the list'));

    expect(take.mock.calls).toEqual([[ok('the list')]]);
    expect(reads.count).toBe(1);
  });
});

describe('ask()', () => {
  test('while a reading is out waits for one sent after it', async () => {
    const { reads, take, reading } = held();
    const first = watched(reading.ask());
    const second = watched(reading.ask());
    expect(reads.count).toBe(1);

    await reads.give(0, ok('older'));
    expect(reads.count).toBe(2);
    expect(first.isSettled).toBe(false);
    expect(second.isSettled).toBe(false);
    await reads.give(1, ok('newer'));

    expect(take.mock.calls).toEqual([[ok('newer')]]);
    expect(first.isSettled).toBe(true);
    expect(second.isSettled).toBe(true);
    expect(reads.count).toBe(2);
  });

  test('from inside the taking of an answer waits for a reading of its own', async () => {
    const { reads, take, reading } = held();
    const inner: ReturnType<typeof watched>[] = [];
    take.mockImplementationOnce(() => {
      inner.push(watched(reading.ask()));
    });
    const outer = watched(reading.ask());

    await reads.give(0, ok('first'));
    expect(outer.isSettled).toBe(true);
    expect(reads.count).toBe(2);
    expect(inner[0]?.isSettled).toBe(false);
    await reads.give(1, ok('second'));

    expect(inner[0]?.isSettled).toBe(true);
    expect(take.mock.calls).toEqual([[ok('first')], [ok('second')]]);
  });
});

describe('stop()', () => {
  test('lets go whoever waits, and nothing is read or taken after it', async () => {
    const { reads, take, reading } = held();
    const first = watched(reading.ask());
    const second = watched(reading.ask());

    reading.stop();
    await settle();
    expect(first.isSettled).toBe(true);
    expect(second.isSettled).toBe(true);
    const later = watched(reading.ask());
    reading.changed();
    await reads.give(0, ok('late'));

    expect(later.isSettled).toBe(true);
    expect(take).not.toHaveBeenCalled();
    expect(reads.count).toBe(1);
  });
});
