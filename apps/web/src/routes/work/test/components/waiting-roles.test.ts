// @vitest-environment happy-dom
import type { RoleHoldView } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { holdOf } from '../../../../lib/test/fakes/role-holds.ts';
import WaitingRoles from '../../components/waiting-roles.svelte';
import { holdsShown, probe, words } from '../fakes/on-screen.ts';

const FIVE = [
  holdOf('junior', 'transient'),
  holdOf('middle', 'timeout'),
  holdOf('strong', 'rate_limit'),
  holdOf('uncensored', 'no_model'),
  holdOf('extraction_agent', 'key_unreadable'),
];

const ADVICE = 'Change the model, replace the key or check the service';

const TRANSLATIONS = [
  {
    language: 'ru',
    headings: ['1 модель ждёт', '2 модели ждут', '5 моделей ждут'],
    row: ['Младшая модель', 'Запрос к сервису не удался'],
    since: /^Ждёт с .*дек/,
    advice: 'Измените модель, замените ключ или проверьте сервис',
    link: 'Открыть настройки',
  },
  {
    language: 'zh-Hans',
    headings: ['1 个模型正在等待', '2 个模型正在等待', '5 个模型正在等待'],
    row: ['初级模型', '对服务的请求失败'],
    since: /^自 12月.* 起等待$/,
    advice: '更改模型、更换密钥或检查服务',
    link: '打开设置',
  },
  {
    language: 'ko',
    headings: ['모델 1개가 대기 중입니다', '모델 2개가 대기 중입니다', '모델 5개가 대기 중입니다'],
    row: ['초급 모델', '서비스 요청이 실패했습니다'],
    since: /^12월.*부터 대기 중입니다$/,
    advice: '모델을 변경하거나 키를 교체하거나 서비스를 점검하세요',
    link: '설정 열기',
  },
] as const;

let mounted: Record<string, unknown> | null = null;

// Shows these holds, and gives the way to hand the same component others.
function show(...first: RoleHoldView[]) {
  const given = new SvelteMap([['holds', first]]);
  const props = {
    get holds() {
      return given.get('holds') ?? [];
    },
  };
  mounted = mount(WaitingRoles, { target: document.body, props });
  flushSync();
  return (...next: RoleHoldView[]): void => {
    given.set('holds', next);
    flushSync();
  };
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('li[data-probe=hold]')];
}

function title(): string | null {
  return words(document.querySelector('h2'));
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
});

describe('the models that wait', () => {
  test('that are none leave an empty region alone [catches: advice with nothing waiting]', () => {
    show();

    const region = probe('holds-status');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.hasAttribute('tabindex')).toBe(false);
    expect(region?.childElementCount).toBe(0);
    expect(region?.textContent).toBe('');
    expect([...document.body.children]).toEqual([region]);
  });

  test.each([
    { count: 1, heading: '1 model is waiting' },
    { count: 2, heading: '2 models are waiting' },
    { count: 5, heading: '5 models are waiting' },
  ])('are told by their number inside the region: $heading', ({ count, heading }) => {
    show(...FIVE.slice(0, count));

    expect(title()).toBe(heading);
    expect(document.querySelector('h2')?.parentElement).toBe(probe('holds-status'));
    expect(probe('holds-status')?.childElementCount).toBe(1);
  });

  test('stand in the order they came in [catches: the page sorts them]', () => {
    show(holdOf('strong', 'timeout'), holdOf('junior', 'timeout'), holdOf('middle', 'timeout'));

    expect(rows().map((row) => row.dataset.value)).toEqual(['strong', 'junior', 'middle']);
    expect(holdsShown().map(([name]) => name)).toEqual([
      'Strong model',
      'Junior model',
      'Middle model',
    ]);
  });

  test('say each its name, its reason and since when, in this order', () => {
    show(holdOf('junior', 'rate_limit'));

    const since = expect.stringMatching(/^Waiting since .*20.*12:05/);
    expect(holdsShown()).toEqual([['Junior model', 'The service asked to slow down', since]]);
    expect(probe('hold-reason')?.dataset.value).toBe('rate_limit');
    expect(words(probe('hold-reason'))).toBe('The service asked to slow down');
    expect(words(probe('hold-since'))).toEqual(since);
  });

  test('whose time cannot be told keep their row and their reason [catches: an empty line]', () => {
    show(holdOf('junior', 'timeout', { since: 8.64e15 + 1 }));

    expect(probe('hold-since')).toBeNull();
    expect(holdsShown()).toEqual([['Junior model', 'The service did not answer in time']]);
  });

  test('for a reason the page does not know keep their row and the stored words', () => {
    show(holdOf('junior', 'quota_gone', { detail: 'the month is used up' }));

    expect(holdsShown()[0]?.slice(0, 2)).toEqual(['Junior model', 'Unknown reason']);
    expect(probe('hold-reason')?.dataset.value).toBe('quota_gone');
    expect(words(probe('technical-detail'))).toBe('quota_gone: the month is used up');
  });
});

describe('the technical details of a hold', () => {
  test('are its reason and the words of the service; a code alone is marked as English', () => {
    show(holdOf('junior', 'transient', { detail: 'сбой 503' }), holdOf('middle', 'no_model'));

    const details = [...document.querySelectorAll('[data-probe=technical-detail]')];
    expect(details.map((detail) => [words(detail), detail.getAttribute('lang')])).toEqual([
      ['transient: сбой 503', null],
      ['no_model', 'en'],
    ]);
  });

  test('are marked as English while a key cannot be read [catches: the mark is set once, when the row is made]', () => {
    const answered = holdOf('junior', 'timeout', { detail: 'нет ответа' });
    const unreadable = holdOf('junior', 'key_unreadable', { detail: 'not_authentic' });
    const told = () => [
      words(probe('technical-detail')),
      probe('technical-detail')?.getAttribute('lang'),
    ];

    const give = show(answered);
    expect(told()).toEqual(['timeout: нет ответа', null]);

    give(unreadable);
    expect(told()).toEqual(['key_unreadable: not_authentic', 'en']);

    give(answered);
    expect(told()).toEqual(['timeout: нет ответа', null]);
  });

  test("show a service's page as text [catches: it is put into the screen as markup]", () => {
    const detail = '<b>503</b><script>x</script>';

    show(holdOf('junior', 'transient', { detail }));

    expect(words(probe('technical-detail'))).toBe(`transient: ${detail}`);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.querySelector('b, script')).toBeNull();
  });
});

describe('what to do about the models that wait', () => {
  test('is said once for all of them, with one link to the settings', () => {
    show(...FIVE.slice(0, 3));

    const advice = [...document.querySelectorAll('[data-probe=holds-advice]')];
    expect(advice.map(words)).toEqual([ADVICE]);
    const links = [...document.querySelectorAll('a')];
    expect(links.map((link) => [words(link), link.getAttribute('href')])).toEqual([
      ['Open the settings', '/settings'],
    ]);
    expect(probe('holds-settings')).toBe(links[0]);
  });

  test('is not read aloud at every change, nor are the rows [catches: they stand in the region]', () => {
    show(...FIVE.slice(0, 2));

    const quiet = [...document.querySelectorAll('li, details, a, [data-probe=holds-advice]')];
    expect(quiet).toHaveLength(6);
    for (const element of quiet) {
      expect(element.closest('[role=status], [role=alert], [aria-live]')).toBeNull();
    }
  });
});

test.each(TRANSLATIONS)(
  'in $language everything follows the language [catches: a text or a time that keeps that of the mount]',
  ({ language, headings, row, since, advice, link }) => {
    const give = show(...FIVE.slice(0, 1));
    expect(title()).toBe('1 model is waiting');

    setLocale(language);
    flushSync();

    expect(holdsShown()).toEqual([[...row, expect.stringMatching(since)]]);
    expect(words(probe('holds-advice'))).toBe(advice);
    expect(words(probe('holds-settings'))).toBe(link);
    const told = [title()];
    for (const count of [2, 5]) {
      give(...FIVE.slice(0, count));
      told.push(title());
    }
    expect(told).toEqual(headings);
  },
);
