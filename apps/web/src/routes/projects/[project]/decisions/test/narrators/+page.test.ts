// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { backend, heldBack, refusal } from '../fakes/backend.ts';
import { idOf, narratorRow, PROJECT_ID } from '../fakes/decisions.ts';
import { settle, show, takeAway } from '../fakes/decisions-page.svelte.ts';
import {
  alertLines,
  fieldAbout,
  fieldsAbout,
  give,
  groups,
  press,
  rowAbout,
  save,
  statusLines,
  subjects,
  turn,
  words,
  wordsOf,
} from '../fakes/on-screen.ts';

const ONE = 'Scene 1';
const TWO = 'Scene 2';

/** The page with these decisions, their group open. */
async function opened(rows = [narratorRow(1), narratorRow(2)]) {
  const made = backend({ rows, targetLanguages: ['pt-BR', 'ko'] });
  await show();
  await turn('scene_narrator');
  return made;
}

/** What the field about the scene offers to choose. */
function offered(name: string, field: string): (string | null)[] {
  return [...(fieldAbout(name, field)?.querySelectorAll('option') ?? [])].map(words);
}

/** How many times the characters were asked for. */
function factsReadings({ asked }: ReturnType<typeof backend>): number {
  return asked().filter((call) => call === 'GET /facts').length;
}

beforeEach(() => {
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
});

test('a scene is named by its title, else by its key, leads to its page and counts its narration', async () => {
  await opened([narratorRow(1), narratorRow(2, ' ')]);

  expect(groups()[0]?.[0]).toBe('Scenes whose narrator is not known');
  expect(subjects('scene_narrator')).toEqual([ONE, 'scene_2']);
  expect(rowAbout(ONE).querySelector('a')?.getAttribute('href')).toBe(
    `/projects/${PROJECT_ID}/scenes/${idOf(101)}`,
  );
  expect([...rowAbout(ONE).querySelectorAll('p')].map(words)).toContain('3 lines of narration');
});

describe('the answer who narrates a scene', () => {
  test('is the person, and for the first one of the characters, read once for all scenes', async () => {
    const made = await opened();
    expect(offered(ONE, 'person')).toEqual([
      'Not said',
      'First person',
      'Second person',
      'Third person',
    ]);
    expect(fieldsAbout(ONE)).toHaveLength(1);
    expect(factsReadings(made)).toBe(0);

    await give(ONE, 'first', 'person');
    await give(TWO, 'first', 'person');

    for (const scene of [ONE, TWO]) {
      expect(offered(scene, 'characterId')).toEqual([
        'Choose a character',
        'Not one of the characters',
        'original name 1',
        'original name 2',
      ]);
    }
    expect(factsReadings(made)).toBe(1);
    await give(ONE, 'third', 'person');
    expect(fieldsAbout(ONE)).toHaveLength(1);
  });

  test.each([
    { person: 'second', teller: null, set: { person: 'second', characterId: null } },
    { person: 'third', teller: null, set: { person: 'third', characterId: null } },
    { person: 'first', teller: idOf(2), set: { person: 'first', characterId: idOf(2) } },
    { person: 'first', teller: 'none', set: { person: 'first', characterId: null } },
  ])('$person, $teller, is sent whole and without a language', async ({ person, teller, set }) => {
    const { answers } = await opened();
    await give(ONE, person, 'person');
    if (teller !== null) {
      await give(ONE, teller, 'characterId');
    }

    await save(ONE);

    expect(answers()).toEqual([{ id: idOf(101), body: { set } }]);
    expect(subjects('scene_narrator')).toEqual([TWO]);
    expect(document.activeElement).toBe(fieldAbout(TWO));
    expect(statusLines()).toEqual([
      'Your answers are saved. Check again to see if they raise new questions.',
    ]);
  });

  test.each([
    { name: 'nothing chosen', person: '' },
    { name: 'a first person nobody is named for', person: 'first' },
  ])('with $name sends nothing and says so', async ({ person }) => {
    const { answers } = await opened();
    await give(ONE, person, 'person');

    await save(ONE);

    expect(answers()).toEqual([]);
    expect(wordsOf('answer-status', rowAbout(ONE))).toBe('Give an answer first');
  });

  test('with a character who is gone says so and keeps the choice', async () => {
    const { routes } = await opened();
    const issues = [{ path: 'set', message: 'The program does not keep this value.' }];
    routes.save = () => refusal(422, 'request.invalid', { on: 'body', issues });
    await give(ONE, 'first', 'person');
    await give(ONE, idOf(1), 'characterId');

    await save(ONE);

    expect(wordsOf('field-refused', rowAbout(ONE))).toBe(
      'This character is no longer in the project',
    );
    expect(fieldsAbout(ONE).map(({ value }) => value)).toEqual(['first', idOf(1)]);
  });

  test('that failed keeps the choice, says why, and can be saved again', async () => {
    const { routes, ownSave } = await opened();
    routes.save = () => Promise.reject(new TypeError('fetch failed'));
    await give(ONE, 'third', 'person');
    await save(ONE);
    expect(alertLines(rowAbout(ONE))).toEqual([
      'The change may not have been saved',
      'No connection to the data service',
    ]);
    routes.save = ownSave;

    await save(ONE);

    expect(subjects('scene_narrator')).toEqual([TWO]);
  });
});

describe('the characters of a first person', () => {
  test('that did not come are told in the row, "Not one of them" can be said, and they are asked for again', async () => {
    const made = await opened();
    made.routes.facts = () => refusal(500, 'server.unexpected');
    await give(ONE, 'first', 'person');
    expect(alertLines(rowAbout(ONE))).toEqual([
      'The characters did not load',
      'The data service ran into an error',
    ]);
    expect(offered(ONE, 'characterId')).toEqual([
      'Choose a character',
      'Not one of the characters',
    ]);
    const { route, release } = heldBack(made.ownFacts);
    made.routes.facts = route;

    await press('read-again', rowAbout(ONE));
    expect(wordsOf('cast-status', rowAbout(ONE))).toBe('Reading the characters');
    release();
    await settle();

    expect(offered(ONE, 'characterId')).toHaveLength(4);
    expect(alertLines()).toEqual([]);
    expect(document.activeElement).toBe(fieldAbout(ONE, 'characterId'));
  });

  test('are still there after an answer, which reads the questions again', async () => {
    const made = await opened();
    await give(TWO, 'first', 'person');
    await give(ONE, 'third', 'person');

    await save(ONE);

    expect(offered(TWO, 'characterId')).toHaveLength(4);
    expect(factsReadings(made)).toBe(1);
  });

  test('are not waited for by a page taken away', async () => {
    const { calls, routes } = await opened();
    routes.facts = () => new Promise(() => {});
    await give(ONE, 'first', 'person');

    await takeAway();

    expect(calls.find(({ url }) => url.endsWith('/facts'))?.signal.aborted).toBe(true);
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text about a narrator is of its script',
  async (language) => {
    setLocale(language);
    const { routes, ownFacts } = await opened();
    const { route, release } = heldBack(ownFacts);
    routes.facts = route;
    await give(ONE, 'first', 'person');
    const texts = [
      groups()[0]?.[0] ?? null,
      wordsOf('cast-status', rowAbout(ONE)),
      ...offered(ONE, 'person'),
      ...offered(ONE, 'characterId'),
      ...[...rowAbout(ONE).querySelectorAll('label > span')].map(words),
      words(rowAbout(ONE).querySelector('p:nth-of-type(2)')),
    ];
    routes.facts = () => refusal(500, 'server.unexpected');
    release();
    await takeAway();
    await show();
    await turn('scene_narrator');
    await give(ONE, 'first', 'person');
    texts.push(alertLines(rowAbout(ONE))[0] ?? null);

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
