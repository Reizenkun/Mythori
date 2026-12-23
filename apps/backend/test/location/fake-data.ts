import { resolve } from 'node:path';
import { masterKeyFromText } from '@mythori/data/keys/index.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import type { AppBacking, ChooseOutcome, LocalData } from '../../src/location/types/location.ts';
import type { OpenData } from '../../src/types/open-data.ts';

const MASTER_KEY = 'a'.repeat(64);

/** A holder of the local data that answers as the test says; it opens and closes nothing. */
interface FakeData extends LocalData {
  /** The answer location() gives from now on. */
  show(answer: LocationAnswer): void;
  /** The outcome choose() gives from now on; until the first call, `not_asked`. */
  answerChoice(outcome: ChooseOutcome): void;
  /** The folder texts choose() got, in order. */
  chosen: string[];
}

export function fakeData(answer: LocationAnswer, database: OpenData | null = null): FakeData {
  let shown = answer;
  let outcome: ChooseOutcome = { kind: 'not_asked' };
  const chosen: string[] = [];
  return {
    location: () => shown,
    database: () => database,
    choose: async (folder) => {
      chosen.push(folder);
      return outcome;
    },
    stopLoop: async () => undefined,
    close: async () => undefined,
    show: (next) => {
      shown = next;
    },
    answerChoice: (next) => {
      outcome = next;
    },
    chosen,
  };
}

/**
 * What an app stands on once its database is ready: the gate lets everything by. An app whose
 * test asks only routes that need no database is given none.
 */
export function readyBacking(database: OpenData | null = null): AppBacking {
  const data = fakeData({ state: 'ready', folder: resolve('data') }, database);
  return { data, masterKey: masterKeyFromText(MASTER_KEY) };
}
