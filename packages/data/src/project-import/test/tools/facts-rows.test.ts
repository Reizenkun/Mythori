import { expect, test } from 'vitest';
import { factsRows } from '../../tools/facts-rows.ts';
import { importedId } from '../../tools/imported-id.ts';
import { smallFacts } from '../small-facts.ts';

const WORKSPACE = '01890a5d-ac96-774b-bcce-b302099a8057';
const MARK = 'earlier/7';

const idOf = (kind: string, key: string) => importedId(WORKSPACE, MARK, kind, key);

test('each fact has the id its key gives, and the voice the id of its character', () => {
  const { characters, terms, addresses } = factsRows(WORKSPACE, smallFacts(MARK));
  expect(characters.map(({ id }) => id)).toEqual(
    ['등대지기', 'Аня', '船長'].map((key) => idOf('character', key)),
  );
  expect(terms.map(({ id }) => id)).toEqual(['1', '2', '3'].map((key) => idOf('term', key)));
  expect(addresses.map(({ id, voice }) => ({ id, voice }))).toEqual([
    { id: idOf('address', '등대지기'), voice: { speakerId: idOf('character', '등대지기') } },
    { id: idOf('address', 'kind:narration'), voice: { lineKind: 'narration' } },
  ]);
});

test('a term a human set is his in every field, one with no kind too, and a form of address in its form', () => {
  const { characters, terms, addresses } = factsRows(WORKSPACE, smallFacts(MARK));
  expect(characters.map(({ humanFields }) => humanFields)).toEqual([
    ['gender', 'name'],
    [],
    ['gender', 'description', 'note'],
  ]);
  const whole = ['termKind', 'target', 'forbidden', 'note'];
  expect(terms.map(({ humanFields }) => humanFields)).toEqual([[], whole, whole]);
  expect(addresses.map(({ humanFields }) => humanFields)).toEqual([['form'], []]);
});
