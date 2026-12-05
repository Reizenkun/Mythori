import { expect, test } from 'vitest';
import { checkShellAccess } from '../../src/checks/shell-access.ts';
import { repositoryOf } from '../repository-of.ts';

const IMPORT =
  'Only src/lib/tools/shell imports a @tauri-apps package; a test may import @tauri-apps/api/mocks.';
const CALL = 'Only src/lib/tools/shell calls invoke: other files reach the shell through it.';
const GLOBAL = "Only src/lib/tools/shell reads the shell's globals such as window.__TAURI__.";

// Open to the files of a test/ folder only: tests and their helpers.
const MOCKS_IMPORT = "import { mockIPC } from '@tauri-apps/api/mocks';";

function textOf(...lines: string[]): string {
  return [...lines, ''].join('\n');
}

const FILES = {
  'apps/web/src/routes/work/+page.svelte': textOf(
    '<script lang="ts">',
    "  import { desktop } from '$lib/tools/shell/desktop.ts';",
    "  import { invoke } from '@tauri-apps/api/core';",
    "  invoke('start');",
    '</script>',
  ),
  'apps/web/src/routes/settings/+page.svelte': textOf(
    '<script lang="ts">',
    "  import { openFolder } from '$lib/tools/shell/desktop.ts';",
    '  openFolder();',
    '</script>',
  ),
  'apps/web/src/lib/tools/api/client.ts': textOf(
    "import { core } from '@tauri-apps/api';",
    "import { fetch } from '@tauri-apps/plugin-http';",
  ),
  'apps/web/src/lib/tools/api/retry.ts': textOf('reinvoke(1);', 'invokeLater(2);'),
  'apps/web/src/lib/components/update.svelte': textOf(
    '<script lang="ts">',
    "  const shell = import('@tauri-apps/api/window');",
    '</script>',
  ),
  'apps/web/src/routes/+layout.ts': textOf(
    "import '@tauri-apps/api/event';",
    "export const isDesktop = '__TAURI_INTERNALS__' in window;",
  ),
  'apps/web/src/lib/tools/connection/address.ts': textOf(
    '// The shell sets window.__TAURI__ before this module runs.',
    "const port = window.__TAURI__.core.invoke<number>('port');",
  ),
  'apps/web/src/lib/tools/shell/desktop.ts': textOf(
    "import { invoke } from '@tauri-apps/api/core';",
    'export const hasShell = window.__TAURI_INTERNALS__ !== undefined;',
    "export const openFolder = () => invoke('open_folder');",
  ),
  'apps/web/src/lib/tools/shell/window/size.ts': textOf(
    "import { getCurrentWindow } from '@tauri-apps/api/window';",
  ),
  'apps/web/src/lib/test/shell.test.ts': textOf(
    "import { invoke } from '@tauri-apps/api/core';",
    "import { mockIPC } from '@tauri-apps/api/mocks';",
    "import { mockIPC } from '@tauri-apps/api/mocks/extra';",
    "await invoke('start');",
  ),
  'apps/web/src/lib/tools/extra.ts': textOf("import { extra } from '@tauri-apps/api-extra';"),
  'apps/web/src/lib/tools/other.ts': textOf("import x from '@tauri-apps-extra/x';"),
  'packages/machine/src/spawn/tools/run.ts': textOf("invoke('x');"),
  'apps/web/src/app.html': textOf(
    '<!doctype html>',
    "<script>if (window.__TAURI_INTERNALS__) { invoke('start'); }</script>",
    '<script type="module">import { invoke } from \'@tauri-apps/api/core\';</script>',
  ),
  'apps/web/src/lib/tools/api/client.mts': textOf("import { invoke } from '@tauri-apps/api/core';"),
  'apps/web/src/lib/tools/api/legacy.cjs': textOf(
    'const shell = window.__TAURI__;',
    "const api = require('@tauri-apps/api');",
  ),
  'apps/web/src/lib/test/setup.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/routes/work/test/shell-stub.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/lib/tools/api/mocked.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/routes/work/test/helpers/stub.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/routes/work/details/test/stub.ts': textOf(MOCKS_IMPORT),
  // A test/ folder that is neither a page's own nor src/lib/test holds no test: production code
  // may import it.
  'apps/web/src/lib/tools/api/test/fake-shell.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/lib/components/test/fake.svelte': textOf('<script>', MOCKS_IMPORT, '</script>'),
  'apps/web/src/routes/work/components/test/fake.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/routes/work/tools/test/fake.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/test/setup.ts': textOf(MOCKS_IMPORT),
  'apps/web/src/lib/types/shell.d.ts': textOf('/// <reference types="@tauri-apps/api" />'),
};

// An exact comparison proves both halves: every reach into the shell outside its folder is
// reported, with its line and kind, and nothing else is.
test('each import, call and global of the shell outside src/lib/tools/shell is reported', () => {
  const violations = checkShellAccess(repositoryOf(FILES));
  expect(violations).toEqual([
    { path: 'apps/web/src/routes/work/+page.svelte', line: 3, message: IMPORT },
    { path: 'apps/web/src/routes/work/+page.svelte', line: 4, message: CALL },
    { path: 'apps/web/src/lib/tools/api/client.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/lib/tools/api/client.ts', line: 2, message: IMPORT },
    { path: 'apps/web/src/lib/components/update.svelte', line: 2, message: IMPORT },
    { path: 'apps/web/src/routes/+layout.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/routes/+layout.ts', line: 2, message: GLOBAL },
    { path: 'apps/web/src/lib/tools/connection/address.ts', line: 1, message: GLOBAL },
    { path: 'apps/web/src/lib/tools/connection/address.ts', line: 2, message: CALL },
    { path: 'apps/web/src/lib/tools/connection/address.ts', line: 2, message: GLOBAL },
    { path: 'apps/web/src/lib/test/shell.test.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/lib/test/shell.test.ts', line: 3, message: IMPORT },
    { path: 'apps/web/src/lib/test/shell.test.ts', line: 4, message: CALL },
    { path: 'apps/web/src/lib/tools/extra.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/app.html', line: 3, message: IMPORT },
    { path: 'apps/web/src/app.html', line: 2, message: CALL },
    { path: 'apps/web/src/app.html', line: 2, message: GLOBAL },
    { path: 'apps/web/src/lib/tools/api/client.mts', line: 1, message: IMPORT },
    { path: 'apps/web/src/lib/tools/api/legacy.cjs', line: 2, message: IMPORT },
    { path: 'apps/web/src/lib/tools/api/legacy.cjs', line: 1, message: GLOBAL },
    { path: 'apps/web/src/lib/tools/api/mocked.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/lib/tools/api/test/fake-shell.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/lib/components/test/fake.svelte', line: 2, message: IMPORT },
    { path: 'apps/web/src/routes/work/components/test/fake.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/routes/work/tools/test/fake.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/test/setup.ts', line: 1, message: IMPORT },
    { path: 'apps/web/src/lib/types/shell.d.ts', line: 1, message: IMPORT },
  ]);
});
