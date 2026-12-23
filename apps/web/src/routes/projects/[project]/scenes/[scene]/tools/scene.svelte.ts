import {
  LINE_BUSY,
  LINE_CHANGED,
  LINE_CLOSED,
  LINE_ORIGINAL_CHANGED,
  LINE_REFUSED,
  lineRefusedChecks,
  TRANSLATE_SCENE_KIND,
} from '@mythori/shared/contract/projects-api.ts';
import type {
  LineIssueCode,
  LinesAnswer,
  LineView,
  TranslationView,
} from '@mythori/shared/types/project/projects-api.ts';
import { createRereader } from '../../../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../../../lib/types/api.ts';
import type {
  EventsFollower,
  Rereader,
  ServerEvent,
  StreamState,
} from '../../../../../../lib/types/events.ts';
import type { Trouble } from '../../../../../../lib/types/trouble.ts';
import type { DraftNote, Drafts } from '../types/drafts.ts';
import type { LinesState, Scene, SceneDoors } from '../types/scene.ts';
import type { Translation } from '../types/translation.ts';
import { createTranslation, TRANSLATOR_FIELD } from './translation.svelte.ts';

/** How many lines the page shows at a time. */
export const LINES_SHOWN = 200;

// Every window begins at a whole number of windows, so "Previous" and "Next" meet no line twice.
function windowStart(position: number): number {
  return Math.floor(position / LINES_SHOWN) * LINES_SHOWN;
}

// The line with the later of the two translations: a reading that left before a save can come after
// it, and would show the text from before it.
function withLater(line: LineView, translation: TranslationView | null): LineView {
  const isLater = (translation?.seq ?? 0) > (line.translation?.seq ?? 0);
  return isLater ? { ...line, translation } : line;
}

function withLaterOf(shown: LineView[], read: LineView[]): LineView[] {
  const byId = new Map(shown.map((line) => [line.id, line.translation]));
  return read.map((line) => withLater(line, byId.get(line.id) ?? null));
}

function noteOf(trouble: Trouble): DraftNote {
  if (trouble.status !== 'refused') {
    return { kind: 'trouble', trouble };
  }
  const { code, details } = trouble.refusal;
  switch (code) {
    case LINE_CHANGED:
      return { kind: 'changed', isShown: false };
    case LINE_ORIGINAL_CHANGED:
      return { kind: 'original_changed', isShown: false };
    case LINE_CLOSED:
      return { kind: 'closed' };
    case LINE_BUSY:
      return { kind: 'busy' };
    case LINE_REFUSED: {
      const checks = lineRefusedChecks.safeParse(details.checks).data;
      return checks === undefined
        ? { kind: 'trouble', trouble }
        : { kind: 'refused_by_checks', checks };
    }
    default:
      return { kind: 'trouble', trouble };
  }
}

// The refusal tells that the line is not what the page shows.
function isLineOld({ kind }: DraftNote): boolean {
  return kind === 'changed' || kind === 'original_changed' || kind === 'closed';
}

// The event can tell of a change in what the page shows of this scene's translation: its job, the
// run that takes the job, or the model that does it.
function touchesTranslation(event: ServerEvent, sceneId: string): boolean {
  switch (event.type) {
    case 'lines.changed':
      return event.payload.sceneId === sceneId;
    case 'job.started':
    case 'job.ended':
    case 'job.failed':
      return event.payload.kind === TRANSLATE_SCENE_KIND && event.payload.scope === sceneId;
    case 'run.state':
      return true;
    case 'role.hold':
    case 'role.released':
      return event.payload.field === TRANSLATOR_FIELD;
    default:
      return false;
  }
}

class SceneState implements Scene {
  lines = $state.raw<LinesState>({ step: 'loading' });
  stream = $state.raw<StreamState>({ status: 'connecting' });
  isReading = $state.raw(false);
  readonly drafts: Drafts;
  readonly translation: Translation;
  // Where the window that was asked for begins; null while the page does not move.
  #movingTo = $state.raw<number | null>(null);
  // Why the last move did not come through.
  #moveTrouble: Trouble | null = null;

  readonly #sceneId: string;
  readonly #doors: SceneDoors;
  readonly #linesReader: Rereader;
  // Aborts the readings that are out; aborted, it is also the mark of the stop.
  readonly #stopped = new AbortController();
  #follower: EventsFollower | null = null;

  constructor(sceneId: string, doors: SceneDoors, drafts: Drafts) {
    this.#sceneId = sceneId;
    this.#doors = doors;
    this.drafts = drafts;
    this.translation = createTranslation(doors);
    this.#linesReader = createRereader(() => this.#readLines());
  }

  get isMoving(): boolean {
    return this.#movingTo !== null;
  }

  start(): void {
    if (this.#follower !== null || this.#stopped.signal.aborted) {
      return;
    }
    this.#follower = this.#doors.follow({
      onEvent: (event) => this.#take(event),
      onResync: () => this.#readAll(),
      onState: (state) => {
        if (!this.#stopped.signal.aborted) {
          this.stream = state;
        }
      },
    });
    this.#readAll();
  }

  async show(position: number): Promise<Trouble | null> {
    const from = windowStart(position);
    const isThere = this.lines.step === 'shown' && this.lines.from === from;
    if (this.lines.step !== 'shown' || isThere || this.isMoving || this.#stopped.signal.aborted) {
      return null;
    }
    this.#movingTo = from;
    this.#moveTrouble = null;
    await this.#linesReader.ask();
    return this.#moveTrouble;
  }

  async save(lineId: string, keptAgainst?: readonly LineIssueCode[]): Promise<void> {
    const edit = this.drafts.send(lineId, keptAgainst);
    if (edit === null) {
      return;
    }
    const answer = await this.#doors.save(lineId, edit);
    // The draft outlives the page: it is told also when the page was left. The readings below are
    // not asked then, for the rereader is stopped.
    if (answer.status === 'ok') {
      this.drafts.saved(lineId);
      this.#showTranslation(lineId, answer.value.translation);
      void this.#linesReader.ask();
      return;
    }
    const note = noteOf(answer);
    if (isLineOld(note)) {
      // Told together with the line as it is now.
      await this.#linesReader.ask();
    }
    this.drafts.refused(lineId, note, this.#shownLines());
  }

  async reread(): Promise<void> {
    if (this.#follower !== null) {
      await this.#linesReader.ask();
    }
  }

  stop(): void {
    if (this.#stopped.signal.aborted) {
      return;
    }
    // First, so that the follower's word of its own stop changes nothing.
    this.#stopped.abort();
    this.#follower?.stop();
    this.#linesReader.stop();
    this.translation.stop();
  }

  #take(event: ServerEvent): void {
    if (event.type === 'lines.changed' && event.payload.sceneId === this.#sceneId) {
      void this.#linesReader.ask();
    }
    if (touchesTranslation(event, this.#sceneId)) {
      void this.translation.reread();
    }
  }

  #readAll(): void {
    void this.#linesReader.ask();
    void this.translation.reread();
  }

  #shownLines(): LineView[] {
    return this.lines.step === 'shown' ? this.lines.answer.lines : [];
  }

  #showTranslation(lineId: string, translation: TranslationView): void {
    if (this.lines.step !== 'shown' || this.#stopped.signal.aborted) {
      return;
    }
    const { answer } = this.lines;
    const lines = answer.lines.map((line) =>
      line.id === lineId ? withLater(line, translation) : line,
    );
    this.lines = { ...this.lines, answer: { ...answer, lines } };
  }

  // The window to read: the one asked for, else the one that is shown.
  #wanted(): number {
    return this.#movingTo ?? (this.lines.step === 'shown' ? this.lines.from : 0);
  }

  async #readLines(): Promise<void> {
    const from = this.#wanted();
    this.isReading = true;
    const answer = await this.#doors.lines({ from, to: from + LINES_SHOWN }, this.#stopped.signal);
    if (this.#stopped.signal.aborted) {
      return;
    }
    this.isReading = false;
    // Another window was asked for while this answer was on its way: its own reading follows.
    if (from === this.#wanted()) {
      this.#takeLines(from, answer);
    }
  }

  // A failed reading leaves the last good one on the screen.
  #takeLines(from: number, answer: ApiAnswer<LinesAnswer>): void {
    if (answer.status === 'ok') {
      const lines = withLaterOf(this.#shownLines(), answer.value.lines);
      this.lines = { step: 'shown', from, answer: { ...answer.value, lines }, stale: null };
      this.drafts.seen(lines);
    } else if (this.isMoving) {
      this.#moveTrouble = answer;
    } else if (this.lines.step === 'shown') {
      this.lines = { ...this.lines, stale: answer };
    } else {
      this.lines = { step: 'failed', trouble: answer };
    }
    this.#movingTo = null;
  }
}

/** One scene of a project as its page shows it. Nothing is asked before start(). */
export function createScene(sceneId: string, doors: SceneDoors, drafts: Drafts): Scene {
  return new SceneState(sceneId, doors, drafts);
}
