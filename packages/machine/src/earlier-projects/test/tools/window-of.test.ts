import { afterEach, describe, expect, test, vi } from 'vitest';
import { placesOf } from '../../tools/window-of.ts';
import type { EarlierLine } from '../../types/earlier.ts';
import { lineRow, projectRows, refusalFrom } from '../project-rows.ts';

function placesFor(windows: Record<string, unknown>, ...lines: Partial<EarlierLine>[]) {
  const adapterManifest = JSON.stringify({ engine: 'any', windows });
  return placesOf(projectRows({ adapterManifest, lines: lines.map(lineRow) }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

const TALK = { kinds: ['dialogue', 'narration'] };

describe('the place of a line', () => {
  test('is the first window of its kind whose pattern takes its position', () => {
    const windows = {
      talk: TALK,
      choices: { kinds: ['choice'], match: '^menu/' },
      letter: { kinds: ['narration'], match: '^письмо/' },
      board: { kinds: ['narration'], match: '/3$' },
    };
    const { placeOfLine } = placesFor(
      windows,
      { kind: 'narration', locator: 'письмо/3' },
      { kind: 'narration', locator: 'story/3' },
      { kind: 'dialogue', locator: 'письмо/3' },
    );
    expect(placeOfLine).toEqual(['letter', 'board', 'talk']);
  });

  test('is else the first window of its kind that has no pattern', () => {
    const windows = {
      letter: { kinds: ['narration'], match: '^письмо/' },
      menu: { kinds: ['choice'] },
      talk: TALK,
      other: TALK,
    };
    const { placeOfLine } = placesFor(windows, { kind: 'narration', locator: 'story/3' });
    expect(placeOfLine).toEqual(['talk']);
  });

  test('is made from its kind when no window shows it, one for each kind', () => {
    const windows = { talk: TALK, tip: { kinds: ['system'], match: '^tip/' } };
    const { places, placeOfLine, counts } = placesFor(
      windows,
      { kind: 'system', locator: 'title/1' },
      { kind: 'choice' },
      { kind: 'system', locator: 'title/2' },
      { kind: 'dialogue' },
    );
    expect(placeOfLine).toEqual(['system', 'choice', 'system', 'talk']);
    expect(places).toEqual([
      { name: 'talk', origin: 'adapter', window: windows.talk },
      { name: 'tip', origin: 'adapter', window: windows.tip },
      { name: 'system', origin: 'line_kind', window: null },
      { name: 'choice', origin: 'line_kind', window: null },
    ]);
    expect(counts).toEqual({
      placesFromWindows: 2,
      placesFromLineKind: 2,
      linesWithoutWindow: 3,
      windowsWithoutLines: 1,
    });
  });

  test('has a name of its own when a window of another kind bears the name of the kind', () => {
    const windows = { choice: TALK, 'kind: choice': TALK };
    const { places, placeOfLine } = placesFor(windows, { kind: 'choice' });
    expect(placeOfLine).toEqual(['kind: kind: choice']);
    expect(places.map((place) => place.name)).toEqual([
      'choice',
      'kind: choice',
      'kind: kind: choice',
    ]);
  });

  test('is made from its kind in a project that uses no adapter', () => {
    const { places } = placesOf(projectRows());
    expect(places).toEqual([{ name: 'dialogue', origin: 'line_kind', window: null }]);
  });
});

describe('the adapter', () => {
  test('gives each window as it is written: nothing filled in, nothing dropped', () => {
    const written = { ...TALK, widthPx: null, сверх: [1], font: { sizePx: 24 } };
    const { places } = placesFor({ talk: written });
    expect(places[0]?.window).toEqual(written);
  });

  test('is refused for a pattern that does not compile, by the name of the window', () => {
    const windows = { talk: TALK, 'окно писем': { kinds: ['choice'], match: '(письмо' } };
    const { reason, message } = refusalFrom(() => placesFor(windows, { kind: 'dialogue' }));
    expect(reason).toBe('bad_window_pattern');
    expect(message).toContain('the window окно писем of the adapter');
    expect(message).not.toContain('(письмо');
  });

  test('is refused for a pattern that fails at its first use, by the name of the window', () => {
    const match = '^письмо/';
    const runs = RegExp.prototype.test;
    // Which pattern is too large depends on the engine's version, so the failure is made here.
    vi.spyOn(RegExp.prototype, 'test').mockImplementation(function (this: RegExp, text) {
      if (this.source === new RegExp(match).source) {
        throw new SyntaxError(`Invalid regular expression: /${match}/: too large`);
      }
      return runs.call(this, text);
    });
    const windows = { talk: TALK, 'окно писем': { kinds: ['choice'], match } };
    expect(placesFor(windows, { kind: 'dialogue' }).placeOfLine).toEqual(['talk']);
    const { reason, message } = refusalFrom(() => placesFor(windows, { kind: 'choice' }));
    expect(reason).toBe('bad_window_pattern');
    expect(message).toContain('the window окно писем of the adapter');
    expect(message).not.toContain('письмо/');
  });

  const OTHER_FORMS = [
    '{"windows": секрет',
    '["секрет"]',
    '{"engine":"секрет"}',
    '{"windows":["секрет"]}',
    '{"windows":{"секрет":5}}',
    '{"windows":{"секрет":{}}}',
    '{"windows":{"секрет":{"kinds":[1]}}}',
    '{"windows":{"секрет":{"kinds":["choice"],"match":5}}}',
  ];

  test.each(OTHER_FORMS)('is refused when its text is %s', (adapterManifest) => {
    const { reason, message } = refusalFrom(() => placesOf(projectRows({ adapterManifest })));
    expect(reason).toBe('not_this_format');
    expect(message).toContain('the column manifest of the table app_adapter_versions');
    expect(message).toContain('in the row of the project p1');
    expect(message).not.toContain('секрет');
  });
});
