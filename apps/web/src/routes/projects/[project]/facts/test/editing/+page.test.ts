// @vitest-environment happy-dom
import { FACT_TEXT_MAX_CHARACTERS } from '@mythori/shared/schemas/project/facts.ts';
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
  formFields,
  heldIn,
  press,
  pressRetry,
  rowOf,
  rows,
  turn,
  type,
  words,
  wordsOf,
} from '../fakes/on-screen.ts';

const CARD = factId(1);
const TERM = factId(2);
const FORM = factId(3);
const UNSPOKEN = factId(4);

const FACTS = answerOf({
  characters: [
    characterOf(1, { gender: 'male', manner: 'short sentences', humanFields: ['manner'] }),
  ],
  terms: [termOf(2, { note: 'a town' })],
  addresses: [
    addressOf(3, { speakerId: CARD, sourceName: 'original name 1' }),
    addressOf(4, { lineKind: 'narration' }, { form: null }),
  ],
});

/** The page with these facts over a backend that takes edits. */
async function served(facts = FACTS) {
  const made = backend(facts);
  await show();
  return made;
}

function valuesOf(kind: 'character' | 'term' | 'address', index = 0): string[] {
  return rows(kind)[index]?.values ?? [];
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

describe('"Edit"', () => {
  test("opens the card's form with its values, the focus in the first field", async () => {
    await served();

    await press(CARD, 'Edit');

    const shown = formFields(CARD).map((field) => [field.name, heldIn(field)]);
    expect(shown).toEqual([
      ['name', 'name 1'],
      ['isRole', false],
      ['gender', 'male'],
      ['manner', 'short sentences'],
      ['note', ''],
      ['description', ''],
    ]);
    expect(document.activeElement).toBe(formFields(CARD)[0]);
    expect(button(CARD, 'Edit')).toBeNull();
  });

  test('offers every gender, one the game does not show and one not known among them', async () => {
    await served();
    await press(CARD, 'Edit');

    const options = [...rowOf(CARD).querySelectorAll('option')].map(words);

    expect(options).toEqual(['Not known', 'Male', 'Female', 'Other', 'The game does not show it']);
  });

  test('is named after its fact, and each field has its label', async () => {
    await served();

    const ids = button(TERM, 'Edit')?.getAttribute('aria-labelledby')?.split(' ') ?? [];
    expect(ids.map((id) => words(document.getElementById(id)))).toEqual([
      'original term 2',
      'Edit',
    ]);
    await press(TERM, 'Edit');

    const labels = [...rowOf(TERM).querySelectorAll('label')];
    expect(
      labels.map((label) => [label.childNodes[0]?.textContent?.trim(), label.control]),
    ).toEqual([
      ['Translation', formFields(TERM)[0]],
      ['What it names', formFields(TERM)[1]],
      ['Note to the translator', formFields(TERM)[2]],
    ]);
  });

  test('of another fact closes a form without changes', async () => {
    await served();
    await press(CARD, 'Edit');

    await press(TERM, 'Edit');

    expect(formFields(CARD)).toEqual([]);
    expect(formFields(TERM)).toHaveLength(3);
    expect(document.activeElement).toBe(formFields(TERM)[0]);
  });

  test('of another fact leaves a form with changes open, and leads to it', async () => {
    const { edits } = await served();
    await press(CARD, 'Edit');
    await type(CARD, 'name', 'typed');

    await press(TERM, 'Edit');

    expect(formFields(TERM)).toEqual([]);
    expect(formFields(CARD)[0]?.value).toBe('typed');
    expect(document.activeElement).toBe(formFields(CARD)[0]);
    expect(alertLines(rowOf(CARD))).toEqual(['This form has changes. Save or cancel them first.']);
    expect(edits()).toEqual([]);
  });

  test('is back after "Cancel", with the focus, and the fact is as it was', async () => {
    const { edits } = await served();
    await press(TERM, 'Edit');
    await type(TERM, 'target', 'typed');

    await press(TERM, 'Cancel');

    expect(formFields(TERM)).toEqual([]);
    expect(document.activeElement).toBe(button(TERM, 'Edit'));
    expect(valuesOf('term')[0]).toBe('Translation: term 2: From a model');
    expect(edits()).toEqual([]);
    await press(TERM, 'Edit');
    expect(formFields(TERM)[0]?.value).toBe('term 2');
  });
});

describe('"Save"', () => {
  test("of a card shows the new values as a human's, and the page reads the facts again", async () => {
    const { edits, readings } = await served();
    await press(CARD, 'Edit');
    await type(CARD, 'name', 'by hand');
    await type(CARD, 'gender', 'not_shown');

    await press(CARD, 'Save');

    expect(edits()).toEqual([
      {
        path: `/characters/${CARD}`,
        body: { language: 'pt-BR', set: { name: 'by hand', gender: 'not_shown' } },
      },
    ]);
    expect(valuesOf('character')).toEqual([
      'Name: by hand: Set by a human',
      'Gender: The game does not show it: Set by a human',
      'Manner of speech: short sentences: Set by a human',
    ]);
    // The form of address names its speaker by the new name.
    expect(rows('address')[0]?.head).toEqual(['original name 1', 'by hand']);
    expect(formFields(CARD)).toEqual([]);
    expect(wordsOf('editor-status', rowOf(CARD))).toBe('Saved');
    expect(document.activeElement).toBe(button(CARD, 'Edit'));
    expect(readings()).toBe(2);
    await press(TERM, 'Edit');
    expect(wordsOf('editor-status', rowOf(CARD))).toBeNull();
  });

  test('of a term keeps an emptied translation as the human left it', async () => {
    const { edits } = await served();
    await press(TERM, 'Edit');
    await type(TERM, 'target', ' ');

    await press(TERM, 'Save');

    expect(edits()).toEqual([
      { path: `/terms/${TERM}`, body: { language: 'pt-BR', set: { target: null } } },
    ]);
    expect(valuesOf('term')).toEqual([
      'Translation: Left empty: Set by a human',
      'Note to the translator: a town: From a model',
    ]);
  });

  test.each([
    { name: 'takes a form', id: UNSPOKEN, text: 'form', form: 'form', told: 'form', index: 1 },
    {
      name: 'may be left with none',
      id: FORM,
      text: '',
      form: null,
      told: 'No fixed form',
      index: 0,
    },
  ])('of a form of address $name', async ({ id, text, form, told, index }) => {
    const { edits } = await served();
    await press(id, 'Edit');
    await type(id, 'form', text);

    await press(id, 'Save');

    expect(edits()).toEqual([
      { path: `/addresses/${id}`, body: { language: 'pt-BR', set: { form } } },
    ]);
    expect(valuesOf('address', index)).toEqual([`Form of address: ${told}: Set by a human`]);
  });

  test('sends only its own field from a form opened before another field changed', async () => {
    const { edits, held } = await served();
    await press(CARD, 'Edit');
    const [card] = held.answer.characters;
    const changed = { ...card, ...characterOf(1), note: 'by another', humanFields: ['note'] };
    held.answer = { ...held.answer, characters: [changed] };
    await type(CARD, 'name', 'by hand');

    await press(CARD, 'Save');

    expect(edits()[0]?.body).toEqual({ language: 'pt-BR', set: { name: 'by hand' } });
    expect(valuesOf('character')).toEqual([
      'Name: by hand: Set by a human',
      'Gender: Not known',
      'Note to the translator: by another: Set by a human',
    ]);
  });

  test('of a form with nothing changed sends nothing and says so', async () => {
    const { edits, readings } = await served();
    await press(CARD, 'Edit');
    await type(CARD, 'name', 'typed');
    await type(CARD, 'name', 'name 1');

    await press(CARD, 'Save');

    expect(edits()).toEqual([]);
    expect(readings()).toBe(1);
    expect(wordsOf('editor-status', rowOf(CARD))).toBe('Nothing was changed');
    expect(formFields(CARD)).toHaveLength(6);
  });

  test.each([
    { by: 'a human', humanFields: ['target'], told: 'Nothing was changed' },
    { by: 'a model', humanFields: [], told: 'Saved' },
  ])('of a value $by gave the fact meanwhile says "$told"', async ({ humanFields, told }) => {
    const { held } = await served();
    await press(TERM, 'Edit');
    held.answer = { ...held.answer, terms: [termOf(2, { target: 'the same', humanFields })] };
    await type(TERM, 'target', 'the same');

    await press(TERM, 'Save');

    expect(formFields(TERM)).toEqual([]);
    expect(wordsOf('editor-status', rowOf(TERM))).toBe(told);
    expect(valuesOf('term')).toEqual(['Translation: the same: Set by a human']);
  });

  test('tells how many lines it touches, with a link to them, until another form is opened', async () => {
    const { held } = await served();
    held.lines = 3;
    await press(TERM, 'Edit');
    await type(TERM, 'target', 'by hand');

    await press(TERM, 'Save');

    const told = rowOf(TERM).querySelectorAll('[data-probe=editor-status] p');
    expect([...told].map(words)).toEqual(['Saved', '3 lines say or name it']);
    const link = rowOf(TERM).querySelector('[data-probe=editor-status] a');
    expect(link?.getAttribute('href')).toBe(`/projects/${PROJECT_ID}/facts/changes/2`);
    await press(CARD, 'Edit');
    expect(wordsOf('editor-status', rowOf(TERM))).toBeNull();
  });

  test('says that it saves, and takes nothing until the answer', async () => {
    const { edits, routes, ownSave } = await served();
    const gate = Promise.withResolvers<void>();
    routes.save = async (call) => {
      await gate.promise;
      return ownSave(call);
    };
    await press(CARD, 'Edit');
    await type(CARD, 'name', 'by hand');

    await press(CARD, 'Save');
    await press(CARD, 'Save');
    await press(CARD, 'Cancel');
    await press(TERM, 'Edit');

    expect(wordsOf('editor-status', rowOf(CARD))).toBe('Saving');
    expect(formFields(CARD).every((field) => field.matches(':disabled, [readonly]'))).toBe(true);
    expect(formFields(TERM)).toEqual([]);
    expect(edits()).toHaveLength(1);
    gate.resolve();
    await settle();
    expect(wordsOf('editor-status', rowOf(CARD))).toBe('Saved');
  });

  test('whose facts could not be read again shows what was saved, and that the rest may be old', async () => {
    const { routes, ownRead } = await served();
    await press(TERM, 'Edit');
    await type(TERM, 'target', 'by hand');
    routes.read = () => refusal(500, 'server.unexpected');

    await press(TERM, 'Save');

    expect(valuesOf('term')[0]).toBe('Translation: by hand: Set by a human');
    expect(wordsOf('editor-status', rowOf(TERM))).toBe('Saved');
    expect(alertLines()).toEqual([
      'What is shown may be out of date',
      'The data service ran into an error',
    ]);
    routes.read = ownRead;
    await pressRetry();
    expect(alertLines()).toEqual([]);
  });

  test('goes to its end when the page is left', async () => {
    const { held } = await served();
    await press(TERM, 'Edit');
    await type(TERM, 'target', 'by hand');

    button(TERM, 'Save')?.click();
    await takeAway();
    await settle();

    expect(held.answer.terms[0]?.target).toBe('by hand');
  });
});

describe('the mark of a role', () => {
  const fieldNames = () => formFields(CARD).map(({ name }) => name);

  test('takes the gender out of the form and the card, and its lines are told', async () => {
    const { edits, held } = await served();
    held.lines = 3;
    await press(CARD, 'Edit');

    await turn(CARD, 'isRole');
    expect(fieldNames()).toEqual(['name', 'isRole', 'manner', 'note', 'description']);
    expect(document.activeElement).toBe(formFields(CARD)[1]);
    await press(CARD, 'Save');

    expect(edits()).toEqual([
      {
        path: `/characters/${CARD}`,
        body: { language: 'pt-BR', set: { isRole: true, gender: null } },
      },
    ]);
    expect(valuesOf('character')).toEqual([
      'Name: name 1: From a model',
      'A role, not one person: Yes: Set by a human',
      'Manner of speech: short sentences: Set by a human',
    ]);
    const told = rowOf(CARD).querySelectorAll('[data-probe=editor-status] p');
    expect([...told].map(words)).toEqual(['Saved', '3 lines say or name it']);
  });

  test('is sent alone for a card without a gender, also after one was chosen', async () => {
    const { edits } = await served(answerOf({ characters: [characterOf(1)] }));
    await press(CARD, 'Edit');
    await type(CARD, 'gender', 'female');
    await turn(CARD, 'isRole');

    await press(CARD, 'Save');

    expect(edits()[0]?.body).toEqual({ language: 'pt-BR', set: { isRole: true } });
  });

  test('that was set and taken off again leaves the card as it was', async () => {
    const { edits } = await served();
    await press(CARD, 'Edit');
    await turn(CARD, 'isRole');
    await turn(CARD, 'isRole');
    expect(fieldNames()).toContain('gender');

    await press(CARD, 'Save');

    expect(edits()).toEqual([]);
    expect(wordsOf('editor-status', rowOf(CARD))).toBe('Nothing was changed');
  });

  test('is taken off with the gender the card gets in its place', async () => {
    const role = characterOf(1, { isRole: true, humanFields: ['isRole'] });
    const { edits } = await served(answerOf({ characters: [role] }));
    await press(CARD, 'Edit');
    expect(fieldNames()).not.toContain('gender');
    await turn(CARD, 'isRole');
    await type(CARD, 'gender', 'male');

    await press(CARD, 'Save');

    expect(edits()[0]?.body).toEqual({
      language: 'pt-BR',
      set: { isRole: false, gender: 'male' },
    });
    expect(valuesOf('character')).toEqual([
      'Name: name 1: From a model',
      'A role, not one person: No: Set by a human',
      'Gender: Male: Set by a human',
    ]);
  });
});

describe('an edit that was not saved', () => {
  test('for a text the program does not keep says so under its field', async () => {
    const { routes } = await served();
    routes.save = () =>
      refusal(422, 'request.invalid', {
        on: 'body',
        issues: [{ path: 'set.manner', message: 'Too big' }],
      });
    await press(CARD, 'Edit');
    await type(CARD, 'manner', 'a'.repeat(FACT_TEXT_MAX_CHARACTERS + 1));
    await type(CARD, 'name', 'by hand');

    await press(CARD, 'Save');

    const told = rowOf(CARD).querySelector('[data-probe=field-refused]');
    expect(words(told)).toBe('This text is too long or holds a character Mythori cannot keep');
    expect(told?.previousElementSibling?.contains(formFields(CARD)[3] ?? null)).toBe(true);
    expect(rowOf(CARD).querySelectorAll('[role=alert]')).toHaveLength(1);
    expect(formFields(CARD)[0]?.value).toBe('by hand');
  });

  test.each([
    {
      name: 'because the facts are held',
      answer: () => refusal(409, 'facts.busy'),
      told: ['Another change of the facts is being written. Try again.'],
    },
    {
      name: 'because the fact is gone',
      answer: () => refusal(404, 'fact.not_found'),
      told: ['This fact is no longer in the project'],
    },
    {
      name: 'because the backend refused it',
      answer: () => refusal(500, 'server.unexpected'),
      told: ['The change was not saved', 'The data service ran into an error'],
    },
    {
      name: 'as far as the page knows, when no answer came',
      answer: () => Promise.reject(new TypeError('fetch failed')),
      told: ['The change may not have been saved', 'No connection to the data service'],
    },
  ])('$name keeps the form, says why, and can be saved again', async ({ answer, told }) => {
    const { routes, ownSave } = await served();
    routes.save = answer;
    await press(TERM, 'Edit');
    await type(TERM, 'target', 'by hand');

    await press(TERM, 'Save');

    expect(alertLines(rowOf(TERM))).toEqual(told);
    expect(formFields(TERM)[0]?.value).toBe('by hand');
    expect(valuesOf('term')[0]).toBe('Translation: term 2: From a model');
    routes.save = ownSave;
    await press(TERM, 'Save');
    expect(valuesOf('term')[0]).toBe('Translation: by hand: Set by a human');
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text of the forms is of its script',
  async (language) => {
    const { routes, ownSave } = await served();
    setLocale(language);
    await settle();
    // "Edit" while the form is closed, "Save" while it is open.
    const first = (id: string) =>
      rowOf(id).querySelector<HTMLButtonElement>('button:not([data-probe=confirm-value])');
    const pressFirst = async (id: string): Promise<void> => {
      first(id)?.click();
      await settle();
    };
    const texts: (string | null)[] = [words(first(CARD))];
    const status = () => wordsOf('editor-status', rowOf(CARD));
    await pressFirst(CARD);
    texts.push(...[...rowOf(CARD).querySelectorAll('button, option')].map(words));
    await pressFirst(CARD);
    texts.push(status());
    await type(CARD, 'name', 'A');
    await pressFirst(TERM);
    texts.push(...alertLines());
    const answers = [
      refusal(409, 'facts.busy'),
      refusal(404, 'fact.not_found'),
      refusal(422, 'request.invalid', { on: 'body', issues: [{ path: 'set.name', message: '' }] }),
      refusal(500, 'server.unexpected'),
    ];
    for (const answer of answers) {
      routes.save = () => answer;
      await pressFirst(CARD);
      texts.push(...alertLines());
    }
    const lost = Promise.withResolvers<Response>();
    routes.save = () => lost.promise;
    await pressFirst(CARD);
    texts.push(status());
    lost.reject(new TypeError('fetch failed'));
    await settle();
    texts.push(...alertLines());
    routes.save = ownSave;
    routes.read = () => refusal(500, 'server.unexpected');
    await pressFirst(CARD);
    texts.push(status(), ...alertLines());
    await pressFirst(FORM);
    await type(FORM, 'form', '');
    await pressFirst(FORM);
    texts.push(words(rowOf(FORM).querySelector('dd')));

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
