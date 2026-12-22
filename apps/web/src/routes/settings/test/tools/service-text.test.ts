// @vitest-environment happy-dom
import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import {
  addTitle,
  busyText,
  faultText,
  kindName,
  noteTitle,
  statusText,
  unprotectedText,
} from '../../tools/service-text.ts';
import type { CardNote, DraftFault, ServiceCard } from '../../types/services.ts';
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

const FAULTS: { fault: DraftFault; text: string }[] = [
  { fault: 'name', text: 'Enter a name for the service' },
  { fault: 'address', text: 'Enter the address, starting with http:// or https://' },
  { fault: 'key_missing', text: 'Enter the key' },
  { fault: 'key_form', text: 'A key has no spaces, only English letters, digits and symbols' },
  { fault: 'other', text: 'Something typed here cannot be saved' },
];

const REFUSED: CardNote = {
  kind: 'trouble',
  action: 'check',
  trouble: refused(500, 'server.unexpected'),
  isInDoubt: false,
};
const NO_RESULT: CardNote = {
  kind: 'trouble',
  action: 'check',
  trouble: failed({ kind: 'timeout' }),
  isInDoubt: true,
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

describe('a new key', () => {
  const notes: CardNote[] = [
    { kind: 'trouble', action: 'key', trouble: refused(422, 'request.invalid'), isInDoubt: false },
    { kind: 'trouble', action: 'key', trouble: failed({ kind: 'timeout' }), isInDoubt: true },
  ];

  test('is told while it is saved, and by an end that is not good', () => {
    expect(busyText('key')).toBe('Saving the key');
    expect(notes.map(noteTitle)).toEqual([
      'The key was not saved',
      'The key may not have been saved. Save it again',
    ]);
  });

  test.each(TRANSLATED)('in %s its three texts differ and are of its script', (language) => {
    setLocale(language);

    const texts = [busyText('key'), ...notes.map(noteTitle)];

    expect(new Set(texts).size).toBe(3);
    for (const text of texts) {
      expect(isInScript(language, text)).toBe(true);
    }
  });
});

describe('a delete', () => {
  const notes: CardNote[] = [
    {
      kind: 'trouble',
      action: 'remove',
      trouble: refused(500, 'server.unexpected'),
      isInDoubt: false,
    },
    { kind: 'trouble', action: 'remove', trouble: failed({ kind: 'timeout' }), isInDoubt: true },
    { kind: 'in_use', fields: ['strong'] },
  ];

  test('is told while it is out, and by an end that is not good', () => {
    expect(busyText('remove')).toBe('Deleting the service');
    expect(notes.map(noteTitle)).toEqual([
      'The service was not deleted',
      'The service may not have been deleted. See the list',
      'Not deleted: its models were chosen for the work. Change those choices first',
    ]);
  });

  test.each(TRANSLATED)('in %s its four texts differ and are of its script', (language) => {
    setLocale(language);

    const texts = [busyText('remove'), ...notes.map(noteTitle)];

    expect(new Set(texts).size).toBe(4);
    for (const text of texts) {
      expect(isInScript(language, text)).toBe(true);
    }
  });
});

test('a key and a delete in doubt are told so also beside the refusal of a later try', () => {
  const later = { trouble: refused(500, 'server.unexpected'), isInDoubt: true };
  const notes: CardNote[] = [
    { kind: 'trouble', action: 'key', ...later },
    { kind: 'trouble', action: 'remove', ...later },
  ];

  expect(notes.map(noteTitle)).toEqual([
    'The key may not have been saved. Save it again',
    'The service may not have been deleted. See the list',
  ]);
});

describe('faultText', () => {
  test.each(FAULTS)('$fault', ({ fault, text }) => {
    expect(faultText(fault)).toBe(text);
  });

  test.each(TRANSLATED)('in %s the five faults have five texts of its script', (language) => {
    setLocale(language);

    const texts = FAULTS.map(({ fault }) => faultText(fault));

    expect(new Set(texts).size).toBe(5);
    for (const text of texts) {
      expect(isInScript(language, text)).toBe(true);
    }
  });
});

describe('addTitle', () => {
  test.each([
    { isInDoubt: false, text: 'The service was not added' },
    { isInDoubt: true, text: 'The service may have been added. See the list' },
  ])('in doubt: $isInDoubt', ({ isInDoubt, text }) => {
    expect(addTitle(isInDoubt)).toBe(text);
  });

  test.each(TRANSLATED)('in %s the two titles differ and are of its script', (language) => {
    setLocale(language);

    const titles = [addTitle(false), addTitle(true)];

    expect(new Set(titles).size).toBe(2);
    for (const title of titles) {
      expect(isInScript(language, title)).toBe(true);
    }
  });
});
