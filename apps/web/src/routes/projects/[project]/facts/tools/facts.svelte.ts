import { FACT_NOT_FOUND, FACTS_BUSY } from '@mythori/shared/contract/facts-api.ts';
import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import type { FactEditAnswer, FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer, Refusal } from '../../../../../lib/types/api.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';
import type {
  Confirmation,
  FactEdit,
  FactField,
  FactForm,
  Facts,
  FactsDoors,
  FactsState,
  FormNote,
} from '../types/facts.ts';

// Where the backend's refusal of an edit names one of its fields.
const FIELD_PATH = 'set.';

function heldBy(text: string | undefined): string | null {
  return text === undefined || text.trim() === '' ? null : text;
}

// Only what the user changed: a field he left alone may hold another value by now, and the form
// would write the old one back.
function changedIn({ opened, texts }: FactForm): FactEdit['set'] {
  const changed = Object.entries(texts).filter(
    ([field, text]) => heldBy(text) !== heldBy(opened[field]),
  );
  return Object.fromEntries(changed.map(([field, text]) => [field, heldBy(text)]));
}

function refusedFields({ issues = [] }: Refusal): string[] {
  const paths = issues.map(({ path }) => path).filter((path) => path.startsWith(FIELD_PATH));
  return paths.map((path) => path.slice(FIELD_PATH.length));
}

function noteOf(trouble: Trouble): FormNote {
  if (trouble.status === 'refused') {
    const { refusal } = trouble;
    if (refusal.code === FACT_NOT_FOUND) {
      return { kind: 'gone' };
    }
    if (refusal.code === FACTS_BUSY) {
      return { kind: 'busy' };
    }
    const fields = refusedFields(refusal);
    if (fields.length > 0) {
      return { kind: 'refused', fields };
    }
  }
  return { kind: 'trouble', trouble };
}

// The facts with an edit of one of them in its place. An id is of one fact, whatever its kind.
function withSaved(answer: FactsAnswer, id: string, set: FactEdit['set']): FactsAnswer {
  const renewed = <Fact extends { id: string; humanFields: string[] }>(facts: Fact[]): Fact[] =>
    facts.map((fact) => {
      const humanFields = [...new Set([...fact.humanFields, ...Object.keys(set)])];
      return fact.id === id ? { ...fact, ...set, humanFields } : fact;
    });
  return {
    ...answer,
    characters: renewed(answer.characters),
    terms: renewed(answer.terms),
    addresses: renewed(answer.addresses),
  };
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

  open(kind: FactKind, id: string, fields: readonly FactField[]): boolean {
    const { state, form } = this;
    if (state.step !== 'shown' || form?.isSaving || this.#isConfirming()) {
      return false;
    }
    if (form !== null && Object.keys(changedIn(form)).length > 0) {
      this.form = { ...form, note: { kind: 'unsaved' } };
      return false;
    }
    const texts = Object.fromEntries(fields.map(({ name, value }) => [name, value ?? '']));
    const { language } = state.answer;
    this.saved = null;
    this.confirmation = null;
    this.form = { kind, id, language, opened: texts, texts, isSaving: false, note: null };
    return true;
  }

  type(field: string, text: string): void {
    const form = this.#idleForm();
    if (form !== null) {
      this.form = { ...form, texts: { ...form.texts, [field]: text }, note: null };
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
    const set = changedIn(form);
    if (Object.keys(set).length === 0) {
      this.form = { ...form, note: { kind: 'unchanged' } };
      return;
    }
    // Nothing takes the form's place until the answer: it is being saved.
    this.form = { ...form, isSaving: true, note: null };
    const { kind, id, language } = form;
    const answer = await this.#doors.save(kind, id, { language, set });
    if (this.#isStopped) {
      return;
    }
    if (answer.status !== 'ok') {
      this.form = { ...form, note: noteOf(answer) };
      return;
    }
    this.form = null;
    await this.#keep(id, set, answer.value);
  }

  async confirm(kind: FactKind, id: string, field: string, value: string): Promise<void> {
    const { state, form } = this;
    if (state.step !== 'shown' || form !== null || this.#isConfirming()) {
      return;
    }
    this.saved = null;
    this.confirmation = { id, field, note: null };
    const set = { [field]: value };
    const answer = await this.#doors.save(kind, id, { language: state.answer.language, set });
    if (this.#isStopped) {
      return;
    }
    if (answer.status !== 'ok') {
      this.confirmation = { id, field, note: noteOf(answer) };
      return;
    }
    this.confirmation = null;
    await this.#keep(id, set, answer.value);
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
  async #keep(id: string, set: FactEdit['set'], answer: FactEditAnswer): Promise<void> {
    if (answer.version !== null && this.state.step === 'shown') {
      // Told at once: the reading below may fail, and the row would show the value from before.
      this.state = { ...this.state, answer: withSaved(this.state.answer, id, set) };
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
