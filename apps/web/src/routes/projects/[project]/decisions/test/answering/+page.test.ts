// @vitest-environment happy-dom
import { FACT_TEXT_MAX_CHARACTERS } from '@mythori/shared/schemas/project/facts.ts';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { backend, heldBack, refusal } from '../fakes/backend.ts';
import { genderRow, idOf, nameRow, speakerRow } from '../fakes/decisions.ts';
import { settle, show, takeAway } from '../fakes/decisions-page.svelte.ts';
import {
  alertLines,
  control,
  fieldAbout,
  give,
  groupOf,
  groups,
  headOf,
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

const ONE = 'original name 1';
const TWO = 'original name 2';
const THREE = 'original name 3';

const OWN = 'Your answers are saved. Check again to see if they raise new questions.';
const CHANGED = 'The facts changed after the last check.';

/** The page with these decisions, their group open. */
async function opened(
  question: 'character_gender' | 'character_name' | 'speaker_card',
  given: Parameters<typeof backend>[0],
) {
  const made = backend(given);
  await show();
  await turn(question);
  return made;
}

const threeGenders = () => ({ rows: [genderRow(1), genderRow(2), genderRow(3)] });

beforeEach(() => {
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
});

describe('the answer about a gender', () => {
  test('is one of the genders, or that the character is a role', async () => {
    await opened('character_gender', threeGenders());

    const options = [...rowAbout(ONE).querySelectorAll('option')].map(words);

    expect(options).toEqual([
      'Not known',
      'Male',
      'Female',
      'Other',
      'The game does not show it',
      'A role, not one person',
    ]);
  });

  test.each([
    { answer: 'female', set: { gender: 'female' } },
    { answer: 'not_shown', set: { gender: 'not_shown' } },
    { answer: 'isRole', set: { isRole: true } },
  ])('$answer is saved in the card, and the question leaves', async ({ answer, set }) => {
    const { answers } = await opened('character_gender', {
      ...threeGenders(),
      targetLanguages: ['pt-BR', 'ko'],
    });
    await give(ONE, answer);

    await save(ONE);

    expect(answers()).toEqual([{ id: idOf(1), body: { language: 'pt-BR', set } }]);
    expect(subjects('character_gender')).toEqual([TWO, THREE]);
    expect(groups()[0]).toContain('Questions: 2');
    expect(alertLines()).toEqual([]);
  });
});

describe('the answer about a name', () => {
  test('is saved in the language of its question, and leaves those of other languages', async () => {
    const { answers } = await opened('character_name', {
      targetLanguages: ['pt-BR', 'ko'],
      rows: [nameRow(1, 'ko'), nameRow(2, 'ko'), nameRow(1)],
    });
    await give(ONE, 'Mina');
    expect(fieldAbout(ONE)?.getAttribute('lang')).toBe('ko');

    await save(ONE);

    expect(answers()).toEqual([{ id: idOf(1), body: { language: 'ko', set: { name: 'Mina' } } }]);
    expect(subjects('character_name')).toEqual([TWO]);
    expect(groups().map(([, count]) => count)).toEqual(['Questions: 1', 'Questions: 1']);
  });

  test('that the program does not keep says so under its field', async () => {
    const { routes, ownSave } = await opened('character_name', { rows: [nameRow(1)] });
    routes.save = () =>
      refusal(422, 'request.invalid', {
        on: 'body',
        issues: [{ path: 'set.name', message: 'Too big' }],
      });
    const long = 'a'.repeat(FACT_TEXT_MAX_CHARACTERS);
    await give(ONE, long);

    await save(ONE);

    const told = rowAbout(ONE).querySelector('[data-probe=field-refused]');
    expect(words(told)).toBe('This text is too long or holds a character Mythori cannot keep');
    expect(told?.previousElementSibling?.contains(fieldAbout(ONE))).toBe(true);
    expect(fieldAbout(ONE)?.value).toBe(long);
    routes.save = ownSave;
    await give(ONE, 'Mina');
    await save(ONE);
    expect(groups()).toEqual([]);
  });
});

test('the field and the button of each answer are named after whom they are about', async () => {
  await opened('character_gender', { rows: [genderRow(1), genderRow(2)] });

  const nameOf = (element: Element | null) =>
    element
      ?.getAttribute('aria-labelledby')
      ?.split(' ')
      .map((id) => words(document.getElementById(id)));

  expect(nameOf(fieldAbout(TWO))).toEqual([TWO, 'Gender']);
  expect(nameOf(saveButton(TWO))).toEqual([TWO, 'Save']);
});

describe('"Save"', () => {
  test.each([
    { question: 'character_gender', rows: [genderRow(1)], text: '' },
    { question: 'character_name', rows: [nameRow(1)], text: ' ' },
  ] as const)('with no answer to $question sends nothing and says so', async (given) => {
    const { answers } = await opened(given.question, { rows: [...given.rows] });
    await give(ONE, given.text);

    await save(ONE);

    expect(answers()).toEqual([]);
    expect(wordsOf('answer-status', rowAbout(ONE))).toBe('Give an answer first');
    expect(alertLines()).toEqual([]);
  });

  test('says that it saves, and until the answer no other one is taken and no check runs', async () => {
    const { routes, ownSave, asked, answers } = await opened('character_gender', threeGenders());
    const { route, release } = heldBack(ownSave);
    routes.save = route;
    await give(ONE, 'male');
    await give(TWO, 'female');

    await save(ONE);
    await save(ONE);
    await save(TWO);
    await press('check');

    expect(wordsOf('answer-status', rowAbout(ONE))).toBe('Saving');
    expect(wordsOf('answer-status', rowAbout(TWO))).toBe('');
    expect(fieldAbout(ONE)?.matches(':disabled')).toBe(true);
    const held = [saveButton(ONE), saveButton(TWO), control('check')];
    expect(held.map((button) => button?.getAttribute('aria-disabled'))).toEqual(
      held.map(() => 'true'),
    );
    expect(answers()).toHaveLength(1);
    release();
    await settle();
    expect(asked().filter((call) => call.startsWith('POST'))).toEqual([]);
    // What was chosen in the other row is still there, and can be saved now.
    expect(fieldAbout(TWO)?.value).toBe('female');
    await save(TWO);
    expect(answers()).toHaveLength(2);
  });

  test('sends nothing while the facts are checked', async () => {
    const { routes, ownCheck, answers } = await opened('character_gender', threeGenders());
    const { route, release } = heldBack(ownCheck);
    routes.check = route;
    await give(ONE, 'male');
    await press('check');

    await save(ONE);

    expect(answers()).toEqual([]);
    release();
    await settle();
    expect(fieldAbout(ONE)?.value).toBe('male');
  });

  test('goes to its end when the page is left', async () => {
    const { held } = await opened('character_gender', threeGenders());
    await give(ONE, 'male');

    saveButton(ONE)?.click();
    await takeAway();
    await settle();

    expect(held.rows).toHaveLength(2);
  });
});

describe('the focus of an answer that was saved', () => {
  test('goes to the next question, from the last one to its group, then to the check', async () => {
    const { routes, ownRead } = await opened('character_gender', {
      rows: [genderRow(1), genderRow(2)],
    });
    await give(ONE, 'male');
    await save(ONE);
    expect(document.activeElement).toBe(fieldAbout(TWO));
    await give(TWO, 'female');
    const { route, release } = heldBack(ownRead);
    routes.read = route;

    await save(TWO);
    expect(document.activeElement).toBe(headOf('character_gender'));
    release();
    await settle();

    expect(groups()).toEqual([]);
    expect(document.activeElement).toBe(control('check'));
  });
});

describe('what the page says of the facts after answers', () => {
  test('is that they are saved, and that a check may raise new questions', async () => {
    const { held } = await opened('character_gender', threeGenders());
    expect(statusLines()).toEqual([]);
    await give(ONE, 'male');
    await save(ONE);
    expect(statusLines()).toEqual([OWN]);
    await give(TWO, 'male');
    await save(TWO);
    expect(statusLines()).toEqual([OWN]);
    held.raised = [speakerRow(1)];

    await press('check');

    expect(statusLines()).toEqual(['The facts are checked. New questions: 1']);
    expect(groups().map(([question]) => question)).toEqual([
      'Speakers who are not among the characters',
      'Characters whose gender is not known',
    ]);
  });

  test('is the same for the answers after a check of facts somebody else had changed', async () => {
    await opened('character_gender', { ...threeGenders(), factsVersion: 9 });
    expect(statusLines()).toEqual([CHANGED]);
    await press('check');
    await give(ONE, 'male');

    await save(ONE);

    expect(statusLines()).toEqual([OWN]);
  });

  test('is that nothing is left, but not that nothing is missing', async () => {
    await opened('character_gender', { rows: [genderRow(1)] });
    await give(ONE, 'male');

    await save(ONE);

    expect(statusLines()).toEqual([OWN, 'No questions are left from the last check.']);
  });

  test('is that they changed when a save tells of more than its own change', async () => {
    const { held } = await opened('character_gender', threeGenders());
    held.factsVersion = 7;
    await give(ONE, 'male');

    await save(ONE);

    expect(statusLines()).toEqual([CHANGED]);
    await give(TWO, 'male');
    await save(TWO);
    expect(statusLines()).toEqual([CHANGED]);
  });

  test('is that they changed when a reading shows a change this page did not make', async () => {
    const { held, routes, ownSave } = await opened('character_gender', threeGenders());
    routes.save = (call) => {
      const answer = ownSave(call);
      held.factsVersion += 1;
      return answer;
    };
    await give(ONE, 'male');

    await save(ONE);

    expect(statusLines()).toEqual([CHANGED]);
  });

  test('is not taken from a reading that saw an answer before its own reply came', async () => {
    const { routes, ownRead, ownSave } = await opened('character_gender', threeGenders());
    const reading = heldBack(ownRead);
    routes.read = reading.route;
    await give(ONE, 'male');
    await save(ONE);
    const reply = Promise.withResolvers<void>();
    routes.save = async (call) => {
      const answer = await ownSave(call);
      await reply.promise;
      return answer;
    };
    await give(TWO, 'male');
    await save(TWO);

    reading.release();
    await settle();
    reply.resolve();
    await settle();

    expect(statusLines()).toEqual([OWN]);
    expect(subjects('character_gender')).toEqual([THREE]);
  });

  test('does not change with an answer the card held already', async () => {
    const { held, routes } = await opened('character_gender', threeGenders());
    routes.save = () => {
      held.rows = held.rows.slice(1);
      return Response.json({ version: null, lines: 0 });
    };
    await give(ONE, 'male');

    await save(ONE);

    expect(statusLines()).toEqual([]);
    expect(subjects('character_gender')).toEqual([TWO, THREE]);
  });
});

describe('an answer that was not saved', () => {
  test.each([
    {
      name: 'because the facts are held',
      answer: () => refusal(409, 'facts.busy'),
      told: ['Another change of the facts is being written. Try again.'],
    },
    {
      name: 'because the character is gone',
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
  ])('$name keeps the field, says why, and can be saved again', async ({ answer, told }) => {
    const { routes, ownSave } = await opened('character_name', { rows: [nameRow(1), nameRow(2)] });
    routes.save = answer;
    await give(ONE, 'Mina');

    await save(ONE);

    expect(alertLines(rowAbout(ONE))).toEqual(told);
    expect(alertLines()).toEqual(told);
    expect(fieldAbout(ONE)?.value).toBe('Mina');
    expect(document.activeElement).toBe(saveButton(ONE));
    routes.save = ownSave;
    await save(ONE);
    expect(subjects('character_name')).toEqual([TWO]);
    expect(alertLines()).toEqual([]);
  });

  test('because the decision was closed elsewhere leaves the list', async () => {
    const { held, routes } = await opened('character_gender', threeGenders());
    routes.save = () => {
      // Another answer made the card a role: it takes no gender.
      Object.assign(held, { rows: held.rows.slice(1), factsVersion: 6 });
      return refusal(422, 'request.invalid', {
        on: 'body',
        issues: [{ path: 'set', message: '' }],
      });
    };
    await give(ONE, 'male');

    await save(ONE);

    expect(subjects('character_gender')).toEqual([TWO, THREE]);
    expect(statusLines()).toEqual([CHANGED]);
    expect(document.activeElement).toBe(fieldAbout(TWO));
  });
});

test('a decision closed elsewhere leaves the list after the next answer', async () => {
  const { held } = await opened('character_gender', threeGenders());
  held.rows = [genderRow(1), genderRow(3)];
  await give(ONE, 'male');

  await save(ONE);

  expect(subjects('character_gender')).toEqual([THREE]);
});

test('an answer is off its list also when the groups cannot be read again', async () => {
  const { routes, ownRead } = await opened('character_gender', threeGenders());
  routes.read = () => refusal(500, 'server.unexpected');
  await give(ONE, 'male');

  await save(ONE);

  expect(subjects('character_gender')).toEqual([TWO, THREE]);
  expect(statusLines()).toEqual([OWN]);
  expect(alertLines()[0]).toBe('What is shown may be out of date');
  routes.read = ownRead;
  await press('read-again');
  expect(alertLines()).toEqual([]);
  expect(statusLines()).toEqual([OWN]);
  expect(groups()[0]).toContain('Questions: 2');
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text of an answer is of its script',
  async (language) => {
    setLocale(language);
    const { routes, ownSave } = await opened('character_gender', threeGenders());
    await turn('character_gender');
    const status = () => wordsOf('answer-status', rowAbout(ONE));
    const texts = [...rowAbout(ONE).querySelectorAll('option, label > span')].map(words);
    texts.push(words(saveButton(ONE)));
    await save(ONE);
    texts.push(status());
    await give(ONE, 'male');
    for (const answer of [
      () =>
        refusal(422, 'request.invalid', { issues: [{ path: 'set.gender', message: 'refused' }] }),
      () => refusal(409, 'facts.busy'),
    ]) {
      routes.save = answer;
      await save(ONE);
      texts.push(words(groupOf('character_gender').querySelector('[role=alert]')));
    }
    const { route, release } = heldBack(ownSave);
    routes.save = route;
    await save(ONE);
    texts.push(status());
    release();
    await settle();
    texts.push(...statusLines());

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
