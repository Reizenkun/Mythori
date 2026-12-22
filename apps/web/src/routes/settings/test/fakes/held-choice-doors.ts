import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { ChoiceDoors, FieldChoice, ModelOption } from '../../types/choices.ts';
import { settle } from './on-screen.ts';

// One door that keeps what each call asked for. A call waits until the test gives its answer, in
// any order.
function heldDoor<Asked, T>() {
  const asked: Asked[] = [];
  const answers: PromiseWithResolvers<ApiAnswer<T>>[] = [];
  return {
    asked,
    ask: (what: Asked): Promise<ApiAnswer<T>> => {
      const answer = Promise.withResolvers<ApiAnswer<T>>();
      asked.push(what);
      answers.push(answer);
      return answer.promise;
    },
    /** Answers one call, the first being 0, and waits until the answer is taken. */
    give: async (index: number, answer: ApiAnswer<T>): Promise<void> => {
      const call = answers[index];
      if (call === undefined) {
        throw new Error(`the door was used ${asked.length} times, and call ${index} is not there`);
      }
      call.resolve(answer);
      await settle();
    },
  };
}

/** Stand-in doors of the choices whose answers the test lets go one by one. */
export function heldChoiceDoors() {
  const lists = heldDoor<null, FieldChoice[]>();
  const sets = heldDoor<FieldChoice, FieldChoice>();
  const models = heldDoor<string, ModelOption[]>();
  const doors: ChoiceDoors = {
    list: () => lists.ask(null),
    set: sets.ask,
    models: models.ask,
  };
  return { doors, lists, sets, models };
}
