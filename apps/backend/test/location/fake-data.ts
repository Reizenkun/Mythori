import { resolve } from 'node:path';
import { masterKeyFromText } from '@mythori/data/keys/index.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import type { AppBacking, ChooseOutcome, LocalData } from '../../src/location/types/location.ts';

const MASTER_KEY = 'a'.repeat(64);

/** A holder of the local data that answers as the test says, with no database behind it. */
interface FakeData extends LocalData {
  /** The answer location() gives from now on. */
  show(answer: LocationAnswer): void;
  /** The outcome choose() gives from now on; until the first call, `not_asked`. */
  answerChoice(outcome: ChooseOutcome): void;
  /** The folder texts choose() got, in order. */
  chosen: string[];
}

export function fakeData(answer: LocationAnswer): FakeData {
  let shown = answer;
  let outcome: ChooseOutcome = { kind: 'not_asked' };
  const chosen: string[] = [];
  return {
    location: () => shown,
    database: () => null,
    choose: async (folder) => {
      chosen.push(folder);
      return outcome;
    },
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

/** What an app built for routes that need no database stands on: the gate lets everything by. */
export function readyBacking(): AppBacking {
  const data = fakeData({ state: 'ready', folder: resolve('data') });
  return { data, masterKey: masterKeyFromText(MASTER_KEY) };
}
