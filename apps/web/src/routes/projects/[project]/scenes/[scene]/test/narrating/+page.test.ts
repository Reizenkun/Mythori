// @vitest-environment happy-dom
import type { NarratorAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../../lib/test/languages/is-in-script.ts';
import { backend, characterId, refusal } from '../fakes/backend.ts';
import { pass } from '../fakes/clock.ts';
import { alertLines, button, press, probe, words } from '../fakes/on-screen.ts';
import { PROJECT_ID } from '../fakes/scene-lines.ts';
import { show, takeAway } from '../fakes/scene-page.svelte.ts';

type Told = NonNullable<NarratorAnswer['narrator']>;

const TOLD_BY = { id: characterId(1), sourceName: 'original name 1' };
const BOTH = ['person', 'characterId'];

/** What a human or a model said of the narrator. */
function toldAs(fields: Partial<Told>): Told {
  return { person: null, character: null, humanFields: BOTH, ...fields };
}

/** The page of a scene whose narrator is told so. */
async function opened(narrator: NarratorAnswer['narrator'] = null) {
  const served = backend(1);
  served.held.narrator = narrator;
  const props = await show(served.sceneId);
  const url = `/facts/narrators/${served.sceneId}`;
  return {
    ...served,
    props,
    /** What was sent of the narrator so far. */
    sent: (): unknown[] =>
      served.calls
        .filter((call) => call.method === 'PUT' && call.url.endsWith(url))
        .map(({ body }) => JSON.parse(body ?? '') as unknown),
    /** How many times he, or the characters, were asked for. */
    readings: (end = url): number =>
      served.calls.filter((call) => call.method === 'GET' && call.url.endsWith(end)).length,
  };
}

function line(): string | null {
  return words(probe('narrator-line'));
}

function status(): string | null {
  return words(probe('narrator-status'));
}

type Field = 'person' | 'characterId';

function field(name: Field): HTMLSelectElement | null {
  return document.querySelector(`[data-probe=narrator-form] select[name=${name}]`);
}

/** What the open form holds: the person, and who says «I» when it asks for him. */
function chosen(): (string | undefined)[] {
  return [field('person')?.value, field('characterId')?.value];
}

function offered(name: Field): (string | null)[] {
  return [...(field(name)?.querySelectorAll('option') ?? [])].map(words);
}

async function choose(name: Field, value: string): Promise<void> {
  const found = field(name);
  if (found === null || found.disabled) {
    throw new Error(`The field ${name} takes nothing.`);
  }
  found.focus();
  found.value = value;
  found.dispatchEvent(new Event('change', { bubbles: true }));
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('who narrates the scene', () => {
  test.each([
    { told: null, text: 'Narrator: not said yet', isHuman: false },
    { told: toldAs({}), text: 'Narrator: not said yet', isHuman: true },
    {
      told: toldAs({ person: 'first', character: TOLD_BY }),
      text: 'Narrator: first person, told by original name 1',
      isHuman: true,
    },
    {
      told: toldAs({ person: 'first' }),
      text: 'Narrator: first person, not one of the characters',
      isHuman: true,
    },
    {
      told: toldAs({ person: 'first', humanFields: [] }),
      text: 'Narrator: first person, nobody has said who',
      isHuman: false,
    },
    { told: toldAs({ person: 'second' }), text: 'Narrator: second person', isHuman: true },
    { told: toldAs({ person: 'third' }), text: 'Narrator: third person', isHuman: true },
  ])('is told as "$text", by a human: $isHuman', async ({ told, text, isHuman }) => {
    const { readings } = await opened(told);

    expect(line()).toBe(text);
    expect(words(probe('narrator-set-by'))).toBe(isHuman ? 'Set by a human' : null);
    // Above the translation of the scene.
    const [narrator, translation] = [probe('narrator'), probe('line')];
    expect(narrator?.compareDocumentPosition(translation as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(readings()).toBe(1);
    expect(readings('/facts')).toBe(0);
  });

  test('is told as being read until he comes', async () => {
    const served = backend(1);
    const gate = Promise.withResolvers<void>();
    served.routes.narrator = async (call) => {
      await gate.promise;
      return served.ownNarrator(call);
    };

    await show(served.sceneId);
    expect([line(), status()]).toEqual([null, 'Reading the narrator']);
    gate.resolve();
    await pass(0);

    expect([line(), status()]).toEqual(['Narrator: not said yet', '']);
  });

  test('that did not load is told with the reason, and "Try again" brings him', async () => {
    const served = backend(1);
    served.routes.narrator = () => refusal(500, 'server.unexpected');
    await show(served.sceneId);
    expect(alertLines('reading-failure', probe('narrator') ?? document)).toEqual([
      'The narrator did not load',
      'The data service ran into an error',
    ]);
    expect(button('Change')).toBeNull();
    served.routes.narrator = served.ownNarrator;

    await press('Try again', probe('narrator') ?? document);

    expect(line()).toBe('Narrator: not said yet');
    expect(alertLines('reading-failure')).toEqual([]);
    expect(document.activeElement).toBe(button('Change'));
  });
});

describe('"Change"', () => {
  test.each([
    { told: null, holds: ['', undefined] },
    { told: toldAs({ person: 'third' }), holds: ['third', undefined] },
    { told: toldAs({ person: 'first', character: TOLD_BY }), holds: ['first', TOLD_BY.id] },
    { told: toldAs({ person: 'first' }), holds: ['first', 'none'] },
    { told: toldAs({ person: 'first', humanFields: [] }), holds: ['first', ''] },
  ])('opens the form with what is stored: $holds', async ({ told, holds }) => {
    await opened(told);

    await press('Change');

    expect(chosen()).toEqual(holds);
    expect(document.activeElement).toBe(field('person'));
    expect(button('Change')).toBeNull();
  });

  test('offers the persons, and the characters for the first one alone', async () => {
    const { readings } = await opened();
    await press('Change');
    expect(offered('person')).toEqual([
      'Not said',
      'First person',
      'Second person',
      'Third person',
    ]);
    expect(readings('/facts')).toBe(0);

    await choose('person', 'first');

    expect(offered('characterId')).toEqual([
      'Choose a character',
      'Not one of the characters',
      'original name 1',
      'original name 2',
    ]);
    expect(readings('/facts')).toBe(1);
  });

  test('shows who narrates also while the characters did not load', async () => {
    const served = await opened(toldAs({ person: 'first', character: TOLD_BY }));
    served.routes.facts = () => refusal(500, 'server.unexpected');

    await press('Change');

    expect(chosen()).toEqual(['first', TOLD_BY.id]);
    expect(offered('characterId')).toEqual([
      'Choose a character',
      'Not one of the characters',
      'original name 1',
    ]);
    expect(alertLines('reading-failure')[0]).toBe('The characters did not load');
  });

  test('is back after "Cancel", with the focus, and nothing was sent', async () => {
    const { sent } = await opened(toldAs({ person: 'third' }));
    await press('Change');
    await choose('person', 'second');

    await press('Cancel');

    expect(line()).toBe('Narrator: third person');
    expect(document.activeElement).toBe(button('Change'));
    expect(sent()).toEqual([]);
    await press('Change');
    expect(chosen()).toEqual(['third', undefined]);
  });
});

describe('"Save"', () => {
  const stored = () => toldAs({ person: 'first', character: TOLD_BY });

  test.each([
    {
      person: 'third',
      teller: null,
      set: { person: 'third', characterId: null },
      text: 'Narrator: third person',
    },
    {
      person: 'second',
      teller: null,
      set: { person: 'second', characterId: null },
      text: 'Narrator: second person',
    },
    {
      person: '',
      teller: null,
      set: { person: null, characterId: null },
      text: 'Narrator: not said yet',
    },
    {
      person: 'first',
      teller: 'none',
      set: { person: 'first', characterId: null },
      text: 'Narrator: first person, not one of the characters',
    },
    {
      person: 'first',
      teller: characterId(2),
      set: { person: 'first', characterId: characterId(2) },
      text: 'Narrator: first person, told by original name 2',
    },
  ])('sends both fields, $set, and the line tells it', async ({ person, teller, set, text }) => {
    const { sent } = await opened(stored());
    await press('Change');
    await choose('person', person);
    if (teller !== null) {
      await choose('characterId', teller);
    }

    await press('Save');

    expect(sent()).toEqual([{ set }]);
    expect(line()).toBe(text);
    expect(status()).toBe('Saved');
    expect(words(probe('narrator-set-by'))).toBe('Set by a human');
    expect(probe('narrator-form')).toBeNull();
    expect(document.activeElement).toBe(button('Change'));
    // No line is translated by who narrates it yet: nothing to count, and no correction to show.
    expect(probe('narrator')?.querySelectorAll('a')).toHaveLength(0);
  });

  test('of what a human said already says that nothing was changed, until the form opens', async () => {
    await opened(stored());
    await press('Change');

    await press('Save');

    expect(status()).toBe('Nothing was changed');
    await press('Change');
    expect(status()).toBe('');
  });

  test('of a first person nobody is named for sends nothing and says so', async () => {
    const { sent } = await opened();
    await press('Change');
    await choose('person', 'first');

    await press('Save');

    expect(sent()).toEqual([]);
    expect(status()).toBe('Give an answer first');
    await choose('characterId', 'none');
    expect(status()).toBe('');
  });

  test('says that it saves, and takes nothing until the new narrator is read', async () => {
    const served = await opened(stored());
    const [write, read] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    served.routes.narrate = async (call) => {
      await write.promise;
      return served.ownNarrate(call);
    };
    served.routes.narrator = async (call) => {
      await read.promise;
      return served.ownNarrator(call);
    };
    await press('Change');
    await choose('person', 'third');
    await press('Save');

    await press('Save');
    await press('Cancel');

    expect(status()).toBe('Saving');
    expect(field('person')?.disabled).toBe(true);
    expect(served.sent()).toHaveLength(1);
    write.resolve();
    await pass(0);
    expect(status()).toBe('Saving');
    read.resolve();
    await pass(0);
    expect([line(), status()]).toEqual(['Narrator: third person', 'Saved']);
  });

  test('of a character who is gone says so under the choice, which stays', async () => {
    const served = await opened(
      toldAs({ person: 'first', character: { id: characterId(9), sourceName: 'gone' } }),
    );
    await press('Change');

    await press('Save');

    expect(words(probe('field-refused'))).toBe('This character is no longer in the project');
    expect(chosen()).toEqual(['first', characterId(9)]);
    expect(served.readings()).toBe(1);
  });

  test.each([
    {
      name: 'the project has no facts',
      answer: () => refusal(409, 'facts.none'),
      told: ['This project has no facts yet'],
    },
    {
      name: 'the facts are held',
      answer: () => refusal(409, 'facts.busy'),
      told: ['Another change of the facts is being written. Try again.'],
    },
    {
      name: 'no answer came',
      answer: () => Promise.reject(new TypeError('fetch failed')),
      told: ['The change may not have been saved', 'No connection to the data service'],
    },
  ])('when $name keeps the choice, says why, and can be pressed again', async (given) => {
    const served = await opened();
    served.routes.narrate = given.answer;
    await press('Change');
    await choose('person', 'third');

    await press('Save');

    expect(alertLines('form-note')).toEqual(given.told);
    expect([chosen()[0], status()]).toEqual(['third', '']);
    served.routes.narrate = served.ownNarrate;
    await press('Save');
    expect(line()).toBe('Narrator: third person');
    expect(alertLines('form-note')).toEqual([]);
  });

  test('that ended well is told also when the narrator did not load again', async () => {
    const served = await opened();
    await press('Change');
    await choose('person', 'third');
    served.routes.narrator = () => refusal(500, 'server.unexpected');

    await press('Save');

    expect(status()).toBe('Saved');
    expect(probe('narrator-form')).toBeNull();
    expect(alertLines('reading-failure')[0]).toBe('The narrator did not load');
  });

  test('goes to its end when the page is left, and nothing is read after it', async () => {
    const served = await opened();
    const gate = Promise.withResolvers<void>();
    served.routes.narrate = async (call) => {
      await gate.promise;
      return served.ownNarrate(call);
    };
    await press('Change');
    await choose('person', 'third');
    await press('Save');

    await takeAway();
    gate.resolve();
    await pass(0);

    expect(served.held.narrator?.person).toBe('third');
    expect(served.readings()).toBe(1);
  });
});

test('another scene shows its own narrator, and the form of the first is closed', async () => {
  const { props } = await opened(toldAs({ person: 'third' }));
  await press('Change');
  const second = backend(1);
  second.held.narrator = toldAs({ person: 'second' });

  props.data = { projectId: PROJECT_ID, sceneId: second.sceneId };
  await pass(0);

  expect(line()).toBe('Narrator: second person');
  expect(probe('narrator-form')).toBeNull();
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text about the narrator is of its script',
  async (language) => {
    setLocale(language);
    const texts: (string | null)[] = [];
    const named = { id: characterId(1), sourceName: 'Aki' };
    for (const told of [
      null,
      toldAs({ person: 'first', character: named }),
      toldAs({ person: 'first' }),
      toldAs({ person: 'first', humanFields: [] }),
      toldAs({ person: 'second' }),
      toldAs({ person: 'third' }),
    ]) {
      await opened(told);
      texts.push(line());
      await takeAway();
    }
    const served = await opened(toldAs({ person: 'first', humanFields: ['person'] }));
    const control = probe('narrator');
    const submit = async () => {
      control?.querySelector<HTMLButtonElement>('button:not([data-probe])')?.click();
      await pass(0);
    };
    texts.push(
      words(probe('narrator-set-by')),
      ...[...(control?.querySelectorAll('button') ?? [])].map(words),
    );
    await submit();
    texts.push(...[...(control?.querySelectorAll('form button') ?? [])].map(words));
    await submit();
    texts.push(status());
    await choose('person', 'third');
    served.routes.narrate = () => refusal(409, 'facts.none');
    await submit();
    texts.push(alertLines('form-note')[0] ?? null);
    served.routes.narrate = served.ownNarrate;
    served.routes.narrator = () => refusal(500, 'server.unexpected');
    await submit();
    texts.push(status(), alertLines('reading-failure')[0] ?? null);

    expect(texts).toHaveLength(14);
    for (const text of texts) {
      expect(isInScript(language, text ?? ''), text ?? 'no text').toBe(true);
    }
  },
);
