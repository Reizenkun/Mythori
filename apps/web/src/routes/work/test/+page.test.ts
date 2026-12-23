// @vitest-environment happy-dom
import type { RunReport, RunState } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../lib/test/languages/is-in-script.ts';
import { ANSWER_DEADLINE_MS } from '../../../lib/tools/api/request.ts';
import { FIRST_RETRY_MS } from '../../../lib/tools/events/follow.ts';
import { REREAD_GAP_MS } from '../../../lib/tools/events/index.ts';
import { PAGE_HEAD } from '../../../lib/tools/focus/index.ts';
import { PING, pausedFrame, reportFrame } from './fakes/backend.ts';
import { pass } from './fakes/clock.ts';
import {
  alertLines,
  commandButton,
  commandsShown,
  countsShown,
  probe,
  reasonsShown,
  words,
} from './fakes/on-screen.ts';
import { runOf, snapshotOf } from './fakes/snapshot.ts';
import { failing, heading, opened, press, retry, showing, takeAway } from './fakes/work-page.ts';

// A run with something in every part of the page: counts, two reasons and jobs of no listed one.
const REPORT: Partial<RunReport> = {
  jobs: 30,
  done: 11,
  failed: 13,
  stale: 6,
  reasons: [
    { of: 'failed', errorClass: 'timeout', reason: 'no answer', count: 10 },
    { of: 'stale', errorClass: null, reason: 'the line was edited', count: 6 },
  ],
  unlisted: 3,
};

// The numbers on the page by the names of their fields.
function numbers(): Record<string, string | null | undefined> {
  return Object.fromEntries(countsShown().map(([field, , number]) => [field, number]));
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

  test('has one heading that can take the focus of what leaves above it [catches: the id on another element, or twice]', async () => {
    const { good } = await opened();
    await good(0, snapshotOf('running', 0, REPORT));

    const named = document.querySelectorAll(`[id="${PAGE_HEAD}"]`);
    expect(named).toHaveLength(1);
    expect(named[0]).toBe(heading());
    expect(heading()?.getAttribute('tabindex')).toBe('-1');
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
      'The command may not have gone through',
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

describe('what the run did', () => {
  test('is told by its counts, its reasons and the jobs of no listed one', async () => {
    const { good } = await opened();
    expect(countsShown()).toEqual([]);

    await good(0, snapshotOf('running', 0, REPORT));

    expect(numbers()).toMatchObject({ jobs: '30', done: '11', failed: '13', stale: '6' });
    expect(words(document.querySelector('h2'))).toBe('Why jobs were not done');
    expect(reasonsShown()).toEqual([
      ['The service did not answer in time', '10'],
      ['The job was out of date when it finished', '6'],
      ['Other reasons', '3'],
    ]);
  });

  test('stands under the commands', async () => {
    const { good } = await opened();

    await good(0, snapshotOf('running', 0, REPORT));

    const parts = [
      commandButton('stop'),
      ...document.querySelectorAll('dl'),
      document.querySelector('h2'),
    ];
    const inOrder = [...document.querySelectorAll('button[data-value=stop], dl, h2')];
    expect(inOrder).toEqual(parts);
  });

  test('is not read aloud at every change [catches: it stands in a status region]', async () => {
    const { good } = await opened();

    await good(0, snapshotOf('running', 0, REPORT));

    for (const element of document.querySelectorAll('dl, h2, [data-probe^=reason]')) {
      expect(element.closest('[role=status], [role=alert], [aria-live]')).toBeNull();
    }
    expect(document.querySelectorAll('dl, h2, [data-probe^=reason]')).toHaveLength(6);
  });

  test('is nothing in a workspace that never had a run', async () => {
    const { good } = await opened();

    await good(0, snapshotOf(null));

    expect(words(probe('work-status'))).toBe('Work has not started');
    expect(document.querySelector('dl')).toBeNull();
    expect(document.querySelector('h2')).toBeNull();
    expect(reasonsShown()).toEqual([]);
  });

  test('is read again when the run ends, and the numbers are those of that reading', async () => {
    const { readings, good, send } = await showing('running');
    expect(numbers()).toMatchObject({ jobs: '0', done: '0' });

    await send(reportFrame(5, runOf('ended', { jobs: 99, done: 99 }).report));
    expect(readings).toHaveLength(3);
    expect(readings[2]?.call.method).toBe('GET');
    expect(numbers()).toMatchObject({ jobs: '0', done: '0' });
    await good(2, snapshotOf('ended', 5, { ...REPORT, left: 4 }));

    expect(numbers()).toMatchObject({ jobs: '30', done: '11', other: '4' });
    expect(reasonsShown()).toHaveLength(3);
  });

  test('counts a job no longer among the others once the run took it', async () => {
    const { good, send } = await opened();
    await good(0, snapshotOf('running', 0, { left: 1 }));
    expect(numbers()).toMatchObject({ jobs: '0', running: '0', other: '1' });
    await pass(REREAD_GAP_MS);

    await send(PING);
    await good(1, snapshotOf('running', 0, { jobs: 1, running: 1, left: 1 }));

    expect(numbers()).toMatchObject({ jobs: '1', running: '1', other: '0' });
  });

  test('stays on the page while a later reading fails', async () => {
    const { good, fail, send } = await opened();
    await good(0, snapshotOf('running', 0, REPORT));
    await pass(REREAD_GAP_MS);

    await send(PING);
    await fail(1);

    expect(alertLines('snapshot-stale')[0]).toBe('What is shown may be out of date');
    expect(numbers()).toMatchObject({ jobs: '30', done: '11' });
    expect(reasonsShown()).toHaveLength(3);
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
