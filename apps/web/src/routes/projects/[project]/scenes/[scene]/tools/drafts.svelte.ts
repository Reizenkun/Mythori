import type {
  LineEdit,
  LineIssueCode,
  LineView,
} from '@mythori/shared/types/project/projects-api.ts';
import type { DraftNote, Drafts, KeptDraft, LineDraft } from '../types/drafts.ts';
import { dropStoredDraft, storeDraft, storedDrafts } from './draft-storage.ts';

function seqOf(line: LineView): number | null {
  return line.translation?.seq ?? null;
}

// The draft once the page shows what had changed. A line that still holds what the save was refused
// for is an older reading: the newer one comes after it.
function caughtUp(draft: LineDraft, line: LineView): LineDraft {
  const { note } = draft;
  if (note === null || !('isShown' in note) || note.isShown) {
    return draft;
  }
  if (note.kind === 'changed') {
    const expectedSeq = seqOf(line);
    const isOld = expectedSeq === draft.expectedSeq;
    return isOld ? draft : { ...draft, expectedSeq, note: { ...note, isShown: true } };
  }
  const { sourceRevision } = line;
  const isOld = sourceRevision === draft.sourceRevision;
  return isOld ? draft : { ...draft, sourceRevision, note: { ...note, isShown: true } };
}

// What is left of the note once the text is another one: these two speak of the text itself.
function withoutText(note: DraftNote | null): DraftNote | null {
  return note?.kind === 'empty' || note?.kind === 'refused_by_checks' ? null : note;
}

// The write names only the checks the text was not kept against. The user has accepted the others
// for this very text, so the next try has to name them too.
function withAccepted(before: DraftNote | null, note: DraftNote): DraftNote {
  return before?.kind === 'refused_by_checks' && note.kind === 'refused_by_checks'
    ? { ...note, checks: [...before.checks, ...note.checks] }
    : note;
}

function opened(draft: KeptDraft): LineDraft {
  return { ...draft, isSaving: false, note: null };
}

class SceneDrafts implements Drafts {
  byLine: Readonly<Record<string, LineDraft>>;
  readonly #sceneId: string;
  // Each draft as it was opened. A text is stored with the versions from there: at the next start
  // the page does not say any more that the line had changed, and a save must be told so again.
  readonly #opened: Map<string, KeptDraft>;

  constructor(sceneId: string) {
    const stored = storedDrafts(sceneId);
    this.#sceneId = sceneId;
    this.#opened = new Map(stored.map((draft) => [draft.lineId, draft]));
    this.byLine = $state.raw(
      Object.fromEntries(stored.map((draft) => [draft.lineId, opened(draft)])),
    );
  }

  open(line: LineView, language: string): void {
    if (this.byLine[line.id] !== undefined || line.isClosed) {
      return;
    }
    const draft = {
      lineId: line.id,
      number: line.position + 1,
      language,
      text: line.translation?.text ?? '',
      expectedSeq: seqOf(line),
      sourceRevision: line.sourceRevision,
    };
    this.#opened.set(line.id, draft);
    this.#put(opened(draft));
  }

  edit(lineId: string, text: string): void {
    const draft = this.#idle(lineId);
    if (draft !== null) {
      this.#put({ ...draft, text, note: withoutText(draft.note) });
      storeDraft(this.#sceneId, { ...(this.#opened.get(lineId) ?? draft), text });
    }
  }

  cancel(lineId: string): void {
    if (this.#idle(lineId) !== null) {
      this.#close(lineId);
    }
  }

  send(lineId: string, keptAgainst?: readonly LineIssueCode[]): LineEdit | null {
    const draft = this.#idle(lineId);
    if (draft === null) {
      return null;
    }
    const { language, text, expectedSeq, sourceRevision } = draft;
    if (text.trim() === '') {
      this.#put({ ...draft, note: { kind: 'empty' } });
      return null;
    }
    const edit = { language, text, expectedSeq, sourceRevision };
    if (keptAgainst === undefined) {
      this.#put({ ...draft, isSaving: true, note: null });
      return edit;
    }
    this.#put({ ...draft, isSaving: true });
    return { ...edit, keptAgainst: [...keptAgainst] };
  }

  saved(lineId: string): void {
    this.#close(lineId);
  }

  refused(lineId: string, note: DraftNote, shown: readonly LineView[]): void {
    const draft = this.byLine[lineId];
    if (draft !== undefined) {
      this.#put({ ...draft, isSaving: false, note: withAccepted(draft.note, note) });
      this.seen(shown);
    }
  }

  seen(shown: readonly LineView[]): void {
    for (const line of shown) {
      const draft = this.byLine[line.id];
      if (draft !== undefined) {
        this.#put(caughtUp(draft, line));
      }
    }
  }

  // The draft while the user may change it.
  #idle(lineId: string): LineDraft | null {
    const draft = this.byLine[lineId];
    return draft === undefined || draft.isSaving ? null : draft;
  }

  #put(draft: LineDraft): void {
    this.byLine = { ...this.byLine, [draft.lineId]: draft };
  }

  #close(lineId: string): void {
    const { [lineId]: _closed, ...others } = this.byLine;
    this.byLine = others;
    this.#opened.delete(lineId);
    dropStoredDraft(this.#sceneId, lineId);
  }
}

/**
 * The drafts of a scene, first those the window's storage holds from before. What the user types is
 * stored as he types it, until it is saved or he cancels.
 */
export function createDrafts(sceneId: string): Drafts {
  return new SceneDrafts(sceneId);
}

const kept = new Map<string, Drafts>();

/**
 * The drafts of a scene, the same each time while the window lives. The page of a scene is made
 * anew when the user comes back to it, and when the data service was started again: what he typed
 * is still there. The storage is read at the first call alone: that is how what he typed outlives
 * the window too.
 */
export function keptDrafts(sceneId: string): Drafts {
  const known = kept.get(sceneId);
  if (known !== undefined) {
    return known;
  }
  const drafts = createDrafts(sceneId);
  kept.set(sceneId, drafts);
  return drafts;
}
