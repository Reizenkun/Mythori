import { describe, expect, test } from 'vitest';
import { createDrafts, keptDrafts } from '../../tools/drafts.svelte.ts';
import { lineOf, newSceneId } from '../fakes/scene-lines.ts';

const LINE = lineOf(7);

function open(line = LINE) {
  const drafts = createDrafts(newSceneId());
  drafts.open(line, 'pt-BR');
  return drafts;
}

describe('a line that is opened', () => {
  test('starts from its translation and remembers the versions the user saw', () => {
    expect(open().byLine).toEqual({
      [LINE.id]: {
        lineId: LINE.id,
        number: 7,
        language: 'pt-BR',
        text: 'text 7',
        expectedSeq: 1,
        sourceRevision: 1,
        isSaving: false,
        note: null,
      },
    });
  });

  test('without a translation starts from an empty text and no version', () => {
    const line = lineOf(7, { translation: null });

    expect(open(line).byLine[line.id]).toMatchObject({ text: '', expectedSeq: null });
  });

  test('a second time keeps what was typed', () => {
    const drafts = open();
    drafts.edit(LINE.id, 'typed');

    drafts.open({ ...LINE, translation: { text: 'new', seq: 2, lastChangedBy: 'model' } }, 'ko');

    expect(drafts.byLine[LINE.id]).toMatchObject({
      text: 'typed',
      expectedSeq: 1,
      language: 'pt-BR',
    });
  });

  test('that is closed for translation is not', () => {
    expect(open(lineOf(7, { isClosed: true })).byLine).toEqual({});
  });

  test('leaves the page at "Cancel", and the others stay', () => {
    const drafts = open();
    const other = lineOf(8);
    drafts.open(other, 'pt-BR');

    drafts.cancel(LINE.id);

    expect(Object.keys(drafts.byLine)).toEqual([other.id]);
  });
});

describe('send()', () => {
  test.each(['', '  ', '\n'])('of the empty text %j sends nothing and says so', (text) => {
    const drafts = open();
    drafts.edit(LINE.id, text);

    expect(drafts.send(LINE.id)).toBeNull();
    expect(drafts.byLine[LINE.id]).toMatchObject({ isSaving: false, note: { kind: 'empty' } });

    drafts.edit(LINE.id, 'typed');
    expect(drafts.byLine[LINE.id]?.note).toBeNull();
  });

  test('gives the edit, and until its end nothing changes the text', () => {
    const drafts = open();
    drafts.edit(LINE.id, 'typed');

    expect(drafts.send(LINE.id)).toEqual({
      language: 'pt-BR',
      text: 'typed',
      expectedSeq: 1,
      sourceRevision: 1,
    });
    expect(drafts.send(LINE.id)).toBeNull();
    drafts.edit(LINE.id, 'typed later');
    drafts.cancel(LINE.id);

    expect(drafts.byLine[LINE.id]).toMatchObject({ text: 'typed', isSaving: true, note: null });
  });
});

describe('a text refused because the line changed', () => {
  const changed = { kind: 'changed', isShown: false } as const;
  const newer = lineOf(7, { translation: { text: 'new', seq: 2, lastChangedBy: 'human' } });

  test('takes the version the page shows, and stays as it was typed', () => {
    const drafts = open();
    drafts.edit(LINE.id, 'typed');
    drafts.send(LINE.id);

    drafts.refused(LINE.id, changed, [lineOf(6), newer]);

    expect(drafts.byLine[LINE.id]).toMatchObject({
      text: 'typed',
      expectedSeq: 2,
      isSaving: false,
      note: { kind: 'changed', isShown: true },
    });
  });

  test('waits for the new version while the page shows the old one or other lines', () => {
    const drafts = open();
    drafts.send(LINE.id);

    drafts.refused(LINE.id, changed, [LINE]);
    drafts.seen([lineOf(8)]);
    expect(drafts.byLine[LINE.id]).toMatchObject({ expectedSeq: 1, note: changed });

    drafts.seen([newer]);
    expect(drafts.byLine[LINE.id]).toMatchObject({ expectedSeq: 2, note: { isShown: true } });
  });

  test('is not taken over a version that came after the one the user was told of', () => {
    const drafts = open();
    drafts.send(LINE.id);
    drafts.refused(LINE.id, changed, [newer]);

    drafts.seen([lineOf(7, { translation: { text: 'newest', seq: 3, lastChangedBy: 'human' } })]);

    expect(drafts.byLine[LINE.id]?.expectedSeq).toBe(2);
  });

  test('takes a new original alone when it was the original that changed', () => {
    const drafts = open();
    drafts.send(LINE.id);

    drafts.refused(LINE.id, { kind: 'original_changed', isShown: false }, [
      { ...newer, sourceRevision: 2 },
    ]);

    expect(drafts.byLine[LINE.id]).toMatchObject({
      expectedSeq: 1,
      sourceRevision: 2,
      note: { kind: 'original_changed', isShown: true },
    });
  });
});

test('a new version that no save was refused for leaves the draft as it was opened', () => {
  const drafts = open();
  drafts.edit(LINE.id, 'typed');
  const before = drafts.byLine[LINE.id];

  drafts.seen([lineOf(7, { translation: { text: 'new', seq: 2, lastChangedBy: 'model' } })]);

  expect(drafts.byLine[LINE.id]).toEqual(before);
});

test('the kept drafts of a scene are the same each time, and no other scene has them', () => {
  const sceneId = newSceneId();
  keptDrafts(sceneId).open(LINE, 'pt-BR');

  expect(Object.keys(keptDrafts(sceneId).byLine)).toEqual([LINE.id]);
  expect(keptDrafts(newSceneId()).byLine).toEqual({});
});
