import type { MachineHello } from '@mythori/shared/types/machine-link.ts';
import { sayHello } from '../clients/hello.ts';
import { readEvents } from '../clients/stream.ts';
import type { DataAddress, DataFollower, FollowSetup, LinkState } from '../types/data-link.ts';
import { failureText } from './failure-text.ts';

/** The rest after the first break; each later break doubles it. */
export const FIRST_RETRY_MS = 500;
/** The longest rest before another try. */
export const LONGEST_RETRY_MS = 10_000;
/** How long a link holds before the rests start over. */
export const STEADY_MS = 10_000;

const QUIET_END = 'data ended the event stream';

// What the follower keeps across its connections.
interface Following {
  address: DataAddress;
  hello: MachineHello;
  onState: (state: LinkState) => void;
  signal: AbortSignal;
  // Set by a stop and by a refusal. Whether an end is a break is read from here, never from the
  // error: a client's own time limit aborts its request just as a stop does.
  hasEnded: boolean;
}

interface Connection {
  /** When its first event was read, by performance.now(); null before that. */
  linkedAt: number | null;
}

/**
 * Keeps the machine linked to data until stop(): says hello, reads data's events, and after a
 * break tries again with a rest that doubles up to the longest. The rests start over once a link
 * has held for STEADY_MS: one that breaks right after its first event does not count. A machine
 * data does not take is told so once, and is not tried again. No state is told before the first
 * outcome, inside this call, or after stop().
 */
export function followData(setup: FollowSetup): DataFollower {
  const controller = new AbortController();
  const following: Following = {
    // Copied: the caller's objects may change while the follower goes on using them.
    address: { ...setup.address },
    hello: { ...setup.hello },
    onState: setup.onState,
    signal: controller.signal,
    hasEnded: false,
  };
  // Never rejects: a failed connection gives its reason, onState's throws are caught, and the rest
  // only resolves.
  void follow(following);
  return {
    stop: () => {
      following.hasEnded = true;
      controller.abort();
    },
  };
}

async function follow(following: Following): Promise<void> {
  let attempt = 0;
  while (!following.hasEnded) {
    const connection: Connection = { linkedAt: null };
    const reason = await endOf(following, connection);
    if (hasEnded(following)) {
      return;
    }
    if (wasSteady(connection)) {
      attempt = 0;
    }
    attempt += 1;
    tell(following, { status: 'waiting', reason, attempt });
    if (hasEnded(following)) {
      return;
    }
    await rest(retryDelay(attempt), following.signal);
  }
}

// A call, not an inline test: TypeScript would keep the first test's answer across the awaits and
// the calls that follow, while the end can come during any of them.
function hasEnded(following: Following): boolean {
  return following.hasEnded;
}

// Runs one connection to its end and gives the reason of that end. Never rejects.
async function endOf(following: Following, connection: Connection): Promise<string> {
  try {
    await connect(following, connection);
    return QUIET_END;
  } catch (error) {
    return failureText(error, following.address.token);
  }
}

async function connect(following: Following, connection: Connection): Promise<void> {
  const { address, hello, signal } = following;
  const answer = await sayHello(address, hello, signal);
  if (hasEnded(following)) {
    return;
  }
  if (!answer.compatible) {
    following.hasEnded = true;
    tell(following, { status: 'refused', reason: answer.reason });
    return;
  }
  // The events carry only pings so far: the first shows that the stream is open, and the client
  // itself watches for the later ones.
  for await (const _event of readEvents(address, signal)) {
    if (hasEnded(following)) {
      return;
    }
    if (connection.linkedAt === null) {
      connection.linkedAt = performance.now();
      tell(following, { status: 'linked' });
      if (hasEnded(following)) {
        return;
      }
    }
  }
}

// The state is only the caller's view of the link: a caller that fails to take one, by a throw or
// by a promise that rejects, loses that one, and the link goes on.
function tell(following: Following, state: LinkState): void {
  try {
    Promise.resolve(following.onState(state)).catch(() => {});
  } catch {}
}

function wasSteady(connection: Connection): boolean {
  return connection.linkedAt !== null && performance.now() - connection.linkedAt >= STEADY_MS;
}

function retryDelay(attempt: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** (attempt - 1), LONGEST_RETRY_MS);
}

/** Resolves after the delay, or at the stop, which clears the timer. Exported for its test. */
export function rest(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onStop = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onStop);
      resolve();
    }, ms);
    signal.addEventListener('abort', onStop, { once: true });
  });
}
