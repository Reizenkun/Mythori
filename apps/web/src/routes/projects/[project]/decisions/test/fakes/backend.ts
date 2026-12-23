import { characterEdit } from '@mythori/shared/contract/facts-api.ts';
import { decisionQuestion } from '@mythori/shared/schemas/project/decisions.ts';
import type {
  CheckAnswer,
  DecisionRow,
  DecisionsAnswer,
  RowsAnswer,
} from '@mythori/shared/types/project/decisions-api.ts';
import type { FactEditAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { stubFetch } from '../../../../../../lib/test/fakes/fake-fetch.ts';
import { PROJECT_ID } from './decisions.ts';

const PROJECT_URL = `http://127.0.0.1:4100/api/projects/${PROJECT_ID}`;
const DECISIONS_URL = `${PROJECT_URL}/decisions`;
const CHECK_URL = `${PROJECT_URL}/facts/check`;
const CHARACTERS_URL = `${PROJECT_URL}/facts/characters/`;

type FetchCall = Parameters<Parameters<typeof stubFetch>[0]>[0];
type Route = (call: FetchCall) => Response | Promise<Response>;

/** What the backend holds of the project. */
interface Held {
  factsVersion: number;
  checkedVersion: number | null;
  checkedAt: string | null;
  targetLanguages: string[];
  /** The open decisions, those of a question in their order. */
  rows: DecisionRow[];
  /** Those the next check opens. */
  raised: DecisionRow[];
}

export function refusal(httpStatus: number, code: string, more: object = {}): Response {
  return Response.json({ error: { code, ...more } }, { status: httpStatus });
}

// The lines of a group are those of its decisions here: no two of them share one.
function groupsOf(rows: readonly DecisionRow[]): DecisionsAnswer['groups'] {
  const byGroup = Map.groupBy(rows, ({ question, language }) => `${question} ${language}`);
  const groups = [...byGroup.values()].flatMap((ofGroup) => {
    const [first] = ofGroup;
    const lines = ofGroup.reduce((sum, row) => sum + row.lines, 0);
    return first === undefined
      ? []
      : [{ question: first.question, language: first.language, open: ofGroup.length, lines }];
  });
  const placeOf = ({ question }: { question: DecisionRow['question'] }): number =>
    decisionQuestion.options.indexOf(question);
  return groups.sort((one, other) => placeOf(one) - placeOf(other));
}

function answered(held: Held): Response {
  const { factsVersion, checkedVersion, checkedAt, targetLanguages, rows } = held;
  const project = { id: PROJECT_ID, name: 'First game', sourceLanguage: 'ja', targetLanguages };
  const answer: DecisionsAnswer = {
    project,
    factsVersion,
    checkedVersion,
    checkedAt,
    groups: groupsOf(rows),
  };
  return Response.json(answer);
}

// A window of one question's decisions; in the asked language when the question is of one.
function windowOf({ rows }: Held, call: FetchCall): Response {
  const asked = new URL(call.url).searchParams;
  const ofQuestion = rows.filter(
    ({ question, language }) =>
      question === asked.get('question') &&
      (language === null || language === asked.get('language')),
  );
  const [from, to] = [Number(asked.get('from')), Number(asked.get('to'))];
  const answer: RowsAnswer = { rows: ofQuestion.slice(from, to), total: ofQuestion.length };
  return Response.json(answer);
}

function checked(held: Held): Response {
  const opened = held.raised.length;
  held.rows = [...held.rows, ...held.raised];
  held.raised = [];
  held.checkedVersion = held.factsVersion;
  held.checkedAt = '2026-12-23T12:00:00.000Z';
  const answer: CheckAnswer = { opened, settled: 0, open: held.rows.length };
  return Response.json(answer);
}

// Writes an answer into the card, which closes the decisions that asked for what it sets.
function written(held: Held, call: FetchCall): Response {
  const id = call.url.slice(CHARACTERS_URL.length);
  const { language, set } = characterEdit.parse(JSON.parse(call.body ?? ''));
  const isAnswered = (row: DecisionRow): boolean => {
    const isOfGender = row.question === 'character_gender' && ('gender' in set || 'isRole' in set);
    const isOfName =
      row.question === 'character_name' && row.language === language && 'name' in set;
    return row.character?.id === id && (isOfGender || isOfName);
  };
  held.rows = held.rows.filter((row) => !isAnswered(row));
  held.factsVersion += 1;
  const answer: FactEditAnswer = { version: held.factsVersion, lines: 3 };
  return Response.json(answer);
}

/**
 * The backend behind the page, with the decisions of one project. The facts were checked as they
 * are unless the test says otherwise. It answers at once from `held`, which a test may change, and
 * a test may put another answer in place of a route's own.
 */
export function backend(given: Partial<Held> = {}) {
  const held: Held = {
    factsVersion: 5,
    checkedVersion: 5,
    checkedAt: '2026-12-22T12:00:00.000Z',
    targetLanguages: ['pt-BR'],
    rows: [],
    raised: [],
    ...given,
  };
  const ownRead: Route = () => answered(held);
  const ownRows: Route = (call) => windowOf(held, call);
  const ownCheck: Route = () => checked(held);
  const ownSave: Route = (call) => written(held, call);
  const routes = { read: ownRead, rows: ownRows, check: ownCheck, save: ownSave };
  const calls = stubFetch((call) => {
    const { method, url } = call;
    if (method === 'GET' && url === DECISIONS_URL) {
      return routes.read(call);
    }
    if (method === 'GET' && url.startsWith(`${DECISIONS_URL}/rows?`)) {
      return routes.rows(call);
    }
    if (method === 'POST' && url === CHECK_URL) {
      return routes.check(call);
    }
    if (method === 'PUT' && url.startsWith(CHARACTERS_URL)) {
      return routes.save(call);
    }
    throw new Error(`This backend has no route ${method} ${url}`);
  });
  return {
    held,
    routes,
    ownRead,
    ownRows,
    ownCheck,
    ownSave,
    calls,
    /** What was asked for so far: the method, and the path after that of the project. */
    asked: (): string[] =>
      calls.map(({ method, url }) => `${method} ${url.slice(PROJECT_URL.length)}`),
    /** The answers sent so far: whose card each is about, and what was sent. */
    answers: () =>
      calls
        .filter(({ method }) => method === 'PUT')
        .map(({ url, body }) => ({
          id: url.slice(CHARACTERS_URL.length),
          body: JSON.parse(body ?? '') as unknown,
        })),
  };
}

/** A route that answers as `own` does once the test opens its gate. */
export function heldBack(own: Route): { route: Route; release: () => void } {
  const gate = Promise.withResolvers<void>();
  const route: Route = async (call) => {
    await gate.promise;
    return own(call);
  };
  return { route, release: () => gate.resolve() };
}
