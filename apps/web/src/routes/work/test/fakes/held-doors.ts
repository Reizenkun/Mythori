import type { RunAction, RunSnapshot, RunStateAnswer } from '@mythori/shared/types/runs.ts';
import { vi } from 'vitest';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { EventsHandlers } from '../../../../lib/types/events.ts';
import type { WorkDoors } from '../../types/work.ts';
import { pass } from './clock.ts';

// The calls of one door with what each was given: a call stays out until the test answers it.
function heldCalls<Given, T>() {
  const calls: (PromiseWithResolvers<ApiAnswer<T>> & { given: Given })[] = [];
  return {
    calls,
    ask: (given: Given): Promise<ApiAnswer<T>> => {
      const call = { ...Promise.withResolvers<ApiAnswer<T>>(), given };
      calls.push(call);
      return call.promise;
    },
    /** Answers one call, the first being 0, and waits until the answer is taken. */
    give: async (index: number, answer: ApiAnswer<T>): Promise<void> => {
      const call = calls[index];
      if (call === undefined) {
        throw new Error(`the door was used ${calls.length} times, and call ${index} is not there`);
      }
      call.resolve(answer);
      await pass(0);
    },
  };
}

/** Stand-in doors: the test answers each call, and tells the page what the stream brings. */
export function heldDoors() {
  const readings = heldCalls<AbortSignal, RunSnapshot>();
  const commands = heldCalls<RunAction, RunStateAnswer>();
  const followed: EventsHandlers[] = [];
  const stop = vi.fn();
  const snapshotAt = vi.fn();
  const doors: WorkDoors = {
    snapshot: readings.ask,
    act: commands.ask,
    follow: (handlers) => {
      followed.push(handlers);
      return {
        // Like the real follower, it tells the page of its own stop.
        stop: () => {
          stop();
          handlers.onState({ status: 'stopped' });
        },
        snapshotAt,
      };
    },
  };
  return {
    doors,
    readings: readings.calls,
    /** Answers one reading. */
    give: readings.give,
    commands: commands.calls,
    /** Answers one command. */
    answer: commands.give,
    followed,
    stop,
    snapshotAt,
    /** What the page does with the stream it follows. */
    stream: (): EventsHandlers => {
      const [handlers] = followed;
      if (handlers === undefined) {
        throw new Error('The stream is not followed yet.');
      }
      return handlers;
    },
  };
}
