import { randomUUIDv7 } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import {
  modelCalls,
  modelChoices,
  modelServiceModels,
  modelServices,
} from '../../database/index.ts';
import type { MasterKey } from '../../keys/index.ts';
import { encryptServiceKey, randomMasterKey } from '../../keys/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../model-layer/index.ts';
import { createModelCalls } from '../tools/attempt-calls.ts';
import type { CallsBench } from '../types/calls-bench.ts';
import type { CallFault } from '../types/model-calls.ts';
import { closeCallsDatabase, openCallsDatabase } from './calls-database.ts';

/** For beforeAll. */
export async function openCallsBench(): Promise<CallsBench> {
  const { db, workspaceId, claimNew } = await openCallsDatabase();
  const masterKey = randomMasterKey();
  const faults: CallFault[] = [];
  return {
    db,
    workspaceId,
    masterKey,
    faults,
    claimNew,
    ...serviceRows(db, workspaceId, masterKey),
    calls: (call, onFault = (fault) => faults.push(fault)) =>
      createModelCalls({ db, masterKey, onFault, call }),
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
