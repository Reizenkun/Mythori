import type { LineEdit, LineView } from '@mythori/shared/types/project/projects-api.ts';
import type { DraftNote, Drafts, LineDraft } from '../types/drafts.ts';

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

class SceneDrafts implements Drafts {
  byLine = $state.raw<Readonly<Record<string, LineDraft>>>({});

  open(line: LineView, language: string): void {
    if (this.byLine[line.id] !== undefined || line.isClosed) {
      return;
    }
    this.#put({
      lineId: line.id,
      number: line.position + 1,
      language,
      text: line.translation?.text ?? '',
      expectedSeq: seqOf(line),
      sourceRevision: line.sourceRevision,
      isSaving: false,
      note: null,
    });
  }

  edit(lineId: string, text: string): void {
    const draft = this.#idle(lineId);
    if (draft !== null) {
      this.#put({ ...draft, text, note: draft.note?.kind === 'empty' ? null : draft.note });
    }
  }

  cancel(lineId: string): void {
    if (this.#idle(lineId) !== null) {
      this.#close(lineId);
    }
  }

  send(lineId: string): LineEdit | null {
    const draft = this.#idle(lineId);
    if (draft === null) {
      return null;
    }
    const { language, text, expectedSeq, sourceRevision } = draft;
    if (text.trim() === '') {
      this.#put({ ...draft, note: { kind: 'empty' } });
      return null;
    }
    this.#put({ ...draft, isSaving: true, note: null });
    return { language, text, expectedSeq, sourceRevision };
  }

  saved(lineId: string): void {
    this.#close(lineId);
  }

  refused(lineId: string, note: DraftNote, shown: readonly LineView[]): void {
    const draft = this.byLine[lineId];
    if (draft !== undefined) {
      this.#put({ ...draft, isSaving: false, note });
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
  }
}

/** Drafts that are kept nowhere else. */
export function createDrafts(): Drafts {
  return new SceneDrafts();
}

const kept = new Map<string, Drafts>();

/**
 * The drafts of a scene for as long as the window lives. The page of a scene is made anew when the
 * user comes back to it, and when the data service was started again: what he typed is still there.
 */
export function keptDrafts(sceneId: string): Drafts {
  const known = kept.get(sceneId);
  if (known !== undefined) {
    return known;
  }
  const drafts = createDrafts();
  kept.set(sceneId, drafts);
  return drafts;
}
