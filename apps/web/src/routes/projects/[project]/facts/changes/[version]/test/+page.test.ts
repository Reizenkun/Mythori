// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../../lib/test/languages/is-in-script.ts';
import { momentText } from '../../../../../../../lib/tools/moments/index.ts';
import { load } from '../+page.ts';
import {
  changeOf,
  idOf,
  lineOf,
  PROJECT_ID,
  refusal,
  settle,
  show,
  takeAway,
} from './fakes/change-page.svelte.ts';

function words(element: Element | null | undefined): string | null {
  return element?.textContent?.trim() ?? null;
}

function wordsOf(name: string): string | null {
  return words(document.querySelector(`[data-probe=${name}]`));
}

function all(selector: string): Element[] {
  return [...document.querySelectorAll(selector)];
}

/** Each fact on the page: its name, and its fields with what they held and hold. */
function facts(): (string | null)[][] {
  return all('[data-probe=changed-fact]').map((fact) =>
    [...fact.querySelectorAll('h2, h3, dd')].map(words),
  );
}

/** Each line on the page: its paragraphs, in order. */
function lines(): (string | null)[][] {
  return all('[data-probe=line]').map((line) => [...line.querySelectorAll('p')].map(words));
}

function counts(): (string | null)[] {
  return all('[data-probe=correction-counts] p').map(words);
}

function alertLines(): (string | null)[] {
  return all('[role=alert] > p').map(words);
}

function hrefOf(name: string): string | null {
  return (
    all('a')
      .find((link) => words(link) === name)
      ?.getAttribute('href') ?? null
  );
}

async function pressRetry(): Promise<void> {
  const retry = document.querySelector<HTMLButtonElement>('[data-probe=read-again]');
  retry?.focus();
  retry?.click();
  await settle();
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

describe('the address of the page', () => {
  test.each([
    ['', 0],
    ['?from=200', 200],
    ['?from=399', 200],
    ['?from=-200', 0],
    ['?from=here', 0],
  ])('with "%s" names the correction and shows its lines from the place %i', (query, from) => {
    const url = new URL(`http://localhost/projects/${PROJECT_ID}/facts/changes/5${query}`);
    const params = { project: PROJECT_ID, version: '5' };
    const event = { params, url } as Parameters<typeof load>[0];

    expect(load(event)).toEqual({ projectId: PROJECT_ID, version: '5', from });
  });
});

describe('a correction', () => {
  test('is shown with what it changed, when, and the three numbers of its lines', async () => {
    const { asked, open } = await show(changeOf(), [lineOf(0)]);

    await open();

    expect(asked()).toEqual(['', '/lines?from=0&to=200']);
    expect(document.title).toBe('Correction in Mythori');
    expect(words(document.querySelector('h1'))).toBe('Correction');
    expect(hrefOf('Back to the facts')).toBe(`/projects/${PROJECT_ID}/facts`);
    expect(wordsOf('project-name')).toBe('First game');
    expect(wordsOf('correction-moment')).toBe(momentText(changeOf().at));
    expect(facts()).toEqual([['original term', 'Translation', 'before', 'after']]);
    expect(hrefOf('original term')).toBe(`/projects/${PROJECT_ID}/facts#fact-${idOf(2)}`);
    expect(counts()).toEqual([
      '3 lines say or name it',
      'Still translated by the earlier facts: 2',
      'Of these, changed last by a human or on his word: 1. A new translation keeps them.',
    ]);
  });

  test('says in how many of its lines several characters bear the title', async () => {
    const { open } = await show(changeOf({ severalBearers: 2 }), []);

    await open();

    expect(counts()).toHaveLength(4);
    expect(counts().at(-1)).toBe('Lines where several characters bear the title: 2');
  });

  test('of two parts of one card names it once, each value in its words', async () => {
    const card = {
      factId: idOf(3),
      fact: 'character',
      label: 'original name',
      sceneId: null,
    } as const;
    const rows = [
      {
        ...card,
        changeId: idOf(4),
        language: null,
        before: { gender: null },
        after: { gender: 'not_shown' },
      },
      { ...card, changeId: idOf(5), language: 'pt-BR', before: null, after: { name: 'Mina' } },
    ];
    const { open } = await show(changeOf({ rows }), []);

    await open();

    expect(facts()).toEqual([
      ['original name', 'Gender', 'Empty', 'The game does not show it', 'Name', 'Empty', 'Mina'],
    ]);
    expect(all('dd[lang=pt-BR]').map(words)).toEqual(['Mina']);
  });

  test('of a form of address nobody speaks is told by the kind of lines', async () => {
    const [row] = changeOf().rows;
    const rows = row === undefined ? [] : [{ ...row, label: { lineKind: 'narration' } as const }];
    const { open } = await show(changeOf({ rows }), []);

    await open();

    expect(facts()[0]?.[0]).toBe('Narration');
  });

  test('of a title tells its kind, its bearers by their names, and its forms', async () => {
    const title = {
      factId: idOf(2),
      fact: 'term',
      label: 'original title',
      sceneId: null,
    } as const;
    const bearer = { characterId: idOf(20), firstSceneId: null, lastSceneId: null };
    const inPart = {
      ...bearer,
      characterId: idOf(21),
      firstSceneId: idOf(10),
      lastSceneId: idOf(11),
    };
    const gone = { ...bearer, characterId: idOf(29) };
    const rows = [
      {
        ...title,
        changeId: idOf(4),
        language: null,
        before: { termKind: null, bearers: [] },
        after: { termKind: 'person', bearers: [bearer, inPart, gone] },
      },
      {
        ...title,
        changeId: idOf(5),
        language: 'pt-BR',
        before: { 'forms.male': 'by a model', 'forms.female': null },
        after: { 'forms.male': null, 'forms.female': 'for her' },
      },
    ];
    const { factsReadings, open } = await show(changeOf({ rows }), []);

    await open();

    expect(facts()).toEqual([
      [
        'original title',
        ...['What it names', 'Empty', 'Person'],
        ...['Who it is said of', 'Empty', `original name 20, original name 21, ${idOf(29)}`],
        ...['Translation for a man', 'by a model', 'Empty'],
        ...['Translation for a woman', 'Empty', 'for her'],
      ],
    ]);
    expect(all('dd[lang=ja]')).toHaveLength(1);
    expect(all('dd[lang=pt-BR]').map(words)).toEqual(['by a model', 'for her']);
    expect(factsReadings()).toBe(1);
  });

  test.each([
    {
      said: 'a character says "I"',
      before: null,
      after: { person: 'first', characterId: idOf(20) },
      told: ['Narrator', 'Empty', 'First person', 'Who says “I”', 'Empty', 'original name 20'],
      readings: 1,
    },
    {
      said: 'none of the characters says it',
      before: { characterId: idOf(20) },
      after: { characterId: null },
      told: ['Who says “I”', 'original name 20', 'Not one of the characters'],
      readings: 1,
    },
    {
      said: 'nobody says "I"',
      before: { person: null, characterId: null },
      after: { person: 'third', characterId: null },
      told: ['Narrator', 'Empty', 'Third person'],
      readings: 0,
    },
  ])(
    'of who narrates a scene leads to the scene and tells that $said',
    async ({ before, after, told, readings }) => {
      const rows = [
        {
          changeId: idOf(4),
          factId: idOf(6),
          fact: 'narrator' as const,
          label: 'First scene',
          sceneId: idOf(10),
          language: null,
          before,
          after,
        },
      ];
      const change = changeOf({ rows, lines: 0, waiting: 0, waitingKept: 0 });
      const { factsReadings, open } = await show(change, []);

      await open();

      expect(facts()).toEqual([['First scene', ...told]]);
      expect(hrefOf('First scene')).toBe(`/projects/${PROJECT_ID}/scenes/${idOf(10)}`);
      expect(factsReadings()).toBe(readings);
    },
  );

  test('whose names did not come is told as not loaded, and "Try again" brings it', async () => {
    const [row] = changeOf().rows;
    const bearers = [{ characterId: idOf(20), firstSceneId: null, lastSceneId: null }];
    const rows =
      row === undefined ? [] : [{ ...row, language: null, before: null, after: { bearers } }];
    const { routes, ownFacts, open } = await show(changeOf({ rows }), []);
    routes.facts = () => refusal(500, 'server.unexpected');
    await open();
    expect(alertLines()).toEqual([
      'The correction did not load',
      'The data service ran into an error',
    ]);
    expect(facts()).toEqual([]);
    routes.facts = ownFacts;

    await pressRetry();

    expect(facts()).toEqual([['original term', 'Who it is said of', 'Empty', 'original name 20']]);
  });

  test('that touches no line says so', async () => {
    const { open } = await show(changeOf({ lines: 0, waiting: 0, waitingKept: 0 }), []);

    await open();

    expect(counts()).toEqual(['No line says or names it']);
    expect(all('[data-probe=pager], [data-probe=line]')).toEqual([]);
  });
});

describe('the lines', () => {
  test('stand under their scenes, each saying whether it waits and whether it is kept', async () => {
    const second = { sceneId: idOf(11), sceneKey: 'scene_2', sceneTitle: ' ' };
    const none = { sceneId: null, sceneKey: null, sceneTitle: null };
    const { open } = await show(changeOf({ lines: 4 }), [
      lineOf(4, { speaker: 'A', isWaiting: true }),
      lineOf(7),
      lineOf(0, { ...second, isWaiting: true, lastChangedBy: 'human' }),
      lineOf(1, { ...none, text: null, lastChangedBy: null }),
    ]);

    await open();

    expect(all('[data-probe=scene]').map(words)).toEqual([
      'First scene',
      'scene_2',
      'Lines without a scene',
    ]);
    expect(hrefOf('First scene')).toBe(`/projects/${PROJECT_ID}/scenes/${idOf(10)}`);
    expect(lines()).toEqual([
      ['5', 'A', 'original 4', 'translation 4', 'Translated by the earlier facts'],
      ['8', 'original 7', 'translation 7'],
      [
        '1',
        'original 0',
        'translation 0',
        'Translated by the earlier facts',
        'A new translation of the scene keeps this line',
      ],
      ['2', 'original 1', 'No translation yet'],
    ]);
    expect(all('[data-probe=pager]')).toEqual([]);
  });

  test('come 200 at a time, with links to those before and after', async () => {
    const many = Array.from({ length: 450 }, (_, position) => lineOf(position));
    const { asked, open, follow } = await show(changeOf({ lines: 450 }), many);
    await open();
    const shownLines = () => words(document.querySelector('[data-probe=pager] p'));

    expect(shownLines()).toBe('Lines 1 to 200 of 450');
    expect(hrefOf('Previous lines')).toBeNull();
    const next = hrefOf('Next lines') ?? '';
    expect(next).toBe(`/projects/${PROJECT_ID}/facts/changes/5?from=200`);
    await follow(next);
    expect(shownLines()).toBe('Lines 201 to 400 of 450');
    expect(hrefOf('Previous lines')).toBe(`/projects/${PROJECT_ID}/facts/changes/5?from=0`);
    await follow(hrefOf('Next lines') ?? '');

    expect(shownLines()).toBe('Lines 401 to 450 of 450');
    expect(lines()).toHaveLength(50);
    expect(hrefOf('Next lines')).toBeNull();
    // The correction itself was asked for once.
    expect(asked()).toEqual([
      '',
      '/lines?from=0&to=200',
      '/lines?from=200&to=400',
      '/lines?from=400&to=600',
    ]);
  });

  test('that did not come leave the correction on the page, and can be asked for again', async () => {
    const { routes, ownLines, open } = await show(changeOf(), [lineOf(0)]);
    routes.lines = () => refusal(500, 'server.unexpected');
    await open();
    expect(alertLines()).toEqual(['The lines did not load', 'The data service ran into an error']);
    expect(facts()).toHaveLength(1);
    const gate = Promise.withResolvers<void>();
    routes.lines = async (url) => {
      await gate.promise;
      return ownLines(url);
    };

    await pressRetry();
    expect(wordsOf('correction-status')).toBe('Reading the lines');
    gate.resolve();
    await settle();

    expect(lines()).toHaveLength(1);
    expect(alertLines()).toEqual([]);
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });
});

describe('a correction that did not come', () => {
  test.each([
    ['fact_change.not_found', 'This correction is not in the project'],
    ['project.not_found', 'This project is not in the database'],
  ])('because of %s says "%s"', async (code, told) => {
    const { routes, open } = await show(changeOf(), []);
    routes.change = () => refusal(404, code);
    routes.lines = () => refusal(404, code);

    await open();

    expect(alertLines()).toEqual([told]);
  });

  test('is told with the reason, and "Try again" brings it with its lines', async () => {
    const { routes, ownChange, ownLines, open } = await show(changeOf(), [lineOf(0)]);
    routes.change = () => refusal(500, 'server.unexpected');
    routes.lines = () => refusal(500, 'server.unexpected');
    await open();
    expect(alertLines()).toEqual([
      'The correction did not load',
      'The data service ran into an error',
    ]);
    Object.assign(routes, { change: ownChange, lines: ownLines });

    await pressRetry();

    expect(facts()).toHaveLength(1);
    expect(lines()).toHaveLength(1);
  });

  test('is not waited for by a page taken away', async () => {
    const { calls, routes, open } = await show(changeOf(), []);
    routes.change = () => new Promise(() => {});
    routes.lines = () => new Promise(() => {});
    await open();
    expect(wordsOf('correction-status')).toBe('Reading the correction');

    await takeAway();

    expect(calls.map(({ signal }) => signal.aborted)).toEqual([true, true]);
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text is of its script',
  async (language) => {
    setLocale(language);
    const none = { sceneId: null, sceneKey: null, sceneTitle: null };
    const waiting = { isWaiting: true, lastChangedBy: 'human', source: '', speaker: null } as const;
    const line = lineOf(0, { ...none, ...waiting });
    const many = Array.from({ length: 401 }, (_, index) => ({ ...line, lineId: idOf(index) }));
    const { routes, ownChange, ownLines, open, follow } = await show(
      changeOf({ lines: 401, severalBearers: 1 }),
      many,
    );
    const texts: (string | null | undefined)[] = [];
    for (const code of ['fact_change.not_found', 'project.not_found', 'server.unexpected']) {
      routes.change = () => refusal(500, code);
      await open();
      texts.push(document.title, words(document.querySelector('h1')), alertLines()[0]);
      await takeAway();
    }
    routes.change = ownChange;
    routes.lines = () => refusal(500, 'server.unexpected');
    await open();
    texts.push(alertLines()[0], ...all('dt').map(words), ...counts());
    routes.lines = ownLines;
    await pressRetry();
    await follow('?from=200');
    texts.push(...all('[data-probe=pager] > *').map(words), wordsOf('scene'));
    texts.push(wordsOf('line-waiting'), wordsOf('line-kept'));

    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
