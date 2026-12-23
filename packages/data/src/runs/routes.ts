import { RUN_NONE, RUN_PATH, runAction } from '@mythori/shared/contract/run-api.ts';
import type { RunAction, RunSnapshot, RunStateAnswer } from '@mythori/shared/types/runs.ts';
import { Elysia, status } from 'elysia';
import { z } from 'zod';
import { snapshotOf } from './store/snapshot.ts';
import type { Run, RunsAccess } from './types/runs.ts';

async function answerSnapshot({ db, hub, workspaceId }: RunsAccess): Promise<RunSnapshot> {
  // Read before the snapshot: a change of a run, and of a model role's hold, is committed before
  // its event is published, so the snapshot holds what any event up to this id tells of either,
  // also one that commits late and is not sent again.
  const bounds = await hub.store.bounds();
  const snapshot = await snapshotOf(db, workspaceId);
  return { lastEventId: bounds?.newest ?? 0, ...snapshot };
}

/** The live run as it stands after the call; null when there is none to pause, resume or stop. */
function runAfter(access: RunsAccess, action: RunAction): Promise<Run | null> {
  const { control, workspaceId, userId } = access;
  if (action === 'start') {
    return control.start({ workspaceId, startedBy: userId });
  }
  return control[action](workspaceId);
}

async function answerAction(access: RunsAccess, action: RunAction) {
  const run = await runAfter(access, action);
  if (run === null) {
    return status(409, { error: { code: RUN_NONE } });
  }
  const answer: RunStateAnswer = { runId: run.id, state: run.state };
  return answer;
}

/**
 * The run of the workspace the access names: its snapshot, and the calls that start, pause, resume
 * and stop it. No route ends a run.
 */
export function runsRoutes(access: (request: Request) => RunsAccess) {
  return new Elysia()
    .get(RUN_PATH, ({ request }) => answerSnapshot(access(request)))
    .post(
      `${RUN_PATH}/:action`,
      ({ request, params }) => answerAction(access(request), params.action),
      { params: z.object({ action: runAction }) },
    );
}
