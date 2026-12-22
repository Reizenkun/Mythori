// @vitest-environment happy-dom
import type { RunState } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../lib/test/languages/is-in-script.ts';
import { ANSWER_DEADLINE_MS } from '../../../lib/tools/api/request.ts';
import { FIRST_RETRY_MS } from '../../../lib/tools/events/follow.ts';
import { REREAD_GAP_MS } from '../../../lib/tools/events/index.ts';
import Page from '../+page.svelte';
import { backend, PING, pausedFrame } from './fakes/backend.ts';
import { pass } from './fakes/clock.ts';
import { alertLines, commandButton, commandsShown, probe, words } from './fakes/on-screen.ts';
import { snapshotOf } from './fakes/snapshot.ts';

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

// Puts the focus on a button and presses it, as a click or a key does.
async function press(button = retry()): Promise<void> {
  button.focus();
  button.click();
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

  test('leads to the settings, and its own link is the current one', async () => {
    await opened();

    expect(document.querySelector('nav [aria-current=page]')?.getAttribute('href')).toBe('/work');
    expect(words(document.querySelector('nav a[href="/settings"]'))).toBe('Settings');
  });

  test('gives the focus a place on the heading, and never on a region', async () => {
    await opened();

    expect(heading()?.getAttribute('tabindex')).toBe('-1');
    for (const name of ['work-status', 'stream-status']) {
      expect(probe(name)?.getAttribute('role')).toBe('status');
      expect(probe(name)?.hasAttribute('tabindex')).toBe(false);
    }
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s every label is of its script',
    async (language) => {
      setLocale(language);
      const labels: (string | null)[] = [];

      const { fail, good, send, streams } = await opened();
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
      streams[0]?.body.end();
      await press(commandButton('pause'));
      labels.push(words(probe('stream-note')), words(probe('work-status')));

      expect(new Set(labels).size).toBe(9);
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
    expect(probe('stream-status')?.childElementCount).toBe(0);
    expect(document.querySelector('button')).toBeNull();
  });

  test('of a workspace with no run is told in the region that was there before', async () => {
    const { good } = await opened();
    const region = probe('work-status');

    await good(0, snapshotOf(null));

    expect(region?.isConnected).toBe(true);
    expect(probe('run-state')?.parentElement).toBe(region);
    expect(probe('run-state')?.dataset.value).toBe('none');
    expect(words(region)).toBe('Work has not started');
    expect(commandsShown()).toEqual(['Start work']);
    expect(document.querySelectorAll('button')).toHaveLength(1);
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

  test.each<{ state: RunState; told: string; commands: string[] }>([
    { state: 'running', told: 'Work is running', commands: ['Pause', 'Stop'] },
    { state: 'paused', told: 'Work is paused', commands: ['Resume', 'Stop'] },
    { state: 'stopping', told: 'Work is stopping', commands: [] },
    { state: 'ended', told: 'Work has ended', commands: ['Start work'] },
  ])('that an event changes to $state brings its commands', async ({ state, told, commands }) => {
    const { good, send } = await showing(null);

    await send(pausedFrame(5));
    await good(2, snapshotOf(state));

    expect(words(probe('work-status'))).toBe(told);
    expect(commandsShown()).toEqual(commands);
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
    expect(commandsShown()).toEqual(['Start work']);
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
    expect(commandsShown()).toEqual(['Start work']);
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

  test('leaves the focus on a command that took it meanwhile', async () => {
    const { good, fail, send } = await showing('running');
    await send(pausedFrame(5));
    await fail(2);
    await pass(REREAD_GAP_MS);
    await press();
    const pause = commandButton('pause');

    pause.focus();
    await good(3, snapshotOf('running'));

    expect(probe('snapshot-reread')).toBeNull();
    expect(commandButton('pause')).toBe(pause);
    expect(document.activeElement).toBe(pause);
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

describe('a command', () => {
  test('is told while it is out, keeps the focus, and is sent once', async () => {
    const { commands } = await showing(null);
    const start = commandButton('start');

    await press(start);
    await press(start);

    expect(commands.map(({ call }) => call.url)).toEqual(['http://127.0.0.1:4100/api/run/start']);
    expect(words(probe('work-status'))).toBe('Sending the command');
    expect(probe('run-state')).toBeNull();
    expect(commandButton('start')).toBe(start);
    expect(start.disabled).toBe(false);
    expect(start.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(start);
  });

  test('that did its work tells the new state, and the focus goes to the heading', async () => {
    const { good, done } = await showing(null);
    const region = probe('work-status');
    await press(commandButton('start'));

    await done(0, { runId: 1, state: 'running' });
    expect(words(region)).toBe('Sending the command');
    await good(2, snapshotOf('running'));

    expect(probe('run-state')?.parentElement).toBe(region);
    expect(words(region)).toBe('Work is running');
    expect(commandsShown()).toEqual(['Pause', 'Stop']);
    expect(commandButton('pause').hasAttribute('aria-disabled')).toBe(false);
    expect(commandButton('stop').hasAttribute('aria-disabled')).toBe(false);
    expect(probe('control-note')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('that got no answer says so, and its button stays with the focus', async () => {
    const { readings, good } = await showing('running');
    const pause = commandButton('pause');
    await press(pause);

    await pass(ANSWER_DEADLINE_MS);
    expect(readings).toHaveLength(3);
    await good(2, snapshotOf('running'));

    expect(alertLines('control-note')).toEqual([
      'The command did not go through',
      'The data service did not answer in 30 seconds',
    ]);
    expect(words(probe('work-status'))).toBe('Work is running');
    expect(commandButton('pause')).toBe(pause);
    expect(pause.hasAttribute('aria-disabled')).toBe(false);
    expect(document.activeElement).toBe(pause);
  });

  test('that found no live run says so beside the start', async () => {
    const { good, conflict } = await showing('running');
    await press(commandButton('pause'));

    await conflict(0, 'run.none');
    await good(2, snapshotOf('ended'));

    expect(alertLines('control-note')).toEqual(['The work has already ended']);
    expect(words(probe('work-status'))).toBe('Work has ended');
    expect(commandsShown()).toEqual(['Start work']);
    expect(document.activeElement).toBe(heading());
  });
});

describe('a stream that broke', () => {
  test('is told in the region that was there before, until the next first frame', async () => {
    const { readings, streams, send } = await showing('running');
    const region = probe('stream-status');
    expect(region?.childElementCount).toBe(0);

    streams[0]?.body.end();
    await pass(0);
    expect(region?.isConnected).toBe(true);
    expect(probe('stream-note')?.parentElement).toBe(region);
    expect(words(region)).toBe('Progress is not updating. Reconnecting');
    expect(region?.nextElementSibling).toBe(probe('technical-details'));
    expect(words(probe('technical-detail'))).toBe('ended');
    expect(words(probe('work-status'))).toBe('Work is running');

    await pass(FIRST_RETRY_MS);
    expect(streams).toHaveLength(2);
    expect(words(region)).toBe('Progress is not updating. Reconnecting');
    expect(readings).toHaveLength(2);

    await send(PING);
    expect(probe('stream-status')).toBe(region);
    expect(region?.childElementCount).toBe(0);
    expect(probe('technical-details')).toBeNull();
    expect(readings).toHaveLength(3);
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
