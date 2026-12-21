import { MACHINE_CONTRACT } from '@mythori/shared/contract/machine-link.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readEvents } from '../../clients/stream.ts';
import { FIRST_RETRY_MS, followData } from '../../tools/follow.ts';
import type { LinkState } from '../../types/data-link.ts';
import { stubFetch } from '../fake-data.ts';

// The real client throws at every end but a stop, and reads no more once it is stopped. This one
// does neither: the follower keeps its rules by itself.
vi.mock('../../clients/stream.ts', () => ({ readEvents: vi.fn() }));

const LINKED: LinkState = { status: 'linked' };
const PING = { type: 'ping', at: 1 } as const;

function startFollowing(onState: (state: LinkState) => void = () => {}) {
  const states: LinkState[] = [];
  const follower = followData({
    address: { baseUrl: 'http://127.0.0.1:4100', token: 'token-a' },
    hello: { programVersion: '0.4.0', system: 'windows-x64', contract: MACHINE_CONTRACT },
    onState: (state) => {
      states.push(state);
      onState(state);
    },
  });
  return { follower, states };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('followData over a stream client that throws at no end', () => {
  test('events that end without a throw are a break, tried again only after the rest', async () => {
    const calls = stubFetch(() => Response.json({ compatible: true }));
    vi.mocked(readEvents).mockImplementation(async function* () {
      yield PING;
    });
    const { follower, states } = startFollowing();
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS - 1);
    expect(states).toEqual([
      LINKED,
      { status: 'waiting', reason: 'data ended the event stream', attempt: 1 },
    ]);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    follower.stop();
  });

  test('an event that comes with the stop is not told', async () => {
    stubFetch(() => Response.json({ compatible: true }));
    vi.mocked(readEvents).mockImplementation(async function* () {
      follower.stop();
      yield PING;
    });
    const { follower, states } = startFollowing();
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
    expect(vi.mocked(readEvents)).toHaveBeenCalled();
    expect(states).toEqual([]);
  });

  test('a stop inside onState for linked asks for no more events', async () => {
    stubFetch(() => Response.json({ compatible: true }));
    let isAskedAgain = false;
    vi.mocked(readEvents).mockImplementation(async function* () {
      yield PING;
      isAskedAgain = true;
    });
    const { follower, states } = startFollowing(() => {
      follower.stop();
    });
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
    expect(states).toEqual([LINKED]);
    expect(isAskedAgain).toBe(false);
  });
});
