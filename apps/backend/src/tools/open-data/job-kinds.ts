import type { MasterKey } from '@mythori/data/keys/index.ts';
import { createModelCalls } from '@mythori/data/model-calls/index.ts';
import { translateSceneKind } from '@mythori/data/translation/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type { OpenDataParts } from '../../types/open-data.ts';
import { faultJournal } from '../journal-text.ts';

/**
 * Every kind of job the program works, made in each open of the database. The master key opens the
 * keys of the model services their calls are made with.
 */
export function jobKinds(masterKey: MasterKey, journal: JournalWrite): OpenDataParts['kinds'] {
  const onFault = faultJournal(journal);
  return ({ db, hub }) => {
    const calls = createModelCalls({ db, masterKey, hub, onFault });
    return [translateSceneKind({ db, calls, hub, onFault })];
  };
}
