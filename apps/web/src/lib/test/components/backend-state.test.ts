// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import BackendState from '../../components/backend-state.svelte';
import type { BackendPhase, BackendWatch, ShellFailure } from '../../types/shell.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';
import { isInScript } from '../languages/is-in-script.ts';

const ENDED: ShellFailure = { code: 'ended', detail: 'exit code 1, 2 processes ended after it' };
const JOB: ShellFailure = { code: 'job', detail: '1 process is still alive' };
const REFUSAL: ShellFailure = { code: 'stopped', detail: 'the program is closing' };
const ENDED_TEXT = 'The data service stopped unexpectedly';
const REFUSAL_TEXT = 'The data service is not running';

// What the button says of itself. A busy one is not disabled: that would lose the keyboard's focus.
const BUSY = { disabled: false, ariaDisabled: 'true' };
const NOT_BUSY = { disabled: false, ariaDisabled: null };

let mounted: Record<string, unknown> | null = null;

function known(phase: BackendPhase, failure: ShellFailure | null = null): BackendWatch {
  return { status: 'known', state: { revision: 3, phase, failure } };
}

// Mounts the component; the returned function gives it another watch.
function show(first: BackendWatch | null): (next: BackendWatch) => void {
  const given = new SvelteMap([['watch', first]]);
  mounted = mount(BackendState, {
    target: document.body,
    props: {
      get watch() {
        return given.get('watch') ?? null;
      },
    },
  });
  flushSync();
  return (next) => {
    given.set('watch', next);
    flushSync();
  };
}

function probe(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

function text(name: string): string | null {
  return probe(name)?.textContent ?? null;
}

function button(): HTMLButtonElement {
  const found = document.querySelector('button');
  if (found === null) {
    throw new Error('no button on the page');
  }
  return found;
}

function buttonState() {
  const { disabled } = button();
  return { disabled, ariaDisabled: button().getAttribute('aria-disabled') };
}

// Everything the page shows, by its probe names.
function shownProbes(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-probe]')].map(
    ({ dataset }) => dataset.probe ?? '',
  );
}

function phaseText(): string {
  return document.querySelector('[data-probe=backend-phase] > p')?.textContent ?? '';
}

// A shell that holds every call until the test answers it.
function holdingShell() {
  const calls: (PromiseWithResolvers<unknown> & { command: string })[] = [];
  fakeShell((command) => {
    const call = { ...Promise.withResolvers<unknown>(), command };
    calls.push(call);
    return call.promise;
  });
  return calls;
}

// A macrotask runs after every promise reaction queued so far.
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

function press(): void {
  button().click();
  flushSync();
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  removeFakeShell();
  document.body.replaceChildren();
});

describe('what the state shows', () => {
  test.each<{ name: string; watch: BackendWatch | null }>([
    { name: 'no watch yet', watch: null },
    { name: 'no desktop program', watch: { status: 'needs_program' } },
    { name: 'a running backend', watch: known('running') },
  ])('$name: nothing', ({ watch }) => {
    show(watch);

    expect(shownProbes()).toEqual([]);
    expect(document.body.textContent?.trim()).toBe('');
  });

  test.each<{ phase: BackendPhase; words: string; probes: string[] }>([
    { phase: 'starting', words: 'The data service is starting', probes: ['backend-phase'] },
    { phase: 'stopping', words: 'The data service is stopping', probes: ['backend-phase'] },
    {
      phase: 'stopped',
      words: 'The data service is stopped',
      probes: ['backend-phase', 'start-backend'],
    },
  ])('$phase with no failure: its text', ({ phase, words, probes }) => {
    show(known(phase));

    expect(probe('backend-phase')?.dataset.value).toBe(phase);
    expect(phaseText()).toBe(words);
    expect(shownProbes()).toEqual(probes);
  });

  test('stopping with a failure: the text and the reason, and no button', () => {
    show(known('stopping', JOB));

    expect(probe('backend-phase')?.dataset.value).toBe('stopping');
    expect(phaseText()).toBe('The data service is stopping');
    expect(probe('backend-failure')?.dataset.value).toBe('job');
    expect(text('backend-failure')).toBe(
      "The program could not take control of the data service's processes",
    );
    expect(text('backend-detail')).toBe(JOB.detail);
    expect(shownProbes()).toEqual(['backend-phase', 'backend-failure', 'backend-detail']);
  });

  test('stopped with a failure: the reason, its detail as it is, and the button', () => {
    show(known('stopped', ENDED));

    expect(probe('backend-phase')?.dataset.value).toBe('stopped');
    expect(text('backend-failure')).toBe(ENDED_TEXT);
    expect(document.querySelector('dt')?.textContent).toBe('Technical details');
    expect(text('backend-detail')).toBe(ENDED.detail);
    expect(button().textContent?.trim()).toBe('Start again');
    expect(phaseText()).toBe('The data service is stopped');
    expect(shownProbes()).toEqual([
      'backend-phase',
      'backend-failure',
      'backend-detail',
      'start-backend',
    ]);
  });

  test('a shell that did not answer: the reason, its detail, and no button', () => {
    const detail = 'the shell gave no answer to backend_state within 35 s';

    show({ status: 'unknown', failure: { code: 'no_answer', detail } });

    expect(probe('backend-phase')?.dataset.value).toBe('unknown');
    expect(text('backend-failure')).toBe('The program did not answer');
    expect(text('backend-detail')).toBe(detail);
    expect(shownProbes()).toEqual(['backend-phase', 'backend-failure', 'backend-detail']);
  });

  test('a code nobody knows: the general text', () => {
    show(known('stopped', { code: 'a_code_nobody_knows', detail: 'a detail' }));

    expect(phaseText()).toBe('The data service is stopped');
    expect(text('backend-failure')).toBe('Something went wrong with the data service');
    expect(document.body.textContent).not.toContain('a_code_nobody_knows');
  });

  test('a new watch replaces what the last one showed', () => {
    const give = show(known('stopped', ENDED));

    give(known('starting'));
    expect(shownProbes()).toEqual(['backend-phase']);
    expect(phaseText()).toBe('The data service is starting');

    give(known('running'));
    expect(shownProbes()).toEqual([]);
  });

  test('another language changes the texts already shown', () => {
    show(known('stopped', ENDED));

    setLocale('ru');
    flushSync();

    for (const words of [phaseText(), text('backend-failure'), button().textContent]) {
      expect(isInScript('ru', words ?? '')).toBe(true);
    }
    expect(text('backend-detail')).toBe(ENDED.detail);
  });
});

describe('the button', () => {
  test('a press asks the shell once, and the button stays busy until the watch changes', async () => {
    const calls = holdingShell();
    const give = show(known('stopped', ENDED));
    expect(buttonState()).toEqual(NOT_BUSY);

    press();
    expect(buttonState()).toEqual(BUSY);
    button().click();
    await settle();
    expect(calls.map(({ command }) => command)).toEqual(['start_backend']);

    calls[0]?.resolve(null);
    await settle();
    expect(buttonState()).toEqual(BUSY);
    button().click();
    await settle();
    expect(calls).toHaveLength(1);
    expect(probe('start-failure')).toBeNull();

    give(known('stopped', ENDED));
    expect(buttonState()).toEqual(NOT_BUSY);
  });

  test('a refusal is shown beside the reason of the stop, and the button works again', async () => {
    const calls = holdingShell();
    show(known('stopped', ENDED));

    press();
    calls[0]?.reject(REFUSAL);
    await settle();

    expect(text('start-failure')).toBe(REFUSAL_TEXT);
    expect(probe('start-failure')?.dataset.value).toBe('stopped');
    expect(text('start-detail')).toBe(REFUSAL.detail);
    expect(text('backend-failure')).toBe(ENDED_TEXT);
    expect(text('backend-detail')).toBe(ENDED.detail);
    expect(buttonState()).toEqual(NOT_BUSY);
  });

  test('a new watch removes the refusal', async () => {
    const calls = holdingShell();
    const give = show(known('stopped', ENDED));
    press();
    calls[0]?.reject(REFUSAL);
    await settle();
    expect(text('start-failure')).toBe(REFUSAL_TEXT);

    give(known('stopped', ENDED));

    expect(probe('start-failure')).toBeNull();
    expect(probe('start-detail')).toBeNull();
    expect(text('backend-failure')).toBe(ENDED_TEXT);
  });

  test('a second press removes the refusal before its answer', async () => {
    const calls = holdingShell();
    show(known('stopped', ENDED));
    press();
    calls[0]?.reject(REFUSAL);
    await settle();
    expect(text('start-failure')).toBe(REFUSAL_TEXT);

    press();
    expect(probe('start-failure')).toBeNull();

    calls[1]?.resolve(null);
    await settle();
    expect(calls).toHaveLength(2);
    expect(probe('start-failure')).toBeNull();
  });

  test('an answer for an older watch is dropped, and the newer state has its own button', async () => {
    const calls = holdingShell();
    const give = show(known('stopped', ENDED));
    press();

    give(known('starting'));
    give(known('stopped', ENDED));
    expect(buttonState()).toEqual(NOT_BUSY);

    press();
    expect(buttonState()).toEqual(BUSY);

    calls[0]?.reject(REFUSAL);
    await settle();
    expect(probe('start-failure')).toBeNull();
    expect(probe('start-detail')).toBeNull();
    expect(probe('backend-phase')?.dataset.value).toBe('stopped');
    expect(probe('backend-failure')?.dataset.value).toBe('ended');
    expect(buttonState()).toEqual(BUSY);

    calls[1]?.resolve(null);
    await settle();
    expect(buttonState()).toEqual(BUSY);
    expect(calls).toHaveLength(2);
  });

  test('a refusal that comes once the backend runs is not shown', async () => {
    const calls = holdingShell();
    const give = show(known('stopped', ENDED));
    press();

    give(known('running'));
    calls[0]?.reject(REFUSAL);
    await settle();

    expect(shownProbes()).toEqual([]);
  });

  test('a refusal that comes once the shell is silent leaves only the reason of the silence', async () => {
    const calls = holdingShell();
    const give = show(known('stopped', ENDED));
    press();

    give({ status: 'unknown', failure: { code: 'no_answer', detail: 'no answer within 35 s' } });
    calls[0]?.reject(REFUSAL);
    await settle();

    expect(probe('backend-failure')?.dataset.value).toBe('no_answer');
    expect(probe('start-failure')).toBeNull();
  });
});
