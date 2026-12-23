import type { ModelChoiceParams, ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';
import type {
  ChoiceAction,
  ChoiceDoors,
  Choices,
  ChoicesState,
  Editing,
  EditTrouble,
  FieldChoice,
  ModelOption,
  ModelsState,
} from '../types/choices.ts';
import type { QuietReading } from '../types/quiet-reading.ts';
import { isOutcomeUnknown } from './answers.ts';
import { createQuietReading } from './quiet-reading.ts';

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

// Whether the rows show what the action was sent for. The backend may give a saved model settings of
// its own, so the settings tell nothing.
function isCarriedOut(
  state: ChoicesState,
  action: ChoiceAction,
  aim: Pick<FieldChoice, 'field' | 'serviceId' | 'modelId'>,
): boolean {
  const row = choiceOf(state, aim.field);
  if (row === null) {
    return false;
  }
  if (action === 'clear') {
    return row.modelId === null;
  }
  return row.serviceId === aim.serviceId && row.modelId === aim.modelId;
}

// Whether the action asks again for what the action in doubt asked for.
function isRepeatOf(doubt: EditTrouble, action: ChoiceAction, editing: Editing): boolean {
  if (doubt.action !== action) {
    return false;
  }
  const { picked } = doubt;
  const isPickSame = picked.serviceId === editing.serviceId && picked.modelId === editing.modelId;
  return action === 'clear' || isPickSame;
}

function modelsOf(editing: Editing | null): ModelOption[] {
  return editing?.models?.step === 'ready' ? editing.models.models : [];
}

// Blanks alone leave every model: each id holds the empty text.
function isLeft(model: ModelOption, filter: string): boolean {
  const wanted = filter.trim().toLowerCase();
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
  if (editing === null || editing.sending !== null) {
    return false;
  }
  return editing.serviceId !== null && isListed(editing);
}

class ModelChoices implements Choices {
  state = $state.raw<ChoicesState>({ step: 'loading' });
  editing = $state.raw<Editing | null>(null);
  readonly shownModels = $derived(shownModelsOf(this.editing));
  readonly hasNoMatch = $derived(hasNoMatchIn(this.editing));
  readonly isUnlisted = $derived(isUnlistedIn(this.editing));
  readonly canSave = $derived(canSaveIt(this.editing));
  stale = $state.raw<Trouble | null>(null);
  isReading = $state.raw(false);

  readonly #doors: ChoiceDoors;
  readonly #reading: QuietReading;
  #isLoading = false;
  #isStopped = false;
  // Grows with each new asking of models and each closing of the editor: the models of an earlier
  // number are dropped. The service's id would not do, for one service can be picked twice.
  #number = 0;

  constructor(doors: ChoiceDoors) {
    this.#doors = doors;
    this.#reading = createQuietReading(
      () => doors.list(),
      (answer) => this.#takeChoices(answer),
    );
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
    const isSending = this.editing !== null && this.editing.sending !== null;
    const stored = choiceOf(this.state, field);
    if (this.#isStopped || isSending || stored === null) {
      return;
    }
    const { serviceId, modelId } = stored;
    void this.#edit({
      field,
      serviceId,
      modelId,
      filter: '',
      models: null,
      sending: null,
      trouble: null,
    });
  }

  pickService(serviceId: string | null): void {
    const editing = this.#idleEditor();
    if (editing !== null) {
      void this.#edit({ ...editing, serviceId, modelId: null, filter: '', trouble: null });
    }
  }

  dropService(): void {
    const editing = this.#idleEditor();
    if (editing !== null) {
      void this.#edit({ ...editing, serviceId: null, modelId: null, filter: '' });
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
    await this.#send(editing, 'save', { field, serviceId, modelId, params });
  }

  async clear(): Promise<void> {
    const editing = this.#idleEditor();
    if (editing === null) {
      return;
    }
    const { field } = editing;
    await this.#send(editing, 'clear', { field, serviceId: null, modelId: null, params: {} });
  }

  cancel(): void {
    if (this.#idleEditor() !== null) {
      this.#close();
    }
  }

  async reread(): Promise<void> {
    if (this.isReading) {
      return;
    }
    await this.#readAgain();
  }

  stop(): void {
    this.#isStopped = true;
    this.#reading.stop();
    this.isReading = false;
  }

  // The editor, while the user may change what is in it.
  #idleEditor(): Editing | null {
    const isSending = this.editing !== null && this.editing.sending !== null;
    return this.#isStopped || isSending ? null : this.editing;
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

  async #send(editing: Editing, action: ChoiceAction, choice: FieldChoice): Promise<void> {
    const doubt = editing.trouble?.isInDoubt === true ? editing.trouble : null;
    const earlier = doubt !== null && isRepeatOf(doubt, action, editing) ? doubt : null;
    this.editing = { ...editing, sending: action, trouble: null };
    const answer = await this.#doors.set(choice);
    if (this.#isStopped || this.editing === null) {
      return;
    }
    if (answer.status === 'ok') {
      this.#reading.changed();
      this.state = withChoice(this.state, answer.value);
      this.#close();
      this.#readIfStale();
      return;
    }
    const isInDoubt = isOutcomeUnknown(answer);
    if (isInDoubt) {
      // The backend may have carried the action out without a word of it. Rows that show it end the
      // doubt; rows that do not show it prove nothing.
      await this.#readAgain();
      if (this.#isStopped || this.editing === null) {
        return;
      }
      if (this.stale === null && isCarriedOut(this.state, action, choice)) {
        this.#close();
        return;
      }
    }
    const picked = { serviceId: editing.serviceId, modelId: editing.modelId };
    const own = { action, trouble: answer, isInDoubt, picked };
    // A refusal, or a call never sent, proves nothing about the same request sent earlier without an
    // answer: its doubt stays, beside the reason of the newest try.
    const trouble = isInDoubt || earlier === null ? own : { ...earlier, trouble: answer };
    // The models may have come since the press: the editor is read anew.
    this.editing = { ...this.editing, sending: null, trouble };
    const isDoubtReplaced = doubt !== null && earlier === null;
    if (isDoubtReplaced && !isInDoubt) {
      // Another action's failure takes the doubt's place on the page: the rows are read again, so
      // that they show what is stored or the page says they may be old.
      void this.#readAgain();
    }
  }

  // An action that ended well shows the backend is there: rows that may be old are read again.
  #readIfStale(): void {
    if (this.stale !== null) {
      void this.#readAgain();
    }
  }

  // Reads the ready choices once more behind the rows.
  async #readAgain(): Promise<void> {
    if (this.state.step !== 'ready' || this.#isStopped) {
      return;
    }
    this.isReading = true;
    await this.#reading.ask();
  }

  #takeChoices(answer: ApiAnswer<FieldChoice[]>): void {
    this.isReading = false;
    if (answer.status !== 'ok') {
      this.stale = answer;
      return;
    }
    this.state = { step: 'ready', choices: answer.value };
    this.stale = null;
    this.#settleDoubt();
  }

  // A doubt ends with the first rows that show the action; rows that do not show it leave it.
  #settleDoubt(): void {
    const { editing } = this;
    if (editing === null || editing.trouble === null || !editing.trouble.isInDoubt) {
      return;
    }
    const { action, picked } = editing.trouble;
    if (!isCarriedOut(this.state, action, { field: editing.field, ...picked })) {
      return;
    }
    const isPickSame = editing.serviceId === picked.serviceId && editing.modelId === picked.modelId;
    if (isPickSame) {
      this.#close();
      return;
    }
    // What was picked since the send is not yet sent: the change stays for it.
    this.editing = { ...editing, trouble: null };
  }
}

/** The choices of the five model fields, and the change of one. Nothing is asked before load(). */
export function createChoices(doors: ChoiceDoors): Choices {
  return new ModelChoices(doors);
}
