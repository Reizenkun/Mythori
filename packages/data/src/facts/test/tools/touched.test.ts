import { describe, expect, test } from 'vitest';
import { isTouched } from '../../tools/touched.ts';
import type { Touch, TouchLine } from '../../types/touched.ts';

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
    const touches: Touch[] = [{ by: 'names', ownNames: ['Tom', 'Old Guard'], otherNames: [] }];
    expect(isTouched(saidBy('oren', { source: 'Where is Tom?' }), touches)).toBe(true);
    expect(isTouched(aLine({ source: 'The Old Guard sleeps.' }), touches)).toBe(true);
    expect(isTouched(aLine({ source: 'Tomorrow, then.' }), touches)).toBe(false);
  });

  test("are not those that hold the name only inside another character's longer one", () => {
    const touches: Touch[] = [{ by: 'names', ownNames: ['ミナ'], otherNames: ['ミナト'] }];
    expect(isTouched(aLine({ source: 'ミナトが来た。' }), touches)).toBe(false);
    expect(isTouched(aLine({ source: 'ミナとミナトが来た。' }), touches)).toBe(true);
  });

  test('are those that hold the term, in the text or in the name the speaker is shown under', () => {
    const touches: Touch[] = [{ by: 'term', source: 'harbour master' }];
    expect(isTouched(aLine({ source: 'Ask the Harbour Master.' }), touches)).toBe(true);
    const shown = saidBy('npc_1', { speakerDisplay: 'Harbour Master' });
    expect(isTouched(shown, touches)).toBe(true);
    expect(isTouched(aLine({ source: 'Ask at the harbour.' }), touches)).toBe(false);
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

  test('are those of any one of several touches, and none without a touch', () => {
    const touches: Touch[] = [
      { by: 'speaker', designation: 'mira' },
      { by: 'names', ownNames: ['Mira'], otherNames: [] },
    ];
    expect(isTouched(saidBy('mira'), touches)).toBe(true);
    expect(isTouched(aLine({ source: 'Mira is late.' }), touches)).toBe(true);
    expect(isTouched(saidBy('oren'), touches)).toBe(false);
    expect(isTouched(saidBy('mira'), [])).toBe(false);
  });
});
