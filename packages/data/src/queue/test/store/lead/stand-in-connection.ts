import { EventEmitter } from 'node:events';
import type { PoolClient, QueryConfig } from 'pg';
import { leadOn } from '../../../store/lead/lead-lock.ts';
import type { LeadLock, ReturnedJob, Returning } from '../../../types/lead.ts';

/** What a query of the stand-in connection gets back: an answer, a failure, or a wait. */
type Answer = () => Promise<unknown>;

/** A query as the lead sends it, with the time its answer may take. */
type SentQuery = QueryConfig & { query_timeout?: number };

/** What a call of a held return got: the connection, and the ids left out. */
interface ReturnCall {
  client: PoolClient;
  exceptIds: readonly number[];
}

export const lockGiven: Answer = async () => ({ rows: [{ held: true }] });
export const lockNotGiven: Answer = async () => ({ rows: [{ held: false }] });
export const unlocked: Answer = async () => ({ rows: [{ unlocked: true }] });

export function failed(error: Error): Answer {
  return async () => {
    throw error;
  };
}

/** The answer to a query, held until the test opens the gate. */
export function heldAnswer(): { answer: Answer; open: () => void; fail: (error: Error) => void } {
  const gate = Promise.withResolvers<unknown>();
  return {
    answer: () => gate.promise,
    open: () => gate.resolve({ rows: [] }),
    fail: (error) => gate.reject(error),
  };
}

/**
 * A connection out of the pool, played by the test: each query takes the next answer in turn,
 * each release is recorded, and the session's errors and end are events the test emits.
 */
export class StandInConnection extends EventEmitter {
  /** The driver's link under the connection: what the server sends are events the test emits. */
  readonly connection = new EventEmitter();
  /** The queries the lead sent, in order. */
  readonly sent: SentQuery[] = [];
  /** One entry for each release: whether it destroyed the connection. */
  readonly releases: boolean[] = [];
  readonly #answers: Answer[];

  constructor(answers: Answer[]) {
    super();
    this.#answers = answers;
  }

  query(query: SentQuery): Promise<unknown> {
    this.sent.push(query);
    const answer = this.#answers.shift();
    if (answer === undefined) {
      return Promise.reject(new Error(`the test gave no answer to ${query.text}`));
    }
    return answer();
  }

  release(destroy?: boolean): void {
    this.releases.push(destroy === true);
  }
}

export function noLoss(): void {}

export const returnsNone: Returning = async () => [];

export function leadOnStandIn(
  connection: StandInConnection,
  onLost: (reason: string) => void = noLoss,
  returning: Returning = returnsNone,
): Promise<LeadLock | null> {
  // The lead uses a connection's query, release and events alone, and the stand-in has them.
  return leadOn(connection as unknown as PoolClient, onLost, returning);
}

/** A lead the test counts on having on the stand-in: no lead taken is an error. */
export async function heldOn(
  connection: StandInConnection,
  onLost: (reason: string) => void = noLoss,
  returning: Returning = returnsNone,
): Promise<LeadLock> {
  const lead = await leadOnStandIn(connection, onLost, returning);
  if (lead === null) {
    throw new Error('the lead was not taken');
  }
  return lead;
}

/** A return held until the test answers or fails it; each call is kept. */
export function heldReturning(): {
  returning: Returning;
  calls: ReturnCall[];
  answer: (returned: ReturnedJob[]) => void;
  fail: (error: Error) => void;
} {
  const held = Promise.withResolvers<ReturnedJob[]>();
  const calls: ReturnCall[] = [];
  return {
    returning: (client, exceptIds) => {
      calls.push({ client, exceptIds });
      return held.promise;
    },
    calls,
    answer: (returned) => held.resolve(returned),
    fail: (error) => held.reject(error),
  };
}
