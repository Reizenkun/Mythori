import type { ModelChoiceParams, ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';

/** The model picked for a field: both ids null while nothing is picked. */
export interface FieldChoice {
  field: ModelField;
  serviceId: string | null;
  modelId: string | null;
  /** How the model is called. The page has no control for it and only sends it back. */
  params: ModelChoiceParams;
}

/** A model of a service's stored list. */
export interface ModelOption {
  id: string;
  name: string | null;
}

/** Where the list of the picked service's models stands. */
export type ModelsState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'ready'; models: ModelOption[] };

/** Where the five choices stand. A list that is ready stays ready. */
export type ChoicesState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'ready'; choices: FieldChoice[] };

/** A field's choice while the user changes it. */
export interface Editing {
  field: ModelField;
  serviceId: string | null;
  modelId: string | null;
  filter: string;
  /** Null while no service is picked. */
  models: ModelsState | null;
  isSaving: boolean;
  /** Why the last save, or the last clearing, was not carried out as far as the page knows. */
  trouble: Trouble | null;
}

/** All the logic of the choices reaches outside itself: the backend. None rejects. */
export interface ChoiceDoors {
  /** Always the five fields. */
  list(): Promise<ApiAnswer<FieldChoice[]>>;
  /** Sets the field's choice whole and gives it as stored; both ids null clear it. */
  set(choice: FieldChoice): Promise<ApiAnswer<FieldChoice>>;
  /** The service's stored list, which a check of the service renews. */
  models(serviceId: string): Promise<ApiAnswer<ModelOption[]>>;
}

export interface Choices {
  readonly state: ChoicesState;
  /** One field at a time. */
  readonly editing: Editing | null;
  /** The models the filter leaves, and the picked one whatever the filter. */
  readonly shownModels: ModelOption[];
  /** The filter leaves no model of a list that has some. */
  readonly hasNoMatch: boolean;
  /** The picked model is not in its service's list. */
  readonly isUnlisted: boolean;
  readonly canSave: boolean;
  /** Reads the choices, or reads them again after a failure. */
  load(): Promise<void>;
  open(field: ModelField): void;
  pickService(serviceId: string | null): void;
  pickModel(modelId: string | null): void;
  filter(text: string): void;
  reloadModels(): void;
  save(): Promise<void>;
  /** Leaves the field without a model. */
  clear(): Promise<void>;
  cancel(): void;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
