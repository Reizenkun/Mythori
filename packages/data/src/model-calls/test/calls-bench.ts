import { randomUUIDv7 } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import {
  modelCalls,
  modelChoices,
  modelServiceModels,
  modelServices,
  roleHolds,
} from '../../database/index.ts';
import type { EventStore, NewEvent } from '../../events/index.ts';
import { EventHub } from '../../events/index.ts';
import type { MasterKey } from '../../keys/index.ts';
import { encryptServiceKey, randomMasterKey } from '../../keys/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../model-layer/index.ts';
import { holdOf } from '../store/role-holds.ts';
import { createModelCalls } from '../tools/attempt-calls.ts';
import type { CallsBench } from '../types/calls-bench.ts';
import type { CallFault } from '../types/model-calls.ts';
import { closeCallsDatabase, openCallsDatabase } from './calls-database.ts';

/** What the bench's clock shows until a test moves it: each test begins with it. */
export const CLOCK_START_MS = Date.parse('2026-12-01T10:00:00.000Z');

function unused(): never {
  throw new Error('a model call makes no such request of the events');
}

/** A store that keeps what it stored; an insert waits for the answer the test holds for it. */
class KeepingStore implements EventStore {
  readonly stored: NewEvent[] = [];
  readonly #holds: Promise<void>[] = [];
  readonly page = unused;
  readonly bounds = unused;
  readonly prune = unused;

  hold(): PromiseWithResolvers<void> {
    const answer = Promise.withResolvers<void>();
    // A refusal the test gives before the insert comes is heard by nobody else until then.
    answer.promise.catch(() => undefined);
    this.#holds.push(answer.promise);
    return answer;
  }

  async insert(event: NewEvent): Promise<{ id: number; createdAt: number }> {
    await this.#holds.shift();
    this.stored.push(event);
    return { id: this.stored.length, createdAt: 0 };
  }
}

/** For beforeAll. */
export async function openCallsBench(): Promise<CallsBench> {
  const { db, workspaceId, claimNew } = await openCallsDatabase();
  const masterKey = randomMasterKey();
  const faults: CallFault[] = [];
  const clock = { now: CLOCK_START_MS };
  const store = new KeepingStore();
  return {
    db,
    workspaceId,
    masterKey,
    faults,
    clock,
    events: store.stored,
    holdEvent: () => store.hold(),
    holdOfField: (field) => holdOf(db, { workspaceId, field }),
    clearHolds: async () => {
      await db.delete(roleHolds);
    },
    claimNew,
    ...serviceRows(db, workspaceId, masterKey),
    calls: (call, onFault = (fault) => faults.push(fault)) =>
      createModelCalls({
        db,
        masterKey,
        onFault,
        hub: new EventHub(store),
        now: () => clock.now,
        call,
      }),
    rowsOf: (attemptId) =>
      db
        .select()
        .from(modelCalls)
        .where(eq(modelCalls.attemptId, attemptId))
        .orderBy(asc(modelCalls.seq)),
  };
}

/** For afterAll. */
export function closeCallsBench(): Promise<void> {
  return closeCallsDatabase();
}

type ServiceRows = Pick<CallsBench, 'aServiceAt' | 'choose' | 'price' | 'clearChoices'>;

/** The writers of a service, of its list and of the choices, in the shape their own parts store. */
function serviceRows(db: Database, workspaceId: string, masterKey: MasterKey): ServiceRows {
  return {
    aServiceAt: async (baseUrl, serviceKey, sealedWith = masterKey) => {
      const id = randomUUIDv7();
      const key = encryptServiceKey(sealedWith, serviceKey);
      await db.insert(modelServices).values({
        id,
        workspaceId,
        name: 'service',
        kind: 'openai-compatible',
        baseUrl,
        keyCipher: key.cipher,
        keyHint: key.hint,
      });
      return id;
    },
    choose: async (field, serviceId, modelId, params = {}) => {
      const choice = { serviceId, modelId, params };
      await db
        .insert(modelChoices)
        .values({ workspaceId, field, ...choice })
        .onConflictDoUpdate({
          target: [modelChoices.workspaceId, modelChoices.field],
          set: choice,
        });
    },
    price: async (serviceId, modelId, pricing) => {
      const info: Omit<ModelInfo, 'id'> = {
        name: null,
        contextLength: null,
        maxOutputTokens: null,
        pricing,
        subscription: null,
        serviceTiers: null,
      };
      const listed = { listVersion: MODEL_LIST_VERSION, fetchedAt: new Date() };
      await db.insert(modelServiceModels).values({ serviceId, modelId, info, ...listed });
    },
    clearChoices: async () => {
      await db.delete(modelChoices).where(eq(modelChoices.workspaceId, workspaceId));
    },
  };
}
