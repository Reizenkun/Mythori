import type { FactEditAnswer, NarratorAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer } from '../../../../../../lib/types/api.ts';
import type {
  FormNote,
  NarratorChoice,
  NarratorSet,
} from '../../../../../../lib/types/fact-edits.ts';
import type { Reading } from '../../../../../../lib/types/reading.ts';

/** What the narrator's line reaches outside itself: the backend. None rejects. */
export interface NarratorDoors {
  read(signal: AbortSignal): Promise<ApiAnswer<NarratorAnswer>>;
  /** Takes no signal: what the user saves is sent to its end also when the page is left. */
  save(set: NarratorSet): Promise<ApiAnswer<FactEditAnswer>>;
}

/** The narrator while the user changes him. */
export interface NarratorForm {
  choice: NarratorChoice;
  /** The choice is out, or the narrator is read again after it. */
  isSaving: boolean;
  /** Why it was not saved. Unchanged: the user named nobody for the first person. */
  note: FormNote | null;
}

/** Who narrates the scene, as its page shows and changes it. */
export interface Narrator {
  readonly reading: Reading<NarratorAnswer>;
  /** Null while it is closed. */
  readonly form: NarratorForm | null;
  /** How the last save ended, until the form is opened again. */
  readonly outcome: 'saved' | 'unchanged' | null;
  /** Opens the form with the narrator as he is, once he is read. */
  open(): void;
  /** Takes what the user chose; nothing is taken while it is being saved. */
  choose(choice: NarratorChoice): void;
  /** Closes the form and drops the choice, unless it is being saved. */
  cancel(): void;
  /** Sends the choice and reads the narrator again; the form closes, or says why not. */
  save(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
