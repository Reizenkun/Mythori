// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../lib/test/languages/is-in-script.ts';
import { momentText } from '../../../../../lib/tools/moments/index.ts';
import { load } from '../+page.ts';
import { backend, heldBack, refusal } from './fakes/backend.ts';
import {
  bearerRow,
  formRow,
  genderRow,
  nameRow,
  narratorRow,
  PROJECT_ID,
  speakerRow,
} from './fakes/decisions.ts';
import { settle, show, takeAway } from './fakes/decisions-page.svelte.ts';
import {
  alertLines,
  control,
  fieldAbout,
  groupOf,
  groups,
  headOf,
  press,
  rowsOf,
  statusLines,
  subjects,
  turn,
  words,
  wordsOf,
} from './fakes/on-screen.ts';

const OTHER_ID = '019a4d6e-2f00-7000-8000-000000000002';

/** The decisions of this many characters about whose gender the program asks. */
function genders(count: number) {
  return Array.from({ length: count }, (_, index) => genderRow(index + 1));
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

test('the address of the page names the project', () => {
  const event = { params: { project: PROJECT_ID } } as Parameters<typeof load>[0];

  expect(load(event)).toEqual({ projectId: PROJECT_ID });
});

test('names the window after itself, leads back to the project and says that it reads', async () => {
  document.title = 'another page';
  const { routes, ownRead, asked } = backend({ rows: genders(1) });
  const { route, release } = heldBack(ownRead);
  routes.read = route;

  await show();

  expect(document.title).toBe('Decisions in Mythori');
  expect(words(document.querySelector('h1'))).toBe('Decisions');
  const back = document.querySelector('p > a');
  expect(back?.getAttribute('href')).toBe(`/projects/${PROJECT_ID}`);
  expect(words(back)).toBe('Back to the project');
  expect(statusLines()).toEqual(['Reading the decisions']);
  release();
  await settle();
  expect(statusLines()).toEqual([]);
  expect(wordsOf('project-name')).toBe('First game');
  // The rows of a group are asked for when it is opened.
  expect(asked()).toEqual(['GET /decisions']);
});

describe('the state of the facts', () => {
  const never = { checkedVersion: null, checkedAt: null };

  test.each([
    {
      name: 'that lack nothing',
      given: {},
      told: ['Nothing is missing in the facts'],
      button: 'Check again',
    },
    {
      name: 'that were never checked',
      given: never,
      told: ['The facts have not been checked yet'],
      button: 'Check the facts',
    },
    {
      // A new language empties the mark of the last check and leaves its decisions.
      name: 'that were not checked since a language was added',
      given: { ...never, targetLanguages: ['pt-BR', 'ko'], rows: genders(1) },
      told: ['The facts have not been checked yet'],
      button: 'Check the facts',
    },
    {
      name: 'that changed since the check',
      given: { factsVersion: 7, rows: genders(1) },
      told: ['The facts changed after the last check.'],
      button: 'Check again',
    },
    {
      name: 'that changed since a check whose questions are all answered',
      given: { factsVersion: 7 },
      told: [
        'The facts changed after the last check.',
        'No questions are left from the last check.',
      ],
      button: 'Check again',
    },
    {
      name: 'of a project that has none',
      given: { ...never, factsVersion: 0 },
      told: ['This project has no facts yet'],
      button: null,
    },
  ])('$name is told, with the button that fits', async ({ given, told, button }) => {
    backend(given);

    await show();

    expect(statusLines()).toEqual(told);
    expect(words(control('check'))).toBe(button);
    expect(alertLines()).toEqual([]);
  });

  test('is told with the moment of the last check', async () => {
    const { held } = backend();

    await show();

    const moment = momentText(Date.parse(held.checkedAt ?? ''));
    expect(wordsOf('last-check')).toBe(`Last check: ${moment}`);
  });
});

describe('the decisions', () => {
  test('are counted by their questions, those of a language with its name', async () => {
    backend({
      targetLanguages: ['pt-BR', 'ko'],
      rows: [speakerRow(1), ...genders(2), nameRow(1), nameRow(2), nameRow(1, 'ko')],
    });

    await show();

    expect(groups()).toEqual([
      ['Speakers who are not among the characters', 'Questions: 1', 'Lines they are about: 3'],
      ['Characters whose gender is not known', 'Questions: 2', 'Lines they are about: 6'],
      [
        'Characters without a name in the translation (Brazilian Portuguese)',
        'Questions: 2',
        'Lines they are about: 6',
      ],
      [
        'Characters without a name in the translation (Korean)',
        'Questions: 1',
        'Lines they are about: 3',
      ],
    ]);
  });

  test('of a question the page has no words for are counted all the same', async () => {
    backend({ rows: [{ ...speakerRow(1), question: 'term_translations' }] });

    await show();

    expect(groups()).toEqual([['Other questions', 'Questions: 1', 'Lines they are about: 3']]);
  });

  test('show whom they are about and how many lines, by language, when their group opens', async () => {
    const languages = [
      { language: 'pt-BR', translated: 40, byHuman: 7 },
      { language: 'ko', translated: 0, byHuman: 0 },
    ];
    const { asked } = backend({
      targetLanguages: ['pt-BR', 'ko'],
      rows: [genderRow(1, { lines: 41, languages }), nameRow(2, 'ko')],
    });
    await show();

    await turn('character_gender');
    await turn('character_name');

    expect(
      rowsOf('character_gender').map((row) => [...row.querySelectorAll('p')].map(words)),
    ).toEqual([
      [
        'original name 1',
        'name 1',
        '41 lines say or name it',
        'Brazilian Portuguese: 40 translated, 7 changed by a human or on his word',
        'Korean: 0 translated, 0 changed by a human or on his word',
      ],
    ]);
    expect(
      rowsOf('character_name').map((row) => [...row.querySelectorAll('p')].map(words)),
    ).toEqual([
      [
        'original name 2',
        '3 lines say or name it',
        'Korean: 2 translated, 1 changed by a human or on his word',
      ],
    ]);
    // A question about the original names its characters in the project's first language.
    expect(asked().slice(1)).toEqual([
      'GET /decisions/rows?question=character_gender&language=pt-BR&from=0&to=200',
      'GET /decisions/rows?question=character_name&language=ko&from=0&to=200',
    ]);
    const marked = (language: string) =>
      [...document.querySelectorAll(`[lang=${language}]`)].map(words);
    expect(marked('ja')).toEqual(['original name 1', 'original name 2']);
    expect(marked('pt-BR')).toEqual(['name 1']);
  });

  test('about a speaker without a card say why there is nothing to press', async () => {
    backend({ rows: [speakerRow(1)] });
    await show();

    await turn('speaker_card');

    expect(subjects('speaker_card')).toEqual(['speaker 1']);
    expect(wordsOf('no-answer')).toBe(
      'Mythori cannot add a character yet, so this question has no answer here.',
    );
    expect(groupOf('speaker_card').querySelectorAll('li :is(button, input, select)')).toHaveLength(
      0,
    );
  });

  test('are asked for once, however often their group is opened', async () => {
    const { asked } = backend({ rows: genders(1) });
    await show();

    await turn('character_gender');
    await turn('character_gender');
    await turn('character_gender');

    expect(asked()).toHaveLength(2);
  });

  test('come 200 at a time, and "Show more" brings the next', async () => {
    const { routes, ownRows } = backend({ rows: genders(422) });
    await show();
    const { route, release } = heldBack(ownRows);
    routes.rows = route;
    await turn('character_gender');
    expect(wordsOf('list-status')).toBe('Reading the questions');
    release();
    await settle();
    routes.rows = ownRows;
    expect(wordsOf('list-status')).toBe('');
    expect(subjects('character_gender')).toHaveLength(200);
    expect(wordsOf('list-shown')).toBe('Shown: 200 of 422');

    await press('show-more');
    expect(document.activeElement).toBe(control('show-more'));
    expect(wordsOf('list-shown')).toBe('Shown: 400 of 422');
    await press('show-more');

    expect(subjects('character_gender')).toEqual(
      genders(422).map(({ character }) => character?.sourceName),
    );
    expect(control('show-more')).toBeNull();
    // From the last of those shown before, the next key leads to the first of the new ones.
    expect(document.activeElement).toBe(fieldAbout('original name 400'));
  });
});

describe('what did not come', () => {
  test('of a project that is not in the database says so, and can be asked for again', async () => {
    const { routes, asked } = backend();
    routes.read = () => refusal(404, 'project.not_found');

    await show();

    expect(alertLines()).toEqual(['This project is not in the database']);
    expect(control('check')).toBeNull();
    await press('read-again');
    expect(asked()).toHaveLength(2);
  });

  test('is told with the reason, and "Try again" brings the groups', async () => {
    const { routes, ownRead } = backend({ rows: genders(1) });
    routes.read = () => refusal(500, 'server.unexpected');
    await show();
    expect(statusLines()).toEqual([]);
    expect(alertLines()).toEqual([
      'The decisions did not load',
      'The data service ran into an error',
    ]);
    routes.read = ownRead;

    await press('read-again');

    expect(groups()).toHaveLength(1);
    expect(alertLines()).toEqual([]);
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });

  test('of one group is told in it, and "Try again" brings its decisions', async () => {
    const { routes, ownRows } = backend({ rows: [...genders(1), nameRow(1)] });
    await show();
    routes.rows = () => refusal(500, 'server.unexpected');
    await turn('character_gender');
    const group = groupOf('character_gender');
    expect(alertLines(group)).toEqual([
      'The questions did not load',
      'The data service ran into an error',
    ]);
    routes.rows = ownRows;

    await press('read-again', group);

    expect(subjects('character_gender')).toEqual(['original name 1']);
    expect(alertLines()).toEqual([]);
    expect(document.activeElement).toBe(headOf('character_gender'));
  });

  test('after "Show more" leaves the decisions that are shown', async () => {
    const { routes, ownRows } = backend({ rows: genders(201) });
    await show();
    await turn('character_gender');
    routes.rows = () => refusal(500, 'server.unexpected');

    await press('show-more');

    expect(subjects('character_gender')).toHaveLength(200);
    expect(alertLines()[0]).toBe('The questions did not load');
    routes.rows = ownRows;
    await press('read-again');
    expect(subjects('character_gender')).toHaveLength(201);
  });
});

test('the page of another project drops the readings of the first', async () => {
  const { calls, routes } = backend({ rows: genders(1) });
  const props = await show();
  routes.rows = () => new Promise(() => {});
  await turn('character_gender');

  props.data = { projectId: OTHER_ID };
  await settle();

  expect(calls[1]?.signal.aborted).toBe(true);
  expect(calls[2]?.url).toBe(`http://127.0.0.1:4100/api/projects/${OTHER_ID}/decisions`);
});

test('a page taken away ends its request', async () => {
  const { calls, routes } = backend();
  routes.read = () => new Promise(() => {});
  await show();

  await takeAway();

  expect(calls[0]?.signal.aborted).toBe(true);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text is of its script',
  async (language) => {
    setLocale(language);
    const { held, routes, ownRead, ownRows } = backend({ checkedAt: null, checkedVersion: null });
    const reading = heldBack(ownRead);
    routes.read = reading.route;
    await show();
    const texts = [
      document.title,
      words(document.querySelector('h1')),
      words(document.querySelector('p > a')),
      ...statusLines(),
    ];
    reading.release();
    await settle();
    texts.push(...statusLines(), words(control('check')));
    await takeAway();
    routes.read = () => refusal(500, 'server.unexpected');
    await show();
    texts.push(alertLines()[0] ?? null);
    await takeAway();
    routes.read = ownRead;
    for (const factsVersion of [0, 5, 7]) {
      Object.assign(held, { factsVersion, checkedVersion: 5, checkedAt: '2026-12-22T12:00:00Z' });
      await show();
      texts.push(...statusLines());
      await takeAway();
    }
    held.rows = [
      { ...speakerRow(2), question: 'term_translations' },
      bearerRow(1),
      formRow(1),
      narratorRow(1),
      speakerRow(1),
      ...genders(201),
      nameRow(1),
    ];
    await show();
    routes.rows = () => refusal(500, 'server.unexpected');
    await turn('character_gender');
    texts.push(wordsOf('last-check'), ...groups().flat(), alertLines()[0] ?? null);
    routes.rows = ownRows;
    await press('read-again');
    await turn('speaker_card');
    texts.push(wordsOf('list-shown'), words(control('show-more')), wordsOf('no-answer'));
    texts.push(words(rowsOf('character_gender')[0]?.querySelector('p:last-of-type')));
    const more = heldBack(ownRows);
    routes.rows = more.route;
    await press('show-more');
    texts.push(wordsOf('list-status', groupOf('character_gender')));
    more.release();

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
