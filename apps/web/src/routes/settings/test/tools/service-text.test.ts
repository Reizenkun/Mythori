// @vitest-environment happy-dom
import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import {
  busyText,
  kindName,
  noteTitle,
  statusText,
  unprotectedText,
} from '../../tools/service-text.ts';
import type { CardNote, ServiceCard } from '../../types/services.ts';
import { failed, refused } from '../fakes/api-answers.ts';
import { card } from '../fakes/service-cards.ts';

const TRANSLATED = ['ru', 'zh-Hans', 'ko'] as const;

const STATUSES: { found: Partial<ServiceCard>; text: string }[] = [
  { found: { status: 'unchecked', statusDetail: null }, text: 'Not checked yet' },
  { found: { status: 'ok', statusDetail: null }, text: 'The service works' },
  {
    found: { status: 'error', statusDetail: 'unreachable', baseUrl: 'https://models.example/v1' },
    text: 'The service does not answer at this address',
  },
  {
    found: { status: 'error', statusDetail: 'unreachable', baseUrl: null },
    text: 'The service does not answer',
  },
  {
    found: { status: 'error', statusDetail: 'key_rejected', hasKey: true },
    text: 'The service did not accept the key',
  },
  {
    found: { status: 'error', statusDetail: 'key_rejected', hasKey: false },
    text: 'The service asks for a key',
  },
  {
    found: { status: 'error', statusDetail: 'billing' },
    text: 'The service account has run out of funds',
  },
  {
    found: { status: 'error', statusDetail: 'bad_response' },
    text: 'The service did not send its list of models',
  },
  {
    found: { status: 'error', statusDetail: 'key_unreadable' },
    text: 'The saved key cannot be read',
  },
  {
    found: { status: 'error', statusDetail: 'redirected', hasKey: true },
    text: 'The service sent the program to another address. The key was not sent there',
  },
  {
    found: { status: 'error', statusDetail: 'redirected', hasKey: false },
    text: 'The service did not send its list of models',
  },
  { found: { status: 'error', statusDetail: null }, text: 'The service did not pass the check' },
];

const KINDS: { kind: ServiceKind; name: string }[] = [
  { kind: 'anthropic', name: 'Anthropic' },
  { kind: 'openai', name: 'OpenAI' },
  { kind: 'google', name: 'Google' },
  { kind: 'openrouter', name: 'OpenRouter' },
  { kind: 'openai-compatible', name: 'Other service' },
];

const REFUSED: CardNote = {
  kind: 'trouble',
  action: 'check',
  trouble: refused(500, 'server.unexpected'),
};
const NO_RESULT: CardNote = {
  kind: 'trouble',
  action: 'check',
  trouble: failed({ kind: 'timeout' }),
};

function statusTexts(): string[] {
  return STATUSES.map(({ found }) => statusText(card(found)));
}

beforeEach(() => {
  setLocale('en');
});

describe('statusText', () => {
  test.each(STATUSES)('$found.status, $found.statusDetail: $text', ({ found, text }) => {
    expect(statusText(card(found))).toBe(text);
  });

  test.each(TRANSLATED)(
    'in %s the twelve states have eleven texts of its script: a redirect without a key shares that of a missing list',
    (language) => {
      const english = statusTexts();
      setLocale(language);

      const texts = statusTexts();

      expect(new Set([...texts, ...english]).size).toBe(22);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
    },
  );
});

describe('kindName', () => {
  test.each(KINDS)('$kind', ({ kind, name }) => {
    expect(kindName(kind)).toBe(name);
  });

  test.each(TRANSLATED)('in %s only the kind that names no product is translated', (language) => {
    setLocale(language);

    const names = KINDS.map(({ kind }) => kindName(kind));

    expect(names.slice(0, 4)).toEqual(['Anthropic', 'OpenAI', 'Google', 'OpenRouter']);
    expect(isInScript(language, names[4] ?? '')).toBe(true);
  });
});

describe('unprotectedText', () => {
  test('in English', () => {
    expect(unprotectedText()).toBe('Data sent to this address is not protected');
  });

  test.each(TRANSLATED)('in %s it is of its script', (language) => {
    setLocale(language);

    expect(isInScript(language, unprotectedText())).toBe(true);
  });
});

describe('a check', () => {
  test('is told while it runs, and by its end', () => {
    expect(busyText('check')).toBe('Checking the service');
    expect(noteTitle(REFUSED)).toBe('The service could not be checked');
    expect(noteTitle(NO_RESULT)).toBe('The check gave no result. Check again');
    expect(noteTitle({ kind: 'changed' })).toBe(
      'The service changed during the check. Check it again',
    );
  });

  test.each(TRANSLATED)('in %s its four texts differ and are of its script', (language) => {
    setLocale(language);

    const notes: CardNote[] = [REFUSED, NO_RESULT, { kind: 'changed' }];
    const texts = [busyText('check'), ...notes.map(noteTitle)];

    expect(new Set(texts).size).toBe(4);
    for (const text of texts) {
      expect(isInScript(language, text)).toBe(true);
    }
  });
});
