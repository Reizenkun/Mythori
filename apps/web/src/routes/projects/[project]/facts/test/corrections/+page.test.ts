// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { momentText } from '../../../../../../lib/tools/moments/index.ts';
import { backend, refusal } from '../fakes/backend.ts';
import { answerOf, changeOf, characterOf, factId, PROJECT_ID, termOf } from '../fakes/facts.ts';
import { settle, show, takeAway } from '../fakes/facts-page.svelte.ts';
import { alertLines, press, pressRetry, rowOf, type, words, wordsOf } from '../fakes/on-screen.ts';

const TERM = factId(2);

const FACTS = answerOf({ version: 7, characters: [characterOf(1)], terms: [termOf(2)] });

/** Each correction on the page: its paragraphs, in order. */
function corrections(): (string | null)[][] {
  return [...document.querySelectorAll('[data-probe=correction]')].map((row) =>
    [...row.querySelectorAll('p')].map(words),
  );
}

beforeEach(() => {
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
  location.hash = '';
});

describe('the corrections', () => {
  test('are told by their facts, what was changed, when, and the lines, each with a link', async () => {
    const { held } = backend(FACTS);
    const card = {
      factId: factId(1),
      fact: 'character',
      label: 'original name 1',
      sceneId: null,
    } as const;
    const narration = { fact: 'address', label: { lineKind: 'narration' } } as const;
    const [ofTerm] = changeOf(5).rows;
    held.changes = [
      changeOf(7, {
        rows: [
          { ...card, changeId: 'a', language: null, before: {}, after: { gender: 'female' } },
          { ...card, changeId: 'b', language: 'pt-BR', before: null, after: { name: 'Mina' } },
        ],
        lines: 1,
        waiting: 0,
      }),
      changeOf(5),
      changeOf(4, {
        rows: ofTerm === undefined ? [] : [{ ...ofTerm, ...narration, after: { form: 'você' } }],
      }),
    ];

    await show();

    const momentOf = (version: number) => momentText(changeOf(version).at);
    expect(corrections()).toEqual([
      [
        'original name 1',
        'Changed: Gender, Name',
        momentOf(7),
        '1 line says or names it',
        'Still translated by the earlier facts: 0',
      ],
      [
        'original term 5',
        'Changed: Translation',
        momentOf(5),
        '3 lines say or name it',
        'Still translated by the earlier facts: 2',
      ],
      [
        'Narration',
        'Changed: Form of address',
        momentOf(4),
        '3 lines say or name it',
        'Still translated by the earlier facts: 2',
      ],
    ]);
    const links = [...document.querySelectorAll('[data-probe=correction] a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      [7, 5, 4].map((version) => `/projects/${PROJECT_ID}/facts/changes/${version}`),
    );
    expect(links[0]?.querySelector('[lang=ja]')).not.toBeNull();
  });

  test('of who narrates a scene are told by the scene and the lines of its narration', async () => {
    const { held } = backend(FACTS);
    const narrator = { fact: 'narrator', label: 'First scene', sceneId: factId(9) } as const;
    const [ofTerm] = changeOf(5).rows;
    const after = { person: 'first', characterId: factId(1) };
    held.changes = [
      changeOf(5, {
        rows: ofTerm === undefined ? [] : [{ ...ofTerm, ...narrator, language: null, after }],
      }),
    ];

    await show();

    expect(corrections().map(([fact, changed, , lines]) => [fact, changed, lines])).toEqual([
      ['First scene', 'Changed: Narrator, Who says “I”', '3 lines of narration'],
    ]);
  });

  test('that are none are told as none', async () => {
    const { changesReadings } = backend(FACTS);

    await show();

    expect(wordsOf('corrections-none')).toBe('No correction touches a line yet');
    expect(changesReadings()).toBe(1);
  });

  test('are read again after a save that changed the facts, and not after one that did not', async () => {
    const { held, changesReadings } = backend(FACTS);
    await show();
    held.changes = [changeOf(8)];
    await press(TERM, 'Edit');

    await press(TERM, 'Save');
    expect(changesReadings()).toBe(1);
    await type(TERM, 'target', 'by hand');
    await press(TERM, 'Save');

    expect(changesReadings()).toBe(2);
    expect(corrections().map(([fact]) => fact)).toEqual(['original term 8']);
  });

  test('that did not come are told with the reason, and "Try again" brings them', async () => {
    const { held, routes, ownChanges } = backend(FACTS);
    held.changes = [changeOf(5)];
    routes.changes = () => refusal(500, 'server.unexpected');
    await show();
    expect(alertLines()).toEqual([
      'The corrections did not load',
      'The data service ran into an error',
    ]);
    expect(rowOf(TERM)).not.toBeNull();
    const gate = Promise.withResolvers<void>();
    routes.changes = async (call) => {
      await gate.promise;
      return ownChanges(call);
    };

    await pressRetry();
    expect(wordsOf('corrections-status')).toBe('Reading the corrections');
    gate.resolve();
    await settle();

    expect(corrections()).toHaveLength(1);
    expect(wordsOf('corrections-status')).toBe('');
    expect(document.activeElement).toBe(document.querySelector('#corrections'));
  });
});

test('a link to one fact leads to its row once the facts are there', async () => {
  const scrolledTo: string[] = [];
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function scroll(this: Element) {
    scrolledTo.push(this.id);
  });
  location.hash = `#fact-${TERM}`;
  backend(FACTS);

  await show();
  await press(TERM, 'Edit');
  await type(TERM, 'target', 'by hand');
  await press(TERM, 'Save');

  // Once: a later reading leaves the user where he is.
  expect(scrolledTo).toEqual([`fact-${TERM}`]);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text of the corrections is of its script',
  async (language) => {
    setLocale(language);
    const { held, routes, ownChanges } = backend(FACTS);
    routes.changes = () => refusal(500, 'server.unexpected');
    await show();
    const texts = [words(document.querySelector('#corrections')), alertLines()[0]];
    const gate = Promise.withResolvers<void>();
    routes.changes = async (call) => {
      await gate.promise;
      return ownChanges(call);
    };
    await pressRetry();
    texts.push(wordsOf('corrections-status'));
    gate.resolve();
    await settle();
    texts.push(wordsOf('corrections-none'));
    await takeAway();
    routes.changes = ownChanges;
    const [row] = changeOf(5).rows;
    const fields = ['name', 'gender', 'manner', 'note', 'description', 'target', 'form'];
    const after = Object.fromEntries(fields.map((field) => [field, null]));
    held.changes = [changeOf(5, { rows: row === undefined ? [] : [{ ...row, label: '', after }] })];
    await show();
    texts.push(...(corrections()[0] ?? []).filter((text) => text !== ''));

    expect(texts).toHaveLength(8);
    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
