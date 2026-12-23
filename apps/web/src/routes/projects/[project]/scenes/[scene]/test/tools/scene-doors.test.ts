import { afterEach, beforeEach, expect, test } from 'vitest';
import { stubFetch } from '../../../../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { windowSceneDoors } from '../../tools/scene-doors.ts';
import { jobOf } from '../fakes/scene-job.ts';
import { answerOf, lineOf, linesUpTo, newSceneId, PROJECT_ID } from '../fakes/scene-lines.ts';

beforeEach(() => {
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(() => {
  removeFakeShell();
});

test('the lines are asked by their window, with no language, and the answer is read', async () => {
  const sceneId = newSceneId();
  const answer = answerOf(sceneId, linesUpTo(3));
  const calls = stubFetch(() => Response.json(answer));

  const read = await windowSceneDoors(PROJECT_ID, sceneId).lines(
    { from: 200, to: 400 },
    new AbortController().signal,
  );

  expect(read).toEqual({ status: 'ok', value: answer });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    method: 'GET',
    url: `http://127.0.0.1:4100/api/projects/${PROJECT_ID}/scenes/${sceneId}/lines?from=200&to=400`,
    body: null,
  });
});

test('an id of the address that holds signs of its own stays one part of the path', async () => {
  const calls = stubFetch(() => Response.json({}));

  await windowSceneDoors('a/b', 'c?d').lines({ from: 0, to: 200 }, new AbortController().signal);

  expect(calls[0]?.url).toBe(
    'http://127.0.0.1:4100/api/projects/a%2Fb/scenes/c%3Fd/lines?from=0&to=200',
  );
});

test('an edit is put to its line, and the answer is the translation as it is kept', async () => {
  const { id } = lineOf(4);
  const translation = { text: 'typed', seq: 3, lastChangedBy: 'human' } as const;
  const calls = stubFetch(() => Response.json({ translation }));
  const edit = { language: 'pt-BR', text: 'typed', expectedSeq: 2, sourceRevision: 1 };

  const saved = await windowSceneDoors(PROJECT_ID, newSceneId()).save(id, edit);

  expect(saved).toEqual({ status: 'ok', value: { translation } });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    method: 'PUT',
    url: `http://127.0.0.1:4100/api/projects/${PROJECT_ID}/lines/${id}/translation`,
  });
  expect(JSON.parse(calls[0]?.body ?? '')).toEqual(edit);
});

test('the cancel is posted to the translation of the scene, and the answer is its job', async () => {
  const sceneId = newSceneId();
  const answer = { job: jobOf('cancelled') };
  const calls = stubFetch(() => Response.json(answer));

  const cancelled = await windowSceneDoors(PROJECT_ID, sceneId).cancel();

  expect(cancelled).toEqual({ status: 'ok', value: answer });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    method: 'POST',
    url: `http://127.0.0.1:4100/api/projects/${PROJECT_ID}/scenes/${sceneId}/translation/cancel`,
    body: null,
  });
});
