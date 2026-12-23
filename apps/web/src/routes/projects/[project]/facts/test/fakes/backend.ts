import { addressEdit, characterEdit, termEdit } from '@mythori/shared/contract/facts-api.ts';
import { formGender } from '@mythori/shared/schemas/project/facts.ts';
import type { TermForms } from '@mythori/shared/types/project/facts.ts';
import type {
  ChangeView,
  FactEditAnswer,
  FactsAnswer,
  TermEdit,
  TermView,
} from '@mythori/shared/types/project/facts-api.ts';
import { stubFetch } from '../../../../../../lib/test/fakes/fake-fetch.ts';
import { changesOf, PROJECT_ID } from './facts.ts';

const FACTS_URL = `http://127.0.0.1:4100/api/projects/${PROJECT_ID}/facts`;
const CHANGES_URL = `${FACTS_URL}/changes`;

type FetchCall = Parameters<Parameters<typeof stubFetch>[0]>[0];
type Route = (call: FetchCall) => Response | Promise<Response>;

export function refusal(httpStatus: number, code: string, more: object = {}): Response {
  return Response.json({ error: { code, ...more } }, { status: httpStatus });
}

// Every kind of facts: its list in the answer, the part of its path, and its edits.
const KINDS = [
  { list: 'characters', edit: characterEdit },
  { list: 'terms', edit: termEdit },
  { list: 'addresses', edit: addressEdit },
] as const;

// A fact by the fields a human changes: each form of a term is one.
function fieldsOf(fact: object): Record<string, unknown> {
  const { forms, ...fields }: { forms?: TermForms } = fact;
  const ofGenders = formGender.options.map((gender) => [`forms.${gender}`, forms?.[gender]]);
  const given = Object.fromEntries(ofGenders.filter(([, form]) => form !== undefined));
  return { ...fields, ...given };
}

// The fact of these fields: a form that was taken away is not told.
function renewedFact(fields: Record<string, unknown>): Record<string, unknown> {
  const entries = Object.entries(fields);
  const forms = entries
    .filter(([field, form]) => field.startsWith('forms.') && form !== null)
    .map(([field, form]) => [field.slice('forms.'.length), form]);
  const others = entries.filter(([field]) => !field.startsWith('forms.'));
  const isTerm = 'termKind' in fields;
  return { ...Object.fromEntries(others), ...(isTerm && { forms: Object.fromEntries(forms) }) };
}

// The edit's bearers as the facts tell them; undefined when it names somebody who has no card.
function bearersOf(
  bearers: NonNullable<TermEdit['set']['bearers']>,
  { characters }: FactsAnswer,
): TermView['bearers'] | undefined {
  const views = bearers.flatMap(({ characterId, firstSceneId = null, lastSceneId = null }) => {
    const card = characters.find(({ id }) => id === characterId);
    return card === undefined
      ? []
      : [{ characterId, sourceName: card.sourceName, firstSceneId, lastSceneId }];
  });
  return views.length === bearers.length ? views : undefined;
}

// Writes a human's edit into the facts as the backend does: the fields of the edit alone become
// his, and nothing is changed when each holds its value and is a human's already.
function written(held: { answer: FactsAnswer; lines: number }, call: FetchCall): Response {
  const { answer, lines } = held;
  for (const { list, edit } of KINDS) {
    const fact = answer[list].find(({ id }) => call.url === `${FACTS_URL}/${list}/${id}`);
    if (fact === undefined) {
      continue;
    }
    const { set } = edit.parse(JSON.parse(call.body ?? ''));
    const bearers = 'bearers' in set && set.bearers ? bearersOf(set.bearers, answer) : [];
    if (bearers === undefined) {
      const issues = [{ path: 'set', message: 'The program does not keep this value.' }];
      return refusal(422, 'request.invalid', { on: 'body', issues });
    }
    const stored = fieldsOf(fact);
    const marks: readonly string[] = fact.humanFields;
    const given = 'bearers' in set ? { ...set, bearers } : set;
    const changed = Object.entries(fieldsOf(given)).filter(
      ([field, value]) =>
        JSON.stringify(value) !== JSON.stringify(stored[field]) || !marks.includes(field),
    );
    if (changed.length === 0) {
      const unchanged: FactEditAnswer = { version: null, lines: 0 };
      return Response.json(unchanged);
    }
    const humanFields = [...new Set([...marks, ...changed.map(([field]) => field)])];
    const renewed = renewedFact({ ...stored, ...Object.fromEntries(changed), humanFields });
    const facts = answer[list].map((other) => (other === fact ? renewed : other));
    held.answer = { ...answer, version: answer.version + 1, [list]: facts };
    const saved: FactEditAnswer = { version: held.answer.version, lines };
    return Response.json(saved);
  }
  return refusal(404, 'fact.not_found');
}

/**
 * The backend behind the page, with the facts of one project and their changes, none at first. An
 * edit touches as many lines as `held` says. It answers at once from `held`, which a test may
 * change, and a test may put another answer in place of a route's own.
 */
export function backend(answer: FactsAnswer) {
  const held: { answer: FactsAnswer; changes: ChangeView[]; lines: number } = {
    answer,
    changes: [],
    lines: 0,
  };
  const ownRead: Route = () => Response.json(held.answer);
  const ownChanges: Route = () => Response.json(changesOf(held.changes));
  const ownSave: Route = (call) => written(held, call);
  const routes = { read: ownRead, changes: ownChanges, save: ownSave };
  const calls = stubFetch((call) => {
    if (call.method === 'GET' && call.url === FACTS_URL) {
      return routes.read(call);
    }
    if (call.method === 'GET' && call.url === CHANGES_URL) {
      return routes.changes(call);
    }
    if (call.method === 'PUT' && call.url.startsWith(`${FACTS_URL}/`)) {
      return routes.save(call);
    }
    throw new Error(`This backend has no route ${call.method} ${call.url}`);
  });
  const readingsOf = (asked: string): number =>
    calls.filter(({ method, url }) => method === 'GET' && url === asked).length;
  return {
    held,
    routes,
    ownRead,
    ownChanges,
    ownSave,
    /** The readings of the facts so far. */
    readings: (): number => readingsOf(FACTS_URL),
    /** The readings of their changes so far. */
    changesReadings: (): number => readingsOf(CHANGES_URL),
    /** The edits sent so far: the path after that of the facts, and what was sent. */
    edits: () =>
      calls
        .filter(({ method }) => method === 'PUT')
        .map(({ url, body }) => ({
          path: url.slice(FACTS_URL.length),
          body: JSON.parse(body ?? '') as unknown,
        })),
  };
}
