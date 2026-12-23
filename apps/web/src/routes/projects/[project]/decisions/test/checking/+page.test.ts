// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { backend, heldBack, refusal } from '../fakes/backend.ts';
import { genderRow, nameRow } from '../fakes/decisions.ts';
import { settle, show, takeAway } from '../fakes/decisions-page.svelte.ts';
import {
  alertLines,
  control,
  groups,
  headOf,
  press,
  statusLines,
  subjects,
  turn,
  words,
  wordsOf,
} from '../fakes/on-screen.ts';

beforeEach(() => {
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
});

describe('a check of the facts', () => {
  test('says that it runs, and then shows the questions it found', async () => {
    const { routes, ownCheck, asked } = backend({
      checkedVersion: null,
      checkedAt: null,
      raised: [genderRow(1), nameRow(1), nameRow(2)],
    });
    const { route, release } = heldBack(ownCheck);
    routes.check = route;
    await show();

    await press('check');

    expect(statusLines()).toEqual(['Checking the facts']);
    expect(control('check')?.getAttribute('aria-disabled')).toBe('true');
    expect(groups()).toEqual([]);
    release();
    await settle();
    expect(statusLines()).toEqual(['The facts are checked. New questions: 3']);
    expect(groups().map(([question]) => question)).toEqual([
      'Characters whose gender is not known',
      'Characters without a name in the translation (Brazilian Portuguese)',
    ]);
    expect(wordsOf('last-check')).toContain('Last check: ');
    expect(words(control('check'))).toBe('Check again');
    expect(control('check')?.hasAttribute('aria-disabled')).toBe(false);
    expect(document.activeElement).toBe(control('check'));
    expect(asked()).toEqual(['GET /decisions', 'POST /facts/check', 'GET /decisions']);
  });

  test('is sent once, however often the button is pressed while it runs', async () => {
    const { routes, ownCheck, asked } = backend();
    const { route, release } = heldBack(ownCheck);
    routes.check = route;
    await show();

    await press('check');
    await press('check');
    release();
    await settle();

    expect(asked().filter((call) => call.startsWith('POST'))).toHaveLength(1);
    expect(statusLines()).toEqual([
      'The facts are checked. New questions: 0',
      'Nothing is missing in the facts',
    ]);
  });

  test('reads the decisions of an open group again', async () => {
    const { held } = backend({ rows: [genderRow(1), genderRow(2)], raised: [genderRow(3)] });
    await show();
    await turn('character_gender');
    // The first was answered elsewhere: the check settles it.
    held.rows = [genderRow(2)];

    await press('check');

    expect(subjects('character_gender')).toEqual(['original name 2', 'original name 3']);
  });

  test('takes away a group whose questions are gone, with the focus that was in it', async () => {
    const { held } = backend({ rows: [genderRow(1), nameRow(1)] });
    await show();
    await turn('character_gender');
    held.rows = [nameRow(1)];

    control('check')?.click();
    headOf('character_gender')?.focus();
    await settle();

    expect(groups()).toHaveLength(1);
    expect(document.activeElement).toBe(control('check'));
  });

  test('goes to its end when the page is left', async () => {
    const { calls, routes, held, ownCheck, asked } = backend({ factsVersion: 7 });
    const { route, release } = heldBack(ownCheck);
    routes.check = route;
    await show();

    await press('check');
    await takeAway();
    release();
    await settle();

    expect(calls[1]?.signal.aborted).toBe(false);
    expect(held.checkedVersion).toBe(7);
    // The page that is gone asks nothing more.
    expect(asked()).toHaveLength(2);
  });
});

describe('a check that did not end well', () => {
  test.each([
    {
      name: 'because the facts changed meanwhile',
      answer: () => refusal(409, 'facts.changed'),
      told: ['The facts or the languages changed during the check. Check again.'],
    },
    {
      name: 'because another change held the facts',
      answer: () => refusal(409, 'facts.busy'),
      told: ['Another change of the facts is being written. Check again.'],
    },
    {
      name: 'because of an error',
      answer: () => refusal(500, 'server.unexpected'),
      told: ['The facts were not checked', 'The data service ran into an error'],
    },
    {
      name: 'as far as the page knows, when no answer came',
      answer: () => Promise.reject(new TypeError('fetch failed')),
      told: ['The facts may not have been checked', 'No connection to the data service'],
    },
  ])('$name says why, and can be run again', async ({ answer, told }) => {
    const { routes, ownCheck } = backend({ factsVersion: 7, raised: [genderRow(1)] });
    routes.check = answer;
    await show();

    await press('check');

    expect(alertLines()).toEqual(told);
    expect(statusLines()[0]).toBe('The facts changed after the last check.');
    routes.check = ownCheck;
    await press('check');
    expect(alertLines()).toEqual([]);
    expect(groups()).toHaveLength(1);
  });

  test('shows what the facts and their questions are since', async () => {
    const { held, routes } = backend({ rows: [genderRow(1)] });
    routes.check = () => {
      Object.assign(held, { factsVersion: 6, rows: [] });
      return refusal(409, 'facts.changed');
    };
    await show();

    await press('check');

    expect(groups()).toEqual([]);
    expect(statusLines()).toEqual([
      'The facts changed after the last check.',
      'No questions are left from the last check.',
    ]);
  });

  test('of a project whose facts are gone leaves its text and no button', async () => {
    const { held, routes } = backend({ checkedVersion: null, checkedAt: null });
    routes.check = () => {
      held.factsVersion = 0;
      return refusal(409, 'facts.none');
    };
    await show();

    await press('check');

    expect(statusLines()).toEqual(['This project has no facts yet']);
    expect(control('check')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });
});

test('groups that could not be read after a check stay, and are told to be old', async () => {
  const { routes, ownRead } = backend({ rows: [genderRow(1)], raised: [nameRow(1)] });
  await show();
  routes.read = () => refusal(500, 'server.unexpected');

  await press('check');

  expect(groups()).toHaveLength(1);
  expect(alertLines()).toEqual([
    'What is shown may be out of date',
    'The data service ran into an error',
  ]);
  routes.read = ownRead;
  await press('read-again');
  expect(groups()).toHaveLength(2);
  expect(alertLines()).toEqual([]);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text of a check is of its script',
  async (language) => {
    setLocale(language);
    const { routes, ownRead, ownCheck } = backend();
    await show();
    const texts: (string | null)[] = [];
    for (const answer of [
      () => refusal(409, 'facts.changed'),
      () => refusal(409, 'facts.busy'),
      () => refusal(500, 'server.unexpected'),
      () => Promise.reject(new TypeError('fetch failed')),
    ]) {
      routes.check = answer;
      await press('check');
      texts.push(alertLines()[0] ?? null);
    }
    const { route, release } = heldBack(ownCheck);
    routes.check = route;
    await press('check');
    texts.push(...statusLines());
    release();
    await settle();
    texts.push(...statusLines(), words(control('check')));
    routes.read = () => refusal(500, 'server.unexpected');
    await press('check');
    texts.push(alertLines()[0] ?? null);
    routes.read = ownRead;

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
