import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import type { FactEditAnswer, FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';

/** The facts this page lists and edits: who narrates a scene is not among them. */
export type ListedKind = Exclude<FactKind, 'narrator'>;

/** A value of a fact by the name of its field; null for an empty one. */
type FieldValues = Readonly<Record<string, string | null>>;

/** A human's edit of one fact, as the backend takes it: only the fields he changed. */
export interface FactEdit {
  language: string;
  set: FieldValues;
}

/** All the logic of the page reaches outside itself: the backend. None rejects. */
export interface FactsDoors {
  /** In the first language the project is translated into; the answer names it. */
  read(signal: AbortSignal): Promise<ApiAnswer<FactsAnswer>>;
  /** Takes no signal: an edit the user saves is sent to its end also when the page is left. */
  save(kind: ListedKind, id: string, edit: FactEdit): Promise<ApiAnswer<FactEditAnswer>>;
}

/**
 * What the page knows of the facts. Failed: nothing was ever read. Shown: the facts as they were
 * last read, with the edits saved since, and in `stale` the trouble of the newest reading, null
 * while the newest one is good.
 */
export type FactsState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'shown'; answer: FactsAnswer; stale: Trouble | null };

/** A field of a fact that its form changes. */
export interface FactField {
  name: string;
  label: string;
  value: string | null;
  input: 'line' | 'text' | 'gender';
  /** The language of the value, when it is a text of the translation. */
  language?: string;
}

/**
 * What the form says of an edit that was not saved. Unchanged: the user changed no field.
 * Unsaved: he opened another fact, and this form holds changes of his. Refused: the program does
 * not keep the texts of these fields. Gone: the project has no such fact any more. Busy: another
 * write held the facts. Trouble: any other refusal, or a call that failed, after which the edit may
 * be saved or not.
 */
export type FormNote =
  | { kind: 'unchanged' }
  | { kind: 'unsaved' | 'gone' | 'busy' }
  | { kind: 'refused'; fields: string[] }
  | { kind: 'trouble'; trouble: Trouble };

/** A fact while the user edits it. An empty text stands for an empty field. */
export interface FactForm {
  kind: ListedKind;
  id: string;
  language: string;
  /** The fields as they were when the form opened: only those that differ now are sent. */
  opened: Readonly<Record<string, string>>;
  texts: Readonly<Record<string, string>>;
  isSaving: boolean;
  note: FormNote | null;
}

/**
 * A model's value the human said is right, while it is sent as it stands; `note` is null then, and
 * tells why it did not become his when that failed.
 */
export interface Confirmation {
  id: string;
  field: string;
  note: FormNote | null;
}

export interface Facts {
  readonly state: FactsState;
  /** A reading is out. */
  readonly isReading: boolean;
  /** The one form that is open; no reading changes what the user typed in it. */
  readonly form: FactForm | null;
  /** The fact whose form is open. */
  readonly openId: string | null;
  /** The value being confirmed, or the one whose confirmation failed, until the next press. */
  readonly confirmation: Confirmation | null;
  /**
   * The fact of the last save or confirmation, with the answer; until another form is opened or
   * another value confirmed.
   */
  readonly saved: ({ id: string } & FactEditAnswer) | null;
  /** Reads the facts, unless a reading is out. */
  load(): Promise<void>;
  /**
   * Opens the form of a fact. A form that is open closes, unless it is being saved or holds
   * changes: then it stays, says so, and the answer is false. No form opens while a value is being
   * confirmed.
   */
  open(kind: ListedKind, id: string, fields: readonly FactField[]): boolean;
  /** Takes what the user typed or chose; nothing is taken while the form is being saved. */
  type(field: string, text: string): void;
  /** Closes the form and drops its changes, unless it is being saved. */
  cancel(): void;
  /** Sends the changed fields. The row shows them and the form closes, or the form says why not. */
  save(): Promise<void>;
  /**
   * Says that a model's value is right: sends it as it stands, and it becomes the human's. Nothing
   * is sent while a form is open or another value is being confirmed.
   */
  confirm(kind: ListedKind, id: string, field: string, value: string): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
