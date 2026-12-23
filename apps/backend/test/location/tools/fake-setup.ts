import { resolve } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { LocalDatabase } from '@mythori/data/database/index.ts';
import { EventHub } from '@mythori/data/events/index.ts';
import { createRunControl } from '@mythori/data/runs/index.ts';
import type { RecordRead } from '@mythori/machine/src/data-folder/index.ts';
import type { EarlierChoice, LocationAnswer } from '@mythori/shared/types/location.ts';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { LocalDataSetup } from '../../../src/location/types/location.ts';

// Taken when the module loads, before any test fakes the timers: the wait for the holder to
// reach a fake runs on the real clock.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

// Full paths of the system the test runs on, so the rows hold on Windows and on Linux.
export const SERVICE_FOLDER = resolve('service');
export const PROGRAM_FOLDER = resolve('program');
export const SUGGESTED = resolve('program', 'data');
export const FOLDER = resolve('chosen');
export const OTHER_FOLDER = resolve('other');
// The text sent for FOLDER: the check gives back the folder in its own form.
export const TYPED = `${FOLDER}/`;
export const PLACES = { programFolder: PROGRAM_FOLDER, serviceFolder: SERVICE_FOLDER };
export const NAMED: RecordRead = { kind: 'named', folder: FOLDER };
export const NOT_ASKED = { kind: 'not_asked' };

// The holder's way to a fake is promise reactions only; under the load of a full run it can still
// take seconds, so it has a limit of its own, named in the failure.
export const STEP_REACHED_LIMIT_MS = 10_000;
// Above the one named wait of a test, so that wait ends with its reason before the test's own
// timeout can.
export const REACHING_TEST_TIMEOUT_MS = 2 * STEP_REACHED_LIMIT_MS;

type Folders = LocalDataSetup['folders'];

/** A fake that answers only when the test says so; `called` tells that the holder reached it. */
interface Held<T> {
  fake: () => Promise<T>;
  called: Promise<void>;
  answer: PromiseWithResolvers<T>;
}

// The holder hands the hub and the runs' control on and never works with them.
function untouched(): never {
  throw new Error('the holder of the local data touches no event');
}

function fakeDatabase() {
  const db = {} as LocalDatabase['db'];
  const hub = new EventHub({ insert: untouched, page: untouched, bounds: untouched });
  return {
    db,
    account: { userId: 'user', workspaceId: 'workspace' },
    stopLoop: vi.fn<() => Promise<void>>(async () => undefined),
    close: vi.fn<() => Promise<void>>(async () => undefined),
    hub,
    control: createRunControl({ db, hub }),
  };
}

/**
 * The holder's setup, every part of it a fake the test holds: the record, the folder functions,
 * `open`, the database it gives and the journal. The fake `open` notes the record at its call.
 */
export function fakeSetup() {
  const state = { record: { kind: 'none' } as RecordRead };
  const lines: string[] = [];
  const recordsAtOpen: RecordRead[] = [];
  const database = fakeDatabase();
  const journal = vi.fn((text: string) => {
    lines.push(text);
  });
  const readRecord = vi.fn<Folders['readRecord']>(async () => state.record);
  const lookAtFolder = vi.fn<Folders['lookAtFolder']>(async () => ({ kind: 'folder' }));
  const checkDataFolder = vi.fn<Folders['checkDataFolder']>(async () => ({
    ok: true,
    folder: FOLDER,
  }));
  const recordChoice = vi.fn<Folders['recordChoice']>(async (_serviceFolder, folder) => {
    state.record = { kind: 'named', folder };
  });
  const open = vi.fn<LocalDataSetup['open']>(async () => {
    recordsAtOpen.push(state.record);
    return database;
  });
  const folders = { readRecord, lookAtFolder, checkDataFolder, recordChoice };
  const setup: LocalDataSetup = { ...PLACES, journal, open, folders: { ...folders } };
  return { ...folders, setup, state, lines, recordsAtOpen, database, journal, open };
}

type FakeSetup = ReturnType<typeof fakeSetup>;

export function heldCall<T>(): Held<T> {
  const call = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<T>();
  const fake = (): Promise<T> => {
    call.resolve();
    return answer.promise;
  };
  return { fake, called: call.promise, answer };
}

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
export function settle(): Promise<void> {
  return nextTurn();
}

export async function reached(called: Promise<void>, what: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = realSetTimeout(() => {
      reject(new Error(`the holder never reached ${what}`));
    }, STEP_REACHED_LIMIT_MS);
  });
  try {
    await Promise.race([called, limit]);
  } finally {
    realClearTimeout(timer);
  }
}

/**
 * Gathers the unhandled rejections of each test of the file. The check it gives waits one
 * macrotask, after which a rejection nobody handled has been told.
 */
export function gatherUnhandledRejections(): () => Promise<void> {
  const unhandled: unknown[] = [];
  const gather = (reason: unknown): void => {
    unhandled.push(reason);
  };
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', gather);
  });
  afterEach(() => {
    process.off('unhandledRejection', gather);
  });
  return async () => {
    await settle();
    expect(unhandled).toEqual([]);
  };
}

export function needed(earlier: EarlierChoice | null): LocationAnswer {
  return { state: 'needed', suggested: SUGGESTED, earlier };
}

export function failed(reason: string): LocationAnswer {
  return { state: 'failed', folder: FOLDER, reason };
}

// The calls every fake got and the lines the journal took, to show that nothing more happened.
export function traces(fake: FakeSetup): number[] {
  const { readRecord, lookAtFolder, checkDataFolder, recordChoice, open } = fake;
  const fakes = [readRecord, lookAtFolder, checkDataFolder, recordChoice, open];
  return [...fakes.map((call) => call.mock.calls.length), fake.lines.length];
}
