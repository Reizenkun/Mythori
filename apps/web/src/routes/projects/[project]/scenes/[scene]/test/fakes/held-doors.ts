import type {
  LineEdit,
  LineEditAnswer,
  LinesAnswer,
} from '@mythori/shared/types/project/projects-api.ts';
import { vi } from 'vitest';
import type { ApiAnswer } from '../../../../../../../lib/types/api.ts';
import type { EventsHandlers } from '../../../../../../../lib/types/events.ts';
import type { LinesWindow, SceneDoors } from '../../types/scene.ts';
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
  const lines = { ...heldCalls<LinesWindow, LinesAnswer>(), signals: [] as AbortSignal[] };
  const saves = heldCalls<{ lineId: string; edit: LineEdit }, LineEditAnswer>();
  const followed: EventsHandlers[] = [];
  const stop = vi.fn();
  const doors: SceneDoors = {
    lines: (window, signal) => {
      lines.signals.push(signal);
      return lines.ask(window);
    },
    save: (lineId, edit) => saves.ask({ lineId, edit }),
    follow: (handlers) => {
      followed.push(handlers);
      return {
        // Like the real follower, it tells the page of its own stop.
        stop: () => {
          stop();
          handlers.onState({ status: 'stopped' });
        },
        snapshotAt: vi.fn(),
      };
    },
  };
  return {
    doors,
    lines,
    saves,
    stop,
    followed,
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
