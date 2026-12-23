import type { Bearer } from '@mythori/shared/types/project/facts.ts';
import type { FactEditAnswer, FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';
import type { FactEdit, FormNote, ListedKind } from '../../../../../lib/types/fact-edits.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';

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

/**
 * What a field of a form holds: a text, empty for an empty field, whether a mark stands, or the
 * characters a term is said of.
 */
export type FieldValue = string | boolean | readonly Bearer[];

/** New values of a fact by the names of its fields; null for an emptied one. */
export type Changes = Readonly<Record<string, FieldValue | null>>;

/** A field of a fact that its form changes. */
export interface FactField {
  name: string;
  label: string;
  value: FieldValue | null;
  input: 'line' | 'text' | 'gender' | 'role' | 'kind' | 'bearers';
  /** The language of the value, when it is a text of the translation. */
  language?: string;
}

/** A fact while the user edits it. */
export interface FactForm {
  kind: ListedKind;
  id: string;
  language: string;
  /** The fields as they were when the form opened: only those that differ now are sent. */
  opened: Readonly<Record<string, FieldValue>>;
  values: Readonly<Record<string, FieldValue>>;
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
  type(field: string, value: FieldValue): void;
  /** Closes the form and drops its changes, unless it is being saved. */
  cancel(): void;
  /** Sends the changed fields. The row shows them and the form closes, or the form says why not. */
  save(): Promise<void>;
  /**
   * Says that a model's value is right: sends it as it stands, and it becomes the human's. Nothing
   * is sent while a form is open or another value is being confirmed.
   */
  confirm(kind: ListedKind, id: string, field: string, value: FieldValue): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
