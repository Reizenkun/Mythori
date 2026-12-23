// @vitest-environment happy-dom
import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { backend, refusal } from '../fakes/backend.ts';
import { addressOf, answerOf, characterOf, factId, PROJECT_ID, termOf } from '../fakes/facts.ts';
import { settle, show, takeAway } from '../fakes/facts-page.svelte.ts';
import {
  alertLines,
  button,
  confirm,
  confirmButtons,
  formFields,
  press,
  rowOf,
  rows,
  words,
  wordsOf,
} from '../fakes/on-screen.ts';

const CARD = factId(1);
const GIRL = factId(2);
const TERM = factId(3);
const FORM = factId(4);
const HUMAN_FORM = factId(5);
const NO_FORM = factId(6);
const ROLE = factId(7);

const FACTS = answerOf({
  characters: [
    characterOf(1, {
      gender: 'male',
      note: 'the older brother',
      description: 'keeps the inn',
      humanFields: ['gender'],
    }),
    characterOf(2, { name: null, gender: 'female' }),
    characterOf(7, { name: null, isRole: true }),
  ],
  terms: [termOf(3, { termKind: 'place' })],
  addresses: [
    addressOf(4, { speakerId: CARD, sourceName: 'original name 1' }),
    addressOf(5, { speakerId: GIRL, sourceName: 'original name 2' }, { humanFields: ['form'] }),
    addressOf(6, { lineKind: 'narration' }, { form: null }),
  ],
});

/** The page with these facts over a backend that takes edits. */
async function served(facts: FactsAnswer = FACTS) {
  const made = backend(facts);
  await show();
  return made;
}

/** Holds every edit until the test lets them go. */
function holding({ routes, ownSave }: ReturnType<typeof backend>): () => Promise<void> {
  const gate = Promise.withResolvers<void>();
  routes.save = async (call) => {
    await gate.promise;
    return ownSave(call);
  };
  return async () => {
    gate.resolve();
    await settle();
  };
}

function named(id: string): string[] {
  return [...confirmButtons(id).keys()];
}

function isHeld(id: string): boolean[] {
  const found = [...confirmButtons(id).values()];
  return found.map((element) => element.getAttribute('aria-disabled') === 'true');
}

function statusOf(id: string): string | null {
  return wordsOf('editor-status', rowOf(id));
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

test("the button stands beside every value of a model but a term's kind, and nowhere else", async () => {
  await served();

  expect(named(CARD)).toEqual([
    'Name This is right',
    'Note to the translator This is right',
    'Description This is right',
  ]);
  expect(named(GIRL)).toEqual(['Gender This is right']);
  expect(named(TERM)).toEqual(['Translation This is right']);
  expect(named(FORM)).toEqual(['Form of address This is right']);
  expect(named(HUMAN_FORM)).toEqual([]);
  expect(named(NO_FORM)).toEqual([]);
});

describe('"This is right"', () => {
  test("makes the value the human's as it stands, and the focus stays in the row", async () => {
    const { edits, readings } = await served();

    await confirm(CARD, 'Name');

    expect(edits()).toEqual([
      { path: `/characters/${CARD}`, body: { language: 'pt-BR', set: { name: 'name 1' } } },
    ]);
    expect(rows('character')[0]?.values).toEqual([
      'Name: name 1: Set by a human',
      'Gender: Male: Set by a human',
      'Note to the translator: the older brother: From a model',
      'Description: keeps the inn: From a model',
    ]);
    expect(named(CARD)).not.toContain('Name This is right');
    expect(statusOf(CARD)).toBe('Saved');
    expect(document.activeElement).toBe(button(CARD, 'Edit'));
    expect(readings()).toBe(2);
  });

  test.each([
    {
      of: 'a gender sends the word the facts keep',
      id: GIRL,
      label: 'Gender',
      path: `/characters/${GIRL}`,
      set: { gender: 'female' },
    },
    {
      of: 'the mark of a role sends the mark',
      id: ROLE,
      label: 'A role, not one person',
      path: `/characters/${ROLE}`,
      set: { isRole: true },
    },
    {
      of: 'a term sends its translation',
      id: TERM,
      label: 'Translation',
      path: `/terms/${TERM}`,
      set: { target: 'term 3' },
    },
    {
      of: 'a form of address sends the form',
      id: FORM,
      label: 'Form of address',
      path: `/addresses/${FORM}`,
      set: { form: 'form 4' },
    },
  ])('beside $of', async ({ id, label, path, set }) => {
    const { edits } = await served();

    await confirm(id, label);

    expect(edits()).toEqual([{ path, body: { language: 'pt-BR', set } }]);
    expect(named(id)).toEqual([]);
    expect(statusOf(id)).toBe('Saved');
  });

  test('tells how many lines it touches, with a link to them, until another value is confirmed', async () => {
    const { held } = await served();
    held.lines = 2;

    await confirm(CARD, 'Note to the translator');

    const told = rowOf(CARD).querySelectorAll('[data-probe=editor-status] p');
    expect([...told].map(words)).toEqual(['Saved', '2 lines say or name it']);
    const link = rowOf(CARD).querySelector('[data-probe=editor-status] a');
    expect(link?.getAttribute('href')).toBe(`/projects/${PROJECT_ID}/facts/changes/2`);
    await confirm(TERM, 'Translation');
    expect(statusOf(CARD)).toBeNull();
  });

  test("of a value that became a human's meanwhile says that nothing was changed", async () => {
    const { held } = await served();
    held.answer = { ...held.answer, terms: [termOf(3, { humanFields: ['target'] })] };

    await confirm(TERM, 'Translation');

    expect(statusOf(TERM)).toBe('Nothing was changed');
    expect(rows('term')[0]?.values).toEqual(['Translation: term 3: Set by a human']);
    expect(document.activeElement).toBe(button(TERM, 'Edit'));
  });

  test('does nothing while a form is open', async () => {
    const { edits } = await served();
    await press(TERM, 'Edit');

    await confirm(CARD, 'Name');
    await confirm(TERM, 'Translation');

    expect(edits()).toEqual([]);
    expect(isHeld(CARD)).toEqual([true, true, true]);
    expect(isHeld(TERM)).toEqual([true]);
    await press(TERM, 'Cancel');
    expect(isHeld(CARD)).toEqual([false, false, false]);
  });

  test('says that it saves, and nothing else is taken until the answer', async () => {
    const made = await served();
    const letGo = holding(made);

    await confirm(CARD, 'Name');
    await confirm(CARD, 'Name');
    await confirm(TERM, 'Translation');
    await press(CARD, 'Edit');

    expect(statusOf(CARD)).toBe('Saving');
    expect(isHeld(CARD)).toEqual([true, true, true]);
    expect(isHeld(TERM)).toEqual([true]);
    expect(formFields(CARD)).toEqual([]);
    expect(made.edits()).toHaveLength(1);
    await letGo();
    expect(statusOf(CARD)).toBe('Saved');
    expect(isHeld(TERM)).toEqual([false]);
  });

  test('goes to its end when the page is left', async () => {
    const made = await served();
    const letGo = holding(made);
    await confirm(TERM, 'Translation');

    await takeAway();
    await letGo();

    expect(made.held.answer.terms[0]?.humanFields).toEqual(['target']);
    expect(made.readings()).toBe(1);
  });
});

test.each([
  {
    name: 'the facts are held',
    answer: () => refusal(409, 'facts.busy'),
    told: ['Another change of the facts is being written. Try again.'],
  },
  {
    name: 'the fact is gone',
    answer: () => refusal(404, 'fact.not_found'),
    told: ['This fact is no longer in the project'],
  },
  {
    name: 'the program does not keep such a text',
    answer: () =>
      refusal(422, 'request.invalid', {
        on: 'body',
        issues: [{ path: 'set.target', message: 'Too big' }],
      }),
    told: ['The change was not saved'],
  },
  {
    name: 'the backend ran into an error',
    answer: () => refusal(500, 'server.unexpected'),
    told: ['The change was not saved', 'The data service ran into an error'],
  },
  {
    name: 'no answer came',
    answer: () => Promise.reject(new TypeError('fetch failed')),
    told: ['The change may not have been saved', 'No connection to the data service'],
  },
])(
  "when $name the value stays the model's, the row says why, and it can be pressed again",
  async ({ answer, told }) => {
    const { routes, ownSave } = await served();
    routes.save = answer;

    await confirm(TERM, 'Translation');

    expect(alertLines(rowOf(TERM))).toEqual(told);
    expect(statusOf(TERM)).toBe('');
    expect(rows('term')[0]?.values[0]).toBe('Translation: term 3: From a model');
    expect(isHeld(TERM)).toEqual([false]);
    expect(document.activeElement).toBe(confirmButtons(TERM).get('Translation This is right'));
    routes.save = ownSave;
    await confirm(TERM, 'Translation');
    expect(alertLines(rowOf(TERM))).toEqual([]);
    expect(statusOf(TERM)).toBe('Saved');
  },
);

test('a failure is told until a form is opened', async () => {
  const { routes } = await served();
  routes.save = () => refusal(409, 'facts.busy');
  await confirm(TERM, 'Translation');

  await press(CARD, 'Edit');

  expect(alertLines(rowOf(TERM))).toEqual([]);
  expect(statusOf(TERM)).toBeNull();
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s the button is of its script',
  async (language) => {
    await served();

    setLocale(language);
    await settle();

    const shown = words(rowOf(TERM).querySelector('[data-probe=confirm-value]'));
    expect(isInScript(language, shown ?? ''), shown ?? 'no text').toBe(true);
  },
);
