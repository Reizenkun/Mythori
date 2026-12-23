import { expect, test } from 'vitest';
import { bearersAt } from '../../tools/bearers-at.ts';
import type { TermBearer } from '../../types/facts.ts';

// The order of the scenes is not that of their ids.
const ORDER = new Map(['d', 'a', 'c', 'b'].map((id, place) => [id, place]));

function bearer(characterId: string, first: string | null = null, last = first): TermBearer {
  return { characterId, firstSceneId: first, lastSceneId: last };
}

test.each<[string, TermBearer[], string | null, string[]]>([
  ['nobody bears it', [], 'a', []],
  ['in the whole game', [bearer('Mira')], 'a', ['Mira']],
  ['in the first scene of the stretch', [bearer('Mira', 'a', 'c')], 'a', ['Mira']],
  ['in the last scene of the stretch', [bearer('Mira', 'a', 'c')], 'c', ['Mira']],
  ['between them, by the order of the scenes', [bearer('Mira', 'd', 'c')], 'a', ['Mira']],
  ['before the stretch', [bearer('Mira', 'a', 'c')], 'd', []],
  ['after it, though its id lies between', [bearer('Mira', 'a', 'c')], 'b', []],
  ['one after the other', [bearer('Mira', 'd', 'a'), bearer('Oren', 'c', 'b')], 'c', ['Oren']],
  ['two at once', [bearer('Mira'), bearer('Oren', 'c')], 'c', ['Mira', 'Oren']],
  ['one in two stretches', [bearer('Mira', 'd', 'c'), bearer('Mira', 'a', 'b')], 'a', ['Mira']],
  ['a line of no scene', [bearer('Mira', 'd', 'b'), bearer('Oren')], null, ['Oren']],
  ['a scene the project has no more', [bearer('Mira', 'd', 'b')], 'gone', []],
  ['a stretch to a scene the project has no more', [bearer('Mira', 'd', 'gone')], 'a', []],
])('who bears a term: %s', (_, bearers, sceneId, expected) => {
  expect(bearersAt({ bearers }, sceneId, ORDER)).toEqual(expected);
});
