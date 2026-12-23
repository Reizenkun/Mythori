// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { createDrafts } from '../../tools/drafts.svelte.ts';
import { lineOf, newSceneId } from '../fakes/scene-lines.ts';

const LINE = lineOf(7);
const OTHER = lineOf(8);

// The drafts of a scene, with this text typed into the line 7.
function typed(sceneId: string, text = 'typed') {
  const drafts = createDrafts(sceneId);
  drafts.open(LINE, 'pt-BR');
  drafts.edit(LINE.id, text);
  return drafts;
}

function denied(): never {
  throw new DOMException('The operation is insecure.', 'SecurityError');
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('a typed text is there at the next start as it was last typed, in its own scene alone', () => {
  const sceneId = newSceneId();
  const drafts = typed(sceneId);
  drafts.open(OTHER, 'pt-BR');
  drafts.edit(OTHER.id, 'typed too');
  drafts.edit(LINE.id, 'typed on');

  const { byLine } = createDrafts(sceneId);

  expect(byLine[LINE.id]).toEqual({
    lineId: LINE.id,
    number: 7,
    language: 'pt-BR',
    text: 'typed on',
    expectedSeq: 1,
    sourceRevision: 1,
    isSaving: false,
    note: null,
  });
  expect(byLine[OTHER.id]?.text).toBe('typed too');
  expect(createDrafts(newSceneId()).byLine).toEqual({});
});

test('a text of a line that had no translation is there too', () => {
  const sceneId = newSceneId();
  const drafts = createDrafts(sceneId);
  drafts.open(lineOf(7, { translation: null }), 'pt-BR');
  drafts.edit(LINE.id, 'typed');

  expect(createDrafts(sceneId).byLine[LINE.id]).toMatchObject({ text: 'typed', expectedSeq: null });
});

test('it comes back with the versions it was opened on, whatever the page showed later', () => {
  const sceneId = newSceneId();
  const drafts = typed(sceneId);
  const newer = lineOf(7, { translation: { text: 'new', seq: 2, lastChangedBy: 'human' } });
  drafts.send(LINE.id);
  drafts.refused(LINE.id, { kind: 'changed', isShown: false }, [newer]);
  drafts.edit(LINE.id, 'typed on');
  expect(drafts.byLine[LINE.id]?.expectedSeq).toBe(2);

  expect(createDrafts(sceneId).byLine[LINE.id]).toMatchObject({ text: 'typed on', expectedSeq: 1 });
});

test('a text that is being saved is kept until the save went through', () => {
  const sceneId = newSceneId();
  const drafts = typed(sceneId);

  drafts.send(LINE.id);
  expect(createDrafts(sceneId).byLine[LINE.id]).toMatchObject({ text: 'typed', isSaving: false });

  drafts.saved(LINE.id);
  expect(createDrafts(sceneId).byLine).toEqual({});
});

test('"Cancel" drops the text for good, also one that came back', () => {
  const sceneId = newSceneId();
  typed(sceneId);

  createDrafts(sceneId).cancel(LINE.id);

  expect(createDrafts(sceneId).byLine).toEqual({});
});

test('a text that came back is kept as it is typed on', () => {
  const sceneId = newSceneId();
  typed(sceneId);

  createDrafts(sceneId).edit(LINE.id, 'typed on');

  expect(createDrafts(sceneId).byLine[LINE.id]?.text).toBe('typed on');
});

test.each(['', '{', 'null', '{"text":"typed"}'])('a stored value %j is passed over', (value) => {
  const sceneId = newSceneId();
  typed(sceneId);
  const [key] = Object.keys(localStorage);
  localStorage.setItem(key?.replace(LINE.id, OTHER.id) ?? '', value);
  expect(localStorage.length).toBe(2);

  expect(Object.keys(createDrafts(sceneId).byLine)).toEqual([LINE.id]);
});

test('a storage that refuses leaves the drafts of the window as they are', () => {
  vi.stubGlobal('localStorage', { setItem: denied, removeItem: denied });
  const drafts = typed(newSceneId());

  expect(drafts.byLine[LINE.id]?.text).toBe('typed');
  expect(drafts.send(LINE.id)?.text).toBe('typed');
  drafts.saved(LINE.id);
  expect(drafts.byLine).toEqual({});
});
