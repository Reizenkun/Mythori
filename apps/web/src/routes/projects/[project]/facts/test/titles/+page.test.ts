// @vitest-environment happy-dom
import type { TermView } from '@mythori/shared/types/project/facts-api.ts';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { backend, refusal } from '../fakes/backend.ts';
import { answerOf, characterOf, factId, PROJECT_ID, termOf } from '../fakes/facts.ts';
import { settle, show, takeAway } from '../fakes/facts-page.svelte.ts';
import {
  button,
  confirm,
  confirmButtons,
  formFields,
  heldIn,
  press,
  rowOf,
  rows,
  type,
  words,
  wordsOf,
} from '../fakes/on-screen.ts';

const TITLE = factId(9);
const [FIRST, SECOND, THIRD] = [factId(1), factId(2), factId(3)] as const;
const [OPENING, ENDING] = [factId(50), factId(51)] as const;

type BearerView = TermView['bearers'][number];

/** The character of this number, who is called so in the whole game. */
function bearerOf(number: number, fields: Partial<BearerView> = {}): BearerView {
  return {
    characterId: factId(number),
    sourceName: `original name ${number}`,
    firstSceneId: null,
    lastSceneId: null,
    ...fields,
  };
}

const IN_PART = { firstSceneId: OPENING, lastSceneId: ENDING };

/** The page with three characters and this one title, over a backend that takes edits. */
async function served(fields: Partial<TermView> = {}) {
  const characters = [characterOf(1), characterOf(2, { name: null }), characterOf(3)];
  const title = termOf(9, { termKind: 'person', ...fields });
  const made = backend(answerOf({ characters, terms: [title] }));
  await show();
  return made;
}

/** The values of the title's row, each on one line. */
function values(): string[] {
  return (rows('term')[0]?.values ?? []).map((value) => value.replaceAll(/\s+/g, ' '));
}

/** The characters the open form lists, without their buttons. */
function listed(): (string | null)[] {
  return [...rowOf(TITLE).querySelectorAll('form [data-probe=bearer] > span')].map(
    (name) => words(name)?.replaceAll(/\s+/g, ' ') ?? null,
  );
}

/** Whom the form offers to choose. */
function offered(): (string | null)[] {
  return [...rowOf(TITLE).querySelectorAll('select[name=bearers] option')].map(words);
}

function chosen(): string | boolean | null {
  const field = formFields(TITLE).find(({ name }) => name === 'bearers');
  return field === undefined ? null : heldIn(field);
}

function fieldNames(): string[] {
  return formFields(TITLE).map(({ name }) => name);
}

function status(): string | null {
  return wordsOf('editor-status', rowOf(TITLE));
}

/** What was sent, each edit by its fields. */
function sent(made: ReturnType<typeof backend>): unknown[] {
  return made.edits().map(({ body }) => (body as { set: unknown }).set);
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

describe('a word for a person', () => {
  test('is shown with whom it is said of, the forms it has, and who set them', async () => {
    await served({
      bearers: [bearerOf(1), bearerOf(2)],
      forms: { female: 'for her' },
      humanFields: ['bearers', 'forms.male'],
    });

    expect(values()).toEqual([
      'Translation: term 9: From a model',
      'What it names: Person: From a model',
      'Who it is said of: original name 1 original name 2: Set by a human',
      'Translation for a man: Left empty: Set by a human',
      'Translation for a woman: for her: From a model',
    ]);
    expect(rowOf(TITLE).querySelectorAll('dd [lang=ja]')).toHaveLength(2);
  });

  test('says that nobody has said whom it is said of, or that a human named none of the characters', async () => {
    const made = await served();
    expect(values()[2]).toBe('Who it is said of: Not said yet');
    await takeAway();
    made.held.answer = answerOf({
      terms: [termOf(9, { termKind: 'person', humanFields: ['bearers'] })],
    });

    await show();

    expect(values()[2]).toBe('Who it is said of: Not one of the characters: Set by a human');
  });

  test('leads to the scenes between which a character is called so', async () => {
    await served({ bearers: [bearerOf(1, IN_PART), bearerOf(2)] });

    const told = [...rowOf(TITLE).querySelectorAll('dd li')];
    expect(told.map((bearer) => words(bearer)?.replaceAll(/\s+/g, ' '))).toEqual([
      'original name 1 from its first scene to its last scene',
      'original name 2',
    ]);
    const links = [...rowOf(TITLE).querySelectorAll('[data-probe=bearer-stretch] a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/projects/${PROJECT_ID}/scenes/${OPENING}`,
      `/projects/${PROJECT_ID}/scenes/${ENDING}`,
    ]);
  });

  test('alone has these values and fields: a term of another kind shows none', async () => {
    await served({ termKind: 'place', bearers: [bearerOf(1)], forms: { male: 'for him' } });

    expect(values()).toEqual([
      'Translation: term 9: From a model',
      'What it names: Place: From a model',
    ]);
    await press(TITLE, 'Edit');
    expect(fieldNames()).toEqual(['target', 'termKind', 'note']);
    await type(TITLE, 'termKind', 'person');
    expect(fieldNames()).toEqual([
      'target',
      'termKind',
      'bearers',
      'forms.male',
      'forms.female',
      'forms.other',
      'note',
    ]);
  });
});

describe('the form of a term', () => {
  test('offers every kind, and none said', async () => {
    await served({ termKind: null });
    await press(TITLE, 'Edit');

    const options = [...rowOf(TITLE).querySelectorAll('select[name=termKind] option')].map(words);

    expect(options).toEqual([
      'Not said',
      'Person',
      'Place',
      'Item',
      'Ability',
      'Organization',
      'Something else',
    ]);
  });

  test.each([
    {
      field: 'termKind',
      given: 'item',
      set: { termKind: 'item' },
      told: 'What it names: Item: Set by a human',
    },
    {
      field: 'termKind',
      given: '',
      set: { termKind: null },
      told: 'What it names: Left empty: Set by a human',
    },
    {
      field: 'forms.male',
      given: 'for him',
      set: { forms: { male: 'for him' } },
      told: 'Translation for a man: for him: Set by a human',
    },
    {
      field: 'forms.female',
      given: '',
      set: { forms: { female: null } },
      told: 'Translation for a woman: Left empty: Set by a human',
    },
    {
      field: 'forms.other',
      given: 'for them',
      set: { forms: { other: 'for them' } },
      told: 'Translation for another gender: for them: Set by a human',
    },
    {
      field: 'bearers',
      given: SECOND,
      set: { bearers: [{ characterId: SECOND }] },
      told: 'Who it is said of: original name 2: Set by a human',
    },
  ])(
    'saves $field alone, "$given", and it is the human\'s',
    async ({ field, given, set, told }) => {
      const made = await served({ forms: { female: 'for her' } });
      await press(TITLE, 'Edit');
      await type(TITLE, field, given);

      await press(TITLE, 'Save');

      expect(sent(made)).toEqual([set]);
      expect(values()).toContain(told);
      expect(status()).toBe('Saved');
      expect(document.activeElement).toBe(button(TITLE, 'Edit'));
    },
  );

  test('names a term a title and says whom it is said of in one edit', async () => {
    const made = await served({ termKind: null });
    await press(TITLE, 'Edit');
    await type(TITLE, 'termKind', 'person');
    await type(TITLE, 'bearers', FIRST);
    await type(TITLE, 'forms.male', 'for him');

    await press(TITLE, 'Save');

    expect(sent(made)).toEqual([
      { termKind: 'person', bearers: [{ characterId: FIRST }], forms: { male: 'for him' } },
    ]);
  });

  test('leaves what it no longer shows as it was', async () => {
    const made = await served({ bearers: [bearerOf(1)] });
    await press(TITLE, 'Edit');
    await type(TITLE, 'bearers', SECOND);
    await type(TITLE, 'forms.male', 'for him');
    await type(TITLE, 'termKind', 'other');

    await press(TITLE, 'Save');

    expect(sent(made)).toEqual([{ termKind: 'other' }]);
  });
});

describe('whom a title is said of', () => {
  test('is chosen among the characters who are not named yet, one after another', async () => {
    const made = await served({ bearers: [bearerOf(3)] });
    await press(TITLE, 'Edit');
    expect(listed()).toEqual(['original name 3']);
    expect(offered()).toEqual([
      'Choose a character',
      'original name 1 (name 1)',
      'original name 2',
    ]);

    await type(TITLE, 'bearers', FIRST);
    await press(TITLE, 'Add another');

    expect(listed()).toEqual(['original name 3', 'original name 1']);
    expect([chosen(), offered()]).toEqual(['', ['Choose a character', 'original name 2']]);
    expect(document.activeElement).toBe(formFields(TITLE).find(({ name }) => name === 'bearers'));
    expect(button(TITLE, 'Add another')).toBeNull();
    await type(TITLE, 'bearers', SECOND);
    await press(TITLE, 'Save');
    expect(sent(made)).toEqual([
      { bearers: [{ characterId: THIRD }, { characterId: FIRST }, { characterId: SECOND }] },
    ]);
  });

  test('is another when the choice is changed, and nobody new when it is taken back', async () => {
    const made = await served({ bearers: [bearerOf(3)] });
    await press(TITLE, 'Edit');
    await type(TITLE, 'bearers', FIRST);
    await type(TITLE, 'bearers', SECOND);
    await type(TITLE, 'bearers', '');

    await press(TITLE, 'Save');

    expect(sent(made)).toEqual([]);
    expect(status()).toBe('Nothing was changed');
  });

  test('is taken off the list by "Remove", the last one too, and the focus stays there', async () => {
    const made = await served({ bearers: [bearerOf(1)] });
    await press(TITLE, 'Edit');

    await press(TITLE, 'Remove');

    expect(listed()).toEqual([]);
    expect(offered()).toContain('original name 1 (name 1)');
    expect(document.activeElement).toBe(formFields(TITLE).find(({ name }) => name === 'bearers'));
    await press(TITLE, 'Save');
    expect(sent(made)).toEqual([{ bearers: [] }]);
    expect(values()[2]).toBe('Who it is said of: Not one of the characters: Set by a human');
  });

  test('can be named after a human said that it is none of the characters', async () => {
    await served({ humanFields: ['bearers'] });
    await press(TITLE, 'Edit');
    await type(TITLE, 'bearers', SECOND);

    await press(TITLE, 'Save');

    expect(values()[2]).toBe('Who it is said of: original name 2: Set by a human');
  });

  test('keeps the part of the game each was called so in when another is added', async () => {
    const made = await served({ bearers: [bearerOf(1, IN_PART), bearerOf(2)] });
    await press(TITLE, 'Edit');
    expect(listed()).toEqual([
      'original name 1 from its first scene to its last scene',
      'original name 2',
    ]);
    await type(TITLE, 'bearers', THIRD);

    await press(TITLE, 'Save');

    expect(sent(made)).toEqual([
      {
        bearers: [
          { characterId: FIRST, ...IN_PART },
          { characterId: SECOND },
          { characterId: THIRD },
        ],
      },
    ]);
  });

  test('said again in another order is no change', async () => {
    const made = await served({ bearers: [bearerOf(1), bearerOf(2)] });
    await press(TITLE, 'Edit');
    await press(TITLE, 'Remove');
    await type(TITLE, 'bearers', FIRST);

    await press(TITLE, 'Save');

    expect(sent(made)).toEqual([]);
    expect(status()).toBe('Nothing was changed');
  });

  test('takes no change while it is being saved', async () => {
    const made = await served({ bearers: [bearerOf(1)] });
    const gate = Promise.withResolvers<void>();
    made.routes.save = async (call) => {
      await gate.promise;
      return made.ownSave(call);
    };
    await press(TITLE, 'Edit');
    await type(TITLE, 'bearers', SECOND);
    await press(TITLE, 'Save');

    await press(TITLE, 'Remove');
    await press(TITLE, 'Add another');

    expect(listed()).toEqual(['original name 1']);
    expect(chosen()).toBe(SECOND);
    gate.resolve();
    await settle();
    expect(values()[2]).toBe('Who it is said of: original name 1 original name 2: Set by a human');
  });

  test('is told as gone under the list when a character is not in the project any more', async () => {
    const made = await served();
    await press(TITLE, 'Edit');
    await type(TITLE, 'bearers', FIRST);
    made.held.answer = { ...made.held.answer, characters: [] };

    await press(TITLE, 'Save');

    const told = rowOf(TITLE).querySelector('[data-probe=field-refused]');
    expect(told?.previousElementSibling?.matches('[data-probe=bearers-field]')).toBe(true);
    expect(words(told)).toBe(
      'One of these characters is no longer in the project, or there are too many of them',
    );
    expect(chosen()).toBe(FIRST);
  });
});

test.each([
  ['set.bearers', 'bearers'],
  ['set.bearers.0.characterId', 'bearers'],
  ['set.forms.male', 'forms.male'],
])('a refusal of %s is told under its field, once', async (path, field) => {
  const { routes } = await served();
  const issues = ['one', 'two'].map((message) => ({ path, message }));
  routes.save = () => refusal(422, 'request.invalid', { on: 'body', issues });
  await press(TITLE, 'Edit');
  await type(TITLE, 'target', 'by hand');

  await press(TITLE, 'Save');

  const told = [...rowOf(TITLE).querySelectorAll('[data-probe=field-refused]')];
  expect(told.map((element) => element.getAttribute('data-value'))).toEqual([field]);
});

test('what was saved is shown also when the facts did not come again', async () => {
  const { routes } = await served({ forms: { male: 'for him' } });
  await press(TITLE, 'Edit');
  await type(TITLE, 'bearers', FIRST);
  await type(TITLE, 'forms.male', '');
  await type(TITLE, 'forms.other', 'for them');
  routes.read = () => refusal(500, 'server.unexpected');

  await press(TITLE, 'Save');

  expect(values().slice(2)).toEqual([
    'Who it is said of: original name 1: Set by a human',
    'Translation for a man: Left empty: Set by a human',
    'Translation for another gender: for them: Set by a human',
  ]);
});

test.each([
  { label: 'What it names', set: { termKind: 'person' } },
  {
    label: 'Who it is said of',
    set: { bearers: [{ characterId: FIRST, ...IN_PART }, { characterId: SECOND }] },
  },
  { label: 'Translation for a woman', set: { forms: { female: 'for her' } } },
])('"This is right" beside "$label" sends the value as it stands', async ({ label, set }) => {
  const made = await served({
    bearers: [bearerOf(1, IN_PART), bearerOf(2)],
    forms: { female: 'for her' },
  });

  await confirm(TITLE, label);

  expect(sent(made)).toEqual([set]);
  expect([...confirmButtons(TITLE).keys()]).not.toContain(`${label} This is right`);
  expect(status()).toBe('Saved');
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text is of its script',
  async (language) => {
    setLocale(language);
    const none = {
      characters: [],
      terms: [
        termOf(9, { termKind: 'person' }),
        termOf(8, { termKind: 'person', humanFields: ['bearers'] }),
      ],
    };
    const made = await served({ bearers: [bearerOf(1, IN_PART)] });
    const row = rowOf(TITLE);
    const texts = [...row.querySelectorAll('dt, dd a')].map(words);
    row.querySelector<HTMLButtonElement>(':scope > div button')?.click();
    await settle();
    await type(TITLE, 'bearers', SECOND);
    made.held.answer = answerOf(none);
    row.querySelector<HTMLButtonElement>('form [type=submit]')?.click();
    await settle();
    texts.push(...[...row.querySelectorAll('form button, form a, legend, label')].map(words));
    texts.push(...[...row.querySelectorAll('select option[value=""]')].map(words));
    texts.push(wordsOf('field-refused', row));
    await takeAway();
    await show();
    const bearers = document.querySelectorAll('[data-probe=term] dt:nth-of-type(3) + dd');
    expect(bearers).toHaveLength(2);
    texts.push(...[...bearers].map(words));

    expect(texts.length).toBeGreaterThan(15);
    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
