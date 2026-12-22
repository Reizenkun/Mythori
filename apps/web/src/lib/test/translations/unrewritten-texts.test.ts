import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkedPath, unrewrittenUses } from '../../../../scripts/unrewritten-texts.ts';

const STILL_IMPORTED = 'still imports t: a use of t was not rewritten';
const WHOLE_IMPORTED = 'imports the whole library';
const PASSED_ON = 'passes t on to other files';
const WHOLE_PASSED_ON = 'passes the whole library on';

describe('unrewrittenUses', () => {
  test.each([
    { code: 'import { t } from "yapyak"; t("x")', fault: STILL_IMPORTED },
    {
      code: 'import { pick as _pick } from "yapyak/internal"; import { t } from "yapyak";',
      fault: STILL_IMPORTED,
    },
    { code: "import { locales, t } from 'yapyak'", fault: STILL_IMPORTED },
    { code: "import { t as translate } from 'yapyak'", fault: STILL_IMPORTED },
    { code: 'import { "t" as translate } from \'yapyak\'', fault: STILL_IMPORTED },
    { code: "import { t } from 'yapyak'; export { t };", fault: STILL_IMPORTED },
    { code: 'export { t } from "yapyak"', fault: PASSED_ON },
    { code: "export { t as translate } from 'yapyak'", fault: PASSED_ON },
    { code: 'export { "t" as translate } from \'yapyak\'', fault: PASSED_ON },
    { code: "export * from 'yapyak'", fault: WHOLE_PASSED_ON },
    { code: "export * as library from 'yapyak'", fault: WHOLE_PASSED_ON },
    { code: 'import * as library from "yapyak"', fault: WHOLE_IMPORTED },
  ])('refuses $code', ({ code, fault }) => {
    expect(unrewrittenUses(code)).toEqual([fault]);
  });

  test.each([
    "import { locales, parseLocale } from 'yapyak'",
    'import { pick as _pick } from "yapyak/internal"',
    "import * as internal from 'yapyak/internal'",
    "export { locales } from 'yapyak'",
    "export { locales as t } from 'yapyak'",
    "import { t } from './other.ts'",
    "import 'yapyak'",
    "const text = \"import { t } from 'yapyak'\"; // import { t } from 'yapyak'",
    '',
  ])('lets through "%s"', (code) => {
    expect(unrewrittenUses(code)).toEqual([]);
  });

  test('code that does not parse is one fault with its cause', () => {
    expect(unrewrittenUses('this is not javascript')).toEqual([
      expect.stringMatching(/^cannot be read after the rewrite: ./),
    ]);
  });
});

describe('checkedPath', () => {
  const SOURCE = resolve('made-up', 'src');

  test.each([
    { name: 'a module', id: `${SOURCE}/lib/a.ts`, path: 'lib/a.ts' },
    { name: 'a component', id: `${SOURCE}/routes/+page.svelte`, path: 'routes/+page.svelte' },
    { name: 'a Svelte module', id: `${SOURCE}/lib/a.svelte.ts`, path: 'lib/a.svelte.ts' },
    { name: 'a JavaScript module', id: `${SOURCE}/lib/a.js`, path: 'lib/a.js' },
    { name: 'a .mts module', id: `${SOURCE}/lib/a.mts`, path: 'lib/a.mts' },
    { name: 'a .mjs module', id: `${SOURCE}/lib/a.mjs`, path: 'lib/a.mjs' },
    { name: 'a .cts module', id: `${SOURCE}/lib/a.cts`, path: 'lib/a.cts' },
    { name: 'a .cjs module', id: `${SOURCE}/lib/a.cjs`, path: 'lib/a.cjs' },
    { name: 'a .tsx module', id: `${SOURCE}/lib/a.tsx`, path: 'lib/a.tsx' },
    { name: 'a .jsx module', id: `${SOURCE}/lib/a.jsx`, path: 'lib/a.jsx' },
    {
      name: 'a component the development server reloads',
      id: `${SOURCE}/lib/a.svelte?t=1766354000000`,
      path: 'lib/a.svelte',
    },
    { name: 'a module it reloads', id: `${SOURCE}/lib/a.ts?t=5`, path: 'lib/a.ts' },
    {
      name: 'the styles of a component it reloads',
      id: `${SOURCE}/lib/a.svelte?t=5&svelte&type=style&lang.css`,
      path: null,
    },
    { name: 'a folder beside the source folder', id: `${SOURCE}-other/a.ts`, path: null },
    { name: 'a file above the source folder', id: `${SOURCE}/../scripts/a.ts`, path: null },
    {
      name: 'the styles of a component',
      id: `${SOURCE}/lib/a.svelte?svelte&type=style&lang.css`,
      path: null,
    },
    {
      name: 'the script of a component',
      id: `${SOURCE}/lib/a.svelte?svelte&type=script&lang.ts`,
      path: null,
    },
    { name: 'a style sheet', id: `${SOURCE}/app.css`, path: null },
    { name: 'a JSON file', id: `${SOURCE}/lib/a.json`, path: null },
    { name: 'the source folder itself', id: SOURCE, path: null },
    { name: 'a virtual module', id: '\0virtual:a.ts', path: null },
    { name: 'a virtual module in the source folder', id: `${SOURCE}/\0virtual.ts`, path: null },
  ])('$name', ({ id, path }) => {
    expect(checkedPath(SOURCE, id)).toBe(path);
  });

  test('the source folder may end in a slash', () => {
    expect(checkedPath(`${SOURCE}/`, `${SOURCE}/lib/a.ts`)).toBe('lib/a.ts');
  });

  test.runIf(process.platform === 'win32')('a Windows id with backslashes', () => {
    expect(checkedPath(SOURCE, `${SOURCE}\\lib\\a.svelte`)).toBe('lib/a.svelte');
  });

  test.runIf(process.platform === 'win32')('a drive letter in the other case', () => {
    const drive = SOURCE.charAt(0);
    const other = drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase();

    expect(checkedPath(`${other}${SOURCE.slice(1)}`, `${SOURCE}/lib/a.ts`)).toBe('lib/a.ts');
  });
});

describe('a module of the interface loaded in a test run', () => {
  // Vite resolves and transforms the module before the refusal, which takes seconds on a busy
  // machine: 10 s were seen for a component.
  const MODULE_LOAD_MS = 120_000;

  test.each([
    '../fakes/unrewritten-text.ts',
    '../fakes/unrewritten-text.svelte',
    '../fakes/unrewritten-text.ts?t=5',
    '../fakes/unrewritten-text.svelte?t=5',
  ])(
    '%s is refused, for its t was not rewritten',
    async (file) => {
      const path = file.replace('../', 'lib/test/').replace(/\?.*/, '');

      await expect(import(/* @vite-ignore */ file)).rejects.toThrow(`${path}: ${STILL_IMPORTED}`);
    },
    MODULE_LOAD_MS,
  );
});
