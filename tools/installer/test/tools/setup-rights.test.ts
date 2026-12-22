import { expect, test } from 'vitest';
import { peManifest } from '../../src/tools/pe-manifest.ts';
import { MAX_ELEMENT, rightsFinding } from '../../src/tools/setup-rights.ts';
import { peFile } from '../pe-file.ts';

const LIVE = '<requestedExecutionLevel level="asInvoker" uiAccess="false"/>';
const ADMINISTRATOR = '<requestedExecutionLevel level="requireAdministrator" uiAccess="false"/>';
const HIGHEST = '<requestedExecutionLevel level="highestAvailable" uiAccess="false"/>';

function manifest(...elements: string[]): string {
  return `<assembly><trustInfo>\n${elements.join('\n')}\n</trustInfo></assembly>`;
}

/** An element whose name is followed by this many characters before the closing bracket. */
function elementOfLength(length: number): string {
  const level = ' level="asInvoker"';
  return `<requestedExecutionLevel${level}${' '.repeat(length - level.length)}>`;
}

test.each<[string, string]>([
  ['double quotes', LIVE],
  ['single quotes', "<requestedExecutionLevel level='asInvoker' uiAccess='false'/>"],
  ['another attribute first', '<requestedExecutionLevel uiAccess="false" level="asInvoker"/>'],
  ['space around the sign', '<requestedExecutionLevel\n  level =\r\n "asInvoker"/>'],
  [
    'a prefix and a closing tag',
    '<ms_asmv3:requestedExecutionLevel level="asInvoker"></ms_asmv3:requestedExecutionLevel>',
  ],
  ['another level in a comment', `<!-- ${ADMINISTRATOR} -->${LIVE}<!-- ${HIGHEST} -->`],
  ['the longest element that is read', elementOfLength(MAX_ELEMENT - 1)],
])('a setup file that asks for no rights is clean: %s', (_name, element) => {
  expect(rightsFinding(manifest(element))).toBeNull();
});

test.each<[string, string, string]>([
  ["the administrator's level", manifest(ADMINISTRATOR), 'level'],
  ['the highest level', manifest(HIGHEST), 'level'],
  ['another case of letters', manifest(LIVE.replace('asInvoker', 'asinvoker')), 'level'],
  ['no level', manifest('<requestedExecutionLevel uiAccess="false"/>'), 'level'],
  ['two elements, the second an administrator', manifest(LIVE, ADMINISTRATOR), 'level_count'],
  ['two elements, the second the highest', manifest(LIVE, HIGHEST), 'level_count'],
  ['the clean level in a comment only', manifest(`<!-- ${LIVE} -->`, ADMINISTRATOR), 'level'],
  [
    'the clean word in another attribute',
    manifest('<requestedExecutionLevel uiAccess="asInvoker" level="requireAdministrator"/>'),
    'level',
  ],
  [
    'the clean word in a prefixed attribute',
    manifest('<requestedExecutionLevel x:level="asInvoker" level="requireAdministrator"/>'),
    'level',
  ],
  ['no element', manifest(), 'level_count'],
  ['a comment without an end', manifest('<!--', LIVE), 'level_count'],
  ['an empty text', '', 'level_count'],
  ['the name in plain text', manifest('requestedExecutionLevel level="asInvoker"'), 'unread_form'],
  ['the name with no bracket before it', LIVE.slice(1), 'unread_form'],
  ['an element without an end', '<requestedExecutionLevel level="asInvoker"', 'unread_form'],
  ['an element too long to read', manifest(elementOfLength(MAX_ELEMENT)), 'unread_form'],
])('finds what is wrong: %s', (_name, text, what) => {
  expect(rightsFinding(text)?.what).toBe(what);
});

test('says what the setup file asks for', () => {
  expect(rightsFinding(manifest(ADMINISTRATOR))?.detail).toContain('"requireAdministrator"');
  expect(rightsFinding(manifest(LIVE, LIVE, LIVE))?.detail).toContain('3, not 1');
});

test('a setup file without a manifest is a finding', () => {
  expect(rightsFinding(null)?.what).toBe('no_manifest');
});

test('the clean level in a resource of another type does not count', () => {
  const setup = peFile({ manifest: manifest(LIVE), manifestType: 16, bits: 32 });
  expect(rightsFinding(peManifest(setup))?.what).toBe('no_manifest');
});
