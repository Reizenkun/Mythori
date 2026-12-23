import { DECISIONS_WINDOW_MAX } from '@mythori/shared/contract/decisions-api.ts';
import type {
  CheckAnswer,
  DecisionRow,
  DecisionsAnswer,
} from '@mythori/shared/types/project/decisions-api.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';
import type {
  AskedRows,
  DecisionGroup,
  DecisionList,
  Decisions,
  DecisionsDoors,
  DecisionsState,
} from '../types/decisions.ts';
import { groupKey, languageOf } from './decision-groups.ts';

const EMPTY_LIST: DecisionList = {
  rows: [],
  total: 0,
  wanted: 0,
  isReading: false,
  trouble: null,
};

class PageDecisions implements Decisions {
  state = $state.raw<DecisionsState>({ step: 'loading' });
  isReading = $state.raw(false);
  isChecking = $state.raw(false);
  lastCheck = $state.raw<CheckAnswer | null>(null);
  checkTrouble = $state.raw<Trouble | null>(null);
  lists = $state.raw<ReadonlyMap<string, DecisionList>>(new Map());

  readonly #doors: DecisionsDoors;
  // Aborts the reading of the groups that is out.
  #reading = new AbortController();
  // Aborts the newest reading of each list.
  readonly #listReadings = new Map<string, AbortController>();
  #isStopped = false;

  constructor(doors: DecisionsDoors) {
    this.#doors = doors;
  }

  async load(): Promise<void> {
    if (!this.isReading && !this.isChecking && !this.#isStopped) {
      await this.#read();
    }
  }

  async check(): Promise<void> {
    if (this.state.step !== 'shown' || this.isChecking) {
      return;
    }
    this.isChecking = true;
    this.lastCheck = null;
    this.checkTrouble = null;
    const answer = await this.#doors.check();
    if (this.#isStopped) {
      return;
    }
    if (answer.status === 'ok') {
      this.lastCheck = answer.value;
    } else {
      this.checkTrouble = answer;
    }
    // After a failure too: the facts may have changed, or the check have ended with no answer.
    await this.#read();
    this.isChecking = false;
  }

  open(group: DecisionGroup): void {
    if (!this.lists.has(groupKey(group))) {
      void this.#readList(group, DECISIONS_WINDOW_MAX, true);
    }
  }

  showMore(group: DecisionGroup): void {
    const list = this.lists.get(groupKey(group));
    if (list !== undefined && !list.isReading) {
      void this.#readList(group, list.wanted + DECISIONS_WINDOW_MAX, true);
    }
  }

  readAgain(group: DecisionGroup): void {
    const list = this.lists.get(groupKey(group));
    if (list !== undefined && !list.isReading) {
      void this.#readList(group, list.wanted, true);
    }
  }

  stop(): void {
    this.#isStopped = true;
    this.#reading.abort();
    for (const reading of this.#listReadings.values()) {
      reading.abort();
    }
  }

  async #read(): Promise<void> {
    // A reading that left before a check would show the groups from before it.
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
  #take(answer: ApiAnswer<DecisionsAnswer>): void {
    if (answer.status === 'ok') {
      this.state = { step: 'shown', answer: answer.value, stale: null };
      this.#renewLists(answer.value.groups);
    } else if (this.state.step === 'shown') {
      this.state = { ...this.state, stale: answer };
    } else {
      this.state = { step: 'failed', trouble: answer };
    }
  }

  // The opened groups are read again as far as they were; one that is no more loses its list.
  #renewLists(groups: readonly DecisionGroup[]): void {
    const opened = groups.filter((group) => this.lists.has(groupKey(group)));
    const kept = new Set(opened.map(groupKey));
    for (const [key, reading] of this.#listReadings) {
      if (!kept.has(key)) {
        reading.abort();
        this.#listReadings.delete(key);
      }
    }
    this.lists = new Map([...this.lists].filter(([key]) => kept.has(key)));
    for (const group of opened) {
      const { wanted } = this.lists.get(groupKey(group)) ?? EMPTY_LIST;
      void this.#readList(group, wanted, false);
    }
  }

  // Reads the list whole, up to the place `wanted`: the places move when a decision leaves it.
  async #readList(group: DecisionGroup, wanted: number, isAsked: boolean): Promise<void> {
    if (this.state.step !== 'shown') {
      return;
    }
    const key = groupKey(group);
    const asked = {
      question: group.question,
      language: languageOf(group, this.state.answer.project),
    };
    this.#listReadings.get(key)?.abort();
    const reading = new AbortController();
    this.#listReadings.set(key, reading);
    const before = this.lists.get(key) ?? EMPTY_LIST;
    this.#setList(key, { ...before, wanted, isReading: before.isReading || isAsked });
    const answer = await this.#readRows(asked, wanted, reading.signal);
    if (reading.signal.aborted) {
      return;
    }
    this.#setList(
      key,
      answer.status === 'ok'
        ? { ...answer.value, wanted, isReading: false, trouble: null }
        : { ...(this.lists.get(key) ?? EMPTY_LIST), isReading: false, trouble: answer },
    );
  }

  async #readRows(
    asked: Pick<AskedRows, 'question' | 'language'>,
    wanted: number,
    signal: AbortSignal,
  ): Promise<ApiAnswer<Pick<DecisionList, 'rows' | 'total'>>> {
    // By their ids: one that moved between two windows is read twice.
    const rows = new Map<string, DecisionRow>();
    let total = wanted;
    for (let from = 0; from < Math.min(wanted, total); from += DECISIONS_WINDOW_MAX) {
      const window = { ...asked, from, to: from + DECISIONS_WINDOW_MAX };
      const answer = await this.#doors.readRows(window, signal);
      if (answer.status !== 'ok') {
        return answer;
      }
      total = answer.value.total;
      for (const row of answer.value.rows) {
        rows.set(row.id, row);
      }
    }
    return { status: 'ok', value: { rows: [...rows.values()], total } };
  }

  #setList(key: string, list: DecisionList): void {
    this.lists = new Map(this.lists).set(key, list);
  }
}

/**
 * The open decisions of one project as their page shows them. Nothing is asked before load().
 */
export function createDecisions(doors: DecisionsDoors): Decisions {
  return new PageDecisions(doors);
}
