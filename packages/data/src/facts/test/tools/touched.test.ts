import { describe, expect, test } from 'vitest';
import { isTouched, touchesOf } from '../../tools/touched.ts';
import type { ChangedFact, Touch, TouchLine } from '../../types/touched.ts';

/** A line of the narration that says nothing of a fact, but for the fields given. */
function aLine(fields: Partial<TouchLine> = {}): TouchLine {
  return {
    id: 'line-1',
    sceneId: null,
    kind: 'narration',
    speakerState: 'none',
    speaker: null,
    source: 'The sea is calm.',
    speakerDisplay: null,
    ...fields,
  };
}

/** A line of the dialogue the speaker says. */
function saidBy(speaker: string, fields: Partial<TouchLine> = {}): TouchLine {
  return aLine({ kind: 'dialogue', speakerState: 'named', speaker, ...fields });
}

describe('the lines a change of a fact touches', () => {
  test('are those of the speaker, by the name the files give him', () => {
    const touches: Touch[] = [{ by: 'speaker', designation: 'mira' }];
    expect(isTouched(saidBy('mira'), touches)).toBe(true);
    expect(isTouched(saidBy('oren'), touches)).toBe(false);
    expect(isTouched(saidBy('oren', { speakerDisplay: 'mira' }), touches)).toBe(false);
    expect(isTouched(aLine({ source: 'mira waves.' }), touches)).toBe(false);
  });

  test('are those whose text names the character, by any of its names', () => {
    const names = { designation: 'guard_1', ownNames: ['Tom', 'Old Guard'], otherNames: [] };
    const touches: Touch[] = [{ by: 'names', ...names }];
    expect(isTouched(saidBy('oren', { source: 'Where is Tom?' }), touches)).toBe(true);
    expect(isTouched(aLine({ source: 'The Old Guard sleeps.' }), touches)).toBe(true);
    expect(isTouched(aLine({ source: 'Tomorrow, then.' }), touches)).toBe(false);
  });

  test("are not those that hold the name only inside another character's longer one", () => {
    const names = { designation: 'ミナ', ownNames: ['ミナ'], otherNames: ['ミナト'] };
    const touches: Touch[] = [{ by: 'names', ...names }];
    expect(isTouched(aLine({ source: 'ミナトが来た。' }), touches)).toBe(false);
    expect(isTouched(aLine({ source: 'ミナとミナトが来た。' }), touches)).toBe(true);
  });

  test('are those that hold the term, in the text or in the name the speaker is shown under', () => {
    const touches: Touch[] = [{ by: 'term', source: 'harbour master', others: [] }];
    expect(isTouched(aLine({ source: 'Ask the Harbour Master.' }), touches)).toBe(true);
    const shown = saidBy('npc_1', { speakerDisplay: 'Harbour Master' });
    expect(isTouched(shown, touches)).toBe(true);
    expect(isTouched(aLine({ source: 'Ask at the harbour.' }), touches)).toBe(false);
  });

  test('are not those that hold the term only inside a longer name or term', () => {
    const touches: Touch[] = [{ by: 'term', source: '港', others: ['港川', '港町'] }];
    const shownAs = (speakerDisplay: string) => saidBy('npc_1', { speakerDisplay });
    for (const longer of ['港川', '港町']) {
      expect(isTouched(aLine({ source: `${longer}が見える。` }), touches)).toBe(false);
      expect(isTouched(shownAs(longer), touches)).toBe(false);
    }
    expect(isTouched(aLine({ source: '港町の港が見える。' }), touches)).toBe(true);
    expect(isTouched(shownAs('港の人'), touches)).toBe(true);
  });

  test('are those of the kind that nobody speaks', () => {
    const touches: Touch[] = [{ by: 'unspoken', lineKind: 'narration' }];
    expect(isTouched(aLine(), touches)).toBe(true);
    expect(isTouched(aLine({ kind: 'system' }), touches)).toBe(false);
    expect(isTouched(saidBy('mira', { kind: 'narration' }), touches)).toBe(false);
  });

  test('are not those of the kind whose speaker the files do not name', () => {
    const touches: Touch[] = [{ by: 'unspoken', lineKind: 'dialogue' }];
    const unnamed = aLine({ kind: 'dialogue', speakerState: 'not_in_files' });
    expect(isTouched(unnamed, touches)).toBe(false);
    expect(isTouched({ ...unnamed, speakerState: 'none' }, touches)).toBe(true);
  });

  test("are those of the scene's narration that nobody speaks", () => {
    const touches: Touch[] = [{ by: 'narration', sceneIds: new Set(['scene-1']) }];
    const inScene = { sceneId: 'scene-1' };
    expect(isTouched(aLine(inScene), touches)).toBe(true);
    expect(isTouched(aLine({ sceneId: 'scene-2' }), touches)).toBe(false);
    expect(isTouched(aLine(), touches)).toBe(false);
    expect(isTouched(aLine({ ...inScene, kind: 'system' }), touches)).toBe(false);
    const unnamed = aLine({ ...inScene, speakerState: 'not_in_files' });
    expect(isTouched(unnamed, touches)).toBe(false);
    expect(isTouched(saidBy('mira', { ...inScene, kind: 'narration' }), touches)).toBe(false);
  });

  test('are those of any one of several touches, and none without a touch', () => {
    const touches: Touch[] = [
      { by: 'speaker', designation: 'mira' },
      { by: 'names', designation: 'mira', ownNames: ['Mira'], otherNames: [] },
    ];
    expect(isTouched(saidBy('mira'), touches)).toBe(true);
    expect(isTouched(aLine({ source: 'Mira is late.' }), touches)).toBe(true);
    expect(isTouched(saidBy('oren'), touches)).toBe(false);
    expect(isTouched(saidBy('mira'), [])).toBe(false);
  });
});

describe('a card with titles', () => {
  const guard: ChangedFact = {
    fact: 'character',
    card: { source: 'Guard', aliases: [] },
    others: [],
    titles: [
      ...['Watchman', 'Old One'].map((source) => ({ source, others: [] })),
      { source: '灯', others: ['灯台'] },
    ],
  };
  const LINES = [
    saidBy('Guard'),
    aLine({ source: 'The Guard sleeps.' }),
    aLine({ source: 'Ask the Watchman.' }),
    aLine({ source: 'The Old One knows.' }),
    aLine({ source: '灯が来た。' }),
    aLine({ source: '灯台へ行く。' }),
    // The narration of a scene is none of its lines, whoever narrates it.
    aLine({ sceneId: 'scene-1' }),
    aLine(),
  ];

  const ONE = { isRole: false };
  const ROLE = { isRole: true };

  test.each([
    { name: 'made a role, when no gender was known', before: ONE, after: ROLE },
    { name: 'a role no more, with no gender given', before: ROLE, after: ONE },
    { name: 'confirmed to be a role', before: ROLE, after: ROLE },
  ])('$name: touches no line, for no request tells it', ({ before, after }) => {
    expect(touchesOf({ before, after, humanBefore: [] }, guard)).toEqual([]);
  });

  test.each([
    { name: 'with another gender', before: { gender: 'male' }, after: { gender: 'female' } },
    {
      name: 'made a role, its gender emptied',
      before: { ...ONE, gender: 'male' },
      after: { ...ROLE, gender: null },
    },
    {
      name: 'a role no more, with the gender of the one person',
      before: { ...ROLE, gender: null },
      after: { ...ONE, gender: 'female' },
    },
  ])('$name: touches what it says, names it or holds a title', (row) => {
    const { before, after } = row;
    const touches = touchesOf({ before, after, humanBefore: [] }, guard);
    const lines = LINES.filter((line) => isTouched(line, touches));
    expect(lines).toEqual(LINES.slice(0, 5));
  });
});

test.each([
  { name: 'the first word about it', before: null, after: { person: 'third' } },
  { name: 'its person', before: { person: 'first' }, after: { person: 'third' } },
  { name: 'its character', before: { characterId: 'mira' }, after: { characterId: 'oren' } },
])('a change of who narrates a scene touches nothing: $name', ({ before, after }) => {
  const narrator: ChangedFact = { fact: 'narrator', sceneId: 'scene-1' };
  expect(touchesOf({ before, after, humanBefore: [] }, narrator)).toEqual([]);
});

test('whom a term is said of touches no line when the list says the same', () => {
  const list = () => [{ characterId: 'card-1', firstSceneId: null, lastSceneId: null }];
  const changed: ChangedFact = { fact: 'term', source: 'Tower', others: [] };
  const change = { before: { bearers: list() }, after: { bearers: list() }, humanBefore: [] };
  expect(touchesOf(change, changed)).toEqual([]);
  expect(touchesOf({ ...change, after: { bearers: [] } }, changed)).toHaveLength(1);
});

describe('a changed note', () => {
  type Row = [before: string | null | undefined, isHumans: boolean, after: string | null];

  /** The touches of the note's change; the row was not there when it held undefined. */
  const touchesOfNote = ([before, isHumans, after]: Row, changed: ChangedFact) => {
    const humanBefore = isHumans ? ['note'] : [];
    const held = before === undefined ? null : { note: before };
    return touchesOf({ before: held, after: { note: after }, humanBefore }, changed);
  };

  const card: ChangedFact = {
    fact: 'character',
    card: { source: 'Mira', aliases: [] },
    others: [],
    titles: [],
  };
  const CONFIRMED: Row = ['x', false, 'x'];
  const EMPTIED: Row = ['x', false, null];

  test.each<[...Row, says: boolean, names: boolean]>([
    [...CONFIRMED, false, true],
    [...EMPTIED, true, false],
    ['x', false, 'y', true, true],
    ['x', true, 'y', true, true],
    ['x', true, null, true, true],
    [undefined, false, 'x', true, true],
    [null, false, null, false, false],
    [' ', false, null, false, false],
  ])(
    'of a character, %j (of a human: %s) to %j: touches what it says: %s, what only names it: %s',
    (before, isHumans, after, says, names) => {
      const touches = touchesOfNote([before, isHumans, after], card);
      expect(isTouched(saidBy('Mira'), touches)).toBe(says);
      expect(isTouched(aLine({ source: 'Mira waves.' }), touches)).toBe(names);
    },
  );

  test('goes for a line that the character says and that names it as for the others it says', () => {
    const line = saidBy('Mira', { source: 'I am Mira.' });
    expect(isTouched(line, touchesOfNote(CONFIRMED, card))).toBe(false);
    expect(isTouched(line, touchesOfNote(EMPTIED, card))).toBe(true);
  });

  test.each<[...Row, holds: boolean]>([
    [...CONFIRMED, true],
    [...EMPTIED, false],
    ['x', false, 'y', true],
    ['x', true, 'y', true],
    ['x', true, null, true],
    [undefined, false, 'x', true],
    [null, false, null, false],
  ])(
    'of a term, %j (of a human: %s) to %j: touches what holds it: %s',
    (before, isHumans, after, holds) => {
      const tower: ChangedFact = { fact: 'term', source: 'Tower', others: [] };
      const touches = touchesOfNote([before, isHumans, after], tower);
      expect(isTouched(aLine({ source: 'To the Tower.' }), touches)).toBe(holds);
    },
  );
});
