// @vitest-environment happy-dom
import type { RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeStream, stubFetch } from '../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../lib/test/languages/is-in-script.ts';
import { REREAD_GAP_MS } from '../../../lib/tools/events/index.ts';
import Page from '../+page.svelte';
import { snapshotOf } from './fakes/snapshot.ts';

const EVENTS_URL = 'http://127.0.0.1:4100/api/events';
const RUN_URL = 'http://127.0.0.1:4100/api/run';

const CREATED_AT = 1_796_185_571_949;
const PING = `event: ping\ndata: ${CREATED_AT}\n\n`;

type FetchCall = Parameters<Parameters<typeof stubFetch>[0]>[0];

// A frame of the work channel that says the run is paused; without an id it may be stored or not.
function pausedFrame(id: number | null): string {
  const event = {
    id,
    channel: 'work',
    type: 'run.state',
    payload: { runId: 1, state: 'paused' },
    createdAt: CREATED_AT,
  };
  const idLine = id === null ? '' : `id: ${id}\n`;
  return `${idLine}event: run.state\ndata: ${JSON.stringify(event)}\n\n`;
}

let mounted: Record<string, unknown> | null = null;

function show(): void {
  mounted = mount(Page, { target: document.body });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    const page = mounted;
    mounted = null;
    await unmount(page);
  }
}

// Moves the clock, lets every promise reaction run and brings the page up to the state.
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
}

// The backend behind the page: each reading stays out until the test answers it, and the test
// writes the stream as it goes.
function backend() {
  const readings: { call: FetchCall; answer: PromiseWithResolvers<Response> }[] = [];
  const streams: { call: FetchCall; body: ReturnType<typeof fakeStream> }[] = [];
  stubFetch((call) => {
    if (call.url === EVENTS_URL) {
      const body = fakeStream(call);
      streams.push({ call, body });
      return body.response;
    }
    if (call.url !== RUN_URL || call.method !== 'GET') {
      throw new Error(`The page has no call ${call.method} ${call.url}`);
    }
    const answer = Promise.withResolvers<Response>();
    readings.push({ call, answer });
    return answer.promise;
  });
  const give = async (index: number, response: Response | Error): Promise<void> => {
    const reading = readings[index];
    if (reading === undefined) {
      throw new Error(`${readings.length} readings were asked, and ${index} is not among them`);
    }
    if (response instanceof Error) {
      reading.answer.reject(response);
    } else {
      reading.answer.resolve(response);
    }
    await pass(0);
  };
  return {
    readings,
    streams,
    /** Answers one reading, the first being 0; an error is an answer that never came. */
    give,
    good: (index: number, snapshot: RunSnapshot) => give(index, Response.json(snapshot)),
    refuse: (index: number, code: string) =>
      give(index, Response.json({ error: { code } }, { status: 500 })),
    fail: (index: number) => give(index, new TypeError('fetch failed')),
    /** Writes frames into the first connection of the stream. */
    send: async (...frames: string[]): Promise<void> => {
      for (const frame of frames) {
        streams[0]?.body.send(frame);
      }
      await pass(0);
    },
  };
}

// The page with its first reading out and the stream's connection made, with no frame yet.
async function opened() {
  const served = backend();
  show();
  await pass(0);
  expect(served.readings).toHaveLength(1);
  expect(served.streams).toHaveLength(1);
  return served;
}

// The page on a live stream, with nothing out: readings 0 and 1, of the start and of the
// connection, are answered, and the gap after them has passed.
async function showing(state: RunState | null) {
  const served = await opened();
  await served.good(0, snapshotOf(state));
  await pass(REREAD_GAP_MS);
  await served.send(PING);
  await served.good(1, snapshotOf(state));
  await pass(REREAD_GAP_MS);
  expect(served.readings).toHaveLength(2);
  return served;
}

// The page after a first reading that did not come, and after the gap; the stream is silent.
async function failing() {
  const served = await opened();
  await served.fail(0);
  await pass(REREAD_GAP_MS);
  expect(served.readings).toHaveLength(1);
  return served;
}

function probe(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

function alertLines(name: string): (string | null)[] {
  return [...document.querySelectorAll(`[data-probe=${name}][role=alert] > p`)].map(words);
}

// "Try again", which must be on the page.
function retry(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('button[data-probe=snapshot-reread]');
  if (button === null) {
    throw new Error('"Try again" is not on the page.');
  }
  return button;
}

function heading(): HTMLElement | null {
  return document.querySelector<HTMLElement>('h1');
}

function summary(): HTMLElement | null {
  return document.querySelector<HTMLElement>('summary');
}

// The page after a first reading that was refused, with the focus on its technical details.
async function onDetails() {
  const served = await opened();
  await served.refuse(0, 'server.unexpected');
  await pass(REREAD_GAP_MS);
  summary()?.focus();
  expect(document.activeElement?.tagName).toBe('SUMMARY');
  return served;
}

// Puts the focus on "Try again" and presses it, as a click or a key does.
async function press(): Promise<void> {
  retry().focus();
  retry().click();
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('the page', () => {
  test('names the window after itself', async () => {
    document.title = 'another page';

    await opened();

    expect(document.title).toBe('Work progress in Mythori');
    expect(words(heading())).toBe('Work progress');
  });

  test('gives the focus a place on the heading, and never on the region', async () => {
    await opened();

    expect(heading()?.getAttribute('tabindex')).toBe('-1');
    expect(probe('work-status')?.getAttribute('role')).toBe('status');
    expect(probe('work-status')?.hasAttribute('tabindex')).toBe(false);
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s every label is of its script',
    async (language) => {
      setLocale(language);
      const labels: (string | null)[] = [];

      const { fail, good, send } = await opened();
      labels.push(document.title, words(heading()), words(probe('work-status')));
      await fail(0);
      labels.push(alertLines('snapshot-failed')[0] ?? null, words(retry()));
      await pass(REREAD_GAP_MS);
      await press();
      await good(1, snapshotOf('running'));
      labels.push(words(probe('run-state')));
      await pass(REREAD_GAP_MS);
      await send(PING);
      await fail(2);
      labels.push(alertLines('snapshot-stale')[0] ?? null);

      expect(new Set(labels).size).toBe(7);
      for (const label of labels) {
        expect(isInScript(language, label ?? '')).toBe(true);
      }
    },
  );
});

describe('the state of the work', () => {
  test('is told as loading while the first reading is out', async () => {
    await opened();

    expect(words(probe('work-status'))).toBe('Loading the progress');
    expect(probe('run-state')).toBeNull();
  });

  test('of a workspace with no run is told in the region that was there before', async () => {
    const { good } = await opened();
    const region = probe('work-status');

    await good(0, snapshotOf(null));

    expect(region?.isConnected).toBe(true);
    expect(probe('run-state')?.parentElement).toBe(region);
    expect(probe('run-state')?.dataset.value).toBe('none');
    expect(words(region)).toBe('Work has not started');
    expect(document.querySelector('button')).toBeNull();
    expect(document.querySelector('[role=alert]')).toBeNull();
  });

  test.each([
    { name: 'a stored event', id: 5 },
    { name: 'an event that came without an id', id: null },
  ])('is read again after $name', async ({ id }) => {
    const { readings, good, send } = await showing('running');
    expect(words(probe('work-status'))).toBe('Work is running');

    await send(pausedFrame(id));
    expect(readings).toHaveLength(3);
    expect(words(probe('work-status'))).toBe('Work is running');
    await good(2, snapshotOf('paused'));

    expect(words(probe('work-status'))).toBe('Work is paused');
    expect(probe('run-state')?.dataset.value).toBe('paused');
  });

  test('is not read again while nothing happens', async () => {
    const { readings } = await showing('running');

    await pass(10_000);

    expect(readings).toHaveLength(2);
  });

  test('is read twice for a burst of three events, the second time after the last', async () => {
    const { readings, good, send } = await showing('running');
    const answered: number[] = [];
    for (const id of [5, 6, 7]) {
      await send(pausedFrame(id));
      // Each reading ends before the next event comes: only the gap holds the next one back.
      if (readings.length > 2 + answered.length) {
        await good(2 + answered.length, snapshotOf('running'));
        answered.push(id);
      }
      await pass(10);
    }
    expect(answered).toEqual([5]);
    expect(readings).toHaveLength(3);

    await pass(REREAD_GAP_MS);
    expect(readings).toHaveLength(4);
    await good(3, snapshotOf('paused'));
    await pass(REREAD_GAP_MS * 4);

    expect(readings).toHaveLength(4);
    expect(words(probe('work-status'))).toBe('Work is paused');
  });
});

describe('a reading that failed', () => {
  test('when nothing was ever read, is told with its reason and its details', async () => {
    const { give } = await opened();

    await give(0, Response.json({ run: 'none' }));

    expect(alertLines('snapshot-failed')).toEqual([
      'The progress did not load',
      'The data service gave an unreadable answer',
    ]);
    expect(words(probe('technical-detail'))).toBe('200');
    expect(probe('technical-detail')?.lang).toBe('en');
    expect(words(retry())).toBe('Try again');
    expect(words(probe('work-status'))).toBe('');
  });

  test('by a refusal, is told with its words and its code', async () => {
    const { refuse } = await opened();

    await refuse(0, 'server.unexpected');

    expect(alertLines('snapshot-failed')).toEqual([
      'The progress did not load',
      'The data service ran into an error',
    ]);
    expect(words(probe('technical-detail'))).toBe('server.unexpected');
    expect(words(retry())).toBe('Try again');
  });

  test('later, is told beside the last state, and a good one takes it away', async () => {
    const { good, fail, send } = await showing('running');
    await send(pausedFrame(5));
    await fail(2);
    expect(alertLines('snapshot-stale')).toEqual([
      'What is shown may be out of date',
      'No connection to the data service',
    ]);
    expect(words(probe('work-status'))).toBe('Work is running');
    expect(probe('snapshot-failed')).toBeNull();
    await pass(REREAD_GAP_MS);

    await press();
    expect(retry().getAttribute('aria-disabled')).toBe('true');
    await good(3, snapshotOf('paused'));

    expect(probe('snapshot-stale')).toBeNull();
    expect(probe('snapshot-reread')).toBeNull();
    expect(words(probe('work-status'))).toBe('Work is paused');
    expect(document.activeElement).toBe(heading());
  });
});

describe('"Try again"', () => {
  test('keeps the focus while its reading is out, and a second press asks nothing', async () => {
    const { readings, fail } = await failing();
    const button = retry();
    expect(button.hasAttribute('aria-disabled')).toBe(false);

    await press();
    expect(readings).toHaveLength(2);
    expect(words(probe('work-status'))).toBe('Loading the progress');
    expect(retry()).toBe(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);

    await press();
    await fail(1);
    await pass(60_000);

    // The silent stream asks for no reading either: the first press is the only one that did.
    expect(readings).toHaveLength(2);
  });

  test('stays with the focus when the reading fails again', async () => {
    const { fail } = await failing();
    const button = retry();
    const alert = probe('snapshot-failed');
    await press();

    await fail(1);

    expect(probe('snapshot-failed')).toBe(alert);
    expect(alertLines('snapshot-failed')[0]).toBe('The progress did not load');
    expect(retry()).toBe(button);
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect(document.activeElement).toBe(button);
    expect(words(probe('work-status'))).toBe('');
  });

  test('gives the focus to the heading when the reading is good', async () => {
    const { good } = await failing();
    await press();

    await good(1, snapshotOf('ended'));

    expect(probe('snapshot-failed')).toBeNull();
    expect(probe('snapshot-reread')).toBeNull();
    expect(words(probe('work-status'))).toBe('Work has ended');
    expect(document.activeElement).toBe(heading());
  });
});

describe('a control that leaves while it has the focus', () => {
  test('hands it to the heading: "Try again", not pressed, when an event brings a good reading', async () => {
    const { readings, good, send } = await failing();
    retry().focus();

    await send(PING);
    expect(readings).toHaveLength(2);
    await good(1, snapshotOf('running'));

    expect(probe('snapshot-reread')).toBeNull();
    expect(heading()?.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(heading());
  });

  test('hands it over: "Try again", pressed while the reading of an event is out', async () => {
    const { readings, good, send } = await failing();
    await send(PING);

    await press();
    await good(1, snapshotOf('running'));

    expect(probe('snapshot-reread')).toBeNull();
    expect(document.activeElement).toBe(heading());
    // The press asked nothing: a reading was out.
    await pass(REREAD_GAP_MS);
    await pass(60_000);
    expect(readings).toHaveLength(2);
  });

  test('hands it over: "Try again", whose own reading failed, when a later one is good', async () => {
    const { readings, good, fail, send } = await failing();
    await press();
    await fail(1);
    expect(document.activeElement).toBe(retry());
    await pass(REREAD_GAP_MS);

    await send(PING);
    expect(readings).toHaveLength(3);
    await good(2, snapshotOf('paused'));

    expect(probe('snapshot-reread')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('hands it over: the details of a failure that a good reading takes away', async () => {
    const { good, send } = await onDetails();

    await send(PING);
    await good(1, snapshotOf('running'));

    expect(summary()).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('hands it over: the details, when the next failure has none and the button stays', async () => {
    const { fail, send } = await onDetails();
    const button = retry();

    await send(PING);
    await fail(1);

    expect(summary()).toBeNull();
    expect(retry()).toBe(button);
    expect(document.activeElement).toBe(heading());
  });
});

describe('a focus that is not on a control that left', () => {
  test('put on nothing, stays there when the reading fails and the button stays', async () => {
    const { fail } = await failing();
    await press();
    retry().blur();
    expect(document.activeElement).toBe(document.body);

    await fail(1);

    expect(probe('snapshot-reread')).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  test('put on nothing, stays there when a good reading takes the button away', async () => {
    const { good } = await failing();
    await press();
    retry().blur();
    expect(document.activeElement).toBe(document.body);

    await good(1, snapshotOf('running'));

    expect(probe('snapshot-reread')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  test('taken by another control at the moment the focused one left, stays there', async () => {
    const { good, send } = await failing();
    const other = document.createElement('button');
    document.body.append(other);
    const button = retry();
    button.focus();
    const left: (string | undefined)[] = [];
    // Runs after the page took the button away and before the page looks at the focus.
    const observer = new MutationObserver(() => {
      if (!button.isConnected && left.length === 0) {
        left.push(document.activeElement?.tagName);
        other.focus();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    await send(PING);
    await good(1, snapshotOf('running'));
    observer.disconnect();

    expect(left).toEqual(['BODY']);
    expect(document.activeElement).toBe(other);
  });
});

describe('the page taken away', () => {
  test('while the stream is live and a reading is out ends both', async () => {
    const { readings, streams, send } = await showing('running');
    await send(pausedFrame(5));
    expect(readings).toHaveLength(3);
    expect(readings[2]?.call.signal.aborted).toBe(false);
    expect(streams[0]?.call.signal.aborted).toBe(false);

    await takeAway();
    await pass(0);

    expect(readings[2]?.call.signal.aborted).toBe(true);
    expect(streams[0]?.call.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('while the gap and the wait for the next connection run clears both', async () => {
    const { readings, streams, good } = await opened();
    await good(0, snapshotOf('running'));
    streams[0]?.body.end();
    await pass(0);
    expect(vi.getTimerCount()).toBe(2);

    await takeAway();
    expect(vi.getTimerCount()).toBe(0);
    await pass(60_000);

    expect(readings).toHaveLength(1);
    expect(streams).toHaveLength(1);
  });
});
