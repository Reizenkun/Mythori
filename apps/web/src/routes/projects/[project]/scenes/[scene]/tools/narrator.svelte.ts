import type { NarratorAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { formNoteOf } from '../../../../../../lib/tools/fact-edits/index.ts';
import { choiceOf, narratorSet } from '../../../../../../lib/tools/narrator/index.ts';
import { createReading } from '../../../../../../lib/tools/reading/index.ts';
import type { NarratorChoice } from '../../../../../../lib/types/fact-edits.ts';
import type { Reading } from '../../../../../../lib/types/reading.ts';
import type { Narrator, NarratorDoors, NarratorForm } from '../types/narrator.ts';

class SceneNarrator implements Narrator {
  form = $state.raw<NarratorForm | null>(null);
  outcome = $state.raw<Narrator['outcome']>(null);

  readonly reading: Reading<NarratorAnswer>;
  readonly #doors: NarratorDoors;
  #isStopped = false;

  constructor(doors: NarratorDoors) {
    this.#doors = doors;
    this.reading = createReading((signal) => doors.read(signal));
  }

  open(): void {
    const { state } = this.reading;
    if (state.step === 'shown' && this.form === null) {
      this.outcome = null;
      this.form = { choice: choiceOf(state.value.narrator), isSaving: false, note: null };
    }
  }

  choose(choice: NarratorChoice): void {
    if (this.form !== null && !this.form.isSaving) {
      this.form = { choice, isSaving: false, note: null };
    }
  }

  cancel(): void {
    if (this.form?.isSaving === false) {
      this.form = null;
    }
  }

  async save(): Promise<void> {
    const { form } = this;
    if (form === null || form.isSaving) {
      return;
    }
    const set = narratorSet(form.choice);
    if (set === null) {
      this.form = { ...form, note: { kind: 'unchanged' } };
      return;
    }
    this.form = { ...form, isSaving: true, note: null };
    const answer = await this.#doors.save(set);
    if (this.#isStopped) {
      return;
    }
    if (answer.status !== 'ok') {
      // Only the character of a first person can be gone by now.
      this.form = { ...form, note: formNoteOf(answer, 'characterId') };
      return;
    }
    // The form stays until then: the line would show the narrator from before the save.
    await this.reading.load();
    if (this.#isStopped) {
      return;
    }
    this.outcome = answer.value.version === null ? 'unchanged' : 'saved';
    this.form = null;
  }

  stop(): void {
    this.#isStopped = true;
    this.reading.stop();
  }
}

/** Who narrates one scene. Nothing is asked before the reading is loaded. */
export function createNarrator(doors: NarratorDoors): Narrator {
  return new SceneNarrator(doors);
}
