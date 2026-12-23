import type { LinesAnswer, LineView } from '@mythori/shared/types/project/projects-api.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { REREAD_GAP_MS } from '../../../../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../../../../lib/types/api.ts';
import type { Trouble } from '../../../../../../../lib/types/trouble.ts';
import { createDrafts } from '../../tools/drafts.svelte.ts';
import { createScene } from '../../tools/scene.svelte.ts';
import { pass } from '../fakes/clock.ts';
import { linesChanged } from '../fakes/events.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { answerOf, lineOf, newSceneId } from '../fakes/scene-lines.ts';

const LINE = lineOf(1);
const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };
const SAVED = { text: 'typed', seq: 2, lastChangedBy: 'human' } as const;

function refused(code: string, details: Record<string, unknown> = {}): Trouble {
  return { status: 'refused', refusal: { httpStatus: 409, code, details } };
}

// The scene with one line, which is open with a text of the user's; nothing is out.
async function editing() {
  const held = heldDoors();
  const sceneId = newSceneId();
  const drafts = createDrafts(sceneId);
  const scene = createScene(sceneId, held.doors, drafts);
  const read = (line: LineView): ApiAnswer<LinesAnswer> => ({
    status: 'ok',
    value: answerOf(sceneId, [line]),
  });
  scene.start();
  await held.lines.give(0, read(LINE));
  await pass(REREAD_GAP_MS);
  drafts.open(LINE, 'pt-BR');
  drafts.edit(LINE.id, 'typed');
  const shownLine = () => (scene.lines.step === 'shown' ? scene.lines.answer.lines[0] : undefined);
  return { ...held, sceneId, scene, drafts, read, shownLine, draft: () => drafts.byLine[LINE.id] };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a save that went through', () => {
  test('shows the text at once, closes the line and reads the lines again', async () => {
    const { scene, saves, lines, shownLine, draft } = await editing();

    scene.save(LINE.id);
    expect(saves.calls[0]?.given).toEqual({
      lineId: LINE.id,
      edit: { language: 'pt-BR', text: 'typed', expectedSeq: 1, sourceRevision: 1 },
    });
    expect(draft()?.isSaving).toBe(true);
    expect(shownLine()).toEqual(LINE);
    await saves.give(0, { status: 'ok', value: { translation: SAVED } });

    expect(draft()).toBeUndefined();
    expect(shownLine()).toEqual({ ...LINE, translation: SAVED });
    expect(lines.calls).toHaveLength(2);
  });

  test('is not undone by a reading that left before it', async () => {
    const { scene, saves, lines, stream, sceneId, read, shownLine } = await editing();
    stream().onEvent(linesChanged(sceneId));
    expect(lines.calls).toHaveLength(2);
    scene.save(LINE.id);
    await saves.give(0, { status: 'ok', value: { translation: SAVED } });

    await lines.give(1, read(LINE));
    expect(shownLine()?.translation).toEqual(SAVED);

    await pass(REREAD_GAP_MS);
    await lines.give(2, read(LINE));
    expect(lines.calls).toHaveLength(3);
  });

  test('is sent once, and what is typed or pressed until its answer changes nothing', async () => {
    const { scene, saves, drafts, draft } = await editing();

    scene.save(LINE.id);
    scene.save(LINE.id);
    drafts.edit(LINE.id, 'typed later');
    drafts.cancel(LINE.id);
    await saves.give(0, TIMEOUT);

    expect(saves.calls).toHaveLength(1);
    expect(draft()?.text).toBe('typed');
  });

  test('closes the line also when the page was left meanwhile, and asks nothing', async () => {
    const { scene, saves, lines, draft } = await editing();
    scene.save(LINE.id);

    scene.stop();
    await saves.give(0, { status: 'ok', value: { translation: SAVED } });

    expect(draft()).toBeUndefined();
    expect(lines.calls).toHaveLength(1);
  });
});

describe('a save refused because the line changed', () => {
  const newer = lineOf(1, { translation: { text: 'new', seq: 5, lastChangedBy: 'human' } });

  test('keeps the text, shows the new one, and the second save replaces that', async () => {
    const { scene, saves, lines, read, shownLine, draft } = await editing();
    scene.save(LINE.id);

    await saves.give(0, refused('line.changed'));
    expect(draft()).toMatchObject({ text: 'typed', isSaving: true, note: null });
    await lines.give(1, read(newer));

    expect(shownLine()).toEqual(newer);
    expect(draft()).toMatchObject({
      text: 'typed',
      isSaving: false,
      note: { kind: 'changed', isShown: true },
    });
    scene.save(LINE.id);
    expect(saves.calls[1]?.given.edit).toMatchObject({ text: 'typed', expectedSeq: 5 });
  });

  test('says that the new text is still to be read when the reading failed', async () => {
    const { scene, saves, lines, read, draft } = await editing();
    scene.save(LINE.id);
    await saves.give(0, refused('line.changed'));

    await lines.give(1, TIMEOUT);
    expect(draft()).toMatchObject({
      text: 'typed',
      expectedSeq: 1,
      note: { kind: 'changed', isShown: false },
    });

    await pass(REREAD_GAP_MS);
    scene.reread();
    await lines.give(2, read(newer));
    expect(draft()).toMatchObject({ text: 'typed', expectedSeq: 5, note: { isShown: true } });
  });

  test('keeps the text when the page was left meanwhile', async () => {
    const { scene, saves, draft } = await editing();
    scene.save(LINE.id);

    scene.stop();
    await saves.give(0, refused('line.changed'));

    expect(draft()).toMatchObject({ text: 'typed', isSaving: false, note: { kind: 'changed' } });
  });
});

test('a save refused because the original changed takes the new original', async () => {
  const { scene, saves, lines, read, draft } = await editing();
  scene.save(LINE.id);

  await saves.give(0, refused('line.original_changed'));
  await lines.give(1, read({ ...LINE, source: 'another original', sourceRevision: 2 }));

  expect(draft()).toMatchObject({ text: 'typed', note: { kind: 'original_changed' } });
  scene.save(LINE.id);
  expect(saves.calls[1]?.given.edit).toMatchObject({ expectedSeq: 1, sourceRevision: 2 });
});

test('a save refused because the line is closed shows the line closed', async () => {
  const { scene, saves, lines, read, shownLine, draft } = await editing();
  scene.save(LINE.id);

  await saves.give(0, refused('line.closed'));
  await lines.give(1, read({ ...LINE, isClosed: true }));

  expect(shownLine()?.isClosed).toBe(true);
  expect(draft()).toMatchObject({ text: 'typed', isSaving: false, note: { kind: 'closed' } });
});

describe('a save the checks refused', () => {
  const letter = { code: 'line.source_left', found: 'ア' } as const;
  const mark = { code: 'line.request_mark', found: '(speaker: Aki)' } as const;

  test('names what they found, and the next save goes with the checks it is given', async () => {
    const { scene, saves, lines, draft } = await editing();
    scene.save(LINE.id);
    await saves.give(0, refused('line.refused', { checks: [letter] }));
    expect(draft()).toMatchObject({
      text: 'typed',
      isSaving: false,
      note: { kind: 'refused_by_checks', checks: [letter] },
    });
    expect(lines.calls).toHaveLength(1);

    scene.save(LINE.id, ['line.source_left']);
    expect(saves.calls[1]?.given.edit.keptAgainst).toEqual(['line.source_left']);
    await saves.give(1, refused('line.refused', { checks: [mark] }));

    expect(draft()?.note).toEqual({ kind: 'refused_by_checks', checks: [letter, mark] });
  });

  test.each([
    { name: 'none are named', details: {} },
    { name: 'the list is empty', details: { checks: [] } },
    {
      name: 'one of them is unknown',
      details: { checks: [letter, { code: 'line.unknown', found: 'a' }] },
    },
  ])('is told as any other refusal when $name', async ({ details }) => {
    const { scene, saves, draft } = await editing();
    const trouble = refused('line.refused', details);
    scene.save(LINE.id);

    await saves.give(0, trouble);

    expect(draft()).toMatchObject({ text: 'typed', isSaving: false });
    expect(draft()?.note).toEqual({ kind: 'trouble', trouble });
  });
});

test.each([
  { name: 'a busy line', answer: refused('line.busy'), note: { kind: 'busy' } },
  {
    name: 'a refusal of another kind',
    answer: refused('server.unexpected'),
    note: { kind: 'trouble', trouble: refused('server.unexpected') },
  },
  { name: 'no answer', answer: TIMEOUT, note: { kind: 'trouble', trouble: TIMEOUT } },
])('$name leaves the text to be saved again as it is', async ({ answer, note }) => {
  const { scene, saves, lines, draft } = await editing();
  scene.save(LINE.id);

  await saves.give(0, answer);

  expect(draft()).toMatchObject({ text: 'typed', expectedSeq: 1, isSaving: false, note });
  expect(lines.calls).toHaveLength(1);
});
