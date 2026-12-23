// @vitest-environment happy-dom
import type { RoleHoldView, RunSnapshot } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { holdOf, SINCE } from '../../../../lib/test/fakes/role-holds.ts';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import { holdFrame, releasedFrame, startedFrame } from '../fakes/backend.ts';
import { pass } from '../fakes/clock.ts';
import {
  alertLines,
  commandButton,
  holdsShown,
  jobsShown,
  probe,
  words,
} from '../fakes/on-screen.ts';
import { snapshotOf } from '../fakes/snapshot.ts';
import { failing, opened, press, showing, takeAway } from '../fakes/work-page.ts';

const JOB = { id: 3, kind: 'translate', scope: 'scene 1' };

// A run under way with these models that wait and these jobs at work.
function withThem(holds: RoleHoldView[], jobsAtWork: RunSnapshot['jobsAtWork'] = []): RunSnapshot {
  return snapshotOf('running', 0, {}, { holds, jobsAtWork });
}

function holdRow(field: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`li[data-probe=hold][data-value=${field}]`);
}

function holdsTitle(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-probe=holds-status] > h2');
}

function expectRegionEmpty(): void {
  const region = probe('holds-status');
  expect(region?.getAttribute('role')).toBe('status');
  expect(region?.hasAttribute('tabindex')).toBe(false);
  expect(region?.childElementCount).toBe(0);
  expect(region?.textContent).toBe('');
}

// The page on a live stream over one strong model that waits, with nothing out; the next reading
// is the fourth, of the index 3.
async function overHold() {
  const served = await showing('running');
  await served.send(holdFrame(7, 'strong', 'timeout'));
  await served.good(2, withThem([holdOf('strong', 'timeout')], [JOB]));
  await pass(REREAD_GAP_MS);
  expect(served.readings).toHaveLength(3);
  expect(holdRow('strong')).not.toBeNull();
  return served;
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

describe('the models that wait', () => {
  test('have their region in the page before the first answer, and it is empty', async () => {
    await opened();

    expectRegionEmpty();
    expect(holdsShown()).toEqual([]);
  });

  test('are told in the region that was there before the answer', async () => {
    const { good } = await opened();
    const region = probe('holds-status');

    await good(0, withThem([holdOf('junior', 'transient'), holdOf('strong', 'no_model')]));

    expect(region?.isConnected).toBe(true);
    expect(holdsTitle()?.parentElement).toBe(region);
    expect(words(holdsTitle())).toBe('2 models are waiting');
    expect(holdsShown().map(([name]) => name)).toEqual(['Junior model', 'Strong model']);
  });

  test('stand under the commands and over the counts, and the jobs under the reasons', async () => {
    const { good } = await opened();
    const reasons = [{ of: 'failed', errorClass: 'timeout', reason: null, count: 1 } as const];
    const more = { holds: [holdOf('junior', 'transient')], jobsAtWork: [JOB] };

    await good(0, snapshotOf('running', 0, { failed: 1, reasons }, more));

    const parts = document.querySelectorAll<HTMLElement>(
      'button[data-value=stop], [data-probe=holds-status], dl, li[data-probe=reason], li[data-probe=job-at-work]',
    );
    expect([...parts].map(({ dataset, tagName }) => dataset.probe ?? tagName)).toEqual([
      'run-action',
      'holds-status',
      'DL',
      'DL',
      'reason',
      'job-at-work',
    ]);
  });

  test('are read again when one begins to wait [catches: the hold is taken from the event]', async () => {
    const { readings, good, send } = await showing('running');

    await send(holdFrame(7, 'junior', 'transient'));
    expect(readings).toHaveLength(3);
    expect(readings[2]?.call.method).toBe('GET');
    expect(holdsShown()).toEqual([]);
    await good(2, withThem([holdOf('strong', 'timeout')]));

    expect(holdsShown().map((lines) => lines.slice(0, 2))).toEqual([
      ['Strong model', 'The service did not answer in time'],
    ]);
    expect(holdRow('junior')).toBeNull();
    expect(probe('stream-note')).toBeNull();
  });

  test('are read again when one stops waiting, and the last one takes all of it away', async () => {
    const { readings, good, send } = await overHold();
    const region = probe('holds-status');

    await send(releasedFrame(8, 'strong'));
    expect(readings).toHaveLength(4);
    await good(3, withThem([]));

    expect(probe('holds-status')).toBe(region);
    expectRegionEmpty();
    expect(holdsShown()).toEqual([]);
    expect(probe('holds-advice')).toBeNull();
    expect(probe('holds-settings')).toBeNull();
    expect(probe('stream-note')).toBeNull();
  });

  test('stay as they were while a command is out [catches: they are tied to the state line]', async () => {
    await overHold();
    const row = holdRow('strong');
    const title = holdsTitle();

    await press(commandButton('pause'));

    expect(words(probe('work-status'))).toBe('Sending the command');
    expect(holdRow('strong')).toBe(row);
    expect(holdsTitle()).toBe(title);
    expect(words(title)).toBe('1 model is waiting');
  });

  test('leave the region untouched when a wait is renewed [catches: the number is written again each time]', async () => {
    const { good, send } = await overHold();
    const region = probe('holds-status');
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => {
      changes.push(...records);
    });
    observer.observe(region as HTMLElement, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    const renewed = holdOf('strong', 'timeout', { detail: 'again', retryAt: SINCE + 90_000 });
    await send(holdFrame(8, 'strong', 'timeout'));
    await good(3, withThem([renewed]));
    changes.push(...observer.takeRecords());
    expect(words(holdRow('strong')?.querySelector('details > p') ?? null)).toBe('timeout: again');
    expect(changes).toHaveLength(0);

    // The observer does see a change of the number.
    await pass(REREAD_GAP_MS);
    await send(holdFrame(9, 'junior', 'timeout'));
    await good(4, withThem([renewed, holdOf('junior', 'timeout')]));
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(words(region)).toBe('2 models are waiting');
    expect(changes.length).toBeGreaterThan(0);
  });
});

describe('the jobs at work', () => {
  test('are read again when one starts [catches: the job is taken from the event]', async () => {
    const { readings, good, send } = await showing('running');

    await send(startedFrame(JOB));
    expect(readings).toHaveLength(3);
    expect(jobsShown()).toEqual([]);
    await good(
      2,
      withThem(
        [],
        [
          { ...JOB, id: 5 },
          { ...JOB, id: 9 },
        ],
      ),
    );

    expect(jobsShown()).toEqual(['Job 5', 'Job 9']);
    expect(probe('stream-note')).toBeNull();
  });
});

describe('the models that wait and the jobs at work', () => {
  test('show in a workspace that never had a run [catches: they are tied to its block]', async () => {
    const { good } = await opened();
    const more = { holds: [holdOf('junior', 'no_model')], jobsAtWork: [JOB] };

    await good(0, snapshotOf(null, 0, {}, more));

    expect(words(probe('work-status'))).toBe('Work has not started');
    expect(document.querySelector('dl')).toBeNull();
    expect(holdsShown()).toHaveLength(1);
    expect(jobsShown()).toEqual(['Job 3']);
  });

  test('stay beside the alert when a later reading fails', async () => {
    const { fail, send } = await overHold();

    await send(releasedFrame(8, 'strong'));
    await fail(3);

    expect(alertLines('snapshot-stale')[0]).toBe('What is shown may be out of date');
    expect(words(holdsTitle())).toBe('1 model is waiting');
    expect(holdsShown()).toHaveLength(1);
    expect(jobsShown()).toEqual(['Job 3']);
  });

  test('are not told when the first reading fails', async () => {
    await failing();

    expect(alertLines('snapshot-failed')).not.toEqual([]);
    expectRegionEmpty();
    expect(holdsShown()).toEqual([]);
    expect(jobsShown()).toEqual([]);
  });
});
