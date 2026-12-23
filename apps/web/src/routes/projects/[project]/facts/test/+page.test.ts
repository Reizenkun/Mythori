// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../lib/test/languages/is-in-script.ts';
import { load } from '../+page.ts';
import { addressOf, answerOf, characterOf, factId, PROJECT_ID, termOf } from './fakes/facts.ts';
import { opened, openedWith, settle, takeAway } from './fakes/facts-page.svelte.ts';
import { alertLines, pressRetry, retry, rows, words, wordsOf } from './fakes/on-screen.ts';

const OTHER_ID = '019a4d6e-2f00-7000-8000-000000000002';

function headings(): (string | null)[] {
  return [...document.querySelectorAll('h2')].map(words);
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

test('names the window after itself and leads back to the project', async () => {
  document.title = 'another page';

  await opened();

  expect(document.title).toBe('Facts in Mythori');
  expect(words(document.querySelector('h1'))).toBe('Facts');
  const back = document.querySelector('p > a');
  expect(back?.getAttribute('href')).toBe(`/projects/${PROJECT_ID}`);
  expect(words(back)).toBe('Back to the project');
});

test("asks for the project's facts once and says so while they are read", async () => {
  const { calls, give } = await opened();

  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `GET http://127.0.0.1:4100/api/projects/${PROJECT_ID}/facts`,
  ]);
  expect(wordsOf('facts-status')).toBe('Reading the facts');
  await give(0, answerOf({ characters: [characterOf(1)] }));

  expect(wordsOf('facts-status')).toBe('');
  expect(wordsOf('project-name')).toBe('First game');
});

describe('a character', () => {
  test('is shown with every value and who set it', async () => {
    const full = characterOf(1, {
      aliases: ['nickname', 'title'],
      gender: 'female',
      manner: 'short sentences',
      note: 'never shortened',
      description: 'the older sister',
      humanFields: ['gender', 'note'],
    });

    await openedWith(answerOf({ characters: [full] }));

    expect(rows('character')).toEqual([
      {
        head: ['original name 1', 'Other names in the original: nickname, title'],
        values: [
          'Name: name 1: From a model',
          'Gender: Female: Set by a human',
          'Manner of speech: short sentences: From a model',
          'Note to the translator: never shortened: Set by a human',
          'Description: the older sister: From a model',
        ],
      },
    ]);
  });

  test('of whom nobody has said more shows only what is missing, set by nobody', async () => {
    await openedWith(answerOf({ characters: [characterOf(1, { name: null })] }));

    expect(rows('character')[0]?.values).toEqual(['Name: No translation yet', 'Gender: Not known']);
  });

  test('whose values a human left empty says that he did', async () => {
    const emptied = characterOf(1, { humanFields: ['gender', 'description'] });

    await openedWith(answerOf({ characters: [emptied] }));

    expect(rows('character')[0]?.values).toEqual([
      'Name: name 1: From a model',
      'Gender: Left empty: Set by a human',
      'Description: Left empty: Set by a human',
    ]);
  });

  test('that is a role says so and who said it, and tells of no gender', async () => {
    const roles = [
      characterOf(1, { isRole: true, humanFields: ['isRole', 'gender'] }),
      characterOf(2, { isRole: true }),
    ];

    await openedWith(answerOf({ characters: roles }));

    expect(rows('character').map(({ values }) => values)).toEqual([
      ['Name: name 1: From a model', 'A role, not one person: Yes: Set by a human'],
      ['Name: name 2: From a model', 'A role, not one person: Yes: From a model'],
    ]);
  });

  test('that a human said is no role says so, and its gender is told', async () => {
    const person = characterOf(1, { humanFields: ['isRole'] });

    await openedWith(answerOf({ characters: [person] }));

    expect(rows('character')[0]?.values).toEqual([
      'Name: name 1: From a model',
      'A role, not one person: No: Set by a human',
      'Gender: Not known',
    ]);
  });

  test('who speaks no line is marked', async () => {
    const silent = characterOf(2, { isSpeaker: false });

    await openedWith(answerOf({ characters: [characterOf(1), silent] }));

    expect(rows('character').map(({ head }) => head)).toEqual([
      ['original name 1'],
      ['original name 2', 'Speaks no line'],
    ]);
  });

  test.each([
    ['male', 'Male'],
    ['other', 'Other'],
    ['not_shown', 'The game does not show it'],
  ] as const)('of the gender %s is told as "%s"', async (gender, told) => {
    await openedWith(answerOf({ characters: [characterOf(1, { gender })] }));

    expect(rows('character')[0]?.values[1]).toBe(`Gender: ${told}: From a model`);
  });
});

describe('a term', () => {
  test('is shown with its translation, its kind, its note and who set them', async () => {
    const terms = [
      termOf(1, { termKind: 'place', note: 'a town', humanFields: ['target'] }),
      termOf(2, { termKind: 'item', target: null, humanFields: ['termKind'] }),
      termOf(3, { note: 'as it sounds', humanFields: ['termKind', 'note'] }),
      termOf(4),
    ];

    await openedWith(answerOf({ terms }));

    expect(rows('term')).toEqual([
      {
        head: ['original term 1'],
        values: [
          'Translation: term 1: Set by a human',
          'What it names: Place: From a model',
          'Note to the translator: a town: From a model',
        ],
      },
      {
        head: ['original term 2'],
        values: ['Translation: No translation yet', 'What it names: Item: Set by a human'],
      },
      {
        head: ['original term 3'],
        values: [
          'Translation: term 3: From a model',
          'What it names: Left empty: Set by a human',
          'Note to the translator: as it sounds: Set by a human',
        ],
      },
      { head: ['original term 4'], values: ['Translation: term 4: From a model'] },
    ]);
  });

  test('is told by what it names', async () => {
    const kinds = ['person', 'item', 'ability', 'organization', 'other'] as const;

    await openedWith(
      answerOf({ terms: kinds.map((termKind, index) => termOf(index, { termKind })) }),
    );

    expect(rows('term').map(({ values }) => values[1])).toEqual([
      'What it names: Person: From a model',
      'What it names: Item: From a model',
      'What it names: Ability: From a model',
      'What it names: Organization: From a model',
      'What it names: Something else: From a model',
    ]);
  });
});

describe('a form of address', () => {
  test('is shown with its speaker, by both names, and who set it', async () => {
    const characters = [characterOf(1), characterOf(2, { name: null })];
    const addresses = [
      addressOf(
        11,
        { speakerId: factId(1), sourceName: 'original name 1' },
        { humanFields: ['form'] },
      ),
      addressOf(12, { speakerId: factId(2), sourceName: 'original name 2' }, { form: null }),
    ];

    await openedWith(answerOf({ characters, addresses }));

    expect(rows('address')).toEqual([
      {
        head: ['original name 1', 'name 1'],
        values: ['Form of address: form 11: Set by a human'],
      },
      { head: ['original name 2'], values: ['Form of address: Not set yet'] },
    ]);
  });

  test('that a human left empty is told as one the voice does not keep', async () => {
    const none = addressOf(1, { lineKind: 'system' }, { form: null, humanFields: ['form'] });

    await openedWith(answerOf({ addresses: [none] }));

    expect(rows('address')[0]?.values).toEqual(['Form of address: No fixed form: Set by a human']);
  });

  test('of lines nobody speaks is told by their kind', async () => {
    const kinds = ['dialogue', 'narration', 'choice', 'name', 'system'] as const;

    await openedWith(
      answerOf({ addresses: kinds.map((lineKind, index) => addressOf(index, { lineKind })) }),
    );

    expect(rows('address').map(({ head }) => head)).toEqual([
      ['Dialogue without a speaker'],
      ['Narration'],
      ['Choices'],
      ['Names'],
      ['System text'],
    ]);
  });
});

test('the original and the translation are marked with their languages', async () => {
  const speaker = { speakerId: factId(1), sourceName: 'original name 1' };

  await openedWith(
    answerOf({
      characters: [characterOf(1)],
      terms: [termOf(2, { target: null })],
      addresses: [addressOf(3, speaker)],
    }),
  );

  const marked = (language: string) =>
    [...document.querySelectorAll(`[lang=${language}]`)].map(words);
  expect(marked('ja')).toEqual(['original name 1', 'original term 2', 'original name 1']);
  expect(marked('pt-BR')).toEqual(['name 1', 'name 1', 'form 3']);
});

test('hundreds of facts are shown whole, with links to where each kind begins', async () => {
  const characters = Array.from({ length: 392 }, (_, index) => characterOf(index));
  const terms = Array.from({ length: 487 }, (_, index) => termOf(1_000 + index));

  await openedWith(answerOf({ characters, terms }));

  expect(rows('character')).toHaveLength(392);
  expect(rows('term')).toHaveLength(487);
  expect(rows('term').at(-1)?.head).toEqual(['original term 1486']);
  const heads = ['Characters: 392', 'Terms: 487', 'Forms of address: 0', 'Corrections'];
  expect(headings()).toEqual(heads);
  const links = [...document.querySelectorAll('[data-probe=facts-contents] a')];
  expect(links.map(words)).toEqual(heads);
  expect(
    links.map((link) => words(document.querySelector(link.getAttribute('href') ?? ''))),
  ).toEqual(heads);
});

test('a project without facts says so', async () => {
  await openedWith(answerOf({ version: 0 }));

  expect(wordsOf('project-name')).toBe('First game');
  expect(wordsOf('facts-none')).toBe('This project has no facts yet');
  expect(headings()).toEqual([]);
});

describe('facts that did not come', () => {
  test('of a project that is not in the database say so, and can be asked for again', async () => {
    const { calls, refuse } = await opened();

    await refuse(0, 404, 'project.not_found');

    expect(alertLines()).toEqual(['This project is not in the database']);
    expect(words(retry())).toBe('Try again');
    await pressRetry();
    expect(calls).toHaveLength(2);
  });

  test('are told with the reason, and "Try again" brings them', async () => {
    const { give, refuse } = await opened();
    await refuse(0, 500, 'server.unexpected');
    expect(wordsOf('facts-status')).toBe('');
    expect(alertLines()).toEqual(['The facts did not load', 'The data service ran into an error']);

    await pressRetry();
    expect(wordsOf('facts-status')).toBe('Reading the facts');
    await give(1, answerOf({ characters: [characterOf(1)] }));

    expect(rows('character')).toHaveLength(1);
    expect(retry()).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });
});

test('the page of another project drops the reading of the first', async () => {
  const { calls, give, props } = await opened();
  const other = answerOf();

  props.data = { projectId: OTHER_ID };
  await settle();
  expect(calls[0]?.signal.aborted).toBe(true);
  expect(calls[1]?.url).toBe(`http://127.0.0.1:4100/api/projects/${OTHER_ID}/facts`);
  await give(1, { ...other, project: { ...other.project, id: OTHER_ID, name: 'Second game' } });
  await give(0, answerOf());

  expect(calls).toHaveLength(2);
  expect(wordsOf('project-name')).toBe('Second game');
});

test('a page taken away ends its request', async () => {
  const { calls } = await opened();

  await takeAway();

  expect(calls[0]?.signal.aborted).toBe(true);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text is of its script',
  async (language) => {
    setLocale(language);

    const { give, refuse } = await opened();
    const texts = [
      document.title,
      words(document.querySelector('h1')),
      words(document.querySelector('p > a')),
      wordsOf('facts-status'),
    ];
    await refuse(0, 404, 'project.not_found');
    texts.push(...alertLines());
    await pressRetry();
    await refuse(1, 500, 'server.unexpected');
    texts.push(alertLines()[0] ?? null);
    await pressRetry();
    await give(2, answerOf());
    texts.push(wordsOf('facts-none'));
    await takeAway();
    await openedWith(
      answerOf({
        characters: [
          characterOf(1, {
            sourceName: '',
            aliases: ['A'],
            isSpeaker: false,
            manner: 'A',
            note: 'A',
            humanFields: ['description', 'manner'],
          }),
          characterOf(2, { sourceName: '', name: null, gender: 'not_shown' }),
          characterOf(5, { sourceName: '', isRole: true }),
        ],
        terms: [termOf(3, { source: '', termKind: 'item', target: null })],
        addresses: [addressOf(4, { lineKind: 'narration' }, { form: null })],
      }),
    );
    texts.push(...headings());
    for (const kind of ['character', 'term', 'address'] as const) {
      const shown = rows(kind);
      texts.push(...shown.flatMap(({ head }) => head.filter((text) => text !== '')));
    }
    texts.push(...[...document.querySelectorAll('dt')].map(words));
    texts.push(...[...document.querySelectorAll('dd')].map(words).filter(isWritten));

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);

// Not one of the values the test gave the facts.
function isWritten(text: string | null): boolean {
  return text !== 'A' && !/^name \d+$/.test(text ?? '');
}
