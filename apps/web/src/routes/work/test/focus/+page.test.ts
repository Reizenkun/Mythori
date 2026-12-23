// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { holdOf } from '../../../../lib/test/fakes/role-holds.ts';
import { ANSWER_DEADLINE_MS } from '../../../../lib/tools/api/request.ts';
import { FIRST_RETRY_MS } from '../../../../lib/tools/events/follow.ts';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import { endedFrame, PING, pausedFrame, releasedFrame } from '../fakes/backend.ts';
import { pass } from '../fakes/clock.ts';
import {
  alertLines,
  commandButton,
  commandsShown,
  holdsShown,
  jobsShown,
  probe,
  reasonsShown,
  words,
} from '../fakes/on-screen.ts';
import { snapshotOf } from '../fakes/snapshot.ts';
import { failing, heading, opened, press, retry, showing, takeAway } from '../fakes/work-page.ts';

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

// The page with a run under way, whose "Pause" was refused: the note has technical details.
async function overNote() {
  const served = await showing('running');
  await press(commandButton('pause'));
  await served.conflict(0, 'run.busy');
  await served.good(2, snapshotOf('running'));
  expect(probe('control-note')).not.toBeNull();
  return served;
}

// "Start work" pressed and not answered yet, when an event's reading brings the run it started.
async function startedByEvent() {
  const served = await showing(null);
  await press(commandButton('start'));
  await served.send(pausedFrame(5));
  expect(served.readings).toHaveLength(3);
  await served.good(2, snapshotOf('running'));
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

describe('when an event changes the commands', () => {
  test('the focus of a command that leaves goes to the heading', async () => {
    const { good, send } = await showing('running');
    commandButton('pause').focus();

    await send(pausedFrame(5));
    await good(2, snapshotOf('paused'));

    expect(commandsShown()).toEqual(['Resume', 'Stop']);
    expect(document.activeElement).toBe(heading());
  });

  test('the focus of a command that stays is left on it', async () => {
    const { good, send } = await showing('running');
    const stop = commandButton('stop');
    stop.focus();

    await send(pausedFrame(5));
    await good(2, snapshotOf('paused'));

    expect(commandButton('stop')).toBe(stop);
    expect(document.activeElement).toBe(stop);
  });

  test('the focus of a link between the pages is left on it', async () => {
    const { good, send } = await showing('running');
    const link = document.querySelector<HTMLElement>('nav a');
    link?.focus();
    expect(document.activeElement?.tagName).toBe('A');

    await send(pausedFrame(5));
    await good(2, snapshotOf('paused'));

    expect(commandsShown()).toEqual(['Resume', 'Stop']);
    expect(document.activeElement).toBe(link);
  });
});

describe('when the stream is live again', () => {
  test('the focus of the details of its break goes to the heading', async () => {
    const { streams, send } = await showing('running');
    streams[0]?.body.end();
    await pass(0);
    summary()?.focus();
    expect(document.activeElement?.tagName).toBe('SUMMARY');

    await pass(FIRST_RETRY_MS);
    await send(PING);

    expect(summary()).toBeNull();
    expect(document.activeElement).toBe(heading());
  });
});

describe('when a reading changes the reasons', () => {
  const LATE = { of: 'failed', errorClass: 'timeout', reason: null } as const;
  const REFUSED = { of: 'failed', errorClass: 'refusal', reason: null } as const;

  // The page over these two reasons, with the focus on the details of the first.
  async function onReason() {
    const served = await opened();
    const reasons = [
      { ...LATE, count: 3 },
      { ...REFUSED, count: 2 },
    ];
    await served.good(0, snapshotOf('running', 0, { failed: 5, reasons }));
    await pass(REREAD_GAP_MS);
    summary()?.focus();
    expect(document.activeElement?.closest('li')?.textContent).toContain('did not answer in time');
    return served;
  }

  test('the focus of the details of one that leaves goes to the heading', async () => {
    const { good, send } = await onReason();

    await send(PING);
    await good(1, snapshotOf('running', 0, { failed: 2, reasons: [{ ...REFUSED, count: 2 }] }));

    expect(reasonsShown()).toEqual([['The model refused to work with this text', '2']]);
    expect(document.activeElement).toBe(heading());
  });

  test('the focus of the details of one that changes its place is given back once, with no scroll', async () => {
    const { good, send } = await onReason();
    const held = summary();
    expect(held).not.toBeNull();
    const focus = vi.spyOn(held as HTMLElement, 'focus');

    await send(PING);
    const reasons = [
      { ...REFUSED, count: 4 },
      { ...LATE, count: 3 },
    ];
    await good(1, snapshotOf('running', 0, { failed: 7, reasons }));

    expect(reasonsShown()).toEqual([
      ['The model refused to work with this text', '4'],
      ['The service did not answer in time', '3'],
    ]);
    expect(held?.closest('li')?.textContent).toContain('did not answer in time');
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    expect(document.activeElement).toBe(held);
  });
});

describe('when a reading changes the models that wait and the jobs at work', () => {
  const JUNIOR = holdOf('junior', 'timeout');
  const STRONG = holdOf('strong', 'timeout');
  const THIRD = { id: 3, kind: 'translate', scope: 'scene 1' };
  const FIFTH = { id: 5, kind: 'translate', scope: 'scene 2' };

  // The page on a live stream over these; the function it gives brings the next reading by an event.
  async function over(more: Parameters<typeof snapshotOf>[3]) {
    const { readings, good, send } = await showing('running');
    const read = async (
      later: Parameters<typeof snapshotOf>[3],
      frame = releasedFrame(readings.length, 'junior'),
    ): Promise<void> => {
      const next = readings.length;
      await send(frame);
      await good(next, snapshotOf('running', 0, {}, later));
      await pass(REREAD_GAP_MS);
    };
    await read(more);
    return read;
  }

  // The summary of the details in the row of a model or a job, which must be on the page.
  function focusIn(row: string): HTMLElement {
    const inRow = document.querySelector<HTMLElement>(`li[data-value="${row}"] summary`);
    if (inRow === null) {
      throw new Error(`The row ${row} has no details.`);
    }
    inRow.focus();
    expect(document.activeElement).toBe(inRow);
    return inRow;
  }

  function focusedRow(): string | undefined {
    return document.activeElement?.closest<HTMLElement>('li')?.dataset.value;
  }

  test('the focus of the details of a model that stays is left on them', async () => {
    const read = await over({ holds: [JUNIOR, STRONG] });
    const held = focusIn('strong');

    await read({ holds: [STRONG] });

    expect(holdsShown()).toHaveLength(1);
    expect(document.activeElement).toBe(held);
    expect(focusedRow()).toBe('strong');
  });

  test('the focus of the link to the settings goes to the heading with the last model', async () => {
    const read = await over({ holds: [STRONG] });
    const link = probe('holds-settings');
    link?.focus();
    expect(document.activeElement).toBe(link);
    expect(link?.tagName).toBe('A');

    await read({ holds: [] });

    expect(probe('holds-settings')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test("the focus of the details of a model that leaves goes to the page's heading [catches: it is lost where a block names no home of its own]", async () => {
    const read = await over({ holds: [JUNIOR, STRONG] });
    focusIn('junior');

    await read({ holds: [STRONG] });

    expect(holdsShown().map(([name]) => name)).toEqual(['Strong model']);
    expect(document.activeElement).toBe(heading());
  });

  test("the focus of the details of a job that ends goes to the list's heading, and with the last job to the page's [catches: the user is taken to the top at the end of every job]", async () => {
    const read = await over({ jobsAtWork: [THIRD, FIFTH] });
    focusIn('3');

    await read({ jobsAtWork: [FIFTH] }, endedFrame(THIRD));
    expect(jobsShown()).toEqual(['Job 5']);
    expect(document.activeElement?.tagName).toBe('H2');
    expect(words(document.activeElement)).toBe('Jobs in progress');

    await read({ jobsAtWork: [] }, endedFrame(FIFTH));
    expect(jobsShown()).toEqual([]);
    expect(document.activeElement).toBe(heading());
  });

  test('the focus of the details of a job is left on them until the job leaves', async () => {
    const read = await over({ jobsAtWork: [THIRD, FIFTH] });
    const held = focusIn('5');

    await read({ jobsAtWork: [FIFTH] });
    expect(jobsShown()).toEqual(['Job 5']);
    expect(document.activeElement).toBe(held);
    expect(focusedRow()).toBe('5');

    await read({ jobsAtWork: [] });
    expect(jobsShown()).toEqual([]);
    expect(document.activeElement).toBe(heading());
  });
});

describe('when a command is out', () => {
  test('and an event brings its state first, the heading takes the focus at that moment', async () => {
    const { readings, good, done } = await startedByEvent();
    expect(commandsShown()).toEqual(['Pause', 'Stop']);
    expect(commandButton('pause').getAttribute('aria-disabled')).toBe('true');
    expect(commandButton('stop').getAttribute('aria-disabled')).toBe('true');
    expect(words(probe('work-status'))).toBe('Sending the command');
    expect(document.activeElement).toBe(heading());

    await done(0, { runId: 1, state: 'running' });
    await pass(REREAD_GAP_MS);
    expect(readings).toHaveLength(4);
    await good(3, snapshotOf('running'));

    expect(words(probe('work-status'))).toBe('Work is running');
    expect(document.activeElement).toBe(heading());
  });

  test('its answer leaves the focus where the user put it meanwhile', async () => {
    const { good, done } = await startedByEvent();
    const stop = commandButton('stop');
    stop.focus();

    await done(0, { runId: 1, state: 'running' });
    await pass(REREAD_GAP_MS);
    await good(3, snapshotOf('running'));

    expect(words(probe('work-status'))).toBe('Work is running');
    expect(document.activeElement).toBe(stop);
  });
});

describe('when the next command takes the note of the last one away', () => {
  test('the focus of its details goes to the heading', async () => {
    await overNote();
    summary()?.focus();
    expect(document.activeElement?.tagName).toBe('SUMMARY');

    // A press that does not take the focus, as an assistive program can make one.
    commandButton('stop').click();
    await pass(0);

    expect(probe('control-note')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('the focus of the pressed command stays on it', async () => {
    await overNote();
    const stop = commandButton('stop');

    await press(stop);

    expect(probe('control-note')).toBeNull();
    expect(document.activeElement).toBe(stop);
  });
});

describe('what a command left to say, beside the state that is read after it', () => {
  test('is nothing when the command was carried out and answered with a failure', async () => {
    const { good, conflict } = await showing('running');
    await press(commandButton('pause'));

    await conflict(0, 'run.busy');
    await good(2, snapshotOf('paused'));

    expect(words(probe('work-status'))).toBe('Work is paused');
    expect(probe('control-note')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('goes when the asked state is read later, and the focus of its details to the heading', async () => {
    const { good, send } = await overNote();
    summary()?.focus();
    expect(document.activeElement?.tagName).toBe('SUMMARY');
    await pass(REREAD_GAP_MS);

    await send(pausedFrame(5));
    await good(3, snapshotOf('paused'));

    expect(words(probe('work-status'))).toBe('Work is paused');
    expect(probe('control-note')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('is nothing when no live run was found and a live one is read', async () => {
    const { good, conflict } = await showing('running');
    await press(commandButton('pause'));

    await conflict(0, 'run.none');
    await good(2, snapshotOf('paused'));

    expect(words(probe('work-status'))).toBe('Work is paused');
    expect(probe('control-note')).toBeNull();
  });

  test('does not come back after the run that a start with no answer began', async () => {
    const { readings, good, fail, send } = await showing(null);
    await press(commandButton('start'));
    await pass(ANSWER_DEADLINE_MS);
    expect(readings).toHaveLength(3);

    await good(2, snapshotOf('running'));
    expect(words(probe('work-status'))).toBe('Work is running');
    expect(probe('control-note')).toBeNull();

    await pass(REREAD_GAP_MS);
    await send(pausedFrame(5));
    await good(3, snapshotOf('ended'));
    expect(words(probe('work-status'))).toBe('Work has ended');
    expect(probe('control-note')).toBeNull();

    await pass(REREAD_GAP_MS);
    await send(pausedFrame(6));
    await fail(4);
    expect(alertLines('snapshot-stale')[0]).toBe('What is shown may be out of date');
    expect(probe('control-note')).toBeNull();
  });

  test('is that it was received, while the state after a good answer cannot be read', async () => {
    const { good, refuse, done } = await showing('running');
    const pause = commandButton('pause');
    await press(pause);

    await done(0, { runId: 1, state: 'paused' });
    await refuse(2, 'run.broken');
    expect(alertLines('control-note')).toEqual(['The command was received']);
    expect(alertLines('snapshot-stale')[0]).toBe('What is shown may be out of date');
    expect(commandButton('pause')).toBe(pause);
    expect(document.activeElement).toBe(pause);

    await pass(REREAD_GAP_MS);
    await press();
    await good(3, snapshotOf('paused'));
    expect(probe('control-note')).toBeNull();
    expect(probe('snapshot-stale')).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  test('stands beside the last state when the reading fails too, and the button keeps the focus', async () => {
    const { fail, conflict } = await showing('running');
    const pause = commandButton('pause');
    await press(pause);

    await conflict(0, 'run.busy');
    await fail(2);

    expect(alertLines('control-note')[0]).toBe('The command may not have gone through');
    expect(alertLines('snapshot-stale')[0]).toBe('What is shown may be out of date');
    expect(words(probe('work-status'))).toBe('Work is running');
    expect(commandButton('pause')).toBe(pause);
    expect(document.activeElement).toBe(pause);
  });
});
