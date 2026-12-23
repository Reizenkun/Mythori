// @vitest-environment happy-dom
import { expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { momentText } from '../../tools/moments/index.ts';

test.each([
  { language: 'en', month: 'Mar' },
  { language: 'ru', month: 'мар' },
  { language: 'zh-Hans', month: '3月' },
  { language: 'ko', month: '3. ' },
] as const)('a moment is told by the clock of the machine, in $language', ({ language, month }) => {
  setLocale(language);

  const told = momentText(new Date(2026, 2, 27, 11, 45).getTime());

  for (const part of [month, '27', '2026', '11:45']) {
    expect(told).toContain(part);
  }
});
