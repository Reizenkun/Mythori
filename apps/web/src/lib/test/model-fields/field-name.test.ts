// @vitest-environment happy-dom
import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import { beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fieldName } from '../../tools/model-fields/index.ts';
import { isInScript } from '../languages/is-in-script.ts';

const FIELDS = modelField.options;

beforeEach(() => {
  setLocale('en');
});

test('each of the five fields has its own name', () => {
  expect(FIELDS.map(fieldName)).toEqual([
    'Junior model',
    'Middle model',
    'Strong model',
    'Uncensored model',
    'Extraction agent model',
  ]);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s the five names differ and are of its script',
  (language) => {
    const english = FIELDS.map(fieldName);
    setLocale(language);

    const names = FIELDS.map(fieldName);

    expect(new Set([...names, ...english]).size).toBe(10);
    for (const name of names) {
      expect(isInScript(language, name)).toBe(true);
    }
  },
);
