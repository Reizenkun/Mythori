import { expect, test } from 'vitest';
import { createRegistry } from '../../tools/registry.ts';
import type { JobKind } from '../../types/kinds.ts';

function kindNamed(name: string): JobKind {
  return { name, work: async () => ({ kind: 'handBack' }) };
}

test('a kind is found by its name', () => {
  const scenes = kindNamed('scenes');
  const lines = { ...kindNamed('lines'), role: 'middle' } as const;
  const registry = createRegistry([scenes, lines]);

  expect(registry.kind('scenes')).toBe(scenes);
  expect(registry.kind('lines')).toBe(lines);
});

test('a name no kind has gives undefined', () => {
  const registry = createRegistry([kindNamed('scenes')]);

  expect(registry.kind('lines')).toBeUndefined();
  expect(registry.kind('Scenes')).toBeUndefined();
});

test('the names come in the order the kinds were given', () => {
  const registry = createRegistry([kindNamed('lines'), kindNamed('cast'), kindNamed('scenes')]);

  expect(registry.names()).toEqual(['lines', 'cast', 'scenes']);
});

test('a kind with a blank name is refused', () => {
  expect(() => createRegistry([kindNamed('scenes'), kindNamed('')])).toThrow(TypeError);
  expect(() => createRegistry([kindNamed(' \t')])).toThrow(TypeError);
});

test('a name given twice is refused, and the message names it', () => {
  const twice = () =>
    createRegistry([kindNamed('scenes'), kindNamed('lines'), kindNamed('scenes')]);

  expect(twice).toThrow(TypeError);
  expect(twice).toThrow(/"scenes"/);
});

test('a registry with no kinds is allowed', () => {
  const registry = createRegistry([]);

  expect(registry.names()).toEqual([]);
  expect(registry.kind('scenes')).toBeUndefined();
});

test('a kind added to the given list later is not in the registry', () => {
  const given = [kindNamed('scenes')];
  const registry = createRegistry(given);
  given.push(kindNamed('lines'));

  expect(registry.kind('lines')).toBeUndefined();
  expect(registry.names()).toEqual(['scenes']);
});
