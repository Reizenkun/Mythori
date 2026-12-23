// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { backend, heldBack, refusal } from '../fakes/backend.ts';
import { bearerRow, formRow, idOf, PROJECT_ID } from '../fakes/decisions.ts';
import { settle, show, takeAway } from '../fakes/decisions-page.svelte.ts';
import {
  alertLines,
  control,
  fieldAbout,
  fieldsAbout,
  give,
  groupOf,
  groups,
  press,
  rowAbout,
  save,
  saveButton,
  statusLines,
  subjects,
  turn,
  words,
  wordsOf,
} from '../fakes/on-screen.ts';

const ONE = 'original title 1';
const TWO = 'original title 2';

/** The page with these decisions, their group open. */
async function opened(question: 'term_bearer' | 'term_form', given: Parameters<typeof backend>[0]) {
  const made = backend(given);
  await show();
  await turn(question);
  return made;
}

/** The names of the fields of the answer about a title. */
function fieldNames(name: string): string[] {
  return fieldsAbout(name).map((field) => field.name);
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

test('the questions about titles are told in words, those of a language with its name', async () => {
  backend({ rows: [bearerRow(1), formRow(1), formRow(2)] });

  await show();

  expect(groups().map(([question, count]) => [question, count])).toEqual([
    ['Words for people that are said of nobody yet', 'Questions: 1'],
    [
      'Words for people without a form for the gender they are said of (Brazilian Portuguese)',
      'Questions: 2',
    ],
  ]);
});

test('a title said of nobody is shown with its translation, and leads to its row of the facts', async () => {
  await opened('term_bearer', { rows: [bearerRow(1)] });

  const row = rowAbout(ONE);
  expect(wordsOf('translated-name', row)).toBe('title 1');
  expect([...row.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
    `/projects/${PROJECT_ID}/facts#fact-${idOf(1)}`,
  ]);
});

describe('"Not one of the characters" for whom a title is said of', () => {
  test('is sent by one press in the first language, and the question leaves', async () => {
    const { answers } = await opened('term_bearer', {
      targetLanguages: ['pt-BR', 'ko'],
      rows: [bearerRow(1), bearerRow(2)],
    });

    await save(ONE);

    expect(answers()).toEqual([{ id: idOf(1), body: { language: 'pt-BR', set: { bearers: [] } } }]);
    expect(subjects('term_bearer')).toEqual([TWO]);
    expect(groups()[0]).toContain('Questions: 1');
    expect(document.activeElement).toBe(saveButton(TWO));
    expect(statusLines()).toEqual([
      'Your answers are saved. Check again to see if they raise new questions.',
    ]);
  });

  test('is named after its title', async () => {
    await opened('term_bearer', { rows: [bearerRow(1)] });

    const ids = saveButton(ONE)?.getAttribute('aria-labelledby')?.split(' ') ?? [];

    expect(ids.map((id) => words(document.getElementById(id)))).toEqual([
      ONE,
      'Not one of the characters',
    ]);
  });

  test('sends nothing about another title until the answer', async () => {
    const { answers, routes, ownSave } = await opened('term_bearer', {
      rows: [bearerRow(1), bearerRow(2)],
    });
    const { route, release } = heldBack(ownSave);
    routes.save = route;
    await save(ONE);
    expect(wordsOf('answer-status', rowAbout(ONE))).toBe('Saving');

    await save(TWO);

    expect(answers()).toHaveLength(1);
    release();
    await settle();
    expect(subjects('term_bearer')).toEqual([TWO]);
  });

  test.each([
    {
      name: 'was refused',
      answer: () => refusal(500, 'server.unexpected'),
      told: ['The change was not saved', 'The data service ran into an error'],
    },
    {
      name: 'got no reply',
      answer: () => Promise.reject(new TypeError('fetch failed')),
      told: ['The change may not have been saved', 'No connection to the data service'],
    },
  ])('that $name keeps the question, with the reason', async ({ answer, told }) => {
    const { routes } = await opened('term_bearer', { rows: [bearerRow(1)] });
    routes.save = answer;

    await save(ONE);

    expect(subjects('term_bearer')).toEqual([ONE]);
    expect(alertLines(rowAbout(ONE))).toEqual(told);
  });
});

describe('the answer about the forms of a title', () => {
  test('takes one form for each gender it misses, and shows whom it is said of', async () => {
    await opened('term_form', {
      rows: [
        formRow(1, {
          bearers: [
            { characterId: idOf(1), sourceName: 'original name 1', gender: 'female' },
            { characterId: idOf(2), sourceName: 'original name 2', gender: null },
          ],
          missingForms: ['female'],
        }),
        formRow(2),
      ],
    });

    const bearers = [...rowAbout(ONE).querySelectorAll('[data-probe=bearers] li')];
    expect(bearers.map((bearer) => [...bearer.children].map(words))).toEqual([
      ['original name 1', 'Female'],
      ['original name 2', 'The gender is not known'],
    ]);
    expect(fieldNames(ONE)).toEqual(['forms.female']);
    expect(fieldNames(TWO)).toEqual(['forms.male', 'forms.female']);
    const nameOf = (element: Element | null) =>
      element
        ?.getAttribute('aria-labelledby')
        ?.split(' ')
        .map((id) => words(document.getElementById(id)));
    expect(nameOf(fieldAbout(TWO, 'forms.female'))).toEqual([TWO, 'Translation for a woman']);
    expect(fieldAbout(TWO)?.getAttribute('lang')).toBe('pt-BR');
  });

  test('is saved in the language of its question, and the question leaves', async () => {
    const { answers } = await opened('term_form', {
      targetLanguages: ['pt-BR', 'ko'],
      rows: [formRow(1, {}, 'ko'), formRow(2, {}, 'ko')],
    });
    await give(ONE, 'for him', 'forms.male');
    await give(ONE, 'for her', 'forms.female');

    await save(ONE);

    const set = { forms: { male: 'for him', female: 'for her' } };
    expect(answers()).toEqual([{ id: idOf(1), body: { language: 'ko', set } }]);
    expect(subjects('term_form')).toEqual([TWO]);
    expect(document.activeElement).toBe(fieldAbout(TWO));
    expect(statusLines()).toEqual([
      'Your answers are saved. Check again to see if they raise new questions.',
    ]);
  });

  test('that gives one form of two leaves the question for the other', async () => {
    const { answers, routes, ownRows } = await opened('term_form', { rows: [formRow(1)] });
    const { route, release } = heldBack(ownRows);
    routes.rows = route;
    await give(ONE, 'for her', 'forms.female');

    await save(ONE);

    expect(answers()[0]?.body).toEqual({
      language: 'pt-BR',
      set: { forms: { female: 'for her' } },
    });
    // Not taken off the list before the list is read again.
    expect(subjects('term_form')).toEqual([ONE]);
    release();
    await settle();
    expect(fieldNames(ONE)).toEqual(['forms.male']);
    await give(ONE, 'for him');
    await save(ONE);
    expect(answers()[1]?.body).toEqual({ language: 'pt-BR', set: { forms: { male: 'for him' } } });
    expect(groups()).toEqual([]);
  });

  test('is the translation itself by one press, when the title has one', async () => {
    const { answers } = await opened('term_form', {
      rows: [formRow(1, { missingForms: ['male'] }), formRow(2, { target: null })],
    });
    expect(control('same-form', rowAbout(TWO))).toBeNull();

    await press('same-form', rowAbout(ONE));

    expect(fieldAbout(ONE)?.value).toBe('title 1');
    expect(answers()).toEqual([]);
    await save(ONE);
    expect(answers()[0]?.body).toEqual({ language: 'pt-BR', set: { forms: { male: 'title 1' } } });
  });

  test('that is blank sends nothing and says so', async () => {
    const { answers } = await opened('term_form', { rows: [formRow(1)] });
    await give(ONE, ' ');

    await save(ONE);

    expect(answers()).toEqual([]);
    expect(wordsOf('answer-status', rowAbout(ONE))).toBe('Give an answer first');
  });

  test('that the program does not keep says so under its field', async () => {
    const { routes } = await opened('term_form', { rows: [formRow(1)] });
    const issues = [{ path: 'set.forms.male', message: 'Too big' }];
    routes.save = () => refusal(422, 'request.invalid', { on: 'body', issues });
    await give(ONE, 'for him', 'forms.male');
    await give(ONE, 'for her', 'forms.female');

    await save(ONE);

    const told = [...rowAbout(ONE).querySelectorAll('[data-probe=field-refused]')];
    expect(told.map((element) => element.getAttribute('data-value'))).toEqual(['forms.male']);
    const [refused] = told;
    const isAfter = (element: Element | null): boolean =>
      element !== null &&
      refused !== undefined &&
      (element.compareDocumentPosition(refused) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(isAfter(fieldAbout(ONE, 'forms.male'))).toBe(true);
    expect(isAfter(fieldAbout(ONE, 'forms.female'))).toBe(false);
    expect(fieldAbout(ONE, 'forms.female')?.value).toBe('for her');
  });

  test('that failed keeps what was typed and can be saved again; meanwhile it takes nothing', async () => {
    const { routes, ownSave } = await opened('term_form', {
      rows: [formRow(1, { missingForms: ['male'] })],
    });
    const failing = heldBack(() => Promise.reject(new TypeError('fetch failed')));
    routes.save = failing.route;
    await give(ONE, 'for him');
    await save(ONE);

    await press('same-form', rowAbout(ONE));
    expect(fieldAbout(ONE)?.matches('[readonly]')).toBe(true);
    failing.release();
    await settle();

    expect(alertLines(rowAbout(ONE))).toEqual([
      'The change may not have been saved',
      'No connection to the data service',
    ]);
    expect(fieldAbout(ONE)?.value).toBe('for him');
    routes.save = ownSave;
    await save(ONE);
    expect(groups()).toEqual([]);
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text about a title is of its script',
  async (language) => {
    setLocale(language);
    const bearers = [{ characterId: idOf(1), sourceName: '', gender: null }];
    const missingForms = ['male', 'female', 'other'] as const;
    backend({ rows: [bearerRow(1), formRow(1, { bearers, missingForms: [...missingForms] })] });
    await show();
    await turn('term_bearer');
    await turn('term_form');

    const texts = [
      ...groups().map(([question]) => question ?? null),
      ...[...groupOf('term_bearer').querySelectorAll('li a, li button')].map(words),
      ...[...groupOf('term_form').querySelectorAll('label, button, li li span + span')].map(words),
    ];

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
