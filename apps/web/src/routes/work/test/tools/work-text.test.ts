// @vitest-environment happy-dom
import type { RunAction, RunState } from '@mythori/shared/types/runs.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import { controlsOf, runStateText } from '../../tools/work-text.ts';

const STATES: { state: RunState | null; text: string }[] = [
  { state: null, text: 'Work has not started' },
  { state: 'running', text: 'Work is running' },
  { state: 'paused', text: 'Work is paused' },
  { state: 'stopping', text: 'Work is stopping' },
  { state: 'ended', text: 'Work has ended' },
];

function stateTexts(): string[] {
  return STATES.map(({ state }) => runStateText(state));
}

beforeEach(() => {
  setLocale('en');
});

describe('runStateText', () => {
  test.each(STATES)('$state: $text', ({ state, text }) => {
    expect(runStateText(state)).toBe(text);
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s the five states have five texts of its script',
    (language) => {
      const english = stateTexts();
      setLocale(language);

      const texts = stateTexts();

      expect(new Set([...texts, ...english]).size).toBe(10);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
    },
  );
});

describe('controlsOf', () => {
  test.each<{ state: RunState | null | 'unknown'; actions: RunAction[] }>([
    { state: null, actions: ['start'] },
    { state: 'running', actions: ['pause', 'stop'] },
    { state: 'paused', actions: ['resume', 'stop'] },
    { state: 'stopping', actions: [] },
    { state: 'ended', actions: ['start'] },
    { state: 'unknown', actions: ['start'] },
  ])('$state: $actions', ({ state, actions }) => {
    expect(controlsOf(state)).toEqual(actions);
  });
});
