import type { ModelServiceInput } from '@mythori/shared/types/model-services.ts';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { KeyUpdate, ServiceCard, ServiceDoors } from '../../types/services.ts';
import { settle } from './on-screen.ts';

/** The calls of one door: each waits until the test gives its answer, in any order. */
export function heldCalls<T>() {
  const calls: PromiseWithResolvers<ApiAnswer<T>>[] = [];
  return {
    get count(): number {
      return calls.length;
    },
    ask: (): Promise<ApiAnswer<T>> => {
      const call = Promise.withResolvers<ApiAnswer<T>>();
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
      await settle();
    },
  };
}

/** Stand-in doors whose answers the test lets go one by one. */
export function heldDoors() {
  const lists = heldCalls<ServiceCard[]>();
  const adds = heldCalls<ServiceCard>();
  const checks = heldCalls<ServiceCard>();
  const keys = heldCalls<ServiceCard>();
  const removes = heldCalls<unknown>();
  const drafts: ModelServiceInput[] = [];
  const checkedIds: string[] = [];
  const sentKeys: { id: string; update: KeyUpdate }[] = [];
  const removedIds: string[] = [];
  const doors: ServiceDoors = {
    list: lists.ask,
    add: (draft) => {
      drafts.push(draft);
      return adds.ask();
    },
    check: (id) => {
      checkedIds.push(id);
      return checks.ask();
    },
    replaceKey: (id, update) => {
      sentKeys.push({ id, update });
      return keys.ask();
    },
    remove: (id) => {
      removedIds.push(id);
      return removes.ask();
    },
  };
  return { doors, lists, adds, drafts, checks, checkedIds, keys, sentKeys, removes, removedIds };
}
