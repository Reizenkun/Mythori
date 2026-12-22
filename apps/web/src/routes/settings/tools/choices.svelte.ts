import type { ModelChoiceParams, ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type {
  ChoiceDoors,
  Choices,
  ChoicesState,
  Editing,
  FieldChoice,
  ModelOption,
  ModelsState,
} from '../types/choices.ts';

function afterLoad(answer: ApiAnswer<FieldChoice[]>): ChoicesState {
  if (answer.status === 'ok') {
    return { step: 'ready', choices: answer.value };
  }
  return { step: 'failed', trouble: answer };
}

function modelsAfter(answer: ApiAnswer<ModelOption[]>): ModelsState {
  if (answer.status === 'ok') {
    return { step: 'ready', models: answer.value };
  }
  return { step: 'failed', trouble: answer };
}

function choiceOf(state: ChoicesState, field: ModelField): FieldChoice | null {
  if (state.step !== 'ready') {
    return null;
  }
  return state.choices.find((choice) => choice.field === field) ?? null;
}

function withChoice(state: ChoicesState, changed: FieldChoice): ChoicesState {
  if (state.step !== 'ready') {
    return state;
  }
  const choices = state.choices.map((choice) =>
    choice.field === changed.field ? changed : choice,
  );
  return { step: 'ready', choices };
}

// The settings were made for the stored model: another one, or the same id at another service,
// starts with none.
function paramsToSend(stored: FieldChoice | null, editing: Editing): ModelChoiceParams {
  const isStoredModel =
    stored !== null && stored.serviceId === editing.serviceId && stored.modelId === editing.modelId;
  return isStoredModel ? stored.params : {};
}

function modelsOf(editing: Editing | null): ModelOption[] {
  return editing?.models?.step === 'ready' ? editing.models.models : [];
}

// A blank filter leaves every model.
function isLeft(model: ModelOption, filter: string): boolean {
  if (filter.trim() === '') {
    return true;
  }
  const wanted = filter.toLowerCase();
  const name = model.name ?? '';
  return model.id.toLowerCase().includes(wanted) || name.toLowerCase().includes(wanted);
}

// The picked model stays whatever the filter: a select that lost it would show another one.
function shownModelsOf(editing: Editing | null): ModelOption[] {
  if (editing === null) {
    return [];
  }
  const { filter, modelId } = editing;
  return modelsOf(editing).filter((model) => model.id === modelId || isLeft(model, filter));
}

// Read from the filter, not from what is shown: the picked model is shown without a match too.
function hasNoMatchIn(editing: Editing | null): boolean {
  if (editing === null) {
    return false;
  }
  const models = modelsOf(editing);
  return models.length > 0 && !models.some((model) => isLeft(model, editing.filter));
}

function isListed(editing: Editing): boolean {
  return modelsOf(editing).some((model) => model.id === editing.modelId);
}

function isUnlistedIn(editing: Editing | null): boolean {
  if (editing === null || editing.modelId === null) {
    return false;
  }
  return editing.models?.step === 'ready' && !isListed(editing);
}

function canSaveIt(editing: Editing | null): boolean {
  return editing !== null && !editing.isSaving && editing.serviceId !== null && isListed(editing);
}

class ModelChoices implements Choices {
  state = $state.raw<ChoicesState>({ step: 'loading' });
  editing = $state.raw<Editing | null>(null);
  readonly shownModels = $derived(shownModelsOf(this.editing));
  readonly hasNoMatch = $derived(hasNoMatchIn(this.editing));
  readonly isUnlisted = $derived(isUnlistedIn(this.editing));
  readonly canSave = $derived(canSaveIt(this.editing));

  readonly #doors: ChoiceDoors;
  #isLoading = false;
  #isStopped = false;
  // Grows with each new asking of models and each closing of the editor: the models of an earlier
  // number are dropped. The service's id would not do, for one service can be picked twice.
  #number = 0;

  constructor(doors: ChoiceDoors) {
    this.#doors = doors;
  }

  async load(): Promise<void> {
    const isReady = this.state.step === 'ready';
    if (isReady || this.#isLoading || this.#isStopped) {
      return;
    }
    this.#isLoading = true;
    this.state = { step: 'loading' };
    const answer = await this.#doors.list();
    if (this.#isStopped) {
      return;
    }
    this.#isLoading = false;
    this.state = afterLoad(answer);
  }

  open(field: ModelField): void {
    const isSaving = this.editing?.isSaving === true;
    const stored = choiceOf(this.state, field);
    if (this.#isStopped || isSaving || stored === null) {
      return;
    }
    const { serviceId, modelId } = stored;
    void this.#edit({
      field,
      serviceId,
      modelId,
      filter: '',
      models: null,
      isSaving: false,
      trouble: null,
    });
  }

  pickService(serviceId: string | null): void {
    const editing = this.#idleEditor();
    if (editing !== null) {
      void this.#edit({ ...editing, serviceId, modelId: null, filter: '', trouble: null });
    }
  }

  pickModel(modelId: string | null): void {
    const editing = this.#idleEditor();
    if (editing !== null) {
      this.editing = { ...editing, modelId };
    }
  }

  filter(text: string): void {
    const editing = this.#idleEditor();
    if (editing !== null) {
      this.editing = { ...editing, filter: text };
    }
  }

  reloadModels(): void {
    const editing = this.#idleEditor();
    if (editing !== null) {
      void this.#edit(editing);
    }
  }

  async save(): Promise<void> {
    const editing = this.#idleEditor();
    if (editing === null || !this.canSave) {
      return;
    }
    const { field, serviceId, modelId } = editing;
    const params = paramsToSend(choiceOf(this.state, field), editing);
    await this.#send(editing, { field, serviceId, modelId, params });
  }

  async clear(): Promise<void> {
    const editing = this.#idleEditor();
    if (editing === null) {
      return;
    }
    const { field } = editing;
    await this.#send(editing, { field, serviceId: null, modelId: null, params: {} });
  }

  cancel(): void {
    if (this.#idleEditor() !== null) {
      this.#close();
    }
  }

  stop(): void {
    this.#isStopped = true;
  }

  // The editor, while the user may change what is in it.
  #idleEditor(): Editing | null {
    const isHeld = this.#isStopped || this.editing?.isSaving === true;
    return isHeld ? null : this.editing;
  }

  #close(): void {
    this.#number += 1;
    this.editing = null;
  }

  // Puts the editor on the page and asks for the models of its service.
  async #edit(editing: Editing): Promise<void> {
    this.#number += 1;
    const ownNumber = this.#number;
    const { serviceId } = editing;
    if (serviceId === null) {
      this.editing = { ...editing, models: null };
      return;
    }
    this.editing = { ...editing, models: { step: 'loading' } };
    const answer = await this.#doors.models(serviceId);
    const isWanted = !this.#isStopped && this.#number === ownNumber;
    // The user may have typed a filter or pressed a button since: the editor is read anew.
    if (isWanted && this.editing !== null) {
      this.editing = { ...this.editing, models: modelsAfter(answer) };
    }
  }

  async #send(editing: Editing, choice: FieldChoice): Promise<void> {
    this.editing = { ...editing, isSaving: true, trouble: null };
    const answer = await this.#doors.set(choice);
    if (this.#isStopped || this.editing === null) {
      return;
    }
    if (answer.status !== 'ok') {
      // The models may have come since: the editor is read anew.
      this.editing = { ...this.editing, isSaving: false, trouble: answer };
      return;
    }
    this.state = withChoice(this.state, answer.value);
    this.#close();
  }
}

/** The choices of the five model fields, and the change of one. Nothing is asked before load(). */
export function createChoices(doors: ChoiceDoors): Choices {
  return new ModelChoices(doors);
}
