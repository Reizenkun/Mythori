import { masterKeyFromText } from '@mythori/data/keys/index.ts';
import type { ModelCalls } from '@mythori/data/model-calls/index.ts';
import { createModelCalls } from '@mythori/data/model-calls/index.ts';
import type { JobKind } from '@mythori/data/queue/index.ts';
import { createQueue } from '@mythori/data/queue/index.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { MASTER_KEY, openDataOf } from './real-program.ts';
import type { CallingJob } from './types/run-journey.ts';

/** The model role the job calls. */
export const JOB_FIELD = 'middle';
/** Words the model layer reads as a model that will not answer, not as a service that failed. */
export const UNANSWERED_WORDS = 'content_policy';
/** The longest the job waits after its first call to be let go on. */
export const HELD_LIMIT_MS = 60_000;

const KIND = 'echo-call';
const SCOPE = 'scope-1';

/**
 * A job that makes one call in each attempt and hands on what the service said in both ways a kind
 * can: its first failure is thrown, a later one is its reason. After a call that made its role
 * wait, the first such time, it stays at work until it is let go on.
 */
export function callingJob(): CallingJob {
  const troubles: string[] = [];
  const released = Promise.withResolvers<void>();
  let calls: ModelCalls | null = null;
  let hasWaited = false;
  let hasFailed = false;
  const kind: JobKind = {
    name: KIND,
    role: JOB_FIELD,
    work: async ({ claimed, signal }) => {
      if (calls === null) {
        throw new Error('the job began before its calling point was made');
      }
      const attempt = calls.ofAttempt(claimed);
      const result = await attempt.call({
        field: JOB_FIELD,
        system: 'Translate each line.',
        user: '1. αβγ жзи 字',
        schema: translationChunkOutput,
        signal,
      });
      const usage = attempt.usage();
      if (result.kind === 'ok') {
        return { kind: 'done', write: async () => undefined, usage };
      }
      if (result.kind === 'failed') {
        const { errorClass, detail } = result.classified;
        const words = result.reason ?? detail;
        if (!hasFailed) {
          hasFailed = true;
          throw new Error(`${errorClass}: ${words}`);
        }
        return { kind: 'failed', errorClass, reason: words, usage };
      }
      if (result.kind === 'waits' && !hasWaited) {
        hasWaited = true;
        if (!(await endsInTime(released.promise, signal))) {
          troubles.push(`the job was not let go on within ${HELD_LIMIT_MS} ms`);
        }
      }
      return { kind: 'handBack', usage };
    },
  };
  return {
    kind,
    add: async (program) => {
      const { db, hub, account } = openDataOf(program);
      calls = createModelCalls({
        db,
        masterKey: masterKeyFromText(MASTER_KEY),
        hub,
        onFault: ({ message }) => {
          troubles.push(message);
        },
      });
      const { workspaceId } = account;
      const id = await createQueue(db).enqueue({ workspaceId, kind: KIND, scope: SCOPE });
      return { id, kind: KIND, scope: SCOPE };
    },
    release: released.resolve,
    troubles,
  };
}

/** Waits for the release or the abort; false when neither came within HELD_LIMIT_MS. */
async function endsInTime(released: Promise<void>, signal: AbortSignal): Promise<boolean> {
  const { promise: ended, resolve: end } = Promise.withResolvers<boolean>();
  const onAbort = (): void => end(true);
  const timer = setTimeout(() => end(false), HELD_LIMIT_MS);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal.aborted) {
      return true;
    }
    return await Promise.race([released.then(() => true), ended]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
