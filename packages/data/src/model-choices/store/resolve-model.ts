import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { modelChoices, modelServiceModels, modelServices } from '../../database/index.ts';
import type { MasterKey } from '../../keys/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import { modelOfChoice } from '../tools/model-of-choice.ts';
import type { ResolvedModel } from '../types/model-choices.ts';

/** A model as the list's row keeps it: what the list said of it, without the id the row keeps apart. */
type StoredInfo = Omit<ModelInfo, 'id'>;

/**
 * The model chosen for the field, ready to call; null while the field has none. One statement
 * reads the choice, its service and the list's entry for the model, so all three are of one
 * moment. Throws KeyUnreadableError when the service's key cannot be read.
 *
 * A caller keeps the model for its run of calls: a tier or an effort the service refused is
 * remembered on the model, and a new model asks it again.
 */
export async function resolveModel(
  db: Database,
  masterKey: MasterKey,
  workspaceId: string,
  field: ModelField,
): Promise<ResolvedModel | null> {
  const [row] = await db
    .select({
      service: modelServices,
      modelId: modelChoices.modelId,
      params: modelChoices.params,
      info: modelServiceModels.info,
    })
    .from(modelChoices)
    .innerJoin(
      modelServices,
      and(
        eq(modelServices.workspaceId, modelChoices.workspaceId),
        eq(modelServices.id, modelChoices.serviceId),
      ),
    )
    .leftJoin(
      modelServiceModels,
      and(
        eq(modelServiceModels.serviceId, modelChoices.serviceId),
        eq(modelServiceModels.modelId, modelChoices.modelId),
      ),
    )
    .where(
      and(
        eq(modelChoices.workspaceId, workspaceId),
        eq(modelChoices.field, field),
        isNotNull(modelChoices.modelId),
      ),
    );
  if (row === undefined || row.modelId === null) {
    return null;
  }
  // The list's row holds only what a check wrote: a model without its id.
  const info = row.info === null ? null : { id: row.modelId, ...(row.info as StoredInfo) };
  return modelOfChoice(
    { service: row.service, modelId: row.modelId, params: row.params, info },
    masterKey,
  );
}
