import type { FactEditAnswer, FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { formNoteOf } from '../../../../../lib/tools/fact-edits/index.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';
import type { FormNote, ListedKind } from '../../../../../lib/types/fact-edits.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';
import type {
  Changes,
  Confirmation,
  FactField,
  FactForm,
  Facts,
  FactsDoors,
  FactsState,
  FieldValue,
} from '../types/facts.ts';
import { changedIn, editOf } from './form-values.ts';
import { withSaved } from './saved-facts.ts';

// A refusal of the whole edit is about whom a term is said of: only that can be gone by now.
function noteOf(trouble: Trouble, changes: Changes): FormNote {
  return formNoteOf(trouble, 'bearers' in changes ? 'bearers' : undefined);
}

class PageFacts implements Facts {
  state = $state.raw<FactsState>({ step: 'loading' });
  isReading = $state.raw(false);
  form = $state.raw<FactForm | null>(null);
  confirmation = $state.raw<Confirmation | null>(null);
  saved = $state.raw<Facts['saved']>(null);
  openId = $derived(this.form?.id ?? null);

  readonly #doors: FactsDoors;
  // Aborts the reading that is out.
  #reading = new AbortController();
  #isStopped = false;

  constructor(doors: FactsDoors) {
    this.#doors = doors;
  }

  async load(): Promise<void> {
    if (!this.isReading && !this.#isStopped) {
      await this.#read();
    }
  }

  open(kind: ListedKind, id: string, fields: readonly FactField[]): boolean {
    const { state, form } = this;
    if (state.step !== 'shown' || form?.isSaving || this.#isConfirming()) {
      return false;
    }
    if (form !== null && Object.keys(changedIn(form)).length > 0) {
      this.form = { ...form, note: { kind: 'unsaved' } };
      return false;
    }
    const values = Object.fromEntries(fields.map(({ name, value }) => [name, value ?? '']));
    const { language } = state.answer;
    this.saved = null;
    this.confirmation = null;
    this.form = { kind, id, language, opened: values, values, isSaving: false, note: null };
    return true;
  }

  type(field: string, value: FieldValue): void {
    const form = this.#idleForm();
    if (form !== null) {
      this.form = { ...form, values: { ...form.values, [field]: value }, note: null };
    }
  }

  cancel(): void {
    if (this.#idleForm() !== null) {
      this.form = null;
    }
  }

  async save(): Promise<void> {
    const form = this.#idleForm();
    if (form === null) {
      return;
    }
    const changes = changedIn(form);
    if (Object.keys(changes).length === 0) {
      this.form = { ...form, note: { kind: 'unchanged' } };
      return;
    }
    // Nothing takes the form's place until the answer: it is being saved.
    this.form = { ...form, isSaving: true, note: null };
    const { kind, id, language } = form;
    const answer = await this.#doors.save(kind, id, { language, set: editOf(changes) });
    if (this.#isStopped) {
      return;
    }
    if (answer.status !== 'ok') {
      this.form = { ...form, note: noteOf(answer, changes) };
      return;
    }
    this.form = null;
    await this.#keep(id, changes, answer.value);
  }

  async confirm(kind: ListedKind, id: string, field: string, value: FieldValue): Promise<void> {
    const { state, form } = this;
    if (state.step !== 'shown' || form !== null || this.#isConfirming()) {
      return;
    }
    this.saved = null;
    this.confirmation = { id, field, note: null };
    const changes = { [field]: value };
    const { language } = state.answer;
    const answer = await this.#doors.save(kind, id, { language, set: editOf(changes) });
    if (this.#isStopped) {
      return;
    }
    if (answer.status !== 'ok') {
      this.confirmation = { id, field, note: noteOf(answer, changes) };
      return;
    }
    this.confirmation = null;
    await this.#keep(id, changes, answer.value);
  }

  stop(): void {
    this.#isStopped = true;
    this.#reading.abort();
  }

  // The form while the user may change it.
  #idleForm(): FactForm | null {
    return this.form?.isSaving ? null : this.form;
  }

  #isConfirming(): boolean {
    return this.confirmation?.note === null;
  }

  // Shows what the backend has taken, and reads the facts again.
  async #keep(id: string, changes: Changes, answer: FactEditAnswer): Promise<void> {
    if (answer.version !== null && this.state.step === 'shown') {
      // Told at once: the reading below may fail, and the row would show the value from before.
      this.state = { ...this.state, answer: withSaved(this.state.answer, id, changes) };
    }
    this.saved = { id, ...answer };
    await this.#read();
  }

  async #read(): Promise<void> {
    // A reading that left before a save would show the facts from before it.
    this.#reading.abort();
    const reading = new AbortController();
    this.#reading = reading;
    this.isReading = true;
    const answer = await this.#doors.read(reading.signal);
    if (reading.signal.aborted) {
      return;
    }
    this.isReading = false;
    this.#take(answer);
  }

  // A failed reading leaves the last good one on the screen.
  #take(answer: ApiAnswer<FactsAnswer>): void {
    if (answer.status === 'ok') {
      this.state = { step: 'shown', answer: answer.value, stale: null };
    } else if (this.state.step === 'shown') {
      this.state = { ...this.state, stale: answer };
    } else {
      this.state = { step: 'failed', trouble: answer };
    }
  }
}

/** The facts of one project as their page shows and changes them. Nothing is asked before load(). */
export function createFacts(doors: FactsDoors): Facts {
  return new PageFacts(doors);
}
