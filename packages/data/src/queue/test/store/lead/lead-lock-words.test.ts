import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LeadLock, ReturnedJob, Returning } from '../../../types/lead.ts';
import {
  heldOn,
  heldReturning,
  lockGiven,
  StandInConnection,
  unlocked,
} from './stand-in-connection.ts';

const SESSION_ENDED = "the lead's session ended before the jobs left running were returned";
// The error the server sends as it ends the session, and the one the driver raises when the link
// breaks under it.
const SERVER_WORD = 'the server ended the session';
const LINK_BROKE = 'Connection terminated unexpectedly';
// The failure of a return that the end of its session cut: its rollback found the link broken.
const ROLLBACK_FAILED = new Error('the rollback found no connection');

/** The server sends an error on the stand-in's link. */
function serverSays(connection: StandInConnection, words: string): void {
  connection.connection.emit('errorMessage', new Error(words));
}

/** The server says it is ready for the next query. */
function serverReady(connection: StandInConnection): void {
  connection.connection.emit('readyForQuery', {});
}

/** The driver raises an error on the connection: its link broke. */
function linkBreaks(connection: StandInConnection): void {
  connection.emit('error', new Error(LINK_BROKE));
}

/** How many listeners the connection and its link have for the events the lead listens to. */
function listenersOf(connection: StandInConnection): number[] {
  return [
    connection.listenerCount('error'),
    connection.listenerCount('end'),
    connection.connection.listenerCount('errorMessage'),
    connection.connection.listenerCount('readyForQuery'),
  ];
}

/** A lead on a new stand-in whose losses are kept, with the returning given. */
async function heldWithLosses(returning?: Returning) {
  const losses: string[] = [];
  const connection = new StandInConnection([lockGiven]);
  const lead = await heldOn(connection, (reason) => losses.push(reason), returning);
  return { losses, connection, lead };
}

/** What a rejected return was, and how the lead stood when the rejection was heard. */
function heardAtRejection(
  lead: LeadLock,
  losses: readonly string[],
  returning: Promise<ReturnedJob[]>,
): Promise<{ error: unknown; isHeld: boolean; losses: string[] }> {
  return returning.then(
    () => {
      throw new Error('the return answered');
    },
    (error: unknown) => ({ error, isHeld: lead.isHeld(), losses: [...losses] }),
  );
}

describe("the words the end of the lead's session is told in", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    ['with no error of the link', false],
    ['after the link broke', true],
  ])(
    "a session the server ends while the return is out is told in the server's words, %s",
    async (_, isBroken) => {
      const held = heldReturning();
      const { losses, connection, lead } = await heldWithLosses(held.returning);
      const refused = expect(lead.returnAbandoned()).rejects.toThrow(
        `${SESSION_ENDED}: ${SERVER_WORD}`,
      );
      serverSays(connection, SERVER_WORD);
      if (isBroken) {
        linkBreaks(connection);
      }
      connection.emit('end');
      await refused;
      expect(losses).toEqual([SERVER_WORD]);
    },
  );

  test("a return that fails after the link broke ends the lead at its failure, in the server's words", async () => {
    const held = heldReturning();
    const { losses, connection, lead } = await heldWithLosses(held.returning);
    const heard = heardAtRejection(lead, losses, lead.returnAbandoned());
    serverSays(connection, SERVER_WORD);
    linkBreaks(connection);
    held.fail(ROLLBACK_FAILED);
    const { error, isHeld, losses: lossesThen } = await heard;
    expect(error).toMatchObject({
      message: `${SESSION_ENDED}: ${SERVER_WORD}`,
      cause: ROLLBACK_FAILED,
    });
    expect(isHeld).toBe(false);
    expect(lossesThen).toEqual([SERVER_WORD]);
    connection.emit('end');
    expect(losses).toEqual([SERVER_WORD]);
    expect(connection.releases).toEqual([true]);
  });

  test('a return that fails after a word of the server the server then follows with its readiness fails with its own error and keeps the lead', async () => {
    const held = heldReturning();
    const { losses, connection, lead } = await heldWithLosses(held.returning);
    const returning = lead.returnAbandoned();
    serverSays(connection, SERVER_WORD);
    held.fail(ROLLBACK_FAILED);
    await expect(returning).rejects.toBe(ROLLBACK_FAILED);
    serverReady(connection);
    expect(lead.isHeld()).toBe(true);
    expect(losses).toEqual([]);
    expect(connection.releases).toEqual([]);
  });

  test("a return that failed before the link broke keeps its error, and the end after it is told in the server's words", async () => {
    const held = heldReturning();
    const { losses, connection, lead } = await heldWithLosses(held.returning);
    const returning = lead.returnAbandoned();
    serverSays(connection, SERVER_WORD);
    held.fail(ROLLBACK_FAILED);
    await expect(returning).rejects.toBe(ROLLBACK_FAILED);
    expect(losses).toEqual([]);
    linkBreaks(connection);
    connection.emit('end');
    expect(losses).toEqual([SERVER_WORD]);
  });

  test("a returning that throws at its call after the link broke ends the lead, in the server's words", async () => {
    const throwing: Returning = () => {
      throw ROLLBACK_FAILED;
    };
    const { losses, connection, lead } = await heldWithLosses(throwing);
    serverSays(connection, SERVER_WORD);
    linkBreaks(connection);
    await expect(lead.returnAbandoned()).rejects.toThrow(`${SESSION_ENDED}: ${SERVER_WORD}`);
    expect(losses).toEqual([SERVER_WORD]);
    expect(lead.isHeld()).toBe(false);
    expect(connection.releases).toEqual([true]);
  });

  test("a return that fails after the link broke, with no word of the server, ends the lead in the link's words", async () => {
    const held = heldReturning();
    const { losses, connection, lead } = await heldWithLosses(held.returning);
    const returning = lead.returnAbandoned();
    linkBreaks(connection);
    held.fail(ROLLBACK_FAILED);
    await expect(returning).rejects.toThrow(`${SESSION_ENDED}: ${LINK_BROKE}`);
    expect(losses).toEqual([LINK_BROKE]);
    expect(lead.isHeld()).toBe(false);
  });

  test("a word of the server it followed with its readiness is not the end's reason: the link's error is", async () => {
    const { losses, connection } = await heldWithLosses();
    serverSays(connection, SERVER_WORD);
    serverReady(connection);
    linkBreaks(connection);
    connection.emit('end');
    expect(losses).toEqual([LINK_BROKE]);
  });

  test('after a release the server is no longer heard, and the lead leaves no listener behind', async () => {
    const losses: string[] = [];
    const connection = new StandInConnection([lockGiven, unlocked]);
    const before = listenersOf(connection);
    const lead = await heldOn(connection, (reason) => losses.push(reason));
    await lead.release();
    expect(listenersOf(connection)).toEqual(before);
    serverSays(connection, SERVER_WORD);
    connection.emit('end');
    expect(losses).toEqual([]);
  });

  test('a word of the server with a blank message gives a loss whose reason is not blank', async () => {
    const { losses, connection } = await heldWithLosses();
    serverSays(connection, '');
    connection.emit('end');
    expect(losses).toHaveLength(1);
    expect(losses[0]?.trim()).not.toBe('');
  });
});
