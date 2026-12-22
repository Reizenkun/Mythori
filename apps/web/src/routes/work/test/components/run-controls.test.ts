// @vitest-environment happy-dom
import type { RunAction } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import RunControls from '../../components/run-controls.svelte';
import { createWork } from '../../tools/work.svelte.ts';
import { controlsOf } from '../../tools/work-text.ts';
import type { ControlNote, Work } from '../../types/work.ts';
import { pass } from '../fakes/clock.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { alertLines, commandButton, commandsShown, probe, words } from '../fakes/on-screen.ts';
import { snapshotOf } from '../fakes/snapshot.ts';

const TRANSLATED = ['ru', 'zh-Hans', 'ko'] as const;

const SETS: { actions: RunAction[]; labels: string[] }[] = [
  { actions: ['start'], labels: ['Start work'] },
  { actions: ['pause', 'stop'], labels: ['Pause', 'Stop'] },
  { actions: ['resume', 'stop'], labels: ['Resume', 'Stop'] },
  { actions: [], labels: [] },
];

const REFUSED: Trouble = {
  status: 'refused',
  refusal: { httpStatus: 500, code: 'server.unexpected', details: {} },
};

let mounted: Record<string, unknown> | null = null;

function show(props: { work: Work; actions: RunAction[]; tohead: () => void }): void {
  mounted = mount(RunControls, { target: document.body, props });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

// The buttons over a work that does nothing, with this note.
function showStill(actions: RunAction[], note: ControlNote | null): void {
  const work: Work = {
    snapshot: { step: 'loading' },
    stream: { status: 'live' },
    isReading: false,
    sending: null,
    note,
    start: () => {},
    act: async () => {},
    reread: async () => {},
    stop: () => {},
  };
  show({ work, actions, tohead: () => {} });
}

// The buttons of a running run over stand-in doors, the pause pressed. The page works out the
// actions from the state, and so does the getter here.
async function pausePressed() {
  const held = heldDoors();
  const work = createWork(held.doors);
  work.start();
  await held.give(0, { status: 'ok', value: snapshotOf('running') });
  await pass(REREAD_GAP_MS);
  const tohead = vi.fn();
  show({
    work,
    get actions() {
      const shown = work.snapshot;
      return shown.step === 'shown' ? controlsOf(shown.snapshot.run?.state ?? null) : [];
    },
    tohead,
  });
  commandButton('pause').focus();
  commandButton('pause').click();
  await pass(0);
  return { ...held, tohead };
}

beforeEach(() => {
  vi.useFakeTimers();
  setLocale('en');
});

afterEach(async () => {
  await takeAway();
  vi.useRealTimers();
});

describe('the buttons', () => {
  test.each(SETS)('of the actions $actions are $labels', ({ actions, labels }) => {
    showStill(actions, null);

    expect(commandsShown()).toEqual(labels);
    for (const [index, action] of actions.entries()) {
      const button = commandButton(action);
      expect(words(button)).toBe(labels[index]);
      expect(button.type).toBe('button');
      expect(button.hasAttribute('aria-disabled')).toBe(false);
    }
    expect(document.querySelectorAll('button')).toHaveLength(actions.length);
    expect(probe('control-note')).toBeNull();
  });

  test.each(TRANSLATED)('in %s are four labels of its script', (language) => {
    setLocale(language);

    showStill(['start', 'pause', 'resume', 'stop'], null);

    const labels = commandsShown();
    expect(new Set(labels).size).toBe(4);
    for (const label of labels) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  });
});

describe('the note', () => {
  test('of no live run says that the work is over', () => {
    showStill(['start'], { kind: 'no_run' });

    expect(alertLines('control-note')).toEqual(['The work has already ended']);
    expect(probe('technical-details')).toBeNull();
  });

  test('of a trouble holds its reason and its details', () => {
    showStill(['pause', 'stop'], { kind: 'trouble', trouble: REFUSED });

    expect(alertLines('control-note')).toEqual([
      'The command did not go through',
      'The data service ran into an error',
    ]);
    expect(words(probe('technical-detail'))).toBe('server.unexpected');
    expect(probe('technical-detail')?.lang).toBe('en');
  });

  test.each(TRANSLATED)('in %s is of its script, each with its own words', async (language) => {
    setLocale(language);

    showStill([], { kind: 'no_run' });
    const lines = alertLines('control-note');
    await takeAway();
    showStill([], { kind: 'trouble', trouble: REFUSED });
    lines.push(...alertLines('control-note'));

    expect(new Set(lines).size).toBe(3);
    for (const line of lines) {
      expect(isInScript(language, line ?? '')).toBe(true);
    }
  });
});

describe('the focus', () => {
  test('is sent to the heading once when the pressed button is gone', async () => {
    const { answer, give, tohead } = await pausePressed();

    await answer(0, { status: 'ok', value: { runId: 1, state: 'paused' } });
    expect(tohead).not.toHaveBeenCalled();
    await give(1, { status: 'ok', value: snapshotOf('paused') });

    expect(commandsShown()).toEqual(['Resume', 'Stop']);
    expect(tohead).toHaveBeenCalledTimes(1);
  });

  test('is left on the pressed button when it stays', async () => {
    const { answer, give, tohead } = await pausePressed();
    const pause = commandButton('pause');

    await answer(0, REFUSED);
    await give(1, { status: 'ok', value: snapshotOf('running') });

    expect(commandButton('pause')).toBe(pause);
    expect(document.activeElement).toBe(pause);
    expect(tohead).not.toHaveBeenCalled();
  });
});
