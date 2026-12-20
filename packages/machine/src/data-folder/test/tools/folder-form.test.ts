import { describe, expect, test } from 'vitest';
import { folderForm } from '../../tools/folder-form.ts';

// Hostile texts stay far below this: the rules read a path in one pass.
const HOSTILE_LIMIT_MS = 1000;
const HOSTILE_LENGTH = 200_000;

// Each text and the folder it names once its '.' and '..' are resolved.
const WINDOWS_ACCEPTED = [
  { text: String.raw`C:\data`, folder: String.raw`C:\data` },
  { text: 'c:/data/', folder: String.raw`c:\data` },
  { text: String.raw`C:\a\.\b\..\c`, folder: String.raw`C:\a\c` },
  { text: String.raw`C:\\a\\b`, folder: String.raw`C:\a\b` },
  { text: 'C:\\', folder: 'C:\\' },
  { text: String.raw`C:\папка\数据 dir`, folder: String.raw`C:\папка\数据 dir` },
  { text: String.raw`C:\a\.hidden`, folder: String.raw`C:\a\.hidden` },
  { text: String.raw`C:\a\b.c`, folder: String.raw`C:\a\b.c` },
  // Names that only begin like a device's.
  { text: String.raw`C:\a\console`, folder: String.raw`C:\a\console` },
  { text: String.raw`C:\a\com10`, folder: String.raw`C:\a\com10` },
  { text: String.raw`C:\a\null`, folder: String.raw`C:\a\null` },
  // The rules read the resolved folder: a name '..' takes away never reaches the disk.
  { text: String.raw`C:\a.\..\b`, folder: String.raw`C:\b` },
];

const WINDOWS_NOT_ABSOLUTE = [
  'C:data',
  'C:',
  String.raw`\data`,
  'data',
  String.raw`.\data`,
  '',
  String.raw`\\srv\share\x`,
  String.raw`\\?\C:\x`,
  String.raw`\\.\C:\x`,
  String.raw`\\?\UNC\srv\share\x`,
  String.raw`\\?\Volume{b75e2c83-0000-0000-0000-602f00000000}\x`,
];

const WINDOWS_BAD_NAMES = [
  String.raw`C:\a.\b`,
  String.raw`C:\a\b.`,
  String.raw`C:\a \b`,
  String.raw`C:\a\b `,
  String.raw`C:\a\...\b`,
  String.raw`C:\nul`,
  String.raw`C:\NUL\b`,
  String.raw`C:\a\aux.txt`,
  String.raw`C:\a\com1`,
  String.raw`C:\a\COM¹`,
  String.raw`C:\a\lpt9.x.y`,
  String.raw`C:\a\nul .txt`,
  String.raw`C:\a\CONOUT$`,
  String.raw`C:\a<b`,
  String.raw`C:\a>b`,
  String.raw`C:\a\b:c`,
  String.raw`C:\a"b`,
  String.raw`C:\a|b`,
  String.raw`C:\a?b`,
  String.raw`C:\a*b`,
  'C:\\a\tb',
  'C:\\a\0b',
  // A null is told before the root is read.
  'data\0',
];

const POSIX_ACCEPTED = [
  { text: '/srv/data', folder: '/srv/data' },
  { text: '/srv/data/', folder: '/srv/data' },
  { text: '/srv/./a/../data', folder: '/srv/data' },
  { text: '/', folder: '/' },
  // Windows' rules on names do not hold here.
  { text: '/srv/a:b /nul.', folder: '/srv/a:b /nul.' },
];

const POSIX_NOT_ABSOLUTE = ['srv/data', './data', '', String.raw`C:\data`];

const HIGH_UNIT = String.fromCharCode(0xd800);
const LOW_UNIT = String.fromCharCode(0xdc00);
// U+20000, a letter beyond the basic plane, as the pair of units that writes it.
const PAIR = String.fromCharCode(0xd840, 0xdc00);

// Node makes a folder whose name holds a lone unit under another name, with U+FFFD in its place:
// the record and the screen would name one folder while the data lies in another.
const NOT_WELL_FORMED_NAMES = [
  { what: 'a lone high unit inside a name', name: `a${HIGH_UNIT}x` },
  { what: 'a lone low unit inside a name', name: `a${LOW_UNIT}x` },
  { what: 'a low unit followed by a high one', name: `a${LOW_UNIT}${HIGH_UNIT}x` },
  { what: "a lone high unit as the text's last unit", name: `a${HIGH_UNIT}` },
];

// The piece repeated up to the hostile length.
function filled(piece: string): string {
  return piece.repeat(Math.ceil(HOSTILE_LENGTH / piece.length));
}

const HOSTILE_WINDOWS_TEXTS = [
  { name: 'separators', text: `C:${filled('\\')}` },
  { name: 'dots', text: `C:\\${filled('.')}` },
  { name: "'.' names", text: `C:${filled('\\.')}` },
  { name: "'..' names", text: `C:${filled('\\..')}` },
  // A device name's pattern backtracks over the spaces before a name's end.
  { name: 'a device name and spaces', text: `C:\\nul${filled(' ')}x` },
  { name: 'many device names and spaces', text: `C:${filled(`\\com1${' '.repeat(50)}x`)}` },
];

describe('folderForm on Windows', () => {
  test.each(WINDOWS_ACCEPTED)('accepts $text as $folder', ({ text, folder }) => {
    expect(folderForm(text, 'win32')).toEqual({ ok: true, folder });
  });

  test.each(WINDOWS_NOT_ABSOLUTE)('refuses %j as not absolute', (text) => {
    expect(folderForm(text, 'win32')).toEqual({ ok: false, problem: 'not_absolute' });
  });

  test.each(WINDOWS_BAD_NAMES)('refuses %j as a bad name', (text) => {
    expect(folderForm(text, 'win32')).toEqual({ ok: false, problem: 'bad_name' });
  });

  test.each(NOT_WELL_FORMED_NAMES)('refuses $what as a bad name', ({ name }) => {
    const text = `C:\\data\\${name}`;
    expect(folderForm(text, 'win32')).toEqual({ ok: false, problem: 'bad_name' });
  });

  test('accepts a pair of units and keeps it', () => {
    const text = `C:\\data\\a${PAIR}x`;
    expect(folderForm(text, 'win32')).toEqual({ ok: true, folder: text });
  });
});

describe('folderForm elsewhere', () => {
  test.each(POSIX_ACCEPTED)('accepts $text as $folder', ({ text, folder }) => {
    expect(folderForm(text, 'posix')).toEqual({ ok: true, folder });
  });

  test.each(POSIX_NOT_ABSOLUTE)('refuses %j as not absolute', (text) => {
    expect(folderForm(text, 'posix')).toEqual({ ok: false, problem: 'not_absolute' });
  });

  test('refuses a null as a bad name', () => {
    expect(folderForm('/a\0b', 'posix')).toEqual({ ok: false, problem: 'bad_name' });
  });

  test.each(NOT_WELL_FORMED_NAMES)('refuses $what as a bad name', ({ name }) => {
    expect(folderForm(`/data/${name}`, 'posix')).toEqual({ ok: false, problem: 'bad_name' });
  });

  test('accepts a pair of units and keeps it', () => {
    const text = `/data/a${PAIR}x`;
    expect(folderForm(text, 'posix')).toEqual({ ok: true, folder: text });
  });
});

describe('folderForm on hostile texts', () => {
  test.each(HOSTILE_WINDOWS_TEXTS)('reads $name in under a second', ({ text }) => {
    const start = performance.now();
    folderForm(text, 'win32');
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(HOSTILE_LIMIT_MS);
  });

  test('reads slashes elsewhere in under a second', () => {
    const start = performance.now();
    folderForm(filled('/'), 'posix');
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(HOSTILE_LIMIT_MS);
  });
});
